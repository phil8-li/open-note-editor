/**
 * Touch formatting commands for the mobile shell, on the live BlockNote editor. Every mutation goes
 * through BlockNote or the editor's own block-action helpers, so Undo/Redo, IDs and selection
 * handling match the desktop menus exactly.
 */
import type { Block, BlockNoteEditor } from "@blocknote/core"
import {
  createDeleteBlocksTransaction, createDuplicateBlocksTransaction, dispatchEditableTransaction,
} from "../../src/block-actions.ts"
import { executeTurnIntoBlocks } from "../../src/turn-into.ts"

export type Editor = BlockNoteEditor<any, any, any> // eslint-disable-line @typescript-eslint/no-explicit-any
type AnyBlock = Block<any, any, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export type BlockKind = "paragraph" | "h1" | "h2" | "h3" | "bullet" | "numbered" | "check" | "quote" | "code" | "table"

export const BLOCK_KINDS: readonly { kind: BlockKind; label: string; hint: string }[] = [
  { kind: "paragraph", label: "Text", hint: "Plain paragraph" },
  { kind: "h1", label: "Heading 1", hint: "Large section" },
  { kind: "h2", label: "Heading 2", hint: "Medium section" },
  { kind: "h3", label: "Heading 3", hint: "Small section" },
  { kind: "bullet", label: "Bulleted list", hint: "Simple list" },
  { kind: "numbered", label: "Numbered list", hint: "Ordered steps" },
  { kind: "check", label: "Checklist", hint: "Track to-dos" },
  { kind: "quote", label: "Quote", hint: "Pull a quote" },
  { kind: "code", label: "Code", hint: "Monospace block" },
  { kind: "table", label: "Table", hint: "3 × 2 grid" },
]

const UPDATES: Record<Exclude<BlockKind, "table">, { type: string; props?: Record<string, unknown> }> = {
  paragraph: { type: "paragraph" },
  h1: { type: "heading", props: { level: 1, isToggleable: false } },
  h2: { type: "heading", props: { level: 2, isToggleable: false } },
  h3: { type: "heading", props: { level: 3, isToggleable: false } },
  bullet: { type: "bulletListItem" },
  numbered: { type: "numberedListItem" },
  check: { type: "checkListItem" },
  quote: { type: "quote" },
  code: { type: "codeBlock" },
}

function newBlock(kind: BlockKind): Record<string, unknown> {
  if (kind === "table") {
    return {
      type: "table",
      content: { type: "tableContent", rows: [{ cells: ["", "", ""] }, { cells: ["", "", ""] }] },
    }
  }
  return { ...UPDATES[kind] }
}

export function currentBlock(editor: Editor | null | undefined): AnyBlock | undefined {
  if (!editor) return undefined
  try { return editor.getTextCursorPosition().block as AnyBlock } catch { return undefined }
}

export function kindOf(block: { type: string; props?: Record<string, unknown> } | undefined): BlockKind | undefined {
  if (!block) return undefined
  switch (block.type) {
    case "paragraph": return "paragraph"
    case "heading": return block.props?.level === 1 ? "h1" : block.props?.level === 3 ? "h3" : "h2"
    case "bulletListItem": return "bullet"
    case "numberedListItem": return "numbered"
    case "checkListItem": return "check"
    case "quote": return "quote"
    case "codeBlock": return "code"
    case "table": return "table"
    default: return undefined
  }
}

const isEmptyParagraph = (block: AnyBlock) => block.type === "paragraph"
  && (!Array.isArray(block.content) || block.content.length === 0)

/** Turns the caret block into `kind`, or back into text when it already is `kind` (toolbar toggles). */
export function toggleBlockKind(editor: Editor, kind: Exclude<BlockKind, "table">): boolean {
  const block = currentBlock(editor)
  if (!block) return false
  const target = kindOf(block) === kind && kind !== "paragraph" ? UPDATES.paragraph : UPDATES[kind]
  const done = executeTurnIntoBlocks(editor, [block.id], target)
  if (done) editor.focus()
  return done
}

/** Inserts a fresh block after the caret block (or replaces an empty paragraph) and puts the caret in it. */
export function insertBlock(editor: Editor, kind: BlockKind): boolean {
  if (!editor.isEditable) return false
  const doc = editor.document as AnyBlock[]
  const anchor = currentBlock(editor) ?? doc[doc.length - 1]
  if (!anchor) return false
  let targetId: string | undefined
  editor.transact(() => {
    if (kind !== "table" && isEmptyParagraph(anchor)) {
      editor.updateBlock(anchor, UPDATES[kind] as never)
      targetId = anchor.id
    } else {
      const [inserted] = editor.insertBlocks([newBlock(kind) as never], anchor, "after")
      targetId = inserted?.id
    }
  })
  if (!targetId) return false
  try { editor.setTextCursorPosition(targetId, "start") } catch { /* tables place the caret themselves */ }
  editor.focus()
  return true
}

export type InlineMark = "bold" | "italic"

export function toggleMark(editor: Editor, mark: InlineMark): void {
  editor.toggleStyles({ [mark]: true } as never)
  editor.focus()
}

export function activeMarks(editor: Editor | null | undefined): Record<string, unknown> {
  if (!editor) return {}
  try { return editor.getActiveStyles() as Record<string, unknown> } catch { return {} }
}

export function selectedText(editor: Editor | null | undefined): string {
  if (!editor) return ""
  try { return editor.getSelectedText() } catch { return "" }
}

/** `example.com` -> `https://example.com`; returns null unless the result is a valid http(s)/mailto/tel URL. */
export function normalizeLink(input: string): string | null {
  const raw = input.trim()
  if (!raw || /\s/u.test(raw)) return null
  const candidate = /^[a-z][\w+.-]*:/iu.test(raw) ? raw : `https://${raw}`
  try {
    const url = new URL(candidate)
    if (!["http:", "https:", "mailto:", "tel:"].includes(url.protocol)) return null
    if ((url.protocol === "http:" || url.protocol === "https:") && !/^[^.]+\.[^.]+/u.test(url.hostname) && url.hostname !== "localhost") return null
    return url.href
  } catch {
    return null
  }
}

export function applyLink(editor: Editor, url: string, text?: string): boolean {
  const href = normalizeLink(url)
  if (!href) return false
  editor.focus()
  editor.createLink(href, text?.trim() || (selectedText(editor) ? undefined : href))
  return true
}

// ---- Block actions ------------------------------------------------------------------------------

export function duplicateBlock(editor: Editor, id: string): boolean {
  const result = createDuplicateBlocksTransaction(editor.prosemirrorState, [id])
  return dispatchEditableTransaction(editor, result?.transaction)
}

export function moveBlock(editor: Editor, id: string, direction: "up" | "down"): void {
  if (direction === "up") editor.moveBlocksUp(id)
  else editor.moveBlocksDown(id)
}

export function turnBlockInto(editor: Editor, id: string, kind: Exclude<BlockKind, "table">): boolean {
  return executeTurnIntoBlocks(editor, [id], UPDATES[kind])
}

export function deleteBlock(editor: Editor, id: string): boolean {
  const result = createDeleteBlocksTransaction(editor.prosemirrorState, [id])
  return dispatchEditableTransaction(editor, result?.transaction)
}

export function blockPosition(editor: Editor, id: string): { index: number; count: number } {
  const doc = editor.document as AnyBlock[]
  return { index: doc.findIndex(block => block.id === id), count: doc.length }
}

/** Plain text of a block's inline content (for sheet subtitles and outlines). */
export function blockText(block: AnyBlock): string {
  const content = block.content as unknown
  if (!Array.isArray(content)) return ""
  return content.map(item => (typeof item === "object" && item && "text" in item ? String(item.text) : "")).join("")
}

export type OutlineEntry = { id: string; level: number; text: string }

export function outlineOf(editor: Editor | null | undefined): { headings: OutlineEntry[]; words: number; blocks: number } {
  if (!editor) return { headings: [], words: 0, blocks: 0 }
  const headings: OutlineEntry[] = []
  let words = 0
  let blocks = 0
  const walk = (list: AnyBlock[]) => {
    for (const block of list) {
      blocks++
      const text = blockText(block)
      const latin = text.match(/[A-Za-z0-9’'-]+/gu)?.length ?? 0
      const cjk = text.match(/[\u3400-\u9fff]/gu)?.length ?? 0
      words += latin + cjk
      if (block.type === "heading" && text.trim()) headings.push({ id: block.id, level: Number(block.props?.level ?? 2), text })
      if (block.children?.length) walk(block.children as AnyBlock[])
    }
  }
  walk(editor.document as AnyBlock[])
  return { headings, words, blocks }
}
