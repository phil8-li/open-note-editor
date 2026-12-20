/**
 * Side menu (+ and grip) and drag & drop feedback. SEAM owned by pkg:block-handles
 * (one-design/SPEC.md §4). Foundation stub: BlockNote's default side menu, with the grip opening
 * `BlockActionsMenu` (pkg:block-menu).
 */
import type { DropCursorOptions } from "@blocknote/core/extensions";
/** Drop indicator options passed to `useCreateNoteEditor`. Stub: BlockNote's default. */
export declare const NOTE_DROP_CURSOR: DropCursorOptions | undefined;
/** Mounted inside `NoteEditorSurface` (which is rendered with `sideMenu={false}`). */
export declare function NoteSideMenuController(): import("react").JSX.Element;
/** Mounted inside `NoteEditorSurface` (which is rendered with `tableHandles={false}`). Stub: defaults. */
export declare function NoteTableHandlesController(): import("react").JSX.Element;
