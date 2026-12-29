import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, type Transaction } from "@tiptap/pm/state";
import { OPERATION_META_KEY } from "./operation-id.ts";
import type { VoiceFormattedBlock } from "./voice.ts";
export { OPERATION_META_KEY };
export type ScopedNoteFormatResult = {
    transaction: Transaction;
    sourceBlockIds: string[];
    resultBlockIds: string[];
};
export type SelectionRange = {
    from: number;
    to: number;
};
export declare const VOICE_HISTORY_META_KEY = "openNoteEditorVoice";
export type VoiceInsertionAnchor = {
    /** ID of the BlockNote `blockContainer` around the place. A split can change it. Empty until a new block gets its ID. */
    blockId: string;
    /** Offset inside the block's body content at capture time. */
    relativeOffset: number;
    /** Last known ProseMirror position inside the block, mapped across transactions. */
    pos: number;
    /** False once the anchored block has been removed from the document. */
    valid: boolean;
};
export type VoiceAnchorResolution = {
    status: "resolved";
    blockId: string;
    blockPos: number;
    node: ProseMirrorNode;
    pos: number;
} | {
    status: "stale";
    blockId: string;
} | {
    status: "none";
};
/** Thrown when committing a voice draft whose captured insertion block was deleted/invalidated. */
export declare class VoiceAnchorStaleError extends Error {
    readonly code: "anchor-stale";
    readonly blockId: string;
    constructor(blockId: string, message?: string);
}
/** Capture a stable block-ID + relative-offset anchor for later voice insertion. */
export declare function captureVoiceInsertionAnchor(state: EditorState): VoiceInsertionAnchor | null;
/**
 * Map a captured `VoiceInsertionAnchor` through any local or remote ProseMirror transaction.
 * The place stays between the same words: a split can take it into the new block, and a moved block takes it along.
 * When the block was deleted, `valid` is false for ever. A new block with the same ID does not bring it back, also not
 * in the same transaction: only an equal body proves a move.
 */
export declare function mapVoiceInsertionAnchor(anchor: VoiceInsertionAnchor | null, tr: Transaction): VoiceInsertionAnchor | null;
/** Resolve a stable `VoiceInsertionAnchor` against `doc`, distinguishing valid vs deleted/stale. */
export declare function resolveVoiceInsertionAnchor(doc: ProseMirrorNode, anchor: VoiceInsertionAnchor | null | undefined): VoiceAnchorResolution;
export type CollabHistoryViewLike = {
    readonly state: EditorState;
    dispatch: (tr: Transaction) => void;
};
export type CollabHistoryHooks<V extends CollabHistoryViewLike = CollabHistoryViewLike> = {
    isolateBefore?: (tr: Transaction) => Transaction;
    isolateAfter?: (view: V) => void;
    undo?: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean;
};
export type CollabDispatchResult = {
    applied: boolean;
    docAfter: ProseMirrorNode;
};
/** Best-effort post-dispatch undo boundary; never throws after a document mutation has already landed. */
export declare function finalizeCollabHistoryBoundary<V extends CollabHistoryViewLike>(view: V, collab?: CollabHistoryHooks<V>): void;
/**
 * Dispatch a document-mutating transaction with collaborative undo boundary isolation.
 * - Verifies `view.state.doc` actually changed so filtered transactions return `applied: false`.
 * - Isolates post-dispatch boundary errors (`isolateAfter` / `closeHistory`) once the edit has
 *   already landed so callers never treat a committed mutation as failed and retry-duplicate it.
 */
export declare function dispatchWithCollabIsolation<V extends CollabHistoryViewLike>(view: V, transaction: Transaction, collab?: CollabHistoryHooks<V>): CollabDispatchResult;
/**
 * Filter `blockIds` to the `blockContainer` IDs actually present in `doc`.
 * Checks around `hintPos` first so normal voice insertions stay O(inserted blocks) on 10k-block docs.
 */
export declare function findAppliedBlockIds(doc: ProseMirrorNode, blockIds: readonly string[], hintPos?: number): string[];
export declare function createNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, input: unknown, newId?: typeof defaultBlockId): Transaction | null;
/**
 * Format ONLY the targeted `blockIds` in one atomic `closeHistory` transaction,
 * leaving every untouched sibling block (including images, tables, codeBlocks,
 * comments, and unrelated paragraphs) untouched in ProseMirror.
 *
 * Accepts a `state.doc` that differs from `snapshot` when every target block is
 * still present and unchanged (`current.eq(original)`), preserving concurrent
 * edits in other blocks. Also formats targeted blocks that are nested inside
 * other containers (such as quotes or list items) while leaving their parents intact.
 */
export declare function createScopedNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, blockIds: readonly string[], input: unknown, newId?: () => string): ScopedNoteFormatResult | null;
/**
 * Format an active ProseMirror selection — supporting multi-block, whole-block,
 * and partial intra-block selections — in one atomic `closeHistory` Undo step.
 *
 * Accepts a `state.doc` that differs from `snapshot` when every target block is
 * still present and unchanged (`current.eq(original)`). Also formats targeted
 * blocks nested inside other containers (such as quotes or list items).
 */
export declare function createSelectionNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, from: number, to: number, input: unknown, newId?: () => string): ScopedNoteFormatResult | null;
export declare function createSelectionNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, range: SelectionRange, input: unknown, newId?: () => string): ScopedNoteFormatResult | null;
export type NoteCommitOptions = {
    operationId?: string;
};
/**
 * Append a confirmed transcript as literal paragraphs in one history event.
 *
 * When `options.operationId` is given, inserted top-level block `n` gets id
 * `${operationId}/${n}`, the transaction carries `openNoteEditorOperation` meta,
 * and retries return `null` if the operation is already in the ledger or document.
 * Without a ledger plugin (`spec.noteOperationLedger`), a retry after the user
 * deleted or undid every inserted block inserts again.
 */
export declare function createNoteTranscriptTransaction(state: EditorState, text: string, newId?: () => string, options?: NoteCommitOptions): Transaction | null;
export type VoiceBlocksTransaction = {
    transaction: Transaction;
    insertedBlockIds: string[];
    duplicate?: true;
    replaced?: {
        blockId: string;
        text: string;
    }[];
    keptBlockIds?: string[];
};
declare function defaultBlockId(): string;
/**
 * Insert formatted voice blocks as native BlockNote blocks in one history
 * event. A trailing empty paragraph (the empty note's placeholder, or the
 * trailing block BlockNote keeps after content) is replaced; otherwise the
 * blocks are appended. The selection moves to the end of the last new block.
 * The new BlockNote IDs are returned so the voice record can find them later.
 *
 * When `options.operationId` is given, inserted top-level block `n` gets id
 * `${operationId}/${n}` (overriding `newId`), the transaction carries
 * `openNoteEditorOperation` meta, and retries return an empty transaction with
 * `duplicate: true`. Without a ledger plugin (`spec.noteOperationLedger`), a
 * retry after the user deleted or undid every inserted block inserts again.
 */
export declare function createVoiceBlocksTransaction(state: EditorState, blocks: readonly VoiceFormattedBlock[], newId?: () => string, options?: NoteCommitOptions): VoiceBlocksTransaction | null;
/** `createVoiceBlocksTransaction` under the name used by earlier drafts of the voice API. */
export declare const createStructuredVoiceBlocksTransaction: typeof createVoiceBlocksTransaction;
/**
 * Insert voice blocks near `anchor` (captured when Voice Mode opened/started):
 * - When `options.operationId` is given, checks for a duplicate before the stale-anchor check
 *   so a retry never fails because the anchor was deleted after the first commit landed.
 *   Without a ledger plugin (`spec.noteOperationLedger`), a retry after the user deleted or
 *   undid every inserted block inserts again.
 * - When `anchor` is a `VoiceInsertionAnchor`, resolves by stable `blockId` across concurrent edits
 *   and throws `VoiceAnchorStaleError` if that block was deleted (preserving the draft for re-anchoring).
 * - When `anchor` is a numeric position inside an empty paragraph block, replaces that block in place.
 * - When inside a non-empty block (or table), inserts immediately after the enclosing block at root level.
 * - When `anchor` is `null` or `undefined`, falls back to `createVoiceBlocksTransaction`.
 */
export declare function createVoiceInsertAtAnchorTransaction(state: EditorState, blocks: readonly VoiceFormattedBlock[], anchorPos?: number | null | VoiceInsertionAnchor, newId?: () => string, options?: NoteCommitOptions): VoiceBlocksTransaction | null;
/**
 * Swap previously inserted voice blocks (by BlockNote ID) for `replacement` in
 * one history event: Revert to raw (a string becomes literal paragraphs) and
 * Restore formatted (voice blocks). Always reports `replaced`: the id and full
 * text of each removed block.
 *
 * When `options.expected` is supplied, each matched block is compared against
 * the inserted text after the same text cleaning as the insert:
 * - Edit detection rule: a block counts as edited when its plain text differs
 *   from the expected text, when it carries any inline or body marks (inserted
 *   voice blocks have no marks), or when it contains non-text inline atoms.
 *   Changes only to block type, checklist checked state, nested children, or
 *   added sibling blocks do not count as edits of that block's text.
 * - Edited blocks stay in place and are listed in `keptBlockIds`. Unedited
 *   blocks are removed. When any block is kept, the replacement is inserted
 *   immediately after the last kept block; when all blocks are kept, the
 *   transaction is a pure insert.
 * - Blocks the user nested under a removed voice block are kept and follow the
 *   replacement. Returns null when none of the IDs remain.
 * - When `options.operationId` is given, duplicate deliveries return an empty
 *   transaction with `duplicate: true`. Without a ledger plugin
 *   (`spec.noteOperationLedger`), a retry after deleting or undoing every
 *   inserted block applies again.
 */
export declare function createVoiceReplaceBlocksTransaction(state: EditorState, blockIds: readonly string[], replacement: readonly VoiceFormattedBlock[] | string, newId?: () => string, options?: NoteCommitOptions & {
    expected?: readonly VoiceFormattedBlock[] | string;
}): VoiceBlocksTransaction | null;
