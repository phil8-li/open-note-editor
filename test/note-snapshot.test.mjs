import assert from "node:assert/strict"
import test from "node:test"
import { noteSnapshot } from "../dist/note-snapshot.js"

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
