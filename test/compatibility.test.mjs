import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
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

test("every entry and every runtime name of v0.2.0 still exists", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url))
  const before = JSON.parse(await readFile(new URL("./fixtures/api-v0.2.0.json", import.meta.url), "utf8"))
  const { exports } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
  for (const [entry, expected] of Object.entries(before)) {
    if (typeof expected === "string") {
      assert.equal(exports[entry], expected, entry)
      continue
    }
    const { metafile } = await build({
      absWorkingDir: root, entryPoints: [exports[entry].default], bundle: true, packages: "external", platform: "neutral",
      format: "esm", metafile: true, write: false,
    })
    const now = new Set(Object.values(metafile.outputs).flatMap(output => output.exports))
    assert.deepEqual(expected.filter(name => !now.has(name)), [], `${entry} lost a name`)
  }
})
