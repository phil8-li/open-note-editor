import type { NoteBlock } from "./document.ts"
import { isPlainObject } from "./errors.ts"

const escapeMd = (text: string) =>
  text
    .replace(/([\\*_`[\]~<>])/g, "\\$1")
    .replace(/&(?=[a-zA-Z#])/g, "\\&")

const escapeCell = (text: string) => text.replace(/\|/g, "\\|").replace(/  \r?\n|\r?\n/g, "<br>")
const cleanLabel = (label: string) => label.replace(/--+/g, "-").replace(/[<>]/g, "").trim() || "unknown"
const formatUrl = (url: string) =>
  url
    .replace(/\\/g, "%5C")
    .replace(/</g, "%3C")
    .replace(/>/g, "%3E")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/\s/g, "%20")

const isPunct = (ch: string) => ch.length > 0 && /[\p{P}\p{S}]/u.test(ch)
const isWord = (ch: string) => ch.length > 0 && !/\s/.test(ch) && !isPunct(ch)

function escapeParagraphLineStart(line: string): string {
  if (/^ {4}/.test(line)) return `&#32;${line.slice(1)}`
  const blockStart = /^( {0,3})(#{1,6}(?:[ \t]|$)|[-+*](?:[ \t]|$)|=+[ \t]*$|-+[ \t]*$)/.exec(line)
  if (blockStart) return `${blockStart[1]}\\${line.slice(blockStart[1].length)}`
  const orderedStart = /^( {0,3})(\d{1,9})([.)])(?=[ \t]|$)/.exec(line)
  if (orderedStart) return `${orderedStart[1]}${orderedStart[2]}\\${orderedStart[3]}${line.slice(orderedStart[0].length)}`
  return line
}

function longestBacktickRun(text: string): number {
  let max = 0
  let cur = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 96) { if (++cur > max) max = cur } else cur = 0
  }
  return max
}

function wrapStyles(
  escapedText: string,
  styles: Record<string, unknown> | undefined,
  prevChar: string,
  nextChar: string,
  rawCore?: string,
): string {
  if (!styles) return escapedText
  const hasEmphasis = Boolean(styles.bold || styles.italic || styles.strike || styles.underline)
  if (!hasEmphasis) return escapedText

  const parts = /^([ \t]*)([\s\S]*?)([ \t]*)$/.exec(escapedText)
  const leading = parts ? parts[1] : ""
  const core = parts ? parts[2] : escapedText
  const trailing = parts ? parts[3] : ""
  if (!core) return escapedText

  const checkCore = rawCore ?? core
  const badOpen = !leading && isPunct(checkCore[0] ?? "") && isWord(prevChar)
  const badClose = !trailing && isPunct(checkCore[checkCore.length - 1] ?? "") && isWord(nextChar)
  const useHtml = badOpen || badClose

  let out = core
  if (styles.bold) out = useHtml ? `<strong>${out}</strong>` : `**${out}**`
  if (styles.italic) out = useHtml ? `<em>${out}</em>` : `*${out}*`
  if (styles.strike) out = `~~${out}~~`
  if (styles.underline) out = `<u>${out}</u>`
  return `${leading}${out}${trailing}`
}

function renderStyledText(
  text: string,
  styles?: Record<string, unknown>,
  prevChar = "",
  nextChar = "",
  singleLine = false,
): string {
  if (!text) return ""
  if (styles?.code) {
    const codeText = singleLine ? text.replace(/\r?\n/g, " ") : text
    const ticks = "`".repeat(longestBacktickRun(codeText) + 1)
    const pad = codeText.startsWith("`") || codeText.endsWith("`") || (codeText.startsWith(" ") && codeText.endsWith(" ") && codeText.trim().length > 0)
    const span = pad ? `${ticks} ${codeText} ${ticks}` : `${ticks}${codeText}${ticks}`
    return wrapStyles(span, styles, prevChar, nextChar, "`")
  }
  const lines = text.split("\n")
  const sep = singleLine ? "<br>" : "  \n"
  return lines.map((line, i) => {
    if (!line) return ""
    const rawTrimmed = line.trim()
    const lPrev = i === 0 ? prevChar : ""
    const lNext = i === lines.length - 1 ? nextChar : ""
    return wrapStyles(escapeMd(line), styles, lPrev, lNext, rawTrimmed)
  }).join(sep)
}

function itemPlainText(item: unknown): string {
  if (typeof item === "string") return item
  if (!isPlainObject(item)) return ""
  if (item.type === "text" && typeof item.text === "string") return item.text
  if (item.type === "link") {
    if (typeof item.content === "string") return item.content
    if (Array.isArray(item.content)) return item.content.map(itemPlainText).join("")
  }
  return ""
}

function renderInline(content: unknown, singleLine = false): string {
  if (content === undefined || content === null) return ""
  if (typeof content === "string") return renderStyledText(content, undefined, "", "", singleLine)
  if (!Array.isArray(content)) return ""
  const plains = content.map(itemPlainText)
  let out = ""
  for (let i = 0; i < content.length; i++) {
    const item = content[i]
    const prevText = i > 0 ? plains[i - 1] : ""
    const nextText = i + 1 < content.length ? plains[i + 1] : ""
    const prevChar = prevText ? prevText[prevText.length - 1] : ""
    const nextChar = nextText ? nextText[0] : ""
    if (typeof item === "string") out += renderStyledText(item, undefined, prevChar, nextChar, singleLine)
    else if (!isPlainObject(item)) out += "<!-- unsupported inline: unknown -->"
    else if (item.type === "text" && typeof item.text === "string") {
      out += renderStyledText(item.text, isPlainObject(item.styles) ? item.styles : undefined, prevChar, nextChar, singleLine)
    } else if (item.type === "link" && typeof item.href === "string") {
      out += `[${renderInline(item.content, singleLine)}](${formatUrl(item.href)})`
    } else {
      out += `<!-- unsupported inline: ${cleanLabel(typeof item.type === "string" ? item.type : "unknown")} -->`
    }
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
    let markerWidth = 0
    if (type === "paragraph") {
      const t = renderInline(block.content)
      line = t ? prefixLines(t.split("\n").map(escapeParagraphLineStart).join("\n"), indent) : ""
    } else if (type === "heading") {
      const level = Math.max(1, Math.min(6, typeof props.level === "number" ? Math.round(props.level) : 1))
      line = `${indent}${"#".repeat(level)} ${renderInline(block.content, true)}`
    } else if (type === "bulletListItem" || type === "toggleListItem") {
      markerWidth = 2
      line = `${indent}- ${renderInline(block.content)}`
    } else if (type === "numberedListItem") {
      const marker = `${num}. `
      markerWidth = marker.length
      line = `${indent}${marker}${renderInline(block.content)}`
    } else if (type === "checkListItem") {
      markerWidth = 2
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

    const listItem = isList(type)
    if (Array.isArray(block.children) && block.children.length > 0) {
      const childIndent = listItem ? `${indent}${" ".repeat(markerWidth)}` : indent
      const firstChild = block.children[0]
      const firstChildIsList = isPlainObject(firstChild) && typeof firstChild.type === "string" && isList(firstChild.type)
      const childSep = listItem && firstChildIsList ? "\n" : "\n\n"
      const childText = renderBlocks(block.children, childIndent)
      if (childText) line = line ? `${line}${childSep}${childText}` : childText
    }
    parts.push({ text: line, list: listItem })
  }

  return parts.map((p, i) => (i === 0 ? p.text : `${parts[i - 1].list && p.list ? "\n" : "\n\n"}${p.text}`)).join("")
}

/** Serializes `NoteBlock[]` to CommonMark/GFM Markdown without a browser DOM. */
export function noteToMarkdown(blocks: readonly NoteBlock[]): string {
  return Array.isArray(blocks) && blocks.length ? renderBlocks(blocks, "") : ""
}
