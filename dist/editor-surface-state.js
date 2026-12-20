import { useSyncExternalStore } from "react";
import { TextSelection } from "@tiptap/pm/state";
import { detectFormatOpportunities } from "./format-detector.js";
const INITIAL_BLOCK_MENU = {
    open: false,
    blockId: null,
    targetIds: [],
    source: null,
    anchorEl: null,
    bookmark: null,
    selectedBlockIdBeforeOpen: null,
    submenu: null,
    ownerToken: 0,
};
const INITIAL_OWNER = {
    kind: null,
    token: 0,
};
const INITIAL_STATE = {
    activeOwner: INITIAL_OWNER,
    blockMenu: INITIAL_BLOCK_MENU,
    slashOpen: false,
    selectionOpen: false,
    linkOpen: false,
    linkDraftOpen: false,
    tableMenuOpen: false,
    toolbarFocusTick: 0,
};
function clearExclusiveFlags(state) {
    return {
        blockMenu: INITIAL_BLOCK_MENU,
        slashOpen: false,
        selectionOpen: false,
        linkOpen: false,
        linkDraftOpen: false,
        tableMenuOpen: false,
        toolbarFocusTick: state.toolbarFocusTick,
    };
}
function createEditorSurfaceStore() {
    let state = INITIAL_STATE;
    let nextToken = 0;
    const listeners = new Set();
    const emit = (next) => {
        if (next === state)
            return;
        state = next;
        for (const listener of listeners)
            listener();
    };
    const acquireExclusive = (kind) => {
        nextToken += 1;
        const token = nextToken;
        emit({
            ...clearExclusiveFlags(state),
            activeOwner: { kind, token },
            [kind]: true,
        });
        return token;
    };
    const releaseExclusive = (kind, expectedToken) => {
        if (expectedToken !== undefined) {
            if (state.activeOwner.kind !== kind || state.activeOwner.token !== expectedToken)
                return;
        }
        else if (!state[kind] && state.activeOwner.kind !== kind) {
            return;
        }
        emit({
            ...state,
            activeOwner: state.activeOwner.kind === kind ? INITIAL_OWNER : state.activeOwner,
            [kind]: false,
        });
    };
    return {
        getState: () => state,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        openBlockMenu({ blockId, targetIds, source, anchorEl = null, bookmark = null, selectedBlockIdBeforeOpen = null }) {
            nextToken += 1;
            const token = nextToken;
            emit({
                ...clearExclusiveFlags(state),
                activeOwner: { kind: "blockMenu", token },
                blockMenu: {
                    open: true,
                    blockId,
                    targetIds: targetIds && targetIds.length ? [...targetIds] : [blockId],
                    source,
                    anchorEl,
                    bookmark,
                    selectedBlockIdBeforeOpen,
                    submenu: null,
                    ownerToken: token,
                },
            });
            return token;
        },
        closeBlockMenu(expectedToken) {
            if (expectedToken !== undefined && state.blockMenu.ownerToken !== expectedToken)
                return;
            if (!state.blockMenu.open && state.blockMenu.blockId === null)
                return;
            emit({
                ...state,
                activeOwner: state.activeOwner.kind === "blockMenu" ? INITIAL_OWNER : state.activeOwner,
                blockMenu: INITIAL_BLOCK_MENU,
            });
        },
        setBlockMenuSubmenu(submenu, expectedToken) {
            if (!state.blockMenu.open || state.blockMenu.submenu === submenu)
                return;
            if (expectedToken !== undefined && state.blockMenu.ownerToken !== expectedToken)
                return;
            emit({
                ...state,
                blockMenu: { ...state.blockMenu, submenu },
            });
        },
        acquireSurface: acquireExclusive,
        releaseSurface: releaseExclusive,
        setSurfaceOpen(surface, open, token) {
            if (open) {
                acquireExclusive(surface);
                return;
            }
            releaseExclusive(surface, token);
        },
        requestToolbarFocus() {
            emit({
                ...state,
                toolbarFocusTick: state.toolbarFocusTick + 1,
            });
        },
    };
}
const stores = new WeakMap();
export function getEditorSurfaceStore(editor) {
    let store = stores.get(editor);
    if (!store) {
        store = createEditorSurfaceStore();
        stores.set(editor, store);
    }
    return store;
}
export function useEditorSurfaceState(editor) {
    const store = getEditorSurfaceStore(editor);
    return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
/** True when any surface that suppresses hover/idle affordances is currently open for this editor. */
export function hasEditorOverlayOpen(state) {
    return (state.activeOwner.kind !== null
        || state.blockMenu.open
        || state.slashOpen
        || state.selectionOpen
        || state.linkOpen
        || state.linkDraftOpen
        || state.tableMenuOpen);
}
/** Checks for any open contextual overlay scoped strictly to this editor instance (plus optional portal DOM). */
export function isSurfaceBlockingAiForEditor(state) {
    return hasEditorOverlayOpen(state);
}
// Immutable ProseMirror doc cache for format opportunity detection (avoids repeated full-doc scans on hover).
const opportunityCache = new WeakMap();
export function getCachedFormatOpportunities(doc, compute = detectFormatOpportunities) {
    let cached = opportunityCache.get(doc);
    if (!cached) {
        cached = compute(doc);
        opportunityCache.set(doc, cached);
    }
    return cached;
}
/** Helper to safely resolve a SelectionBookmark after menu dismissal. */
export function resolveSafeSelectionBookmark(doc, bookmark) {
    if (!bookmark)
        return null;
    try {
        return bookmark.resolve(doc);
    }
    catch {
        return null;
    }
}
/** Resolve active block ID at current caret when no explicit block selection exists. */
export function resolveActiveCursorBlockId(doc, $pos) {
    for (let depth = $pos.depth; depth >= 0; depth--) {
        const node = $pos.node(depth);
        if (node.type.name === "blockContainer" && typeof node.attrs?.id === "string" && node.attrs.id) {
            return node.attrs.id;
        }
    }
    const first = doc.firstChild?.firstChild;
    if (first?.type.name === "blockContainer" && typeof first.attrs?.id === "string") {
        return first.attrs.id;
    }
    return null;
}
/** Selects the target block cleanly for restoration if bookmark wasn't used. */
export function restoreBlockEndSelection(doc, blockId) {
    let found = null;
    doc.descendants((node, pos) => {
        if (found)
            return false;
        if (node.type.name === "blockContainer" && String(node.attrs?.id) === blockId) {
            const body = node.firstChild;
            const endPos = body ? pos + 1 + body.nodeSize - 1 : pos + 1;
            found = TextSelection.near(doc.resolve(Math.min(endPos, doc.content.size)), -1);
            return false;
        }
        return true;
    });
    return found;
}
