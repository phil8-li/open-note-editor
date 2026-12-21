"use client"

/**
 * The editor's AI and note actions, shared with every surface BlockNote renders (side menu, block
 * menu, insert menu, selection bar, suggestions). Provided by `EditorSession` in note-editor.tsx;
 * surfaces call `useNoteActions()` and must render nothing AI-related when it returns null or
 * `ai` is false.
 */
import { createContext, useContext, type PointerEvent as ReactPointerEvent } from "react"
import type { TextJustifyMode } from "./fast-justify.ts"
import type { FormatOpportunity } from "./format-detector.ts"

export type NoteActions = {
  /** The note accepts edits (host `editable` and not read-only). */
  editable: boolean
  /** A `requestFormat` handler is configured: AI commands may be shown. */
  ai: boolean
  /** A whole-note or scoped format is requesting/committing; AI commands are disabled. */
  busy: boolean
  /** The note-wide paragraph alignment ("Justify (note default)" in the Block menu's Align). */
  textJustify: TextJustifyMode
  /** Block whose scoped format is in flight (suggestion / block-menu spinner), else null. */
  busyBlockId: string | null
  /** Warm the selected engine when the user approaches a format control. */
  preloadFormat: () => void
  /** Format the whole note ("Format note"). `trigger` anchors the transition origin. */
  formatNote: (trigger?: HTMLElement | null) => void
  /** Format the current non-empty text selection ("Format"). */
  formatSelection: (trigger: HTMLElement | null) => void
  /** Apply one detected block suggestion ("Make heading", "Format steps", ...). */
  formatBlock: (opportunity: FormatOpportunity, trigger: HTMLElement | null) => void
  /** Call from onPointerDown of a selection AI trigger: starts the press anticipation. */
  pointerDownSelection: (event: ReactPointerEvent<HTMLElement>) => void
  /** Call from onPointerDown of a block AI trigger: starts the press anticipation. */
  pointerDownBlock: (opportunity: FormatOpportunity, event: ReactPointerEvent<HTMLElement>) => void
  /** Polite live-region announcement. */
  announce: (message: string) => void
}

export const NoteActionsContext = createContext<NoteActions | null>(null)

export function useNoteActions(): NoteActions | null {
  return useContext(NoteActionsContext)
}
