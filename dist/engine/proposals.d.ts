import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { type NoteAuthor, type NoteOperation, type NoteOperationRefusal } from "./operations.ts";
export type NoteSource = {
    id: string;
    title?: string;
    url?: string;
    blockId?: string;
};
export type NoteHunk = {
    id: string;
    operation: NoteOperation;
    base: Record<string, string>;
    needs: string[];
    open: boolean;
    status: "pending" | "accepted" | "rejected";
};
export type NoteProposal = {
    version: 1;
    id: string;
    author: NoteAuthor;
    sources: NoteSource[];
    status: "streaming" | "ready" | "cancelled";
    hunks: NoteHunk[];
};
export type NoteHunkConflict = {
    hunkId: string;
    blockId: string | null;
    reason: "block-missing" | "block-changed" | "text-changed" | "needs-hunk";
};
/**
 * What happened to one approved hunk. `applied` and `moved` are in the transaction, the others are not.
 * `blockId` names the block that decided it.
 */
export type NoteHunkOutcome = {
    hunkId: string;
    blockId: string | null;
    outcome: "applied" | "moved" | "changed" | "duplicate" | "deleted";
};
export declare function sameNoteBlock(a: ProseMirrorNode, b: ProseMirrorNode): boolean;
export declare function validateProposal(proposal: unknown, skipCachedOps?: boolean): {
    proposal: NoteProposal;
    counters: {
        blocks: number;
        chars: number;
    };
};
/** Internal helper for `relocateNoteHunk` (not exported from `./engine`). Finds earlier accepted hunks whose blocks/cells/ancestors are referenced by `op`. */
export declare function acceptedNeedsForOperation(doc: ProseMirrorNode, earlierHunks: readonly NoteHunk[], op: NoteOperation): string[];
export declare function createNoteProposal(input: {
    id: string;
    author: NoteAuthor;
    sources?: readonly NoteSource[];
}): NoteProposal;
export declare function extendNoteProposal(proposal: NoteProposal, doc: ProseMirrorNode, operations: readonly NoteOperation[], options?: {
    open?: boolean;
}): NoteProposal;
export declare function extendProposal(proposal: NoteProposal, doc: ProseMirrorNode, operations: readonly NoteOperation[], options?: {
    open?: boolean;
    moveBase?: NoteHunk["base"];
}): NoteProposal;
export declare function appendNoteProposalText(proposal: NoteProposal, hunkId: string, text: string): NoteProposal;
export declare function finishNoteProposal(proposal: NoteProposal, status?: "ready" | "cancelled"): NoteProposal;
export declare function checkNoteProposal(doc: ProseMirrorNode, proposal: NoteProposal): NoteHunkConflict[];
export declare function previewNoteProposal(state: EditorState, proposal: NoteProposal, hunkIds?: readonly string[]): {
    doc: ProseMirrorNode;
    conflicts: NoteHunkConflict[];
};
/**
 * Accepts the chosen ready hunks as one undo step.
 * Hosts that want post-undo duplicate protection across restarts should install `createNoteOperationLedger()`.
 */
export declare function acceptNoteProposal(state: EditorState, proposal: NoteProposal, hunkIds?: readonly string[]): {
    transaction: Transaction | null;
    proposal: NoteProposal;
    accepted: string[];
    conflicts: NoteHunkConflict[];
    /** Strict ledgers only. A refused hunk stays pending and cannot satisfy another hunk's needs. */
    refused?: ({
        hunkId: string;
    } & NoteOperationRefusal)[];
};
/**
 * Applies hunks that a person approved while reading `read`, in one undo step, and says for each hunk what happened.
 * A hunk still counts when its block has the same id, type, text and formatting, also in a new place. A copy is never changed.
 */
export declare function applyApprovedNoteProposal(state: EditorState, read: ProseMirrorNode, proposal: NoteProposal, hunkIds?: readonly string[]): ReturnType<typeof acceptNoteProposal> & {
    outcomes: NoteHunkOutcome[];
};
export declare function rejectNoteProposal(proposal: NoteProposal, hunkIds?: readonly string[]): NoteProposal;
export declare function createNoteFormatProposal(doc: ProseMirrorNode, plan: unknown, input: {
    id: string;
    author: NoteAuthor;
}): NoteProposal;
