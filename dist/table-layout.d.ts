/** Saved-document limits also constrain widths measured in a live editor. */
export declare const NOTE_TABLE_COLUMN_MIN_WIDTH = 24;
export declare const NOTE_TABLE_COLUMN_MAX_WIDTH = 2000;
export declare const NOTE_TABLE_COLUMN_LIMIT = 50;
export type TableGeometry = {
    columnWidths?: readonly unknown[];
    rows: readonly {
        cells: readonly unknown[];
    }[];
};
export declare function noteTableColumnCount(content: TableGeometry): number;
/** Input is the active editor's untransformed CSS content width, never a guessed
 * page size. This plan is pure and does not mutate content or grant edit access. */
export declare function fitNoteTableColumns(content: TableGeometry, availableWidth: number): number[];
export declare function fitNoteTableWidths(columns: number, availableWidth: number): number[];
/** Table IDs may occur under native columns and other child blocks. A missing,
 * duplicated or non-table identity never supplies a measurement descriptor. */
type NoteTableCandidate = {
    id: string;
    type: string;
    content?: unknown;
    children?: readonly NoteTableCandidate[];
};
export declare function uniqueNoteTable(blocks: readonly NoteTableCandidate[], blockId: string): {
    columns: number;
} | null;
/** clientWidth excludes borders and CSS transforms, but includes padding.
 * Read styles from the element's own window, including compact panel mounts. */
export declare function measureNoteTableFit(element: HTMLElement | null | undefined, content: TableGeometry): {
    availableWidth: number;
    columnWidths: number[];
};
export {};
