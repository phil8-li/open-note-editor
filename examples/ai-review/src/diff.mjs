/**
 * Word-level diff and human-readable summaries for review hunks.
 */
import { noteBlocks } from "@phil8-li/open-note-editor/engine"

const MAX_DP_CELLS = 65_536

function inlineText(value) {
  if (typeof value === "string") return value
  if (Array.isArray(value)) return value.map(c => (typeof c === "string" ? c : c?.text ?? "")).join("")
  if (value && typeof value === "object" && "content" in value) return inlineText(value.content)
  return ""
}

/** Extract plain text from any NoteBlock (including BlockNote tableCell objects). */
export function blockPlainText(block) {
  if (!block) return ""
  if (block.content?.type === "tableContent" && Array.isArray(block.content.rows)) {
    return block.content.rows
      .map(r => (r.cells ?? []).map(inlineText).join(" | "))
      .join("\n")
  }
  return inlineText(block.content)
}

/** Bounded token-level LCS diff returning [{ kind: "same"|"del"|"add", text }]. */
export function diffWords(before, after) {
  const a = String(before).match(/\S+|\s+/g) ?? []
  const b = String(after).match(/\S+|\s+/g) ?? []
  const out = []
  const push = (kind, text) => {
    if (!text) return
    const last = out[out.length - 1]
    if (last && last.kind === kind) last.text += text
    else out.push({ kind, text })
  }

  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) p++
  let sa = a.length, sb = b.length
  while (sa > p && sb > p && a[sa - 1] === b[sb - 1]) { sa--; sb-- }

  if (p > 0) push("same", a.slice(0, p).join(""))
  const am = a.slice(p, sa), bm = b.slice(p, sb)
  const m = am.length, n = bm.length
  if (m === 0 && n === 0) {
    // identical
  } else if (m === 0) {
    push("add", bm.join(""))
  } else if (n === 0) {
    push("del", am.join(""))
  } else if (m * n > MAX_DP_CELLS) {
    push("del", am.join(""))
    push("add", bm.join(""))
  } else {
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1))
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = am[i] === bm[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
      }
    }
    let i = 0, j = 0
    while (i < m && j < n) {
      if (am[i] === bm[j]) { push("same", am[i++]); j++ }
      else if (dp[i + 1][j] >= dp[i][j + 1]) push("del", am[i++])
      else push("add", bm[j++])
    }
    while (i < m) push("del", am[i++])
    while (j < n) push("add", bm[j++])
  }
  if (sa < a.length) push("same", a.slice(sa).join(""))
  return out
}

/** Describe one hunk's old/new text and diff tokens against a document snapshot. */
export function describeHunk(hunk, doc, baseDoc, lookup) {
  const liveById = lookup?.liveById ?? new Map(noteBlocks(doc).map(b => [b.id, b]))
  const baseById = lookup?.baseById ?? new Map(noteBlocks(baseDoc).map(b => [b.id, b]))
  const op = hunk.operation
  let kind = op.type, before = "", after = ""
  if (op.type === "replaceText") {
    kind = "rewrite"
    const src = baseById.get(op.id) ?? liveById.get(op.id)
    before = blockPlainText(src)
    const from = Math.max(0, Math.min(before.length, op.from))
    const to = Math.max(from, Math.min(before.length, op.to))
    after = before.slice(0, from) + op.text + before.slice(to)
  } else if (op.type === "insert") {
    kind = "insert"
    after = op.blocks.map(b => `- ${blockPlainText(b)}`).join("\n")
  } else if (op.type === "replace") {
    kind = "table"
    before = blockPlainText(baseById.get(op.id) ?? liveById.get(op.id))
    after = op.blocks.map(blockPlainText).join("\n")
  } else if (op.type === "remove") {
    kind = "remove"
    before = op.ids.map(id => blockPlainText(baseById.get(id) ?? liveById.get(id))).join("\n")
  } else if (op.type === "move") {
    kind = "move"
    const anchorId = "before" in op.place ? op.place.before : "after" in op.place ? op.place.after : null
    const anchorName = anchorId ? (blockPlainText(baseById.get(anchorId) ?? liveById.get(anchorId)) || anchorId) : op.place.at
    const dir = "before" in op.place ? `Before "${anchorName}"` : "after" in op.place ? `After "${anchorName}"` : `At ${op.place.at}`
    const section = op.ids.map(id => blockPlainText(baseById.get(id) ?? liveById.get(id))).join(" — ")
    before = `At end of note\n${section}`
    after = `${dir}\n${section}`
    return {
      kind, before, after,
      tokens: [
        { kind: "del", text: "At end of note" },
        { kind: "same", text: "  →  " },
        { kind: "add", text: dir },
        { kind: "same", text: `\n${section}` },
      ],
    }
  }
  return { kind, before, after, tokens: diffWords(before, after) }
}
