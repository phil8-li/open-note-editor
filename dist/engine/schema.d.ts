import type { Schema } from "@tiptap/pm/model";
import { getNoteBlockSchema } from "../block-actions.ts";
export { getNoteBlockSchema };
/**
 * Lazily creates one headless BlockNote editor per process and keeps it alive so
 * BlockNote's internal schema cache stays populated for `blockToNode` and `nodeToBlock`.
 */
export declare function noteSchema(): Schema;
