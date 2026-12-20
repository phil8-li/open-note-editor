"use client";
/**
 * The editor's AI and note actions, shared with every surface BlockNote renders (side menu, block
 * menu, insert menu, selection bar, suggestions). Provided by `EditorSession` in note-editor.tsx;
 * surfaces call `useNoteActions()` and must render nothing AI-related when it returns null or
 * `ai` is false.
 */
import { createContext, useContext } from "react";
export const NoteActionsContext = createContext(null);
export function useNoteActions() {
    return useContext(NoteActionsContext);
}
