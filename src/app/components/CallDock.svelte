<style>
  /* Short windows (tiled/landscape): use nearly the whole viewport so the call page, its
     chat panel and close buttons fit. */
  @media (max-height: 600px) {
    .call-dock-expanded {
      top: 0.25rem !important;
      bottom: 0.25rem !important;
      left: 0.25rem !important;
      right: 0.25rem !important;
      width: auto !important;
      height: auto !important;
      max-height: none !important;
    }
  }
</style>

<script lang="ts">
  import {onMount} from "svelte"
  import {pubkey} from "@welshman/app"
  import {activeExactCommunityPointer} from "@app/core/community-state"
  import {
    checkDockedCallEnded,
    closeDockedCall,
    dockedCall,
    endDockedCallFromDock,
    isDockedCallModerator,
    handleDockedCallFrameLoad,
    handleDockedCallFrameReady,
    maybeRenewDockedCallListing,
    finishDockedCallEnded,
    handleDockedCallEndAck,
    handleDockedCallRejoinRequired,
    parseDockedCallEndedMessage,
    retryDockedCallEnd,
    setListingFinalizeFailedHandler,
    moveDockedCallHere,
    setCallMovedToAnotherTabHandler,
    setDockedCallExpanded,
  } from "@app/call-dock"
  import {pushToast} from "@app/util/toast"

  const END_CHECK_INTERVAL_MS = 20_000

  let iframeRef: HTMLIFrameElement | undefined = $state()
  let containerRef: HTMLDivElement | undefined = $state()
  let fullscreenError = $state("")

  const call = $derived($dockedCall)
  const expanded = $derived(Boolean(call?.expanded))
  const callId = $derived(call?.id)

  const leave = () => closeDockedCall("user")

  // "End for everyone": only for a bridge-verified moderator of the docked call's
  // community, with a second click to confirm. The SFU confirms the End; the dock
  // closes on that confirmation (or shows why it was not confirmed).
  let canEndForEveryone = $state(false)
  let confirmingEnd = $state(false)
  let confirmEndTimer: ReturnType<typeof setTimeout> | undefined

  $effect(() => {
    const currentCallId = callId
    const active = call?.status === "active"
    canEndForEveryone = false
    confirmingEnd = false
    if (!currentCallId || !active) return

    let cancelled = false
    void isDockedCallModerator().then(result => {
      if (!cancelled && $dockedCall?.id === currentCallId) canEndForEveryone = result
    })
    return () => {
      cancelled = true
    }
  })

  const endForEveryone = async () => {
    if (!confirmingEnd) {
      confirmingEnd = true
      if (confirmEndTimer) clearTimeout(confirmEndTimer)
      confirmEndTimer = setTimeout(() => (confirmingEnd = false), 5_000)
      return
    }
    if (confirmEndTimer) clearTimeout(confirmEndTimer)
    confirmingEnd = false
    const result = await endDockedCallFromDock()
    if (result.confirmed) {
      pushToast({message: "Call ended for everyone"})
    } else if (result.reason !== "timeout" && result.reason !== "cancelled") {
      // Timeouts and refusals after sending are shown in the dock with Retry End.
      pushToast({theme: "warning", message: result.error})
    }
  }

  const toggleFullscreen = async () => {
    fullscreenError = ""
    try {
      if (document.fullscreenElement === containerRef) {
        await document.exitFullscreen()
      } else if (containerRef?.requestFullscreen) {
        if (!expanded) setDockedCallExpanded(true)
        await containerRef.requestFullscreen()
      } else {
        throw new Error("Fullscreen unavailable")
      }
    } catch {
      fullscreenError = "Browser fullscreen is unavailable here."
    }
  }

  const onFrameLoad = () => handleDockedCallFrameLoad(iframeRef?.contentWindow || null)

  const handleMessage = (event: MessageEvent) => {
    const current = $dockedCall
    if (!current || !iframeRef?.contentWindow) return
    if (event.source !== iframeRef.contentWindow || event.origin !== current.origin) return

    if (event.data?.type === "budabit-community-call:ready") {
      handleDockedCallFrameReady(iframeRef.contentWindow)
    } else if (event.data?.type === "budabit-community-call:ended") {
      // The SFU ended the call: authoritative for everyone in it.
      const detail = parseDockedCallEndedMessage(event.data)
      if (!detail) return
      finishDockedCallEnded(detail)
      pushToast({message: "Call ended by moderator"})
    } else if (event.data?.type === "budabit-community-call:endCallAck") {
      // Matched to the pending End by requestId; a refusal is shown in the dock.
      const detail = handleDockedCallEndAck(event.data)
      if (!detail) return
      finishDockedCallEnded(detail)
      pushToast({message: "Call ended by moderator"})
    } else if (event.data?.type === "budabit-community-call:rejoinRequired") {
      handleDockedCallRejoinRequired(event.data)
    } else if (event.data?.type === "budabit-community-call:left") {
      closeDockedCall("host")
    }
  }

  // Account change: the joined call belongs to the previous identity.
  $effect(() => {
    const viewer = $pubkey || ""
    const current = $dockedCall
    if (current && current.pubkey !== viewer) closeDockedCall("host")
  })

  // Community change: navigating to a different community leaves the call.
  // Routes without a community (git, profile, settings…) keep it.
  $effect(() => {
    const address = $activeExactCommunityPointer?.address || ""
    const current = $dockedCall
    if (current?.communityAddress && address && address !== current.communityAddress) {
      closeDockedCall("host")
    }
  })

  // Observe an authoritative End even when the call widget is not mounted.
  $effect(() => {
    const currentCallId = callId
    if (!currentCallId) return

    let active = true
    let checking = false
    const tick = async () => {
      if (!active || checking) return
      checking = true
      try {
        const ended = await checkDockedCallEnded()
        if (!ended) await maybeRenewDockedCallListing()
        if (active && ended && $dockedCall?.id === currentCallId) {
          // A listing End for the exact joined (room, startedAt).
          closeDockedCall("ended_by_moderator", true, {
            room: ended.room,
            ...(ended.endedBy ? {endedBy: ended.endedBy} : {}),
          })
          pushToast({message: "Call ended by moderator"})
        }
      } finally {
        checking = false
      }
    }
    // First read soon after joining learns the session's startedAt.
    const first = setTimeout(() => void tick(), 2_000)
    const timer = setInterval(() => void tick(), END_CHECK_INTERVAL_MS)

    return () => {
      active = false
      clearTimeout(first)
      clearInterval(timer)
    }
  })

  $effect(() => {
    if (!call) fullscreenError = ""
  })

  onMount(() => {
    window.addEventListener("message", handleMessage)
    setCallMovedToAnotherTabHandler(() =>
      pushToast({message: "The community call moved to another tab."}),
    )
    setListingFinalizeFailedHandler(() =>
      pushToast({
        theme: "warning",
        message:
          "The call ended, but its community listing could not be updated. It will expire on its own.",
      }),
    )
    return () => {
      window.removeEventListener("message", handleMessage)
      setCallMovedToAnotherTabHandler(undefined)
      setListingFinalizeFailedHandler(undefined)
    }
  })
</script>

{#if call}
  <div
    bind:this={containerRef}
    data-call-dock={expanded ? "expanded" : "minimized"}
    role="region"
    aria-label={`Community call: ${call.title || call.host}`}
    class={expanded
      ? "call-dock-expanded fixed inset-x-2 bottom-[calc(var(--saib)+4rem)] top-2 z-popover flex flex-col overflow-hidden rounded-xl border border-base-300 bg-neutral text-neutral-content shadow-2xl md:bottom-4 md:left-auto md:right-4 md:top-auto md:h-[min(720px,calc(100dvh-2rem))] md:max-h-[calc(100dvh-2rem)] md:w-[min(960px,calc(100vw-6rem))]"
      : "fixed bottom-[calc(var(--saib)+4rem)] right-2 z-popover flex w-72 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-base-300 bg-neutral text-neutral-content shadow-2xl md:bottom-4 md:right-4"}>
    <div
      class="flex flex-wrap items-center gap-2 border-b border-white/10 bg-black/80 px-3 py-2 text-xs">
      <span class="min-w-0 flex-1 truncate opacity-90" title={call.url}>
        <span class="mr-1 inline-block h-2 w-2 rounded-full bg-error" aria-hidden="true"></span>
        {call.title || "Community call"}
        {#if expanded}<span class="opacity-60"> · {call.host}</span>{/if}
      </span>
      {#if expanded}
        <button
          type="button"
          class="btn btn-outline btn-xs border-white/25 text-white hover:bg-white/10"
          onclick={() => void toggleFullscreen()}>
          Full screen
        </button>
        <button
          type="button"
          class="btn btn-outline btn-xs border-white/25 text-white hover:bg-white/10"
          onclick={() => setDockedCallExpanded(false)}>
          Minimise
        </button>
      {:else}
        <button
          type="button"
          class="btn btn-outline btn-xs border-white/25 text-white hover:bg-white/10"
          onclick={() => setDockedCallExpanded(true)}>
          Expand
        </button>
      {/if}
      {#if canEndForEveryone && !call.endState}
        <button
          type="button"
          class="btn btn-outline btn-xs border-error text-error hover:bg-error hover:text-error-content"
          title="End the call for all participants"
          onclick={() => void endForEveryone()}>
          {confirmingEnd ? "Confirm end for everyone" : "End for everyone"}
        </button>
      {/if}
      <button type="button" class="btn btn-error btn-xs" onclick={leave}>Leave</button>
    </div>
    {#if call.endState === "pending"}
      <div class="bg-base-300 px-3 py-1 text-xs text-base-content" role="status">
        Ending the call for everyone…
      </div>
    {:else if call.endState === "unconfirmed"}
      <div
        class="flex flex-wrap items-center gap-2 bg-warning/20 px-3 py-1 text-xs text-warning-content"
        role="alert">
        <span class="flex-1">
          {call.endError || "The call server did not confirm the End."} People may still be in the call.
        </span>
        <button
          type="button"
          class="btn btn-warning btn-xs"
          onclick={() => void retryDockedCallEnd()}>
          Retry End
        </button>
      </div>
    {/if}
    {#if fullscreenError}
      <div class="bg-warning/20 px-3 py-1 text-xs text-warning-content">{fullscreenError}</div>
    {/if}
    {#if call.status === "conflict"}
      <div class="flex flex-col gap-3 p-4 text-sm" role="alert">
        <p>This call is already open in another tab of this browser.</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn btn-primary btn-sm" onclick={moveDockedCallHere}>
            Move call here
          </button>
          <button type="button" class="btn btn-sm" onclick={leave}>Cancel</button>
        </div>
      </div>
    {:else if call.status === "checking"}
      <div class="flex items-center gap-2 p-4 text-sm" role="status">
        <span class="loading loading-spinner loading-sm" aria-hidden="true"></span>
        Joining call…
      </div>
    {:else}
      {#key call.id}
        <!-- One iframe per joined call; minimising only resizes it, so media keeps running. -->
        <iframe
          bind:this={iframeRef}
          src={call.url}
          title={call.title || call.host}
          allow={call.allow}
          allowfullscreen
          referrerpolicy="no-referrer"
          onload={onFrameLoad}
          class={expanded ? "min-h-0 w-full flex-1 border-0 bg-black" : "w-full border-0 bg-black"}
          style={expanded ? "" : "height: 162px;"}></iframe>
      {/key}
    {/if}
  </div>
{/if}
