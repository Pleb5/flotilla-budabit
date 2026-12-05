<script lang="ts">
  import {getContext} from "svelte"
  import {page} from "$app/stores"
  import {readable, type Readable} from "svelte/store"
  import type {Repo} from "@nostr-git/ui"
  import {request} from "@welshman/net"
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
  import {
    loadSoftwareReleaseLink,
    softwareReleasePointer,
    type SoftwareReleaseLink,
    type SoftwareReleaseLookupOutcome,
  } from "@app/core/software-release-link"
  import {
    SOFTWARE_RELEASES_SEGMENT,
    formatSoftwareDate,
    softwarePlatformLabel,
  } from "@app/core/software-releases"
  import Markdown from "@lib/components/Markdown.svelte"
  import SoftwareReleaseAssets from "@app/components/SoftwareReleaseAssets.svelte"
  import {verifiedEvent} from "../../../../../../packages/budabit-releases-extension/packages/iframe-app/src/lib/trust"

  const repo = getContext<Repo>(REPO_KEY)
  const relays = getContext<Readable<string[]>>(REPO_RELAYS_KEY)
  const repoRootHistory = getContext<RepoRootHistoryContext | undefined>(REPO_ROOT_HISTORY_KEY)
  const announcementStatus = repoRootHistory?.announcementStatus ?? readable("complete")
  const cacheHydrationPending = repoRootHistory?.cacheHydrationPending ?? readable(false)
  // The selected community's verified relays also hold its releases; pointers add hints only.
  // A string key keeps fresh-but-equal store arrays from restarting the lookup.
  const sourceKey = $derived(
    [...new Set([...$relays, ...$activeExactCommunityPublishRelays])].join(" "),
  )
  const pointer = $derived($page.params.release || "")
  const validPointer = $derived(!!softwareReleasePointer(pointer))
  // Authority comes from the repository announcement, so its loading is not "unavailable".
  const announcementLoading = $derived(
    !repo.repoEvent && ($announcementStatus === "loading" || $cacheHydrationPending),
  )
  const communityPending = $derived(
    !!$activeExactCommunityPointer && !$activeExactCommunityDefinition,
  )
  let release = $state<SoftwareReleaseLink | null>(null)
  let shownPointer = ""
  let loading = $state(true)
  let error = $state("")
  let partial = $state(false)
  let revision = $state(0)
  $effect(() => {
    void revision
    const announcement = repo.repoEvent
    const current = pointer
    const hints = sourceKey.split(" ").filter(Boolean)
    // A refresh keeps the shown release; another pointer starts from nothing.
    if (shownPointer !== current) {
      shownPointer = current
      release = null
    }
    error = ""
    partial = false
    if (!announcement || !current) {
      loading = false
      return
    }
    loading = true
    const controller = new AbortController()
    const outcome: SoftwareReleaseLookupOutcome = {partial: false}
    loadSoftwareReleaseLink(announcement, current, hints, controller.signal, undefined, outcome)
      .then(value => {
        if (controller.signal.aborted) return
        release = value
        partial = outcome.partial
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
  $effect(() => {
    const announcement = repo.repoEvent
    const current = pointer
    const live = sourceKey.split(" ").filter(Boolean)
    if (!announcement || !current || !live.length) return
    const controller = new AbortController()
    const seen = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    void request({
      relays: live,
      signal: controller.signal,
      owner: "software-release-link",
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
        timer = setTimeout(() => revision++, 100)
      },
    }).catch(() => {
      /* Explicit refresh remains available when live reads fail. */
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
</script>

<section class="min-w-0 space-y-4 break-words p-4" aria-labelledby="software-release-title">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h1 id="software-release-title" class="text-xl font-semibold">Software release</h1>
    <button class="btn btn-sm" onclick={retry} disabled={loading || announcementLoading}
      >Refresh release</button>
  </div>
  <a class="link" href={`/git/${$page.params.id}/${SOFTWARE_RELEASES_SEGMENT}`}>All releases</a>
  {#if release}
    <h2 class="text-lg font-semibold">{release.application.name} {release.version}</h2>
    <p>
      Application: {release.application.appId} · {release.event.tags.find(t => t[0] === "c")?.[1] ||
        "main"} · {formatSoftwareDate(release.event.created_at)}
    </p>
    {#if release.event.tags.some(t => t[0] === "f" && t[1])}
      <p class="text-sm opacity-75">
        Platforms: {release.event.tags
          .filter(t => t[0] === "f" && t[1])
          .map(t => softwarePlatformLabel(t[1]))
          .join(", ")}
      </p>
    {/if}
    <Markdown
      content={release.event.content}
      event={release.event}
      relays={$relays}
      variant="comment" />
    {#if release.partial}<p role="status">Some relays did not complete. Refresh to retry.</p>{/if}
    <SoftwareReleaseAssets
      assets={release.assets}
      missing={release.missingAssets}
      label="Release assets" />
  {:else if pointer && !validPointer}
    <p role="status">
      This release is unavailable under the current repository and application authority.
    </p>
  {:else if loading || announcementLoading}
    <p role="status">{announcementLoading ? "Loading repository…" : "Loading software release…"}</p>
  {:else if error}
    <p role="alert">{error}</p>
  {:else if !repo.repoEvent}
    <p role="alert">
      The repository announcement could not be loaded, so this release cannot be checked yet.
    </p>
  {:else if partial || communityPending}
    <p role="status">
      This release was not found on the relays that answered. {communityPending
        ? "The selected community's relays are still loading."
        : "Some relays did not respond."} Refresh to check again.
    </p>
  {:else}
    <p role="status">
      This release is unavailable under the current repository and application authority.
    </p>
  {/if}
</section>
