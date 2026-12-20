"use client";
import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * Selection bar (formatting toolbar). SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Fixed, always-mounted bar: [Turn into ▾] │ B I U S code │ link │ colour ▾ │ ✦ Format
 * (plus BlockNote's TableCellMerge and File* buttons when those block types are selected).
 * Alignment and Nest/Unnest live in the Block menu and on Tab.
 */
import { editorHasBlockWithType, isTableCellSelection } from "@blocknote/core";
import { FileCaptionButton, FileDeleteButton, FileDownloadButton, FilePreviewButton, FileRenameButton, FileReplaceButton, FormattingToolbarController, TableCellMergeButton, useBlockNoteEditor, useComponentsContext, useEditorState, } from "@blocknote/react";
import { Check, ChevronDown, Code2, Link2, SparklesIcon, Table2Icon } from "@phil8-li/open-icon-library/react";
import { useMemo, useState } from "react";
import { ColorSwatchGrid } from "./color-menu.js";
import { BaselineIcon, BLOCK_TYPE_ICONS, BoldIcon, ItalicIcon, StrikethroughIcon, TextIcon, UnderlineIcon, } from "./editor-icons.js";
import { AI_LABELS, ariaKeyshortcuts, blockTypeOf, floatingTransition, formatShortcut, NOTE_BLOCK_TYPES, NOTE_ICON_SIZE, NOTE_ICON_STROKE, NOTE_SHORTCUTS, } from "./editor-ui.js";
import { detectSelectionFormatOpportunity } from "./format-detector.js";
import { MenuTooltip, noteToolbarMiddleware, requestSelectionLinkPopover } from "./link-toolbar.js";
import { useNoteActions } from "./note-actions.js";
const TEXT_STYLES = [
    { style: "bold", label: "Bold", shortcut: "Mod-b", Icon: BoldIcon },
    { style: "italic", label: "Italic", shortcut: "Mod-i", Icon: ItalicIcon },
    { style: "underline", label: "Underline", shortcut: "Mod-u", Icon: UnderlineIcon },
    { style: "strike", label: "Strike", shortcut: "Mod-Shift-s", Icon: StrikethroughIcon },
    { style: "code", label: "Code", shortcut: "Mod-e", Icon: Code2 },
];
const TURN_INTO_ENTRIES = NOTE_BLOCK_TYPES.filter(entry => entry.turnInto);
function TurnIntoButton({ selectedBlocks }) {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const Components = useComponentsContext();
    const [open, setOpen] = useState(false);
    const firstBlock = selectedBlocks[0];
    const availableEntries = useMemo(() => TURN_INTO_ENTRIES.filter(entry => {
        const propTypes = Object.fromEntries(Object.entries(entry.block.props ?? {}).map(([k, v]) => [k, typeof v]));
        return editorHasBlockWithType(editor, entry.block.type, propTypes);
    }), [editor]);
    if (!Components || !firstBlock)
        return null;
    const currentCatalog = blockTypeOf(firstBlock);
    const canConvert = firstBlock.type !== "table" && availableEntries.length > 0;
    const CurrentIcon = (currentCatalog
        ? BLOCK_TYPE_ICONS[currentCatalog.id]
        : firstBlock.type === "table" ? Table2Icon : TextIcon);
    const currentTitle = currentCatalog?.title ?? (firstBlock.type === "table" ? "Table" : "Block");
    const convertTo = (entry) => {
        editor.focus();
        editor.transact(() => {
            for (const block of selectedBlocks) {
                const nextProps = entry.block.type === "heading"
                    ? { level: entry.block.props?.level, isToggleable: false }
                    : entry.block.props;
                editor.updateBlock(block, {
                    type: entry.block.type, // eslint-disable-line @typescript-eslint/no-explicit-any
                    props: nextProps, // eslint-disable-line @typescript-eslint/no-explicit-any
                });
            }
        });
    };
    return (_jsxs(Components.Generic.Menu.Root, { position: "bottom-start", onOpenChange: setOpen, children: [_jsx(MenuTooltip, { mainTooltip: "Turn into", secondaryTooltip: currentTitle, disabled: open, children: _jsx(Components.Generic.Menu.Trigger, { children: _jsxs("button", { type: "button", className: "one-tb-btn one-tb-turn-into", "data-test": "turnInto", "aria-label": `Turn into · ${currentTitle}`, disabled: !canConvert, "data-disabled": !canConvert || undefined, "aria-disabled": !canConvert || undefined, onMouseDown: event => event.preventDefault(), children: [_jsx(CurrentIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }), _jsx(ChevronDown, { size: 11, strokeWidth: NOTE_ICON_STROKE, className: "one-tb-chevron", "aria-hidden": "true" })] }) }) }), canConvert && (_jsxs(Components.Generic.Menu.Dropdown, { className: "bn-menu-dropdown one-turn-into-menu", children: [_jsx(Components.Generic.Menu.Label, { children: "Turn into" }), availableEntries.map(entry => {
                        const Icon = BLOCK_TYPE_ICONS[entry.id];
                        const isCurrent = currentCatalog?.id === entry.id && !firstBlock.props?.isToggleable;
                        const hint = entry.shortcut ? formatShortcut(entry.shortcut) : entry.markdown;
                        return (_jsx(Components.Generic.Menu.Item, { className: "bn-menu-item one-turn-into-item", icon: _jsx(Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }), checked: false, onClick: () => convertTo(entry), children: _jsxs("span", { className: "one-turn-into-row", children: [_jsx("span", { className: "one-turn-into-label", children: entry.title }), isCurrent && _jsx(Check, { size: 14, strokeWidth: NOTE_ICON_STROKE, className: "one-turn-into-check", "aria-hidden": "true" }), hint && _jsx("kbd", { className: "one-kbd", children: hint })] }) }, entry.id));
                    })] }))] }));
}
function BasicFormatButton({ style, label, shortcut, Icon, active }) {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const inSchema = style in editor.schema.styleSchema && editor.schema.styleSchema[style].propSchema === "boolean";
    const disabled = !inSchema || !editor.isEditable;
    return (_jsx(MenuTooltip, { mainTooltip: label, secondaryTooltip: formatShortcut(shortcut), children: _jsx("button", { type: "button", className: "one-tb-btn", "data-test": style, "aria-label": label, "aria-pressed": active, "data-selected": active || undefined, "aria-keyshortcuts": ariaKeyshortcuts(shortcut), disabled: disabled, "data-disabled": disabled || undefined, "aria-disabled": disabled || undefined, onMouseDown: event => event.preventDefault(), onClick: () => {
                if (disabled)
                    return;
                editor.focus();
                editor.toggleStyles({ [style]: true }); // eslint-disable-line @typescript-eslint/no-explicit-any
            }, children: _jsx(Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) }) }));
}
function SelectionLinkButton({ active, disabled }) {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    return (_jsx(MenuTooltip, { mainTooltip: "Create link", secondaryTooltip: formatShortcut(NOTE_SHORTCUTS.link), children: _jsx("button", { type: "button", className: "one-tb-btn", "data-test": "createLink", "aria-label": "Create link", "aria-pressed": active, "data-selected": active || undefined, "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.link), disabled: disabled, "data-disabled": disabled || undefined, "aria-disabled": disabled || undefined, onMouseDown: event => event.preventDefault(), onClick: () => {
                if (!disabled)
                    requestSelectionLinkPopover(editor);
            }, children: _jsx(Link2, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) }) }));
}
function SelectionColorButton({ textColor, backgroundColor }) {
    const Components = useComponentsContext();
    const [open, setOpen] = useState(false);
    if (!Components)
        return null;
    const hasText = textColor && textColor !== "default";
    const hasBg = backgroundColor && backgroundColor !== "default";
    return (_jsxs(Components.Generic.Popover.Root, { open: open, onOpenChange: setOpen, position: "bottom-start", children: [_jsx(MenuTooltip, { mainTooltip: "Colors", disabled: open, children: _jsx(Components.Generic.Popover.Trigger, { children: _jsxs("button", { type: "button", className: "one-tb-btn one-tb-color", "data-test": "colors", "aria-label": "Colors", "aria-expanded": open, "aria-haspopup": "dialog", "data-selected": open || undefined, onMouseDown: event => event.preventDefault(), onClick: () => setOpen(current => !current), children: [_jsx("span", { className: "one-tb-color-glyph", "data-text-color": hasText ? textColor : undefined, "data-background-color": hasBg ? backgroundColor : undefined, children: _jsx(BaselineIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) }), _jsx(ChevronDown, { size: 11, strokeWidth: NOTE_ICON_STROKE, className: "one-tb-chevron", "aria-hidden": "true" })] }) }) }), _jsx(Components.Generic.Popover.Content, { className: "bn-menu-dropdown bn-color-picker-dropdown one-color-popover", variant: "panel-popover", children: _jsx(ColorSwatchGrid, { scope: { kind: "selection" }, onDone: () => setOpen(false) }) })] }));
}
function SelectionAutoFormatButton({ canFormat }) {
    const api = useNoteActions();
    if (!api?.ai || !api.editable)
        return null;
    const disabled = api.busy || !canFormat;
    const tooltip = api.busy
        ? AI_LABELS.selectionBusy
        : canFormat
            ? `${AI_LABELS.selectionLong} · ${formatShortcut(NOTE_SHORTCUTS.formatSelection)}`
            : AI_LABELS.selectionUnavailable;
    return (_jsxs(_Fragment, { children: [_jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }), _jsx(MenuTooltip, { mainTooltip: tooltip, children: _jsxs("button", { type: "button", className: "one-tb-btn one-selection-format-btn", "aria-label": AI_LABELS.selectionLong, disabled: disabled, "data-disabled": disabled || undefined, "aria-disabled": disabled || undefined, "data-slot": "selection-auto-format", "aria-keyshortcuts": ariaKeyshortcuts(NOTE_SHORTCUTS.formatSelection), onMouseDown: event => event.preventDefault(), onPointerDown: (event) => {
                        if (!disabled)
                            api.pointerDownSelection(event);
                    }, onClick: event => {
                        if (!disabled)
                            api.formatSelection(event.currentTarget);
                    }, children: [_jsx(SparklesIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }), _jsx("span", { children: AI_LABELS.selection })] }) })] }));
}
/** Stable module-level toolbar so BlockNote's FormattingToolbarController never remounts it. */
function SelectionFormattingToolbar(_props) {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const Components = useComponentsContext();
    const snapshot = useEditorState({
        editor,
        selector: ({ editor: ed }) => {
            const selectedBlocks = ed.getSelection()?.blocks || [ed.getTextCursorPosition().block];
            const hasInline = Boolean(selectedBlocks.find(block => block.content !== undefined));
            const styles = ed.getActiveStyles();
            const linkUrl = ed.getSelectedLinkUrl();
            const tableCellSel = isTableCellSelection(ed.prosemirrorState.selection);
            const inLinkSchema = "link" in ed.schema.inlineContentSchema && ed.schema.inlineContentSchema.link === "link";
            const canFormat = Boolean(detectSelectionFormatOpportunity(ed.prosemirrorState));
            return {
                selectedBlocks,
                hasInline,
                styles: {
                    bold: "bold" in styles,
                    italic: "italic" in styles,
                    underline: "underline" in styles,
                    strike: "strike" in styles,
                    code: "code" in styles,
                    textColor: styles.textColor || "default",
                    backgroundColor: styles.backgroundColor || "default",
                },
                linkActive: Boolean(linkUrl),
                linkDisabled: !ed.isEditable || !inLinkSchema || tableCellSel,
                canFormat,
            };
        },
    });
    if (!Components)
        return null;
    return (_jsxs(Components.FormattingToolbar.Root, { className: "bn-toolbar bn-formatting-toolbar one-selection-bar", children: [snapshot.hasInline && (_jsxs(_Fragment, { children: [_jsx(TurnIntoButton, { selectedBlocks: snapshot.selectedBlocks }), _jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }), TEXT_STYLES.map(({ style, label, shortcut, Icon }) => (_jsx(BasicFormatButton, { style: style, label: label, shortcut: shortcut, Icon: Icon, active: snapshot.styles[style] }, style))), _jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }), _jsx(SelectionLinkButton, { active: snapshot.linkActive, disabled: snapshot.linkDisabled }), _jsx("span", { className: "one-toolbar-sep", "aria-hidden": "true" }), _jsx(SelectionColorButton, { textColor: snapshot.styles.textColor, backgroundColor: snapshot.styles.backgroundColor }), _jsx(SelectionAutoFormatButton, { canFormat: snapshot.canFormat })] })), _jsx(TableCellMergeButton, {}), _jsx(FileCaptionButton, {}), _jsx(FileReplaceButton, {}), _jsx(FileRenameButton, {}), _jsx(FileDeleteButton, {}), _jsx(FileDownloadButton, {}), _jsx(FilePreviewButton, {})] }));
}
/** Mounted inside `NoteEditorSurface` (which is rendered with `formattingToolbar={false}`). */
export function NoteFormattingToolbarController() {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const floatingUIOptions = useMemo(() => ({
        useFloatingOptions: {
            middleware: noteToolbarMiddleware(editor),
        },
        useTransitionStylesProps: floatingTransition("toolbar"),
    }), [editor]);
    return _jsx(FormattingToolbarController, { formattingToolbar: SelectionFormattingToolbar, floatingUIOptions: floatingUIOptions });
}
