<script lang="ts">
  import {request} from "@welshman/net"
  import {pubkey, publishThunk, repository, retryThunk, waitForAnyRelayAck} from "@welshman/app"
  import {deriveEventsAsc, deriveEventsById} from "@welshman/store"
  import {DELETE, makeEvent, type Filter, type TrustedEvent} from "@welshman/util"
  import {preventDefault} from "@lib/html"
  import Button from "@lib/components/Button.svelte"
  import Confirm from "@lib/components/Confirm.svelte"
  import DateTimeDisplay from "@lib/components/DateTimeDisplay.svelte"
  import Field from "@lib/components/Field.svelte"
  import Link from "@lib/components/Link.svelte"
  import Spinner from "@lib/components/Spinner.svelte"
  import ProfileCircle from "@app/components/ProfileCircle.svelte"
  import ProfileName from "@app/components/ProfileName.svelte"
  import {FORM_RESPONSE_KIND, type CommunityDefinition} from "@app/core/community"
  import {
    COMMUNITY_FORM_REVIEW_KIND,
    type CommunityFormField,
    type CommunityFormResponse,
    type CommunitySubmissionState,
    getAdmissionResponseDisplayValue,
    getAdmissionSubmissionState,
    makeAdmissionResponse,
    makeAdmissionResponseDelete,
  } from "@app/core/community-forms"
  import {rememberCommunityOutcomeContexts} from "@app/core/community-outcome-context"
  import {
    getGrantCapableSectionModeratorPubkeys,
    userHasSectionProfileListAccess,
  } from "@app/core/community-permissions"
  import {getCommunityScopedPublishRelays} from "@app/core/community-relays"
  import {isCommunityAdmin, isCommunityPersonBanned} from "@app/core/community-reports"
  import {
    activeCommunityAdmissionForms,
    activeCommunityDescriptor,
    activeCommunityProfileListEvents,
    activeCommunityReportState,
    activeExactCommunityRelays,
    loadCommunityEventsWithStatus,
  } from "@app/core/community-state"
  import {pushModal} from "@app/util/modal"
  import {makeExactCommunityPath} from "@app/util/routes"
  import {pushToast} from "@app/util/toast"

  type Props = {
    definition: CommunityDefinition
    sectionName: string
    inviterPubkey?: string
    profileRelays?: string[]
  }

  const {definition, sectionName, inviterPubkey = "", profileRelays = []}: Props = $props()

  const section = $derived(definition.sections.find(item => item.name === sectionName))
  const authorityReadiness = $derived(
    $activeCommunityDescriptor?.community.address === definition.pointer.address
      ? $activeCommunityDescriptor.authorityReadiness.state
      : "loading",
  )
  const formReadiness = $derived(
    $activeCommunityDescriptor?.community.address === definition.pointer.address
      ? $activeCommunityDescriptor.admissionFormReadiness.state
      : "loading",
  )
  const publishRelays = $derived(getCommunityScopedPublishRelays(definition))
  const readRelays = $derived(
    $activeExactCommunityRelays.length > 0 ? $activeExactCommunityRelays : publishRelays,
  )
  const form = $derived(section ? $activeCommunityAdmissionForms[section.name] : undefined)

  const currentUserBanned = $derived(
    Boolean($pubkey && isCommunityPersonBanned($activeCommunityReportState, $pubkey)),
  )
  const currentUserOwner = $derived(Boolean($pubkey && isCommunityAdmin(definition, $pubkey)))
  const currentUserGranted = $derived(
    Boolean(
      $pubkey &&
      section &&
      (currentUserOwner ||
        userHasSectionProfileListAccess({
          definition,
          section,
          profileListEvents: $activeCommunityProfileListEvents,
          userPubkey: $pubkey,
          reportState: $activeCommunityReportState,
        })),
    ),
  )

  const responseFilters = $derived<Filter[]>(
    $pubkey && form
      ? [{kinds: [FORM_RESPONSE_KIND], authors: [$pubkey], "#a": [form.address]}]
      : [],
  )
  const responseEvents = $derived(
    deriveEventsAsc(deriveEventsById({repository, filters: responseFilters})),
  )
  const responseIds = $derived($responseEvents.map(event => event.id))
  const deleteFilters = $derived<Filter[]>(
    $pubkey && responseIds.length ? [{kinds: [DELETE], authors: [$pubkey], "#e": responseIds}] : [],
  )
  const reviewFilters = $derived<Filter[]>(
    responseIds.length ? [{kinds: [COMMUNITY_FORM_REVIEW_KIND], "#e": responseIds}] : [],
  )
  const deleteEvents = $derived(
    deriveEventsAsc(deriveEventsById({repository, filters: deleteFilters})),
  )
  const reviewEvents = $derived(
    deriveEventsAsc(deriveEventsById({repository, filters: reviewFilters})),
  )

  let evidenceCheckedKey = $state("")
  const evidenceKey = $derived(
    $pubkey && form ? `${definition.event.id}:${form.address}:${$pubkey}` : "",
  )

  $effect(() => {
    const key = evidenceKey
    const relays = readRelays
    if (!key || !relays.length || !$pubkey || !form) {
      evidenceCheckedKey = key
      return
    }

    const controller = new AbortController()
    const filters: Filter[] = [
      {kinds: [FORM_RESPONSE_KIND], authors: [$pubkey], "#a": [form.address], limit: 100},
      {kinds: [COMMUNITY_FORM_REVIEW_KIND], "#p": [$pubkey], "#h": [definition.communityId], limit: 200},
      {kinds: [DELETE], authors: [$pubkey], limit: 200},
    ]

    void loadCommunityEventsWithStatus(relays, filters, {signal: controller.signal})
      .then(() => {
        if (!controller.signal.aborted) evidenceCheckedKey = key
      })
      .catch(() => {
        if (!controller.signal.aborted) evidenceCheckedKey = key
      })

    return () => controller.abort()
  })

  $effect(() => {
    const filters = [...deleteFilters, ...reviewFilters]
    if (!readRelays.length || !filters.length) return

    const controller = new AbortController()
    void request({
      relays: readRelays,
      autoClose: true,
      filters,
      signal: controller.signal,
    }).catch(() => undefined)

    return () => controller.abort()
  })

  const moderatorPubkeys = $derived(
    section
      ? getGrantCapableSectionModeratorPubkeys({
          definition,
          sectionName: section.name,
          profileListEvents: $activeCommunityProfileListEvents,
          reportState: $activeCommunityReportState,
        })
      : [],
  )

  const submissionState = $derived<CommunitySubmissionState>(
    form && $pubkey
      ? getAdmissionSubmissionState({
          community: form.community,
          responseEvents: $responseEvents,
          deleteEvents: $deleteEvents,
          reviewEvents: $reviewEvents,
          formAddress: form.address,
          applicantPubkey: $pubkey,
          moderatorPubkeys,
          profileListGranted: currentUserGranted,
        })
      : {status: currentUserGranted ? "granted" : "none"},
  )

  let answers = $state<Record<string, string>>({})
  let otherAnswers = $state<Record<string, Record<string, string>>>({})
  let shareInviter = $state(true)
  let submitting = $state(false)
  let deleting = $state(false)

  type GovernanceThunk = ReturnType<typeof publishThunk>
  const failedThunks = new Map<string, GovernanceThunk>()

  const isMultipleChoiceField = (field: CommunityFormField) =>
    field.settings.renderElement === "multipleChoice"
  const isRequiredField = (field: CommunityFormField) => field.settings.required !== false

  const getAnswer = (field: CommunityFormField, response?: CommunityFormResponse) =>
    answers[field.id] ?? response?.values[field.id] ?? ""

  const setAnswer = (fieldId: string, value: string) => {
    answers = {...answers, [fieldId]: value}
  }

  const getChoiceValues = (field: CommunityFormField, response?: CommunityFormResponse) =>
    getAnswer(field, response)
      .split(";")
      .map(item => item.trim())
      .filter(Boolean)

  const setChoiceAnswer = (field: CommunityFormField, optionId: string, checked: boolean) => {
    if (!isMultipleChoiceField(field)) {
      setAnswer(field.id, optionId)
      return
    }

    const selected = new Set(getChoiceValues(field))
    if (checked) selected.add(optionId)
    else selected.delete(optionId)

    setAnswer(
      field.id,
      field.options
        .filter(option => selected.has(option.id))
        .map(option => option.id)
        .join(";"),
    )
  }

  const getOtherAnswer = (fieldId: string, optionId: string, response?: CommunityFormResponse) => {
    const draft = otherAnswers[fieldId]?.[optionId]
    if (draft !== undefined) return draft
    const rawOther = response?.responses.find(item => item.fieldId === fieldId)?.metadata.other
    if (!rawOther || typeof rawOther !== "object" || Array.isArray(rawOther)) return ""
    const value = (rawOther as Record<string, unknown>)[optionId]
    return typeof value === "string" ? value : ""
  }

  const setOtherAnswer = (fieldId: string, optionId: string, value: string) => {
    otherAnswers = {
      ...otherAnswers,
      [fieldId]: {
        ...(otherAnswers[fieldId] || {}),
        [optionId]: value,
      },
    }
  }

  const publishGovernanceEvent = async (
    operation: string,
    relays: string[],
    template: {kind: number; content: string; tags: string[][]},
  ) => {
    const intent = JSON.stringify({operation, relays, template})
    const failed = failedThunks.get(intent)
    const thunk = failed
      ? (retryThunk(failed) as GovernanceThunk)
      : publishThunk({
          relays,
          event: makeEvent(template.kind, template),
          optimistic: false,
        })

    try {
      await waitForAnyRelayAck(thunk, thunk.options.relays)
    } catch (error) {
      failedThunks.set(intent, thunk)
      throw error
    }

    failedThunks.delete(intent)
    repository.publish(thunk.event as TrustedEvent)
  }

  const submitApplication = async () => {
    if (submitting || !$pubkey || !section || !form) return

    if (authorityReadiness !== "ready" || formReadiness !== "ready") {
      pushToast({theme: "error", message: "Community membership details are still loading."})
      return
    }

    if (currentUserBanned) {
      pushToast({theme: "error", message: "You are banned from requesting community access."})
      return
    }

    if (publishRelays.length === 0) {
      pushToast({theme: "error", message: "Community definition must declare at least one relay."})
      return
    }

    const values: Record<string, string> = {}
    const metadata: Record<string, Record<string, unknown>> = {}

    for (const fieldId of form.fieldOrder) {
      const field = form.fields[fieldId]
      if (!field || field.type === "label") continue

      const value = answers[fieldId] || ""
      values[fieldId] = value

      if (field.type !== "option") {
        if (isRequiredField(field) && !value.trim()) {
          pushToast({theme: "error", message: `Answer "${field.label}" before submitting.`})
          return
        }
        continue
      }

      const selectedValues = value
        .split(";")
        .map(item => item.trim())
        .filter(Boolean)
      const selected = new Set(selectedValues)

      if (isRequiredField(field) && selectedValues.length === 0) {
        pushToast({theme: "error", message: `Answer "${field.label}" before submitting.`})
        return
      }

      const other: Record<string, string> = {}
      for (const option of field.options) {
        if (option.settings.isOther !== true || !selected.has(option.id)) continue

        const explanation = otherAnswers[fieldId]?.[option.id]?.trim()
        if (!explanation) {
          pushToast({theme: "error", message: `Explain "${option.label}" for ${field.label}.`})
          return
        }
        other[option.id] = explanation
      }

      if (Object.keys(other).length) metadata[fieldId] = {other}
    }

    const template = makeAdmissionResponse({
      community: definition.pointer,
      formAddress: form.address,
      values,
      metadata,
      inviterPubkey: shareInviter && inviterPubkey ? inviterPubkey : undefined,
    })

    submitting = true
    try {
      await rememberCommunityOutcomeContexts($pubkey, [
        {address: form.community.address, relays: publishRelays},
      ])
      await publishGovernanceEvent(
        `invite-admission-submit:${definition.ownerPubkey}:${form.address}`,
        publishRelays,
        template,
      )
      pushToast({theme: "success", message: `Application submitted for ${section.name}.`})
    } catch (error) {
      pushToast({
        theme: "error",
        message: `Application submission failed: ${error instanceof Error ? error.message : String(error)}`,
      })
    } finally {
      submitting = false
    }
  }

  const deleteSubmission = (response: CommunityFormResponse) => {
    if (!section) return

    pushModal(Confirm, {
      title: "Delete submission",
      message: `Delete your ${section.name} membership submission so you can submit a revised application?`,
      confirmLabel: "Delete submission",
      confirm: async () => {
        if (!publishRelays.length) return
        deleting = true
        try {
          const template = makeAdmissionResponseDelete({
            community: definition.pointer,
            responseId: response.event.id,
          })
          await publishGovernanceEvent(
            `invite-admission-delete:${response.event.id}`,
            publishRelays,
            template,
          )
          pushToast({message: `Deleted your ${section.name} submission.`})
          history.back()
        } catch (error) {
          pushToast({
            theme: "error",
            message: `Could not delete submission: ${error instanceof Error ? error.message : String(error)}`,
          })
        } finally {
          deleting = false
        }
      },
    })
  }

  const communityHomePath = $derived(makeExactCommunityPath(definition.pointer))
  const communityAccessPath = $derived(
    `${makeExactCommunityPath(definition.pointer, "access")}?section=${encodeURIComponent(sectionName)}`,
  )
  const evidenceLoading = $derived(Boolean(evidenceKey && evidenceCheckedKey !== evidenceKey))
</script>

<section class="card2 bg-alt flex flex-col gap-4 p-4 shadow-md sm:p-6" data-testid="invite-join">
  {#if !section}
    <p class="text-sm opacity-75">Select a section above to continue.</p>
  {:else if authorityReadiness === "loading" || formReadiness === "loading" || evidenceLoading}
    <div class="flex items-center justify-center py-8">
      <Spinner loading>Checking membership and application form for {section.name}...</Spinner>
    </div>
  {:else if authorityReadiness === "unavailable" || formReadiness === "unavailable"}
    <div class="flex flex-col gap-2 text-sm">
      <p class="font-semibold text-warning">Membership details are currently unavailable.</p>
      <p class="opacity-75">
        Could not load section membership or forms from community relays right now.
      </p>
      <div class="pt-1">
        <Link href={communityAccessPath} class="btn btn-neutral btn-sm">Open Membership page</Link>
      </div>
    </div>
  {:else if currentUserBanned}
    <div class="rounded-box border border-error/40 bg-error/10 p-4 text-sm text-error">
      <strong>Community access is blocked</strong>
      <p class="mt-1 opacity-85">
        This account is currently banned from joining or publishing in this community.
      </p>
    </div>
  {:else if currentUserGranted || submissionState.status === "granted"}
    <div
      class="flex flex-col gap-3 rounded-box border border-success/40 bg-success/10 p-4"
      data-testid="invite-status-approved">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-lg font-semibold text-success">Approved</h2>
        <span class="badge badge-success">{section.name}</span>
      </div>
      <p class="text-sm opacity-90">
        {#if currentUserGranted}
          You have access to <strong>{section.name}</strong> in {definition.metadata.name}.
        {:else}
          A moderator approved your application for <strong>{section.name}</strong>. Community
          access is syncing.
        {/if}
      </p>
      <div class="flex flex-wrap gap-2 pt-1">
        <Link href={communityHomePath} class="btn btn-primary btn-sm">Open community</Link>
        <Link href={communityAccessPath} class="btn btn-ghost btn-sm">View membership</Link>
      </div>
    </div>
  {:else if submissionState.status === "pending" && submissionState.response}
    <div
      class="flex flex-col gap-3 rounded-box border border-warning/40 bg-warning/10 p-4"
      data-testid="invite-status-pending">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-lg font-semibold text-warning">Waiting for a moderator</h2>
        <span class="badge badge-warning">Pending</span>
      </div>
      <p class="text-sm opacity-90">
        Your application for <strong>{section.name}</strong> was submitted on
        <DateTimeDisplay
          value={submissionState.response.event.created_at * 1000}
          options={{showTimeZone: true}} />. A section moderator or the community owner will review
        it.
      </p>
      {#if form && submissionState.response.responses.length > 0}
        <div class="flex flex-col gap-2 rounded-box bg-base-100/70 p-3 text-sm">
          {#each submissionState.response.responses as item (item.fieldId)}
            <div>
              <strong class="text-xs opacity-70">
                {form.fields[item.fieldId]?.label || item.fieldId}
              </strong>
              <p class="whitespace-pre-wrap">
                {getAdmissionResponseDisplayValue(
                  form.fields[item.fieldId],
                  item.value,
                  item.metadata,
                )}
              </p>
            </div>
          {/each}
        </div>
      {/if}
      <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Link href={communityHomePath} class="btn btn-neutral btn-sm">Browse community</Link>
        <Button
          class="btn btn-ghost btn-sm text-error"
          disabled={deleting}
          onclick={() => deleteSubmission(submissionState.response!)}>
          Delete submission
        </Button>
      </div>
    </div>
  {:else if submissionState.status === "rejected" && submissionState.response}
    <div
      class="flex flex-col gap-3 rounded-box border border-error/40 bg-error/10 p-4"
      data-testid="invite-status-rejected">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="text-lg font-semibold text-error">Rejected</h2>
        <span class="badge badge-error">{section.name}</span>
      </div>
      <p class="text-sm opacity-90">
        Your application for <strong>{section.name}</strong> was not approved. Delete it if you want
        to submit a revised application.
      </p>
      <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Link href={communityAccessPath} class="btn btn-ghost btn-sm">View membership</Link>
        <Button
          class="btn btn-error btn-sm"
          disabled={deleting}
          onclick={() => deleteSubmission(submissionState.response!)}>
          Delete &amp; revise
        </Button>
      </div>
    </div>
  {:else if form}
    <form class="flex flex-col gap-4" onsubmit={preventDefault(submitApplication)}>
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-xl font-semibold">{form.name}</h2>
          <span class="badge badge-primary badge-sm">{section.name}</span>
        </div>
        {#if form.description}
          <p class="mt-1 whitespace-pre-wrap text-sm opacity-75">{form.description}</p>
        {/if}
      </div>

      {#each form.fieldOrder as fieldId (fieldId)}
        {@const field = form.fields[fieldId]}
        {#if field?.type === "label"}
          <p class="rounded-box bg-base-200 p-3 text-sm">{field.label}</p>
        {:else if field?.type === "option"}
          {@const selectedValues = getChoiceValues(field, submissionState.response)}
          <Field>
            {#snippet label()}
              <p>
                {field.label}
                {#if isRequiredField(field)}<span class="text-error">*</span>{/if}
              </p>
            {/snippet}
            {#snippet input()}
              <fieldset class="flex flex-col gap-2" disabled={submitting}>
                {#each field.options as option (option.id)}
                  {@const isSelected = selectedValues.includes(option.id)}
                  <div class="flex flex-col gap-2">
                    <label class="flex items-center gap-2 text-sm">
                      <input
                        type={isMultipleChoiceField(field) ? "checkbox" : "radio"}
                        name={`invite-${section.name}-${field.id}`}
                        class={isMultipleChoiceField(field)
                          ? "checkbox checkbox-sm"
                          : "radio radio-sm"}
                        required={!isMultipleChoiceField(field) && isRequiredField(field)}
                        checked={isSelected}
                        onchange={event =>
                          setChoiceAnswer(field, option.id, event.currentTarget.checked)} />
                      <span>{option.label}</span>
                    </label>
                    {#if option.settings.isOther === true && isSelected}
                      <input
                        class="input input-sm input-bordered ml-7 w-[calc(100%-1.75rem)]"
                        placeholder="Please explain"
                        required
                        value={getOtherAnswer(field.id, option.id, submissionState.response)}
                        oninput={event =>
                          setOtherAnswer(field.id, option.id, event.currentTarget.value)} />
                    {/if}
                  </div>
                {/each}
              </fieldset>
            {/snippet}
          </Field>
        {:else if field}
          <Field>
            {#snippet label()}
              <p>
                {field.label}
                {#if isRequiredField(field)}<span class="text-error">*</span>{/if}
              </p>
            {/snippet}
            {#snippet input()}
              {#if field.settings.renderElement === "shortAnswer"}
                <input
                  type="text"
                  class="input input-bordered w-full"
                  disabled={submitting}
                  required={isRequiredField(field)}
                  value={getAnswer(field, submissionState.response)}
                  oninput={event => setAnswer(field.id, event.currentTarget.value)} />
              {:else}
                <textarea
                  class="textarea textarea-bordered min-h-24 w-full"
                  disabled={submitting}
                  required={isRequiredField(field)}
                  value={getAnswer(field, submissionState.response)}
                  oninput={event => setAnswer(field.id, event.currentTarget.value)}></textarea>
              {/if}
            {/snippet}
          </Field>
        {/if}
      {/each}

      {#if inviterPubkey}
        <label
          class="flex cursor-pointer items-start gap-3 rounded-box border border-base-content/15 bg-base-200/50 p-3 text-sm">
          <input
            type="checkbox"
            class="checkbox checkbox-primary checkbox-sm mt-0.5"
            data-testid="invite-share-inviter-checkbox"
            disabled={submitting}
            bind:checked={shareInviter} />
          <span class="min-w-0 flex-1">
            <span class="flex flex-wrap items-center gap-1.5 font-semibold">
              <span>Share who invited me</span>
              <span class="inline-flex items-center gap-1 font-normal opacity-80">
                (<ProfileCircle pubkey={inviterPubkey} relays={profileRelays} size={4} />
                <ProfileName pubkey={inviterPubkey} url={profileRelays[0]} />)
              </span>
            </span>
            <span class="mt-0.5 block text-xs opacity-70">
              Attaches the inviter to your public application so moderators can see who referred
              you. Uncheck to apply without disclosing the inviter.
            </span>
          </span>
        </label>
      {/if}

      <p class="text-xs opacity-70">
        Your answers will be published publicly on community relays with your Nostr public key. Do
        not include private keys or passwords.
      </p>

      <div class="flex justify-end">
        <Button
          type="submit"
          class="btn btn-primary"
          data-testid="invite-submit-application-btn"
          disabled={submitting}>
          <Spinner loading={submitting}>Submit application</Spinner>
        </Button>
      </div>
    </form>
  {:else}
    <div class="flex flex-col gap-2 text-sm">
      <h2 class="text-lg font-semibold">No application form for {section.name}</h2>
      <p class="opacity-75">
        Moderators have not published an application form for <strong>{section.name}</strong> yet.
        A section moderator can still add you directly, or you can view other sections on the
        Membership page.
      </p>
      <div class="pt-1">
        <Link href={communityAccessPath} class="btn btn-neutral btn-sm">Open Membership page</Link>
      </div>
    </div>
  {/if}
</section>
