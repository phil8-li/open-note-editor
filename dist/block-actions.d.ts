/**
 * Pure helpers for the Block Actions menu and keyboard model (one-design/SPEC.md §2, §7).
 * Kept React- and DOM-free so every eligibility, targeting, cloning and undo-boundary rule
 * can be unit-tested directly against ProseMirror documents.
 */
import { BlockNoteSchema, type BlockNoteEditor } from "@blocknote/core";
import { type Node as ProseMirrorNode, type ResolvedPos } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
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
 * Shared BlockNote schema extending aligned block specs with `textAlignOverride` (`default: false`)
 * so explicit "Left" alignment persists distinctly from inheriting the note default (`textJustify`)
 * across document serialization, HTML export, and ProseMirror Undo/Redo history, plus placeholder
 * specs (`unknownBlock`, `unknownInline`, `preservedProps`, `preservedStyles`) for lossless opens.
 */
export declare function getNoteBlockSchema(): BlockNoteSchema<import("@blocknote/core").BlockSchemaFromSpecs<{
    readonly audio: import("@blocknote/core").BlockSpec<"audio", {
        readonly backgroundColor: {
            default: "default";
        };
        readonly name: {
            readonly default: "";
        };
        readonly url: {
            readonly default: "";
        };
        readonly caption: {
            readonly default: "";
        };
        readonly showPreview: {
            readonly default: true;
        };
    }, "none">;
    readonly bulletListItem: import("@blocknote/core").BlockSpec<"bulletListItem", {
        readonly backgroundColor: {
            default: "default";
        };
        readonly textColor: {
            default: "default";
        };
        readonly textAlignment: {
            default: "left";
            values: readonly ["left", "center", "right", "justify"];
        };
    }, "inline">;
    readonly checkListItem: import("@blocknote/core").BlockSpec<"checkListItem", {
        readonly backgroundColor: {
            default: "default";
        };
        readonly textColor: {
            default: "default";
        };
        readonly textAlignment: {
            default: "left";
            values: readonly ["left", "center", "right", "justify"];
        };
        readonly checked: {
            readonly default: false;
            readonly type: "boolean";
        };
    }, "inline">;
    readonly codeBlock: import("@blocknote/core").BlockSpec<"codeBlock", {
        readonly language: {
            readonly default: string;
        };
    }, "plain">;
    readonly divider: import("@blocknote/core").BlockSpec<"divider", {}, "none">;
    readonly file: import("@blocknote/core").BlockSpec<"file", {
        readonly backgroundColor: {
            default: "default";
        };
        readonly name: {
            readonly default: "";
        };
        readonly url: {
            readonly default: "";
        };
        readonly caption: {
            readonly default: "";
        };
    }, "none">;
    readonly heading: import("@blocknote/core").BlockSpec<"heading", {
        readonly backgroundColor: {
            default: "default";
        };
        readonly textColor: {
            default: "default";
        };
        readonly textAlignment: {
            default: "left";
            values: readonly ["left", "center", "right", "justify"];
        };
        readonly level: {
            readonly default: 1 | 2 | 3 | 4 | 5 | 6;
            readonly values: readonly number[];
        };
        readonly isToggleable?: {
            readonly default: false;
            readonly optional: true;
        } | undefined;
    }, "inline">;
    readonly image: import("@blocknote/core").BlockSpec<"image", {
        readonly textAlignment: {
            default: "left";
            values: readonly ["left", "center", "right", "justify"];
        };
        readonly backgroundColor: {
            default: "default";
        };
        readonly name: {
            readonly default: "";
        };
        readonly url: {
            readonly default: "";
        };
        readonly caption: {
            readonly default: "";
        };
        readonly showPreview: {
            readonly default: true;
        };
        readonly previewWidth: {
            readonly default: undefined;
            readonly type: "number";
        };
    }, "none">;
    readonly numberedListItem: import("@blocknote/core").BlockSpec<"numberedListItem", {
        readonly backgroundColor: {
            default: "default";
        };
        readonly textColor: {
            default: "default";
        };
        readonly textAlignment: {
            default: "left";
            values: readonly ["left", "center", "right", "justify"];
        };
        readonly start: {
            readonly default: undefined;
            readonly type: "number";
        };
    }, "inline">;
    readonly paragraph: import("@blocknote/core").BlockSpec<"paragraph", {
        backgroundColor: {
            default: "default";
        };
        textColor: {
            default: "default";
        };
        textAlignment: {
            default: "left";
            values: readonly ["left", "center", "right", "justify"];
        };
    }, "inline">;
    readonly quote: import("@blocknote/core").BlockSpec<"quote", {
        readonly backgroundColor: {
            default: "default";
        };
        readonly textColor: {
            default: "default";
        };
    }, "inline">;
    readonly table: import("@blocknote/core").LooseBlockSpec<"table", {
        textColor: {
            default: "default";
        };
    }, "table">;
    readonly toggleListItem: import("@blocknote/core").BlockSpec<"toggleListItem", {
        readonly backgroundColor: {
            default: "default";
        };
        readonly textColor: {
            default: "default";
        };
        readonly textAlignment: {
            default: "left";
            values: readonly ["left", "center", "right", "justify"];
        };
    }, "inline">;
    readonly video: import("@blocknote/core").BlockSpec<"video", {
        textAlignment: {
            default: "left";
            values: readonly ["left", "center", "right", "justify"];
        };
        backgroundColor: {
            default: "default";
        };
        name: {
            default: "";
        };
        url: {
            default: "";
        };
        caption: {
            default: "";
        };
        showPreview: {
            default: boolean;
        };
        previewWidth: {
            default: undefined;
            type: "number";
        };
    }, "none">;
}> | import("@blocknote/core").BlockSchemaFromSpecs<import("@blocknote/core").BlockSpecs>, import("@blocknote/core").InlineContentSchemaFromSpecs<{
    text: {
        config: "text";
        implementation: any;
    };
    link: {
        config: "link";
        implementation: any;
    };
}> | import("@blocknote/core").InlineContentSchemaFromSpecs<NonNullable<import("@blocknote/core").InlineContentSpecs>>, import("@blocknote/core").StyleSchemaFromSpecs<{
    bold: {
        config: {
            type: string;
            propSchema: "boolean";
        };
        implementation: import("@blocknote/core").StyleImplementation<{
            type: string;
            propSchema: "boolean";
        }>;
    };
    italic: {
        config: {
            type: string;
            propSchema: "boolean";
        };
        implementation: import("@blocknote/core").StyleImplementation<{
            type: string;
            propSchema: "boolean";
        }>;
    };
    underline: {
        config: {
            type: string;
            propSchema: "boolean";
        };
        implementation: import("@blocknote/core").StyleImplementation<{
            type: string;
            propSchema: "boolean";
        }>;
    };
    strike: {
        config: {
            type: string;
            propSchema: "boolean";
        };
        implementation: import("@blocknote/core").StyleImplementation<{
            type: string;
            propSchema: "boolean";
        }>;
    };
    code: {
        config: {
            type: string;
            propSchema: "boolean";
        };
        implementation: import("@blocknote/core").StyleImplementation<{
            type: string;
            propSchema: "boolean";
        }>;
    };
    textColor: import("@blocknote/core").StyleSpec<{
        readonly type: "textColor";
        readonly propSchema: "string";
    }>;
    backgroundColor: import("@blocknote/core").StyleSpec<{
        readonly type: "backgroundColor";
        readonly propSchema: "string";
    }>;
}> | import("@blocknote/core").StyleSchemaFromSpecs<import("@blocknote/core").StyleSpecs>>;
/**
 * Alignment active flags for the Align submenu. "Justify (note default)" is pressed when the
 * block stores `textAlignment === "left"` without `textAlignOverride` while the note-level
 * justification mode is active. An explicit "Left" sets `textAlignOverride: true`.
 */
export declare function resolveAlignmentState(blocks: readonly BlockLike[], noteTextJustify: TextJustifyMode, doc?: ProseMirrorNode): AlignmentMenuState | null;
/**
 * Updates `textAlignment` and `textAlignOverride` on every resolved target block in one atomic
 * `closeHistory` transaction so explicit "Left" vs "Justify (note default)" is undoable in one step.
 */
export declare function createBlockAlignmentTransaction(state: EditorState, targetBlockIds: readonly string[], choice: BlockAlignmentChoice, noteTextJustify: TextJustifyMode): Transaction | null;
/**
 * Shared Turn-into execution helper used by both the Selection bar and the Block actions menu.
 * Revalidates that all target IDs still exist in `state.doc` and remain compatible before editing.
 */
export declare function executeTurnIntoBlocks(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
targetBlockIds: readonly string[], update: {
    type: string;
    props?: Record<string, unknown>;
}): boolean;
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
export type LocatedBlockPosition = {
    id: string;
    node: ProseMirrorNode;
    pos: number;
    parent: ProseMirrorNode;
    parentPos: number;
    index: number;
    depth: number;
    parentBlock: LocatedBlockPosition | null;
};
export declare function findBlockInDoc(doc: ProseMirrorNode, blockId: string): LocatedBlock | null;
/**
 * Locates requested block IDs in a single linear document walk without calling `doc.resolve`.
 * Returns matches in document order with parent node, parent position, child index and depth.
 * When `topMost` is true, descendants of an already-matched block are omitted from the returned list,
 * while `foundIds` (if provided) still records every matched ID inside matched subtrees.
 */
export declare function locateBlocks(doc: ProseMirrorNode, ids: readonly string[], options?: {
    topMost?: boolean;
    foundIds?: Set<string>;
}): LocatedBlockPosition[];
/**
 * Validates only the nodes touched by `tr` (plus their enclosing containers up to `doc`),
 * avoiding an O(N) full-document `tr.doc.check()` on large documents while preserving every
 * schema invariant.
 */
export declare function checkChangedRanges(tr: Transaction): void;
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
 * preserving the current selection. Also toggles nested `checkListItem`s when their parent is
 * selected. Returns null if none of the targets is a `checkListItem`.
 */
export declare function toggleCheckItemsTransaction(state: EditorState, targetBlockIds: readonly string[]): Transaction | null;
/**
 * Picks a surviving block ID to receive the caret after deleting `targetBlockIds`.
 */
export declare function findDeletionFallbackBlockId(doc: ProseMirrorNode, targetBlockIds: readonly string[]): string | null;
/**
 * Applies top-most block deletions to `tr`:
 * - removes an emptied nested `blockGroup` completely
 * - merges adjacent ranges into a single deletion step
 * - never replaces surviving blocks, so concurrent peer edits in untouched blocks map cleanly.
 */
export declare function applyBlockDeletions(tr: Transaction, matches: readonly LocatedBlockPosition[]): void;
export type SafeDeleteBlocksResult = {
    transaction: Transaction;
    deletedCount: number;
    replacedDocument: boolean;
    fallbackBlockId: string | null;
};
/**
 * Validates every requested block ID against `state.doc`, removes the resolved blocks safely in
 * one `closeHistory` transaction (never wiping the document when IDs are stale or unknown), and
 * places the caret inside a surviving fallback block (or a fresh paragraph only if every top-level
 * block in the document was covered by `targetBlockIds`).
 */
export declare function createDeleteBlocksTransaction(state: EditorState, targetBlockIds: readonly string[], newId?: () => string): SafeDeleteBlocksResult | null;
export type BlockMenuCapabilities = {
    exists: boolean;
    canTurnInto: boolean;
    canNest: boolean;
    canUnnest: boolean;
    canMoveUp: boolean;
    canMoveDown: boolean;
};
/** Single-pass eligibility summary for the Block actions menu. */
export declare function computeBlockMenuCapabilities(doc: ProseMirrorNode, targetBlockIds: readonly string[]): BlockMenuCapabilities;
/**
 * Enforces editability before dispatching any mutation transaction through the editor view.
 * Prevents read-only mutation bypasses even when UI surfaces dispatch raw ProseMirror commands.
 */
export declare function dispatchEditableTransaction(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
tr: Transaction | null | undefined): boolean;
export declare function columnLetters(colIndex: number): string;
export type TableMenuContext = {
    tableBlockId: string;
    hasActiveCell: boolean;
    activeCellPos: number | null;
    rowIndex: number | null;
    colIndex: number | null;
    selectedRowCount: number | null;
    selectedColCount: number | null;
    rowCount: number;
    colCount: number;
    targetLabel: string;
    canAddRowAbove: boolean;
    canAddRowBelow: boolean;
    canDeleteRow: boolean;
    canAddColLeft: boolean;
    canAddColRight: boolean;
    canDeleteCol: boolean;
    canMergeCells: boolean;
    canSplitCell: boolean;
};
export type TableMenuAction = "add-row-above" | "add-row-below" | "delete-row" | "add-col-left" | "add-col-right" | "delete-col" | "merge-cells" | "split-cell";
/**
 * Resolves table row/column/cell actions scoped strictly to `tableBlockId` (or the enclosing
 * selected table when omitted). When the selection lies outside `tableBlockId` (e.g. another
 * table or a paragraph), only genuinely table-wide boundary adds are offered; destructive or
 * cell-specific actions remain disabled until a cell in that table is active.
 */
export declare function resolveTableTargetContext(state: EditorState, tableBlockId?: string): TableMenuContext | null;
/** Returns available row/column/cell actions for the enclosing table, or for `tableBlockId` when given. */
export declare function getTableMenuContext(state: EditorState, tableBlockId?: string): TableMenuContext | null;
export declare function executeTableMenuAction(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
action: TableMenuAction, options?: {
    tableBlockId?: string;
    expectedCellPos?: number | null;
}): boolean;
