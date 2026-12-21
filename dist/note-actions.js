"use client";

// src/note-actions.tsx
import { createContext, useContext } from "react";
var NoteActionsContext = createContext(null);
function useNoteActions() {
  return useContext(NoteActionsContext);
}
export {
  NoteActionsContext,
  useNoteActions
};
