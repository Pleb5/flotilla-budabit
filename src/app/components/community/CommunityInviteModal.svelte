<script lang="ts">
  import {pubkey} from "@welshman/app"
  import Copy from "@assets/icons/copy.svg?dataurl"
  import AltArrowLeft from "@assets/icons/alt-arrow-left.svg?dataurl"
  import UserPlus from "@assets/icons/user-plus.svg?dataurl"
  import Icon from "@lib/components/Icon.svelte"
  import Button from "@lib/components/Button.svelte"
  import Field from "@lib/components/Field.svelte"
  import ModalHeader from "@lib/components/ModalHeader.svelte"
  import ModalFooter from "@lib/components/ModalFooter.svelte"
  import QRCode from "@app/components/QRCode.svelte"
  import {type CommunityDefinition} from "@app/core/community"
  import {
    getDefaultInviteSectionName,
    makeCommunityInviteUrl,
  } from "@app/core/community-invite"
  import {activeUserCommunityRefs} from "@app/core/community-state"
  import {closeTopModal} from "@app/util/modal"
  import {clip} from "@app/util/toast"

  type Props = {
    definition?: CommunityDefinition
    initialSectionName?: string
    inviteePubkey?: string
  }

  const {definition, initialSectionName = "", inviteePubkey: _inviteePubkey = ""}: Props = $props()

  const selectableDefinitions = $derived.by(() => {
    const byAddress = new Map<string, CommunityDefinition>()
    if (definition) byAddress.set(definition.pointer.address, definition)
    for (const ref of $activeUserCommunityRefs) {
      if (!byAddress.has(ref.definition.pointer.address)) {
        byAddress.set(ref.definition.pointer.address, ref.definition)
      }
    }
    return Array.from(byAddress.values())
  })

  let selectedCommunityAddress = $state(definition?.pointer.address || "")
  let selectedSectionName = $state(initialSectionName)

  const activeDefinition = $derived.by(() => {
    if (definition && (!selectedCommunityAddress || selectedCommunityAddress === definition.pointer.address)) {
      return definition
    }
    return (
      selectableDefinitions.find(item => item.pointer.address === selectedCommunityAddress) ||
      definition ||
      selectableDefinitions[0]
    )
  })

  const sections = $derived(activeDefinition?.sections || [])

  $effect(() => {
    const current = activeDefinition
    if (!current) return
    if (!selectedCommunityAddress) {
      selectedCommunityAddress = current.pointer.address
    }
    const matchesCurrent = current.sections.some(section => section.name === selectedSectionName)
    if (!matchesCurrent) {
      selectedSectionName = getDefaultInviteSectionName(current)
    }
  })

  const inviteUrl = $derived(
    activeDefinition
      ? makeCommunityInviteUrl({
          community: activeDefinition.pointer,
          definitionRelays: activeDefinition.relays,
          sectionName: selectedSectionName,
          inviterPubkey: $pubkey || undefined,
        })
      : "",
  )

  const copyLink = () => {
    if (inviteUrl) clip(inviteUrl)
  }

  const close = () => closeTopModal()
</script>

<div class="column gap-4" data-testid="community-invite-modal">
  <ModalHeader>
    {#snippet title()}
      <div class="flex items-center gap-2">
        <Icon icon={UserPlus} />
        <span>Invite to {activeDefinition?.metadata.name || "Community"}</span>
      </div>
    {/snippet}
    {#snippet info()}
      <p>Share an invite link or QR code. Links carry no secret and do not grant access on their own.</p>
    {/snippet}
  </ModalHeader>

  {#if !activeDefinition}
    <p class="rounded-box bg-base-200 p-4 text-sm opacity-75">
      Join or open a community before generating an invite link.
    </p>
  {:else}
    {#if !definition && selectableDefinitions.length > 1}
      <Field>
        {#snippet label()}
          <p>Community</p>
        {/snippet}
        {#snippet input()}
          <select
            class="select select-bordered w-full"
            aria-label="Community"
            bind:value={selectedCommunityAddress}>
            {#each selectableDefinitions as item (item.pointer.address)}
              <option value={item.pointer.address}>{item.metadata.name}</option>
            {/each}
          </select>
        {/snippet}
      </Field>
    {/if}

    <Field>
      {#snippet label()}
        <p>Section</p>
      {/snippet}
      {#snippet input()}
        <select
          class="select select-bordered w-full"
          aria-label="Invite section"
          bind:value={selectedSectionName}>
          {#each sections as section (section.name)}
            <option value={section.name}>{section.name}</option>
          {/each}
        </select>
      {/snippet}
      {#snippet info()}
        <p>Invitees will land on the application form for <strong>{selectedSectionName}</strong>.</p>
      {/snippet}
    </Field>

    {#if inviteUrl}
      <div class="flex flex-col gap-3 rounded-box border border-base-300 bg-base-200/50 p-4">
        <div class="mx-auto w-full max-w-[220px]">
          {#key inviteUrl}
            <QRCode code={inviteUrl} />
          {/key}
        </div>
        <div class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <input
              type="text"
              readonly
              aria-label="Invite link"
              value={inviteUrl}
              class="input input-bordered input-sm min-w-0 flex-1 font-mono text-xs"
              onclick={event => event.currentTarget.select()} />
            <Button class="btn btn-primary btn-sm shrink-0" onclick={copyLink}>
              <Icon icon={Copy} size={4} />
              Copy
            </Button>
          </div>
          <p class="text-xs opacity-70">
            Anyone with this link can view the community and submit an application. A section
            moderator or owner must still approve access.
          </p>
        </div>
      </div>
    {/if}
  {/if}

  <ModalFooter>
    <Button class="btn btn-link" onclick={close}>
      <Icon icon={AltArrowLeft} />
      Close
    </Button>
  </ModalFooter>
</div>
