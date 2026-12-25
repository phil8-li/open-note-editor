// What a host does with the engine beside a live note: anchors during sync, saved operation ids, content that a model
// got wrong, table cells, and a proposal that streams while people edit.
import assert from "node:assert/strict"
import test from "node:test"
import { history } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { Transform } from "@tiptap/pm/transform"
import {
  acceptNoteProposal, appendNoteProposalText, applyNoteOperations, checkNoteProposal, createNoteAnchor, createNoteFormatProposal, createNoteOperationLedger, createNoteProposal,
  createNoteSession, extendNoteProposal, findNoteText, finishNoteProposal, mapNoteAnchor, noteBlocks, appliedNoteOperations, openNote, previewNoteProposal, resolveNoteAnchor,
} from "../dist/engine/index.js"
import { createNoteAuthority, nextNoteBatch, noteSyncPlugin, receiveNoteBatches } from "../dist/sync.js"
import { noteFormatSources } from "../dist/auto-format.js"

const paragraph = (id, content) => ({ id, type: "paragraph", content })
const agent = { kind: "agent", id: "helper" }
const at = (id, from, expect, text, cell) => ({ type: "replaceText", id, ...(cell ? { cell } : {}), from, to: from + expect.length, expect, text })
const rejected = code => error => { assert.equal(error.code, code, error.message); return true }
const texts = session => noteBlocks(session.state.doc).map(({ content }) => content.map?.(({ text }) => text).join("") ?? content)

test("an anchor in unsent text stays at its letter when sync receives an edit in another block or before it", () => {
  const blocks = [paragraph("a", "Start:"), paragraph("b", "Other")]
  for (const theirs of [at("b", 5, "", "!"), at("a", 0, "", "Now "), { type: "insert", place: { at: "start" }, blocks: [paragraph("n", "New")] }, { type: "move", ids: ["b"], place: { at: "start" } }]) {
    const open = clientId => EditorState.create({ doc: openNote(blocks).doc, plugins: [history(), noteSyncPlugin({ clientId, version: 0 })] })
    let mine = open("me"), other = open("other"), offset = 6
    for (const word of [" one", " two", " three"]) { mine = mine.apply(applyNoteOperations(mine, [at("a", offset, "", word)]).transaction); offset += word.length }
    other = other.apply(applyNoteOperations(other, [theirs]).transaction)
    const anchor = createNoteAnchor(mine.doc, findNoteText(mine.doc, "two")[0].pos), { transaction } = receiveNoteBatches(mine, [nextNoteBatch(other)])
    const mapped = mapNoteAnchor(anchor, transaction)
    assert.equal(resolveNoteAnchor(transaction.doc, mapped), findNoteText(transaction.doc, "two")[0].pos, JSON.stringify(theirs))
    assert.equal(mapped.valid, true)
  }
})

test("an anchor goes with its text when someone divides the line or joins it to another one", () => {
  const state = EditorState.create({ doc: openNote([paragraph("w", "Start."), paragraph("x", "First. Second. Third.")]).doc }), start = 13
  const anchor = createNoteAnchor(state.doc, start + "First. Second.".length), { blockContainer, paragraph: line } = state.schema.nodes
  const before = (doc, mapped) => { const pos = resolveNoteAnchor(doc, mapped); return [mapped.blockId, mapped.valid, doc.textBetween(pos - 7, pos)] }
  const enter = state.tr.split(start + 6, 2, [{ type: blockContainer, attrs: { id: "y" } }, { type: line }]), join = state.tr.delete(9, start)
  assert.deepEqual(before(enter.doc, mapNoteAnchor(anchor, enter)), ["y", true, "Second."])
  assert.deepEqual(before(join.doc, mapNoteAnchor(anchor, join)), ["w", true, "Second."])
  // Its block goes away: the anchor has no place, also when the block comes back.
  const gone = applyNoteOperations(state, [{ type: "remove", ids: ["x"] }]).transaction
  assert.equal(mapNoteAnchor(anchor, gone).valid, false)
})

test("one call is one undo step, also when the person types right after it", () => {
  const session = createNoteSession([paragraph("x", "")]), text = "A sentence of an agent."
  session.apply([at("x", 0, "", text)], { operationId: "agent/1" })
  session.dispatch(session.state.tr.insertText("!", 3 + text.length))
  session.undo()
  assert.deepEqual(texts(session), [text])
  const proposal = finishNoteProposal(extendNoteProposal(createNoteProposal({ id: "p", author: agent }), session.state.doc, [at("x", 0, "", "Now: ")]))
  session.dispatch(acceptNoteProposal(session.state, proposal).transaction)
  session.dispatch(session.state.tr.insertText("!", 8))
  session.undo()
  assert.deepEqual(texts(session), [`Now: ${text}`])
})

test("the applied operation ids of an editor state can be saved, and stop a repeat after a reload", () => {
  const open = (blocks, applied) => EditorState.create({ doc: openNote(blocks).doc, plugins: [createNoteOperationLedger({ applied })] })
  const change = [at("a", 0, "", "Approved: ")]
  let state = open([paragraph("a", "First note")])
  state = state.apply(applyNoteOperations(state, change, { operationId: "job-7" }).transaction)
  const saved = JSON.parse(JSON.stringify({ blocks: noteBlocks(state.doc), applied: appliedNoteOperations(state) }))
  assert.deepEqual(saved.applied, ["job-7"])
  assert.equal(applyNoteOperations(open(saved.blocks, saved.applied), change, { operationId: "job-7" }).status, "duplicate")
  assert.deepEqual(appliedNoteOperations(EditorState.create({ doc: state.doc })), [], "a state without the plugin remembers nothing")
})

test("new content that a person could not read is refused, and nothing changes", () => {
  const session = createNoteSession([paragraph("a", "one")]), before = session.state.doc
  const insert = (...blocks) => [{ type: "insert", place: { at: "end" }, blocks }]
  for (const type of ["bulletList", "todo", "Heading", "list_item", "unknownBlock"]) {
    assert.throws(() => session.apply(insert({ type, content: "Call the client" })), error => rejected("schema-rejected")(error) && error.message.includes("bulletListItem") && !error.message.includes("client"))
    assert.throws(() => session.apply([{ type: "replace", id: "a", blocks: [{ type, content: "Call" }] }]), rejected("schema-rejected"))
  }
  for (const block of [
    { type: "heading", props: { level: 99 }, content: "T" }, { type: "heading", props: { level: "2" }, content: "T" }, { type: "checkListItem", props: { checked: "yes" }, content: "T" },
    { type: "paragraph", content: [{ type: "text", value: "Call" }] }, { type: "paragraph", content: { text: "Call" } }, { type: "paragraph", content: [{ type: "mention", props: { user: "ana" } }] },
    { type: "table", content: "a | b" }, { type: "paragraph", content: "ok", children: [{ type: "todo", content: "Call" }] }, null, 7,
  ]) assert.throws(() => session.apply(insert(block)), rejected("schema-rejected"), JSON.stringify(block))
  assert.equal(session.state.doc, before)
  assert.throws(() => extendNoteProposal(createNoteProposal({ id: "p", author: agent }), before, insert({ type: "todo", content: "Call" })), rejected("schema-rejected"))
  // A property that this version does not know is kept, because the words are still there.
  assert.equal(session.apply(insert({ type: "paragraph", props: { owner: "ops" }, content: "Readable" })).status, "applied")
})

test("unknown content that is in the note already can be repeated, for example by a format", () => {
  const chart = { type: "chart", props: { series: [1, 2] }, content: "Sales" }, mention = { type: "mention", props: { user: "ana" } }
  const session = createNoteSession([{ id: "c", ...chart }, { id: "p", type: "paragraph", content: [{ type: "text", text: "Ask ", styles: {} }, mention, { type: "text", text: " now. Then ship.", styles: {} }] }])
  assert.equal(session.apply([{ type: "insert", place: { at: "end" }, blocks: [chart] }]).status, "applied")
  const [{ id, text }] = noteFormatSources(session.state.doc), cut = text.indexOf("Then")
  const proposal = createNoteFormatProposal(session.state.doc, { blocks: [{ id, segments: [{ text: text.slice(0, cut), kind: "bulletListItem" }, { text: text.slice(cut), kind: "bulletListItem" }] }] }, { id: "f", author: agent })
  const { transaction, conflicts } = acceptNoteProposal(session.state, proposal)
  assert.deepEqual(conflicts, [])
  assert.equal(JSON.stringify(noteBlocks(transaction.doc)).split('"mention"').length, 2)
})

const table = rows => ({ id: "t", type: "table", content: { type: "tableContent", rows: rows.map(cells => ({ cells })) } })
const plan = () => [table([["Milestone", "Owner", "Status"], ["Freeze", "Kai", "Pending"], ["Rollout", "Lin", "Pending"]]), paragraph("z", "End")]
const cells = doc => noteBlocks(doc)[0].content.rows.map(row => row.cells.map(cell => cell.content.map(({ text }) => text).join("")))

test("a program changes one table cell, and two people can change different cells of one table", () => {
  const session = createNoteSession(plan())
  const proposal = finishNoteProposal(extendNoteProposal(createNoteProposal({ id: "p", author: agent }), session.state.doc, [
    at("t", 0, "Pending", "Verified", [1, 2]), at("t", 0, "Pending", "Next week", [2, 2]), at("t", 0, "Lin", "Bo", [2, 1]),
  ]))
  assert.deepEqual(proposal.hunks.map(({ needs }) => needs), [[], [], []], "each cell can be accepted alone")
  // A person changes another cell, and adds a word to one of the cells.
  session.apply([at("t", 0, "Kai", "Ana", [1, 1]), at("t", 7, "", " today", [2, 2])])
  const { transaction, accepted, conflicts } = acceptNoteProposal(session.state, JSON.parse(JSON.stringify(proposal)), ["h1", "h2"])
  session.dispatch(transaction)
  assert.deepEqual([accepted, conflicts], [["h1", "h2"], []])
  assert.deepEqual(cells(session.state.doc), [["Milestone", "Owner", "Status"], ["Freeze", "Ana", "Verified"], ["Rollout", "Lin", "Next week today"]])
  assert.equal(session.undo(), true)
  assert.deepEqual(cells(session.state.doc)[1], ["Freeze", "Ana", "Pending"], "one accept is one undo step")
  assert.deepEqual(findNoteText(session.state.doc, "pending").map(({ cell, from }) => [cell, from]), [[[1, 2], 0], [[2, 2], 0]])
})

test("a cell change never lands in another row or over the words of a person", () => {
  const change = at("t", 0, "Pending", "Verified", [1, 2]), rows = plan()[0].content.rows
  for (const [name, edit] of [
    ["a row before it", { type: "replace", id: "t", blocks: [table([["Milestone", "Owner", "Status"], ["Design", "Mia", "Pending"], ...rows.slice(1).map(row => row.cells)])] }],
    ["the rows in another order", { type: "replace", id: "t", blocks: [table([rows[0].cells, rows[2].cells, rows[1].cells])] }],
    ["the same cell", at("t", 0, "Pending", "Blocked", [1, 2])],
    ["no table any more", { type: "replace", id: "t", blocks: [paragraph("t", "Pending")] }],
  ]) {
    const session = createNoteSession(plan()), proposal = finishNoteProposal(extendNoteProposal(createNoteProposal({ id: "p", author: agent }), session.state.doc, [change]))
    session.apply([edit])
    const { transaction, conflicts } = acceptNoteProposal(session.state, proposal)
    assert.equal(transaction, null, name)
    assert.deepEqual(conflicts, [{ hunkId: "h1", blockId: "t", reason: "text-changed" }], name)
  }
  const session = createNoteSession(plan())
  assert.throws(() => session.apply([at("t", 0, "Pending", "x")]), rejected("schema-rejected"))
  for (const cell of [[9, 0], [0, 9]]) assert.throws(() => session.apply([at("t", 0, "", "x", cell)]), rejected("schema-rejected"))
  for (const cell of [[1], [-1, 0], "1,2", [0.5, 1], null]) assert.throws(() => session.apply([{ ...at("t", 0, "", "x"), cell }]), rejected("invalid-operation"))
  assert.throws(() => session.apply([at("z", 0, "", "x", [0, 0])]), rejected("schema-rejected"))
  // A change of the whole table reads each cell, so it needs the cell changes before it.
  const { hunks } = extendNoteProposal(createNoteProposal({ id: "p", author: agent }), session.state.doc, [change, { type: "update", id: "t", props: { textColor: "red" } }, { type: "remove", ids: ["t"] }])
  assert.deepEqual(hunks.map(({ needs }) => needs), [[], ["h1"], ["h2", "h1"]])
})

test("an edit of a person during a streaming proposal becomes a conflict, also when the host passes the live document", () => {
  const start = [paragraph("p1", "Ship on Friday."), paragraph("p2", "Old draft note."), paragraph("p3", "Third.")]
  for (const next of [{ type: "remove", ids: ["p2"] }, { type: "replace", id: "p2", blocks: [paragraph("p2", "New draft.")] }, { type: "move", ids: ["p2"], place: { at: "end" } }, { type: "update", id: "p2", blockType: "heading" }]) {
    const session = createNoteSession(start)
    let proposal = extendNoteProposal(createNoteProposal({ id: "live", author: agent }), session.state.doc, [at("p1", 8, "Friday", "Monday")], { open: true })
    proposal = appendNoteProposalText(proposal, "h1", " noon")
    session.apply([at("p2", 0, "Old draft note.", "A person rewrote this.")])
    proposal = finishNoteProposal(extendNoteProposal(proposal, session.state.doc, [next, at("p3", 0, "Third", "Last")]))
    const { transaction, accepted, conflicts } = acceptNoteProposal(session.state, proposal)
    session.dispatch(transaction)
    assert.deepEqual([accepted, conflicts], [["h1", "h3"], [{ hunkId: "h2", blockId: "p2", reason: "block-changed" }]], next.type)
    assert.deepEqual(texts(session), ["Ship on Monday noon.", "A person rewrote this.", "Last."])
  }
})

test("a proposal that is accepted while it streams can go on with the blocks that it changed", () => {
  const session = createNoteSession([paragraph("a", "One."), paragraph("b", "Two.")])
  let proposal = extendNoteProposal(createNoteProposal({ id: "p", author: agent }), session.state.doc, [{ type: "replace", id: "a", blocks: [paragraph("a", "First.")] }])
  const first = acceptNoteProposal(session.state, proposal)
  session.dispatch(first.transaction)
  proposal = finishNoteProposal(extendNoteProposal(first.proposal, session.state.doc, [{ type: "update", id: "a", blockType: "heading" }]))
  const { transaction, conflicts } = acceptNoteProposal(session.state, proposal)
  assert.deepEqual(conflicts, [])
  assert.equal(noteBlocks(transaction.doc)[0].type, "heading")
})

test("text that streams between two changes does not apply all earlier changes again", () => {
  const { doc } = openNote(Array.from({ length: 200 }, (_, i) => paragraph(`b${i}`, `Paragraph ${i}`))), { step } = Transform.prototype
  const stepsFor = hunks => {
    let steps = 0, proposal = createNoteProposal({ id: "p", author: agent })
    Transform.prototype.step = function (...args) { steps++; return step.apply(this, args) }
    try {
      for (let i = 0; i < hunks; i++) {
        const insert = { type: "insert", place: { after: `b${i}` }, blocks: [{ type: "paragraph", content: "" }] }
        proposal = extendNoteProposal(proposal, doc, [i % 2 ? insert : at(`b${i}`, 0, "Paragraph", "")], { open: true })
        for (const text of ["Sec", "tion"]) proposal = appendNoteProposalText(proposal, `h${i + 1}`, text)
      }
    } finally { Transform.prototype.step = step }
    return steps
  }
  const [few, many] = [stepsFor(20), stepsFor(80)]
  assert.ok(many <= few * 5, `${few} steps for 20 changes, ${many} for 80`)
})

test("a proposal that keeps its work gives the same changes as one that starts again (300 random streams)", () => {
  let seed = 11
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32, pick = list => list[Math.floor(next() * list.length)]
  for (let round = 0; round < 300; round++) {
    const session = createNoteSession([paragraph("a", "Alpha one"), paragraph("b", "Beta two"), { ...plan()[0] }, paragraph("d", "Delta")])
    let kept = createNoteProposal({ id: "p", author: agent }), fresh = kept
    for (let i = 0; i < 6; i++) {
      const doc = previewNoteProposal(session.state, fresh).doc, id = pick(["a", "b", "d"]), hit = pick(findNoteText(doc, pick(["a", "e", "o"])))
      const op = pick([
        { type: "insert", place: { after: id }, blocks: [paragraph(undefined, "New "), paragraph(undefined, "")] },
        hit && { type: "replaceText", id: hit.blockId, ...(hit.cell ? { cell: hit.cell } : {}), from: hit.from, to: hit.to, expect: doc.textBetween(hit.pos, hit.pos + 1), text: "" },
        { type: "update", id, blockType: "heading" }, { type: "move", ids: [id], place: { at: "end" } },
      ]) ?? { type: "update", id, blockType: "quote" }
      const open = op.type === "insert" || op.type === "replaceText"
      const outcome = proposal => { try { return extendNoteProposal(proposal, session.state.doc, [structuredClone(op)], { open }) } catch (error) { return error.code } }
      const [one, two] = [outcome(kept), outcome(JSON.parse(JSON.stringify(fresh)))]
      assert.deepEqual(one, two, `round ${round}, change ${i}`)
      if (typeof one === "string") continue
      kept = one
      fresh = two
      if (open) for (const text of pick([["x"], ["xy", "\ud83d", "\ude00"], ["Long ", "tail"]])) {
        const last = kept.hunks.at(-1).id
        kept = appendNoteProposalText(kept, last, text)
        fresh = appendNoteProposalText(fresh, last, text)
      }
    }
    assert.deepEqual(checkNoteProposal(session.state.doc, finishNoteProposal(kept)), checkNoteProposal(session.state.doc, finishNoteProposal(fresh)))
  }
})

test("an error in a listener of a session reaches the program when nobody else handles it", async () => {
  const errors = [], fail = error => errors.push(error.message), others = process.listeners("uncaughtException")
  process.removeAllListeners("uncaughtException")
  process.on("uncaughtException", fail)
  try {
    const session = createNoteSession([paragraph("a", "Text")])
    let reached = 0
    session.subscribe(() => { throw new Error("The save failed") })
    session.subscribe(() => reached++)
    assert.equal(session.apply([at("a", 0, "Text", "New")]).status, "applied")
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual([errors, reached], [["The save failed"], 1])
  } finally {
    process.off("uncaughtException", fail)
    for (const listener of others) process.on("uncaughtException", listener)
  }
})
