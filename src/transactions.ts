import { closeHistory } from "@tiptap/pm/history"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { TextSelection, type EditorState } from "@tiptap/pm/state"
import { formatNoteDocument, noteFormatSources, readNoteFormatPlan, readNoteFormatSources } from "./auto-format.ts"

export function createNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, input: unknown, newId = () => crypto.randomUUID()) {
  if (!state.doc.eq(snapshot)) throw new Error("The note changed. Request a new format.")
  const plan = readNoteFormatPlan(input, readNoteFormatSources(noteFormatSources(snapshot)))
  const result = formatNoteDocument(snapshot, plan, newId)
  result.check()
  if (result.eq(snapshot)) return null
  const transaction = closeHistory(state.tr).replaceWith(0, snapshot.content.size, result.content)
  const anchor = Math.min(state.selection.from, transaction.doc.content.size)
  return transaction.setSelection(TextSelection.near(transaction.doc.resolve(anchor)))
}

/** Append a confirmed transcript as literal paragraphs in one history event. */
export function createNoteTranscriptTransaction(state: EditorState, text: string, newId = () => crypto.randomUUID()) {
  const transcript = text.trim()
  if (!transcript) return null
  const { schema, doc } = state
  const group = doc.firstChild
  if (group?.type !== schema.nodes.blockGroup) throw new Error("Expected a block note document.")
  const blocks = transcript.split(/\r?\n/u).map(line =>
    schema.nodes.blockContainer.createChecked({ id: newId() },
      schema.nodes.paragraph.createChecked(null, line ? schema.text(line) : undefined)))
  const transaction = closeHistory(state.tr).insert(group.nodeSize - 1, blocks)
  return transaction.setSelection(TextSelection.near(transaction.doc.resolve(group.nodeSize + blocks.reduce((size, block) => size + block.nodeSize, 0) - 1), -1))
}
