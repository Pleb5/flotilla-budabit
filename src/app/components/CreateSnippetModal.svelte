<script lang="ts">
  import {
    getHighlightLanguageForPath,
    highlightCodeLines,
    highlightCodeSnippet,
    type RepoCommunityOption,
  } from "@nostr-git/ui"
  import Button from "@lib/components/Button.svelte"
  import type {CodeSnippetDraft} from "@app/util/code-snippets"
  import type {PublicationDestinationSelection} from "@app/util/permalink-publishing"

  const {
    draft,
    communityOptions = [],
    defaultPersonal = true,
    defaultCommunityAddress = "",
    onSubmit,
    onCancel,
  }: {
    draft: CodeSnippetDraft
    communityOptions?: RepoCommunityOption[]
    defaultPersonal?: boolean
    defaultCommunityAddress?: string
    onSubmit: (payload: {
      draft: CodeSnippetDraft
      selection: PublicationDestinationSelection
    }) => Promise<void> | void
    onCancel?: () => void
  } = $props()

  const initialCommunities = defaultCommunityAddress
    ? communityOptions
        .filter(option => option.address === defaultCommunityAddress)
        .map(option => option.address!)
    : []

  let name = $state(draft.name || draft.path.split("/").pop() || "")
  let description = $state(draft.description || "")
  let personal = $state(defaultPersonal)
  let selectedCommunities = $state<string[]>(initialCommunities)
  let submitting = $state(false)

  const language = $derived(
    getHighlightLanguageForPath(draft.path || name || "", draft.language || undefined),
  )
  const previewLines = $derived.by(() => {
    const rawLines = (draft.content || "").split("\n")
    const maxPreviewLines = 40
    const truncated = rawLines.length > maxPreviewLines
    const visible = truncated ? rawLines.slice(0, maxPreviewLines) : rawLines
    const highlighted = highlightCodeLines(visible, language)
    const startNum = draft.startLine ?? 1
    return {
      truncated,
      totalLines: rawLines.length,
      items: visible.map((line, index) => ({
        num: startNum + index,
        html: highlighted[index] ?? highlightCodeSnippet(line, language),
      })),
    }
  })

  const lineRangeLabel = $derived.by(() => {
    if (!draft.startLine) return ""
    if (draft.endLine && draft.endLine !== draft.startLine) {
      return `L${draft.startLine}-L${draft.endLine}`
    }
    return `L${draft.startLine}`
  })

  const commitShort = $derived(draft.commit ? draft.commit.slice(0, 8) : "")
  const hasDestinations = $derived(personal || selectedCommunities.length > 0)
  const canSubmit = $derived(Boolean(draft.content) && hasDestinations && !submitting)

  const toggleCommunity = (address: string, checked: boolean) => {
    selectedCommunities = checked
      ? Array.from(new Set([...selectedCommunities, address]))
      : selectedCommunities.filter(value => value !== address)
  }

  const submit = async () => {
    if (!canSubmit) return
    submitting = true
    try {
      await onSubmit({
        draft: {
          ...draft,
          name: name.trim() || draft.name || draft.path.split("/").pop() || "snippet",
          description: description.trim() || undefined,
          language: language && language !== "plaintext" ? language : draft.language,
        },
        selection: {
          personal,
          communityAddresses: selectedCommunities,
        },
      })
    } finally {
      submitting = false
    }
  }
</script>

<div class="flex max-h-[85vh] w-full max-w-2xl flex-col gap-4 overflow-y-auto p-5">
  <div>
    <h2 class="text-lg font-semibold">Create code snippet</h2>
    <p class="mt-1 text-sm text-muted-foreground">
      Publish a NIP-C0 (kind 1337) code snippet from your selected lines.
    </p>
    <div class="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {#if draft.path}
        <span class="max-w-full truncate font-mono">{draft.path}</span>
      {/if}
      {#if lineRangeLabel}
        <span class="rounded bg-muted px-1.5 py-0.5 font-mono">{lineRangeLabel}</span>
      {/if}
      {#if commitShort}
        <span class="rounded bg-muted px-1.5 py-0.5 font-mono">{commitShort}</span>
      {/if}
      {#if language && language !== "plaintext"}
        <span class="rounded bg-muted px-1.5 py-0.5 font-mono">{language}</span>
      {/if}
      {#if draft.extension}
        <span class="rounded bg-muted px-1.5 py-0.5 font-mono">.{draft.extension}</span>
      {/if}
    </div>
  </div>

  <div class="snippet-preview-box max-h-64 overflow-x-auto overflow-y-auto rounded-md border border-border bg-background">
    <div class="snippet-preview-lines">
      {#each previewLines.items as line (line.num)}
        <div class="snippet-preview-line">
          <span class="snippet-preview-num">{line.num}</span>
          <pre class="snippet-preview-code"><span class="hljs">{@html line.html}</span></pre>
        </div>
      {/each}
    </div>
    {#if previewLines.truncated}
      <div class="border-t border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
        Showing first 40 of {previewLines.totalLines} lines (all {previewLines.totalLines} lines will
        be published)
      </div>
    {/if}
  </div>

  <div class="grid gap-3">
    <label class="flex flex-col gap-1 text-sm">
      <span class="font-medium">Name</span>
      <input
        type="text"
        class="input input-bordered input-sm w-full"
        placeholder="Snippet filename or title"
        bind:value={name}
        disabled={submitting} />
    </label>

    <label class="flex flex-col gap-1 text-sm">
      <span class="font-medium">Description</span>
      <textarea
        class="textarea textarea-bordered w-full text-sm"
        rows="2"
        placeholder="Describe what this snippet does (optional)"
        bind:value={description}
        disabled={submitting}></textarea>
    </label>
  </div>

  <div class="space-y-2">
    <span class="text-sm font-medium">Publish to</span>
    <label class="flex items-center gap-3 rounded-md border border-border p-3 text-sm">
      <input type="checkbox" bind:checked={personal} disabled={submitting} />
      <span class="font-medium">My snippets (Personal)</span>
    </label>

    {#each communityOptions as option (option.address)}
      <label class="flex items-center gap-3 rounded-md border border-border p-3 text-sm">
        <input
          type="checkbox"
          checked={selectedCommunities.includes(option.address || "")}
          disabled={!option.address || submitting}
          onchange={event => toggleCommunity(option.address || "", event.currentTarget.checked)} />
        <span class="min-w-0 flex-1 truncate">{option.label || option.name || option.communityId}</span>
      </label>
    {/each}
  </div>

  {#if !hasDestinations}
    <p class="text-sm text-error">Select at least one destination.</p>
  {/if}

  <div class="flex justify-end gap-2">
    <Button class="btn btn-ghost" onclick={onCancel} disabled={submitting}>Cancel</Button>
    <Button
      class="btn btn-primary"
      onclick={submit}
      disabled={!canSubmit}
      aria-busy={submitting}>
      {submitting ? "Publishing..." : "Publish snippet"}
    </Button>
  </div>
</div>

<style>
  .snippet-preview-box {
    touch-action: pan-x pan-y;
    overscroll-behavior-x: contain;
    overscroll-behavior-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  .snippet-preview-lines {
    font-family:
      ui-monospace, SFMono-Regular, "SF Mono", Consolas, "Liberation Mono", Menlo, monospace;
    font-size: 0.75rem;
    min-width: max-content;
    padding: 0.375rem 0;
  }

  .snippet-preview-line {
    display: flex;
    align-items: baseline;
    min-width: 100%;
    width: max-content;
    line-height: 1.45;
  }

  .snippet-preview-num {
    flex-shrink: 0;
    min-width: 3ch;
    padding: 0 0.75ch;
    text-align: right;
    color: hsl(var(--ng-muted-foreground) / 0.72);
    user-select: none;
  }

  .snippet-preview-code {
    flex: 0 0 auto;
    margin: 0;
    padding: 0 0.75ch;
    white-space: pre;
    font: inherit;
    line-height: inherit;
  }

  :global(body:not(.dark):not([data-theme="dark"]) .snippet-preview-box .hljs span[class]) {
    filter: brightness(0.7) saturate(1.5) contrast(1.2);
  }
</style>
