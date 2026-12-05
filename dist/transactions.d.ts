import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState } from "@tiptap/pm/state";
export declare function createNoteFormatTransaction(state: EditorState, snapshot: ProseMirrorNode, input: unknown, newId?: () => `${string}-${string}-${string}-${string}-${string}`): import("prosemirror-state").Transaction | null;
