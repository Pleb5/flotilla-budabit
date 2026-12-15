import {writable} from "svelte/store"

export type ComposerDraft = {
  text?: string
  replyTo?: string
  fields?: Record<string, string>
  updatedAt: number
}

export type ComposerDraftPatch = {
  text?: string
  replyTo?: string
  fields?: Record<string, string | undefined>
}

type DraftBucket = Record<string, ComposerDraft>

type PendingDraftWrite = {
  account: string
  scope: string
  patch: ComposerDraftPatch
  timer: ReturnType<typeof setTimeout>
}

export const COMPOSER_DRAFT_STORAGE_PREFIX = "budabit:drafts:v1:"
export const COMPOSER_DRAFT_DEBOUNCE_MS = 250
export const MAX_COMPOSER_DRAFT_TEXT_LENGTH = 20_000
export const MAX_COMPOSER_DRAFTS_PER_ACCOUNT = 100
export const MAX_COMPOSER_DRAFT_AGE_MS = 14 * 24 * 60 * 60 * 1000

export const composerDraftsVersion = writable(0)

const pendingWrites = new Map<string, PendingDraftWrite>()
let pageHideRegistered = false

const bumpVersion = () => composerDraftsVersion.update(n => n + 1)

const getStorage = (): Storage | undefined => {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") {
    return undefined
  }
  return window.localStorage
}

const normalizeAccount = (account?: string | null) => account?.trim() || ""
const normalizeScope = (scope?: string | null) => scope?.trim() || ""

const storageKeyForAccount = (account: string) => `${COMPOSER_DRAFT_STORAGE_PREFIX}${account}`
const pendingKey = (account: string, scope: string) => `${account}\0${scope}`

const clampText = (value?: string): string | undefined => {
  if (typeof value !== "string") return undefined
  if (!value.trim()) return undefined
  return value.length > MAX_COMPOSER_DRAFT_TEXT_LENGTH
    ? value.slice(0, MAX_COMPOSER_DRAFT_TEXT_LENGTH)
    : value
}

const sanitizeFields = (fields?: Record<string, unknown>): Record<string, string> | undefined => {
  if (!fields || typeof fields !== "object") return undefined
  const next: Record<string, string> = {}
  for (const [key, raw] of Object.entries(fields)) {
    if (typeof raw !== "string") continue
    const clamped = clampText(raw)
    if (clamped !== undefined) next[key] = clamped
  }
  return Object.keys(next).length > 0 ? next : undefined
}

const isDraftEmpty = (draft?: ComposerDraft) =>
  !draft ||
  (!draft.text && !draft.replyTo && (!draft.fields || Object.keys(draft.fields).length === 0))

const sanitizeDraft = (raw: unknown, nowMs: number): ComposerDraft | undefined => {
  if (!raw || typeof raw !== "object") return undefined
  const record = raw as Record<string, unknown>
  const updatedAt =
    typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : nowMs
  if (nowMs - updatedAt > MAX_COMPOSER_DRAFT_AGE_MS) return undefined

  const text = clampText(typeof record.text === "string" ? record.text : undefined)
  const replyTo =
    typeof record.replyTo === "string" && record.replyTo.trim() ? record.replyTo.trim() : undefined
  const fields = sanitizeFields(record.fields as Record<string, unknown> | undefined)

  const draft: ComposerDraft = {
    ...(text !== undefined ? {text} : {}),
    ...(replyTo !== undefined ? {replyTo} : {}),
    ...(fields !== undefined ? {fields} : {}),
    updatedAt,
  }

  return isDraftEmpty(draft) ? undefined : draft
}

const pruneBucket = (bucket: DraftBucket, nowMs: number): DraftBucket => {
  const entries: Array<[string, ComposerDraft]> = []
  for (const [scope, raw] of Object.entries(bucket)) {
    const clean = sanitizeDraft(raw, nowMs)
    if (clean) entries.push([scope, clean])
  }

  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
  const bounded = entries.slice(0, MAX_COMPOSER_DRAFTS_PER_ACCOUNT)
  return Object.fromEntries(bounded)
}

const readBucket = (account: string, nowMs = Date.now()): DraftBucket => {
  const storage = getStorage()
  if (!storage || !account) return {}

  try {
    const raw = storage.getItem(storageKeyForAccount(account))
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object") return {}
    return pruneBucket(parsed as DraftBucket, nowMs)
  } catch {
    return {}
  }
}

const writeBucket = (account: string, bucket: DraftBucket) => {
  const storage = getStorage()
  if (!storage || !account) return

  const key = storageKeyForAccount(account)
  const keys = Object.keys(bucket)
  if (keys.length === 0) {
    try {
      storage.removeItem(key)
    } catch {
      // Ignore storage errors in restricted environments.
    }
    return
  }

  try {
    storage.setItem(key, JSON.stringify(bucket))
  } catch {
    // Quota exceeded: drop oldest half of drafts for this account and retry once.
    const entries = Object.entries(bucket).sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    const trimmed = Object.fromEntries(
      entries.slice(0, Math.max(1, Math.floor(entries.length / 2))),
    )
    try {
      storage.setItem(key, JSON.stringify(trimmed))
    } catch {
      // Best-effort local persistence; never break typing on storage errors.
    }
  }
}

const mergePatch = (
  existing: ComposerDraft | undefined,
  patch: ComposerDraftPatch,
  nowMs: number,
): ComposerDraft | undefined => {
  const nextText = "text" in patch ? clampText(patch.text) : existing?.text
  const nextReplyTo = "replyTo" in patch ? patch.replyTo?.trim() || undefined : existing?.replyTo

  let nextFields = existing?.fields ? {...existing.fields} : undefined
  if ("fields" in patch && patch.fields) {
    nextFields = nextFields || {}
    for (const [key, value] of Object.entries(patch.fields)) {
      const clamped = clampText(value)
      if (clamped === undefined) {
        delete nextFields[key]
      } else {
        nextFields[key] = clamped
      }
    }
    if (Object.keys(nextFields).length === 0) nextFields = undefined
  }

  const merged: ComposerDraft = {
    ...(nextText !== undefined ? {text: nextText} : {}),
    ...(nextReplyTo !== undefined ? {replyTo: nextReplyTo} : {}),
    ...(nextFields !== undefined ? {fields: nextFields} : {}),
    updatedAt: nowMs,
  }

  return isDraftEmpty(merged) ? undefined : merged
}

const mergePendingPatches = (
  base: ComposerDraftPatch,
  incoming: ComposerDraftPatch,
): ComposerDraftPatch => ({
  ...base,
  ...incoming,
  ...(base.fields || incoming.fields
    ? {fields: {...(base.fields || {}), ...(incoming.fields || {})}}
    : {}),
})

const commitPatch = (account: string, scope: string, patch: ComposerDraftPatch) => {
  const nowMs = Date.now()
  const bucket = readBucket(account, nowMs)
  const merged = mergePatch(bucket[scope], patch, nowMs)

  if (merged) {
    bucket[scope] = merged
  } else {
    delete bucket[scope]
  }

  writeBucket(account, pruneBucket(bucket, nowMs))
  bumpVersion()
}

const ensurePageHideFlush = () => {
  if (pageHideRegistered || typeof window === "undefined") return
  pageHideRegistered = true
  window.addEventListener("pagehide", flushAllComposerDrafts)
}

export const readComposerDraft = (
  account?: string | null,
  scope?: string | null,
): ComposerDraft | undefined => {
  const acct = normalizeAccount(account)
  const key = normalizeScope(scope)
  if (!acct || !key) return undefined

  const nowMs = Date.now()
  const stored = readBucket(acct, nowMs)[key]
  const pending = pendingWrites.get(pendingKey(acct, key))
  if (!pending) return stored

  return mergePatch(stored, pending.patch, nowMs)
}

export const saveComposerDraft = (
  account?: string | null,
  scope?: string | null,
  patch?: ComposerDraftPatch,
) => {
  const acct = normalizeAccount(account)
  const key = normalizeScope(scope)
  if (!acct || !key || !patch) return

  const pKey = pendingKey(acct, key)
  const existing = pendingWrites.get(pKey)
  if (existing) {
    clearTimeout(existing.timer)
    pendingWrites.delete(pKey)
    commitPatch(acct, key, mergePendingPatches(existing.patch, patch))
    return
  }

  commitPatch(acct, key, patch)
}

export const scheduleComposerDraftSave = (
  account?: string | null,
  scope?: string | null,
  patch?: ComposerDraftPatch,
  delayMs = COMPOSER_DRAFT_DEBOUNCE_MS,
) => {
  const acct = normalizeAccount(account)
  const key = normalizeScope(scope)
  if (!acct || !key || !patch) return

  ensurePageHideFlush()

  const pKey = pendingKey(acct, key)
  const existing = pendingWrites.get(pKey)
  const mergedPatch = existing ? mergePendingPatches(existing.patch, patch) : patch
  if (existing) clearTimeout(existing.timer)

  const timer = setTimeout(() => {
    const current = pendingWrites.get(pKey)
    if (!current || current.timer !== timer) return
    pendingWrites.delete(pKey)
    commitPatch(current.account, current.scope, current.patch)
  }, delayMs)

  pendingWrites.set(pKey, {account: acct, scope: key, patch: mergedPatch, timer})
}

export const flushComposerDraftSave = (account?: string | null, scope?: string | null) => {
  const acct = normalizeAccount(account)
  const key = normalizeScope(scope)
  if (!acct || !key) return

  const pKey = pendingKey(acct, key)
  const pending = pendingWrites.get(pKey)
  if (!pending) return

  clearTimeout(pending.timer)
  pendingWrites.delete(pKey)
  commitPatch(pending.account, pending.scope, pending.patch)
}

export const flushAllComposerDrafts = () => {
  const entries = Array.from(pendingWrites.values())
  pendingWrites.clear()
  for (const entry of entries) {
    clearTimeout(entry.timer)
    commitPatch(entry.account, entry.scope, entry.patch)
  }
}

export const clearComposerDraft = (account?: string | null, scope?: string | null) => {
  const acct = normalizeAccount(account)
  const key = normalizeScope(scope)
  if (!acct || !key) return

  const pKey = pendingKey(acct, key)
  const pending = pendingWrites.get(pKey)
  if (pending) {
    clearTimeout(pending.timer)
    pendingWrites.delete(pKey)
  }

  const nowMs = Date.now()
  const bucket = readBucket(acct, nowMs)
  if (!(key in bucket)) {
    bumpVersion()
    return
  }

  delete bucket[key]
  writeBucket(acct, bucket)
  bumpVersion()
}

export const clearComposerDraftsForAccount = (account?: string | null) => {
  const acct = normalizeAccount(account)
  if (!acct) return

  for (const [pKey, pending] of pendingWrites.entries()) {
    if (pending.account === acct) {
      clearTimeout(pending.timer)
      pendingWrites.delete(pKey)
    }
  }

  const storage = getStorage()
  if (storage) {
    try {
      storage.removeItem(storageKeyForAccount(acct))
    } catch {
      // Ignore storage errors.
    }
  }
  bumpVersion()
}

export const clearAllComposerDrafts = () => {
  for (const pending of pendingWrites.values()) {
    clearTimeout(pending.timer)
  }
  pendingWrites.clear()

  const storage = getStorage()
  if (storage) {
    try {
      const toRemove: string[] = []
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (key?.startsWith(COMPOSER_DRAFT_STORAGE_PREFIX)) toRemove.push(key)
      }
      for (const key of toRemove) storage.removeItem(key)
    } catch {
      // Ignore storage errors.
    }
  }
  bumpVersion()
}
