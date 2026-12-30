import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { type NoteHunkOutcome } from "./engine/proposals.ts";
import { type SelectionRange } from "./transactions.ts";
/** The whole note, some blocks, or a selection. */
export type NoteFormatTarget = {
    blockIds?: readonly string[];
    range?: SelectionRange;
};
export type ApprovedNoteFormat = {
    transaction: Transaction;
    sourceBlockIds: string[];
    resultBlockIds: string[];
    outcomes: NoteHunkOutcome[];
    /** The planned blocks that are not in the transaction: `changed`, `duplicate` or `deleted`. */
    left: NoteHunkOutcome[];
};
/**
 * A format plan for the note `read` as one transaction on the note of now, or null when it changes nothing.
 * When the note changed meanwhile, the engine decides for each block if the plan still counts. A moved block is
 * formatted in its new place. Throws when the plan is invalid or when no block is left for it.
 */
export declare function createApprovedNoteFormat(state: EditorState, read: ProseMirrorNode, input: unknown, { blockIds, range }?: NoteFormatTarget): ApprovedNoteFormat | null;
/** What to tell the person about the blocks that a format left out. */
export declare function leftBlocksMessage(left: readonly NoteHunkOutcome[]): string;
