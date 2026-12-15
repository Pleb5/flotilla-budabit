import {get, writable} from "svelte/store"
import type {
  CommunityWidgetRuntimeContext,
  LoadedWidgetExtension,
  SmartWidgetEvent,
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

export type DockedCallCloseReason = "user" | "host" | "ended_by_moderator"

/** Optional details relayed to the widget with `ui:embeddedFrameClosed`. */
export type DockedCallCloseDetail = {room?: string; endedBy?: string; message?: string}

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
}

type DockedCallOwner = {
  id: string
  notifyClosed: (reason: DockedCallCloseReason, detail?: DockedCallCloseDetail) => void
  /** Ask the owning widget for a fresh single-use ticket (`ui:embeddedFrameReady`). */
  requestFreshTicket?: (room: string) => void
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
  requestFreshTicket?: (room: string) => void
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
  owner?.requestFreshTicket?.(call.room)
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
  if (notifyOwner) currentOwner?.notifyClosed(reason, detail)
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
}: OpenDockedCallOptions) => {
  const parsed = new URL(request.url)
  const key = getCallKey(request.url)
  const current = get(dockedCall)
  const sameCall =
    current &&
    current.key === key &&
    current.communityAddress === communityAddress &&
    current.widgetLineId === widgetLineId

  if (request.authOnly) {
    // Fresh ticket for the running frame: only from its current owner, never opens.
    if (!sameCall || owner?.id !== ownerId || !request.authTicket) {
      throw rejectCallControl("No matching docked call for this widget")
    }
    pendingTicket = {value: request.authTicket, postedOnLoad: false}
    if (frameReady && postTicket(request.authTicket)) pendingTicket = undefined
    return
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
    dockedCall.set({...current, title: request.title || current.title, expanded: true})
    if (request.authTicket) {
      // A fresh ticket for the already-running call document: deliver it now if
      // that document is listening, otherwise on its next load/ready.
      pendingTicket = {value: request.authTicket, postedOnLoad: false}
      if (frameReady && postTicket(request.authTicket)) pendingTicket = undefined
    }
    return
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
    title: request.title,
    allow,
    communityAddress,
    pubkey,
    widgetLineId,
    widget,
    expanded: true,
    status: "checking",
  })
  checkOtherTabs(id, key)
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
 * An End request is confirmed only by HiveTalk's `budabit-community-call:ended`
 * for the docked room (or, forward compatible, an `endCallResult` with ok).
 * Without confirmation the frame is never torn down: the dock shows
 * "End not confirmed" with Retry and Leave. Only pending/confirmed requests are
 * deduplicated; a failed or unconfirmed one can be retried.
 */
const END_CALL_CONFIRM_TIMEOUT_MS = 10_000

type EndRequestState = {callId: string; requestId: string; timer?: ReturnType<typeof setTimeout>}

let endRequest: EndRequestState | undefined
let verifyingEndForId = ""
let ownerRequestedClose = false

function clearEndRequest() {
  if (endRequest?.timer) clearTimeout(endRequest.timer)
  endRequest = undefined
  verifyingEndForId = ""
  ownerRequestedClose = false
}

const setEndState = (callId: string, endState: DockedCall["endState"]) => {
  dockedCall.update(call => (call && call.id === callId ? {...call, endState} : call))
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

const postEndCall = (call: DockedCall) => {
  if (!callFrameWindow) return false

  const requestId = randomId()
  try {
    // Strict target origin: only the docked HiveTalk origin can receive it.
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
    return false
  }

  cancelListingRenewal()
  if (endRequest?.timer) clearTimeout(endRequest.timer)
  endRequest = {
    callId: call.id,
    requestId,
    timer: setTimeout(() => {
      if (endRequest?.requestId !== requestId) return
      endRequest = undefined
      // No confirmation: keep the media and let the moderator retry or leave.
      setEndState(call.id, "unconfirmed")
    }, END_CALL_CONFIRM_TIMEOUT_MS),
  }
  setEndState(call.id, "pending")
  return true
}

/**
 * A moderator ended the call from BudaBit. Ask the docked HiveTalk call to end
 * server-side for everyone; the dock closes only on the SFU's confirmation.
 */
export const endDockedCallOnServer = async (request: DockedCallEndRequest) => {
  const call = get(dockedCall)
  if (!call || !callFrameWindow || !isAuthorizedEndRequest(call, request)) return false
  if (endRequest?.callId === call.id) return true

  // Keep the frame while verifying, so the widget's own close cannot race it,
  // and stop listing renewal before anything else.
  verifyingEndForId = call.id
  cancelListingRenewal()
  const verified = request.verifyModerator ? await request.verifyModerator() : true
  const current = get(dockedCall)
  if (verifyingEndForId === call.id) verifyingEndForId = ""
  if (!current || current.id !== call.id) return false
  if (endRequest?.callId === call.id) return true

  if (!verified || !isAuthorizedEndRequest(current, request) || !postEndCall(current)) {
    if (ownerRequestedClose && !endRequest) closeDockedCall("host", false)
    return false
  }

  return true
}

/** Retry an unconfirmed End from the dock (the viewer must still moderate). */
export const retryDockedCallEnd = async () => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  if (!call || call.endState !== "unconfirmed" || endRequest || !runtime) return false

  const verified = await canExtensionViewerModerateCommunity(makeDockExtension(call, runtime))
  const current = get(dockedCall)
  if (!verified || !current || current.id !== call.id || endRequest) return false

  return postEndCall(current)
}

export type DockedCallEndedMessage = {room?: string; endedBy?: string; message?: string}

/** HiveTalk reported `budabit-community-call:ended` for the docked room. */
export const parseDockedCallEndedMessage = (data: unknown): DockedCallEndedMessage | undefined => {
  const call = get(dockedCall)
  if (!call || !data || typeof data !== "object") return undefined
  const message = data as Record<string, unknown>
  if (message.type !== "budabit-community-call:ended") return undefined
  if (typeof message.room === "string" && message.room && !sameRoom(message.room, call.room)) {
    return undefined
  }

  return {
    ...(typeof message.room === "string" && message.room ? {room: message.room} : {}),
    ...(typeof message.endedBy === "string" && message.endedBy ? {endedBy: message.endedBy} : {}),
    ...(typeof message.message === "string" && message.message ? {message: message.message} : {}),
  }
}

/** Forward compatible SFU acknowledgement: `budabit-community-call:endCallResult`. */
export const handleDockedCallEndResult = (data: unknown) => {
  const call = get(dockedCall)
  if (!call || !data || typeof data !== "object") return "ignored" as const
  const message = data as Record<string, unknown>
  if (message.type !== "budabit-community-call:endCallResult") return "ignored" as const
  if (!endRequest || endRequest.callId !== call.id) return "ignored" as const
  if (typeof message.requestId === "string" && message.requestId !== endRequest.requestId) {
    return "ignored" as const
  }
  if (message.ok === true) return "confirmed" as const

  clearTimeout(endRequest.timer)
  endRequest = undefined
  setEndState(call.id, "unconfirmed")
  return "failed" as const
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

  const runtime = runtimeContext
  closeDockedCall("ended_by_moderator", true, {room: call.room, ...detail})
  if (runtime && call.startedAt) void finalizeEndedListing(call, runtime)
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
  renewal?.callId !== callId

export const maybeRenewDockedCallListing = async () => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  const state = renewal
  const now = nowSeconds()
  if (!call || !runtime || !call.startedAt || !state || state.callId !== call.id) return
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
