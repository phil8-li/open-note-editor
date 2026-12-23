import { EditorState, type Transaction } from "@tiptap/pm/state";
import { type NoteBlock, type NoteFile, type NoteMigration } from "./document.ts";
import { type NoteOperation, type NoteOperationOptions, type NoteOperationResult } from "./operations.ts";
export type NoteSession = {
    readonly state: EditorState;
    apply(operations: readonly NoteOperation[], options?: NoteOperationOptions): NoteOperationResult;
    dispatch(transaction: Transaction): void;
    undo(): boolean;
    redo(): boolean;
    toFile(): NoteFile;
    toMarkdown(): string;
    subscribe(listener: () => void): () => void;
};
export declare function createNoteSession(input?: NoteFile | readonly NoteBlock[], options?: {
    migrations?: readonly NoteMigration[];
    schemaVersion?: number;
    onListenerError?: (error: unknown) => void;
}): NoteSession;
