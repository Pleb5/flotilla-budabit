import {CODE_SNIPPET_KIND} from "@app/core/community-feeds"

export {CODE_SNIPPET_KIND}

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

export const isReadOnlyCodeSnippet = (event: {kind?: number} | null | undefined) =>
  event?.kind === CODE_SNIPPET_KIND

export const isDiffPermalink = (event: {tags?: string[][]} | null | undefined) =>
  Boolean(event?.tags?.some(tag => tag[0] === "parent-commit" && Boolean(tag[1])))

export const extractFileExtension = (filenameOrPath: string): string => {
  const base = (filenameOrPath || "").split("/").pop() || ""
  const dotIndex = base.lastIndexOf(".")
  if (dotIndex <= 0 || dotIndex === base.length - 1) return ""
  return base.slice(dotIndex + 1).toLowerCase()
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
