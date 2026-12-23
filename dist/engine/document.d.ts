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
export type EncodeReport = {
    unknownBlockIds: string[];
    unknownInline: number;
    preservedPropBlockIds: string[];
};
export declare function decodeNoteBlock(raw: unknown): NoteBlock;
export declare function encodeNoteBlocks(blocks: readonly unknown[], blockSchema?: ReturnType<typeof getNoteBlockSchema>, newId?: () => string): {
    blocks: NoteBlock[];
    report: EncodeReport;
};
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
