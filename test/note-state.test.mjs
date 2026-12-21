import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { history, undo, redo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { freshNoteState } from "../dist/note-state.js"

const blocks = content => [{ type: "paragraph", content }]

test("switch, revisit and reset create fresh history even for identical note content", () => {
  const editor = BlockNoteEditor.create({ initialContent: blocks("first") })
  const plugins = [history()]
  let state = EditorState.create({ doc: editor.prosemirrorState.doc, plugins })
  for (const next of ["second", "first", "first"]) {
    state = state.apply(state.tr.insertText("edited"))
    assert.ok(undo(state))
    state = freshNoteState(state, blocks(next))
    assert.equal(state.doc.textContent, next)
    assert.equal(state.plugins[0], plugins[0])
    assert.equal(undo(state), false)
    assert.equal(redo(state), false)
  }
  state = freshNoteState(state, [])
  assert.equal(state.doc.textContent, "")
  assert.equal(state.doc.firstChild.childCount, 1)
})
