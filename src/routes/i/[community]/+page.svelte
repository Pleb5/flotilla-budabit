<script lang="ts">
  import {page} from "$app/stores"
  import {pubkey} from "@welshman/app"
  import Ghost from "@assets/icons/ghost-smile.svg?dataurl"
  import Smartphone from "@assets/icons/smartphone-2.svg?dataurl"
  import UserPlus from "@assets/icons/user-plus.svg?dataurl"
  import UsersGroup from "@assets/icons/users-group-rounded.svg?dataurl"
  import Icon from "@lib/components/Icon.svelte"
  import Button from "@lib/components/Button.svelte"
  import Link from "@lib/components/Link.svelte"
  import Page from "@lib/components/Page.svelte"
  import PageBar from "@lib/components/PageBar.svelte"
  import PageContent from "@lib/components/PageContent.svelte"
  import Spinner from "@lib/components/Spinner.svelte"
  import Content from "@app/components/Content.svelte"
  import ProfileCircle from "@app/components/ProfileCircle.svelte"
  import ProfileName from "@app/components/ProfileName.svelte"
  import InviteOnboardingAuth from "@app/components/community/InviteOnboardingAuth.svelte"
  import CommunityMemberServices from "@app/components/community/CommunityMemberServices.svelte"
  import CommunitySectionJoinForm from "@app/components/community/CommunitySectionJoinForm.svelte"
  import {
    getCommunityMemberRole,
    parseCommunityInviteParams,
    resolveInviteSection,
  } from "@app/core/community-invite"
  import {selectCommunityMemberList} from "@app/core/community-membership"
  import {
    activeCommunityBootstrapStatus,
    activeCommunityDescriptor,
    activeCommunityProfileListEvents,
    activeCommunityReportState,
    activeExactCommunityDefinition,
    activeExactCommunityRelays,
    COMMUNITY_DISCOVERY_RELAYS,
    ensureCommunityBootstrap,
    getCommunityBootstrapKey,
    hydratePubkeyProfiles,
    makeExactCommunitySession,
    setActiveExactCommunityPointer,
  } from "@app/core/community-state"
  import {loadBudabitProfile} from "@app/core/profile-resolver"
  import {formatShortNpub} from "@app/util/pubkeys"
  import {makeExactCommunityPath} from "@app/util/routes"

  const parsedInvite = $derived(
    parseCommunityInviteParams({
      communityParam: $page.params.community,
      searchParams: $page.url.searchParams,
    }),
  )
  const communityPointer = $derived(parsedInvite.community)
  const definition = $derived(
    communityPointer && $activeExactCommunityDefinition?.pointer.address === communityPointer.address
      ? $activeExactCommunityDefinition
      : undefined,
  )
  const communityRelays = $derived(
    definition?.relays.length
      ? definition.relays
      : $activeExactCommunityRelays.length
        ? $activeExactCommunityRelays
        : communityPointer?.relayHints || [],
  )
  const profileRelays = $derived(
    Array.from(new Set([...communityRelays, ...COMMUNITY_DISCOVERY_RELAYS])),
  )
  const bootstrapReady = $derived(
    Boolean(
      communityPointer &&
      definition &&
      $activeCommunityBootstrapStatus.loaded &&
      !$activeCommunityBootstrapStatus.loading,
    ),
  )
  const bootstrapLoading = $derived(
    Boolean(communityPointer && !definition && !$activeCommunityBootstrapStatus.error),
  )
  const bootstrapError = $derived(
    communityPointer && !definition ? $activeCommunityBootstrapStatus.error || "" : "",
  )
  const authorityReady = $derived(
    Boolean(
      communityPointer &&
      definition &&
      $activeCommunityDescriptor?.community.address === communityPointer.address &&
      $activeCommunityDescriptor.authorityReadiness.state === "ready",
    ),
  )

  const communityName = $derived(
    definition?.metadata.name ||
      (communityPointer ? formatShortNpub(communityPointer.ownerPubkey) : "Community invite"),
  )
  const communityDescription = $derived(definition?.metadata.description || "")
  const communityDescriptionEvent = $derived({content: communityDescription, tags: []})
  const communityPicture = $derived(definition?.metadata.picture || "")
  let failedPicture = $state("")
  const showCommunityPicture = $derived(
    Boolean(communityPicture && failedPicture !== communityPicture),
  )

  const memberList = $derived(
    definition && authorityReady
      ? selectCommunityMemberList({
          definition,
          profileListEvents: $activeCommunityProfileListEvents,
          reportState: $activeCommunityReportState,
        })
      : [],
  )
  const memberCount = $derived(authorityReady ? memberList.length : undefined)

  const inviterRole = $derived(
    definition && authorityReady && parsedInvite.inviterPubkey
      ? getCommunityMemberRole({
          definition,
          pubkey: parsedInvite.inviterPubkey,
          profileListEvents: $activeCommunityProfileListEvents,
          reportState: $activeCommunityReportState,
        })
      : undefined,
  )

  const resolvedSection = $derived(resolveInviteSection(definition, parsedInvite.requestedSection))
  let chosenSectionName = $state("")
  const targetSectionName = $derived(
    resolvedSection.section?.name || chosenSectionName || "",
  )
  const targetSection = $derived(
    definition?.sections.find(section => section.name === targetSectionName),
  )

  let signupHoldingView = $state(false)
  let bootstrapAttemptKey = ""
  let hydratedInviterKey = ""

  $effect.pre(() => {
    if (communityPointer) {
      setActiveExactCommunityPointer(communityPointer)
    }
  })

  $effect(() => {
    const pointer = communityPointer
    const currentPubkey = $pubkey || ""
    if (!pointer) return

    const session = makeExactCommunitySession(pointer)
    const key = getCommunityBootstrapKey(session, currentPubkey)
    if (bootstrapAttemptKey === key) return
    bootstrapAttemptKey = key

    activeCommunityBootstrapStatus.set({key, loading: true, loaded: false})
    void ensureCommunityBootstrap(session, {key}).catch(error => {
      console.warn("[invite] Failed to bootstrap community", error)
    })
  })

  $effect(() => {
    const inviter = parsedInvite.inviterPubkey
    if (!inviter) return
    const key = `${inviter}:${profileRelays.join(",")}`
    if (hydratedInviterKey === key) return
    hydratedInviterKey = key

    void loadBudabitProfile(inviter, {relays: profileRelays}).catch(() => undefined)
    if (profileRelays.length > 0) {
      void hydratePubkeyProfiles({pubkeys: [inviter], relayHints: profileRelays}).catch(
        () => undefined,
      )
    }
  })

  $effect(() => {
    if (resolvedSection.section) {
      chosenSectionName = resolvedSection.section.name
    } else if (definition && !definition.sections.some(s => s.name === chosenSectionName)) {
      chosenSectionName = ""
    }
  })

  const retryBootstrap = () => {
    bootstrapAttemptKey = ""
    if (!communityPointer) return
    const session = makeExactCommunitySession(communityPointer)
    const key = getCommunityBootstrapKey(session, $pubkey || "")
    activeCommunityBootstrapStatus.set({key, loading: true, loaded: false})
    void ensureCommunityBootstrap(session, {key}).catch(error => {
      console.warn("[invite] Failed to retry community bootstrap", error)
    })
  }

  const communityHomePath = $derived(
    communityPointer ? makeExactCommunityPath(communityPointer) : "/explore",
  )
</script>

<Page class="cw-full">
  <PageBar class="cw-full">
    {#snippet icon()}
      <div class="center">
        <Icon icon={UserPlus} />
      </div>
    {/snippet}
    {#snippet title()}
      <strong class="truncate">Community Invite</strong>
    {/snippet}
    {#snippet action()}
      {#if communityPointer}
        <Link href={communityHomePath} class="btn btn-ghost btn-sm">Open community</Link>
      {/if}
    {/snippet}
  </PageBar>

  <PageContent class="cw-full px-3 py-6 sm:px-6">
    <div class="mx-auto flex w-full max-w-2xl flex-col gap-4 pb-8">
      {#if parsedInvite.communityError}
        <section class="card2 bg-alt border border-error/40 p-6 shadow-md" role="alert">
          <h1 class="text-xl font-bold text-error">Invalid invite link</h1>
          <p class="mt-2 text-sm opacity-80">{parsedInvite.communityError}</p>
          <div class="mt-4">
            <Link href="/explore" class="btn btn-primary btn-sm">Explore communities</Link>
          </div>
        </section>
      {:else}
        {#if parsedInvite.inviterError}
          <div
            class="rounded-box border border-warning/40 bg-warning/10 p-3 text-sm text-warning"
            role="alert">
            {parsedInvite.inviterError} You can still view and apply to this community.
          </div>
        {/if}

        <section class="card2 bg-alt flex flex-col gap-4 p-4 shadow-md sm:p-6">
          {#if bootstrapLoading}
            <div class="flex items-center justify-center py-8">
              <Spinner loading>Loading community details...</Spinner>
            </div>
          {:else if bootstrapError && !definition}
            <div class="flex flex-col items-center gap-3 py-6 text-center">
              <h1 class="text-xl font-semibold">Community unavailable</h1>
              <p class="text-sm opacity-75">
                Could not load this community's definition from relays ({bootstrapError}).
              </p>
              <Button class="btn btn-neutral btn-sm" onclick={retryBootstrap}>Retry</Button>
            </div>
          {:else}
            <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
              <div
                class="center !flex h-16 w-16 shrink-0 overflow-hidden rounded-full border-2 border-base-300 bg-base-300 sm:h-20 sm:w-20">
                {#if showCommunityPicture}
                  <img
                    src={communityPicture}
                    alt={communityName}
                    class="h-full w-full object-cover"
                    onerror={() => (failedPicture = communityPicture)} />
                {:else}
                  <Icon icon={Ghost} size={6} />
                {/if}
              </div>
              <div class="min-w-0 flex-1">
                <h1 class="break-words text-2xl font-bold">{communityName}</h1>
                <div class="mt-1 flex flex-wrap items-center gap-2 text-xs opacity-75 sm:text-sm">
                  {#if memberCount !== undefined}
                    <span class="inline-flex items-center gap-1">
                      <Icon icon={UsersGroup} size={4} />
                      {memberCount} {memberCount === 1 ? "member" : "members"}
                    </span>
                  {/if}
                  {#if targetSection}
                    <span class="badge badge-primary badge-sm">{targetSection.name}</span>
                  {/if}
                </div>
              </div>
            </div>

            {#if communityDescription}
              <div class="min-w-0 break-words text-sm leading-relaxed opacity-90">
                <Content event={communityDescriptionEvent} showEntire />
              </div>
            {/if}

            <CommunityMemberServices {definition} />

            {#if parsedInvite.inviterPubkey}
              <div
                class="flex flex-wrap items-center gap-2 rounded-box bg-base-200/70 px-3 py-2 text-sm">
                <span class="opacity-70">Invited by</span>
                <ProfileCircle
                  pubkey={parsedInvite.inviterPubkey}
                  relays={profileRelays}
                  size={6} />
                <strong class="min-w-0 truncate">
                  <ProfileName pubkey={parsedInvite.inviterPubkey} url={profileRelays[0]} />
                </strong>
                {#if inviterRole}
                  <span class="badge badge-neutral badge-sm capitalize">{inviterRole}</span>
                {/if}
              </div>
            {/if}
          {/if}
        </section>

        {#if definition && resolvedSection.sectionError}
          <section
            class="card2 bg-alt flex flex-col gap-3 border border-warning/40 p-4 shadow-md"
            role="alert">
            <p class="text-sm text-warning">{resolvedSection.sectionError}</p>
            {#if definition.sections.length > 0}
              <div class="flex flex-wrap gap-2">
                {#each definition.sections as section (section.name)}
                  <Button
                    class={`btn btn-sm ${chosenSectionName === section.name ? "btn-primary" : "btn-outline"}`}
                    onclick={() => (chosenSectionName = section.name)}>
                    {section.name}
                  </Button>
                {/each}
              </div>
            {/if}
          </section>
        {/if}

        {#if definition}
          {#if !$pubkey || signupHoldingView}
            <InviteOnboardingAuth
              {communityName}
              onSignupStart={() => (signupHoldingView = true)}
              onSignupComplete={() => (signupHoldingView = false)} />
          {:else if !bootstrapReady}
            <section class="card2 bg-alt flex items-center justify-center p-6 shadow-md">
              <Spinner loading>Loading application form...</Spinner>
            </section>
          {:else if targetSection}
            <CommunitySectionJoinForm
              {definition}
              sectionName={targetSection.name}
              inviterPubkey={parsedInvite.inviterPubkey}
              {profileRelays} />
          {/if}
        {/if}

        <section
          class="card2 bg-alt flex flex-col gap-3 p-4 shadow-md sm:flex-row sm:items-center sm:justify-between sm:p-6"
          data-testid="invite-get-app-card">
          <div class="flex min-w-0 items-start gap-3">
            <div class="center h-10 w-10 shrink-0 rounded-box bg-primary/15 text-primary">
              <Icon icon={Smartphone} size={5} />
            </div>
            <div class="min-w-0">
              <h2 class="text-base font-semibold sm:text-lg">Get the Budabit mobile app</h2>
              <p class="mt-1 text-xs opacity-75 sm:text-sm">
                Install Budabit on Android via Zapstore and sign in with the same Nostr key.
              </p>
            </div>
          </div>
          <Link
            external
            href="https://zapstore.dev/apps/club.budabit.mobile"
            class="btn btn-outline btn-primary btn-sm shrink-0">
            Get on Zapstore
          </Link>
        </section>
      {/if}
    </div>
  </PageContent>
</Page>
