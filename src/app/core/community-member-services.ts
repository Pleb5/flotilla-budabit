import {parseJson} from "@welshman/lib"
import {DELETE, type Filter, type TrustedEvent} from "@welshman/util"
import {verifyEvent} from "nostr-tools/pure"
import {
  normalizePubkey,
  normalizeRelays,
  parseAddressRef,
  type AddressRef,
  type CommunityDefinition,
  type CommunityDefinitionService,
} from "@app/core/community"

export const MEMBER_SERVICE_HANDLER_KIND = 31990
export const MEMBER_SERVICE_ANNOUNCEMENT_KIND_TAG = "11316"
export const MEMBER_SERVICE_TOPIC_TAG = "member-service"
export const MEMBER_SERVICE_NAME_MAX_LENGTH = 80
export const MEMBER_SERVICE_ABOUT_MAX_LENGTH = 200
export const MEMBER_SERVICE_MAX_RELAYS_PER_FETCH = 5

const MAX_EVENT_CONTENT_LENGTH = 65_536
const MAX_EVENT_TAGS = 512
const MAX_FUTURE_SKEW_SECONDS = 60
const CANONICAL_UINT = /^(0|[1-9][0-9]*)$/

export type CommunityMemberServiceTarget = {
  service: CommunityDefinitionService
  handler: AddressRef
  relays: string[]
}

export type CommunityMemberServiceLoadBatch = {
  relays: string[]
  filters: Filter[]
}

export type CommunityMemberService = {
  serviceName: string
  handlerAddress: string
  name: string
  about: string
}

const verifyHandlerEvent = (event: TrustedEvent, nowSeconds: number) => {
  if (!event?.sig) return false
  if (
    typeof event.created_at !== "number" ||
    !Number.isFinite(event.created_at) ||
    event.created_at < 0 ||
    event.created_at > nowSeconds + MAX_FUTURE_SKEW_SECONDS
  ) {
    return false
  }
  if (
    typeof event.content !== "string" ||
    event.content.length > MAX_EVENT_CONTENT_LENGTH ||
    !Array.isArray(event.tags) ||
    event.tags.length > MAX_EVENT_TAGS
  ) {
    return false
  }

  try {
    // Do not trust any relay-provided or previously cached verification symbol.
    return verifyEvent({
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags,
      content: event.content,
      sig: event.sig,
    })
  } catch {
    return false
  }
}

const isExpiredHandler = (event: TrustedEvent, nowSeconds: number) => {
  const expirationTags = event.tags.filter(tag => tag[0] === "expiration")
  if (expirationTags.length === 0) return false
  if (expirationTags.length > 1) return true

  const tag = expirationTags[0]
  if (tag.length !== 2 || !CANONICAL_UINT.test(tag[1])) return true

  return Number(tag[1]) <= nowSeconds
}

const isBidiOrZeroWidth = (code: number) =>
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069) ||
  (code >= 0x200b && code <= 0x200f) ||
  code === 0xfeff

const stripUnsafeDisplayChars = (value: string) =>
  Array.from(value, character => {
    const code = character.codePointAt(0) ?? 0
    if (isBidiOrZeroWidth(code)) return ""
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return " "
    return character
  }).join("")

const sanitizeDisplayText = (value: unknown, maxLength: number) => {
  if (typeof value !== "string") return ""

  const normalized = stripUnsafeDisplayChars(value).replace(/\s+/g, " ").trim()
  if (!normalized) return ""

  const chars = Array.from(normalized)
  if (chars.length <= maxLength) return normalized

  return `${chars
    .slice(0, Math.max(1, maxLength - 1))
    .join("")
    .trimEnd()}…`
}

const extractMemberServiceMetadata = (
  event: TrustedEvent,
): {name: string; about: string} | undefined => {
  const nameTag = event.tags.find(tag => tag[0] === "name" && typeof tag[1] === "string")?.[1]
  const aboutTag = event.tags.find(tag => tag[0] === "about" && typeof tag[1] === "string")?.[1]
  const parsedContent = event.content.trim() ? parseJson(event.content) : undefined
  const contentRecord =
    parsedContent && typeof parsedContent === "object" && !Array.isArray(parsedContent)
      ? (parsedContent as Record<string, unknown>)
      : {}

  const name =
    sanitizeDisplayText(nameTag, MEMBER_SERVICE_NAME_MAX_LENGTH) ||
    sanitizeDisplayText(contentRecord.name, MEMBER_SERVICE_NAME_MAX_LENGTH) ||
    sanitizeDisplayText(contentRecord.display_name, MEMBER_SERVICE_NAME_MAX_LENGTH)

  if (!name) return undefined

  const about =
    sanitizeDisplayText(aboutTag, MEMBER_SERVICE_ABOUT_MAX_LENGTH) ||
    sanitizeDisplayText(contentRecord.about, MEMBER_SERVICE_ABOUT_MAX_LENGTH)

  return {name, about}
}

const isMemberServiceHandlerEvent = (event: TrustedEvent) =>
  event.tags.some(tag => tag[0] === "k" && tag[1] === MEMBER_SERVICE_ANNOUNCEMENT_KIND_TAG) &&
  event.tags.some(tag => tag[0] === "t" && tag[1] === MEMBER_SERVICE_TOPIC_TAG)

const buildFiltersForTargets = (targets: CommunityMemberServiceTarget[]): Filter[] => {
  if (targets.length === 0) return []

  const byAuthor = new Map<string, {identifiers: string[]; addresses: string[]}>()

  for (const target of targets) {
    const existing = byAuthor.get(target.handler.pubkey) || {identifiers: [], addresses: []}

    if (!existing.identifiers.includes(target.handler.identifier)) {
      existing.identifiers.push(target.handler.identifier)
    }
    if (!existing.addresses.includes(target.handler.address)) {
      existing.addresses.push(target.handler.address)
    }

    byAuthor.set(target.handler.pubkey, existing)
  }

  const filters: Filter[] = []

  for (const [author, group] of byAuthor.entries()) {
    filters.push(
      {
        kinds: [MEMBER_SERVICE_HANDLER_KIND],
        authors: [author],
        "#d": group.identifiers,
        limit: Math.max(group.identifiers.length * 4, 10),
      },
      {
        kinds: [DELETE],
        authors: [author],
        "#a": group.addresses,
        limit: 100,
      },
      {
        kinds: [DELETE],
        authors: [author],
        "#k": [String(MEMBER_SERVICE_HANDLER_KIND)],
        limit: 100,
      },
    )
  }

  return filters
}

export const getCommunityMemberServiceTargets = (
  definition?: CommunityDefinition,
): CommunityMemberServiceTarget[] => {
  if (!definition?.services?.length) return []

  const targets: CommunityMemberServiceTarget[] = []
  const seen = new Set<string>()

  for (const service of definition.services) {
    const handler = parseAddressRef(service.handlerAddress)
    if (!handler || handler.kind !== MEMBER_SERVICE_HANDLER_KIND) continue
    if (seen.has(handler.address)) continue

    seen.add(handler.address)
    targets.push({
      service,
      handler,
      relays: normalizeRelays([service.handlerRelay, ...definition.relays]).slice(
        0,
        MEMBER_SERVICE_MAX_RELAYS_PER_FETCH,
      ),
    })
  }

  return targets
}

export const makeCommunityMemberServiceHandlerFilters = (
  definition?: CommunityDefinition,
): Filter[] => buildFiltersForTargets(getCommunityMemberServiceTargets(definition))

export const getCommunityMemberServiceLoadBatches = (
  definition?: CommunityDefinition,
): CommunityMemberServiceLoadBatch[] => {
  const targets = getCommunityMemberServiceTargets(definition)
  if (targets.length === 0) return []

  const byRelays = new Map<string, {relays: string[]; targets: CommunityMemberServiceTarget[]}>()

  for (const target of targets) {
    if (target.relays.length === 0) continue

    const key = target.relays.join("\u0000")
    const group = byRelays.get(key)

    if (group) {
      group.targets.push(target)
    } else {
      byRelays.set(key, {relays: target.relays, targets: [target]})
    }
  }

  return Array.from(byRelays.values()).map(({relays, targets: groupTargets}) => ({
    relays,
    filters: buildFiltersForTargets(groupTargets),
  }))
}

export const selectCommunityMemberServices = (
  definition: CommunityDefinition | undefined,
  events: TrustedEvent[],
  nowSeconds = Math.floor(Date.now() / 1000),
): CommunityMemberService[] => {
  const targets = getCommunityMemberServiceTargets(definition)
  if (targets.length === 0 || events.length === 0) return []

  const targetAuthors = new Set(targets.map(target => target.handler.pubkey))
  const verifiedHandlers: TrustedEvent[] = []
  const verifiedDeletes: TrustedEvent[] = []

  for (const event of events) {
    if (event.kind !== MEMBER_SERVICE_HANDLER_KIND && event.kind !== DELETE) continue
    const author = normalizePubkey(event.pubkey)
    if (!author || !targetAuthors.has(author)) continue
    if (!verifyHandlerEvent(event, nowSeconds)) continue

    if (event.kind === MEMBER_SERVICE_HANDLER_KIND) {
      verifiedHandlers.push(event)
    } else {
      verifiedDeletes.push(event)
    }
  }

  const services: CommunityMemberService[] = []

  for (const target of targets) {
    const authorDeletes = verifiedDeletes.filter(
      event => normalizePubkey(event.pubkey) === target.handler.pubkey,
    )

    let tombstone: number | undefined
    for (const del of authorDeletes) {
      const aTags = del.tags.filter(tag => tag[0] === "a")
      if (aTags.length === 1 && aTags[0].length === 2 && aTags[0][1] === target.handler.address) {
        if (tombstone === undefined || del.created_at > tombstone) {
          tombstone = del.created_at
        }
      }
    }

    const winner = verifiedHandlers
      .filter(event => {
        if (normalizePubkey(event.pubkey) !== target.handler.pubkey) return false
        const dTags = event.tags.filter(tag => tag[0] === "d")
        if (dTags.length !== 1 || dTags[0][1] !== target.handler.identifier) return false
        return tombstone === undefined || event.created_at > tombstone
      })
      .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0]

    if (!winner) continue
    if (authorDeletes.some(del => del.tags.some(tag => tag[0] === "e" && tag[1] === winner.id))) {
      continue
    }
    if (isExpiredHandler(winner, nowSeconds)) continue
    if (!isMemberServiceHandlerEvent(winner)) continue

    const metadata = extractMemberServiceMetadata(winner)
    if (!metadata) continue

    services.push({
      serviceName: target.service.name,
      handlerAddress: target.handler.address,
      name: metadata.name,
      about: metadata.about,
    })
  }

  return services
}
