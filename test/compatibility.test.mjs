import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { noteBlocks, openNote } from "../dist/engine/document.js"

test("a note written by v0.2.0 opens and saves to equal JSON with zero placeholder leakage", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/note-v0.2.0.json", import.meta.url), "utf8"))
  const { doc, report } = openNote(fixture)
  doc.check()
  assert.equal(report.schemaVersion, 1)
  assert.equal(report.migrated, null)
  assert.equal(report.newerThanReader, false)
  assert.deepEqual(report.unknownBlockIds, [])
  assert.equal(report.unknownInline, 0)
  assert.deepEqual(report.preservedPropBlockIds, [])

  const saved = noteBlocks(doc)
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), fixture)
  assert.equal(JSON.stringify(saved), JSON.stringify(fixture))
})
