// src/selection-commands.ts
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection } from "@tiptap/pm/state";
import { isApplePlatform, isComposingKey } from "./editor-ui.js";
var COMPACT_TOOLBAR_QUERY = "(pointer: coarse), (max-width: 560px)";
function selectedTextBlocks({ doc, selection }) {
  const blocks = [];
  if (selection instanceof TextSelection && !selection.empty) {
    doc.nodesBetween(selection.from, selection.to, (node, _pos, parent) => {
      if (parent?.type.name !== "blockContainer" || !node.type.isInGroup("blockContent")) return;
      blocks.push({ id: parent.attrs.id, type: node.type.name, props: { ...node.attrs } });
      return false;
    });
  }
  return blocks;
}
var COLOR_KINDS = ["textColor", "backgroundColor"];
function selectionColorKinds(editor) {
  return editor.isEditable ? COLOR_KINDS.filter((kind) => editor.schema.styleSchema[kind]?.propSchema === "string") : [];
}
function clearSelectionFormatting(state) {
  const { selection, schema } = state;
  if (selection.empty) return null;
  const tr = closeHistory(state.tr);
  for (const name of ["bold", "italic", "underline", "strike", "code", "textColor", "backgroundColor"]) {
    const mark = schema.marks[name];
    if (mark) for (const { $from, $to } of selection.ranges) tr.removeMark($from.pos, $to.pos, mark);
  }
  return tr.docChanged ? tr : null;
}
function canComment(state) {
  const { selection, doc } = state;
  return selection instanceof TextSelection && !selection.empty && !!doc.textBetween(selection.from, selection.to);
}
function isCommentShortcut(event, apple = isApplePlatform()) {
  return !event.defaultPrevented && !event.repeat && !isComposingKey(event) && !event.shiftKey && event.altKey && !event.getModifierState?.("AltGraph") && (apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && (event.code === "KeyM" || event.key.toLowerCase() === "m");
}
export {
  COLOR_KINDS,
  COMPACT_TOOLBAR_QUERY,
  canComment,
  clearSelectionFormatting,
  isCommentShortcut,
  selectedTextBlocks,
  selectionColorKinds
};
