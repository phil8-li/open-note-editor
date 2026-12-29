import { type BlockNoteEditor } from "@blocknote/core";
/**
 * Shared Turn-into execution helper used by both the Selection bar and the Block actions menu.
 * Revalidates that all target IDs still exist in `state.doc` and remain compatible before editing.
 */
export declare function executeTurnIntoBlocks(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
targetBlockIds: readonly string[], update: {
    type: string;
    props?: Record<string, unknown>;
}): boolean;
