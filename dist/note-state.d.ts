import { type PartialBlock } from "@blocknote/core";
import { EditorState } from "@tiptap/pm/state";
/** Retain the view and plugin definitions, never plugin state or history. */
export declare function freshNoteState(previous: EditorState, blocks?: readonly PartialBlock[]): EditorState;
