// src/editor-surface-state.ts
import { useSyncExternalStore } from "react";
import { TextSelection } from "@tiptap/pm/state";
import { detectFormatOpportunities } from "./format-detector.js";
var INITIAL_BLOCK_MENU = {
  open: false,
  blockId: null,
  targetIds: [],
  source: null,
  anchorEl: null,
  bookmark: null,
  selectedBlockIdBeforeOpen: null,
  submenu: null,
  ownerToken: 0
};
var INITIAL_OWNER = {
  kind: null,
  token: 0
};
var INITIAL_STATE = {
  activeOwner: INITIAL_OWNER,
  blockMenu: INITIAL_BLOCK_MENU,
  slashOpen: false,
  selectionOpen: false,
  linkOpen: false,
  linkDraftOpen: false,
  tableMenuOpen: false,
  toolbarFocusTick: 0
};
function clearExclusiveFlags(state) {
  return {
    blockMenu: INITIAL_BLOCK_MENU,
    slashOpen: false,
    selectionOpen: false,
    linkOpen: false,
    linkDraftOpen: false,
    tableMenuOpen: false,
    toolbarFocusTick: state.toolbarFocusTick
  };
}
function createEditorSurfaceStore() {
  let state = INITIAL_STATE;
  let nextToken = 0;
  const listeners = /* @__PURE__ */ new Set();
  const emit = (next) => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };
  const acquireExclusive = (kind) => {
    nextToken += 1;
    const token = nextToken;
    emit({
      ...clearExclusiveFlags(state),
      activeOwner: { kind, token },
      [kind]: true
    });
    return token;
  };
  const releaseExclusive = (kind, expectedToken) => {
    if (expectedToken !== void 0) {
      if (state.activeOwner.kind !== kind || state.activeOwner.token !== expectedToken) return;
    } else if (!state[kind] && state.activeOwner.kind !== kind) {
      return;
    }
    emit({
      ...state,
      activeOwner: state.activeOwner.kind === kind ? INITIAL_OWNER : state.activeOwner,
      [kind]: false
    });
  };
  return {
    reset: () => emit(INITIAL_STATE),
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
          ownerToken: token
        }
      });
      return token;
    },
    closeBlockMenu(expectedToken) {
      if (expectedToken !== void 0 && state.blockMenu.ownerToken !== expectedToken) return;
      if (!state.blockMenu.open && state.blockMenu.blockId === null) return;
      emit({
        ...state,
        activeOwner: state.activeOwner.kind === "blockMenu" ? INITIAL_OWNER : state.activeOwner,
        blockMenu: INITIAL_BLOCK_MENU
      });
    },
    setBlockMenuSubmenu(submenu, expectedToken) {
      if (!state.blockMenu.open || state.blockMenu.submenu === submenu) return;
      if (expectedToken !== void 0 && state.blockMenu.ownerToken !== expectedToken) return;
      emit({
        ...state,
        blockMenu: { ...state.blockMenu, submenu }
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
        toolbarFocusTick: state.toolbarFocusTick + 1
      });
    }
  };
}
var stores = /* @__PURE__ */ new WeakMap();
function getEditorSurfaceStore(editor) {
  let store = stores.get(editor);
  if (!store) {
    store = createEditorSurfaceStore();
    stores.set(editor, store);
  }
  return store;
}
function useEditorSurfaceState(editor) {
  const store = getEditorSurfaceStore(editor);
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
function hasEditorOverlayOpen(state) {
  return state.activeOwner.kind !== null || state.blockMenu.open || state.slashOpen || state.selectionOpen || state.linkOpen || state.linkDraftOpen || state.tableMenuOpen;
}
function isSurfaceBlockingAiForEditor(state) {
  return hasEditorOverlayOpen(state);
}
var opportunityCache = /* @__PURE__ */ new WeakMap();
function getCachedFormatOpportunities(doc, compute = detectFormatOpportunities) {
  let cached = opportunityCache.get(doc);
  if (!cached) {
    cached = compute(doc);
    opportunityCache.set(doc, cached);
  }
  return cached;
}
function resolveSafeSelectionBookmark(doc, bookmark) {
  if (!bookmark) return null;
  try {
    return bookmark.resolve(doc);
  } catch {
    return null;
  }
}
function resolveActiveCursorBlockId(doc, $pos) {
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
function restoreBlockEndSelection(doc, blockId) {
  let found = null;
  doc.descendants((node, pos) => {
    if (found) return false;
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
export {
  getCachedFormatOpportunities,
  getEditorSurfaceStore,
  hasEditorOverlayOpen,
  isSurfaceBlockingAiForEditor,
  resolveActiveCursorBlockId,
  resolveSafeSelectionBookmark,
  restoreBlockEndSelection,
  useEditorSurfaceState
};
