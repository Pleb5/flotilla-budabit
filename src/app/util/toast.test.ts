// @vitest-environment jsdom

import {afterEach, describe, expect, it, vi} from "vitest"
import {get} from "svelte/store"
import * as nip19 from "nostr-tools/nip19"

vi.mock("@lib/html", () => ({
  copyTextToClipboard: vi.fn(),
}))

describe("toast", () => {
  afterEach(async () => {
    vi.clearAllMocks()
    const {toast} = await import("./toast")
    toast.set([])
  })

  describe("pushToast", () => {
    it("adds toast to store", async () => {
      const {pushToast, toast} = await import("./toast")

      const id = pushToast({message: "Test message"})

      expect(id).toBeDefined()
      const list = get(toast)
      expect(list).toHaveLength(1)
      expect(list[0].message).toBe("Test message")
      expect(list[0].id).toBe(id)
    })

    it("limits to MAX_TOASTS", async () => {
      const {pushToast, toast} = await import("./toast")

      for (let i = 0; i < 5; i++) {
        pushToast({message: `Toast ${i}`})
      }

      const list = get(toast)
      expect(list.length).toBeLessThanOrEqual(3)
    })
  })

  describe("popToast", () => {
    it("removes toast by id", async () => {
      const {pushToast, popToast, toast} = await import("./toast")

      const id = pushToast({message: "To remove"})
      expect(get(toast)).toHaveLength(1)

      popToast(id)
      expect(get(toast)).toHaveLength(0)
    })
  })

  describe("clip", () => {
    it("calls copyTextToClipboard and pushes a success toast when copying succeeds", async () => {
      const {copyTextToClipboard} = await import("@lib/html")
      const {clip, toast} = await import("./toast")

      vi.mocked(copyTextToClipboard).mockResolvedValue(true)

      const copied = await clip("copied value")

      expect(copied).toBe(true)
      expect(copyTextToClipboard).toHaveBeenCalledWith("copied value")
      const list = get(toast)
      expect(list.at(-1)?.message).toBe("Copied to clipboard!")
    })

    it("pushes an error toast and returns false when copying fails", async () => {
      const {copyTextToClipboard} = await import("@lib/html")
      const {clip, toast} = await import("./toast")

      vi.mocked(copyTextToClipboard).mockResolvedValue(false)

      const copied = await clip("copied value")

      expect(copied).toBe(false)
      expect(copyTextToClipboard).toHaveBeenCalledWith("copied value")
      expect(get(toast).at(-1)).toMatchObject({
        theme: "error",
        message: "Could not copy to clipboard.",
      })
    })

    it.each([
      nip19.npubEncode("2".repeat(64)),
      nip19.nprofileEncode({pubkey: "2".repeat(64)}),
      nip19.noteEncode("1".repeat(64)),
      nip19.neventEncode({id: "1".repeat(64), kind: 1618, relays: ["wss://repo.example.com"]}),
      nip19.naddrEncode({pubkey: "2".repeat(64), kind: 30617, identifier: "repo"}),
    ])("uses the Nostr copy confirmation for public identity %#", async value => {
      const {copyTextToClipboard} = await import("@lib/html")
      const {clip, toast} = await import("./toast")

      vi.mocked(copyTextToClipboard).mockResolvedValue(true)

      const copied = await clip(value)

      expect(copied).toBe(true)
      expect(copyTextToClipboard).toHaveBeenCalledWith(value)
      expect(get(toast).at(-1)?.message).toBe("Nostr Event Link Copied")
    })

    it("keeps ordinary URL and private key copy messages unchanged", async () => {
      const {copyTextToClipboard} = await import("@lib/html")
      const {clip, toast} = await import("./toast")

      vi.mocked(copyTextToClipboard).mockResolvedValue(true)

      for (const value of ["https://example.com", nip19.nsecEncode(new Uint8Array(32).fill(7))]) {
        expect(await clip(value)).toBe(true)
        expect(get(toast).at(-1)?.message).toBe("Copied to clipboard!")
      }
    })

    it("preserves explicitly requested copy feedback", async () => {
      const {copyTextToClipboard} = await import("@lib/html")
      const {clip, toast} = await import("./toast")

      vi.mocked(copyTextToClipboard).mockResolvedValue(true)

      const copied = await clip("https://example.com", "URL copied")

      expect(copied).toBe(true)
      expect(get(toast).at(-1)?.message).toBe("URL copied")
    })
  })
})
