// src/note-state.ts
import { blockToNode, tableContentToNodes } from "@blocknote/core";
import { Fragment } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { blockToNodeLossless, encodeNoteBlocks } from "./engine/document.js";
import { UNKNOWN_BLOCK_TYPE } from "./engine/placeholders.js";
var DIRECT_BLOCKS = 150;
function directBlocks(blocks) {
  if (!blocks?.length || blocks.length > DIRECT_BLOCKS || blocks.some(largeTable)) return void 0;
  const { blocks: known, report } = encodeNoteBlocks(blocks);
  return report.unknownBlockIds.length || report.unknownInline || report.preservedPropBlockIds.length ? void 0 : known;
}
function largeTable(block) {
  return Boolean(block?.type === "table" && (block.content?.rows?.length ?? 0) > DIRECT_BLOCKS || Array.isArray(block?.children) && block.children.some(largeTable));
}
function openBlock(block, schema) {
  if (!largeTable(block)) return blockToNodeLossless(block, schema);
  if (Array.isArray(block.children) && block.children.length) {
    const parent = openBlock({ ...block, children: void 0 }, schema);
    const children = schema.nodes.blockGroup.createChecked(null, block.children.map((child) => openBlock(child, schema)));
    return parent.copy(parent.content.append(Fragment.from(children)));
  }
  const encoded = encodeNoteBlocks([block]).blocks[0];
  if (encoded.type !== "table" || !encoded.content) return blockToNodeLossless(block, schema);
  const { content } = encoded, rows = [];
  try {
    for (let first = 0; first < content.rows.length; ) {
      let end = first + 1;
      for (let i = first; i < end; i++) for (const cell of content.rows[i].cells) {
        if (typeof cell === "object" && !Array.isArray(cell)) end = Math.max(end, i + (cell.props?.rowspan ?? 1));
      }
      const headerRows = Math.min(end - first, Math.max(0, (content.headerRows ?? 0) - first));
      const group = { ...content, headerRows, rows: content.rows.slice(first, end) };
      for (const row of tableContentToNodes(group, schema)) rows.push(row);
      first = end;
    }
    const table = schema.nodes.table.createChecked(encoded.props, rows);
    const node = schema.nodes.blockContainer.createChecked({ id: encoded.id, ...encoded.props }, table);
    node.check();
    return node;
  } catch {
    return blockToNodeLossless(block, schema);
  }
}
function freshNoteState(previous, blocks) {
  const { schema, plugins } = previous;
  const content = blocks?.length ? blocks : [{ type: "paragraph" }];
  const lossless = Boolean(schema.nodes[UNKNOWN_BLOCK_TYPE]);
  const nodes = lossless ? content.map((block) => openBlock(block, schema)) : content.map((block) => blockToNode(block, schema));
  const group = schema.nodes.blockGroup.createChecked(null, nodes);
  const doc = schema.topNodeType.createChecked(null, group);
  return EditorState.create({ schema, plugins, doc });
}
export {
  directBlocks,
  freshNoteState
};
