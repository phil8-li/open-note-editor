// src/engine/schema.ts
import { BlockNoteEditor } from "@blocknote/core";
import { getNoteBlockSchema } from "../block-actions.js";
var sharedEditor;
function noteSchema() {
  if (!sharedEditor) {
    sharedEditor = BlockNoteEditor.create({
      schema: getNoteBlockSchema()
      // eslint-disable-line @typescript-eslint/no-explicit-any
    });
  }
  return sharedEditor.pmSchema;
}
export {
  getNoteBlockSchema,
  noteSchema
};
