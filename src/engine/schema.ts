import { BlockNoteEditor } from "@blocknote/core"
import type { Schema } from "@tiptap/pm/model"
import { getNoteBlockSchema } from "../block-actions.ts"

export { getNoteBlockSchema }

let sharedEditor: BlockNoteEditor<any, any, any> | undefined // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Lazily creates one headless BlockNote editor per process and keeps it alive so
 * BlockNote's internal schema cache stays populated for `blockToNode` and `nodeToBlock`.
 */
export function noteSchema(): Schema {
  if (!sharedEditor) {
    sharedEditor = BlockNoteEditor.create({
      schema: getNoteBlockSchema() as any, // eslint-disable-line @typescript-eslint/no-explicit-any
    })
  }
  return sharedEditor.pmSchema
}
