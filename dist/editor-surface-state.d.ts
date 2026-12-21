import type { BlockNoteEditor } from "@blocknote/core";
import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import { type Selection, type SelectionBookmark } from "@tiptap/pm/state";
import { type FormatOpportunity } from "./format-detector.ts";
export type BlockMenuSource = "grip" | "keyboard" | "coarse";
export type BlockMenuSubmenu = "color" | "align" | null;
export type ContextualSurfaceKind = "blockMenu" | "slashOpen" | "selectionOpen" | "linkOpen" | "linkDraftOpen" | "tableMenuOpen";
export interface ActiveSurfaceOwner {
    kind: ContextualSurfaceKind | null;
    token: number;
}
export interface BlockMenuSurfaceState {
    open: boolean;
    blockId: string | null;
    targetIds: readonly string[];
    source: BlockMenuSource | null;
    anchorEl: HTMLElement | null;
    bookmark: SelectionBookmark | null;
    selectedBlockIdBeforeOpen: string | null;
    submenu: BlockMenuSubmenu;
    ownerToken: number;
}
export interface EditorSurfaceState {
    activeOwner: ActiveSurfaceOwner;
    blockMenu: BlockMenuSurfaceState;
    slashOpen: boolean;
    selectionOpen: boolean;
    linkOpen: boolean;
    linkDraftOpen: boolean;
    tableMenuOpen: boolean;
    toolbarFocusTick: number;
}
export interface EditorSurfaceStore {
    reset: () => void;
    getState: () => EditorSurfaceState;
    subscribe: (listener: () => void) => () => void;
    openBlockMenu: (params: {
        blockId: string;
        targetIds?: readonly string[];
        source: BlockMenuSource;
        anchorEl?: HTMLElement | null;
        bookmark?: SelectionBookmark | null;
        selectedBlockIdBeforeOpen?: string | null;
    }) => number;
    closeBlockMenu: (expectedToken?: number) => void;
    setBlockMenuSubmenu: (submenu: BlockMenuSubmenu, expectedToken?: number) => void;
    acquireSurface: (surface: Exclude<ContextualSurfaceKind, "blockMenu">) => number;
    releaseSurface: (surface: Exclude<ContextualSurfaceKind, "blockMenu">, token?: number) => void;
    setSurfaceOpen: (surface: Exclude<ContextualSurfaceKind, "blockMenu">, open: boolean, token?: number) => void;
    requestToolbarFocus: () => void;
}
export declare function getEditorSurfaceStore(editor: object): EditorSurfaceStore;
export declare function useEditorSurfaceState(editor: BlockNoteEditor<any, any, any>): EditorSurfaceState;
/** True when any surface that suppresses hover/idle affordances is currently open for this editor. */
export declare function hasEditorOverlayOpen(state: EditorSurfaceState): boolean;
/** Checks for any open contextual overlay scoped strictly to this editor instance (plus optional portal DOM). */
export declare function isSurfaceBlockingAiForEditor(state: EditorSurfaceState): boolean;
export declare function getCachedFormatOpportunities(doc: ProseMirrorNode, compute?: (targetDoc: ProseMirrorNode) => FormatOpportunity[]): FormatOpportunity[];
/** Helper to safely resolve a SelectionBookmark after menu dismissal. */
export declare function resolveSafeSelectionBookmark(doc: ProseMirrorNode, bookmark: SelectionBookmark | null): ReturnType<SelectionBookmark["resolve"]> | null;
/** Resolve active block ID at current caret when no explicit block selection exists. */
export declare function resolveActiveCursorBlockId(doc: ProseMirrorNode, $pos: ResolvedPos): string | null;
/** Selects the target block cleanly for restoration if bookmark wasn't used. */
export declare function restoreBlockEndSelection(doc: ProseMirrorNode, blockId: string): Selection | null;
