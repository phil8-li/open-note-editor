// src/note-state.ts
import { blockToNode } from "@blocknote/core";
import { EditorState } from "@tiptap/pm/state";
function freshNoteState(previous, blocks) {
  const { schema, plugins } = previous;
  const content = blocks?.length ? blocks : [{ type: "paragraph" }];
  const group = schema.nodes.blockGroup.createChecked(null, content.map((block) => blockToNode(block, schema)));
  const doc = schema.topNodeType.createChecked(null, group);
  return EditorState.create({ schema, plugins, doc });
}
export {
  freshNoteState
};
