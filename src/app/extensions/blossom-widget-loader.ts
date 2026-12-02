import {sha256} from "@noble/hashes/sha2.js"
import {bytesToHex} from "@noble/hashes/utils.js"
import {isSecureEmbeddableUrl} from "./url-policy"

export const MAX_BLOSSOM_WIDGET_HTML_BYTES = 5 * 1024 * 1024

const BLOSSOM_HTML_PATH_RE = /^\/(?:widgets\/)?([0-9a-f]{64})(?:\.html?)?$/i
const ALLOWED_HTML_MIME_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/octet-stream",
])
const HTML_DOCUMENT_HINT_RE = /<(?:!doctype\s+html|html|head|body|script|div)\b/i

const MAX_CACHE_ENTRIES = 24
const verifiedHtmlCache = new Map<string, string>()

export type BlossomWidgetLoadResult = {
  hash: string
  html: string
  url: string
  fromCache: boolean
}

export const extractBlossomHtmlHash = (urlString: string | null | undefined): string | null => {
  if (!isSecureEmbeddableUrl(urlString)) return null

  try {
    const parsed = new URL(urlString)
    const match = BLOSSOM_HTML_PATH_RE.exec(parsed.pathname)
    return match ? match[1].toLowerCase() : null
  } catch {
    return null
  }
}

export const clearVerifiedBlossomWidgetCache = () => {
  verifiedHtmlCache.clear()
}

const rememberVerifiedHtml = (hash: string, html: string) => {
  if (verifiedHtmlCache.has(hash)) verifiedHtmlCache.delete(hash)
  verifiedHtmlCache.set(hash, html)
  while (verifiedHtmlCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = verifiedHtmlCache.keys().next().value
    if (!oldestKey) break
    verifiedHtmlCache.delete(oldestKey)
  }
}

const computeSha256Hex = async (bytes: Uint8Array): Promise<string> => {
  if (typeof crypto !== "undefined" && crypto.subtle?.digest) {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const digest = await crypto.subtle.digest("SHA-256", copy)
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
  }

  return bytesToHex(sha256(bytes))
}

const readBoundedBytes = async (
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> => {
  const declaredLength = Number(response.headers.get("content-length") || "")
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw Object.assign(new Error(`Blossom widget HTML exceeds ${maxBytes} byte limit`), {
      code: "BLOSSOM_WIDGET_TOO_LARGE",
    })
  }

  if (!response.body?.getReader) {
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength > maxBytes) {
      throw Object.assign(new Error(`Blossom widget HTML exceeds ${maxBytes} byte limit`), {
        code: "BLOSSOM_WIDGET_TOO_LARGE",
      })
    }
    return new Uint8Array(buffer)
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const {done, value} = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw Object.assign(new Error(`Blossom widget HTML exceeds ${maxBytes} byte limit`), {
          code: "BLOSSOM_WIDGET_TOO_LARGE",
        })
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

export const loadVerifiedBlossomWidgetHtml = async (
  urlString: string,
  options: {
    signal?: AbortSignal
    fetchImpl?: typeof fetch
    bypassCache?: boolean
    maxBytes?: number
  } = {},
): Promise<BlossomWidgetLoadResult> => {
  const expectedHash = extractBlossomHtmlHash(urlString)
  if (!expectedHash) {
    throw Object.assign(new Error("URL is not a content-addressed Blossom HTML URL"), {
      code: "INVALID_BLOSSOM_WIDGET_URL",
    })
  }

  if (!options.bypassCache) {
    const cached = verifiedHtmlCache.get(expectedHash)
    if (cached !== undefined) {
      rememberVerifiedHtml(expectedHash, cached)
      return {hash: expectedHash, html: cached, url: urlString, fromCache: true}
    }
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const maxBytes = options.maxBytes ?? MAX_BLOSSOM_WIDGET_HTML_BYTES

  const response = await fetchImpl(urlString, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    cache: options.bypassCache ? "no-store" : "force-cache",
    signal: options.signal,
  })

  if (!response.ok) {
    throw Object.assign(
      new Error(`Blossom widget fetch failed with HTTP ${response.status}`),
      {code: "BLOSSOM_FETCH_FAILED", status: response.status},
    )
  }

  const rawContentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
  if (rawContentType && !ALLOWED_HTML_MIME_TYPES.has(rawContentType)) {
    throw Object.assign(
      new Error(`Unsupported Blossom widget MIME type: ${rawContentType}`),
      {code: "BLOSSOM_UNSUPPORTED_MIME"},
    )
  }

  const bytes = await readBoundedBytes(response, maxBytes)
  const actualHash = await computeSha256Hex(bytes)
  if (actualHash !== expectedHash) {
    throw Object.assign(
      new Error(`Blossom widget SHA-256 mismatch (expected ${expectedHash}, got ${actualHash})`),
      {code: "BLOSSOM_HASH_MISMATCH"},
    )
  }

  const html = new TextDecoder("utf-8", {fatal: false}).decode(bytes)
  if (!html.trim() || !HTML_DOCUMENT_HINT_RE.test(html)) {
    throw Object.assign(new Error("Blossom blob does not contain an HTML document"), {
      code: "BLOSSOM_INVALID_HTML",
    })
  }

  rememberVerifiedHtml(expectedHash, html)
  return {hash: expectedHash, html, url: urlString, fromCache: false}
}
