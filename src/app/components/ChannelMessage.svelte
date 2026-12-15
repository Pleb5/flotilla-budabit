<script lang="ts">
  import * as nip19 from "nostr-tools/nip19"
  import {
    hash,
    now,
    formatTimestamp,
    formatTimestampAsTime,
    formatTimestampAsDate,
  } from "@welshman/lib"
  import {COMMENT, getTag, type TrustedEvent, type EventContent} from "@welshman/util"
  import {thunks} from "@welshman/app"
  import TapTarget from "@lib/components/TapTarget.svelte"
  import Reply from "@assets/icons/reply-2.svg?dataurl"
  import Pen from "@assets/icons/pen.svg?dataurl"
  import MenuDots from "@assets/icons/menu-dots.svg?dataurl"
  import Icon from "@lib/components/Icon.svelte"
  import Button from "@lib/components/Button.svelte"
  import Markdown from "@lib/components/Markdown.svelte"
  import ThunkFailure from "@app/components/ThunkFailure.svelte"
  import PublicationStatus from "@app/components/PublicationStatus.svelte"
  import NoteContentMinimal from "@app/components/NoteContentMinimal.svelte"
  import ProfileCircle from "@app/components/ProfileCircle.svelte"
  import ProfileDetail from "@app/components/ProfileDetail.svelte"
  import ModeratedContent from "@app/components/community/ModeratedContent.svelte"
  import ReactionSummary from "@app/components/ReactionSummary.svelte"
  import ChannelMessageZapButton from "@app/components/ChannelMessageZapButton.svelte"
  import ChannelMessageEmojiButton from "@app/components/ChannelMessageEmojiButton.svelte"
  import ChannelMessageMenuButton from "@app/components/ChannelMessageMenuButton.svelte"
  import ChannelMessageMenuMobile from "@app/components/ChannelMessageMenuMobile.svelte"
  import {colors, ENABLE_ZAPS} from "@app/core/state"
  import {activeCommunityReportState} from "@app/core/community-state"
  import {
    getCommunityCensorReason,
    getCommunityReportEventAddress,
  } from "@app/core/community-reports"
  import {publishReactionDeleteOperation, publishReactionOperation} from "@app/core/commands"
  import {deriveBudabitProfileDisplay} from "@app/core/profile-resolver"
  import {pushModal} from "@app/util/modal"
  import CommunityWidgetSlotLaunchers from "@app/components/community/CommunityWidgetSlotLaunchers.svelte"
  import {isKnownEventKind, isKnownUnknown, Template, EventRenderer} from "@nostr-git/ui"
  import Content from "@app/components/Content.svelte"
  import {isArticleKind} from "@app/util/articles"
  import {getEventShareRelayHints} from "@app/util/event-share"
  import type {CommunityPointer} from "@app/core/community"

  interface Props {
    url: string
    community?: CommunityPointer
    event: TrustedEvent
    replyTo?: (event: TrustedEvent) => void
    showPubkey?: boolean
    inert?: boolean
    readOnly?: boolean
    interactionRelays?: string[]
    actionRelays?: string[]
    profileRelays?: string[]
    allowedAuthors?: string[]
    reactionAllowedAuthors?: string[]
    reportAllowedAuthors?: string[]
    scopeH?: string
    communitySectionName?: string
    replyParent?: TrustedEvent
    onReplyParentOpen?: (event: TrustedEvent) => void
    canEdit?: (event: TrustedEvent) => boolean
    onEdit?: (event: TrustedEvent) => void
    operationId?: string
  }

  const {
    url,
    community = undefined,
    event,
    replyTo = undefined,
    showPubkey = false,
    inert = false,
    readOnly = false,
    interactionRelays = [],
    actionRelays = undefined,
    profileRelays = [],
    allowedAuthors = undefined,
    reactionAllowedAuthors = undefined,
    reportAllowedAuthors = undefined,
    scopeH = "",
    communitySectionName = "",
    replyParent = undefined,
    onReplyParentOpen = undefined,
    canEdit = () => false,
    onEdit = undefined,
    operationId = undefined,
  }: Props = $props()

  const LEADING_EVENT_URI =
    /^(?:nostr:\s*)?(n(?:event|ote)1[ac-hj-np-z02-9]{6,})[ \t]*(?:\r?\n){1,2}/i

  const getEventIdFromEntity = (entity: string) => {
    try {
      const decoded = nip19.decode(entity)

      if (decoded.type === "note") return decoded.data as string
      if (decoded.type === "nevent") return (decoded.data as {id?: string}).id || ""
    } catch {
      return ""
    }

    return ""
  }

  const stripLeadingReplyQuote = (content: string, parentId: string) => {
    const match = LEADING_EVENT_URI.exec(content)

    if (!match || getEventIdFromEntity(match[1]) !== parentId) return content

    return content.slice(match[0].length)
  }

  const thunk = $derived(operationId ? undefined : $thunks.find(t => t.event.id === event.id))
  const effectiveReadOnly = $derived(readOnly || Boolean(operationId))
  const displayEvent = $derived(
    replyParent
      ? {...event, content: stripLeadingReplyQuote(event.content, replyParent.id)}
      : event,
  )
  const today = formatTimestampAsDate(now())
  const [_, colorValue] = colors[Math.abs(hash(event.pubkey)) % colors.length]
  const relayTargets = $derived.by(() =>
    (interactionRelays.length > 0 ? interactionRelays : scopeH ? [] : [url]).filter(Boolean),
  )
  const actionRelayTargets = $derived(actionRelays ?? relayTargets)
  const profileRelayHints = $derived.by(() =>
    (profileRelays.length > 0 ? profileRelays : relayTargets).filter(Boolean),
  )
  const profileDisplay = $derived(
    deriveBudabitProfileDisplay(event.pubkey, {relays: profileRelayHints}),
  )
  const communityContextUrl = $derived(community?.address || url)
  const scopedTags = $derived.by(() => {
    if (!scopeH || getTag("h", event.tags)?.[1] === scopeH) {
      return [] as string[][]
    }

    return [["h", scopeH]]
  })
  const censorReason = $derived.by(() =>
    communitySectionName
      ? getCommunityCensorReason({
          reportState: $activeCommunityReportState,
          eventId: event.id,
          eventAddress: getCommunityReportEventAddress(event),
          pubkey: event.pubkey,
          sectionName: communitySectionName,
        })
      : undefined,
  )

  const reply = $derived(!effectiveReadOnly && replyTo ? () => replyTo(event) : undefined)
  const edit = $derived(
    !effectiveReadOnly && canEdit(event) && onEdit ? () => onEdit(event) : undefined,
  )
  const openReplyParent = () => {
    if (replyParent) onReplyParentOpen?.(replyParent)
  }

  const openMobileMenu = () =>
    pushModal(ChannelMessageMenuMobile, {
      url: communityContextUrl,
      community,
      event,
      reply,
      edit,
      readOnly: effectiveReadOnly,
      relays: actionRelayTargets,
      scopeH,
      communitySectionName,
    })

  const onTap = () => openMobileMenu()

  const stopTapFromInteractive = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null
    if (!target) return
    const interactive = target.closest("button, a, [role='button'], [data-stop-tap]")
    if (interactive) {
      event.stopPropagation()
    }
  }

  const openProfile = () =>
    pushModal(ProfileDetail, {
      pubkey: event.pubkey,
      url: profileRelayHints[0],
      relays: profileRelayHints,
    })

  const deleteReaction = async (reaction: TrustedEvent) =>
    publishReactionDeleteOperation({
      reaction,
      relays: actionRelayTargets,
    })

  const createReaction = async (template: EventContent) =>
    publishReactionOperation({
      ...template,
      event,
      relays: actionRelayTargets,
      tags: [...(template.tags || []), ...scopedTags],
    })
</script>

<TapTarget
  data-event={event.id}
  onTap={inert || censorReason ? null : onTap}
  class="group relative flex w-full cursor-default flex-col p-2 pb-3 text-left">
  {#if !inert && !censorReason}
    <div class="z-10 absolute right-2 top-2 sm:hidden">
      <Button
        class="btn btn-neutral btn-xs rounded-full border border-solid border-neutral bg-base-100/90 shadow-sm backdrop-blur"
        onclick={openMobileMenu}
        aria-label="Open message actions"
        data-stop-tap>
        <Icon icon={MenuDots} size={4} />
      </Button>
    </div>
  {/if}
  <div class="flex w-full gap-3 overflow-hidden">
    {#if showPubkey && !censorReason}
      <Button onclick={openProfile} class="flex items-start">
        <ProfileCircle
          pubkey={event.pubkey}
          url={profileRelayHints[0]}
          relays={profileRelayHints}
          class="rounded-full border border-solid border-base-content"
          size={8} />
      </Button>
    {:else}
      <div class="w-8 min-w-8 max-w-8"></div>
    {/if}
    <div class="min-w-0 flex-grow">
      {#if showPubkey && !censorReason}
        <div class="flex items-center gap-2 pr-12 sm:pr-32">
          <Button onclick={openProfile} class="text-sm font-bold" style="color: {colorValue}">
            {$profileDisplay}
          </Button>
          <time
            class="text-xs opacity-50"
            datetime={Number.isFinite(event.created_at)
              ? new Date(event.created_at * 1000).toISOString()
              : undefined}
            title={formatTimestamp(event.created_at)}>
            {#if formatTimestampAsDate(event.created_at) === today}
              Today
            {:else}
              {formatTimestampAsDate(event.created_at)}
            {/if}
            at {formatTimestampAsTime(event.created_at)}
          </time>
        </div>
      {/if}
      {#if replyParent}
        <Button
          class="mt-2 block w-full rounded-none border-l-2 border-solid border-l-primary bg-base-300/60 py-1 pl-2 pr-3 text-left opacity-90 transition hover:bg-base-300"
          onclick={openReplyParent}
          data-stop-tap>
          <div class="line-clamp-3 max-h-12 overflow-hidden" data-quoted-event-preview>
            <NoteContentMinimal trimParent {url} event={replyParent} />
          </div>
        </Button>
      {/if}
      <div class="w-full min-w-0 pt-2 text-sm">
        {#if censorReason}
          <ModeratedContent reason={censorReason} />
        {:else if isArticleKind(displayEvent.kind)}
          <Content event={displayEvent} {url} {communitySectionName} showEntire />
        {:else if displayEvent.kind === COMMENT}
          <Markdown
            content={displayEvent.content}
            event={displayEvent}
            {url}
            {communitySectionName}
            variant="comment" />
        {:else if isKnownEventKind(displayEvent.kind)}
          <div
            class="event-renderer"
            role="presentation"
            tabindex="-1"
            onclick={stopTapFromInteractive}
            onkeydown={e => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
              }
            }}>
            <EventRenderer
              event={displayEvent as any}
              relays={getEventShareRelayHints(displayEvent, {url, relays: relayTargets})} />
          </div>
        {:else if isKnownUnknown(displayEvent.kind)}
          <div class="unknown-kind">
            {@html new Template(displayEvent as any).render()}
          </div>
        {:else}
          <Markdown
            content={displayEvent.content}
            event={displayEvent}
            {url}
            {communitySectionName} />
        {/if}
        {#if operationId}
          <PublicationStatus {operationId} class="mt-2" />
        {:else if thunk}
          <ThunkFailure showToastOnRetry {thunk} class="mt-2" />
        {/if}
      </div>
    </div>
  </div>
  {#if !inert && !effectiveReadOnly && !censorReason}
    <div class="ml-10 mt-3 flex items-center gap-2 pl-1 sm:hidden">
      <div
        class="join rounded-full border border-solid border-neutral bg-base-100/90 text-xs shadow-sm backdrop-blur"
        data-stop-link
        data-stop-tap>
        {#if reply}
          <Button class="btn join-item btn-xs" onclick={reply} aria-label="Reply to message">
            <Icon icon={Reply} size={4} />
          </Button>
        {/if}
        {#if ENABLE_ZAPS}
          <ChannelMessageZapButton {event} relays={actionRelayTargets} {scopeH} />
        {/if}
        <ChannelMessageEmojiButton {url} {event} relays={actionRelayTargets} {scopeH} />
        {#if edit}
          <Button class="btn join-item btn-xs" onclick={edit} aria-label="Edit message">
            <Icon icon={Pen} size={4} />
          </Button>
        {/if}
      </div>
    </div>
  {/if}
  {#if !censorReason}
    <div class="row-2 ml-10 mt-1 flex items-center gap-2 pl-1">
      <ReactionSummary
        {url}
        relays={relayTargets}
        operationRelays={actionRelayTargets}
        {allowedAuthors}
        {reactionAllowedAuthors}
        {reportAllowedAuthors}
        {scopeH}
        {event}
        readOnly={effectiveReadOnly}
        {deleteReaction}
        {createReaction}
        reactionClass="tooltip-right" />
    </div>
  {/if}
  {#if !censorReason}
    <div class="z-10 absolute right-2 top-2 hidden items-center gap-1 text-xs sm:flex">
      <div
        class="join rounded-full border border-solid border-neutral bg-base-100/90 shadow-sm backdrop-blur">
        {#if reply}
          <Button class="btn join-item btn-xs" onclick={reply} aria-label="Reply to message">
            <Icon icon={Reply} size={4} />
          </Button>
        {/if}
        {#if ENABLE_ZAPS && !effectiveReadOnly}
          <ChannelMessageZapButton {event} relays={actionRelayTargets} {scopeH} />
        {/if}
        {#if !effectiveReadOnly}
          <ChannelMessageEmojiButton {url} {event} relays={actionRelayTargets} {scopeH} />
        {/if}
        {#if edit}
          <Button class="btn join-item btn-xs" onclick={edit}>
            <Icon icon={Pen} size={4} />
          </Button>
        {/if}
        <ChannelMessageMenuButton
          url={communityContextUrl}
          {event}
          relays={actionRelayTargets}
          {reply}
          {edit}
          {scopeH}
          {communitySectionName}
          readOnly={inert || effectiveReadOnly} />
      </div>
      {#if !effectiveReadOnly && community}
        <CommunityWidgetSlotLaunchers
          {community}
          slotType="chat-message-actions"
          variant="message-actions"
          context={{
            message: event,
            communityAddress: community?.address,
            scopeH,
            communitySectionName,
          }} />
      {/if}
    </div>
  {/if}
</TapTarget>
