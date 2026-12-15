import {publishThunk, repository} from "@welshman/app"
import {Router} from "@welshman/router"
import {
  isRelayUrl,
  makeEvent,
  normalizeRelayUrl,
  type EventContent,
  type TrustedEvent,
} from "@welshman/util"
import {randomId} from "@welshman/lib"
import type {RepoCommunityOption} from "@nostr-git/ui"
import {TARGETED_PUBLICATION_KIND, makeCommunityPointer} from "@app/core/community"
import {CODE_SNIPPET_KIND} from "@app/core/community-feeds"
import {
  makeEventPublicationRef,
  makeTargetedPublicationForCommunity,
  withPublicationTargetingId,
} from "@app/core/community-targeting"
import {GIT_RELAYS} from "@app/core/git-state"
import {requireRepoPublicationScope} from "@app/core/repo-publication"
import type {PublicationDestinationSelection} from "@app/util/permalink-publishing"

export {CODE_SNIPPET_KIND}

export const CREATE_CODE_SNIPPET_CONTEXT_KEY = "nostr-git:create-code-snippet"

export type CodeSnippetDraft = {
  content: string
  path: string
  name: string
  extension?: string
  language?: string
  description?: string
  startLine?: number
  endLine?: number
  commit?: string
  branch?: string
  repoAddress?: string
  repoUrl?: string
  repoRelays?: string[]
}

export type CodeSnippetMeta = {
  name: string
  description: string
  language: string
  extension: string
  repoAddress: string
  repoRelayHint: string
  repoUrl: string
  commit: string
  branch: string
  filePath: string
  startLine: number | null
  endLine: number | null
}

export type PublishedCodeSnippet = {
  event: TrustedEvent
  relays: string[]
}

const normalizeRelay = (relay?: string) => {
  if (!relay) return ""
  try {
    const normalized = normalizeRelayUrl(relay)
    return isRelayUrl(normalized) ? normalized : ""
  } catch {
    return ""
  }
}

const normalizeRelays = (relays: string[]) =>
  Array.from(new Set(relays.map(normalizeRelay).filter(Boolean)))

export const extractFileExtension = (filenameOrPath: string): string => {
  const base = (filenameOrPath || "").split("/").pop() || ""
  const dotIndex = base.lastIndexOf(".")
  if (dotIndex <= 0 || dotIndex === base.length - 1) return ""
  return base.slice(dotIndex + 1).toLowerCase()
}

export const buildCodeSnippetTags = (draft: CodeSnippetDraft): string[][] => {
  const tags: string[][] = []
  const language = draft.language?.trim().toLowerCase() || ""
  const name = draft.name?.trim() || draft.path?.split("/").pop()?.trim() || ""
  const extension = (draft.extension ?? extractFileExtension(name || draft.path))
    .trim()
    .replace(/^\./, "")
    .toLowerCase()
  const description = draft.description?.trim() || ""
  const repoAddress = draft.repoAddress?.trim() || ""
  const repoRelayHint = normalizeRelays(draft.repoRelays || [])[0] || ""
  const repoUrl = draft.repoUrl?.trim() || ""
  const commit = draft.commit?.trim() || ""
  const branch = draft.branch?.trim() || ""
  const filePath = draft.path?.trim() || ""

  if (language) tags.push(["l", language])
  if (name) tags.push(["name", name])
  if (extension) tags.push(["extension", extension])
  if (description) tags.push(["description", description])
  if (repoAddress) {
    tags.push(repoRelayHint ? ["a", repoAddress, repoRelayHint] : ["a", repoAddress])
  }
  if (repoUrl || repoAddress) {
    tags.push(["repo", repoUrl || repoAddress])
  }
  if (commit) {
    tags.push(["commit", commit])
    if (branch) tags.push([`refs/heads/${branch}`, commit])
  }
  if (filePath) tags.push(["file", filePath])
  if (draft.startLine && Number.isFinite(draft.startLine) && draft.startLine > 0) {
    const start = Math.floor(
      draft.endLine && Number.isFinite(draft.endLine)
        ? Math.min(draft.startLine, draft.endLine)
        : draft.startLine,
    )
    const end = Math.floor(
      draft.endLine && Number.isFinite(draft.endLine)
        ? Math.max(draft.startLine, draft.endLine)
        : draft.startLine,
    )
    if (end !== start) tags.push(["lines", String(start), String(end)])
    else tags.push(["lines", String(start)])
  }

  return tags
}

export const buildCodeSnippetEventTemplate = (
  draft: CodeSnippetDraft,
  createdAt = Math.floor(Date.now() / 1000),
): EventContent & {kind: typeof CODE_SNIPPET_KIND; created_at: number} => ({
  kind: CODE_SNIPPET_KIND,
  content: draft.content,
  tags: buildCodeSnippetTags(draft),
  created_at: createdAt,
})

const withoutTargetingTags = (tags: string[][] = []) => tags.filter(tag => tag[0] !== "h")

const getCommunityLabel = (community: RepoCommunityOption) =>
  community.label || community.name || community.ownerPubkey

const getDeclaredCommunityRelays = (community: RepoCommunityOption) =>
  normalizeRelays([community.relay || "", ...(community.relays || [])])

const getCommunityRelays = (community: RepoCommunityOption, baseRelays: string[]) => {
  const communityRelays = getDeclaredCommunityRelays(community)
  if (communityRelays.length === 0) {
    throw new Error(`${getCommunityLabel(community)} must declare relays before publishing.`)
  }
  return normalizeRelays([...communityRelays, ...baseRelays])
}

export const publishCodeSnippetToDestinations = ({
  draft,
  relays,
  communityOptions,
  selection,
  repoAddress,
  createdAt = Math.floor(Date.now() / 1000),
}: {
  draft: CodeSnippetDraft
  relays: string[]
  communityOptions: RepoCommunityOption[]
  selection: PublicationDestinationSelection
  repoAddress?: string
  createdAt?: number
}): PublishedCodeSnippet | undefined => {
  let userRelays: string[] = []
  try {
    userRelays = Router.get().FromUser().getUrls()
  } catch {
    userRelays = []
  }

  const candidateBaseRelays = normalizeRelays([...relays, ...userRelays, ...GIT_RELAYS])
  const template = buildCodeSnippetEventTemplate(draft, createdAt)
  const baseRelays =
    repoAddress || draft.repoAddress
      ? requireRepoPublicationScope({
          event: template,
          relays: candidateBaseRelays,
          repoAddress: repoAddress || draft.repoAddress,
        })
      : candidateBaseRelays

  if (baseRelays.length === 0) {
    throw new Error("At least one relay is required to publish a code snippet.")
  }

  let firstPublished: PublishedCodeSnippet | undefined

  if (selection.personal) {
    const personalEvent = makeEvent(CODE_SNIPPET_KIND, {
      content: template.content,
      tags: withoutTargetingTags(template.tags),
      created_at: createdAt,
    })
    const personalThunk = publishThunk({
      event: personalEvent,
      relays: baseRelays,
    })
    if (personalThunk?.event) {
      const event = personalThunk.event as TrustedEvent
      repository.publish(event)
      firstPublished ||= {event, relays: baseRelays}
    }
  }

  for (const [index, communityAddress] of selection.communityAddresses.entries()) {
    const community = communityOptions.find(option => option.address === communityAddress)
    if (!community) continue

    const targetingId = randomId()
    const communityRelays = getCommunityRelays(community, baseRelays)
    const declaredCommunityRelays = getDeclaredCommunityRelays(community)
    const communityPointer = makeCommunityPointer({
      ownerPubkey: community.ownerPubkey,
      communityId: community.communityId,
      relayHints: declaredCommunityRelays,
    })
    if (!communityPointer || communityPointer.address !== community.address) {
      throw new Error("Selected community is unavailable.")
    }

    const targetedSnippet = makeEvent(
      CODE_SNIPPET_KIND,
      withPublicationTargetingId(
        {
          content: template.content,
          tags: withoutTargetingTags(template.tags),
          created_at: createdAt + 1 + index * 2,
        },
        targetingId,
      ),
    )
    const snippetThunk = publishThunk({event: targetedSnippet, relays: communityRelays})
    const publishedSnippet = snippetThunk?.event as TrustedEvent | undefined
    if (publishedSnippet) {
      repository.publish(publishedSnippet)
      firstPublished ||= {event: publishedSnippet, relays: communityRelays}
    }

    const targetingEvent = makeEvent(TARGETED_PUBLICATION_KIND, {
      ...makeTargetedPublicationForCommunity({
        targetingId,
        originalKind: CODE_SNIPPET_KIND,
        originalRef: publishedSnippet?.id
          ? makeEventPublicationRef({
              id: publishedSnippet.id,
              relay: communityRelays[0],
              pubkey: publishedSnippet.pubkey,
            })
          : undefined,
        community: communityPointer,
      }),
      created_at: createdAt + 2 + index * 2,
    })
    const targetingThunk = publishThunk({event: targetingEvent, relays: communityRelays})
    if (targetingThunk?.event) repository.publish(targetingThunk.event as TrustedEvent)
  }

  return firstPublished
}

export const parseCodeSnippetMeta = (event: {
  tags?: string[][]
  content?: string
}): CodeSnippetMeta => {
  const tags = event.tags || []
  const getTag = (name: string) => tags.find(tag => tag[0] === name)
  const getVal = (name: string) => getTag(name)?.[1] || ""

  const aTag = getTag("a")
  const repoAddress = aTag?.[1]?.startsWith("30617:") ? aTag[1] : ""
  const repoRelayHint = aTag?.[2] || ""
  const repoTag = getVal("repo")
  const resolvedRepoAddress = repoAddress || (repoTag.startsWith("30617:") ? repoTag : "")
  const repoUrl = repoTag && !repoTag.startsWith("30617:") ? repoTag : ""
  const filePath = getVal("file") || getVal("path") || getVal("f")
  const name = getVal("name") || filePath.split("/").pop() || "Code snippet"
  const extension = getVal("extension") || extractFileExtension(name || filePath)
  const language = getVal("l")
  const description = getVal("description")
  const commit = getVal("commit")
  const branchTag = tags.find(tag => tag[0]?.startsWith("refs/heads/"))
  const branch = branchTag ? branchTag[0].slice("refs/heads/".length) : ""

  const linesTag = getTag("lines") || getTag("line")
  let startLine: number | null = null
  let endLine: number | null = null
  if (linesTag?.[1]) {
    const parts = linesTag[1].split("-")
    const parsedStart = Number.parseInt(parts[0] || "", 10)
    const parsedEnd = Number.parseInt(parts[1] || linesTag[2] || "", 10)
    if (!Number.isNaN(parsedStart) && parsedStart > 0) startLine = parsedStart
    if (!Number.isNaN(parsedEnd) && parsedEnd > 0) endLine = parsedEnd
  }

  return {
    name,
    description,
    language,
    extension,
    repoAddress: resolvedRepoAddress,
    repoRelayHint,
    repoUrl,
    commit,
    branch,
    filePath,
    startLine,
    endLine,
  }
}
