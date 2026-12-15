<script lang="ts">
  import {page} from "$app/stores"
  import {remove, formatTimestamp} from "@welshman/lib"
  import type {TrustedEvent} from "@welshman/util"
  import {pubkey, getPlaintext, messagingRelayListsByPubkey} from "@welshman/app"
  import {chatProfileRelays, ensureDmPlaintext, getDmRelayUrls, normalizeRelayUrls} from "@app/core/dm"
  import NotificationDot from "@lib/components/NotificationDot.svelte"
  import Link from "@lib/components/Link.svelte"
  import ProfileName from "@app/components/ProfileName.svelte"
  import ProfileCircle from "@app/components/ProfileCircle.svelte"
  import {makeChatPath} from "@app/util/routes"
  import {notifications} from "@app/util/notifications"
  import {composerDraftsVersion, readComposerDraft} from "@app/util/drafts"

  interface Props {
    id: string
    pubkeys: string[]
    latestMessage?: TrustedEvent
    relays?: string[]
    [key: string]: any
  }

  const {...props}: Props = $props()

  const others = $derived(remove($pubkey!, props.pubkeys))
  const peerPubkey = $derived(others[0])
  const draftRecipientPubkey = $derived(peerPubkey || (others.length === 0 ? $pubkey : undefined))
  const draftPreview = $derived.by(() => {
    void $composerDraftsVersion
    if (!$pubkey || !draftRecipientPubkey) return ""
    return readComposerDraft($pubkey, `dm:${draftRecipientPubkey}`)?.text?.replace(/\s+/g, " ").trim() || ""
  })
  const profileRelays = $derived(
    normalizeRelayUrls([
      ...(props.relays?.length ? props.relays : $chatProfileRelays),
      ...(peerPubkey ? getDmRelayUrls($messagingRelayListsByPubkey.get(peerPubkey)) : []),
    ]),
  )
  const active = $derived($page.params.chat === props.id)
  const path = makeChatPath(props.id)
  const latestMessage = $derived(props.latestMessage)

  let previewText = $state("")
  let previewDecrypting = $state(false)
  let previewDecryptFailed = $state(false)

  $effect(() => {
    let cancelled = false
    const controller = new AbortController()
    const message = latestMessage

    if (!message) {
      previewText = ""
      previewDecrypting = false
      previewDecryptFailed = false
      return
    }

    const existing = getPlaintext(message)
    previewText = existing ?? ""
    previewDecrypting = false
    previewDecryptFailed = false

    if ($pubkey && existing === undefined && message.content) {
      previewDecrypting = true
      ensureDmPlaintext(message, $pubkey, {signal: controller.signal})
        .then(result => {
          if (cancelled) return
          if (latestMessage !== message) return
          if (result !== undefined) {
            previewText = result
            previewDecryptFailed = false
          } else {
            previewDecryptFailed = true
          }
        })
        .catch(() => {
          if (cancelled) return
          previewDecryptFailed = true
        })
        .finally(() => {
          if (cancelled) return
          previewDecrypting = false
        })
    }

    return () => {
      cancelled = true
      controller.abort()
    }
  })
</script>

<Link class="flex flex-col justify-start gap-1" href={path}>
  <div
    class="cursor-pointer border-t border-solid border-base-100 px-6 py-2 transition-colors hover:bg-base-100 {props.class}"
    class:bg-base-100={active}>
    <div class="flex flex-col justify-start gap-1">
      <div class="flex items-center justify-between gap-2">
        <div class="flex min-w-0 items-center gap-2">
          {#if others.length === 0}
            <ProfileCircle pubkey={$pubkey!} relays={profileRelays} size={5} />
            Note to self
          {:else}
            <ProfileCircle pubkey={others[0]} relays={profileRelays} size={5} />
            <ProfileName pubkey={others[0]} relays={profileRelays} />
          {/if}
        </div>
        {#if !active && $notifications.has(path)}
          <NotificationDot />
        {/if}
      </div>
      <p class="overflow-hidden text-ellipsis whitespace-nowrap text-sm">
        {#if !active && draftPreview}
          <span class="font-medium text-warning">Draft:</span>
          <span class="opacity-80">{draftPreview}</span>
        {:else}
          <span class="opacity-70">
            {#if latestMessage?.pubkey === $pubkey}
              You:
            {/if}
          </span>
          {#if previewDecrypting}
            <span class="inline-block h-3 w-32 animate-pulse rounded bg-base-200 align-middle"
            ></span>
          {:else if previewDecryptFailed}
            <span class="text-xs opacity-60">Encrypted message</span>
          {:else}
            {previewText}
          {/if}
        {/if}
      </p>
      {#if latestMessage}
        <p class="text-xs opacity-70">{formatTimestamp(latestMessage.created_at)}</p>
      {/if}
    </div>
  </div>
</Link>
