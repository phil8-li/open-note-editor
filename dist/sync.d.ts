import { type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Step } from "@tiptap/pm/transform";
/** One commit. `steps` are ProseMirror step JSON values and start at document `version`. */
export type NoteSyncBatch = {
    clientId: string;
    seq: number;
    version: number;
    steps: unknown[];
};
/**
 * The host's connection to the server. Both calls must reject when the network fails or the signal aborts.
 *
 * `push`: accept a batch only when `batch.version` is the current version, and answer `behind` otherwise.
 * A repeated `clientId` and `seq` with the same steps answers `accepted` and changes nothing, because the
 * first answer can be lost. The same `seq` with other steps must fail with `invalid-batch`.
 * `version` in an answer is the current version of the server.
 */
export type NoteSyncTransport = {
    pull(since: number, signal: AbortSignal): Promise<{
        version: number;
        batches: NoteSyncBatch[];
    }>;
    push(batch: NoteSyncBatch, signal: AbortSignal): Promise<{
        status: "accepted" | "behind";
        version: number;
    }>;
};
/** Any durable key-value store. `set` must replace a value completely or not at all. */
export type NoteSyncStorage = {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
};
/** An `EditorView`, or any object that holds a state. `dispatch` must update `state` before it returns. */
export type NoteSyncView = {
    readonly state: EditorState;
    readonly composing?: boolean;
    dispatch(transaction: Transaction): void;
};
/**
 * An edit that sync could not keep.
 * - `target-removed`: someone removed the place of a local edit. `text` is what the user wrote there.
 * - `step-failed`: a local edit no longer fits the document.
 * - `unseen-removed`: a local delete also removed text of another person that this user had not seen yet.
 *
 * `text` is empty for a lost format, delete or image. `content` holds block JSON that `resolve` can restore.
 */
export type NoteSyncConflict = {
    id: string;
    reason: "target-removed" | "step-failed" | "unseen-removed";
    text: string;
    content: unknown[];
    blockId: string | null;
};
export type NoteSyncStatus = {
    phase: "offline" | "syncing" | "synced" | "blocked" | "closed";
    version: number;
    pendingSteps: number;
    /** True when each local edit is on the server or in the storage. A crash loses edits only while this is false. */
    durable: boolean;
    error: NoteSyncError | null;
};
/** `pendingBytes` counts the characters of the unsent edits as JSON, plus 16 for each edit that undo keeps. */
export type NoteSyncLimits = {
    pendingSteps: number;
    pendingBytes: number;
    batchSteps: number;
    conflicts: number;
};
export type NoteSync = {
    status(): NoteSyncStatus;
    /** All unresolved conflicts. Those of an earlier session appear after the storage was read. */
    conflicts(): NoteSyncConflict[];
    /** Restore puts the content back as new blocks in one undo step. Returns false when nothing changed. */
    resolve(id: string, action: "restore" | "discard"): boolean;
    setOnline(online: boolean): void;
    /**
     * Save now, try to sync now, and return the status after that attempt. It also tries again after an error that
     * blocked the sync. While the user composes text online, it waits for the end of the composition.
     */
    flush(): Promise<NoteSyncStatus>;
    /** The server has news, or a composition ended in a view that is not an `EditorView`. It does not end `blocked`. */
    notify(): void;
    /** Abort the open request, save, and stop. Later edits are not saved. */
    close(): Promise<void>;
};
export type NoteSyncErrorCode = "invalid-batch" | "version-gap" | "outbox-full" | "storage-failed" | "transport-failed";
/** The message names the cause and the fix. It never contains note text. */
export declare class NoteSyncError extends Error {
    readonly code: NoteSyncErrorCode;
    constructor(code: NoteSyncErrorCode, message: string, options?: ErrorOptions);
}
/**
 * Tracks the version of the document and the local edits that the server does not have.
 * Use a new `clientId` for each page load, or pass the result of `loadNoteSync`. One note needs one editor
 * state: mount a new editor for another note.
 */
export declare function noteSyncPlugin(options: {
    clientId: string;
    version: number;
}): Plugin;
/**
 * One transaction that applies the batches after the current version and moves the unsent edits on top.
 * Dispatch it before the state changes. A batch of this client that was in flight becomes confirmed.
 */
export declare function receiveNoteBatches(state: EditorState, batches: readonly NoteSyncBatch[]): {
    transaction: Transaction;
    conflicts: NoteSyncConflict[];
};
/**
 * The next batch to push, or null. The answer stays the same until `receiveNoteBatches` confirms or moves it,
 * so a retry after a lost answer is safe. Later edits go into the batch after it. A new batch ends before `limit`
 * steps or `maxBytes` are passed, but it always has one step.
 */
export declare function nextNoteBatch(state: EditorState, limit?: number, maxBytes?: number): NoteSyncBatch | null;
/** The local edits that the server does not have, oldest first, each with the step that undoes it. A run of typing is one edit. */
export declare function unsentNoteSteps(state: EditorState): {
    step: Step;
    inverted: Step;
    addToHistory: boolean;
}[];
/**
 * An in-memory server for tests, demos and one process. A real server must store the document, the batch and the
 * last `seq` of the client in one commit, and must check the permission of the caller before each call.
 * The log is never shortened here, so memory grows with the number of edits.
 */
export declare function createNoteAuthority(options: {
    doc: ProseMirrorNode;
    version?: number;
}): NoteSyncTransport & {
    readonly doc: ProseMirrorNode;
    readonly version: number;
};
/**
 * Read a saved note. Build the state from `doc` with `noteSyncPlugin(saved)`, then apply the `pending` steps in one
 * transaction and create the sync. Returns null when nothing is saved. A damaged record throws and stays in place.
 * `appliedOperations` has the ids of the operation ledger that was in the state. Give them to the new ledger.
 */
export declare function loadNoteSync(storage: NoteSyncStorage, key: string, schema: Schema): Promise<{
    clientId: string;
    version: number;
    doc: ProseMirrorNode;
    pending: Step[];
    appliedOperations: string[];
} | null>;
/**
 * Keep one mounted note in sync. It starts online and pulls at once; call `setOnline(false)` right after it to
 * start offline. Editing never waits for the network or the storage. A transport that never answers holds the loop
 * until `setOnline(false)` or `close()`, so give your requests a time limit.
 */
export declare function createNoteSync(options: {
    view: NoteSyncView;
    transport: NoteSyncTransport;
    storage?: NoteSyncStorage;
    /** Prefix of the storage keys. It must name one note, and one open editor at a time. */
    key?: string;
    onStatus?(status: NoteSyncStatus): void;
    onConflict?(conflict: NoteSyncConflict): void;
    limits?: Partial<NoteSyncLimits>;
}): NoteSync;
