/** Large tables keep the ordinary table view, colgroup, document and clipboard. Only row views change. */
import { type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";
type Range = [number, number];
type Table = {
    pos: number;
    node: ProseMirrorNode;
    viewport: Range;
    ranges: Range[];
};
type WindowState = {
    tables: Table[];
    focus: number | null;
    print: boolean;
    decorations: DecorationSet;
};
export declare const TABLE_WINDOW_KEY: PluginKey<WindowState>;
export declare function createTableWindowPlugin(): Plugin<WindowState>;
export {};
