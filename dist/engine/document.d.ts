import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { getNoteBlockSchema } from "../block-actions.ts";
export declare const NOTE_FORMAT: "open-note-editor/note";
export declare const NOTE_SCHEMA_VERSION: 1;
export type NoteBlock = {
    id?: string;
    type: string;
    props?: Record<string, unknown>;
    content?: unknown;
    children?: NoteBlock[];
    [extra: string]: unknown;
};
export type NoteFile = {
    format: typeof NOTE_FORMAT;
    schemaVersion: number;
    blocks: NoteBlock[];
    appliedOperations?: string[];
    [extra: string]: unknown;
};
export type NoteMigration = {
    from: number;
    up(blocks: NoteBlock[]): NoteBlock[];
    down(blocks: NoteBlock[]): NoteBlock[];
};
export type NoteOpenReport = {
    schemaVersion: number;
    migrated: [number, number] | null;
    newerThanReader: boolean;
    unknownBlockIds: string[];
    unknownInline: number;
    preservedPropBlockIds: string[];
};
/**
 * Restores any placeholder blocks, inline items, preserved props or preserved styles back to
 * their original JSON shape so encoding is idempotent even if a host saved `editor.document`.
 */
export declare function decodeNoteBlock(raw: unknown): NoteBlock;
export type EncodeReport = {
    unknownBlockIds: string[];
    unknownInline: number;
    preservedPropBlockIds: string[];
};
/**
 * Internal lossless encoder shared by `openNote`, `freshNoteState`, and `applyNoteOperations`.
 * Fast path returns the exact input objects when no unknown keys/types/props/styles are present.
 */
export declare function encodeNoteBlocks(blocks: readonly unknown[], blockSchema?: ReturnType<typeof getNoteBlockSchema>, newId?: () => string): {
    blocks: NoteBlock[];
    report: EncodeReport;
};
/**
 * Converts one block (already encoded or raw) into a ProseMirror node in `schema`, falling back
 * to `unknownBlock` if `blockToNode` rejects the structure for any schema reason.
 */
export declare function blockToNodeLossless(rawInput: unknown, schema: Schema, report?: EncodeReport, newId?: () => string, blockSchema?: ReturnType<typeof getNoteBlockSchema>): ProseMirrorNode;
export declare function migrateNote(file: NoteFile, to: number, migrations: readonly NoteMigration[]): NoteFile;
export declare function openNote(input: NoteFile | readonly NoteBlock[], options?: {
    migrations?: readonly NoteMigration[];
    schemaVersion?: number;
    newId?: () => string;
}): {
    doc: ProseMirrorNode;
    report: NoteOpenReport;
};
/**
 * Decodes a ProseMirror document into plain `NoteBlock[]` in their original shapes, stripping
 * every internal placeholder (`unknownBlock`, `unknownInline`, `preservedProps`, `preservedStyles`).
 * Caches each decoded top-level block per immutable ProseMirror `blockContainer` node.
 */
export declare function noteBlocks(doc: ProseMirrorNode): NoteBlock[];
export declare function extractBlockBodyText(body: ProseMirrorNode): string;
export declare function findNoteText(doc: ProseMirrorNode, query: string, options?: {
    limit?: number;
    caseSensitive?: boolean;
}): {
    blockId: string;
    from: number;
    to: number;
    pos: number;
}[];
