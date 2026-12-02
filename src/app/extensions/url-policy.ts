const LOCAL_HTTP_HOSTS = new Set(["localhost", "127.0.0.1"])

// Explicit deployment redirects, not substring/suffix matches against arbitrary hosts.
const BLOSSOM_REDIRECT_ORIGINS = new Set(["https://r2a.primal.net"])
export const isAllowedExtensionOrigin = (entrypointOrigin: string, origin: string): boolean =>
  origin === entrypointOrigin ||
  (entrypointOrigin === "https://blossom.primal.net" && BLOSSOM_REDIRECT_ORIGINS.has(origin))

// No top navigation, popup sandbox escape, camera or microphone delegation.
export const REPO_TAB_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"

// Cross-origin HTTPS widget frames may open external links in normal tabs
// without inheriting the widget's sandbox flags.
export const WIDGET_SRC_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-top-navigation-by-user-activation"

// Content-addressed Blossom HTML blobs rendered via srcdoc MUST omit
// allow-same-origin so the widget never inherits the host app's origin.
export const WIDGET_SRCDOC_SANDBOX =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-top-navigation-by-user-activation"

export const SECURE_EMBED_URL_REQUIREMENT = "Use HTTPS, or localhost HTTP for development."

export const isLocalHttpUrl = (url: URL): boolean => LOCAL_HTTP_HOSTS.has(url.hostname)

export const isSecureEmbeddableUrl = (value: string | null | undefined): value is string => {
  if (!value) return false

  try {
    const url = new URL(value)
    return url.protocol === "https:" || (url.protocol === "http:" && isLocalHttpUrl(url))
  } catch {
    return false
  }
}

export const assertSecureEmbeddableUrl = (value: string, label: string): void => {
  if (!isSecureEmbeddableUrl(value)) {
    throw new Error(`${label} must use a secure URL. ${SECURE_EMBED_URL_REQUIREMENT}`)
  }
}
