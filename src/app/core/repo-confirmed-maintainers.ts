import type {Filter} from "@welshman/util"
import {
  coordinate,
  replacements,
  type verifiedEvent,
} from "../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/trust"

type Event = NonNullable<ReturnType<typeof verifiedEvent>>
type Read = (filter: Filter) => Promise<Event[]>

/*
 * NIP-34 maintainer authority for software releases, as the pinned reference implementations
 * resolve it: ngit da36896c0eb267cabe292d76a76cf05e179210ab src/lib/repo_ref.rs
 * (`RepoRef::try_from`, `announcement_author_declines_maintainership`, `confirmed_maintainers`,
 * `confirmation_seed`) with its candidate closure in src/lib/client.rs, mirrored by GitWorkshop
 * 51cee80676f1a506ff1ac9bf4bc34dacd669e6be src/lib/nip34-maintainer-model.ts.
 *
 * A pubkey another announcement lists is only invited until its own same-identifier
 * announcement lists an already-confirmed member. Simplifications (docs/software-releases.md):
 * role history counts only for current activity, invalid self-`defer` records and moderators
 * are not modelled, and announcements are read from the release relays only.
 */

const HEX_KEY = /^[0-9a-f]{64}$/
const ROLE_TAGS = new Set(["M", "m", "o"])
const MAX_CANDIDATES = 32
const MAX_ROUNDS = 3

/** `[role, pubkey, start, end, …]`: timestamps alternate; `defer` may only be the final end. */
const roleActive = (tag: string[]) => {
  if (tag.length < 2) return false
  const raw = tag.slice(2)
  const valid = raw.every((value, index) =>
    value === "defer" ? index % 2 === 1 && index === raw.length - 1 : /^\d+$/.test(value),
  )
  return valid && (raw.length === 0 || raw.length % 2 === 1)
}

/** Maintainers an announcement declares, or null when ngit rejects the announcement. */
export const declaredMaintainers = (event: Event): string[] | null => {
  const roles = event.tags.filter(t => ROLE_TAGS.has(t[0]))
  if (roles.length) {
    // Indexed roles supersede the deprecated `maintainers` tag; an author absent from every role
    // tag is implicitly a maintainer.
    const authorListed = roles.some(t => t[1] === event.pubkey)
    const active = roles.filter(t => t[0] !== "o" && roleActive(t) && HEX_KEY.test(t[1] || ""))
    return [...new Set([...(authorListed ? [] : [event.pubkey]), ...active.map(t => t[1])])]
  }
  const legacy = event.tags.filter(t => t[0] === "maintainers")
  if (!legacy.length) return [event.pubkey]
  if (legacy.some(t => t.slice(1).some(value => !HEX_KEY.test(value)))) return null
  return [
    ...new Set(
      legacy.flatMap(t => [
        ...(t.slice(1).includes(event.pubkey) ? [] : [event.pubkey]),
        ...t.slice(1),
      ]),
    ),
  ]
}

/** The author's own role entries exist, but none keeps an active maintainer (`M`/`m`) role. */
export const declinesMaintainership = (event: Event) => {
  const own = event.tags.filter(t => ROLE_TAGS.has(t[0]) && t[1] === event.pubkey)
  return own.length > 0 && !own.some(t => t[0] !== "o" && roleActive(t))
}

/** The selected author, or the terminal self-`M` of an explicit lead path; conflicts seed nobody. */
const confirmationSeed = (
  selected: string,
  byAuthor: Map<string, Event>,
  declined: Set<string>,
) => {
  let current = selected
  let followedLead = false
  const visited = new Set<string>()
  for (;;) {
    if (visited.has(current)) return undefined
    visited.add(current)
    const event = byAuthor.get(current)
    const leads = event
      ? [
          ...new Set(
            event.tags
              .filter(t => t[0] === "M" && roleActive(t) && HEX_KEY.test(t[1] || ""))
              .map(t => t[1]),
          ),
        ]
      : []
    if (!leads.length) return !followedLead && !declined.has(current) ? current : undefined
    if (leads.length !== 1) return undefined
    followedLead = true
    if (leads[0] === current) return declined.has(current) ? undefined : current
    current = leads[0]
  }
}

/** Breadth-first closure from the selected author over the maintainers each announcement lists. */
const candidateClosure = (selected: string, byAuthor: Map<string, Event>) => {
  const candidates = [selected]
  for (let cursor = 0; cursor < candidates.length && candidates.length < MAX_CANDIDATES; cursor++) {
    const event = byAuthor.get(candidates[cursor])
    for (const pubkey of (event && declaredMaintainers(event)) || [])
      if (!candidates.includes(pubkey)) candidates.push(pubkey)
  }
  return candidates.slice(0, MAX_CANDIDATES)
}

export type ConfirmedMaintainers = {
  /** Confirmed maintainers in candidate order, the seed first; only they hold release authority. */
  confirmed: string[]
  /** Listed by a member's announcement but not reciprocally confirmed. */
  invited: string[]
  /** Repository coordinates of confirmed maintainers (GitWorkshop `confirmedMaintainerCoordinates`). */
  coordinates: string[]
}

/** Pure resolution over the newest valid, undeleted same-identifier announcement per author. */
export const resolveConfirmedMaintainers = (
  selected: string,
  identifier: string,
  byAuthor: Map<string, Event>,
): ConfirmedMaintainers => {
  const candidates = candidateClosure(selected, byAuthor)
  const reachable = candidates.flatMap(pubkey => byAuthor.get(pubkey) || [])
  const edges = reachable.flatMap(event =>
    (declaredMaintainers(event) || [])
      .filter(pubkey => pubkey !== event.pubkey)
      .map(pubkey => [event.pubkey, pubkey] as const),
  )
  const declined = new Set(reachable.filter(declinesMaintainership).map(event => event.pubkey))
  const confirmed = new Set<string>()
  const seed = confirmationSeed(selected, byAuthor, declined)
  if (seed) confirmed.add(seed)
  for (let changed = true; changed; ) {
    changed = false
    for (const candidate of candidates) {
      if (confirmed.has(candidate) || declined.has(candidate)) continue
      const listed = edges.some(([from, to]) => to === candidate && confirmed.has(from))
      const acknowledges = edges.some(([from, to]) => from === candidate && confirmed.has(to))
      if (listed && acknowledges) {
        confirmed.add(candidate)
        changed = true
      }
    }
  }
  const ordered = [
    ...(seed ? [seed] : []),
    ...candidates.filter(pubkey => pubkey !== seed && confirmed.has(pubkey)),
  ]
  return {
    confirmed: ordered,
    invited: candidates.filter(pubkey => !confirmed.has(pubkey) && !declined.has(pubkey)),
    coordinates: ordered.map(pubkey => `30617:${pubkey}:${identifier}`),
  }
}

const isAnnouncement = (event: Event, identifier: string) => {
  const d = event.tags.filter(t => t[0] === "d")
  return (
    event.kind === 30617 &&
    d.length === 1 &&
    d[0][1] === identifier &&
    !event.tags.some(t => t[0] === "deleted") &&
    declaredMaintainers(event) !== null
  )
}

/**
 * Read candidates' same-identifier announcements (and kind-5 deletions of them) breadth-first,
 * then resolve the confirmed maintainers of the selected announcement. A repository whose
 * announcement declares no other maintainer needs no read.
 */
export async function loadConfirmedMaintainers(selected: Event, read: Read) {
  const identifier = selected.tags.find(t => t[0] === "d")?.[1] || ""
  const byAuthor = new Map<string, Event>()
  if (isAnnouncement(selected, identifier)) byAuthor.set(selected.pubkey, selected)
  const asked = new Set([selected.pubkey])
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const pending = candidateClosure(selected.pubkey, byAuthor).filter(pubkey => !asked.has(pubkey))
    if (!pending.length) break
    pending.forEach(pubkey => asked.add(pubkey))
    const addresses = pending.map(pubkey => `30617:${pubkey}:${identifier}`)
    const [announcements, deletions] = await Promise.all([
      read({kinds: [30617], authors: pending, "#d": [identifier]}),
      read({kinds: [5], authors: pending, "#a": addresses}),
    ])
    for (const event of replacements(announcements.filter(e => isAnnouncement(e, identifier)))) {
      // A deletion at or after the newest revision removes the author's announcement.
      const deleted = deletions.some(
        d =>
          d.pubkey === event.pubkey &&
          d.created_at >= event.created_at &&
          d.tags.some(t => t[0] === "a" && t[1] === coordinate(event)),
      )
      if (!deleted) byAuthor.set(event.pubkey, event)
    }
  }
  return resolveConfirmedMaintainers(selected.pubkey, identifier, byAuthor)
}
