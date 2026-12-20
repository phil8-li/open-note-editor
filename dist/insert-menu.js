"use client";
import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * Insert (slash) menu. SEAM owned by pkg:menus (one-design/SPEC.md §2, §4).
 * Adapts BlockNote's keyed slash items to `NOTE_BLOCK_TYPES` catalog order, merges rare items on
 * non-empty queries, appends "✦ Format note with AI" when AI is active, and renders 32px single-line
 * rows with active-row description, empty state and footer hint.
 */
import { getDefaultSlashMenuItems, SuggestionMenu as SuggestionMenuExtension } from "@blocknote/core/extensions";
import { SuggestionMenuController, useBlockNoteEditor, useExtension, useExtensionState, } from "@blocknote/react";
import { ChevronDown, LoaderCircle, Smile, SparklesIcon } from "@phil8-li/open-icon-library/react";
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { BLOCK_TYPE_ICONS, Heading1Icon, Heading2Icon, Heading3Icon, TextIcon } from "./editor-icons.js";
import { getEditorSurfaceStore, useEditorSurfaceState } from "./editor-surface-state.js";
import { AI_LABELS, formatShortcut, getAiCommandState, isApplePlatform, matchesBlockType, NOTE_BLOCK_TYPES, NOTE_ICON_SIZE, NOTE_ICON_STROKE, NOTE_SHORTCUTS, } from "./editor-ui.js";
import { useFloatingTransition } from "./floating-position.js";
import { MenuTooltip, noteSlashMiddleware } from "./link-toolbar.js";
import { useNoteActions } from "./note-actions.js";
export const ONE_MORE_BLOCKS_KEY = "one_more_blocks";
const SlashExpandContext = createContext(null);
// ---------------------------------------------------------------------------------------------
// Typed key adapter (BlockNote item.key <-> catalog) & rare-item icons
// ---------------------------------------------------------------------------------------------
export const CATALOG_TO_BN_KEY = {
    paragraph: "paragraph",
    heading1: "heading",
    heading2: "heading_2",
    heading3: "heading_3",
    bulletListItem: "bullet_list",
    numberedListItem: "numbered_list",
    checkListItem: "check_list",
    quote: "quote",
    codeBlock: "code_block",
    toggleListItem: "toggle_list",
    divider: "divider",
    table: "table",
    image: "image",
    video: "video",
    audio: "audio",
    file: "file",
};
const GROUP_LABELS = {
    text: "Blocks",
    structure: "Structure",
    media: "Media",
};
const EXTRA_SHORTCUTS = {
    heading_4: "Mod-Alt-4",
    heading_5: "Mod-Alt-5",
    heading_6: "Mod-Alt-6",
};
function rareHeadingIcon(name, tail) {
    return function RareHeading({ size = NOTE_ICON_SIZE, strokeWidth = NOTE_ICON_STROKE, ...props }) {
        return createElement("svg", {
            xmlns: "http://www.w3.org/2000/svg",
            viewBox: "0 0 24 24",
            width: size,
            height: size,
            fill: "none",
            stroke: "currentColor",
            strokeWidth,
            strokeLinecap: "round",
            strokeLinejoin: "round",
            "data-icon": name,
            "aria-hidden": true,
            ...props,
        }, createElement("path", { d: "M4 12h8" }), createElement("path", { d: "M4 18V6" }), createElement("path", { d: "M12 18V6" }), ...tail.map((d, i) => createElement("path", { key: i, d })));
    };
}
const Heading4Icon = rareHeadingIcon("heading-4", ["M17 10v4h4", "M21 10v8"]);
const Heading5Icon = rareHeadingIcon("heading-5", ["M17 13v-3h4", "M17 17.7c.4.2.8.3 1.3.3 1.5 0 2.7-1.1 2.7-2.5S19.8 13 18.3 13H17"]);
const Heading6Icon = rareHeadingIcon("heading-6", ["M17 15a2 2 0 1 0 4 0 2 2 0 1 0-4 0", "M20 10c-2 2-3 3.5-3 5"]);
const EXTRA_KEY_ICONS = {
    heading_4: Heading4Icon,
    heading_5: Heading5Icon,
    heading_6: Heading6Icon,
    toggle_heading: Heading1Icon,
    toggle_heading_2: Heading2Icon,
    toggle_heading_3: Heading3Icon,
    emoji: Smile,
};
function matchesTerms(terms, query) {
    const q = query.trim().toLowerCase();
    if (!q)
        return true;
    return terms.some(term => {
        const lower = term.toLowerCase();
        return lower.startsWith(q) || lower.split(/\s+/).some(word => word.startsWith(q));
    });
}
/**
 * Pure item builder keyed on BlockNote `DefaultSuggestionItem["key"]`.
 * - Featured `NOTE_BLOCK_TYPES` come first in catalog order (using `aliases` + `markdown` triggers).
 * - Non-empty queries merge remaining schema items (H4–6, toggle headings, emoji, …) in "More".
 * - When `hasAi` is true, appends `"Format note with AI"` last (or when matching a query).
 */
export function buildSlashMenuItems({ defaultItems, query, hasAi, onFormatNote, isApple = isApplePlatform(), includeAll = false, includeMore = false, }) {
    const byKey = new Map(defaultItems.map(item => [item.key, item]));
    const usedKeys = new Set();
    const trimmed = query.trim();
    const items = [];
    for (const entry of NOTE_BLOCK_TYPES) {
        const bnKey = CATALOG_TO_BN_KEY[entry.id];
        const bnItem = byKey.get(bnKey);
        if (!bnItem)
            continue;
        usedKeys.add(bnKey);
        const searchOk = !trimmed
            || matchesBlockType(entry, trimmed)
            || (entry.markdown ? entry.markdown.toLowerCase() === trimmed.toLowerCase() : false)
            || (bnItem.aliases ? matchesTerms(bnItem.aliases, trimmed) : false);
        if (!searchOk)
            continue;
        const hint = entry.markdown ?? (entry.shortcut ? formatShortcut(entry.shortcut, isApple) : undefined);
        items.push({
            key: bnKey,
            title: entry.title,
            subtext: bnItem.subtext ?? "",
            group: GROUP_LABELS[entry.group],
            hint,
            iconKind: "catalog",
            catalogId: entry.id,
            aliases: [...entry.aliases, ...(bnItem.aliases ?? [])],
            onItemClick: bnItem.onItemClick,
        });
    }
    let hasHiddenExtras = false;
    for (const bnItem of defaultItems) {
        if (usedKeys.has(bnItem.key))
            continue;
        if (!trimmed && !includeAll) {
            hasHiddenExtras = true;
            continue;
        }
        if (trimmed) {
            const terms = [bnItem.title, ...(bnItem.aliases ?? [])];
            if (!matchesTerms(terms, trimmed))
                continue;
        }
        const chord = EXTRA_SHORTCUTS[bnItem.key];
        items.push({
            key: bnItem.key,
            title: bnItem.title,
            subtext: bnItem.subtext ?? "",
            group: "More",
            hint: chord ? formatShortcut(chord, isApple) : undefined,
            iconKind: "extra",
            aliases: bnItem.aliases ?? [],
            onItemClick: bnItem.onItemClick,
        });
    }
    if (!trimmed && !includeAll && includeMore && hasHiddenExtras) {
        items.push({
            key: ONE_MORE_BLOCKS_KEY,
            title: "More blocks…",
            subtext: "Headings 4–6, toggle headings, emoji",
            group: "More",
            iconKind: "extra",
            aliases: ["more", "all", "blocks"],
            onItemClick: () => { },
        });
    }
    if (hasAi) {
        const aiAliases = ["ai", "format", "auto-format", "autoformat", "format note"];
        if (!trimmed || matchesTerms([AI_LABELS.insert, ...aiAliases], trimmed)) {
            items.push({
                key: "one_format_ai",
                title: AI_LABELS.insert,
                subtext: "Structure notes into headings & lists",
                group: "AI",
                hint: formatShortcut(NOTE_SHORTCUTS.formatNote, isApple),
                iconKind: "ai",
                aliases: aiAliases,
                onItemClick: () => { onFormatNote?.(); },
            });
        }
    }
    return items;
}
function renderSlashIcon(item, aiBusy = false) {
    if (item.iconKind === "ai") {
        return aiBusy
            ? _jsx(LoaderCircle, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-slash-ai-icon one-spin", "aria-hidden": "true" })
            : _jsx(SparklesIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-slash-ai-icon", "aria-hidden": "true" });
    }
    if (item.key === ONE_MORE_BLOCKS_KEY) {
        return _jsx(ChevronDown, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" });
    }
    if (item.iconKind === "catalog" && item.catalogId) {
        const Icon = BLOCK_TYPE_ICONS[item.catalogId];
        return _jsx(Icon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" });
    }
    const ExtraIcon = EXTRA_KEY_ICONS[item.key] ?? TextIcon;
    return _jsx(ExtraIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" });
}
// ---------------------------------------------------------------------------------------------
// Custom SuggestionMenu UI
// ---------------------------------------------------------------------------------------------
const suggestionItemId = (index) => `bn-suggestion-menu-item-${index}`;
function NoteSlashMenu(props) {
    const { items, loadingState, selectedIndex, onItemClick } = props;
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const suggestionMenu = useExtension(SuggestionMenuExtension);
    const menuState = useExtensionState(SuggestionMenuExtension);
    const actions = useNoteActions();
    const expandCtx = useContext(SlashExpandContext);
    const itemRefs = useRef([]);
    const query = menuState?.query ?? "";
    const selectedItem = selectedIndex !== undefined ? items[selectedIndex] : undefined;
    const aiState = getAiCommandState({ actions });
    // Intercept Enter on "More blocks…" or a busy AI row cleanly before closing.
    useEffect(() => {
        const dom = editor.domElement;
        if (!dom || !menuState?.show)
            return;
        const onKeyDown = (event) => {
            if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey)
                return;
            if (selectedItem?.key === ONE_MORE_BLOCKS_KEY) {
                event.preventDefault();
                event.stopPropagation();
                expandCtx?.expandMore();
                return;
            }
            if (selectedItem?.iconKind === "ai" && !aiState.enabled) {
                event.preventDefault();
                event.stopPropagation();
            }
        };
        dom.addEventListener("keydown", onKeyDown, true);
        return () => dom.removeEventListener("keydown", onKeyDown, true);
    }, [aiState.enabled, editor.domElement, expandCtx, menuState?.show, selectedItem?.iconKind, selectedItem?.key]);
    useEffect(() => {
        if (selectedIndex === undefined)
            return;
        const el = itemRefs.current[selectedIndex];
        el?.scrollIntoView({ block: "nearest" });
    }, [selectedIndex, items.length]);
    const groupedRows = useMemo(() => {
        const nodes = [];
        let currentGroup;
        items.forEach((item, index) => {
            if (item.group !== currentGroup) {
                currentGroup = item.group;
                nodes.push(_jsx("div", { className: "bn-suggestion-menu-label one-slash-group", role: "presentation", children: currentGroup }, `g:${currentGroup}`));
            }
            const isSelected = index === selectedIndex;
            const isAi = item.iconKind === "ai";
            const aiDisabled = isAi && !aiState.enabled;
            const tooltipText = isAi && aiState.busy
                ? AI_LABELS.noteBusy
                : (item.subtext || item.title);
            nodes.push(_jsx(MenuTooltip, { mainTooltip: tooltipText, secondaryTooltip: item.hint, placement: "right", fullWidth: true, children: _jsxs("button", { ref: el => { itemRefs.current[index] = el; }, id: suggestionItemId(index), type: "button", role: "option", className: "bn-suggestion-menu-item one-slash-item", "aria-selected": isSelected || undefined, "aria-disabled": aiDisabled || undefined, "aria-busy": isAi && aiState.busy ? true : undefined, "aria-description": item.subtext || undefined, "data-ai": isAi ? "" : undefined, "data-more": item.key === ONE_MORE_BLOCKS_KEY ? "" : undefined, onMouseDown: event => event.preventDefault(), onClick: () => {
                        if (item.key === ONE_MORE_BLOCKS_KEY) {
                            expandCtx?.expandMore();
                            return;
                        }
                        if (aiDisabled)
                            return;
                        onItemClick?.(item);
                    }, children: [_jsx("span", { className: "one-slash-icon", children: renderSlashIcon(item, isAi && aiState.busy) }), _jsx("span", { className: "one-slash-label", children: isAi && aiState.busy ? AI_LABELS.noteBusy : item.title }), item.hint && _jsx("kbd", { className: "one-kbd one-slash-hint", children: item.hint })] }) }, item.key));
        });
        return nodes;
    }, [aiState.busy, aiState.enabled, expandCtx, items, onItemClick, selectedIndex]);
    const showEmpty = items.length === 0 && (loadingState === "loaded" || loadingState === "loading");
    const blockMenuShortcut = formatShortcut(NOTE_SHORTCUTS.blockMenu);
    const captionText = selectedItem?.iconKind === "ai" && aiState.busy
        ? AI_LABELS.noteBusy
        : selectedItem?.subtext;
    return (_jsxs("div", { id: "bn-suggestion-menu", className: "bn-suggestion-menu one-slash-menu", role: "listbox", "aria-label": "Insert block", children: [_jsxs("div", { className: "one-slash-list", children: [groupedRows, showEmpty && (_jsxs("div", { className: "one-slash-empty", children: [_jsxs("div", { className: "one-slash-empty-title", children: ["No block named \u201C", query, "\u201D"] }), _jsxs("button", { type: "button", className: "bn-suggestion-menu-item one-slash-item", "aria-label": "Keep as text (Esc)", onMouseDown: event => event.preventDefault(), onClick: () => {
                                    suggestionMenu.closeMenu();
                                    editor.focus();
                                }, children: [_jsx("span", { className: "one-slash-icon", children: _jsx(TextIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, "aria-hidden": "true" }) }), _jsx("span", { className: "one-slash-label", children: "Keep as text" }), _jsx("kbd", { className: "one-kbd one-slash-hint", children: "Esc" })] }), aiState.visible && (_jsxs("button", { type: "button", className: "bn-suggestion-menu-item one-slash-item", "data-ai": "", "aria-disabled": !aiState.enabled || undefined, "aria-busy": aiState.busy || undefined, onMouseDown: event => event.preventDefault(), onClick: () => {
                                    if (!aiState.enabled)
                                        return;
                                    suggestionMenu.closeMenu();
                                    suggestionMenu.clearQuery();
                                    actions?.formatNote();
                                }, children: [_jsx("span", { className: "one-slash-icon", children: aiState.busy
                                            ? _jsx(LoaderCircle, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-slash-ai-icon one-spin", "aria-hidden": "true" })
                                            : _jsx(SparklesIcon, { size: NOTE_ICON_SIZE, strokeWidth: NOTE_ICON_STROKE, className: "one-slash-ai-icon", "aria-hidden": "true" }) }), _jsx("span", { className: "one-slash-label", children: aiState.busy ? AI_LABELS.noteBusy : AI_LABELS.insert }), _jsx("kbd", { className: "one-kbd one-slash-hint", children: formatShortcut(NOTE_SHORTCUTS.formatNote) })] }))] }))] }), captionText && (_jsx("div", { className: "one-slash-caption", "aria-hidden": "true", children: captionText })), _jsxs("div", { className: "one-slash-footer", "aria-hidden": "true", children: ["\u2191\u2193 \u00B7 \u21B5 insert \u00B7 ", formatShortcut("Alt-F10"), " bar \u00B7 ", blockMenuShortcut, " menu"] })] }));
}
/** Mounted inside `NoteEditorSurface` (which is rendered with `slashMenu={false}`). */
export function NoteSlashMenuController() {
    const editor = useBlockNoteEditor(); // eslint-disable-line @typescript-eslint/no-explicit-any
    const surfaceStore = getEditorSurfaceStore(editor);
    const surfaceState = useEditorSurfaceState(editor);
    const suggestionMenu = useExtension(SuggestionMenuExtension);
    const actions = useNoteActions();
    const actionsRef = useRef(actions);
    actionsRef.current = actions;
    const menuShown = useExtensionState(SuggestionMenuExtension, {
        selector: state => Boolean(state?.show),
    });
    const menuTransition = useFloatingTransition("menu");
    const [showAll, setShowAll] = useState(false);
    const ownerTokenRef = useRef(undefined);
    useEffect(() => {
        if (menuShown) {
            ownerTokenRef.current = surfaceStore.acquireSurface("slashOpen");
            return () => {
                surfaceStore.releaseSurface("slashOpen", ownerTokenRef.current);
                ownerTokenRef.current = undefined;
            };
        }
        surfaceStore.releaseSurface("slashOpen", ownerTokenRef.current);
        ownerTokenRef.current = undefined;
        setShowAll(false);
        return undefined;
    }, [menuShown, surfaceStore]);
    useEffect(() => {
        const liveOwner = surfaceStore.getState().activeOwner;
        if (menuShown && liveOwner.kind !== null && liveOwner.kind !== "slashOpen") {
            suggestionMenu?.closeMenu();
        }
    }, [menuShown, suggestionMenu, surfaceState.activeOwner.kind, surfaceStore]);
    const expandMore = useCallback(() => {
        setShowAll(true);
    }, []);
    const expandCtxValue = useMemo(() => ({ expandMore }), [expandMore]);
    const getItems = useCallback(async (query) => {
        const defaultItems = getDefaultSlashMenuItems(editor);
        const current = actionsRef.current;
        return buildSlashMenuItems({
            defaultItems,
            query,
            hasAi: Boolean(current?.ai && current.editable),
            includeAll: showAll,
            includeMore: !showAll,
            onFormatNote: () => {
                const ai = getAiCommandState({ actions: actionsRef.current });
                if (ai.enabled)
                    actionsRef.current?.formatNote();
            },
        });
    }, [editor, showAll]);
    const floatingUIOptions = useMemo(() => ({
        useFloatingOptions: {
            placement: "bottom-start",
            middleware: noteSlashMiddleware(editor),
        },
        useTransitionStylesProps: menuTransition,
    }), [editor, menuTransition]);
    return (_jsx(SlashExpandContext.Provider, { value: expandCtxValue, children: _jsx(SuggestionMenuController, { triggerCharacter: "/", getItems: getItems, onItemClick: item => {
                if (item.key === ONE_MORE_BLOCKS_KEY) {
                    expandMore();
                    return;
                }
                if (item.iconKind === "ai") {
                    const ai = getAiCommandState({ actions: actionsRef.current });
                    if (!ai.enabled)
                        return;
                }
                item.onItemClick();
            }, suggestionMenuComponent: NoteSlashMenu, shouldOpen: state => !state.selection.$from.parent.type.isInGroup("tableContent"), floatingUIOptions: floatingUIOptions }) }));
}
