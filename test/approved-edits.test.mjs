// "Approve once is enough": what happens to approved edits when the note changes before they are applied.
import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { history, undo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { createApprovedNoteFormat, leftBlocksMessage } from "../dist/approved-format.js"
import {
  acceptNoteProposal, applyApprovedNoteProposal, applyNoteOperations, createNoteFormatProposal, createNoteOperationLedger, createNoteProposal,
  extendNoteProposal, finishNoteProposal, noteBlocks, openNote,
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
    ...Array(5).fill("applied"), ...Array(3).fill("moved"), "applied", "applied", "duplicate", "duplicate", "deleted", "deleted",
    ...Array(5).fill("changed"), "duplicate",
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

test("ledgerless replace retries stay duplicates, strict-ledger judging is not skipped, and unrelated anchor children do not block a move", () => {
  // Without a ledger, retrying a multi-block replace with the original pending proposal is a duplicate via hasOperationBlocks.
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
  assert.deepEqual(retry.conflicts, [])
  assert.deepEqual(outcomes(retry), { h1: "duplicate" })
  assert.equal(retry.proposal.hunks[0].status, "accepted")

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

test("random edits between the approval and the apply (1,000 rounds): the record of the edits gives every outcome", () => {
  let seed = 7
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 0x100000000 * n) }
  const rounds = Math.min(10_000, Number(process.env.NOTE_TEST_ROUNDS) || 1_000)
  for (let round = 0; round < rounds; round++) {
    const blocks = Array.from({ length: 6 }, (_, i) => para(`b${i}`, `Text ${i} of round ${round}.`)), start = open(blocks), read = start.doc
    const proposal = propose(read, blocks.map(({ id }) => type(id))), truth = {}
    let state = start
    // One edit for each of three blocks. No edit makes the outcome of another block uncertain.
    for (const i of new Set([random(6), random(6), random(6)])) {
      const id = `b${i}`
      const [outcome, ...operations] = [
        ["changed", { type: "replaceText", id, from: random(4), to: 5, expect: undefined, text: "x" }],
        ["changed", { type: "update", id, props: { textColor: "red" } }],
        ["deleted", { type: "remove", ids: [id] }],
        ["duplicate", { type: "insert", place: { at: "end" }, blocks: [para(`copy-${id}`, blocks[i].content)] }, { type: "remove", ids: [id] }],
        ["applied", { type: "insert", place: { before: id }, blocks: [para(`copy-${id}`, blocks[i].content)] }],
        ["moved", { type: "insert", place: { at: "end" }, blocks: [para("box", "Box")] }, { type: "move", ids: [id], place: { inside: "box" } }],
      ][random(state.doc.textContent.includes("Box") ? 5 : 6)]
      if (operations[0].type === "replaceText") operations[0].expect = blocks[i].content.slice(operations[0].from, 5)
      truth[id] = outcome
      state = edit(state, ...operations)
    }
    const edited = state.doc, result = applyApprovedNoteProposal(state, read, proposal), label = JSON.stringify(truth)
    assert.deepEqual(result.outcomes.map(({ blockId, outcome }) => [blockId, outcome]), blocks.map(({ id }) => [id, truth[id] ?? "applied"]), `round ${round} ${label}`)
    // The editor decides the same from fewer blocks.
    const plan = { blocks: blocks.map(({ id, content }) => ({ id, segments: [{ text: content, kind: "bulletListItem" }] })) }
    const inEditor = result.transaction && !state.doc.eq(read) && createApprovedNoteFormat(state, read, plan)
    if (inEditor) assert.deepEqual(inEditor.left.map(({ blockId, outcome }) => [blockId, outcome]), Object.entries(truth).filter(([, outcome]) => !["applied", "moved"].includes(outcome)).sort(), label)
    const valid = new Set(blocks.map(({ id }) => id).filter(id => ["applied", "moved"].includes(truth[id] ?? "applied")))
    if (!result.transaction) { assert.equal(valid.size, 0); continue }
    state = state.apply(result.transaction)
    for (const [id, [kind]] of Object.entries(kinds(state.doc))) assert.equal(kind, valid.has(id) ? "quote" : "paragraph", `round ${round} ${id} ${label}`)
    assert.equal(state.doc.textContent, edited.textContent)
    assert.ok(undone(state).doc.eq(edited), `round ${round} undo`)
  }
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
  assert.deepEqual(result.left.map(({ blockId, outcome }) => [blockId, outcome]), [["b", "changed"], ["c", "deleted"], ["d", "duplicate"]])
  assert.deepEqual([result.sourceBlockIds, result.resultBlockIds], [["a", "e"], ["a", "e"]])
  assert.equal(leftBlocksMessage(result.left), "Note formatted. 1 block changed while formatting and was left as it is. 1 block has a copy and was left as it is. 1 block was deleted before the format.")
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
