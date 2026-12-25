import assert from "node:assert/strict"
import test from "node:test"
import { openNote } from "../dist/engine/document.js"
import { lastNoteBlocks, noteSnapshot } from "../dist/note-snapshot.js"

test("Markdown is enumerable, lazy, pinned to the captured blocks and cached by revision", () => {
  let calls = 0
  const editor = {
    document: [{ content: "first" }], prosemirrorState: { doc: {} },
    blocksToMarkdownLossy(blocks) {
      calls++
      return blocks[0].content
    },
  }
  const first = noteSnapshot(editor, [])
  const sameRevision = noteSnapshot(editor)
  const overridden = noteSnapshot(editor)
  overridden.markdown = "host override"
  assert.equal(overridden.markdown, "host override")
  assert.deepEqual(Object.keys(first), ["blocks", "markdown", "voiceRecords"])
  assert.equal(calls, 0)
  editor.document = [{ content: "next" }]
  editor.prosemirrorState.doc = {}
  const next = noteSnapshot(editor)
  const expected = { blocks: [{ content: "first" }], markdown: "first", voiceRecords: [] }
  assert.equal(JSON.stringify(first), JSON.stringify(expected))
  assert.deepEqual({ ...first }, expected)
  assert.deepEqual(structuredClone(first), expected)
  assert.equal(sameRevision.markdown, "first")
  assert.equal(calls, 1)
  assert.equal(next.markdown, "next")
  assert.equal(calls, 2)
})

test("blocks getter is lazy, decoded without placeholders, and cached per ProseMirror revision", () => {
  const { doc } = openNote([
    { id: "p1", type: "paragraph", props: { customTag: "alpha" }, content: "Hello" },
    { id: "u1", type: "chart", payloadData: [1, 2] },
  ])
  let docReads = 0
  const editor = {
    get document() {
      docReads++
      throw new Error("noteSnapshot must not read editor.document eagerly for a real ProseMirror doc")
    },
    prosemirrorState: { doc },
    blocksToMarkdownLossy(blocks) {
      return blocks.map(b => b.id).join(",")
    },
  }
  const snap1 = noteSnapshot(editor)
  const snap2 = noteSnapshot(editor)
  assert.equal(docReads, 0)
  assert.deepEqual(Object.keys(snap1), ["blocks", "markdown"])
  const blocks1 = snap1.blocks
  const blocks2 = snap2.blocks
  assert.notEqual(blocks1, blocks2, "each snapshot gets its own blocks array")
  assert.deepEqual(blocks1, blocks2)
  assert.equal(blocks1[0].props.customTag, "alpha")
  assert.equal("preservedProps" in blocks1[0].props, false)
  assert.equal(blocks1[1].type, "chart")
  assert.deepEqual(blocks1[1].payloadData, [1, 2])
  assert.equal(snap1.markdown, "p1,u1")

  // Mutating one snapshot's blocks array does not corrupt another snapshot of the same revision.
  blocks1.pop()
  assert.equal(snap2.blocks.length, 2)
  assert.equal(noteSnapshot(editor).blocks.length, 2)
})

test("snapshot.markdown falls back to noteToMarkdown when blocksToMarkdownLossy rejects unknown content", () => {
  const { doc } = openNote([
    { id: "p1", type: "paragraph", content: [{ type: "text", text: "Keep ", styles: { glow: "x" } }, { type: "mention", props: { user: "ada" } }] },
    { id: "u1", type: "chart", series: [1, 2] },
  ])
  const editor = {
    get document() { throw new Error("should not read editor.document eagerly") },
    prosemirrorState: { doc },
    blocksToMarkdownLossy() {
      throw new Error("node type mention not found in schema")
    },
  }
  const snap = noteSnapshot(editor)
  assert.equal(snap.markdown, "Keep <!-- unsupported inline: mention -->\n\n<!-- unsupported block: chart -->")
})

test("the end of a long note is read without the rest, and without unknown blocks", () => {
  const { doc } = openNote([
    ...Array.from({ length: 5000 }, (_, i) => ({ id: `p${i}`, type: "paragraph", content: `Line ${i} alpha beta.` })),
    { id: "chart", type: "chart", content: "Sales" }, { id: "last", type: "heading", props: { level: 2 }, content: "Last" },
  ])
  const group = doc.firstChild, read = []
  const watched = Object.create(group, { child: { value: index => { read.push(index); return group.child(index) } } })
  const blocks = lastNoteBlocks(Object.create(doc, { firstChild: { value: watched } }), 100)
  assert.deepEqual(blocks.map(block => block.id), ["p4995", "p4996", "p4997", "p4998", "p4999", "last"])
  assert.ok(read.length < 10, `read ${read.length} blocks`)
  assert.deepEqual(lastNoteBlocks(openNote([{ id: "u", type: "chart" }]).doc, 100), [])
})

test("the end of a note for a model has no label of unknown content, also inside a block, an item or a table", () => {
  const mention = { type: "mention", props: { user: "ada" } }, text = text => ({ type: "text", text, styles: {} })
  const { doc } = openNote([
    { id: "a", type: "paragraph", content: [text("Check with "), mention, text(" today.")], children: [{ id: "u", type: "chart", content: "Sales" }, { id: "c", type: "paragraph", content: [mention, text("Child")] }] },
    { id: "t", type: "table", content: { type: "tableContent", rows: [{ cells: [[text("Cell"), mention], "Plain"] }] } },
  ])
  const blocks = lastNoteBlocks(doc, 1500), json = JSON.stringify(blocks)
  assert.doesNotMatch(json, /unknownBlock|unknownInline|mention|chart/)
  for (const words of ["Check with ", " today.", "Child", "Cell", "Plain"]) assert.ok(json.includes(words), words)
})
