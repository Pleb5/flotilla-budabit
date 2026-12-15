<script lang="ts">
  import {Button as GitButton, NewPRForm, toast} from "@nostr-git/ui"
  import {GitPullRequest, SearchX, SlidersHorizontal, X} from "@lucide/svelte"
  import {createSearch, pubkey} from "@welshman/app"
  import {GIT_STATUS_OPEN, getTagValue} from "@welshman/util"
  import {
    createStatusEvent,
    parsePullRequestEvent,
    type CommentEvent,
    type PullRequestEvent,
    type StatusEvent,
  } from "@nostr-git/core/events"
  import {fade} from "@lib/transition"
  import {normalizeEffectiveLabels, toNaturalArray, toNaturalNonRoleLabels} from "@app/util/labels"
  import {getInteractiveCardTarget, isMobile} from "@src/lib/html.js"
  import {pushModal} from "@app/util/modal"
  import {
    checked,
    notifications,
    setCheckedAt,
    setCheckedForRepoNotifications,
  } from "@app/util/notifications"
  import FilterPanel from "@app/components/FilterPanel.svelte"
  import PullRequestListRow from "@app/components/PullRequestListRow.svelte"
  import LogIn from "@app/components/LogIn.svelte"
  import {pushToast} from "@src/app/util/toast"
  import Magnifer from "@assets/icons/magnifer.svg?dataurl"
  import AltArrowUp from "@assets/icons/alt-arrow-up.svg?dataurl"
  import Spinner from "@src/lib/components/Spinner.svelte"
  import Button from "@lib/components/Button.svelte"
  import Icon from "@src/lib/components/Icon.svelte"
  import {getContext, onDestroy, tick} from "svelte"
  import {page} from "$app/stores"
  import {beforeNavigate, goto} from "$app/navigation"
  import {normalizeRelays} from "@app/core/community"
  import {
    PULL_REQUESTS_KEY,
    COMMENT_EVENTS_KEY,
    REPO_KEY,
    REPO_PROFILE_RELAYS_KEY,
    REPO_RELAYS_KEY,
    STATUS_EVENTS_BY_ROOT_KEY,
    RESOLVED_STATUS_BY_ROOT_KEY,
    HIDDEN_ROOT_IDS_KEY,
    REPO_ROOT_HISTORY_KEY,
    type RepoRootHistoryContext,
    deriveAssignmentsFor,
    deriveEffectiveLabels,
    getRepoMaintainers,
  } from "@app/core/git-state"
  import type {Readable} from "svelte/store"
  import type {Repo} from "@nostr-git/ui"
  import {updateRepoWatchNotificationSeen} from "@app/core/repo-watch"
  import {getRepoRootListPresentation} from "@app/core/repo-root-presentation"
  import {retryPublication, startLinkedPublication} from "@app/core/publication-operations"
  import {getGitCreatedAt} from "@app/util/git-created-at"

  type PrStatusKey = "open" | "merged" | "closed" | "draft"

  type ResolvedRootStatus = {
    state: PrStatusKey | "resolved"
    event?: StatusEvent
  }

  type PrListItem = {
    id: string
    created_at: number
    pubkey: string
    event: PullRequestEvent
    title: string
    branchName: string
    comments: CommentEvent[]
  }

  type PrSearchItem = {id: string; title: string}

  const PR_STATUS_ORDER: PrStatusKey[] = ["open", "merged", "draft", "closed"]
  const PR_STATUS_LABELS: Record<PrStatusKey, string> = {
    open: "Open",
    merged: "Merged",
    closed: "Closed",
    draft: "Draft",
  }

  const createPrStatusCounts = (): Record<PrStatusKey, number> => ({
    open: 0,
    merged: 0,
    closed: 0,
    draft: 0,
  })

  const repoClass = getContext<Repo>(REPO_KEY)
  const repoProfileRelays = getContext<() => string[]>(REPO_PROFILE_RELAYS_KEY)
  const statusEventsByRootStore =
    getContext<Readable<Map<string, StatusEvent[]>>>(STATUS_EVENTS_BY_ROOT_KEY)
  const resolvedStatusByRootStore = getContext<Readable<Map<string, ResolvedRootStatus>>>(
    RESOLVED_STATUS_BY_ROOT_KEY,
  )
  const hiddenRootIdsStore = getContext<Readable<Set<string>>>(HIDDEN_ROOT_IDS_KEY)
  const repoRelaysStore = getContext<Readable<string[]>>(REPO_RELAYS_KEY)
  const pullRequestsStore = getContext<Readable<PullRequestEvent[]>>(PULL_REQUESTS_KEY)
  const commentEventsStore = getContext<Readable<CommentEvent[]>>(COMMENT_EVENTS_KEY)
  const repoRootHistory = getContext<RepoRootHistoryContext>(REPO_ROOT_HISTORY_KEY)
  const repoAnnouncementStatusStore = repoRootHistory.announcementStatus
  const repoCacheHydrationPendingStore = repoRootHistory.cacheHydrationPending
  const repoCacheHydrationFailedStore = repoRootHistory.cacheHydrationFailed

  if (!repoClass) {
    throw new Error("Repo context not available")
  }

  const statusEventsByRoot = $derived.by(() =>
    statusEventsByRootStore ? $statusEventsByRootStore : new Map<string, StatusEvent[]>(),
  )
  const resolvedStatusByRoot = $derived.by(() =>
    resolvedStatusByRootStore ? $resolvedStatusByRootStore : new Map<string, ResolvedRootStatus>(),
  )
  const hiddenRootIds = $derived.by(() =>
    hiddenRootIdsStore ? $hiddenRootIdsStore : new Set<string>(),
  )
  const repoRelays = $derived.by(() => (repoRelaysStore ? $repoRelaysStore : []))
  const repoActivityAuthority = $derived.by(() =>
    repoClass?.repoEvent && repoRelays.length > 0
      ? "available"
      : $repoAnnouncementStatusStore === "loading"
        ? "pending"
        : $repoAnnouncementStatusStore === "partial"
          ? "partial"
          : $repoAnnouncementStatusStore === "failed" || $repoAnnouncementStatusStore === "aborted"
            ? "failed"
            : "unavailable",
  )
  const allPullRequests = $derived.by(() => (pullRequestsStore ? $pullRequestsStore : []))
  const pullRequests = $derived.by(() => allPullRequests.filter(pr => !hiddenRootIds.has(pr.id)))
  const prsPath = $derived.by(() => `/git/${$page.params.id}/prs`)
  const scrollStorageKey = $derived.by(() => `repoScroll:${$page.params.id}:prs`)
  const relayUrl = $derived.by(() => (($page.data as any)?.url || "") as string)
  const repoCommunityProfileRelays = $derived.by(() => {
    const relays = repoProfileRelays?.() || []
    if (relays.length > 0) return relays

    return normalizeRelays([repoClass.community?.relay || ""])
  })
  const prsSeenKey = $derived.by(() => `${prsPath}:seen`)
  const normalizeChecked = (value: number) =>
    value > 10_000_000_000 ? Math.round(value / 1000) : value
  const lastPrsSeen = $derived.by(() => normalizeChecked($checked[prsSeenKey] || 0))
  const repoAddress = $derived.by(() => repoClass?.address || "")
  const repoAddresses = $derived.by((): string[] => (repoAddress ? [repoAddress] : []))
  const repoMaintainers = $derived.by((): string[] => {
    const owner = (repoClass as any)?.repoEvent?.pubkey as string | undefined
    const fallback = Array.from(
      new Set(
        [...(repoClass?.maintainers || []), owner].filter((value): value is string =>
          Boolean(value),
        ),
      ),
    )
    const maintainers = getRepoMaintainers((repoClass as any)?.repoEvent)
    return maintainers.length > 0 ? maintainers : fallback
  })

  const withPullRequestRepoContext = (
    event: PullRequestEvent,
    recipients: string[],
    repoAddress: string,
  ): PullRequestEvent => {
    const dedupedRecipients = Array.from(new Set(recipients.filter(Boolean)))
    const recipientSet = new Set(dedupedRecipients)
    const tags = (event.tags || []).filter((tag: string[]) => {
      if (tag[0] === "a") return tag.length > 2 || tag[1] !== repoAddress
      if (tag[0] !== "p") return true

      return tag.length > 2 || !recipientSet.has(tag[1])
    })
    if (repoAddress) tags.unshift(["a", repoAddress] as ["a", string])
    tags.push(...dedupedRecipients.map((recipient: string) => ["p", recipient] as ["p", string]))
    return {
      ...event,
      tags,
    }
  }

  const layoutComments = $derived.by(() => (commentEventsStore ? $commentEventsStore : []))
  const comments = $derived.by(() => layoutComments || [])
  const mergedStatusEventsByRoot = $derived.by(
    () => statusEventsByRoot || new Map<string, StatusEvent[]>(),
  )

  const getPrCommentRootId = (comment: CommentEvent) => {
    const rootTag = (comment.tags || []).find(
      (tag: string[]) => tag[0] === "E" || (tag[0] === "e" && tag[3] === "root"),
    )

    return rootTag?.[1] || getTagValue("E", comment.tags) || getTagValue("e", comment.tags) || ""
  }

  const commentsByPr = $derived.by(() => {
    const byRoot = new Map<string, CommentEvent[]>()
    for (const comment of comments) {
      const rootId = getPrCommentRootId(comment)
      if (!rootId) continue
      if (!byRoot.has(rootId)) byRoot.set(rootId, [])
      byRoot.get(rootId)!.push(comment)
    }
    return byRoot
  })

  let labelsDataCache = $state<{byId: Map<string, string[]>}>({
    byId: new Map<string, string[]>(),
  })
  let labelsDataCacheKey = ""

  $effect(() => {
    const currentPullRequests = pullRequests
    const currentKey = currentPullRequests
      .map(pr => pr.id)
      .sort()
      .join(",")

    if (labelsDataCacheKey === currentKey) return

    const timeout = setTimeout(() => {
      const byId = new Map<string, string[]>()

      for (const pr of currentPullRequests) {
        try {
          const parsed = parsePullRequestEvent(pr)
          const effStore = deriveEffectiveLabels(pr.id)
          const effValue = effStore.get()
          const eff = normalizeEffectiveLabels(effValue)
          const naturals = toNaturalNonRoleLabels(eff)
          const eventLabels = toNaturalArray(parsed.labels)
          const labels = Array.from(new Set([...eventLabels, ...naturals]))
          byId.set(pr.id, labels)
        } catch {
          byId.set(pr.id, [])
        }
      }

      labelsDataCache = {byId}
      labelsDataCacheKey = currentKey
    })

    return () => clearTimeout(timeout)
  })

  const labelsData = $derived(labelsDataCache)
  const labelsByPr = $derived.by(() => labelsData.byId)

  const storageKey = repoClass?.key ? `prsFilters:${repoClass.key}` : ""
  const allNormalizedLabels = $derived.by(() =>
    Array.from(new Set(Array.from(labelsByPr.values()).flat())),
  )
  const uniqueAuthors = $derived.by(() =>
    Array.from(new Set(pullRequests.map((pr: PullRequestEvent) => pr.pubkey).filter(Boolean))),
  )

  let statusFilter = $state<string>("open")
  let sortBy = $state<string>("newest")
  let authorFilter = $state<string>("")
  let showFilters = $state(true)
  let searchTerm = $state("")
  let debouncedSearchTerm = $state("")

  $effect(() => {
    const value = searchTerm
    if (!value.trim()) {
      debouncedSearchTerm = ""
      return
    }

    const timeout = setTimeout(() => {
      debouncedSearchTerm = value
    }, 150)

    return () => clearTimeout(timeout)
  })
  let selectedLabels = $state<string[]>([])
  let matchAllLabels = $state(false)
  let prSearchSource: PrListItem[] | null = null
  let prSearchItems: PrSearchItem[] = []
  let prSearchCache: {searchOptions: (query: string) => PrSearchItem[]} | null = null

  const currentPrStateFor = (rootId: string): PrStatusKey => {
    const state = resolvedStatusByRoot.get(rootId)?.state
    return state === "merged" || state === "closed" || state === "draft" ? state : "open"
  }

  let allPrItems = $state<PrListItem[]>([])
  let prList = $state<PrListItem[]>([])
  let prListCacheKey = ""
  let prListHasProjected = false

  $effect(() => {
    const currentPullRequests = pullRequests
    const currentCommentsByPr = commentsByPr
    const currentStatusFilter = statusFilter
    const currentAuthorFilter = authorFilter
    const currentSortBy = sortBy
    const currentPrListCacheKey = prListCacheKey
    const currentResolvedStatusByRoot = resolvedStatusByRoot

    const projectPrList = () => {
      if (!currentPullRequests || currentPullRequests.length === 0) {
        allPrItems = []
        prList = []
        prListCacheKey = ""
        return
      }

      const statusKey = currentPullRequests
        .map(pr => {
          const status = currentResolvedStatusByRoot.get(pr.id)
          return `${pr.id}:${status?.state || "open"}:${status?.event?.id || ""}`
        })
        .sort()
        .join(",")
      const commentsKey = [...currentCommentsByPr.entries()]
        .map(
          ([id, events]) =>
            `${id}:${events
              .map(event => event.id)
              .sort()
              .join("~")}`,
        )
        .sort()
        .join(",")
      const currentKey = [
        currentPullRequests
          .map(pr => pr.id)
          .sort()
          .join(","),
        commentsKey,
        currentStatusFilter,
        currentAuthorFilter,
        currentSortBy,
        statusKey,
      ].join("|")

      if (currentPrListCacheKey === currentKey) return

      const getCurrentPrState = (rootId: string): PrStatusKey => {
        const state = currentResolvedStatusByRoot.get(rootId)?.state
        return state === "merged" || state === "closed" || state === "draft" ? state : "open"
      }

      const items = currentPullRequests.map((pr: PullRequestEvent) => {
        const parsed = parsePullRequestEvent(pr)
        return {
          id: pr.id,
          created_at: pr.created_at,
          pubkey: pr.pubkey,
          event: pr,
          title: parsed.subject || "(no title)",
          branchName: parsed.branchName || "",
          comments: currentCommentsByPr.get(pr.id) || [],
        } satisfies PrListItem
      })

      allPrItems = items
      let filteredPrs = [...items]

      if (currentStatusFilter !== "all") {
        filteredPrs = filteredPrs.filter(pr => getCurrentPrState(pr.id) === currentStatusFilter)
      }

      if (currentAuthorFilter) {
        filteredPrs = filteredPrs.filter(pr => pr.pubkey === currentAuthorFilter)
      }

      const sortedPrs = [...filteredPrs]
      if (currentSortBy === "newest") {
        sortedPrs.sort((a, b) => getGitCreatedAt(b.event) - getGitCreatedAt(a.event))
      } else if (currentSortBy === "oldest") {
        sortedPrs.sort((a, b) => getGitCreatedAt(a.event) - getGitCreatedAt(b.event))
      } else if (currentSortBy === "status") {
        const priority = (id: string) => {
          const state = getCurrentPrState(id)
          return state === "open" ? 0 : state === "draft" ? 1 : state === "merged" ? 2 : 3
        }
        sortedPrs.sort((a, b) => priority(a.id) - priority(b.id))
      }

      prList = sortedPrs
      prListCacheKey = currentKey
      prListHasProjected = true
    }

    if (!prListHasProjected && currentPullRequests.length > 0) {
      projectPrList()
      return
    }

    const timeout = setTimeout(projectPrList, 100)

    return () => clearTimeout(timeout)
  })

  const ITEMS_PER_PAGE = 20
  let visiblePrCount = $state(ITEMS_PER_PAGE)
  let pageFillInProgress = $state(false)
  let element: HTMLElement | undefined = $state()
  let showScrollButton = $state(false)
  let scrollParent: HTMLElement | null = $state(null)
  let lastKnownPrIndex = $state(0)
  let lastKnownPrOffset = $state(0)
  let lastKnownPrId = $state("")
  let lastKnownPrTitle = $state("")
  let pendingScrollRestore = $state<{
    index: number
    offset: number
    id: string
    title: string
    visibleCount: number
  } | null>(null)
  let didRestoreScroll = $state(false)
  let restoreAttemptCount = 0
  let restoreInProgress = $state(false)
  const maxRestoreAttempts = 12

  $effect(() => {
    const container = element
    if (!container) return

    scrollParent = container.closest(".scroll-container") as HTMLElement | null
  })

  $effect(() => {
    const scrollEl = scrollParent
    if (!scrollEl) return

    const handleScroll = () => {
      showScrollButton = scrollEl.scrollTop > 1500
      updateVisibleAnchor()
    }

    handleScroll()
    scrollEl.addEventListener("scroll", handleScroll, {passive: true})
    return () => scrollEl.removeEventListener("scroll", handleScroll)
  })

  const getPrAnchorPayload = (prId: string) => {
    const prIndex = searchedPrs.findIndex(pr => pr.id === prId)
    const pr = prIndex >= 0 ? searchedPrs[prIndex] : undefined
    const title = pr?.title || ""

    let offset = lastKnownPrOffset
    if (scrollParent) {
      const containerRect = scrollParent.getBoundingClientRect()
      const itemEl = scrollParent.querySelector(`[data-pr-id="${prId}"]`) as HTMLElement | null
      const itemRect = itemEl?.getBoundingClientRect()
      if (itemRect) {
        offset = itemRect.top - containerRect.top
      }
    }

    return {
      index: prIndex >= 0 ? prIndex : lastKnownPrIndex,
      offset,
      id: prId,
      title,
      visibleCount: visiblePrCount,
    }
  }

  const updateVisibleAnchor = () => {
    const scrollEl = scrollParent
    if (!scrollEl || searchedPrs.length === 0) return

    const items = Array.from(scrollEl.querySelectorAll("[data-pr-id]")) as HTMLElement[]
    if (items.length === 0) return

    const containerRect = scrollEl.getBoundingClientRect()
    const anchor =
      items.find(item => item.getBoundingClientRect().bottom > containerRect.top) ?? items[0]

    if (!anchor) return

    const prId = anchor.dataset.prId ?? ""
    const parsedIndex = Number(anchor.dataset.index)
    const index = Number.isFinite(parsedIndex)
      ? parsedIndex
      : searchedPrs.findIndex(pr => pr.id === prId)
    if (index < 0) return

    const pr = searchedPrs[index]
    const anchorOffset = anchor.getBoundingClientRect().top - containerRect.top

    lastKnownPrIndex = index
    lastKnownPrOffset = anchorOffset
    lastKnownPrId = pr?.id ?? ""
    lastKnownPrTitle = pr?.title || ""
  }

  const setPendingPrRestore = (pr: PrListItem, index: number, itemElement?: HTMLElement | null) => {
    const scrollEl = scrollParent
    if (!scrollEl) return

    const containerRect = scrollEl.getBoundingClientRect()
    const itemRect = itemElement?.getBoundingClientRect()
    const anchorOffset = itemRect ? itemRect.top - containerRect.top : lastKnownPrOffset

    pendingScrollRestore = {
      index,
      offset: anchorOffset,
      id: pr.id,
      title: pr.title || "",
      visibleCount: visiblePrCount,
    }
  }

  const handlePrClick = (event: MouseEvent, pr: PrListItem, index: number) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return

    const interactive = getInteractiveCardTarget(event.target, event.currentTarget)
    if (interactive) {
      const href = interactive.closest("a[href]")?.getAttribute("href") || ""
      if (!href.includes(`prs/${pr.id}`)) return

      setPendingPrRestore(pr, index, event.currentTarget as HTMLElement | null)
      return
    }

    setPendingPrRestore(pr, index, event.currentTarget as HTMLElement | null)
    void goto(`${prsPath}/${pr.id}`)
  }

  const handlePrKeydown = (event: KeyboardEvent, pr: PrListItem, index: number) => {
    if (event.key !== "Enter" && event.key !== " ") return
    if (getInteractiveCardTarget(event.target, event.currentTarget)) return

    event.preventDefault()
    setPendingPrRestore(pr, index, event.currentTarget as HTMLElement | null)
    void goto(`${prsPath}/${pr.id}`)
  }

  $effect(() => {
    const scrollEl = scrollParent
    const count = searchedPrs.length
    const restoring = restoreInProgress

    if (didRestoreScroll || restoring || !scrollEl || count === 0) return
    if (typeof sessionStorage === "undefined") {
      didRestoreScroll = true
      return
    }

    const savedRaw = sessionStorage.getItem(scrollStorageKey)
    if (!savedRaw) {
      didRestoreScroll = true
      return
    }

    let parsedIndex = 0
    let parsedOffset = 0
    let savedPrId = ""

    try {
      const parsed = JSON.parse(savedRaw) as {
        index?: number
        offset?: number
        id?: string
        visibleCount?: number
      }
      parsedIndex = Number(parsed?.index ?? 0)
      parsedOffset = Number(parsed?.offset ?? 0)
      savedPrId = typeof parsed?.id === "string" ? parsed.id : ""

      const parsedVisibleCount = Number(parsed?.visibleCount ?? ITEMS_PER_PAGE)
      if (
        !Number.isNaN(parsedVisibleCount) &&
        parsedVisibleCount > 0 &&
        visiblePrCount < parsedVisibleCount
      ) {
        visiblePrCount = Math.max(
          ITEMS_PER_PAGE,
          Math.ceil(parsedVisibleCount / ITEMS_PER_PAGE) * ITEMS_PER_PAGE,
        )
        return
      }
    } catch {
      sessionStorage.removeItem(scrollStorageKey)
      didRestoreScroll = true
      return
    }

    if (Number.isNaN(parsedIndex) || Number.isNaN(parsedOffset)) {
      sessionStorage.removeItem(scrollStorageKey)
      didRestoreScroll = true
      return
    }

    const fallbackIndex = Math.min(Math.max(parsedIndex, 0), count - 1)
    const matchIndex = savedPrId ? searchedPrs.findIndex(pr => pr.id === savedPrId) : -1

    if (savedPrId && matchIndex < 0) {
      restoreAttemptCount += 1
      if (restoreAttemptCount < maxRestoreAttempts) return

      sessionStorage.removeItem(scrollStorageKey)
      didRestoreScroll = true
      restoreAttemptCount = 0
      return
    }

    const targetIndex = matchIndex >= 0 ? matchIndex : fallbackIndex
    const requiredVisibleCount = (Math.floor(targetIndex / ITEMS_PER_PAGE) + 1) * ITEMS_PER_PAGE
    if (visiblePrCount !== requiredVisibleCount) {
      visiblePrCount = requiredVisibleCount
      return
    }

    const targetPr = searchedPrs[targetIndex]
    const targetPrId = targetPr?.id ?? ""
    const anchorPrId = savedPrId || targetPrId

    restoreInProgress = true

    const finishRestore = () => {
      didRestoreScroll = true
      restoreAttemptCount = 0
      restoreInProgress = false
    }

    const settleToAnchor = (attempt = 0) => {
      if (!anchorPrId) {
        finishRestore()
        return
      }

      const itemEl = scrollEl.querySelector(`[data-pr-id="${anchorPrId}"]`) as HTMLElement | null
      if (!itemEl) {
        if (attempt < maxRestoreAttempts) {
          setTimeout(() => settleToAnchor(attempt + 1), 50)
        } else {
          finishRestore()
        }
        return
      }

      const containerRect = scrollEl.getBoundingClientRect()
      const itemRect = itemEl.getBoundingClientRect()
      const currentOffset = itemRect.top - containerRect.top
      const delta = currentOffset - parsedOffset
      if (Math.abs(delta) > 1) {
        scrollEl.scrollBy({top: delta, behavior: "auto"})
      }
      finishRestore()
    }

    const attemptRestore = () => {
      const targetElement = scrollEl.querySelector(
        `[data-pr-id="${anchorPrId}"]`,
      ) as HTMLElement | null
      if (targetElement) {
        targetElement.scrollIntoView({block: "start"})
      }
      setTimeout(() => settleToAnchor(0), 40)
    }

    void tick().then(() => {
      requestAnimationFrame(attemptRestore)
    })
  })

  beforeNavigate(({from, to}) => {
    if (from?.route.id !== "/git/[id=naddr]/prs") return
    if (typeof sessionStorage === "undefined") return

    const basePath = `/git/${$page.params.id}`
    const nextPath = to?.url.pathname
    if (!nextPath || !nextPath.startsWith(basePath)) {
      sessionStorage.removeItem(scrollStorageKey)
      pendingScrollRestore = null
      return
    }

    const isPrDetailNav = to?.route.id === "/git/[id=naddr]/prs/[prid]"
    const nextPrId = isPrDetailNav ? (to?.params as {prid?: string} | undefined)?.prid : ""

    const payload =
      isPrDetailNav && nextPrId
        ? getPrAnchorPayload(nextPrId)
        : (pendingScrollRestore ?? {
            index: lastKnownPrIndex,
            offset: lastKnownPrOffset,
            id: lastKnownPrId,
            title: lastKnownPrTitle,
            visibleCount: visiblePrCount,
          })

    sessionStorage.setItem(scrollStorageKey, JSON.stringify(payload))
    pendingScrollRestore = null
  })

  const scrollToTop = () => {
    scrollParent?.scrollTo({top: 0, behavior: "smooth"})
  }

  const onPRCreated = (prEvent: PullRequestEvent) => {
    const relaysToUse = repoRelays

    const evt = repoClass.repoEvent
    if (!evt) {
      throw new Error("Repository announcement is unavailable. Reload and try again.")
    }
    if (!repoAddress) throw new Error("Repository address is unavailable. Reload and try again.")

    const maintainers = Array.from(new Set([...repoMaintainers, evt.pubkey].filter(Boolean)))
    const prEventWithRecipients = withPullRequestRepoContext(prEvent, maintainers, repoAddress)
    const operation = startLinkedPublication({
      event: prEventWithRecipients,
      relays: relaysToUse,
      targetEvent: (primaryAckRelay, primaryEvent) =>
        createStatusEvent({
          kind: GIT_STATUS_OPEN,
          content: "",
          rootId: primaryEvent.id,
          recipients: Array.from(
            new Set([...maintainers, $pubkey].filter((value): value is string => Boolean(value))),
          ),
          repoAddr: repoClass.address,
          relays: [primaryAckRelay],
        }),
      label: "Pull request",
      semanticKey: `pull-request:${repoAddress}:${prEventWithRecipients.tags.find(tag => tag[0] === "c")?.[1] || "unknown"}`,
      preview: "retain-on-failure",
    })
    const settled = operation.settled.then(snapshot => {
      if (snapshot.phase === "confirmed") pushToast({message: "Pull request created"})
      return snapshot
    })

    return {
      operationId: operation.operationId,
      settled,
      retry: () => retryPublication(operation.operationId),
    }
  }

  const onNewPR = () => {
    if (!$pubkey) {
      pushModal(LogIn)
      return
    }

    const evt = repoClass.repoEvent
    if (!evt) {
      toast.push({
        message: "No repository event found to publish pull request.",
        variant: "destructive",
      })
      return
    }

    const repoDtag = getTagValue("d", evt.tags)
    if (!repoDtag) return

    pushModal(NewPRForm, {
      repo: repoClass,
      onPRCreated,
    })
  }

  const getLatestPrActivityAt = (pr: {
    id: string
    created_at?: number
    comments?: CommentEvent[]
  }) => {
    let commentAt = 0
    for (const comment of pr.comments || []) {
      if (comment.created_at > commentAt) commentAt = comment.created_at
    }
    const statusEvents = mergedStatusEventsByRoot?.get(pr.id) || []
    let statusAt = 0
    for (const event of statusEvents) {
      if (event.created_at > statusAt) statusAt = event.created_at
    }
    const createdAt = pr?.created_at || 0
    return Math.max(createdAt, commentAt, statusAt)
  }

  const getPrsSeenAt = () => {
    let latest = lastPrsSeen
    for (const pr of allPrItems) {
      latest = Math.max(latest, getLatestPrActivityAt(pr))
    }
    return latest
  }

  const unreadStatusCounts = $derived.by(() => {
    const counts = createPrStatusCounts()

    for (const pr of allPrItems) {
      if (getLatestPrActivityAt(pr) <= lastPrsSeen) continue
      counts[currentPrStateFor(pr.id)] += 1
    }

    return counts
  })

  const suggestedUnreadStatus = $derived.by(() => {
    if (searchTerm.trim()) return null
    if (authorFilter) return null
    if (selectedLabels.length > 0) return null
    if (statusFilter === "all") return null

    const currentStatus = statusFilter as PrStatusKey
    const candidates = PR_STATUS_ORDER.filter(status => status !== currentStatus)

    let nextStatus: PrStatusKey | null = null
    for (const status of candidates) {
      if (unreadStatusCounts[status] === 0) continue
      if (!nextStatus || unreadStatusCounts[status] > unreadStatusCounts[nextStatus]) {
        nextStatus = status
      }
    }

    return nextStatus
  })

  onDestroy(() => {
    const seenAt = getPrsSeenAt()
    setCheckedAt(prsSeenKey, seenAt)
    setCheckedAt(prsPath, seenAt)
    updateRepoWatchNotificationSeen({[prsPath]: seenAt}).catch(error => {
      console.warn("[prs] Failed to sync repo watch seen timestamp", error)
    })
    if (repoAddress && relayUrl) {
      setCheckedForRepoNotifications(
        $notifications,
        {
          relay: relayUrl,
          repoAddress,
          repoAddresses,
          kind: "prs",
        },
        seenAt,
      )
    }
  })

  const searchedPrs = $derived.by(() => {
    if (prSearchSource !== prList || !prSearchCache) {
      prSearchItems = prList.map(pr => ({id: pr.id, title: pr.title}))
      prSearchCache = createSearch(prSearchItems, {
        getValue: (pr: PrSearchItem) => pr.id,
        fuseOptions: {
          keys: [{name: "title"}],
          includeScore: true,
          threshold: 0.3,
          isCaseSensitive: false,
          ignoreLocation: true,
        },
        sortFn: ({score, item}) => {
          if (score && score > 0.3) return -score!
          return item.title
        },
      })
      prSearchSource = prList
    }
    const trimmedSearchTerm = debouncedSearchTerm.trim()
    const searchResults = trimmedSearchTerm
      ? prSearchCache.searchOptions(trimmedSearchTerm)
      : prSearchItems
    const searchResultIds = new Set(searchResults.map(result => result.id))
    return prList
      .filter(pr => searchResultIds.has(pr.id))
      .filter(pr => {
        if (selectedLabels.length === 0) return true
        const labels = labelsByPr.get(pr.id) || []
        return matchAllLabels
          ? selectedLabels.every(label => labels.includes(label))
          : selectedLabels.some(label => labels.includes(label))
      })
  })
  const prProjectionPending = $derived(pullRequests.length > 0 && allPrItems.length === 0)
  const prListPresentation = $derived.by(() =>
    getRepoRootListPresentation({
      authority: repoActivityAuthority,
      history: $repoRootHistory,
      rawCount: allPullRequests.length,
      sourceCount: allPrItems.length,
      resultCount: searchedPrs.length,
      projectionPending: prProjectionPending,
      cacheHydrationPending: $repoCacheHydrationPendingStore,
      cacheHydrationFailed: $repoCacheHydrationFailedStore,
    }),
  )
  $effect(() => {
    void [debouncedSearchTerm, statusFilter, authorFilter, selectedLabels, matchAllLabels, sortBy]
    visiblePrCount = ITEMS_PER_PAGE
  })

  $effect(() => {
    const total = searchedPrs.length
    const pageStart = Math.max(0, visiblePrCount - ITEMS_PER_PAGE)
    const canLoadOlder = prListPresentation.canLoadOlder
    const filling = pageFillInProgress

    if (total <= pageStart && visiblePrCount > ITEMS_PER_PAGE && !canLoadOlder) {
      visiblePrCount = Math.max(ITEMS_PER_PAGE, Math.ceil(total / ITEMS_PER_PAGE) * ITEMS_PER_PAGE)
      return
    }
    if (total >= visiblePrCount || !canLoadOlder || filling) return

    pageFillInProgress = true
    void repoRootHistory.loadOlderRoots().finally(() => {
      pageFillInProgress = false
    })
  })

  const prPageStart = $derived(Math.max(0, visiblePrCount - ITEMS_PER_PAGE))
  const visiblePrs = $derived.by(() => searchedPrs.slice(prPageStart, visiblePrCount))
  const currentPrPage = $derived(Math.floor(prPageStart / ITEMS_PER_PAGE) + 1)
  const canShowPreviousPrPage = $derived(visiblePrCount > ITEMS_PER_PAGE)
  const canShowNextPrPage = $derived(
    visiblePrCount < searchedPrs.length || prListPresentation.canLoadOlder,
  )
  const roleAssignments = $derived.by(() => {
    const ids = pullRequests?.map((pr: any) => pr.id) || []
    const repoEvent = (repoClass as any)?.repoEvent
    const maintainers = repoEvent ? getRepoMaintainers(repoEvent) : []
    const authorityByRoot = new Map<string, Iterable<string>>()

    for (const pr of pullRequests || []) {
      const belongsToRepo = Boolean(
        repoEvent &&
        repoAddress &&
        (pr.tags || []).some((tag: string[]) => tag[0] === "a" && tag[1] === repoAddress),
      )
      authorityByRoot.set(
        pr.id,
        belongsToRepo ? new Set([pr.pubkey, ...maintainers]) : new Set<string>(),
      )
    }

    return deriveAssignmentsFor(ids, authorityByRoot)
  })

  const showPreviousPrPage = () => {
    visiblePrCount = Math.max(ITEMS_PER_PAGE, visiblePrCount - ITEMS_PER_PAGE)
    scrollToTop()
  }

  const showNextPrPage = () => {
    visiblePrCount += ITEMS_PER_PAGE
    scrollToTop()
  }
</script>

<svelte:head>
  <title>{repoClass?.name || "Repository"} - PRs</title>
</svelte:head>

<div bind:this={element}>
  <div class="my-3 max-w-full space-y-2">
    <div class="flex items-center justify-between gap-2">
      <div>
        <h2 class="text-xl font-semibold">PRs</h2>
        <p class="text-sm text-muted-foreground max-sm:hidden">Review and merge pull requests</p>
      </div>
      <GitButton class="h-8 min-h-0 gap-1.5 px-3" variant="git" size="sm" onclick={onNewPR}>
        <GitPullRequest class="h-4 w-4" />
        New PR
      </GitButton>
    </div>
    <div class="row-2 input h-9 min-h-0 grow overflow-x-hidden px-3">
      <Icon icon={Magnifer} class="h-4 w-4" />
      <!-- svelte-ignore a11y_autofocus -->
      <input
        autofocus={!isMobile}
        class="h-full min-w-0 flex-1 text-sm"
        bind:value={searchTerm}
        type="text"
        placeholder="Search PRs..." />
      {#if searchTerm}
        <button
          type="button"
          class="btn btn-circle btn-ghost btn-xs h-6 min-h-6 w-6 shrink-0"
          aria-label="Clear search"
          title="Clear search"
          onclick={() => (searchTerm = "")}>
          <X class="h-3.5 w-3.5" />
        </button>
      {/if}
      <GitButton
        variant="ghost"
        size="sm"
        class="h-7 min-h-0 shrink-0 gap-1 px-2 text-xs"
        aria-expanded={showFilters}
        onclick={() => (showFilters = !showFilters)}>
        <SlidersHorizontal class="h-3.5 w-3.5" />
        Filters
      </GitButton>
    </div>
  </div>

  {#if showFilters}
    <FilterPanel
      mode="prs"
      {storageKey}
      statusValue={statusFilter}
      statusBadgeCounts={unreadStatusCounts}
      authors={Array.from(uniqueAuthors)}
      {authorFilter}
      on:authorChange={event => (authorFilter = event.detail)}
      allLabels={allNormalizedLabels}
      labelSearchEnabled={true}
      on:statusChange={event => (statusFilter = event.detail)}
      on:sortChange={event => (sortBy = event.detail)}
      on:labelsChange={event => (selectedLabels = event.detail)}
      on:matchAllChange={event => (matchAllLabels = event.detail)}
      showReset={true} />
  {/if}

  {#if prListPresentation.content === "loading"}
    <div
      class="flex flex-col items-center justify-center gap-3 py-12 text-center"
      role="status"
      aria-live="polite">
      <Spinner loading>Loading recent pull request history…</Spinner>
    </div>
  {:else if prListPresentation.content !== "rows"}
    <div class="flex flex-col items-center justify-center py-12 text-muted-foreground">
      <SearchX class="mb-2 h-8 w-8" />
      <p class="text-center">
        {prListPresentation.content === "filtered-empty"
          ? "No loaded pull requests match the current search and filters."
          : prListPresentation.content === "hidden-empty"
            ? "No visible pull requests in the loaded history."
            : prListPresentation.content === "recent-empty"
              ? "No pull requests were found in the recent history page. Older history may still contain pull requests."
              : prListPresentation.content === "incomplete"
                ? "No pull requests loaded."
                : "No pull requests yet."}
      </p>
      {#if suggestedUnreadStatus}
        <p class="mt-2 max-w-md text-center text-sm text-muted-foreground">
          {unreadStatusCounts[suggestedUnreadStatus]}
          new {unreadStatusCounts[suggestedUnreadStatus] === 1 ? "item is" : "items are"}
          in {PR_STATUS_LABELS[suggestedUnreadStatus]}.
        </p>
        <GitButton
          variant="outline"
          size="sm"
          class="mt-3 gap-2"
          onclick={() => (statusFilter = suggestedUnreadStatus)}>
          Show {PR_STATUS_LABELS[suggestedUnreadStatus]}
        </GitButton>
      {/if}
      {#if prListPresentation.canLoadOlder}
        <GitButton
          variant="outline"
          size="sm"
          class="mt-3"
          onclick={() => repoRootHistory.loadOlderRoots()}>
          Load older history
        </GitButton>
      {/if}
    </div>
  {:else}
    <div class="overflow-hidden rounded-md border border-border bg-card">
      {#each visiblePrs as pr, index (pr.id)}
        <div
          class={`w-full cursor-pointer border-b border-l-2 border-border outline-none transition-colors last:border-b-0 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${getLatestPrActivityAt(pr) > lastPrsSeen ? "border-l-primary" : "border-l-transparent"}`}
          data-index={prPageStart + index}
          data-pr-id={pr.id}
          onclick={event => handlePrClick(event, pr, prPageStart + index)}
          role="link"
          tabindex="0"
          onkeydown={event => handlePrKeydown(event, pr, prPageStart + index)}>
          <PullRequestListRow
            event={pr.event}
            title={pr.title}
            status={currentPrStateFor(pr.id)}
            commentCount={pr.comments.length}
            reviewerCount={$roleAssignments?.get(pr.id)?.reviewers?.size || 0}
            labels={labelsByPr.get(pr.id) || []}
            branchName={pr.branchName}
            relays={repoRelays}
            profileRelays={repoCommunityProfileRelays} />
        </div>
      {/each}
    </div>

    {#if canShowPreviousPrPage || canShowNextPrPage || pageFillInProgress}
      <div class="mt-3 flex items-center justify-center gap-3 pb-2">
        <GitButton
          variant="outline"
          size="sm"
          class="h-8 min-h-0"
          disabled={!canShowPreviousPrPage || pageFillInProgress}
          onclick={showPreviousPrPage}>
          Previous
        </GitButton>
        <p class="min-w-20 text-center text-xs text-muted-foreground">
          {pageFillInProgress ? "Loading page..." : `Page ${currentPrPage}`}
        </p>
        <GitButton
          variant="outline"
          size="sm"
          class="h-8 min-h-0"
          disabled={!canShowNextPrPage || pageFillInProgress}
          onclick={showNextPrPage}>
          Next
        </GitButton>
      </div>
    {/if}
  {/if}
</div>

{#if showScrollButton}
  <div in:fade class="chat__scroll-down">
    <Button class="btn btn-circle btn-neutral" onclick={scrollToTop}>
      <Icon icon={AltArrowUp} />
    </Button>
  </div>
{/if}
