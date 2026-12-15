import * as nip19 from "nostr-tools/nip19"
import type {TrustedEvent} from "@welshman/util"
import {
  COMMUNITY_SECTION_GENERAL,
  makeCommunityPointer,
  parseCommunityNaddr,
  parseOwnerPubkey,
  type CommunityDefinition,
  type CommunityDefinitionSection,
  type CommunityPointer,
} from "@app/core/community"
import {selectCommunityMemberList} from "@app/core/community-membership"
import type {EffectiveCommunityReportState} from "@app/core/community-reports"
import {APP_BASE_URL} from "@app/core/state"
import {normalizePubkey} from "@app/util/pubkeys"

export const CANONICAL_INVITE_BASE_URL = "https://budabit.club"
export const INVITE_ROUTE_PREFIX = "/i"

export type CommunityInviteRole = "owner" | "moderator" | "member"

export type ParsedCommunityInvite = {
  community?: CommunityPointer
  communityError: string
  requestedSection: string | null
  inviterPubkey?: string
  inviterNpub?: string
  inviterError: string
}

export type ResolvedInviteSection = {
  section?: CommunityDefinitionSection
  sectionError: string
}

export const getInviteBaseUrl = (overrideBaseUrl?: string) => {
  const candidate = (overrideBaseUrl || APP_BASE_URL || CANONICAL_INVITE_BASE_URL)
    .trim()
    .replace(/\/+$/, "")

  if (/^https?:\/\/[^/\s]+/i.test(candidate)) return candidate

  return CANONICAL_INVITE_BASE_URL
}

export const getDefaultInviteSectionName = (definition: CommunityDefinition | undefined) => {
  if (!definition || definition.sections.length === 0) return COMMUNITY_SECTION_GENERAL

  const general = definition.sections.find(section => section.name === COMMUNITY_SECTION_GENERAL)
  return general ? general.name : definition.sections[0].name
}

export const makeCommunityInvitePath = ({
  community,
  definitionRelays = [],
  sectionName,
  inviterPubkey,
}: {
  community: CommunityPointer
  definitionRelays?: string[]
  sectionName?: string
  inviterPubkey?: string
}) => {
  const relays = definitionRelays.length > 0 ? definitionRelays : community.relayHints
  const naddr =
    makeCommunityPointer({
      ownerPubkey: community.ownerPubkey,
      communityId: community.communityId,
      relayHints: relays,
    })?.naddr || community.naddr

  const queryParts: string[] = []
  if (sectionName && sectionName.trim()) {
    // Preserve exact case-sensitive section name as written in the community definition.
    queryParts.push(`s=${encodeURIComponent(sectionName)}`)
  }

  const normalizedInviter = inviterPubkey
    ? parseOwnerPubkey(normalizePubkey(inviterPubkey))
    : undefined
  if (normalizedInviter) {
    queryParts.push(`by=${encodeURIComponent(nip19.npubEncode(normalizedInviter))}`)
  }

  const basePath = `${INVITE_ROUTE_PREFIX}/${encodeURIComponent(naddr)}`
  return queryParts.length > 0 ? `${basePath}?${queryParts.join("&")}` : basePath
}

export const makeCommunityInviteUrl = ({
  community,
  definitionRelays = [],
  sectionName,
  inviterPubkey,
  baseUrl,
}: {
  community: CommunityPointer
  definitionRelays?: string[]
  sectionName?: string
  inviterPubkey?: string
  baseUrl?: string
}) =>
  `${getInviteBaseUrl(baseUrl)}${makeCommunityInvitePath({
    community,
    definitionRelays,
    sectionName,
    inviterPubkey,
  })}`

export const parseCommunityInviteParams = ({
  communityParam,
  searchParams,
}: {
  communityParam: string | undefined
  searchParams: URLSearchParams
}): ParsedCommunityInvite => {
  let decodedCommunityParam = ""
  if (communityParam) {
    try {
      decodedCommunityParam = decodeURIComponent(communityParam).trim()
    } catch {
      decodedCommunityParam = ""
    }
  }

  const community = decodedCommunityParam ? parseCommunityNaddr(decodedCommunityParam) : undefined
  const communityError = community
    ? ""
    : "This invite link does not reference a valid community address. Ask the person who invited you for a fresh link."

  const rawSection = searchParams.get("s")
  const requestedSection = rawSection !== null ? rawSection : null

  const rawBy = (searchParams.get("by") || "").trim()
  let inviterPubkey: string | undefined
  let inviterNpub: string | undefined
  let inviterError = ""

  if (rawBy) {
    try {
      const decoded = nip19.decode(rawBy)
      const hex =
        decoded.type === "npub" && typeof decoded.data === "string"
          ? parseOwnerPubkey(decoded.data.toLowerCase())
          : undefined
      if (hex) {
        inviterPubkey = hex
        inviterNpub = nip19.npubEncode(hex)
      } else {
        inviterError = "The inviter identifier in this link is not a valid Nostr npub."
      }
    } catch {
      inviterError = "The inviter identifier in this link is not a valid Nostr npub."
    }
  }

  return {
    community,
    communityError,
    requestedSection,
    inviterPubkey,
    inviterNpub,
    inviterError,
  }
}

export const resolveInviteSection = (
  definition: CommunityDefinition | undefined,
  requestedSection: string | null,
): ResolvedInviteSection => {
  if (!definition) return {section: undefined, sectionError: ""}

  if (requestedSection === null || requestedSection === "") {
    const defaultName = getDefaultInviteSectionName(definition)
    const section =
      definition.sections.find(item => item.name === defaultName) || definition.sections[0]
    return {
      section,
      sectionError: section ? "" : "This community does not have any sections configured yet.",
    }
  }

  // Exact case-sensitive match against the community definition.
  const exact = definition.sections.find(item => item.name === requestedSection)
  if (exact) return {section: exact, sectionError: ""}

  return {
    section: undefined,
    sectionError: `The section "${requestedSection}" was not found in this community. You can choose an available section below.`,
  }
}

export const getCommunityMemberRole = ({
  definition,
  pubkey,
  profileListEvents = [],
  reportState,
}: {
  definition: CommunityDefinition | undefined
  pubkey: string | undefined
  profileListEvents?: TrustedEvent[]
  reportState?: EffectiveCommunityReportState
}): CommunityInviteRole | undefined => {
  const normalized = normalizePubkey(pubkey || "")
  if (!definition || !normalized) return undefined

  const member = selectCommunityMemberList({
    definition,
    profileListEvents,
    reportState,
  }).find(item => item.pubkey === normalized)

  if (!member) return undefined
  if (member.isOwner) return "owner"
  if (member.isModerator) return "moderator"
  if (member.grantCount > 0) return "member"

  return undefined
}

export const canUserInviteToCommunity = ({
  definition,
  userPubkey,
  profileListEvents = [],
  reportState,
}: {
  definition: CommunityDefinition | undefined
  userPubkey: string | undefined
  profileListEvents?: TrustedEvent[]
  reportState?: EffectiveCommunityReportState
}) =>
  Boolean(
    getCommunityMemberRole({
      definition,
      pubkey: userPubkey,
      profileListEvents,
      reportState,
    }),
  )
