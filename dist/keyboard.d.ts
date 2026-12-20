/**
 * Editor keyboard model: Tab/Shift+Tab always consumed, two-step Escape, Mod+/ block menu,
 * Mod+Enter toggles to-dos, Mod+D duplicates. SEAM owned by pkg:block-menu (one-design/SPEC.md §2, §7).
 */
import { type BlockNoteEditor } from "@blocknote/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
export type NoteKeyboardState = {
    /** Block ID whose block menu was opened via Mod+/ or Enter on a selected block, else null. */
    menuBlockId: string | null;
    /** Block ID in the step-1 Escape "block selected" outline state, else null. */
    selectedBlockId: string | null;
};
export declare const noteKeyboardPluginKey: PluginKey<string | null>;
export declare function hasBlockingOverlayOpen(editor: BlockNoteEditor<any, any, any>, menuBlockId: string | null, options?: {
    allowPassiveSelectionBar?: boolean;
}): boolean;
export declare const createNoteKeyboardExtension: (options?: any) => import("@blocknote/core").ExtensionFactoryInstance<{
    key: string;
    store: import("@blocknote/core").Store<NoteKeyboardState>;
    openBlockMenu: (blockId?: string) => boolean;
    closeBlockMenu: () => void;
    clearSelectedBlock: () => void;
    mount: ({ dom, signal }: {
        dom: HTMLElement;
        root: Document | ShadowRoot;
        signal: AbortSignal;
    }) => void;
    prosemirrorPlugins: Plugin<string | null>[];
    keyboardShortcuts: {
        "Mod-/": () => boolean;
        "Mod-Shift-ArrowUp": () => boolean;
        "Mod-Shift-ArrowDown": () => boolean;
        F10: () => boolean;
        "Alt-F10": () => boolean;
        Tab: () => boolean;
        "Shift-Tab": () => boolean;
        "Mod-Enter": () => boolean;
        "Mod-d": () => boolean;
    };
}>;
export declare const noteKeyboardExtension: import("@blocknote/core").ExtensionFactoryInstance<{
    key: string;
    store: import("@blocknote/core").Store<NoteKeyboardState>;
    openBlockMenu: (blockId?: string) => boolean;
    closeBlockMenu: () => void;
    clearSelectedBlock: () => void;
    mount: ({ dom, signal }: {
        dom: HTMLElement;
        root: Document | ShadowRoot;
        signal: AbortSignal;
    }) => void;
    prosemirrorPlugins: Plugin<string | null>[];
    keyboardShortcuts: {
        "Mod-/": () => boolean;
        "Mod-Shift-ArrowUp": () => boolean;
        "Mod-Shift-ArrowDown": () => boolean;
        F10: () => boolean;
        "Alt-F10": () => boolean;
        Tab: () => boolean;
        "Shift-Tab": () => boolean;
        "Mod-Enter": () => boolean;
        "Mod-d": () => boolean;
    };
}>;
