import {get, writable} from "svelte/store"
import type {
  CommunityWidgetRuntimeContext,
  LoadedWidgetExtension,
  SmartWidgetEvent,
  WidgetEmbeddedFrameRequest,
} from "@app/extensions/types"
import {getBridgeHandler} from "@app/extensions/host-capabilities"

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
}

type DockedCallOwner = {
  id: string
  notifyClosed: (reason: DockedCallCloseReason, detail?: DockedCallCloseDetail) => void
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
  if (!pendingTicket) return

  if (postTicket(pendingTicket.value)) pendingTicket = undefined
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
  probeNonce = ""
  clearStatusTimer()
  clearEndingTimer()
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
    owner = {id: ownerId, notifyClosed}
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

  owner = {id: ownerId, notifyClosed}
  runtimeContext = nextRuntimeContext
  callFrameWindow = null
  frameReady = false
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
  if (call && endingCallId === call.id) {
    // The widget leaves right after its End; keep the frame briefly so the
    // endCall request reaches HiveTalk (its `ended` message closes the dock).
    ownerRequestedClose = true
    return
  }

  closeDockedCall("host", false)
}

const END_CALL_GRACE_MS = 3_000

let endingCallId = ""
let endingTimer: ReturnType<typeof setTimeout> | undefined
let ownerRequestedClose = false
/** endCall is posted at most once per docked call (widget request + publish hook). */
let endCallSentForId = ""

function clearEndingTimer() {
  if (endingTimer) clearTimeout(endingTimer)
  endingTimer = undefined
  endingCallId = ""
  ownerRequestedClose = false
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

/**
 * A moderator ended the call from BudaBit. Also end the docked HiveTalk call
 * server-side, so it takes effect at once instead of via the listing.
 */
export const endDockedCallOnServer = async (request: DockedCallEndRequest) => {
  const call = get(dockedCall)
  if (!call || !callFrameWindow || !isAuthorizedEndRequest(call, request)) return false
  if (endCallSentForId === call.id) return true

  // Keep the frame while verifying, so the widget's own close cannot race it.
  endingCallId = call.id
  if (request.verifyModerator && !(await request.verifyModerator())) {
    const closeAfter = ownerRequestedClose
    clearEndingTimer()
    if (closeAfter && get(dockedCall)?.id === call.id) closeDockedCall("host", false)
    return false
  }

  const current = get(dockedCall)
  if (!current || current.id !== call.id || !callFrameWindow) return false
  if (!isAuthorizedEndRequest(current, request) || endCallSentForId === call.id) {
    return endCallSentForId === call.id
  }

  try {
    // Strict target origin: only the docked HiveTalk origin can receive it.
    callFrameWindow.postMessage(
      {type: "budabit-community-call:endCall", room: call.room},
      call.origin,
    )
  } catch {
    return false
  }

  endCallSentForId = call.id
  const closeRequested = ownerRequestedClose
  clearEndingTimer()
  endingCallId = call.id
  ownerRequestedClose = closeRequested
  endingTimer = setTimeout(() => {
    endingTimer = undefined
    // A widget that asked to close already left; otherwise tell it.
    if (get(dockedCall)?.id === endingCallId) closeDockedCall("host", !ownerRequestedClose)
    endingCallId = ""
  }, END_CALL_GRACE_MS)

  return true
}

/** HiveTalk reported `budabit-community-call:ended` for the docked call. */
export const isDockedCallEndedMessage = (data: unknown) => {
  const call = get(dockedCall)
  if (!call || !data || typeof data !== "object") return false
  const message = data as {type?: unknown; room?: unknown}
  if (message.type !== "budabit-community-call:ended") return false

  return typeof message.room !== "string" || !message.room || sameRoom(message.room, call.room)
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

export type DockedCallListingEnd = {room: string; startedAt: number; endedBy?: string}

/**
 * Reads the docked call's own listing record (the bridge selects by the exact
 * joined room/startedAt and never substitutes another call), so an End is
 * observed even while the call widget is not mounted. Learns the session's
 * startedAt from its live record. Resolves only for an End that matches the
 * exact joined (room, startedAt); anything else never tears down media.
 */
export const checkDockedCallEnded = async (): Promise<DockedCallListingEnd | undefined> => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  const handler = getBridgeHandler("community:querySharedConfig")
  if (!call || !runtime || !handler) return undefined

  const descriptors = getRuntimeDescriptors(runtime)
  if (descriptors.length === 0) return undefined

  const ext: LoadedWidgetExtension = {
    type: "widget",
    id: call.widgetLineId,
    widget: call.widget,
    origin: call.origin,
    communityRuntimeContext: runtime,
    getJoinedCall: () => ({
      room: call.room,
      ...(call.startedAt ? {startedAt: call.startedAt} : {}),
    }),
  }

  try {
    const result = await handler(
      {
        namespace: CALL_CONFIG_NAMESPACE,
        key: CALL_CONFIG_KEY,
        descriptors,
        limit: 100,
      },
      ext,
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
      return undefined
    }
    if (config.status !== "ended" || !current.startedAt || startedAt !== current.startedAt) {
      return undefined
    }

    return {
      room: current.room,
      startedAt,
      ...(typeof config.endedBy === "string" && config.endedBy ? {endedBy: config.endedBy} : {}),
    }
  } catch {
    return undefined
  }
}
