<script lang="ts">
  import type {Instance} from "tippy.js"
  import {hash, formatTimestamp, formatTimestampAsTime} from "@welshman/lib"
  import type {TrustedEvent} from "@welshman/util"
  import {pubkey, signer, getPlaintext} from "@welshman/app"
  import {ensureDmPlaintext} from "@app/core/dm"
  import DmReplyQuote from "./DmReplyQuote.svelte"
  import {isMobile} from "@lib/html"
  import MenuDots from "@assets/icons/menu-dots.svg?dataurl"
  import ReplyIcon from "@assets/icons/reply-2.svg?dataurl"
  import Icon from "@lib/components/Icon.svelte"
  import Button from "@lib/components/Button.svelte"
  import Tippy from "@lib/components/Tippy.svelte"
  import TapTarget from "@lib/components/TapTarget.svelte"
  import ProfileCircle from "@app/components/ProfileCircle.svelte"
  import Content from "@app/components/Content.svelte"
  import ChatMessageMenu from "@app/components/ChatMessageMenu.svelte"
  import ChatMessageMenuMobile from "@app/components/ChatMessageMenuMobile.svelte"
  import {colors} from "@app/core/state"
  import {pushModal} from "@app/util/modal"
  import ProfileDetail from "@app/components/ProfileDetail.svelte"
  import {deriveBudabitProfileDisplay} from "@app/core/profile-resolver"

  interface Props {
    event: TrustedEvent
    showPubkey?: boolean
    relays?: string[]
    highlighted?: boolean
    reply?: () => void
    parentId?: string
    parent?: TrustedEvent
    locateParent?: () => void
  }

  const {
    event,
    showPubkey = false,
    relays = [],
    highlighted = false,
    reply,
    parentId,
    parent,
    locateParent,
  }: Props = $props()

  const isOwn = event.pubkey === $pubkey
  const profileDisplay = $derived(deriveBudabitProfileDisplay(event.pubkey, {relays}))
  const [_, colorValue] = colors[hash(event.pubkey) % colors.length]

  const openProfile = () => pushModal(ProfileDetail, {pubkey: event.pubkey, relays})

  const showMobileMenu = () =>
    pushModal(ChatMessageMenuMobile, {event, content: displayContent, reply})

  const togglePopover = () => {
    if (popoverIsVisible) {
      popover?.hide()
    } else {
      popover?.show()
    }
  }

  let plaintext = $state<string | undefined>(getPlaintext(event))
  let decrypting = $state(false)
  let decryptFailed = $state(false)
  let decryptRetryAttempt = $state(0)

  const retryDecryption = (e: MouseEvent) => {
    e.stopPropagation()
    if (decrypting || !$pubkey || !$signer) return
    decryptRetryAttempt += 1
  }

  const displayContent = $derived(plaintext ?? "")
  const displayEvent = $derived(plaintext !== undefined ? {...event, content: plaintext} : event)

  $effect(() => {
    void decryptRetryAttempt
    let cancelled = false
    const controller = new AbortController()
    const eventId = event.id
    const existing = getPlaintext(event)

    plaintext = existing
    decrypting = false
    decryptFailed = false

    if ($pubkey && $signer && existing === undefined && event.content) {
      decrypting = true
      ensureDmPlaintext(event, $pubkey, {priority: 100, signal: controller.signal})
        .then(result => {
          if (cancelled) return
          if (event.id !== eventId) return
          if (result !== undefined) {
            plaintext = result
            decryptFailed = false
          } else {
            decryptFailed = true
          }
        })
        .catch(() => {
          if (cancelled) return
          decryptFailed = true
        })
        .finally(() => {
          if (cancelled) return
          decrypting = false
        })
    }

    return () => {
      cancelled = true
      controller.abort()
    }
  })

  let popover: Instance | undefined = $state()
  let popoverIsVisible = $state(false)
</script>

<div
  data-event={event.id}
  class="group chat flex items-center justify-end gap-1 px-2"
  class:chat-start={!isOwn}
  class:flex-row-reverse={!isOwn}
  class:chat-end={isOwn}>
  {#if !isMobile}
    <div class="flex items-center gap-0.5 opacity-0 transition-all focus-within:opacity-100 group-hover:opacity-100">
      {#if reply}
        <button
          type="button"
          aria-label="Reply to message"
          class="btn btn-ghost btn-xs px-1"
          onclick={reply}>
          <Icon icon={ReplyIcon} size={4} />
        </button>
      {/if}
      <Tippy
        bind:popover
        component={ChatMessageMenu}
        props={{event, popover, reply}}
        params={{
          interactive: true,
          trigger: "manual",
          onShow() {
            popoverIsVisible = true
          },
          onHidden() {
            popoverIsVisible = false
          },
        }}>
        <button
          type="button"
          aria-label="Open message actions"
          class="btn btn-ghost btn-xs px-1"
          onclick={togglePopover}>
          <Icon icon={MenuDots} size={4} />
        </button>
      </Tippy>
    </div>
  {/if}
  <div class="flex min-w-0 flex-col" class:items-end={isOwn}>
    <TapTarget
      class="bg-alt chat-bubble mx-1 mb-2 flex cursor-auto flex-col gap-1 text-left transition-colors lg:max-w-2xl {highlighted ? 'ring-2 ring-primary' : ''}"
      onTap={showMobileMenu}>
      {#if showPubkey}
        <div class="flex items-center gap-2">
          {#if !isOwn}
            <Button onclick={openProfile} class="flex items-center gap-1">
              <ProfileCircle
                pubkey={event.pubkey}
                {relays}
                class="border border-solid border-base-content"
                size={4} />
              <div class="flex items-center gap-2">
                <Button onclick={openProfile} class="text-sm font-bold" style="color: {colorValue}">
                  {$profileDisplay}
                </Button>
              </div>
            </Button>
          {/if}
          <time
            class="whitespace-nowrap text-xs opacity-50"
            datetime={Number.isFinite(event.created_at)
              ? new Date(event.created_at * 1000).toISOString()
              : undefined}
            title={formatTimestamp(event.created_at)}>
            {formatTimestampAsTime(event.created_at)}
          </time>
        </div>
      {/if}
      <div class="text-sm">
        {#if parentId}
          <button
            type="button"
            class="mb-2 block w-full text-left"
            onclick={e => {
              e.stopPropagation()
              locateParent?.()
            }}
            aria-label="Go to original message">
            <DmReplyQuote {parent} {parentId} {relays} />
          </button>
        {/if}
        {#if decrypting}
          <div class="flex flex-col gap-2">
            <div class="h-4 w-40 animate-pulse rounded bg-base-200"></div>
            <div class="h-4 w-24 animate-pulse rounded bg-base-200"></div>
          </div>
        {:else if decryptFailed}
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-xs opacity-60">Encrypted message</span>
            {#if $pubkey && $signer}
              <button
                type="button"
                class="btn btn-ghost btn-xs h-6 min-h-6 px-2 text-xs"
                onclick={retryDecryption}>
                Retry decryption
              </button>
            {/if}
          </div>
        {:else}
          <Content showEntire event={displayEvent} />
        {/if}
      </div>
    </TapTarget>
  </div>
</div>
