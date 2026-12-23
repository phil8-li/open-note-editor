import assert from "node:assert/strict"
import test from "node:test"
import { docToBlocks } from "@blocknote/core"
import {
  findNoteText,
  migrateNote,
  NOTE_FORMAT,
  NOTE_SCHEMA_VERSION,
  noteBlocks,
  openNote,
} from "../dist/engine/document.js"
import { NoteDocumentError } from "../dist/engine/errors.js"

function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function randomBlock(rand, idGen, depth = 0) {
  const roll = rand()
  const id = idGen()
  if (roll < 0.18) {
    // Unknown block type with arbitrary payload and optional children.
    return {
      id,
      type: `widget_${Math.floor(rand() * 5)}`,
      metric: Math.floor(rand() * 100),
      nested: { ok: true, list: [1, "a"] },
      ...(depth < 3 && rand() < 0.4 ? { children: [randomBlock(rand, idGen, depth + 1)] } : {}),
    }
  }
  if (roll < 0.30) {
    // Known block with unknown props, unknown top-level keys, unknown styles and unknown inline items.
    return {
      id,
      type: "paragraph",
      props: {
        textColor: "red",
        customDue: "2027-05-01",
        customCount: Math.floor(rand() * 50),
      },
      extraTag: `tag-${Math.floor(rand() * 10)}`,
      content: [
        { type: "text", text: "Hello ", styles: { bold: true, glow: "soft", rank: 2 } },
        { type: "mention", props: { user: "ada", team: "core" } },
        { type: "link", href: "https://example.com/a", content: [{ type: "text", text: "link", styles: { italic: true, badge: "v2" } }] },
      ],
    }
  }
  if (roll < 0.42) {
    // Known type with invalid content for its content mode (must open losslessly via placeholder).
    const variants = [
      { id, type: "divider", content: "unexpected" },
      { id, type: "paragraph", content: { broken: [1, 2, 3] } },
      { id, type: "codeBlock", content: [{ type: "link", href: "https://example.com", content: "x" }] },
      { id, type: "table", content: { type: "tableContent", unknownTableKey: true, rows: [{ cells: ["A"] }] } },
    ]
    return variants[Math.floor(rand() * variants.length)]
  }
  if (roll < 0.52) {
    // Valid table with extra block prop and unknown inline inside a cell.
    return {
      id,
      type: "table",
      props: { textColor: "default", tableVersion: 2 },
      content: {
        type: "tableContent",
        headerRows: 1,
        rows: [
          { cells: ["Col A", "Col B"] },
          { cells: [[{ type: "text", text: "Val", styles: { bold: true } }], [{ type: "badge", label: "ok" }]] },
        ],
      },
    }
  }
  if (roll < 0.62) {
    return { id, type: "heading", props: { level: 1 + Math.floor(rand() * 3) }, content: `Heading ${id}` }
  }
  if (roll < 0.72) {
    return { id, type: "checkListItem", props: { checked: rand() < 0.5 }, content: `Task ${id}` }
  }
  if (roll < 0.80) {
    return { id, type: "codeBlock", props: { language: "ts" }, content: `const x = "${id}"` }
  }
  if (roll < 0.88) {
    return { id, type: "divider", props: { ruleStyle: "dashed" } }
  }
  return {
    id,
    type: "paragraph",
    content: `Plain text ${id}`,
    ...(depth < 3 && rand() < 0.35 ? { children: [randomBlock(rand, idGen, depth + 1)] } : {}),
  }
}

test("property (seeds 1..20): random JSON notes with unknown blocks, items, styles, props, bad content and depth 100 round-trip losslessly and idempotently", () => {
  for (let seed = 1; seed <= 20; seed++) {
    const rand = rng(seed * 7919)
    let seq = 0
    const nextId = () => `s${seed}_b${++seq}`
    const count = 8 + Math.floor(rand() * 16)
    const blocks = Array.from({ length: count }, () => randomBlock(rand, nextId))

    // Also include a non-object JSON value in some seeds to prove I2 ("any JSON array opens").
    if (seed % 4 === 0) blocks.push(42, null)

    const opened1 = openNote(blocks, { newId: nextId })
    opened1.doc.check()
    const saved1 = noteBlocks(opened1.doc)

    // No internal placeholder names ever leak into noteBlocks().
    const serialized1 = JSON.stringify(saved1)
    assert.equal(serialized1.includes("unknownBlock"), false)
    assert.equal(serialized1.includes("unknownInline"), false)
    assert.equal(serialized1.includes("preservedProps"), false)
    assert.equal(serialized1.includes("preservedStyles"), false)

    // Opening twice gives exact deep equality (idempotent normal form).
    const opened2 = openNote(saved1, { newId: nextId })
    const saved2 = noteBlocks(opened2.doc)
    assert.deepEqual(saved2, saved1, `seed ${seed} must be idempotent on second open`)

    // Opening raw editor.document (with placeholders) restores and re-encodes identically.
    const rawDocBlocks = docToBlocks(opened1.doc)
    const openedFromRaw = openNote(rawDocBlocks, { newId: nextId })
    assert.deepEqual(noteBlocks(openedFromRaw.doc), saved1, `seed ${seed} raw placeholder input must restore identically`)
  }

  // Nesting depth 100 survives open -> save -> open losslessly.
  let deep = { id: "d100", type: "paragraph", props: { depthTag: 100 }, content: "Bottom" }
  for (let d = 99; d >= 1; d--) {
    deep = d % 10 === 0
      ? { id: `d${d}`, type: "customGroup", level: d, children: [deep] }
      : { id: `d${d}`, type: "bulletListItem", content: `Level ${d}`, children: [deep] }
  }
  const deepOpened = openNote([deep])
  deepOpened.doc.check()
  const deepSaved = noteBlocks(deepOpened.doc)
  let cur = deepSaved[0]
  for (let d = 1; d < 100; d++) {
    assert.equal(cur.id, `d${d}`)
    cur = cur.children[0]
  }
  assert.equal(cur.id, "d100")
  assert.equal(cur.props.depthTag, 100)
  assert.deepEqual(noteBlocks(openNote(deepSaved).doc), deepSaved)
})

test("migrations run deterministically up and down, reject missing or failing steps, and keep newer files intact", () => {
  const migrations = [
    {
      from: 1,
      up: blocks => blocks.map(b => b.type === "paragraph" ? { ...b, props: { ...b.props, migratedTo: 2 } } : b),
      down: blocks => blocks.map(b => {
        if (b.type !== "paragraph" || !b.props) return b
        const { migratedTo: _drop, ...rest } = b.props
        return { ...b, props: rest }
      }),
    },
    {
      from: 2,
      up: blocks => blocks.map(b => ({ ...b, props: { ...b.props, v3: true } })),
      down: blocks => blocks.map(b => {
        if (!b.props) return b
        const { v3: _drop, ...rest } = b.props
        return { ...b, props: rest }
      }),
    },
  ]

  const v1 = {
    format: NOTE_FORMAT,
    schemaVersion: 1,
    customHeader: "keep-me",
    blocks: [{ id: "p1", type: "paragraph", props: {}, content: "Alpha" }],
  }

  const v3 = migrateNote(v1, 3, migrations)
  assert.equal(v3.schemaVersion, 3)
  assert.equal(v3.customHeader, "keep-me")
  assert.equal(v3.blocks[0].props.migratedTo, 2)
  assert.equal(v3.blocks[0].props.v3, true)

  const backToV1 = migrateNote(v3, 1, migrations)
  assert.equal(backToV1.schemaVersion, 1)
  assert.deepEqual(backToV1.blocks, v1.blocks)

  // Missing step throws NoteDocumentError("migration-missing").
  assert.throws(
    () => migrateNote(v1, 4, migrations),
    err => err instanceof NoteDocumentError && err.code === "migration-missing",
  )

  // Failing migration throws NoteDocumentError("migration-failed").
  assert.throws(
    () => migrateNote(v1, 2, [{ from: 1, up() { throw new Error("boom") }, down: b => b }]),
    err => err instanceof NoteDocumentError && err.code === "migration-failed",
  )

  // openNote runs migrations when schemaVersion > file.schemaVersion.
  const openedUp = openNote(v1, { schemaVersion: 3, migrations })
  assert.deepEqual(openedUp.report.migrated, [1, 3])
  assert.equal(openedUp.report.schemaVersion, 3)
  assert.equal(openedUp.report.newerThanReader, false)
  assert.equal(noteBlocks(openedUp.doc)[0].props.v3, true)

  // Newer file opens with newerThanReader: true and preserves unknown blocks unchanged.
  const newer = {
    format: NOTE_FORMAT,
    schemaVersion: 9,
    blocks: [
      { id: "n1", type: "futureBlock", version: 9, payload: { a: 1 } },
      { id: "n2", type: "paragraph", props: { futureProp: "yes" }, content: "Safe" },
    ],
  }
  const openedNewer = openNote(newer, { schemaVersion: NOTE_SCHEMA_VERSION })
  assert.equal(openedNewer.report.newerThanReader, true)
  assert.equal(openedNewer.report.schemaVersion, 9)
  assert.equal(openedNewer.report.migrated, null)
  assert.deepEqual(openedNewer.report.unknownBlockIds, ["n1"])
  assert.deepEqual(openedNewer.report.preservedPropBlockIds, ["n2"])
  const savedNewer = noteBlocks(openedNewer.doc)
  assert.equal(savedNewer[0].type, "futureBlock")
  assert.deepEqual(savedNewer[0].payload, { a: 1 })
  assert.equal(savedNewer[1].props.futureProp, "yes")

  // Invalid NoteFile throws NoteDocumentError("invalid-note").
  assert.throws(
    () => openNote({ format: "wrong", schemaVersion: 1, blocks: [] }),
    err => err instanceof NoteDocumentError && err.code === "invalid-note",
  )
})

test("findNoteText returns exact block offsets and ProseMirror positions with case and limit options", () => {
  const { doc } = openNote([
    { id: "a", type: "paragraph", content: "Alpha beta alpha" },
    { id: "b", type: "heading", props: { level: 2 }, content: "ALPHA heading" },
    { id: "c", type: "paragraph", content: "Other", children: [{ id: "c1", type: "paragraph", content: "Nested alpha" }] },
  ])
  const insensitive = findNoteText(doc, "alpha")
  assert.equal(insensitive.length, 4)
  for (const hit of insensitive) {
    assert.equal(doc.textBetween(hit.pos, hit.pos + (hit.to - hit.from)).toLowerCase(), "alpha")
  }
  assert.equal(insensitive[0].blockId, "a")
  assert.equal(insensitive[0].from, 0)
  assert.equal(insensitive[0].to, 5)
  assert.equal(insensitive[1].from, 11)
  assert.equal(insensitive[3].blockId, "c1")

  const sensitive = findNoteText(doc, "ALPHA", { caseSensitive: true })
  assert.equal(sensitive.length, 1)
  assert.equal(sensitive[0].blockId, "b")

  const limited = findNoteText(doc, "alpha", { limit: 2 })
  assert.equal(limited.length, 2)
  assert.deepEqual(findNoteText(doc, ""), [])
})
