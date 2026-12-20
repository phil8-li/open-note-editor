/**
 * Content & reading options: placeholders, read-only semantics, narrow-width justification.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import type { EditorState } from "@tiptap/pm/state";
import { DecorationSet } from "@tiptap/pm/view";
import { type TextJustifyMode } from "./fast-justify.ts";
export type NoteContentOptionsInput = {
    label: string;
    editable: boolean;
};
declare function documentStart({ doc }: EditorState): DecorationSet;
/** Spread into `useCreateNoteEditor(...)` (creation-time options only). */
export declare function noteContentOptions({ label, editable }: NoteContentOptionsInput): {
    animations: boolean;
    _tiptapOptions: {
        editorProps: {
            decorations: typeof documentStart;
        };
    };
    domAttributes: {
        editor: {
            "aria-label": string;
            role: string;
        };
    };
    placeholders: {
        emptyDocument: string;
        default: string;
        heading: string;
        bulletListItem: string;
        numberedListItem: string;
        toggleListItem: string;
        checkListItem: string;
        quote: string;
    };
};
/** Bind to the live view, not the inert copies used by format and landing transitions. */
export declare function useContentSemantics(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
{ editable, textJustify }: {
    editable: boolean;
    textJustify: TextJustifyMode;
}): void;
export {};
