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
  appliedNoteOperations,
  noteOperationLedgerRecord,
  validateStrictScope
} from "./operations.js";
var RESERVED_FILE_KEYS = /* @__PURE__ */ new Set(["format", "schemaVersion", "blocks", "appliedOperations"]);
function createNoteSession(input, options) {
  const strict = options?.strict === void 0 ? void 0 : validateStrictScope(options.strict);
  let record;
  const source = input ?? [];
  const extraFileKeys = /* @__PURE__ */ Object.create(null);
  let initialApplied;
  if (!Array.isArray(source) && source && typeof source === "object") {
    const file = source;
    if (Array.isArray(file.appliedOperations)) {
      initialApplied = file.appliedOperations;
    }
    if (strict) record = file.operationLedger;
    for (const [key, value] of Object.entries(file)) {
      if (strict && key === "operationLedger") continue;
      if (!RESERVED_FILE_KEYS.has(key)) extraFileKeys[key] = structuredClone(value);
    }
  }
  const ledgerPlugin = createNoteOperationLedger({ applied: initialApplied, strict, record });
  const { doc, report } = openNote(source, options);
  const openedVersion = report.schemaVersion;
  let currentState = EditorState.create({
    schema: doc.type.schema,
    doc,
    plugins: [
      history(),
      ledgerPlugin
    ]
  });
  const listeners = /* @__PURE__ */ new Set();
  const onListenerError = options?.onListenerError ?? ((error) => {
    queueMicrotask(() => {
      throw error;
    });
  });
  const notify = () => {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (error) {
        try {
          onListenerError(error);
        } catch {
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
      const { strict: callStrict, ...baseOptions } = opOptions ?? {};
      const target = callStrict === void 0 && baseOptions.operationId ? strict : callStrict;
      const result = target === void 0 ? applyNoteOperations(currentState, operations, opOptions ? baseOptions : void 0) : applyNoteOperations(currentState, operations, { ...baseOptions, strict: target });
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
      const applied = appliedNoteOperations(currentState);
      const record2 = noteOperationLedgerRecord(currentState);
      return {
        ...structuredClone(extraFileKeys),
        format: NOTE_FORMAT,
        schemaVersion: openedVersion,
        blocks: structuredClone(noteBlocks(currentState.doc)),
        ...applied.length > 0 ? { appliedOperations: applied } : {},
        ...record2 && (record2.entries.length || record2.evicted) ? { operationLedger: record2 } : {}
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
