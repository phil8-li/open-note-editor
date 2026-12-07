import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState } from "@tiptap/pm/state";
export declare function createNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, input: unknown, newId?: () => `${string}-${string}-${string}-${string}-${string}`): import("prosemirror-state").Transaction | null;
/** Append a confirmed transcript as literal paragraphs in one history event. */
export declare function createNoteTranscriptTransaction(state: EditorState, text: string, newId?: () => `${string}-${string}-${string}-${string}-${string}`): import("prosemirror-state").Transaction | null;
