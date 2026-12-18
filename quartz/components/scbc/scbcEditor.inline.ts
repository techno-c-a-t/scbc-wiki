import type { ContentDetails } from "../../plugins/emitters/contentIndex"
import type { ScbcArticleCacheItem, ScbcAuthBridge } from "./scbcAuth.inline"

declare global {
  interface Window {
    scbcAuth?: ScbcAuthBridge
    __SCBC_EDITOR_BOUND__?: boolean
  }
}

interface EditorState {
  mode: "edit" | "create" | "create-section"
  originalSlug: string
  originalGroup: string
  initialSnapshot: string
  isDirty: boolean
  isSaving: boolean
  isLoading: boolean
  isUploading: boolean
  isDeleting: boolean
  isMoving: boolean
  slugManuallyEdited: boolean
  viewMode: "edit" | "split" | "preview"
  previewTimer: number | null
  toastTimer: number | null
  wikilinkItems: WikilinkOption[]
  wikilinkFiltered: WikilinkOption[]
  wikilinkActiveIdx: number
  savedSelection: { start: number; end: number } | null
}

interface WikilinkOption {
  slug: string
  title: string
  group: string
  isPrivate: boolean
}

const DESKTOP_MQ = "(min-width: 900px)"
const SLUG_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

const CALLOUT_DEFAULTS: Record<string, { label: string; template: string }> = {
  ability: {
    label: "Способность",
    template:
      "> [!ability] Название способности\n> - **Плюс / Механика:** описание эффекта\n> - **Минус:** ограничение",
  },
  profile: {
    label: "Профиль",
    template: "> [!profile] Карточка участника\n> Ключевые детали профиля.",
  },
  quote: {
    label: "Цитата",
    template: "> [!quote] Цитата\n> Текст цитаты.",
  },
  tip: {
    label: "Совет",
    template: "> [!tip] Совет\n> Полезная рекомендация.",
  },
  warning: {
    label: "Внимание",
    template: "> [!warning] Внимание\n> Важное предупреждение.",
  },
  info: {
    label: "Справка",
    template: "> [!info] Справка\n> Дополнительный контекст.",
  },
}

const CALLOUT_FALLBACK_TITLES: Record<string, string> = {
  ability: "Способность",
  profile: "Профиль",
  quote: "Цитата",
  tip: "Совет",
  warning: "Внимание",
  info: "Информация",
  note: "Заметка",
  abstract: "Кратко",
  todo: "Задачи",
  success: "Готово",
  question: "Вопрос",
  failure: "Ошибка",
  danger: "Опасно",
  bug: "Баг",
  example: "Пример",
}

const state: EditorState = {
  mode: "edit",
  originalSlug: "",
  originalGroup: "public",
  initialSnapshot: "",
  isDirty: false,
  isSaving: false,
  isLoading: false,
  isUploading: false,
  isDeleting: false,
  isMoving: false,
  slugManuallyEdited: false,
  viewMode: "split",
  previewTimer: null,
  toastTimer: null,
  wikilinkItems: [],
  wikilinkFiltered: [],
  wikilinkActiveIdx: 0,
  savedSelection: null,
}

const MAX_UPLOAD_RAW_BYTES = 16 * 1024 * 1024

const RU_TRANSLIT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
}

function transliterateToSlug(input: string): string {
  const lower = input.trim().toLowerCase()
  let out = ""
  for (const ch of lower) {
    if (RU_TRANSLIT[ch] !== undefined) {
      out += RU_TRANSLIT[ch]
    } else if (/[a-z0-9]/.test(ch)) {
      out += ch
    } else if (/[\s\-_/.]+/.test(ch)) {
      out += "-"
    }
  }
  return out.replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").slice(0, 64)
}

function getDeleteDialog(root?: HTMLElement | null): HTMLDialogElement | null {
  const host = root ?? getRoot()
  return host?.querySelector<HTMLDialogElement>("[data-scbc-delete-dialog]") ?? null
}

function getMoveDialog(root?: HTMLElement | null): HTMLDialogElement | null {
  const host = root ?? getRoot()
  return host?.querySelector<HTMLDialogElement>("[data-scbc-move-dialog]") ?? null
}

let fallbackContentIndexPromise: Promise<Record<string, ContentDetails>> | null = null

async function getPublicContentIndex(): Promise<Record<string, ContentDetails>> {
  // Quartz defines `const fetchData = fetch(".../static/contentIndex.json")...` as a top-level lexical binding,
  // NOT a property on globalThis/window. Access it directly first, with a cached direct fetch fallback.
  try {
    if (typeof fetchData !== "undefined" && fetchData) {
      const data = (await fetchData) as Record<string, ContentDetails> | null
      if (data && typeof data === "object" && Object.keys(data).length > 0) {
        return data
      }
    }
  } catch {
    // fall through to direct fetch
  }

  if (!fallbackContentIndexPromise) {
    const url = `${getSiteRootPath()}static/contentIndex.json`
    fallbackContentIndexPromise = fetch(url)
      .then((res) => (res.ok ? (res.json() as Promise<Record<string, ContentDetails>>) : {}))
      .catch(() => ({}))
  }
  return fallbackContentIndexPromise
}

function isProtectedRootSlug(slug: string, group: string): boolean {
  const norm = normalizeSlug(slug)
  if (!norm || norm === "index") return true
  if (group !== "public" && (norm === group || norm === `${group}/index`)) return true
  return false
}

let initialNavHandled = false

/* ==========================================================================
   DOM Helpers & Site Root
   ========================================================================== */

function getRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-scbc-editor-root]")
}

function getDialog(root?: HTMLElement | null): HTMLDialogElement | null {
  const host = root ?? getRoot()
  return host?.querySelector<HTMLDialogElement>("[data-scbc-dialog]") ?? null
}

function getSiteRootPath(): string {
  const brandLink = document.querySelector<HTMLAnchorElement>("a.scbc-brand-link")
  const href = brandLink?.getAttribute("href")
  if (href) {
    try {
      const resolved = new URL(href, window.location.href)
      const p = resolved.pathname || "/"
      return p.endsWith("/") ? p : `${p}/`
    } catch {
      // fall back to "/"
    }
  }
  return "/"
}

function normalizeSlug(raw: string): string {
  let s = raw.trim()
  try {
    s = decodeURIComponent(s)
  } catch {
    // keep raw
  }
  return s.replace(/^\/+|\/+$/g, "").replace(/\.md$/i, "")
}

function validateSlugInput(raw: string): { ok: boolean; normalized: string; error?: string } {
  const normalized = normalizeSlug(raw)
  if (!normalized) {
    return { ok: false, normalized: "", error: "Укажите путь (slug), например: members/new-player" }
  }
  const segments = normalized.split("/")
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || !SLUG_SEGMENT_RE.test(seg)) {
      return {
        ok: false,
        normalized,
        error: "Путь должен содержать только ASCII-символы (a-z, 0-9, -, _) и «/» между папками.",
      }
    }
  }
  return { ok: true, normalized }
}

function parseTagsInput(raw: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(",")) {
    const cleaned = part.trim().replace(/^#+/, "")
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned)
      out.push(cleaned)
    }
  }
  return out
}

function formatTagsInput(tags: string[]): string {
  return tags.filter(Boolean).join(", ")
}

function getGroupDisplayName(groupId: string): string {
  const meta = window.scbcAuth?.getGroupMeta?.() ?? {}
  if (meta[groupId]?.name) return meta[groupId].name
  if (groupId === "public") return "Публичная вики"
  if (groupId === "staff") return "Команда SCBC"
  return groupId
}

/* ==========================================================================
   Frontmatter Parsing (Matches SCBC YAML Frontmatter cleanly)
   ========================================================================== */

interface ParsedMarkdown {
  title: string
  tags: string[]
  body: string
}

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim()
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    const inner = trimmed.slice(1, -1)
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\")
    }
    return inner.replace(/''/g, "'")
  }
  return trimmed
}

function parseMarkdownFrontmatter(markdown: string): ParsedMarkdown {
  const text = markdown.replace(/\r\n/g, "\n")
  const match = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) {
    return { title: "", tags: [], body: text }
  }

  const fmBlock = match[1]
  const body = text.slice(match[0].length).replace(/^\n+/, "")
  let title = ""
  const tags: string[] = []
  let inTagsList = false

  for (const rawLine of fmBlock.split("\n")) {
    const line = rawLine.trimEnd()
    if (!line.trim()) continue

    if (inTagsList) {
      const listMatch = line.match(/^\s*-\s+(.+)$/)
      if (listMatch) {
        const val = stripWrappingQuotes(listMatch[1]).replace(/^#+/, "").trim()
        if (val) tags.push(val)
        continue
      } else {
        inTagsList = false
      }
    }

    const titleMatch = line.match(/^title\s*:\s*(.*)$/)
    if (titleMatch) {
      title = stripWrappingQuotes(titleMatch[1])
      continue
    }

    const tagsInlineMatch = line.match(/^tags\s*:\s*(.*)$/)
    if (tagsInlineMatch) {
      const rhs = tagsInlineMatch[1].trim()
      if (!rhs) {
        inTagsList = true
      } else if (rhs.startsWith("[") && rhs.endsWith("]")) {
        const inside = rhs.slice(1, -1)
        for (const item of inside.split(",")) {
          const val = stripWrappingQuotes(item).replace(/^#+/, "").trim()
          if (val) tags.push(val)
        }
      } else {
        const val = stripWrappingQuotes(rhs).replace(/^#+/, "").trim()
        if (val) tags.push(val)
      }
    }
  }

  return { title, tags, body }
}

/* ==========================================================================
   Quartz-Fidelity Client-Side Markdown Renderer (Zero Deps, XSS-Safe)
   ========================================================================== */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function sanitizeUrl(url: string): string | null {
  const trimmed = url.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("#") || trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return trimmed
  }
  try {
    const parsed = new URL(trimmed, window.location.origin)
    if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
      return trimmed
    }
  } catch {
    return null
  }
  return null
}

function resolveAssetSrc(target: string): string {
  const cleaned = target.trim().replace(/^\/+/, "")
  const root = getSiteRootPath()
  if (cleaned.startsWith("assets/")) {
    return `${root}${cleaned}`
  }
  return `${root}assets/${cleaned}`
}

function resolveWikilinkHref(slug: string): { href: string; isPrivate: boolean; dataSlug: string } {
  const clean = normalizeSlug(slug)
  const cached = window.scbcAuth?.getCachedArticle?.(clean)
  if (cached && cached.group !== "public") {
    const encoded = clean
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/")
    return { href: `#private/${encoded}`, isPrivate: true, dataSlug: clean }
  }
  const root = getSiteRootPath()
  return { href: `${root}${clean}`, isPrivate: false, dataSlug: clean }
}

function renderInline(raw: string): string {
  // Extract code spans first so markdown syntax inside code is never transformed
  const codeTokens: string[] = []
  let text = raw.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeTokens.length
    codeTokens.push(`<code>${escapeHtml(code)}</code>`)
    return `\u0000CODE${idx}\u0000`
  })

  // Escape all remaining raw HTML to guarantee zero XSS
  text = escapeHtml(text)

  // Embedded images: ![[assets/...]] or ![[assets/...|alt]]
  text = text.replace(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, rawTarget: string, rawAlt?: string) => {
    const target = rawTarget.trim()
    const alt = (rawAlt ?? target.split("/").pop() ?? "").trim()
    const src = escapeHtml(resolveAssetSrc(target))
    return `<img src="${src}" alt="${alt}" loading="lazy" />`
  })

  // Markdown images: ![alt](url)
  text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_m, alt: string, rawUrl: string) => {
    const unescapedUrl = rawUrl.replace(/&amp;/g, "&")
    const safe = sanitizeUrl(unescapedUrl)
    if (!safe) return alt
    const src = safe.startsWith("assets/") ? resolveAssetSrc(safe) : safe
    return `<img src="${escapeHtml(src)}" alt="${alt}" loading="lazy" />`
  })

  // Wikilinks: [[slug|Alias]] or [[slug]]
  text = text.replace(/\[\[([^\]|#]+)(#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_m, rawSlug: string, hash = "", alias?: string) => {
    const slug = rawSlug.trim()
    const display = (alias ?? slug.split("/").pop() ?? slug).trim()
    const info = resolveWikilinkHref(slug)
    const fullHref = escapeHtml(`${info.href}${hash}`)
    const extraAttr = info.isPrivate
      ? ` data-scbc-private-slug="${escapeHtml(info.dataSlug)}" data-router-ignore=""`
      : ` data-slug="${escapeHtml(info.dataSlug)}"`
    return `<a href="${fullHref}" class="internal"${extraAttr}>${display}</a>`
  })

  // Standard markdown links: [label](url)
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawUrl: string) => {
    const unescapedUrl = rawUrl.replace(/&amp;/g, "&")
    const safe = sanitizeUrl(unescapedUrl)
    if (!safe) return label
    const isExt = /^https?:\/\//i.test(safe)
    const attrs = isExt
      ? ` class="external" target="_blank" rel="noopener noreferrer"`
      : ` class="internal"`
    return `<a href="${escapeHtml(safe)}"${attrs}>${label}</a>`
  })

  // Bold + italic, bold, italic, strikethrough, highlight
  text = text.replace(/\*\*\*([^\n*]+?)\*\*\*/g, "<strong><em>$1</em></strong>")
  text = text.replace(/\*\*([^\n*]+?)\*\*/g, "<strong>$1</strong>")
  text = text.replace(/__([^\n_]+?)__/g, "<strong>$1</strong>")
  text = text.replace(/(?<!\*)\*([^\n*]+?)\*(?!\*)/g, "<em>$1</em>")
  text = text.replace(/(?<![\w])_([^\n_]+?)_(?![\w])/g, "<em>$1</em>")
  text = text.replace(/~~([^\n~]+?)~~/g, "<del>$1</del>")
  text = text.replace(/==([^\n=]+?)==/g, '<mark class="text-highlight">$1</mark>')

  // Restore inline code spans
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idxStr: string) => {
    return codeTokens[Number(idxStr)] ?? ""
  })

  return text
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1)
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1)
  return trimmed.split("|").map((cell) => cell.trim())
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes("-")) return false
  const cells = splitTableRow(trimmed)
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c))
}

function renderBlocks(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")
  const html: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i++
      continue
    }

    // Fenced code block (``` or ~~~)
    const fenceMatch = line.match(/^\s*(```+|~~~+)\s*([A-Za-z0-9_-]*)\s*$/)
    if (fenceMatch) {
      const fence = fenceMatch[1]
      const lang = fenceMatch[2] || ""
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : ""
      html.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre>`)
      continue
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      html.push("<hr />")
      i++
      continue
    }

    // ATX Headings (# .. ######)
    const headingMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (headingMatch) {
      const level = headingMatch[1].length
      html.push(`<h${level}>${renderInline(headingMatch[2])}</h${level}>`)
      i++
      continue
    }

    // Blockquote / Obsidian Callout
    if (/^\s*>/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""))
        i++
      }

      const firstLine = quoteLines[0] ?? ""
      const calloutMatch = firstLine.match(/^\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+(.*))?$/)
      if (calloutMatch) {
        const rawType = calloutMatch[1].toLowerCase()
        const foldChar = calloutMatch[2] || ""
        const customTitle = (calloutMatch[3] || "").trim()
        const titleText =
          customTitle ||
          CALLOUT_FALLBACK_TITLES[rawType] ||
          rawType.charAt(0).toUpperCase() + rawType.slice(1)
        const innerMd = quoteLines.slice(1).join("\n")
        const innerHtml = innerMd.trim() ? renderBlocks(innerMd) : ""
        const classes = ["callout", rawType]
        if (foldChar) classes.push("is-collapsible")
        if (foldChar === "-") classes.push("is-collapsed")
        const foldIcon = foldChar ? `<div class="fold-callout-icon"></div>` : ""

        html.push(
          `<blockquote class="${escapeHtml(classes.join(" "))}" data-callout="${escapeHtml(rawType)}" data-callout-fold="${escapeHtml(foldChar)}">` +
            `<div class="callout-title">` +
            `<div class="callout-icon"></div>` +
            `<div class="callout-title-inner"><p>${renderInline(titleText)}</p></div>` +
            `${foldIcon}` +
            `</div>` +
            (innerHtml ? `<div class="callout-content">${innerHtml}</div>` : "") +
            `</blockquote>`,
        )
      } else {
        html.push(`<blockquote>${renderBlocks(quoteLines.join("\n"))}</blockquote>`)
      }
      continue
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = splitTableRow(line)
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        bodyRows.push(splitTableRow(lines[i]))
        i++
      }

      const thead = `<thead><tr>${headerCells.map((c) => `<th>${renderInline(c)}</th>`).join("")}</tr></thead>`
      const tbody =
        bodyRows.length > 0
          ? `<tbody>${bodyRows
              .map((row) => `<tr>${headerCells.map((_h, idx) => `<td>${renderInline(row[idx] ?? "")}</td>`).join("")}</tr>`)
              .join("")}</tbody>`
          : ""
      html.push(`<div class="table-container"><table>${thead}${tbody}</table></div>`)
      continue
    }

    // Unordered list (-, *, +)
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*[-*+]\s+/, "")
        const taskMatch = content.match(/^\[( |x|X)\]\s+(.*)$/)
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x" ? " checked" : ""
          items.push(
            `<li><input type="checkbox" disabled${checked} /> ${renderInline(taskMatch[2])}</li>`,
          )
        } else {
          items.push(`<li>${renderInline(content)}</li>`)
        }
        i++
      }
      html.push(`<ul>${items.join("")}</ul>`)
      continue
    }

    // Ordered list (1. )
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\s*\d+\.\s+/, "")
        items.push(`<li>${renderInline(content)}</li>`)
        i++
      }
      html.push(`<ol>${items.join("")}</ol>`)
      continue
    }

    // Paragraph (collect consecutive non-block lines)
    const paraLines: string[] = []
    while (i < lines.length) {
      const cur = lines[i]
      if (
        !cur.trim() ||
        /^\s*(```+|~~~+)/.test(cur) ||
        /^\s*#{1,6}\s+/.test(cur) ||
        /^\s*>/.test(cur) ||
        /^\s*[-*+]\s+/.test(cur) ||
        /^\s*\d+\.\s+/.test(cur) ||
        /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(cur) ||
        (cur.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break
      }
      paraLines.push(cur)
      i++
    }
    html.push(`<p>${paraLines.map((l) => renderInline(l)).join("<br />")}</p>`)
  }

  return html.join("\n")
}

function renderMarkdownPreview(title: string, tags: string[], body: string): string {
  const parts: string[] = []
  if (title.trim()) {
    parts.push(`<h1 class="scbc-preview-title">${escapeHtml(title.trim())}</h1>`)
  }
  if (tags.length > 0) {
    parts.push(
      `<ul class="scbc-preview-tags">${tags
        .map((t) => `<li class="scbc-preview-tag">${escapeHtml(t)}</li>`)
        .join("")}</ul>`,
    )
  }
  const renderedBody = renderBlocks(body)
  if (renderedBody.trim()) {
    parts.push(renderedBody)
  } else {
    parts.push(`<p class="scbc-preview-empty">Начните писать, чтобы увидеть предпросмотр статьи…</p>`)
  }
  return parts.join("\n")
}

/* ==========================================================================
   Contextual Action Bar Synchronization
   ========================================================================== */

function updateActionBar() {
  const root = getRoot()
  if (!root) return

  const bar = root.querySelector<HTMLElement>("[data-scbc-bar]")
  const badge = root.querySelector<HTMLElement>("[data-scbc-group-badge]")
  const badgeLabel = root.querySelector<HTMLElement>("[data-scbc-group-label]")
  const actionsWrap = root.querySelector<HTMLElement>("[data-scbc-actions]")
  const editBtn = root.querySelector<HTMLButtonElement>("[data-scbc-edit]")
  const newBtn = root.querySelector<HTMLButtonElement>("[data-scbc-new]")
  const newSectionBtn = root.querySelector<HTMLButtonElement>("[data-scbc-new-section]")
  const moveBtn = root.querySelector<HTMLButtonElement>("[data-scbc-move]")
  const deleteBtn = root.querySelector<HTMLButtonElement>("[data-scbc-delete]")
  if (!bar) return

  const auth = window.scbcAuth
  if (!auth || !auth.getUser()) {
    bar.hidden = true
    return
  }

  const ctx = auth.getCurrentArticleContext()
  const editableGroups = auth.getEditableGroups()
  const canEditCurrent = Boolean(ctx.group && auth.canEdit(ctx.group))
  const canCreateNew = editableGroups.length > 0
  const canMutateCurrent = canEditCurrent && !isProtectedRootSlug(ctx.slug, ctx.group)

  const showGroupBadge = ctx.isPrivate && Boolean(ctx.group)
  if (badge && badgeLabel) {
    badge.hidden = !showGroupBadge
    if (showGroupBadge) {
      badgeLabel.textContent = getGroupDisplayName(ctx.group)
    }
  }

  if (editBtn) editBtn.hidden = !canEditCurrent
  if (newBtn) newBtn.hidden = !canCreateNew
  if (newSectionBtn) newSectionBtn.hidden = !canCreateNew
  if (moveBtn) moveBtn.hidden = !canMutateCurrent
  if (deleteBtn) deleteBtn.hidden = !canMutateCurrent
  if (actionsWrap) actionsWrap.hidden = !canEditCurrent && !canCreateNew

  bar.hidden = !showGroupBadge && !canEditCurrent && !canCreateNew
}

/* ==========================================================================
   Editor Modal State, Dirty Tracking & View Modes
   ========================================================================== */

function getFormValues(dialog: HTMLDialogElement) {
  const titleEl = dialog.querySelector<HTMLInputElement>("[data-scbc-title]")
  const slugEl = dialog.querySelector<HTMLInputElement>("[data-scbc-slug]")
  const groupEl = dialog.querySelector<HTMLSelectElement>("[data-scbc-group]")
  const parentEl = dialog.querySelector<HTMLSelectElement>("[data-scbc-parent]")
  const tagsEl = dialog.querySelector<HTMLInputElement>("[data-scbc-tags]")
  const bodyEl = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  const commitEl = dialog.querySelector<HTMLInputElement>("[data-scbc-commit]")

  return {
    title: titleEl?.value ?? "",
    slug: slugEl?.value ?? "",
    group: groupEl?.value ?? "public",
    parent: parentEl?.value ?? "",
    tagsRaw: tagsEl?.value ?? "",
    body: bodyEl?.value ?? "",
    commitMessage: commitEl?.value ?? "",
  }
}

function buildSnapshot(dialog: HTMLDialogElement): string {
  const v = getFormValues(dialog)
  return JSON.stringify([v.title, v.slug, v.group, v.parent, v.tagsRaw, v.body])
}

function setDirty(dialog: HTMLDialogElement, dirty: boolean) {
  state.isDirty = dirty
  const badge = dialog.querySelector<HTMLElement>("[data-scbc-dirty]")
  if (badge) {
    badge.classList.toggle("is-dirty", dirty)
  }
  if (dirty) {
    dialog.setAttribute("closedby", "none")
  } else {
    dialog.setAttribute("closedby", "closerequest")
    hideDiscardConfirm(dialog)
  }
}

function refreshDirtyState(dialog: HTMLDialogElement) {
  const now = buildSnapshot(dialog)
  setDirty(dialog, now !== state.initialSnapshot)
}

function updateStats(dialog: HTMLDialogElement) {
  const bodyEl = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  const statsEl = dialog.querySelector<HTMLElement>("[data-scbc-stats]")
  if (!bodyEl || !statsEl) return

  const text = bodyEl.value
  const chars = text.length
  const words = text.trim() ? text.trim().split(/\s+/).length : 0
  statsEl.textContent = `${words} слов · ${chars} симв.`
}

function updateFmMobileSummary(dialog: HTMLDialogElement) {
  const summaryEl = dialog.querySelector<HTMLElement>("[data-scbc-fm-summary]")
  if (!summaryEl) return
  const v = getFormValues(dialog)
  const parts = [v.title.trim() || "Без заголовка"]
  if (v.slug.trim()) parts.push(v.slug.trim())
  summaryEl.textContent = parts.join(" · ")
}

function updatePreviewNow(dialog: HTMLDialogElement) {
  const previewEl = dialog.querySelector<HTMLElement>("[data-scbc-preview]")
  if (!previewEl) return
  const v = getFormValues(dialog)
  const tags = parseTagsInput(v.tagsRaw)
  previewEl.innerHTML = renderMarkdownPreview(v.title, tags, v.body)

  // Make preview callouts foldable interactively too
  previewEl.querySelectorAll<HTMLElement>(".callout.is-collapsible > .callout-title").forEach((hdr) => {
    hdr.addEventListener("click", () => {
      hdr.parentElement?.classList.toggle("is-collapsed")
    })
  })
}

function schedulePreviewUpdate(dialog: HTMLDialogElement) {
  if (state.viewMode === "edit") return
  if (state.viewMode === "split" && window.innerWidth < 900) return
  if (state.previewTimer !== null) {
    window.clearTimeout(state.previewTimer)
  }
  state.previewTimer = window.setTimeout(() => {
    state.previewTimer = null
    updatePreviewNow(dialog)
  }, 90)
}

function setAlert(dialog: HTMLDialogElement, message: string | null) {
  const alertEl = dialog.querySelector<HTMLElement>("[data-scbc-alert]")
  const textEl = dialog.querySelector<HTMLElement>("[data-scbc-alert-text]")
  if (!alertEl || !textEl) return

  if (!message) {
    alertEl.hidden = true
    textEl.textContent = ""
  } else {
    textEl.textContent = message
    alertEl.hidden = false
  }
}

function announceStatus(dialog: HTMLDialogElement, message: string) {
  const statusEl = dialog.querySelector<HTMLElement>("[data-scbc-status]")
  if (statusEl) {
    statusEl.textContent = ""
    window.requestAnimationFrame(() => {
      statusEl.textContent = message
    })
  }
}

function showToast(message: string) {
  const root = getRoot()
  const toast = root?.querySelector<HTMLElement>("[data-scbc-toast]")
  const text = root?.querySelector<HTMLElement>("[data-scbc-toast-text]")
  if (!toast || !text) return

  if (state.toastTimer !== null) {
    window.clearTimeout(state.toastTimer)
  }
  text.textContent = message
  toast.hidden = false
  state.toastTimer = window.setTimeout(() => {
    toast.hidden = true
    state.toastTimer = null
  }, 4600)
}

function setViewMode(dialog: HTMLDialogElement, mode: "edit" | "split" | "preview") {
  const isDesktop = window.matchMedia(DESKTOP_MQ).matches
  const resolvedMode = !isDesktop && mode === "split" ? "edit" : mode
  state.viewMode = resolvedMode

  const workspace = dialog.querySelector<HTMLElement>("[data-scbc-workspace]")
  if (workspace) {
    workspace.dataset.view = resolvedMode
  }

  dialog.querySelectorAll<HTMLButtonElement>("[data-view-mode]").forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.dataset.viewMode === resolvedMode ? "true" : "false")
  })

  if (resolvedMode === "preview" || resolvedMode === "split") {
    updatePreviewNow(dialog)
  }
}

function setLoading(dialog: HTMLDialogElement, loading: boolean) {
  state.isLoading = loading
  const overlay = dialog.querySelector<HTMLElement>("[data-scbc-loading]")
  const saveBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-save]")
  if (overlay) overlay.hidden = !loading
  if (saveBtn) saveBtn.disabled = loading || state.isSaving
}

function setSaving(dialog: HTMLDialogElement, saving: boolean) {
  state.isSaving = saving
  const saveBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-save]")
  const spinner = dialog.querySelector<HTMLElement>("[data-scbc-save-spinner]")
  const label = dialog.querySelector<HTMLElement>("[data-scbc-save-label]")
  if (saveBtn) saveBtn.disabled = saving || state.isLoading
  if (spinner) spinner.hidden = !saving
  if (label) label.textContent = saving ? "Сохранение…" : "Сохранить"
}

function showDiscardConfirm(dialog: HTMLDialogElement) {
  const bar = dialog.querySelector<HTMLElement>("[data-scbc-discard-bar]")
  const keepBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-discard-keep]")
  if (!bar) return
  bar.classList.add("is-open")
  bar.setAttribute("aria-hidden", "false")
  // Put focus on the safe action (Продолжить правку) per Modern Web Guidance
  keepBtn?.focus()
}

function hideDiscardConfirm(dialog: HTMLDialogElement) {
  const bar = dialog.querySelector<HTMLElement>("[data-scbc-discard-bar]")
  if (!bar) return
  bar.classList.remove("is-open")
  bar.setAttribute("aria-hidden", "true")
}

function requestCloseEditor(dialog: HTMLDialogElement) {
  closePickers(dialog)
  if (state.isSaving) return
  if (state.isDirty) {
    showDiscardConfirm(dialog)
    return
  }
  dialog.close("cancel")
}

function forceCloseEditor(dialog: HTMLDialogElement) {
  closePickers(dialog)
  setDirty(dialog, false)
  dialog.close("discard")
}

/* ==========================================================================
   Frontmatter Controls Setup
   ========================================================================== */

function populateGroupSelect(dialog: HTMLDialogElement, selectedGroup: string, locked: boolean) {
  const select = dialog.querySelector<HTMLSelectElement>("[data-scbc-group]")
  if (!select) return

  const editable = window.scbcAuth?.getEditableGroups?.() ?? []
  const groups = new Set<string>(editable)
  if (selectedGroup) groups.add(selectedGroup)

  select.textContent = ""
  const sorted = [...groups].sort((a, b) => {
    if (a === "public") return -1
    if (b === "public") return 1
    return getGroupDisplayName(a).localeCompare(getGroupDisplayName(b), "ru")
  })

  for (const gid of sorted) {
    const opt = document.createElement("option")
    opt.value = gid
    opt.textContent =
      gid === "public" ? `${getGroupDisplayName(gid)} (public)` : `🔒 ${getGroupDisplayName(gid)} (${gid})`
    if (gid === selectedGroup) opt.selected = true
    select.appendChild(opt)
  }

  select.disabled = locked
}

async function collectSectionsForGroup(group: string): Promise<{ path: string; label: string }[]> {
  const sections = new Map<string, string>()
  const deleted = new Set(
    (window.scbcAuth?.getDeletedPublicSlugs?.() ?? []).map((s) => normalizeSlug(s)),
  )

  const registerSlug = (rawSlug: string, title?: string) => {
    const clean = normalizeSlug(rawSlug)
    if (!clean || clean === "index" || clean.startsWith("tags/")) return
    if (group === "public" && deleted.has(clean)) return
    const parts = clean.split("/")
    // If this is a folder index (e.g. shows/scbc-games/index), register the folder itself with its title
    if (parts[parts.length - 1] === "index" && parts.length >= 2) {
      const folder = parts.slice(0, -1).join("/")
      sections.set(folder, title && title.trim() ? `${folder} — ${title.trim()}` : folder)
    }
    // Register all ancestor directories
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join("/")
      if (!sections.has(prefix)) {
        sections.set(prefix, prefix)
      }
    }
  }

  if (group === "public") {
    try {
      const index = await getPublicContentIndex()
      for (const [slug, details] of Object.entries(index || {})) {
        registerSlug(slug, details?.title)
      }
    } catch {
      // ignore contentIndex failure
    }

    // Fallback: also inspect rendered static Explorer folders in DOM
    document
      .querySelectorAll<HTMLElement>(".explorer-content .folder-container[data-folderpath]")
      .forEach((el) => {
        const rawPath = normalizeSlug(el.dataset.folderpath || "")
        if (!rawPath || rawPath.startsWith("scbc-private/")) return
        const titleText = el.querySelector<HTMLElement>(".folder-title")?.textContent?.trim() || ""
        if (!sections.has(rawPath)) {
          sections.set(rawPath, titleText ? `${rawPath} — ${titleText}` : rawPath)
        }
      })
  }

  const cached = window.scbcAuth?.getAllCachedArticles?.() ?? []
  for (const item of cached) {
    if (item.group !== group) continue
    registerSlug(item.slug, item.title)
  }

  if (group !== "public" && !sections.has(group)) {
    sections.set(group, `${group} — ${getGroupDisplayName(group)}`)
  }

  const result: { path: string; label: string }[] = []
  if (group === "public") {
    result.push({ path: "", label: "Корень (/)" })
  }
  const sortedKeys = [...sections.keys()].sort((a, b) => a.localeCompare(b, "ru"))
  for (const key of sortedKeys) {
    result.push({ path: key, label: sections.get(key) || key })
  }
  return result
}

async function populateParentSelect(
  dialog: HTMLDialogElement,
  group: string,
  preferredParent = "",
) {
  const field = dialog.querySelector<HTMLElement>("[data-scbc-parent-field]")
  const select = dialog.querySelector<HTMLSelectElement>("[data-scbc-parent]")
  if (!field || !select) return

  if (state.mode === "edit") {
    field.hidden = true
    return
  }

  field.hidden = false
  const items = await collectSectionsForGroup(group)
  select.textContent = ""
  for (const item of items) {
    const opt = document.createElement("option")
    opt.value = item.path
    opt.textContent = item.label
    select.appendChild(opt)
  }

  const prefClean = normalizeSlug(preferredParent)
  const hasPreferred = items.some((it) => it.path === prefClean)
  if (hasPreferred) {
    select.value = prefClean
  } else if (group !== "public" && items.some((it) => it.path === group)) {
    select.value = group
  } else if (items.length > 0) {
    select.value = items[0].path
  }
  updateSlugHint(dialog)
  if (!state.isDirty) {
    state.initialSnapshot = buildSnapshot(dialog)
  }
}

function composeTargetSlug(dialog: HTMLDialogElement): { ok: boolean; slug: string; error?: string } {
  const v = getFormValues(dialog)
  const raw = v.slug.trim()
  if (!raw) {
    return { ok: false, slug: "", error: "Укажите путь (slug) латиницей." }
  }
  const check = validateSlugInput(raw)
  if (!check.ok) {
    return { ok: false, slug: "", error: check.error || "Некорректный путь (slug)." }
  }

  let composed = check.normalized
  if (state.mode !== "edit") {
    const parent = normalizeSlug(v.parent)
    if (parent && !composed.startsWith(`${parent}/`)) {
      composed = `${parent}/${composed}`
    }
    if (v.group !== "public" && !composed.startsWith(`${v.group}/`)) {
      composed = `${v.group}/${composed}`
    }
    if (state.mode === "create-section" && !composed.endsWith("/index")) {
      composed = `${composed}/index`
    }
  } else if (v.group !== "public" && !composed.startsWith(`${v.group}/`)) {
    composed = `${v.group}/${composed}`
  }

  return { ok: true, slug: composed }
}

function updateSlugHint(dialog: HTMLDialogElement) {
  const slugEl = dialog.querySelector<HTMLInputElement>("[data-scbc-slug]")
  const hintEl = dialog.querySelector<HTMLElement>("[data-scbc-slug-hint]")
  if (!slugEl || !hintEl) return

  if (state.mode === "edit") {
    slugEl.classList.remove("is-invalid")
    hintEl.classList.remove("is-error")
    hintEl.textContent = "Только чтение"
    return
  }

  const raw = slugEl.value.trim()
  if (!raw) {
    slugEl.classList.remove("is-invalid")
    hintEl.classList.remove("is-error")
    hintEl.textContent =
      state.mode === "create-section" ? "например: guides" : "автотранслит из заголовка"
    return
  }

  const composed = composeTargetSlug(dialog)
  if (!composed.ok) {
    slugEl.classList.add("is-invalid")
    hintEl.classList.add("is-error")
    hintEl.textContent = "Только a-z, 0-9, -, _ и /"
  } else {
    slugEl.classList.remove("is-invalid")
    hintEl.classList.remove("is-error")
    hintEl.textContent = `→ ${composed.slug}.md`
  }
}

/* ==========================================================================
   Opening Editor (Edit Existing vs Create Article vs Create Section)
   ========================================================================== */

async function extractErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as Record<string, unknown>
    if (typeof data.error === "string" && data.error.trim()) return data.error.trim()
    if (typeof data.message === "string" && data.message.trim()) return data.message.trim()
  } catch {
    // non-JSON body
  }
  return `${fallback} (HTTP ${res.status})`
}

function applyFieldsToDialog(
  dialog: HTMLDialogElement,
  opts: {
    mode: "edit" | "create" | "create-section"
    title: string
    slug: string
    group: string
    tags: string[]
    body: string
    preferredParent?: string
  },
) {
  const modePill = dialog.querySelector<HTMLElement>("[data-scbc-mode-pill]")
  const heading = dialog.querySelector<HTMLElement>("[data-scbc-modal-title]")
  const titleEl = dialog.querySelector<HTMLInputElement>("[data-scbc-title]")
  const slugEl = dialog.querySelector<HTMLInputElement>("[data-scbc-slug]")
  const tagsEl = dialog.querySelector<HTMLInputElement>("[data-scbc-tags]")
  const bodyEl = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  const commitEl = dialog.querySelector<HTMLInputElement>("[data-scbc-commit]")
  const fmPanel = dialog.querySelector<HTMLElement>("[data-scbc-fm-panel]")
  const fmToggle = dialog.querySelector<HTMLButtonElement>("[data-scbc-fm-toggle]")
  const parentField = dialog.querySelector<HTMLElement>("[data-scbc-parent-field]")

  state.mode = opts.mode
  state.originalSlug = opts.slug
  state.originalGroup = opts.group
  state.slugManuallyEdited = opts.mode === "edit"

  if (modePill) {
    modePill.textContent =
      opts.mode === "create-section"
        ? "Новый раздел"
        : opts.mode === "create"
          ? "Новая статья"
          : "Редактирование"
  }
  if (heading) {
    heading.textContent =
      opts.mode === "create-section"
        ? "Создать раздел / подраздел"
        : opts.mode === "create"
          ? "Создать статью"
          : opts.title.trim() || opts.slug || "Редактирование статьи"
  }

  if (titleEl) {
    titleEl.value = opts.title
    titleEl.placeholder =
      opts.mode === "create-section" ? "Название раздела (например: Гайды)" : "Название статьи"
  }
  if (slugEl) {
    slugEl.value = opts.slug
    slugEl.readOnly = opts.mode === "edit"
    slugEl.placeholder = opts.mode === "create-section" ? "guides" : "new-article"
  }
  populateGroupSelect(dialog, opts.group, opts.mode === "edit")
  if (parentField) {
    parentField.hidden = opts.mode === "edit"
  }
  if (opts.mode !== "edit") {
    void populateParentSelect(dialog, opts.group, opts.preferredParent || "")
  }
  if (tagsEl) tagsEl.value = formatTagsInput(opts.tags)
  if (bodyEl) bodyEl.value = opts.body
  if (commitEl) commitEl.value = ""

  // Expand metadata panel automatically when creating a new page/section; collapse on edit to maximize writing area
  if (fmPanel && fmToggle) {
    const expandMeta = opts.mode !== "edit"
    fmPanel.classList.toggle("is-collapsed-mobile", !expandMeta)
    fmToggle.setAttribute("aria-expanded", expandMeta ? "true" : "false")
  }

  setAlert(dialog, null)
  hideDiscardConfirm(dialog)
  updateSlugHint(dialog)
  updateFmMobileSummary(dialog)
  updateStats(dialog)
  updatePreviewNow(dialog)

  state.initialSnapshot = buildSnapshot(dialog)
  setDirty(dialog, false)
}

async function openEditModal() {
  const auth = window.scbcAuth
  const dialog = getDialog()
  if (!auth || !dialog) return

  const ctx = auth.getCurrentArticleContext()
  if (!auth.canEdit(ctx.group)) return

  const isDesktop = window.matchMedia(DESKTOP_MQ).matches
  setViewMode(dialog, isDesktop ? "split" : "edit")

  // Fast path: article already in cache (all private articles + recently edited public overrides) -> ZERO network call!
  const cached = auth.getCachedArticle(ctx.slug)
  if (cached && cached.group === ctx.group && typeof cached.markdown === "string") {
    const parsed = parseMarkdownFrontmatter(cached.markdown)
    applyFieldsToDialog(dialog, {
      mode: "edit",
      title: parsed.title || cached.title || ctx.slug,
      slug: cached.slug,
      group: cached.group,
      tags: parsed.tags.length > 0 ? parsed.tags : cached.tags ?? [],
      body: parsed.body,
    })

    if (!dialog.open) dialog.showModal()
    dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")?.focus()
    return
  }

  // Fallback for unedited public articles: open modal immediately and fetch real Markdown source
  const domTitle = document.querySelector<HTMLElement>("h1.article-title")?.textContent?.trim() || ctx.slug
  applyFieldsToDialog(dialog, {
    mode: "edit",
    title: domTitle,
    slug: ctx.slug,
    group: ctx.group,
    tags: [],
    body: "",
  })

  if (!dialog.open) dialog.showModal()
  setLoading(dialog, true)

  try {
    const res = await auth.authFetch(
      `/api/articles/source?slug=${encodeURIComponent(ctx.slug)}&group=${encodeURIComponent(ctx.group)}`,
      { method: "GET" },
    )
    if (!res.ok) {
      const errMsg = await extractErrorMessage(res, "Не удалось загрузить исходный Markdown статьи.")
      setAlert(dialog, errMsg)
      return
    }

    const data = (await res.json()) as Record<string, unknown>
    let title = typeof data.title === "string" ? data.title : domTitle
    let tags = Array.isArray(data.tags) ? data.tags.map(String) : []
    let body = typeof data.body === "string" ? data.body : ""
    const resolvedSlug = typeof data.slug === "string" && data.slug ? data.slug : ctx.slug

    if (!body && typeof data.raw_markdown === "string") {
      const parsed = parseMarkdownFrontmatter(data.raw_markdown)
      if (!title) title = parsed.title
      if (tags.length === 0) tags = parsed.tags
      body = parsed.body
    }

    applyFieldsToDialog(dialog, {
      mode: "edit",
      title,
      slug: resolvedSlug,
      group: ctx.group,
      tags,
      body,
    })
    dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")?.focus()
  } catch {
    setAlert(dialog, "Сетевая ошибка при загрузке исходника статьи.")
  } finally {
    setLoading(dialog, false)
  }
}

function inferCurrentSectionPath(slug: string, group: string): string {
  const clean = normalizeSlug(slug)
  if (!clean || clean === "index") return group === "public" ? "" : group
  if (clean.endsWith("/index")) return clean.slice(0, -6)
  const parts = clean.split("/")
  if (parts.length > 1) return parts.slice(0, -1).join("/")
  return group === "public" ? "" : group
}

function openCreateModal(kind: "article" | "section" = "article") {
  const auth = window.scbcAuth
  const dialog = getDialog()
  if (!auth || !dialog) return

  const editableGroups = auth.getEditableGroups()
  if (editableGroups.length === 0) return

  const ctx = auth.getCurrentArticleContext()
  const defaultGroup = auth.canEdit(ctx.group) ? ctx.group : editableGroups[0]
  const preferredParent = inferCurrentSectionPath(ctx.slug, defaultGroup)

  const isDesktop = window.matchMedia(DESKTOP_MQ).matches
  setViewMode(dialog, isDesktop ? "split" : "edit")

  applyFieldsToDialog(dialog, {
    mode: kind === "section" ? "create-section" : "create",
    title: "",
    slug: "",
    group: defaultGroup,
    tags: [],
    body: kind === "section" ? "Описание нового раздела.\n" : "",
    preferredParent,
  })

  if (!dialog.open) dialog.showModal()
  dialog.querySelector<HTMLInputElement>("[data-scbc-title]")?.focus()
}

/* ==========================================================================
   Saving Article (POST /api/articles/save)
   ========================================================================== */

function updateCurrentPageDomAfterSave(savedItem: ScbcArticleCacheItem) {
  const h1 = document.querySelector<HTMLElement>("h1.article-title")
  if (h1) {
    h1.textContent = savedItem.title
  }

  const articleEl =
    document.querySelector<HTMLElement>(".center > article") ??
    document.querySelector<HTMLElement>("article.popover-hint") ??
    document.querySelector<HTMLElement>("article")

  if (articleEl && savedItem.html) {
    articleEl.innerHTML = savedItem.html
  }

  const tagList = document.querySelector<HTMLUListElement>("ul.tags")
  if (tagList) {
    tagList.textContent = ""
    const rootPath = getSiteRootPath()
    for (const tag of savedItem.tags) {
      const li = document.createElement("li")
      const a = document.createElement("a")
      a.className = "internal tag-link"
      a.href = `${rootPath}tags/${encodeURIComponent(tag)}`
      a.textContent = tag
      li.appendChild(a)
      tagList.appendChild(li)
    }
  }
}

async function handleSave(dialog: HTMLDialogElement) {
  const auth = window.scbcAuth
  if (!auth || state.isSaving || state.isLoading) return

  setAlert(dialog, null)
  const v = getFormValues(dialog)
  const title = v.title.trim()
  const group = v.group.trim()
  const tags = parseTagsInput(v.tagsRaw)
  const body = v.body
  const commitMessage = v.commitMessage.trim()

  if (!title) {
    setAlert(dialog, "Укажите заголовок статьи.")
    dialog.querySelector<HTMLInputElement>("[data-scbc-title]")?.focus()
    return
  }

  const slugCheck = composeTargetSlug(dialog)
  if (!slugCheck.ok) {
    setAlert(dialog, slugCheck.error || "Некорректный путь (slug).")
    dialog.querySelector<HTMLInputElement>("[data-scbc-slug]")?.focus()
    return
  }

  if (!group || !auth.canEdit(group)) {
    setAlert(dialog, "У вас нет прав на редактирование выбранной группы доступа.")
    return
  }

  const finalSlug = slugCheck.slug
  const finalBody =
    !body.trim() && state.mode === "create-section" ? `Раздел **${title}**.\n` : body

  setSaving(dialog, true)

  try {
    const res = await auth.authFetch("/api/articles/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: finalSlug,
        group,
        title,
        tags,
        body: finalBody,
        commit_message: commitMessage,
      }),
    })

    if (!res.ok) {
      const errMsg = await extractErrorMessage(res, "Не удалось сохранить статью.")
      setAlert(dialog, errMsg)
      announceStatus(dialog, `Ошибка сохранения: ${errMsg}`)
      return
    }

    const data = (await res.json()) as Record<string, unknown>
    const savedSlug = typeof data.slug === "string" && data.slug ? data.slug : finalSlug
    const savedGroup = typeof data.group === "string" && data.group ? data.group : group
    const savedTitle = typeof data.title === "string" && data.title ? data.title : title
    const savedTags = Array.isArray(data.tags) ? data.tags.map(String) : tags
    const savedMarkdown =
      typeof data.markdown === "string"
        ? data.markdown
        : `---\ntitle: ${JSON.stringify(savedTitle)}\n---\n\n${body}`
    const savedHtml =
      typeof data.html === "string" && data.html.trim() ? data.html : renderBlocks(body)
    const savedUpdatedAt =
      typeof data.updated_at === "string" ? data.updated_at : new Date().toISOString()
    const newEtag = typeof data.etag === "string" ? data.etag : undefined
    const commitSha = typeof data.commit_sha === "string" ? data.commit_sha.trim() : ""

    const savedItem: ScbcArticleCacheItem = {
      slug: savedSlug,
      group: savedGroup,
      title: savedTitle,
      tags: savedTags,
      markdown: savedMarkdown,
      html: savedHtml,
      updated_at: savedUpdatedAt,
    }

    // Update scbcAuth cache first
    auth.upsertCachedArticle(savedItem, newEtag)

    // Update live DOM or navigate to newly created page
    const ctx = auth.getCurrentArticleContext()
    const isSamePage =
      normalizeSlug(ctx.slug) === normalizeSlug(savedSlug) && ctx.group === savedGroup

    if (isSamePage) {
      updateCurrentPageDomAfterSave(savedItem)
    } else if (savedGroup !== "public" || state.mode !== "edit") {
      // Render immediately from cache via #private/<slug> so newly created public pages/sections work before Quartz rebuilds
      auth.renderPrivatePage(savedSlug)
    } else {
      const targetUrl = new URL(`${getSiteRootPath()}${savedSlug}`, window.location.origin)
      if (typeof window.spaNavigate === "function") {
        window.spaNavigate(targetUrl, false)
      } else {
        window.location.assign(targetUrl.href)
      }
    }

    setDirty(dialog, false)
    dialog.close("saved")

    const shortSha = commitSha ? commitSha.slice(0, 7) : ""
    showToast(shortSha ? `Сохранено · commit ${shortSha}` : "Сохранено")
  } catch {
    setAlert(dialog, "Сетевая ошибка при сохранении. Проверьте соединение с сервером.")
  } finally {
    setSaving(dialog, false)
  }
}

/* ==========================================================================
   Markdown Toolbar Actions & Selection / Undo-Friendly Text Insertion
   ========================================================================== */

function replaceRangePreservingUndo(
  textarea: HTMLTextAreaElement,
  start: number,
  end: number,
  replacement: string,
  selectStart: number,
  selectEnd: number,
) {
  textarea.focus()
  textarea.setSelectionRange(start, end)

  // Prefer execCommand("insertText") so native browser undo (Ctrl+Z) stays intact
  let usedExec = false
  try {
    if (typeof document.execCommand === "function") {
      usedExec = document.execCommand("insertText", false, replacement)
    }
  } catch {
    usedExec = false
  }

  if (!usedExec) {
    textarea.setRangeText(replacement, start, end, "end")
    textarea.dispatchEvent(new Event("input", { bubbles: true }))
  }

  textarea.setSelectionRange(selectStart, selectEnd)
}

function wrapSelection(
  textarea: HTMLTextAreaElement,
  prefix: string,
  suffix: string,
  placeholder: string,
) {
  const start = textarea.selectionStart
  const end = textarea.selectionEnd
  const selected = textarea.value.slice(start, end)

  // Toggle off if already wrapped
  if (
    selected.length > 0 &&
    start >= prefix.length &&
    textarea.value.slice(start - prefix.length, start) === prefix &&
    textarea.value.slice(end, end + suffix.length) === suffix
  ) {
    replaceRangePreservingUndo(
      textarea,
      start - prefix.length,
      end + suffix.length,
      selected,
      start - prefix.length,
      start - prefix.length + selected.length,
    )
    return
  }

  const content = selected || placeholder
  const replacement = `${prefix}${content}${suffix}`
  const selStart = start + prefix.length
  const selEnd = selStart + content.length
  replaceRangePreservingUndo(textarea, start, end, replacement, selStart, selEnd)
}

function prefixSelectedLines(textarea: HTMLTextAreaElement, prefix: string, placeholder: string) {
  const val = textarea.value
  const start = textarea.selectionStart
  const end = textarea.selectionEnd

  const lineStart = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1
  const rawLineEnd = val.indexOf("\n", end)
  const lineEnd = rawLineEnd === -1 ? val.length : rawLineEnd
  const block = val.slice(lineStart, lineEnd)

  if (!block.trim()) {
    const replacement = `${prefix}${placeholder}`
    replaceRangePreservingUndo(
      textarea,
      lineStart,
      lineEnd,
      replacement,
      lineStart + prefix.length,
      lineStart + replacement.length,
    )
    return
  }

  const lines = block.split("\n")
  const transformed = lines
    .map((line) => {
      if (prefix.startsWith("#")) {
        return `${prefix}${line.replace(/^#{1,6}\s+/, "")}`
      }
      return line.startsWith(prefix) ? line : `${prefix}${line}`
    })
    .join("\n")

  replaceRangePreservingUndo(
    textarea,
    lineStart,
    lineEnd,
    transformed,
    lineStart,
    lineStart + transformed.length,
  )
}

function insertBlockSnippet(textarea: HTMLTextAreaElement, snippet: string) {
  const val = textarea.value
  const start = textarea.selectionStart
  const end = textarea.selectionEnd
  const needsLeadNewline = start > 0 && !val.slice(0, start).endsWith("\n\n")
  const lead = start === 0 ? "" : needsLeadNewline ? (val[start - 1] === "\n" ? "\n" : "\n\n") : ""
  const trail = end < val.length && val[end] !== "\n" ? "\n\n" : "\n"
  const full = `${lead}${snippet}${trail}`
  const cursor = start + lead.length + snippet.length
  replaceRangePreservingUndo(textarea, start, end, full, cursor, cursor)
}

/* ==========================================================================
   Image Upload (POST /api/assets/upload) & Article Deletion (POST /api/articles/delete)
   ========================================================================== */

async function handleImageUpload(dialog: HTMLDialogElement, file: File) {
  const auth = window.scbcAuth
  const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  const imgBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-image-btn]")
  const imgLabel = dialog.querySelector<HTMLElement>("[data-scbc-image-label]")
  if (!auth || !textarea || state.isUploading) return

  setAlert(dialog, null)

  if (!file || file.size === 0) {
    setAlert(dialog, "Выбран пустой файл изображения.")
    return
  }
  if (file.size > MAX_UPLOAD_RAW_BYTES) {
    setAlert(
      dialog,
      `Файл слишком большой (${(file.size / (1024 * 1024)).toFixed(1)} МБ). Лимит до сжатия — 16 МБ.`,
    )
    return
  }
  if (file.type && !/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
    setAlert(dialog, "Поддерживаются только изображения PNG, JPEG, WebP или GIF.")
    return
  }

  const v = getFormValues(dialog)
  const group = v.group || "public"
  const composed = composeTargetSlug(dialog)
  const slugHint = composed.ok ? composed.slug : v.parent || state.originalSlug || "_general"

  state.isUploading = true
  if (imgBtn) imgBtn.disabled = true
  if (imgLabel) imgLabel.textContent = "Загрузка…"

  try {
    const fd = new FormData()
    fd.append("group", group)
    fd.append("slug", slugHint)
    fd.append("file", file, file.name || "image.png")

    const res = await auth.authFetch("/api/assets/upload", {
      method: "POST",
      body: fd,
    })

    if (!res.ok) {
      const errMsg = await extractErrorMessage(res, "Не удалось загрузить изображение.")
      setAlert(dialog, errMsg)
      announceStatus(dialog, `Ошибка загрузки: ${errMsg}`)
      return
    }

    const data = (await res.json()) as Record<string, unknown>
    const snippet =
      typeof data.markdown === "string" && data.markdown
        ? data.markdown
        : typeof data.path === "string"
          ? `![[${data.path}]]`
          : ""
    if (!snippet) {
      setAlert(dialog, "Сервер не вернул путь загруженного изображения.")
      return
    }

    insertBlockSnippet(textarea, snippet)
    updateStats(dialog)
    refreshDirtyState(dialog)
    updatePreviewNow(dialog)

    const w = typeof data.width === "number" ? data.width : 0
    const h = typeof data.height === "number" ? data.height : 0
    const kb = typeof data.size_bytes === "number" ? Math.max(1, Math.round(data.size_bytes / 1024)) : 0
    const dedup = data.deduplicated === true
    showToast(
      dedup
        ? `Вставлено из архива (${w}×${h} · ${kb} КБ)`
        : `Фото загружено (${w}×${h} · ${kb} КБ)`,
    )
  } catch {
    setAlert(dialog, "Сетевая ошибка при загрузке изображения.")
  } finally {
    state.isUploading = false
    if (imgBtn) imgBtn.disabled = false
    if (imgLabel) imgLabel.textContent = "Фото"
  }
}

function setDeleteError(dlg: HTMLDialogElement, msg: string | null) {
  const box = dlg.querySelector<HTMLElement>("[data-scbc-delete-error]")
  const txt = dlg.querySelector<HTMLElement>("[data-scbc-delete-error-text]")
  if (!box || !txt) return
  if (!msg) {
    box.hidden = true
    txt.textContent = ""
  } else {
    txt.textContent = msg
    box.hidden = false
  }
}

function openDeleteModal() {
  const auth = window.scbcAuth
  const dlg = getDeleteDialog()
  if (!auth || !dlg) return

  const ctx = auth.getCurrentArticleContext()
  if (!auth.canEdit(ctx.group) || isProtectedRootSlug(ctx.slug, ctx.group)) return

  const targetEl = dlg.querySelector<HTMLElement>("[data-scbc-delete-target]")
  const descEl = dlg.querySelector<HTMLElement>("[data-scbc-delete-desc]")
  const reasonEl = dlg.querySelector<HTMLInputElement>("[data-scbc-delete-reason]")
  const confirmBtn = dlg.querySelector<HTMLButtonElement>("[data-scbc-delete-confirm]")

  const domTitle = document.querySelector<HTMLElement>("h1.article-title")?.textContent?.trim() || ctx.slug
  if (descEl) {
    descEl.textContent = `Страница «${domTitle}» будет удалена коммитом в Git-репозитории (${getGroupDisplayName(ctx.group)}).`
  }
  if (targetEl) {
    targetEl.textContent = `${ctx.group} / ${ctx.slug}.md`
  }
  if (reasonEl) reasonEl.value = ""
  if (confirmBtn) {
    confirmBtn.disabled = false
    confirmBtn.textContent = "Удалить"
  }
  setDeleteError(dlg, null)
  if (!dlg.open) dlg.showModal()
}

async function handleConfirmDelete(dlg: HTMLDialogElement) {
  const auth = window.scbcAuth
  if (!auth || state.isDeleting) return

  const ctx = auth.getCurrentArticleContext()
  if (!auth.canEdit(ctx.group) || isProtectedRootSlug(ctx.slug, ctx.group)) return

  const reasonEl = dlg.querySelector<HTMLInputElement>("[data-scbc-delete-reason]")
  const confirmBtn = dlg.querySelector<HTMLButtonElement>("[data-scbc-delete-confirm]")

  state.isDeleting = true
  setDeleteError(dlg, null)
  if (confirmBtn) {
    confirmBtn.disabled = true
    confirmBtn.textContent = "Удаление…"
  }

  try {
    const res = await auth.authFetch("/api/articles/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: ctx.slug,
        group: ctx.group,
        commit_message: reasonEl?.value.trim() || "",
      }),
    })

    if (!res.ok) {
      const errMsg = await extractErrorMessage(res, "Не удалось удалить страницу.")
      setDeleteError(dlg, errMsg)
      return
    }

    const data = (await res.json()) as Record<string, unknown>
    const deletedSlug = typeof data.slug === "string" && data.slug ? data.slug : ctx.slug
    const newEtag = typeof data.etag === "string" ? data.etag : undefined
    const commitSha = typeof data.commit_sha === "string" ? data.commit_sha.trim() : ""

    auth.removeCachedArticle(deletedSlug, ctx.group, newEtag)
    dlg.close("deleted")

    const shortSha = commitSha ? commitSha.slice(0, 7) : ""
    showToast(shortSha ? `Удалено · commit ${shortSha}` : "Страница удалена")

    if (ctx.group !== "public") {
      auth.renderPrivatePage(`${ctx.group}/index`)
    } else {
      const homeUrl = new URL(getSiteRootPath(), window.location.origin)
      if (document.body.dataset.scbcPrivateSlug) {
        delete document.body.dataset.scbcPrivateSlug
        delete document.body.dataset.scbcGroup
      }
      if (typeof window.spaNavigate === "function") {
        window.spaNavigate(homeUrl, false)
      } else {
        window.location.assign(homeUrl.href)
      }
    }
  } catch {
    setDeleteError(dlg, "Сетевая ошибка при удалении страницы.")
  } finally {
    state.isDeleting = false
    if (confirmBtn) {
      confirmBtn.disabled = false
      confirmBtn.textContent = "Удалить"
    }
  }
}

/* ==========================================================================
   Article Move / Rename Modal (POST /api/articles/move)
   ========================================================================== */

let moveSourceContext: { group: string; slug: string } = { group: "public", slug: "" }

function setMoveError(dlg: HTMLDialogElement, msg: string | null) {
  const box = dlg.querySelector<HTMLElement>("[data-scbc-move-error]")
  const txt = dlg.querySelector<HTMLElement>("[data-scbc-move-error-text]")
  if (!box || !txt) return
  if (!msg) {
    box.hidden = true
    txt.textContent = ""
  } else {
    txt.textContent = msg
    box.hidden = false
  }
}

function populateMoveGroupSelect(dlg: HTMLDialogElement, selectedGroup: string) {
  const select = dlg.querySelector<HTMLSelectElement>("[data-scbc-move-group]")
  if (!select) return

  const editable = window.scbcAuth?.getEditableGroups?.() ?? []
  const groups = new Set<string>(editable)
  if (selectedGroup) groups.add(selectedGroup)

  const sorted = [...groups].sort((a, b) => {
    if (a === "public") return -1
    if (b === "public") return 1
    return getGroupDisplayName(a).localeCompare(getGroupDisplayName(b), "ru")
  })

  select.textContent = ""
  for (const gid of sorted) {
    const opt = document.createElement("option")
    opt.value = gid
    opt.textContent =
      gid === "public" ? `${getGroupDisplayName(gid)} (public)` : `🔒 ${getGroupDisplayName(gid)} (${gid})`
    if (gid === selectedGroup) opt.selected = true
    select.appendChild(opt)
  }
}

async function populateMoveParentSelect(
  dlg: HTMLDialogElement,
  group: string,
  preferredParent: string,
) {
  const select = dlg.querySelector<HTMLSelectElement>("[data-scbc-move-parent]")
  if (!select) return

  const items = await collectSectionsForGroup(group)
  select.textContent = ""
  for (const item of items) {
    const opt = document.createElement("option")
    opt.value = item.path
    opt.textContent = item.label
    select.appendChild(opt)
  }

  const prefClean = normalizeSlug(preferredParent)
  if (items.some((it) => it.path === prefClean)) {
    select.value = prefClean
  } else if (group !== "public" && items.some((it) => it.path === group)) {
    select.value = group
  } else if (items.length > 0) {
    select.value = items[0].path
  }
  updateMovePreview(dlg)
}

function composeMoveTarget(dlg: HTMLDialogElement): {
  ok: boolean
  toGroup: string
  toSlug: string
  error?: string
} {
  const groupEl = dlg.querySelector<HTMLSelectElement>("[data-scbc-move-group]")
  const parentEl = dlg.querySelector<HTMLSelectElement>("[data-scbc-move-parent]")
  const slugEl = dlg.querySelector<HTMLInputElement>("[data-scbc-move-slug]")

  const toGroup = (groupEl?.value || moveSourceContext.group || "public").trim()
  const parent = normalizeSlug(parentEl?.value || "")
  const rawSlug = (slugEl?.value || "").trim()

  if (!rawSlug) {
    return { ok: false, toGroup, toSlug: "", error: "Укажите имя файла (slug) латиницей." }
  }
  const check = validateSlugInput(rawSlug)
  if (!check.ok) {
    return { ok: false, toGroup, toSlug: "", error: check.error || "Некорректный slug." }
  }

  let composed = check.normalized
  if (parent && !composed.startsWith(`${parent}/`)) {
    composed = `${parent}/${composed}`
  }
  if (toGroup !== "public" && !composed.startsWith(`${toGroup}/`)) {
    composed = `${toGroup}/${composed}`
  }

  if (toGroup === moveSourceContext.group && composed === normalizeSlug(moveSourceContext.slug)) {
    return { ok: false, toGroup, toSlug: composed, error: "Новый путь совпадает с текущим." }
  }

  if (isProtectedRootSlug(composed, toGroup)) {
    return { ok: false, toGroup, toSlug: composed, error: "Нельзя перезаписать корневую страницу." }
  }

  return { ok: true, toGroup, toSlug: composed }
}

function updateMovePreview(dlg: HTMLDialogElement) {
  const previewEl = dlg.querySelector<HTMLElement>("[data-scbc-move-preview]")
  const slugEl = dlg.querySelector<HTMLInputElement>("[data-scbc-move-slug]")
  const confirmBtn = dlg.querySelector<HTMLButtonElement>("[data-scbc-move-confirm]")
  if (!previewEl) return

  const target = composeMoveTarget(dlg)
  if (!target.ok) {
    previewEl.textContent = target.error || "Некорректный путь"
    previewEl.classList.add("is-invalid")
    slugEl?.classList.toggle("is-invalid", Boolean(slugEl.value.trim()) && target.toSlug === "")
    if (confirmBtn && !state.isMoving) confirmBtn.disabled = true
  } else {
    previewEl.textContent = `${target.toGroup} / ${target.toSlug}.md`
    previewEl.classList.remove("is-invalid")
    slugEl?.classList.remove("is-invalid")
    if (confirmBtn && !state.isMoving) confirmBtn.disabled = false
  }
}

function splitSlugForMove(slug: string, group: string): { parent: string; leaf: string } {
  const clean = normalizeSlug(slug)
  const parts = clean.split("/")
  if (parts.length <= 1) {
    return { parent: group === "public" ? "" : group, leaf: clean }
  }
  if (parts[parts.length - 1] === "index" && parts.length >= 2) {
    // Empty section index (e.g. shows/old-sub/index -> parent "shows", leaf "old-sub/index")
    const parentParts = parts.slice(0, -2)
    return {
      parent: parentParts.join("/") || (group === "public" ? "" : group),
      leaf: parts.slice(-2).join("/"),
    }
  }
  return {
    parent: parts.slice(0, -1).join("/"),
    leaf: parts[parts.length - 1],
  }
}

function openMoveModal() {
  const auth = window.scbcAuth
  const dlg = getMoveDialog()
  if (!auth || !dlg) return

  const ctx = auth.getCurrentArticleContext()
  if (!auth.canEdit(ctx.group) || isProtectedRootSlug(ctx.slug, ctx.group)) return

  moveSourceContext = { group: ctx.group, slug: normalizeSlug(ctx.slug) }

  const fromEl = dlg.querySelector<HTMLElement>("[data-scbc-move-from]")
  const slugEl = dlg.querySelector<HTMLInputElement>("[data-scbc-move-slug]")
  const reasonEl = dlg.querySelector<HTMLInputElement>("[data-scbc-move-reason]")
  const confirmBtn = dlg.querySelector<HTMLButtonElement>("[data-scbc-move-confirm]")

  if (fromEl) {
    fromEl.textContent = `${ctx.group} / ${moveSourceContext.slug}.md`
  }

  const { parent, leaf } = splitSlugForMove(moveSourceContext.slug, ctx.group)
  if (slugEl) slugEl.value = leaf
  if (reasonEl) reasonEl.value = ""
  if (confirmBtn) {
    confirmBtn.textContent = "Переместить"
  }

  populateMoveGroupSelect(dlg, ctx.group)
  setMoveError(dlg, null)
  void populateMoveParentSelect(dlg, ctx.group, parent)
  updateMovePreview(dlg)

  if (!dlg.open) dlg.showModal()
  dlg.querySelector<HTMLSelectElement>("[data-scbc-move-parent]")?.focus()
}

async function handleConfirmMove(dlg: HTMLDialogElement) {
  const auth = window.scbcAuth
  if (!auth || state.isMoving) return

  const target = composeMoveTarget(dlg)
  if (!target.ok) {
    setMoveError(dlg, target.error || "Проверьте новый путь статьи.")
    return
  }

  const reasonEl = dlg.querySelector<HTMLInputElement>("[data-scbc-move-reason]")
  const confirmBtn = dlg.querySelector<HTMLButtonElement>("[data-scbc-move-confirm]")

  state.isMoving = true
  setMoveError(dlg, null)
  if (confirmBtn) {
    confirmBtn.disabled = true
    confirmBtn.textContent = "Перемещение…"
  }

  try {
    const res = await auth.authFetch("/api/articles/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        from_group: moveSourceContext.group,
        from_slug: moveSourceContext.slug,
        to_group: target.toGroup,
        to_slug: target.toSlug,
        commit_message: reasonEl?.value.trim() || "",
      }),
    })

    if (!res.ok) {
      const errMsg = await extractErrorMessage(res, "Не удалось переместить статью.")
      setMoveError(dlg, errMsg)
      return
    }

    const data = (await res.json()) as Record<string, unknown>
    const fromGroup = typeof data.from_group === "string" ? data.from_group : moveSourceContext.group
    const fromSlug = typeof data.from_slug === "string" ? data.from_slug : moveSourceContext.slug
    const toGroup = typeof data.to_group === "string" ? data.to_group : target.toGroup
    const toSlug = typeof data.to_slug === "string" ? data.to_slug : target.toSlug
    const newEtag = typeof data.etag === "string" ? data.etag : undefined
    const commitSha = typeof data.commit_sha === "string" ? data.commit_sha.trim() : ""

    const artRaw = (data.article && typeof data.article === "object"
      ? data.article
      : null) as Record<string, unknown> | null

    const movedArticle: ScbcArticleCacheItem = {
      slug: toSlug,
      group: toGroup,
      title: (typeof artRaw?.title === "string" && artRaw.title) || toSlug,
      tags: Array.isArray(artRaw?.tags) ? artRaw.tags.map(String) : [],
      markdown: typeof artRaw?.markdown === "string" ? artRaw.markdown : "",
      html: typeof artRaw?.html === "string" ? artRaw.html : "",
      updated_at:
        typeof artRaw?.updated_at === "string" ? artRaw.updated_at : new Date().toISOString(),
    }

    auth.removeCachedArticle(fromSlug, fromGroup, newEtag)
    auth.upsertCachedArticle(movedArticle, newEtag)

    dlg.close("moved")

    const shortSha = commitSha ? commitSha.slice(0, 7) : ""
    showToast(shortSha ? `Перемещено → ${toSlug} · ${shortSha}` : `Перемещено → ${toSlug}`)

    // Render moved article immediately from cache (works for both private and newly-moved public pages before rebuild)
    auth.renderPrivatePage(toSlug)
  } catch {
    setMoveError(dlg, "Сетевая ошибка при перемещении статьи.")
  } finally {
    state.isMoving = false
    if (confirmBtn) {
      confirmBtn.textContent = "Переместить"
    }
    updateMovePreview(dlg)
  }
}

function handleToolbarCommand(dialog: HTMLDialogElement, cmd: string, triggerBtn?: HTMLElement) {
  const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  if (!textarea) return

  if (cmd === "wikilink") {
    void toggleWikilinkPicker(dialog, triggerBtn)
    return
  }
  if (cmd === "callout-menu") {
    toggleCalloutPicker(dialog, triggerBtn)
    return
  }
  if (cmd === "image") {
    closePickers(dialog)
    const input = dialog.querySelector<HTMLInputElement>("[data-scbc-image-input]")
    if (input) {
      input.value = ""
      input.click()
    }
    return
  }

  closePickers(dialog)

  switch (cmd) {
    case "h2":
      prefixSelectedLines(textarea, "## ", "Заголовок раздела")
      break
    case "h3":
      prefixSelectedLines(textarea, "### ", "Подраздел")
      break
    case "bold":
      wrapSelection(textarea, "**", "**", "жирный текст")
      break
    case "italic":
      wrapSelection(textarea, "*", "*", "курсив")
      break
    case "code": {
      const selected = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)
      if (selected.includes("\n")) {
        wrapSelection(textarea, "```\n", "\n```", "код")
      } else {
        wrapSelection(textarea, "`", "`", "код")
      }
      break
    }
    case "list":
      prefixSelectedLines(textarea, "- ", "Пункт списка")
      break
    case "table":
      insertBlockSnippet(
        textarea,
        "| Колонка 1 | Колонка 2 |\n| --- | --- |\n| Значение 1 | Значение 2 |",
      )
      break
  }

  updateStats(dialog)
  refreshDirtyState(dialog)
  schedulePreviewUpdate(dialog)
}

/* ==========================================================================
   Anchored Toolbar Pickers (Wikilink Search + Callout Dropdown)
   ========================================================================== */

function positionPickerNearButton(dialog: HTMLDialogElement, picker: HTMLElement, btn?: HTMLElement) {
  const wrap = dialog.querySelector<HTMLElement>("[data-scbc-toolbar-wrap]")
  if (!wrap || !btn) return

  const wrapRect = wrap.getBoundingClientRect()
  const btnRect = btn.getBoundingClientRect()
  const pickerWidth = picker.offsetWidth || 320
  const maxLeft = Math.max(8, wrapRect.width - pickerWidth - 8)
  const rawLeft = btnRect.left - wrapRect.left
  const clampedLeft = Math.max(8, Math.min(rawLeft, maxLeft))
  picker.style.left = `${clampedLeft}px`
}

function closePickers(dialog: HTMLDialogElement) {
  const wlPicker = dialog.querySelector<HTMLElement>("[data-scbc-wikilink-picker]")
  const coPicker = dialog.querySelector<HTMLElement>("[data-scbc-callout-picker]")
  const wlBtn = dialog.querySelector<HTMLButtonElement>('[data-cmd="wikilink"]')
  const coBtn = dialog.querySelector<HTMLButtonElement>('[data-cmd="callout-menu"]')

  if (wlPicker) wlPicker.hidden = true
  if (coPicker) coPicker.hidden = true
  wlBtn?.setAttribute("aria-expanded", "false")
  coBtn?.setAttribute("aria-expanded", "false")
}

async function loadWikilinkOptions(): Promise<WikilinkOption[]> {
  const bySlug = new Map<string, WikilinkOption>()

  // 1. Public pages from Quartz contentIndex (fetchData / static JSON fallback)
  try {
    const indexData = await getPublicContentIndex()
    if (indexData && typeof indexData === "object") {
      for (const [slug, details] of Object.entries(indexData)) {
        const clean = normalizeSlug(slug)
        if (!clean || clean.startsWith("tags/")) continue
        bySlug.set(clean, {
          slug: clean,
          title: details?.title?.trim() || clean,
          group: "public",
          isPrivate: false,
        })
      }
    }
  } catch {
    // ignore if contentIndex unavailable
  }

  // 2. Cached private articles + public overrides from scbcAuth
  const cached = window.scbcAuth?.getAllCachedArticles?.() ?? []
  for (const item of cached) {
    const clean = normalizeSlug(item.slug)
    if (!clean) continue
    bySlug.set(clean, {
      slug: clean,
      title: item.title?.trim() || clean,
      group: item.group,
      isPrivate: item.group !== "public",
    })
  }

  return [...bySlug.values()].sort((a, b) =>
    a.title.localeCompare(b.title, "ru", { numeric: true, sensitivity: "base" }),
  )
}

function renderWikilinkResults(dialog: HTMLDialogElement, query: string) {
  const listEl = dialog.querySelector<HTMLElement>("[data-scbc-wikilink-list]")
  if (!listEl) return

  const q = query.trim().toLowerCase()
  const filtered = q
    ? state.wikilinkItems.filter(
        (item) =>
          item.title.toLowerCase().includes(q) ||
          item.slug.toLowerCase().includes(q) ||
          item.group.toLowerCase().includes(q),
      )
    : state.wikilinkItems

  state.wikilinkFiltered = filtered.slice(0, 40)
  state.wikilinkActiveIdx = 0
  listEl.textContent = ""

  if (state.wikilinkFiltered.length === 0) {
    const empty = document.createElement("li")
    empty.className = "scbc-picker-empty"
    empty.textContent = "Статьи не найдены"
    listEl.appendChild(empty)
    return
  }

  state.wikilinkFiltered.forEach((item, idx) => {
    const li = document.createElement("li")
    li.setAttribute("role", "option")
    li.setAttribute("aria-selected", idx === 0 ? "true" : "false")

    const btn = document.createElement("button")
    btn.type = "button"
    btn.className = `scbc-picker-item${idx === 0 ? " is-active" : ""}`
    btn.dataset.wlIdx = String(idx)

    const top = document.createElement("span")
    top.className = "scbc-picker-item-top"

    const titleSpan = document.createElement("span")
    titleSpan.textContent = item.title
    top.appendChild(titleSpan)

    if (item.isPrivate) {
      const lock = document.createElement("span")
      lock.className = "scbc-picker-lock"
      lock.textContent = `🔒 ${item.group}`
      top.appendChild(lock)
    }

    const slugSpan = document.createElement("span")
    slugSpan.className = "scbc-picker-item-slug"
    slugSpan.textContent = item.slug

    btn.appendChild(top)
    btn.appendChild(slugSpan)
    btn.addEventListener("click", () => insertWikilinkOption(dialog, item))
    li.appendChild(btn)
    listEl.appendChild(li)
  })
}

function updateWikilinkActiveHighlight(dialog: HTMLDialogElement) {
  const listEl = dialog.querySelector<HTMLElement>("[data-scbc-wikilink-list]")
  if (!listEl) return
  const buttons = listEl.querySelectorAll<HTMLButtonElement>(".scbc-picker-item")
  buttons.forEach((btn, idx) => {
    const active = idx === state.wikilinkActiveIdx
    btn.classList.toggle("is-active", active)
    btn.parentElement?.setAttribute("aria-selected", active ? "true" : "false")
    if (active) {
      btn.scrollIntoView({ block: "nearest" })
    }
  })
}

function insertWikilinkOption(dialog: HTMLDialogElement, item: WikilinkOption) {
  const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  closePickers(dialog)
  if (!textarea) return

  const sel = state.savedSelection ?? {
    start: textarea.selectionStart,
    end: textarea.selectionEnd,
  }
  const existingSelected = textarea.value.slice(sel.start, sel.end).trim()
  const label = existingSelected || item.title
  const wiki = `[[${item.slug}|${label}]]`
  const nextCursor = sel.start + wiki.length

  replaceRangePreservingUndo(textarea, sel.start, sel.end, wiki, nextCursor, nextCursor)
  state.savedSelection = null
  updateStats(dialog)
  refreshDirtyState(dialog)
  schedulePreviewUpdate(dialog)
}

async function toggleWikilinkPicker(dialog: HTMLDialogElement, triggerBtn?: HTMLElement) {
  const picker = dialog.querySelector<HTMLElement>("[data-scbc-wikilink-picker]")
  const searchEl = dialog.querySelector<HTMLInputElement>("[data-scbc-wikilink-search]")
  const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  const btn = triggerBtn ?? dialog.querySelector<HTMLButtonElement>('[data-cmd="wikilink"]') ?? undefined
  if (!picker || !searchEl) return

  const willOpen = picker.hidden
  closePickers(dialog)
  if (!willOpen) return

  if (textarea) {
    state.savedSelection = {
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
    }
  }

  picker.hidden = false
  btn?.setAttribute("aria-expanded", "true")
  positionPickerNearButton(dialog, picker, btn)

  searchEl.value = ""
  state.wikilinkItems = await loadWikilinkOptions()
  renderWikilinkResults(dialog, "")
  searchEl.focus()
}

function toggleCalloutPicker(dialog: HTMLDialogElement, triggerBtn?: HTMLElement) {
  const picker = dialog.querySelector<HTMLElement>("[data-scbc-callout-picker]")
  const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  const btn =
    triggerBtn ?? dialog.querySelector<HTMLButtonElement>('[data-cmd="callout-menu"]') ?? undefined
  if (!picker) return

  const willOpen = picker.hidden
  closePickers(dialog)
  if (!willOpen) return

  if (textarea) {
    state.savedSelection = {
      start: textarea.selectionStart,
      end: textarea.selectionEnd,
    }
  }

  picker.hidden = false
  btn?.setAttribute("aria-expanded", "true")
  positionPickerNearButton(dialog, picker, btn)
  picker.querySelector<HTMLButtonElement>(".scbc-callout-opt")?.focus()
}

function insertCalloutType(dialog: HTMLDialogElement, type: string) {
  const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  closePickers(dialog)
  if (!textarea) return

  const def = CALLOUT_DEFAULTS[type] ?? CALLOUT_DEFAULTS.info
  const sel = state.savedSelection ?? {
    start: textarea.selectionStart,
    end: textarea.selectionEnd,
  }
  textarea.setSelectionRange(sel.start, sel.end)
  const selected = textarea.value.slice(sel.start, sel.end).trim()
  const snippet = selected
    ? `> [!${type}] ${def.label}\n${selected
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}`
    : def.template

  insertBlockSnippet(textarea, snippet)
  state.savedSelection = null
  updateStats(dialog)
  refreshDirtyState(dialog)
  schedulePreviewUpdate(dialog)
}

/* ==========================================================================
   Toolbar Roving Tabindex Fallback (when native `focusgroup` is unsupported)
   ========================================================================== */

function setupToolbarRovingFallback(toolbar: HTMLElement) {
  if ("focusGroup" in HTMLElement.prototype) return

  const items = Array.from(toolbar.querySelectorAll<HTMLButtonElement>("button.scbc-tb-btn"))
  if (items.length === 0) return

  items.forEach((btn, i) => {
    btn.tabIndex = i === 0 ? 0 : -1
  })

  const onFocusIn = (evt: FocusEvent) => {
    const target = evt.target as HTMLButtonElement | null
    if (target && items.includes(target)) {
      items.forEach((b) => {
        b.tabIndex = b === target ? 0 : -1
      })
    }
  }

  const onKeyDown = (evt: KeyboardEvent) => {
    const target = evt.target as HTMLButtonElement | null
    const currentIdx = target ? items.indexOf(target) : -1
    if (currentIdx === -1) return

    let nextIdx = -1
    if (evt.key === "ArrowRight") nextIdx = (currentIdx + 1) % items.length
    else if (evt.key === "ArrowLeft") nextIdx = (currentIdx - 1 + items.length) % items.length
    else if (evt.key === "Home") nextIdx = 0
    else if (evt.key === "End") nextIdx = items.length - 1

    if (nextIdx !== -1) {
      evt.preventDefault()
      items[nextIdx].focus()
    }
  }

  toolbar.addEventListener("focusin", onFocusIn)
  toolbar.addEventListener("keydown", onKeyDown)
  window.addCleanup(() => {
    toolbar.removeEventListener("focusin", onFocusIn)
    toolbar.removeEventListener("keydown", onKeyDown)
  })
}

/* ==========================================================================
   DOM Binding per Quartz SPA Navigation (Clean Listener Lifecycle)
   ========================================================================== */

function bindEditorDom() {
  const root = getRoot()
  if (!root) return

  const editBtn = root.querySelector<HTMLButtonElement>("[data-scbc-edit]")
  const newBtn = root.querySelector<HTMLButtonElement>("[data-scbc-new]")
  const newSectionBtn = root.querySelector<HTMLButtonElement>("[data-scbc-new-section]")
  const moveBtn = root.querySelector<HTMLButtonElement>("[data-scbc-move]")
  const deleteBtn = root.querySelector<HTMLButtonElement>("[data-scbc-delete]")
  const dialog = getDialog(root)
  const moveDialog = getMoveDialog(root)
  const deleteDialog = getDeleteDialog(root)

  if (editBtn) {
    const onEdit = () => void openEditModal()
    editBtn.addEventListener("click", onEdit)
    window.addCleanup(() => editBtn.removeEventListener("click", onEdit))
  }

  if (newBtn) {
    const onNew = () => openCreateModal("article")
    newBtn.addEventListener("click", onNew)
    window.addCleanup(() => newBtn.removeEventListener("click", onNew))
  }

  if (newSectionBtn) {
    const onNewSection = () => openCreateModal("section")
    newSectionBtn.addEventListener("click", onNewSection)
    window.addCleanup(() => newSectionBtn.removeEventListener("click", onNewSection))
  }

  if (moveBtn) {
    const onMove = () => openMoveModal()
    moveBtn.addEventListener("click", onMove)
    window.addCleanup(() => moveBtn.removeEventListener("click", onMove))
  }

  if (deleteBtn) {
    const onDelete = () => openDeleteModal()
    deleteBtn.addEventListener("click", onDelete)
    window.addCleanup(() => deleteBtn.removeEventListener("click", onDelete))
  }

  if (moveDialog) {
    const mvClose = moveDialog.querySelector<HTMLButtonElement>("[data-scbc-move-close]")
    const mvCancel = moveDialog.querySelector<HTMLButtonElement>("[data-scbc-move-cancel]")
    const mvConfirm = moveDialog.querySelector<HTMLButtonElement>("[data-scbc-move-confirm]")
    const mvGroup = moveDialog.querySelector<HTMLSelectElement>("[data-scbc-move-group]")
    const mvParent = moveDialog.querySelector<HTMLSelectElement>("[data-scbc-move-parent]")
    const mvSlug = moveDialog.querySelector<HTMLInputElement>("[data-scbc-move-slug]")
    const mvReason = moveDialog.querySelector<HTMLInputElement>("[data-scbc-move-reason]")

    const onMvClose = () => {
      if (!state.isMoving) moveDialog.close("cancel")
    }
    const onMvConfirm = () => void handleConfirmMove(moveDialog)
    const onMvGroupChange = () => {
      if (!mvGroup) return
      setMoveError(moveDialog, null)
      void populateMoveParentSelect(moveDialog, mvGroup.value, mvGroup.value === "public" ? "" : mvGroup.value)
    }
    const onMvInput = () => {
      setMoveError(moveDialog, null)
      updateMovePreview(moveDialog)
    }
    const onMvKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Enter" && (evt.target === mvSlug || evt.target === mvReason)) {
        evt.preventDefault()
        void handleConfirmMove(moveDialog)
      }
    }

    mvClose?.addEventListener("click", onMvClose)
    mvCancel?.addEventListener("click", onMvClose)
    mvConfirm?.addEventListener("click", onMvConfirm)
    mvGroup?.addEventListener("change", onMvGroupChange)
    mvParent?.addEventListener("change", onMvInput)
    mvSlug?.addEventListener("input", onMvInput)
    moveDialog.addEventListener("keydown", onMvKeyDown)

    window.addCleanup(() => {
      mvClose?.removeEventListener("click", onMvClose)
      mvCancel?.removeEventListener("click", onMvClose)
      mvConfirm?.removeEventListener("click", onMvConfirm)
      mvGroup?.removeEventListener("change", onMvGroupChange)
      mvParent?.removeEventListener("change", onMvInput)
      mvSlug?.removeEventListener("input", onMvInput)
      moveDialog.removeEventListener("keydown", onMvKeyDown)
    })
  }

  if (deleteDialog) {
    const delClose = deleteDialog.querySelector<HTMLButtonElement>("[data-scbc-delete-close]")
    const delCancel = deleteDialog.querySelector<HTMLButtonElement>("[data-scbc-delete-cancel]")
    const delConfirm = deleteDialog.querySelector<HTMLButtonElement>("[data-scbc-delete-confirm]")
    const onDelClose = () => {
      if (!state.isDeleting) deleteDialog.close("cancel")
    }
    const onDelConfirm = () => void handleConfirmDelete(deleteDialog)
    delClose?.addEventListener("click", onDelClose)
    delCancel?.addEventListener("click", onDelClose)
    delConfirm?.addEventListener("click", onDelConfirm)
    window.addCleanup(() => {
      delClose?.removeEventListener("click", onDelClose)
      delCancel?.removeEventListener("click", onDelClose)
      delConfirm?.removeEventListener("click", onDelConfirm)
    })
  }

  if (!dialog) return

  // Intercept native Esc / requestClose when dirty
  const onDialogCancel = (evt: Event) => {
    const wlPicker = dialog.querySelector<HTMLElement>("[data-scbc-wikilink-picker]")
    const coPicker = dialog.querySelector<HTMLElement>("[data-scbc-callout-picker]")
    if ((wlPicker && !wlPicker.hidden) || (coPicker && !coPicker.hidden)) {
      evt.preventDefault()
      closePickers(dialog)
      dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")?.focus()
      return
    }
    if (state.isSaving) {
      evt.preventDefault()
      return
    }
    if (state.isDirty) {
      evt.preventDefault()
      showDiscardConfirm(dialog)
    }
  }

  const onDialogClose = () => {
    closePickers(dialog)
    hideDiscardConfirm(dialog)
    dialog.returnValue = ""
  }

  dialog.addEventListener("cancel", onDialogCancel)
  dialog.addEventListener("close", onDialogClose)
  window.addCleanup(() => {
    dialog.removeEventListener("cancel", onDialogCancel)
    dialog.removeEventListener("close", onDialogClose)
  })

  // Click inside dialog outside pickers closes pickers
  const onDialogClick = (evt: MouseEvent) => {
    const target = evt.target as Element | null
    if (!target) return
    if (!target.closest("[data-scbc-toolbar-wrap]")) {
      closePickers(dialog)
    }
  }
  dialog.addEventListener("click", onDialogClick)
  window.addCleanup(() => dialog.removeEventListener("click", onDialogClick))

  // Close & Cancel buttons
  const closeBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-close]")
  const cancelBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-cancel]")
  const onReqClose = () => requestCloseEditor(dialog)
  closeBtn?.addEventListener("click", onReqClose)
  cancelBtn?.addEventListener("click", onReqClose)
  window.addCleanup(() => {
    closeBtn?.removeEventListener("click", onReqClose)
    cancelBtn?.removeEventListener("click", onReqClose)
  })

  // Unsaved discard confirmation buttons
  const discardConfirmBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-discard-confirm]")
  const discardKeepBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-discard-keep]")
  const onDiscardConfirm = () => forceCloseEditor(dialog)
  const onDiscardKeep = () => {
    hideDiscardConfirm(dialog)
    dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")?.focus()
  }
  discardConfirmBtn?.addEventListener("click", onDiscardConfirm)
  discardKeepBtn?.addEventListener("click", onDiscardKeep)
  window.addCleanup(() => {
    discardConfirmBtn?.removeEventListener("click", onDiscardConfirm)
    discardKeepBtn?.removeEventListener("click", onDiscardKeep)
  })

  // Save button
  const saveBtn = dialog.querySelector<HTMLButtonElement>("[data-scbc-save]")
  const onSaveClick = () => void handleSave(dialog)
  saveBtn?.addEventListener("click", onSaveClick)
  window.addCleanup(() => saveBtn?.removeEventListener("click", onSaveClick))

  // Alert dismiss
  const alertDismiss = dialog.querySelector<HTMLButtonElement>("[data-scbc-alert-dismiss]")
  const onAlertDismiss = () => setAlert(dialog, null)
  alertDismiss?.addEventListener("click", onAlertDismiss)
  window.addCleanup(() => alertDismiss?.removeEventListener("click", onAlertDismiss))

  // View mode switcher (Редактор | Сплит | Превью)
  const viewSwitch = dialog.querySelector<HTMLElement>("[data-scbc-view-switch]")
  const onViewSwitch = (evt: MouseEvent) => {
    const btn = (evt.target as Element | null)?.closest<HTMLButtonElement>("[data-view-mode]")
    const mode = btn?.dataset.viewMode
    if (mode === "edit" || mode === "split" || mode === "preview") {
      setViewMode(dialog, mode)
    }
  }
  viewSwitch?.addEventListener("click", onViewSwitch)
  window.addCleanup(() => viewSwitch?.removeEventListener("click", onViewSwitch))

  // Mobile frontmatter toggle
  const fmToggle = dialog.querySelector<HTMLButtonElement>("[data-scbc-fm-toggle]")
  const fmPanel = dialog.querySelector<HTMLElement>("[data-scbc-fm-panel]")
  if (fmToggle && fmPanel) {
    const onFmToggle = () => {
      const collapsed = fmPanel.classList.toggle("is-collapsed-mobile")
      fmToggle.setAttribute("aria-expanded", collapsed ? "false" : "true")
    }
    fmToggle.addEventListener("click", onFmToggle)
    window.addCleanup(() => fmToggle.removeEventListener("click", onFmToggle))
  }

  // Frontmatter inputs -> dirty tracking + auto-transliterate slug + live preview + slug hint
  const titleEl = dialog.querySelector<HTMLInputElement>("[data-scbc-title]")
  const slugEl = dialog.querySelector<HTMLInputElement>("[data-scbc-slug]")
  const groupEl = dialog.querySelector<HTMLSelectElement>("[data-scbc-group]")
  const parentEl = dialog.querySelector<HTMLSelectElement>("[data-scbc-parent]")
  const tagsEl = dialog.querySelector<HTMLInputElement>("[data-scbc-tags]")
  const textarea = dialog.querySelector<HTMLTextAreaElement>("[data-scbc-textarea]")
  const modalTitle = dialog.querySelector<HTMLElement>("[data-scbc-modal-title]")

  const onMetaInput = () => {
    if (modalTitle && titleEl) {
      modalTitle.textContent =
        titleEl.value.trim() ||
        (state.mode === "create-section"
          ? "Создать раздел / подраздел"
          : state.mode === "create"
            ? "Создать статью"
            : state.originalSlug)
    }
    updateSlugHint(dialog)
    updateFmMobileSummary(dialog)
    refreshDirtyState(dialog)
    schedulePreviewUpdate(dialog)
  }

  const onTitleInput = () => {
    if (state.mode !== "edit" && !state.slugManuallyEdited && titleEl && slugEl) {
      slugEl.value = transliterateToSlug(titleEl.value)
    }
    onMetaInput()
  }

  const onSlugInput = () => {
    if (state.mode !== "edit") {
      state.slugManuallyEdited = Boolean(slugEl?.value.trim())
    }
    onMetaInput()
  }

  const onGroupChange = () => {
    if (state.mode !== "edit" && groupEl) {
      void populateParentSelect(dialog, groupEl.value, "")
    }
    onMetaInput()
  }

  const onParentChange = () => {
    onMetaInput()
  }

  titleEl?.addEventListener("input", onTitleInput)
  slugEl?.addEventListener("input", onSlugInput)
  tagsEl?.addEventListener("input", onMetaInput)
  groupEl?.addEventListener("change", onGroupChange)
  parentEl?.addEventListener("change", onParentChange)
  window.addCleanup(() => {
    titleEl?.removeEventListener("input", onTitleInput)
    slugEl?.removeEventListener("input", onSlugInput)
    tagsEl?.removeEventListener("input", onMetaInput)
    groupEl?.removeEventListener("change", onGroupChange)
    parentEl?.removeEventListener("change", onParentChange)
  })

  // Image file input + clipboard paste + drag-and-drop upload
  const imgInput = dialog.querySelector<HTMLInputElement>("[data-scbc-image-input]")
  if (imgInput) {
    const onImgInputChange = () => {
      const file = imgInput.files?.[0]
      if (file) void handleImageUpload(dialog, file)
    }
    imgInput.addEventListener("change", onImgInputChange)
    window.addCleanup(() => imgInput.removeEventListener("change", onImgInputChange))
  }

  // Textarea live input & keyboard shortcuts (Ctrl/Cmd+S, Ctrl/Cmd+B, Ctrl/Cmd+I, Tab)
  if (textarea) {
    const onBodyInput = () => {
      updateStats(dialog)
      refreshDirtyState(dialog)
      schedulePreviewUpdate(dialog)
    }

    const onTextareaKeyDown = (evt: KeyboardEvent) => {
      const mod = evt.ctrlKey || evt.metaKey
      const key = evt.key.toLowerCase()

      if (mod && key === "s") {
        evt.preventDefault()
        void handleSave(dialog)
        return
      }
      if (mod && key === "b") {
        evt.preventDefault()
        handleToolbarCommand(dialog, "bold")
        return
      }
      if (mod && key === "i") {
        evt.preventDefault()
        handleToolbarCommand(dialog, "italic")
        return
      }
      if (evt.key === "Tab" && !mod && !evt.altKey) {
        evt.preventDefault()
        const start = textarea.selectionStart
        const end = textarea.selectionEnd
        replaceRangePreservingUndo(textarea, start, end, "  ", start + 2, start + 2)
        updateStats(dialog)
        refreshDirtyState(dialog)
        schedulePreviewUpdate(dialog)
      }
    }

    const onTextareaPaste = (evt: ClipboardEvent) => {
      const items = evt.clipboardData?.items
      if (!items) return
      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const file = item.getAsFile()
          if (file) {
            evt.preventDefault()
            void handleImageUpload(dialog, file)
            return
          }
        }
      }
    }

    const onTextareaDragOver = (evt: DragEvent) => {
      if (evt.dataTransfer?.types?.includes("Files")) {
        evt.preventDefault()
        textarea.classList.add("is-drop-target")
      }
    }

    const onTextareaDragLeave = () => {
      textarea.classList.remove("is-drop-target")
    }

    const onTextareaDrop = (evt: DragEvent) => {
      textarea.classList.remove("is-drop-target")
      const files = evt.dataTransfer?.files
      if (!files || files.length === 0) return
      const imgFile = Array.from(files).find((f) => f.type.startsWith("image/"))
      if (imgFile) {
        evt.preventDefault()
        void handleImageUpload(dialog, imgFile)
      }
    }

    textarea.addEventListener("input", onBodyInput)
    textarea.addEventListener("keydown", onTextareaKeyDown)
    textarea.addEventListener("paste", onTextareaPaste)
    textarea.addEventListener("dragover", onTextareaDragOver)
    textarea.addEventListener("dragleave", onTextareaDragLeave)
    textarea.addEventListener("drop", onTextareaDrop)
    window.addCleanup(() => {
      textarea.removeEventListener("input", onBodyInput)
      textarea.removeEventListener("keydown", onTextareaKeyDown)
      textarea.removeEventListener("paste", onTextareaPaste)
      textarea.removeEventListener("dragover", onTextareaDragOver)
      textarea.removeEventListener("dragleave", onTextareaDragLeave)
      textarea.removeEventListener("drop", onTextareaDrop)
    })
  }

  // Global Ctrl/Cmd+S inside modal (even when focused on title/commit input)
  const onDialogKeyDown = (evt: KeyboardEvent) => {
    if ((evt.ctrlKey || evt.metaKey) && evt.key.toLowerCase() === "s") {
      evt.preventDefault()
      void handleSave(dialog)
    }
  }
  dialog.addEventListener("keydown", onDialogKeyDown)
  window.addCleanup(() => dialog.removeEventListener("keydown", onDialogKeyDown))

  // Toolbar buttons & roving tabindex fallback
  const toolbar = dialog.querySelector<HTMLElement>("[data-scbc-toolbar]")
  if (toolbar) {
    setupToolbarRovingFallback(toolbar)
    const onToolbarClick = (evt: MouseEvent) => {
      const btn = (evt.target as Element | null)?.closest<HTMLButtonElement>("[data-cmd]")
      if (!btn || !btn.dataset.cmd) return
      handleToolbarCommand(dialog, btn.dataset.cmd, btn)
    }
    toolbar.addEventListener("click", onToolbarClick)
    window.addCleanup(() => toolbar.removeEventListener("click", onToolbarClick))
  }

  // Wikilink search input keyboard navigation
  const wlSearch = dialog.querySelector<HTMLInputElement>("[data-scbc-wikilink-search]")
  if (wlSearch) {
    const onWlInput = () => renderWikilinkResults(dialog, wlSearch.value)
    const onWlKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "ArrowDown") {
        evt.preventDefault()
        if (state.wikilinkFiltered.length > 0) {
          state.wikilinkActiveIdx = (state.wikilinkActiveIdx + 1) % state.wikilinkFiltered.length
          updateWikilinkActiveHighlight(dialog)
        }
      } else if (evt.key === "ArrowUp") {
        evt.preventDefault()
        if (state.wikilinkFiltered.length > 0) {
          state.wikilinkActiveIdx =
            (state.wikilinkActiveIdx - 1 + state.wikilinkFiltered.length) %
            state.wikilinkFiltered.length
          updateWikilinkActiveHighlight(dialog)
        }
      } else if (evt.key === "Enter") {
        evt.preventDefault()
        const picked = state.wikilinkFiltered[state.wikilinkActiveIdx]
        if (picked) insertWikilinkOption(dialog, picked)
      } else if (evt.key === "Escape") {
        evt.preventDefault()
        evt.stopPropagation()
        closePickers(dialog)
        textarea?.focus()
      }
    }
    wlSearch.addEventListener("input", onWlInput)
    wlSearch.addEventListener("keydown", onWlKeyDown)
    window.addCleanup(() => {
      wlSearch.removeEventListener("input", onWlInput)
      wlSearch.removeEventListener("keydown", onWlKeyDown)
    })
  }

  // Callout picker menu items & keyboard navigation
  const coPicker = dialog.querySelector<HTMLElement>("[data-scbc-callout-picker]")
  if (coPicker) {
    const onCoClick = (evt: MouseEvent) => {
      const opt = (evt.target as Element | null)?.closest<HTMLButtonElement>("[data-callout-type]")
      if (!opt?.dataset.calloutType) return
      insertCalloutType(dialog, opt.dataset.calloutType)
    }
    const onCoKeyDown = (evt: KeyboardEvent) => {
      const opts = Array.from(coPicker.querySelectorAll<HTMLButtonElement>(".scbc-callout-opt"))
      const idx = opts.indexOf(document.activeElement as HTMLButtonElement)
      if (evt.key === "ArrowDown") {
        evt.preventDefault()
        opts[(idx + 1) % opts.length]?.focus()
      } else if (evt.key === "ArrowUp") {
        evt.preventDefault()
        opts[(idx - 1 + opts.length) % opts.length]?.focus()
      } else if (evt.key === "Escape") {
        evt.preventDefault()
        evt.stopPropagation()
        closePickers(dialog)
        textarea?.focus()
      }
    }
    coPicker.addEventListener("click", onCoClick)
    coPicker.addEventListener("keydown", onCoKeyDown)
    window.addCleanup(() => {
      coPicker.removeEventListener("click", onCoClick)
      coPicker.removeEventListener("keydown", onCoKeyDown)
    })
  }

  // Responsive breakpoint sync while modal is open
  const mq = window.matchMedia(DESKTOP_MQ)
  const onMqChange = () => {
    if (!dialog.open) return
    if (!mq.matches && state.viewMode === "split") {
      setViewMode(dialog, "edit")
    }
  }
  mq.addEventListener("change", onMqChange)
  window.addCleanup(() => mq.removeEventListener("change", onMqChange))
}

function handleNav() {
  initialNavHandled = true
  bindEditorDom()
  updateActionBar()
}

// Register global listeners exactly once across SPA navigations
if (!window.__SCBC_EDITOR_BOUND__) {
  window.__SCBC_EDITOR_BOUND__ = true

  document.addEventListener("nav", () => {
    handleNav()
  })

  window.addEventListener("scbc:state-change", () => {
    updateActionBar()
  })

  window.addEventListener("hashchange", () => {
    window.setTimeout(() => updateActionBar(), 0)
  })
}

// Fallback if nav already fired before script attached
queueMicrotask(() => {
  if (!initialNavHandled && getRoot()) {
    handleNav()
  }
})
