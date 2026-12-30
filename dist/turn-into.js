// src/turn-into.ts
import { updateBlockTr } from "@blocknote/core";
import { closeHistory } from "@tiptap/pm/history";
import { locateBlocks, TURN_INTO_COMPATIBLE_TYPES } from "./block-actions.js";
import { finalizeCollabHistoryBoundary } from "./transactions.js";
function executeTurnIntoBlocks(editor, targetBlockIds, update) {
  if (!editor.isEditable || editor.prosemirrorView.composing) return false;
  const uniqueIds = Array.from(new Set(targetBlockIds.filter(Boolean)));
  if (!uniqueIds.length) return false;
  const converted = editor.transact((tr) => {
    const targets = locateBlocks(tr.doc, uniqueIds);
    if (targets.length !== uniqueIds.length || targets.some(({ node }) => !node.firstChild || !TURN_INTO_COMPATIBLE_TYPES.has(node.firstChild.type.name))) return false;
    closeHistory(tr);
    for (const { pos } of targets.reverse()) updateBlockTr(tr, pos, update);
    return true;
  });
  if (converted) {
    const view = editor.prosemirrorView;
    if (!view.composing && !view.isDestroyed) finalizeCollabHistoryBoundary(view);
  }
  return converted;
}
export {
  executeTurnIntoBlocks
};
