<script lang="ts">
  import {onDestroy, onMount} from "svelte"
  import {writable} from "svelte/store"
  import {pubkey} from "@welshman/app"
  import {isMobile, preventDefault} from "@lib/html"
  import {fly} from "@lib/transition"
  import Paperclip from "@assets/icons/paperclip-2.svg?dataurl"
  import Icon from "@lib/components/Icon.svelte"
  import Button from "@lib/components/Button.svelte"
  import ModalFooter from "@lib/components/ModalFooter.svelte"
  import BlossomUploadStatus from "@app/components/BlossomUploadStatus.svelte"
  import EditorContent from "@app/editor/EditorContent.svelte"
  import {publishComment} from "@app/core/commands"
  import {makeEditor, plainTextToTiptapHTML} from "@app/editor"
  import {
    clearComposerDraft,
    flushComposerDraftSave,
    readComposerDraft,
    scheduleComposerDraftSave,
  } from "@app/util/drafts"
  import {pushToast} from "@app/util/toast"
  import type {BlossomUploadStage} from "@app/core/blossom"

  const {url, event, onClose, onSubmit} = $props()

  const uploading = writable(false)
  const uploadStage = writable<BlossomUploadStage>("idle")

  const selectFiles = () => editor.then(ed => ed.commands.selectFiles())

  const draftKey = $derived(event?.id ? `reply:${event.id}` : "")
  let alive = true
  let suppressDraftUpdate = false
  let draftLoadGeneration = 0
  let activeDraftAccount = ""
  let activeDraftKey = ""
  let editorInstance: Awaited<typeof editor> | null = null

  const submit = async () => {
    if ($uploading) return

    const ed = await editor
    const content = ed.getText({blockSeparator: "\n"}).trim()
    const tags = ed.storage.nostr.getEditorTags()

    if (!content) {
      return pushToast({
        theme: "error",
        message: "Please provide a message for your reply.",
      })
    }

    if ($pubkey && draftKey) clearComposerDraft($pubkey, draftKey)
    onSubmit(publishComment({event, content, tags, relays: [url]}))
  }

  const editor = makeEditor({url, submit, uploadStage, uploading, autofocus: !isMobile})

  const handleEditorUpdate = () => {
    if (suppressDraftUpdate || !alive || !editorInstance) return
    if (!activeDraftAccount || !activeDraftKey) return
    scheduleComposerDraftSave(activeDraftAccount, activeDraftKey, {
      text: editorInstance.getText({blockSeparator: "\n"}),
    })
  }

  editor.then(ed => {
    if (!alive) return
    editorInstance = ed
    ed.on("update", handleEditorUpdate)
  })

  $effect(() => {
    const nextAccount = $pubkey || ""
    const nextDraftKey = draftKey

    if (activeDraftAccount && activeDraftKey) {
      flushComposerDraftSave(activeDraftAccount, activeDraftKey)
    }

    activeDraftAccount = nextAccount
    activeDraftKey = nextDraftKey

    const generation = ++draftLoadGeneration
    const savedText =
      nextAccount && nextDraftKey ? readComposerDraft(nextAccount, nextDraftKey)?.text || "" : ""

    void editor.then(ed => {
      if (!alive || generation !== draftLoadGeneration) return
      const currentText = ed.getText({blockSeparator: "\n"})
      if (currentText === savedText) return

      suppressDraftUpdate = true
      try {
        ed.commands.setContent(savedText ? plainTextToTiptapHTML(savedText) : "", false)
      } finally {
        suppressDraftUpdate = false
      }
    })
  })

  onDestroy(() => {
    alive = false
    if (activeDraftAccount && activeDraftKey) {
      flushComposerDraftSave(activeDraftAccount, activeDraftKey)
    }
    editorInstance?.off("update", handleEditorUpdate)
  })

  let form: HTMLElement
  let spacer: HTMLElement

  onMount(() => {
    setTimeout(() => {
      spacer.scrollIntoView({block: "end", behavior: "smooth"})
    })

    const observer = new ResizeObserver(() => {
      spacer!.style.minHeight = `${form!.offsetHeight}px`
    })

    observer.observe(form!)

    return () => {
      observer.unobserve(form!)
    }
  })
</script>

<div bind:this={spacer}></div>
<form
  in:fly
  bind:this={form}
  onsubmit={preventDefault(submit)}
  class="cb cw fixed z-feature -mx-2 pt-3">
  <div class="card2 mx-2 my-2 bg-neutral">
    <div class="relative">
      <div class="note-editor flex-grow overflow-hidden">
        <EditorContent {editor} />
      </div>
      <Button
        data-tip="Add an image"
        aria-label="Add an image"
        class="tooltip tooltip-left absolute bottom-1 right-2"
        onclick={selectFiles}>
        {#if $uploading}
          <span class="loading loading-spinner loading-xs"></span>
        {:else}
          <Icon icon={Paperclip} size={3} />
        {/if}
      </Button>
      <div class="mt-2">
        <BlossomUploadStatus stage={$uploadStage} />
      </div>
    </div>
    <ModalFooter>
      <Button class="btn btn-link" onclick={onClose}>Cancel</Button>
      <Button type="submit" class="btn btn-primary">Post Reply</Button>
    </ModalFooter>
  </div>
</form>
