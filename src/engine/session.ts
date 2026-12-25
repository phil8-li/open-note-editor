import { history, redo, undo } from "@tiptap/pm/history"
import { EditorState, type Transaction } from "@tiptap/pm/state"
import {
  NOTE_FORMAT,
  noteBlocks,
  openNote,
  type NoteBlock,
  type NoteFile,
  type NoteMigration,
} from "./document.ts"
import { noteToMarkdown } from "./markdown.ts"
import {
  applyNoteOperations,
  createNoteOperationLedger,
  appliedNoteOperations,
  type NoteOperation,
  type NoteOperationOptions,
  type NoteOperationResult,
} from "./operations.ts"

export type NoteSession = {
  readonly state: EditorState
  apply(operations: readonly NoteOperation[], options?: NoteOperationOptions): NoteOperationResult
  dispatch(transaction: Transaction): void
  undo(): boolean
  redo(): boolean
  toFile(): NoteFile
  toMarkdown(): string
  subscribe(listener: () => void): () => void
}

const RESERVED_FILE_KEYS = new Set(["format", "schemaVersion", "blocks", "appliedOperations"])

export function createNoteSession(
  input?: NoteFile | readonly NoteBlock[],
  options?: { migrations?: readonly NoteMigration[]; schemaVersion?: number; onListenerError?: (error: unknown) => void },
): NoteSession {
  const source = input ?? []
  const extraFileKeys: Record<string, unknown> = {}
  let initialApplied: readonly string[] | undefined

  if (!Array.isArray(source) && source && typeof source === "object") {
    const file = source as NoteFile
    if (Array.isArray(file.appliedOperations)) {
      initialApplied = file.appliedOperations
    }
    for (const [key, value] of Object.entries(file)) {
      if (!RESERVED_FILE_KEYS.has(key)) extraFileKeys[key] = structuredClone(value)
    }
  }

  const { doc, report } = openNote(source, options)
  const openedVersion = report.schemaVersion

  let currentState = EditorState.create({
    schema: doc.type.schema,
    doc,
    plugins: [
      history(),
      createNoteOperationLedger({ applied: initialApplied }),
    ],
  })

  const listeners = new Set<() => void>()
  // A listener often saves the note, so its error must reach somebody. It never stops the change or the next listener.
  const onListenerError = options?.onListenerError ?? ((error: unknown) => { queueMicrotask(() => { throw error }) })
  const notify = () => {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch (error) {
        try { onListenerError(error) } catch { /* ignore handler errors */ }
      }
    }
  }

  const dispatch = (transaction: Transaction): void => {
    currentState = currentState.apply(transaction)
    notify()
  }

  return {
    get state() {
      return currentState
    },
    apply(operations, opOptions) {
      const result = applyNoteOperations(currentState, operations, opOptions)
      if (result.status === "applied") {
        dispatch(result.transaction)
      }
      return result
    },
    dispatch,
    undo() {
      return undo(currentState, dispatch)
    },
    redo() {
      return redo(currentState, dispatch)
    },
    toFile() {
      const applied = appliedNoteOperations(currentState)
      return {
        ...structuredClone(extraFileKeys),
        format: NOTE_FORMAT,
        schemaVersion: openedVersion,
        blocks: structuredClone(noteBlocks(currentState.doc)),
        ...(applied.length > 0 ? { appliedOperations: applied } : {}),
      }
    },
    toMarkdown() {
      return noteToMarkdown(noteBlocks(currentState.doc))
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
