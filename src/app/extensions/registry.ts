import {writable, get, derived} from "svelte/store"
import type {
  LoadedExtension,
  LoadedWidgetExtension,
  SmartWidgetEvent,
  WidgetButtonType,
  RepoContext,
  WidgetSlotConfig,
  WidgetCommunitySlotType,
} from "./types"
import {getRepoAddress} from "./types"
import {
  assertSecureEmbeddableUrl,
  WIDGET_SRC_SANDBOX,
  WIDGET_SRCDOC_SANDBOX,
} from "./url-policy"
import {extractBlossomHtmlHash, loadVerifiedBlossomWidgetHtml} from "./blossom-widget-loader"
import {getWidgetLineId} from "./widget-identity"
import {getHostCapabilitySnapshot} from "./host-capabilities"
import {isInlineWidgetSlot} from "./widget-visibility"

const getTag = (tags: string[][], name: string) => tags.find(t => t[0] === name)
const getTags = (tags: string[][], name: string) => tags.filter(t => t[0] === name)

const COMMUNITY_SLOT_TYPES = new Set<WidgetCommunitySlotType>([
  "community-home-before-quicklinks",
  "community-home-after-quicklinks",
  "community-home-quicklinks",
  "chat-message-actions",
  "global-menu",
])

const isCommunitySlotType = (value: string | undefined): value is WidgetCommunitySlotType =>
  Boolean(value && COMMUNITY_SLOT_TYPES.has(value as WidgetCommunitySlotType))

/**
 * Add cache-busting parameter to URL to force fresh content.
 * Preserves existing query parameters and hash fragments.
 */
const addCacheBuster = (url: string): string => {
  try {
    const urlObj = new URL(url)
    urlObj.searchParams.set("_t", Date.now().toString())
    return urlObj.toString()
  } catch {
    // If URL parsing fails, append cache buster as fallback
    const separator = url.includes("?") ? "&" : "?"
    return `${url}${separator}_t=${Date.now()}`
  }
}

type HostTheme = "light" | "dark"

/**
 * Read the host theme from the DOM (the root layout mirrors the theme store
 * onto `document.body[data-theme]`). Reading the DOM instead of importing the
 * theme store keeps this module free of browser-only module-scope side effects.
 */
const getHostTheme = (): HostTheme => {
  if (typeof document === "undefined") return "light"
  return document.body?.getAttribute("data-theme") === "dark" ? "dark" : "light"
}

const visibleColor = (value: string) =>
  value && value !== "transparent" && value !== "rgba(0, 0, 0, 0)" ? value : ""

/** Effective host background color, matching the WidgetFrame/extension-page behavior. */
const getHostBackgroundColor = (hostTheme: HostTheme): string => {
  if (typeof document !== "undefined" && typeof getComputedStyle === "function") {
    const bodyBackground = visibleColor(getComputedStyle(document.body).backgroundColor)
    if (bodyBackground) return bodyBackground

    const rootBackground = visibleColor(getComputedStyle(document.documentElement).backgroundColor)
    if (rootBackground) return rootBackground
  }

  return hostTheme === "dark" ? "rgb(21, 28, 35)" : "rgb(255, 255, 255)"
}

const uniqueSecureAppUrls = (urls: Array<string | undefined>) => {
  const seen = new Set<string>()
  const secureUrls: string[] = []

  for (const url of urls) {
    if (!url || seen.has(url)) continue
    assertSecureEmbeddableUrl(url, "Smart widget app URL")
    seen.add(url)
    secureUrls.push(url)
  }

  return secureUrls
}

export const parseSmartWidget = (event: any): SmartWidgetEvent => {
  if (!event || event.kind !== 30033 || !Array.isArray(event.tags)) {
    throw new Error("Invalid smart widget event: wrong kind or missing tags")
  }
  const tags: string[][] = event.tags
  const identifier = getTag(tags, "d")?.[1] || event.id
  const widgetTypeRaw = (getTag(tags, "l")?.[1] || "basic") as SmartWidgetEvent["widgetType"]
  const widgetType: SmartWidgetEvent["widgetType"] =
    widgetTypeRaw === "action" || widgetTypeRaw === "tool" ? widgetTypeRaw : "basic"

  const imageUrl = getTag(tags, "image")?.[1]
  // YakiHonne spec: image is only required for action/tool widgets, not basic
  if (!imageUrl && widgetType !== "basic") {
    throw new Error("Action/Tool widget missing required image tag")
  }

  const iconUrl = getTag(tags, "icon")?.[1]
  const inputLabel = getTag(tags, "input")?.[1]

  const permissions =
    getTags(tags, "permission")
      .map(t => t[1])
      .filter(Boolean) ||
    getTags(tags, "perm")
      .map(t => t[1])
      .filter(Boolean)

  const buttons = getTags(tags, "button").reduce<SmartWidgetEvent["buttons"]>((acc, t, idx) => {
    const [, label, typeRaw, url] = t
    if (!label || !typeRaw || !url) return acc
    const type = typeRaw as WidgetButtonType
    acc.push({index: idx + 1, label, type, url})
    return acc
  }, [])

  const appUrl = buttons.find(b => b.type === "app")?.url
  const appUrls = uniqueSecureAppUrls([
    appUrl,
    ...getTags(tags, "app-url")
      .map(t => t[1])
      .filter(Boolean),
  ])
  if (widgetType !== "basic" && !appUrl) {
    throw new Error("Action/Tool widget missing app URL")
  }

  const originHint = getTag(tags, "client")?.[2]
  const version = getTag(tags, "version")?.[1]
  const changelog = getTag(tags, "changelog")?.[1]

  // Parse only supported Smart Widget slots. Unsupported legacy colon IDs are ignored.
  const slotTag = getTag(tags, "slot")
  let slot: WidgetSlotConfig | undefined

  if (slotTag?.[1] === "repo-tab" && slotTag[2] && slotTag[3]) {
    slot = {type: "repo-tab", label: slotTag[2], path: slotTag[3]}
  } else if (isCommunitySlotType(slotTag?.[1])) {
    slot = {type: slotTag[1], label: slotTag[2] || event.content || identifier}
  }

  const visibility = getTag(tags, "visibility")?.[1] || "host"
  if (visibility !== "host" && visibility !== "widget")
    throw new Error("Invalid widget visibility policy")
  if (visibility === "widget" && !isInlineWidgetSlot(slot?.type)) {
    throw new Error("Widget-controlled visibility requires an inline community home slot")
  }

  return {
    id: event.id,
    kind: 30033,
    content: event.content || "",
    pubkey: event.pubkey,
    created_at: event.created_at,
    tags,
    identifier,
    widgetType,
    imageUrl,
    iconUrl,
    inputLabel,
    buttons,
    appUrl,
    appUrls,
    permissions,
    originHint,
    version,
    changelog,
    slot,
    visibility,
  }
}

const deriveWidgetOrigin = (widget: SmartWidgetEvent): string => {
  const candidates = [
    ...(widget.appUrls?.length ? widget.appUrls : [widget.appUrl]),
    widget.originHint,
    widget.iconUrl,
    widget.imageUrl,
  ].filter(Boolean) as string[]
  for (const url of candidates) {
    try {
      return new URL(url).origin
    } catch {
      // ignore invalid URL
    }
  }
  return window.location.origin
}

class ExtensionRegistry {
  private store = writable<Map<string, LoadedExtension>>(new Map())

  static instance: ExtensionRegistry

  static get(): ExtensionRegistry {
    if (!ExtensionRegistry.instance) {
      ExtensionRegistry.instance = new ExtensionRegistry()
    }
    return ExtensionRegistry.instance
  }

  registerWidget(event: SmartWidgetEvent): LoadedWidgetExtension {
    const extensions = new Map(get(this.store))
    const id = getWidgetLineId(event)
    const ext: LoadedWidgetExtension = {
      type: "widget",
      id,
      widget: event,
      origin: deriveWidgetOrigin(event),
    }
    extensions.set(ext.id, ext)
    this.store.set(extensions)
    return ext
  }

  // Helper method for updating the internal extension store.
  private setExtension(ext: LoadedExtension): void {
    const extensions = new Map(get(this.store))
    extensions.set(ext.id, ext)
    this.store.set(extensions)
  }

  unregister(id: string): void {
    const extensions = new Map(get(this.store))
    if (!extensions.delete(id)) {
      for (const [key, ext] of extensions) {
        if (ext.type === "widget" && ext.widget.identifier === id) {
          extensions.delete(key)
          break
        }
      }
    }
    this.store.set(extensions)
  }

  get(id: string): LoadedExtension | undefined {
    const extensions = get(this.store)
    const ext = extensions.get(id)
    if (ext) return ext

    return Array.from(extensions.values()).find(
      candidate => candidate.type === "widget" && candidate.widget.identifier === id,
    )
  }

  list(): LoadedExtension[] {
    return Array.from(get(this.store).values())
  }

  /**
   * Set or update the repository context for an extension.
   * This scopes storage and provides repo info to the widget.
   * Call this before loadRuntime to have context available in widget:init.
   */
  setRepoContext(id: string, repoContext: RepoContext | undefined): void {
    const ext = this.get(id)
    if (!ext) return

    const updated = {...ext, repoContext}
    this.setExtension(updated as LoadedExtension)

    // Notify the extension of context changes (including clears)
    if (ext.bridge) {
      ext.bridge.post(
        "context:repoUpdate",
        repoContext
          ? {
              pubkey: repoContext.pubkey,
              name: repoContext.name,
              displayName: repoContext.displayName,
              naddr: repoContext.naddr,
              relays: repoContext.relays,
              address: getRepoAddress(repoContext),
            }
          : null,
      )
    }
  }

  /**
   * Wait for an iframe to load with timeout.
   */
  private waitForIframeLoad(iframe: HTMLIFrameElement, timeoutMs = 10000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Iframe load timeout"))
      }, timeoutMs)

      const onLoad = () => {
        clearTimeout(timeout)
        iframe.removeEventListener("load", onLoad)
        iframe.removeEventListener("error", onError)
        resolve()
      }

      const onError = () => {
        clearTimeout(timeout)
        iframe.removeEventListener("load", onLoad)
        iframe.removeEventListener("error", onError)
        reject(new Error("Iframe failed to load"))
      }

      iframe.addEventListener("load", onLoad)
      iframe.addEventListener("error", onError)
    })
  }

  /**
   * Send lifecycle events to the extension after bridge is attached.
   */
  private sendLifecycleInit(ext: LoadedExtension): void {
    if (!ext.bridge) return

    // Build init payload with extension metadata
    const hostTheme = getHostTheme()
    const initPayload: Record<string, unknown> = {
      extensionId: ext.id,
      type: ext.type,
      origin: ext.origin,
      hostVersion: "1.0.0", // Could be pulled from package.json
      capabilities: getHostCapabilitySnapshot({
        widget: ext.widget,
        resize: Boolean(ext.onResizeRequest),
        slot: ext.widget.slot?.type,
      }),
      theme: hostTheme,
      themeBackground: getHostBackgroundColor(hostTheme),
    }

    initPayload.widget = {
      identifier: ext.widget.identifier,
      widgetType: ext.widget.widgetType,
      content: ext.widget.content,
      imageUrl: ext.widget.imageUrl,
      iconUrl: ext.widget.iconUrl,
      inputLabel: ext.widget.inputLabel,
      buttons: ext.widget.buttons,
      permissions: ext.widget.permissions,
    }

    // Include repo context if available (for repo-scoped extensions)
    if (ext.repoContext) {
      initPayload.repoContext = {
        pubkey: ext.repoContext.pubkey,
        name: ext.repoContext.name,
        displayName: ext.repoContext.displayName,
        naddr: ext.repoContext.naddr,
        relays: ext.repoContext.relays,
        address: getRepoAddress(ext.repoContext),
      }
    }

    // Send init event followed by mounted
    ext.bridge.post("widget:init", initPayload)
    ext.bridge.post("widget:mounted", {timestamp: Date.now()})
  }

  private async loadRuntime(ext: LoadedWidgetExtension): Promise<LoadedWidgetExtension> {
    if (ext.widget.widgetType === "basic") {
      // No iframe needed; just ensure registration is present
      this.setExtension(ext)
      return ext
    }

    const appUrls = ext.widget.appUrls?.length
      ? ext.widget.appUrls
      : ext.widget.appUrl
        ? [ext.widget.appUrl]
        : []

    // action/tool widgets require an appUrl
    if (!appUrls.length) {
      throw new Error("Action/Tool widget missing app URL")
    }
    appUrls.forEach(url => assertSecureEmbeddableUrl(url, "Smart widget app URL"))
    const existing = this.get(ext.id) as LoadedWidgetExtension | undefined
    if (existing?.iframe) return existing

    const iframe = document.createElement("iframe")
    iframe.classList.add("extension-frame")

    const container = document.getElementById("flotilla-extension-container") ?? document.body
    container.appendChild(iframe)

    let loadedAsOpaqueSrcdoc = false
    // Wait for iframe to load before attaching bridge
    try {
      for (const [index, appUrl] of appUrls.entries()) {
        try {
          if (extractBlossomHtmlHash(appUrl)) {
            const {html} = await loadVerifiedBlossomWidgetHtml(appUrl)
            iframe.removeAttribute("src")
            iframe.setAttribute("sandbox", WIDGET_SRCDOC_SANDBOX)
            iframe.srcdoc = html
            loadedAsOpaqueSrcdoc = true
          } else {
            iframe.removeAttribute("srcdoc")
            iframe.setAttribute("sandbox", WIDGET_SRC_SANDBOX)
            iframe.src = addCacheBuster(appUrl)
            loadedAsOpaqueSrcdoc = false
          }
          await this.waitForIframeLoad(iframe)
          break
        } catch (err) {
          if (index === appUrls.length - 1) throw err
          console.warn(`[registry] Widget ${ext.id} app URL failed, trying fallback:`, err)
        }
      }
    } catch (err) {
      // Clean up on failure
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe)
      }
      console.error(`[registry] Failed to load widget ${ext.id}:`, err)
      throw err
    }

    const {ExtensionBridge} = await import("./bridge")
    const effectiveExt: LoadedWidgetExtension = loadedAsOpaqueSrcdoc
      ? {...ext, origin: "null"}
      : ext
    const bridge = new ExtensionBridge(effectiveExt, {allowOpaqueOrigin: true})
    bridge.attachHandlers(iframe.contentWindow)

    const updated: LoadedWidgetExtension = {...effectiveExt, iframe, bridge}
    this.setExtension(updated)

    // Send lifecycle events after bridge is ready
    this.sendLifecycleInit(updated)

    // The send above can race the widget's listener setup: the iframe `load`
    // event fires before the embedded app mounts its handlers, so widget:init
    // may arrive unheard. Like WidgetFrame, honor the widget's readiness
    // signal and re-send lifecycle init when it arrives.
    this.readyListeners.get(ext.id)?.()
    const onWidgetReady = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return
      try {
        const {kind, type, action} = (event.data || {}) as Record<string, unknown>
        if (kind === "app-loaded" || (type === "event" && action === "widget:ready")) {
          const current = this.get(ext.id)
          if (current?.bridge) this.sendLifecycleInit(current)
        }
      } catch {
        // Ignore malformed messages.
      }
    }
    window.addEventListener("message", onWidgetReady)
    this.readyListeners.set(ext.id, () => window.removeEventListener("message", onWidgetReady))

    // Keep registry-loaded widgets in sync with host theme changes
    this.ensureThemeWatcher()

    return updated
  }

  private themeObserver?: MutationObserver
  private lastThemeBroadcast?: string

  /** Per-extension cleanup fns for widget:ready re-init listeners. */
  private readyListeners = new Map<string, () => void>()

  /**
   * Watch `document.body[data-theme]` (kept in sync with the theme store by
   * the root layout) and broadcast `widget:themeChanged` to every loaded
   * widget bridge whenever it changes.
   */
  private ensureThemeWatcher(): void {
    if (this.themeObserver) return
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return

    this.themeObserver = new MutationObserver(() => this.broadcastTheme())
    this.themeObserver.observe(document.body, {attributes: true, attributeFilter: ["data-theme"]})
  }

  private broadcastTheme(): void {
    const hostTheme = getHostTheme()
    const themeBackground = getHostBackgroundColor(hostTheme)
    const key = `${hostTheme}|${themeBackground}`
    if (key === this.lastThemeBroadcast) return
    this.lastThemeBroadcast = key

    for (const ext of this.list()) {
      ext.bridge?.post("widget:themeChanged", {theme: hostTheme, themeBackground})
    }
  }

  async loadWidget(event: SmartWidgetEvent): Promise<LoadedWidgetExtension> {
    const existing = this.get(getWidgetLineId(event))
    if (existing && existing.type === "widget") {
      return existing as LoadedWidgetExtension
    }
    const ext = this.registerWidget(event)
    const loaded = await this.loadRuntime(ext)
    return loaded as LoadedWidgetExtension
  }

  async unloadExtension(id: string): Promise<void> {
    const ext = this.get(id)
    if (!ext) return

    this.readyListeners.get(ext.id)?.()
    this.readyListeners.delete(ext.id)

    // Send unmounting lifecycle event before cleanup
    if (ext.bridge) {
      try {
        ext.bridge.post("widget:unmounting", {timestamp: Date.now()})
        // Brief delay to allow widget to perform cleanup
        await new Promise(resolve => setTimeout(resolve, 100))
      } catch {
        // Ignore errors during unmount notification
      }
      ext.bridge.detach()
    }

    if (ext.iframe && ext.iframe.parentNode) {
      ext.iframe.parentNode.removeChild(ext.iframe)
    }
    this.unregister(id)
  }

  asStore() {
    return derived(this.store, s => Array.from(s.values()))
  }
}

export const extensionRegistry = ExtensionRegistry.get()
