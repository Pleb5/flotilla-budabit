<script lang="ts">
  import {writable} from "svelte/store"
  import {makeEvent, prep, ZAP_GOAL} from "@welshman/util"
  import {pubkey} from "@welshman/app"
  import {isMobile, preventDefault} from "@lib/html"
  import Paperclip from "@assets/icons/paperclip-2.svg?dataurl"
  import Bolt from "@assets/icons/bolt.svg?dataurl"
  import AltArrowLeft from "@assets/icons/alt-arrow-left.svg?dataurl"
  import Icon from "@lib/components/Icon.svelte"
  import Field from "@lib/components/Field.svelte"
  import FieldInline from "@lib/components/FieldInline.svelte"
  import Button from "@lib/components/Button.svelte"
  import ModalHeader from "@lib/components/ModalHeader.svelte"
  import ModalFooter from "@lib/components/ModalFooter.svelte"
  import BlossomUploadStatus from "@app/components/BlossomUploadStatus.svelte"
  import EditorContent from "@app/editor/EditorContent.svelte"
  import {pushToast} from "@app/util/toast"
  import {makeEditor} from "@app/editor"
  import type {BlossomUploadStage} from "@app/core/blossom"
  import {activeExactCommunityDefinition} from "@app/core/community-state"
  import {normalizePublicationRelays, startPublication} from "@app/core/publication-operations"
  import {makeExactCommunityGoalPath, parseExactCommunityRouteParam} from "@app/util/routes"

  type Props = {
    url: string
    h?: string
  }

  const {url, h}: Props = $props()
  const community = $derived(parseExactCommunityRouteParam(url))

  const uploading = writable(false)
  const uploadStage = writable<BlossomUploadStage>("idle")

  const back = () => history.back()

  const selectFiles = () => editor.then(ed => ed.commands.selectFiles())

  const submit = async () => {
    if ($uploading || submitting) return
    if (!$pubkey) return pushToast({theme: "error", message: "Sign in to create a funding goal."})

    if (!content) {
      return pushToast({
        theme: "error",
        message: "Please provide a title for your funding goal.",
      })
    }

    submitting = true

    try {
      const ed = await editor
      const summary = ed.getText({blockSeparator: "\n"}).trim()

      if (!summary.trim()) {
        return pushToast({
          theme: "error",
          message: "Please provide details about your funding goal.",
        })
      }

      const publishRelay = normalizePublicationRelays([url])[0]!

      const tags = [
        ...ed.storage.nostr.getEditorTags(),
        ["summary", summary],
        ["amount", String(amount)],
        ["relays", publishRelay],
      ]

      if (h) {
        tags.push(["h", h])
      }

      const event = prep(makeEvent(ZAP_GOAL, {content, tags}), $pubkey)
      startPublication({
        relays: [publishRelay],
        event,
        label: "Funding goal",
        href: community ? makeExactCommunityGoalPath(community, event.id) : undefined,
        preview: "retain-on-failure",
      })

      history.back()
    } catch (error) {
      pushToast({
        theme: "error",
        message: error instanceof Error ? error.message : "Failed to create funding goal.",
      })
    } finally {
      submitting = false
    }
  }

  const editor = makeEditor({
    url,
    blossomContext:
      h && $activeExactCommunityDefinition?.communityId === h
        ? {
            type: "community",
            communityAddress: $activeExactCommunityDefinition.pointer.address,
          }
        : undefined,
    submit,
    uploadStage,
    uploading,
    placeholder: "What's on your mind?",
  })

  let content = $state("")
  let amount = $state(1000)
  let submitting = $state(false)
</script>

<form class="column gap-4" onsubmit={preventDefault(submit)}>
  <ModalHeader>
    {#snippet title()}
      <div>Create a Funding Goal</div>
    {/snippet}
    {#snippet info()}
      <div>Request contributions for your funding goal.</div>
    {/snippet}
  </ModalHeader>
  <div class="col-8 relative">
    <Field>
      {#snippet label()}
        <p>Title*</p>
      {/snippet}
      {#snippet input()}
        <label class="input input-bordered flex w-full items-center gap-2">
          <!-- svelte-ignore a11y_autofocus -->
          <input
            autofocus={!isMobile}
            bind:value={content}
            class="grow"
            type="text"
            placeholder="What do funds go towards?" />
        </label>
      {/snippet}
    </Field>
    <div class="relative">
      <Field>
        {#snippet label()}
          <p>Details*</p>
        {/snippet}
        {#snippet input()}
          <div class="note-editor flex-grow overflow-hidden">
            <EditorContent {editor} />
          </div>
        {/snippet}
      </Field>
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
    <div class="flex flex-col gap-1">
      <FieldInline>
        {#snippet label()}
          Goal Amount (sats)*
        {/snippet}
        {#snippet input()}
          <div class="flex flex-grow justify-end">
            <label class="input input-bordered flex items-center gap-2">
              <Icon icon={Bolt} />
              <input bind:value={amount} type="number" class="w-28" />
              <p class="opacity-50">sats</p>
            </label>
          </div>
        {/snippet}
      </FieldInline>
      <input
        class="range range-primary -mt-2"
        type="range"
        min="1000"
        max="100000"
        step="1000"
        bind:value={amount} />
    </div>
  </div>
  <ModalFooter>
    <Button class="btn btn-link" onclick={back}>
      <Icon icon={AltArrowLeft} />
      Go back
    </Button>
    <Button type="submit" class="btn btn-primary" disabled={$uploading || submitting}
      >Create Goal</Button>
  </ModalFooter>
</form>
