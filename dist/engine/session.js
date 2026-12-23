// src/engine/session.ts
import { history, redo, undo } from "@tiptap/pm/history";
import { EditorState } from "@tiptap/pm/state";
import {
  NOTE_FORMAT,
  noteBlocks,
  openNote
} from "./document.js";
import { noteToMarkdown } from "./markdown.js";
import {
  applyNoteOperations,
  createNoteOperationLedger,
  findOperationLedgerState
} from "./operations.js";
var RESERVED_FILE_KEYS = /* @__PURE__ */ new Set(["format", "schemaVersion", "blocks", "appliedOperations"]);
function createNoteSession(input, options) {
  const source = input ?? [];
  const extraFileKeys = {};
  let initialApplied;
  if (!Array.isArray(source) && source && typeof source === "object") {
    const file = source;
    if (Array.isArray(file.appliedOperations)) {
      initialApplied = file.appliedOperations;
    }
    for (const [key, value] of Object.entries(file)) {
      if (!RESERVED_FILE_KEYS.has(key)) extraFileKeys[key] = structuredClone(value);
    }
  }
  const { doc, report } = openNote(source, options);
  const openedVersion = report.schemaVersion;
  let currentState = EditorState.create({
    schema: doc.type.schema,
    doc,
    plugins: [
      history(),
      createNoteOperationLedger({ applied: initialApplied })
    ]
  });
  const listeners = /* @__PURE__ */ new Set();
  const onListenerError = options?.onListenerError;
  const notify = () => {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (error) {
        if (onListenerError) {
          try {
            onListenerError(error);
          } catch {
          }
        }
      }
    }
  };
  const dispatch = (transaction) => {
    currentState = currentState.apply(transaction);
    notify();
  };
  return {
    get state() {
      return currentState;
    },
    apply(operations, opOptions) {
      const result = applyNoteOperations(currentState, operations, opOptions);
      if (result.status === "applied") {
        dispatch(result.transaction);
      }
      return result;
    },
    dispatch,
    undo() {
      return undo(currentState, dispatch);
    },
    redo() {
      return redo(currentState, dispatch);
    },
    toFile() {
      const ledger = findOperationLedgerState(currentState);
      const applied = ledger ? ledger.ids() : [];
      return {
        ...structuredClone(extraFileKeys),
        format: NOTE_FORMAT,
        schemaVersion: openedVersion,
        blocks: structuredClone(noteBlocks(currentState.doc)),
        ...applied.length > 0 ? { appliedOperations: applied } : {}
      };
    },
    toMarkdown() {
      return noteToMarkdown(noteBlocks(currentState.doc));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}
export {
  createNoteSession
};
