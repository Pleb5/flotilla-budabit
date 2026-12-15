<style>
  .repo-rich-comment-composer {
    min-width: 0;
  }

  .repo-rich-comment-composer :global(form) {
    padding: 0;
  }

  .repo-rich-comment-composer--compact :global(.chat-editor .tiptap) {
    max-height: 9rem;
  }
</style>

<script lang="ts">
  import {onMount} from "svelte"
  import RoomCompose from "@app/components/RoomCompose.svelte"
  import type {BlossomUploadContext} from "@app/core/blossom"
  import {isMobile} from "@lib/html"
  import type {EventContent} from "@welshman/util"
  import type {RichCommentComposerProps, RichComposerContext} from "@nostr-git/ui"

  const {
    initialContent = "",
    placeholder = "",
    submitLabel = "Comment",
    mode = "comment",
    compact = false,
    disabled = false,
    submitting = false,
    autofocus = !isMobile && mode !== "comment",
    context,
    onReady,
    onSubmit,
    onCancel,
    onEscape,
  }: RichCommentComposerProps = $props()

  let composer: RoomCompose | undefined = $state()

  onMount(() => {
    onReady?.({
      focus: async options => {
        await composer?.focus(options)
      },
    })
  })

  const getUrl = (context?: RichComposerContext) =>
    context?.url || context?.relayHint || context?.relays?.[0] || ""

  const getBlossomContext = (context?: RichComposerContext) =>
    context?.blossomContext as BlossomUploadContext | undefined

  const draftKey = $derived.by(() => {
    if (mode === "edit" || mode === "inline" || compact || initialContent) return ""
    const rootId = context?.rootEvent?.id
    if (!rootId) return ""
    return `git-comment:${rootId}`
  })

  const submit = ({content, tags = []}: EventContent) => {
    if (disabled || submitting) return

    return onSubmit({content, tags})
  }

  const escape = () => {
    onEscape?.()
    if (!onEscape) onCancel?.()
  }
</script>

{#if disabled}
  <div
    class="rounded-box border border-dashed border-base-content/20 bg-base-200/50 p-3 text-sm opacity-70">
    Commenting is currently unavailable.
  </div>
{:else}
  <div
    class="repo-rich-comment-composer {compact ? 'repo-rich-comment-composer--compact' : ''}"
    data-mode={mode}>
    {#key `${mode}:${initialContent}`}
      <RoomCompose
        bind:this={composer}
        url={getUrl(context)}
        blossomContext={getBlossomContext(context)}
        content={initialContent}
        {draftKey}
        {placeholder}
        {submitLabel}
        {autofocus}
        showMenu={false}
        {disabled}
        {submitting}
        onSubmit={submit}
        onEscape={escape} />
    {/key}
  </div>
{/if}
