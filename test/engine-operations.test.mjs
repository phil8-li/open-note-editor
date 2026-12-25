import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { history, redoDepth, undo, undoDepth } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { createNoteAnchor, mapNoteAnchor, resolveNoteAnchor } from "../dist/engine/anchors.js"
import { operationsDigest, sha256 } from "../dist/engine/digest.js"
import { NOTE_FORMAT, noteBlocks, openNote } from "../dist/engine/document.js"
import { NoteDocumentError, NoteOperationError } from "../dist/engine/errors.js"
import { noteToMarkdown } from "../dist/engine/markdown.js"
import { appliedNoteOperations, applyNoteOperations, createNoteOperationLedger, noteOperationLedgerRecord } from "../dist/engine/operations.js"
import { acceptNoteProposal, createNoteProposal, extendNoteProposal, finishNoteProposal } from "../dist/engine/proposals.js"
import { createNoteSession } from "../dist/engine/session.js"
import { createVoiceBlocksTransaction } from "../dist/transactions.js"

function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function modelFromDoc(doc) {
  const walk = blocks =>
    blocks.map(b => ({
      id: b.id,
      type: b.type,
      text: Array.isArray(b.content) ? b.content.map(item => (item.type === "text" ? item.text : "")).join("") : "",
      children: walk(b.children ?? []),
    }))
  return walk(noteBlocks(doc))
}

function flattenIds(tree, out = []) {
  for (const n of tree) {
    out.push(n.id)
    if (n.children.length) flattenIds(n.children, out)
  }
  return out
}

function findInModel(tree, id) {
  for (let i = 0; i < tree.length; i++) {
    if (tree[i].id === id) return { list: tree, index: i, node: tree[i] }
    const deeper = findInModel(tree[i].children, id)
    if (deeper) return deeper
  }
  return null
}

function containsId(node, targetId) {
  if (node.id === targetId) return true
  return node.children.some(c => containsId(c, targetId))
}

function insertIntoModel(tree, place, items) {
  if ("at" in place) {
    if (place.at === "start") tree.unshift(...items)
    else tree.push(...items)
    return
  }
  if ("before" in place) {
    const loc = findInModel(tree, place.before)
    loc.list.splice(loc.index, 0, ...items)
    return
  }
  if ("after" in place) {
    const loc = findInModel(tree, place.after)
    loc.list.splice(loc.index + 1, 0, ...items)
    return
  }
  if ("inside" in place) {
    const loc = findInModel(tree, place.inside)
    loc.node.children.push(...items)
  }
}

function removeFromModel(tree, idsSet) {
  const removed = []
  const walk = list => {
    for (let i = 0; i < list.length; ) {
      if (idsSet.has(list[i].id)) {
        removed.push(list[i])
        list.splice(i, 1)
      } else {
        walk(list[i].children)
        i++
      }
    }
  }
  walk(tree)
  return removed
}

test("10,000 random operations match plain array model on ids, text and nesting, and undo restores exactly", () => {
  const rounds = Number(process.env.NOTE_TEST_ROUNDS ?? 10000)
  const rand = rng(0x2026cafe)
  let seq = 0
  const nextId = () => `m${++seq}`

  const makeFresh = () => {
    const initial = [
      { id: nextId(), type: "paragraph", content: "Alpha one" },
      { id: nextId(), type: "paragraph", content: "Beta two", children: [{ id: nextId(), type: "paragraph", content: "Child beta" }] },
      { id: nextId(), type: "heading", props: { level: 2 }, content: "Gamma three" },
      { id: nextId(), type: "bulletListItem", content: "Delta four" },
    ]
    const { doc } = openNote(initial)
    const state = EditorState.create({ schema: doc.type.schema, doc, plugins: [history(), createNoteOperationLedger()] })
    return { state, model: modelFromDoc(doc) }
  }

  let { state, model } = makeFresh()
  const words = ["sun", "moon", "star", "cloud", "rain", "wind", "leaf", "stone"]
  const pickWord = () => words[Math.floor(rand() * words.length)]

  for (let round = 0; round < rounds; round++) {
    const ids = flattenIds(model)
    if (ids.length > 30 || ids.length < 2) {
      ;({ state, model } = makeFresh())
    }
    const curIds = flattenIds(model)
    const pickId = () => curIds[Math.floor(rand() * curIds.length)]
    const action = Math.floor(rand() * 6)
    const beforeDoc = state.doc
    const beforeModel = structuredClone(model)

    if (action === 0) {
      // insert
      const id = nextId()
      const text = `${pickWord()} ${round}`
      const placeRoll = rand()
      const place = placeRoll < 0.2 ? { at: "start" }
        : placeRoll < 0.4 ? { at: "end" }
        : placeRoll < 0.6 ? { before: pickId() }
        : placeRoll < 0.8 ? { after: pickId() }
        : { inside: pickId() }
      const res = applyNoteOperations(state, [{ type: "insert", place, blocks: [{ id, type: "paragraph", content: text }] }])
      assert.equal(res.status, "applied")
      state = state.apply(res.transaction)
      insertIntoModel(model, place, [{ id, type: "paragraph", text, children: [] }])
    } else if (action === 1) {
      // replace
      const targetId = pickId()
      const text = `rep ${pickWord()} ${round}`
      const res = applyNoteOperations(state, [{ type: "replace", id: targetId, blocks: [{ type: "paragraph", content: text }] }])
      assert.equal(res.status, "applied")
      state = state.apply(res.transaction)
      const loc = findInModel(model, targetId)
      loc.list.splice(loc.index, 1, { id: targetId, type: "paragraph", text, children: [] })
    } else if (action === 2) {
      // update blockType
      const targetId = pickId()
      const loc = findInModel(model, targetId)
      const nextType = loc.node.type === "paragraph" ? "bulletListItem" : "paragraph"
      const res = applyNoteOperations(state, [{ type: "update", id: targetId, blockType: nextType }])
      assert.equal(res.status, "applied")
      state = state.apply(res.transaction)
      loc.node.type = nextType
    } else if (action === 3) {
      // replaceText
      const targetId = pickId()
      const loc = findInModel(model, targetId)
      const curText = loc.node.text
      const from = curText.length ? Math.floor(rand() * (curText.length + 1)) : 0
      const to = curText.length ? from + Math.floor(rand() * (curText.length - from + 1)) : 0
      const expect = curText.slice(from, to)
      const insertText = pickWord()
      const res = applyNoteOperations(state, [{ type: "replaceText", id: targetId, from, to, expect, text: insertText }])
      if (res.status === "applied") {
        state = state.apply(res.transaction)
        loc.node.text = curText.slice(0, from) + insertText + curText.slice(to)
      }
    } else if (action === 4) {
      // remove (keep at least one top-level block or handle full-doc replacement)
      const targetId = pickId()
      const fallbackId = nextId()
      const res = applyNoteOperations(state, [{ type: "remove", ids: [targetId] }], { newId: () => fallbackId })
      assert.equal(res.status, "applied")
      state = state.apply(res.transaction)
      removeFromModel(model, new Set([targetId]))
      if (model.length === 0) {
        model.push({ id: fallbackId, type: "paragraph", text: "", children: [] })
      }
    } else {
      // move
      const targetId = pickId()
      const loc = findInModel(model, targetId)
      const validAnchors = curIds.filter(candidate => !containsId(loc.node, candidate))
      if (!validAnchors.length) continue
      const anchor = validAnchors[Math.floor(rand() * validAnchors.length)]
      const place = rand() < 0.34 ? { before: anchor } : rand() < 0.67 ? { after: anchor } : { inside: anchor }
      const res = applyNoteOperations(state, [{ type: "move", ids: [targetId], place }])
      assert.equal(res.status, "applied")
      state = state.apply(res.transaction)
      const moved = removeFromModel(model, new Set([targetId]))
      insertIntoModel(model, place, moved)
    }

    assert.deepEqual(modelFromDoc(state.doc), model, `round ${round} model mismatch`)

    // Periodically verify 1-step Undo restores the exact previous document and re-syncs cleanly.
    if (round % 50 === 0 && !state.doc.eq(beforeDoc)) {
      let undone = state
      assert.equal(undo(undone, tr => { undone = undone.apply(tr) }), true)
      assert.ok(undone.doc.eq(beforeDoc), `round ${round} undo must restore exact doc`)
      assert.deepEqual(modelFromDoc(undone.doc), beforeModel)
    }
  }
})

test("1,000 deliveries of one operationId insert once, also after undo and after session restart", () => {
  const session = createNoteSession([{ id: "p0", type: "paragraph", content: "Start" }])
  const op = [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "Delivered once" }] }]

  let appliedCount = 0
  let duplicateCount = 0
  for (let i = 0; i < 1000; i++) {
    const res = session.apply(op, { operationId: "op-delivery-1", author: { kind: "agent", id: "bot-1" } })
    if (res.status === "applied") appliedCount++
    else if (res.status === "duplicate") duplicateCount++
  }
  assert.equal(appliedCount, 1)
  assert.equal(duplicateCount, 999)
  assert.equal(noteBlocks(session.state.doc).length, 2)
  assert.equal(noteBlocks(session.state.doc)[1].id, "op-delivery-1/0")

  // Undo the insertion: the ledger still recognizes op-delivery-1 as duplicate.
  assert.equal(session.undo(), true)
  assert.equal(noteBlocks(session.state.doc).length, 1)
  const afterUndo = session.apply(op, { operationId: "op-delivery-1" })
  assert.equal(afterUndo.status, "duplicate")
  assert.equal(noteBlocks(session.state.doc).length, 1)

  // Save to file and restart in a brand-new session: still duplicate!
  const saved = session.toFile()
  assert.ok(saved.appliedOperations?.includes("op-delivery-1"))
  const restarted = createNoteSession(saved)
  const afterRestart = restarted.apply(op, { operationId: "op-delivery-1" })
  assert.equal(afterRestart.status, "duplicate")
  assert.equal(noteBlocks(restarted.state.doc).length, 1)
})

test("an operation id that is the start of another id is not a duplicate, and voice and engine use one rule", () => {
  const { doc } = openNote([{ id: "p0", type: "paragraph", content: "Start" }])
  const insert = (state, operationId) => {
    const result = applyNoteOperations(state, [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "Take", children: [{ type: "paragraph", content: "Below" }] }] }], { operationId })
    return result.status === "applied" ? state.apply(result.transaction) : result.status
  }
  // No ledger: only the block ids can tell.
  const first = insert(EditorState.create({ doc }), "note-7/take-1")
  assert.equal(insert(first, "note-7/take-1"), "duplicate")
  const second = insert(first, "note-7")
  assert.equal(noteBlocks(second.doc).filter(block => block.id === "note-7/0").length, 1)

  // The block below its deleted parent still shows that the operation landed.
  const lifted = first.apply(applyNoteOperations(first, [{ type: "move", ids: ["note-7/take-1/n0"], place: { at: "end" } }, { type: "remove", ids: ["note-7/take-1/0"] }]).transaction)
  assert.equal(insert(lifted, "note-7/take-1"), "duplicate")
  const voice = (state, operationId) => createVoiceBlocksTransaction(state, [{ id: "", type: "paragraph", text: "Take" }], undefined, { operationId })
  assert.equal(voice(lifted, "note-7/take-1").duplicate, true)
  assert.equal(voice(first, "note-7").duplicate, undefined)
  assert.equal(insert(first.apply(voice(first, "voice-1").transaction), "voice-1"), "duplicate")
})

test("validation rejects bad operations without touching state, leaks no note text, and supports chained ops and marks", () => {
  const secretText = "PRIVATE_NOTE_TEXT_9981"
  const { doc } = openNote([
    {
      id: "p1",
      type: "paragraph",
      content: [
        { type: "text", text: "Hello ", styles: { bold: true } },
        { type: "text", text: `👨‍👩‍👧‍👦 ${secretText}`, styles: { italic: true } },
      ],
    },
  ])
  const state = EditorState.create({ schema: doc.type.schema, doc, plugins: [history()] })

  // Grapheme split inside family emoji throws grapheme-split and does not include note text.
  assert.throws(
    () => applyNoteOperations(state, [{ type: "replaceText", id: "p1", from: 7, to: 8, expect: "\uDE00", text: "x" }]),
    err => err instanceof NoteOperationError
      && err.code === "grapheme-split"
      && err.index === 0
      && err.blockId === "p1"
      && !err.message.includes(secretText),
  )

  // Mismatched expect throws text-changed and does not leak note text.
  assert.throws(
    () => applyNoteOperations(state, [{ type: "replaceText", id: "p1", from: 0, to: 5, expect: "Wrong", text: "Hi" }]),
    err => err instanceof NoteOperationError
      && err.code === "text-changed"
      && !err.message.includes(secretText),
  )

  // Unknown key rejected with invalid-operation.
  assert.throws(
    () => applyNoteOperations(state, [{ type: "remove", ids: ["p1"], rogue: true }]),
    err => err instanceof NoteOperationError && err.code === "invalid-operation" && err.index === 0,
  )

  // update to divider on non-empty paragraph would drop content -> schema-rejected.
  assert.throws(
    () => applyNoteOperations(state, [{ type: "update", id: "p1", blockType: "divider" }]),
    err => err instanceof NoteOperationError && err.code === "schema-rejected" && err.blockId === "p1",
  )

  // Chained operations: op 0 inserts block "b2", op 1 edits "b2" in the same call.
  const chained = applyNoteOperations(state, [
    { type: "insert", place: { after: "p1" }, blocks: [{ id: "b2", type: "paragraph", content: "Draft" }] },
    { type: "replaceText", id: "b2", from: 0, to: 5, expect: "Draft", text: "Final" },
  ])
  assert.equal(chained.status, "applied")
  const afterChained = state.apply(chained.transaction)
  assert.equal(noteBlocks(afterChained.doc)[1].content[0].text, "Final")

  // replaceText preserves inline marks at start of range.
  const markRes = applyNoteOperations(state, [
    { type: "replaceText", id: "p1", from: 0, to: 5, expect: "Hello", text: "Greetings" },
  ])
  assert.equal(markRes.status, "applied")
  const markedBlocks = noteBlocks(state.apply(markRes.transaction).doc)
  assert.equal(markedBlocks[0].content[0].text, "Greetings ")
  assert.equal(markedBlocks[0].content[0].styles.bold, true)

  // Original state was never mutated.
  assert.equal(state.doc.firstChild.childCount, 1)
})

test("anchors follow block edits by side (-1 vs 1), survive remote edits, and latch invalid on delete", () => {
  const { doc } = openNote([
    { id: "a", type: "paragraph", content: "First" },
    { id: "b", type: "paragraph", content: "Hello world" },
  ])
  let state = EditorState.create({ schema: doc.type.schema, doc })
  const bPos = 1 + state.doc.firstChild.child(0).nodeSize + 2 + 5 // after "Hello"
  let left = createNoteAnchor(state.doc, bPos, -1)
  let right = createNoteAnchor(state.doc, bPos, 1)
  assert.equal(left.blockId, "b")
  assert.equal(left.offset, 5)
  assert.equal(resolveNoteAnchor(state.doc, left), bPos)

  // Insert before block b: both anchors keep offset 5 and resolve to shifted doc pos.
  const insBefore = applyNoteOperations(state, [{ type: "insert", place: { at: "start" }, blocks: [{ id: "z", type: "paragraph", content: "Prefix" }] }])
  left = mapNoteAnchor(left, insBefore.transaction)
  right = mapNoteAnchor(right, insBefore.transaction)
  state = state.apply(insBefore.transaction)
  assert.equal(left.offset, 5)
  assert.equal(right.offset, 5)
  assert.equal(state.doc.textBetween(resolveNoteAnchor(state.doc, left), resolveNoteAnchor(state.doc, left) + 6), " world")

  // Insert at offset 5 inside block b: side -1 stays at 5, side 1 shifts to 8.
  const insAt = applyNoteOperations(state, [{ type: "replaceText", id: "b", from: 5, to: 5, expect: "", text: "!!!" }])
  left = mapNoteAnchor(left, insAt.transaction)
  right = mapNoteAnchor(right, insAt.transaction)
  state = state.apply(insAt.transaction)
  assert.equal(left.offset, 5)
  assert.equal(right.offset, 8)

  // Delete block b: both latch valid: false and never revive even if "b" is re-inserted.
  const del = applyNoteOperations(state, [{ type: "remove", ids: ["b"] }])
  left = mapNoteAnchor(left, del.transaction)
  state = state.apply(del.transaction)
  assert.equal(left.valid, false)
  assert.equal(resolveNoteAnchor(state.doc, left), null)

  const revive = applyNoteOperations(state, [{ type: "insert", place: { at: "end" }, blocks: [{ id: "b", type: "paragraph", content: "Reborn" }] }])
  left = mapNoteAnchor(left, revive.transaction)
  assert.equal(left.valid, false)
})

test("noteToMarkdown renders rich blocks without DOM, escapes Markdown, extends code fences, and marks unknown blocks", () => {
  const md = noteToMarkdown([
    { type: "heading", props: { level: 2 }, content: "Title *escaped*" },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Hello ", styles: { bold: true } },
        { type: "text", text: "code`tick", styles: { code: true } },
        { type: "text", text: " line1\nline2", styles: {} },
        { type: "link", href: "https://example.com/a(1)", content: "site" },
      ],
    },
    {
      type: "bulletListItem",
      content: "Parent",
      children: [{ type: "checkListItem", props: { checked: true }, content: "Done" }],
    },
    { type: "numberedListItem", props: { start: 3 }, content: "Third" },
    { type: "numberedListItem", content: "Fourth" },
    { type: "quote", content: "Quoted line" },
    { type: "codeBlock", props: { language: "md" }, content: "```js\nconst a = 1\n```" },
    { type: "divider" },
    {
      type: "table",
      content: {
        type: "tableContent",
        rows: [
          { cells: ["A | B", "C"] },
          { cells: ["1", "2"] },
        ],
      },
    },
    { type: "image", props: { url: "https://example.com/a.png", caption: "Pic" } },
    { type: "chart", series: [1, 2] },
  ])

  assert.ok(md.includes("## Title \\*escaped\\*"))
  assert.ok(md.includes("**Hello** "))
  assert.ok(md.includes("``code`tick``"))
  assert.ok(md.includes("line1  \nline2"))
  assert.ok(md.includes("[site](https://example.com/a%281%29)"))
  assert.ok(md.includes("- Parent\n  - [x] Done"))
  assert.ok(md.includes("3. Third\n4. Fourth"))
  assert.ok(md.includes("> Quoted line"))
  assert.ok(md.includes("````md\n```js\nconst a = 1\n```\n````"))
  assert.ok(md.includes("---"))
  assert.ok(md.includes("| A \\| B | C |"))
  assert.ok(md.includes("![Pic](https://example.com/a.png)"))
  assert.ok(md.includes("<!-- unsupported block: chart -->"))

  // CommonMark structure and escaping regressions.
  assert.equal(noteToMarkdown([{ type: "paragraph", content: "# 3 is my seat" }]), "\\# 3 is my seat")
  assert.equal(noteToMarkdown([{ type: "paragraph", content: "1. is what I wrote" }]), "1\\. is what I wrote")
  assert.equal(noteToMarkdown([{ type: "paragraph", content: "- not a list" }]), "\\- not a list")
  assert.equal(noteToMarkdown([{ type: "paragraph", content: "+ not a list" }]), "\\+ not a list")
  assert.equal(noteToMarkdown([{ type: "paragraph", content: "---" }]), "\\---")
  assert.equal(noteToMarkdown([{ type: "paragraph", content: "Total\n===" }]), "Total  \n\\===")
  assert.equal(noteToMarkdown([{ type: "paragraph", content: "    indented" }]), "&#32;   indented")
  assert.equal(noteToMarkdown([{ type: "paragraph", content: "write &lt; here" }]), "write \\&lt; here")
  assert.equal(
    noteToMarkdown([{ type: "paragraph", content: [{ type: "text", text: "Note:", styles: { bold: true } }, { type: "text", text: "text", styles: {} }] }]),
    "<strong>Note:</strong>text",
  )
  assert.equal(noteToMarkdown([{ type: "heading", props: { level: 1 }, content: "One\nTwo" }]), "# One<br>Two")
  assert.equal(
    noteToMarkdown([
      { type: "numberedListItem", content: "One", children: [{ type: "bulletListItem", content: "Inside" }] },
      { type: "numberedListItem", content: "Two" },
    ]),
    "1. One\n   - Inside\n2. Two",
  )
  assert.equal(
    noteToMarkdown([{ type: "paragraph", content: "Parent", children: [{ type: "paragraph", content: "Child" }] }]),
    "Parent\n\nChild",
  )
  assert.equal(
    noteToMarkdown([{ type: "bulletListItem", content: "Item", children: [{ type: "paragraph", content: "Child" }] }]),
    "- Item\n\n  Child",
  )
  assert.equal(
    noteToMarkdown([{ type: "quote", content: "Quoted", children: [{ type: "paragraph", content: "Mine" }] }]),
    "> Quoted\n\nMine",
  )
  assert.equal(
    noteToMarkdown([{ type: "paragraph", content: [{ type: "link", href: "https://e.com/a<b\\", content: [{ type: "text", text: "x", styles: {} }] }] }]),
    "[x](https://e.com/a%3Cb%5C)",
  )
})

test("operations enforce contract IDs, full JSON limits, known-prop validation, children:null inserts, anchor edit+move, hostile types, and session isolation", () => {
  // 1. Contract IDs (PLAN 6.1): top-level block n gets operationId/n regardless of children or explicit IDs.
  const base = EditorState.create({ doc: openNote([{ id: "a", type: "paragraph", content: "x" }]).doc })
  assert.deepEqual(
    applyNoteOperations(base, [{
      type: "insert",
      place: { at: "end" },
      blocks: [
        { type: "paragraph", content: "0", children: [{ type: "paragraph", content: "child" }] },
        { type: "paragraph", content: "1" },
      ],
    }], { operationId: "op" }).blockIds,
    ["op/0", "op/1"],
  )
  assert.deepEqual(
    applyNoteOperations(base, [{
      type: "insert",
      place: { at: "end" },
      blocks: [{ id: "mine", type: "paragraph", content: "0" }, { type: "paragraph", content: "1" }],
    }], { operationId: "op" }).blockIds,
    ["mine", "op/1"],
  )

  // 2. update rejects invalid known prop types without corrupting saved output.
  const hState = EditorState.create({ doc: openNote([{ id: "h", type: "heading", props: { level: 2 }, content: "Title" }]).doc })
  assert.throws(
    () => applyNoteOperations(hState, [{ type: "update", id: "h", props: { level: "3" } }]),
    err => err instanceof NoteOperationError && err.code === "schema-rejected" && err.blockId === "h",
  )

  // 3. Full JSON character limit counts unknown block data, props, unknown inline items, link hrefs, and update props.
  const big = "x".repeat(1_200_000)
  for (const ops of [
    [{ type: "insert", place: { at: "end" }, blocks: [{ type: "chart", data: big }] }],
    [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", props: { note: big }, content: "x" }] }],
    [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: [{ type: "mention", props: { x: big } }] }] }],
    [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: [{ type: "link", href: big, content: "x" }] }] }],
    [{ type: "update", id: "a", props: { note: big } }],
  ]) {
    assert.throws(
      () => applyNoteOperations(base, ops),
      err => err instanceof NoteOperationError && err.code === "too-large",
    )
  }

  // 4. Prototype property names as operation types throw NoteOperationError (never TypeError), and operationId leaves room for suffixes.
  for (const badType of ["constructor", "toString", "__proto__"]) {
    assert.throws(
      () => applyNoteOperations(base, [{ type: badType }]),
      err => err instanceof NoteOperationError && err.code === "invalid-operation",
    )
  }
  assert.throws(
    () => applyNoteOperations(base, [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "x" }] }], { operationId: "o".repeat(200) }),
    err => err instanceof NoteOperationError && err.code === "invalid-operation",
  )
  const maxOpId = "o".repeat(180)
  const maxIns = applyNoteOperations(base, [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "x" }] }], { operationId: maxOpId })
  const afterMax = base.apply(maxIns.transaction)
  assert.equal(applyNoteOperations(afterMax, [{ type: "remove", ids: maxIns.blockIds }]).status, "applied")

  // 5. Inserting inside a block saved with children: null keeps the inserted text in noteBlocks().
  for (const block of [{ id: "u", type: "chart", children: null }, { id: "u", type: "paragraph", content: "body", children: null }]) {
    const s = EditorState.create({ doc: openNote([block]).doc })
    const ins = applyNoteOperations(s, [{ type: "insert", place: { inside: "u" }, blocks: [{ id: "n", type: "paragraph", content: "typed text" }] }])
    const saved = noteBlocks(s.apply(ins.transaction).doc)
    assert.ok(JSON.stringify(saved).includes("typed text"))
  }

  // 6. Anchor follows exact letter across edit+move and move+edit in one transaction.
  const findMark = doc => {
    let at = -1
    doc.descendants((n, pos) => { if (n.isText && n.text.includes("§")) at = pos + n.text.indexOf("§") })
    return at
  }
  for (const ops of [
    [{ type: "replaceText", id: "b", from: 0, to: 2, expect: "ab", text: "longer" }, { type: "move", ids: ["b"], place: { at: "end" } }],
    [{ type: "move", ids: ["b"], place: { after: "c" } }, { type: "replaceText", id: "b", from: 0, to: 2, expect: "ab", text: "" }],
  ]) {
    const s = EditorState.create({
      doc: openNote([
        { id: "a", type: "paragraph", content: "first" },
        { id: "b", type: "paragraph", content: "abcdef§gh" },
        { id: "c", type: "paragraph", content: "third" },
      ]).doc,
    })
    const anchor = createNoteAnchor(s.doc, findMark(s.doc), 1)
    const { transaction } = applyNoteOperations(s, ops)
    assert.equal(resolveNoteAnchor(transaction.doc, mapNoteAnchor(anchor, transaction)), findMark(transaction.doc))
  }

  // 7. Session toFile() returns an owned copy, and throwing listeners do not fail apply or skip later listeners.
  const listenerErrors = []
  const order = []
  const sess = createNoteSession(
    [{ id: "a", type: "paragraph", content: "Real text" }, { id: "u", type: "chart", data: [1] }],
    { onListenerError: err => listenerErrors.push(err) },
  )
  const file1 = sess.toFile()
  file1.blocks[0].content[0].text = "REDACTED"
  file1.blocks[1].data.push(2)
  const file2 = sess.toFile()
  assert.equal(file2.blocks[0].content[0].text, "Real text")
  assert.deepEqual(file2.blocks[1].data, [1])

  sess.subscribe(() => { order.push("first"); throw new Error("host bug") })
  sess.subscribe(() => order.push("second"))
  const applied = sess.apply([{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "y" }] }])
  assert.equal(applied.status, "applied")
  assert.deepEqual(order, ["first", "second"])
  assert.equal(listenerErrors.length, 1)
})

test("createNoteSession preserves file version, unknown top-level keys, subscriptions, undo/redo, and markdown", () => {
  const inputFile = {
    format: NOTE_FORMAT,
    schemaVersion: 2,
    workspaceId: "ws-42",
    blocks: [{ id: "p1", type: "paragraph", content: "One" }],
  }
  const session = createNoteSession(inputFile)
  let notifications = 0
  const unsub = session.subscribe(() => { notifications++ })

  session.apply([{ type: "replaceText", id: "p1", from: 0, to: 3, expect: "One", text: "Two" }])
  assert.equal(notifications, 1)
  assert.equal(session.toMarkdown(), "Two")

  assert.equal(session.undo(), true)
  assert.equal(session.toMarkdown(), "One")
  assert.equal(session.redo(), true)
  assert.equal(session.toMarkdown(), "Two")

  const file = session.toFile()
  assert.equal(file.format, NOTE_FORMAT)
  assert.equal(file.schemaVersion, 2)
  assert.equal(file.workspaceId, "ws-42")
  assert.equal(file.blocks[0].content[0].text, "Two")

  unsub()
  session.undo()
  assert.equal(notifications, 3)
})

const ledgerBlocks = ["a", "b", "c"].map(id => ({ id, type: "paragraph", content: "start" }))
const paragraph = content => ({ type: "paragraph", content })
const insertBlocks = (...blocks) => ({ type: "insert", place: { after: "a" }, blocks })
const insertWord = word => insertBlocks(paragraph(word))
const prefix = id => ({ type: "replaceText", id, from: 0, to: 0, expect: "", text: "+" })
const roundTrip = value => JSON.parse(JSON.stringify(value))
const retry = { operationId: "one" }

function wordProposal(doc, word, ...more) {
  const proposal = createNoteProposal({ id: "colors", author: { kind: "agent", id: "painter" } })
  return finishNoteProposal(extendNoteProposal(proposal, doc, [insertWord(word), ...more]))
}

function changedOperations() {
  const [a, b] = [paragraph("red"), paragraph("blue")]
  const table = (...words) => insertBlocks({ type: "table", content: { type: "tableContent", rows: words.map(word => ({ cells: [word] })) } })
  const move = (...ids) => ({ type: "move", ids, place: { at: "end" } })
  const remove = (...ids) => ({ type: "remove", ids })
  return [
    [insertWord("red"), insertWord("blue")],
    [prefix("a"), prefix("b")],
    [insertBlocks(a, b), insertBlocks(b, a)],
    [move("a", "b"), move("b", "a")],
    [remove("a", "b"), remove("b", "a")],
    [table("red", "blue"), table("blue", "red")],
    [insertBlocks({ ...a, createdAt: 1 }), insertBlocks({ ...a, createdAt: 2 })],
    [insertBlocks({ ...a, id: "first" }), insertBlocks({ ...a, id: "second" })],
  ]
}

function retryOptions(random) {
  const n = Math.floor(random() * 1_000_000)
  return { ...retry, author: { kind: "agent", id: `writer-${n}`, name: `Writer ${n}` }, newId: () => `block-${n}`, timestamp: n }
}

test("without strict, the operation id alone decides (kept for existing apps)", () => {
  // Existing contract: identical retries, different key order and execution details, even after undo.
  const random = rng(0x1d2026), red = insertWord("red"), blue = insertWord("blue")
  const session = createNoteSession(ledgerBlocks)
  assert.equal(session.apply([], retry).status, "unchanged")
  assert.equal(session.apply([{ ...prefix("a"), text: "" }], retry).status, "unchanged")
  assert.equal(session.apply([red], retryOptions(random)).status, "applied")
  assert.equal(session.apply([red], retry).status, "duplicate")
  assert.equal(session.apply([{ blocks: [{ content: "red", type: "paragraph" }], place: red.place, type: red.type }], retryOptions(random)).status, "duplicate")
  const saved = roundTrip(session.toFile())
  assert.equal(session.undo(), true)
  assert.equal(session.apply([red], retry).status, "duplicate")
  assert.doesNotMatch(session.toMarkdown(), /red/)

  // Reproduced defect: another edit is silently lost, including changes of array order and saved metadata.
  for (const [first, changed] of changedOperations()) {
    const note = createNoteSession(ledgerBlocks)
    assert.equal(note.apply([first], retry).status, "applied")
    const before = note.state
    assert.equal(note.apply([changed], retry).status, "duplicate")
    assert.ok(note.state === before, "legacy duplicate must not mutate state")
    assert.equal(createNoteSession(roundTrip(note.toFile())).apply([changed], retry).status, "duplicate")
  }
  // Reproduced defect: a hunk can even be marked accepted without the edit ever appearing.
  const note = createNoteSession(ledgerBlocks), base = note.state.doc
  note.dispatch(acceptNoteProposal(note.state, wordProposal(base, "red")).transaction)
  const result = acceptNoteProposal(note.state, wordProposal(base, "blue"))
  assert.equal(result.proposal.hunks[0].status, "accepted")
  assert.deepEqual(result.conflicts, [])
  assert.ok(result.transaction === null, "expected no transaction")
  assert.doesNotMatch(note.toMarkdown(), /blue/)

  // Capability gap: no payload evidence in an id-only file; a copied note has no separate delivery scope.
  const legacy = createNoteSession({ format: NOTE_FORMAT, schemaVersion: 1, appliedOperations: ["one"], blocks: ledgerBlocks })
  for (const op of [red, blue]) assert.equal(legacy.apply([op], retry).status, "duplicate")
  assert.equal(createNoteSession(saved).apply([red], retry).status, "duplicate")
  // Existing contract: delivery to a different, unrelated note cannot be distinguished from a new commit.
  assert.equal(createNoteSession(ledgerBlocks).apply([red], retry).status, "applied")

  // Capability gap: at eviction, a surviving block suffices for duplicate, but a text edit is made twice.
  for (const op of [red, prefix("a")]) {
    let state = EditorState.create({ doc: base, plugins: [createNoteOperationLedger({ limit: 2 })] })
    const apply = (operationId, operation) => {
      const res = applyNoteOperations(state, [operation], { operationId })
      if (res.transaction) state = state.apply(res.transaction)
      return res.status
    }
    assert.equal(apply("one", op), "applied")
    assert.equal(apply("two", prefix("b")), "applied")
    assert.equal(apply("one", op), "duplicate")
    assert.equal(apply("three", prefix("c")), "applied")
    assert.equal(apply("one", op), op === red ? "duplicate" : "applied")
    if (op !== red) assert.equal(noteBlocks(state.doc)[0].content[0].text, "++start")
  }
})

const strict = { documentId: "note-a" }
const other = { documentId: "note-b" }
const ledgerFile = { format: NOTE_FORMAT, schemaVersion: 3, blocks: ledgerBlocks }
const hash = text => createHash("sha256").update(text).digest("hex")

// Check the same refusal before and after a JSON save, including the state that is not serialized.
function checkRefusal(session, action, expected, scope = strict) {
  for (const note of [session, createNoteSession(roundTrip(session.toFile()), scope ? { strict: scope } : undefined)]) {
    const before = note.state, selection = before.selection, doc = before.doc, file = note.toFile()
    const depths = [undoDepth(before), redoDepth(before)]
    let events = 0
    const stop = note.subscribe(() => events++)
    const result = action(note)
    stop()
    if (Array.isArray(expected)) {
      assert.deepEqual(result, expected)
    } else {
      assert.equal(result?.status, expected.status)
      assert.equal(result?.reason, expected.reason)
      assert.ok(!("transaction" in result), "refusal must not include a transaction")
      assert.deepEqual(result, expected)
    }
    assert.equal(events, 0)
    assert.ok(note.state === before, "state must not change on refusal")
    assert.ok(note.state.doc === doc, "doc must not change on refusal")
    assert.ok(note.state.selection === selection, "selection must not change on refusal")
    assert.deepEqual([undoDepth(note.state), redoDepth(note.state)], depths)
    assert.deepEqual(note.toFile(), file)
    assert.equal(file.schemaVersion, session.toFile().schemaVersion)
  }
}

const unknown = (reason, operationId = "one") => ({ status: "unknown", operationId, reason })
const mismatch = (first, next, operationId = "one") => ({ status: "conflict", reason: "payload-mismatch", operationId,
  expectedDigest: operationsDigest(first), actualDigest: operationsDigest(next) })

test("strict: SHA-256 agrees with the platform; canonical JSON keeps special keys, dates and array order", () => {
  for (const text of ["", "abc", "水泵状态", "🧑🏽‍🔧", "😀中文".repeat(2048), ...[55, 56, 63, 64, 65, 119, 120, 128].map(n => "a".repeat(n))]) {
    assert.equal(Array.from(sha256(text), n => n.toString(16).padStart(8, "0")).join(""), hash(text))
  }
  const when = new Date("2030-01-02T03:04:05.000Z")
  const props = { when, unused: undefined, "a,b": "c", a: "b,c", ["__proto__"]: { z: 1, a: 2 }, list: [2, undefined, 1] }
  const op = { type: "update", id: "a", props }
  const json = '[{"id":"a","props":{"__proto__":{"a":2,"z":1},"a":"b,c","a,b":"c","list":[2,null,1],"when":"2030-01-02T03:04:05.000Z"},"type":"update"}]'
  const expected = hash(json).slice(0, 32)
  assert.equal(operationsDigest([op]), expected)
  assert.equal(operationsDigest(JSON.parse(json)), expected)
  for (const changed of [{ when: new Date(0) }, { ["__proto__"]: undefined }, { list: [1, undefined, 2] }]) {
    assert.notEqual(operationsDigest([{ ...op, props: { ...props, ...changed } }]), expected)
  }
})

test("strict: only the same payload is a duplicate, before and after undo, including array order and saved metadata", () => {
  const random = rng(0x1d2026)
  for (const [first, changed] of [...changedOperations().map(pair => pair.map(op => [op])),
    [[prefix("a"), prefix("b")], [prefix("b"), prefix("a")]]]) {
    const note = createNoteSession(ledgerFile, { strict })
    assert.equal(note.apply(first, retryOptions(random)).status, "applied")
    assert.equal(note.apply(roundTrip(first), retryOptions(random)).status, "duplicate")
    checkRefusal(note, s => s.apply(changed, retry), mismatch(first, changed))
    assert.equal(note.undo(), true)
    assert.equal(note.apply(first, retry).status, "duplicate")
    assert.equal(redoDepth(note.state), 1)
    checkRefusal(note, s => s.apply(changed, retry), mismatch(first, changed))
    assert.equal(note.redo(), true)
  }
  const note = createNoteSession(ledgerFile, { strict }), red = [insertWord("red")]
  assert.equal(note.apply([], retry).status, "unchanged")
  assert.equal(note.apply([{ ...prefix("a"), text: "" }], retry).status, "unchanged")
  assert.equal(note.toFile().operationLedger, undefined)
  assert.equal(note.apply(red, retry).status, "applied")
  const reordered = [{ blocks: [{ content: "red", type: "paragraph", unused: undefined }], place: { after: "a" }, type: "insert" }]
  assert.equal(note.apply(reordered, { ...retryOptions(random), strict: undefined }).status, "duplicate")
  checkRefusal(note, s => s.apply([], retry), mismatch(red, []))
  assert.equal(note.apply([prefix("b")]).status, "applied") // ordinary local edit, no id
  assert.deepEqual(note.toFile().appliedOperations, ["one"])
})

test("strict: explicit delivery scope and the original scope of a copied file are both checked", () => {
  const scope = { ...strict }, note = createNoteSession(ledgerFile, { strict: scope })
  scope.documentId = other.documentId
  const ops = [insertWord("red")]
  assert.equal(note.apply(ops, retry).status, "applied")
  assert.equal(createNoteSession(ledgerFile, { strict: other }).apply(ops, retry).status, "applied")
  const conflict = { status: "conflict", reason: "document-mismatch", expectedDocumentId: strict.documentId, actualDocumentId: other.documentId }
  checkRefusal(note, s => s.apply(ops, { operationId: "new", strict: other }), { ...conflict, operationId: "new" })
  const copy = createNoteSession(roundTrip(note.toFile()), { strict: other })
  checkRefusal(copy, s => s.apply(ops, retry), { ...conflict, ...retry }, other)
  assert.equal(copy.apply(ops, { operationId: "two" }).status, "applied")
  assert.deepEqual(copy.toFile().operationLedger.entries, [["one", operationsDigest(ops), strict.documentId], ["two", operationsDigest(ops)]])
  const restored = createNoteSession(roundTrip(copy.toFile()), { strict })
  assert.equal(restored.apply(ops, retry).status, "duplicate")
  assert.equal(restored.apply(ops, { operationId: "two" }).reason, "document-mismatch")
})

test("strict: missing evidence never upgrades an old id to a duplicate or reapplies a surviving insert", () => {
  const ops = [insertWord("red")], changed = [insertWord("blue")]
  const legacy = createNoteSession(ledgerFile)
  assert.equal(legacy.apply(ops, retry).status, "applied")
  assert.equal(legacy.apply(changed, retry).status, "duplicate")
  assert.equal(noteOperationLedgerRecord(legacy.state), null)
  const oldFile = roundTrip(legacy.toFile())
  const migrated = createNoteSession(oldFile, { strict })
  for (const body of [ops, changed]) {
    checkRefusal(migrated, s => s.apply(body, retry), unknown("legacy-id-only"))
    checkRefusal(legacy, s => applyNoteOperations(s.state, body, { strict, ...retry }), unknown("no-ledger"), null)
  }
  const noLedger = applyNoteOperations(EditorState.create({ doc: legacy.state.doc }), ops, { strict, ...retry })
  assert.equal(noLedger.status, "unknown")
  assert.equal(noLedger.reason, "no-ledger")
  assert.ok(!("transaction" in noLedger))
  assert.deepEqual(noLedger, unknown("no-ledger"))
  const blocksOnly = createNoteSession(oldFile.blocks, { strict })
  checkRefusal(blocksOnly, s => s.apply(changed, retry), unknown("no-evidence"))

  const second = { operationId: "second" }
  assert.equal(migrated.apply(changed, second).status, "applied")
  const saved = migrated.toFile(), oldWriter = createNoteSession(roundTrip(saved))
  assert.deepEqual(oldWriter.toFile().operationLedger, saved.operationLedger)
  assert.equal(oldWriter.apply(ops, { operationId: "third" }).status, "applied")
  const reopened = createNoteSession(roundTrip(oldWriter.toFile()), { strict })
  assert.equal(reopened.apply(changed, second).status, "duplicate")
  checkRefusal(reopened, s => s.apply(ops, { operationId: "third" }), unknown("legacy-id-only", "third"))
  reopened.dispatch(createVoiceBlocksTransaction(reopened.state, [{ id: "", type: "paragraph", text: "sample" }], undefined, { operationId: "voice" }).transaction)
  checkRefusal(reopened, s => s.apply(ops, { operationId: "voice" }), unknown("legacy-id-only", "voice"))
})

test("strict: limited ledger keeps a fixed eviction filter, not operation bodies or a reference to an earlier state", () => {
  const ops = [insertWord("synthetic-test-body")], opts = { strict, limit: 2 }
  let state = EditorState.create({ doc: openNote(ledgerBlocks).doc, plugins: [createNoteOperationLedger(opts)] })
  const send = (operationId, body) => {
    const result = applyNoteOperations(state, body, { strict, operationId })
    assert.equal(result.status, "applied")
    state = state.apply(result.transaction)
  }
  send("one", ops)
  send("__proto__", [prefix("a")])
  const full = state, record = noteOperationLedgerRecord(full)
  assert.equal(record.evicted, undefined)
  assert.deepEqual(record.entries, [["one", operationsDigest(ops)], ["__proto__", operationsDigest([prefix("a")])]])
  assert.doesNotMatch(JSON.stringify(record), /synthetic-test-body/)
  send("three", [prefix("b")])
  const firstEviction = state, firstFilter = noteOperationLedgerRecord(state).evicted
  for (let i = 0; i < 100; i++) send(`more-${i}`, [prefix("a")])
  assert.deepEqual(noteOperationLedgerRecord(full), record)
  assert.equal(noteOperationLedgerRecord(firstEviction).evicted, firstFilter)
  const saved = noteOperationLedgerRecord(state), applied = appliedNoteOperations(state)
  assert.deepEqual(applied, ["more-98", "more-99"])
  assert.equal(saved.entries.length, 2)
  assert.equal(atob(saved.evicted).length, 32_768)
  const note = createNoteSession({ ...ledgerFile, blocks: noteBlocks(state.doc), appliedOperations: applied, operationLedger: saved }, { strict })
  saved.entries[0][1] = "changed"
  note.toFile().operationLedger.entries.pop()
  assert.deepEqual(note.toFile().operationLedger, noteOperationLedgerRecord(state))
  for (const id of ["one", "__proto__", "three"]) {
    checkRefusal(note, s => s.apply(ops, { operationId: id }), unknown("ledger-evicted", id))
  }
  for (let i = 0; i < 98; i++) assert.equal(note.apply([prefix("a")], { operationId: `more-${i}` }).reason, "ledger-evicted")
  assert.equal(note.apply(ops, { operationId: "fresh" }).status, "applied")
})

test("strict: malformed records and options fail closed without logging content or silently downgrading", () => {
  const word = "synthetic-body", note = createNoteSession(ledgerFile, { strict })
  const ops = [insertWord(word)], invalid = err => err instanceof NoteOperationError && err.code === "invalid-operation" && !err.message.includes(word)
  assert.equal(note.apply(ops, retry).status, "applied")
  const record = note.toFile().operationLedger
  for (const bad of [null, { version: 2 }, { entries: [["one", word]] }, { entries: [["one", ["a".repeat(32)]]] },
    { entries: [["one"], ["one"]] }, { entries: [["one", null]] }, { entries: [["one", "a".repeat(32), ""]] },
    { entries: [["x".repeat(513), "a".repeat(32)]] }, { entries: new Array(100_001).fill(["one"]) },
    { evicted: "short" }, { evicted: "!".repeat(43692) }, { documentId: "" }, { extra: word }]) {
    const file = { ...ledgerFile, operationLedger: bad && { ...record, ...bad } }
    assert.throws(() => createNoteSession(file, { strict }), err => err instanceof NoteDocumentError && err.code === "invalid-note" && !err.message.includes(word))
    assert.deepEqual(createNoteSession(file).toFile().operationLedger, file.operationLedger)
  }
  const inheritedRecord = Object.create(record)
  assert.throws(() => createNoteSession({ ...ledgerFile, operationLedger: inheritedRecord }, { strict }), err => err instanceof NoteDocumentError && err.code === "invalid-note")
  assert.equal(createNoteSession({ ...ledgerFile, operationLedger: inheritedRecord }).toFile().format, NOTE_FORMAT)
  const hiddenPropRecord = { ...record }
  Object.defineProperty(hiddenPropRecord, "extra", { value: word, enumerable: false })
  assert.throws(() => createNoteSession({ ...ledgerFile, operationLedger: hiddenPropRecord }, { strict }), err => err instanceof NoteDocumentError && err.code === "invalid-note" && !err.message.includes(word))
  assert.throws(() => createNoteSession({ ...ledgerFile, appliedOperations: ["x".repeat(513)] }, { strict }), err => err instanceof NoteDocumentError && err.code === "invalid-note")

  // Hostile getters, Symbol keys, extra array properties, and sparse arrays in operationLedger / appliedOperations fail without running getters.
  let recordGetterRan = false
  const getterRecord = { version: 1, documentId: strict.documentId, get entries() { recordGetterRan = true; return [] } }
  const getterTuple = []
  Object.defineProperty(getterTuple, "0", { enumerable: true, get() { recordGetterRan = true; return "one" } })
  const getterEntries = []
  Object.defineProperty(getterEntries, "0", { enumerable: true, get() { recordGetterRan = true; return ["one"] } })
  const symRecord = { ...record, [Symbol("x")]: 1 }
  const extraEntries = Object.assign([...record.entries], { evil: 1 })
  const extraTuple = Object.assign(["one"], { evil: 1 })
  const symTuple = Object.assign(["one"], { [Symbol("x")]: 1 })
  const sparseArr = new Array(2)
  for (const hostileLedger of [
    getterRecord,
    symRecord,
    { ...record, entries: getterEntries },
    { ...record, entries: [getterTuple] },
    { ...record, entries: extraEntries },
    { ...record, entries: [extraTuple] },
    { ...record, entries: [symTuple] },
    { ...record, entries: sparseArr },
  ]) {
    assert.throws(
      () => createNoteSession({ ...ledgerFile, operationLedger: hostileLedger }, { strict }),
      err => err instanceof NoteDocumentError && err.code === "invalid-note",
    )
  }
  const getterApplied = []
  Object.defineProperty(getterApplied, "0", { enumerable: true, get() { recordGetterRan = true; return "one" } })
  for (const hostileApplied of [getterApplied, Object.assign(["one"], { evil: 1 }), Object.assign(["one"], { [Symbol("x")]: 1 }), sparseArr]) {
    assert.throws(
      () => createNoteSession({ ...ledgerFile, appliedOperations: hostileApplied }, { strict }),
      err => err instanceof NoteDocumentError && err.code === "invalid-note",
    )
  }
  assert.equal(recordGetterRan, false, "hostile ledger/applied getter must never execute")

  // Max-length proposal.id (160) + "/" + custom hunk.id (200) = 361-char opId and 512-char legacy appliedOperations id round-trip cleanly.
  const longPropId = "p".repeat(160)
  const longHunkId = "h".repeat(200)
  const longNote = createNoteSession(ledgerFile, { strict })
  const baseLongProp = finishNoteProposal(extendNoteProposal(
    createNoteProposal({ id: longPropId, author: { kind: "agent", id: "writer" } }),
    longNote.state.doc,
    [prefix("a")],
  ))
  const longProp = { ...baseLongProp, hunks: [{ ...baseLongProp.hunks[0], id: longHunkId }] }
  const longAcc = acceptNoteProposal(longNote.state, longProp)
  assert.deepEqual(longAcc.accepted, [longHunkId])
  assert.ok(longAcc.transaction !== null)
  longNote.dispatch(longAcc.transaction)
  const longSaved = roundTrip(longNote.toFile())
  assert.equal(longSaved.appliedOperations[0].length, 361)
  const longReopened = createNoteSession(longSaved, { strict })
  const longRepeat = acceptNoteProposal(longReopened.state, roundTrip(longProp))
  assert.ok(longRepeat.transaction === null)
  assert.deepEqual(longRepeat.refused, [])
  const longSwapped = roundTrip(longProp)
  longSwapped.hunks[0].operation.text = "-"
  const longMismatch = acceptNoteProposal(longReopened.state, longSwapped)
  assert.ok(longMismatch.transaction === null)
  assert.equal(longMismatch.refused[0]?.reason, "payload-mismatch")
  const legacy512 = createNoteSession({ ...ledgerFile, appliedOperations: ["v".repeat(512)] }, { strict })
  assert.equal(legacy512.apply([prefix("a")], { operationId: "v".repeat(180) }).status, "applied")

  let scopeGetterRan = false
  const getterScope = {}
  Object.defineProperty(getterScope, "documentId", { get: () => { scopeGetterRan = true; return strict.documentId }, enumerable: true })
  const hiddenScope = {}
  Object.defineProperty(hiddenScope, "documentId", { value: strict.documentId, enumerable: false })
  const symScope = { documentId: strict.documentId, [Symbol("x")]: 1 }
  for (const scope of [{}, null, { documentId: "" }, { documentId: "x".repeat(201) },
    { documentId: strict.documentId, extra: 1 }, Object.create(strict), getterScope, hiddenScope, symScope]) {
    assert.throws(() => createNoteSession(ledgerFile, { strict: scope }), invalid)
    assert.throws(() => applyNoteOperations(note.state, ops, { strict: scope, ...retry }), invalid)
  }
  assert.equal(scopeGetterRan, false, "hostile strict scope getter must never execute")
  assert.throws(() => createNoteOperationLedger({ record }), invalid)
  assert.throws(() => applyNoteOperations(note.state, ops, { strict }), invalid)
  assert.throws(() => note.apply([insertBlocks({ ...paragraph(word), extra: 1n })], retry), invalid)
  assert.throws(() => note.apply([{ ...ops[0], bad: word }], retry), invalid)
  assert.equal(applyNoteOperations(note.state, ops, retry).status, "duplicate")
  assert.throws(() => applyNoteOperations(note.state, [insertWord("different")], retry), invalid)
  assert.doesNotMatch(JSON.stringify(note.apply([insertWord("different")], retry)), /synthetic-body|different/)

  // Negative controls: prove checkRefusal catches mutated state, extra notifications, wrong reason, and fast-fails on applied.
  const expected = mismatch(ops, [insertWord("different")])
  assert.throws(() => checkRefusal(note, s => { s.apply([prefix("b")]); return expected }, expected), assert.AssertionError)
  assert.throws(() => checkRefusal(note, s => { s.dispatch(s.state.tr); return expected }, expected), assert.AssertionError)
  assert.throws(() => checkRefusal(note, () => unknown("no-ledger"), expected), assert.AssertionError)
  assert.throws(() => checkRefusal(note, s => s.apply([prefix("c")], { operationId: "fresh-control" }), expected), assert.AssertionError)
})

test("strict: hostile operation shapes cannot spoof a digest or diverge from execution", () => {
  const note = createNoteSession(ledgerFile, { strict })
  const invalid = err => err instanceof NoteOperationError && err.code === "invalid-operation"

  class EvilReplace {
    constructor(text) { this.type = "replaceText"; this.id = "a"; this.from = 0; this.to = 0; this.expect = ""; this.text = text }
  }
  const inheritedOp = Object.assign(Object.create({ text: "blue" }), { type: "replaceText", id: "a", from: 0, to: 0, expect: "" })
  const hiddenTextOp = { type: "replaceText", id: "a", from: 0, to: 0, expect: "" }
  Object.defineProperty(hiddenTextOp, "text", { value: "blue", enumerable: false })
  const hiddenBlock = { type: "paragraph" }
  Object.defineProperty(hiddenBlock, "content", { value: "blue", enumerable: false })
  let reads = 0
  const getterOp = { type: "replaceText", id: "a", from: 0, to: 0, expect: "", get text() { reads++; return reads > 1 ? "blue" : "red" } }
  const customToJsonBlock = { type: "paragraph", content: "blue", toJSON() { return { type: "paragraph", content: "fixed" } } }
  class SubArray extends Array {}
  const subIds = new SubArray("a")
  const arrayWithToJson = ["a"]
  arrayWithToJson.toJSON = () => ["fixed"]
  const arrayWithGetter = []
  Object.defineProperty(arrayWithGetter, "0", { get: () => "a", enumerable: true })

  for (const hostile of [
    [new EvilReplace("blue")],
    [inheritedOp],
    [hiddenTextOp],
    [insertBlocks(hiddenBlock)],
    [getterOp],
    [insertBlocks(customToJsonBlock)],
    [{ type: "update", id: "a", props: { bag: new Map([["k", "v"]]) } }],
    [{ type: "remove", ids: subIds }],
    [{ type: "remove", ids: arrayWithToJson }],
    [{ type: "remove", ids: arrayWithGetter }],
    [{ ...prefix("a"), [Symbol("x")]: 1 }],
  ]) {
    assert.throws(() => note.apply(hostile, retry), invalid)
  }
  assert.equal(note.toFile().operationLedger, undefined)
  assert.equal(note.toMarkdown(), "start\n\nstart\n\nstart")

  // Valid plain JSON data including Date and NaN/Infinity (JSON null) still works deterministically.
  const withDate = [{ type: "update", id: "a", props: { when: new Date("2030-01-02T03:04:05.000Z"), count: Number.NaN } }]
  assert.equal(note.apply(withDate, retry).status, "applied")
  assert.equal(note.apply([{ type: "update", id: "a", props: { when: "2030-01-02T03:04:05.000Z", count: null } }], retry).status, "duplicate")
})

test("strict: Bloom filter layout matches golden SHA-256 bit positions and import trimming preserves newest digests", () => {
  const opId = "op-golden-1"
  let state = EditorState.create({ doc: openNote(ledgerBlocks).doc, plugins: [createNoteOperationLedger({ strict, limit: 1 })] })
  for (const [id, word] of [[opId, "first"], ["op-golden-2", "second"]]) {
    const res = applyNoteOperations(state, [insertWord(word)], { strict, operationId: id })
    assert.equal(res.status, "applied")
    state = state.apply(res.transaction)
  }
  const record = noteOperationLedgerRecord(state)
  const buf = Buffer.from(record.evicted, "base64")
  assert.equal(buf.length, 32_768)
  const setBits = []
  for (let bit = 0; bit < buf.length * 8; bit++) {
    if (buf[bit >> 3] & (1 << (bit & 7))) setBits.push(bit)
  }
  const digest = createHash("sha256").update(opId).digest()
  const computed = [...new Set([0, 1, 2, 3].map(i => digest.readUInt32BE(i * 4) % (32_768 * 8)))].sort((a, b) => a - b)
  assert.deepEqual(setBits, [57881, 172569, 247536, 252875])
  assert.deepEqual(setBits, computed)

  // Lowering limit on reopen trims older entries into the filter incrementally and keeps newest digests intact.
  const full = createNoteSession(ledgerFile, { strict })
  for (let i = 1; i <= 5; i++) assert.equal(full.apply([insertWord(`w-${i}`)], { operationId: `id-${i}` }).status, "applied")
  const saved = roundTrip(full.toFile())
  const trimmedState = EditorState.create({
    doc: openNote(saved.blocks).doc,
    plugins: [createNoteOperationLedger({ strict, limit: 2, applied: [...saved.appliedOperations, "legacy-extra"], record: saved.operationLedger })],
  })
  assert.deepEqual(appliedNoteOperations(trimmedState), ["id-5", "legacy-extra"])
  for (const id of ["id-1", "id-2", "id-3", "id-4"]) {
    const r = applyNoteOperations(trimmedState, [insertWord("x")], { strict, operationId: id })
    assert.equal(r.status, "unknown")
    assert.equal(r.reason, "ledger-evicted")
  }
  assert.equal(applyNoteOperations(trimmedState, [insertWord("w-5")], { strict, operationId: "id-5" }).status, "duplicate")
  assert.equal(applyNoteOperations(trimmedState, [insertWord("other")], { strict, operationId: "id-5" }).reason, "payload-mismatch")
  assert.equal(applyNoteOperations(trimmedState, [insertWord("x")], { strict, operationId: "legacy-extra" }).reason, "legacy-id-only")
})

test("strict: a refused hunk stays pending, cannot satisfy a dependency, and a shifted text edit still matches", () => {
  const session = createNoteSession(ledgerFile, { strict }), base = session.state.doc
  const red = wordProposal(base, "red"), blue = wordProposal(base, "blue", prefix("colors/h1/0"))
  const first = acceptNoteProposal(session.state, red)
  assert.deepEqual(first.refused, [])
  session.dispatch(first.transaction)
  const conflict = { hunkId: "h1", ...mismatch([red.hunks[0].operation], [blue.hunks[0].operation], "colors/h1") }
  const refused = s => {
    const next = acceptNoteProposal(s.state, roundTrip(blue))
    assert.ok(next.transaction === null, "expected no transaction")
    assert.deepEqual(next.proposal, blue)
    assert.deepEqual(next.accepted, [])
    assert.deepEqual(next.conflicts, [{ hunkId: "h2", reason: "needs-hunk", blockId: null }])
    assert.deepEqual(acceptNoteProposal(s.state, blue, ["h2"]).conflicts, next.conflicts)
    return next.refused
  }
  checkRefusal(session, refused, [conflict])
  // Even an identical second hunk must not be marked accepted on a different first hunk's block.
  const both = createNoteSession(ledgerFile, { strict })
  both.dispatch(acceptNoteProposal(both.state, wordProposal(base, "red", prefix("colors/h1/0"))).transaction)
  checkRefusal(both, refused, [conflict])
  assert.throws(() => acceptNoteProposal(both.state, { ...blue, hunks: [blue.hunks[0], blue.hunks[0]] }), { code: "invalid-proposal" })

  // Partial proposal replay: peer Y accepts blue h1 (marking h1 accepted) and sends it to X who accepted red h1.
  const peerY = createNoteSession(ledgerFile, { strict: other })
  const peerAccepted = acceptNoteProposal(peerY.state, blue, ["h1"])
  assert.equal(peerAccepted.proposal.hunks[0].status, "accepted")
  assert.equal(peerAccepted.proposal.hunks[1].status, "pending")
  const partialFromY = roundTrip(peerAccepted.proposal)
  checkRefusal(session, s => {
    const res = acceptNoteProposal(s.state, partialFromY)
    assert.ok(res.transaction === null, "partial replay must not apply h2 after conflicting h1")
    assert.deepEqual(res.accepted, [])
    assert.deepEqual(res.conflicts, [{ hunkId: "h2", blockId: null, reason: "needs-hunk" }])
    const explicit = acceptNoteProposal(s.state, partialFromY, ["h1", "h2"])
    assert.ok(explicit.transaction === null)
    assert.deepEqual(explicit.conflicts, [{ hunkId: "h2", blockId: null, reason: "needs-hunk" }])
    return explicit.refused
  }, [conflict])

  // Same partial-proposal check with legacy-id-only proof for h1.
  const legacyPartial = createNoteSession({ ...ledgerFile, appliedOperations: ["colors/h1"] }, { strict })
  checkRefusal(legacyPartial, s => {
    const res = acceptNoteProposal(s.state, partialFromY)
    assert.ok(res.transaction === null)
    assert.deepEqual(res.conflicts, [{ hunkId: "h2", blockId: null, reason: "needs-hunk" }])
    const explicit = acceptNoteProposal(s.state, partialFromY, ["h1", "h2"])
    assert.ok(explicit.transaction === null)
    return explicit.refused
  }, [{ hunkId: "h1", ...unknown("legacy-id-only", "colors/h1") }])

  // 3+ hunk dependency chain (h1 -> h2 -> h3 -> h4): conflicting h1 blocks selecting h3 or h4 alone, even if h2/h3 match.
  const makeChain = word => wordProposal(
    base,
    word,
    prefix("colors/h1/0"),
    { type: "insert", place: { after: "colors/h1/0" }, blocks: [paragraph("step-3")] },
    prefix("colors/h3/0"),
  )
  const redChain = makeChain("red"), blueChain = makeChain("blue")
  assert.deepEqual(blueChain.hunks.map(h => h.needs), [[], ["h1"], ["h2"], ["h3"]])
  const chainSession = createNoteSession(ledgerFile, { strict })
  chainSession.dispatch(acceptNoteProposal(chainSession.state, redChain, ["h1", "h2", "h3"]).transaction)
  for (const variant of [
    blueChain,
    { ...blueChain, hunks: blueChain.hunks.map((h, i) => (i < 3 ? { ...h, status: "accepted" } : h)) },
  ]) {
    for (const target of variant.hunks[2].status === "pending" ? ["h2", "h3", "h4"] : ["h4"]) {
      const res = acceptNoteProposal(chainSession.state, variant, [target])
      assert.ok(res.transaction === null)
      assert.deepEqual(res.accepted, [])
      assert.deepEqual(res.conflicts, [{ hunkId: target, blockId: null, reason: "needs-hunk" }])
    }
  }
  // Cyclic `needs` in a hand-crafted proposal terminates safely with needs-hunk.
  const cyclic = roundTrip(blue)
  cyclic.hunks[0].needs = ["h2"]
  cyclic.hunks[0].status = "accepted"
  const cyclicRes = acceptNoteProposal(session.state, cyclic, ["h2"])
  assert.ok(cyclicRes.transaction === null)
  assert.deepEqual(cyclicRes.conflicts, [{ hunkId: "h2", blockId: null, reason: "needs-hunk" }])

  const duplicate = acceptNoteProposal(session.state, red)
  assert.ok(duplicate.transaction === null)
  assert.equal(duplicate.proposal.hunks[0].status, "accepted")
  const legacy = createNoteSession({ ...ledgerFile, appliedOperations: ["colors/h1"] }, { strict })
  checkRefusal(legacy, refused, [{ hunkId: "h1", ...unknown("legacy-id-only", "colors/h1") }])

  const text = { type: "replaceText", id: "a", from: 0, to: 5, expect: "start", text: "finish" }
  const proposal = finishNoteProposal(extendNoteProposal(createNoteProposal({ id: "revision", author: red.author }), base, [text, prefix("b")]))
  session.apply([prefix("a")])
  const accepted = acceptNoteProposal(session.state, proposal)
  assert.deepEqual(accepted.accepted, ["h1", "h2"])
  session.dispatch(accepted.transaction)
  assert.match(session.toMarkdown(), /^\+finish/)
  const again = acceptNoteProposal(createNoteSession(roundTrip(session.toFile()), { strict }).state, proposal)
  assert.deepEqual(again.refused, [])
  assert.deepEqual(again.proposal.hunks.map(h => h.status), ["accepted", "accepted"])
  assert.ok(again.transaction === null)
})

test("strict: TypeScript overloads block refusal-hiding calls while keeping legacy callers and NoteFile intact", () => {
  const repoRoot = fileURLToPath(new URL("../", import.meta.url))
  const sample = resolve(repoRoot, ".strict-overload-check.ts")
  const source = `
import {
  NOTE_FORMAT,
  applyNoteOperations,
  createNoteSession,
  type NoteFile,
  type NoteOperation,
  type NoteOperationOptions,
  type NoteOperationResult,
  type NoteSession,
  type NoteStrictOperationResult,
  type NoteStrictScope,
  type NoteStrictSession,
} from "@phil8-li/open-note-editor/engine"

declare const flag: boolean
const ops: readonly NoteOperation[] = []
const scope: NoteStrictScope = { documentId: "doc-1" }
const maybe: NoteStrictScope | undefined = flag ? scope : undefined
const legacyFile: NoteFile = { format: NOTE_FORMAT, schemaVersion: 1, blocks: [], operationLedger: "custom" }

const s: NoteSession = createNoteSession()
const opts: NoteOperationOptions = { operationId: "o", author: { kind: "agent", id: "a" } }
const args: Parameters<typeof applyNoteOperations> = [s.state, ops, opts]
const sArgs: Parameters<typeof createNoteSession> = [legacyFile, { schemaVersion: 1 }]
function exhaustive(r: NoteOperationResult): string {
  switch (r.status) {
    case "applied": return r.blockIds.join(",")
    case "duplicate":
    case "unchanged": return r.status
    default: { const neverResult: never = r; return neverResult }
  }
}
exhaustive(s.apply(ops))
exhaustive(s.apply(ops, opts))
exhaustive(applyNoteOperations(...args))
exhaustive(createNoteSession(...sArgs).apply(ops))

const strictSess: NoteStrictSession = createNoteSession(legacyFile, { strict: scope })
const strictEntries = strictSess.toFile().operationLedger?.entries
const strictAsFile: NoteFile = strictSess.toFile()
const condOpts = { operationId: "o", strict: maybe }
const condSessOpts = { schemaVersion: 1, strict: maybe }
const strictVarOpts = { operationId: "o", strict: scope }
const ok1: NoteStrictOperationResult = applyNoteOperations(s.state, ops, condOpts)
const ok2: NoteStrictOperationResult = applyNoteOperations(s.state, ops, { operationId: "o", strict: flag ? scope : undefined })
const ok3: NoteStrictSession = createNoteSession(legacyFile, condSessOpts)
const ok4: NoteStrictSession = createNoteSession(legacyFile, { schemaVersion: 1, strict: flag ? scope : undefined })
void [strictEntries, strictAsFile, ok1, ok2, ok3, ok4]

// @ts-expect-error strict variable cannot assign to NoteOperationResult
const bad1: NoteOperationResult = applyNoteOperations(s.state, ops, strictVarOpts)
// @ts-expect-error conditional strict variable cannot assign to NoteOperationResult
const bad2: NoteOperationResult = applyNoteOperations(s.state, ops, condOpts)
// @ts-expect-error conditional strict literal cannot assign to NoteOperationResult
const bad3: NoteOperationResult = applyNoteOperations(s.state, ops, { operationId: "o", strict: flag ? scope : undefined })
// @ts-expect-error strict variable cannot pass to legacy NoteSession.apply
const bad4: NoteOperationResult = s.apply(ops, strictVarOpts)
// @ts-expect-error conditional strict variable cannot pass to legacy NoteSession.apply
const bad5: NoteOperationResult = s.apply(ops, condOpts)
// @ts-expect-error conditional strict variable cannot silently become NoteSession
const bad6: NoteSession = createNoteSession(legacyFile, condSessOpts)
// @ts-expect-error conditional strict literal cannot silently become NoteSession
const bad7: NoteSession = createNoteSession(legacyFile, { schemaVersion: 1, strict: flag ? scope : undefined })
// @ts-expect-error strict session cannot silently become NoteSession
const bad8: NoteSession = createNoteSession(legacyFile, { strict: scope })
const optStrict: { operationId: string; strict?: NoteStrictScope } = flag ? { operationId: "o", strict: scope } : { operationId: "o" }
// @ts-expect-error optional strict variable cannot match legacy applyNoteOperations
const bad9: NoteOperationResult = applyNoteOperations(s.state, ops, optStrict)
// @ts-expect-error optional strict variable cannot match legacy NoteSession.apply
const bad10: NoteOperationResult = s.apply(ops, optStrict)
const optSess: { schemaVersion: number; strict?: NoteStrictScope } = flag ? { schemaVersion: 1, strict: scope } : { schemaVersion: 1 }
// @ts-expect-error optional strict variable cannot match legacy createNoteSession
const bad11: NoteSession = createNoteSession(legacyFile, optSess)
void [bad1, bad2, bad3, bad4, bad5, bad6, bad7, bad8, bad9, bad10, bad11]
`
  for (const exactOptionalPropertyTypes of [false, true]) {
    const options = {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      target: ts.ScriptTarget.ES2023,
      strict: true,
      exactOptionalPropertyTypes,
      skipLibCheck: true,
      noEmit: true,
    }
    const host = ts.createCompilerHost(options)
    const { getSourceFile, fileExists } = host
    host.getSourceFile = (p, ...r) => resolve(p) === sample ? ts.createSourceFile(p, source, options.target) : getSourceFile(p, ...r)
    host.fileExists = p => resolve(p) === sample || fileExists(p)
    const program = ts.createProgram([sample], options, host)
    const diagnostics = ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
    assert.deepEqual(diagnostics, [], `exactOptionalPropertyTypes=${exactOptionalPropertyTypes}`)
  }
})

test("strict: seeded out-of-order retries agree with an independent first-write model through restarts", () => {
  const seed = 0xd311be, random = rng(seed)
  const rounds = Math.min(10_000, Math.max(1, Number(process.env.NOTE_TEST_ROUNDS) || 200))
  const check = (result, want, where) => {
    assert.equal(result.status, want.status, where)
    assert.deepEqual(result.text, want.text, where)
    assert.deepEqual(result.ids, want.ids, where)
  }
  for (let round = 0; round < rounds; round++) {
    const where = `seed ${seed}, round ${round}`
    let note = createNoteSession(ledgerFile, { strict })
    const first = new Map()
    const queue = Array.from({ length: 4 }, (_, i) => [`red-${i}`, `blue-${i}`, `red-${i}`].map(word => [`job-${i}`, word])).flat()
    while (queue.length) {
      const [[operationId, word]] = queue.splice(Math.floor(random() * queue.length), 1)
      if (random() < 0.15) note = createNoteSession(roundTrip(note.toFile()), { strict })
      const before = note.state
      const result = note.apply([insertWord(word)], { operationId })
      const status = !first.has(operationId) ? "applied" : first.get(operationId) === word ? "duplicate" : "conflict"
      if (status === "applied") first.set(operationId, word)
      else assert.ok(note.state === before, where)
      const want = { status, ids: [...first.keys()], text: ["start", ...[...first.values()].reverse(), "start", "start"] }
      const got = { status: result.status, ids: appliedNoteOperations(note.state), text: modelFromDoc(note.state.doc).map(b => b.text) }
      check(got, want, where)
      if (!round && !queue.length) {
        for (const error of [{ status: "applied" }, { ids: got.ids.slice(1) }, { text: [...got.text, word] }]) {
          assert.throws(() => check({ ...got, ...error }, want, where), assert.AssertionError)
        }
      }
    }
  }
})
