import type { NoteBlock } from "./document.ts"

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function escapeMarkdownText(text: string): string {
  return text.replace(/([\\*_`[\]~<>])/g, "\\$1")
}

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>")
}

function escapeCommentLabel(label: string): string {
  return label.replace(/--+/g, "-").replace(/[<>]/g, "").trim() || "unknown"
}

function longestBacktickRun(text: string): number {
  let max = 0
  let cur = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 96) {
      cur++
      if (cur > max) max = cur
    } else {
      cur = 0
    }
  }
  return max
}

function formatInlineCode(text: string): string {
  const ticks = "`".repeat(longestBacktickRun(text) + 1)
  const needsPad = text.startsWith("`") || text.endsWith("`") || (text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0)
  return needsPad ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`
}

function formatUrl(url: string): string {
  return url.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/g, "%20")
}

function renderStyledText(text: string, styles?: Record<string, unknown>): string {
  if (!text) return ""
  if (styles?.code) {
    let out = formatInlineCode(text)
    if (styles.bold) out = `**${out}**`
    if (styles.italic) out = `*${out}*`
    if (styles.strike) out = `~~${out}~~`
    if (styles.underline) out = `<u>${out}</u>`
    return out
  }

  // Handle hard breaks inside text items.
  const lines = text.split("\n")
  const formattedLines = lines.map(line => {
    if (!line) return ""
    let out = escapeMarkdownText(line)
    if (styles?.bold) out = `**${out}**`
    if (styles?.italic) out = `*${out}*`
    if (styles?.strike) out = `~~${out}~~`
    if (styles?.underline) out = `<u>${out}</u>`
    return out
  })
  return formattedLines.join("  \n")
}

function renderInlineContent(content: unknown): string {
  if (content === undefined || content === null) return ""
  if (typeof content === "string") return renderStyledText(content)
  if (!Array.isArray(content)) return ""

  let out = ""
  for (const item of content) {
    if (typeof item === "string") {
      out += renderStyledText(item)
      continue
    }
    if (!isPlainObject(item)) {
      out += "<!-- unsupported inline: unknown -->"
      continue
    }
    if (item.type === "text" && typeof item.text === "string") {
      out += renderStyledText(item.text, isPlainObject(item.styles) ? item.styles : undefined)
    } else if (item.type === "link" && typeof item.href === "string") {
      const label = renderInlineContent(item.content)
      out += `[${label}](${formatUrl(item.href)})`
    } else {
      const kind = typeof item.type === "string" ? escapeCommentLabel(item.type) : "unknown"
      out += `<!-- unsupported inline: ${kind} -->`
    }
  }
  return out
}

function extractPlainText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  let out = ""
  for (const item of content) {
    if (typeof item === "string") out += item
    else if (isPlainObject(item) && item.type === "text" && typeof item.text === "string") out += item.text
  }
  return out
}

function renderTable(content: unknown): string {
  if (!isPlainObject(content) || content.type !== "tableContent" || !Array.isArray(content.rows) || content.rows.length === 0) {
    return "<!-- unsupported block: table -->"
  }
  const renderedRows: string[][] = []
  let maxCols = 0
  for (const row of content.rows) {
    if (!isPlainObject(row) || !Array.isArray(row.cells)) continue
    const cells = row.cells.map(cell => {
      if (typeof cell === "string") return escapeTableCell(renderInlineContent(cell))
      if (Array.isArray(cell)) return escapeTableCell(renderInlineContent(cell))
      if (isPlainObject(cell) && "content" in cell) return escapeTableCell(renderInlineContent(cell.content))
      return ""
    })
    if (cells.length > maxCols) maxCols = cells.length
    renderedRows.push(cells)
  }
  if (!renderedRows.length || maxCols === 0) return ""

  const padRow = (cells: string[]) => {
    const padded = cells.slice()
    while (padded.length < maxCols) padded.push("")
    return `| ${padded.join(" | ")} |`
  }

  const lines: string[] = []
  lines.push(padRow(renderedRows[0]))
  lines.push(`| ${Array.from({ length: maxCols }, () => "---").join(" | ")} |`)
  for (let i = 1; i < renderedRows.length; i++) {
    lines.push(padRow(renderedRows[i]))
  }
  return lines.join("\n")
}

function isListBlock(type: string): boolean {
  return type === "bulletListItem" || type === "numberedListItem" || type === "checkListItem" || type === "toggleListItem"
}

function renderBlockList(blocks: readonly NoteBlock[], indent: string): string {
  const parts: { text: string; isList: boolean }[] = []
  let numberedCounter = 0

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (!isPlainObject(block) || typeof block.type !== "string") {
      parts.push({ text: `${indent}<!-- unsupported block: unknown -->`, isList: false })
      numberedCounter = 0
      continue
    }

    const props = isPlainObject(block.props) ? block.props : {}
    const type = block.type
    if (type === "numberedListItem") {
      if (numberedCounter === 0 && typeof props.start === "number" && Number.isInteger(props.start) && props.start > 0) {
        numberedCounter = props.start
      } else {
        numberedCounter++
      }
    } else {
      numberedCounter = 0
    }

    let line = ""
    switch (type) {
      case "paragraph": {
        const text = renderInlineContent(block.content)
        line = text ? text.split("\n").map(l => `${indent}${l}`).join("\n") : ""
        break
      }
      case "heading": {
        const rawLevel = typeof props.level === "number" ? Math.round(props.level) : 1
        const level = Math.max(1, Math.min(6, rawLevel))
        line = `${indent}${"#".repeat(level)} ${renderInlineContent(block.content)}`
        break
      }
      case "bulletListItem":
      case "toggleListItem": {
        line = `${indent}- ${renderInlineContent(block.content)}`
        break
      }
      case "numberedListItem": {
        line = `${indent}${numberedCounter}. ${renderInlineContent(block.content)}`
        break
      }
      case "checkListItem": {
        const mark = props.checked ? "x" : " "
        line = `${indent}- [${mark}] ${renderInlineContent(block.content)}`
        break
      }
      case "quote": {
        const body = renderInlineContent(block.content)
        line = body.split("\n").map(l => `${indent}> ${l}`).join("\n")
        break
      }
      case "codeBlock": {
        const code = extractPlainText(block.content)
        const fence = "`".repeat(Math.max(3, longestBacktickRun(code) + 1))
        const lang = typeof props.language === "string" && props.language !== "text" ? props.language : ""
        const rawCode = `${fence}${lang}\n${code}\n${fence}`
        line = indent ? rawCode.split("\n").map(l => `${indent}${l}`).join("\n") : rawCode
        break
      }
      case "divider": {
        line = `${indent}---`
        break
      }
      case "table": {
        const tbl = renderTable(block.content)
        line = indent ? tbl.split("\n").map(l => `${indent}${l}`).join("\n") : tbl
        break
      }
      case "image": {
        const url = typeof props.url === "string" ? formatUrl(props.url) : ""
        const alt = escapeMarkdownText(String(props.caption || props.name || ""))
        line = `${indent}![${alt}](${url})`
        break
      }
      case "video":
      case "audio":
      case "file": {
        const url = typeof props.url === "string" ? formatUrl(props.url) : ""
        const label = escapeMarkdownText(String(props.caption || props.name || url || type))
        line = `${indent}[${label}](${url})`
        break
      }
      default: {
        line = `${indent}<!-- unsupported block: ${escapeCommentLabel(type)} -->`
        break
      }
    }

    if (Array.isArray(block.children) && block.children.length > 0) {
      const childText = renderBlockList(block.children, `${indent}  `)
      if (childText) {
        line = line ? `${line}\n${childText}` : childText
      }
    }

    parts.push({ text: line, isList: isListBlock(type) })
  }

  let output = ""
  for (let i = 0; i < parts.length; i++) {
    const cur = parts[i]
    if (i > 0) {
      const prev = parts[i - 1]
      output += prev.isList && cur.isList ? "\n" : "\n\n"
    }
    output += cur.text
  }
  return output
}

/**
 * Serializes `NoteBlock[]` to CommonMark/GFM Markdown without requiring a browser DOM.
 */
export function noteToMarkdown(blocks: readonly NoteBlock[]): string {
  if (!Array.isArray(blocks) || blocks.length === 0) return ""
  return renderBlockList(blocks, "")
}
