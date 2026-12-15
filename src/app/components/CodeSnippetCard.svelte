<script lang="ts">
  import * as nip19 from "nostr-tools/nip19"
  import {ArrowUpRight, Check, Code2, Copy, Eye} from "@lucide/svelte"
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
  import CodeSnippetViewerModal from "@app/components/CodeSnippetViewerModal.svelte"
  import {pushModal} from "@app/util/modal"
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

  const MAX_PREVIEW_LINES = 12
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

  const rawLines = $derived.by(() => (event.content ? event.content.split("\n") : []))
  const isTruncated = $derived(rawLines.length > MAX_PREVIEW_LINES)
  const previewLines = $derived.by(() => {
    const visible = isTruncated ? rawLines.slice(0, MAX_PREVIEW_LINES) : rawLines
    if (visible.length === 0) return []
    const highlighted = highlightCodeLines(visible, language)
    const startNum = meta.startLine ?? 1
    return visible.map((line, index) => ({
      num: startNum + index,
      html: highlighted[index] ?? highlightCodeSnippet(line, language),
    }))
  })

  const openViewer = () => {
    pushModal(CodeSnippetViewerModal, {event, relays, labels})
  }

  const copyContent = async () => {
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

  const copyShareLink = async () => {
    if (!shareLink) return
    try {
      await navigator.clipboard.writeText(shareLink)
      pushToast({message: NOSTR_EVENT_LINK_COPIED, timeout: 2000})
    } catch {
      pushToast({message: "Failed to copy snippet link", theme: "error", timeout: 2500})
    }
  }
</script>

<div class="git-card overflow-hidden" data-testid="code-snippet-card">
  <div class="min-w-0">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div class="flex min-w-0 items-start gap-3">
        <Code2 class="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
        <div class="min-w-0 flex-1">
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <h3 class="truncate text-base font-semibold leading-tight" title={meta.name}>
              {meta.name}
            </h3>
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
              <span
                class={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                  label === "Community"
                    ? "border-primary/30 bg-primary/10 text-primary"
                    : "border-border bg-muted/60 text-muted-foreground"
                }`}>
                {label}
              </span>
            {/each}
            {#if language && language !== "plaintext"}
              <span
                class="inline-flex items-center rounded border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {language}
              </span>
            {/if}
          </div>
          {#if meta.description}
            <p class="mt-1 text-sm text-muted-foreground">{meta.description}</p>
          {/if}
          <div
            class="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {#if displayRepo}
              <span class="max-w-full truncate font-mono" title={displayRepo}>{displayRepo}</span>
            {/if}
            {#if meta.filePath}
              <span class="max-w-full truncate font-mono" title={meta.filePath}
                >{meta.filePath}</span>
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

      <div class="flex flex-wrap items-center gap-2 sm:ml-auto sm:flex-nowrap">
        <Button
          class="btn btn-outline btn-sm btn-square shrink-0"
          onclick={copyShareLink}
          disabled={!shareLink}
          aria-label="Copy link"
          title="Copy link">
          <Icon icon={ShareCircle} size={4} />
        </Button>
        <Button class="btn btn-outline btn-sm shrink-0 gap-1" onclick={openViewer}>
          <Eye class="h-3.5 w-3.5" />
          View
        </Button>
        {#if repoHref}
          <a href={repoHref} class="btn btn-outline btn-sm shrink-0 gap-1">
            Open
            <ArrowUpRight class="h-4 w-4" />
          </a>
        {/if}
        <Button
          class="btn btn-outline btn-sm shrink-0 gap-1"
          onclick={copyContent}
          disabled={!event.content}
          aria-live="polite">
          {#if copyState === "copied"}
            <Check class="h-3.5 w-3.5" />
            Copied
          {:else if copyState === "error"}
            Copy failed
          {:else}
            <Copy class="h-3.5 w-3.5" />
            Copy
          {/if}
        </Button>
      </div>
    </div>

    {#if previewLines.length > 0}
      <div
        class="snippet-card-code mt-3 max-w-full overflow-x-auto overflow-y-hidden rounded border border-border/60">
        <div class="snippet-card-lines">
          {#each previewLines as line (line.num)}
            <div class="snippet-card-line">
              <span class="snippet-card-num">{line.num}</span>
              <pre class="snippet-card-pre"><span class="hljs">{@html line.html}</span></pre>
            </div>
          {/each}
        </div>
        {#if isTruncated}
          <div class="flex items-center justify-between border-t border-border/50 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>Showing {MAX_PREVIEW_LINES} of {rawLines.length} lines</span>
            <button type="button" class="link text-xs" onclick={openViewer}>View full snippet</button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .snippet-card-code {
    background: hsl(var(--ng-background));
    overflow-y: hidden;
    touch-action: pan-x pan-y;
    overscroll-behavior-x: contain;
    overscroll-behavior-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  :global(body:not(.dark):not([data-theme="dark"]) .snippet-card-code .hljs span[class]) {
    filter: brightness(0.7) saturate(1.5) contrast(1.2);
  }

  .snippet-card-lines {
    font-family:
      ui-monospace, SFMono-Regular, "SF Mono", Consolas, "Liberation Mono", Menlo, monospace;
    font-size: 0.72rem;
    min-width: max-content;
    padding: 4px 0;
  }

  .snippet-card-line {
    display: flex;
    align-items: baseline;
    min-width: 100%;
    width: max-content;
    line-height: 1.45;
  }

  .snippet-card-num {
    flex-shrink: 0;
    min-width: 2.5ch;
    padding: 0 0.5ch;
    text-align: right;
    color: hsl(var(--ng-muted-foreground) / 0.72);
    user-select: none;
  }

  .snippet-card-pre {
    flex: 0 0 auto;
    margin: 0;
    padding: 0 0.5ch;
    white-space: pre;
    word-break: normal;
    font: inherit;
    line-height: inherit;
  }
</style>
