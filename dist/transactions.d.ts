import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, type Transaction } from "@tiptap/pm/state";
import type { VoiceFormattedBlock } from "./voice.ts";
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
    /** Stable BlockNote `blockContainer` ID captured when Voice Mode started. */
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
 * Preserves the exact block identity across peer insertions/deletions before the anchor, and
 * latches `valid: false` if the anchored block itself was deleted so a peer reusing the same ID
 * can never silently revive a stale anchor without explicit re-anchoring.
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
 * edits in other blocks.
 */
export declare function createScopedNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, blockIds: readonly string[], input: unknown, newId?: () => string): ScopedNoteFormatResult | null;
/**
 * Format an active ProseMirror selection — supporting multi-block, whole-block,
 * and partial intra-block selections — in one atomic `closeHistory` Undo step.
 *
 * Accepts a `state.doc` that differs from `snapshot` when every target block is
 * still present and unchanged (`current.eq(original)`).
 */
export declare function createSelectionNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, from: number, to: number, input: unknown, newId?: () => string): ScopedNoteFormatResult | null;
export declare function createSelectionNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, range: SelectionRange, input: unknown, newId?: () => string): ScopedNoteFormatResult | null;
/** Append a confirmed transcript as literal paragraphs in one history event. */
export declare function createNoteTranscriptTransaction(state: EditorState, text: string, newId?: () => `${string}-${string}-${string}-${string}-${string}`): Transaction | null;
export type VoiceBlocksTransaction = {
    transaction: Transaction;
    insertedBlockIds: string[];
};
declare function defaultBlockId(): string;
/**
 * Insert formatted voice blocks as native BlockNote blocks in one history
 * event. A trailing empty paragraph (the empty note's placeholder, or the
 * trailing block BlockNote keeps after content) is replaced; otherwise the
 * blocks are appended. The selection moves to the end of the last new block.
 * The new BlockNote IDs are returned so the voice record can find them later.
 */
export declare function createVoiceBlocksTransaction(state: EditorState, blocks: readonly VoiceFormattedBlock[], newId?: () => string): VoiceBlocksTransaction | null;
/** `createVoiceBlocksTransaction` under the name used by earlier drafts of the voice API. */
export declare const createStructuredVoiceBlocksTransaction: typeof createVoiceBlocksTransaction;
/**
 * Insert voice blocks near `anchor` (captured when Voice Mode opened/started):
 * - When `anchor` is a `VoiceInsertionAnchor`, resolves by stable `blockId` across concurrent edits
 *   and throws `VoiceAnchorStaleError` if that block was deleted (preserving the draft for re-anchoring).
 * - When `anchor` is a numeric position inside an empty paragraph block, replaces that block in place.
 * - When inside a non-empty block (or table), inserts immediately after the enclosing block at root level.
 * - When `anchor` is `null` or `undefined`, falls back to `createVoiceBlocksTransaction`.
 */
export declare function createVoiceInsertAtAnchorTransaction(state: EditorState, blocks: readonly VoiceFormattedBlock[], anchorPos?: number | null | VoiceInsertionAnchor, newId?: () => string): VoiceBlocksTransaction | null;
/**
 * Swap previously inserted voice blocks (by BlockNote ID) for `replacement` in
 * one history event: Revert to raw (a string becomes literal paragraphs) and
 * Restore formatted (voice blocks). The replacement lands where the first
 * surviving block is. Blocks the user nested under a voice block are kept and
 * follow the replacement. Returns null when none of the IDs remain.
 */
export declare function createVoiceReplaceBlocksTransaction(state: EditorState, blockIds: readonly string[], replacement: readonly VoiceFormattedBlock[] | string, newId?: () => string): VoiceBlocksTransaction | null;
export {};
