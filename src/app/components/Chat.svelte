<script lang="ts">
  import type {Snippet} from "svelte"
  import {onMount, tick} from "svelte"
  import {get} from "svelte/store"
  import {SvelteMap} from "svelte/reactivity"
  import {int, sortBy, remove, formatTimestampAsDate, MINUTE} from "@welshman/lib"
  import type {TrustedEvent, EventContent, EventTemplate} from "@welshman/util"
  import {makeEvent} from "@welshman/util"
  import {
    pubkey,
    profilesByPubkey,
    publishThunk,
    repository,
    retryThunk,
    signer,
    waitForAnyRelayAck,
    messagingRelayListsByPubkey,
  } from "@welshman/app"
  import {
    DM_KIND,
    chatProfileRelays,
    checkDmInboxRelayList,
    getDmPublishRelays,
    getDmRelayUrls,
    messagingRelayHints,
    normalizeRelayUrls,
  } from "@app/core/dm"
  import {hydratePubkeyProfiles} from "@app/core/community-state"
  import Danger from "@assets/icons/danger-triangle.svg?dataurl"
  import AltArrowDown from "@assets/icons/alt-arrow-down.svg?dataurl"
  import {fade} from "@lib/transition"
  import Icon from "@lib/components/Icon.svelte"
  import Link from "@lib/components/Link.svelte"
  import Spinner from "@lib/components/Spinner.svelte"
  import PageBar from "@lib/components/PageBar.svelte"
  import PageContent from "@lib/components/PageContent.svelte"
  import Divider from "@lib/components/Divider.svelte"
  import Button from "@lib/components/Button.svelte"
  import {scrollToEvent} from "@lib/html"
  import DmHistoryStatus from "@app/components/DmHistoryStatus.svelte"
  import {emptyDmHistory} from "@app/core/dm-history"
  import {
    dmHistoryState,
    retryDmHistory,
    loadOlderDmHistory,
    loadDmHistoryEvent,
  } from "@app/core/dm-sync"
  import ProfileName from "@app/components/ProfileName.svelte"
  import ProfileCircle from "@app/components/ProfileCircle.svelte"
  import ChatMessage from "@app/components/ChatMessage.svelte"
  import DmReplyQuote from "./DmReplyQuote.svelte"
  import {dmReplyId, isDmReplyTarget, orderDmMessages} from "@app/core/dm-replies"
  import DeletionHydration from "@app/components/DeletionHydration.svelte"
  import ChatCompose from "@app/components/ChatCompose.svelte"
  import DmInboxSetup from "@app/components/DmInboxSetup.svelte"
  import {DM_RELAY_SETTINGS_URL} from "@app/core/dm-inbox-setup"
  import ThunkToast from "@app/components/ThunkToast.svelte"
  import {userSettingsValues, deriveChat} from "@app/core/state"
  import {signEventForPublication} from "@app/core/publication"
  import {pushModal} from "@app/util/modal"
  import {popToast, pushToast} from "@app/util/toast"
  import {
    flushComposerDraftSave,
    readComposerDraft,
    scheduleComposerDraftSave,
  } from "@app/util/drafts"
  import ProfileDetail from "@app/components/ProfileDetail.svelte"

  type Props = {
    pubkeys: string[]
    info?: Snippet
  }

  const INITIAL_MESSAGE_COUNT = 20
  const MESSAGE_BATCH_SIZE = 20

  const {pubkeys, info}: Props = $props()

  const chat = deriveChat(pubkeys)
  const others = remove($pubkey!, pubkeys)
  const recipientPubkey = $derived.by(() => {
    if (others.length === 0) return $pubkey
    if (others.length === 1) return others[0]
    return undefined
  })
  const dmDraftKey = $derived(recipientPubkey ? `dm:${recipientPubkey}` : "")
  const history = $derived($dmHistoryState.get(recipientPubkey || "") || emptyDmHistory)

  const selfRelayList = $derived($messagingRelayListsByPubkey.get($pubkey!))
  const recipientRelayList = $derived(
    recipientPubkey ? $messagingRelayListsByPubkey.get(recipientPubkey) : undefined,
  )
  const selfInboxRelays = $derived(getDmRelayUrls(selfRelayList))
  const recipientInboxRelays = $derived(recipientPubkey ? getDmRelayUrls(recipientRelayList) : [])
  const hasSelfInbox = $derived.by(() => selfInboxRelays.length > 0)
  const hasRecipientInbox = $derived.by(() => recipientInboxRelays.length > 0)
  const relayHints = $derived($messagingRelayHints)
  const profileRelays = $derived(
    normalizeRelayUrls([...$chatProfileRelays, ...selfInboxRelays, ...recipientInboxRelays]),
  )

  $effect(() => {
    const relayHints = profileRelays
    const candidates = pubkeys.filter(Boolean)
    if (relayHints.length === 0 || candidates.length === 0) return

    const cached = get(profilesByPubkey)
    const missing = candidates.filter(pk => {
      const profile = cached.get(pk)
      return !(profile?.display_name || profile?.name || profile?.picture)
    })
    if (missing.length === 0) return

    const controller = new AbortController()
    void hydratePubkeyProfiles({
      pubkeys: missing,
      relayHints,
      signal: controller.signal,
    }).catch(() => undefined)

    return () => controller.abort()
  })

  let relayChecks = $state<Record<string, boolean>>({})
  let relayHintKeys = $state<Record<string, string>>({})
  let relayLoads = $state<Record<string, boolean>>({})
  let relayErrors = $state<Record<string, boolean>>({})
  let confirmedMissingRelays = $state<Record<string, boolean>>({})
  const relayTimeouts = new Map<string, ReturnType<typeof setTimeout>>()
  const relayCheckRequests = new Map<string, symbol>()

  const updateRecord = <T,>(record: Record<string, T>, key: string, value: T) => {
    if (record[key] === value) return record
    return {...record, [key]: value}
  }

  const markRelayChecked = (key: string, success = true) => {
    const timeout = relayTimeouts.get(key)
    if (timeout) {
      clearTimeout(timeout)
      relayTimeouts.delete(key)
    }

    relayChecks = updateRecord(relayChecks, key, true)
    relayLoads = updateRecord(relayLoads, key, false)
    relayErrors = updateRecord(relayErrors, key, !success)
  }

  const relayCheckPending = $derived.by(() => {
    if (!$pubkey) return true
    if (!relayChecks[$pubkey]) return true
    if (recipientPubkey && !relayChecks[recipientPubkey]) return true
    return false
  })

  const relayCheckFailed = $derived(
    Boolean(
      (!hasSelfInbox && relayErrors[$pubkey!]) ||
      (!hasRecipientInbox && recipientPubkey && relayErrors[recipientPubkey]),
    ),
  )

  const dmBlockedMessage = $derived.by(() => {
    if (relayCheckFailed) return "Could not check DM inbox relays. Please retry."
    if (!hasSelfInbox && !hasRecipientInbox) {
      return "Both you and the recipient must configure a DM inbox relay before you can send messages."
    }

    if (!hasSelfInbox) {
      return "You must configure a DM inbox relay before you can send messages."
    }

    if (!hasRecipientInbox) {
      return "Recipient must configure a DM inbox relay before they can receive messages."
    }

    return ""
  })

  const canSend = $derived.by(() => !relayCheckPending && !dmBlockedMessage)
  const composeDisabledMessage = $derived.by(() =>
    relayCheckPending ? "Loading DM inbox relays..." : dmBlockedMessage,
  )

  const showMembers = () => {
    if (others.length > 0) {
      pushModal(ProfileDetail, {pubkey: others[0], relays: profileRelays})
    }
  }

  const failedDmPublishThunks = new SvelteMap<string, ReturnType<typeof publishThunk>>()
  let replyTarget = $state<TrustedEvent | undefined>()
  let pendingDraftReplyId = $state<string | undefined>()
  let sendingReply = $state(false)
  let composingSend = $state(false)
  let returnToMessageId = $state<string | undefined>()
  let highlightedMessageId = $state<string | undefined>()
  let pendingParentId = $state<string | undefined>()
  let highlightTimer: ReturnType<typeof setTimeout> | undefined
  const flashHighlight = (id: string) => {
    highlightedMessageId = id
    if (highlightTimer) clearTimeout(highlightTimer)
    highlightTimer = setTimeout(() => {
      if (highlightedMessageId === id) highlightedMessageId = undefined
    }, 3000)
  }
  const selectReply = (event: TrustedEvent) => {
    if (
      sendingReply ||
      composingSend ||
      !$pubkey ||
      !recipientPubkey ||
      !isDmReplyTarget(event, $pubkey, recipientPubkey)
    )
      return
    pendingDraftReplyId = undefined
    replyTarget = event
    if (dmDraftKey) scheduleComposerDraftSave($pubkey, dmDraftKey, {replyTo: event.id})
    compose?.focus()
  }

  const clearReplyTarget = () => {
    pendingDraftReplyId = undefined
    replyTarget = undefined
    if ($pubkey && dmDraftKey) scheduleComposerDraftSave($pubkey, dmDraftKey, {replyTo: undefined})
  }
  const jumpToMessage = async (id: string) => {
    const index = sortedMessages.findIndex(message => message.id === id)
    if (index < 0) return false
    messageWindowEnd = sortedMessages[Math.min(sortedMessages.length - 1, index + 10)].id
    visibleMessageCount = INITIAL_MESSAGE_COUNT
    await tick()
    flashHighlight(id)
    void scrollToEvent(id)
    return true
  }
  const locateParent = async (id: string, fromId?: string) => {
    returnToMessageId = fromId
    if (await jumpToMessage(id)) {
      pendingParentId = undefined
      return
    }
    if (recipientPubkey) {
      pendingParentId = id
      loadDmHistoryEvent(recipientPubkey, id)
    }
  }
  const returnToReply = async () => {
    const target = returnToMessageId
    returnToMessageId = undefined
    pendingParentId = undefined
    if (target) await jumpToMessage(target)
  }
  const dmPublishToastIds = new Map<string, string>()

  const onSubmit = async (
    params: EventContent,
    submission: {revision: string; isCurrent: () => boolean},
  ) => {
    if (!recipientPubkey || !$pubkey) return false
    const sender = $pubkey
    const recipient = recipientPubkey

    const content = params.content.trim()

    if (!content) return false
    const parent = replyTarget
    if (parent && (!$pubkey || !isDmReplyTarget(parent, $pubkey, recipientPubkey))) return false

    const publishKey = JSON.stringify({
      sender: $pubkey,
      recipient: recipientPubkey,
      reply: parent?.id,
      revision: submission.revision,
      payload: {content, tags: params.tags},
    })
    let thunk = failedDmPublishThunks.get(publishKey)

    try {
      sendingReply = true
      if (thunk) {
        thunk = retryThunk(thunk) as ReturnType<typeof publishThunk>
      } else {
        if (!canSend) return false
        const sendRelays = getDmPublishRelays(selfInboxRelays, recipientInboxRelays)
        if (sendRelays.length === 0) return false
        const activeSigner = signer.get()

        if (!activeSigner) {
          throw new Error("No signer available to send messages.")
        }

        const encrypted = await activeSigner.nip44.encrypt(recipientPubkey, content)
        if ($pubkey !== sender || recipientPubkey !== recipient || signer.get() !== activeSigner)
          throw new Error("Conversation changed. Message was not sent.")
        const template: EventTemplate = makeEvent(DM_KIND, {
          content: encrypted,
          tags: [["p", recipientPubkey], ...(parent ? [["e", parent.id, "", "reply"]] : [])],
        })
        const signedEvent = await signEventForPublication(template)
        if ($pubkey !== sender || recipientPubkey !== recipient || signedEvent.pubkey !== sender)
          throw new Error("Account changed. Message was not sent.")

        thunk = publishThunk({
          event: signedEvent,
          relays: sendRelays,
          delay: $userSettingsValues.send_delay,
          optimistic: false,
        })
      }

      const previousToastId = dmPublishToastIds.get(publishKey)
      if (previousToastId) popToast(previousToastId)
      const toastId = pushToast({
        timeout: 0,
        children: {
          component: ThunkToast,
          props: {thunk, retryable: false},
        },
      })
      dmPublishToastIds.set(publishKey, toastId)

      await waitForAnyRelayAck(thunk, thunk.options.relays)
    } catch (error) {
      if (thunk) failedDmPublishThunks.set(publishKey, thunk)
      pushToast({
        theme: "error",
        message: error instanceof Error ? error.message : "Failed to send message.",
      })
      return false
    } finally {
      sendingReply = false
    }

    failedDmPublishThunks.delete(publishKey)
    dmPublishToastIds.delete(publishKey)
    repository.publish(thunk.event as TrustedEvent)
    if (submission.isCurrent() && replyTarget === parent) replyTarget = undefined
    showLatestMessages()
    return true
  }

  let compose: ChatCompose | undefined = $state()
  let chatCompose: HTMLElement | undefined = $state()
  let dynamicPadding: HTMLElement | undefined = $state()
  let scrollElement: Element | undefined = $state()
  let showScrollButton = $state(false)
  let promptedInboxPubkey = $state("")

  const onScroll = () => {
    showScrollButton = Math.abs(scrollElement?.scrollTop || 0) > 1000
  }

  const scrollToBottom = () => {
    returnToMessageId = undefined
    if (hasNewerMessages) showLatestMessages()
    scrollElement?.scrollTo({top: 0, behavior: "smooth"})
  }

  const openInboxSetup = () => {
    if (!$pubkey) return
    promptedInboxPubkey = $pubkey
    pushModal(DmInboxSetup, {expectedPubkey: $pubkey}, {ariaLabel: "Set up your DM inbox"})
  }

  const retryRelayChecks = () => {
    for (const timeout of relayTimeouts.values()) clearTimeout(timeout)
    relayTimeouts.clear()
    relayCheckRequests.clear()
    relayChecks = {}
    relayLoads = {}
    relayErrors = {}
    confirmedMissingRelays = {}
  }
  let visibleMessageCount = $state(INITIAL_MESSAGE_COUNT)
  let messageWindowEnd = $state<string | undefined>()
  let activeChatId = $state("")
  let hashTargetRequest = 0
  let hashTarget = $state({id: "", request: 0})
  let loadedHashTargetKey = ""
  let revealedHashTargetKey = ""

  const sortedMessages = $derived.by(() =>
    $pubkey && recipientPubkey
      ? orderDmMessages($chat?.messages || [], $pubkey, recipientPubkey)
      : sortBy((e: TrustedEvent) => e.created_at, $chat?.messages || []),
  )
  const windowEndIndex = $derived(
    messageWindowEnd
      ? Math.max(0, sortedMessages.findIndex(message => message.id === messageWindowEnd) + 1)
      : sortedMessages.length,
  )
  const visibleMessages = $derived.by(() =>
    sortedMessages.slice(Math.max(0, windowEndIndex - visibleMessageCount), windowEndIndex),
  )
  const hasOlderMessages = $derived(windowEndIndex > visibleMessageCount)
  const hasNewerMessages = $derived(windowEndIndex < sortedMessages.length)
  const canLoadOlderMessages = $derived(hasOlderMessages || history.hasOlder)

  const showOlderLoadedMessages = () => {
    visibleMessageCount = Math.min(visibleMessageCount + MESSAGE_BATCH_SIZE, windowEndIndex)
  }
  const showLatestMessages = () => {
    messageWindowEnd = undefined
    visibleMessageCount = INITIAL_MESSAGE_COUNT
  }

  const loadOlderMessages = () => {
    if (hasOlderMessages) {
      showOlderLoadedMessages()
      return
    }

    if (!recipientPubkey) return
    visibleMessageCount += MESSAGE_BATCH_SIZE
    loadOlderDmHistory(recipientPubkey)
  }

  const syncHashTarget = () => {
    const match = window.location.hash.match(/^#event-([0-9a-f]{64})$/i)
    hashTarget = {id: match?.[1]?.toLowerCase() || "", request: ++hashTargetRequest}
    if (!match) showLatestMessages()
  }

  $effect(() => {
    if (typeof window === "undefined") return

    syncHashTarget()
    window.addEventListener("hashchange", syncHashTarget)

    return () => window.removeEventListener("hashchange", syncHashTarget)
  })

  $effect(() => {
    const {id, request} = hashTarget
    const messageIndex = sortedMessages.findIndex(message => message.id === id)
    const targetKey = `${activeChatId}:${request}:${id}`

    if (!id) return

    if (messageIndex >= 0) {
      if (revealedHashTargetKey !== targetKey) {
        // A link into a large archive gets a small window, not thousands of mounted/decrypted messages.
        messageWindowEnd = sortedMessages[Math.min(sortedMessages.length - 1, messageIndex + 10)].id
        visibleMessageCount = INITIAL_MESSAGE_COUNT
        revealedHashTargetKey = targetKey
        void tick().then(() => {
          if (hashTarget.request === request) void scrollToEvent(id)
        })
      }
      return
    }

    const selfPubkey = $pubkey
    const recipient = recipientPubkey
    const relays = getDmPublishRelays(selfInboxRelays, recipientInboxRelays)
    const loadKey = `${targetKey}:${selfPubkey}:${recipient}:${relays.join("|")}`
    if (loadedHashTargetKey === loadKey || !selfPubkey || !recipient || relays.length === 0) return

    loadedHashTargetKey = loadKey
    loadDmHistoryEvent(recipient, id)
  })

  const elements = $derived.by(() => {
    const elements = [] as Array<{
      id: string
      type: "date" | "note"
      value: string | TrustedEvent
      showPubkey: boolean
    }>

    let previousDate
    let previousPubkey
    let previousCreatedAt = 0

    for (const event of visibleMessages) {
      const {id, pubkey, created_at} = event
      const date = formatTimestampAsDate(created_at)

      if (date !== previousDate) {
        elements.push({type: "date", value: date, id: date, showPubkey: false})
      }

      elements.push({
        id,
        type: "note",
        value: event,
        showPubkey: created_at - previousCreatedAt > int(2, MINUTE) || previousPubkey !== pubkey,
      })

      previousDate = date
      previousPubkey = pubkey
      previousCreatedAt = created_at
    }

    return elements.reverse()
  })

  $effect(() => {
    if (!pendingParentId) return
    const target = pendingParentId
    if (sortedMessages.some(message => message.id === target)) {
      pendingParentId = undefined
      void jumpToMessage(target)
    }
  })

  $effect(() => {
    if (!pendingDraftReplyId || !$pubkey || !recipientPubkey) return
    const targetId = pendingDraftReplyId
    const match = sortedMessages.find(
      message => message.id === targetId && isDmReplyTarget(message, $pubkey, recipientPubkey),
    )
    if (match) {
      replyTarget = match
      pendingDraftReplyId = undefined
    }
  })

  $effect(() => {
    const chatId = `${$pubkey}:${recipientPubkey}`
    if (chatId !== activeChatId) {
      if (activeChatId) {
        const [prevAccount, prevPeer] = activeChatId.split(":")
        if (prevAccount && prevPeer) flushComposerDraftSave(prevAccount, `dm:${prevPeer}`)
      }
      activeChatId = chatId
      replyTarget = undefined
      pendingDraftReplyId =
        $pubkey && dmDraftKey ? readComposerDraft($pubkey, dmDraftKey)?.replyTo : undefined
      returnToMessageId = undefined
      highlightedMessageId = undefined
      pendingParentId = undefined
      visibleMessageCount = INITIAL_MESSAGE_COUNT
      messageWindowEnd = undefined
      showScrollButton = false
    }
  })

  $effect(() => {
    if (!$pubkey || !confirmedMissingRelays[$pubkey] || relayErrors[$pubkey] || hasSelfInbox) return
    if (promptedInboxPubkey !== $pubkey) openInboxSetup()
  })

  $effect(() => {
    const hintKey = relayHints.join("|")
    let nextRelayChecks = relayChecks
    let nextRelayHintKeys = relayHintKeys
    let nextRelayLoads = relayLoads

    for (const key of pubkeys) {
      if (!key) continue

      const previousHintKey = relayHintKeys[key]
      const alreadyChecked = relayChecks[key]
      const alreadyLoading = relayLoads[key]
      const hintChanged = previousHintKey !== hintKey

      if (!hintChanged && (alreadyChecked || alreadyLoading)) {
        continue
      }

      nextRelayHintKeys = updateRecord(nextRelayHintKeys, key, hintKey)
      nextRelayChecks = updateRecord(nextRelayChecks, key, false)
      nextRelayLoads = updateRecord(nextRelayLoads, key, true)
      const request = Symbol(key)
      relayCheckRequests.set(key, request)

      clearTimeout(relayTimeouts.get(key))
      relayTimeouts.set(
        key,
        setTimeout(() => {
          if (relayCheckRequests.get(key) === request) markRelayChecked(key, false)
        }, 8000),
      )

      checkDmInboxRelayList(key, relayHints).then(
        async hasInbox => {
          // Let derived relay stores settle before treating a completed check as missing.
          await tick()
          if (relayCheckRequests.get(key) !== request) return
          confirmedMissingRelays = updateRecord(confirmedMissingRelays, key, !hasInbox)
          markRelayChecked(key)
        },
        () => {
          if (relayCheckRequests.get(key) === request) markRelayChecked(key, false)
        },
      )
    }

    if (nextRelayChecks !== relayChecks) relayChecks = nextRelayChecks
    if (nextRelayHintKeys !== relayHintKeys) relayHintKeys = nextRelayHintKeys
    if (nextRelayLoads !== relayLoads) relayLoads = nextRelayLoads
  })

  $effect(() => {
    if ($pubkey && hasSelfInbox) {
      markRelayChecked($pubkey)
    }

    if (recipientPubkey && hasRecipientInbox) {
      markRelayChecked(recipientPubkey)
    }
  })

  onMount(() => {
    const observer = new ResizeObserver(() => {
      if (dynamicPadding && chatCompose) {
        dynamicPadding.style.minHeight = `${chatCompose.offsetHeight}px`
      }
    })

    observer.observe(chatCompose!)
    observer.observe(dynamicPadding!)

    return () => {
      if (highlightTimer) clearTimeout(highlightTimer)
      for (const timeout of relayTimeouts.values()) clearTimeout(timeout)
      relayTimeouts.clear()
      relayCheckRequests.clear()
      observer.unobserve(chatCompose!)
      observer.unobserve(dynamicPadding!)
    }
  })
</script>

<DeletionHydration
  scope={`dm:${recipientPubkey || ""}`}
  relays={[...selfInboxRelays, ...recipientInboxRelays]}
  targets={visibleMessages}
  filters={$pubkey ? [{kinds: [5], authors: [...new Set([$pubkey, ...others])]}] : []}
  ready={Boolean(
    $pubkey && recipientPubkey && (visibleMessages.length || history.initialComplete),
  )} />

<PageBar>
  {#snippet title()}
    <Button class="flex flex-col gap-1 sm:flex-row sm:gap-2" onclick={showMembers}>
      {#if others.length === 0}
        <div class="row-2">
          <ProfileCircle pubkey={$pubkey!} relays={profileRelays} size={5} />
          <ProfileName pubkey={$pubkey!} relays={profileRelays} />
        </div>
      {:else}
        <div class="row-2">
          <ProfileCircle pubkey={others[0]} relays={profileRelays} size={5} />
          <ProfileName pubkey={others[0]} relays={profileRelays} />
        </div>
      {/if}
    </Button>
  {/snippet}
  {#snippet action()}
    {#if !canSend && !relayCheckPending}
      <div
        class="row-2 badge badge-error badge-lg tooltip tooltip-left cursor-pointer"
        data-tip={dmBlockedMessage}>
        <Icon icon={Danger} />
        DM blocked
      </div>
    {/if}
  {/snippet}
</PageBar>

<PageContent bind:element={scrollElement} onscroll={onScroll} class="flex flex-col-reverse gap-2 pt-4">
  <div bind:this={dynamicPadding}></div>
  {#if returnToMessageId || hasNewerMessages}
    <div class="mx-auto flex items-center gap-2">
      {#if returnToMessageId}
        <Button class="btn btn-primary btn-sm" onclick={returnToReply}>Return to reply</Button>
      {/if}
      {#if hasNewerMessages}
        <Button
          class="btn btn-neutral btn-sm"
          onclick={() => {
            returnToMessageId = undefined
            showLatestMessages()
          }}>Back to latest messages</Button>
      {/if}
    </div>
  {/if}
  {#if relayCheckPending}
    <div class="py-12">
      <div class="card2 col-2 m-auto max-w-md items-center text-center">
        <p class="row-2 text-lg">
          <Spinner />
          Loading DM inbox relays...
        </p>
        <p>We’re checking relay settings for both participants.</p>
      </div>
    </div>
  {:else if !canSend}
    <div class="py-12">
      <div class="card2 col-2 m-auto max-w-md items-center text-center">
        <p class="row-2 text-lg text-error">
          <Icon icon={Danger} />
          DM inbox relay required.
        </p>
        {#if relayCheckPending}
          <p>Checking DM inbox relays...</p>
        {:else}
          <p>
            {#if relayCheckFailed}
              {dmBlockedMessage}
            {:else if !hasSelfInbox && !hasRecipientInbox}
              You must <Link class="link" href={DM_RELAY_SETTINGS_URL}>configure</Link> a DM inbox relay,
              and the recipient must do the same.
            {:else if !hasSelfInbox}
              You must <Link class="link" href={DM_RELAY_SETTINGS_URL}>configure</Link> a DM inbox relay
              before you can send messages.
            {:else if !hasRecipientInbox}
              Recipient must configure a DM inbox relay before they can receive messages.
            {:else}
              {dmBlockedMessage}
            {/if}
          </p>
          {#if relayCheckFailed}
            <Button class="btn btn-outline btn-sm" onclick={retryRelayChecks}
              >Retry relay checks</Button>
          {:else if !hasSelfInbox}
            <Button class="btn btn-primary btn-sm" onclick={openInboxSetup}>Set up DM inbox</Button>
          {/if}
        {/if}
      </div>
    </div>
  {/if}
  {#each elements as { type, id, value, showPubkey } (id)}
    {#if type === "date"}
      <Divider>{value}</Divider>
    {:else}
      {@const event = value as TrustedEvent}
      {@const parentId = dmReplyId(event)}
      {@const parent = sortedMessages.find(
        message => message.id === parentId && isDmReplyTarget(message, $pubkey!, recipientPubkey!),
      )}
      <ChatMessage
        {event}
        {showPubkey}
        relays={profileRelays}
        highlighted={highlightedMessageId === event.id}
        {parentId}
        {parent}
        reply={() => selectReply(event)}
        locateParent={() => parentId && locateParent(parentId, event.id)} />
    {/if}
  {/each}
  <div class="m-auto flex max-w-sm flex-col items-center justify-center gap-4 py-8 text-center">
    {#if canLoadOlderMessages}
      {#if hasOlderMessages || history.initialComplete}
        <Button class="btn btn-neutral btn-sm" onclick={loadOlderMessages}
          >Load older messages</Button>
      {/if}
      <span class="text-xs opacity-70">
        {#if hasOlderMessages}
          Showing {visibleMessages.length} of {sortedMessages.length} loaded messages
        {:else}
          {sortedMessages.length} {sortedMessages.length === 1 ? "message" : "messages"} loaded
        {/if}
      </span>
    {/if}
    <DmHistoryStatus
      state={history}
      retry={() => recipientPubkey && retryDmHistory(recipientPubkey)} />
    {@render info?.()}
  </div>
</PageContent>

<div class="chat__compose bg-base-200" bind:this={chatCompose}>
  {#if replyTarget}
    <div class="flex items-center gap-2 px-4 pt-2">
      <div class="min-w-0 flex-1">
        <div class="text-xs">Replying to</div>
        <DmReplyQuote parent={replyTarget} relays={profileRelays} />
      </div>
      <Button
        class="btn btn-ghost btn-sm"
        disabled={sendingReply || composingSend}
        onclick={clearReplyTarget}>Cancel reply</Button>
    </div>
  {/if}
  <ChatCompose
    bind:this={compose}
    bind:submitting={composingSend}
    draftKey={dmDraftKey}
    {onSubmit}
    disabled={!canSend && failedDmPublishThunks.size === 0}
    disabledMessage={composeDisabledMessage} />
</div>

{#if showScrollButton}
  <div in:fade class="chat__scroll-down">
    <Button
      class="btn btn-circle btn-neutral"
      aria-label="Scroll to newest messages"
      title="Newest messages"
      onclick={scrollToBottom}>
      <Icon icon={AltArrowDown} />
    </Button>
  </div>
{/if}
