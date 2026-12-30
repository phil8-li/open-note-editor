import { type ReactNode } from "react";
export type SelectionToolbarProps = {
    /** Called synchronously with the editor's text selection still in place. */
    onComment?: () => void;
    /** Host controls, moved into More on narrow desktop panes. */
    toolbarItems?: ReactNode;
    /** Use the visible part of this pane for the selection bar's layout and position. */
    boundary?: HTMLElement | null;
};
/** Mount inside NoteEditorSurface with formattingToolbar={false} to use the selection bar. */
export declare function NoteFormattingToolbarController(props: SelectionToolbarProps): import("react").JSX.Element | null;
