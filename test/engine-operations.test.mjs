import assert from "node:assert/strict"
import test from "node:test"
import { history, undo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { createNoteAnchor, mapNoteAnchor, resolveNoteAnchor } from "../dist/engine/anchors.js"
import { NOTE_FORMAT, noteBlocks, openNote } from "../dist/engine/document.js"
import { NoteOperationError } from "../dist/engine/errors.js"
import { noteToMarkdown } from "../dist/engine/markdown.js"
import { applyNoteOperations, createNoteOperationLedger } from "../dist/engine/operations.js"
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
    assert.equal(note.state, before)
    assert.equal(createNoteSession(roundTrip(note.toFile())).apply([changed], retry).status, "duplicate")
  }
  // Reproduced defect: a hunk can even be marked accepted without the edit ever appearing.
  const note = createNoteSession(ledgerBlocks), base = note.state.doc
  note.dispatch(acceptNoteProposal(note.state, wordProposal(base, "red")).transaction)
  const result = acceptNoteProposal(note.state, wordProposal(base, "blue"))
  assert.equal(result.proposal.hunks[0].status, "accepted")
  assert.deepEqual(result.conflicts, [])
  assert.equal(result.transaction, null)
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
