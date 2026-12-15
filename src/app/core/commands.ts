import * as nip19 from "nostr-tools/nip19"
import {get} from "svelte/store"
import {recordFileUpload} from "./attachment-file-events"
import {
  first,
  sha256,
  randomId,
  uniq,
  parseJson,
  simpleCache,
  normalizeUrl,
  now,
} from "@welshman/lib"
import {Nip01Signer} from "@welshman/signer"
import type {UploadTask} from "@welshman/editor"
import type {TrustedEvent, EventContent, EventTemplate} from "@welshman/util"
import {
  DELETE,
  REPORT,
  PROFILE,
  RELAYS,
  FOLLOWS,
  REACTION,
  COMMENT,
  APP_DATA,
  isSignedEvent,
  makeEvent,
  normalizeRelayUrl,
  isRelayUrl,
  makeList,
  getTag,
  getListTags,
  getRelayTags,
  toNostrURI,
  RelayMode,
  getAddress,
  getTagValue,
  getTagValues,
  uploadBlob,
  canUploadBlob,
  encryptFile,
  isPublishedProfile,
  editProfile,
  createProfile,
  prep,
  uniqTags,
  MESSAGING_RELAYS,
} from "@welshman/util"
import {Pool} from "@welshman/net"
import {Router} from "@welshman/router"
import {
  pubkey,
  signer,
  session,
  repository,
  tracker,
  publishThunk,
  tagEvent,
  tagEventForReaction,
  dropSession,
  tagEventForComment,
  getPubkeyRelays,
  userMessagingRelayList,
  userRelayList,
  userBlossomServerList,
} from "@welshman/app"
import {GIT_REPO_ANNOUNCEMENT, GIT_REPO_STATE} from "@nostr-git/core/events"
import {compressFile} from "@lib/html"
import {kv, db} from "@app/core/storage"
import type {SettingsValues} from "@app/core/state"
import {
  SETTINGS,
  INDEXER_RELAYS,
  DEFAULT_BLOSSOM_SERVERS,
  SMART_WIDGET_RELAYS,
  userSettingsValues,
  getSetting,
  normalizeSettingsValues,
} from "@app/core/state"
import {DM_KIND, getMessagingRelayHints} from "@app/core/dm"
import {
  extensionSettings,
  disableDefaultExtension,
  enableDefaultExtension,
  getInstalledExtensions,
  isExtensionEnabled,
  isDefaultExtension,
  normalizeWidgetInstallSource,
  syncExtensionSettingsNow,
  type WidgetInstallSource,
} from "@app/extensions/settings"
import {extensionRegistry, parseSmartWidget} from "@app/extensions/registry"
import {getWidgetLineId} from "@app/extensions/widget-identity"
import {
  buildWidgetUpdate,
  getWidgetUpdateFilter,
  getWidgetUpdateRelays,
  type WidgetUpdate,
} from "@app/extensions/widget-updates"
import {shouldPreloadWidgetRuntime} from "@app/extensions/widget-runtime"
import {request} from "@welshman/net"
import type {SmartWidgetEvent} from "@app/extensions/types"
import {activeRepoClass} from "@app/core/git-state"
import {clearCashuWalletStorage} from "@app/core/cashu"
import {clearDeletionCache} from "@app/core/foreground-deletions"
import {terminateGitWorker} from "@app/core/worker-singleton"
import {terminateSharedWorkerManager} from "@app/core/worker-manager-singleton"
import {clearUnlockedLocalKeySecrets} from "@app/core/session-storage"
import {clearAllComposerDrafts} from "@app/util/drafts"
import {deleteIndexedDB} from "@lib/util"
import {getQuoteEventTags} from "@app/util/git-quote"
import {getEventRelayHints, makeEventNevent} from "@app/util/event-links"
import {makeBudabitBlossomAuthEvent, makeBudabitBlossomAuthHeader} from "@app/util/blossom-auth"
import {
  activeExactCommunityDefinition,
  activeUserCommunityBlossomRefs,
  clearActiveCommunityState,
  clearCommunityBootstrapCache,
} from "@app/core/community-state"
import {getProfileCommunityRelays, getUserDataPublishRelays} from "@app/core/community-relays"
import {normalizeRelays} from "@app/core/community"
import {
  buildGitHubIdentityUpdate,
  IDENTITY_KIND,
  selectIdentityEvent,
  type ProfileValues,
} from "@app/util/profile-identity"
import {
  getNextReplacementCreatedAt,
  publishAndVerifyProfileEvent,
  publishAndVerifyCommunityEvent,
} from "@app/core/community-publish"
import {payNwcInvoice} from "@app/core/nwc"
import {
  blossomDashboardState,
  blossomSettings,
  buildBlossomInitialUploadTargets,
  chooseBlossomInitialUploadPlan,
  createBlossomMirrorJobs,
  normalizeBlossomSettings,
  rememberBlossomUpload,
  updateBlossomUploadRecord,
  type BlossomBlobDescriptor,
  type BlossomMirrorJob,
  type BlossomServerCapability,
  type BlossomServerTarget,
  type BlossomSettings,
  type BlossomInitialUploadPlan,
  type BlossomUploadStage,
  type BlossomUploadContext,
} from "@app/core/blossom"
import {requireRepoPublicationScope} from "@app/core/repo-publication"
import {
  clearPublicationOperations,
  PublicationCapacityError,
  publicationOperations,
  startPublication,
  type PublicationHandle,
} from "@app/core/publication-operations"
import {
  getReactionEventReference,
  getReactionOperationSemanticKey,
  getReactionTargetReference,
} from "@app/core/reaction-operations"
import {pushToast} from "@app/util/toast"

// Utils

const SMART_WIDGET_KIND = 30033
const WIDGET_UPDATE_CHECK_TIMEOUT_MS = 8_000

const preloadWidgetRuntime = async (widget: SmartWidgetEvent | undefined) => {
  if (widget && shouldPreloadWidgetRuntime(widget)) {
    try {
      await extensionRegistry.loadWidget(widget)
    } catch (e) {
      console.warn("Failed to load widget", getWidgetLineId(widget), e)
    }
  }
}

export const uninstallExtension = async (id: string) => {
  if (isDefaultExtension(id)) {
    throw new Error("Default extensions can be disabled, but not uninstalled")
  }

  // Unload runtime if present
  await extensionRegistry.unloadExtension(id)

  extensionSettings.update(s => {
    const widget = {...(s.installed?.widget || {})}
    const widgetInstallSources = {...(s.widgetInstallSources || {})}
    delete widget[id]
    delete widgetInstallSources[id]
    return {
      ...s,
      installed: {
        widget,
        legacy: s.installed?.legacy,
      },
      enabled: s.enabled.filter(e => e !== id),
      widgetInstallSources,
    }
  })
  await syncExtensionSettingsNow()
}

export const installWidgetFromEvent = async (event: TrustedEvent, source?: WidgetInstallSource) => {
  const widget = parseSmartWidget(event)
  const id = getWidgetLineId(widget)
  extensionRegistry.registerWidget(widget)
  const normalizedSource = normalizeWidgetInstallSource(source)
  extensionSettings.update(s => ({
    ...s,
    // Sync installation and enablement together so a relay echo cannot restore
    // an intermediate installed-but-disabled snapshot.
    enabled: s.enabled.includes(id) ? s.enabled : [...s.enabled, id],
    disabledDefaultIds: (s.disabledDefaultIds || []).filter(disabledId => disabledId !== id),
    installed: {
      widget: {...(s.installed?.widget || {}), [id]: widget},
      legacy: s.installed?.legacy,
    },
    widgetInstallSources: normalizedSource
      ? {...(s.widgetInstallSources || {}), [id]: normalizedSource}
      : s.widgetInstallSources || {},
  }))
  await syncExtensionSettingsNow()
  await preloadWidgetRuntime(widget)
  return widget
}

export const installWidgetByNaddr = async (naddr: string) => {
  const decoded = nip19.decode(naddr)
  if (decoded.type !== "naddr") throw new Error("Invalid naddr")
  const data = decoded.data as nip19.AddressPointer
  const relays = data.relays?.length ? data.relays : SMART_WIDGET_RELAYS
  const kind = data.kind || SMART_WIDGET_KIND
  const filters = [{kinds: [kind], authors: [data.pubkey], "#d": [data.identifier], limit: 1}]
  try {
    await request({relays, filters, autoClose: true})
  } catch (e) {
    console.warn("Widget fetch error", e)
  }
  const events = repository.query(filters)
  if (!events.length) {
    throw new Error("Widget not found")
  }
  return installWidgetFromEvent(events[0] as TrustedEvent, {naddr, relays})
}

const mergeWidgetInstallSource = (
  current: WidgetInstallSource | undefined,
  source: WidgetInstallSource | undefined,
) => {
  const normalizedSource = normalizeWidgetInstallSource(source)

  if (!normalizedSource) return current

  return normalizeWidgetInstallSource({
    naddr: normalizedSource.naddr || current?.naddr,
    relays: [...(current?.relays || []), ...(normalizedSource.relays || [])],
  })
}

export const checkForWidgetUpdate = async (id: string): Promise<WidgetUpdate | null> => {
  const settings = get(extensionSettings)
  const installed = getInstalledExtensions().widget[id]

  if (!installed) return null

  const filter = getWidgetUpdateFilter(installed)
  if (!filter) return null

  const relays = getWidgetUpdateRelays({
    source: settings.widgetInstallSources?.[id],
    fallbackRelays: uniq([...SMART_WIDGET_RELAYS, ...INDEXER_RELAYS]),
  })
  if (relays.length === 0) return null

  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined
  let fetchedEvents: TrustedEvent[] = []

  try {
    const events = await Promise.race([
      request({relays, filters: [filter], autoClose: true, signal: controller.signal}),
      new Promise<TrustedEvent[]>(resolve => {
        timeout = setTimeout(() => {
          controller.abort()
          resolve([])
        }, WIDGET_UPDATE_CHECK_TIMEOUT_MS)
      }),
    ])
    fetchedEvents = Array.isArray(events) ? events : []
  } catch (e) {
    console.warn("Widget update check errored", e)
  } finally {
    if (timeout) clearTimeout(timeout)
  }

  const candidates: SmartWidgetEvent[] = []
  const cacheFilter = {...filter, limit: undefined}

  for (const event of [...fetchedEvents, ...repository.query([cacheFilter])]) {
    try {
      candidates.push(parseSmartWidget(event))
    } catch {
      // Ignore malformed update candidates.
    }
  }

  return buildWidgetUpdate({installed, candidates, relays})
}

export const refreshWidget = async (
  id: string,
  newWidget: SmartWidgetEvent,
  source?: WidgetInstallSource,
) => {
  if (getWidgetLineId(newWidget) !== id) {
    throw new Error("Widget update identifier mismatch")
  }

  const wasEnabled = isExtensionEnabled(id)

  if (wasEnabled) {
    await extensionRegistry.unloadExtension(id)
  }

  extensionSettings.update(s => {
    const widgetInstallSources = s.widgetInstallSources || {}
    const mergedSource = mergeWidgetInstallSource(widgetInstallSources[id], source)

    return {
      ...s,
      installed: {
        widget: {...(s.installed?.widget || {}), [id]: newWidget},
        legacy: s.installed?.legacy,
      },
      widgetInstallSources: mergedSource
        ? {...widgetInstallSources, [id]: mergedSource}
        : widgetInstallSources,
    }
  })
  await syncExtensionSettingsNow()

  if (wasEnabled && shouldPreloadWidgetRuntime(newWidget)) {
    await extensionRegistry.loadWidget(newWidget)
  }

  return newWidget
}

export const discoverSmartWidgets = async (): Promise<SmartWidgetEvent[]> => {
  const relays = uniq([...SMART_WIDGET_RELAYS, ...INDEXER_RELAYS])
  const filters = [{kinds: [SMART_WIDGET_KIND], limit: 200}]

  try {
    await request({relays, filters, autoClose: true})
  } catch (e) {
    console.warn("Smart widget discovery errored:", e)
  }

  const events = repository.query([{kinds: [SMART_WIDGET_KIND]}])
  const widgets: SmartWidgetEvent[] = []

  for (const ev of events) {
    try {
      widgets.push(parseSmartWidget(ev))
    } catch (_e) {
      // ignore malformed widget
    }
  }

  // Deduplicate by widget line, keeping the newest version
  const byId = new Map<string, SmartWidgetEvent>()
  for (const widget of widgets) {
    const id = getWidgetLineId(widget)
    const existing = byId.get(id)
    if (
      !existing ||
      (widget.created_at && existing.created_at && widget.created_at > existing.created_at)
    ) {
      byId.set(id, widget)
    }
  }

  return Array.from(byId.values())
}

export const enableExtension = async (id: string) => {
  if (isDefaultExtension(id)) {
    enableDefaultExtension(id)
  } else {
    // Persist enabled flag
    extensionSettings.update(s => ({
      ...s,
      enabled: s.enabled.includes(id) ? s.enabled : [...s.enabled, id],
    }))
  }
  await syncExtensionSettingsNow()

  // Load the extension iframe/runtime
  const installed = getInstalledExtensions()
  const widget = installed.widget[id]

  await preloadWidgetRuntime(widget)
}

export const disableExtension = async (id: string) => {
  // Unload runtime
  await extensionRegistry.unloadExtension(id)

  if (isDefaultExtension(id)) {
    disableDefaultExtension(id)
  } else {
    extensionSettings.update(s => ({
      ...s,
      enabled: s.enabled.filter(e => e !== id),
    }))
  }
  await syncExtensionSettingsNow()
}

export const getPubkeyHints = (pubkey: string) => {
  const relays = getPubkeyRelays(pubkey, RelayMode.Write)
  const hints = relays.length ? relays : INDEXER_RELAYS

  return hints
}

const tagEventForShareQuote = (event: TrustedEvent, relays: string[]) =>
  getQuoteEventTags({id: event.id, author: event.pubkey, relays})

const tagsAreEqual = (a: string[], b: string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index])

export const prependParent = (
  parent: TrustedEvent | undefined,
  {content, tags}: EventContent,
  {relays = []}: {relays?: string[]} = {},
) => {
  if (parent) {
    const relayHints = getEventRelayHints(parent, {relays})
    const nevent = makeEventNevent(parent, {relays: relayHints})
    const quoteTags = tagEventForShareQuote(parent, relayHints).filter(
      quoteTag => !tags.some(tag => tagsAreEqual(tag, quoteTag)),
    )

    tags = [...tags, ...quoteTags]
    content = toNostrURI(nevent) + "\n\n" + content
  }

  return {content, tags}
}

// Log out

const bestEffortWithTimeout = async (
  operation: Promise<unknown>,
  label: string,
  timeoutMs: number,
) => {
  let timeout: ReturnType<typeof setTimeout> | null = null
  let done = false

  const finish = (resolve: () => void) => {
    if (done) return
    done = true
    if (timeout) {
      clearTimeout(timeout)
      timeout = null
    }
    resolve()
  }

  await new Promise<void>(resolve => {
    timeout = setTimeout(() => {
      console.warn(`[logout] ${label} timed out after ${timeoutMs}ms`)
      finish(resolve)
    }, timeoutMs)

    operation
      .catch(error => {
        console.warn(`[logout] ${label} failed`, error)
      })
      .finally(() => finish(resolve))
  })
}

export const logout = async () => {
  const $pubkey = pubkey.get()

  try {
    const repo = get(activeRepoClass)
    repo?.dispose?.()
  } catch (error) {
    console.warn("[logout] Failed to dispose active repo", error)
  } finally {
    activeRepoClass.set(undefined)
  }

  // Git workers hold IndexedDB connections for the repository and cache
  // databases. Terminate both worker entry points before requesting deletes,
  // otherwise Android browsers can leave a blocked delete queued across the
  // reload that follows logout.
  try {
    terminateSharedWorkerManager()
  } catch (error) {
    console.warn("[logout] Failed to terminate shared git worker manager", error)
  }

  try {
    terminateGitWorker()
  } catch (error) {
    console.warn("[logout] Failed to terminate git worker", error)
  }

  clearPublicationOperations()
  if ($pubkey) dropSession($pubkey)

  clearActiveCommunityState()
  clearCommunityBootstrapCache()
  Pool.get().clear()

  clearUnlockedLocalKeySecrets()
  clearAllComposerDrafts()
  localStorage.clear()

  await bestEffortWithTimeout(kv.clear(), "Preferences clear", 2500)
  await bestEffortWithTimeout(db.clear(), "Main IndexedDB clear", 3000)
  await bestEffortWithTimeout(clearDeletionCache(), "Deletion cache clear", 2500)
  const {clearRepositoryCache} = await import("@app/core/repo-cache")
  await bestEffortWithTimeout(clearRepositoryCache(), "Repository cache clear", 3000)
  await bestEffortWithTimeout(clearCashuWalletStorage(), "Cashu wallet cleanup", 2500)
  await bestEffortWithTimeout(nostrGitLogoutCleanup(), "Nostr-Git DB cleanup", 2000)

  // Session-sync callbacks may have queued writes before kv.clear(). Make the
  // final operation synchronous so stale session or wallet keys cannot be
  // resurrected immediately before the page reloads.
  localStorage.clear()
}

export async function nostrGitLogoutCleanup(): Promise<void> {
  try {
    await Promise.all([
      deleteIndexedDB("nostr-git"),
      deleteIndexedDB("nostr-git-cache"),
      deleteIndexedDB("nostr-git-natural-cache"),
    ])
  } catch (err) {
    console.error("Nostr-Git IndexedDB cleanup failed", err)
  }
}

// Synchronization

export const broadcastUserData = async (relays: string[]) => {
  const authors = [pubkey.get()!]
  const kinds = [RELAYS, MESSAGING_RELAYS, FOLLOWS, PROFILE]
  const events = repository.query([{kinds, authors}])

  for (const event of events) {
    if (isSignedEvent(event)) {
      await publishThunk({event, relays}).complete
    }
  }
}

// List updates

export const setRelayPolicy = (url: string, read: boolean, write: boolean) => {
  url = normalizeRelayUrl(url)
  const list = get(userRelayList) || makeList({kind: RELAYS})
  const tags = getRelayTags(getListTags(list)).filter(t => normalizeRelayUrl(t[1]) !== url)

  if (read && write) {
    tags.push(["r", url])
  } else if (read) {
    tags.push(["r", url, "read"])
  } else if (write) {
    tags.push(["r", url, "write"])
  }

  return publishThunk({
    event: makeEvent(list.kind, {tags}),
    relays: getUserDataPublishRelays([
      url,
      ...INDEXER_RELAYS,
      ...Router.get().FromUser().getUrls(),
    ]),
  })
}

export const setMessagingRelayPolicy = (url: string, enabled: boolean) => {
  url = normalizeRelayUrl(url)
  const list = get(userMessagingRelayList) || makeList({kind: MESSAGING_RELAYS})
  const relayTags = getRelayTags(getListTags(list))
  const hasRelay = relayTags.some(t => normalizeRelayUrl(t[1]) === url)

  // Only update messaging policies if they already exist or we're adding them
  if (enabled || hasRelay) {
    const tags = relayTags.filter(t => normalizeRelayUrl(t[1]) !== url)

    if (enabled) {
      tags.push(["relay", url])
    }

    return publishThunk({
      event: makeEvent(list.kind, {tags}),
      relays: getUserDataPublishRelays([...INDEXER_RELAYS, ...Router.get().FromUser().getUrls()]),
    })
  }
}

// Deletions

export type DeleteParams = {
  event: TrustedEvent
  tags?: string[][]
  created_at?: number
  repoAddress?: string
}

type PublishBehavior = {
  optimistic?: boolean
}

const getRepoAddressForDelete = (event: TrustedEvent) => {
  const repoTag = getTagValue("repo", event.tags)
  if (repoTag) return repoTag
  const addressTag = getTagValue("a", event.tags)
  if (addressTag && addressTag.startsWith(`${GIT_REPO_ANNOUNCEMENT}:`)) {
    return addressTag
  }
  const repoRefTag = (event.tags || []).find(
    tag => tag[0] === "q" && tag[1]?.startsWith(`${GIT_REPO_ANNOUNCEMENT}:`),
  )?.[1]
  if (repoRefTag) return repoRefTag
  if (event.kind === GIT_REPO_ANNOUNCEMENT) {
    try {
      return getAddress(event)
    } catch {
      return ""
    }
  }
  if (event.kind === GIT_REPO_STATE) {
    const identifier = getTagValue("d", event.tags)
    return identifier ? `${GIT_REPO_ANNOUNCEMENT}:${event.pubkey}:${identifier}` : ""
  }
  return ""
}

const cloneTag = (tag: string[]) => [...tag]

const sanitizePublishTags = (tags: string[][] = []) =>
  tags.filter(tag => tag[0] !== "-").map(cloneTag)

export const makeDelete = ({event, tags = [], created_at, repoAddress}: DeleteParams) => {
  const thisTags = [["k", String(event.kind)], ...tagEvent(event), ...sanitizePublishTags(tags)]
  const scopedRepoAddress = repoAddress || getRepoAddressForDelete(event)
  if (scopedRepoAddress) {
    thisTags.push(["repo", scopedRepoAddress])
  }
  const groupTag = getTag("h", event.tags)

  if (groupTag) {
    thisTags.push(cloneTag(groupTag))
  }

  return makeEvent(DELETE, {
    tags: uniqTags(thisTags),
    created_at: Math.max(created_at ?? Math.floor(Date.now() / 1000), event.created_at + 1),
  })
}

export const makeExactEventDelete = ({event, tags = [], created_at, repoAddress}: DeleteParams) => {
  const thisTags = [
    ["k", String(event.kind)],
    ["e", event.id],
    ...sanitizePublishTags(tags).filter(tag => tag[0] !== "a"),
  ]
  const scopedRepoAddress = repoAddress || getRepoAddressForDelete(event)
  if (scopedRepoAddress) {
    thisTags.push(["repo", scopedRepoAddress])
  }
  const groupTag = getTag("h", event.tags)
  if (groupTag) {
    thisTags.push(cloneTag(groupTag))
  }

  return makeEvent(DELETE, {
    tags: uniqTags(thisTags),
    created_at: Math.max(created_at ?? Math.floor(Date.now() / 1000), event.created_at + 1),
  })
}

const logDeleteDebug = ({
  deleteEvent,
  targetEvent,
  relays,
}: {
  deleteEvent: TrustedEvent
  targetEvent: TrustedEvent
  relays: string[]
}) => {
  const targetAddress = (() => {
    try {
      return getAddress(targetEvent)
    } catch {
      return ""
    }
  })()

  console.info("[budabit][delete-debug]", {
    relays,
    deleteEvent: {
      id: deleteEvent.id,
      kind: deleteEvent.kind,
      pubkey: deleteEvent.pubkey,
      created_at: deleteEvent.created_at,
      tags: deleteEvent.tags,
    },
    targetEvent: {
      id: targetEvent.id,
      kind: targetEvent.kind,
      pubkey: targetEvent.pubkey,
      created_at: targetEvent.created_at,
      address: targetAddress,
      tags: targetEvent.tags,
    },
    targetDeletedLocally: (repository as any).isDeleted?.(targetEvent) ?? false,
  })
}

const sanitizeDeleteRelays = (relays: string[]) =>
  uniq(
    (relays || [])
      .map(relay => {
        try {
          return normalizeRelayUrl(relay)
        } catch {
          return ""
        }
      })
      .filter(isRelayUrl),
  )

const requireScopedPublishRelays = (relays: string[]) => {
  const normalizedRelays = sanitizeDeleteRelays(relays)

  if (normalizedRelays.length === 0) {
    throw new Error("No valid scoped publish relays were provided.")
  }

  return normalizedRelays
}

export const publishDelete = ({
  relays,
  repoAddress,
  optimistic,
  ...params
}: DeleteParams & {relays: string[]; repoAddress?: string} & PublishBehavior) => {
  const publishRelays = repoAddress
    ? requireRepoPublicationScope({event: params.event, relays, repoAddress})
    : requireScopedPublishRelays(relays)
  const thunk = publishThunk({
    event: makeDelete({...params, ...(repoAddress ? {repoAddress} : {})}),
    relays: publishRelays,
    optimistic,
  })

  logDeleteDebug({
    deleteEvent: thunk.event as TrustedEvent,
    targetEvent: params.event,
    relays: publishRelays,
  })

  return thunk
}

export const getDeleteRelaysForSocialEvent = ({
  url,
  event,
}: {
  url?: string
  event: TrustedEvent
}) => {
  const seenRelays = sanitizeDeleteRelays(Array.from(tracker.getRelays(event.id)))

  if (event.kind === DM_KIND) {
    return sanitizeDeleteRelays([...seenRelays, ...getMessagingRelayHints()])
  }

  const currentRelay = url ? sanitizeDeleteRelays([url]) : []
  const fallbackRelays = [...currentRelay, ...seenRelays]

  return sanitizeDeleteRelays([...fallbackRelays, ...currentRelay, ...seenRelays])
}

export const publishSocialDelete = ({
  url,
  relays,
  repoAddress,
  optimistic,
  ...params
}: DeleteParams & {url?: string; relays?: string[]; repoAddress?: string} & PublishBehavior) =>
  publishDelete({
    ...params,
    repoAddress,
    optimistic,
    relays:
      relays !== undefined
        ? requireScopedPublishRelays(relays)
        : getDeleteRelaysForSocialEvent({url, event: params.event}),
  })

// Reports

export type ReportParams = {
  event: TrustedEvent
  content: string
  reason: string
}

export const makeReport = ({event, reason, content}: ReportParams) => {
  const tags = [
    ["p", event.pubkey],
    ["e", event.id, reason],
  ]

  return makeEvent(REPORT, {content, tags})
}

export const publishReport = ({
  relays,
  repoAddress,
  optimistic,
  event,
  reason,
  content,
}: ReportParams & {relays: string[]; repoAddress?: string} & PublishBehavior) =>
  publishThunk({
    event: makeReport({event, reason, content}),
    optimistic,
    relays: repoAddress
      ? requireRepoPublicationScope({event, relays, repoAddress})
      : requireScopedPublishRelays(relays),
  })

// Reactions

export type ReactionParams = {
  event: TrustedEvent
  content: string
  tags?: string[][]
}

export const makeReaction = ({content, event, tags: paramTags = []}: ReactionParams) => {
  const tags = [...sanitizePublishTags(paramTags), ...tagEventForReaction(event)]
  const groupTag = getTag("h", event.tags)

  if (groupTag) {
    tags.push(cloneTag(groupTag))
  }

  return makeEvent(REACTION, {content, tags})
}

export const publishReaction = ({
  relays,
  repoAddress,
  ...params
}: ReactionParams & {relays: string[]; repoAddress?: string}) => {
  const event = makeReaction(params)
  return publishThunk({
    event,
    relays: repoAddress
      ? requireRepoPublicationScope({event, relays, repoAddress})
      : requireScopedPublishRelays(relays),
  })
}

const getPendingReactionOperation = (semanticKey: string) => {
  const activePubkey = pubkey.get()
  if (!activePubkey) return undefined

  return Array.from(get(publicationOperations).values()).find(
    operation =>
      operation.ownerPubkey === activePubkey &&
      operation.semanticKey === semanticKey &&
      operation.phase === "publishing",
  )
}

const startReactionOperation = ({
  event,
  relays,
  semanticKey,
  label,
}: {
  event: EventTemplate
  relays: string[]
  semanticKey: string
  label: string
}): PublicationHandle | undefined => {
  const pending = getPendingReactionOperation(semanticKey)
  if (pending) {
    return {operationId: pending.operationId, settled: Promise.resolve(pending)}
  }

  try {
    return startPublication({
      event,
      relays,
      label,
      semanticKey,
      preview: "rollback-on-failure",
    })
  } catch (error) {
    if (!(error instanceof PublicationCapacityError)) throw error

    pushToast({theme: "error", message: error.message})
    return undefined
  }
}

export const publishReactionOperation = ({
  relays,
  repoAddress,
  ...params
}: ReactionParams & {relays: string[]; repoAddress?: string}) => {
  const reaction = makeReaction(params)
  const publishRelays = repoAddress
    ? requireRepoPublicationScope({event: reaction, relays, repoAddress})
    : requireScopedPublishRelays(relays)

  return startReactionOperation({
    event: reaction,
    relays: publishRelays,
    semanticKey: getReactionOperationSemanticKey(getReactionEventReference(params.event), reaction),
    label: "Reaction",
  })
}

export const publishReactionDeleteOperation = ({
  reaction,
  targetEvent,
  relays,
  repoAddress,
}: {
  reaction: TrustedEvent
  targetEvent?: TrustedEvent
  relays: string[]
  repoAddress?: string
}) => {
  if (reaction.kind !== REACTION) throw new Error("Reaction deletion requires a reaction event")

  const targetReference = targetEvent
    ? getReactionEventReference(targetEvent)
    : getReactionTargetReference(reaction)
  if (!targetReference) throw new Error("Reaction deletion requires a target event")

  const publishRelays = repoAddress
    ? requireRepoPublicationScope({event: reaction, relays, repoAddress})
    : requireScopedPublishRelays(relays)

  return startReactionOperation({
    event: makeDelete({event: reaction, created_at: Math.max(now(), reaction.created_at + 1)}),
    relays: publishRelays,
    semanticKey: getReactionOperationSemanticKey(targetReference, reaction),
    label: "Remove reaction",
  })
}

// Comments

export type CommentParams = {
  event: TrustedEvent
  content: string
  tags?: string[][]
}

export const makeComment = ({event, content, tags = []}: CommentParams) =>
  makeEvent(COMMENT, {content, tags: [...sanitizePublishTags(tags), ...tagEventForComment(event)]})

export const publishComment = ({
  relays,
  repoAddress,
  ...params
}: CommentParams & {relays: string[]; repoAddress?: string}) => {
  const event = makeComment(params)
  return publishThunk({
    event,
    relays: repoAddress
      ? requireRepoPublicationScope({event, relays, repoAddress})
      : requireScopedPublishRelays(relays),
  })
}

// Settings

export const makeSettings = async (params: Partial<SettingsValues>) => {
  const json = JSON.stringify(normalizeSettingsValues({...get(userSettingsValues), ...params}))
  const content = await signer.get().nip44.encrypt(pubkey.get()!, json)
  const tags = [["d", SETTINGS]]

  return makeEvent(APP_DATA, {content, tags})
}

export const publishSettings = async (params: Partial<SettingsValues>) =>
  publishThunk({
    event: await makeSettings(params),
    relays: getUserDataPublishRelays(Router.get().FromUser().getUrls()),
  })

export const setTrustedRelayMembership = (relays: string[], url: string, enabled: boolean) => {
  const key = normalizeRelayUrl(url)
  const next = relays.filter(relay => {
    try {
      return normalizeRelayUrl(relay) !== key
    } catch {
      return true
    }
  })

  return enabled ? [...next, key] : next
}

export const addTrustedRelay = async (url: string) =>
  publishSettings({
    trusted_relays: setTrustedRelayMembership(getSetting<string[]>("trusted_relays"), url, true),
  })

export const removeTrustedRelay = async (url: string) =>
  publishSettings({
    trusted_relays: setTrustedRelayMembership(getSetting<string[]>("trusted_relays"), url, false),
  })

// Lightning

export const getWebLn = () => (window as any).webln

export const payInvoice = async (invoice: string, msats?: number) => {
  const $session = session.get()

  if (!$session?.wallet) {
    throw new Error("No wallet is connected")
  }

  if ($session.wallet.type === "nwc") {
    const params: {invoice: string; amount?: number} = {invoice}
    if (msats) params.amount = msats
    return payNwcInvoice($session.wallet.info, params)
  } else if ($session.wallet.type === "webln") {
    if (msats) throw new Error("Unable to pay zero invoices with webln")
    return getWebLn()
      .enable()
      .then(() => getWebLn().sendPayment(invoice))
  }
}

// File upload

export const normalizeBlossomUrl = (url: string) => normalizeUrl(url.replace(/^ws/, "http"))

export const normalizeBlossomUrls = (urls: Array<string | undefined | null>) =>
  uniq(
    urls
      .flatMap(url => (url ? [url] : []))
      .map(url => {
        try {
          return normalizeBlossomUrl(url)
        } catch {
          return ""
        }
      })
      .filter(Boolean),
  )

const getBlossomContextServers = (context?: BlossomUploadContext) => {
  const communityAddress = context?.communityAddress
  if (communityAddress) {
    const definition = get(activeExactCommunityDefinition)
    return definition?.pointer.address === communityAddress
      ? normalizeBlossomUrls(definition.blossomServers)
      : []
  }

  return []
}

const usesCommunityBlossomContext = (context?: BlossomUploadContext) =>
  Boolean(context?.communityAddress)

export const fetchHasBlossomSupport = async (url: string) => {
  const server = normalizeBlossomUrl(url)
  const $signer = signer.get() || Nip01Signer.ephemeral()
  const headers: Record<string, string> = {
    "X-Content-Type": "text/plain",
    "X-Content-Length": "1",
    "X-SHA-256": "73cb3858a687a8494ca3323053016282f3dad39d42cf62ca4e79dda2aac7d9ac",
  }

  try {
    const authEvent = await $signer.sign(
      makeBudabitBlossomAuthEvent({
        action: "upload",
        server,
        hashes: [headers["X-SHA-256"]],
      }),
    )
    const res = await canUploadBlob(server, {
      headers: {...headers, Authorization: makeBudabitBlossomAuthHeader(authEvent)},
    })

    return res.status === 200
  } catch (e) {
    if (!String(e).match(/Failed to fetch|NetworkError/)) {
      console.error(e)
    }
  }

  return false
}

export const hasBlossomSupport = simpleCache(([url]: [string]) => fetchHasBlossomSupport(url))

export type GetBlossomServerOptions = {
  url?: string
  mirrorUrls?: string[]
  blossomContext?: BlossomUploadContext
}

export const getPrimaryBlossomServers = (options: GetBlossomServerOptions = {}) => {
  const contextServers = getBlossomContextServers(options.blossomContext)

  if (contextServers.length > 0) {
    return contextServers
  }

  const explicitUrls = usesCommunityBlossomContext(options.blossomContext)
    ? []
    : normalizeBlossomUrls([options.url])

  if (explicitUrls.length > 0) {
    return explicitUrls
  }

  const userUrls = getTagValues("server", getListTags(get(userBlossomServerList)))
  const userServers = normalizeBlossomUrls(userUrls)

  if (userServers.length > 0) {
    return userServers
  }

  const memberCommunityServers = normalizeBlossomUrls(
    get(activeUserCommunityBlossomRefs).flatMap(community => community.blossomServers),
  )

  if (memberCommunityServers.length > 0) {
    return memberCommunityServers
  }

  return normalizeBlossomUrls(DEFAULT_BLOSSOM_SERVERS)
}

export const getBlossomUploadTargets = (options: GetBlossomServerOptions = {}) => {
  const primary = first(getPrimaryBlossomServers(options))!
  const mirrors = usesCommunityBlossomContext(options.blossomContext)
    ? []
    : normalizeBlossomUrls(options.mirrorUrls || []).filter(server => server !== primary)

  return {primary, mirrors}
}

const getPlannerTargets = ({
  options,
  primary,
  mirrors,
}: {
  options: UploadFileOptions
  primary?: string
  mirrors: string[]
}) => {
  if (options.blossomTargets?.length) {
    return [...options.blossomTargets].sort((a, b) => a.priority - b.priority)
  }

  const contextServers = getBlossomContextServers(options.blossomContext)
  const selectedContextServers = contextServers.length
    ? contextServers
    : usesCommunityBlossomContext(options.blossomContext)
      ? []
      : normalizeBlossomUrls([...(options.url ? [primary] : []), ...mirrors])
  const personalServers = normalizeBlossomUrls(
    getTagValues("server", getListTags(get(userBlossomServerList))),
  )

  return buildBlossomInitialUploadTargets({
    selectedContextServers,
    selectedContextLabel:
      options.blossomContext?.label ||
      (usesCommunityBlossomContext(options.blossomContext)
        ? "Current community"
        : "Selected context servers"),
    selectedContextGroup: usesCommunityBlossomContext(options.blossomContext)
      ? "current-community"
      : "manual",
    personalServers,
    memberCommunities: get(activeUserCommunityBlossomRefs),
    lastResortServers: DEFAULT_BLOSSOM_SERVERS,
  })
}

export const getBlossomServer = async (options: GetBlossomServerOptions = {}) => {
  return getBlossomUploadTargets(options).primary
}

export type UploadFileOptions = {
  url?: string
  mirrorUrls?: string[]
  encrypt?: boolean
  maxWidth?: number
  maxHeight?: number
  publicContext?: boolean
  blossomContext?: BlossomUploadContext
  blossomTargets?: BlossomServerTarget[]
  blossomCapabilities?: Record<string, BlossomServerCapability | undefined>
  blossomSettings?: Partial<BlossomSettings>
  onStage?: (stage: BlossomUploadStage) => void
}

export type BlossomMirrorUploadResult = {
  server: string
  ok: boolean
  status?: number
  url?: string
  error?: string
}

export type UploadFileBlobResult = {
  url: string
  sha256: string
  originalSha256?: string
  tags: string[][]
  size?: number
  type?: string
  [key: string]: any
}

export type UploadFileResult = Omit<UploadTask, "result"> & {
  result?: UploadFileBlobResult
  mirrors?: BlossomMirrorUploadResult[]
  uploadId?: string
}

type ReadyBlossomInitialUploadPlan = Extract<BlossomInitialUploadPlan, {status: "ready"}>

const getBlossomUploadHeaders = (file: File, hash: string, contentType = file.type) => {
  const headers: Record<string, string> = {
    "X-SHA-256": hash,
  }

  if (contentType) {
    headers["Content-Type"] = contentType
  }

  return headers
}

const getExpectedContentTypeFromUploadError = (text: string, currentContentType?: string) => {
  const parsed = parseJson(text)
  const messages = [text, parsed?.message, parsed?.reason, parsed?.error].filter(
    (message): message is string => typeof message === "string",
  )

  for (const message of messages) {
    if (!/content-type/i.test(message) || !/expected/i.test(message)) continue

    const match = message.match(
      /expected\s+["']?([a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*)/i,
    )
    const expected = match?.[1]?.toLowerCase()

    if (expected && expected !== currentContentType?.toLowerCase()) return expected
  }

  return undefined
}

const getUploadFailureMessage = (text: string, status: number) => {
  const parsed = parseJson(text)

  return (
    [parsed?.message, parsed?.reason, parsed?.error].find(
      (message): message is string => typeof message === "string" && message.length > 0,
    ) ||
    text ||
    `Failed to upload file (HTTP ${status})`
  )
}

const isRetryableUploadResponse = (response: Response) =>
  response.status === 408 || [500, 502, 503, 504].includes(response.status)

const isRetryableUploadError = (error: unknown) =>
  /failed to fetch|networkerror|network request failed|fetch failed|load failed/i.test(
    getErrorMessage(error),
  )

const getBlossomEndpointUrl = (server: string, endpoint: "media" | "mirror") =>
  `${server.replace(/\/+$/, "")}/${endpoint}`

const getTaskMimeType = (task: Record<string, any>) =>
  typeof task.type === "string"
    ? task.type
    : typeof task.mime_type === "string"
      ? task.mime_type
      : undefined

const getTaskSize = (task: Record<string, any>) => {
  const size = typeof task.size === "string" ? Number(task.size) : task.size

  return typeof size === "number" && Number.isFinite(size) ? size : undefined
}

type BlossomInitialUploadEndpoint = "upload" | "media"

const validateBlossomDescriptor = ({
  endpoint,
  expectedHash,
  expectedSize,
  server,
  value,
}: {
  endpoint: BlossomInitialUploadEndpoint | "mirror"
  expectedHash: string
  expectedSize?: number
  server: string
  value: unknown
}) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Blossom server returned an invalid blob descriptor.")
  }

  const descriptor = value as Record<string, any>
  const descriptorHash = descriptor.sha256
  if (typeof descriptorHash !== "string" || !/^[0-9a-f]{64}$/.test(descriptorHash)) {
    throw new Error("Blossom server returned a descriptor without a valid SHA-256 hash.")
  }

  let descriptorUrl: URL
  let serverUrl: URL
  try {
    descriptorUrl = new URL(descriptor.url)
    serverUrl = new URL(server)
  } catch {
    throw new Error("Blossom server returned a descriptor without a valid URL.")
  }
  if (
    !["http:", "https:"].includes(descriptorUrl.protocol) ||
    descriptorUrl.origin !== serverUrl.origin
  ) {
    throw new Error("Blossom descriptor URL does not belong to the selected server.")
  }
  if (descriptorUrl.username || descriptorUrl.password) {
    throw new Error("Blossom descriptor URL must not contain credentials.")
  }
  if (descriptorUrl.search || descriptorUrl.hash) {
    throw new Error("Blossom descriptor URL must not contain a query string or fragment.")
  }

  let pathname: string
  try {
    pathname = decodeURIComponent(descriptorUrl.pathname)
  } catch {
    throw new Error("Blossom descriptor URL contains an invalid encoded path.")
  }
  if (!new RegExp(`^/${descriptorHash}\\.[A-Za-z0-9][A-Za-z0-9_-]*$`).test(pathname)) {
    throw new Error(
      "Blossom descriptor URL must use the root hash endpoint with a valid extension.",
    )
  }

  if (!Number.isSafeInteger(descriptor.size) || descriptor.size < 0) {
    throw new Error("Blossom server returned a descriptor without a valid size.")
  }
  if (endpoint !== "media" && expectedSize !== undefined && descriptor.size !== expectedSize) {
    throw new Error("Blossom server returned a different size than the uploaded file.")
  }
  if (
    typeof descriptor.type !== "string" ||
    !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+\/[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(descriptor.type)
  ) {
    throw new Error("Blossom server returned a descriptor without a valid content type.")
  }
  if (
    !Number.isSafeInteger(descriptor.uploaded) ||
    descriptor.uploaded < 0 ||
    descriptor.uploaded > Math.floor(Date.now() / 1000) + 300
  ) {
    throw new Error("Blossom server returned a descriptor without a valid upload timestamp.")
  }

  const sha256 = descriptorHash.toLowerCase()
  if (endpoint !== "media" && sha256 !== expectedHash.toLowerCase()) {
    throw new Error("Blossom server returned a different hash than the uploaded file.")
  }

  return {...descriptor, url: descriptorUrl.toString(), sha256}
}

const uploadFileToBlossomServer = async ({
  file,
  hash,
  headers,
  endpoint = "upload",
  server,
}: {
  file: File
  hash: string
  headers: Record<string, string>
  endpoint?: BlossomInitialUploadEndpoint
  server: string
}) => {
  const $signer = signer.get() || Nip01Signer.ephemeral()
  const authTemplate = makeBudabitBlossomAuthEvent({action: endpoint, server, hashes: [hash]})
  const authEvent = await $signer.sign(authTemplate)
  const uploadHeaders = {...headers, Authorization: makeBudabitBlossomAuthHeader(authEvent)}
  const res =
    endpoint === "upload"
      ? await uploadBlob(server, file, {headers: uploadHeaders})
      : await fetch(getBlossomEndpointUrl(server, "media"), {
          method: "PUT",
          headers: uploadHeaders,
          body: file,
        })
  const text = await res.text()

  const parsed = parseJson(text)
  const task = res.ok
    ? validateBlossomDescriptor({
        endpoint,
        expectedHash: hash,
        expectedSize: file.size,
        server,
        value: parsed,
      })
    : parsed || {}

  return {res, text, task}
}

const uploadFileToPlannedBlossomServer = async ({
  file,
  hash,
  plan,
}: {
  file: File
  hash: string
  plan: ReadyBlossomInitialUploadPlan
}) => {
  const uploadServer = plan.canonical.url
  let contentType = file.type
  let headers = getBlossomUploadHeaders(file, hash, contentType)
  let {res, text, task} = await uploadFileToBlossomServer({
    file,
    hash,
    headers,
    endpoint: plan.method,
    server: uploadServer,
  })

  const expectedContentType = !res.ok
    ? getExpectedContentTypeFromUploadError(text, contentType)
    : undefined

  if (expectedContentType) {
    contentType = expectedContentType
    headers = getBlossomUploadHeaders(file, hash, contentType)
    ;({res, text, task} = await uploadFileToBlossomServer({
      file,
      hash,
      headers,
      endpoint: plan.method,
      server: uploadServer,
    }))
  }

  return {contentType, res, text, task, uploadServer}
}

const mirrorBlossomUrlToBlossomServer = async ({
  hash,
  size,
  server,
  url,
}: {
  hash: string
  size?: number
  server: string
  url: string
}) => {
  const $signer = signer.get() || Nip01Signer.ephemeral()
  const authTemplate = makeBudabitBlossomAuthEvent({action: "upload", server, hashes: [hash]})
  const authEvent = await $signer.sign(authTemplate)
  const res = await fetch(getBlossomEndpointUrl(server, "mirror"), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-SHA-256": hash,
      Authorization: makeBudabitBlossomAuthHeader(authEvent),
    },
    body: JSON.stringify({url}),
  })
  const text = await res.text()

  const parsed = parseJson(text)
  const task = res.ok
    ? validateBlossomDescriptor({
        endpoint: "mirror",
        expectedHash: hash,
        expectedSize: size,
        server,
        value: parsed,
      })
    : parsed || {}

  return {res, text, task}
}

const updateBackgroundMirrorJob = (
  uploadId: string,
  jobId: string,
  update: (job: BlossomMirrorJob) => BlossomMirrorJob,
) => {
  const updatedAt = Date.now()

  updateBlossomUploadRecord(uploadId, record => ({
    ...record,
    updatedAt,
    mirrorJobs: record.mirrorJobs.map(job =>
      job.id === jobId ? {...update(job), updatedAt} : job,
    ),
  }))
}

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error || "Unknown error")

const runServerSideMirrorJob = async ({
  canonical,
  job,
}: {
  canonical: BlossomBlobDescriptor
  job: BlossomMirrorJob
}) => {
  const {res, text, task} = await mirrorBlossomUrlToBlossomServer({
    hash: canonical.sha256,
    size: canonical.size,
    server: job.targetUrl,
    url: canonical.url,
  })

  if (!res.ok) {
    throw new Error(text || `Failed to mirror file (HTTP ${res.status})`)
  }

  return task.url
}

const runBrowserUploadMirrorJob = async ({
  canonical,
  file,
  job,
}: {
  canonical: BlossomBlobDescriptor
  file: File
  job: BlossomMirrorJob
}) => {
  const headers = getBlossomUploadHeaders(file, canonical.sha256)
  const {res, text, task} = await uploadFileToBlossomServer({
    file,
    hash: canonical.sha256,
    headers,
    server: job.targetUrl,
  })

  if (!res.ok) {
    throw new Error(text || `Failed to upload mirror file (HTTP ${res.status})`)
  }

  return task.url
}

const runBackgroundMirrorJob = async ({
  canonical,
  exactFile,
  job,
  settings,
  uploadId,
}: {
  canonical: BlossomBlobDescriptor
  exactFile?: File
  job: BlossomMirrorJob
  settings: BlossomSettings
  uploadId: string
}) => {
  updateBackgroundMirrorJob(uploadId, job.id, current => ({
    ...current,
    status: "running",
    attempts: current.attempts + 1,
  }))

  const canBrowserFallback = Boolean(
    exactFile &&
    settings.browserMirrorConsent === "allow" &&
    settings.mirrorMode !== "server-side-only",
  )

  try {
    let resultUrl: string

    if (job.method === "browser-upload") {
      if (!exactFile) throw new Error("Browser-assisted mirroring requires exact canonical bytes.")
      resultUrl = await runBrowserUploadMirrorJob({canonical, file: exactFile, job})
    } else {
      try {
        resultUrl = await runServerSideMirrorJob({canonical, job})
      } catch (error) {
        if (!canBrowserFallback || !exactFile) throw error

        updateBackgroundMirrorJob(uploadId, job.id, current => ({
          ...current,
          method: "browser-upload",
          status: "running",
          lastError: getErrorMessage(error),
        }))
        resultUrl = await runBrowserUploadMirrorJob({canonical, file: exactFile, job})
      }
    }

    updateBackgroundMirrorJob(uploadId, job.id, current => ({
      ...current,
      status: "succeeded",
      resultUrl,
      lastError: undefined,
    }))
  } catch (error) {
    updateBackgroundMirrorJob(uploadId, job.id, current => ({
      ...current,
      status: "failed",
      lastError: getErrorMessage(error),
    }))
  }
}

const runBackgroundMirrorJobs = async ({
  canonical,
  exactFile,
  includeSkipped = false,
  jobs,
  settings,
  uploadId,
}: {
  canonical: BlossomBlobDescriptor
  exactFile?: File
  includeSkipped?: boolean
  jobs: BlossomMirrorJob[]
  settings: BlossomSettings
  uploadId: string
}) => {
  for (const job of jobs) {
    if (
      ["queued", "paused", "failed", ...(includeSkipped ? ["skipped"] : [])].includes(job.status)
    ) {
      await runBackgroundMirrorJob({canonical, exactFile, job, settings, uploadId})
    }
  }
}

const getCanonicalFileForBrowserMirror = async (canonical: BlossomBlobDescriptor) => {
  const response = await fetch(canonical.url)

  if (!response.ok) throw new Error(`Failed to download canonical file (HTTP ${response.status})`)

  const buffer = await response.arrayBuffer()
  const hash = await sha256(buffer)

  if (hash !== canonical.sha256) {
    throw new Error("Downloaded canonical file does not match the expected Blossom hash.")
  }

  return new File([buffer], canonical.sha256, {
    type:
      canonical.type ||
      response.headers.get("content-type")?.split(";")[0] ||
      "application/octet-stream",
  })
}

export const startBlossomMirrorJobs = async ({
  uploadId,
  browserAssist = false,
}: {
  uploadId: string
  browserAssist?: boolean
}) => {
  const record = get(blossomDashboardState).uploads.find(upload => upload.id === uploadId)
  if (!record) return false

  const jobs = record.mirrorJobs.filter(
    job =>
      ["paused", "queued", "failed", "skipped"].includes(job.status) &&
      (browserAssist || job.method === "server-mirror"),
  )

  if (jobs.length === 0) return false

  const settings = normalizeBlossomSettings(get(blossomSettings))
  const runSettings = browserAssist
    ? {...settings, browserMirrorConsent: "allow" as const}
    : {...settings, browserMirrorConsent: "deny" as const, mirrorMode: "server-side-only" as const}
  let exactFile: File | undefined

  if (browserAssist) {
    try {
      exactFile = await getCanonicalFileForBrowserMirror(record.canonical)
    } catch (error) {
      const lastError = getErrorMessage(error)

      for (const job of jobs) {
        if (job.method === "browser-upload") {
          updateBackgroundMirrorJob(uploadId, job.id, current => ({
            ...current,
            status: "failed",
            attempts: current.attempts + 1,
            lastError,
          }))
        }
      }
    }
  }

  const runnableJobs =
    browserAssist && !exactFile ? jobs.filter(job => job.method === "server-mirror") : jobs

  if (runnableJobs.length === 0) return false

  void runBackgroundMirrorJobs({
    canonical: record.canonical,
    exactFile,
    includeSkipped: true,
    jobs: runnableJobs,
    settings: runSettings,
    uploadId,
  })

  return true
}

export const uploadFile = async (
  file: File,
  options: UploadFileOptions = {},
): Promise<UploadFileResult> => {
  const setStage = (stage: BlossomUploadStage) => options.onStage?.(stage)
  const uploadOwner = pubkey.get()

  try {
    setStage("preparing")

    const {name, type} = file
    const originalSize = file.size
    const originalSha256 = options.encrypt ? undefined : await sha256(await file.arrayBuffer())
    const {primary, mirrors: mirrorServers} = getBlossomUploadTargets(options)
    const capabilities = options.blossomCapabilities || get(blossomDashboardState).capabilities
    const settings = normalizeBlossomSettings(options.blossomSettings || get(blossomSettings))
    const plannerTargets = getPlannerTargets({options, primary, mirrors: mirrorServers})
    const uploadTrustGroup = plannerTargets[0]?.group
    const uploadTargets = plannerTargets.filter(target => target.group === uploadTrustGroup)

    setStage("checking-servers")

    const initialPlan = chooseBlossomInitialUploadPlan({
      targets: uploadTargets,
      capabilities,
      settings,
      file: {type, size: file.size},
      encrypted: Boolean(options.encrypt),
      publicContext: options.publicContext ?? true,
    })

    if (initialPlan.status === "blocked") {
      setStage("failed")

      return {
        error:
          initialPlan.reason === "public-encryption-disabled"
            ? "Encrypted Blossom uploads are disabled for public contexts."
            : "No available Blossom upload target.",
      }
    }

    if (initialPlan.useClientCompression) {
      file = await compressFile(file, options)
    }

    const tags: string[][] = []

    if (options.encrypt) {
      const {ciphertext, key, nonce, algorithm} = await encryptFile(file)

      tags.push(
        ["decryption-key", key],
        ["decryption-nonce", nonce],
        ["encryption-algorithm", algorithm],
      )

      file = new File([new Uint8Array(ciphertext)], name, {
        type: "application/octet-stream",
      })
    }

    let hash = await sha256(await file.arrayBuffer())
    const rejectedUploadTargets = new Set<string>()
    let lastFailure = ""
    let pendingPlan: ReadyBlossomInitialUploadPlan | undefined = initialPlan
    let plan!: ReadyBlossomInitialUploadPlan
    let uploadTask!: Record<string, any>
    let contentType = file.type
    let uploadServer = ""

    const fallBackFromMedia = async () => {
      const fallback = chooseBlossomInitialUploadPlan({
        targets: [plan.canonical],
        capabilities,
        settings,
        file: {type: file.type, size: file.size},
        encrypted: Boolean(options.encrypt),
        publicContext: options.publicContext ?? true,
        disableMedia: true,
      })

      if (fallback.status === "blocked") return false
      if (fallback.useClientCompression) {
        file = await compressFile(file, options)
        hash = await sha256(await file.arrayBuffer())
      }
      pendingPlan = fallback
      return true
    }

    while (true) {
      const nextPlan =
        pendingPlan ||
        chooseBlossomInitialUploadPlan({
          targets: uploadTargets.filter(target => !rejectedUploadTargets.has(target.url)),
          capabilities,
          settings,
          file: {type: file.type, size: file.size},
          encrypted: Boolean(options.encrypt),
          publicContext: options.publicContext ?? true,
        })
      pendingPlan = undefined

      if (nextPlan.status === "blocked") {
        setStage("failed")

        if (lastFailure) {
          return {error: `No Blossom upload target succeeded. Last error: ${lastFailure}`}
        }

        return {
          error:
            nextPlan.reason === "public-encryption-disabled"
              ? "Encrypted Blossom uploads are disabled for public contexts."
              : "No available Blossom upload target.",
        }
      }

      plan = nextPlan
      setStage(plan.method === "media" ? "optimizing" : "uploading")

      uploadServer = plan.canonical.url
      let attempt: Awaited<ReturnType<typeof uploadFileToPlannedBlossomServer>>

      try {
        attempt = await uploadFileToPlannedBlossomServer({file, hash, plan})
      } catch (error) {
        if (plan.method === "media" && (await fallBackFromMedia())) continue

        lastFailure = getErrorMessage(error)
        if (!isRetryableUploadError(error)) {
          setStage("failed")
          return {error: lastFailure}
        }
        rejectedUploadTargets.add(uploadServer)
        continue
      }

      contentType = attempt.contentType
      uploadServer = attempt.uploadServer
      uploadTask = attempt.task

      if (attempt.res.ok) break

      const message = getUploadFailureMessage(attempt.text, attempt.res.status)
      if (plan.method === "media" && (await fallBackFromMedia())) {
        continue
      }

      if (!isRetryableUploadResponse(attempt.res)) {
        setStage("failed")
        return {error: message}
      }

      lastFailure = message
      rejectedUploadTargets.add(uploadServer)
    }

    const resultHash = uploadTask.sha256
    const resultType = getTaskMimeType(uploadTask) || contentType || file.type || type
    const resultSize = getTaskSize(uploadTask) ?? file.size
    const {url, ...task} = uploadTask

    const canonical: BlossomBlobDescriptor = {
      url,
      sha256: resultHash,
      size: resultSize,
      type: resultType,
    }
    const mirrorTargets = plannerTargets.filter(
      target =>
        target.url !== plan.canonical.url &&
        target.url !== uploadServer &&
        !rejectedUploadTargets.has(target.url),
    )
    const mirrorJobs = createBlossomMirrorJobs({
      targets: mirrorTargets,
      capabilities,
      settings,
      exactBytesAvailable: plan.method === "upload",
      defer: ["ask", "never"].includes(settings.mirrorMode),
      makeId: () => randomId(),
    })
    const uploadId = randomId()
    const now = Date.now()

    rememberBlossomUpload({
      id: uploadId,
      createdAt: now,
      updatedAt: now,
      context: options.blossomContext || {type: "generic"},
      canonical,
      original: {
        name,
        size: originalSize,
        type,
      },
      optimizationMode: settings.optimizationMode,
      mirrorMode: settings.mirrorMode,
      mirrorJobs,
    })

    if (!["ask", "never"].includes(settings.mirrorMode)) {
      void runBackgroundMirrorJobs({
        canonical,
        exactFile: plan.method === "upload" ? file : undefined,
        jobs: mirrorJobs,
        settings,
        uploadId,
      })
    }

    const result = {
      ...task,
      tags,
      url,
      sha256: resultHash,
      originalSha256,
      size: resultSize,
      type: resultType,
    }
    if (!options.encrypt && uploadOwner && pubkey.get() === uploadOwner) {
      try {
        recordFileUpload(uploadOwner, {
          url,
          sha256: resultHash,
          originalSha256,
          size: resultSize,
          type: resultType,
          name,
        })
      } catch {
        pushToast({
          theme: "warning",
          message: "File uploaded, but its metadata could not be retained for publication.",
        })
      }
    }

    setStage("ready")

    return {result, uploadId}
  } catch (e: any) {
    setStage("failed")
    console.error("Error caught when uploading file:", e)

    return {error: e.toString()}
  }
}

// Update Profile

export const PROFILE_PUBLISH_RETRY_MESSAGE =
  "Please resubmit your profile from the profile page later."

export const getProfilePublishRelays = () => {
  let outboxRelays: string[] = []

  try {
    outboxRelays = Router.get().FromUser().getUrls() || []
  } catch {
    // Profiles can still use indexers or accepted community relays without NIP-65.
  }

  return normalizeRelays([...INDEXER_RELAYS, ...outboxRelays, ...getProfileCommunityRelays()])
}

export const updateProfile = async ({profile, githubIdentity}: ProfileValues) => {
  const $pubkey = pubkey.get()
  const $signer = signer.get()
  const template = isPublishedProfile(profile) ? editProfile(profile) : createProfile(profile)

  if (!$pubkey || !$signer) throw new Error("Log in before publishing your profile.")
  const identityEvents = repository.query([{kinds: [IDENTITY_KIND], authors: [$pubkey]}])
  const currentIdentity = selectIdentityEvent(identityEvents, $pubkey)
  const {profileTags, identityTags} = buildGitHubIdentityUpdate(
    profile,
    githubIdentity,
    currentIdentity,
  )
  template.tags = sanitizePublishTags(profileTags)

  const relays = getProfilePublishRelays()
  if (relays.length === 0) throw new Error("No profile publish relays are configured.")

  const localProfiles = repository.query([{kinds: [PROFILE], authors: [$pubkey]}], {
    shouldSort: false,
  }) as TrustedEvent[]
  const previousProfile = isPublishedProfile(profile) ? profile.event : undefined
  const createdAt = getNextReplacementCreatedAt([previousProfile, ...localProfiles])
  const event = await $signer.sign(prep(template, $pubkey, createdAt))
  const verified = await publishAndVerifyProfileEvent({event, relays})

  repository.publish(verified)

  if (identityTags) {
    try {
      const identityEvent = await $signer.sign(
        prep(
          {
            kind: IDENTITY_KIND,
            content: currentIdentity?.content || "",
            tags: sanitizePublishTags(identityTags),
          },
          $pubkey,
          getNextReplacementCreatedAt(identityEvents),
        ),
      )
      const verifiedIdentity = await publishAndVerifyCommunityEvent({
        event: identityEvent,
        relays,
        label: "GitHub identity",
      })
      repository.publish(verifiedIdentity)
    } catch (error) {
      throw new Error(
        `Profile saved, but the NIP-39 identity event could not be verified. Save again to retry. ${error instanceof Error ? error.message : ""}`,
      )
    }
  }

  return verified
}
