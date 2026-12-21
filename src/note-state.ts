import { blockToNode, type PartialBlock } from "@blocknote/core"
import { EditorState } from "@tiptap/pm/state"

/** Retain the view and plugin definitions, never plugin state or history. */
export function freshNoteState(previous: EditorState, blocks?: readonly PartialBlock[]): EditorState {
  const { schema, plugins } = previous
  const content = blocks?.length ? blocks : [{ type: "paragraph" } as const]
  const group = schema.nodes.blockGroup.createChecked(null, content.map(block => blockToNode(block, schema)))
  const doc = schema.topNodeType.createChecked(null, group)
  return EditorState.create({ schema, plugins, doc })
}
