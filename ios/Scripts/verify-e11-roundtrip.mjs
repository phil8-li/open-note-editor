// E11: a note goes from the web engine to the native core and back. Everything that was not edited is the same.
// Run from anywhere: node ios/Scripts/verify-e11-roundtrip.mjs. Needs `npm ci`, dist/ and a Swift 6 toolchain.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const web = await import(join(root, "dist/engine/document.js"))
const { createNoteSession } = await import(join(root, "dist/engine/session.js"))
const { operationsDigest } = await import(join(root, "dist/engine/digest.js"))

const work = mkdtempSync(join(tmpdir(), "note-e11-"))
const native = join(work, "native")
let checks = 0
const same = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++ }

try {
  const core = join(root, "ios/Sources/NotesCore")
  const sources = [...readdirSync(core).filter(file => file.endsWith(".swift")).map(file => join(core, file)), join(root, "ios/Scripts/E11Native/main.swift")]
  const target = process.platform === "darwin" ? ["-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macosx15.0`] : []
  const [command, ...prefix] = process.platform === "darwin" ? ["xcrun", "--sdk", "macosx", "swiftc"] : ["swiftc"]
  execFileSync(command, [...prefix, "-swift-version", "6", "-module-name", "E11Native", ...target, ...sources, "-o", native], { stdio: ["ignore", "ignore", "inherit"] })

  let run = 0
  /** Lets the native core apply operations to the bytes of a note. */
  const edit = (text, operations, id, expected = operations.length ? "applied" : "unchanged") => {
    const [input, list, output] = ["in", "operations", "out"].map(name => join(work, `${run}-${name}.json`))
    run++
    writeFileSync(input, text)
    writeFileSync(list, JSON.stringify(operations))
    const [status, digest] = execFileSync(native, [input, list, id, output], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim().split("\n")
    if (operations.length) same(digest, operationsDigest(operations), "digest of the operations")
    same(status, expected, "status of the native core")
    return readFileSync(output, "utf8")
  }

  /** Ids for blocks without one, the same in each run. */
  const ids = () => { let count = 0; return () => `web-${count++}` }
  const read = input => {
    const { doc, report } = web.openNote(input, { newId: ids() })
    return { blocks: JSON.parse(JSON.stringify(web.noteBlocks(doc))), report }
  }
  const blocksOf = note => Array.isArray(note) ? note : note.blocks

  const synthetic = {
    format: "open-note-editor/note", zeta: { kept: [1, null] }, schemaVersion: 1, title: "样例 🌱",
    blocks: [
      { id: "s1", type: "heading", props: { level: 2, futureProp: "kept" }, content: [{ type: "text", text: "计划 👩‍👩‍👧‍👦", styles: {} }], children: [] },
      { id: "s2", type: "paragraph", props: {}, content: [
        { type: "text", text: "你好 👋🏽 见 ", styles: { bold: true } }, { type: "link", href: "https://example.com/a/b", content: [{ type: "text", text: "链接", styles: {} }] },
        { type: "mention", props: { who: "Sam" } }, { type: "text", text: " 完", styles: { sparkle: 3 } },
      ], children: [{ id: "s2a", type: "bulletListItem", props: {}, content: "plain child", children: [] }] },
      { id: "s3", type: "image", props: { url: "https://example.com/x.png", name: "x.png", caption: "图" }, children: [] },
      { id: "s4", type: "file", props: { url: "https://example.com/files/1", name: "计划.pdf", caption: "" }, children: [] },
      { id: "s5", type: "futureChart", payload: { n: -0.5, list: [1, null, "e\u0301"] }, content: { odd: true }, children: [{ id: "s5a", type: "paragraph", content: "inside" }] },
      { id: "s6", type: "paragraph", color: "#123", content: "extra key" },
      { id: "s7", type: "table", props: {}, content: { type: "tableContent", columnWidths: [null, 80], rows: [{ cells: ["a", [{ type: "text", text: "é", styles: { italic: true } }]] }] } },
    ],
    appliedOperations: ["earlier"], operationLedger: { version: 1, documentId: "d", entries: [["earlier", "0123456789abcdef0123456789abcdef"]] },
  }

  for (const [name, original] of [["the 0.2.0 fixture", JSON.parse(readFileSync(join(root, "test/fixtures/note-v0.2.0.json"), "utf8"))], ["the synthetic note", synthetic]]) {
    const text = JSON.stringify(original)

    // 1. Without an edit, the bytes come back.
    same(edit(text, [], "none"), text, `${name}: bytes without an edit`)

    // 2. The second paragraph is edited by the native core, and by the web engine in the same way.
    const second = blocksOf(original)[1]
    const operations = [{ type: "replaceText", id: second.id, from: 0, to: 0, expect: "", text: "新 😀 /" }]
    const edited = JSON.parse(edit(text, operations, "native-1"))
    const before = read(original), after = read(edited)
    same(after.blocks.length, before.blocks.length, `${name}: number of blocks`)
    same(after.blocks.map(block => block.id), before.blocks.map(block => block.id), `${name}: ids`)
    before.blocks.forEach((block, index) => {
      if (index !== 1) same(after.blocks[index], block, `${name}: block ${block.id} after the web reader`)
      if (index !== 1) same(JSON.stringify(blocksOf(edited)[index]), JSON.stringify(blocksOf(original)[index]), `${name}: bytes of block ${block.id}`)
    })
    same(after.report, before.report, `${name}: what the web reader does not know`)
    const session = createNoteSession(structuredClone(original))
    same(session.apply(operations, { operationId: "native-1" }).status, "applied", `${name}: the same edit on the web`)
    same(after.blocks[1], read(session.toFile()).blocks[1], `${name}: the edited block is the one of the web engine`)
    if (!Array.isArray(original)) {
      const { blocks, appliedOperations, ...rest } = edited, { blocks: old, appliedOperations: oldIds, ...oldRest } = original
      same(JSON.stringify(rest), JSON.stringify(oldRest), `${name}: extra keys and their order`)
      same(appliedOperations, [...oldIds, "native-1"], `${name}: applied operations`)
    } else same(Array.isArray(edited), true, `${name}: still a bare array`)

    // 3. The web engine edits the native output, and the native core keeps all of it.
    const next = createNoteSession(structuredClone(edited))
    const first = blocksOf(edited)[0]
    same(next.apply([{ type: "replaceText", id: first.id, from: 0, to: 0, expect: "", text: "Web " }], { operationId: "web-1" }).status, "applied", `${name}: web edit`)
    const saved = JSON.stringify(next.toFile())
    same(edit(saved, [], "none"), saved, `${name}: bytes after the web edit`)

    // 4. After a restart, both engines know the operation from the file. A bare array has no list of operations: there the
    //    app keeps the note in the file form, or keeps the ids itself.
    if (!Array.isArray(edited)) {
      const text = JSON.stringify(edited)
      same(createNoteSession(structuredClone(edited)).apply(operations, { operationId: "native-1" }).status, "duplicate", `${name}: repeated on the web`)
      same(edit(text, operations, "native-1", "duplicate"), text, `${name}: repeated in the native core`)
      same(edit(JSON.stringify(next.toFile()), [{ type: "replaceText", id: first.id, from: 0, to: 0, expect: "", text: "Web " }], "web-1", "duplicate"), saved, `${name}: a web operation repeated in the native core`)
    }
    for (const key of ["unknownBlock", "unknownInline", "preservedProps", "preservedStyles"]) same(JSON.stringify(edited).includes(key), false, `${name}: no ${key}`)
  }
  console.log(`E11 round trip web -> native -> web -> native: ${checks} checks passed`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
