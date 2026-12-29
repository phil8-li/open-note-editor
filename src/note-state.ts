import { blockToNode, tableContentToNodes, type PartialBlock } from "@blocknote/core"
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model"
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
  if (!blocks?.length || blocks.length > DIRECT_BLOCKS || blocks.some(largeTable)) return undefined
  const { blocks: known, report } = encodeNoteBlocks(blocks)
  return report.unknownBlockIds.length || report.unknownInline || report.preservedPropBlockIds.length ? undefined : known as PartialBlock[]
}

function largeTable(block: PartialBlock): boolean {
  return Boolean(block?.type === "table" && (block.content?.rows?.length ?? 0) > DIRECT_BLOCKS
    || Array.isArray(block?.children) && block.children.some(largeTable))
}

/**
 * BlockNote resolves each cell's column by rebuilding the occupancy grid of the whole table.
 * Convert independent rows separately, keeping intersecting rowspans together. Use the normal
 * lossless path for rejected input, including a malformed child of a valid table.
 */
function openBlock(block: PartialBlock, schema: Schema): ProseMirrorNode {
  if (!largeTable(block)) return blockToNodeLossless(block, schema)
  if (Array.isArray(block.children) && block.children.length) {
    const parent = openBlock({ ...block, children: undefined }, schema)
    const children = schema.nodes.blockGroup.createChecked(null, block.children.map(child => openBlock(child, schema)))
    return parent.copy(parent.content.append(Fragment.from(children)))
  }
  const encoded = encodeNoteBlocks([block]).blocks[0] as PartialBlock
  if (encoded.type !== "table" || !encoded.content) return blockToNodeLossless(block, schema)
  const { content } = encoded, rows: ProseMirrorNode[] = []
  try {
    for (let first = 0; first < content.rows.length;) {
      let end = first + 1
      for (let i = first; i < end; i++) for (const cell of content.rows[i].cells) {
        if (typeof cell === "object" && !Array.isArray(cell)) end = Math.max(end, i + (cell.props?.rowspan ?? 1))
      }
      const headerRows = Math.min(end - first, Math.max(0, (content.headerRows ?? 0) - first))
      const group = { ...content, headerRows, rows: content.rows.slice(first, end) }
      for (const row of tableContentToNodes(group, schema)) rows.push(row)
      first = end
    }
    const table = schema.nodes.table.createChecked(encoded.props, rows)
    const node = schema.nodes.blockContainer.createChecked({ id: encoded.id, ...encoded.props }, table)
    node.check()
    return node
  } catch {
    return blockToNodeLossless(block, schema)
  }
}

/** Retain the view and plugin definitions, never plugin state or history. */
export function freshNoteState(previous: EditorState, blocks?: readonly PartialBlock[]): EditorState {
  const { schema, plugins } = previous
  const content = blocks?.length ? blocks : ([{ type: "paragraph" }] as const)
  const lossless = Boolean(schema.nodes[UNKNOWN_BLOCK_TYPE])
  const nodes = lossless
    ? content.map(block => openBlock(block, schema))
    : content.map(block => blockToNode(block, schema))
  const group = schema.nodes.blockGroup.createChecked(null, nodes)
  const doc = schema.topNodeType.createChecked(null, group)
  return EditorState.create({ schema, plugins, doc })
}
