import type { NoteBlock } from "./document.ts"
import { isPlainObject } from "./errors.ts"

const escapeMd = (text: string) => text.replace(/([\\*_`[\]~<>])/g, "\\$1")
const escapeCell = (text: string) => text.replace(/\|/g, "\\|").replace(/  \r?\n|\r?\n/g, "<br>")
const cleanLabel = (label: string) => label.replace(/--+/g, "-").replace(/[<>]/g, "").trim() || "unknown"
const formatUrl = (url: string) => url.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/g, "%20")

function longestBacktickRun(text: string): number {
  let max = 0
  let cur = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 96) { if (++cur > max) max = cur } else cur = 0
  }
  return max
}

function wrapStyles(text: string, styles?: Record<string, unknown>): string {
  if (!styles) return text
  let out = text
  if (styles.bold) out = `**${out}**`
  if (styles.italic) out = `*${out}*`
  if (styles.strike) out = `~~${out}~~`
  if (styles.underline) out = `<u>${out}</u>`
  return out
}

function renderStyledText(text: string, styles?: Record<string, unknown>): string {
  if (!text) return ""
  if (styles?.code) {
    const ticks = "`".repeat(longestBacktickRun(text) + 1)
    const pad = text.startsWith("`") || text.endsWith("`") || (text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0)
    return wrapStyles(pad ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`, styles)
  }
  return text.split("\n").map(line => (line ? wrapStyles(escapeMd(line), styles) : "")).join("  \n")
}

function renderInline(content: unknown): string {
  if (content === undefined || content === null) return ""
  if (typeof content === "string") return renderStyledText(content)
  if (!Array.isArray(content)) return ""
  let out = ""
  for (const item of content) {
    if (typeof item === "string") out += renderStyledText(item)
    else if (!isPlainObject(item)) out += "<!-- unsupported inline: unknown -->"
    else if (item.type === "text" && typeof item.text === "string") out += renderStyledText(item.text, isPlainObject(item.styles) ? item.styles : undefined)
    else if (item.type === "link" && typeof item.href === "string") out += `[${renderInline(item.content)}](${formatUrl(item.href)})`
    else out += `<!-- unsupported inline: ${cleanLabel(typeof item.type === "string" ? item.type : "unknown")} -->`
  }
  return out
}

function extractPlainText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map(i => (typeof i === "string" ? i : isPlainObject(i) && i.type === "text" && typeof i.text === "string" ? i.text : "")).join("")
}

function renderTable(content: unknown): string {
  if (!isPlainObject(content) || content.type !== "tableContent" || !Array.isArray(content.rows) || !content.rows.length) {
    return "<!-- unsupported block: table -->"
  }
  const rows: string[][] = []
  let maxCols = 0
  for (const row of content.rows) {
    if (!isPlainObject(row) || !Array.isArray(row.cells)) continue
    const cells = row.cells.map(c => escapeCell(renderInline(isPlainObject(c) && "content" in c ? c.content : c)))
    if (cells.length > maxCols) maxCols = cells.length
    rows.push(cells)
  }
  if (!rows.length || !maxCols) return ""
  const pad = (cells: string[]) => `| ${Array.from({ length: maxCols }, (_, i) => cells[i] ?? "").join(" | ")} |`
  return [pad(rows[0]), `| ${Array.from({ length: maxCols }, () => "---").join(" | ")} |`, ...rows.slice(1).map(pad)].join("\n")
}

const isList = (type: string) => type === "bulletListItem" || type === "numberedListItem" || type === "checkListItem" || type === "toggleListItem"
const prefixLines = (text: string, prefix: string) => (prefix ? text.split("\n").map(l => `${prefix}${l}`).join("\n") : text)

function renderBlocks(blocks: readonly NoteBlock[], indent: string): string {
  const parts: { text: string; list: boolean }[] = []
  let num = 0

  for (const block of blocks) {
    if (!isPlainObject(block) || typeof block.type !== "string") {
      parts.push({ text: `${indent}<!-- unsupported block: unknown -->`, list: false })
      num = 0
      continue
    }
    const props = isPlainObject(block.props) ? block.props : {}
    const { type } = block
    num = type === "numberedListItem"
      ? (num === 0 && typeof props.start === "number" && Number.isInteger(props.start) && props.start > 0 ? props.start : num + 1)
      : 0

    let line = ""
    if (type === "paragraph") {
      const t = renderInline(block.content)
      line = t ? prefixLines(t, indent) : ""
    } else if (type === "heading") {
      const level = Math.max(1, Math.min(6, typeof props.level === "number" ? Math.round(props.level) : 1))
      line = `${indent}${"#".repeat(level)} ${renderInline(block.content)}`
    } else if (type === "bulletListItem" || type === "toggleListItem") {
      line = `${indent}- ${renderInline(block.content)}`
    } else if (type === "numberedListItem") {
      line = `${indent}${num}. ${renderInline(block.content)}`
    } else if (type === "checkListItem") {
      line = `${indent}- [${props.checked ? "x" : " "}] ${renderInline(block.content)}`
    } else if (type === "quote") {
      line = prefixLines(renderInline(block.content), `${indent}> `)
    } else if (type === "codeBlock") {
      const code = extractPlainText(block.content)
      const fence = "`".repeat(Math.max(3, longestBacktickRun(code) + 1))
      const lang = typeof props.language === "string" && props.language !== "text" ? props.language : ""
      line = prefixLines(`${fence}${lang}\n${code}\n${fence}`, indent)
    } else if (type === "divider") {
      line = `${indent}---`
    } else if (type === "table") {
      line = prefixLines(renderTable(block.content), indent)
    } else if (type === "image") {
      line = `${indent}![${escapeMd(String(props.caption || props.name || ""))}](${typeof props.url === "string" ? formatUrl(props.url) : ""})`
    } else if (type === "video" || type === "audio" || type === "file") {
      const url = typeof props.url === "string" ? formatUrl(props.url) : ""
      line = `${indent}[${escapeMd(String(props.caption || props.name || url || type))}](${url})`
    } else {
      line = `${indent}<!-- unsupported block: ${cleanLabel(type)} -->`
    }

    if (Array.isArray(block.children) && block.children.length > 0) {
      const childText = renderBlocks(block.children, `${indent}  `)
      if (childText) line = line ? `${line}\n${childText}` : childText
    }
    parts.push({ text: line, list: isList(type) })
  }

  return parts.map((p, i) => (i === 0 ? p.text : `${parts[i - 1].list && p.list ? "\n" : "\n\n"}${p.text}`)).join("")
}

/** Serializes `NoteBlock[]` to CommonMark/GFM Markdown without a browser DOM. */
export function noteToMarkdown(blocks: readonly NoteBlock[]): string {
  return Array.isArray(blocks) && blocks.length ? renderBlocks(blocks, "") : ""
}
