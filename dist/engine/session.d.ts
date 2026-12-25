import { EditorState, type Transaction } from "@tiptap/pm/state";
import { type NoteBlock, type NoteFile, type NoteMigration } from "./document.ts";
import { type NoteOperation, type NoteOperationLedgerRecord, type NoteOperationOptions, type NoteOperationResult, type NoteStrictOperationResult, type NoteStrictScope } from "./operations.ts";
export type NoteSession = {
    readonly state: EditorState;
    apply(operations: readonly NoteOperation[], options?: NoteOperationOptions & {
        strict?: never;
    }): NoteOperationResult;
    dispatch(transaction: Transaction): void;
    undo(): boolean;
    redo(): boolean;
    toFile(): NoteFile;
    toMarkdown(): string;
    subscribe(listener: () => void): () => void;
};
/** Opting in also opts in to handling refusals, without widening the existing NoteSession result. */
export type NoteStrictSession = Omit<NoteSession, "apply" | "toFile"> & {
    apply(operations: readonly NoteOperation[], options?: NoteOperationOptions & {
        strict?: NoteStrictScope | undefined;
    }): NoteStrictOperationResult;
    toFile(): NoteFile & {
        operationLedger?: NoteOperationLedgerRecord;
    };
};
type SessionOptions = {
    migrations?: readonly NoteMigration[];
    schemaVersion?: number;
    onListenerError?: (error: unknown) => void;
};
/** Opens a headless note session with history and an operation ledger; pass `strict` for payload and document-scope checks that return refusals. */
export declare function createNoteSession(input: NoteFile | readonly NoteBlock[] | undefined, options: SessionOptions & {
    strict: NoteStrictScope | undefined;
}): NoteStrictSession;
export declare function createNoteSession(input?: NoteFile | readonly NoteBlock[], options?: SessionOptions & {
    strict?: never;
}): NoteSession;
export {};
