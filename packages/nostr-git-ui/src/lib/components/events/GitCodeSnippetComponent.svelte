<script lang="ts">
  import type { NostrEvent } from "nostr-tools";
  import { ArrowUpRight, Code2, Copy, Check, Maximize2, Minimize2 } from "@lucide/svelte";
  import { useRegistry } from "../../useRegistry";
  import ShareIcon from "../ShareIcon.svelte";
  import { toast } from "../../stores/toast";
  import { NOSTR_EVENT_LINK_COPIED } from "../../utils/clipboard";
  import {
    getEventRelayHints,
    getReferenceRelayHints,
    makeEventNevent,
    makeNaddrFromAddress,
  } from "../../utils/eventLink";
  import {
    getHighlightLanguageForPath,
    highlightCodeLines,
    highlightCodeSnippet,
  } from "../../utils/codeHighlight";

  const { Card, Button } = useRegistry();

  interface Props {
    event: NostrEvent;
    relay?: string;
    relays?: string[];
  }

  let { event, relay, relays = [] }: Props = $props();

  const maxPreviewLines = 16;
  let expanded = $state(false);
  let copyState = $state<"idle" | "copied" | "error">("idle");
  let copyTimeout: ReturnType<typeof setTimeout> | null = null;
  let shareState = $state<"idle" | "copied" | "error">("idle");
  let shareTimeout: ReturnType<typeof setTimeout> | null = null;

  const tags = $derived(event.tags || []);
  const getTag = (name: string) => tags.find((tag) => tag[0] === name);
  const getTagValue = (name: string) => getTag(name)?.[1] || "";

  const snippetName = $derived.by(
    () => getTagValue("name") || filePath.split("/").pop() || "Code snippet"
  );
  const description = $derived.by(() => getTagValue("description"));
  const extension = $derived.by(() => getTagValue("extension"));
  const declaredLanguage = $derived.by(() => getTagValue("l"));
  const repoAddress = $derived.by(() => {
    const aTag = getTagValue("a");
    if (aTag.startsWith("30617:")) return aTag;
    const repoTag = getTagValue("repo");
    return repoTag.startsWith("30617:") ? repoTag : "";
  });
  const repoUrl = $derived.by(() => {
    const repoTag = getTagValue("repo");
    return repoTag && !repoTag.startsWith("30617:") ? repoTag : "";
  });
  const commit = $derived.by(() => getTagValue("commit"));
  const filePath = $derived.by(
    () => getTagValue("file") || getTagValue("path") || getTagValue("f")
  );
  const lineRange = $derived.by(() => {
    const tag = getTag("lines") || getTag("line");
    if (!tag?.[1]) return { start: null, end: null };
    const parts = tag[1].split("-");
    const start = Number.parseInt(parts[0] || "", 10);
    const end = Number.parseInt(parts[1] || tag[2] || "", 10);
    return {
      start: Number.isNaN(start) ? null : start,
      end: Number.isNaN(end) ? null : end,
    };
  });

  const relayHints = $derived.by(() =>
    getEventRelayHints(event, [...(relay ? [relay] : []), ...relays])
  );
  const repoRelayHints = $derived.by(() => getReferenceRelayHints(event, "a", repoAddress));
  const shareLink = $derived.by(() => makeEventNevent(event, relayHints));
  const repoNaddr = $derived.by(() =>
    repoAddress ? makeNaddrFromAddress(repoAddress, repoRelayHints) : ""
  );

  const lineLabel = $derived.by(() => {
    const { start, end } = lineRange;
    if (!start) return "";
    return end && end !== start ? `L${start}-L${end}` : `L${start}`;
  });
  const commitShort = $derived(commit ? commit.slice(0, 8) : "");

  const targetHref = $derived.by(() => {
    if (!repoNaddr || !filePath) return "";
    const { start, end } = lineRange;
    const anchor = start ? `#L${start}${end && end !== start ? `-L${end}` : ""}` : "";
    return `/git/${repoNaddr}/code?path=${encodeURIComponent(filePath)}${anchor}`;
  });

  const displayRepo = $derived.by(() => {
    if (repoAddress) return repoAddress.split(":").slice(-1)[0] || repoAddress;
    if (repoUrl) {
      const last = repoUrl.split("/").pop() || repoUrl;
      return last.replace(/\.git$/, "");
    }
    return "";
  });

  const language = $derived.by(() =>
    getHighlightLanguageForPath(
      filePath || (extension ? `snippet.${extension}` : snippetName),
      declaredLanguage || undefined
    )
  );

  const rawLines = $derived.by(() => (event.content ? event.content.split("\n") : []));
  const canExpand = $derived(rawLines.length > maxPreviewLines);
  const visibleLines = $derived.by(() =>
    expanded || !canExpand ? rawLines : rawLines.slice(0, maxPreviewLines)
  );

  const highlightedLines = $derived.by(() => {
    if (visibleLines.length === 0) return [];
    const highlighted = highlightCodeLines(visibleLines, language);
    const startNum = lineRange.start ?? 1;
    return visibleLines.map((line, index) => ({
      num: startNum + index,
      html: highlighted[index] ?? highlightCodeSnippet(line, language),
    }));
  });

  const setCopyState = (state: "idle" | "copied" | "error") => {
    copyState = state;
    if (copyTimeout) clearTimeout(copyTimeout);
    if (state !== "idle") {
      copyTimeout = setTimeout(() => {
        copyState = "idle";
      }, 1500);
    }
  };

  const setShareState = (state: "idle" | "copied" | "error") => {
    shareState = state;
    if (shareTimeout) clearTimeout(shareTimeout);
    if (state !== "idle") {
      shareTimeout = setTimeout(() => {
        shareState = "idle";
      }, 1500);
    }
  };

  const copyContent = async () => {
    const text = event.content || "";
    if (!text) return;
    if (typeof navigator === "undefined" || !navigator.clipboard) {
      setCopyState("error");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  };

  const copyShareLink = async (evt?: MouseEvent) => {
    evt?.stopPropagation();
    if (!shareLink) return;
    if (typeof navigator === "undefined" || !navigator.clipboard) {
      setShareState("error");
      toast.push({ message: "Failed to copy to clipboard", timeout: 3000, theme: "error" });
      return;
    }
    try {
      await navigator.clipboard.writeText(shareLink);
      setShareState("copied");
      toast.push({ message: NOSTR_EVENT_LINK_COPIED, timeout: 2000 });
    } catch {
      setShareState("error");
      toast.push({ message: "Failed to copy to clipboard", timeout: 3000, theme: "error" });
    }
  };
</script>

<Card class="git-card git-snippet-card overflow-hidden">
  <div class="min-w-0">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div class="flex min-w-0 items-start gap-3">
        <Code2 class="mt-1 h-5 w-5 shrink-0 text-emerald-500 sm:h-6 sm:w-6" />
        <div class="min-w-0 flex-1">
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <h3 class="truncate text-base font-semibold leading-tight" title={snippetName}>
              {snippetName}
            </h3>
            <span
              class="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-700 dark:text-amber-300"
              data-testid="nip-c0-readonly-badge"
            >
              NIP-C0 (read-only)
            </span>
            {#if language && language !== "plaintext"}
              <span
                class="inline-flex items-center rounded border border-border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
              >
                {language}
              </span>
            {/if}
          </div>
          {#if description}
            <p class="mt-1 text-sm text-muted-foreground">{description}</p>
          {/if}
          <div
            class="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground"
          >
            {#if displayRepo}
              <span class="max-w-full truncate font-mono" title={displayRepo}>{displayRepo}</span>
            {/if}
            {#if filePath}
              <span class="max-w-full truncate font-mono" title={filePath}>{filePath}</span>
            {/if}
            {#if lineLabel}
              <span class="font-mono">{lineLabel}</span>
            {/if}
            {#if commitShort}
              <span class="font-mono">{commitShort}</span>
            {/if}
          </div>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2 sm:ml-auto sm:flex-nowrap">
        <Button
          variant="outline"
          size="sm"
          class="w-9 shrink-0 p-0"
          onclick={(evt) => copyShareLink(evt)}
          disabled={!shareLink}
          aria-label="Copy link"
          title={shareState === "copied" ? "Copied" : "Copy link"}
        >
          <ShareIcon />
        </Button>
        {#if canExpand}
          <Button
            variant="outline"
            size="sm"
            class="shrink-0 gap-1"
            onclick={() => (expanded = !expanded)}
          >
            {#if expanded}
              <Minimize2 class="h-3.5 w-3.5" />
              Collapse
            {:else}
              <Maximize2 class="h-3.5 w-3.5" />
              View all ({rawLines.length})
            {/if}
          </Button>
        {/if}
        {#if targetHref}
          <Button variant="outline" size="sm" class="shrink-0" href={targetHref}>
            Open
            <ArrowUpRight class="h-4 w-4" />
          </Button>
        {/if}
        <Button
          variant="outline"
          size="sm"
          class="shrink-0 gap-1"
          onclick={copyContent}
          disabled={!event.content}
          aria-live="polite"
        >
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

    {#if highlightedLines.length > 0}
      <div
        class="code-snippet-block mt-3 max-w-full overflow-x-auto overflow-y-hidden rounded border border-border/60"
      >
        <div class="snippet-lines">
          {#each highlightedLines as line (line.num)}
            <div class="snippet-line">
              <span class="snippet-num">{line.num}</span>
              <pre class="snippet-code"><span class="hljs">{@html line.html}</span></pre>
            </div>
          {/each}
        </div>
        {#if canExpand && !expanded}
          <div class="border-t border-border/50 px-3 py-1.5 text-[11px] text-muted-foreground">
            Showing {maxPreviewLines} of {rawLines.length} lines
          </div>
        {/if}
      </div>
    {/if}
  </div>
</Card>

<style>
  .code-snippet-block {
    background: hsl(var(--ng-background));
    overflow-y: hidden;
    touch-action: pan-x pan-y;
    overscroll-behavior-x: contain;
    overscroll-behavior-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  :global(body:not(.dark):not([data-theme="dark"]) .code-snippet-block .hljs span[class]) {
    filter: brightness(0.7) saturate(1.5) contrast(1.2);
  }

  .snippet-lines {
    font-family:
      ui-monospace, SFMono-Regular, "SF Mono", Consolas, "Liberation Mono", Menlo, monospace;
    font-size: 0.72rem;
    min-width: max-content;
    padding: 4px 0;
  }

  .snippet-line {
    display: flex;
    align-items: baseline;
    min-width: 100%;
    width: max-content;
    line-height: 1.45;
  }

  .snippet-num {
    flex-shrink: 0;
    min-width: 2.5ch;
    padding: 0 0.5ch;
    text-align: right;
    color: hsl(var(--ng-muted-foreground) / 0.72);
    user-select: none;
  }

  .snippet-code {
    flex: 0 0 auto;
    margin: 0;
    padding: 0 0.5ch;
    white-space: pre;
    word-break: normal;
    font: inherit;
    line-height: inherit;
  }
</style>
