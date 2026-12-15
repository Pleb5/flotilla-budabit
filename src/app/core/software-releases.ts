import {nip19} from "nostr-tools"
import type {Filter, TrustedEvent} from "@welshman/util"
import {queryExtensionRelays} from "@app/extensions/nostr-query"
import {deletionDeletesEvent} from "@app/core/deletion-rules"
import {loadConfirmedMaintainers} from "@app/core/repo-confirmed-maintainers"
import {
  coordinate,
  replacements,
  tag,
  verifiedEvent,
} from "../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/trust"
import {
  HEX_KEY,
  normalizeRelays,
} from "../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/context"
import {
  parseApplication,
  parseAsset,
} from "../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/releases"
import {safeAssetUrl} from "../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/binary"
export {
  AssetVerificationError,
  downloadVerifiedAsset,
} from "../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/binary"
import type {
  SoftwareApplication,
  SoftwareAsset,
} from "../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/types"

export type {SoftwareApplication, SoftwareAsset}

type Event = NonNullable<ReturnType<typeof verifiedEvent>>
type Query = typeof queryExtensionRelays

/** Route segment of the host-native releases tab (`/git/<repo>/releases`). */
export const SOFTWARE_RELEASES_SEGMENT = "releases"

const PAGE_LIMIT = 500
const MAX_RELAYS = 10
const MAX_HINTS = 3
const MAX_FEATURED_ASSETS = 200

export type SoftwareReleaseSummary = {
  event: Event
  appId: string
  version: string
  channel: string
  createdAt: number
  /** Union of the release's `f` tags, as published. */
  platforms: string[]
  /** Immutable kind 3063 IDs the signed release endorses, in declaration order. */
  assetIds: string[]
  commit?: string
  /** Shareable pointer with the relays that actually returned this release. */
  naddr: string
  relays: string[]
}

export type SoftwareApplicationEntry = {
  application: SoftwareApplication
  coordinate: string
  relays: string[]
  /** Newest first. */
  releases: SoftwareReleaseSummary[]
  /** Latest main release, plus newer prerelease channels; falls back to the newest release. */
  featured: SoftwareReleaseSummary[]
}

export type FeaturedReleaseAssets = {
  assets: SoftwareAsset[]
  missing: number
}

export type RepoSoftwareCatalog = {
  applications: SoftwareApplicationEntry[]
  /** Accepted assets of featured releases, keyed by release event ID. */
  assets: Map<string, FeaturedReleaseAssets>
  /** Relays this lookup read: repository `relays` first, then the selected community's. */
  relays: string[]
  repoRelays: string[]
  communityRelays: string[]
  /** Relays that failed, timed out or overflowed a page of applications or releases. */
  incompleteRelays: string[]
  partial: boolean
  /** Confirmed (reciprocal) maintainers: the only release authority. */
  maintainers: string[]
  /** Listed but unconfirmed maintainers, whose applications and releases are not shown. */
  invitedMaintainers: string[]
}

export const softwareReleaseNaddr = (event: TrustedEvent, relays: string[] = []) =>
  nip19.naddrEncode({
    kind: event.kind,
    pubkey: event.pubkey,
    identifier: tag(event as Event, "d") || "",
    relays: relays.slice(0, MAX_HINTS),
  })

/** Only a URL the signed asset declares; no Blossom server is guessed for the hash. */
export const declaredAssetUrl = (asset: Pick<SoftwareAsset, "url">) => safeAssetUrl(asset.url)

const tagValues = (event: Event, name: string) => [
  ...new Set(event.tags.filter(t => t[0] === name && t[1]).map(t => t[1])),
]

/*
 * NIP-82 drafts differ, so validity follows the reference implementations, pinned at
 * GitWorkshop 51cee80676f1a506ff1ac9bf4bc34dacd669e6be (src/casts/Software.ts,
 * src/hooks/useSoftwareReleases.ts) and ngit da36896c0eb267cabe292d76a76cf05e179210ab
 * (docs/release-api.md: "Trust and publication authority", "Discovery and validation",
 * "Release consistency"). BudaBit-specific differences are listed in
 * docs/software-releases.md.
 */

/**
 * A trusted, linked application: `d` and `name`, signed by a confirmed maintainer, with an `a`
 * tag naming a confirmed maintainer's repository coordinate (`repo-confirmed-maintainers.ts`).
 * Neither reference links an application by its `repository` URL.
 */
export const isLinkedApplication = (
  event: Event,
  maintainers: string[],
  repoCoordinates: string[],
) =>
  event.kind === 32267 &&
  !!tag(event, "d") &&
  !!tag(event, "name") &&
  maintainers.includes(event.pubkey) &&
  event.tags.some(t => t[0] === "a" && repoCoordinates.includes(t[1]))

const hasControlCharacter = (value: string) =>
  [...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)

/**
 * The application coordinate of a valid release, else undefined. Requires `i`, `version`,
 * `d` = `<i>@<version>`, a non-empty `c` and a hex `e`. An application `a` is optional (Zapstore
 * releases omit it) but must name the same identifier; without one the release belongs to its
 * author's application. Callers also require the application's author to sign the release.
 */
export const releaseApplicationCoordinate = (event: Event) => {
  const appId = tag(event, "i")
  const version = tag(event, "version")
  const channel = tag(event, "c")
  if (
    event.kind !== 30063 ||
    !appId ||
    !version ||
    !channel ||
    hasControlCharacter(channel) ||
    tag(event, "d") !== `${appId}@${version}` ||
    !event.tags.some(t => t[0] === "e" && HEX_KEY.test(t[1] || ""))
  )
    return undefined
  const links = tagValues(event, "a").filter(value => value.startsWith("32267:"))
  if (links.length > 1) return undefined
  const address = links[0] || `32267:${event.pubkey}:${appId}`
  const match = /^32267:([0-9a-f]{64}):(.+)$/.exec(address)
  return match && match[2] === appId ? address : undefined
}

/** Both references: only the application's author publishes its releases. */
export const releaseSignedByApplicationAuthor = (event: Event, address: string) =>
  address.startsWith(`32267:${event.pubkey}:`)

/** Ordinary readers see one stable line per channel, newest first, main leading. */
export const featuredReleases = (releases: SoftwareReleaseSummary[]) => {
  const main = releases.find(release => release.channel === "main")
  if (!main) return releases.slice(0, 1)
  const newer = new Map<string, SoftwareReleaseSummary>()
  for (const release of releases) {
    if (release.createdAt <= main.createdAt) break
    if (!newer.has(release.channel)) newer.set(release.channel, release)
  }
  return [main, ...newer.values()]
}

/**
 * Assets fetched by the exact IDs a trusted release endorses, signed by the release author, with
 * valid `i`, `m`, `x` and `version` (`parseAsset`) and an optional application `a` that must name
 * the release's application. As in GitWorkshop `castAssets` and ngit `validate_assets`, asset
 * `i` and `version` are independent of the application and release.
 */
export const acceptReleaseAssets = (
  release: Event,
  application: Event,
  assets: Event[],
  deleted: (event: Event) => boolean,
) => {
  const ids = tagValues(release, "e").filter(id => HEX_KEY.test(id))
  const accepted = assets
    .filter(event => {
      const links = [
        ...new Set(
          event.tags.filter(t => t[0] === "a" && t[1]?.startsWith("32267:")).map(t => t[1]),
        ),
      ]
      return (
        event.kind === 3063 &&
        ids.includes(event.id) &&
        !deleted(event) &&
        event.pubkey === release.pubkey &&
        (!links.length || (links.length === 1 && links[0] === coordinate(application)))
      )
    })
    .map(parseAsset)
    .filter((asset): asset is SoftwareAsset => asset !== null)
  const ordered = ids.flatMap(id => accepted.filter(asset => asset.eventId === id))
  return {assets: ordered, missing: ids.length - ordered.length}
}

/**
 * Discover a repository's NIP-82 applications, releases and featured assets.
 *
 * Authority comes only from signatures, the confirmed (reciprocal) maintainers, the
 * application's `a` link to a confirmed maintainer's coordinate and release/application author
 * identity. Relays are the announcement's `relays` plus the caller's verified community relays;
 * unlike GitWorkshop, no Zapstore relay, publisher outbox or Blossom server is added by default.
 */
export async function loadRepoSoftwareCatalog(
  announcement: TrustedEvent,
  communityRelays: string[],
  signal: AbortSignal,
  query: Query = queryExtensionRelays,
): Promise<RepoSoftwareCatalog | null> {
  const repo = verifiedEvent(announcement)
  if (!repo || repo.kind !== 30617) return null
  const repoRelays = normalizeRelays(
    repo.tags.filter(t => t[0] === "relays").flatMap(t => t.slice(1)),
  )
  const community = normalizeRelays(communityRelays)
  const relays = normalizeRelays([...repoRelays, ...community]).slice(0, MAX_RELAYS)
  const catalog: RepoSoftwareCatalog = {
    applications: [],
    assets: new Map(),
    relays,
    repoRelays,
    communityRelays: community,
    incompleteRelays: [],
    partial: false,
    maintainers: [],
    invitedMaintainers: [],
  }
  if (!relays.length) return catalog

  const seenOn = new Map<string, string[]>()
  const incomplete = new Set<string>()

  /** Read each relay separately so shared links can name the relays that hold an event. */
  async function read(filter: Filter, sources = relays, {strict = true} = {}) {
    signal.throwIfAborted()
    const results = await Promise.all(
      sources.map(async relay => ({
        relay,
        result: await query([relay], {...filter, limit: PAGE_LIMIT}),
      })),
    )
    signal.throwIfAborted()
    const events = new Map<string, Event>()
    let answered = 0
    for (const {relay, result} of results) {
      const complete = result.completedRelays.length > 0 && result.events.length < PAGE_LIMIT
      if (complete) answered++
      else if (strict) incomplete.add(relay)
      for (const raw of result.events) {
        const event = verifiedEvent(raw)
        if (!event) continue
        events.set(event.id, event)
        const where = seenOn.get(event.id) || []
        if (!where.includes(relay)) seenOn.set(event.id, [...where, relay])
      }
    }
    if (strict && !answered)
      throw new Error("No relay answered the release lookup. Check your connection and retry.")
    return [...events.values()]
  }

  // Only confirmed (reciprocal) maintainers hold release authority; invited ones do not.
  const graph = await loadConfirmedMaintainers(repo, filter => read(filter))
  const maintainers = graph.confirmed
  const repoCoordinates = graph.coordinates
  catalog.maintainers = maintainers
  catalog.invitedMaintainers = graph.invited
  if (!maintainers.length) return finish()

  // The references filter applications by `#a`; reading the maintainers' whole namespace instead
  // lets a newer revision that drops the link revoke it. The same link rule is then applied.
  const applications = replacements(await read({kinds: [32267], authors: maintainers})).filter(
    event => isLinkedApplication(event, maintainers, repoCoordinates),
  )
  if (!applications.length) return finish()

  const publishers = [...new Set(applications.map(event => event.pubkey))]
  const appIds = [...new Set(applications.map(event => tag(event, "d")!))]
  const linked = new Set(applications.map(coordinate))
  // Releases by the application author and identifier, as both references query them.
  const releases = replacements(
    await read({kinds: [30063], authors: publishers, "#i": appIds}),
  ).filter(event => {
    const address = releaseApplicationCoordinate(event)
    return !!address && linked.has(address) && releaseSignedByApplicationAuthor(event, address)
  })

  // Every target here is addressable; deletion-rules only honour coordinate deletions for them.
  const targets = [repo, ...applications, ...releases]
  const deletions = await read({kinds: [5], authors: maintainers, "#a": targets.map(coordinate)})
  const deleted = (event: Event) =>
    deletions.some(d => deletionDeletesEvent(d as TrustedEvent, event as TrustedEvent))
  if (deleted(repo)) return finish()

  const summaries = new Map<string, SoftwareReleaseSummary[]>()
  for (const event of releases) {
    if (deleted(event)) continue
    const address = releaseApplicationCoordinate(event)!
    const where = seenOn.get(event.id) || []
    const list = summaries.get(address) || []
    list.push({
      event,
      appId: tag(event, "i")!,
      version: tag(event, "version")!,
      channel: tag(event, "c")!,
      createdAt: event.created_at,
      platforms: tagValues(event, "f"),
      assetIds: tagValues(event, "e").filter(id => HEX_KEY.test(id)),
      // GitWorkshop shows a release `commit` only when it is a full Git object ID.
      commit: /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(tag(event, "commit") || "")
        ? tag(event, "commit")!.toLowerCase()
        : undefined,
      naddr: softwareReleaseNaddr(event, where),
      relays: where,
    })
    summaries.set(address, list)
  }

  for (const event of applications) {
    if (deleted(event)) continue
    const address = coordinate(event)
    const list = (summaries.get(address) || []).sort(
      (a, b) => b.createdAt - a.createdAt || a.event.id.localeCompare(b.event.id),
    )
    catalog.applications.push({
      application: parseApplication(event),
      coordinate: address,
      relays: seenOn.get(event.id) || [],
      releases: list,
      featured: featuredReleases(list),
    })
  }
  catalog.applications.sort(
    (a, b) =>
      (b.releases[0]?.createdAt || 0) - (a.releases[0]?.createdAt || 0) ||
      a.application.name.localeCompare(b.application.name),
  )

  // Downloads are offered for featured releases only; older versions resolve on their own page.
  const featured = catalog.applications.flatMap(entry =>
    entry.featured.map(release => ({entry, release})),
  )
  const assetIds = [...new Set(featured.flatMap(({release}) => release.assetIds))].slice(
    0,
    MAX_FEATURED_ASSETS,
  )
  if (assetIds.length) {
    const hints = normalizeRelays(
      featured.flatMap(({release}) =>
        release.event.tags.filter(t => t[0] === "e" && assetIds.includes(t[1])).map(t => t[2]),
      ),
    )
    const assetRelays = normalizeRelays([...relays, ...hints]).slice(0, MAX_RELAYS)
    // Some GRASP relays refuse `ids` filters; a missing asset is reported per release instead.
    const assetEvents = await read({kinds: [3063], ids: assetIds}, assetRelays, {strict: false})
    const assetDeletions = assetEvents.length
      ? await read(
          {kinds: [5], authors: publishers, "#e": assetEvents.map(event => event.id)},
          relays,
          {strict: false},
        )
      : []
    const assetDeleted = (event: Event) =>
      deleted(event) ||
      assetDeletions.some(d => deletionDeletesEvent(d as TrustedEvent, event as TrustedEvent))
    const applicationByCoordinate = new Map(applications.map(event => [coordinate(event), event]))
    for (const {entry, release} of featured) {
      const application = applicationByCoordinate.get(entry.coordinate)
      if (!application) continue
      catalog.assets.set(
        release.event.id,
        acceptReleaseAssets(release.event, application, assetEvents, assetDeleted),
      )
    }
  }

  return finish()

  function finish() {
    catalog.incompleteRelays = relays.filter(relay => incomplete.has(relay))
    catalog.partial = catalog.incompleteRelays.length > 0
    return catalog
  }
}

const OS_LABELS: Record<string, string> = {
  android: "Android",
  darwin: "macOS",
  freebsd: "FreeBSD",
  ios: "iOS",
  linux: "Linux",
  wasi: "WASI",
  wasm32: "WebAssembly",
  wasm64: "WebAssembly",
  windows: "Windows",
}

/** `linux-x86_64` → `Linux x86_64`; unknown identifiers are shown as published. */
export const softwarePlatformLabel = (platform: string) => {
  const [os, ...arch] = platform.split("-")
  const label = OS_LABELS[os]
  if (!label) return platform
  return arch.length ? `${label} ${arch.join("-")}` : label
}

export const formatSoftwareSize = (bytes?: number) => {
  if (bytes === undefined) return ""
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export const formatSoftwareDate = (timestamp: number) =>
  new Date(timestamp * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  })

/** Wildcard-free summary of the relays, e.g. `relay.ngit.dev`. */
export const relayHost = (relay: string) => {
  try {
    return new URL(relay).host
  } catch {
    return relay
  }
}
