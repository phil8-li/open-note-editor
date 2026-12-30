import { type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import { type NoteBlock } from "./document.ts";
import { OPERATION_META_KEY } from "../operation-id.ts";
export { OPERATION_META_KEY };
export declare const MAX_OPERATIONS = 1000;
export declare const MAX_INSERTED_BLOCKS = 2000;
export declare const MAX_OPERATION_CHARS = 1000000;
export declare const MAX_ID_LENGTH = 200;
export declare const MAX_OPERATION_ID_LENGTH = 180;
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
}
/** `cell` is the row and the column in a table, both from 0, as in `content.rows[row].cells[column]`. */
 | {
    type: "replaceText";
    id: string;
    cell?: [number, number];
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
/** A lasting id supplied by the app, not an editor or connection id. */
export type NoteStrictScope = {
    documentId: string;
};
export type NoteOperationRefusal = {
    status: "conflict";
    reason: "payload-mismatch";
    operationId: string;
    expectedDigest: string;
    actualDigest: string;
} | {
    status: "conflict";
    reason: "document-mismatch";
    operationId: string;
    expectedDocumentId: string;
    actualDocumentId: string;
} | {
    status: "unknown";
    reason: "legacy-id-only" | "ledger-evicted" | "no-evidence" | "no-ledger";
    operationId: string;
};
export type NoteStrictOperationResult = NoteOperationResult | NoteOperationRefusal;
/** Oldest first. Id alone for legacy writes; a third field keeps the original note when a file is copied. */
export type NoteOperationLedgerRecord = {
    version: 1;
    documentId: string;
    entries: ([id: string] | [id: string, digest: string] | [id: string, digest: string, documentId: string])[];
    evicted?: string;
};
type Digests = Record<string, string>;
export type NoteOperationMeta = {
    operationId?: string;
    operationIds?: string[];
    author?: NoteAuthor;
    digests?: Digests;
};
type Verdict = {
    status: "new";
    digest: string;
    operations: NoteOperation[];
} | {
    status: "duplicate";
} | NoteOperationRefusal;
export type NoteOperationLedgerState = {
    has(id: string): boolean;
    ids(): string[];
    readonly size: number;
    judge?(id: string, operations: readonly NoteOperation[], doc: ProseMirrorNode, target?: string): Verdict;
    approvalJudge?: NoteOperationLedgerState["judge"];
    record?(): NoteOperationLedgerRecord;
    add?(ids: readonly string[], digests?: Digests): NoteOperationLedgerState;
};
export declare function isValidId(value: unknown): value is string;
export declare function isValidOperationId(value: unknown): value is string;
export declare function isGraphemeBoundary(text: string, offset: number): boolean;
export declare function hasUnpairedSurrogate(text: string): boolean;
export declare function measureJsonChars(root: unknown, counters: {
    chars: number;
}, limit?: number): void;
export declare function validatePlace(place: unknown, index: number): NotePlace;
export declare function validateAuthor(author: unknown): NoteAuthor;
export declare function validateOperationsStatic(operations: readonly NoteOperation[], counters?: {
    blocks: number;
    chars: number;
}): void;
export declare function assignIdsAndCollect(blocks: readonly NoteBlock[], assignTopLevel: (index: number) => string, assignNested: () => string, firstFallbackId?: string): {
    blocks: NoteBlock[];
    allIds: string[];
    topLevelIds: string[];
};
export declare function findOperationLedgerState(state: EditorState): NoteOperationLedgerState | null;
export declare function hasOperationBlocks(doc: ProseMirrorNode, operationId: string): boolean;
/** The ids that the ledger of this state remembers, oldest first. Save them with the note, and pass them as `applied`. */
export declare function appliedNoteOperations(state: EditorState): string[];
/** A detached snapshot for editors without a session. Save it with the blocks and applied ids of this same state. */
export declare function noteOperationLedgerRecord(state: EditorState): NoteOperationLedgerRecord | null;
export declare function validateStrictScope(scope: unknown): NoteStrictScope;
export declare function createNoteOperationLedger(options?: {
    limit?: number;
    applied?: readonly string[];
    strict?: NoteStrictScope;
    record?: NoteOperationLedgerRecord;
}): Plugin;
/** The body that holds the text of a block or of one table cell, and where its text starts after the start of the block. */
export declare function textPlace(block: ProseMirrorNode, cell?: readonly [number, number]): {
    body: ProseMirrorNode;
    start: number;
} | null;
/** Validates and builds one transaction for the operations; pass `strict` to return `conflict` or `unknown` refusals instead of the legacy id-only result. */
export declare function applyNoteOperations(state: EditorState, operations: readonly NoteOperation[], options: NoteOperationOptions & {
    strict: NoteStrictScope | undefined;
}): NoteStrictOperationResult;
export declare function applyNoteOperations(state: EditorState, operations: readonly NoteOperation[], options?: NoteOperationOptions & {
    strict?: never;
}): NoteOperationResult;
