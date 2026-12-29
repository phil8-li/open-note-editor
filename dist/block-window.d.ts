import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { type EditorView } from "@tiptap/pm/view";
export type BlockWindowOptions = {
    /** Top-level block count above which the window starts. It ends below 90% of this count. Default 2,000. */
    threshold?: number;
    /** Extra height mounted on each side of the viewport, in viewport heights. Never under 1,250 px. Default 1.5. */
    overscan?: number;
    /** Blocks mounted on each side of both selection ends. Default 8. */
    caretMargin?: number;
    /** The largest note, in top-level blocks, that prints in full. Default 10,000. */
    printLimit?: number;
};
export type BlockWindowState = {
    on: boolean;
    /** First and last top-level block index mounted for the viewport. */
    viewport: [number, number];
    /** Every mounted range, in document order and without overlap. One range over the whole note when off. */
    ranges: {
        from: number;
        to: number;
        firstIndex: number;
        lastIndex: number;
    }[];
};
export declare const BLOCK_WINDOW_KEY: PluginKey<BlockWindowState>;
/** ProseMirror reads the composed text back up to 20 ms after a composition ends. */
export declare const COMPOSITION_READ_MS = 40;
/**
 * Resolves once no input method composes a word in `view` and the word is in the document. A new word can
 * start at once, so it checks again. Rejects on abort, or after `limit` ms.
 *
 * It asks again and again, because ProseMirror also ends a composition without a `compositionend` event: on a
 * key or an input event that is not part of the composition, on a drag, and after a timeout on Android.
 */
export declare function compositionSettled(view: Pick<EditorView, "composing">, signal: AbortSignal, limit?: number): Promise<void>;
/** The ranges of top-level blocks that are in the DOM. The whole document when no window is active. */
export declare function mountedRanges(state: EditorState): BlockWindowState["ranges"];
export declare function createBlockWindowPlugin(options?: BlockWindowOptions): Plugin<BlockWindowState>;
/**
 * Mod+Home, Mod+End and, on Apple devices, Mod+ArrowUp and Mod+ArrowDown. The browser would stop at the
 * edge of the mounted range, because it cannot see the blocks behind it.
 */
export declare function jumpToNoteEdge(view: EditorView, event: KeyboardEvent): boolean;
/** The nearest element that scrolls the note vertically. */
export declare function scrollerOf(el: HTMLElement): HTMLElement;
