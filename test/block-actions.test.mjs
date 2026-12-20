import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { history, undo } from "@tiptap/pm/history"
import {
  anyBlockHasAlignment,
  canMoveBlocksDownInDoc,
  canMoveBlocksUpInDoc,
  canNestBlocksInDoc,
  canTurnIntoBlocks,
  canUnnestBlocksInDoc,
  clonePartialBlockWithFreshIds,
  clonePmBlockWithFreshIds,
  createDuplicateBlocksTransaction,
  findBlockOpportunity,
  findDeletionFallbackBlockId,
  formatDeleteLabel,
  formatTurnIntoTooltip,
  isTurnIntoMatch,
  resolveAlignmentState,
  resolveTargetBlocks,
  toggleCheckItemsTransaction,
  TURN_INTO_BLOCK_TYPES,
  turnIntoUpdateFor,
} from "../dist/block-actions.js"

const schema = new Schema({
  nodes: {
    doc: { content: "blockGroup" },
    blockGroup: { content: "blockContainer+" },
    blockContainer: {
      group: "blockGroupChild bnBlock",
      content: "blockContent blockGroup?",
      attrs: { id: { default: "" } },
    },
    paragraph: {
      group: "blockContent",
      content: "inline*",
      attrs: { textAlignment: { default: "left" }, textColor: { default: "default" } },
    },
    heading: {
      group: "blockContent",
      content: "inline*",
      attrs: { level: { default: 1 }, isToggleable: { default: false }, textAlignment: { default: "left" } },
    },
    checkListItem: {
      group: "blockContent",
      content: "inline*",
      attrs: { checked: { default: false }, textAlignment: { default: "left" } },
    },
    codeBlock: { group: "blockContent", content: "text*", attrs: { language: { default: "text" } } },
    divider: { group: "blockContent", content: "" },
    text: { group: "inline" },
  },
  marks: {
    bold: {},
  },
})

const container = (id, body, children = []) =>
  schema.nodes.blockContainer.create(
    { id },
    children.length ? [body, schema.nodes.blockGroup.create(null, children)] : [body],
  )
const para = (id, text, children = [], marks = []) =>
  container(
    id,
    schema.nodes.paragraph.create(null, text ? [schema.text(text, marks)] : []),
    children,
  )
const check = (id, text, checked = false, children = []) =>
  container(id, schema.nodes.checkListItem.create({ checked }, text ? [schema.text(text)] : []), children)
const makeDoc = (...blocks) => schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))

test("TURN_INTO_BLOCK_TYPES exposes the 10 catalog entries in order", () => {
  assert.equal(TURN_INTO_BLOCK_TYPES.length, 10)
  assert.deepEqual(
    TURN_INTO_BLOCK_TYPES.map(entry => entry.id),
    [
      "paragraph",
      "heading1",
      "heading2",
      "heading3",
      "bulletListItem",
      "numberedListItem",
      "checkListItem",
      "quote",
      "codeBlock",
      "toggleListItem",
    ],
  )
})

test("resolveTargetBlocks uses multi-block selection only when it includes the anchor block", () => {
  const b1 = { id: "b1", type: "paragraph" }
  const b2 = { id: "b2", type: "paragraph" }
  const b3 = { id: "b3", type: "paragraph" }

  assert.deepEqual(resolveTargetBlocks(b1, undefined), [b1])
  assert.deepEqual(resolveTargetBlocks(b1, [b1]), [b1])
  assert.deepEqual(resolveTargetBlocks(b2, [b1, b2, b3]), [b1, b2, b3])
  assert.deepEqual(resolveTargetBlocks(b3, [b1, b2]), [b3])
  assert.equal(formatDeleteLabel(1), "Delete")
  assert.equal(formatDeleteLabel(3), "Delete 3 blocks")
})

test("Turn-into matching and eligibility handle headings, toggle headings and non-convertible blocks", () => {
  const h2 = TURN_INTO_BLOCK_TYPES.find(entry => entry.id === "heading2")
  const h1 = TURN_INTO_BLOCK_TYPES.find(entry => entry.id === "heading1")
  const p = TURN_INTO_BLOCK_TYPES.find(entry => entry.id === "paragraph")

  assert.equal(isTurnIntoMatch(h2, { id: "a", type: "heading", props: { level: 2, isToggleable: false } }), true)
  assert.equal(isTurnIntoMatch(h1, { id: "a", type: "heading", props: { level: 1, isToggleable: true } }), false)
  assert.equal(isTurnIntoMatch(p, { id: "a", type: "paragraph" }), true)
  assert.deepEqual(turnIntoUpdateFor(h2), { type: "heading", props: { level: 2, isToggleable: false } })

  assert.equal(canTurnIntoBlocks([{ id: "a", type: "paragraph" }, { id: "b", type: "codeBlock" }]), true)
  assert.equal(canTurnIntoBlocks([{ id: "a", type: "table" }]), false)
  assert.equal(canTurnIntoBlocks([{ id: "a", type: "paragraph" }, { id: "b", type: "divider" }]), false)
})

test("resolveAlignmentState distinguishes Justify (note default) from Left and hides when absent", () => {
  const pLeft = { id: "p1", type: "paragraph", props: { textAlignment: "left" } }
  const pCenter = { id: "p2", type: "paragraph", props: { textAlignment: "center" } }
  const code = { id: "c1", type: "codeBlock", props: { language: "ts" } }

  assert.equal(anyBlockHasAlignment([code]), false)
  assert.equal(resolveAlignmentState([code], "fast-justify"), null)
  assert.deepEqual(resolveAlignmentState([pLeft], "fast-justify"), { justify: true, left: false, center: false, right: false })
  assert.deepEqual(resolveAlignmentState([pLeft], "native-justify"), { justify: true, left: false, center: false, right: false })
  assert.deepEqual(resolveAlignmentState([pLeft], "left"), { justify: false, left: true, center: false, right: false })
  assert.deepEqual(resolveAlignmentState([pCenter], "fast-justify"), { justify: false, left: false, center: true, right: false })
  assert.deepEqual(resolveAlignmentState([pLeft, pCenter], "fast-justify"), { justify: false, left: false, center: false, right: false })
})

test("findBlockOpportunity picks the highest-priority opportunity intersecting targets", () => {
  const opportunities = [
    { blockId: "b2", blockIds: ["b2"], reason: "section-heading", label: "Make heading", ariaLabel: "", tooltip: "", priority: 55 },
    { blockId: "b3", blockIds: ["b2", "b3"], reason: "ordinal-steps", label: "Format steps", ariaLabel: "", tooltip: "", priority: 100 },
  ]
  assert.equal(findBlockOpportunity(opportunities, ["b1"]), null)
  assert.equal(findBlockOpportunity(opportunities, ["b2"])?.label, "Format steps")
})

test("clonePmBlockWithFreshIds and clonePartialBlockWithFreshIds assign fresh IDs recursively and keep children", () => {
  const doc = makeDoc(
    para("p1", "Parent", [para("c1", "Child", [], [schema.marks.bold.create()])], [schema.marks.bold.create()]),
  )
  let next = 0
  const clonedNode = clonePmBlockWithFreshIds(doc.firstChild.firstChild, () => `dup-${++next}`)
  assert.equal(clonedNode.attrs.id, "dup-1")
  assert.equal(clonedNode.firstChild.textContent, "Parent")
  assert.equal(clonedNode.firstChild.firstChild.marks[0].type.name, "bold")
  const childGroup = clonedNode.child(1)
  assert.equal(childGroup.firstChild.attrs.id, "dup-2")
  assert.equal(childGroup.firstChild.firstChild.textContent, "Child")

  let pNext = 0
  const clonedPartial = clonePartialBlockWithFreshIds(
    { id: "orig", type: "paragraph", children: [{ id: "child", type: "paragraph" }] },
    () => `p-${++pNext}`,
  )
  assert.equal(clonedPartial.id, "p-1")
  assert.equal(clonedPartial.children[0].id, "p-2")
})

test("createDuplicateBlocksTransaction inserts duplicates after target with fresh IDs and one-step Undo", () => {
  const doc = makeDoc(
    para("b1", "First", [para("b1-child", "Nested")]),
    para("b2", "Second"),
  )
  let state = EditorState.create({ schema, doc, plugins: [history()] })
  // Typing right before duplicate should stay separate from the duplicate undo step.
  state = state.apply(state.tr.insertText("!", 3))
  const beforeDupDoc = state.doc

  let count = 0
  const result = createDuplicateBlocksTransaction(state, ["b1"], () => `copy-${++count}`)
  assert.ok(result)
  assert.deepEqual(result.duplicatedIds, ["copy-1"])
  state = state.apply(result.transaction)
  assert.equal(state.doc.firstChild.childCount, 3)

  const original = state.doc.firstChild.child(0)
  const duplicated = state.doc.firstChild.child(1)
  const second = state.doc.firstChild.child(2)
  assert.equal(original.attrs.id, "b1")
  assert.equal(duplicated.attrs.id, "copy-1")
  assert.equal(duplicated.firstChild.textContent, original.firstChild.textContent)
  assert.equal(duplicated.child(1).firstChild.attrs.id, "copy-2")
  assert.equal(duplicated.child(1).firstChild.firstChild.textContent, "Nested")
  assert.equal(second.attrs.id, "b2")

  // One Undo removes only the duplicate, preserving the earlier edit.
  assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
  assert.ok(state.doc.eq(beforeDupDoc))
})

test("createDuplicateBlocksTransaction supports multi-block selections and avoids double-cloning selected descendants", () => {
  const doc = makeDoc(para("b1", "One", [para("b1a", "Child")]), para("b2", "Two"), para("b3", "Three"))
  const state = EditorState.create({ schema, doc })
  let n = 0
  const result = createDuplicateBlocksTransaction(state, ["b1", "b1a", "b2"], () => `d-${++n}`)
  assert.ok(result)
  assert.deepEqual(result.duplicatedIds, ["d-1", "d-3"])
  const next = state.apply(result.transaction)
  assert.equal(next.doc.firstChild.childCount, 5)
  assert.equal(next.doc.firstChild.child(2).attrs.id, "d-1")
  assert.equal(next.doc.firstChild.child(2).child(1).firstChild.attrs.id, "d-2")
  assert.equal(next.doc.firstChild.child(3).attrs.id, "d-3")
  assert.equal(next.doc.firstChild.child(4).attrs.id, "b3")
})

test("nesting and move eligibility match document boundaries and nested structure", () => {
  const doc = makeDoc(
    para("top", "Top"),
    para("mid", "Mid", [para("child1", "C1"), para("child2", "C2")]),
    para("last", "Last"),
  )

  assert.equal(canNestBlocksInDoc(doc, ["top"]), false)
  assert.equal(canNestBlocksInDoc(doc, ["mid"]), true)
  assert.equal(canNestBlocksInDoc(doc, ["child1"]), false)
  assert.equal(canNestBlocksInDoc(doc, ["child2"]), true)

  assert.equal(canUnnestBlocksInDoc(doc, ["top"]), false)
  assert.equal(canUnnestBlocksInDoc(doc, ["child1"]), true)
  assert.equal(canUnnestBlocksInDoc(doc, ["child2"]), true)

  assert.equal(canMoveBlocksUpInDoc(doc, ["top"]), false)
  assert.equal(canMoveBlocksUpInDoc(doc, ["mid"]), true)
  assert.equal(canMoveBlocksUpInDoc(doc, ["child1"]), true)
  assert.equal(canMoveBlocksDownInDoc(doc, ["last"]), false)
  assert.equal(canMoveBlocksDownInDoc(doc, ["mid"]), true)
  assert.equal(canMoveBlocksDownInDoc(doc, ["child2"]), true)
})

test("toggleCheckItemsTransaction toggles all targeted check items and leaves selection intact", () => {
  const doc = makeDoc(
    para("p1", "Note"),
    check("t1", "Task 1", false),
    check("t2", "Task 2", true),
  )
  const state = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, 11, 21),
  })
  assert.equal(toggleCheckItemsTransaction(state, ["p1"]), null)
  const tr = toggleCheckItemsTransaction(state, ["p1", "t1", "t2"])
  assert.ok(tr)
  const next = state.apply(tr)
  assert.equal(next.doc.firstChild.child(1).firstChild.attrs.checked, true)
  assert.equal(next.doc.firstChild.child(2).firstChild.attrs.checked, false)
  assert.equal(next.selection.from, 11)
  assert.equal(next.selection.to, 21)
})

test("findDeletionFallbackBlockId picks next, previous, parent, or null", () => {
  const doc = makeDoc(
    para("b1", "One"),
    para("b2", "Two", [para("c1", "Only child")]),
    para("b3", "Three"),
  )
  assert.equal(findDeletionFallbackBlockId(doc, ["b1"]), "b2")
  assert.equal(findDeletionFallbackBlockId(doc, ["b3"]), "b2")
  assert.equal(findDeletionFallbackBlockId(doc, ["c1"]), "b2")
  assert.equal(findDeletionFallbackBlockId(doc, ["b1", "b2", "b3"]), null)
})

test("formatTurnIntoTooltip uses platform shortcuts and markdown fallback without uppercase modifiers", () => {
  const h1 = TURN_INTO_BLOCK_TYPES.find(entry => entry.id === "heading1")
  const code = TURN_INTO_BLOCK_TYPES.find(entry => entry.id === "codeBlock")
  assert.deepEqual(formatTurnIntoTooltip(h1, true), { title: "Heading 1", hint: "⌥⌘1", label: "Heading 1 (⌥⌘1)" })
  assert.deepEqual(formatTurnIntoTooltip(h1, false), { title: "Heading 1", hint: "Ctrl+Alt+1", label: "Heading 1 (Ctrl+Alt+1)" })
  assert.deepEqual(formatTurnIntoTooltip(code, false), { title: "Code", hint: "```", label: "Code (```)" })
})
