<script lang="ts">
  import {onDestroy} from "svelte"
  import {Check, Copy} from "@lucide/svelte"
  import {clip} from "@app/util/toast"

  const {value, isBlock} = $props()

  const trimmed = $derived(String(value ?? "").trim())
  let copied = $state(false)
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  const copyCode = (event: MouseEvent) => {
    event.stopPropagation()
    if (!trimmed) return
    clip(trimmed, "Code copied to clipboard")
    copied = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied = false
    }, 1500)
  }

  onDestroy(() => {
    if (copiedTimer) clearTimeout(copiedTimer)
  })
</script>

{#if isBlock}
  <div class="group/code relative my-1 w-full">
    <code
      class="block w-full overflow-auto whitespace-pre rounded bg-neutral px-3 py-2 pr-12 text-neutral-content">
      {trimmed}
    </code>
    {#if trimmed}
      <button
        type="button"
        class="btn btn-ghost btn-xs absolute right-1.5 top-1.5 h-6 min-h-6 gap-1 bg-neutral/80 px-1.5 text-neutral-content opacity-80 transition-opacity hover:bg-neutral hover:opacity-100 focus-visible:opacity-100 sm:opacity-0 sm:group-hover/code:opacity-100"
        aria-label={copied ? "Code copied" : "Copy code"}
        title={copied ? "Copied" : "Copy code"}
        onclick={copyCode}>
        {#if copied}
          <Check class="h-3.5 w-3.5" />
        {:else}
          <Copy class="h-3.5 w-3.5" />
        {/if}
      </button>
    {/if}
  </div>
{:else}
  <code class="w-full overflow-auto whitespace-pre rounded bg-neutral px-1 text-neutral-content">
    {trimmed}
  </code>
{/if}
