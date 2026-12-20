/**
 * Link toolbar (hover/caret link actions) and the Mod+K link popover.
 * SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Also exports shared floating boundary middleware and 500ms-delay MenuTooltip for sibling
 * pkg:menus surfaces (`insert-menu.tsx`, `selection-toolbar.tsx`).
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { type FloatingUIOptions } from "@blocknote/react";
import { type ReactNode } from "react";
/** Finds the word surrounding `offset` inside a text string (`""` if cursor is in whitespace/empty). */
export declare function findWordUnderCaret(text: string, offset: number): {
    start: number;
    end: number;
    word: string;
};
/** Normalizes a pasted/typed link URL, returning "" for blank or unsafe javascript/vbscript/data inputs. */
export declare function normalizeLinkUrl(raw: string): string;
/**
 * Plain Floating UI middleware array: 8px offset, flip within `.one-body` + viewport (never
 * overlapping `.one-toolbar`), and shift with 8px padding and 8px viewport insets.
 */
export declare function noteToolbarMiddleware(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
distance?: number, padding?: number): NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]>;
/**
 * Floating UI middleware for the insert/slash menu: 6px offset, bottom-start preference with
 * vertical flip inside `.one-body` (never overlapping `.one-toolbar`), 8px viewport shift, and a
 * `--one-slash-max-h` height cap equal to the available space.
 */
export declare function noteSlashMiddleware(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
distance?: number, padding?: number): NonNullable<NonNullable<FloatingUIOptions["useFloatingOptions"]>["middleware"]>;
export declare function MenuTooltip({ mainTooltip, secondaryTooltip, placement, fullWidth, disabled, children, }: {
    mainTooltip: string;
    secondaryTooltip?: string;
    placement?: "top" | "bottom" | "right";
    fullWidth?: boolean;
    disabled?: boolean;
    children: ReactNode;
}): import("react").JSX.Element;
/** Opens the anchored link popover for the current selection (used by Selection bar's link button). */
export declare function requestSelectionLinkPopover(editor: BlockNoteEditor<any, any, any>): void;
/** Mounted inside `NoteEditorSurface` (which is rendered with `linkToolbar={false}`). */
export declare function NoteLinkToolbarController(): import("react").JSX.Element;
