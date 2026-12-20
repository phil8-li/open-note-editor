/**
 * Editor keyboard model: Tab/Shift+Tab always consumed, two-step Escape, Mod+/ block menu,
 * Mod+Enter toggles to-dos, Mod+D duplicates. SEAM owned by pkg:block-menu (one-design/SPEC.md §2, §7).
 */
import { createExtension, createStore, SuggestionMenu } from "@blocknote/core";
import { closeHistory } from "@tiptap/pm/history";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { canMoveBlocksDownInDoc, canMoveBlocksUpInDoc, createDeleteBlocksTransaction, createDuplicateBlocksTransaction, findBlockInDoc, resolveTargetBlocks, toggleCheckItemsTransaction, } from "./block-actions.js";
import { getEditorSurfaceStore, } from "./editor-surface-state.js";
import { isApplePlatform } from "./editor-ui.js";
export const noteKeyboardPluginKey = new PluginKey("one-keyboard");
function isCursorInTable(state) {
    const { $from } = state.selection;
    for (let d = $from.depth; d > 0; d--) {
        const name = $from.node(d).type.name;
        if (name === "tableCell" || name === "tableHeader" || name === "table")
            return true;
    }
    return false;
}
function isVisibleFloating(el) {
    if (!el)
        return false;
    if (el.hasAttribute("inert") || el.getAttribute("data-state") === "closed")
        return false;
    if (el instanceof HTMLElement && el.style.pointerEvents === "none")
        return false;
    if (typeof getComputedStyle === "function" && getComputedStyle(el).pointerEvents === "none")
        return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
}
export function hasBlockingOverlayOpen(editor, menuBlockId, options) {
    if (menuBlockId !== null)
        return true;
    const surface = getEditorSurfaceStore(editor).getState();
    const passiveSelectionOnly = Boolean(options?.allowPassiveSelectionBar && surface.activeOwner.kind === "selectionOpen");
    if (surface.activeOwner.kind !== null && !passiveSelectionOnly)
        return true;
    if (surface.blockMenu.open
        || surface.slashOpen
        || surface.linkOpen
        || surface.linkDraftOpen
        || surface.tableMenuOpen
        || (!options?.allowPassiveSelectionBar && surface.selectionOpen)) {
        return true;
    }
    try {
        if (editor.getExtension(SuggestionMenu)?.shown())
            return true;
    }
    catch {
        // Ignore when suggestion menu extension is absent.
    }
    const selector = options?.allowPassiveSelectionBar
        ? ".bn-suggestion-menu, .bn-menu-dropdown, .bn-color-picker-dropdown, .bn-link-toolbar, .bn-form-popover, .bn-panel"
        : ".bn-suggestion-menu, .bn-menu-dropdown, .bn-formatting-toolbar, .bn-link-toolbar, .bn-form-popover, .bn-panel";
    let rootEl = null;
    let portal = null;
    let activeEl = null;
    try {
        rootEl = editor.domElement?.closest(".one-editor");
        activeEl = editor.domElement?.ownerDocument?.activeElement ?? null;
    }
    catch {
        rootEl = null;
    }
    try {
        portal = editor.portalElement;
    }
    catch {
        portal = null;
    }
    for (const container of [rootEl, portal]) {
        if (!container)
            continue;
        if (options?.allowPassiveSelectionBar && activeEl) {
            for (const tb of Array.from(container.querySelectorAll(".bn-formatting-toolbar"))) {
                if (isVisibleFloating(tb) && tb.contains(activeEl))
                    return true;
            }
        }
        for (const match of Array.from(container.querySelectorAll(selector))) {
            if (isVisibleFloating(match))
                return true;
        }
    }
    return false;
}
function dismissTransientSurfaces(editor) {
    try {
        const sideMenu = editor.getExtension("sideMenu");
        sideMenu?.hideMenuIfNotFrozen?.();
    }
    catch {
        // Ignore if absent.
    }
    try {
        const formattingToolbar = editor.getExtension("formattingToolbar");
        formattingToolbar?.store?.setState(false);
    }
    catch {
        // Ignore if absent.
    }
    try {
        editor.getExtension(SuggestionMenu)?.closeMenu();
    }
    catch {
        // Ignore if absent.
    }
}
function safeDeleteBlockIds(editor, blockIds) {
    const result = createDeleteBlocksTransaction(editor.prosemirrorState, blockIds);
    if (!result)
        return false;
    editor.prosemirrorView.dispatch(result.transaction);
    editor.focus();
    return true;
}
export const createNoteKeyboardExtension = createExtension(({ editor }) => {
    const store = createStore({
        menuBlockId: null,
        selectedBlockId: null,
    });
    const surfaceStore = getEditorSurfaceStore(editor);
    surfaceStore.subscribe(() => {
        const menuId = surfaceStore.getState().blockMenu.open ? surfaceStore.getState().blockMenu.blockId : null;
        if (store.state.menuBlockId !== menuId) {
            store.setState({ ...store.state, menuBlockId: menuId });
        }
    });
    const cancelledFormatEvents = new WeakSet();
    let preservingSelectedId = false;
    const setPluginSelectedBlockId = (selectedBlockId) => {
        const view = editor.prosemirrorView;
        if (!view)
            return;
        const current = noteKeyboardPluginKey.getState(view.state) ?? null;
        if (current === selectedBlockId) {
            if (store.state.selectedBlockId !== selectedBlockId) {
                store.setState({ ...store.state, selectedBlockId });
            }
            return;
        }
        view.dispatch(view.state.tr.setMeta(noteKeyboardPluginKey, { selectedBlockId }));
    };
    const openBlockMenu = (blockId) => {
        if (!editor.isEditable)
            return false;
        const selection = editor.getSelection();
        const caretBlock = editor.getTextCursorPosition().block;
        const prevSelected = store.state.selectedBlockId ?? noteKeyboardPluginKey.getState(editor.prosemirrorState) ?? null;
        const targetId = blockId ?? prevSelected ?? caretBlock?.id;
        if (!targetId)
            return false;
        const anchorBlock = (() => {
            try {
                return editor.getBlock(targetId);
            }
            catch {
                return caretBlock;
            }
        })() ?? caretBlock;
        const targetBlocks = anchorBlock
            ? resolveTargetBlocks(anchorBlock, selection?.blocks)
            : [{ id: targetId }];
        const bookmark = !prevSelected ? editor.prosemirrorState.selection.getBookmark() : null;
        dismissTransientSurfaces(editor);
        setPluginSelectedBlockId(null);
        surfaceStore.openBlockMenu({
            blockId: targetId,
            targetIds: targetBlocks.map(b => b.id),
            source: "keyboard",
            bookmark,
            selectedBlockIdBeforeOpen: prevSelected,
        });
        store.setState({ menuBlockId: targetId, selectedBlockId: null });
        return true;
    };
    const closeBlockMenu = () => {
        surfaceStore.closeBlockMenu();
        if (store.state.menuBlockId === null)
            return;
        store.setState({ ...store.state, menuBlockId: null });
    };
    const focusContextualToolbar = () => {
        const surface = surfaceStore.getState();
        if (surface.selectionOpen || surface.linkOpen) {
            surfaceStore.requestToolbarFocus();
            return true;
        }
        const rootEl = editor.domElement?.closest(".one-editor");
        const toolbarFocusTarget = rootEl?.querySelector('.one-toolbar button:not(:disabled):not([aria-disabled="true"])');
        if (toolbarFocusTarget) {
            toolbarFocusTarget.focus();
            return true;
        }
        return false;
    };
    const clearSelectedBlock = () => {
        setPluginSelectedBlockId(null);
    };
    const moveBlocks = (direction, blockIdOverride) => {
        if (!editor.isEditable || editor.prosemirrorView?.composing)
            return false;
        if (hasBlockingOverlayOpen(editor, store.state.menuBlockId, { allowPassiveSelectionBar: true }))
            return false;
        const selectedId = blockIdOverride ?? noteKeyboardPluginKey.getState(editor.prosemirrorState) ?? null;
        const selection = editor.getSelection();
        const targetIds = selectedId
            ? [selectedId]
            : selection?.blocks?.length
                ? selection.blocks.map(b => b.id)
                : (() => {
                    try {
                        const caret = editor.getTextCursorPosition().block;
                        return caret?.id ? [caret.id] : [];
                    }
                    catch {
                        return [];
                    }
                })();
        if (!targetIds.length)
            return false;
        const canMove = direction === "up"
            ? canMoveBlocksUpInDoc(editor.prosemirrorState.doc, targetIds)
            : canMoveBlocksDownInDoc(editor.prosemirrorState.doc, targetIds);
        if (!canMove)
            return false;
        preservingSelectedId = Boolean(selectedId);
        try {
            const caretBlock = editor.getTextCursorPosition().block;
            if (selectedId && (selection || caretBlock?.id !== selectedId)) {
                if (direction === "up")
                    editor.moveBlocksUp(selectedId);
                else
                    editor.moveBlocksDown(selectedId);
                if (editor.getBlock(selectedId))
                    editor.setTextCursorPosition(selectedId, "end");
            }
            else {
                if (direction === "up")
                    editor.moveBlocksUp();
                else
                    editor.moveBlocksDown();
            }
            return true;
        }
        finally {
            preservingSelectedId = false;
        }
    };
    const plugin = new Plugin({
        key: noteKeyboardPluginKey,
        state: {
            init: () => null,
            apply: (tr, prev) => {
                const meta = tr.getMeta(noteKeyboardPluginKey);
                if (meta && "selectedBlockId" in meta) {
                    const next = meta.selectedBlockId ?? null;
                    return next && findBlockInDoc(tr.doc, next) ? next : null;
                }
                if (preservingSelectedId || meta?.preserveSelectedBlockId) {
                    return prev && findBlockInDoc(tr.doc, prev) ? prev : null;
                }
                if (prev !== null && (tr.docChanged || tr.selectionSet)) {
                    return null;
                }
                return prev && findBlockInDoc(tr.doc, prev) ? prev : null;
            },
        },
        view: () => ({
            update: view => {
                const nextSelected = noteKeyboardPluginKey.getState(view.state) ?? null;
                if (store.state.selectedBlockId !== nextSelected) {
                    store.setState({ ...store.state, selectedBlockId: nextSelected });
                }
            },
        }),
        props: {
            decorations: state => {
                const selectedId = noteKeyboardPluginKey.getState(state);
                if (!selectedId)
                    return DecorationSet.empty;
                const located = findBlockInDoc(state.doc, selectedId);
                if (!located)
                    return DecorationSet.empty;
                return DecorationSet.create(state.doc, [
                    Decoration.node(located.pos, located.pos + located.node.nodeSize, {
                        "data-one-block-selected": "true",
                    }),
                ]);
            },
            handleKeyDown: (view, event) => {
                const selectedId = noteKeyboardPluginKey.getState(view.state) ?? null;
                if (event.key === "Escape" &&
                    !event.isComposing &&
                    !event.metaKey &&
                    !event.ctrlKey &&
                    !event.altKey &&
                    !event.shiftKey) {
                    if (cancelledFormatEvents.has(event))
                        return false;
                    if (hasBlockingOverlayOpen(editor, store.state.menuBlockId))
                        return false;
                    if (selectedId === null) {
                        const block = editor.getTextCursorPosition().block;
                        if (!block?.id)
                            return false;
                        setPluginSelectedBlockId(block.id);
                        return true;
                    }
                    setPluginSelectedBlockId(null);
                    const section = view.dom.closest("section.one-editor, .one-editor");
                    editor.blur();
                    if (section) {
                        if (!section.hasAttribute("tabindex"))
                            section.setAttribute("tabindex", "-1");
                        section.focus({ preventScroll: true });
                    }
                    return true;
                }
                const mod = isApplePlatform() ? (event.metaKey && !event.ctrlKey) : (event.ctrlKey && !event.metaKey);
                if (mod && event.shiftKey && !event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                    if (event.isComposing)
                        return false;
                    if (!editor.isEditable)
                        return true;
                    if (moveBlocks(event.key === "ArrowUp" ? "up" : "down", selectedId ?? undefined)) {
                        event.preventDefault();
                        return true;
                    }
                    return false;
                }
                if (!selectedId)
                    return false;
                const noMods = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
                if (event.key === "Enter" && noMods && !event.isComposing) {
                    if (!editor.isEditable)
                        return false;
                    event.preventDefault();
                    return openBlockMenu(selectedId);
                }
                if ((event.key === "Backspace" || event.key === "Delete") && noMods) {
                    if (!editor.isEditable)
                        return false;
                    event.preventDefault();
                    setPluginSelectedBlockId(null);
                    safeDeleteBlockIds(editor, [selectedId]);
                    return true;
                }
                const isNav = event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight" ||
                    event.key === "Home" || event.key === "End" || event.key === "PageUp" || event.key === "PageDown";
                const isTyping = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
                if (isNav || isTyping) {
                    setPluginSelectedBlockId(null);
                    return false;
                }
                return false;
            },
        },
    });
    return {
        key: "one-keyboard",
        store,
        openBlockMenu,
        closeBlockMenu,
        clearSelectedBlock,
        mount: ({ dom, signal }) => {
            const doc = dom.ownerDocument;
            // Capture Escape before note-editor.tsx's document keydown listener tears down active format runs.
            const onCaptureEscape = (event) => {
                if (event.key !== "Escape")
                    return;
                const rootEl = dom.closest(".one-editor");
                if (!rootEl)
                    return;
                const activeFormat = rootEl.querySelector('.one-body[data-format-transition], .one-body[data-format-scope], .one-format-stage, .one-actions[data-format-phase="requesting"], [data-wave-anticipation]');
                if (activeFormat)
                    cancelledFormatEvents.add(event);
            };
            const onPointerDown = () => {
                if (noteKeyboardPluginKey.getState(editor.prosemirrorState) !== null) {
                    setPluginSelectedBlockId(null);
                }
            };
            const onBlur = () => {
                if (noteKeyboardPluginKey.getState(editor.prosemirrorState) !== null) {
                    setPluginSelectedBlockId(null);
                }
            };
            // Consume Tab/Shift+Tab if an upstream codeBlock/table handler declines so focus stays inside the editor.
            const onBubbleTab = (event) => {
                if (event.defaultPrevented
                    || event.key !== "Tab"
                    || event.metaKey
                    || event.ctrlKey
                    || event.altKey
                    || event.isComposing
                    || !editor.isEditable) {
                    return;
                }
                event.preventDefault();
            };
            doc.addEventListener("keydown", onCaptureEscape, { capture: true, signal });
            dom.addEventListener("pointerdown", onPointerDown, { signal });
            dom.addEventListener("blur", onBlur, { signal });
            dom.addEventListener("keydown", onBubbleTab, { signal });
        },
        prosemirrorPlugins: [plugin],
        keyboardShortcuts: {
            "Mod-/": () => openBlockMenu(),
            "Mod-Shift-ArrowUp": () => {
                if (!editor.isEditable)
                    return true;
                return moveBlocks("up");
            },
            "Mod-Shift-ArrowDown": () => {
                if (!editor.isEditable)
                    return true;
                return moveBlocks("down");
            },
            F10: () => focusContextualToolbar(),
            "Alt-F10": () => focusContextualToolbar(),
            Tab: () => {
                if (!editor.isEditable)
                    return false;
                const selection = editor.getSelection();
                const block = editor.getTextCursorPosition().block;
                if (!selection && (block.type === "codeBlock" || isCursorInTable(editor.prosemirrorState))) {
                    return false;
                }
                editor.nestBlock();
                return true;
            },
            "Shift-Tab": () => {
                if (!editor.isEditable)
                    return false;
                const selection = editor.getSelection();
                if (!selection && isCursorInTable(editor.prosemirrorState)) {
                    return false;
                }
                editor.unnestBlock();
                return true;
            },
            "Mod-Enter": () => {
                if (!editor.isEditable)
                    return false;
                const selection = editor.getSelection();
                const selectedId = noteKeyboardPluginKey.getState(editor.prosemirrorState);
                const targetIds = selection?.blocks.length
                    ? selection.blocks.map(block => block.id)
                    : [selectedId ?? editor.getTextCursorPosition().block.id];
                const tr = toggleCheckItemsTransaction(editor.prosemirrorState, targetIds);
                if (!tr)
                    return false;
                editor.prosemirrorView.dispatch(tr);
                return true;
            },
            "Mod-d": () => {
                if (!editor.isEditable)
                    return false;
                const selection = editor.getSelection();
                const selectedId = noteKeyboardPluginKey.getState(editor.prosemirrorState);
                const targetIds = selectedId
                    ? [selectedId]
                    : selection?.blocks.length
                        ? selection.blocks.map(block => block.id)
                        : [editor.getTextCursorPosition().block.id];
                const result = createDuplicateBlocksTransaction(editor.prosemirrorState, targetIds);
                if (!result)
                    return false;
                editor.prosemirrorView.dispatch(result.transaction);
                editor.prosemirrorView.dispatch(closeHistory(editor.prosemirrorState.tr));
                return true;
            },
        },
    };
});
export const noteKeyboardExtension = createNoteKeyboardExtension();
