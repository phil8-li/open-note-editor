import { updateBlockTr, type BlockNoteEditor, type PartialBlock } from "@blocknote/core"
import { closeHistory } from "@tiptap/pm/history"
import { locateBlocks, TURN_INTO_COMPATIBLE_TYPES } from "./block-actions.ts"
import { finalizeCollabHistoryBoundary } from "./transactions.ts"

/**
 * Shared Turn-into execution helper used by both the Selection bar and the Block actions menu.
 * Revalidates that all target IDs still exist in `state.doc` and remain compatible before editing.
 */
export function executeTurnIntoBlocks(
  editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  targetBlockIds: readonly string[],
  update: { type: string; props?: Record<string, unknown> },
): boolean {
  if (!editor.isEditable || editor.prosemirrorView.composing) return false
  const uniqueIds = Array.from(new Set(targetBlockIds.filter(Boolean)))
  if (!uniqueIds.length) return false

  const converted = editor.transact(tr => {
    const targets = locateBlocks(tr.doc, uniqueIds)
    if (targets.length !== uniqueIds.length || targets.some(({ node }) =>
      !node.firstChild || !TURN_INTO_COMPATIBLE_TYPES.has(node.firstChild.type.name))) return false

    closeHistory(tr)
    // Later edits cannot shift earlier positions, even when converting rich text to code.
    for (const { pos } of targets.reverse()) updateBlockTr(tr, pos, update as PartialBlock)
    return true
  })
  if (converted) {
    // Keep immediate typing out of the conversion's undo group.
    const view = editor.prosemirrorView
    if (!view.composing && !view.isDestroyed) finalizeCollabHistoryBoundary(view)
  }
  return converted
}
