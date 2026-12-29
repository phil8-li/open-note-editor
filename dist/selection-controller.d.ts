import { type ReactNode } from "react";
export type SelectionToolbarProps = {
    /** Called synchronously with the editor's text selection still in place. */
    onComment?: () => void;
    /** Host controls, moved into More on narrow desktop windows. */
    toolbarItems?: ReactNode;
};
/** Mount inside NoteEditorSurface with formattingToolbar={false} to use the selection bar. */
export declare function NoteFormattingToolbarController({ onComment, toolbarItems }: SelectionToolbarProps): import("react").JSX.Element | null;
