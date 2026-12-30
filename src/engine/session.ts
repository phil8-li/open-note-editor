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
  noteOperationLedgerRecord,
  validateStrictScope,
  type NoteOperation,
  type NoteOperationLedgerRecord,
  type NoteOperationOptions,
  type NoteOperationResult,
  type NoteStrictOperationResult,
  type NoteStrictScope,
} from "./operations.ts"

export type NoteSession = {
  readonly state: EditorState
  apply(operations: readonly NoteOperation[], options?: NoteOperationOptions & { strict?: never }): NoteOperationResult
  dispatch(transaction: Transaction): void
  undo(): boolean
  redo(): boolean
  toFile(): NoteFile
  toMarkdown(): string
  subscribe(listener: () => void): () => void
}

/** Opting in also opts in to handling refusals, without widening the existing NoteSession result. */
export type NoteStrictSession = Omit<NoteSession, "apply" | "toFile"> & {
  apply(operations: readonly NoteOperation[], options?: NoteOperationOptions & { strict?: NoteStrictScope | undefined }): NoteStrictOperationResult
  toFile(): NoteFile & { operationLedger?: NoteOperationLedgerRecord }
}

type SessionOptions = { migrations?: readonly NoteMigration[]; schemaVersion?: number; onListenerError?: (error: unknown) => void }

const RESERVED_FILE_KEYS = new Set(["format", "schemaVersion", "blocks", "appliedOperations"])

/** Opens a headless note session with history and an operation ledger; pass `strict` for payload and document-scope checks that return refusals. */
export function createNoteSession(
  input: NoteFile | readonly NoteBlock[] | undefined,
  options: SessionOptions & { strict: NoteStrictScope | undefined },
): NoteStrictSession
export function createNoteSession(
  input?: NoteFile | readonly NoteBlock[],
  options?: SessionOptions & { strict?: never },
): NoteSession
export function createNoteSession(
  input?: NoteFile | readonly NoteBlock[],
  options?: SessionOptions & { strict?: NoteStrictScope },
): NoteSession | NoteStrictSession {
  const strict = options?.strict === undefined ? undefined : validateStrictScope(options.strict)
  let record: unknown
  const source = input ?? []
  const extraFileKeys: Record<string, unknown> = Object.create(null)
  let initialApplied: readonly string[] | undefined

  if (!Array.isArray(source) && source && typeof source === "object") {
    const file = source as NoteFile
    if (Array.isArray(file.appliedOperations)) {
      initialApplied = file.appliedOperations
    }
    if (strict) record = file.operationLedger
    for (const [key, value] of Object.entries(file)) {
      if (strict && key === "operationLedger") continue
      if (!RESERVED_FILE_KEYS.has(key)) extraFileKeys[key] = structuredClone(value)
    }
  }

  const ledgerPlugin = createNoteOperationLedger({ applied: initialApplied, strict, record: record as NoteOperationLedgerRecord | undefined })
  const { doc, report } = openNote(source, options)
  const openedVersion = report.schemaVersion

  let currentState = EditorState.create({
    schema: doc.type.schema,
    doc,
    plugins: [
      history(),
      ledgerPlugin,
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
    apply(operations: readonly NoteOperation[], opOptions?: NoteOperationOptions & { strict?: NoteStrictScope }) {
      const { strict: callStrict, ...baseOptions } = opOptions ?? {}
      const target = callStrict === undefined && baseOptions.operationId ? strict : callStrict
      const result = target === undefined
        ? applyNoteOperations(currentState, operations, opOptions ? baseOptions : undefined)
        : applyNoteOperations(currentState, operations, { ...baseOptions, strict: target })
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
      const record = noteOperationLedgerRecord(currentState)
      return {
        ...structuredClone(extraFileKeys),
        format: NOTE_FORMAT,
        schemaVersion: openedVersion,
        blocks: structuredClone(noteBlocks(currentState.doc)),
        ...(applied.length > 0 ? { appliedOperations: applied } : {}),
        ...(record && (record.entries.length || record.evicted) ? { operationLedger: record } : {}),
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
