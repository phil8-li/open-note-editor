/** Keep synchronous editor events, keyboard handling and draft capture independent of the UI chunk. */
import { type BlockNoteEditor } from "@blocknote/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState } from "@tiptap/pm/state";
/** Finds the word surrounding `offset` inside a text string (`""` if cursor is in whitespace/empty). */
export declare function findWordUnderCaret(text: string, offset: number): {
    start: number;
    end: number;
    word: string;
};
/** Normalizes a pasted/typed link URL, returning "" for blank or unsafe javascript/vbscript/data inputs. */
export declare function normalizeLinkUrl(raw: string): string;
/**
 * Validates raw link input, distinguishing an empty value (intended to unlink an existing link)
 * from malformed or disallowed protocols so invalid submissions stay open with inline validation.
 */
export declare function validateLinkUrl(raw: string): {
    kind: "empty";
} | {
    kind: "invalid";
    reason: string;
} | {
    kind: "valid";
    url: string;
};
type OpenLinkEventDetail = {
    range: {
        from: number;
        to: number;
    };
    url: string;
    text: string;
    restoreEl?: HTMLElement | null;
};
/** Opens the anchored link popover for the current selection (used by Selection bar's link button and Edit link). */
export declare function requestSelectionLinkPopover(editor: BlockNoteEditor<any, any, any>, // eslint-disable-line @typescript-eslint/no-explicit-any
detail?: OpenLinkEventDetail): void;
export declare function linkSchemaEnabled(editor: BlockNoteEditor<any, any, any>): boolean;
export declare function canLinkSelection(editor: BlockNoteEditor<any, any, any>): boolean;
export declare function selectedLinkUrl({ doc, selection }: EditorState): string;
export declare function canApplyLink(doc: ProseMirrorNode, from: number, to: number): boolean;
/** A custom surface keeps its own hover/caret toolbar and shares only the range editor. */
export declare function NoteLinkToolbarController({ selectionOnly }?: {
    selectionOnly?: boolean;
}): import("react").JSX.Element;
export {};
