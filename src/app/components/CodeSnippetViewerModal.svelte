<script lang="ts">
  import * as nip19 from "nostr-tools/nip19"
  import {ArrowUpRight, Check, Code2, Copy, X} from "@lucide/svelte"
  import type {TrustedEvent} from "@welshman/util"
  import {NOSTR_EVENT_LINK_COPIED} from "@nostr-git/ui/clipboard"
  import {
    getHighlightLanguageForPath,
    highlightCodeLines,
    highlightCodeSnippet,
  } from "@nostr-git/ui"
  import Button from "@lib/components/Button.svelte"
  import Icon from "@lib/components/Icon.svelte"
  import ShareCircle from "@assets/icons/share-circle.svg?dataurl"
  import {clearModals} from "@app/util/modal"
  import {pushToast} from "@app/util/toast"
  import {makeEventShareEntityForEvent} from "@app/util/event-share"
  import {isReadOnlyCodeSnippet, parseCodeSnippetMeta} from "@app/util/code-snippets"

  const {
    event,
    relays = [],
    labels = [],
  }: {
    event: TrustedEvent
    relays?: string[]
    labels?: string[]
  } = $props()

  let copyState = $state<"idle" | "copied" | "error">("idle")
  let copyTimer: ReturnType<typeof setTimeout> | null = null

  const meta = $derived(parseCodeSnippetMeta(event))
  const isReadOnlyNipC0 = $derived(isReadOnlyCodeSnippet(event))
  const language = $derived(
    getHighlightLanguageForPath(
      meta.filePath || (meta.extension ? `snippet.${meta.extension}` : meta.name),
      meta.language || undefined,
    ),
  )

  const lineRangeLabel = $derived.by(() => {
    if (!meta.startLine) return ""
    return meta.endLine && meta.endLine !== meta.startLine
      ? `L${meta.startLine}-L${meta.endLine}`
      : `L${meta.startLine}`
  })

  const commitShort = $derived(meta.commit ? meta.commit.slice(0, 8) : "")

  const displayRepo = $derived.by(() => {
    if (meta.repoAddress) return meta.repoAddress.split(":").slice(-1)[0] || meta.repoAddress
    if (meta.repoUrl) {
      const last = meta.repoUrl.split("/").pop() || meta.repoUrl
      return last.replace(/\.git$/, "")
    }
    return ""
  })

  const repoHref = $derived.by(() => {
    if (!meta.repoAddress || !meta.filePath) return ""
    const parts = meta.repoAddress.split(":")
    if (parts.length < 3) return ""
    const kind = Number.parseInt(parts[0], 10)
    const pubkey = parts[1]
    const identifier = parts.slice(2).join(":")
    if (!kind || !pubkey || !identifier) return ""
    try {
      const naddr = nip19.naddrEncode({
        kind,
        pubkey,
        identifier,
        relays: meta.repoRelayHint ? [meta.repoRelayHint] : relays.slice(0, 3),
      })
      const anchor = meta.startLine
        ? `#L${meta.startLine}${meta.endLine && meta.endLine !== meta.startLine ? `-L${meta.endLine}` : ""}`
        : ""
      return `/git/${naddr}/code?path=${encodeURIComponent(meta.filePath)}${anchor}`
    } catch {
      return ""
    }
  })

  const shareLink = $derived.by(() => makeEventShareEntityForEvent(event as any, {relays}))

  const highlightedLines = $derived.by(() => {
    const rawLines = (event.content || "").split("\n")
    if (rawLines.length === 0) return []
    const highlighted = highlightCodeLines(rawLines, language)
    const startNum = meta.startLine ?? 1
    return rawLines.map((line, index) => ({
      num: startNum + index,
      html: highlighted[index] ?? highlightCodeSnippet(line, language),
    }))
  })

  const copyCode = async () => {
    const text = event.content || ""
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      copyState = "copied"
      if (copyTimer) clearTimeout(copyTimer)
      copyTimer = setTimeout(() => {
        copyState = "idle"
      }, 1500)
    } catch {
      copyState = "error"
    }
  }

  const copyShare = async () => {
    if (!shareLink) return
    try {
      await navigator.clipboard.writeText(shareLink)
      pushToast({message: NOSTR_EVENT_LINK_COPIED, timeout: 2000})
    } catch {
      pushToast({message: "Failed to copy snippet link", theme: "error", timeout: 2500})
    }
  }
</script>

<div class="flex max-h-[85vh] w-full max-w-4xl flex-col gap-4 overflow-hidden p-5">
  <div class="flex items-start justify-between gap-3">
    <div class="flex min-w-0 items-start gap-2.5">
      <Code2 class="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="truncate text-lg font-semibold leading-tight" title={meta.name}>
            {meta.name}
          </h2>
          {#if isReadOnlyNipC0}
            <span
              class="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-700 dark:text-amber-300"
              data-testid="nip-c0-readonly-badge">
              NIP-C0 (read-only)
            </span>
          {:else}
            <span
              class="inline-flex items-center rounded-full border border-emerald-500/25 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
              Snippet
            </span>
          {/if}
          {#each labels as label (label)}
            <span class="badge badge-outline badge-sm">{label}</span>
          {/each}
          {#if language && language !== "plaintext"}
            <span class="rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-xs">
              {language}
            </span>
          {/if}
        </div>
        {#if meta.description}
          <p class="mt-1 text-sm text-muted-foreground">{meta.description}</p>
        {/if}
        <div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {#if displayRepo}
            <span class="font-mono">{displayRepo}</span>
          {/if}
          {#if meta.filePath}
            <span class="max-w-full truncate font-mono" title={meta.filePath}>{meta.filePath}</span>
          {/if}
          {#if lineRangeLabel}
            <span class="font-mono">{lineRangeLabel}</span>
          {/if}
          {#if commitShort}
            <span class="font-mono">{commitShort}</span>
          {/if}
        </div>
      </div>
    </div>
    <Button
      class="btn btn-ghost btn-sm btn-square shrink-0"
      onclick={clearModals}
      aria-label="Close snippet viewer">
      <X class="h-4 w-4" />
    </Button>
  </div>

  <div class="snippet-viewer-scroll min-h-0 flex-1 overflow-auto rounded-md border border-border bg-background">
    <div class="snippet-viewer-lines">
      {#each highlightedLines as line (line.num)}
        <div class="snippet-viewer-line">
          <span class="snippet-viewer-num">{line.num}</span>
          <pre class="snippet-viewer-code"><span class="hljs">{@html line.html}</span></pre>
        </div>
      {/each}
    </div>
  </div>

  <div class="flex flex-wrap items-center justify-end gap-2">
    <Button class="btn btn-outline btn-sm gap-1.5" onclick={copyShare} disabled={!shareLink}>
      <Icon icon={ShareCircle} size={4} />
      Copy link
    </Button>
    {#if repoHref}
      <a href={repoHref} class="btn btn-outline btn-sm gap-1" onclick={clearModals}>
        Open in repo
        <ArrowUpRight class="h-4 w-4" />
      </a>
    {/if}
    <Button class="btn btn-primary btn-sm gap-1.5" onclick={copyCode} disabled={!event.content}>
      {#if copyState === "copied"}
        <Check class="h-4 w-4" />
        Copied
      {:else if copyState === "error"}
        Copy failed
      {:else}
        <Copy class="h-4 w-4" />
        Copy code
      {/if}
    </Button>
  </div>
</div>

<style>
  .snippet-viewer-scroll {
    touch-action: pan-x pan-y;
    overscroll-behavior-x: contain;
    overscroll-behavior-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  .snippet-viewer-lines {
    font-family:
      ui-monospace, SFMono-Regular, "SF Mono", Consolas, "Liberation Mono", Menlo, monospace;
    font-size: 0.8125rem;
    min-width: max-content;
    padding: 0.5rem 0;
  }

  .snippet-viewer-line {
    display: flex;
    align-items: baseline;
    min-width: 100%;
    width: max-content;
    line-height: 1.5;
  }

  .snippet-viewer-num {
    flex-shrink: 0;
    min-width: 3.5ch;
    padding: 0 0.75ch;
    text-align: right;
    color: hsl(var(--ng-muted-foreground) / 0.72);
    user-select: none;
  }

  .snippet-viewer-code {
    flex: 0 0 auto;
    margin: 0;
    padding: 0 0.75ch;
    white-space: pre;
    font: inherit;
    line-height: inherit;
  }

  :global(body:not(.dark):not([data-theme="dark"]) .snippet-viewer-scroll .hljs span[class]) {
    filter: brightness(0.7) saturate(1.5) contrast(1.2);
  }
</style>
