/**
 * Link toolbar (hover/caret link actions) and the Mod+K link popover.
 * SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Also exports shared floating boundary middleware and 500ms-delay MenuTooltip for sibling
 * pkg:menus surfaces (`insert-menu.tsx`, `selection-toolbar.tsx`).
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { type LinkToolbarProps } from "@blocknote/react";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
export { noteSlashMiddleware, noteToolbarMiddleware } from "./floating-position.ts";
export { findWordUnderCaret, normalizeLinkUrl, validateLinkUrl, requestSelectionLinkPopover, NoteLinkToolbarController, } from "./link-controller.tsx";
export declare function getToolbarButtons(container: HTMLElement | null): HTMLButtonElement[];
export declare function handleToolbarRovingKeyDown(container: HTMLElement | null, event: ReactKeyboardEvent<HTMLElement>): void;
export declare function MenuTooltip({ mainTooltip, secondaryTooltip, placement, fullWidth, disabled, children, }: {
    mainTooltip: string;
    secondaryTooltip?: string;
    placement?: "top" | "bottom" | "right";
    fullWidth?: boolean;
    disabled?: boolean;
    children: ReactNode;
}): import("react").JSX.Element;
export declare function LinkFormFields({ initialUrl, initialText, showTextField, isExisting, error, onClearError, onSubmit, onUnlink, onCancel, }: {
    initialUrl: string;
    initialText: string;
    showTextField: boolean;
    isExisting: boolean;
    error?: string | null;
    onClearError?: () => void;
    onSubmit: (url: string, text: string) => void;
    onUnlink?: () => void;
    onCancel: () => void;
}): import("react").JSX.Element;
export declare function NoteLinkToolbar(props: LinkToolbarProps): import("react").JSX.Element | null;
/** Read-only link toolbar allowing readers to open or copy links when the editor is non-editable. */
export declare function ReadOnlyLinkToolbarHost({ editor }: {
    editor: BlockNoteEditor<any, any, any>;
}): import("react").ReactPortal | null;
