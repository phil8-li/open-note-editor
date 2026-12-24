import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { history, undo, redo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import { noteBlocks } from "../dist/engine/document.js"
import { directBlocks, freshNoteState } from "../dist/note-state.js"
import { windowedNoteSchema } from "../dist/window-schema.js"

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

test("freshNoteState preserves unknown blocks, inline items, props and styles across note switches", () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema(), initialContent: blocks("start") })
  const state = EditorState.create({ doc: editor.prosemirrorState.doc, plugins: [history()] })
  const incoming = [
    {
      id: "p1",
      type: "paragraph",
      props: { dueDate: "2027-01-01" },
      extraMeta: { owner: "a" },
      content: [
        { type: "text", text: "Pay rent ", styles: { bold: true, glow: 3 } },
        { type: "mention", props: { user: "ada" } },
      ],
    },
    {
      id: "c1",
      type: "chart",
      content: "Sales",
      series: [1, 2, 3],
      children: [{ id: "p2", type: "paragraph", content: "Caption" }],
    },
  ]
  const next = freshNoteState(state, incoming)
  const saved = noteBlocks(next.doc)
  assert.equal(saved.length, 2)
  assert.equal(saved[0].props.dueDate, "2027-01-01")
  assert.equal(saved[0].extraMeta.owner, "a")
  assert.equal(saved[0].content[0].styles.glow, 3)
  assert.deepEqual(saved[0].content[1], { type: "mention", props: { user: "ada" } })
  assert.equal(saved[1].type, "chart")
  assert.deepEqual(saved[1].series, [1, 2, 3])
  assert.equal(saved[1].children[0].id, "p2")
  assert.equal(JSON.stringify(saved).includes("unknownBlock"), false)
  assert.equal(JSON.stringify(saved).includes("preservedProps"), false)
})

test("a short note that a new editor opens at once is the same document as one that is put into it later", () => {
  const schema = getNoteBlockSchema(), known = [
    { id: "h", type: "heading", props: { level: 2 }, content: "Title" }, { id: "p", type: "paragraph", props: { textColor: "red" }, content: [{ type: "text", text: "Bold", styles: { bold: true } }, { type: "link", href: "https://example.com", content: "link" }] },
    { id: "l", type: "bulletListItem", content: "One", children: [{ id: "n", type: "checkListItem", props: { checked: true }, content: "Two" }] }, { id: "c", type: "codeBlock", props: { language: "js" }, content: "a()" },
    { id: "t", type: "table", content: { type: "tableContent", rows: [{ cells: ["A", "B"] }, { cells: ["C", { type: "tableCell", content: "D", props: { colspan: 1 } }] }] } }, { id: "i", type: "image", props: { url: "a.png" } }, { id: "d", type: "divider" },
  ]
  const direct = BlockNoteEditor.create({ schema, initialContent: directBlocks(known) }).prosemirrorState
  assert.deepEqual(direct.doc.toJSON(), freshNoteState(direct, known).doc.toJSON())
  // Content that BlockNote would refuse, and a longer note, go the other way.
  for (const block of [{ id: "x", type: "chart" }, null, { id: "x", type: "paragraph", props: { owner: "ops" } }, { id: "x", type: "heading", props: { level: 9 } }, { id: "x", type: "paragraph", content: [{ type: "mention" }] }]) assert.equal(directBlocks([block]), undefined)
  assert.equal(directBlocks(Array.from({ length: 151 }, (_, i) => ({ id: `p${i}`, type: "paragraph" }))), undefined)
  assert.equal(directBlocks([]), undefined)
})

test("editors share one schema for long notes, because building it is the slowest part of opening a short one", () => {
  assert.equal(windowedNoteSchema(getNoteBlockSchema()), windowedNoteSchema(getNoteBlockSchema()))
})
