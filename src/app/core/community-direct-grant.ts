import {DELETE, makeEvent, type Filter, type TrustedEvent} from "@welshman/util"
import {
  getProfileListPubkeys,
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
  events: CommunityGrantPlanEvent[]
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
}: {
  definition: CommunityDefinition
  actorPubkey: string
  targetPubkey: string
  sectionName: string
  profileListEvents: TrustedEvent[]
  reportState?: EffectiveCommunityReportState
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

  if (isExistingReferencedList && !profileListEvent) {
    throw new Error(COMMUNITY_MEMBERSHIP_LIST_UNAVAILABLE_ERROR)
  }

  const alreadyGranted = Boolean(
    profileListEvent && getProfileListPubkeys(profileListEvent).includes(target),
  )

  const grant = makeCommunityGrantEvent({
    profileList,
    profileListEvent,
    pubkey: target,
  })

  const events: CommunityGrantPlanEvent[] = [
    {
      relays: communityPublishRelays,
      event: makeEvent(grant.kind, grant),
      label: "membership grant",
      semanticKey: getCommunityMembershipChangeSemanticKey(profileList.address, target),
      validateRetry: assertReplaceablePublicationIsCurrent,
    },
  ]

  if (definitionUpdate) {
    events.push({
      relays: communityRootPublishRelays,
      event: makeEvent(definitionUpdate.kind, definitionUpdate),
      label: "community definition update",
      semanticKey: getCommunityDefinitionUpdateSemanticKey(definition.pointer.address),
      validateRetry: assertReplaceablePublicationIsCurrent,
    })
  }

  return {alreadyGranted, profileList, events}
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

export const publishCommunitySectionGrantEvents = async ({
  definition,
  events,
  onStatus,
}: {
  definition: CommunityDefinition
  events: CommunityGrantPlanEvent[]
  onStatus?: (message: string) => void
}) => {
  const requiredRelay = getCommunityScopedPublishRelays(definition)[0]

  for (const item of events) {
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
}

export const grantCommunitySectionMemberDirectly = async ({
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
  profileListEvents?: TrustedEvent[]
  reportState?: EffectiveCommunityReportState
  onStatus?: (message: string) => void
  signal?: AbortSignal
}) => {
  const plan = await prepareCommunitySectionGrantPlan({
    definition,
    actorPubkey,
    targetPubkey,
    sectionName,
    reportState,
    onStatus,
    signal,
  })

  if (plan.alreadyGranted) {
    return {alreadyGranted: true}
  }

  await publishCommunitySectionGrantEvents({
    definition,
    events: plan.events,
    onStatus,
  })

  return {alreadyGranted: false}
}
