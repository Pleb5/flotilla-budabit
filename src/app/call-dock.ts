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

export type DockedCallCloseReason = "user" | "host"

export type DockedCall = {
  /** Unique per opened call frame. */
  id: string
  /** Call identity: frame origin + room. */
  key: string
  url: string
  origin: string
  host: string
  room: string
  title?: string
  allow: string
  communityAddress: string
  pubkey: string
  widgetLineId: string
  widget: SmartWidgetEvent
  expanded: boolean
}

type DockedCallOwner = {
  id: string
  notifyClosed: (reason: DockedCallCloseReason) => void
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
  notifyClosed: (reason: DockedCallCloseReason) => void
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

export const closeDockedCall = (reason: DockedCallCloseReason = "host", notifyOwner = true) => {
  const call = get(dockedCall)
  if (!call) return

  const currentOwner = owner
  owner = undefined
  runtimeContext = undefined
  callFrameWindow = null
  pendingTicket = undefined
  frameReady = false
  dockedCall.set(undefined)
  if (notifyOwner) currentOwner?.notifyClosed(reason)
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

  if (current && current.key === key && current.communityAddress === communityAddress) {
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

  if (current) closeDockedCall("host")

  owner = {id: ownerId, notifyClosed}
  runtimeContext = nextRuntimeContext
  callFrameWindow = null
  frameReady = false
  pendingTicket = request.authTicket ? {value: request.authTicket, postedOnLoad: false} : undefined
  nextCallId += 1
  dockedCall.set({
    id: `call-${Date.now()}-${nextCallId}`,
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
  })
}

/** A widget asked to close its call frame. Ignore stale requests from other frames. */
export const closeDockedCallFromOwner = (ownerId: string) => {
  if (owner?.id !== ownerId) return

  closeDockedCall("host", false)
}

/** WidgetFrame unmounted: the call stays docked, but nobody is notified on close. */
export const detachDockedCallOwner = (ownerId: string) => {
  if (owner?.id === ownerId) owner = undefined
}

export const updateDockedCallRuntimeContext = (
  communityAddress: string,
  nextRuntimeContext: CommunityWidgetRuntimeContext | undefined,
) => {
  const call = get(dockedCall)
  if (!call || !nextRuntimeContext || call.communityAddress !== communityAddress) return

  runtimeContext = nextRuntimeContext
}

export const getDockedCallRoom = (communityAddress: string) => {
  const call = get(dockedCall)
  return call && call.communityAddress === communityAddress ? call.room : undefined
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

/**
 * Reads the community's active-call config on behalf of the docked call, so an
 * End is observed even while the call widget is not mounted (another route).
 * The joined room is passed so the bridge returns that room's own newest
 * record. Resolves true only for an authoritative "ended" record.
 */
export const checkDockedCallEnded = async () => {
  const call = get(dockedCall)
  const runtime = runtimeContext
  const handler = getBridgeHandler("community:querySharedConfig")
  if (!call || !runtime || !handler) return false

  const descriptors = getRuntimeDescriptors(runtime)
  if (descriptors.length === 0) return false

  const ext: LoadedWidgetExtension = {
    type: "widget",
    id: call.widgetLineId,
    widget: call.widget,
    origin: call.origin,
    communityRuntimeContext: runtime,
    getJoinedCallRoom: () => call.room,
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
    if (!current || current.id !== call.id) return false

    return result?.config?.status === "ended"
  } catch {
    return false
  }
}
