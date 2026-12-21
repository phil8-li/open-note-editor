import { type DropCursorOptions } from "@blocknote/core/extensions";
/** Drop indicator options passed to `useCreateNoteEditor` (`--one-accent` color applied in CSS). */
export declare const NOTE_DROP_CURSOR: DropCursorOptions;
/** Mounted inside `NoteEditorSurface` (which is rendered with `sideMenu={false}`). */
export declare function NoteSideMenuController(): import("react").JSX.Element | null;
/** Mounted inside `NoteEditorSurface` (which is rendered with `tableHandles={false}`). */
export declare function NoteTableHandlesController(): import("react").JSX.Element;
