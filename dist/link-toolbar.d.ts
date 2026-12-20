/**
 * Link toolbar (hover/caret link actions) and the Mod+K link popover.
 * SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Also exports shared floating boundary middleware and 500ms-delay MenuTooltip for sibling
 * pkg:menus surfaces (`insert-menu.tsx`, `selection-toolbar.tsx`).
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { type ReactNode } from "react";
import { noteSlashMiddleware, noteToolbarMiddleware } from "./floating-position.ts";
export { noteSlashMiddleware, noteToolbarMiddleware };
/** Finds the word surrounding `offset` inside a text string (`""` if cursor is in whitespace/empty). */
export declare function findWordUnderCaret(text: string, offset: number): {
    start: number;
    end: number;
    word: string;
};
/** Normalizes a pasted/typed link URL, returning "" for blank or unsafe javascript/vbscript/data inputs. */
export declare function normalizeLinkUrl(raw: string): string;
/**
 * Validates raw link input, distinguishing an empty value (intended to unlink an existing link)
 * from malformed or disallowed protocols so invalid submissions stay open with inline validation.
 */
export declare function validateLinkUrl(raw: string): {
    kind: "empty";
} | {
    kind: "invalid";
    reason: string;
} | {
    kind: "valid";
    url: string;
};
export declare function MenuTooltip({ mainTooltip, secondaryTooltip, placement, fullWidth, disabled, children, }: {
    mainTooltip: string;
    secondaryTooltip?: string;
    placement?: "top" | "bottom" | "right";
    fullWidth?: boolean;
    disabled?: boolean;
    children: ReactNode;
}): import("react").JSX.Element;
type OpenLinkEventDetail = {
    range: {
        from: number;
        to: number;
    };
    url: string;
    text: string;
    restoreEl?: HTMLElement | null;
};
/** Opens the anchored link popover for the current selection (used by Selection bar's link button and Edit link). */
export declare function requestSelectionLinkPopover(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
detail?: OpenLinkEventDetail): void;
/** Mounted inside `NoteEditorSurface` (which is rendered with `linkToolbar={false}`). */
export declare function NoteLinkToolbarController(): import("react").JSX.Element;
