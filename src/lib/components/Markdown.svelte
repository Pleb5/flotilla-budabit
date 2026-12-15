<style lang="postcss">
  .markdown {
    @apply text-base leading-relaxed;
  }

  .markdown :global(h1) {
    @apply mb-4 mt-6 text-3xl font-bold;
  }

  .markdown :global(h2) {
    @apply mb-3 mt-5 text-2xl font-bold;
  }

  .markdown :global(h3) {
    @apply mb-2 mt-4 text-xl font-semibold;
  }

  .markdown :global(h4) {
    @apply mb-2 mt-3 text-lg font-semibold;
  }

  .markdown :global(h5) {
    @apply mb-1 mt-2 text-base font-semibold;
  }

  .markdown :global(h6) {
    @apply mb-1 mt-2 text-sm font-semibold;
  }

  .markdown :global(p) {
    @apply my-3;
  }

  .markdown :global(a) {
    @apply text-primary hover:underline;
  }

  .markdown :global(strong) {
    @apply font-bold;
  }

  .markdown :global(em) {
    @apply italic;
  }

  .markdown :global(code) {
    @apply rounded bg-base-200 px-1.5 py-0.5 font-mono text-sm;
    color: hsl(var(--bc) / 0.9);
  }

  .markdown :global(pre) {
    @apply relative my-4 overflow-x-auto rounded-lg border border-base-300 bg-base-300/50 p-4 pr-16;
    box-shadow: inset 0 2px 4px 0 rgb(0 0 0 / 0.05);
  }

  .markdown :global(.markdown-code-copy-btn) {
    @apply btn btn-ghost btn-xs absolute right-2 top-2 h-6 min-h-6 rounded border border-base-content/15 bg-base-200/80 px-2 text-[11px] font-medium text-base-content/80 opacity-85 transition-opacity hover:bg-base-200 hover:text-base-content hover:opacity-100 focus-visible:opacity-100;
  }

  @media (hover: hover) {
    .markdown :global(.markdown-code-copy-btn) {
      @apply opacity-0;
    }

    .markdown :global(pre:hover .markdown-code-copy-btn),
    .markdown :global(pre:focus-within .markdown-code-copy-btn) {
      @apply opacity-100;
    }
  }

  .markdown :global(pre code) {
    @apply bg-transparent p-0 text-sm;
    font-family: "Menlo", "Monaco", "Courier New", monospace;
    line-height: 1.5;
  }

  .markdown :global(blockquote) {
    @apply my-4 border-l-4 border-primary pl-4 italic;
  }

  .markdown :global(ul) {
    @apply my-3 list-disc pl-6;
  }

  .markdown :global(ol) {
    @apply my-3 list-decimal pl-6;
  }

  .markdown :global(li) {
    @apply my-1;
  }

  .markdown :global(hr) {
    @apply my-6 border-t border-base-300;
  }

  /* Table wrapper for horizontal scroll on mobile */
  .markdown :global(table) {
    @apply my-4 w-full border-collapse;
    display: block;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }

  @media (min-width: 768px) {
    .markdown :global(table) {
      display: table;
    }
  }

  .markdown :global(th) {
    @apply border border-base-300 bg-base-200 p-2 font-semibold;
    white-space: nowrap;
  }

  @media (min-width: 768px) {
    .markdown :global(th) {
      white-space: normal;
    }
  }

  .markdown :global(td) {
    @apply border border-base-300 p-2;
    white-space: nowrap;
  }

  @media (min-width: 768px) {
    .markdown :global(td) {
      white-space: normal;
    }
  }

  .markdown :global(img) {
    @apply my-4 h-auto max-w-full rounded-lg;
  }

  /* Profile mentions - ensure proper vertical alignment */
  .markdown :global(.inline-flex) {
    vertical-align: middle;
  }

  .markdown--comment {
    @apply text-sm leading-relaxed;
  }

  .markdown--comment :global(h1) {
    @apply mb-3 mt-4 text-xl font-bold;
  }

  .markdown--comment :global(h2) {
    @apply mb-2 mt-3 text-lg font-semibold;
  }

  .markdown--comment :global(h3) {
    @apply mb-2 mt-3 text-base font-semibold;
  }

  .markdown--comment :global(h4) {
    @apply mb-2 mt-2 text-sm font-semibold;
  }

  .markdown--comment :global(h5) {
    @apply mb-1 mt-2 text-sm font-semibold;
  }

  .markdown--comment :global(h6) {
    @apply mb-1 mt-2 text-xs font-semibold;
  }

  .markdown--comment :global(p) {
    @apply my-2;
  }

  .markdown--comment :global(ul) {
    @apply my-2 list-disc pl-5;
  }

  .markdown--comment :global(ol) {
    @apply my-2 list-decimal pl-5;
  }

  .markdown--comment :global(li) {
    @apply my-1;
  }

  .markdown--comment :global(blockquote) {
    @apply my-3 border-l-4 border-primary/70 pl-3 italic;
  }

  .markdown--comment :global(pre) {
    @apply my-3;
  }

  .markdown--comment :global(hr) {
    @apply my-4 border-t border-base-300;
  }

  .markdown--comment :global(table) {
    @apply my-3;
  }

  .markdown--comment :global(img) {
    @apply my-3;
  }

  .markdown--inline {
    @apply text-xs leading-snug;
  }

  .markdown--inline :global(p) {
    @apply my-1;
  }

  .markdown--inline :global(ul) {
    @apply my-1 list-disc pl-4;
  }

  .markdown--inline :global(ol) {
    @apply my-1 list-decimal pl-4;
  }

  .markdown--inline :global(blockquote) {
    @apply my-2 border-l-2 pl-2;
  }

  .markdown--inline :global(pre) {
    @apply my-2 p-2 text-xs;
  }

  .markdown--inline :global(img) {
    @apply my-1 max-h-32 object-contain;
  }
</style>

<script lang="ts">
  import {Marked} from "marked"
  import DOMPurify from "dompurify"
  import "highlight.js/styles/github-dark.css"
  import {getContext} from "svelte"
  import {REPO_RELAYS_KEY} from "@app/core/git-state"
  import {normalizeRelayUrl} from "@welshman/util"
  import type {TrustedEvent} from "@welshman/util"
  import {
    createNostrTokenizer,
    createEmailTokenizer,
    createCashuTokenizer,
    createInvoiceTokenizer,
  } from "./markdown/markdownTokenizers.js"
  import {createTokenWalker} from "./markdown/markdownTokenWalker.js"
  import {createRenderers} from "./markdown/markdownRenderers.js"
  import {
    mountPlaceholderComponents,
    cleanupMountedComponents,
    type MountedComponent,
  } from "./markdown/markdownComponentMounter.js"
  import BlossomAttachmentList from "@app/components/BlossomAttachmentList.svelte"
  import {getEventAttachments, stripAttachmentUrlLines} from "@app/util/attachments"
  import {clip} from "@app/util/toast"

  interface Props {
    content?: string
    relays?: string[]
    event?: TrustedEvent
    url?: string
    minimalQuote?: boolean
    hideMediaAtDepth?: number
    showMedia?: boolean
    depth?: number
    communitySectionName?: string
    variant?: "default" | "body" | "comment" | "inline"
  }

  const {
    content = "",
    relays,
    event,
    url,
    minimalQuote = false,
    hideMediaAtDepth = 1,
    showMedia = true,
    depth = 0,
    communitySectionName = "",
    variant = "default",
  }: Props = $props()

  // ============================================================================
  // Reactive State
  // ============================================================================

  let sanitizedContent = $state("")
  let containerElement: HTMLDivElement | undefined = $state()
  let mountedComponents: MountedComponent[] = $state([])
  const attachments = $derived(getEventAttachments(event))
  const markdownContent = $derived(stripAttachmentUrlLines(content, attachments))

  // ============================================================================
  // Relay Configuration
  // ============================================================================
  // Determine which relays to use: props > context > empty array

  const contextRelays = getContext<string[]>(REPO_RELAYS_KEY)
  const defaultRelays = $derived.by(() => {
    if (relays && relays.length > 0) {
      return relays.map((u: string) => normalizeRelayUrl(u)).filter(Boolean) as string[]
    }
    if (contextRelays && contextRelays.length > 0) {
      return contextRelays.map((u: string) => normalizeRelayUrl(u)).filter(Boolean) as string[]
    }
    return []
  })

  // ============================================================================
  // Marked Instance Creation
  // ============================================================================
  // Creates a configured Marked instance with Nostr-specific tokenizers and renderers

  const createMarkedInstance = () => {
    const options = {
      event,
      url,
      minimalQuote,
      depth,
      hideMediaAtDepth,
      showMedia,
      communitySectionName,
    }

    return new Marked({
      extensions: [
        createCashuTokenizer(),
        createInvoiceTokenizer(),
        createNostrTokenizer(options),
        createEmailTokenizer(),
      ],
      async: true,
      breaks: true,
      walkTokens: createTokenWalker({defaultRelays: defaultRelays}),
      renderer: createRenderers(options),
    })
  }

  // ============================================================================
  // Content Parsing Effect
  // ============================================================================
  // Parses markdown content and sanitizes it. Re-runs when content or props change.
  // Note: This will re-run if event/url/etc change, but that's usually fine since
  // we want to re-parse with updated context (e.g., new event for mentions).

  $effect(() => {
    const currentContent = markdownContent
    let cancelled = false
    if (!currentContent) {
      sanitizedContent = ""
      return
    }

    // Parse asynchronously to avoid blocking
    ;(async () => {
      const markedInstance = createMarkedInstance()
      const parsed = await markedInstance.parse(currentContent)

      // Guard: Only update if content hasn't changed during async operation
      if (!cancelled && markdownContent === currentContent) {
        sanitizedContent = DOMPurify.sanitize(parsed, {
          FORBID_TAGS: showMedia
            ? []
            : ["img", "video", "audio", "source", "picture", "iframe", "object", "embed"],
          ADD_ATTR: [
            "target",
            "title",
            "data-pubkey",
            "data-url",
            "data-event-id",
            "data-type",
            "data-id",
            "data-relays",
            "data-kind",
            "data-identifier",
            "data-minimal",
            "data-depth",
            "data-hide-media",
            "data-token",
          ],
          ADD_TAGS: ["span"],
        })
      }
    })()
    return () => {
      cancelled = true
    }
  })

  // ============================================================================
  // Component Mounting Effect
  // ============================================================================
  // Mounts Svelte components for placeholders (mentions, quotes, etc.) after
  // the sanitized HTML is rendered. Only re-mounts when sanitizedContent changes
  // to avoid unnecessary work.

  let lastMountKey = ""

  const enhanceCodeBlockCopyButtons = (container: HTMLElement) => {
    const timers: Array<ReturnType<typeof setTimeout>> = []
    const pres = container.querySelectorAll("pre")

    for (const pre of pres) {
      if (pre.querySelector(".markdown-code-copy-btn")) continue
      const codeEl = pre.querySelector("code")
      const codeText = (codeEl?.textContent ?? pre.textContent ?? "").trim()
      if (!codeText) continue

      const button = document.createElement("button")
      button.type = "button"
      button.className = "markdown-code-copy-btn"
      button.textContent = "Copy"
      button.title = "Copy code"
      button.setAttribute("aria-label", "Copy code")
      button.addEventListener("click", event => {
        event.stopPropagation()
        clip(codeText, "Code copied to clipboard")
        button.textContent = "Copied"
        button.setAttribute("aria-label", "Code copied")
        const timer = setTimeout(() => {
          button.textContent = "Copy"
          button.setAttribute("aria-label", "Copy code")
        }, 1500)
        timers.push(timer)
      })
      pre.appendChild(button)
    }

    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  }

  $effect(() => {
    const currentContainer = containerElement
    const currentSanitizedContent = sanitizedContent

    // Only mount if content actually changed (prevents unnecessary re-mounting)
    const mountKey = `${currentSanitizedContent}\n${communitySectionName}`

    if (!currentContainer || !currentSanitizedContent || mountKey === lastMountKey) {
      return
    }

    lastMountKey = mountKey

    // Clean up previously mounted components
    cleanupMountedComponents(mountedComponents)
    mountedComponents = []

    let cleanupCopyButtons: (() => void) | undefined

    // Defer mounting to next tick to ensure DOM is ready
    const mountTimer = setTimeout(() => {
      // Guard: Check container still exists and content hasn't changed
      if (!currentContainer || sanitizedContent !== currentSanitizedContent) {
        return
      }

      mountedComponents = mountPlaceholderComponents(currentContainer, {
        event,
        url,
        minimalQuote,
        depth,
        hideMediaAtDepth,
        communitySectionName,
      })
      cleanupCopyButtons = enhanceCodeBlockCopyButtons(currentContainer)
    }, 0)

    // Cleanup on unmount
    return () => {
      clearTimeout(mountTimer)
      cleanupCopyButtons?.()
      cleanupMountedComponents(mountedComponents)
    }
  })
</script>

<div
  class="markdown w-full max-w-full overflow-hidden"
  class:markdown--comment={variant === "comment" || variant === "inline"}
  class:markdown--inline={variant === "inline"}
  bind:this={containerElement}>
  {@html sanitizedContent}
</div>
{#if showMedia}<BlossomAttachmentList {attachments} {event} {variant} />{/if}
