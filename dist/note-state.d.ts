import { type PartialBlock } from "@blocknote/core";
import { EditorState } from "@tiptap/pm/state";
/** The blocks that a new editor can open by itself, or undefined for a longer note and for content that BlockNote refuses. */
export declare function directBlocks(blocks: readonly PartialBlock[] | undefined): PartialBlock[] | undefined;
/** Retain the view and plugin definitions, never plugin state or history. */
export declare function freshNoteState(previous: EditorState, blocks?: readonly PartialBlock[]): EditorState;
