/**
 * Content & reading options: placeholders, read-only semantics, narrow-width justification.
 * SEAM owned by pkg:content (one-design/SPEC.md §3). Foundation stub: today's behaviour.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import type { TextJustifyMode } from "./fast-justify.ts";
export type NoteContentOptionsInput = {
    label: string;
    editable: boolean;
};
/** Spread into `useCreateNoteEditor(...)` (creation-time options only). */
export declare function noteContentOptions({ label }: NoteContentOptionsInput): {
    domAttributes: {
        editor: {
            "aria-label": string;
        };
    };
};
/**
 * Live content semantics, called once per render of the editor session (e.g. read-only ARIA on the
 * ProseMirror root, checkbox labelling, narrow-column justification fallback). Stub: no-op.
 */
export declare function useContentSemantics(_editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
_options: {
    editable: boolean;
    textJustify: TextJustifyMode;
}): void;
