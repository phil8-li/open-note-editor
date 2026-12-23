// The size of what a host imports: one minified ESM bundle for each import, without the dependencies, after gzip.
// Each limit is the measured size plus 3%. A change that needs more room says so here.
import assert from "node:assert/strict"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"

const root = fileURLToPath(new URL("../", import.meta.url))
const LIMITS = [
  ["./engine", "*", 21650],
  ["./engine", "{ openNote, noteBlocks, applyNoteOperations }", 11270],
  ["./sync", "*", 12170],
  ["./sync", "{ createNoteSync, loadNoteSync, noteSyncPlugin }", 11430],
  ["./core", "{ proposeNoteFormat, createNoteFormatTransaction }", 3500],
]

for (const [entry, names, limit] of LIMITS) {
  test(`export ${names} from ${entry} stays small`, async t => {
    const { exports } = (await import("../package.json", { with: { type: "json" } })).default
    const { outputFiles: [file] } = await build({
      stdin: { contents: `export ${names} from ${JSON.stringify(exports[entry].default)}`, resolveDir: root },
      bundle: true, packages: "external", format: "esm", minify: true, write: false, logLevel: "error",
    })
    const size = gzipSync(file.contents, { level: 9 }).length
    t.diagnostic(`${size} bytes after gzip, ${file.contents.length} before, limit ${limit}`)
    assert.ok(size <= limit, `${size} bytes after gzip, limit ${limit}`)
  })
}
