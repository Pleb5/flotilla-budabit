<script lang="ts">
  import {getContext} from "svelte"
  import {page} from "$app/stores"
  import {readable, type Readable} from "svelte/store"
  import type {Repo} from "@nostr-git/ui"
  import {pubkey} from "@welshman/app"
  import {request} from "@welshman/net"
  import {Package, RefreshCw} from "@lucide/svelte"
  import Spinner from "@lib/components/Spinner.svelte"
  import ProfileName from "@app/components/ProfileName.svelte"
  import SoftwareReleaseAssets from "@app/components/SoftwareReleaseAssets.svelte"
  import {
    REPO_KEY,
    REPO_RELAYS_KEY,
    REPO_ROOT_HISTORY_KEY,
    getRepoMaintainers,
    type RepoRootHistoryContext,
  } from "@app/core/git-state"
  import {
    activeExactCommunityDefinition,
    activeExactCommunityPointer,
    activeExactCommunityPublishRelays,
  } from "@app/core/community-state"
  import {effectiveExtensionSettings} from "@app/extensions/settings"
  import {
    SOFTWARE_RELEASES_SEGMENT,
    formatSoftwareDate,
    loadRepoSoftwareCatalog,
    relayHost,
    softwarePlatformLabel,
    type RepoSoftwareCatalog,
    type SoftwareApplicationEntry,
    type SoftwareReleaseSummary,
  } from "@app/core/software-releases"
  import {safeAssetUrl} from "../../../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/binary"
  import {verifiedEvent} from "../../../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/trust"

  const repo = getContext<Repo>(REPO_KEY)
  const repoRelays = getContext<Readable<string[]>>(REPO_RELAYS_KEY)
  const repoRootHistory = getContext<RepoRootHistoryContext | undefined>(REPO_ROOT_HISTORY_KEY)
  const announcementStatus = repoRootHistory?.announcementStatus ?? readable("complete")
  const cacheHydrationPending = repoRootHistory?.cacheHydrationPending ?? readable(false)
  // Authority comes from the repository announcement, so its loading is not "no releases".
  const announcementLoading = $derived(
    !repo.repoEvent && ($announcementStatus === "loading" || $cacheHydrationPending),
  )
  // An empty result is provisional until the selected community's definition has loaded.
  const communityPending = $derived(
    !!$activeExactCommunityPointer && !$activeExactCommunityDefinition,
  )

  let catalog = $state.raw<RepoSoftwareCatalog | null>(null)
  let loading = $state(true)
  let error = $state("")
  let revision = $state(0)

  const basePath = $derived(`/git/${$page.params.id}`)

  // Publishing stays in the Releases extension; this tab is its single navigation entry. Only
  // confirmed maintainers hold release authority, so invited ones are not offered the action.
  const publishHref = $derived.by(() => {
    if (!$pubkey || !catalog?.maintainers.includes($pubkey)) return ""
    const settings = $effectiveExtensionSettings
    for (const [id, widget] of Object.entries(settings.installed.widget || {})) {
      if (!settings.enabled.includes(id) || widget.slot?.type !== "repo-tab") continue
      const segment = widget.slot.path.trim().replace(/^\/+|\/+$/g, "") || id
      if (segment === SOFTWARE_RELEASES_SEGMENT) return `${basePath}/extensions/${segment}`
    }
    return ""
  })

  // String keys: stores emit fresh arrays, which must not restart discovery by themselves.
  const communityRelayKey = $derived($activeExactCommunityPublishRelays.join(" "))
  const liveRelayKey = $derived(
    [...new Set([...$repoRelays, ...$activeExactCommunityPublishRelays])].join(" "),
  )

  $effect(() => {
    void revision
    const announcement = repo.repoEvent
    const communityRelays = communityRelayKey.split(" ").filter(Boolean)
    error = ""
    if (!announcement) {
      loading = false
      return
    }
    loading = true
    const controller = new AbortController()
    loadRepoSoftwareCatalog(announcement, communityRelays, controller.signal)
      .then(value => {
        if (!controller.signal.aborted) catalog = value
      })
      .catch(cause => {
        if (!controller.signal.aborted)
          error = cause instanceof Error ? cause.message : String(cause)
      })
      .finally(() => {
        if (!controller.signal.aborted) loading = false
      })
    return () => controller.abort()
  })

  // New maintainer-signed records refresh the view; authority is re-derived on every load.
  $effect(() => {
    const announcement = repo.repoEvent
    const sources = liveRelayKey.split(" ").filter(Boolean)
    if (!announcement || !sources.length) return
    const controller = new AbortController()
    const seen = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    void request({
      relays: sources,
      signal: controller.signal,
      owner: "software-releases-tab",
      filters: [
        {
          kinds: [32267, 30063, 3063, 5],
          authors: getRepoMaintainers(announcement),
          since: Math.floor(Date.now() / 1000) - 1,
        },
      ],
      onEvent(event) {
        if (!verifiedEvent(event) || seen.has(event.id)) return
        seen.add(event.id)
        clearTimeout(timer)
        timer = setTimeout(() => revision++, 500)
      },
    }).catch(() => {
      /* Refresh remains available when live reads fail. */
    })
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  })

  const retry = () => {
    if (!repo.repoEvent) void repoRootHistory?.retryAnnouncement()
    revision++
  }

  const detailHref = (release: SoftwareReleaseSummary) =>
    `${basePath}/${SOFTWARE_RELEASES_SEGMENT}/${release.naddr}`

  const previous = (entry: SoftwareApplicationEntry) => {
    const featured = new Set(entry.featured.map(release => release.event.id))
    return entry.releases.filter(release => !featured.has(release.event.id))
  }

  const platformsOf = (values: string[]) => values.map(softwarePlatformLabel).join(" · ")

  const hostList = (relays: string[]) => relays.map(relayHost).join(", ")
</script>

<svelte:head>
  <title>{repo.name} - Releases</title>
</svelte:head>

<section
  class="mx-auto flex w-full max-w-4xl flex-col gap-4 px-1 py-2 sm:px-2"
  aria-labelledby="software-releases-title">
  <header class="flex flex-wrap items-center justify-between gap-2">
    <h1 id="software-releases-title" class="text-lg font-semibold">Releases</h1>
    <div class="flex flex-wrap items-center gap-2">
      {#if publishHref}
        <a class="btn btn-outline btn-primary btn-sm" href={publishHref}>Publish release</a>
      {/if}
      <button
        type="button"
        class="btn btn-ghost btn-sm"
        onclick={retry}
        disabled={loading || announcementLoading}
        aria-label="Refresh releases">
        <RefreshCw class="h-4 w-4 {loading && catalog ? 'animate-spin' : ''}" />
        <span class="hidden sm:inline">Refresh</span>
      </button>
    </div>
  </header>

  {#if error}
    <p class="rounded-box border border-warning/40 bg-warning/10 p-3 text-sm" role="alert">
      {error}
    </p>
  {/if}

  {#if !catalog}
    {#if loading || announcementLoading}
      <div
        class="rounded-2xl border border-dashed border-border p-10 text-center text-sm opacity-75"
        role="status">
        <Spinner loading
          >{announcementLoading ? "Loading repository…" : "Loading releases…"}</Spinner>
      </div>
    {:else if !repo.repoEvent}
      <p class="text-sm opacity-75" role="alert">
        The repository announcement could not be loaded, so its releases cannot be checked yet.
      </p>
    {:else if !error}
      <p class="text-sm opacity-75" role="status">
        Releases are unavailable because the repository announcement could not be verified.
      </p>
    {/if}
  {:else if !catalog.applications.length}
    <div
      class="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border p-10 text-center text-sm opacity-75"
      role="status">
      <Package class="h-6 w-6" />
      {#if !catalog.relays.length}
        <p>This repository announces no relays, so its releases cannot be found.</p>
      {:else if catalog.partial || communityPending}
        <p>
          No releases were found on the relays that answered. {communityPending
            ? "The selected community's relays are still loading."
            : "Some relays did not respond."} Refresh to check again.
        </p>
      {:else}
        <p>No releases have been published for this repository.</p>
      {/if}
    </div>
  {:else}
    {#each catalog.applications as entry (entry.coordinate)}
      {@const app = entry.application}
      {@const icon = safeAssetUrl(app.iconUrl)}
      {@const website = safeAssetUrl(app.websiteUrl)}
      {@const older = previous(entry)}
      <article
        class="card2 bg-alt flex min-w-0 flex-col gap-3 p-4 shadow-sm"
        aria-label={app.name}
        data-software-application={app.appId}>
        <div class="flex min-w-0 items-start gap-3">
          <!-- The placeholder stays behind a slow or failed icon instead of an empty gap. -->
          <span
            class="center relative h-12 w-12 shrink-0 overflow-hidden rounded-box bg-base-300"
            aria-hidden="true">
            <Package class="h-6 w-6 opacity-60" />
            {#if icon}
              <img
                src={icon}
                alt=""
                class="absolute inset-0 h-full w-full object-cover"
                referrerpolicy="no-referrer"
                onerror={event => ((event.currentTarget as HTMLImageElement).hidden = true)} />
            {/if}
          </span>
          <div class="min-w-0 flex-1">
            <h2 class="break-words text-base font-semibold">{app.name}</h2>
            {#if app.summary}
              <p class="break-words text-sm opacity-75">{app.summary}</p>
            {/if}
            <p class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs opacity-60">
              <span class="break-all font-mono">{app.appId}</span>
              {#if app.platforms.length}<span>{platformsOf(app.platforms)}</span>{/if}
              {#if app.license}<span>{app.license}</span>{/if}
              {#if website}
                <a class="link" href={website} target="_blank" rel="noreferrer noopener">Website</a>
              {/if}
            </p>
          </div>
        </div>

        {#if !entry.releases.length}
          <p class="text-sm opacity-75">No releases published yet.</p>
        {:else}
          {#each entry.featured as release, index (release.event.id)}
            {@const files = catalog.assets.get(release.event.id)}
            <section
              class="flex min-w-0 flex-col gap-2 rounded-box border border-border/60 p-3"
              aria-label={`${app.name} ${release.version}`}>
              <div class="flex flex-wrap items-baseline justify-between gap-2">
                <h3 class="flex flex-wrap items-center gap-2 font-semibold">
                  <span class="break-all">{release.version}</span>
                  {#if release.channel !== "main"}
                    <span class="badge badge-warning badge-sm">{release.channel}</span>
                  {:else if index === 0}
                    <span class="badge badge-primary badge-sm">Latest</span>
                  {/if}
                </h3>
                <span class="flex flex-wrap items-baseline gap-x-3 text-sm opacity-75">
                  {#if release.commit}
                    <span class="font-mono text-xs" title={`Commit ${release.commit}`}
                      >{release.commit.slice(0, 12)}</span>
                  {/if}
                  <span>{formatSoftwareDate(release.createdAt)}</span>
                </span>
              </div>
              {#if files}
                <SoftwareReleaseAssets
                  assets={files.assets}
                  missing={files.missing}
                  label={`${app.name} ${release.version} downloads`} />
              {:else if release.assetIds.length}
                <p class="text-sm opacity-75">Download links are on the release page.</p>
              {/if}
              <a class="link w-fit text-sm" href={detailHref(release)}>Release notes and details</a>
            </section>
          {/each}
          {#if older.length}
            <details class="text-sm">
              <summary class="cursor-pointer select-none">
                Previous versions ({older.length})
              </summary>
              <ul
                class="mt-2 flex flex-col divide-y divide-border/60"
                aria-label="Previous versions">
                {#each older as release (release.event.id)}
                  <li class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                    <a class="link break-all font-medium" href={detailHref(release)}
                      >{release.version}</a>
                    <span class="flex flex-wrap gap-x-3 text-xs opacity-75">
                      {#if release.channel !== "main"}<span>{release.channel}</span>{/if}
                      {#if release.platforms.length}
                        <span>{platformsOf(release.platforms)}</span>
                      {/if}
                      <span>{formatSoftwareDate(release.createdAt)}</span>
                    </span>
                  </li>
                {/each}
              </ul>
            </details>
          {/if}
        {/if}
        <p class="text-xs opacity-60">
          Published by <ProfileName pubkey={app.pubkey} relays={catalog.relays} />
        </p>
      </article>
    {/each}
  {/if}

  {#if catalog}
    {#if catalog.partial}
      <p class="text-sm opacity-75" role="status">
        Some relays did not answer ({hostList(catalog.incompleteRelays)}); refresh to retry. Results
        may be incomplete.
      </p>
    {/if}
    <details class="text-xs opacity-75">
      <summary class="cursor-pointer select-none">How releases are found</summary>
      <div class="mt-1 flex flex-col gap-1">
        <p>
          Shows NIP-82 applications signed by this repository's confirmed maintainers and linked to
          this repository, with their releases and files.
        </p>
        {#if catalog.invitedMaintainers.length}
          <p>
            {catalog.invitedMaintainers.length === 1
              ? "1 listed maintainer has"
              : `${catalog.invitedMaintainers.length} listed maintainers have`} not confirmed by announcing
            this repository, so their releases are not shown.
          </p>
        {/if}
        <p>Repository relays: {hostList(catalog.repoRelays) || "none"}</p>
        <p>Community relays: {hostList(catalog.communityRelays) || "none selected"}</p>
      </div>
    </details>
  {/if}
</section>
