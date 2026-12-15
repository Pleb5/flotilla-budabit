<script lang="ts">
  import {goto} from "$app/navigation"
  import * as nip19 from "nostr-tools/nip19"
  import {pubkey} from "@welshman/app"
  import type {TrustedEvent} from "@welshman/util"
  import Copy from "@assets/icons/copy.svg?dataurl"
  import AltArrowLeft from "@assets/icons/alt-arrow-left.svg?dataurl"
  import Letter from "@assets/icons/letter-opened.svg?dataurl"
  import ShieldUser from "@assets/icons/shield-user.svg?dataurl"
  import UserPlus from "@assets/icons/user-plus.svg?dataurl"
  import {preventDefault} from "@lib/html"
  import Icon from "@lib/components/Icon.svelte"
  import Button from "@lib/components/Button.svelte"
  import Divider from "@lib/components/Divider.svelte"
  import Field from "@lib/components/Field.svelte"
  import ModalHeader from "@lib/components/ModalHeader.svelte"
  import ModalFooter from "@lib/components/ModalFooter.svelte"
  import Spinner from "@lib/components/Spinner.svelte"
  import ProfileCircle from "@app/components/ProfileCircle.svelte"
  import ProfileName from "@app/components/ProfileName.svelte"
  import QRCode from "@app/components/QRCode.svelte"
  import {parseAddressRef, type CommunityDefinition} from "@app/core/community"
  import {grantCommunitySectionMemberDirectly} from "@app/core/community-direct-grant"
  import {
    getDefaultInviteSectionName,
    makeCommunityInviteUrl,
  } from "@app/core/community-invite"
  import {getGrantCapability} from "@app/core/community-permissions"
  import {getCommunityScopedPublishRelays} from "@app/core/community-relays"
  import {isCommunityAdmin} from "@app/core/community-reports"
  import {
    activeCommunityDescriptor,
    activeCommunityProfileListEvents,
    activeCommunityReportState,
    activeExactCommunityDefinition,
    activeUserCommunityRefs,
    communityMemberReportStates,
    hydratePubkeyProfiles,
    loadCommunityEventsWithStatus,
    makeCommunityProfileListFilters,
  } from "@app/core/community-state"
  import {sendDirectMessage} from "@app/core/dm-send"
  import {closeTopModal} from "@app/util/modal"
  import {normalizePubkey} from "@app/util/pubkeys"
  import {makeChatPath} from "@app/util/routes"
  import {clip, pushToast} from "@app/util/toast"

  type Props = {
    definition?: CommunityDefinition
    initialSectionName?: string
    inviteePubkey?: string
  }

  const {definition, initialSectionName = "", inviteePubkey = ""}: Props = $props()

  const formatInitialInviteeInput = (value: string) => {
    const hex = normalizePubkey(value)
    if (!hex) return ""
    try {
      return nip19.npubEncode(hex)
    } catch {
      return hex
    }
  }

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

  type DirectGrantSnapshot = {
    communityAddress: string
    communityName: string
    pubkey: string
    sectionName: string
    inviteUrl: string
    alreadyGranted: boolean
  }

  let selectedCommunityAddress = $state(definition?.pointer.address || "")
  let selectedSectionName = $state(initialSectionName)
  let directAddInput = $state(formatInitialInviteeInput(inviteePubkey))
  let directGranting = $state(false)
  let directGrantStatus = $state("")
  let directGrantError = $state("")
  let directGranted = $state<DirectGrantSnapshot | null>(null)
  let sendingDm = $state(false)
  let dmSent = $state(false)
  let dmError = $state("")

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

  type AuthorityLoadState = "loading" | "ready" | "unavailable"

  let nonActiveAuthorityAddress = $state("")
  let nonActiveAuthorityState = $state<AuthorityLoadState>("loading")
  let nonActiveAuthorityError = $state("")
  let nonActiveProfileListEvents = $state<TrustedEvent[]>([])
  let nonActiveAuthorityRefreshTick = $state(0)

  const isCurrentActiveCommunity = $derived(
    Boolean(
      activeDefinition &&
      $activeExactCommunityDefinition?.pointer.address === activeDefinition.pointer.address,
    ),
  )
  const currentCommunityAuthorityState = $derived<AuthorityLoadState>(
    activeDefinition &&
      $activeCommunityDescriptor?.community.address === activeDefinition.pointer.address
      ? $activeCommunityDescriptor.authorityReadiness.state
      : "loading",
  )

  $effect(() => {
    const current = activeDefinition
    const viewer = $pubkey
    const active = isCurrentActiveCommunity
    void nonActiveAuthorityRefreshTick

    if (!current || !viewer || active) {
      nonActiveAuthorityAddress = ""
      nonActiveAuthorityState = "loading"
      nonActiveAuthorityError = ""
      nonActiveProfileListEvents = []
      return
    }

    const address = current.pointer.address
    const relays = getCommunityScopedPublishRelays(current)
    const filters = makeCommunityProfileListFilters(current)
    const controller = new AbortController()

    nonActiveAuthorityAddress = address
    nonActiveAuthorityState = "loading"
    nonActiveAuthorityError = ""
    nonActiveProfileListEvents = []

    if (filters.length === 0) {
      nonActiveAuthorityState = "ready"
      return () => controller.abort()
    }

    if (relays.length === 0) {
      nonActiveAuthorityState = "unavailable"
      nonActiveAuthorityError = "Community definition must declare at least one relay."
      return () => controller.abort()
    }

    void loadCommunityEventsWithStatus(relays, filters, {
      authenticate: true,
      settle: "all",
      signal: controller.signal,
    })
      .then(result => {
        if (controller.signal.aborted) return

        const primaryRelay = relays[0]
        const primaryComplete =
          result.complete ||
          (Boolean(primaryRelay) &&
            !result.failedRelays.includes(primaryRelay) &&
            !result.timedOutRelays.includes(primaryRelay) &&
            result.outcomes?.[primaryRelay] === "complete")

        nonActiveProfileListEvents = result.events
        if (primaryComplete) {
          nonActiveAuthorityState = "ready"
        } else {
          nonActiveAuthorityState = "unavailable"
          nonActiveAuthorityError =
            "Could not load this community's membership lists from its primary relay."
        }
      })
      .catch(error => {
        if (controller.signal.aborted) return
        nonActiveAuthorityState = "unavailable"
        nonActiveAuthorityError =
          error instanceof Error
            ? error.message
            : "Could not load this community's membership lists."
      })

    return () => controller.abort()
  })

  const selectedCommunityAuthorityState = $derived<AuthorityLoadState>(
    !activeDefinition
      ? "loading"
      : isCurrentActiveCommunity
        ? currentCommunityAuthorityState
        : nonActiveAuthorityAddress === activeDefinition.pointer.address
          ? nonActiveAuthorityState
          : "loading",
  )
  const selectedCommunityAuthorityReady = $derived(selectedCommunityAuthorityState === "ready")

  const effectiveProfileListEvents = $derived(
    isCurrentActiveCommunity
      ? $activeCommunityProfileListEvents
      : nonActiveAuthorityAddress === activeDefinition?.pointer.address
        ? nonActiveProfileListEvents
        : [],
  )
  const effectiveReportState = $derived(
    activeDefinition
      ? isCurrentActiveCommunity
        ? $activeCommunityReportState
        : $communityMemberReportStates.get(activeDefinition.pointer.address)
      : undefined,
  )

  const mayHaveGrantAuthority = $derived.by(() => {
    if (!$pubkey || !activeDefinition || !selectedSectionName) return false
    const viewer = normalizePubkey($pubkey)
    if (!viewer) return false
    if (isCommunityAdmin(activeDefinition, viewer)) return true

    const section = activeDefinition.sections.find(item => item.name === selectedSectionName)
    return Boolean(
      section?.profileLists.some(ref => parseAddressRef(ref.address)?.pubkey === viewer),
    )
  })

  const grantCapability = $derived(
    $pubkey && activeDefinition && selectedSectionName && selectedCommunityAuthorityReady
      ? getGrantCapability({
          definition: activeDefinition,
          userPubkey: $pubkey,
          sectionName: selectedSectionName,
          profileListEvents: effectiveProfileListEvents,
          reportState: effectiveReportState,
        })
      : {canManageList: false, canGrant: false},
  )
  const canAddDirectly = $derived(selectedCommunityAuthorityReady && grantCapability.canGrant)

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

  const resolvedDirectPubkey = $derived(normalizePubkey(directAddInput))
  const directInputInvalid = $derived(Boolean(directAddInput.trim() && !resolvedDirectPubkey))
  const profileRelays = $derived(activeDefinition?.relays || [])

  $effect(() => {
    if (!resolvedDirectPubkey || profileRelays.length === 0) return
    void hydratePubkeyProfiles({pubkeys: [resolvedDirectPubkey], relayHints: profileRelays}).catch(
      () => undefined,
    )
  })

  const directGrantSelectionKey = $derived(
    `${activeDefinition?.pointer.address || ""}|${selectedSectionName}|${directAddInput.trim()}`,
  )
  let lastDirectGrantSelectionKey = ""

  $effect(() => {
    const nextKey = directGrantSelectionKey
    if (lastDirectGrantSelectionKey && nextKey !== lastDirectGrantSelectionKey) {
      directGranted = null
      directGrantError = ""
      dmSent = false
      dmError = ""
    }
    lastDirectGrantSelectionKey = nextKey
  })

  const copyLink = () => {
    if (inviteUrl) void clip(inviteUrl)
  }

  const handleDirectGrant = async () => {
    if (directGranting || sendingDm || !activeDefinition || !$pubkey || !canAddDirectly) return
    if (!resolvedDirectPubkey) {
      directGrantError = "Paste a valid Nostr npub, nprofile, or 64-character hex pubkey."
      return
    }

    const targetDefinition = activeDefinition
    const targetCommunityAddress = targetDefinition.pointer.address
    const targetCommunityName = targetDefinition.metadata.name
    const targetPubkey = resolvedDirectPubkey
    const targetSection = selectedSectionName
    const targetUrl = inviteUrl
    const targetProfileListEvents = effectiveProfileListEvents
    const targetReportState = effectiveReportState
    const targetSelectionKey = directGrantSelectionKey

    directGranting = true
    directGrantError = ""
    directGrantStatus = "Preparing membership grant..."
    directGranted = null
    dmSent = false
    dmError = ""

    try {
      const result = await grantCommunitySectionMemberDirectly({
        definition: targetDefinition,
        actorPubkey: $pubkey,
        targetPubkey,
        sectionName: targetSection,
        profileListEvents: targetProfileListEvents,
        reportState: targetReportState,
        onStatus: message => (directGrantStatus = message),
      })

      if (directGrantSelectionKey === targetSelectionKey) {
        directGranted = {
          communityAddress: targetCommunityAddress,
          communityName: targetCommunityName,
          pubkey: targetPubkey,
          sectionName: targetSection,
          inviteUrl: targetUrl,
          alreadyGranted: result.alreadyGranted,
        }
      }
      pushToast({
        theme: "success",
        message: result.alreadyGranted
          ? `This account already has access to ${targetSection}.`
          : `Added member directly to ${targetSection}.`,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : "Direct grant failed."
      if (directGrantSelectionKey === targetSelectionKey) {
        directGrantError = message
      }
      pushToast({theme: "error", message})
    } finally {
      directGranting = false
      directGrantStatus = ""
    }
  }

  const handleSendInviteDm = async () => {
    const granted = directGranted
    if (sendingDm || directGranting || !granted) return

    sendingDm = true
    dmError = ""

    const message = `You've been added to ${granted.communityName} (${granted.sectionName}). Open the invite link to jump in: ${granted.inviteUrl}`

    try {
      await sendDirectMessage({
        recipientPubkey: granted.pubkey,
        content: message,
      })
      if (directGranted === granted) {
        dmSent = true
      }
      pushToast({theme: "success", message: "Invite link sent via DM."})
    } catch (error) {
      const errMessage = error instanceof Error ? error.message : "Could not send DM."
      if (directGranted === granted) {
        dmError = errMessage
      }
      pushToast({theme: "error", message: errMessage})
    } finally {
      sendingDm = false
    }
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
            disabled={directGranting || sendingDm}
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
          disabled={directGranting || sendingDm}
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

    {#if !selectedCommunityAuthorityReady && mayHaveGrantAuthority}
      <Divider>Moderator actions</Divider>
      {#if selectedCommunityAuthorityState === "loading"}
        <div
          class="flex items-center gap-2 rounded-box border border-base-300 bg-base-200/50 p-3 text-xs opacity-80"
          data-testid="invite-direct-grant-loading">
          <Spinner loading={true}>Loading membership lists before enabling direct add...</Spinner>
        </div>
      {:else}
        <div
          class="flex flex-col gap-2 rounded-box border border-warning/40 bg-warning/10 p-3 text-xs"
          role="alert"
          data-testid="invite-direct-grant-unavailable">
          <p class="font-medium">Direct add is unavailable until membership lists load.</p>
          <p class="opacity-80">
            {nonActiveAuthorityError ||
              "Could not verify the current membership list from the primary community relay."}
          </p>
          {#if !isCurrentActiveCommunity}
            <div>
              <Button
                class="btn btn-neutral btn-xs"
                onclick={() => (nonActiveAuthorityRefreshTick += 1)}>
                Retry
              </Button>
            </div>
          {/if}
        </div>
      {/if}
    {:else if canAddDirectly}
      <Divider>Moderator actions</Divider>
      <form
        class="flex flex-col gap-3 rounded-box border border-primary/30 bg-primary/5 p-4"
        data-testid="invite-add-directly-form"
        onsubmit={preventDefault(handleDirectGrant)}>
        <div class="flex items-center gap-2 font-semibold">
          <Icon icon={ShieldUser} />
          <span>Add directly to {selectedSectionName}</span>
        </div>
        <p class="text-xs opacity-75">
          Paste a Nostr <code>npub</code> or <code>nprofile</code> to grant access to
          <strong>{selectedSectionName}</strong> immediately via your section member list.
        </p>

        <Field error={directInputInvalid ? "Enter a valid npub, nprofile, or 64-hex pubkey." : ""}>
          {#snippet label()}
            <p>Invitee npub or nprofile</p>
          {/snippet}
          {#snippet input()}
            <input
              type="text"
              class="input input-bordered input-sm w-full font-mono text-xs"
              aria-label="Invitee npub or nprofile"
              placeholder="npub1... or nprofile1..."
              disabled={directGranting || sendingDm}
              bind:value={directAddInput} />
          {/snippet}
        </Field>

        {#if resolvedDirectPubkey}
          <div class="flex items-center gap-2 rounded-box bg-base-100/80 px-3 py-2 text-sm">
            <ProfileCircle pubkey={resolvedDirectPubkey} relays={profileRelays} size={6} />
            <strong class="min-w-0 truncate">
              <ProfileName pubkey={resolvedDirectPubkey} url={profileRelays[0]} />
            </strong>
          </div>
        {/if}

        {#if directGrantStatus}
          <p class="text-xs opacity-75">{directGrantStatus}</p>
        {/if}
        {#if directGrantError}
          <p role="alert" class="text-xs text-error">{directGrantError}</p>
        {/if}

        <div class="flex justify-end">
          <Button
            type="submit"
            class="btn btn-primary btn-sm"
            data-testid="invite-add-directly-btn"
            disabled={directGranting || sendingDm || !resolvedDirectPubkey}>
            <Spinner loading={directGranting}>Add directly</Spinner>
          </Button>
        </div>

        {#if directGranted}
          <div
            class="flex flex-col gap-2 rounded-box border border-success/40 bg-success/10 p-3 text-sm"
            data-testid="invite-direct-grant-success">
            <p class="font-medium text-success">
              {#if directGranted.alreadyGranted}
                Already a member of {directGranted.communityName} ({directGranted.sectionName}).
              {:else}
                Access granted for {directGranted.communityName} ({directGranted.sectionName}).
              {/if}
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <Button
                class="btn btn-neutral btn-sm"
                data-testid="invite-send-dm-btn"
                disabled={sendingDm || directGranting || dmSent}
                onclick={handleSendInviteDm}>
                <Icon icon={Letter} size={4} />
                <Spinner loading={sendingDm}>
                  {dmSent ? "Invite DM sent" : "Send invite link via DM"}
                </Spinner>
              </Button>
              <Button
                class="btn btn-ghost btn-sm"
                onclick={() => {
                  const recipient = directGranted?.pubkey
                  if (recipient) void goto(makeChatPath(recipient))
                }}>
                Open chat
              </Button>
            </div>
            {#if dmError}
              <p role="alert" class="text-xs text-error">{dmError}</p>
            {/if}
          </div>
        {/if}
      </form>
    {/if}
  {/if}

  <ModalFooter>
    <Button class="btn btn-link" onclick={close}>
      <Icon icon={AltArrowLeft} />
      Close
    </Button>
  </ModalFooter>
</div>
