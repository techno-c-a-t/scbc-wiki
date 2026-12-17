#!/usr/bin/env python3
"""
Safe Markdown-to-HTML renderer and YAML frontmatter codec for SCBC Quartz Wiki.
Uses Python 3.12 stdlib only. All user text is HTML-escaped to prevent XSS.
"""

from __future__ import annotations

import html
import re
from typing import Any

# Allowed URL schemes for links and images
SAFE_URL_PREFIXES = ("http://", "https://", "mailto:", "/", "./", "../", "#")
IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif")

HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
FENCE_RE = re.compile(r"^```([A-Za-z0-9_+-]*)\s*$")
HR_RE = re.compile(r"^\s*(?:[-*_]\s*){3,}$")
CALLOUT_START_RE = re.compile(r"^>\s*\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+(.*))?$")
BLOCKQUOTE_RE = re.compile(r"^>\s?(.*)$")
UL_ITEM_RE = re.compile(r"^(\s*)[-*+]\s+(.*)$")
OL_ITEM_RE = re.compile(r"^(\s*)(\d+)\.\s+(.*)$")
TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$")

# Inline patterns (applied to HTML-escaped text with inline-code placeholders extracted)
INLINE_CODE_RE = re.compile(r"`([^`\n]+)`")
EMBED_RE = re.compile(r"!\[\[([^\[\]\n]+?)\]\]")
WIKILINK_RE = re.compile(r"\[\[([^\[\]\n]+?)\]\]")
MD_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+&quot;[^&]*&quot;)?\)")
MD_LINK_RE = re.compile(r"\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)")
BOLD_ITALIC_RE = re.compile(r"\*\*\*(.+?)\*\*\*")
BOLD_STAR_RE = re.compile(r"\*\*(.+?)\*\*")
BOLD_UNDER_RE = re.compile(r"(?<!\w)__(.+?)__(?!\w)")
ITALIC_STAR_RE = re.compile(r"(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)")
ITALIC_UNDER_RE = re.compile(r"(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)")
STRIKE_RE = re.compile(r"~~(.+?)~~")


def _unquote_yaml_scalar(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
        inner = value[1:-1]
        inner = inner.replace('\\"', '"').replace("\\\\", "\\")
        return inner
    if len(value) >= 2 and value[0] == "'" and value[-1] == "'":
        return value[1:-1].replace("''", "'")
    return value


def _quote_yaml_scalar(value: str) -> str:
    clean = value.replace("\r", " ").replace("\n", " ").strip()
    escaped = clean.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def parse_frontmatter(raw: str) -> tuple[dict[str, Any], str]:
    """
    Parse YAML frontmatter at the start of a Markdown document.
    Returns (metadata_dict, body_without_frontmatter).
    """
    text = raw.replace("\r\n", "\n").replace("\r", "\n")
    if text.startswith("\ufeff"):
        text = text[1:]

    if not text.startswith("---\n"):
        return {"title": "", "tags": []}, text

    lines = text.split("\n")
    end_idx = -1
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            end_idx = i
            break

    if end_idx == -1:
        return {"title": "", "tags": []}, text

    fm_lines = lines[1:end_idx]
    body_lines = lines[end_idx + 1 :]
    while body_lines and body_lines[0] == "":
        body_lines.pop(0)
    body = "\n".join(body_lines)

    meta: dict[str, Any] = {"title": "", "tags": []}
    current_list_key: str | None = None

    for line in fm_lines:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue

        # Block list item (e.g. "  - member")
        if current_list_key is not None and re.match(r"^\s+-\s+", line):
            item = re.sub(r"^\s+-\s+", "", line).strip()
            item_val = _unquote_yaml_scalar(item)
            if item_val:
                meta.setdefault(current_list_key, []).append(item_val)
            continue

        current_list_key = None
        if ":" not in line:
            continue

        key, rest = line.split(":", 1)
        key = key.strip()
        val = rest.strip()
        if not key:
            continue

        if val == "":
            # Might be start of a YAML block list (e.g. tags:)
            meta[key] = []
            current_list_key = key
        elif val.startswith("[") and val.endswith("]"):
            inner = val[1:-1].strip()
            if not inner:
                meta[key] = []
            else:
                parts = [p.strip() for p in inner.split(",")]
                meta[key] = [_unquote_yaml_scalar(p) for p in parts if _unquote_yaml_scalar(p)]
        else:
            meta[key] = _unquote_yaml_scalar(val)

    # Normalize tags to list[str]
    tags_val = meta.get("tags")
    if isinstance(tags_val, str):
        meta["tags"] = [t.strip() for t in tags_val.split(",") if t.strip()]
    elif not isinstance(tags_val, list):
        meta["tags"] = []

    if not isinstance(meta.get("title"), str):
        meta["title"] = str(meta.get("title") or "")

    return meta, body


def serialize_frontmatter(
    title: str,
    tags: list[str] | None = None,
    group: str | None = None,
    description: str | None = None,
) -> str:
    """Serialize YAML frontmatter cleanly for SCBC Quartz Markdown files."""
    lines = ["---", f"title: {_quote_yaml_scalar(title)}"]
    if description:
        lines.append(f"description: {_quote_yaml_scalar(description)}")
    if group and group != "public":
        clean_group = re.sub(r"[^a-zA-Z0-9_-]", "", group)
        lines.append(f"group: {clean_group}")

    clean_tags: list[str] = []
    if tags:
        seen: set[str] = set()
        for t in tags:
            ts = str(t).replace("\r", " ").replace("\n", " ").strip()
            if ts and ts not in seen:
                seen.add(ts)
                clean_tags.append(ts)

    if clean_tags:
        lines.append("tags:")
        for t in clean_tags:
            if re.fullmatch(r"[A-Za-z0-9_/-]+", t):
                lines.append(f"  - {t}")
            else:
                lines.append(f"  - {_quote_yaml_scalar(t)}")

    lines.append("---")
    return "\n".join(lines)


def serialize_markdown(
    title: str,
    body: str,
    tags: list[str] | None = None,
    group: str | None = None,
    description: str | None = None,
) -> str:
    """Combine YAML frontmatter and Markdown body into a complete .md document."""
    fm = serialize_frontmatter(title=title, tags=tags, group=group, description=description)
    normalized_body = body.replace("\r\n", "\n").replace("\r", "\n").strip("\n")
    if normalized_body:
        return f"{fm}\n\n{normalized_body}\n"
    return f"{fm}\n"


def _slugify_heading(text: str) -> str:
    # Strip markdown markers lightly for heading ID
    plain = re.sub(r"[`*_~\[\]]", "", text).strip().lower()
    plain = re.sub(r"[^\w\s-]", "", plain, flags=re.UNICODE)
    plain = re.sub(r"[\s_]+", "-", plain).strip("-")
    return plain or "section"


def _sanitize_url(escaped_url: str) -> str | None:
    """
    Validate a URL (given in HTML-escaped form) and return safe HTML-escaped href,
    or None if the URL uses an unsafe scheme (e.g. javascript:, data:, vbscript:).
    """
    raw = html.unescape(escaped_url).strip()
    # Strip ASCII control characters and whitespace for scheme inspection
    compact = re.sub(r"[\x00-\x20]+", "", raw)
    lower = compact.lower()
    if not lower:
        return None

    for prefix in SAFE_URL_PREFIXES:
        if lower.startswith(prefix):
            return html.escape(raw, quote=True)

    # Reject anything containing a scheme colon before first slash/query/hash
    if ":" in lower.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]:
        return None

    # Allow clean relative path without scheme
    return html.escape(raw, quote=True)


def _normalize_wikilink_href(raw_target: str) -> tuple[str, str]:
    """
    Convert Quartz wikilink target (e.g. 'members/mr4eboba' or 'about/index#history')
    into (safe_href, clean_slug).
    """
    target = html.unescape(raw_target).strip()
    anchor = ""
    if "#" in target:
        target, anchor_part = target.split("#", 1)
        anchor = "#" + _slugify_heading(anchor_part)

    slug = target.strip().lstrip("/")
    if slug.endswith(".md"):
        slug = slug[:-3]

    # Disallow traversal
    if ".." in slug.split("/"):
        return "#", ""

    if not slug:
        return (anchor or "/"), "index"
    if slug == "index":
        href = "/" + anchor
    elif slug.endswith("/index"):
        href = "/" + slug[: -len("index")] + anchor
    else:
        href = "/" + slug + anchor
    return html.escape(href, quote=True), html.escape(slug, quote=True)


def _render_emphasis(text: str) -> str:
    s = BOLD_ITALIC_RE.sub(r"<strong><em>\1</em></strong>", text)
    s = BOLD_STAR_RE.sub(r"<strong>\1</strong>", s)
    s = BOLD_UNDER_RE.sub(r"<strong>\1</strong>", s)
    s = ITALIC_STAR_RE.sub(r"<em>\1</em>", s)
    s = ITALIC_UNDER_RE.sub(r"<em>\1</em>", s)
    s = STRIKE_RE.sub(r"<del>\1</del>", s)
    return s


def _render_inline(text: str) -> str:
    """Safely HTML-escape text and render inline Markdown constructs."""
    escaped = html.escape(text, quote=True)

    # 1. Extract inline code spans first so their internals are never parsed as Markdown
    code_tokens: list[str] = []

    def _stash_code(match: re.Match[str]) -> str:
        idx = len(code_tokens)
        code_tokens.append(f"<code>{match.group(1)}</code>")
        return f"\x00CODE{idx}\x00"

    s = INLINE_CODE_RE.sub(_stash_code, escaped)

    # 2. Extract links / embeds into tokens so bold/italic underscores inside URLs aren't altered
    link_tokens: list[str] = []

    def _stash_html(fragment: str) -> str:
        idx = len(link_tokens)
        link_tokens.append(fragment)
        return f"\x00LINK{idx}\x00"

    def _replace_embed(match: re.Match[str]) -> str:
        inner = match.group(1)
        if "|" in inner:
            target, alt = inner.split("|", 1)
        else:
            target, alt = inner, ""
        raw_target = html.unescape(target).strip()
        if not raw_target or ".." in raw_target.split("/") or "\\" in raw_target:
            return ""
        while raw_target.startswith("./"):
            raw_target = raw_target[2:]
        raw_target = raw_target.lstrip("/")
        if not raw_target or ".." in raw_target.split("/") or ":" in raw_target.split("/", 1)[0]:
            return ""
        src = html.escape("/" + raw_target, quote=True)
        alt_escaped = alt.strip()  # already HTML-escaped
        lower_t = raw_target.lower()
        if lower_t.endswith(IMAGE_EXTENSIONS):
            return _stash_html(f'<img src="{src}" alt="{alt_escaped}" loading="lazy" />')
        href, slug = _normalize_wikilink_href(raw_target)
        label = alt_escaped or html.escape(raw_target, quote=True)
        return _stash_html(f'<a href="{href}" class="internal" data-slug="{slug}">{label}</a>')

    def _replace_wikilink(match: re.Match[str]) -> str:
        inner = match.group(1)
        if "|" in inner:
            target, label = inner.split("|", 1)
            cls = "internal alias"
        else:
            target = inner
            label = inner.split("#", 1)[0].rsplit("/", 1)[-1]
            cls = "internal"
        href, slug = _normalize_wikilink_href(target)
        rendered_label = _render_emphasis(label.strip())
        return _stash_html(
            f'<a href="{href}" class="{cls}" data-slug="{slug}">{rendered_label}</a>'
        )

    def _replace_md_image(match: re.Match[str]) -> str:
        alt_text = match.group(1)
        safe_url = _sanitize_url(match.group(2))
        if not safe_url:
            return alt_text
        return _stash_html(f'<img src="{safe_url}" alt="{alt_text}" loading="lazy" />')

    def _replace_md_link(match: re.Match[str]) -> str:
        label = _render_emphasis(match.group(1))
        safe_url = _sanitize_url(match.group(2))
        if not safe_url:
            return label
        raw_url = html.unescape(safe_url).lower()
        if raw_url.startswith(("http://", "https://")):
            return _stash_html(
                f'<a href="{safe_url}" class="external" target="_blank" rel="noopener noreferrer">{label}</a>'
            )
        return _stash_html(f'<a href="{safe_url}" class="internal">{label}</a>')

    s = EMBED_RE.sub(_replace_embed, s)
    s = WIKILINK_RE.sub(_replace_wikilink, s)
    s = MD_IMAGE_RE.sub(_replace_md_image, s)
    s = MD_LINK_RE.sub(_replace_md_link, s)

    # 3. Emphasis & strikethrough
    s = _render_emphasis(s)

    # 4. Restore tokens (links first, then inline code)
    for idx, frag in enumerate(link_tokens):
        s = s.replace(f"\x00LINK{idx}\x00", frag)
    for idx, frag in enumerate(code_tokens):
        s = s.replace(f"\x00CODE{idx}\x00", frag)

    return s


def _split_table_row(line: str) -> list[str]:
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return [cell.strip() for cell in stripped.split("|")]


def _parse_table_alignments(sep_line: str) -> list[str]:
    cells = _split_table_row(sep_line)
    aligns: list[str] = []
    for c in cells:
        c = c.strip()
        left = c.startswith(":")
        right = c.endswith(":")
        if left and right:
            aligns.append("center")
        elif right:
            aligns.append("right")
        elif left:
            aligns.append("left")
        else:
            aligns.append("")
    return aligns


def _render_table(header_line: str, sep_line: str, body_lines: list[str]) -> str:
    headers = _split_table_row(header_line)
    aligns = _parse_table_alignments(sep_line)
    col_count = len(headers)

    def _align_attr(idx: int) -> str:
        if idx < len(aligns) and aligns[idx]:
            return f' style="text-align:{aligns[idx]}"'
        return ""

    thead_cells = "".join(
        f"<th{_align_attr(i)}>{_render_inline(cell)}</th>" for i, cell in enumerate(headers)
    )
    tbody_rows: list[str] = []
    for row_line in body_lines:
        cells = _split_table_row(row_line)
        while len(cells) < col_count:
            cells.append("")
        tds = "".join(
            f"<td{_align_attr(i)}>{_render_inline(cells[i])}</td>" for i in range(col_count)
        )
        tbody_rows.append(f"<tr>{tds}</tr>")

    tbody_html = "".join(tbody_rows)
    return (
        '<div class="table-container">'
        f"<table><thead><tr>{thead_cells}</tr></thead>"
        f"<tbody>{tbody_html}</tbody></table>"
        "</div>"
    )


def _render_list(lines: list[str], start_idx: int) -> tuple[str, int]:
    """Parse contiguous list block (supports nested unordered/ordered lists)."""
    # Collect all list lines belonging to this top-level list
    block_lines: list[tuple[int, str, str]] = []  # (indent, 'ul'|'ol', text)
    i = start_idx
    while i < len(lines):
        line = lines[i]
        m_ul = UL_ITEM_RE.match(line)
        m_ol = OL_ITEM_RE.match(line)
        if m_ul:
            indent = len(m_ul.group(1).expandtabs(2))
            block_lines.append((indent, "ul", m_ul.group(2)))
            i += 1
        elif m_ol:
            indent = len(m_ol.group(1).expandtabs(2))
            block_lines.append((indent, "ol", m_ol.group(3)))
            i += 1
        else:
            break

    def _build_nested(items: list[tuple[int, str, str]], pos: int, base_indent: int, list_tag: str) -> tuple[str, int]:
        out = [f"<{list_tag}>"]
        while pos < len(items):
            indent, kind, content = items[pos]
            if indent < base_indent:
                break
            if indent == base_indent and kind != list_tag:
                break
            if indent > base_indent:
                # Attach nested list to previous <li> if possible
                nested_html, pos = _build_nested(items, pos, indent, kind)
                if len(out) > 1 and out[-1].endswith("</li>"):
                    out[-1] = out[-1][:-5] + nested_html + "</li>"
                else:
                    out.append(f"<li>{nested_html}</li>")
                continue

            # Render task-list checkboxes cleanly if present
            task_m = re.match(r"^\[([ xX])\]\s+(.*)$", content)
            if task_m:
                checked = " checked" if task_m.group(1).lower() == "x" else ""
                item_html = (
                    f'<input type="checkbox" disabled{checked} /> '
                    f"{_render_inline(task_m.group(2))}"
                )
            else:
                item_html = _render_inline(content)

            out.append(f"<li>{item_html}</li>")
            pos += 1
        out.append(f"</{list_tag}>")
        return "".join(out), pos

    if not block_lines:
        return "", i

    html_parts: list[str] = []
    pos = 0
    while pos < len(block_lines):
        indent, kind, _ = block_lines[pos]
        part, pos = _build_nested(block_lines, pos, indent, kind)
        html_parts.append(part)
    return "".join(html_parts), i


def _is_block_start(lines: list[str], idx: int) -> bool:
    line = lines[idx]
    if not line.strip():
        return True
    if FENCE_RE.match(line):
        return True
    if HEADING_RE.match(line):
        return True
    if HR_RE.match(line):
        return True
    if line.startswith(">"):
        return True
    if UL_ITEM_RE.match(line) or OL_ITEM_RE.match(line):
        return True
    if "|" in line and idx + 1 < len(lines) and TABLE_SEP_RE.match(lines[idx + 1]):
        return True
    return False


def render_body(body: str) -> str:
    """Render Markdown body (without frontmatter) into safe Quartz-compatible HTML."""
    lines = body.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out: list[str] = []
    i = 0
    n = len(lines)

    while i < n:
        line = lines[i]

        # Blank line
        if not line.strip():
            i += 1
            continue

        # Fenced code block
        fence_m = FENCE_RE.match(line)
        if fence_m:
            lang = fence_m.group(1).strip()
            code_lines: list[str] = []
            i += 1
            while i < n and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            if i < n:
                i += 1  # consume closing fence
            escaped_code = html.escape("\n".join(code_lines), quote=False)
            if lang:
                safe_lang = html.escape(lang, quote=True)
                out.append(f'<pre><code class="language-{safe_lang}">{escaped_code}</code></pre>')
            else:
                out.append(f"<pre><code>{escaped_code}</code></pre>")
            continue

        # Heading
        heading_m = HEADING_RE.match(line)
        if heading_m:
            level = len(heading_m.group(1))
            text = heading_m.group(2).strip()
            hid = html.escape(_slugify_heading(text), quote=True)
            out.append(f'<h{level} id="{hid}">{_render_inline(text)}</h{level}>')
            i += 1
            continue

        # Horizontal rule
        if HR_RE.match(line):
            out.append("<hr />")
            i += 1
            continue

        # Quartz Callout or regular Blockquote
        callout_m = CALLOUT_START_RE.match(line)
        if callout_m:
            ctype = re.sub(r"[^a-z0-9_-]", "", callout_m.group(1).lower()) or "note"
            raw_title = (callout_m.group(3) or "").strip()
            title_html = _render_inline(raw_title) if raw_title else html.escape(ctype.capitalize())
            inner_lines: list[str] = []
            i += 1
            while i < n:
                bq_m = BLOCKQUOTE_RE.match(lines[i])
                if bq_m:
                    inner_lines.append(bq_m.group(1))
                    i += 1
                else:
                    break
            inner_html = render_body("\n".join(inner_lines))
            out.append(
                f'<blockquote class="callout {ctype}" data-callout="{ctype}">'
                f'<div class="callout-title">'
                f'<div class="callout-icon"></div>'
                f'<div class="callout-title-inner"><p>{title_html}</p></div>'
                f"</div>"
                f'<div class="callout-content">{inner_html}</div>'
                f"</blockquote>"
            )
            continue

        if line.startswith(">"):
            quote_lines: list[str] = []
            while i < n:
                bq_m = BLOCKQUOTE_RE.match(lines[i])
                if bq_m:
                    quote_lines.append(bq_m.group(1))
                    i += 1
                else:
                    break
            inner_html = render_body("\n".join(quote_lines))
            out.append(f"<blockquote>{inner_html}</blockquote>")
            continue

        # Table
        if "|" in line and i + 1 < n and TABLE_SEP_RE.match(lines[i + 1]):
            header_line = line
            sep_line = lines[i + 1]
            i += 2
            body_rows: list[str] = []
            while i < n and lines[i].strip() and "|" in lines[i]:
                body_rows.append(lines[i])
                i += 1
            out.append(_render_table(header_line, sep_line, body_rows))
            continue

        # List
        if UL_ITEM_RE.match(line) or OL_ITEM_RE.match(line):
            list_html, i = _render_list(lines, i)
            out.append(list_html)
            continue

        # Paragraph
        para_lines: list[str] = []
        while i < n and not _is_block_start(lines, i):
            para_lines.append(lines[i])
            i += 1
        if para_lines:
            rendered_lines: list[str] = []
            for pl in para_lines:
                if pl.endswith("  "):
                    rendered_lines.append(_render_inline(pl.rstrip()) + "<br />")
                else:
                    rendered_lines.append(_render_inline(pl.strip()))
            out.append(f"<p>{' '.join(rendered_lines)}</p>")

    return "\n".join(out)


def render_markdown(raw: str) -> str:
    """Strip YAML frontmatter (if present) and render Markdown to safe HTML."""
    _, body = parse_frontmatter(raw)
    return render_body(body)
