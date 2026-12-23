// src/note-state.ts
import { blockToNode } from "@blocknote/core";
import { EditorState } from "@tiptap/pm/state";
import { blockToNodeLossless } from "./engine/document.js";
import { UNKNOWN_BLOCK_TYPE } from "./engine/placeholders.js";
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
  freshNoteState
};
