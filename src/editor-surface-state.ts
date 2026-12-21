import { useSyncExternalStore } from "react"
import type { BlockNoteEditor } from "@blocknote/core"
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model"
import { TextSelection, type Selection, type SelectionBookmark } from "@tiptap/pm/state"
import { detectFormatOpportunities, type FormatOpportunity } from "./format-detector.ts"

export type BlockMenuSource = "grip" | "keyboard" | "coarse"
export type BlockMenuSubmenu = "color" | "align" | null
export type ContextualSurfaceKind =
  | "blockMenu"
  | "slashOpen"
  | "selectionOpen"
  | "linkOpen"
  | "linkDraftOpen"
  | "tableMenuOpen"

export interface ActiveSurfaceOwner {
  kind: ContextualSurfaceKind | null
  token: number
}

export interface BlockMenuSurfaceState {
  open: boolean
  blockId: string | null
  targetIds: readonly string[]
  source: BlockMenuSource | null
  anchorEl: HTMLElement | null
  bookmark: SelectionBookmark | null
  selectedBlockIdBeforeOpen: string | null
  submenu: BlockMenuSubmenu
  ownerToken: number
}

export interface EditorSurfaceState {
  activeOwner: ActiveSurfaceOwner
  blockMenu: BlockMenuSurfaceState
  slashOpen: boolean
  selectionOpen: boolean
  linkOpen: boolean
  linkDraftOpen: boolean
  tableMenuOpen: boolean
  toolbarFocusTick: number
}

const INITIAL_BLOCK_MENU: BlockMenuSurfaceState = {
  open: false,
  blockId: null,
  targetIds: [],
  source: null,
  anchorEl: null,
  bookmark: null,
  selectedBlockIdBeforeOpen: null,
  submenu: null,
  ownerToken: 0,
}

const INITIAL_OWNER: ActiveSurfaceOwner = {
  kind: null,
  token: 0,
}

const INITIAL_STATE: EditorSurfaceState = {
  activeOwner: INITIAL_OWNER,
  blockMenu: INITIAL_BLOCK_MENU,
  slashOpen: false,
  selectionOpen: false,
  linkOpen: false,
  linkDraftOpen: false,
  tableMenuOpen: false,
  toolbarFocusTick: 0,
}

export interface EditorSurfaceStore {
  reset: () => void
  getState: () => EditorSurfaceState
  subscribe: (listener: () => void) => () => void
  openBlockMenu: (params: {
    blockId: string
    targetIds?: readonly string[]
    source: BlockMenuSource
    anchorEl?: HTMLElement | null
    bookmark?: SelectionBookmark | null
    selectedBlockIdBeforeOpen?: string | null
  }) => number
  closeBlockMenu: (expectedToken?: number) => void
  setBlockMenuSubmenu: (submenu: BlockMenuSubmenu, expectedToken?: number) => void
  acquireSurface: (surface: Exclude<ContextualSurfaceKind, "blockMenu">) => number
  releaseSurface: (surface: Exclude<ContextualSurfaceKind, "blockMenu">, token?: number) => void
  setSurfaceOpen: (surface: Exclude<ContextualSurfaceKind, "blockMenu">, open: boolean, token?: number) => void
  requestToolbarFocus: () => void
}

function clearExclusiveFlags(state: EditorSurfaceState): Pick<
  EditorSurfaceState,
  "blockMenu" | "slashOpen" | "selectionOpen" | "linkOpen" | "linkDraftOpen" | "tableMenuOpen" | "toolbarFocusTick"
> {
  return {
    blockMenu: INITIAL_BLOCK_MENU,
    slashOpen: false,
    selectionOpen: false,
    linkOpen: false,
    linkDraftOpen: false,
    tableMenuOpen: false,
    toolbarFocusTick: state.toolbarFocusTick,
  }
}

function createEditorSurfaceStore(): EditorSurfaceStore {
  let state: EditorSurfaceState = INITIAL_STATE
  let nextToken = 0
  const listeners = new Set<() => void>()

  const emit = (next: EditorSurfaceState) => {
    if (next === state) return
    state = next
    for (const listener of listeners) listener()
  }

  const acquireExclusive = (
    kind: Exclude<ContextualSurfaceKind, "blockMenu">,
  ): number => {
    nextToken += 1
    const token = nextToken
    emit({
      ...clearExclusiveFlags(state),
      activeOwner: { kind, token },
      [kind]: true,
    })
    return token
  }

  const releaseExclusive = (
    kind: Exclude<ContextualSurfaceKind, "blockMenu">,
    expectedToken?: number,
  ) => {
    if (expectedToken !== undefined) {
      if (state.activeOwner.kind !== kind || state.activeOwner.token !== expectedToken) return
    } else if (!state[kind] && state.activeOwner.kind !== kind) {
      return
    }
    emit({
      ...state,
      activeOwner: state.activeOwner.kind === kind ? INITIAL_OWNER : state.activeOwner,
      [kind]: false,
    })
  }

  return {
    reset: () => emit(INITIAL_STATE),
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    openBlockMenu({ blockId, targetIds, source, anchorEl = null, bookmark = null, selectedBlockIdBeforeOpen = null }) {
      nextToken += 1
      const token = nextToken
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
      })
      return token
    },
    closeBlockMenu(expectedToken) {
      if (expectedToken !== undefined && state.blockMenu.ownerToken !== expectedToken) return
      if (!state.blockMenu.open && state.blockMenu.blockId === null) return
      emit({
        ...state,
        activeOwner: state.activeOwner.kind === "blockMenu" ? INITIAL_OWNER : state.activeOwner,
        blockMenu: INITIAL_BLOCK_MENU,
      })
    },
    setBlockMenuSubmenu(submenu, expectedToken) {
      if (!state.blockMenu.open || state.blockMenu.submenu === submenu) return
      if (expectedToken !== undefined && state.blockMenu.ownerToken !== expectedToken) return
      emit({
        ...state,
        blockMenu: { ...state.blockMenu, submenu },
      })
    },
    acquireSurface: acquireExclusive,
    releaseSurface: releaseExclusive,
    setSurfaceOpen(surface, open, token) {
      if (open) {
        acquireExclusive(surface)
        return
      }
      releaseExclusive(surface, token)
    },
    requestToolbarFocus() {
      emit({
        ...state,
        toolbarFocusTick: state.toolbarFocusTick + 1,
      })
    },
  }
}

const stores = new WeakMap<object, EditorSurfaceStore>()

export function getEditorSurfaceStore(editor: object): EditorSurfaceStore {
  let store = stores.get(editor)
  if (!store) {
    store = createEditorSurfaceStore()
    stores.set(editor, store)
  }
  return store
}

export function useEditorSurfaceState(editor: BlockNoteEditor<any, any, any>): EditorSurfaceState { // eslint-disable-line @typescript-eslint/no-explicit-any
  const store = getEditorSurfaceStore(editor)
  return useSyncExternalStore(store.subscribe, store.getState, store.getState)
}

/** True when any surface that suppresses hover/idle affordances is currently open for this editor. */
export function hasEditorOverlayOpen(state: EditorSurfaceState): boolean {
  return (
    state.activeOwner.kind !== null
    || state.blockMenu.open
    || state.slashOpen
    || state.selectionOpen
    || state.linkOpen
    || state.linkDraftOpen
    || state.tableMenuOpen
  )
}

/** Checks for any open contextual overlay scoped strictly to this editor instance (plus optional portal DOM). */
export function isSurfaceBlockingAiForEditor(state: EditorSurfaceState): boolean {
  return hasEditorOverlayOpen(state)
}

// Immutable ProseMirror doc cache for format opportunity detection (avoids repeated full-doc scans on hover).
const opportunityCache = new WeakMap<ProseMirrorNode, FormatOpportunity[]>()

export function getCachedFormatOpportunities(
  doc: ProseMirrorNode,
  compute: (targetDoc: ProseMirrorNode) => FormatOpportunity[] = detectFormatOpportunities,
): FormatOpportunity[] {
  let cached = opportunityCache.get(doc)
  if (!cached) {
    cached = compute(doc)
    opportunityCache.set(doc, cached)
  }
  return cached
}

/** Helper to safely resolve a SelectionBookmark after menu dismissal. */
export function resolveSafeSelectionBookmark(
  doc: ProseMirrorNode,
  bookmark: SelectionBookmark | null,
): ReturnType<SelectionBookmark["resolve"]> | null {
  if (!bookmark) return null
  try {
    return bookmark.resolve(doc)
  } catch {
    return null
  }
}

/** Resolve active block ID at current caret when no explicit block selection exists. */
export function resolveActiveCursorBlockId(doc: ProseMirrorNode, $pos: ResolvedPos): string | null {
  for (let depth = $pos.depth; depth >= 0; depth--) {
    const node = $pos.node(depth)
    if (node.type.name === "blockContainer" && typeof node.attrs?.id === "string" && node.attrs.id) {
      return node.attrs.id
    }
  }
  const first = doc.firstChild?.firstChild
  if (first?.type.name === "blockContainer" && typeof first.attrs?.id === "string") {
    return first.attrs.id
  }
  return null
}

/** Selects the target block cleanly for restoration if bookmark wasn't used. */
export function restoreBlockEndSelection(doc: ProseMirrorNode, blockId: string): Selection | null {
  let found: Selection | null = null
  doc.descendants((node, pos) => {
    if (found) return false
    if (node.type.name === "blockContainer" && String(node.attrs?.id) === blockId) {
      const body = node.firstChild
      const endPos = body ? pos + 1 + body.nodeSize - 1 : pos + 1
      found = TextSelection.near(doc.resolve(Math.min(endPos, doc.content.size)), -1)
      return false
    }
    return true
  })
  return found
}
