import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
export type FormatOpportunityReason = "ordinal-steps" | "parallel-list" | "dense-paragraph" | "section-heading";
export type FormatOpportunity = {
    blockId: string;
    blockIds: readonly string[];
    reason: FormatOpportunityReason;
    /** Concrete 2-word pill label (portable-content-design). */
    label: string;
    /** Specific accessible name for aria-label. */
    ariaLabel: string;
    /** Concise tooltip adding unseen context (never repeating visible text). */
    tooltip: string;
    priority: number;
};
export type SelectionFormatOpportunity = {
    from: number;
    to: number;
    blockIds: readonly string[];
    isPartialBlock: boolean;
    selectedLength: number;
    label: string;
};
/**
 * Inspect top-level `blockContainer` nodes in document order and identify
 * unformatted prose blocks that benefit from structural auto-formatting.
 * Rich media/opaque blocks and already-formatted blocks are skipped cleanly.
 * Uses a per-immutable-node `WeakMap` cache so unchanged blocks do zero regex work.
 */
export declare function detectFormatOpportunities(doc: ProseMirrorNode): FormatOpportunity[];
/**
 * Incrementally update `prevOpportunities` across a ProseMirror `transaction` in O(changed blocks)
 * time while producing the exact same result as `detectFormatOpportunities(transaction.doc)`.
 */
export declare function updateFormatOpportunities(prevDoc: ProseMirrorNode, prevOpportunities: readonly FormatOpportunity[], transaction: Transaction): FormatOpportunity[];
/**
 * Checks whether a transaction altered any top-level block's count, id, type, or heading level
 * in O(changed blocks), including empty-StepMap attribute steps (`AttrStep`, `DocAttrStep`, etc.)
 * in both standalone and mixed transactions.
 */
export declare function hasStructuralBlockChange(transaction: Transaction): boolean;
/** Return the short screen-reader excerpt for one block ID without scanning the whole note. */
export declare function formatOpportunityExcerpt(doc: ProseMirrorNode, blockId: string, hintPos?: number): string | undefined;
/**
 * Inspect the active ProseMirror selection and identify every formatable text
 * block intersecting `[from, to]`, distinguishing partial intra-block selection
 * from whole-block and multi-block selections.
 */
export declare function detectSelectionFormatOpportunity(state: EditorState): SelectionFormatOpportunity | null;
export type ExecutableSelectionFormat = {
    eligible: boolean;
    reason: string;
    opportunity: SelectionFormatOpportunity | null;
};
/**
 * Single eligibility gate shared by Selection toolbar `Format`, `Mod+Shift+F`, and execution:
 * requires an active formatable selection containing at least one paragraph block.
 */
export declare function detectExecutableSelectionFormat(state: EditorState): ExecutableSelectionFormat;
