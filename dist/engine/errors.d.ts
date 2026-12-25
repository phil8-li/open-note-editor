export type NoteDocumentErrorCode = "invalid-note" | "migration-missing" | "migration-failed";
export type NoteOperationErrorCode = "invalid-operation" | "block-missing" | "text-changed" | "grapheme-split" | "too-large" | "schema-rejected";
export type NoteProposalErrorCode = "invalid-proposal" | "proposal-closed" | "hunk-missing" | "too-large";
export declare class NoteDocumentError extends Error {
    readonly code: NoteDocumentErrorCode;
    constructor(code: NoteDocumentErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
export declare class NoteOperationError extends Error {
    readonly code: NoteOperationErrorCode;
    readonly index: number;
    readonly blockId: string | null;
    constructor(code: NoteOperationErrorCode, message: string, options?: {
        index?: number;
        blockId?: string | null;
        cause?: unknown;
    });
}
export declare class NoteProposalError extends Error {
    readonly code: NoteProposalErrorCode;
    constructor(code: NoteProposalErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
/** Internal shared guards (not exported from `./engine`). */
export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
export declare function hasOnlyKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean;
