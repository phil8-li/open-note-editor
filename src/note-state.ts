import { blockToNode, type PartialBlock } from "@blocknote/core"
import { EditorState } from "@tiptap/pm/state"
import { blockToNodeLossless } from "./engine/document.ts"
import { UNKNOWN_BLOCK_TYPE } from "./engine/placeholders.ts"

/** Retain the view and plugin definitions, never plugin state or history. */
export function freshNoteState(previous: EditorState, blocks?: readonly PartialBlock[]): EditorState {
  const { schema, plugins } = previous
  const content = blocks?.length ? blocks : ([{ type: "paragraph" }] as const)
  const lossless = Boolean(schema.nodes[UNKNOWN_BLOCK_TYPE])
  const nodes = lossless
    ? content.map(block => blockToNodeLossless(block, schema))
    : content.map(block => blockToNode(block, schema))
  const group = schema.nodes.blockGroup.createChecked(null, nodes)
  const doc = schema.topNodeType.createChecked(null, group)
  return EditorState.create({ schema, plugins, doc })
}
