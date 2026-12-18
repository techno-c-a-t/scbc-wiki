export type ScbcRole = "viewer" | "editor" | "admin"

export interface ScbcArticleCacheItem {
  slug: string
  group: string
  title: string
  tags: string[]
  markdown: string
  html: string
  updated_at: string
}

export interface ScbcUser {
  id: number
  username: string
  display_name: string
  groups: Record<string, ScbcRole>
}

export interface ScbcGroupMeta {
  name: string
  is_public: boolean
}

export interface ScbcAuthBridge {
  getUser(): ScbcUser | null
  getGroupMeta(): Record<string, ScbcGroupMeta>
  getAccessToken(): string | null
  canEdit(group: string): boolean
  isAdmin(group: string): boolean
  getEditableGroups(): string[]
  getCachedArticle(slug: string): ScbcArticleCacheItem | null
  getAllCachedArticles(): ScbcArticleCacheItem[]
  getCurrentArticleContext(): { slug: string; group: string; isPrivate: boolean }
  upsertCachedArticle(item: ScbcArticleCacheItem, newEtag?: string): void
  removeCachedArticle(slug: string, group: string, newEtag?: string): void
  getDeletedPublicSlugs(): string[]
  authFetch(path: string, init?: RequestInit): Promise<Response>
  renderPrivatePage(slug: string): void
  openLoginModal(): void
}

declare global {
  interface Window {
    scbcAuth?: ScbcAuthBridge
    __SCBC_API_BASE__?: string
    __SCBC_AUTH_BOUND__?: boolean
  }
}

interface ScbcCachePayload {
  private_articles: ScbcArticleCacheItem[]
  public_overrides: ScbcArticleCacheItem[]
  deleted_public_slugs?: string[]
  synced_at?: string
}

interface ScbcMemberItem {
  id?: number
  user_id?: number
  username: string
  display_name: string
  role: ScbcRole
}

const STORAGE_USER = "scbc_wiki_user"
const STORAGE_GROUP_META = "scbc_wiki_group_meta"
const STORAGE_CACHE = "scbc_wiki_cache_v1"
const STORAGE_ETAG = "scbc_wiki_etag"
const STORAGE_REFRESH_FALLBACK = "scbc_wiki_refresh_token"
const STORAGE_PRIVATE_FOLDERS = "scbc_wiki_private_folders"
const SESSION_ACCESS_TOKEN = "scbc_wiki_access_token"
const SESSION_ACCESS_EXP = "scbc_wiki_access_exp"

const TOKEN_REFRESH_SKEW_MS = 30_000
const DEFAULT_TOKEN_TTL_MS = 14 * 60 * 1000
const PRIVATE_HASH_PREFIX = "#private/"

let currentUser: ScbcUser | null = null
let groupMeta: Record<string, ScbcGroupMeta> = {}
let cache: ScbcCachePayload = { private_articles: [], public_overrides: [] }
let cachedEtag: string | null = null
let accessToken: string | null = null
let accessTokenExp = 0
let refreshTokenFallback: string | null = null

let refreshPromise: Promise<boolean> | null = null
let syncPromise: Promise<boolean> | null = null
let sessionBootstrapStarted = false
let initialNavHandled = false
let activeAdminGroup = ""

function getApiBase(): string {
  const custom = window.__SCBC_API_BASE__
  if (typeof custom === "string") {
    return custom.replace(/\/+$/, "")
  }
  return ""
}

function buildApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const normalized = path.startsWith("/") ? path : `/${path}`
  return `${getApiBase()}${normalized}`
}

function normalizeSlug(slug: string): string {
  let cleaned = slug.trim()
  if (cleaned.startsWith(PRIVATE_HASH_PREFIX)) {
    cleaned = cleaned.slice(PRIVATE_HASH_PREFIX.length)
  }
  try {
    cleaned = decodeURIComponent(cleaned)
  } catch {
    // keep as-is if already decoded or malformed
  }
  cleaned = cleaned.replace(/^\/+|\/+$/g, "").replace(/\.md$/i, "")
  return cleaned
}

function encodeSlugForHash(slug: string): string {
  return normalizeSlug(slug)
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/")
}

function getSiteRootPath(): string {
  const brandLink = document.querySelector<HTMLAnchorElement>("a.scbc-brand-link")
  const href = brandLink?.getAttribute("href")
  if (href) {
    try {
      const resolved = new URL(href, window.location.href)
      return resolved.pathname || "/"
    } catch {
      // fall through
    }
  }
  return "/"
}

function parseJwtExpiryMs(token: string): number | null {
  try {
    const parts = token.split(".")
    if (parts.length !== 3) return null
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/")
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
    const payload = JSON.parse(atob(padded))
    if (typeof payload?.exp === "number") {
      return payload.exp * 1000
    }
  } catch {
    // non-JWT token
  }
  return null
}

function isTokenValid(): boolean {
  if (!accessToken) return false
  if (accessTokenExp <= 0) return true
  return Date.now() < accessTokenExp - TOKEN_REFRESH_SKEW_MS
}

function setAccessToken(token: string | null, expiresInSec?: number) {
  accessToken = token
  if (!token) {
    accessTokenExp = 0
    try {
      sessionStorage.removeItem(SESSION_ACCESS_TOKEN)
      sessionStorage.removeItem(SESSION_ACCESS_EXP)
    } catch {
      // ignore storage restrictions
    }
    return
  }

  const jwtExp = parseJwtExpiryMs(token)
  if (jwtExp) {
    accessTokenExp = jwtExp
  } else if (typeof expiresInSec === "number" && expiresInSec > 0) {
    accessTokenExp = Date.now() + expiresInSec * 1000
  } else {
    accessTokenExp = Date.now() + DEFAULT_TOKEN_TTL_MS
  }

  try {
    sessionStorage.setItem(SESSION_ACCESS_TOKEN, token)
    sessionStorage.setItem(SESSION_ACCESS_EXP, String(accessTokenExp))
  } catch {
    // ignore storage restrictions
  }
}

function setRefreshTokenFallback(token: string | null) {
  refreshTokenFallback = token
  try {
    if (token) {
      localStorage.setItem(STORAGE_REFRESH_FALLBACK, token)
    } else {
      localStorage.removeItem(STORAGE_REFRESH_FALLBACK)
    }
  } catch {
    // ignore storage errors
  }
}

function normalizeUser(raw: unknown): ScbcUser | null {
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const username = typeof obj.username === "string" ? obj.username : ""
  if (!username) return null

  const groups: Record<string, ScbcRole> = {}
  const rawGroups = obj.groups
  if (Array.isArray(rawGroups)) {
    for (const item of rawGroups) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>
        const gid = String(rec.group_id ?? rec.group ?? rec.id ?? "")
        const role = rec.role
        if (gid && (role === "viewer" || role === "editor" || role === "admin")) {
          groups[gid] = role
        }
      }
    }
  } else if (rawGroups && typeof rawGroups === "object") {
    for (const [gid, role] of Object.entries(rawGroups as Record<string, unknown>)) {
      if (role === "viewer" || role === "editor" || role === "admin") {
        groups[gid] = role
      }
    }
  }

  return {
    id: typeof obj.id === "number" ? obj.id : Number(obj.id) || 0,
    username,
    display_name:
      typeof obj.display_name === "string" && obj.display_name.trim()
        ? obj.display_name.trim()
        : username,
    groups,
  }
}

function normalizeGroupMeta(raw: unknown): Record<string, ScbcGroupMeta> {
  const result: Record<string, ScbcGroupMeta> = {}
  if (!raw || typeof raw !== "object") return result

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (entry && typeof entry === "object") {
        const rec = entry as Record<string, unknown>
        const id = String(rec.id ?? rec.group ?? "")
        if (id) {
          result[id] = {
            name: typeof rec.name === "string" && rec.name ? rec.name : id,
            is_public: Boolean(rec.is_public ?? id === "public"),
          }
        }
      }
    }
    return result
  }

  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value && typeof value === "object") {
      const rec = value as Record<string, unknown>
      result[id] = {
        name: typeof rec.name === "string" && rec.name ? rec.name : id,
        is_public: Boolean(rec.is_public ?? id === "public"),
      }
    } else if (typeof value === "string") {
      result[id] = {
        name: value,
        is_public: id === "public",
      }
    }
  }
  return result
}

function normalizeArticleItem(raw: unknown): ScbcArticleCacheItem | null {
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  const slug = typeof obj.slug === "string" ? normalizeSlug(obj.slug) : ""
  if (!slug) return null
  const group = typeof obj.group === "string" && obj.group ? obj.group : "public"
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim()
      : slug.split("/").pop() || slug
  const tags = Array.isArray(obj.tags)
    ? obj.tags.map((t) => String(t)).filter(Boolean)
    : []
  const markdown = typeof obj.markdown === "string" ? obj.markdown : ""
  const html = typeof obj.html === "string" ? obj.html : ""
  const updated_at = typeof obj.updated_at === "string" ? obj.updated_at : ""

  return { slug, group, title, tags, markdown, html, updated_at }
}

function isGroupPublic(group: string): boolean {
  if (group === "public") return true
  return Boolean(groupMeta[group]?.is_public)
}

function persistUser() {
  try {
    if (currentUser) {
      localStorage.setItem(STORAGE_USER, JSON.stringify(currentUser))
    } else {
      localStorage.removeItem(STORAGE_USER)
    }
  } catch {
    // ignore storage errors
  }
}

function persistGroupMeta() {
  try {
    if (Object.keys(groupMeta).length > 0) {
      localStorage.setItem(STORAGE_GROUP_META, JSON.stringify(groupMeta))
    } else {
      localStorage.removeItem(STORAGE_GROUP_META)
    }
  } catch {
    // ignore storage errors
  }
}

function persistCache() {
  try {
    localStorage.setItem(STORAGE_CACHE, JSON.stringify(cache))
  } catch {
    // ignore quota errors
  }
}

function persistEtag() {
  try {
    if (cachedEtag) {
      localStorage.setItem(STORAGE_ETAG, cachedEtag)
    } else {
      localStorage.removeItem(STORAGE_ETAG)
    }
  } catch {
    // ignore storage errors
  }
}

function restoreFromStorage() {
  try {
    const rawUser = localStorage.getItem(STORAGE_USER)
    if (rawUser) {
      currentUser = normalizeUser(JSON.parse(rawUser))
    }
  } catch {
    currentUser = null
  }

  try {
    const rawMeta = localStorage.getItem(STORAGE_GROUP_META)
    if (rawMeta) {
      groupMeta = normalizeGroupMeta(JSON.parse(rawMeta))
    }
  } catch {
    groupMeta = {}
  }

  try {
    const rawCache = localStorage.getItem(STORAGE_CACHE)
    if (rawCache) {
      const parsed = JSON.parse(rawCache) as Partial<ScbcCachePayload>
      cache = {
        private_articles: Array.isArray(parsed.private_articles)
          ? parsed.private_articles
              .map(normalizeArticleItem)
              .filter((x): x is ScbcArticleCacheItem => x !== null)
          : [],
        public_overrides: Array.isArray(parsed.public_overrides)
          ? parsed.public_overrides
              .map(normalizeArticleItem)
              .filter((x): x is ScbcArticleCacheItem => x !== null)
          : [],
        deleted_public_slugs: Array.isArray(parsed.deleted_public_slugs)
          ? parsed.deleted_public_slugs.filter((s): s is string => typeof s === "string")
          : [],
        synced_at: typeof parsed.synced_at === "string" ? parsed.synced_at : undefined,
      }
    }
  } catch {
    cache = { private_articles: [], public_overrides: [] }
  }

  try {
    cachedEtag = localStorage.getItem(STORAGE_ETAG)
  } catch {
    cachedEtag = null
  }

  try {
    refreshTokenFallback = localStorage.getItem(STORAGE_REFRESH_FALLBACK)
  } catch {
    refreshTokenFallback = null
  }

  try {
    const storedToken = sessionStorage.getItem(SESSION_ACCESS_TOKEN)
    const storedExp = Number(sessionStorage.getItem(SESSION_ACCESS_EXP) || "0")
    if (storedToken) {
      accessToken = storedToken
      accessTokenExp = storedExp || parseJwtExpiryMs(storedToken) || 0
    }
  } catch {
    accessToken = null
    accessTokenExp = 0
  }
}

function clearAllAuthAndCache() {
  currentUser = null
  groupMeta = {}
  cache = { private_articles: [], public_overrides: [] }
  cachedEtag = null
  setAccessToken(null)
  setRefreshTokenFallback(null)

  try {
    localStorage.removeItem(STORAGE_USER)
    localStorage.removeItem(STORAGE_GROUP_META)
    localStorage.removeItem(STORAGE_CACHE)
    localStorage.removeItem(STORAGE_ETAG)
  } catch {
    // ignore storage errors
  }
}

function dispatchStateChange(reason: string) {
  document.dispatchEvent(
    new CustomEvent("scbc:state-change", {
      bubbles: true,
      detail: {
        reason,
        user: currentUser,
        context: bridge.getCurrentArticleContext(),
      },
    }),
  )
}

async function extractErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const ct = res.headers.get("content-type") || ""
    if (ct.includes("application/json")) {
      const data = (await res.json()) as Record<string, unknown>
      if (typeof data.detail === "string" && data.detail) return data.detail
      if (typeof data.error === "string" && data.error) return data.error
      if (typeof data.message === "string" && data.message) return data.message
    } else {
      const text = (await res.text()).trim()
      if (text && text.length < 240) return text
    }
  } catch {
    // ignore parse failure
  }
  return fallback
}

async function refreshAccessToken(): Promise<boolean> {
  if (refreshPromise) return refreshPromise

  refreshPromise = (async () => {
    try {
      const bodyPayload = refreshTokenFallback
        ? JSON.stringify({ refresh_token: refreshTokenFallback })
        : "{}"

      const res = await fetch(buildApiUrl("/api/auth/refresh"), {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: bodyPayload,
      })

      if (res.status === 401 || res.status === 403) {
        // Session has expired or been revoked server-side
        clearAllAuthAndCache()
        removePrivateExplorerNodes()
        updateAuthUi()
        dispatchStateChange("session-expired")
        return false
      }

      if (!res.ok) {
        return false
      }

      const data = (await res.json()) as Record<string, unknown>
      const token = typeof data.access_token === "string" ? data.access_token : null
      if (!token) return false

      setAccessToken(token, typeof data.expires_in === "number" ? data.expires_in : undefined)
      if (typeof data.refresh_token === "string" && data.refresh_token) {
        setRefreshTokenFallback(data.refresh_token)
      }
      if (data.user) {
        const parsedUser = normalizeUser(data.user)
        if (parsedUser) {
          currentUser = parsedUser
          persistUser()
        }
      }
      if (data.group_meta || data.groups_meta) {
        groupMeta = {
          ...groupMeta,
          ...normalizeGroupMeta(data.group_meta ?? data.groups_meta),
        }
        persistGroupMeta()
      }

      updateAuthUi()
      return true
    } catch {
      // Daemon offline / network error: preserve cached offline session
      return false
    } finally {
      refreshPromise = null
    }
  })()

  return refreshPromise
}

async function authFetch(path: string, init?: RequestInit): Promise<Response> {
  if (currentUser && !isTokenValid()) {
    await refreshAccessToken()
  }

  const doRequest = () => {
    const headers = new Headers(init?.headers)
    if (accessToken) {
      headers.set("Authorization", `Bearer ${accessToken}`)
    }
    return fetch(buildApiUrl(path), {
      ...init,
      headers,
      credentials: init?.credentials ?? "include",
    })
  }

  let res = await doRequest()
  if (res.status === 401) {
    const refreshed = await refreshAccessToken()
    if (refreshed && accessToken) {
      res = await doRequest()
    }
  }
  return res
}

async function syncFromDaemon(forceNoEtag = false): Promise<boolean> {
  if (!currentUser) return false
  if (syncPromise) return syncPromise

  syncPromise = (async () => {
    try {
      const etagToSend = forceNoEtag ? null : cachedEtag
      const query = etagToSend ? `?etag=${encodeURIComponent(etagToSend)}` : ""
      const headers: Record<string, string> = {}
      if (etagToSend) {
        headers["If-None-Match"] = etagToSend
      }

      const res = await authFetch(`/api/sync${query}`, {
        method: "GET",
        headers,
      })

      if (res.status === 304) {
        cache.synced_at = new Date().toISOString()
        persistCache()
        updateAuthUi()
        return true
      }

      if (!res.ok) {
        return false
      }

      const data = (await res.json()) as Record<string, unknown>

      if (data.user) {
        const parsedUser = normalizeUser(data.user)
        if (parsedUser) {
          currentUser = parsedUser
          persistUser()
        }
      }

      if (data.group_meta || data.groups_meta || data.groups) {
        const parsedMeta = normalizeGroupMeta(data.group_meta ?? data.groups_meta ?? data.groups)
        if (Object.keys(parsedMeta).length > 0) {
          groupMeta = parsedMeta
          persistGroupMeta()
        }
      }

      let privateArticles: ScbcArticleCacheItem[] = []
      let publicOverrides: ScbcArticleCacheItem[] = []

      if (Array.isArray(data.private_articles) || Array.isArray(data.public_overrides)) {
        privateArticles = Array.isArray(data.private_articles)
          ? data.private_articles
              .map(normalizeArticleItem)
              .filter((x): x is ScbcArticleCacheItem => x !== null)
          : []
        publicOverrides = Array.isArray(data.public_overrides)
          ? data.public_overrides
              .map(normalizeArticleItem)
              .filter((x): x is ScbcArticleCacheItem => x !== null)
          : []
      } else if (Array.isArray(data.articles)) {
        for (const rawItem of data.articles) {
          const item = normalizeArticleItem(rawItem)
          if (!item) continue
          if (isGroupPublic(item.group)) {
            publicOverrides.push(item)
          } else {
            privateArticles.push(item)
          }
        }
      }

      const responseEtag =
        (typeof data.etag === "string" && data.etag) ||
        res.headers.get("ETag") ||
        res.headers.get("etag") ||
        null

      cache = {
        private_articles: privateArticles,
        public_overrides: publicOverrides,
        deleted_public_slugs: Array.isArray(data.deleted_public_slugs)
          ? data.deleted_public_slugs.filter((s: unknown): s is string => typeof s === "string")
          : [],
        synced_at: new Date().toISOString(),
      }
      persistCache()

      if (responseEtag) {
        cachedEtag = responseEtag
        persistEtag()
      }

      updateAuthUi()
      scheduleExplorerInjection()

      // Re-apply current private page or public override if updated
      const activePrivateSlug = getPrivateSlugFromHash() || document.body.dataset.scbcPrivateSlug
      if (activePrivateSlug) {
        renderPrivatePageInternal(activePrivateSlug, { pushHistory: false, scrollTop: false })
      } else {
        applyPublicOverrideIfCached(document.body.dataset.slug || "")
      }

      dispatchStateChange("sync")
      return true
    } catch {
      return false
    } finally {
      syncPromise = null
    }
  })()

  return syncPromise
}

function getPrivateFolderStates(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_PRIVATE_FOLDERS)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === "object") {
        return parsed as Record<string, boolean>
      }
    }
  } catch {
    // ignore
  }
  return {}
}

function setPrivateFolderState(groupId: string, open: boolean) {
  const states = getPrivateFolderStates()
  states[groupId] = open
  try {
    localStorage.setItem(STORAGE_PRIVATE_FOLDERS, JSON.stringify(states))
  } catch {
    // ignore
  }
}

function removePrivateExplorerNodes() {
  const nodes = document.querySelectorAll(
    ".explorer-content > ul.explorer-ul > [data-scbc-private-divider], .explorer-content > ul.explorer-ul > [data-scbc-private-group]",
  )
  nodes.forEach((node) => node.remove())
}

function createPrivateFolderElement(
  groupId: string,
  articles: ScbcArticleCacheItem[],
  activePrivateSlug: string,
  folderStates: Record<string, boolean>,
): HTMLLIElement {
  const li = document.createElement("li")
  li.className = "scbc-private-folder"
  li.dataset.scbcPrivateGroup = groupId

  const groupDisplay = groupMeta[groupId]?.name || groupId
  const folderContainer = document.createElement("div")
  folderContainer.className = "folder-container"
  folderContainer.dataset.folderpath = `scbc-private/${groupId}`

  const svgNs = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(svgNs, "svg")
  svg.setAttribute("width", "12")
  svg.setAttribute("height", "12")
  svg.setAttribute("viewBox", "5 8 14 8")
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", "2")
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("class", "folder-icon")
  const polyline = document.createElementNS(svgNs, "polyline")
  polyline.setAttribute("points", "6 9 12 15 18 9")
  svg.appendChild(polyline)

  const titleWrap = document.createElement("div")
  const button = document.createElement("button")
  button.type = "button"
  button.className = "folder-button"
  const span = document.createElement("span")
  span.className = "folder-title"
  span.textContent =
    groupId === "_pending_public" ? "✦ Новые страницы" : `🔒 ${groupDisplay}`
  button.appendChild(span)
  titleWrap.appendChild(button)

  folderContainer.appendChild(svg)
  folderContainer.appendChild(titleWrap)

  const folderOuter = document.createElement("div")
  folderOuter.className = "folder-outer"
  const containsActive = articles.some((a) => normalizeSlug(a.slug) === activePrivateSlug)
  const shouldBeOpen = folderStates[groupId] !== undefined ? folderStates[groupId] : true
  if (shouldBeOpen || containsActive) {
    folderOuter.classList.add("open")
  }

  const ul = document.createElement("ul")
  ul.className = "content"

  const sorted = [...articles].sort((a, b) =>
    a.title.localeCompare(b.title, "ru", { numeric: true, sensitivity: "base" }),
  )

  for (const article of sorted) {
    const itemLi = document.createElement("li")
    const link = document.createElement("a")
    link.href = `${PRIVATE_HASH_PREFIX}${encodeSlugForHash(article.slug)}`
    link.dataset.scbcPrivateSlug = article.slug
    link.dataset.scbcPrivateGroup = article.group
    link.dataset.routerIgnore = ""
    link.title = article.slug
    link.textContent = article.title
    if (groupId === "_pending_public") {
      const norm = normalizeSlug(article.slug)
      const parts = norm.split("/")
      const folder =
        parts.length > 1
          ? parts[parts.length - 1] === "index"
            ? parts.slice(0, -1).join("/")
            : parts.slice(0, -1).join("/")
          : ""
      if (folder) {
        const hint = document.createElement("span")
        hint.style.opacity = "0.62"
        hint.style.fontFamily = "var(--codeFont)"
        hint.style.fontSize = "0.72em"
        hint.style.marginInlineStart = "0.35rem"
        hint.textContent = `(${folder}/)`
        link.appendChild(hint)
      }
    }
    if (normalizeSlug(article.slug) === activePrivateSlug) {
      link.classList.add("active")
    }
    itemLi.appendChild(link)
    ul.appendChild(itemLi)
  }

  folderOuter.appendChild(ul)
  li.appendChild(folderContainer)
  li.appendChild(folderOuter)

  const toggle = (evt: Event) => {
    evt.stopPropagation()
    const isNowOpen = folderOuter.classList.toggle("open")
    setPrivateFolderState(groupId, isNowOpen)
  }
  svg.addEventListener("click", toggle)
  button.addEventListener("click", toggle)

  return li
}

function injectPrivateExplorer() {
  removePrivateExplorerNodes()

  const explorerLists = document.querySelectorAll<HTMLUListElement>(
    ".explorer-content > ul.explorer-ul",
  )

  // Hide static links for public slugs deleted via daemon before next static rebuild
  const deletedSet = new Set(
    (cache.deleted_public_slugs || []).map((s) => normalizeSlug(s)),
  )
  explorerLists.forEach((ul) => {
    ul.querySelectorAll<HTMLAnchorElement>("a[data-for]").forEach((a) => {
      const slug = normalizeSlug(a.dataset.for || "")
      const li = a.closest("li")
      if (!li) return
      const isDel = deletedSet.has(slug) || deletedSet.has(`${slug}/index`)
      li.hidden = isDel
    })
  })

  if (!currentUser) {
    return
  }

  // Collect newly created public_overrides that don't yet exist in the static Explorer DOM
  const staticSlugs = new Set<string>()
  explorerLists.forEach((ul) => {
    ul.querySelectorAll<HTMLAnchorElement>("a[data-for]").forEach((a) => {
      const s = normalizeSlug(a.dataset.for || "")
      if (s) {
        staticSlugs.add(s)
        if (s.endsWith("/index")) staticSlugs.add(s.slice(0, -6))
      }
    })
  })
  const pendingPublic = cache.public_overrides.filter((item) => {
    const s = normalizeSlug(item.slug)
    if (!s || s === "index") return false
    const stripped = s.endsWith("/index") ? s.slice(0, -6) : s
    return !staticSlugs.has(s) && !staticSlugs.has(stripped) && !deletedSet.has(s)
  })

  if (cache.private_articles.length === 0 && pendingPublic.length === 0) {
    return
  }

  const grouped = new Map<string, ScbcArticleCacheItem[]>()
  for (const article of cache.private_articles) {
    const list = grouped.get(article.group) ?? []
    list.push(article)
    grouped.set(article.group, list)
  }

  const sortedGroupIds = [...grouped.keys()].sort((a, b) => {
    const nameA = groupMeta[a]?.name || a
    const nameB = groupMeta[b]?.name || b
    return nameA.localeCompare(nameB, "ru", { numeric: true, sensitivity: "base" })
  })

  const activePrivateSlug = normalizeSlug(document.body.dataset.scbcPrivateSlug || "")
  const folderStates = getPrivateFolderStates()

  explorerLists.forEach((ul) => {
    const fragment = document.createDocumentFragment()

    if (pendingPublic.length > 0) {
      const divNew = document.createElement("li")
      divNew.className = "scbc-private-divider"
      divNew.dataset.scbcPrivateDivider = "true"
      divNew.textContent = "Новые (до пересборки)"
      fragment.appendChild(divNew)
      fragment.appendChild(
        createPrivateFolderElement("_pending_public", pendingPublic, activePrivateSlug, folderStates),
      )
    }

    if (sortedGroupIds.length > 0) {
      const divider = document.createElement("li")
      divider.className = "scbc-private-divider"
      divider.dataset.scbcPrivateDivider = "true"
      divider.textContent = "Приватные разделы"
      fragment.appendChild(divider)

      for (const gid of sortedGroupIds) {
        const items = grouped.get(gid)
        if (!items || items.length === 0) continue
        fragment.appendChild(createPrivateFolderElement(gid, items, activePrivateSlug, folderStates))
      }
    }

    const overflowEnd = ul.querySelector(".overflow-end")
    if (overflowEnd) {
      ul.insertBefore(fragment, overflowEnd)
    } else {
      ul.appendChild(fragment)
    }
  })
}

function scheduleExplorerInjection() {
  injectPrivateExplorer()
  // Also re-ensure after Quartz Explorer's async fetchData completes
  // Note: Quartz declares `const fetchData = ...` as a top-level lexical binding (not on globalThis).
  try {
    if (typeof fetchData !== "undefined" && fetchData && typeof fetchData.then === "function") {
      fetchData
        .catch(() => null)
        .then(() => {
          window.setTimeout(() => injectPrivateExplorer(), 0)
        })
    }
  } catch {
    // ignore if fetchData is unavailable
  }
}

function updateExplorerActiveState(activePrivateSlug: string | null) {
  const explorerLists = document.querySelectorAll<HTMLUListElement>(
    ".explorer-content > ul.explorer-ul",
  )
  const normalizedTarget = activePrivateSlug ? normalizeSlug(activePrivateSlug) : null

  explorerLists.forEach((ul) => {
    const links = ul.querySelectorAll<HTMLAnchorElement>("a")
    links.forEach((a) => {
      if (normalizedTarget) {
        const privSlug = a.dataset.scbcPrivateSlug
        if (privSlug && normalizeSlug(privSlug) === normalizedTarget) {
          a.classList.add("active")
          const outer = a.closest<HTMLElement>(".folder-outer")
          outer?.classList.add("open")
        } else {
          a.classList.remove("active")
        }
      }
    })
  })
}

function getPrivateSlugFromHash(): string | null {
  const hash = window.location.hash || ""
  if (!hash.startsWith(PRIVATE_HASH_PREFIX)) return null
  const raw = hash.slice(PRIVATE_HASH_PREFIX.length)
  const normalized = normalizeSlug(raw)
  return normalized || null
}

function findCachedPrivateArticle(slug: string): ScbcArticleCacheItem | null {
  const target = normalizeSlug(slug)
  if (!target) return null
  return (
    cache.private_articles.find((item) => normalizeSlug(item.slug) === target) ??
    cache.private_articles.find(
      (item) => normalizeSlug(item.slug).toLowerCase() === target.toLowerCase(),
    ) ??
    null
  )
}

function findCachedPublicOverride(slug: string): ScbcArticleCacheItem | null {
  const target = normalizeSlug(slug) || "index"
  return (
    cache.public_overrides.find((item) => normalizeSlug(item.slug) === target) ??
    cache.public_overrides.find(
      (item) => normalizeSlug(item.slug).toLowerCase() === target.toLowerCase(),
    ) ??
    null
  )
}

function wireInternalArticleLinks(articleEl: HTMLElement, currentGroup?: string) {
  const links = articleEl.querySelectorAll<HTMLAnchorElement>("a.internal, a[href]")
  links.forEach((link) => {
    const rawHref = link.getAttribute("href")
    if (!rawHref) return
    if (/^(https?:|mailto:|tel:)/i.test(rawHref)) return
    if (rawHref.startsWith("#") && !rawHref.startsWith(PRIVATE_HASH_PREFIX)) return

    let candidateSlug = ""
    if (rawHref.startsWith(PRIVATE_HASH_PREFIX)) {
      candidateSlug = normalizeSlug(rawHref)
    } else if (link.dataset.slug) {
      candidateSlug = normalizeSlug(link.dataset.slug)
    } else {
      try {
        const url = new URL(rawHref, `${window.location.origin}/`)
        candidateSlug = normalizeSlug(url.pathname)
      } catch {
        candidateSlug = normalizeSlug(rawHref)
      }
    }

    const matchedPrivate =
      findCachedPrivateArticle(candidateSlug) ??
      (currentGroup ? findCachedPrivateArticle(`${currentGroup}/${candidateSlug}`) : null)

    if (matchedPrivate) {
      link.dataset.routerIgnore = ""
      link.dataset.scbcPrivateSlug = matchedPrivate.slug
      link.setAttribute("href", `${PRIVATE_HASH_PREFIX}${encodeSlugForHash(matchedPrivate.slug)}`)
      link.addEventListener("click", (evt) => {
        if (evt.ctrlKey || evt.metaKey || evt.shiftKey || evt.altKey) return
        evt.preventDefault()
        renderPrivatePageInternal(matchedPrivate.slug, { pushHistory: true, scrollTop: true })
      })
      return
    }

    if (link.classList.contains("internal")) {
      link.addEventListener("click", (evt) => {
        if (evt.ctrlKey || evt.metaKey || evt.shiftKey || evt.altKey) return
        evt.preventDefault()
        const rootPath = getSiteRootPath()
        const resolvedUrl = rawHref.startsWith("/")
          ? new URL(rawHref, window.location.origin)
          : new URL(
              rawHref.replace(/^\.\//, ""),
              new URL(rootPath.endsWith("/") ? rootPath : `${rootPath}/`, window.location.origin),
            )
        if (typeof window.spaNavigate === "function") {
          window.spaNavigate(resolvedUrl, false)
        } else {
          window.location.assign(resolvedUrl.href)
        }
      })
    }
  })
}

function renderBreadcrumbs(groupName: string, articleTitle: string) {
  const hintContainer = document.querySelector<HTMLElement>(".page-header > .popover-hint")
  if (!hintContainer) return

  let nav = hintContainer.querySelector<HTMLElement>("nav.breadcrumb-container")
  if (!nav) {
    nav = document.createElement("nav")
    nav.className = "breadcrumb-container"
    nav.setAttribute("aria-label", "breadcrumbs")
    hintContainer.prepend(nav)
  }

  nav.textContent = ""

  const rootHref = getSiteRootPath()

  const homeEl = document.createElement("div")
  homeEl.className = "breadcrumb-element"
  const homeLink = document.createElement("a")
  homeLink.href = rootHref
  homeLink.textContent = "Главная"
  const sep1 = document.createElement("p")
  sep1.textContent = " › "
  homeEl.appendChild(homeLink)
  homeEl.appendChild(sep1)

  const groupEl = document.createElement("div")
  groupEl.className = "breadcrumb-element"
  const groupSpan = document.createElement("span")
  groupSpan.className = "scbc-crumb-group"
  groupSpan.textContent = `🔒 ${groupName}`
  const sep2 = document.createElement("p")
  sep2.textContent = " › "
  groupEl.appendChild(groupSpan)
  groupEl.appendChild(sep2)

  const pageEl = document.createElement("div")
  pageEl.className = "breadcrumb-element"
  const pageLink = document.createElement("a")
  pageLink.href = ""
  pageLink.dataset.routerIgnore = ""
  pageLink.textContent = articleTitle
  pageLink.addEventListener("click", (e) => e.preventDefault())
  pageEl.appendChild(pageLink)

  nav.appendChild(homeEl)
  nav.appendChild(groupEl)
  nav.appendChild(pageEl)
}

function renderTagsList(tags: string[], privateGroup?: string) {
  const hintContainer = document.querySelector<HTMLElement>(".page-header > .popover-hint")
  if (!hintContainer) return

  let ul = hintContainer.querySelector<HTMLUListElement>("ul.tags")
  if (!ul && (tags.length > 0 || privateGroup)) {
    ul = document.createElement("ul")
    ul.className = "tags"
    hintContainer.appendChild(ul)
  }
  if (!ul) return

  ul.textContent = ""

  if (privateGroup) {
    const badgeLi = document.createElement("li")
    badgeLi.className = "scbc-group-badge-item"
    const badge = document.createElement("span")
    badge.className = "scbc-group-badge"
    badge.dataset.group = privateGroup
    badge.textContent = `🔒 ${privateGroup}`
    badgeLi.appendChild(badge)
    ul.appendChild(badgeLi)
  }

  for (const tag of tags) {
    const li = document.createElement("li")
    if (privateGroup) {
      const span = document.createElement("span")
      span.className = "internal tag-link scbc-private-tag"
      span.textContent = tag
      li.appendChild(span)
    } else {
      const a = document.createElement("a")
      const rootPath = getSiteRootPath()
      const base = rootPath.endsWith("/") ? rootPath : `${rootPath}/`
      a.href = `${base}tags/${encodeURIComponent(tag)}`
      a.className = "internal tag-link"
      a.textContent = tag
      li.appendChild(a)
    }
    ul.appendChild(li)
  }
}

function ensureArticleTitleEl(): HTMLHeadingElement | null {
  let h1 = document.querySelector<HTMLHeadingElement>("h1.article-title")
  if (!h1) {
    const hintContainer = document.querySelector<HTMLElement>(".page-header > .popover-hint")
    if (!hintContainer) return null
    h1 = document.createElement("h1")
    h1.className = "article-title"
    const nav = hintContainer.querySelector("nav.breadcrumb-container")
    if (nav && nav.nextSibling) {
      hintContainer.insertBefore(h1, nav.nextSibling)
    } else {
      hintContainer.appendChild(h1)
    }
  }
  return h1
}

function closeMobileExplorerIfOpen() {
  for (const explorer of document.getElementsByClassName("explorer")) {
    const mobileBtn = explorer.querySelector<HTMLElement>(".mobile-explorer")
    if (mobileBtn && typeof mobileBtn.checkVisibility === "function" && mobileBtn.checkVisibility()) {
      explorer.classList.add("collapsed")
      explorer.setAttribute("aria-expanded", "false")
      document.documentElement.classList.remove("mobile-no-scroll")
    }
  }
}

function renderPrivatePageInternal(
  slug: string,
  options: { pushHistory: boolean; scrollTop: boolean },
) {
  const normalizedSlug = normalizeSlug(slug)
  const articleEl =
    document.querySelector<HTMLElement>(".center > article") ??
    document.querySelector<HTMLElement>("article")
  const titleEl = ensureArticleTitleEl()
  const metaEl = document.querySelector<HTMLElement>(".page-header .content-meta")

  const article = findCachedPrivateArticle(normalizedSlug) ?? findCachedPublicOverride(normalizedSlug)

  if (!article) {
    if (titleEl) {
      titleEl.textContent = currentUser ? "Страница не найдена" : "Требуется вход"
    }
    renderBreadcrumbs("Приватный раздел", normalizedSlug || "Страница")
    renderTagsList([], undefined)
    if (metaEl) metaEl.textContent = ""

    if (articleEl) {
      articleEl.textContent = ""
      const notice = document.createElement("div")
      notice.className = "scbc-private-notice"
      const p = document.createElement("p")
      p.textContent = currentUser
        ? "Приватная страница не найдена в кэше или у вашего аккаунта нет доступа к этой группе."
        : "Эта страница находится в приватной группе. Войдите в аккаунт SCBC, чтобы открыть её."
      notice.appendChild(p)

      const btn = document.createElement("button")
      btn.type = "button"
      btn.className = "scbc-btn scbc-btn-primary"
      if (!currentUser) {
        btn.textContent = "Войти в аккаунт"
        btn.addEventListener("click", () => openLoginModal())
      } else {
        btn.textContent = "На главную"
        btn.addEventListener("click", () => {
          const rootUrl = new URL(getSiteRootPath(), window.location.origin)
          if (typeof window.spaNavigate === "function") {
            window.spaNavigate(rootUrl, false)
          } else {
            window.location.assign(rootUrl.href)
          }
        })
      }
      notice.appendChild(btn)
      articleEl.appendChild(notice)
    }

    document.body.dataset.scbcPrivateSlug = normalizedSlug
    delete document.body.dataset.scbcGroup
    updateExplorerActiveState(normalizedSlug)
    dispatchStateChange("private-missing")
    return
  }

  const groupName = groupMeta[article.group]?.name || article.group

  if (titleEl) {
    titleEl.textContent = article.title
  }
  document.title = `${article.title} — SCBC Wiki`

  renderBreadcrumbs(groupName, article.title)
  renderTagsList(article.tags, article.group)

  if (metaEl) {
    if (article.updated_at) {
      const parsedDate = new Date(article.updated_at)
      metaEl.textContent = Number.isNaN(parsedDate.getTime())
        ? `Обновлено: ${article.updated_at}`
        : `Обновлено: ${parsedDate.toLocaleDateString("ru-RU", {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}`
    } else {
      metaEl.textContent = `Приватная страница · ${groupName}`
    }
  }

  if (articleEl) {
    articleEl.classList.add("popover-hint")
    articleEl.innerHTML = article.html
    wireInternalArticleLinks(articleEl, article.group)
  }

  document.body.dataset.scbcPrivateSlug = article.slug
  document.body.dataset.scbcGroup = article.group

  const targetHash = `${PRIVATE_HASH_PREFIX}${encodeSlugForHash(article.slug)}`
  if (options.pushHistory && window.location.hash !== targetHash) {
    history.pushState({ scbcPrivateSlug: article.slug }, "", targetHash)
  }

  updateExplorerActiveState(article.slug)
  closeMobileExplorerIfOpen()

  if (options.scrollTop) {
    window.scrollTo({ top: 0 })
  }

  dispatchStateChange("private-render")
}

function applyPublicOverrideIfCached(pageSlug: string) {
  const normalized = normalizeSlug(pageSlug) || "index"
  const override = findCachedPublicOverride(normalized)
  if (!override) return

  const titleEl = ensureArticleTitleEl()
  if (titleEl && override.title) {
    titleEl.textContent = override.title
    document.title = `${override.title} — SCBC Wiki`
  }

  if (override.tags && override.tags.length > 0) {
    renderTagsList(override.tags)
  }

  const articleEl =
    document.querySelector<HTMLElement>(".center > article") ??
    document.querySelector<HTMLElement>("article")
  if (articleEl && override.html) {
    articleEl.innerHTML = override.html
    articleEl.dataset.scbcOverrideApplied = override.updated_at || "1"
    wireInternalArticleLinks(articleEl, "public")
  }
}

function positionAccountMenu(root: HTMLElement) {
  const trigger = root.querySelector<HTMLButtonElement>("[data-scbc-trigger]")
  const menu = root.querySelector<HTMLElement>("[data-scbc-menu]")
  if (!trigger || !menu || menu.hidden) return

  const rect = trigger.getBoundingClientRect()
  const margin = 12
  const menuWidth = menu.offsetWidth || 260
  const menuHeight = menu.offsetHeight || 220

  let left = rect.left
  if (left + menuWidth > window.innerWidth - margin) {
    left = rect.right - menuWidth
  }
  left = Math.max(margin, Math.min(left, window.innerWidth - menuWidth - margin))

  let top = rect.bottom + 8
  if (top + menuHeight > window.innerHeight - margin && rect.top - menuHeight - 8 >= margin) {
    top = rect.top - menuHeight - 8
  }

  menu.style.left = `${Math.round(left)}px`
  menu.style.top = `${Math.round(top)}px`
}

function closeAllMenus() {
  document.querySelectorAll<HTMLElement>('[data-scbc-auth="root"]').forEach((root) => {
    const menu = root.querySelector<HTMLElement>("[data-scbc-menu]")
    const trigger = root.querySelector<HTMLButtonElement>("[data-scbc-trigger]")
    if (menu) menu.hidden = true
    if (trigger) trigger.setAttribute("aria-expanded", "false")
  })
}

function getAdminGroupIds(): string[] {
  if (!currentUser) return []
  return Object.entries(currentUser.groups)
    .filter(([, role]) => role === "admin")
    .map(([gid]) => gid)
}

function updateAuthUi() {
  const roots = document.querySelectorAll<HTMLElement>('[data-scbc-auth="root"]')
  const adminGroups = getAdminGroupIds()

  roots.forEach((root) => {
    const trigger = root.querySelector<HTMLButtonElement>("[data-scbc-trigger]")
    const displayEl = root.querySelector<HTMLElement>("[data-scbc-user-display]")
    const handleEl = root.querySelector<HTMLElement>("[data-scbc-user-handle]")
    const groupsEl = root.querySelector<HTMLElement>("[data-scbc-user-groups]")
    const syncStatusEl = root.querySelector<HTMLElement>("[data-scbc-sync-status]")
    const adminBtn = root.querySelector<HTMLButtonElement>("[data-scbc-open-admin]")

    if (!currentUser) {
      root.dataset.auth = "guest"
      if (trigger) {
        trigger.setAttribute("aria-label", "Войти в аккаунт SCBC")
        trigger.setAttribute("aria-haspopup", "dialog")
        trigger.setAttribute("title", "Войти в аккаунт SCBC")
      }
      if (adminBtn) adminBtn.hidden = true
      closeAllMenus()
      return
    }

    root.dataset.auth = "authenticated"
    if (trigger) {
      trigger.setAttribute("aria-label", `Аккаунт ${currentUser.display_name}`)
      trigger.setAttribute("aria-haspopup", "menu")
      trigger.setAttribute("title", `${currentUser.display_name} (@${currentUser.username})`)
    }

    if (displayEl) displayEl.textContent = currentUser.display_name
    if (handleEl) handleEl.textContent = `@${currentUser.username}`

    if (groupsEl) {
      groupsEl.textContent = ""
      for (const [gid, role] of Object.entries(currentUser.groups)) {
        const chip = document.createElement("span")
        chip.className = "scbc-group-chip"
        chip.dataset.role = role
        const label = groupMeta[gid]?.name || gid
        chip.textContent = `${label}: ${role}`
        groupsEl.appendChild(chip)
      }
    }

    if (syncStatusEl) {
      const privCount = cache.private_articles.length
      const ovCount = cache.public_overrides.length
      if (cache.synced_at) {
        const dt = new Date(cache.synced_at)
        const timeStr = Number.isNaN(dt.getTime())
          ? ""
          : dt.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
        syncStatusEl.textContent = `Кэш: ${privCount} прив. / ${ovCount} прав.${timeStr ? ` · ${timeStr}` : ""}`
      } else {
        syncStatusEl.textContent = `Кэш: ${privCount} прив. / ${ovCount} прав.`
      }
    }

    if (adminBtn) {
      adminBtn.hidden = adminGroups.length === 0
    }
  })
}

function getLoginDialog(): HTMLDialogElement | null {
  return document.getElementById("scbc-login-dialog") as HTMLDialogElement | null
}

function getAdminDialog(): HTMLDialogElement | null {
  return document.getElementById("scbc-admin-dialog") as HTMLDialogElement | null
}

function openLoginModal() {
  closeAllMenus()
  const dialog = getLoginDialog()
  if (!dialog) return

  const errorEl = dialog.querySelector<HTMLElement>("[data-scbc-login-error]")
  if (errorEl) {
    errorEl.textContent = ""
    errorEl.hidden = true
  }

  if (!dialog.open) {
    dialog.showModal()
  }
}

function setAdminStatus(dialog: HTMLDialogElement, message: string, kind: "info" | "success" | "error") {
  const el = dialog.querySelector<HTMLElement>("[data-scbc-admin-status]")
  if (!el) return
  if (!message) {
    el.textContent = ""
    el.hidden = true
    el.className = "scbc-alert"
    return
  }
  el.textContent = message
  el.hidden = false
  el.className = `scbc-alert${kind === "error" ? " scbc-alert-error" : kind === "success" ? " scbc-alert-success" : ""}`
}

function populateAdminGroupSelect(dialog: HTMLDialogElement, preferredGroup?: string) {
  const select = dialog.querySelector<HTMLSelectElement>("[data-scbc-admin-group-select]")
  const createGroupSection = dialog.querySelector<HTMLElement>("[data-scbc-create-group-section]")
  if (!select) return

  const adminGroups = getAdminGroupIds()
  select.textContent = ""

  for (const gid of adminGroups) {
    const opt = document.createElement("option")
    opt.value = gid
    const meta = groupMeta[gid]
    const prefix = meta && !meta.is_public ? "🔒 " : ""
    opt.textContent = `${prefix}${meta?.name || gid} (${gid})`
    select.appendChild(opt)
  }

  if (preferredGroup && adminGroups.includes(preferredGroup)) {
    activeAdminGroup = preferredGroup
  } else if (!adminGroups.includes(activeAdminGroup)) {
    activeAdminGroup = adminGroups[0] || ""
  }

  select.value = activeAdminGroup

  if (createGroupSection) {
    createGroupSection.hidden = !bridge.isAdmin("public")
  }
}

function normalizeMembersResponse(data: unknown): ScbcMemberItem[] {
  const rawList = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).members)
      ? ((data as Record<string, unknown>).members as unknown[])
      : []

  const members: ScbcMemberItem[] = []
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const username = typeof rec.username === "string" ? rec.username : ""
    if (!username) continue
    const roleRaw = rec.role
    const role: ScbcRole =
      roleRaw === "admin" || roleRaw === "editor" || roleRaw === "viewer" ? roleRaw : "viewer"
    members.push({
      id: typeof rec.id === "number" ? rec.id : undefined,
      user_id: typeof rec.user_id === "number" ? rec.user_id : undefined,
      username,
      display_name:
        typeof rec.display_name === "string" && rec.display_name.trim()
          ? rec.display_name.trim()
          : username,
      role,
    })
  }
  return members
}

async function loadAdminGroupMembers(dialog: HTMLDialogElement, groupId: string) {
  const listEl = dialog.querySelector<HTMLElement>("[data-scbc-admin-members]")
  const countEl = dialog.querySelector<HTMLElement>("[data-scbc-admin-member-count]")
  if (!listEl) return

  if (!groupId) {
    listEl.innerHTML = `<div class="scbc-members-empty">Нет доступных групп для управления.</div>`
    if (countEl) countEl.textContent = ""
    return
  }

  listEl.innerHTML = `<div class="scbc-members-empty">Загрузка участников…</div>`
  if (countEl) countEl.textContent = ""

  try {
    const res = await authFetch(`/api/groups/${encodeURIComponent(groupId)}/members`, {
      method: "GET",
    })
    if (!res.ok) {
      const msg = await extractErrorMessage(res, "Не удалось загрузить список участников.")
      listEl.innerHTML = `<div class="scbc-members-empty">Ошибка загрузки</div>`
      setAdminStatus(dialog, msg, "error")
      return
    }

    const data = await res.json()
    const members = normalizeMembersResponse(data)

    // Populate datalist of existing accounts not yet in this group for 1-click selection
    const existingList = dialog.querySelector<HTMLDataListElement>("[data-scbc-existing-users]")
    if (existingList) {
      existingList.textContent = ""
      const memberSet = new Set(members.map((m) => m.username.toLowerCase()))
      const allUsersRaw =
        data && typeof data === "object" && Array.isArray((data as Record<string, unknown>).all_users)
          ? ((data as Record<string, unknown>).all_users as unknown[])
          : []
      for (const u of allUsersRaw) {
        if (!u || typeof u !== "object") continue
        const rec = u as Record<string, unknown>
        const uname = typeof rec.username === "string" ? rec.username.trim() : ""
        if (!uname || memberSet.has(uname.toLowerCase())) continue
        const dname = typeof rec.display_name === "string" ? rec.display_name.trim() : ""
        const opt = document.createElement("option")
        opt.value = uname
        if (dname && dname !== uname) {
          opt.label = `${dname} (@${uname})`
        }
        existingList.appendChild(opt)
      }
    }

    if (countEl) {
      countEl.textContent = `${members.length} уч.`
    }

    listEl.textContent = ""
    if (members.length === 0) {
      const empty = document.createElement("div")
      empty.className = "scbc-members-empty"
      empty.textContent = "В группе пока нет участников."
      listEl.appendChild(empty)
      return
    }

    for (const member of members) {
      const row = document.createElement("div")
      row.className = "scbc-member-row"

      const info = document.createElement("div")
      info.className = "scbc-member-info"

      const nameEl = document.createElement("span")
      nameEl.className = "scbc-member-name"
      nameEl.textContent = member.display_name

      const handleEl = document.createElement("span")
      handleEl.className = "scbc-member-handle"
      handleEl.textContent = `@${member.username}`

      info.appendChild(nameEl)
      info.appendChild(handleEl)

      const roleSelect = document.createElement("select")
      roleSelect.className = "scbc-select scbc-member-role-select"
      roleSelect.setAttribute("aria-label", `Роль для ${member.username}`)

      const options: Array<{ value: string; label: string }> = [
        { value: "viewer", label: "viewer — Читатель" },
        { value: "editor", label: "editor — Редактор" },
        { value: "admin", label: "admin — Админ" },
        { value: "remove", label: "Удалить из группы" },
      ]

      for (const optDef of options) {
        const opt = document.createElement("option")
        opt.value = optDef.value
        opt.textContent = optDef.label
        if (optDef.value === member.role) {
          opt.selected = true
        }
        roleSelect.appendChild(opt)
      }

      let previousRole: string = member.role
      roleSelect.addEventListener("change", async () => {
        const nextRole = roleSelect.value
        roleSelect.disabled = true
        setAdminStatus(dialog, "", "info")

        try {
          const payload: Record<string, unknown> = {
            username: member.username,
            role: nextRole,
          }
          if (typeof member.user_id === "number") {
            payload.user_id = member.user_id
          } else if (typeof member.id === "number") {
            payload.user_id = member.id
          }

          const updateRes = await authFetch(`/api/groups/${encodeURIComponent(groupId)}/members`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          })

          if (!updateRes.ok) {
            roleSelect.value = previousRole
            const errMsg = await extractErrorMessage(updateRes, "Не удалось обновить роль.")
            setAdminStatus(dialog, errMsg, "error")
            return
          }

          previousRole = nextRole
          setAdminStatus(
            dialog,
            nextRole === "remove"
              ? `Пользователь @${member.username} удалён из группы ${groupId}.`
              : `Роль @${member.username} обновлена на ${nextRole}.`,
            "success",
          )

          if (currentUser && member.username === currentUser.username) {
            if (nextRole === "remove") {
              delete currentUser.groups[groupId]
            } else if (nextRole === "viewer" || nextRole === "editor" || nextRole === "admin") {
              currentUser.groups[groupId] = nextRole
            }
            persistUser()
            updateAuthUi()
            dispatchStateChange("role-updated")
          }

          await loadAdminGroupMembers(dialog, groupId)
        } catch {
          roleSelect.value = previousRole
          setAdminStatus(dialog, "Сетевая ошибка при сохранении роли.", "error")
        } finally {
          roleSelect.disabled = false
        }
      })

      row.appendChild(info)
      row.appendChild(roleSelect)
      listEl.appendChild(row)
    }
  } catch {
    listEl.innerHTML = `<div class="scbc-members-empty">Не удалось связаться с сервером.</div>`
    setAdminStatus(dialog, "Сетевая ошибка при загрузке участников.", "error")
  }
}

async function openAdminModal() {
  closeAllMenus()
  if (!currentUser || getAdminGroupIds().length === 0) return

  const dialog = getAdminDialog()
  if (!dialog) return

  setAdminStatus(dialog, "", "info")
  populateAdminGroupSelect(dialog)

  if (!dialog.open) {
    dialog.showModal()
  }

  if (activeAdminGroup) {
    await loadAdminGroupMembers(dialog, activeAdminGroup)
  }
}

async function handleLoginSubmit(evt: SubmitEvent, dialog: HTMLDialogElement) {
  evt.preventDefault()
  const form = evt.currentTarget as HTMLFormElement
  const submitBtn = form.querySelector<HTMLButtonElement>("[data-scbc-login-submit]")
  const errorEl = form.querySelector<HTMLElement>("[data-scbc-login-error]")

  const formData = new FormData(form)
  const username = String(formData.get("username") || "").trim()
  const password = String(formData.get("password") || "")

  const showErr = (msg: string) => {
    if (errorEl) {
      errorEl.textContent = msg
      errorEl.hidden = false
    }
  }

  if (!username || !password) {
    showErr("Введите логин и пароль.")
    return
  }

  if (errorEl) {
    errorEl.textContent = ""
    errorEl.hidden = true
  }
  if (submitBtn) submitBtn.disabled = true

  try {
    const res = await fetch(buildApiUrl("/api/auth/login"), {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ username, password }),
    })

    if (!res.ok) {
      const msg = await extractErrorMessage(res, "Неверный логин или пароль.")
      showErr(msg)
      return
    }

    const data = (await res.json()) as Record<string, unknown>
    const token = typeof data.access_token === "string" ? data.access_token : null
    const parsedUser = normalizeUser(data.user ?? data)
    if (!token || !parsedUser) {
      showErr("Некорректный ответ сервера авторизации.")
      return
    }

    setAccessToken(token, typeof data.expires_in === "number" ? data.expires_in : undefined)
    if (typeof data.refresh_token === "string" && data.refresh_token) {
      setRefreshTokenFallback(data.refresh_token)
    }

    currentUser = parsedUser
    persistUser()

    if (data.group_meta || data.groups_meta) {
      groupMeta = normalizeGroupMeta(data.group_meta ?? data.groups_meta)
      persistGroupMeta()
    }

    form.reset()
    dialog.close()
    updateAuthUi()
    dispatchStateChange("login")

    // Immediately pull private-group pages & public overrides in background
    void syncFromDaemon()
  } catch {
    showErr("Не удалось подключиться к серверу авторизации.")
  } finally {
    if (submitBtn) submitBtn.disabled = false
  }
}

async function handleLogout() {
  const tokenCopy = accessToken
  const refreshCopy = refreshTokenFallback
  const wasViewingPrivate =
    Boolean(document.body.dataset.scbcPrivateSlug) || Boolean(getPrivateSlugFromHash())

  closeAllMenus()
  getAdminDialog()?.close()
  getLoginDialog()?.close()

  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (tokenCopy) {
      headers["Authorization"] = `Bearer ${tokenCopy}`
    }
    await fetch(buildApiUrl("/api/auth/logout"), {
      method: "POST",
      credentials: "include",
      headers,
      body: refreshCopy ? JSON.stringify({ refresh_token: refreshCopy }) : "{}",
    })
  } catch {
    // proceed with local cleanup even if daemon is unreachable
  }

  clearAllAuthAndCache()
  removePrivateExplorerNodes()
  updateAuthUi()
  dispatchStateChange("logout")

  if (wasViewingPrivate) {
    delete document.body.dataset.scbcPrivateSlug
    delete document.body.dataset.scbcGroup
    const rootUrl = new URL(getSiteRootPath(), window.location.origin)
    if (typeof window.spaNavigate === "function") {
      window.spaNavigate(rootUrl, false)
    } else {
      window.location.assign(rootUrl.href)
    }
  }
}

async function handleAdminAddUserSubmit(evt: SubmitEvent, dialog: HTMLDialogElement) {
  evt.preventDefault()
  const form = evt.currentTarget as HTMLFormElement
  const submitBtn = form.querySelector<HTMLButtonElement>("[data-scbc-admin-user-submit]")
  const groupId = activeAdminGroup
  if (!groupId) return

  const fd = new FormData(form)
  const username = String(fd.get("username") || "").trim()
  const displayName = String(fd.get("display_name") || "").trim()
  const password = String(fd.get("password") || "").trim()
  const role = String(fd.get("role") || "editor")

  if (!username) {
    setAdminStatus(dialog, "Укажите логин пользователя.", "error")
    return
  }

  if (submitBtn) submitBtn.disabled = true
  setAdminStatus(dialog, "", "info")

  try {
    const isExistingFlow = !password
    const endpoint = isExistingFlow
      ? `/api/groups/${encodeURIComponent(groupId)}/members`
      : `/api/groups/${encodeURIComponent(groupId)}/users`

    const body: Record<string, unknown> = isExistingFlow
      ? { username, role }
      : {
          username,
          password,
          role,
          ...(displayName ? { display_name: displayName } : {}),
        }

    const res = await authFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })

    if (!res.ok) {
      if (isExistingFlow && res.status === 404) {
        setAdminStatus(
          dialog,
          `Аккаунт @${username} не найден. Чтобы создать новый аккаунт, укажите пароль (от 4 символов).`,
          "error",
        )
        return
      }
      if (!isExistingFlow && res.status === 409) {
        setAdminStatus(
          dialog,
          `Аккаунт @${username} уже существует. Оставьте поле «Пароль» пустым, чтобы добавить его в эту группу.`,
          "error",
        )
        return
      }
      const msg = await extractErrorMessage(res, "Не удалось добавить или создать пользователя.")
      setAdminStatus(dialog, msg, "error")
      return
    }

    form.reset()
    setAdminStatus(
      dialog,
      isExistingFlow
        ? `Пользователь @${username} добавлен в группу ${groupId} (роль: ${role}).`
        : `Аккаунт @${username} создан и добавлен в группу ${groupId} (роль: ${role}).`,
      "success",
    )
    await loadAdminGroupMembers(dialog, groupId)
  } catch {
    setAdminStatus(dialog, "Сетевая ошибка при добавлении пользователя.", "error")
  } finally {
    if (submitBtn) submitBtn.disabled = false
  }
}

async function handleAdminCreateGroupSubmit(evt: SubmitEvent, dialog: HTMLDialogElement) {
  evt.preventDefault()
  const form = evt.currentTarget as HTMLFormElement
  const submitBtn = form.querySelector<HTMLButtonElement>("[data-scbc-admin-group-submit]")

  const fd = new FormData(form)
  const id = String(fd.get("id") || "")
    .trim()
    .toLowerCase()
  const name = String(fd.get("name") || "").trim()

  if (!id || !name) {
    setAdminStatus(dialog, "Укажите ID и название новой группы.", "error")
    return
  }

  if (!/^[a-z0-9_-]+$/.test(id)) {
    setAdminStatus(dialog, "ID группы может содержать только a-z, 0-9, _ и -.", "error")
    return
  }

  if (submitBtn) submitBtn.disabled = true
  setAdminStatus(dialog, "", "info")

  try {
    const res = await authFetch("/api/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, name }),
    })

    if (!res.ok) {
      const msg = await extractErrorMessage(res, "Не удалось создать группу.")
      setAdminStatus(dialog, msg, "error")
      return
    }

    groupMeta[id] = { name, is_public: false }
    persistGroupMeta()

    if (currentUser) {
      currentUser.groups[id] = "admin"
      persistUser()
    }

    form.reset()
    updateAuthUi()
    populateAdminGroupSelect(dialog, id)
    setAdminStatus(dialog, `Группа «${name}» (${id}) создана.`, "success")
    dispatchStateChange("group-created")
    await loadAdminGroupMembers(dialog, id)
  } catch {
    setAdminStatus(dialog, "Сетевая ошибка при создании группы.", "error")
  } finally {
    if (submitBtn) submitBtn.disabled = false
  }
}

function attachDialogLightDismissFallback(dialog: HTMLDialogElement) {
  const onClose = () => {
    dialog.returnValue = ""
  }
  dialog.addEventListener("close", onClose)
  window.addCleanup(() => dialog.removeEventListener("close", onClose))

  if ("closedBy" in HTMLDialogElement.prototype) return

  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect()
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
  }

  let pressedOutside = false
  const onPointerDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e)
  }
  const onPointerUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) {
      dialog.close()
    }
    pressedOutside = false
  }

  dialog.addEventListener("pointerdown", onPointerDown)
  dialog.addEventListener("pointerup", onPointerUp)
  window.addCleanup(() => {
    dialog.removeEventListener("pointerdown", onPointerDown)
    dialog.removeEventListener("pointerup", onPointerUp)
  })
}

function bindDom() {
  const roots = document.querySelectorAll<HTMLElement>('[data-scbc-auth="root"]')

  roots.forEach((root) => {
    const trigger = root.querySelector<HTMLButtonElement>("[data-scbc-trigger]")
    const menu = root.querySelector<HTMLElement>("[data-scbc-menu]")
    const syncBtn = root.querySelector<HTMLButtonElement>("[data-scbc-sync-btn]")
    const adminBtn = root.querySelector<HTMLButtonElement>("[data-scbc-open-admin]")
    const logoutBtn = root.querySelector<HTMLButtonElement>("[data-scbc-logout-btn]")

    if (trigger) {
      const onTriggerClick = (evt: MouseEvent) => {
        evt.stopPropagation()
        if (!currentUser) {
          openLoginModal()
          return
        }
        if (!menu) return
        const willOpen = menu.hidden
        closeAllMenus()
        if (willOpen) {
          menu.hidden = false
          trigger.setAttribute("aria-expanded", "true")
          positionAccountMenu(root)
        }
      }
      trigger.addEventListener("click", onTriggerClick)
      window.addCleanup(() => trigger.removeEventListener("click", onTriggerClick))
    }

    if (syncBtn) {
      const onSyncClick = async () => {
        syncBtn.disabled = true
        await syncFromDaemon(false)
        syncBtn.disabled = false
      }
      syncBtn.addEventListener("click", onSyncClick)
      window.addCleanup(() => syncBtn.removeEventListener("click", onSyncClick))
    }

    if (adminBtn) {
      const onAdminClick = () => {
        void openAdminModal()
      }
      adminBtn.addEventListener("click", onAdminClick)
      window.addCleanup(() => adminBtn.removeEventListener("click", onAdminClick))
    }

    if (logoutBtn) {
      const onLogoutClick = () => {
        void handleLogout()
      }
      logoutBtn.addEventListener("click", onLogoutClick)
      window.addCleanup(() => logoutBtn.removeEventListener("click", onLogoutClick))
    }
  })

  const loginDialog = getLoginDialog()
  if (loginDialog) {
    attachDialogLightDismissFallback(loginDialog)
    const loginForm = loginDialog.querySelector<HTMLFormElement>("[data-scbc-login-form]")
    if (loginForm) {
      const onSubmit = (e: SubmitEvent) => void handleLoginSubmit(e, loginDialog)
      loginForm.addEventListener("submit", onSubmit)
      window.addCleanup(() => loginForm.removeEventListener("submit", onSubmit))
    }
    loginDialog.querySelectorAll<HTMLButtonElement>("[data-scbc-close-dialog]").forEach((btn) => {
      const onCloseClick = () => loginDialog.close()
      btn.addEventListener("click", onCloseClick)
      window.addCleanup(() => btn.removeEventListener("click", onCloseClick))
    })
  }

  const adminDialog = getAdminDialog()
  if (adminDialog) {
    attachDialogLightDismissFallback(adminDialog)
    adminDialog.querySelectorAll<HTMLButtonElement>("[data-scbc-close-dialog]").forEach((btn) => {
      const onCloseClick = () => adminDialog.close()
      btn.addEventListener("click", onCloseClick)
      window.addCleanup(() => btn.removeEventListener("click", onCloseClick))
    })

    const groupSelect = adminDialog.querySelector<HTMLSelectElement>(
      "[data-scbc-admin-group-select]",
    )
    if (groupSelect) {
      const onGroupChange = () => {
        activeAdminGroup = groupSelect.value
        setAdminStatus(adminDialog, "", "info")
        void loadAdminGroupMembers(adminDialog, activeAdminGroup)
      }
      groupSelect.addEventListener("change", onGroupChange)
      window.addCleanup(() => groupSelect.removeEventListener("change", onGroupChange))
    }

    const userForm = adminDialog.querySelector<HTMLFormElement>("[data-scbc-admin-user-form]")
    if (userForm) {
      const onUserSubmit = (e: SubmitEvent) => void handleAdminAddUserSubmit(e, adminDialog)
      userForm.addEventListener("submit", onUserSubmit)
      window.addCleanup(() => userForm.removeEventListener("submit", onUserSubmit))
    }

    const groupForm = adminDialog.querySelector<HTMLFormElement>("[data-scbc-admin-group-form]")
    if (groupForm) {
      const onGroupSubmit = (e: SubmitEvent) => void handleAdminCreateGroupSubmit(e, adminDialog)
      groupForm.addEventListener("submit", onGroupSubmit)
      window.addCleanup(() => groupForm.removeEventListener("submit", onGroupSubmit))
    }
  }
}

function runSessionBootstrapOnce() {
  if (sessionBootstrapStarted) return
  sessionBootstrapStarted = true

  // Zero-chatter rule: anonymous visitors & valid sessionStorage tokens make ZERO daemon requests
  if (!currentUser) return
  if (isTokenValid()) return

  // Logged-in user with missing/expired access_token in sessionStorage:
  // Refresh once in background, then perform ONE ETag sync
  void (async () => {
    const refreshed = await refreshAccessToken()
    if (refreshed) {
      await syncFromDaemon(false)
    }
  })()
}

function handleNav(navSlug: string) {
  initialNavHandled = true
  bindDom()
  updateAuthUi()
  scheduleExplorerInjection()

  const privateHashSlug = getPrivateSlugFromHash()
  if (privateHashSlug) {
    renderPrivatePageInternal(privateHashSlug, { pushHistory: false, scrollTop: false })
  } else {
    delete document.body.dataset.scbcPrivateSlug
    document.body.dataset.scbcGroup = "public"
    applyPublicOverrideIfCached(navSlug || document.body.dataset.slug || "")
  }

  runSessionBootstrapOnce()
}

const bridge: ScbcAuthBridge = {
  getUser() {
    return currentUser
      ? {
          ...currentUser,
          groups: { ...currentUser.groups },
        }
      : null
  },

  getGroupMeta() {
    return { ...groupMeta }
  },

  getAccessToken() {
    return isTokenValid() ? accessToken : null
  },

  canEdit(group: string) {
    const role = currentUser?.groups?.[group]
    return role === "editor" || role === "admin"
  },

  isAdmin(group: string) {
    return currentUser?.groups?.[group] === "admin"
  },

  getEditableGroups() {
    if (!currentUser) return []
    return Object.entries(currentUser.groups)
      .filter(([, role]) => role === "editor" || role === "admin")
      .map(([gid]) => gid)
  },

  getCachedArticle(slug: string) {
    return findCachedPrivateArticle(slug) ?? findCachedPublicOverride(slug)
  },

  getAllCachedArticles() {
    return [...cache.private_articles, ...cache.public_overrides]
  },

  getCurrentArticleContext() {
    const privateSlug = document.body.dataset.scbcPrivateSlug
    if (privateSlug) {
      const found = findCachedPrivateArticle(privateSlug) ?? findCachedPublicOverride(privateSlug)
      const resolvedGroup = document.body.dataset.scbcGroup || found?.group || ""
      return {
        slug: normalizeSlug(privateSlug),
        group: resolvedGroup || "public",
        isPrivate: !isGroupPublic(resolvedGroup),
      }
    }
    return {
      slug: normalizeSlug(document.body.dataset.slug || "") || "index",
      group: "public",
      isPrivate: false,
    }
  },

  upsertCachedArticle(item: ScbcArticleCacheItem, newEtag?: string) {
    const normalized = normalizeArticleItem(item)
    if (!normalized) return

    const targetIsPublic = isGroupPublic(normalized.group)
    const targetList = targetIsPublic ? cache.public_overrides : cache.private_articles
    const existingIdx = targetList.findIndex(
      (entry) =>
        normalizeSlug(entry.slug) === normalizeSlug(normalized.slug) &&
        entry.group === normalized.group,
    )

    if (existingIdx >= 0) {
      targetList[existingIdx] = normalized
    } else {
      targetList.push(normalized)
    }

    if (targetIsPublic && Array.isArray(cache.deleted_public_slugs)) {
      const ns = normalizeSlug(normalized.slug)
      cache.deleted_public_slugs = cache.deleted_public_slugs.filter(
        (d) => normalizeSlug(d) !== ns,
      )
    }

    cache.synced_at = new Date().toISOString()
    persistCache()

    if (typeof newEtag === "string" && newEtag.trim()) {
      cachedEtag = newEtag.trim()
      persistEtag()
    }

    updateAuthUi()
    scheduleExplorerInjection()

    if (!targetIsPublic) {
      const currentPrivate = document.body.dataset.scbcPrivateSlug
      if (currentPrivate && normalizeSlug(currentPrivate) === normalizeSlug(normalized.slug)) {
        renderPrivatePageInternal(normalized.slug, { pushHistory: false, scrollTop: false })
      }
    } else if (!document.body.dataset.scbcPrivateSlug) {
      const currentPublic = normalizeSlug(document.body.dataset.slug || "") || "index"
      if (currentPublic === normalizeSlug(normalized.slug)) {
        applyPublicOverrideIfCached(currentPublic)
      }
    }

    dispatchStateChange("upsert")
  },

  removeCachedArticle(slug: string, group: string, newEtag?: string) {
    const target = normalizeSlug(slug)
    if (!target) return
    const isPub = isGroupPublic(group)
    if (isPub) {
      cache.public_overrides = cache.public_overrides.filter(
        (item) => normalizeSlug(item.slug) !== target,
      )
      const deleted = new Set((cache.deleted_public_slugs || []).map((s) => normalizeSlug(s)))
      deleted.add(target)
      cache.deleted_public_slugs = [...deleted]
    } else {
      cache.private_articles = cache.private_articles.filter(
        (item) => !(normalizeSlug(item.slug) === target && item.group === group),
      )
    }

    cache.synced_at = new Date().toISOString()
    persistCache()

    if (typeof newEtag === "string" && newEtag.trim()) {
      cachedEtag = newEtag.trim()
      persistEtag()
    }

    updateAuthUi()
    scheduleExplorerInjection()
    dispatchStateChange("delete")
  },

  getDeletedPublicSlugs() {
    return [...(cache.deleted_public_slugs || [])]
  },

  authFetch,

  renderPrivatePage(slug: string) {
    renderPrivatePageInternal(slug, { pushHistory: true, scrollTop: true })
  },

  openLoginModal,
}

// Immediately restore cached state and expose global bridge
restoreFromStorage()
window.scbcAuth = bridge

// Bind global listeners exactly once across the tab lifecycle
if (!window.__SCBC_AUTH_BOUND__) {
  window.__SCBC_AUTH_BOUND__ = true

  // Guard against browser autofill synthetic keydown events with undefined evt.key
  // which otherwise crash Quartz's registerEscapeHandler (o.key.startsWith("Esc")).
  window.addEventListener(
    "keydown",
    (evt: KeyboardEvent) => {
      if (typeof evt.key !== "string") {
        evt.stopImmediatePropagation()
      }
    },
    { capture: true },
  )

  document.addEventListener("nav", (e: CustomEventMap["nav"]) => {
    handleNav(String(e.detail?.url || ""))
  })

  // Delegated click handler for private Explorer & inline links
  document.addEventListener("click", (evt: MouseEvent) => {
    const target = evt.target as Element | null
    if (!target) return

    // Close open account menu if clicking outside
    if (!target.closest('[data-scbc-auth="root"]')) {
      closeAllMenus()
    }

    const privateLink = target.closest<HTMLAnchorElement>(
      `a[data-scbc-private-slug], a[href^="${PRIVATE_HASH_PREFIX}"]`,
    )
    if (!privateLink) return
    if (evt.ctrlKey || evt.metaKey || evt.shiftKey || evt.altKey) return

    const slug =
      privateLink.dataset.scbcPrivateSlug ||
      normalizeSlug(privateLink.getAttribute("href") || "")
    if (!slug) return

    evt.preventDefault()
    evt.stopPropagation()
    renderPrivatePageInternal(slug, { pushHistory: true, scrollTop: true })
  })

  document.addEventListener("keydown", (evt: KeyboardEvent) => {
    if (evt.key === "Escape") {
      closeAllMenus()
    }
  })

  window.addEventListener("hashchange", () => {
    const slug = getPrivateSlugFromHash()
    if (slug) {
      renderPrivatePageInternal(slug, { pushHistory: false, scrollTop: true })
    } else if (document.body.dataset.scbcPrivateSlug) {
      delete document.body.dataset.scbcPrivateSlug
      delete document.body.dataset.scbcGroup
      if (typeof window.spaNavigate === "function") {
        window.spaNavigate(new URL(window.location.href), true)
      } else {
        window.location.reload()
      }
    }
  })

  window.addEventListener("resize", () => {
    document.querySelectorAll<HTMLElement>('[data-scbc-auth="root"]').forEach((root) => {
      positionAccountMenu(root)
    })
  })
}

// Fallback if nav already fired before script attached
queueMicrotask(() => {
  if (!initialNavHandled && document.querySelector('[data-scbc-auth="root"]')) {
    handleNav(document.body.dataset.slug || "")
  }
})
