// src/note-state.ts
import { blockToNode } from "@blocknote/core";
import { EditorState } from "@tiptap/pm/state";
import { blockToNodeLossless, encodeNoteBlocks } from "./engine/document.js";
import { UNKNOWN_BLOCK_TYPE } from "./engine/placeholders.js";
var DIRECT_BLOCKS = 150;
function directBlocks(blocks) {
  if (!blocks?.length || blocks.length > DIRECT_BLOCKS) return void 0;
  const { blocks: known, report } = encodeNoteBlocks(blocks);
  return report.unknownBlockIds.length || report.unknownInline || report.preservedPropBlockIds.length ? void 0 : known;
}
function freshNoteState(previous, blocks) {
  const { schema, plugins } = previous;
  const content = blocks?.length ? blocks : [{ type: "paragraph" }];
  const lossless = Boolean(schema.nodes[UNKNOWN_BLOCK_TYPE]);
  const nodes = lossless ? content.map((block) => blockToNodeLossless(block, schema)) : content.map((block) => blockToNode(block, schema));
  const group = schema.nodes.blockGroup.createChecked(null, nodes);
  const doc = schema.topNodeType.createChecked(null, group);
  return EditorState.create({ schema, plugins, doc });
}
export {
  directBlocks,
  freshNoteState
};
