import { type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import { type NoteBlock } from "./document.ts";
export declare const OPERATION_META_KEY: "openNoteEditorOperation";
export declare const MAX_OPERATIONS = 1000;
export declare const MAX_INSERTED_BLOCKS = 2000;
export declare const MAX_OPERATION_CHARS = 1000000;
export declare const MAX_ID_LENGTH = 200;
export declare const DEFAULT_LEDGER_LIMIT = 10000;
export type NotePlace = {
    before: string;
} | {
    after: string;
} | {
    inside: string;
} | {
    at: "start" | "end";
};
export type NoteOperation = {
    type: "insert";
    place: NotePlace;
    blocks: NoteBlock[];
} | {
    type: "replace";
    id: string;
    blocks: NoteBlock[];
} | {
    type: "update";
    id: string;
    blockType?: string;
    props?: Record<string, unknown>;
} | {
    type: "replaceText";
    id: string;
    from: number;
    to: number;
    expect: string;
    text: string;
} | {
    type: "remove";
    ids: string[];
} | {
    type: "move";
    ids: string[];
    place: NotePlace;
};
export type NoteAuthor = {
    kind: "person" | "agent";
    id: string;
    name?: string;
};
export type NoteOperationOptions = {
    operationId?: string;
    author?: NoteAuthor;
    newId?: () => string;
};
export type NoteOperationResult = {
    status: "applied";
    transaction: Transaction;
    blockIds: string[];
} | {
    status: "duplicate" | "unchanged";
};
export type NoteOperationMeta = {
    operationId?: string;
    operationIds?: string[];
    author?: NoteAuthor;
};
export type NoteOperationLedgerState = {
    has(id: string): boolean;
    ids(): string[];
    readonly size: number;
};
export declare function isValidId(value: unknown): value is string;
export declare function isGraphemeBoundary(text: string, offset: number): boolean;
export declare function hasUnpairedSurrogate(text: string): boolean;
export declare function validatePlace(place: unknown, index: number): NotePlace;
export declare function validateAuthor(author: unknown): NoteAuthor;
export declare function validateOperationsStatic(operations: readonly NoteOperation[], counters?: {
    blocks: number;
    chars: number;
}): void;
export declare function findOperationLedgerState(state: EditorState): NoteOperationLedgerState | null;
export declare function hasOperationPrefixInDoc(doc: ProseMirrorNode, operationId: string): boolean;
/**
 * Bounded operation-id ledger plugin. Stores applied operation IDs in insertion order, evicts
 * oldest entries past `limit` (default 10,000), and ignores history undo/redo so an undone
 * operation remains recognized as a duplicate on retry.
 */
export declare function createNoteOperationLedger(options?: {
    limit?: number;
    applied?: readonly string[];
}): Plugin;
/**
 * Validates and compiles a sequence of typed `NoteOperation`s into one atomic, undoable
 * ProseMirror transaction on `state`. Any failure throws `NoteOperationError` and leaves
 * `state` untouched.
 */
export declare function applyNoteOperations(state: EditorState, operations: readonly NoteOperation[], options?: NoteOperationOptions): NoteOperationResult;
