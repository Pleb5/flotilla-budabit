import {sha256} from "@noble/hashes/sha2.js"
import {bytesToHex} from "@noble/hashes/utils.js"
import {afterEach, describe, expect, it, vi} from "vitest"
import {
  clearVerifiedBlossomWidgetCache,
  extractBlossomHtmlHash,
  loadVerifiedBlossomWidgetHtml,
} from "./blossom-widget-loader"

const hashFor = (text: string) => bytesToHex(sha256(new TextEncoder().encode(text)))

describe("blossom-widget-loader", () => {
  afterEach(() => {
    clearVerifiedBlossomWidgetCache()
  })

  it("extracts content-addressed Blossom HTML hashes and ignores ordinary web URLs", () => {
    const hash = "a".repeat(64)
    expect(extractBlossomHtmlHash(`https://blossom.primal.net/${hash}.html`)).toBe(hash)
    expect(extractBlossomHtmlHash(`https://blossom.budabit.club/${hash}`)).toBe(hash)
    expect(extractBlossomHtmlHash(`https://blossom.budabit.club/widgets/${hash}.html?v=2`)).toBe(
      hash,
    )
    expect(extractBlossomHtmlHash(`http://localhost:3000/${hash}.html`)).toBe(hash)
    expect(extractBlossomHtmlHash("https://example.com/widget/index.html")).toBeNull()
    expect(extractBlossomHtmlHash(`https://blossom.primal.net/${hash}.png`)).toBeNull()
    expect(extractBlossomHtmlHash(`http://blossom.primal.net/${hash}.html`)).toBeNull()
  })

  it("fetches and SHA-256 verifies HTML even when served as attachment + strict CSP", async () => {
    const html = "<!doctype html><html><body><div>Hello Widget</div></body></html>"
    const hash = hashFor(html)
    const fetchImpl = vi.fn(
      async () =>
        new Response(html, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-disposition": `attachment; filename="${hash}.html"`,
            "content-security-policy": "sandbox; default-src 'none'",
          },
        }),
    )

    const first = await loadVerifiedBlossomWidgetHtml(
      `https://blossom.primal.net/${hash}.html`,
      {fetchImpl: fetchImpl as any},
    )
    expect(first).toEqual({
      hash,
      html,
      url: `https://blossom.primal.net/${hash}.html`,
      fromCache: false,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    // Second load for the same immutable hash uses verified cache.
    const second = await loadVerifiedBlossomWidgetHtml(
      `https://blossom.budabit.club/${hash}.html`,
      {fetchImpl: fetchImpl as any},
    )
    expect(second.fromCache).toBe(true)
    expect(second.html).toBe(html)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("rejects tampered bytes whose SHA-256 does not match the Blossom URL hash", async () => {
    const expectedHtml = "<!doctype html><html><body>legit</body></html>"
    const hash = hashFor(expectedHtml)
    const fetchImpl = vi.fn(
      async () =>
        new Response("<!doctype html><html><body>tampered</body></html>", {
          status: 200,
          headers: {"content-type": "text/html"},
        }),
    )

    await expect(
      loadVerifiedBlossomWidgetHtml(`https://blossom.example/${hash}.html`, {
        fetchImpl: fetchImpl as any,
      }),
    ).rejects.toMatchObject({code: "BLOSSOM_HASH_MISMATCH"})
  })

  it("rejects blobs exceeding the maximum byte cap", async () => {
    const html = "<!doctype html><html><body>" + "x".repeat(512) + "</body></html>"
    const hash = hashFor(html)
    const fetchImpl = vi.fn(
      async () =>
        new Response(html, {
          status: 200,
          headers: {"content-type": "text/html"},
        }),
    )

    await expect(
      loadVerifiedBlossomWidgetHtml(`https://blossom.example/${hash}.html`, {
        fetchImpl: fetchImpl as any,
        maxBytes: 100,
      }),
    ).rejects.toMatchObject({code: "BLOSSOM_WIDGET_TOO_LARGE"})
  })

  it("rejects non-HTML MIME types and non-HTML payloads", async () => {
    const pngBytes = "not-an-html-page"
    const hash = hashFor(pngBytes)

    await expect(
      loadVerifiedBlossomWidgetHtml(`https://blossom.example/${hash}.html`, {
        fetchImpl: (async () =>
          new Response(pngBytes, {
            status: 200,
            headers: {"content-type": "image/png"},
          })) as any,
      }),
    ).rejects.toMatchObject({code: "BLOSSOM_UNSUPPORTED_MIME"})

    await expect(
      loadVerifiedBlossomWidgetHtml(`https://blossom.example/${hash}.html`, {
        fetchImpl: (async () =>
          new Response(pngBytes, {
            status: 200,
            headers: {"content-type": "application/octet-stream"},
          })) as any,
      }),
    ).rejects.toMatchObject({code: "BLOSSOM_INVALID_HTML"})
  })
})
