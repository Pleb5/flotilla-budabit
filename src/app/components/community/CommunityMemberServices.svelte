<script lang="ts">
  import {untrack} from "svelte"
  import {repository} from "@welshman/app"
  import {deriveEventsAsc, deriveEventsById} from "@welshman/store"
  import type {CommunityDefinition} from "@app/core/community"
  import {
    getCommunityMemberServiceLoadBatches,
    makeCommunityMemberServiceHandlerFilters,
    selectCommunityMemberServices,
  } from "@app/core/community-member-services"
  import {loadCommunityEvents} from "@app/core/community-state"

  type Props = {
    definition?: CommunityDefinition
    class?: string
  }

  const {definition, class: className = ""}: Props = $props()

  const HANDLER_LOAD_TIMEOUT_MS = 4_000

  const handlerFilters = $derived(makeCommunityMemberServiceHandlerFilters(definition))
  const handlerEvents = $derived(
    deriveEventsAsc(deriveEventsById({repository, filters: handlerFilters})),
  )
  const memberServices = $derived(selectCommunityMemberServices(definition, $handlerEvents))
  const loadBatches = $derived(getCommunityMemberServiceLoadBatches(definition))
  const loadKey = $derived(
    definition && loadBatches.length > 0 ? JSON.stringify([definition.event.id, loadBatches]) : "",
  )

  $effect(() => {
    const key = loadKey
    if (!key) return

    const batches = untrack(() => loadBatches)
    if (batches.length === 0) return

    const controller = new AbortController()

    void Promise.allSettled(
      batches.map(batch =>
        loadCommunityEvents(batch.relays, batch.filters, {
          timeout: HANDLER_LOAD_TIMEOUT_MS,
          signal: controller.signal,
        }),
      ),
    )

    return () => controller.abort()
  })
</script>

{#if memberServices.length > 0}
  <div
    class={`w-full rounded-box bg-base-200/70 px-3.5 py-2.5 text-left text-sm ${className}`.trim()}
    aria-label="Members get">
    <p class="font-semibold">Members get:</p>
    <ul class="mt-1 flex flex-col gap-1">
      {#each memberServices as service (service.handlerAddress)}
        <li class="break-words leading-snug">
          <span aria-hidden="true">• </span><span class="font-medium">{service.name}</span
          >{#if service.about}
            — <span class="opacity-80">{service.about}</span>{/if}
        </li>
      {/each}
    </ul>
  </div>
{/if}
