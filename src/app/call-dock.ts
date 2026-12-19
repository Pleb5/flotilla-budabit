import {get, writable} from "svelte/store"
import type {
  CommunityWidgetRuntimeContext,
  LoadedWidgetExtension,
  SmartWidgetEvent,
  WidgetEmbeddedFrameOpenResult,
  WidgetEmbeddedFrameRequest,
} from "@app/extensions/types"
import {getBridgeHandler} from "@app/extensions/host-capabilities"
import {canExtensionViewerModerateCommunity} from "@app/extensions/bridge"

/**
 * App-level owner of the host-owned call iframe (`ui:openEmbeddedFrame`).
 *
 * The call frame used to live inside the widget's WidgetFrame, so every
 * community-home remount, route change or widget reload ended the call. The
 * dock is mounted once in the root layout and keeps the same iframe across
 * navigation. It closes only on explicit Leave, the call's own `left` message,
 * a widget close request, an authoritative End, an account change or a
 * community change.
 */

export const CALL_CONFIG_NAMESPACE = "budabit-community-call"
export const CALL_CONFIG_KEY = "active-call"

/**
 * Release switch for listing renewal writes (build-time, OFF by default), the
 * host counterpart of the call widget's VITE_ENABLE_CALL_RENEWAL. Readers accept
 * renewed listings either way; enable it (together with the widget's switch)
 * only after reader turnover: VITE_ENABLE_CALL_RENEWAL=true pnpm build.
 */
export const CALL_RENEWAL_ENABLED = /^(true|1)$/i.test(
  String(import.meta.env?.VITE_ENABLE_CALL_RENEWAL || "").trim(),
)

export type DockedCallCloseReason = "user" | "host" | "ended_by_moderator"

/** Optional details relayed to the widget with `ui:embeddedFrameClosed`. */
export type DockedCallCloseDetail = {
  room?: string
  startedAt?: number
  endedAt?: number
  endedBy?: string
  endedByPubkey?: string
  endedBySelf?: boolean
  message?: string
}

/**
 * checking: asking other tabs whether they already hold this call;
 * conflict: another tab of this origin holds it, offer "Move call here";
 * active: this tab renders the call frame.
 */
export type DockedCallStatus = "checking" | "conflict" | "active"

export type DockedCall = {
  /** Unique per opened call frame. */
  id: string
  /** Call identity: frame origin + room. */
  key: string
  url: string
  origin: string
  host: string
  room: string
  /** startedAt of the joined call session, once learned from its listing. */
  startedAt?: number
  title?: string
  allow: string
  communityAddress: string
  pubkey: string
  widgetLineId: string
  widget: SmartWidgetEvent
  expanded: boolean
  status: DockedCallStatus
  /** pending: End sent to the SFU; unconfirmed: no SFU confirmation (Retry/Leave). */
  endState?: "pending" | "unconfirmed"
  /** User-facing reason for an unconfirmed End. */
  endError?: string
  /** The host renews this call's listing (widget asked, release switch on). */
  hostManagesRenewal: boolean
  /** The widget's validated live listing for this call. */
  callConfig?: Record<string, unknown>
}

type DockedCallOwner = {
  id: string
  notifyClosed: (reason: DockedCallCloseReason, detail?: DockedCallCloseDetail) => void
  /** Ask the owning widget for a fresh single-use ticket (`ui:embeddedFrameReady`). */
  requestFreshTicket?: (room: string, info: {startedAt?: number; reason: string}) => void
}

export type OpenDockedCallOptions = {
  request: WidgetEmbeddedFrameRequest
  allow: string
  communityAddress: string
  pubkey: string
  widgetLineId: string
  widget: SmartWidgetEvent
  runtimeContext?: CommunityWidgetRuntimeContext
  ownerId: string
  notifyClosed: (reason: DockedCallCloseReason, detail?: DockedCallCloseDetail) => void
  requestFreshTicket?: (room: string, info: {startedAt?: number; reason: string}) => void
}

export const dockedCall = writable<DockedCall | undefined>(undefined)

let owner: DockedCallOwner | undefined
let runtimeContext: CommunityWidgetRuntimeContext | undefined
let callFrameWindow: Window | null = null
let nextCallId = 0

/**
 * Join tickets are single use. A ticket is delivered to one call document only:
 * on that document's `load` and/or its `budabit-community-call:ready` message.
 * Once the frame has signalled ready after delivery, or loads again (reload),
 * the ticket is spent and never re-sent. A fresh ticket arrives when the widget
 * joins the same call again (`ui:openEmbeddedFrame` with a new `authTicket`).
 */
type PendingTicket = {value: string; postedOnLoad: boolean}

let pendingTicket: PendingTicket | undefined
let frameReady = false
/** Document loads of the current call frame; > 1 means HiveTalk fully reloaded. */
let frameLoadCount = 0
let freshTicketRequestedForLoad = 0

/**
 * Duplicate-tab guard. The host runs on its real origin (unlike the opaque
 * srcdoc widget), so tabs coordinate here: a tab about to join a call asks the
 * others whether they hold it; a holder answers, and "Move call here" asks it
 * to release the call before this tab joins.
 */
const TAB_CHANNEL_NAME = "budabit-call-dock"
const TAB_PROBE_TIMEOUT_MS = 350
const TAB_RELEASE_DELAY_MS = 600

type TabMessage =
  | {type: "probe"; key: string; nonce: string}
  | {type: "held"; key: string; nonce: string}
  | {type: "release"; key: string}

const randomId = () => Math.random().toString(36).slice(2)

const rejectCallControl = (message: string) =>
  Object.assign(new Error(message), {code: "FORBIDDEN"})

let tabChannel: BroadcastChannel | undefined
let probeNonce = ""
let statusTimer: ReturnType<typeof setTimeout> | undefined

const clearStatusTimer = () => {
  if (statusTimer) clearTimeout(statusTimer)
  statusTimer = undefined
}

const setStatus = (callId: string, status: DockedCallStatus) => {
  dockedCall.update(call => (call && call.id === callId ? {...call, status} : call))
}

const postTabMessage = (message: TabMessage) => {
  try {
    getTabChannel()?.postMessage(message)
  } catch {
    // Ignore channel failures; the guard is best effort.
  }
}

const handleTabMessage = (event: MessageEvent<TabMessage>) => {
  const message = event.data
  const call = get(dockedCall)
  if (!message || typeof message !== "object" || !call || message.key !== call.key) return

  if (message.type === "probe" && call.status === "active") {
    postTabMessage({type: "held", key: call.key, nonce: message.nonce})
  } else if (
    message.type === "held" &&
    call.status === "checking" &&
    message.nonce === probeNonce
  ) {
    clearStatusTimer()
    setStatus(call.id, "conflict")
  } else if (message.type === "release" && call.status === "active") {
    closeDockedCall("host")
    onCallMovedToAnotherTab?.()
  }
}

function getTabChannel() {
  if (tabChannel || typeof BroadcastChannel === "undefined") return tabChannel

  try {
    tabChannel = new BroadcastChannel(TAB_CHANNEL_NAME)
    tabChannel.addEventListener("message", handleTabMessage)
  } catch {
    tabChannel = undefined
  }

  return tabChannel
}

let onCallMovedToAnotherTab: (() => void) | undefined

export const setCallMovedToAnotherTabHandler = (handler: (() => void) | undefined) => {
  onCallMovedToAnotherTab = handler
}

const checkOtherTabs = (callId: string, key: string) => {
  clearStatusTimer()
  if (!getTabChannel()) {
    setStatus(callId, "active")
    return
  }

  probeNonce = randomId()
  postTabMessage({type: "probe", key, nonce: probeNonce})
  statusTimer = setTimeout(() => {
    statusTimer = undefined
    if (get(dockedCall)?.status === "checking") setStatus(callId, "active")
  }, TAB_PROBE_TIMEOUT_MS)
}

/** Ask the other tab to leave this call, then join it here. */
export const moveDockedCallHere = () => {
  const call = get(dockedCall)
  if (!call || call.status !== "conflict") return

  clearStatusTimer()
  probeNonce = ""
  setStatus(call.id, "checking")
  postTabMessage({type: "release", key: call.key})
  statusTimer = setTimeout(() => {
    statusTimer = undefined
    if (get(dockedCall)?.id === call.id) setStatus(call.id, "active")
  }, TAB_RELEASE_DELAY_MS)
}

export const getCallKey = (url: string) => {
  const parsed = new URL(url)
  const room = parsed.searchParams.get("room") || parsed.pathname

  return `${parsed.origin}|${room}`
}

const getRoom = (url: string) => {
  const parsed = new URL(url)
  return parsed.searchParams.get("room") || ""
}

const postTicket = (value: string) => {
  const call = get(dockedCall)
  if (!call || !callFrameWindow) return false

  try {
    callFrameWindow.postMessage(
      {type: "budabit-community-call:authTicket", joinTicket: value},
      call.origin,
    )
    return true
  } catch {
    // Ignore postMessage failures if the call frame navigated away.
    return false
  }
}

/** The call iframe fired `load`. A second load means a reload: never replay. */
export const handleDockedCallFrameLoad = (frameWindow: Window | null) => {
  callFrameWindow = frameWindow
  frameReady = false
  frameLoadCount += 1
  if (!pendingTicket) return

  if (pendingTicket.postedOnLoad) {
    pendingTicket = undefined
    return
  }

  if (postTicket(pendingTicket.value)) pendingTicket.postedOnLoad = true
}

/** The call document is listening for its ticket; deliver it once, then forget it. */
export const handleDockedCallFrameReady = (frameWindow: Window | null) => {
  callFrameWindow = frameWindow
  frameReady = true
  if (pendingTicket) {
    if (postTicket(pendingTicket.value)) pendingTicket = undefined
    return
  }

  // A full reload of the call document (not a recovered socket, which posts no
  // new load) spent the previous ticket: ask the surviving owner for a fresh
  // single-use one, once per reload. It arrives as an authOnly open.
  const call = get(dockedCall)
  if (!call || frameLoadCount < 2 || freshTicketRequestedForLoad === frameLoadCount) return
  freshTicketRequestedForLoad = frameLoadCount
  requestFreshTicketFromOwner(call, "reload")
}

export const closeDockedCall = (
  reason: DockedCallCloseReason = "host",
  notifyOwner = true,
  detail?: DockedCallCloseDetail,
) => {
  const call = get(dockedCall)
  if (!call) return

  const currentOwner = owner
  owner = undefined
  runtimeContext = undefined
  callFrameWindow = null
  pendingTicket = undefined
  frameReady = false
  frameLoadCount = 0
  freshTicketRequestedForLoad = 0
  probeNonce = ""
  clearStatusTimer()
  clearEndRequest()
  cancelListingRenewal()
  dockedCall.set(undefined)
  if (notifyOwner) {
    currentOwner?.notifyClosed(reason, {
      room: call.room,
      ...(call.startedAt ? {startedAt: call.startedAt} : {}),
      ...detail,
    })
  }
}

export const openDockedCall = ({
  request,
  allow,
  communityAddress,
  pubkey,
  widgetLineId,
  widget,
  runtimeContext: nextRuntimeContext,
  ownerId,
  notifyClosed,
  requestFreshTicket,
}: OpenDockedCallOptions): WidgetEmbeddedFrameOpenResult => {
  const parsed = new URL(request.url)
  const key = getCallKey(request.url)
  const current = get(dockedCall)
  const sameCall =
    current &&
    current.key === key &&
    current.communityAddress === communityAddress &&
    current.widgetLineId === widgetLineId
  const sessionMismatch = Boolean(
    sameCall && request.startedAt && current.startedAt && request.startedAt !== current.startedAt,
  )
  const hostManagesRenewal = CALL_RENEWAL_ENABLED && request.renewListing === true

  if (request.authOnly) {
    // Fresh ticket for the running frame: only from its current owner and for the
    // exact docked (room, startedAt); never opens.
    if (!sameCall || sessionMismatch || owner?.id !== ownerId || !request.authTicket) {
      throw rejectCallControl("No matching docked call for this widget")
    }
    pendingTicket = {value: request.authTicket, postedOnLoad: false}
    if (frameReady && postTicket(request.authTicket)) pendingTicket = undefined
    return {hostManagesRenewal: current.hostManagesRenewal}
  }

  if (sessionMismatch) {
    throw rejectCallControl("A different session of this room is already open.")
  }

  // Control is bound to the widget line that opened the call: another widget can
  // neither take over nor replace it.
  if (current && current.widgetLineId !== widgetLineId) {
    throw rejectCallControl("Another call is open. Leave it before joining this one.")
  }

  if (sameCall) {
    // The same call is already docked, e.g. a remounted widget joined again.
    // Keep the existing iframe instead of joining a second time.
    owner = {id: ownerId, notifyClosed, requestFreshTicket}
    if (nextRuntimeContext) runtimeContext = nextRuntimeContext
    dockedCall.set({
      ...current,
      title: request.title || current.title,
      expanded: true,
      ...(request.startedAt && !current.startedAt ? {startedAt: request.startedAt} : {}),
      ...(request.callConfig ? {callConfig: request.callConfig} : {}),
      hostManagesRenewal,
    })
    if (request.authTicket) {
      // A fresh ticket for the already-running call document: deliver it now if
      // that document is listening, otherwise on its next load/ready.
      pendingTicket = {value: request.authTicket, postedOnLoad: false}
      if (frameReady && postTicket(request.authTicket)) pendingTicket = undefined
    }
    if (!hostManagesRenewal) cancelListingRenewal()
    return {hostManagesRenewal}
  }

  // Replacing a call: tell the previous owner, unless it is the same widget
  // frame that is opening the new call right now.
  if (current) closeDockedCall("host", owner?.id !== ownerId)

  owner = {id: ownerId, notifyClosed, requestFreshTicket}
  runtimeContext = nextRuntimeContext
  callFrameWindow = null
  frameReady = false
  frameLoadCount = 0
  freshTicketRequestedForLoad = 0
  lastFreshTicketRequestAt = 0
  pendingTicket = request.authTicket ? {value: request.authTicket, postedOnLoad: false} : undefined
  nextCallId += 1
  const id = `call-${Date.now()}-${nextCallId}`
  dockedCall.set({
    id,
    key,
    url: request.url,
    origin: parsed.origin,
    host: parsed.host,
    room: getRoom(request.url),
    ...(request.startedAt ? {startedAt: request.startedAt} : {}),
    title: request.title,
    allow,
    communityAddress,
    pubkey,
    widgetLineId,
    widget,
    expanded: true,
    status: "checking",
    hostManagesRenewal,
    ...(request.callConfig ? {callConfig: request.callConfig} : {}),
  })
  checkOtherTabs(id, key)
  return {hostManagesRenewal}
}

/**
 * A remounted widget of the line that opened the docked call re-attaches as its
 * owner (bound to widget line + community). Returns the summary the widget
 * expects on `widget:init` (`embeddedFrame`) so it restores its joined state
 * without another Join and without starting a second renewal scheduler.
 */
export const attachDockedCallOwner = ({
  communityAddress,
  widgetLineId,
  ownerId,
  notifyClosed,
  requestFreshTicket,
}: {
  communityAddress: string
  widgetLineId: string
  ownerId: string
  notifyClosed: DockedCallOwner["notifyClosed"]
  requestFreshTicket?: DockedCallOwner["requestFreshTicket"]
}) => {
  const call = get(dockedCall)
  if (!call || !communityAddress || call.communityAddress !== communityAddress) return undefined
  if (call.widgetLineId !== widgetLineId) return undefined

  owner = {id: ownerId, notifyClosed, requestFreshTicket}
  const expiresAt =
    renewal?.callId === call.id ? renewal.expiresAt : Number(call.callConfig?.expiresAt) || 0

  return {
    key: call.key,
    summary: {
      active: true,
      url: call.url,
      room: call.room,
      ...(call.startedAt ? {startedAt: call.startedAt} : {}),
      ...(call.title ? {title: call.title} : {}),
      ...(expiresAt ? {expiresAt} : {}),
      ...(call.callConfig ? {callConfig: call.callConfig} : {}),
      definitionAddress: call.communityAddress,
      hostManagesRenewal: call.hostManagesRenewal,
    },
  }
}

/** A widget asked to close its call frame. Ignore stale requests from other frames. */
export const closeDockedCallFromOwner = (ownerId: string) => {
  if (owner?.id !== ownerId) return

  const call = get(dockedCall)
  if (call && (verifyingEndForId === call.id || endRequest?.callId === call.id)) {
    // The widget leaves right after its End. Keep the frame until the SFU
    // confirms (its `ended` message closes the dock) or the user leaves.
    ownerRequestedClose = true
    return
  }

  closeDockedCall("host", false)
}

/**
 * The SFU is the single authority for ending the call for the people in it.
 * HiveTalk answers a parent `budabit-community-call:endCall {room, startedAt,
 * requestId}` with `budabit-community-call:endCallAck {requestId, ok, room,
 * startedAt?, reason?, ...}`, and announces `budabit-community-call:ended` once
 * the SFU tore the room down. Either confirmation (ACK matched by requestId, or
 * `ended` for the docked room) ends the dock; without one the frame is never torn
 * down: the dock shows why the End was not confirmed, with Retry and Leave.
 * Only pending/confirmed requests are deduplicated.
 */
// Long enough for HiveTalk's in-call End confirmation (shown when it does not trust the
// embedding page) to be answered; the dock expands so that confirmation is visible.
const END_CALL_CONFIRM_TIMEOUT_MS = 28_000

export type DockedCallEndResult =
  | {
      confirmed: true
      room: string
      startedAt?: number
      endedAt?: number
      endedBy?: string
      message?: string
    }
  | {confirmed: false; reason: string; error: string}

type EndRequestState = {
  callId: string
  requestId: string
  timer?: ReturnType<typeof setTimeout>
  waiters: Array<(result: DockedCallEndResult) => void>
}

let endRequest: EndRequestState | undefined
let verifyingEndForId = ""
let ownerRequestedClose = false

const END_ERROR_TEXT: Record<string, string> = {
  not_moderator: "Only a verified moderator in this call can end it for everyone.",
  room_mismatch: "The call server is running a different room than this call.",
  room_not_found: "The call server no longer has this room. It may already have ended.",
  not_connected: "Not connected to the call server. Check your connection and try again.",
  untrusted_origin:
    "The call server does not trust this BudaBit site to end calls. An admin must allow this site.",
  cancelled: "Ending the call was cancelled in the call window.",
  timeout: "The call server did not confirm the End in time.",
  sfu_error: "The call server could not end the call.",
  not_authorized: "Only the call widget that opened this call can end it.",
  not_joined: "You must be in this call to end it for everyone.",
}

export const describeEndCallError = (reason: string, fallback = "") =>
  END_ERROR_TEXT[reason] || fallback || "The call server did not confirm the End."

const settleEndRequest = (result: DockedCallEndResult) => {
  const request = endRequest
  if (!request) return
  if (request.timer) clearTimeout(request.timer)
  endRequest = undefined
  for (const resolve of request.waiters) resolve(result)
}

function clearEndRequest() {
  // Closing the dock while an End is pending: report it as not confirmed.
  settleEndRequest({
    confirmed: false,
    reason: "cancelled",
    error: describeEndCallError("cancelled"),
  })
  verifyingEndForId = ""
  ownerRequestedClose = false
}

const failEndRequest = (callId: string, reason: string, error = "") => {
  const text = describeEndCallError(reason, error)
  settleEndRequest({confirmed: false, reason, error: text})
  dockedCall.update(call =>
    call && call.id === callId ? {...call, endState: "unconfirmed", endError: text} : call,
  )
}

const setEndState = (callId: string, endState: DockedCall["endState"]) => {
  dockedCall.update(call =>
    call && call.id === callId ? {...call, endState, endError: undefined} : call,
  )
}

const sameRoom = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export type DockedCallEndRequest = {
  communityAddress: string
  widgetLineId: string
  room: string
  startedAt?: number
  /** Required for widget close requests: only the current owner may End. */
  ownerId?: string
  /** Verifies, before anything is forwarded, that the viewer moderates the community. */
  verifyModerator?: () => Promise<boolean>
}

/**
 * Checked before forwarding: the request must come from the widget line (and,
 * for close requests, the owner) bound to the docked call and name its exact
 * room (and startedAt when both are known).
 */
const isAuthorizedEndRequest = (call: DockedCall, request: DockedCallEndRequest) =>
  call.status === "active" &&
  Boolean(request.communityAddress) &&
  call.communityAddress === request.communityAddress &&
  call.widgetLineId === request.widgetLineId &&
  (request.ownerId === undefined || owner?.id === request.ownerId) &&
  Boolean(request.room) &&
  sameRoom(request.room, call.room) &&
  !(request.startedAt && call.startedAt && request.startedAt !== call.startedAt)

const postEndCall = (call: DockedCall): Promise<DockedCallEndResult> => {
  if (!callFrameWindow) {
    return Promise.resolve({
      confirmed: false,
      reason: "not_connected",
      error: describeEndCallError("not_connected"),
    })
  }

  const requestId = randomId()
  try {
    // Strict target origin: only the docked HiveTalk origin can receive it. The
    // room is required by HiveTalk for a silent (unconfirmed-dialog) End.
    callFrameWindow.postMessage(
      {
        type: "budabit-community-call:endCall",
        room: call.room,
        ...(call.startedAt ? {startedAt: call.startedAt} : {}),
        requestId,
      },
      call.origin,
    )
  } catch {
    return Promise.resolve({
      confirmed: false,
      reason: "not_connected",
      error: describeEndCallError("not_connected"),
    })
  }

  cancelListingRenewal()
  settleEndRequest({
    confirmed: false,
    reason: "cancelled",
    error: describeEndCallError("cancelled"),
  })
  setEndState(call.id, "pending")
  setDockedCallExpanded(true)

  return new Promise(resolve => {
    endRequest = {
      callId: call.id,
      requestId,
      waiters: [resolve],
      timer: setTimeout(() => {
        // No confirmation: keep the media and let the moderator retry or leave.
        if (endRequest?.requestId === requestId) failEndRequest(call.id, "timeout")
      }, END_CALL_CONFIRM_TIMEOUT_MS),
    }
  })
}

const endNotAuthorized = (reason = "not_authorized"): DockedCallEndResult => ({
  confirmed: false,
  reason,
  error: describeEndCallError(reason),
})

/**
 * A moderator ended the call from BudaBit. Ask the docked HiveTalk call to end
 * server-side for everyone; resolves with the SFU's confirmation or the reason
 * it was not confirmed. The dock closes only on confirmation.
 */
export const endDockedCallOnServer = async (
  request: DockedCallEndRequest,
): Promise<DockedCallEndResult> => {
  const call = get(dockedCall)
  if (!call || !callFrameWindow) return endNotAuthorized("not_joined")
  if (!isAuthorizedEndRequest(call, request)) return endNotAuthorized()
  if (endRequest?.callId === call.id) {
    const pending = endRequest
    return new Promise(resolve => pending.waiters.push(resolve))
  }

  // Keep the frame while verifying, so the widget's own close cannot race it,
  // and stop listing renewal before anything else.
  verifyingEndForId = call.id
  cancelListingRenewal()
  const verified = request.verifyModerator ? await request.verifyModerator() : true
  const current = get(dockedCall)
  if (verifyingEndForId === call.id) verifyingEndForId = ""
  if (!current || current.id !== call.id) return endNotAuthorized("not_joined")
  if (endRequest?.callId === call.id) {
    const pending = endRequest
    return new Promise(resolve => pending.waiters.push(resolve))
  }

  if (!verified || !isAuthorizedEndRequest(current, request)) {
    if (ownerRequestedClose) closeDockedCall("host", false)
    return endNotAuthorized(verified ? "not_authorized" : "not_moderator")
  }

  return postEndCall(current)
}

/** Whether the viewer may End the docked call for everyone (bridge-verified moderator). */
export const isDockedCallModerator = async () => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  if (!call || !runtime) return false

  return canExtensionViewerModerateCommunity(makeDockExtension(call, runtime))
}

/**
 * "End for everyone" from the dock itself (host UI, the user's own click), for the
 * docked call only and independent of whether the call widget is mounted. Goes
 * through the same SFU-confirmed path; the moderator role is re-verified first.
 */
export const endDockedCallFromDock = async (): Promise<DockedCallEndResult> => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  if (!call || !runtime || call.status !== "active") return endNotAuthorized("not_joined")

  return endDockedCallOnServer({
    communityAddress: call.communityAddress,
    widgetLineId: call.widgetLineId,
    room: call.room,
    startedAt: call.startedAt,
    verifyModerator: () => canExtensionViewerModerateCommunity(makeDockExtension(call, runtime)),
  })
}

/** Retry an unconfirmed End from the dock (the viewer must still moderate). */
export const retryDockedCallEnd = async () => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  if (!call || call.endState !== "unconfirmed" || endRequest || !runtime) return

  const verified = await canExtensionViewerModerateCommunity(makeDockExtension(call, runtime))
  const current = get(dockedCall)
  if (!current || current.id !== call.id || endRequest) return
  if (!verified) {
    failEndRequest(call.id, "not_moderator")
    return
  }

  void postEndCall(current)
}

export type DockedCallEndedMessage = {
  room?: string
  startedAt?: number
  endedAt?: number
  endedBy?: string
  endedByPubkey?: string
  endedBySelf?: boolean
  message?: string
}

const readPositiveInteger = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined

const readText = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined

/** HiveTalk reported `budabit-community-call:ended` for the docked room. */
export const parseDockedCallEndedMessage = (data: unknown): DockedCallEndedMessage | undefined => {
  const call = get(dockedCall)
  if (!call || !data || typeof data !== "object") return undefined
  const message = data as Record<string, unknown>
  if (message.type !== "budabit-community-call:ended") return undefined
  if (message.confirmedBySfu === false) return undefined
  if (typeof message.room === "string" && message.room && !sameRoom(message.room, call.room)) {
    return undefined
  }
  const startedAt = readPositiveInteger(message.startedAt)
  if (startedAt && call.startedAt && startedAt !== call.startedAt) return undefined

  const endedBySelf =
    typeof message.initiatedBySelf === "boolean"
      ? message.initiatedBySelf
      : typeof message.endedBySelf === "boolean"
        ? message.endedBySelf
        : undefined

  return {
    room: call.room,
    ...(startedAt || call.startedAt ? {startedAt: startedAt || call.startedAt} : {}),
    ...(readPositiveInteger(message.endedAt)
      ? {endedAt: readPositiveInteger(message.endedAt)}
      : {}),
    ...(readText(message.endedBy) ? {endedBy: readText(message.endedBy)} : {}),
    ...(readText(message.endedByPubkey) ? {endedByPubkey: readText(message.endedByPubkey)} : {}),
    ...(endedBySelf !== undefined ? {endedBySelf} : {}),
    ...(readText(message.message) ? {message: readText(message.message)} : {}),
  }
}

/**
 * HiveTalk's `budabit-community-call:endCallAck`, matched to the pending request
 * by requestId (when present) and to the docked room. Returns the confirmed
 * detail, or undefined (ignored, or a refusal now shown in the dock).
 */
export const handleDockedCallEndAck = (data: unknown): DockedCallEndedMessage | undefined => {
  const call = get(dockedCall)
  if (!call || !data || typeof data !== "object") return undefined
  const message = data as Record<string, unknown>
  if (message.type !== "budabit-community-call:endCallAck") return undefined
  if (!endRequest || endRequest.callId !== call.id) return undefined
  if (typeof message.requestId === "string" && message.requestId !== endRequest.requestId) {
    return undefined
  }
  if (typeof message.room === "string" && message.room && !sameRoom(message.room, call.room)) {
    return undefined
  }

  if (message.ok !== true) {
    failEndRequest(call.id, readText(message.reason) || "sfu_error", readText(message.error))
    return undefined
  }

  const startedAt = readPositiveInteger(message.startedAt) || call.startedAt
  return {
    room: call.room,
    ...(startedAt ? {startedAt} : {}),
    ...(readPositiveInteger(message.endedAt)
      ? {endedAt: readPositiveInteger(message.endedAt)}
      : {}),
    ...(readText(message.endedBy) ? {endedBy: readText(message.endedBy)} : {}),
    endedBySelf: true,
    ...(readText(message.message) ? {message: readText(message.message)} : {}),
  }
}

let lastFreshTicketRequestAt = 0
const FRESH_TICKET_REQUEST_DEDUPE_MS = 5_000

const requestFreshTicketFromOwner = (call: DockedCall, reason: string) => {
  const now = Date.now()
  if (pendingTicket || now - lastFreshTicketRequestAt < FRESH_TICKET_REQUEST_DEDUPE_MS) return
  lastFreshTicketRequestAt = now
  owner?.requestFreshTicket?.(call.room, {
    ...(call.startedAt ? {startedAt: call.startedAt} : {}),
    reason,
  })
}

/**
 * HiveTalk's `budabit-community-call:rejoinRequired`: a non-recovered full
 * rejoin needs a fresh single-use ticket. Ask the surviving owner through the
 * same `ui:embeddedFrameReady` path (never for anonymous sessions).
 */
export const handleDockedCallRejoinRequired = (data: unknown) => {
  const call = get(dockedCall)
  if (!call || !data || typeof data !== "object") return
  const message = data as Record<string, unknown>
  if (message.type !== "budabit-community-call:rejoinRequired") return
  if (typeof message.room === "string" && message.room && !sameRoom(message.room, call.room)) {
    return
  }
  if (message.hadVerifiedIdentity === false) return

  requestFreshTicketFromOwner(call, readText(message.reason) || "rejoin_required")
}

/**
 * The SFU ended the docked call (confirmed). Close the dock, relay to the
 * widget, and, if this viewer moderates, finalize the discovery listing once:
 * publish an End for the exact (room, startedAt) unless one already exists.
 * This runs independently of the (now closed) media frame.
 */
export const finishDockedCallEnded = (detail: DockedCallEndedMessage) => {
  const call = get(dockedCall)
  if (!call) return

  if (endRequest?.callId === call.id) {
    settleEndRequest({
      confirmed: true,
      room: call.room,
      ...(detail.startedAt ? {startedAt: detail.startedAt} : {}),
      ...(detail.endedAt ? {endedAt: detail.endedAt} : {}),
      ...(detail.endedBy ? {endedBy: detail.endedBy} : {}),
      ...(detail.message ? {message: detail.message} : {}),
    })
  }
  const runtime = runtimeContext
  // A mounted owner widget publishes the listing End itself (once, after this
  // confirmation). Only without one does the host finalize, and only for the
  // moderator whose End it was.
  const widgetFinalizes = Boolean(owner)
  closeDockedCall("ended_by_moderator", true, {room: call.room, ...detail})
  if (!widgetFinalizes && detail.endedBySelf !== false && runtime && call.startedAt) {
    void finalizeEndedListing(call, runtime)
  }
}

const finalizedCallIds = new Set<string>()
const FINALIZE_DELAY_MS = 1_500
const FINALIZE_JITTER_MS = 3_000

const finalizeEndedListing = async (call: DockedCall, runtime: CommunityWidgetRuntimeContext) => {
  if (finalizedCallIds.has(call.id) || !call.startedAt || !call.pubkey) return
  finalizedCallIds.add(call.id)

  const ext = makeDockExtension(call, runtime)
  if (!(await canExtensionViewerModerateCommunity(ext))) return

  // Let the ending widget's own End land first; the bridge then treats ours as
  // an already-present End (no duplicate).
  await new Promise(resolve =>
    setTimeout(resolve, FINALIZE_DELAY_MS + Math.random() * FINALIZE_JITTER_MS),
  )

  const handler = getBridgeHandler("community:publishSharedConfig")
  const descriptors = getRuntimeDescriptors(runtime)
  if (!handler || descriptors.length === 0) return

  try {
    const result = await handler(
      {
        namespace: CALL_CONFIG_NAMESPACE,
        key: CALL_CONFIG_KEY,
        descriptors,
        config: {
          status: "ended",
          room: call.room,
          startedAt: call.startedAt,
          endedAt: Math.floor(Date.now() / 1000),
          endedBy: call.pubkey,
        },
      },
      ext,
    )
    if (result?.error) throw new Error(String(result.error))
  } catch {
    onListingFinalizeFailed?.()
  }
}

let onListingFinalizeFailed: (() => void) | undefined

/** Surfaced when the SFU ended the call but its community listing could not be updated. */
export const setListingFinalizeFailedHandler = (handler: (() => void) | undefined) => {
  onListingFinalizeFailed = handler
}

/** WidgetFrame unmounted: the call stays docked, but nobody is notified on close. */
export const detachDockedCallOwner = (ownerId: string) => {
  if (owner?.id === ownerId) owner = undefined
}

export const updateDockedCallRuntimeContext = (
  communityAddress: string,
  widgetLineId: string,
  nextRuntimeContext: CommunityWidgetRuntimeContext | undefined,
) => {
  const call = get(dockedCall)
  if (
    !call ||
    !nextRuntimeContext ||
    call.communityAddress !== communityAddress ||
    call.widgetLineId !== widgetLineId
  ) {
    return
  }

  runtimeContext = nextRuntimeContext
}

export const getDockedCall = (communityAddress: string, widgetLineId: string) => {
  const call = get(dockedCall)
  return call && call.communityAddress === communityAddress && call.widgetLineId === widgetLineId
    ? {room: call.room, ...(call.startedAt ? {startedAt: call.startedAt} : {})}
    : undefined
}

export const setDockedCallExpanded = (expanded: boolean) => {
  dockedCall.update(call => (call ? {...call, expanded} : call))
}

const getRuntimeDescriptors = (runtime: CommunityWidgetRuntimeContext) => {
  const byKey = new Map<string, {kind: number; subtype?: string}>()

  for (const section of runtime.communityContext?.sections || []) {
    for (const entry of section.kinds || []) {
      if (!Number.isFinite(entry.kind)) continue
      const kind = Math.floor(entry.kind)
      byKey.set(
        `${kind}:${entry.subtype || ""}`,
        entry.subtype ? {kind, subtype: entry.subtype} : {kind},
      )
    }
  }

  return Array.from(byKey.values())
}

const makeDockExtension = (
  call: DockedCall,
  runtime: CommunityWidgetRuntimeContext,
): LoadedWidgetExtension => ({
  type: "widget",
  id: call.widgetLineId,
  widget: call.widget,
  origin: call.origin,
  communityRuntimeContext: runtime,
  getJoinedCall: () => ({
    room: call.room,
    ...(call.startedAt ? {startedAt: call.startedAt} : {}),
  }),
})

export type DockedCallListingEnd = {room: string; startedAt: number; endedBy?: string}

/**
 * Reads the docked call's own listing record (the bridge selects by the exact
 * joined room/startedAt and never substitutes another call), so an End is
 * observed even while the call widget is not mounted. Learns the session's
 * startedAt from its live record. Resolves only for an End that matches the
 * exact joined (room, startedAt); anything else never tears down media.
 */
type DockedCallListing = {callId: string; eventId: string; config: Record<string, any>}

/** Reads the docked call's own listing record (exact joined room/startedAt). */
const readDockedCallListing = async (): Promise<DockedCallListing | undefined> => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  const handler = getBridgeHandler("community:querySharedConfig")
  if (!call || !runtime || !handler) return undefined

  const descriptors = getRuntimeDescriptors(runtime)
  if (descriptors.length === 0) return undefined

  try {
    const result = await handler(
      {namespace: CALL_CONFIG_NAMESPACE, key: CALL_CONFIG_KEY, descriptors, limit: 100},
      makeDockExtension(call, runtime),
    )
    const current = get(dockedCall)
    const config = result?.config
    if (!current || current.id !== call.id || !config || typeof config !== "object") {
      return undefined
    }
    if (typeof config.room !== "string" || !sameRoom(config.room, current.room)) return undefined

    const startedAt = Number.isSafeInteger(config.startedAt) ? Number(config.startedAt) : 0
    if (config.status === "live" && startedAt && !current.startedAt) {
      dockedCall.update(value => (value?.id === current.id ? {...value, startedAt} : value))
    } else if (!current.startedAt || startedAt !== current.startedAt) {
      return undefined
    }

    return {callId: current.id, eventId: String(result?.event?.id || ""), config}
  } catch {
    return undefined
  }
}

export const checkDockedCallEnded = async (): Promise<DockedCallListingEnd | undefined> => {
  const listing = await readDockedCallListing()
  const call = get(dockedCall)
  if (!listing || !call || listing.callId !== call.id || !call.startedAt) return undefined

  if (listing.config.status === "live") {
    noteLiveListing(listing)
    return undefined
  }
  if (listing.config.status !== "ended") return undefined

  return {
    room: call.room,
    startedAt: call.startedAt,
    ...(typeof listing.config.endedBy === "string" && listing.config.endedBy
      ? {endedBy: listing.config.endedBy}
      : {}),
  }
}

/**
 * Listing renewal while docked (one scheduler per docked call, owned by the
 * host so it survives route changes and widget unmounts). Like the widget, it
 * re-publishes the same live listing with immutable startedAt and
 * expiresAt = now + 4h, due 30-20 minutes before expiry, skipping when a
 * fresher listing is already visible. It never runs once an End was requested
 * and rechecks the exact live (room, startedAt) right before publishing; the
 * bridge serializes it with End and rejects it if that End already exists.
 */
const LISTING_TTL_SECONDS = 4 * 60 * 60
const RENEW_LEAD_SECONDS = 30 * 60
const RENEW_JITTER_SECONDS = 10 * 60
const RENEW_RETRY_SECONDS = 2 * 60

type RenewalState = {
  callId: string
  expiresAt: number
  dueAt: number
  retryAfter: number
  inFlight: boolean
}

let renewal: RenewalState | undefined

const nowSeconds = () => Math.floor(Date.now() / 1000)

const cancelListingRenewal = () => {
  renewal = undefined
}

function noteLiveListing(listing: DockedCallListing) {
  const expiresAt = Number(listing.config.expiresAt)
  if (!Number.isSafeInteger(expiresAt)) return
  if (renewal?.callId === listing.callId && renewal.expiresAt === expiresAt) return

  renewal = {
    callId: listing.callId,
    expiresAt,
    dueAt: expiresAt - RENEW_LEAD_SECONDS + Math.floor(Math.random() * RENEW_JITTER_SECONDS),
    retryAfter: renewal?.callId === listing.callId ? renewal.retryAfter : 0,
    inFlight: false,
  }
}

const isRenewalBlocked = (call: DockedCall | undefined, callId: string) =>
  !call ||
  call.id !== callId ||
  call.status !== "active" ||
  Boolean(call.endState) ||
  endRequest?.callId === callId ||
  verifyingEndForId === callId ||
  !call.hostManagesRenewal ||
  renewal?.callId !== callId

export const maybeRenewDockedCallListing = async () => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  const state = renewal
  const now = nowSeconds()
  if (!call || !runtime || !call.startedAt || !state || state.callId !== call.id) return
  if (!CALL_RENEWAL_ENABLED || !call.hostManagesRenewal) return
  if (state.inFlight || now < Math.max(state.dueAt, state.retryAfter)) return
  if (isRenewalBlocked(call, state.callId)) return

  state.inFlight = true
  try {
    const ext = makeDockExtension(call, runtime)
    if (!(await canExtensionViewerModerateCommunity(ext))) {
      state.retryAfter = nowSeconds() + RENEW_RETRY_SECONDS
      return
    }

    // Recheck the exact live session immediately before publishing.
    const listing = await readDockedCallListing()
    if (isRenewalBlocked(get(dockedCall), state.callId)) return
    if (!listing || listing.config.status !== "live" || !listing.eventId) return
    const expiresAt = Number(listing.config.expiresAt)
    if (Number.isSafeInteger(expiresAt) && expiresAt > nowSeconds() + RENEW_LEAD_SECONDS) {
      noteLiveListing(listing)
      return
    }

    const handler = getBridgeHandler("community:publishSharedConfig")
    const descriptors = getRuntimeDescriptors(runtime)
    if (!handler || descriptors.length === 0) return

    const result = await handler(
      {
        namespace: CALL_CONFIG_NAMESPACE,
        key: CALL_CONFIG_KEY,
        descriptors,
        config: {...listing.config, expiresAt: nowSeconds() + LISTING_TTL_SECONDS},
        expectedRevision: listing.eventId,
      },
      ext,
    )
    if (result?.error) {
      if (result.code === "CALL_ENDED") cancelListingRenewal()
      else if (renewal?.callId === state.callId) {
        renewal.retryAfter = nowSeconds() + RENEW_RETRY_SECONDS
      }
    }
  } finally {
    state.inFlight = false
  }
}
