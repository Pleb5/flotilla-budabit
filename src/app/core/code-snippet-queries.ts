import {repository} from "@welshman/app"
import {load as welshmanLoad} from "@welshman/net"
import {deriveEventsById, deriveEventsDesc} from "@welshman/store"
import {isRelayUrl, normalizeRelayUrl, type Filter, type TrustedEvent} from "@welshman/util"
import {CODE_SNIPPET_KIND, GIT_PERMALINK_KIND} from "@app/core/community-feeds"
import {parseCodeSnippetMeta} from "@app/util/code-snippets"

export const MY_SNIPPETS_QUERY_LIMIT = 50
export const COMMUNITY_SNIPPETS_QUERY_LIMIT = 50

const normalizeRelays = (relays: string[]) =>
  Array.from(
    new Set(
      relays
        .map(relay => {
          try {
            const normalized = normalizeRelayUrl(relay)
            return isRelayUrl(normalized) ? normalized : ""
          } catch {
            return ""
          }
        })
        .filter(Boolean),
    ),
  )

export const makeMyCodeSnippetsFilter = (
  authorPubkey: string,
  limit = MY_SNIPPETS_QUERY_LIMIT,
): Filter => ({
  // Read-only NIP-C0 (kind 1337) query; BudaBit never creates kind 1337.
  kinds: [CODE_SNIPPET_KIND],
  authors: [authorPubkey],
  limit,
})

export const makeMyPermalinksFilter = (
  authorPubkey: string,
  limit = MY_SNIPPETS_QUERY_LIMIT,
): Filter => ({
  // Canonical BudaBit code snippet / permalink (kind 1623) query.
  kinds: [GIT_PERMALINK_KIND],
  authors: [authorPubkey],
  limit,
})

export const deriveMyCodeSnippetsStore = (authorPubkey: string, limit = MY_SNIPPETS_QUERY_LIMIT) =>
  deriveEventsDesc(
    deriveEventsById({
      repository,
      filters: [makeMyCodeSnippetsFilter(authorPubkey, limit)],
    }),
  )

export const deriveMyPermalinksStore = (authorPubkey: string, limit = MY_SNIPPETS_QUERY_LIMIT) =>
  deriveEventsDesc(
    deriveEventsById({
      repository,
      filters: [makeMyPermalinksFilter(authorPubkey, limit)],
    }),
  )

export const loadMySnippetsBounded = async ({
  pubkey,
  relays,
  signal,
  limit = MY_SNIPPETS_QUERY_LIMIT,
  includePermalinks = true,
}: {
  pubkey: string
  relays: string[]
  signal?: AbortSignal
  limit?: number
  includePermalinks?: boolean
}) => {
  const normalizedRelays = normalizeRelays(relays)
  if (!pubkey || normalizedRelays.length === 0) return []

  const filters: Filter[] = includePermalinks
    ? [makeMyPermalinksFilter(pubkey, limit), makeMyCodeSnippetsFilter(pubkey, limit)]
    : [makeMyCodeSnippetsFilter(pubkey, limit)]

  return welshmanLoad({
    relays: normalizedRelays,
    filters,
    signal,
  })
}

export const snippetMatchesSearchQuery = (
  event: Pick<TrustedEvent, "content" | "tags">,
  rawQuery: string,
) => {
  const query = rawQuery.trim().toLocaleLowerCase()
  if (!query) return true
  const meta = parseCodeSnippetMeta(event)
  const haystack = [
    meta.name,
    meta.description,
    meta.language,
    meta.extension,
    meta.repoAddress,
    meta.repoUrl,
    meta.commit,
    meta.filePath,
    event.content,
  ]
    .map(value => String(value ?? "").toLocaleLowerCase())
    .join(" ")
  return haystack.includes(query)
}
