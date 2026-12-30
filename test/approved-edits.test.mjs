// "Approve once is enough": what happens to approved edits when the note changes before they are applied.
import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { history, undo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { createApprovedNoteFormat, leftBlocksMessage } from "../dist/approved-format.js"
import {
  acceptNoteProposal, applyApprovedNoteProposal, applyNoteOperations, createNoteFormatProposal, createNoteOperationLedger, createNoteProposal, createNoteSession,
  extendNoteProposal, finishNoteProposal, noteBlocks, openNote, previewNoteProposal, relocateNoteHunk,
} from "../dist/engine/index.js"

const author = { kind: "agent", id: "helper" }
const para = (id, content, more = {}) => ({ id, type: "paragraph", content, ...more })
const open = (blocks, plugins = [history()]) => { const { doc } = openNote(blocks); return EditorState.create({ schema: doc.type.schema, doc, plugins }) }
const edit = (state, ...operations) => state.apply(applyNoteOperations(state, operations).transaction)
const propose = (read, operations, id = "plan") => finishNoteProposal(extendNoteProposal(createNoteProposal({ id, author }), read, operations))
const type = (id, blockType = "quote") => ({ type: "update", id, blockType })
const outcomes = result => Object.fromEntries(result.outcomes.map(({ hunkId, outcome }) => [hunkId, outcome]))
const kinds = doc => { const all = {}; doc.descendants(node => { if (node.attrs.id) (all[node.attrs.id] ??= []).push(node.firstChild.type.name) }); return all }
const undone = state => { let next = state; undo(state, tr => { next = state.apply(tr) }); return next }
const at = (doc, id) => { let found = -1; doc.descendants((node, pos) => { if (found < 0 && node.attrs.id === id) found = pos }); return found }

test("20 approved paragraphs: each edit made before the apply has its outcome, and one undo takes back only the approved batch", () => {
  const blocks = Array.from({ length: 20 }, (_, i) => para(`p${i}`, `Topic ${i}. Body of paragraph ${i}.`))
  let state = open(blocks)
  const read = state.doc
  const plan = { blocks: blocks.map(({ id, content }) => {
    const cut = content.indexOf(". ") + 2
    return { id, segments: [{ text: content.slice(0, cut), kind: "heading", level: 2 }, { text: content.slice(cut), kind: "paragraph" }] }
  }) }
  const proposal = createNoteFormatProposal(read, plan, { id: "format", author })
  const copy = (i, id) => para(id, blocks[i].content)
  state = edit(state,
    { type: "move", ids: ["p5"], place: { at: "end" } }, { type: "move", ids: ["p6"], place: { after: "p10" } }, { type: "move", ids: ["p7"], place: { at: "start" } },
    { type: "insert", place: { before: "p8" }, blocks: [copy(8, "c8")] }, { type: "insert", place: { at: "end" }, blocks: [copy(9, "c9"), copy(10, "c10"), copy(11, "c11")] },
    { type: "remove", ids: ["p10", "p11", "p12", "p13"] },
    { type: "replaceText", id: "p14", from: 0, to: 5, expect: "Topic", text: "Issue" }, { type: "replaceText", id: "p15", from: 0, to: 0, expect: "", text: "!" },
    { type: "replace", id: "p16", blocks: [para("p16", [{ type: "text", text: blocks[16].content, styles: { bold: true } }])] },
    { type: "update", id: "p17", props: { textAlignment: "center" } }, { type: "update", id: "p18", blockType: "quote" })
  state = state.apply(state.tr.insert(1, state.doc.nodeAt(at(state.doc, "p19"))))
  const edited = state.doc

  const result = applyApprovedNoteProposal(state, read, proposal)
  const expected = [
    ...Array(5).fill("applied"), ...Array(3).fill("moved"), "applied", "applied", "deleted", "deleted", "deleted", "deleted",
    ...Array(6).fill("changed"),
  ]
  assert.deepEqual(result.outcomes, expected.map((outcome, i) => ({ hunkId: `h${i + 1}`, blockId: `p${i}`, outcome })))
  assert.deepEqual(result.accepted, expected.flatMap((outcome, i) => (outcome === "applied" || outcome === "moved" ? [`h${i + 1}`] : [])))
  state = state.apply(result.transaction)
  state.doc.check()
  const now = kinds(state.doc)
  for (const i of [0, 5, 6, 7, 8, 9]) assert.deepEqual(now[`p${i}`], ["heading"])
  for (const id of ["c8", "c9", "c10", "c11", "p14", "p16", "p17"]) assert.deepEqual(now[id], ["paragraph"], id)
  assert.deepEqual(now.p19, ["paragraph", "paragraph"])

  // The next letter is another undo step, also when it comes at once.
  const typed = state.apply(state.tr.insertText("Later ", 3))
  assert.ok(undone(typed).doc.eq(state.doc))
  assert.ok(undone(undone(typed)).doc.eq(edited))
})

test("a level 3 heading below a level 2 heading that changed is still applied", () => {
  const blocks = [para("two", "Plan"), para("three", "Details"), para("text", "Water the plants.")]
  let state = open(blocks)
  const read = state.doc, plan = { blocks: [
    { id: "two", segments: [{ text: "Plan", kind: "heading", level: 2 }] },
    { id: "three", segments: [{ text: "Details", kind: "heading", level: 3 }] },
    { id: "text", segments: [{ text: "Water the plants.", kind: "bulletListItem" }] },
  ] }
  state = edit(state, { type: "replaceText", id: "two", from: 4, to: 4, expect: "", text: "s" })
  assert.deepEqual(outcomes(applyApprovedNoteProposal(state, read, createNoteFormatProposal(read, plan, { id: "format", author }))), { h1: "changed", h2: "applied", h3: "applied" })
  const { transaction, left } = createApprovedNoteFormat(state, read, plan)
  assert.deepEqual(kinds(transaction.doc), { two: ["paragraph"], three: ["heading"], text: ["bulletListItem"] })
  assert.deepEqual(left.map(({ blockId, outcome }) => [blockId, outcome]), [["two", "changed"]])
})

test("an approval counts once: a retry, a part applied before and a used operation id are duplicates", () => {
  let state = open([para("a", "One."), para("b", "Two.")], [history(), createNoteOperationLedger()])
  const read = state.doc, proposal = propose(read, [type("a"), type("b"), { type: "replaceText", id: "a", from: 0, to: 3, expect: "One", text: "First" }])
  const first = applyApprovedNoteProposal(state, read, proposal, ["h1"])
  assert.deepEqual(outcomes(first), { h1: "applied" })
  state = state.apply(first.transaction)
  // `h3` needs `h1`. The block of `h3` is as `h1` left it, so the approval still counts.
  const rest = applyApprovedNoteProposal(state, read, first.proposal, ["h1", "h2", "h3"])
  assert.deepEqual(outcomes(rest), { h1: "duplicate", h2: "applied", h3: "applied" })
  state = state.apply(rest.transaction)
  assert.equal(state.doc.textContent, "First.Two.")
  const again = applyApprovedNoteProposal(state, read, proposal)
  assert.equal(again.transaction, null)
  assert.deepEqual(outcomes(again), { h1: "duplicate", h2: "duplicate", h3: "duplicate" })
  assert.deepEqual(applyApprovedNoteProposal(state, read, proposal, []).outcomes, [])
})

test("an approved text change does not follow its words into an edited paragraph, but an edit in a nested block does not matter to it", () => {
  const start = open([para("a", "The red door."), para("b", "Two.", { children: [para("c", "Nested.")] })])
  const read = start.doc, proposal = propose(read, [
    { type: "replaceText", id: "a", from: 4, to: 7, expect: "red", text: "blue" },
    { type: "replaceText", id: "b", from: 0, to: 3, expect: "Two", text: "Second" },
  ])
  const state = edit(start, { type: "replaceText", id: "a", from: 0, to: 0, expect: "", text: "Now: " }, { type: "replaceText", id: "c", from: 0, to: 0, expect: "", text: "Still " })
  assert.deepEqual(acceptNoteProposal(state, proposal).accepted, ["h1", "h2"], "the older function still finds the words again")
  const result = applyApprovedNoteProposal(state, read, proposal)
  assert.deepEqual(outcomes(result), { h1: "changed", h2: "applied" })
  assert.equal(result.transaction.doc.textContent, "Now: The red door.Second.Still Nested.")
  // A `replace` or `remove` would lose the nested edit, so there it counts.
  assert.deepEqual(outcomes(applyApprovedNoteProposal(state, read, propose(read, [{ type: "remove", ids: ["b"] }]))), { h1: "changed" })
  assert.deepEqual(result.conflicts.map(({ hunkId, reason }) => [hunkId, reason]), [["h1", "block-changed"]])
})

test("a dependent text change also stops when its paragraph was edited after an earlier hunk", () => {
  // Partial acceptance via first.proposal and via the original proposal with a ledger.
  for (const useOriginal of [false, true]) {
    let state = open([para("a", "The red door.")], [history(), createNoteOperationLedger()])
    const read = state.doc, proposal = propose(read, [
      type("a"),
      { type: "replaceText", id: "a", from: 4, to: 7, expect: "red", text: "green" },
    ])
    const first = applyApprovedNoteProposal(state, read, proposal, ["h1"])
    state = state.apply(first.transaction)
    state = edit(state, { type: "replaceText", id: "a", from: 0, to: 0, expect: "", text: "It is NOT: " })
    const rest = applyApprovedNoteProposal(state, read, useOriginal ? proposal : first.proposal, ["h2"])
    assert.equal(rest.transaction, null)
    assert.deepEqual(rest.accepted, [])
    assert.deepEqual(outcomes(rest), { h2: "changed" })
    assert.deepEqual(rest.conflicts, [{ hunkId: "h2", blockId: "a", reason: "block-changed" }])
    assert.equal(state.doc.textContent, "It is NOT: The red door.")
  }

  // Chained replaceText hunks: applying h1, then editing the paragraph, must stop h2.
  let state = open([para("a", "The red door is open.")])
  const read = state.doc, chained = propose(read, [
    { type: "replaceText", id: "a", from: 4, to: 7, expect: "red", text: "blue" },
    { type: "replaceText", id: "a", from: 17, to: 21, expect: "open", text: "shut" },
  ])
  const first = applyApprovedNoteProposal(state, read, chained, ["h1"])
  state = state.apply(first.transaction)
  state = edit(state, { type: "replaceText", id: "a", from: 0, to: 0, expect: "", text: "Do NOT assume: " })
  const rest = applyApprovedNoteProposal(state, read, first.proposal, ["h2"])
  assert.equal(rest.transaction, null)
  assert.deepEqual(outcomes(rest), { h2: "changed" })
  assert.deepEqual(rest.conflicts, [{ hunkId: "h2", blockId: "a", reason: "block-changed" }])
  assert.equal(state.doc.textContent, "Do NOT assume: The blue door is open.")
})

test("ledgerless replace retries stay pending, strict-ledger judging is not skipped, and unrelated anchor children do not block a move", () => {
  // Without a ledger, retrying a multi-block replace with the original pending proposal lacks proof of the payload.
  let state = open([para("a", "One. Two.")])
  const read = state.doc, split = propose(read, [
    { type: "replace", id: "a", blocks: [para("a", "One."), { type: "paragraph", content: "Two." }] },
  ], "split")
  const first = applyApprovedNoteProposal(state, read, split)
  assert.deepEqual(outcomes(first), { h1: "applied" })
  state = state.apply(first.transaction)
  const retry = applyApprovedNoteProposal(state, read, split)
  assert.equal(retry.transaction, null)
  assert.deepEqual(retry.accepted, [])
  assert.deepEqual(retry.conflicts, [{ hunkId: "h1", blockId: "a", reason: "block-changed" }])
  assert.deepEqual(outcomes(retry), { h1: "changed" })
  assert.equal(retry.proposal.hunks[0].status, "pending")

  // On a strict ledger, a changed block must still let ledger.judge refuse a conflicting payload or evicted opId.
  const strict = { documentId: "doc-1" }
  let strictState = open([para("a", "One."), para("b", "Two.")], [history(), createNoteOperationLedger({ strict, limit: 1 })])
  const strictRead = strictState.doc
  const p1 = propose(strictRead, [{ type: "replaceText", id: "a", from: 0, to: 3, expect: "One", text: "First" }], "p1")
  const applied = applyApprovedNoteProposal(strictState, strictRead, p1)
  strictState = strictState.apply(applied.transaction)
  const conflicting = propose(strictRead, [{ type: "replaceText", id: "a", from: 0, to: 3, expect: "One", text: "Other" }], "p1")
  const conflictRes = applyApprovedNoteProposal(strictState, strictRead, conflicting)
  assert.equal(conflictRes.transaction, null)
  assert.equal(conflictRes.refused?.length, 1)
  assert.equal(conflictRes.refused[0].hunkId, "h1")
  assert.equal(conflictRes.refused[0].status, "conflict")
  assert.equal(conflictRes.outcomes[0].outcome, "changed")
  // Evict p1/h1 from the limit-1 strict ledger, then retry p1 while block a differs from read: must report unknown refusal.
  const p2 = propose(strictState.doc, [{ type: "update", id: "b", blockType: "quote" }], "p2")
  strictState = strictState.apply(applyApprovedNoteProposal(strictState, strictState.doc, p2).transaction)
  const evictedRes = applyApprovedNoteProposal(strictState, strictRead, p1)
  assert.equal(evictedRes.transaction, null)
  assert.equal(evictedRes.refused?.[0].status, "unknown")

  // A move anchored after `b` is not blocked when an unrelated descendant of `b` has a duplicate id.
  let moveState = open([para("m", "Move me."), para("b", "Anchor.", { children: [para("dup", "Child.")] })])
  const moveRead = moveState.doc
  const moveProposal = propose(moveRead, [{ type: "move", ids: ["m"], place: { after: "b" } }], "mv")
  moveState = moveState.apply(moveState.tr.insert(1, moveState.doc.nodeAt(at(moveState.doc, "dup"))))
  const moved = applyApprovedNoteProposal(moveState, moveRead, moveProposal)
  assert.deepEqual(outcomes(moved), { h1: "applied" })
  assert.ok(moved.transaction)

  // An independent replace must stay `changed` when a block was nested into it after approval,
  // even if an earlier hunk in the same batch removes that nested block.
  let nestState = open([para("x", "Mover."), para("y", "Target.", { children: [para("z", "Child.")] })])
  const nestRead = nestState.doc
  const nestProposal = propose(nestRead, [
    { type: "remove", ids: ["x"] },
    { type: "replace", id: "y", blocks: [para("y", "Replaced.", { children: [para("z", "Child.")] })] },
  ], "nest")
  nestState = edit(nestState, { type: "move", ids: ["x"], place: { inside: "y" } })
  const nestRes = applyApprovedNoteProposal(nestState, nestRead, nestProposal)
  assert.deepEqual(outcomes(nestRes), { h1: "moved", h2: "changed" })
  assert.deepEqual(nestRes.conflicts, [{ hunkId: "h2", blockId: "y", reason: "block-changed" }])
})

test("only a block that left its place is `moved`: edits around it, and a parent that moves, do not count", () => {
  const blocks = [para("a", "A"), para("b", "B", { children: [para("n", "N")] }), para("c", "C"), para("d", "D"), para("e", "E")]
  const start = open(blocks), read = start.doc, all = propose(read, ["a", "n", "c", "d", "e"].map(id => type(id)))
  const labels = (...operations) => Object.values(outcomes(applyApprovedNoteProposal(edit(start, ...operations), read, all))).join(" ")
  assert.equal(labels({ type: "insert", place: { at: "start" }, blocks: [para("x", "X")] }), "applied applied applied applied applied")
  assert.equal(labels({ type: "remove", ids: ["a"] }), "deleted applied applied applied applied")
  assert.equal(labels({ type: "move", ids: ["b"], place: { at: "end" } }), "applied applied applied applied applied")
  assert.equal(labels({ type: "move", ids: ["a"], place: { at: "end" } }), "moved applied applied applied applied")
  assert.equal(labels({ type: "move", ids: ["n"], place: { at: "end" } }), "applied moved applied applied applied")
  assert.equal(labels({ type: "move", ids: ["e"], place: { inside: "b" } }), "applied applied applied applied moved")
  // An insert goes to the new place of its anchor. Without the anchor there is no place.
  const insert = propose(read, [{ type: "insert", place: { after: "c" }, blocks: [para("new", "New")] }])
  const moved = applyApprovedNoteProposal(edit(start, { type: "move", ids: ["c"], place: { at: "start" } }), read, insert)
  assert.deepEqual(outcomes(moved), { h1: "moved" })
  assert.deepEqual(moved.transaction.doc.firstChild.children.slice(0, 2).map(block => block.attrs.id), ["c", "new"])
  assert.deepEqual(outcomes(applyApprovedNoteProposal(edit(start, { type: "remove", ids: ["c"] }), read, insert)), { h1: "deleted" })
})

test("an equal paragraph that was there before the approval is not a copy", () => {
  const start = open([para("a", "Same."), para("b", "Same."), para("c", "Other.")]), read = start.doc
  const result = applyApprovedNoteProposal(edit(start, { type: "remove", ids: ["a"] }), read, propose(read, [type("a"), type("b")]))
  assert.deepEqual(outcomes(result), { h1: "deleted", h2: "applied" })
})

test("random edits between approval and apply match the independent record", t => {
  let seed = Number(process.env.NOTE_TEST_SEED ?? 7) >>> 0
  let unapproved = 0, missed = 0
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 0x100000000 * n) }
  const rounds = Math.min(100_000, Number(process.env.NOTE_TEST_ROUNDS) || 1_000)
  t.diagnostic(`rounds=${rounds} seed=${seed}`)
  for (let round = 0; round < rounds; round++) {
    const [extra, missing] = partialRound(random, round)
    unapproved += extra
    missed += missing
    const blocks = Array.from({ length: 6 }, (_, i) => para(`b${i}`, `Text ${i} of round ${round}.`)), start = open(blocks), read = start.doc
    const proposal = propose(read, blocks.map(({ id }) => type(id))), truth = {}
    const expected = blocks.map(b => ({ ...b }))
    let boxed = false, state = start
    // One edit for each of three blocks. No edit makes the outcome of another block uncertain.
    for (const i of new Set([random(6), random(6), random(6)])) {
      const id = `b${i}`
      const [outcome, ...operations] = [
        ["changed", { type: "replaceText", id, from: random(4), to: 5, expect: undefined, text: "x" }],
        ["changed", { type: "update", id, props: { textColor: "red" } }],
        ["deleted", { type: "remove", ids: [id] }],
        ["deleted", { type: "insert", place: { at: "end" }, blocks: [para(`copy-${id}`, blocks[i].content)] }, { type: "remove", ids: [id] }],
        ["applied", { type: "insert", place: { before: id }, blocks: [para(`copy-${id}`, blocks[i].content)] }],
        ["moved", { type: "insert", place: { at: "end" }, blocks: [para("box", "Box")] }, { type: "move", ids: [id], place: { inside: "box" } }],
      ][random(boxed ? 5 : 6)]
      if (operations[0].type === "replaceText") operations[0].expect = blocks[i].content.slice(operations[0].from, 5)
      const index = expected.findIndex(b => b.id === id)
      const [op] = operations
      if (op.type === "replaceText") expected[index].content = blocks[i].content.slice(0, op.from) + "x" + blocks[i].content.slice(5)
      if (outcome === "deleted") expected.splice(index, 1)
      if (outcome === "deleted" && op.type === "insert") expected.push(...op.blocks)
      if (outcome === "applied") expected.splice(index, 0, ...op.blocks)
      if (outcome === "moved") { boxed = true; expected.push(...op.blocks, ...expected.splice(index, 1)) }
      truth[id] = outcome
      state = edit(state, ...operations)
    }
    const valid = new Set(blocks.map(({ id }) => id).filter(id => ["applied", "moved"].includes(truth[id] ?? "applied")))
    const text = expected.map(b => b.content).join("")
    const selected = new Set(blocks.filter(() => random(2)).map(b => b.id))
    const chosen = blocks.flatMap(({ id }, i) => selected.has(id) ? [`h${i + 1}`] : [])
    const edited = state.doc, result = applyApprovedNoteProposal(state, read, proposal), label = JSON.stringify(truth)
    const subset = applyApprovedNoteProposal(state, read, proposal, chosen)
    assert.deepEqual(result.outcomes.map(({ blockId, outcome }) => [blockId, outcome]), blocks.map(({ id }) => [id, truth[id] ?? "applied"]), `round ${round} ${label}`)
    // The editor decides the same from fewer blocks.
    const plan = { blocks: blocks.map(({ id, content }) => ({ id, segments: [{ text: content, kind: "bulletListItem" }] })) }
    const inEditor = createApprovedNoteFormat(state, read, plan)
    const displayed = state.apply(inEditor.transaction)
    assert.equal(displayed.doc.textContent, text, label)
    assert.ok(undone(displayed).doc.eq(edited), label)
    assert.deepEqual(inEditor.left.map(({ blockId, outcome }) => [blockId, outcome]), Object.entries(truth).filter(([, outcome]) => !["applied", "moved"].includes(outcome)).sort(), label)
    for (const [doc, kind, approved] of [
      [displayed.doc, "bulletListItem", valid],
      [result.transaction?.doc ?? edited, "quote", valid],
      [subset.transaction?.doc ?? edited, "quote", valid.intersection(selected)],
    ]) {
      const actual = kinds(doc)
      assert.deepEqual(Object.keys(actual), expected.map(b => b.id), label)
      for (const { id } of expected) {
        if (approved.has(id) && actual[id][0] !== kind) missed++
        if (!approved.has(id) && actual[id][0] !== "paragraph") unapproved++
      }
      assert.equal(doc.textContent, text, label)
    }
    if (!result.transaction) { assert.equal(valid.size, 0); continue }
    state = state.apply(result.transaction)
    for (const [id, [kind]] of Object.entries(kinds(state.doc))) assert.equal(kind, valid.has(id) ? "quote" : "paragraph", `round ${round} ${id} ${label}`)
    assert.equal(state.doc.textContent, edited.textContent)
    assert.ok(undone(state).doc.eq(edited), `round ${round} undo`)
  }
  t.diagnostic(`unapproved content applied=${unapproved}, valid edits missed=${missed}`)
  assert.deepEqual([unapproved, missed], [0, 0])
})

test("the editor's format keeps comment marks, formats moved blocks, and says what it left out", () => {
  const { doc: { type: { schema: base } } } = open([para("a", "A")])
  // A host can add marks that block JSON does not have, for example comments.
  const schema = new Schema({ nodes: base.spec.nodes, marks: base.spec.marks.addToEnd("comment", { attrs: { thread: {} }, blocknoteIgnore: true, toDOM: () => ["span", 0] }) })
  Object.assign(schema.cached, base.cached)
  const { blockContainer, blockGroup, paragraph, doc } = schema.nodes
  const block = (id, ...inline) => blockContainer.create({ id }, paragraph.create(null, inline))
  const text = (value, ...marks) => schema.text(value, marks)
  const read = doc.create(null, blockGroup.create(null, [
    block("a", text("Keep "), text("this", schema.marks.comment.create({ thread: "t1" })), text(" comment.")), block("b", text("Two.")), block("c", text("Three.")),
    block("d", text("Four.")), block("e", text("Five.")),
  ]))
  const plan = { blocks: read.firstChild.children.map(node => ({ id: node.attrs.id, segments: [{ text: node.textContent, kind: "bulletListItem" }] })) }
  let state = EditorState.create({ doc: read, plugins: [history()] })
  const cut = id => { const pos = at(state.doc, id), node = state.doc.nodeAt(pos); state = state.apply(state.tr.delete(pos, pos + node.nodeSize)); return node }
  const a = cut("a")
  state = state.apply(state.tr.insert(1, a))
  state = state.apply(state.tr.insertText("!", at(state.doc, "b") + 2))
  cut("c")
  const d = cut("d")
  state = state.apply(state.tr.insert(1, block("copy", ...d.firstChild.children)))
  const edited = state.doc, result = createApprovedNoteFormat(state, read, plan)
  state = state.apply(result.transaction)
  assert.deepEqual(kinds(state.doc), { copy: ["paragraph"], a: ["bulletListItem"], b: ["paragraph"], e: ["bulletListItem"] })
  assert.equal(state.doc.nodeAt(at(state.doc, "a")).firstChild.child(1).marks[0].attrs.thread, "t1")
  assert.deepEqual(result.left.map(({ blockId, outcome }) => [blockId, outcome]), [["b", "changed"], ["c", "deleted"], ["d", "deleted"]])
  assert.deepEqual([result.sourceBlockIds, result.resultBlockIds], [["a", "e"], ["a", "e"]])
  assert.equal(leftBlocksMessage(result.left), "Note formatted. 1 block changed while formatting and was left as it is. 2 blocks were deleted before the format.")
  assert.ok(undone(state).doc.eq(edited))
  // A new comment on a block is a change of it. When nothing is left, the caller hears it.
  state = EditorState.create({ doc: read })
  const all = state.tr.addMark(0, read.content.size, schema.marks.comment.create({ thread: "t2" }))
  assert.throws(() => createApprovedNoteFormat(state.apply(all), read, plan), /^Error: The note changed\. Request a new format\.$/)
})

test("a format of some blocks or of a selection also leaves out only what changed", () => {
  const start = open([para("a", "One two three."), para("b", "Four."), para("c", "Five six seven."), para("d", "Eight.")])
  const read = start.doc, bullets = parts => ({ blocks: parts.map(([id, text]) => ({ id, segments: [{ text, kind: "bulletListItem" }] })) })
  const changed = edit(start, { type: "replaceText", id: "b", from: 0, to: 0, expect: "", text: "Not " }, { type: "move", ids: ["c"], place: { at: "start" } })
  const some = createApprovedNoteFormat(changed, read, bullets([["b", "Four."], ["d", "Eight."]]), { blockIds: ["b", "d"] })
  assert.deepEqual([kinds(some.transaction.doc).d, some.left.map(({ blockId }) => blockId)], [["bulletListItem"], ["b"]])

  // From the second word of `a` to the second word of `c`.
  const range = { from: at(read, "a") + 2 + 4, to: at(read, "c") + 2 + 8 }
  const selection = bullets([["a", "two three."], ["b", "Four."], ["c", "Five six"]])
  const partial = createApprovedNoteFormat(changed, read, selection, { range })
  const list = partial.transaction.doc.firstChild.children.map(node => [node.firstChild.type.name, node.textContent])
  assert.deepEqual(list, [["bulletListItem", "Five six"], ["paragraph", " seven."], ["paragraph", "One "], ["bulletListItem", "two three."], ["paragraph", "Not Four."], ["paragraph", "Eight."]])
  assert.equal(partial.transaction.selection.$from.parent.textContent, "Five six", "the caret is at the end of the last formatted text")
  assert.throws(() => createApprovedNoteFormat(changed, read, bullets([["b", "Four."]]), { blockIds: ["b"] }), /The note changed/)

  assert.throws(() => createApprovedNoteFormat(edit(start, { type: "remove", ids: ["a", "b", "c"] }), read, selection, { range }), /The note changed/)

  // On an unchanged note the older builders make the transaction.
  const direct = createApprovedNoteFormat(start, read, selection, { range })
  assert.deepEqual([direct.left, direct.sourceBlockIds], [[], ["a", "b", "c"]])
  assert.equal(createApprovedNoteFormat(start, read, { blocks: noteBlocks(read).map(({ id, content: [{ text }] }) => ({ id, segments: [{ text, kind: "paragraph" }] })) }), null)
})

test("duplicate hunk ids refuse the entire proposal before selection", () => {
  const state = open([para("a", "Old"), para("b", "Keep")])
  const plan = propose(state.doc, ["a", "b"].map(id => ({ type: "remove", ids: [id] })))
  plan.hunks[1].id = "h1"
  assert.throws(() => applyApprovedNoteProposal(state, state.doc, plan, ["h1"]), { code: "invalid-proposal" })
  assert.throws(() => acceptNoteProposal(state, plan), { code: "invalid-proposal" })
})

test("removals require every own base fingerprint", () => {
  for (const id of ["__proto__", "a"]) {
    const start = open([para(id, "Old"), para("b", "Keep")])
    const plan = propose(start.doc, [{ type: "remove", ids: [id, "b"] }])
    const changed = edit(start, { type: "replaceText", id, from: 0, to: 3, expect: "Old", text: "New" })
    assert.equal(applyApprovedNoteProposal(changed, start.doc, plan).transaction, null)
    assert.equal(changed.doc.textContent, "NewKeep")
    assert.ok(Object.hasOwn(plan.hunks[0].base, id))
    for (const base of [{}, { [id]: "" }, { b: plan.hunks[0].base.b }]) {
      plan.hunks[0].base = base
      assert.equal(applyApprovedNoteProposal(start, start.doc, plan).transaction, null)
    }
  }
})

test("approval checks the insertion anchor, target cell and identifying labels", () => {
  const rows = Array.from({ length: 4 }, (_, r) => ({ cells: Array.from({ length: 4 }, (_, c) => String(10 * r + c)) }))
  const grid = open([{ id: "t", type: "table", content: { type: "tableContent", rows } }])
  const cells = rows.flatMap(({ cells }, r) => cells.map((text, c) => ({ ...cellEdit(r, text, "peer"), cell: [r, c] })))
  for (const target of cells) {
    const [r, c] = target.cell
    const proposal = propose(grid.doc, [{ ...target, text: "approved" }])
    for (const peer of cells) {
      const [i, j] = peer.cell
      const conflict = i === r && (j === c || j === 0) || j === c && i === 0
      const result = applyApprovedNoteProposal(edit(grid, peer), grid.doc, proposal)
      assert.deepEqual(outcomes(result), { h1: conflict ? "changed" : "applied" }, target.cell + " vs " + peer.cell)
      if (conflict) assert.equal(result.transaction, null)
      else assert.equal(result.transaction.doc.textContent, cells.map(cell =>
        cell === target ? "approved" : cell === peer ? "peer" : cell.expect).join(""))
    }
  }

  const start = open([para("a", "Old"), { id: "t", type: "table", content: { type: "tableContent", rows: [{ cells: ["A", "B"] }, { cells: ["C", "D"] }] } }])
  const plan = propose(start.doc, [{ type: "insert", place: { after: "a" }, blocks: [para("new", "Add")] },
    { type: "replaceText", id: "t", cell: [0, 0], from: 0, to: 1, expect: "A", text: "Z" }])
  const state = edit(start, { type: "replaceText", id: "a", from: 0, to: 3, expect: "Old", text: "New" },
    { type: "replaceText", id: "t", cell: [1, 1], from: 0, to: 1, expect: "D", text: "edited" })
  const independent = applyApprovedNoteProposal(state, start.doc, plan)
  assert.deepEqual(outcomes(independent), { h1: "changed", h2: "applied" })
  assert.equal(independent.transaction.doc.textContent, "NewZBCedited")
  const both = edit(state, cellEdit(0, "A", "other"))
  assert.deepEqual(outcomes(applyApprovedNoteProposal(both, start.doc, plan)), { h1: "changed", h2: "changed" })
  assert.equal(applyApprovedNoteProposal(start, start.doc, plan).transaction.doc.textContent, "OldAddZBCD")
})

test("editor returns every outcome even when no format survives", () => {
  const start = open([para("a", "A"), para("b", "B"), para("c", "C")])
  const plan = { blocks: ["a", "b", "c"].map(id => ({ id, segments: [{ text: id.toUpperCase(), kind: "bulletListItem" }] })) }
  const state = edit(start, { type: "move", ids: ["c"], place: { at: "start" } }, type("b"))
  assert.deepEqual(outcomes(createApprovedNoteFormat(state, start.doc, plan)), { h1: "applied", h2: "changed", h3: "moved" })
  assert.throws(() => createApprovedNoteFormat(edit(state, type("a"), type("c")), start.doc, plan),
    error => error.message === "The note changed. Request a new format." && error.outcomes.every(item => item.outcome === "changed") && error.outcomes.length === 3)
})

test("approval requires a complete baseline for tables and anchors", () => {
  const state = open([{ id: "t", type: "table", content: { type: "tableContent", rows: [{ cells: ["A", "B"] }] } }])
  const plan = propose(state.doc, [{ type: "replaceText", id: "t", cell: [0, 0], from: 0, to: 1, expect: "A", text: "Z" }])
  assert.equal(applyApprovedNoteProposal(state, open([para("a", "A")]).doc, plan).accepted.length, 0)
  for (const word of samples) for (const key of ["before", "after", "inside"]) {
    const original = open([para("a", word), para("b", "Middle"), para("c", "End")])
    const move = propose(original.doc, [{ type: "move", ids: ["a"], place: { [key]: "c" } }])
    assert.deepEqual(acceptNoteProposal(original, move).accepted, ["h1"])
    move.hunks[0].base.c = ""
    const reopened = acceptNoteProposal(original, JSON.parse(JSON.stringify(move)))
    assert.equal(reopened.transaction, null)
    assert.equal(reopened.conflicts[0].reason, "block-changed")
    const start = open([para("a", word)])
    const saved = propose(start.doc, [{ type: "insert", place: { [key]: "a" }, blocks: [para("new", "Add")] }])
    assert.deepEqual(acceptNoteProposal(start, saved).accepted, ["h1"])
    saved.hunks[0].base = { a: "" }
    const result = acceptNoteProposal(start, saved)
    assert.equal(result.transaction, null)
    assert.equal(result.conflicts[0].reason, "block-changed")
  }
  const insert = propose(state.doc, [{ type: "insert", place: { after: "t" }, blocks: [para("new", "Add")] }])
  for (const base of [{}, { t: "" }]) {
    insert.hunks[0].base = base
    assert.equal(applyApprovedNoteProposal(state, state.doc, insert).accepted.length, 0)
  }
})

test("document keys survive storage, formatting, updates and approval as own data", async () => {
  const { noteSelectionFormatSources } = await import("../dist/auto-format.js")
  const key = "__proto__", extra = { [key]: { value: 1 } }
  const blocks = [para(key, [{ type: "text", text: "First", styles: extra }], { ...extra, props: extra }), para("constructor", "Second")]
  const session = createNoteSession({ ...extra, format: "open-note-editor/note", schemaVersion: 1, blocks })
  const file = session.toFile()
  for (const record of [file, file.blocks[0], file.blocks[0].props, file.blocks[0].content[0].styles]) {
    assert.ok(Object.hasOwn(record, key))
    assert.deepEqual(record[key], extra[key])
  }
  const state = session.state
  const selection = noteSelectionFormatSources(state.doc, 4, at(state.doc, "constructor") + 4)
  assert.ok(Object.hasOwn(selection.partialBlocks, key))
  const plan = propose(state.doc, [{ type: "remove", ids: [key] }])
  const updated = edit(state, { type: "update", id: key, props: { [key]: { value: 2 } } })
  assert.deepEqual(noteBlocks(updated.doc)[0].props[key], { value: 2 })
  assert.equal(applyApprovedNoteProposal(updated, state.doc, plan).transaction, null)
})

test("streamed insertion anchors still refer to the first read", () => {
  const start = open([para("a", "Old"), para("b", "Other")])
  const first = extendNoteProposal(createNoteProposal({ id: "plan", author }), start.doc, [type("b")])
  const state = edit(start, type("a"))
  const plan = finishNoteProposal(extendNoteProposal(first, state.doc, [
    { type: "insert", place: { after: "a" }, blocks: [para("c", "Add")] },
  ]))
  assert.deepEqual(outcomes(applyApprovedNoteProposal(state, start.doc, plan)), { h1: "applied", h2: "changed" })
})

test("approval includes marks on the entire block body", () => {
  const { doc } = open([para("a", "Old")])
  const base = doc.type.schema
  const schema = new Schema({ nodes: base.spec.nodes.update("blockContainer", { ...base.nodes.blockContainer.spec, marks: "_" }), marks: base.spec.marks })
  const start = EditorState.create({ doc: schema.nodeFromJSON(doc.toJSON()) })
  const plan = propose(start.doc, [{ type: "remove", ids: ["a"] }])
  const state = start.apply(start.tr.addNodeMark(2, start.schema.marks.bold.create()))
  assert.deepEqual(outcomes(applyApprovedNoteProposal(state, start.doc, plan)), { h1: "changed" })
})

const samples = ["A", "cedar", "two words", "42", "🌿", "café", "e\u0301", "x-y", "oak!", "pond", "1234", "red"]
const remove = id => ({ type: "remove", ids: [id] })
const stream = (doc, op) => extendNoteProposal(createNoteProposal({ id: "stream", author }), doc, [op])
const table = word => ({ id: "t", type: "table", content: { type: "tableContent", rows: [{ cells: ["A", "B"] }, { cells: ["C", word] }] } })
const cellEdit = (i, expect, text) => ({ type: "replaceText", id: "t", cell: [i, i], from: 0, to: expect.length, expect, text })
const baseSchema = open([para("a", "a")]).schema
const container = baseSchema.nodes.blockContainer.spec
const shaded = new Schema({ marks: baseSchema.spec.marks, nodes: baseSchema.spec.nodes.update("blockContainer",
  { ...container, attrs: { ...container.attrs, shade: { default: "blue" } } }) })
Object.assign(shaded.cached, baseSchema.cached)
const custom = blocks => EditorState.create({ doc: shaded.nodeFromJSON(open(blocks).doc.toJSON()) })

test("streamed parent removals use the first read", () => {
  for (const word of samples) {
    const start = open([para("p", word, { children: [para("c", "child")] }), para("k", "keep")])
    const first = stream(start.doc, type("c"))
    for (const state of [start, start.apply(start.tr.insertText("new", 3))]) {
      const plan = extendNoteProposal(first, state.doc, [remove("p")])
      const result = applyApprovedNoteProposal(state, start.doc, plan)
      assert.deepEqual(result.accepted, state === start ? ["h1", "h2"] : ["h1"])
      assert.equal(result.transaction.doc.textContent, state === start ? "keep" : "new" + word + "childkeep")
    }
  }
})

test("streams refuse unseen blocks", () => {
  for (const word of samples) {
    const start = open([para("k", "keep"), para("old", word)])
    const first = stream(start.doc, type("k"))
    const live = edit(start, { type: "insert", place: { at: "end" }, blocks: [para("new", word)] })
    assert.equal(extendNoteProposal(first, live.doc, [remove("old")]).hunks.length, 2)
    assert.throws(() => extendNoteProposal(first, live.doc, [remove("new")]), { code: "block-missing" })
    assert.equal(applyApprovedNoteProposal(live, start.doc, propose(live.doc, [remove("new")])).transaction, null)
  }
})

test("container attributes guard removal", () => {
  for (const word of samples) {
    const start = custom([para("p", word), para("k", "keep")])
    const plan = propose(start.doc, [remove("p")])
    assert.equal(applyApprovedNoteProposal(start, start.doc, plan).transaction.doc.textContent, "keep")
    const live = start.apply(start.tr.setNodeAttribute(1, "shade", word))
    assert.ok(applyApprovedNoteProposal(live, start.doc, plan).transaction === null)
  }
})

test("partial cell approvals commute", () => {
  for (const word of samples) for (const order of [["h1", "h2"], ["h2", "h1"]]) {
    const start = open([table(word)])
    const plan = propose(start.doc, [cellEdit(0, "A", "Z"), cellEdit(1, word, "Q")])
    const first = applyApprovedNoteProposal(start, start.doc, plan, order.slice(0, 1))
    const live = start.apply(first.transaction)
    const rest = applyApprovedNoteProposal(live, start.doc, structuredClone(first.proposal), order.slice(1))
    assert.equal(rest.transaction?.doc.textContent ?? live.doc.textContent, "ZBCQ")
    const changed = edit(live, { ...cellEdit(0, "B", "other"), cell: [0, 1] })
    const remaining = applyApprovedNoteProposal(changed, start.doc, first.proposal, order.slice(1))
    if (order[1] === "h2") assert.equal(remaining.transaction, null)
    else {
      assert.equal(remaining.transaction?.doc.textContent, "ZotherCQ")
      const touched = edit(changed, cellEdit(0, "A", "external"))
      assert.equal(applyApprovedNoteProposal(touched, start.doc, first.proposal, ["h1"]).transaction, null)
    }
  }
})

test("table anchors depend on cell edits", () => {
  for (const word of samples) for (const side of ["before", "after"]) {
    const start = open([table(word)])
    const plan = propose(start.doc, [cellEdit(1, word, "Go"), { type: "insert", place: { [side]: "t" }, blocks: [para("f", "Fly")] }])
    assert.equal(applyApprovedNoteProposal(start, start.doc, plan).transaction.doc.textContent, side === "after" ? "ABCGoFly" : "FlyABCGo")
    assert.deepEqual(plan.hunks[1].needs, ["h1"])
    assert.equal(applyApprovedNoteProposal(start, start.doc, plan, ["h2"]).transaction, null)
  }
})

test("format outcomes skip unchanged segments but keep sibling positions", () => {
  for (const [i, word] of samples.entries()) {
    const blocks = [para("a", word), para("b", "Middle"), para("c", "Last")]
    const start = open(blocks)
    const id = i % 2 ? "c" : "a"
    const moved = edit(start, { type: "move", ids: [id], place: i % 2 ? { before: "a" } : { after: "c" } })
    for (const scoped of [false, true]) {
      const plan = { blocks: blocks.filter(b => !scoped || b.id === id).map(b => ({
        id: b.id, segments: [{ text: b.content, kind: b.id === id ? "bulletListItem" : "paragraph" }],
      })) }
      const options = scoped ? { blockIds: [id] } : {}
      for (const [state, outcome] of [[moved, "moved"], [edit(start, type("b")), "applied"]]) {
        const result = createApprovedNoteFormat(state, start.doc, plan, options)
        assert.deepEqual(result.outcomes, [{ blockId: id, hunkId: "h1", outcome }])
        assert.equal(result.transaction.doc.textContent, state.doc.textContent)
        assert.deepEqual(kinds(result.transaction.doc)[id], ["bulletListItem"])
      }
    }
  }
  for (const word of samples) {
    const start = open([para("a", word), para("b", "Body")])
    const plan = { blocks: [{ id: "a", segments: [{ text: word, kind: "paragraph" }] }, { id: "b", segments: [{ text: "Body", kind: "bulletListItem" }] }] }
    for (const state of [start, edit(start, { type: "insert", place: { at: "start" }, blocks: [para("extra", "Extra")] })]) {
      assert.deepEqual(createApprovedNoteFormat(state, start.doc, plan).outcomes, [{ blockId: "b", hunkId: "h1", outcome: "applied" }])
    }
  }
})

// The model holds ordinary strings, a container color and the dependency graph.
// No expected value comes from the simulated document or the returned proposal.
function partialRound(random, round) {
  const pick = () => samples[random(samples.length)]
  const parent = pick(), child = pick(), word = pick(), tail = pick()
  const start = custom([para("p", parent, { children: [para("c", child)] }), table(word), para("k", tail)])
  const ops = [
    { type: "replaceText", id: "c", from: 0, to: child.length, expect: child, text: "kid" },
    cellEdit(0, "A", "Z"), cellEdit(1, word, "Q"), remove("p"),
    { type: "insert", place: { after: "t" }, blocks: [para("f", "Fly")] },
  ]
  const change = ["p", "c", "t", "k"][random(4)], color = random(2)
  let proposal = stream(start.doc, ops[0])
  const pos = at(start.doc, change)
  let state = start.apply(color || change === "t" ? start.tr.setNodeAttribute(pos, "shade", "shade" + round) : start.tr.insertText("+", pos + 2))
  for (const op of ops.slice(1)) proposal = extendNoteProposal(proposal, state.doc, [op])
  const order = [0, 1, 2, 3, 4], done = new Set()
  const dependencies = [[], [], [], [0], [1, 2]]
  const invalid = [change === "c", false, false, change === "p" || change === "c", change === "t"]
  const prefix = id => !color && change === id ? "+" : ""
  let extra = 0, missing = 0
  while (order.length) {
    // Alternate dependency-first reviews with arbitrary orders, including blocked edits.
    const available = round % 2 ? order : order.filter(i => dependencies[i].every(j => !order.includes(j)))
    const i = available[random(available.length)]
    order.splice(order.indexOf(i), 1)
    const result = applyApprovedNoteProposal(state, start.doc, proposal, ["h" + (i + 1)])
    const allowed = !invalid[i] && dependencies[i].every(j => done.has(j))
    if (allowed) done.add(i)
    if (result.accepted.length && !allowed) extra++
    if (!result.accepted.length && allowed) missing++
    if (result.transaction) state = state.apply(result.transaction)
    proposal = result.proposal
    const expected = (done.has(3) ? "" : prefix("p") + parent + (done.has(0) ? "kid" : prefix("c") + child))
      + (done.has(1) ? "Z" : "A") + "BC" + (done.has(2) ? "Q" : word) + (done.has(4) ? "Fly" : "") + prefix("k") + tail
    assert.equal(state.doc.textContent, expected, "partial round " + round)
  }
  return [extra, missing]
}

test("a mismatched ledger payload cannot explain an external table edit", () => {
  for (const word of samples) {
    const start = open([table(word), para("p", "Old"), para("k", "Keep")], [createNoteOperationLedger({ strict: { documentId: "note" } })])
    const prior = applyApprovedNoteProposal(start, start.doc, propose(start.doc, [type("p")]))
    const change = cellEdit(1, word, "edited")
    const live = edit(start.apply(prior.transaction), change)
    const plan = propose(start.doc, [change, cellEdit(0, "A", "Z"), type("k")])
    const result = applyApprovedNoteProposal(live, start.doc, plan)
    assert.equal(result.refused[0].reason, "payload-mismatch")
    assert.equal(result.transaction.doc.textContent, "ZBCeditedOldKeep")
    assert.deepEqual(result.accepted, ["h2", "h3"])
    const dependent = propose(start.doc, [change, cellEdit(1, "edited", "next"), type("k")])
    const blocked = applyApprovedNoteProposal(live, start.doc, dependent)
    assert.equal(blocked.transaction.doc.textContent, "ABCeditedOldKeep")
    assert.deepEqual(blocked.accepted, ["h3"])

    // An unverified edit cannot advance its own cell, but leaves unrelated cells available.
    const header = { ...cellEdit(0, "B", "header"), cell: [0, 1] }
    const cells = propose(start.doc, [change, header, cellEdit(0, "A", "Z")])
    const partial = applyApprovedNoteProposal(start, start.doc, cells, ["h1", "h2"])
    const peer = start.apply(prior.transaction)
    const matching = applyApprovedNoteProposal(peer, start.doc, cells, ["h2"])
    const external = edit(peer.apply(matching.transaction), change)
    const remaining = applyApprovedNoteProposal(external, start.doc, structuredClone(partial.proposal), ["h3"])
    assert.deepEqual(outcomes(remaining), { h3: "applied" })
    assert.equal(remaining.transaction.doc.textContent, "ZheaderCeditedOldKeep")
    const chain = propose(start.doc, [change, header, cellEdit(1, "edited", "next")])
    const saved = applyApprovedNoteProposal(start, start.doc, chain, ["h1", "h2"]).proposal
    const refused = applyApprovedNoteProposal(external, start.doc, saved, ["h3"])
    assert.deepEqual(outcomes(refused), { h3: "changed" })
    assert.equal(refused.transaction, null)
  }
})

test("evicted prerequisites never replay on a missing block", () => {
  for (const word of samples) for (const strict of [undefined, { documentId: "note" }]) {
    const start = open([para("p", "Start")], [createNoteOperationLedger({ limit: 1, strict })])
    const plan = propose(start.doc, [{ type: "insert", place: { at: "end" }, blocks: [para("x", word)] }, type("x")])
    const first = applyApprovedNoteProposal(start, start.doc, plan, ["h1"])
    const inserted = start.apply(first.transaction)
    const second = applyApprovedNoteProposal(inserted, start.doc, structuredClone(first.proposal), ["h2"])
    const live = inserted.apply(second.transaction)
    const other = propose(live.doc, [type("p")], "other")
    const evicted = live.apply(applyApprovedNoteProposal(live, live.doc, other).transaction)
    for (const [state, outcome] of [[live, "changed"], [edit(live, type("x", "paragraph")), "changed"],
      [live.apply(live.tr.insertText("!", at(live.doc, "x") + 2)), "changed"], [evicted, "changed"], [edit(evicted, type("x", "paragraph")), "changed"]]) {
      const result = applyApprovedNoteProposal(state, start.doc, structuredClone(plan), ["h2"])
      assert.deepEqual(outcomes(result), { h2: outcome })
      assert.equal(result.transaction, null)
    }
  }
})

test("cell approvals follow their own row and column label edits in either order", () => {
  // Undo restores the original labels even though the operation stays recorded.
  const failures = []
  for (const [i, word] of samples.entries()) for (const cell of [[0, 1], [1, 0]]) {
    const grid = table(word)
    const label = "Total " + word
    grid.content.rows[cell[0]].cells[cell[1]] = label
    const rename = { ...cellEdit(0, label, ["Updated", "Total", ""][i % 3]), cell }
    const start = open([grid], [history(), createNoteOperationLedger()])
    const plan = propose(start.doc, [cellEdit(1, word, "Paid"), rename])
    const first = acceptNoteProposal(start, plan, ["h2"])
    const restored = undone(start.apply(first.transaction))
    assert.ok(restored.doc.eq(start.doc))
    const expected = (cell[0] ? "AB" + label : "A" + label + "C") + "Paid"
    for (const proposal of [plan, first.proposal]) {
      const preview = previewNoteProposal(restored, proposal, ["h1"])
      const accepted = acceptNoteProposal(restored, proposal, ["h1"])
      const approved = applyApprovedNoteProposal(restored, start.doc, proposal, ["h1"])
      for (const [action, result] of Object.entries({ preview, accepted, approved })) {
        if ((result.doc ?? result.transaction?.doc)?.textContent !== expected)
          failures.push([word, cell, proposal === plan, action, result.conflicts[0]?.reason])
      }
    }
  }
  assert.deepEqual(failures, [])

  // Undo only the second of two label approvals. The first still identifies the same cell.
  for (const replacement of ["Row", ""]) {
    const start = open([table("D")], [history(), createNoteOperationLedger()])
    const plan = propose(start.doc, [cellEdit(1, "D", "Paid"),
      { ...cellEdit(0, "B", "Total"), cell: [0, 1] }, { ...cellEdit(0, "C", replacement), cell: [1, 0] }])
    const first = applyApprovedNoteProposal(start, start.doc, plan, ["h2"])
    const renamed = start.apply(first.transaction)
    const second = applyApprovedNoteProposal(renamed, start.doc, first.proposal, ["h3"])
    const live = undone(renamed.apply(second.transaction))
    assert.equal(live.doc.textContent, "ATotalCD")
    const saved = JSON.parse(JSON.stringify(second.proposal))
    // Only label text identifies a cell. A bold label must still match after one or both undos.
    for (const state of [live, undone(live)]) for (const bold of [false, true]) {
      let label
      state.doc.descendants((node, pos) => { if (node.isText && node.text === "C") label = pos })
      const current = bold ? state.apply(state.tr.addMark(label, label + 1, state.schema.marks.bold.create())) : state
      for (const result of [acceptNoteProposal(current, saved, ["h1"]), applyApprovedNoteProposal(current, start.doc, saved, ["h1"])]) {
        assert.deepEqual(result.accepted, ["h1"])
        assert.equal(result.transaction.doc.textContent, state === live ? "ATotalCPaid" : "ABCPaid")
        assert.equal(result.transaction.doc.nodeAt(label).marks.length, Number(bold))
        assert.ok(undone(current.apply(result.transaction)).doc.eq(current.doc))
      }
    }
    const changed = edit(live, { ...cellEdit(0, "C", "Peer"), cell: [1, 0] })
    assert.deepEqual(outcomes(applyApprovedNoteProposal(changed, start.doc, saved, ["h1"])), { h1: "changed" })
  }

  // The final rename shortens the label to a prefix. Undo restores the intermediate label.
  const original = open([table("D")])
  const chain = propose(original.doc, [cellEdit(1, "D", "Paid"),
    { ...cellEdit(0, "C", "Cash"), cell: [1, 0] }, { ...cellEdit(0, "Cash", "C"), cell: [1, 0] }])
  const one = acceptNoteProposal(original, chain, ["h2"]), mid = original.apply(one.transaction)
  const two = acceptNoteProposal(mid, one.proposal, ["h3"]), restored = undone(mid.apply(two.transaction))
  const remaining = applyApprovedNoteProposal(restored, original.doc, structuredClone(two.proposal), ["h1"])
  assert.equal(remaining.transaction?.doc.textContent, "ABCashPaid")

  // AB → XB → XY. A peer's AY is not an intermediate state of this label.
  const grid = table("D")
  grid.content.rows[0].cells[1] = "AB"
  const base = open([grid])
  const label = (from, expect, text) => ({ ...cellEdit(0, expect, text), cell: [0, 1], from, to: from + 1 })
  const renamed = propose(base.doc, [cellEdit(1, "D", "Paid"), label(0, "A", "X"), label(1, "B", "Y")])
  const both = acceptNoteProposal(base, renamed, ["h2", "h3"])
  for (const change of [label(0, "X", "A"), label(1, "Y", "Z")]) {
    const peer = edit(base.apply(both.transaction), change)
    assert.equal(acceptNoteProposal(peer, both.proposal, ["h1"]).transaction, null)
    assert.deepEqual(outcomes(applyApprovedNoteProposal(peer, base.doc, both.proposal, ["h1"])), { h1: "changed" })
  }

  for (const word of samples) for (const [r, c, label] of [[0, 1, "B"], [1, 0, "C"]]) {
    const start = open([table(word)])
    const plan = propose(start.doc, [cellEdit(1, word, "Q"), { ...cellEdit(0, label, "Z"), cell: [r, c] }])
    for (const [a, b] of [["h1", "h2"], ["h2", "h1"]]) {
      const first = applyApprovedNoteProposal(start, start.doc, plan, [a])
      const live = start.apply(first.transaction)
      const rest = applyApprovedNoteProposal(live, start.doc, structuredClone(first.proposal), [b])
      assert.equal(rest.transaction?.doc.textContent, r ? "ABZQ" : "AZCQ")
      const changed = edit(live, { ...cellEdit(0, a === "h2" ? "Z" : label, "other"), cell: [r, c] })
      assert.equal(applyApprovedNoteProposal(changed, start.doc, first.proposal, [b]).transaction, null)
    }
  }
})

test("heading insertion preserves plan hunk ids across concurrent edits", () => {
  for (const word of samples) {
    const start = open([para("a", word), para("b", "Body")])
    const plan = { blocks: [{ id: "a", segments: [{ text: word, kind: "paragraph", headingBefore: "Section" }] },
      { id: "b", segments: [{ text: "Body", kind: "bulletListItem" }] }] }
    for (const state of [edit(start, type("b")), start]) {
      const result = createApprovedNoteFormat(state, start.doc, plan)
      assert.equal(result.transaction.doc.textContent, "Section" + word + "Body")
      assert.deepEqual(result.outcomes, [{ blockId: "a", hunkId: "h1", outcome: "applied" },
        { blockId: "b", hunkId: "h2", outcome: state === start ? "applied" : "changed" }])
    }
  }
})

function checkOrders(blocks, operations, expected, independent = false) {
  for (const strict of [undefined, { documentId: "note" }]) {
    const start = open(blocks, [createNoteOperationLedger({ strict })])
    const plan = propose(start.doc, operations)
    for (const original of [true, false]) for (const order of [[["h1", "h2"]], [["h1"], ["h2"]], [["h2"], ["h1"]]]) {
      let state = start, current = plan
      for (const ids of order) {
        const result = applyApprovedNoteProposal(state, start.doc, structuredClone(original ? plan : current), ids)
        if (!independent && state === start && ids[0] === "h2") {
          assert.deepEqual(outcomes(result), { h2: "changed" })
          assert.equal(result.transaction, null)
          continue
        }
        assert.deepEqual(result.accepted, ids, JSON.stringify(result.outcomes))
        state = state.apply(result.transaction)
        current = result.proposal
      }
      const blocked = !independent && order[0][0] === "h2"
      assert.equal(state.doc.textContent, expected[blocked ? 0 : 1])
    }
  }
}

test("a return to the original value needs its predecessor and is never a fresh duplicate", () => {
  for (const word of [...samples, "Tuesday 10"]) {
    const replace = (expect, text) => ({ type: "replaceText", id: "p", from: 0, to: expect.length, expect, text })
    checkOrders([para("p", word)], [replace(word, "pending 0"), replace("pending 0", word)], ["pending 0", word])
  }
})

// A reviewer can read either the original note or the note after an unrelated approval.
function checkIndependentCellReads() {
  const failures = []
  for (const word of samples) for (const strict of [undefined, { documentId: "note" }]) {
    const start = open([para("p", "Old"), table(word)], [createNoteOperationLedger({ strict })])
    for (const [op, prefix] of [
      [remove("p"), ""],
      [{ type: "insert", place: { before: "p" }, blocks: [para("added", word)] }, word + "Old"],
      [{ type: "replaceText", id: "p", from: 0, to: 3, expect: "Old", text: word }, word],
    ]) {
      const label = { ...cellEdit(0, "B", "Balance"), cell: [0, 1] }
      const batch = propose(start.doc, [op, label, cellEdit(1, word, "Paid")])
      const prior = acceptNoteProposal(start, batch, ["h1"])
      const updated = start.apply(prior.transaction)
      for (const read of [start.doc, updated.doc]) {
        const approve = state => applyApprovedNoteProposal(state, read, structuredClone(prior.proposal), ["h2", "h3"])
        const result = approve(updated)
        if (result.transaction?.doc.textContent !== prefix + "ABalanceCPaid")
          failures.push([op.type, word, !!strict, read === updated.doc, outcomes(result)])
        const peer = edit(updated, cellEdit(1, word, "Peer"))
        assert.equal(outcomes(approve(peer)).h3, "changed")
      }
      for (const firstOp of [op, { ...cellEdit(0, "C", "Cash"), cell: [1, 0] }]) {
        for (const reverse of [false, true]) {
          const staged = propose(start.doc, [...(reverse ? [label, firstOp] : [firstOp, label]), cellEdit(1, word, "Paid")])
          const one = acceptNoteProposal(start, staged, [reverse ? "h2" : "h1"])
          const mid = start.apply(one.transaction)
          const two = applyApprovedNoteProposal(mid, mid.doc, one.proposal, [reverse ? "h1" : "h2"])
          const latest = mid.apply(two.transaction)
          const three = applyApprovedNoteProposal(latest, mid.doc, structuredClone(two.proposal), ["h3"])
          assert.equal(outcomes(three).h3, "applied", JSON.stringify([firstOp, word, strict]))
          const external = edit(latest, cellEdit(1, word, "Peer"))
          assert.equal(applyApprovedNoteProposal(external, mid.doc, two.proposal, ["h3"]).transaction, null)
        }
      }
      const plan = propose(start.doc, [op, cellEdit(1, word, "Paid")])
      const first = acceptNoteProposal(start, plan, ["h1"])
      const live = start.apply(first.transaction)
      for (const read of [start.doc, live.doc]) {
        const result = applyApprovedNoteProposal(live, read, structuredClone(first.proposal), ["h2"])
        if (outcomes(result).h2 !== "applied" || result.transaction?.doc.textContent !== prefix + "ABCPaid")
          failures.push([op.type, word, !!strict, read === live.doc, outcomes(result).h2])
        const changed = edit(live, cellEdit(1, word, "Peer"))
        assert.equal(applyApprovedNoteProposal(changed, read, first.proposal, ["h2"]).transaction, null)
      }
    }
  }
  assert.equal(failures.length, 0, JSON.stringify(failures))
}

test("cell reads survive unrelated approvals and include approved table insertions, replacements and color updates", () => {
  checkIndependentCellReads()
  for (const word of samples) for (const op of [
    { type: "insert", place: { at: "end" }, blocks: [table(word)] },
    { type: "replace", id: "t", blocks: [table(word)] },
    { type: "update", id: "t", props: { backgroundColor: "red" } },
  ]) {
    const blocks = op.type === "insert" ? [para("p", "")] : [table(op.type === "replace" ? "old" : word)]
    checkOrders(blocks, [op, cellEdit(1, word, "Q")], ["ABC" + word, "ABCQ"])
  }
})

test("independent cell approvals use matching ledger entries in either order", () => {
  for (const word of [...samples, "D"]) for (const [row, col, label, final] of [[0, 0, "A", "ZBCQ"], [0, 1, "B", "AZCQ"], [1, 0, "C", "ABZQ"]]) {
    const labelEdit = { ...cellEdit(0, label, "Z"), cell: [row, col] }
    checkOrders([table(word)], [cellEdit(1, word, "Q"), labelEdit], ["ABCQ", final], true)
    checkOrders([table(word)], [labelEdit, cellEdit(1, word, "Q")], [final.slice(0, 3) + word, final], !row && !col)
  }
})

// A change to the column label requires proof when approving the cell below it.
// The top-left corner is unrelated and needs no such proof.
const priorCells = [
  { initial: "A", prefix: "ZBC", change: (from, to) => cellEdit(0, from, to), independent: true },
  { initial: "B", prefix: "AZC", change: (from, to) => ({ ...cellEdit(0, from, to), cell: [0, 1] }), independent: false },
]

test("only matching payloads prove a prior approval", () => {
  for (const { initial, prefix, change, independent } of priorCells) for (const word of samples) for (const strict of [undefined, { documentId: "note" }]) {
    const start = open([table(word), para("p", "Keep")], [createNoteOperationLedger({ strict })])
    const plan = propose(start.doc, [change(initial, "Z"), cellEdit(1, word, "Q"), type("p")])
    const other = propose(start.doc, [change(initial, "X")])
    const applied = applyApprovedNoteProposal(start, start.doc, other)
    const live = edit(start.apply(applied.transaction), change("X", "Z"))
    const result = applyApprovedNoteProposal(live, start.doc, plan)
    assert.deepEqual(outcomes(result), { h1: "changed", h2: independent ? "applied" : "changed", h3: "applied" })
    assert.equal(result.transaction.doc.textContent, prefix + (independent ? "Q" : word) + "Keep")
  }
})

test("a returned proposal proves prior approvals after reopening an id-only session", () => {
  for (const { initial, prefix, change, independent } of priorCells) for (const word of ["Budget 1", ...samples]) {
    const session = createNoteSession([table(word)])
    const read = session.state.doc
    const plan = propose(read, [change(initial, "Z"), cellEdit(1, word, "paid")])
    const first = applyApprovedNoteProposal(session.state, read, plan, ["h1"])
    session.dispatch(first.transaction)
    const [file, saved] = JSON.parse(JSON.stringify([session.toFile(), first.proposal]))
    const { state } = createNoteSession(file)
    const rest = applyApprovedNoteProposal(state, read, saved, ["h2"])
    assert.deepEqual(outcomes(rest), { h2: "applied" })
    assert.equal(rest.transaction?.doc.textContent, prefix + "paid")
    assert.deepEqual(outcomes(applyApprovedNoteProposal(state, read, saved, ["h1"])), { h1: "duplicate" })
    saved.hunks[0].operation.text = "X"
    for (const unproven of [plan, saved]) {
      const result = applyApprovedNoteProposal(state, read, unproven, ["h1", "h2"])
      assert.deepEqual(outcomes(result), { h1: "changed", h2: independent ? "applied" : "changed" })
      if (independent) assert.equal(result.transaction?.doc.textContent, "ZBCpaid")
      else assert.equal(result.transaction, null)
    }
  }
})

test("a returned proposal retains approved effects after ledger eviction", () => {
  for (const { initial, prefix, change, independent } of priorCells) for (const word of samples) for (const strict of [undefined, { documentId: "note" }]) {
    const start = open([table(word), para("p", "Keep")], [createNoteOperationLedger({ strict, limit: 1 })])
    const plan = propose(start.doc, [change(initial, "Z"), type("p"), cellEdit(1, word, "Q")])
    const first = applyApprovedNoteProposal(start, start.doc, plan, ["h1", "h2"])
    const live = start.apply(first.transaction)
    const rest = applyApprovedNoteProposal(live, start.doc, structuredClone(first.proposal), ["h3"])
    assert.equal(rest.transaction?.doc.textContent, prefix + "QKeep")
    const original = applyApprovedNoteProposal(live, start.doc, plan, ["h1", "h3"])
    assert.deepEqual(outcomes(original), { h1: "changed", h3: independent ? "applied" : "changed" })
    if (independent) assert.equal(original.transaction?.doc.textContent, "ZBCQKeep")
    else assert.equal(original.transaction, null)
  }
})

test("ledger recovery carries all verified effects into the returned proposal", () => {
  for (const { initial, prefix, change, independent } of priorCells) for (const word of samples) for (const strict of [undefined, { documentId: "note" }]) {
    const start = open([table(word), para("p", "Keep")], [createNoteOperationLedger({ strict, limit: 1 })])
    const plan = propose(start.doc, [change(initial, "Z"), type("p"), cellEdit(1, word, "Q")])
    const first = applyApprovedNoteProposal(start, start.doc, plan, ["h1"])
    const live = start.apply(first.transaction)
    const next = applyApprovedNoteProposal(live, start.doc, plan, ["h2"])
    const recovered = JSON.parse(JSON.stringify(next.proposal))
    assert.equal(recovered.hunks[0].status, "accepted")
    const state = live.apply(next.transaction)
    const rest = applyApprovedNoteProposal(state, start.doc, recovered, ["h3"])
    assert.equal(rest.transaction?.doc.textContent, prefix + "QKeep")
    recovered.hunks[0].operation.text = "X"
    const external = edit(state, change("Z", "X"))
    const mismatch = applyApprovedNoteProposal(external, start.doc, recovered, ["h1", "h3"])
    assert.deepEqual(outcomes(mismatch), { h1: "changed", h3: independent ? "applied" : "changed" })
    if (independent) assert.equal(mismatch.transaction?.doc.textContent, "XBCQKeep")
    else assert.equal(mismatch.transaction, null)
  }
})

test("a newly approved table keeps its cell identity across later label edits", () => {
  for (const word of samples) for (const strict of [undefined, { documentId: "note" }]) {
    const start = open([para("p", "")], [createNoteOperationLedger({ strict })])
    const plan = propose(start.doc, [
      { type: "insert", place: { at: "end" }, blocks: [table(word)] },
      cellEdit(1, word, "Q"), { ...cellEdit(0, "B", "Z"), cell: [0, 1] },
    ])
    const first = applyApprovedNoteProposal(start, start.doc, plan, ["h1", "h3"])
    const live = start.apply(first.transaction)
    for (const proposal of [plan, first.proposal]) {
      const result = applyApprovedNoteProposal(live, start.doc, structuredClone(proposal), ["h2"])
      assert.equal(result.transaction?.doc.textContent, "AZCQ")
      const external = edit(live, { ...cellEdit(0, "Z", "other"), cell: [0, 1] })
      assert.equal(applyApprovedNoteProposal(external, start.doc, proposal, ["h2"]).transaction, null)
    }
  }
})

test("direct acceptance proves dependencies for later approval", () => {
  for (const word of samples) for (const next of [
    { type: "replaceText", id: "p", from: 0, to: 3, expect: "One", text: "Two" },
    type("p", "heading"), remove("p"),
  ]) {
    const session = createNoteSession([para("p", word), para("k", "Keep")])
    const read = session.state.doc
    const plan = propose(read, [{ type: "replaceText", id: "p", from: 0, to: word.length, expect: word, text: "One" }, next])
    const first = acceptNoteProposal(session.state, plan, ["h1"])
    session.dispatch(first.transaction)
    for (const [state, proposal] of [[session.state, first.proposal], [session.state, plan], [createNoteSession(session.toFile()).state, first.proposal]]) {
      const result = applyApprovedNoteProposal(state, read, structuredClone(proposal), ["h2"])
      assert.deepEqual(result.accepted, ["h2"], JSON.stringify(result.conflicts))
      assert.equal(result.transaction.doc.textContent, (next.type === "remove" ? "" : next.type === "update" ? "One" : "Two") + "Keep")
      if (next.type === "update") assert.deepEqual(kinds(result.transaction.doc).p, ["heading"])
    }
  }
  // An original proposal can recover the earlier proof before the session is saved.
  for (const word of samples) {
    const session = createNoteSession([para("p", word)])
    const read = session.state.doc
    const replace = (expect, text) => ({ type: "replaceText", id: "p", from: 0, to: expect.length, expect, text })
    const plan = propose(read, [replace(word, "One"), replace("One", word), replace(word, "Done")])
    session.dispatch(acceptNoteProposal(session.state, plan, ["h1"]).transaction)
    const second = acceptNoteProposal(session.state, plan, ["h2"])
    session.dispatch(second.transaction)
    const reopened = createNoteSession(session.toFile())
    const last = applyApprovedNoteProposal(reopened.state, read, structuredClone(second.proposal), ["h3"])
    assert.equal(last.transaction?.doc.textContent, "Done")
  }
})

test("unchanged whole-note plans still clean up empty paragraphs", () => {
  for (const word of samples) for (const count of [1, 2, 3, 0]) {
    const blocks = [para("p", word), para("k", "Review")]
    const plan = { blocks: blocks.map(({ id, content }) => ({ id, segments: [{ text: content, kind: "paragraph" }] })) }
    const state = open([blocks[0], ...Array.from({ length: count }, (_, i) => para("space" + i, "")), blocks[1]])
    const result = createApprovedNoteFormat(state, state.doc, plan)
    if (!count) assert.equal(result, null)
    else {
      assert.deepEqual(result?.transaction.doc.firstChild.children.map(node => node.attrs.id), ["p", "k"])
      assert.equal(result.transaction.doc.textContent, word + "Review")
    }
  }
})

test("three cell edits follow their own labels in every acceptance and approval order", () => {
  const orders = [[2, 0, 1], [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 1, 0]]
  for (const word of samples) {
    const start = createNoteSession([table(word)]).state
    const plan = propose(start.doc, [
      { ...cellEdit(0, "C", "Bergen"), cell: [1, 0] }, cellEdit(1, word, "Paid"),
      { ...cellEdit(0, "B", "Total"), cell: [0, 1] },
    ])
    for (const order of orders) for (const cuts of [1, 3, 2, 0]) for (const original of [true, false]) {
      const groups = [[]]
      order.forEach((index, i) => {
        if (i && (cuts & (1 << (i - 1)))) groups.push([])
        groups.at(-1).push(index)
      })
      for (let mask = 0; mask < 1 << groups.length; mask++) {
        let state = start, current = plan
        const cells = ["A", "B", "C", word]
        for (const [i, group] of groups.entries()) {
          const ids = group.map(index => "h" + (index + 1))
          const proposal = structuredClone(original ? plan : current)
          const result = mask & (1 << i) ? acceptNoteProposal(state, proposal, ids)
            : applyApprovedNoteProposal(state, start.doc, proposal, ids)
          // The value reads the row label. The later column rename is independent.
          for (const index of group.toSorted()) {
            if (index === 0) cells[2] = "Bergen"
            if (index === 1 && cells[2] === "Bergen") cells[3] = "Paid"
            if (index === 2) cells[1] = "Total"
          }
          if (result.transaction) state = state.apply(result.transaction)
          current = result.proposal
          assert.equal(state.doc.textContent, cells.join(""), JSON.stringify({ groups, mask, original, i }))
        }
      }
    }
  }
})

test("paragraph hunk pairs compare nested properties independently of key order", () => {
  const kinds = ["update", "insert", "replace", "move", "remove"]
  const failures = []
  for (const first of kinds) for (const second of [...kinds, "replaceText"]) {
    const props = { owner: "ops", due: 4 }
    const block = (id, n) => para(id, "Old", { props: n === 0 ? { zone: 3, area: 1 } : n === 1 ? props : { owner: "team", due: [{ z: n, a: true }] } })
    const blocks = [para("a", "A"), para("b", "B")]
    if (first !== "insert") blocks.splice(1, 0, block("p", 0))
    const start = open(blocks, [createNoteOperationLedger()])
    const model = blocks.slice()
    const operations = [first, second].map((type, i) => {
      const index = model.findIndex(b => b.id === "p")
      const next = block("p", i + 1)
      if (type === "insert") {
        const place = index < 0 ? { after: "a" } : { after: "p" }
        if (index >= 0) next.id = "q"
        model.splice(index < 0 ? 1 : index + 1, 0, next)
        return { type, place, blocks: [next] }
      }
      if (type === "move") {
        if (index >= 0) model.splice(i ? 0 : 2, 0, ...model.splice(index, 1))
        return { type, ids: ["p"], place: { at: i ? "start" : "end" } }
      }
      if (type === "remove") {
        if (index >= 0) model.splice(index, 1)
        return { type, ids: ["p"] }
      }
      if (type === "replaceText") {
        if (index >= 0) model[index] = { ...model[index], content: "New" }
        return { type, id: "p", from: 0, to: 3, expect: "Old", text: "New" }
      }
      if (index >= 0) model[index] = next
      return type === "update" ? { type, id: "p", props: next.props } : { type, id: "p", blocks: [next] }
    })
    if (first === "remove" && second !== "insert") {
      assert.throws(() => propose(start.doc, operations), { code: "block-missing" })
      continue
    }
    const plan = propose(start.doc, operations)
    for (const mode of ["batch", "original", "returned"]) {
      let state = start, current = plan
      const accepted = []
      for (const ids of mode === "batch" ? [["h1", "h2"]] : [["h1"], ["h2"]]) {
        const result = applyApprovedNoteProposal(state, start.doc, JSON.parse(JSON.stringify(current)), ids)
        accepted.push(...result.accepted)
        if (result.transaction) state = state.apply(result.transaction)
        if (mode === "returned") current = result.proposal
      }
      if (accepted.length !== 2) failures.push([first, second, mode, state.doc.textContent])
      else assert.deepEqual(noteBlocks(state.doc).map(b => [b.id, b.content[0].text, b.props.owner, b.props.due]),
        model.map(b => [b.id, b.content, b.props?.owner, b.props?.due]))
    }
  }
  assert.deepEqual(failures, [])
})

test("stored and live blocks agree on reordered keys but distinguish changed data", () => {
  checkSavedFingerprints()
  for (const word of samples) {
    const block = data => para("p", [{ type: "text", text: word, styles: { extra: data } }], { props: { extra: [data] } })
    const start = open([block({ z: word, a: 1 })])
    const plan = propose(start.doc, [{ type: "remove", ids: ["p"] }])
    const live = open([block({ a: 1, z: word })])
    assert.deepEqual(outcomes(applyApprovedNoteProposal(live, start.doc, plan)), { h1: "applied" })
    const format = { blocks: [{ id: "p", segments: [{ text: word, kind: "bulletListItem" }] }] }
    assert.equal(createApprovedNoteFormat(live, start.doc, format).outcomes[0].outcome, "applied")
    const changed = open([block({ a: 2, z: word })])
    assert.deepEqual(outcomes(applyApprovedNoteProposal(changed, start.doc, plan)), { h1: "changed" })
  }
})

// Frozen version 1 bases from the build that kept schema JSON strings in their original key order.
function checkSavedFingerprints() {
  const styled = [{ type: "text", text: "Hi", styles: { extra: { z: 1, a: 2 } } }]
  const cases = [
    ["yybptwe8xl", {}], ["1aghbmcnxav", { owner: "ops" }],
    ["1q8dsfp412r", { meta: { account: 1, region: "west" } }], ["1wn0mev06va", { tags: ["a", "b"] }],
    ["791p73u1vq", { meta: { region: "west", account: 1 } }], ["5l7f6mfbp6", { zone: 3, area: 1 }],
    ["fmmn34f7o0", { tags: [{ z: true, a: null }] }], ["10zpylbrt1v", { data: { inner: { y: 2, x: 0 } } }],
    ["15qojtzjxjj", { title: "Hi", count: 0 }], ["5x1hamaj8l", { z: [], a: {} }],
    ["1iehlfdsvb1", { items: [{ β: 2, a: 1 }] }], ["1zracvt2q0v", { owner: "ops", due: [1, 2] }],
  ].map(([base, props]) => [base, para("p", "Hi", { props })])
  cases.push(
    ["2ga17n4wg9v", para("p", styled)],
    ["1oel0ezmpsu", para("p", "Hi", { children: [para("child", "Child", { props: { z: 1, a: 2 } })] })],
    ["obngp1wsud", { id: "c", type: "chart", props: { series: [1, 2, 3] }, content: "Sales", dueDate: "2030-01-01" }],
    ["z1aaa525zq.1sbvthb8l93", table(styled)],
  )
  const failures = []
  for (const [base, block] of cases) {
    const { id } = block
    const session = createNoteSession([block, para("k", "Keep")])
    const restored = createNoteSession(JSON.parse(JSON.stringify(session.toFile())))
    const ops = id === "t" ? [cellEdit(1, "Hi", "Go")] : [{ type: "move", ids: [id], place: { at: "end" } }]
    if (id === "p" && !block.children) ops.push({ type: "remove", ids: [id] }, { type: "update", id, props: { textColor: "red" } })
    for (const op of ops) {
      const plan = {
        version: 1, id: "plan", author, sources: [], status: "ready",
        hunks: [{ id: "h1", operation: op, base: { [id]: base }, needs: [], open: false, status: "pending" }],
      }
      if (op.type === "move") {
        const moved = relocateNoteHunk(restored.state.doc, plan, "h1", { after: "k" })
        if (moved.status !== "relocated") failures.push([base, "relocate", moved.reason])
        else assert.deepEqual(acceptNoteProposal(restored.state, moved.proposal).accepted, ["h1"])
        const changed = open([{ ...block, props: { ...block.props, revised: true } }, para("k", "Keep")])
        assert.equal(relocateNoteHunk(changed.doc, plan, "h1", { after: "k" }).reason, "text-changed")

        // The saved move read the result of the first operation in its original key order.
        if (block.props && id === "p") for (const first of [
          { type: "update", id, props: block.props },
          { type: "replace", id, blocks: [block] },
          { type: "insert", place: { at: "start" }, blocks: [block] },
        ]) {
          const initial = first.type === "insert" ? [] : [para(id, "Hi")]
          const { state } = createNoteSession([...initial, para("k", "Keep")])
          const chain = propose(state.doc, [first, op])
          chain.hunks[1].base = { [id]: base }
          const result = applyApprovedNoteProposal(state, state.doc, chain)
          if (result.accepted.length !== 2) failures.push([base, first.type, result.conflicts[0]?.reason])
          else assert.equal(result.transaction.doc.textContent, "KeepHi")
        }
      }
      if (id === "p") {
        const changed = open([{ ...block, props: { ...block.props, revised: true } }, para("k", "Keep")])
        assert.equal(acceptNoteProposal(changed, plan).conflicts[0].reason, "block-changed")
      }
      for (const { state } of [session, restored]) {
        const expected = edit(state, op).doc
        for (const result of [acceptNoteProposal(state, plan), applyApprovedNoteProposal(state, session.state.doc, plan)]) {
          if (!result.transaction?.doc.eq(expected)) failures.push([base, op.type, result.conflicts])
          else assert.deepEqual(result.accepted, ["h1"])
        }
      }
    }
  }
  assert.deepEqual(failures, [])
}
