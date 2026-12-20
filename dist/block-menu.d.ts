/**
 * Block actions menu (grip click, Mod+/ from the caret, Enter on a selected block) and
 * keyboard-anchored popover host. SEAM owned by pkg:block-menu (one-design/SPEC.md §2, §7).
 * Renders inside BlockNote's `Components.Generic.Menu.Dropdown` so it inherits shared menu styling.
 */
import type { Block } from "@blocknote/core";
import { type ReactNode } from "react";
export type BlockActionsMenuProps = {
    children?: ReactNode;
    block?: Block<any, any, any>;
    onClose?: () => void;
};
export declare function BlockActionsMenu(props: BlockActionsMenuProps): import("react").JSX.Element | null;
/**
 * Always-mounted host for keyboard-opened block actions (Mod+/ from the caret, Enter on a selected
 * block), rendered inside `NoteEditorSurface`.
 */
export declare function NoteBlockMenuHost(): import("react").JSX.Element;
