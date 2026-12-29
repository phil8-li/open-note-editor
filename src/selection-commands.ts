import type { BlockNoteEditor } from "@blocknote/core"
import { closeHistory } from "@tiptap/pm/history"
import { TextSelection, type EditorState } from "@tiptap/pm/state"
import type { BlockLike } from "./block-actions.ts"
import { isApplePlatform, isComposingKey } from "./editor-ui.ts"

export const COMPACT_TOOLBAR_QUERY = "(pointer: coarse), (max-width: 560px)"

// BlockNote returns blocks at the shared depth, omitting selected children.
// Visit each selected body, including non-text blocks that veto conversion.
// A child-only range crosses ancestor containers but skips their bodies.
export function selectedTextBlocks({ doc, selection }: EditorState) {
  const blocks: BlockLike[] = []
  if (selection instanceof TextSelection && !selection.empty) {
    doc.nodesBetween(selection.from, selection.to, (node, _pos, parent) => {
      if (parent?.type.name !== "blockContainer" || !node.type.isInGroup("blockContent")) return
      blocks.push({ id: parent.attrs.id, type: node.type.name, props: { ...node.attrs } })
      return false
    })
  }
  return blocks
}

export const COLOR_KINDS = ["textColor", "backgroundColor"] as const
export function selectionColorKinds(editor: BlockNoteEditor<any, any, any>): (typeof COLOR_KINDS)[number][] {
  return editor.isEditable ? COLOR_KINDS.filter(kind => editor.schema.styleSchema[kind]?.propSchema === "string") : []
}

export function clearSelectionFormatting(state: EditorState) {
  const { selection, schema } = state
  if (selection.empty) return null
  const tr = closeHistory(state.tr)
  // Only remove the styles this toolbar sets. Links and host metadata survive.
  for (const name of ["bold", "italic", "underline", "strike", "code", "textColor", "backgroundColor"]) {
    const mark = schema.marks[name]
    if (mark) for (const { $from, $to } of selection.ranges) tr.removeMark($from.pos, $to.pos, mark)
  }
  return tr.docChanged ? tr : null
}

export function canComment(state: EditorState) {
  const { selection, doc } = state
  return selection instanceof TextSelection && !selection.empty && !!doc.textBetween(selection.from, selection.to)
}

export function isCommentShortcut(event: KeyboardEvent, apple = isApplePlatform()) {
  return !event.defaultPrevented && !event.repeat && !isComposingKey(event) && !event.shiftKey && event.altKey
    && !event.getModifierState?.("AltGraph")
    && (apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
    && (event.code === "KeyM" || event.key.toLowerCase() === "m")
}
