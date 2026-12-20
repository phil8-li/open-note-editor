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
export declare function createNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, input: unknown, newId?: typeof defaultBlockId): Transaction | null;
/**
 * Format ONLY the targeted top-level `blockIds` in one atomic `closeHistory`
 * transaction, leaving every untouched sibling block (including images, tables,
 * codeBlocks, comments, and unrelated paragraphs) untouched in ProseMirror.
 */
export declare function createScopedNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, blockIds: readonly string[], input: unknown, newId?: () => string): ScopedNoteFormatResult | null;
/**
 * Format an active ProseMirror selection — supporting multi-block, whole-block,
 * and partial intra-block selections — in one atomic `closeHistory` Undo step.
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
 * Insert voice blocks near `anchorPos` (captured when Voice Mode opened/started):
 * - When `anchorPos` sits inside an empty paragraph block, replaces that block in place.
 * - When `anchorPos` sits inside a non-empty block (or inside a table), inserts immediately after
 *   the enclosing block at root level.
 * - When no valid `anchorPos` is present, falls back to `createVoiceBlocksTransaction`.
 */
export declare function createVoiceInsertAtAnchorTransaction(state: EditorState, blocks: readonly VoiceFormattedBlock[], anchorPos?: number | null, newId?: () => string): VoiceBlocksTransaction | null;
/**
 * Swap previously inserted voice blocks (by BlockNote ID) for `replacement` in
 * one history event: Revert to raw (a string becomes literal paragraphs) and
 * Restore formatted (voice blocks). The replacement lands where the first
 * surviving block is. Blocks the user nested under a voice block are kept and
 * follow the replacement. Returns null when none of the IDs remain.
 */
export declare function createVoiceReplaceBlocksTransaction(state: EditorState, blockIds: readonly string[], replacement: readonly VoiceFormattedBlock[] | string, newId?: () => string): VoiceBlocksTransaction | null;
export {};
