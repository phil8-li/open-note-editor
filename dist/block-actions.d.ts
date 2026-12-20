import { type Node as ProseMirrorNode, type ResolvedPos } from "@tiptap/pm/model";
import { type EditorState, type Transaction } from "@tiptap/pm/state";
import { type NoteBlockType } from "./editor-ui.ts";
import type { TextJustifyMode } from "./fast-justify.ts";
import type { FormatOpportunity } from "./format-detector.ts";
export type BlockLike = {
    id: string;
    type: string;
    props?: Record<string, unknown>;
    children?: readonly BlockLike[];
};
export type BlockAlignmentChoice = "justify" | "left" | "center" | "right";
export type AlignmentMenuState = Record<BlockAlignmentChoice, boolean>;
/** The 10 catalog entries rendered in the 5×2 Turn-into icon grid, in canonical catalog order. */
export declare const TURN_INTO_BLOCK_TYPES: readonly NoteBlockType[];
export declare function defaultBlockId(): string;
/**
 * When the editor selection spans multiple blocks that include `anchorBlock`, all of them are
 * acted on together; otherwise the action applies to `anchorBlock` alone.
 */
export declare function resolveTargetBlocks<T extends BlockLike>(anchorBlock: T, selectionBlocks?: readonly T[] | null): T[];
export declare function isTurnIntoMatch(entry: NoteBlockType, block: BlockLike): boolean;
export declare function canTurnIntoBlock(block: BlockLike): boolean;
export declare function canTurnIntoBlocks(blocks: readonly BlockLike[]): boolean;
export declare function turnIntoUpdateFor(entry: NoteBlockType): {
    type: string;
    props?: Record<string, unknown>;
};
export declare function hasAlignmentProp(block: BlockLike): boolean;
export declare function anyBlockHasAlignment(blocks: readonly BlockLike[]): boolean;
/**
 * Alignment active flags for the Align submenu. "Justify (note default)" is pressed when the
 * block stores `textAlignment === "left"` while the note-level justification mode is active.
 */
export declare function resolveAlignmentState(blocks: readonly BlockLike[], noteTextJustify: TextJustifyMode): AlignmentMenuState | null;
export declare function findBlockOpportunity(opportunities: readonly FormatOpportunity[], targetBlockIds: readonly string[]): FormatOpportunity | null;
export declare function formatDeleteLabel(count: number): string;
export declare function formatTurnIntoTooltip(entry: NoteBlockType, apple?: boolean): {
    title: string;
    hint?: string;
    label: string;
};
export type LocatedBlock = {
    id: string;
    node: ProseMirrorNode;
    pos: number;
    $pos: ResolvedPos;
};
export declare function findBlockInDoc(doc: ProseMirrorNode, blockId: string): LocatedBlock | null;
/** Deep-clones a ProseMirror `blockContainer` (or `bnBlock`) node, assigning fresh IDs at every level. */
export declare function clonePmBlockWithFreshIds(node: ProseMirrorNode, newId?: () => string): ProseMirrorNode;
/** Recursively clones a BlockNote `Block`/`PartialBlock` tree, replacing every block `id` with a fresh ID. */
export declare function clonePartialBlockWithFreshIds<T extends {
    id?: string;
    children?: readonly T[];
}>(block: T, newId?: () => string): T;
/**
 * Duplicates the target block(s) immediately after the last target block in one atomic
 * `closeHistory` transaction, giving every duplicated block and nested child a fresh ID.
 */
export declare function createDuplicateBlocksTransaction(state: EditorState, targetBlockIds: readonly string[], newId?: () => string): {
    transaction: Transaction;
    duplicatedIds: string[];
} | null;
export declare function canNestBlocksInDoc(doc: ProseMirrorNode, targetBlockIds: readonly string[]): boolean;
export declare function canUnnestBlocksInDoc(doc: ProseMirrorNode, targetBlockIds: readonly string[]): boolean;
export declare function canMoveBlocksUpInDoc(doc: ProseMirrorNode, targetBlockIds: readonly string[]): boolean;
export declare function canMoveBlocksDownInDoc(doc: ProseMirrorNode, targetBlockIds: readonly string[]): boolean;
/**
 * Toggles `checked` on every `checkListItem` in `targetBlockIds` within a single transaction,
 * preserving the current selection. Returns null if none of the targets is a `checkListItem`.
 */
export declare function toggleCheckItemsTransaction(state: EditorState, targetBlockIds: readonly string[]): Transaction | null;
/**
 * Picks a surviving block ID to receive the caret after deleting `targetBlockIds`.
 */
export declare function findDeletionFallbackBlockId(doc: ProseMirrorNode, targetBlockIds: readonly string[]): string | null;
