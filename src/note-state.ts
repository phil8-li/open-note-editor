import { blockToNode, type PartialBlock } from "@blocknote/core"
import { EditorState } from "@tiptap/pm/state"
import { blockToNodeLossless, encodeNoteBlocks } from "./engine/document.ts"
import { UNKNOWN_BLOCK_TYPE } from "./engine/placeholders.ts"

/**
 * Up to here a new editor opens the note at once. Then it renders the note twice, first without decorations, but builds
 * its plugin views once. Above this number the second render costs more than the plugin views.
 */
const DIRECT_BLOCKS = 150

/** The blocks that a new editor can open by itself, or undefined for a longer note and for content that BlockNote refuses. */
export function directBlocks(blocks: readonly PartialBlock[] | undefined): PartialBlock[] | undefined {
  if (!blocks?.length || blocks.length > DIRECT_BLOCKS) return undefined
  const { blocks: known, report } = encodeNoteBlocks(blocks)
  return report.unknownBlockIds.length || report.unknownInline || report.preservedPropBlockIds.length ? undefined : known as PartialBlock[]
}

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
