import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { closeHistory, history, redo, undo } from "@tiptap/pm/history"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import {
  createNoteFormatTransaction,
  noteFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources,
} from "../dist/core.js"
import { isFormatUndoEligible, reconcileFormatUndoDoc } from "../dist/format-undo.js"

function sampleFormatPlan(sources) {
  return readNoteFormatPlan({
    blocks: sources.map(source => ({
      id: source.id,
      segments: source.text.length <= 42
        ? [{ kind: "heading", level: 2, text: source.text }]
        : [{ kind: "paragraph", text: source.text }],
    })),
  }, sources)
}

test("isFormatUndoEligible and reconcileFormatUndoDoc require exact post-format equality", () => {
  const docA = { id: "a", eq: other => other?.id === "a" }
  const docB = { id: "b", eq: other => other?.id === "b" }

  assert.equal(isFormatUndoEligible(null, docA), false)
  assert.equal(isFormatUndoEligible(docA, null), false)
  assert.equal(isFormatUndoEligible(docA, docA), true)
  assert.equal(isFormatUndoEligible(docA, docB), false)

  // Matching document keeps eligibility armed; any divergence clears it permanently.
  const kept = reconcileFormatUndoDoc(docA, { id: "a", eq: other => other?.id === "a" })
  assert.equal(kept.invalidated, false)
  assert.equal(kept.postFormatDoc, docA)

  const cleared = reconcileFormatUndoDoc(kept.postFormatDoc, docB)
  assert.equal(cleared.invalidated, true)
  assert.equal(cleared.postFormatDoc, null)

  // Even if docA appears again later, cleared state remains inactive until a new format commits.
  const staysCleared = reconcileFormatUndoDoc(cleared.postFormatDoc, docA)
  assert.equal(staysCleared.invalidated, false)
  assert.equal(staysCleared.postFormatDoc, null)
})

test("ProseMirror format Undo: typing after commit invalidates format Undo while leaving normal undo/redo intact", () => {
  const bn = BlockNoteEditor.create({
    initialContent: [
      { id: "b1", type: "paragraph", content: "Implementation principles" },
      { id: "b2", type: "paragraph", content: "Measure each line box cleanly." },
    ],
  })
  let state = EditorState.create({ doc: bn.prosemirrorState.doc, plugins: [history()] })
  const rawDoc = state.doc
  const sources = readNoteFormatSources(noteFormatSources(rawDoc))
  const plan = sampleFormatPlan(sources)
  const formatTx = createNoteFormatTransaction(state, rawDoc, plan)
  assert.ok(formatTx)

  state = state.apply(formatTx)
  state = state.apply(closeHistory(state.tr))
  const postFormatDoc = state.doc
  let tracked = postFormatDoc

  // Selection-only changes do not invalidate format Undo.
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)))
  let rec = reconcileFormatUndoDoc(tracked, state.doc)
  tracked = rec.postFormatDoc
  assert.equal(rec.invalidated, false)
  assert.equal(isFormatUndoEligible(tracked, state.doc), true)

  // Typing "x" changes the document, dismissing format Undo without reverting the user's "x".
  state = state.apply(state.tr.insertText("x", 3))
  rec = reconcileFormatUndoDoc(tracked, state.doc)
  tracked = rec.postFormatDoc
  assert.equal(rec.invalidated, true)
  assert.equal(tracked, null)
  assert.equal(isFormatUndoEligible(tracked, state.doc), false)
  assert.ok(state.doc.textContent.includes("x"))

  // Normal ProseMirror undo still undoes "x" first, and a second undo restores rawDoc.
  assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
  assert.ok(state.doc.eq(postFormatDoc))
  assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
  assert.ok(state.doc.eq(rawDoc))
  assert.equal(redo(state, tr => { state = state.apply(tr) }), true)
  assert.ok(state.doc.eq(postFormatDoc))
})
