"use client";
import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * Selection bar (formatting toolbar). SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Foundation: today's toolbar (BlockNote default items + Auto-format), moved out of
 * note-editor.tsx and reading AI actions from `useNoteActions()`.
 */
import { FormattingToolbar, FormattingToolbarController, getFormattingToolbarItems, useBlockNoteEditor, useComponentsContext, useEditorSelectionChange, } from "@blocknote/react";
import { SparklesIcon } from "@phil8-li/open-icon-library/react";
import { useCallback, useState } from "react";
import { ariaKeyshortcuts, formatShortcut, NOTE_SHORTCUTS } from "./editor-ui.js";
import { detectSelectionFormatOpportunity } from "./format-detector.js";
import { useNoteActions } from "./note-actions.js";
/** Stable module-level toolbar so BlockNote's FormattingToolbarController never remounts it. */
function SelectionFormattingToolbar(props) {
    return _jsxs(FormattingToolbar, { ...props, children: [getFormattingToolbarItems(props.blockTypeSelectItems), _jsx(SelectionAutoFormatButton, {})] });
}
function SelectionAutoFormatButton() {
    const api = useNoteActions();
    const editor = useBlockNoteEditor();
    const Components = useComponentsContext();
    const read = useCallback(() => Boolean(detectSelectionFormatOpportunity(editor.prosemirrorState)), [editor]);
    const [canFormat, setCanFormat] = useState(read);
    const onSelectionChange = useCallback(() => setCanFormat(read()), [read]);
    useEditorSelectionChange(onSelectionChange, editor);
    if (!api?.ai || !api.editable || !Components || !canFormat)
        return null;
    // BlockNote's toolbar button forwards extra props (data-slot, pointer handlers) to its root button.
    const ToolbarButton = Components.FormattingToolbar.Button;
    return _jsxs(_Fragment, { children: [_jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }), _jsxs(ToolbarButton, { className: "one-selection-format-btn", label: "Auto-format selected text", mainTooltip: "Auto-format selection", secondaryTooltip: formatShortcut(NOTE_SHORTCUTS.formatSelection), isDisabled: api.busy, "data-slot": "selection-auto-format", "aria-keyshortcuts": ariaKeyshortcuts("Mod-Shift-F"), onPointerDown: (event) => api.pointerDownSelection(event), onClick: (event) => {
                    api.formatSelection(event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
                }, children: [_jsx(SparklesIcon, { size: 16 }), _jsx("span", { children: "Auto-format" })] })] });
}
/** Mounted inside `NoteEditorSurface` (which is rendered with `formattingToolbar={false}`). */
export function NoteFormattingToolbarController() {
    return _jsx(FormattingToolbarController, { formattingToolbar: SelectionFormattingToolbar });
}
