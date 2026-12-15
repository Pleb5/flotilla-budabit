import {repository} from "@welshman/app"
import {now} from "@welshman/lib"
import {DELETE, makeEvent, prep, type Filter, type TrustedEvent} from "@welshman/util"
import {
  getProfileListPubkeys,
  isProfileListDeclined,
  parseAddressRef,
  type CommunityDefinition,
  type CommunityDefinitionProfileListRef,
} from "@app/core/community"
import {
  getOwnerMembershipGrantProfileList,
  makeCommunityGrantEvent,
} from "@app/core/community-admin"
import {findProfileListEvent, getGrantCapability} from "@app/core/community-permissions"
import {
  getCommunityRootPublishRelays,
  getCommunityScopedPublishRelays,
} from "@app/core/community-relays"
import {
  isCommunityAdmin,
  isCommunityPersonBanned,
  type EffectiveCommunityReportState,
} from "@app/core/community-reports"
import {loadCommunityEventsWithStatus} from "@app/core/community-state"
import {
  getCommunityDefinitionUpdateSemanticKey,
  getCommunityMembershipChangeSemanticKey,
} from "@app/core/governance-publication-operations"
import {startPublication} from "@app/core/publication-operations"
import {assertReplaceablePublicationIsCurrent} from "@app/core/replaceable-publication"
import {normalizePubkey} from "@app/util/pubkeys"

export const COMMUNITY_MEMBERSHIP_LIST_UNAVAILABLE_ERROR =
  "The current membership list for this section is still loading or unavailable. Refresh and try again before adding members."

export const COMMUNITY_MEMBERSHIP_LIST_REFRESH_ERROR =
  "Could not load a fresh copy of this section's membership list from the primary community relay. Try again when the relay is reachable."

export const COMMUNITY_MEMBERSHIP_LIST_DECLINED_ERROR =
  "This moderator membership list is marked declined and cannot accept new members. Refresh and try again."

export const COMMUNITY_MEMBERSHIP_LIST_UNMERGEABLE_DELETED_ERROR =
  "The section membership list was deleted or became unavailable before publishing. Refresh and try again."

export const COMMUNITY_MEMBERSHIP_LIST_CHANGED_ERROR =
  "The target membership list for this section changed before publishing. Refresh and try again."

export const COMMUNITY_MEMBERSHIP_LIST_STALE_RELAY_ERROR =
  "The primary community relay returned an older membership list than the version already loaded. Refresh and try again so existing members are not overwritten."

export const COMMUNITY_MEMBERSHIP_LIST_CONFLICT_ERROR =
  "The section membership list changed concurrently before publishing. Refresh and try again."

export const COMMUNITY_MEMBERSHIP_LIST_VERIFY_READ_ERROR =
  "Membership grant was published, but reading back the live membership list from the primary community relay failed. Refresh and verify the section membership list."

export const COMMUNITY_MEMBERSHIP_LIST_VERIFY_MISSING_ERROR =
  "Membership grant was published, but the section membership list could not be found on the primary community relay during read-back verification. Refresh and verify the list before making further changes."

export const COMMUNITY_MEMBERSHIP_LIST_VERIFY_LOST_MEMBERS_ERROR =
  "Membership grant read-back verification failed: existing members are missing from the live section membership list after publishing. Refresh immediately and verify membership."

export const COMMUNITY_MEMBERSHIP_LIST_VERIFY_TARGET_MISSING_ERROR =
  "Membership grant read-back verification failed: the newly added member is missing from the live section membership list after publishing (likely overwritten by a concurrent update). Refresh and try again."

export type CommunityGrantPlanEvent = {
  relays: string[]
  event: ReturnType<typeof makeEvent>
  label: string
  semanticKey: string
  validateRetry?: typeof assertReplaceablePublicationIsCurrent
}

export type CommunityGrantPlanResult = {
  alreadyGranted: boolean
  profileList: CommunityDefinitionProfileListRef
  profileListEvent?: TrustedEvent
  isExistingReferencedList: boolean
  expectedPubkeys: string[]
  grantEvent: CommunityGrantPlanEvent
  definitionUpdateEvent?: CommunityGrantPlanEvent
  events: CommunityGrantPlanEvent[]
}

const inFlightProfileListGrants = new Map<string, Promise<unknown>>()

const serializeProfileListGrant = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
  const previous = inFlightProfileListGrants.get(key) || Promise.resolve()
  const next = previous.catch(() => undefined).then(run)
  const tracked = next.finally(() => {
    if (inFlightProfileListGrants.get(key) === tracked) {
      inFlightProfileListGrants.delete(key)
    }
  })
  inFlightProfileListGrants.set(key, tracked)
  return next
}

export const makeSectionProfileListFilters = (
  refs: CommunityDefinitionProfileListRef[],
): Filter[] =>
  refs.flatMap((ref): Filter[] => {
    const address = parseAddressRef(ref.address)
    if (!address) return []

    return [
      {
        kinds: [address.kind],
        authors: [address.pubkey],
        "#d": [address.identifier],
        limit: 20,
      },
      {
        kinds: [DELETE],
        "#a": [ref.address],
        limit: 200,
      },
    ]
  })

const queryRepositoryProfileListEvents = (
  ref: CommunityDefinitionProfileListRef | undefined,
): TrustedEvent[] => {
  if (!ref) return []
  const filters = makeSectionProfileListFilters([ref])
  if (filters.length === 0) return []
  return repository.query(filters, {shouldSort: false}) as TrustedEvent[]
}

const getCandidateProfileListRef = ({
  definition,
  actor,
  sectionName,
}: {
  definition: CommunityDefinition
  actor: string
  sectionName: string
}): CommunityDefinitionProfileListRef | undefined => {
  const section = definition.sections.find(item => item.name === sectionName)
  if (!section) return undefined

  const actorRef = section.profileLists.find(ref => parseAddressRef(ref.address)?.pubkey === actor)
  if (actorRef) return actorRef

  if (isCommunityAdmin(definition, actor)) {
    return getOwnerMembershipGrantProfileList({
      definition,
      sectionName: section.name,
      relays: getCommunityScopedPublishRelays(definition),
    }).profileList
  }

  return undefined
}

const getLatestSeenCreatedAtForAddress = (
  ref: CommunityDefinitionProfileListRef,
  events: TrustedEvent[],
  extraEvents: Array<TrustedEvent | undefined> = [],
): number | undefined => {
  const parsed = parseAddressRef(ref.address)
  if (!parsed) return undefined

  let maxCreatedAt: number | undefined
  const consider = (event: TrustedEvent | undefined) => {
    if (!event || typeof event.created_at !== "number" || !Number.isFinite(event.created_at)) {
      return
    }
    if (event.kind === parsed.kind && event.pubkey === parsed.pubkey) {
      const dTags = event.tags.filter(tag => tag[0] === "d")
      if (dTags.length === 1 && dTags[0][1] === parsed.identifier) {
        maxCreatedAt =
          maxCreatedAt === undefined ? event.created_at : Math.max(maxCreatedAt, event.created_at)
      }
      return
    }
    if (
      event.kind === DELETE &&
      event.pubkey === parsed.pubkey &&
      event.tags.some(tag => tag[0] === "a" && tag[1] === ref.address)
    ) {
      maxCreatedAt =
        maxCreatedAt === undefined ? event.created_at : Math.max(maxCreatedAt, event.created_at)
    }
  }

  for (const event of events) consider(event)
  for (const event of extraEvents) consider(event)

  return maxCreatedAt
}

const assertBaselineCompatibleWithFreshEvent = ({
  baselineEvent,
  freshEvent,
}: {
  baselineEvent?: TrustedEvent
  freshEvent?: TrustedEvent
}) => {
  if (freshEvent && isProfileListDeclined(freshEvent)) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_DECLINED_ERROR)
  }

  if (!baselineEvent) return

  if (!freshEvent) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_UNMERGEABLE_DELETED_ERROR)
  }

  if (freshEvent.created_at < baselineEvent.created_at) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_STALE_RELAY_ERROR)
  }

  if (freshEvent.created_at === baselineEvent.created_at && freshEvent.id !== baselineEvent.id) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_CONFLICT_ERROR)
  }
}

const assertNoConcurrentLocalListChange = ({
  profileList,
  expectedEvent,
}: {
  profileList: CommunityDefinitionProfileListRef
  expectedEvent?: TrustedEvent
}) => {
  const repoEvents = queryRepositoryProfileListEvents(profileList)
  const repoCurrent = findProfileListEvent(profileList, repoEvents)

  if (expectedEvent) {
    if (!repoCurrent) {
      throw new Error(COMMUNITY_MEMBERSHIP_LIST_UNMERGEABLE_DELETED_ERROR)
    }
    if (
      repoCurrent.created_at > expectedEvent.created_at ||
      (repoCurrent.created_at === expectedEvent.created_at && repoCurrent.id !== expectedEvent.id)
    ) {
      throw new Error(COMMUNITY_MEMBERSHIP_LIST_CONFLICT_ERROR)
    }
    return
  }

  if (repoCurrent) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_CONFLICT_ERROR)
  }
}

export const loadFreshProfileListEventsByRef = async ({
  definition,
  profileList,
  onStatus,
  statusMessage,
  failureMessage = COMMUNITY_MEMBERSHIP_LIST_REFRESH_ERROR,
  signal,
}: {
  definition: CommunityDefinition
  profileList: CommunityDefinitionProfileListRef
  onStatus?: (message: string) => void
  statusMessage?: string
  failureMessage?: string
  signal?: AbortSignal
}): Promise<TrustedEvent[]> => {
  const primaryRelay = getCommunityScopedPublishRelays(definition)[0]
  if (!primaryRelay) {
    throw new Error("Community definition must declare at least one relay.")
  }

  const filters = makeSectionProfileListFilters([profileList])
  if (filters.length === 0) return []

  if (statusMessage) onStatus?.(statusMessage)
  const result = await loadCommunityEventsWithStatus([primaryRelay], filters, {
    authenticate: true,
    settle: "all",
    signal,
  })

  if (!result.complete) {
    throw new Error(failureMessage)
  }

  return result.events
}

export const loadFreshCommunitySectionProfileListEvents = async ({
  definition,
  actorPubkey,
  sectionName,
  onStatus,
  signal,
}: {
  definition: CommunityDefinition
  actorPubkey: string
  sectionName: string
  onStatus?: (message: string) => void
  signal?: AbortSignal
}): Promise<TrustedEvent[]> => {
  const actor = normalizePubkey(actorPubkey)
  if (!actor) throw new Error("Log in before granting access.")

  const section = definition.sections.find(item => item.name === sectionName)
  if (!section) throw new Error(`Section "${sectionName}" was not found in this community.`)

  const communityPublishRelays = getCommunityScopedPublishRelays(definition)
  const primaryRelay = communityPublishRelays[0]
  if (!primaryRelay) {
    throw new Error("Community definition must declare at least one relay.")
  }

  const refsByAddress = new Map<string, CommunityDefinitionProfileListRef>()
  for (const ref of section.profileLists) {
    refsByAddress.set(ref.address, ref)
  }

  if (isCommunityAdmin(definition, actor)) {
    const ownerList = getOwnerMembershipGrantProfileList({
      definition,
      sectionName: section.name,
      relays: communityPublishRelays,
    }).profileList
    if (ownerList && !refsByAddress.has(ownerList.address)) {
      refsByAddress.set(ownerList.address, ownerList)
    }
  }

  const filters = makeSectionProfileListFilters(Array.from(refsByAddress.values()))
  if (filters.length === 0) return []

  onStatus?.("Refreshing membership list from primary relay...")
  const result = await loadCommunityEventsWithStatus([primaryRelay], filters, {
    authenticate: true,
    settle: "all",
    signal,
  })

  if (!result.complete) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_REFRESH_ERROR)
  }

  return result.events
}

export const buildCommunitySectionGrantPlan = ({
  definition,
  actorPubkey,
  targetPubkey,
  sectionName,
  profileListEvents,
  reportState,
  minCreatedAt,
}: {
  definition: CommunityDefinition
  actorPubkey: string
  targetPubkey: string
  sectionName: string
  profileListEvents: TrustedEvent[]
  reportState?: EffectiveCommunityReportState
  minCreatedAt?: number
}): CommunityGrantPlanResult => {
  const actor = normalizePubkey(actorPubkey)
  const target = normalizePubkey(targetPubkey)

  if (!actor) throw new Error("Log in before granting access.")
  if (!target) throw new Error("Enter a valid Nostr npub, nprofile, or hex pubkey.")

  const section = definition.sections.find(item => item.name === sectionName)
  if (!section) throw new Error(`Section "${sectionName}" was not found in this community.`)

  if (target !== definition.ownerPubkey && isCommunityPersonBanned(reportState, target)) {
    throw new Error("This account is currently banned in this community.")
  }

  const capability = getGrantCapability({
    definition,
    userPubkey: actor,
    sectionName: section.name,
    profileListEvents,
    reportState,
  })
  if (!capability.canGrant) {
    const actorRef = section.profileLists.find(
      ref => parseAddressRef(ref.address)?.pubkey === actor,
    )
    const actorEvent = findProfileListEvent(actorRef, profileListEvents)
    if (actorEvent && isProfileListDeclined(actorEvent)) {
      throw new Error(COMMUNITY_MEMBERSHIP_LIST_DECLINED_ERROR)
    }
    throw new Error("You need moderator or owner authority for this section.")
  }

  const communityPublishRelays = getCommunityScopedPublishRelays(definition)
  if (communityPublishRelays.length === 0) {
    throw new Error("Community definition must declare at least one relay.")
  }

  const communityRootPublishRelays = getCommunityRootPublishRelays(
    communityPublishRelays,
    definition.ownerPubkey,
  )

  let profileList = capability.profileList
  let definitionUpdate: ReturnType<typeof getOwnerMembershipGrantProfileList>["definitionUpdate"]

  if (!profileList && isCommunityAdmin(definition, actor)) {
    const ownerGrantProfileList = getOwnerMembershipGrantProfileList({
      definition,
      sectionName: section.name,
      relays: communityPublishRelays,
    })
    profileList = ownerGrantProfileList.profileList
    definitionUpdate = ownerGrantProfileList.definitionUpdate
  }

  if (!profileList) {
    throw new Error("No membership list is available for this section.")
  }

  const isExistingReferencedList =
    !definitionUpdate && section.profileLists.some(ref => ref.address === profileList.address)
  const profileListEvent = findProfileListEvent(profileList, profileListEvents)

  if (profileListEvent && isProfileListDeclined(profileListEvent)) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_DECLINED_ERROR)
  }

  if (isExistingReferencedList && !profileListEvent) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_UNAVAILABLE_ERROR)
  }

  const existingPubkeys = getProfileListPubkeys(profileListEvent)
  const alreadyGranted = existingPubkeys.includes(target)
  const expectedPubkeys = Array.from(new Set([...existingPubkeys, target]))

  const grant = makeCommunityGrantEvent({
    profileList,
    profileListEvent,
    pubkey: target,
  })

  const latestSeenCreatedAt = getLatestSeenCreatedAtForAddress(profileList, profileListEvents, [
    profileListEvent,
  ])
  const floorCreatedAt =
    latestSeenCreatedAt !== undefined && minCreatedAt !== undefined
      ? Math.max(latestSeenCreatedAt + 1, minCreatedAt)
      : latestSeenCreatedAt !== undefined
        ? latestSeenCreatedAt + 1
        : minCreatedAt
  const grantCreatedAt = floorCreatedAt !== undefined ? Math.max(now(), floorCreatedAt) : now()

  const grantEvent: CommunityGrantPlanEvent = {
    relays: communityPublishRelays,
    event: makeEvent(grant.kind, {...grant, created_at: grantCreatedAt}),
    label: "membership grant",
    semanticKey: getCommunityMembershipChangeSemanticKey(profileList.address, target),
    validateRetry: assertReplaceablePublicationIsCurrent,
  }

  let definitionUpdateEvent: CommunityGrantPlanEvent | undefined
  if (definitionUpdate) {
    const definitionCreatedAt = Math.max(now(), definition.event.created_at + 1)
    definitionUpdateEvent = {
      relays: communityRootPublishRelays,
      event: makeEvent(definitionUpdate.kind, {
        ...definitionUpdate,
        created_at: definitionCreatedAt,
      }),
      label: "community definition update",
      semanticKey: getCommunityDefinitionUpdateSemanticKey(definition.pointer.address),
      validateRetry: assertReplaceablePublicationIsCurrent,
    }
  }

  const events: CommunityGrantPlanEvent[] = definitionUpdateEvent
    ? [grantEvent, definitionUpdateEvent]
    : [grantEvent]

  return {
    alreadyGranted,
    profileList,
    profileListEvent,
    isExistingReferencedList,
    expectedPubkeys,
    grantEvent,
    definitionUpdateEvent,
    events,
  }
}

export const prepareCommunitySectionGrantPlan = async ({
  definition,
  actorPubkey,
  targetPubkey,
  sectionName,
  reportState,
  onStatus,
  signal,
}: {
  definition: CommunityDefinition
  actorPubkey: string
  targetPubkey: string
  sectionName: string
  reportState?: EffectiveCommunityReportState
  onStatus?: (message: string) => void
  signal?: AbortSignal
}): Promise<CommunityGrantPlanResult> => {
  const actor = normalizePubkey(actorPubkey)
  const target = normalizePubkey(targetPubkey)

  if (!actor) throw new Error("Log in before granting access.")
  if (!target) throw new Error("Enter a valid Nostr npub, nprofile, or hex pubkey.")

  const freshProfileListEvents = await loadFreshCommunitySectionProfileListEvents({
    definition,
    actorPubkey: actor,
    sectionName,
    onStatus,
    signal,
  })

  return buildCommunitySectionGrantPlan({
    definition,
    actorPubkey: actor,
    targetPubkey: target,
    sectionName,
    profileListEvents: freshProfileListEvents,
    reportState,
  })
}

const publishSingleGrantEvent = async ({
  definition,
  item,
  actorPubkey,
  onStatus,
}: {
  definition: CommunityDefinition
  item: CommunityGrantPlanEvent
  actorPubkey?: string
  onStatus?: (message: string) => void
}) => {
  const actor = actorPubkey ? normalizePubkey(actorPubkey) : ""
  if (actor && item.validateRetry) {
    await item.validateRetry(prep(item.event, actor))
  }

  const requiredRelay = getCommunityScopedPublishRelays(definition)[0]
  onStatus?.(`Publishing ${item.label}...`)
  const operation = startPublication({
    relays: item.relays,
    confirmRelays: requiredRelay ? [requiredRelay] : item.relays,
    event: item.event,
    label: item.label,
    semanticKey: item.semanticKey,
    preview: "none",
    validateRetry: item.validateRetry,
  })
  const result = await operation.settled
  if (result.phase !== "confirmed") {
    throw new Error(
      result.error || `${item.label} was not confirmed by the primary community relay.`,
    )
  }
}

export const publishCommunitySectionGrantEvents = async ({
  definition,
  events,
  actorPubkey,
  onStatus,
}: {
  definition: CommunityDefinition
  events: CommunityGrantPlanEvent[]
  actorPubkey?: string
  onStatus?: (message: string) => void
}) => {
  for (const item of events) {
    await publishSingleGrantEvent({definition, item, actorPubkey, onStatus})
  }
}

const verifyPublishedMembershipGrant = async ({
  definition,
  profileList,
  previousPubkeys,
  targetPubkey,
  onStatus,
  signal,
}: {
  definition: CommunityDefinition
  profileList: CommunityDefinitionProfileListRef
  previousPubkeys: string[]
  targetPubkey: string
  onStatus?: (message: string) => void
  signal?: AbortSignal
}) => {
  const readbackEvents = await loadFreshProfileListEventsByRef({
    definition,
    profileList,
    onStatus,
    statusMessage: "Verifying updated membership list on primary relay...",
    failureMessage: COMMUNITY_MEMBERSHIP_LIST_VERIFY_READ_ERROR,
    signal,
  })

  const verifiedEvent = findProfileListEvent(profileList, readbackEvents)
  if (!verifiedEvent) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_VERIFY_MISSING_ERROR)
  }

  if (isProfileListDeclined(verifiedEvent)) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_DECLINED_ERROR)
  }

  const verifiedPubkeys = new Set(getProfileListPubkeys(verifiedEvent))
  const lostExistingMembers = previousPubkeys.filter(pk => !verifiedPubkeys.has(pk))
  if (lostExistingMembers.length > 0) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_VERIFY_LOST_MEMBERS_ERROR)
  }

  if (!verifiedPubkeys.has(targetPubkey)) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_VERIFY_TARGET_MISSING_ERROR)
  }
}

export const grantCommunitySectionMemberDirectly = async ({
  definition,
  actorPubkey,
  targetPubkey,
  sectionName,
  profileListEvents,
  reportState,
  onStatus,
  signal,
}: {
  definition: CommunityDefinition
  actorPubkey: string
  targetPubkey: string
  sectionName: string
  profileListEvents?: TrustedEvent[]
  reportState?: EffectiveCommunityReportState
  onStatus?: (message: string) => void
  signal?: AbortSignal
}) => {
  const actor = normalizePubkey(actorPubkey)
  const target = normalizePubkey(targetPubkey)

  if (!actor) throw new Error("Log in before granting access.")
  if (!target) throw new Error("Enter a valid Nostr npub, nprofile, or hex pubkey.")

  const section = definition.sections.find(item => item.name === sectionName)
  if (!section) throw new Error(`Section "${sectionName}" was not found in this community.`)

  const confirmedProfileList = getCandidateProfileListRef({definition, actor, sectionName})
  const lockKey =
    confirmedProfileList?.address || `${definition.pointer.address}:${sectionName}:${actor}`

  return serializeProfileListGrant(lockKey, async () => {
    const preQueryRepoEvents = queryRepositoryProfileListEvents(confirmedProfileList)
    const confirmedBaselineEvent = findProfileListEvent(confirmedProfileList, [
      ...(profileListEvents || []),
      ...preQueryRepoEvents,
    ])

    const freshProfileListEvents = await loadFreshCommunitySectionProfileListEvents({
      definition,
      actorPubkey: actor,
      sectionName,
      onStatus,
      signal,
    })

    if (confirmedProfileList) {
      const freshForConfirmed = findProfileListEvent(confirmedProfileList, freshProfileListEvents)
      assertBaselineCompatibleWithFreshEvent({
        baselineEvent: confirmedBaselineEvent,
        freshEvent: freshForConfirmed,
      })
    }

    const baselineCreatedAt = confirmedBaselineEvent?.created_at
    const plan = buildCommunitySectionGrantPlan({
      definition,
      actorPubkey: actor,
      targetPubkey: target,
      sectionName,
      profileListEvents: freshProfileListEvents,
      reportState,
      minCreatedAt: baselineCreatedAt !== undefined ? baselineCreatedAt + 1 : undefined,
    })

    if (confirmedProfileList && plan.profileList.address !== confirmedProfileList.address) {
      throw new Error(COMMUNITY_MEMBERSHIP_LIST_CHANGED_ERROR)
    }

    if (!confirmedProfileList) {
      const targetBaselineEvent = findProfileListEvent(plan.profileList, profileListEvents || [])
      assertBaselineCompatibleWithFreshEvent({
        baselineEvent: targetBaselineEvent,
        freshEvent: plan.profileListEvent,
      })
    }

    if (plan.alreadyGranted && !plan.definitionUpdateEvent) {
      return {alreadyGranted: true}
    }

    assertNoConcurrentLocalListChange({
      profileList: plan.profileList,
      expectedEvent: plan.profileListEvent,
    })

    await publishSingleGrantEvent({
      definition,
      item: plan.grantEvent,
      actorPubkey: actor,
      onStatus,
    })

    await verifyPublishedMembershipGrant({
      definition,
      profileList: plan.profileList,
      previousPubkeys: getProfileListPubkeys(plan.profileListEvent),
      targetPubkey: target,
      onStatus,
      signal,
    })

    if (plan.definitionUpdateEvent) {
      await publishSingleGrantEvent({
        definition,
        item: plan.definitionUpdateEvent,
        actorPubkey: actor,
        onStatus,
      })
    }

    return {alreadyGranted: false}
  })
}
