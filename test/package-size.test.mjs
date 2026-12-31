// The size of what a host imports: one minified ESM bundle for each import, without the dependencies, after gzip.
// The full engine and core budgets include up to 1% headroom. Other limits include 3% headroom. A change that needs more room says so here.
// ./engine grew by 1.5 kB: 0.4 for the refusal of new content that nobody could read, 0.2 for streams that do not apply all
// earlier changes again, and 0.9 for changes of one table cell, anchors that survive a rebase, saved operation ids, and
// the conflict with an edit that a person made during a stream.
// The opt-in strict ledger adds 3,486 bytes for payload and scope checks, strict JSON canonicalization, synchronous SHA-256 and bounded eviction.
// Companion per-hunk provenance, explicit hunk relocation, and strict ledger import hardening add 2,340 bytes to the full `./engine` bundle:
// 28,405 measured bytes, staying under the 28,899 limit. `provenance.ts` stays decoupled so the three-function limit stays 11,930.
// `applyApprovedNoteProposal` says for each approved hunk what happened: 29,237 bytes including support for earlier fingerprints on Node 26.8.2.
// ./sync grew by 7.2 kB. 2.9 of them: an undo keeps the words of others and follows a moved block. 1.4: a last check that
// counts the words after a rebase or an undo, and reports or keeps each one that would be lost. The other 2.8: edits of two people in one word no longer mix, a
// block id is never there twice, and a text that two people moved to different places is there once. Random rounds lost
// or repeated a text without each of these parts. The last 0.1: a batch that never ends inside a change. After that
// 0.3 more, inside the limits: ids that arrive as an attribute, and reports of unseen text that equals the removed one.
import assert from "node:assert/strict"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { gzipSync } from "node:zlib"
import { build } from "esbuild"

const root = fileURLToPath(new URL("../", import.meta.url))
const LIMITS = [
  ["./engine", "*", 29291],
  ["./engine", "{ openNote, noteBlocks, applyNoteOperations }", 11930],
  ["./sync", "*", 19575],
  ["./sync", "{ createNoteSync, loadNoteSync, noteSyncPlugin }", 18816],
  ["./core", "*", 98274],
  ["./core", "{ proposeNoteFormat, createNoteFormatTransaction }", 3500],
  ["./ink", "*", 25566],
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
