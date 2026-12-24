import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
export type NoteAnchor = {
    blockId: string;
    offset: number;
    side: -1 | 1;
    valid: boolean;
};
export declare function createNoteAnchor(doc: ProseMirrorNode, pos: number, side?: -1 | 1): NoteAnchor | null;
/**
 * Maps a `NoteAnchor` through any ProseMirror transaction:
 * - follows the mapping of the whole transaction, so a rebase that undoes and repeats unsent text keeps the place
 * - tracks a moved block by ID, one step after the other
 * - adjusts `offset` for edits inside the same block according to `side` (-1 left, 1 right)
 * - latches `valid: false` permanently once the anchored block is removed.
 */
export declare function mapNoteAnchor(anchor: NoteAnchor, transaction: Transaction): NoteAnchor;
export declare function resolveNoteAnchor(doc: ProseMirrorNode, anchor: NoteAnchor): number | null;
