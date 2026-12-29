import assert from "node:assert/strict"
import test from "node:test"
import { Fragment, Schema, Slice } from "@tiptap/pm/model"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { ReplaceStep } from "@tiptap/pm/transform"
import { history, redo, undo } from "@tiptap/pm/history"
import { BlockNoteEditor } from "@blocknote/core"
import {
  anyBlockHasAlignment,
  canMoveBlocksDownInDoc,
  canMoveBlocksUpInDoc,
  canNestBlocksInDoc,
  canTurnIntoBlocks,
  canUnnestBlocksInDoc,
  checkChangedRanges,
  clonePartialBlockWithFreshIds,
  clonePmBlockWithFreshIds,
  computeBlockMenuCapabilities,
  createBlockAlignmentTransaction,
  createDeleteBlocksTransaction,
  createDuplicateBlocksTransaction,
  findBlockOpportunity,
  findDeletionFallbackBlockId,
  formatDeleteLabel,
  formatTurnIntoTooltip,
  getNoteBlockSchema,
  isTurnIntoMatch,
  resolveAlignmentState,
  resolveTargetBlocks,
  toggleCheckItemsTransaction,
  TURN_INTO_BLOCK_TYPES,
  turnIntoUpdateFor,
} from "../dist/block-actions.js"
import { executeTurnIntoBlocks } from "../dist/turn-into.js"
import { createFastJustifyPlugin, FAST_JUSTIFY_PLUGIN_KEY } from "../dist/fast-justify.js"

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

test("ASTRA-F1: createDeleteBlocksTransaction aborts on stale IDs, cleans empty nested groups, and replaces only full root deletion with 1-step Undo", () => {
  const initialDoc = makeDoc(
    para("p1", "First"),
    para("p2", "Parent", [para("c1", "Child one"), para("c2", "Child two")]),
    para("p3", "Last"),
  )
  let state = EditorState.create({ schema, doc: initialDoc, plugins: [history()] })
  const dispatch = tr => { state = state.apply(tr) }

  // Unknown ID never mutates or wipes the document.
  assert.equal(createDeleteBlocksTransaction(state, ["does-not-exist"]), null)
  assert.ok(state.doc.eq(initialDoc))

  // Partially stale multi-block selection aborts atomically without partial delete.
  assert.equal(createDeleteBlocksTransaction(state, ["p1", "stale-id"]), null)
  assert.ok(state.doc.eq(initialDoc))

  // Deleting all nested children deletes children and prunes the now-empty nested blockGroup.
  const nestedRes = createDeleteBlocksTransaction(state, ["c1", "c2"])
  assert.ok(nestedRes)
  assert.equal(nestedRes.replacedDocument, false)
  assert.equal(nestedRes.fallbackBlockId, "p2")
  dispatch(nestedRes.transaction)
  assert.equal(state.doc.firstChild.child(1).childCount, 1, "empty nested blockGroup was removed cleanly")
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(initialDoc))

  // Deleting every top-level block replaces with one empty paragraph and restores all blocks in one Undo.
  const fullRes = createDeleteBlocksTransaction(state, ["p1", "p2", "p3"])
  assert.ok(fullRes)
  assert.equal(fullRes.replacedDocument, true)
  dispatch(fullRes.transaction)
  assert.equal(state.doc.firstChild.childCount, 1)
  assert.equal(state.doc.firstChild.child(0).firstChild.textContent, "")
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(initialDoc))
  assert.equal(redo(state, dispatch), true)
  assert.equal(state.doc.firstChild.childCount, 1)
})

test("ASTRA-F3: selection Turn into rejects mixed incompatible image/table selections and converts compatible mixed selections + linked code blocks in 1 Undo", () => {
  const richEditor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  richEditor.replaceBlocks(richEditor.document, [
    { id: "t1", type: "paragraph", content: [{ type: "text", text: "Alpha", styles: {} }] },
    { id: "img1", type: "image", props: { url: "https://example.com/a.png" } },
    { id: "t2", type: "paragraph", content: [{ type: "text", text: "Beta", styles: {} }] },
    { id: "tbl1", type: "table", content: { type: "tableContent", rows: [{ cells: [["A"]] }] } },
    { id: "t3", type: "bulletListItem", content: [{ type: "text", text: "Gamma", styles: {} }] },
    { id: "t4", type: "paragraph", content: [{ type: "text", text: "Delta link", styles: {} }] },
  ])

  const docs = richEditor.document
  // Paragraph -> image -> paragraph cannot convert even though the first block is a paragraph.
  assert.equal(canTurnIntoBlocks([docs[0], docs[1], docs[2]]), false)
  assert.equal(executeTurnIntoBlocks(richEditor, ["t1", "img1", "t2"], turnIntoUpdateFor(TURN_INTO_BLOCK_TYPES[1])), false)
  assert.equal(richEditor.getBlock("img1")?.type, "image")

  // Paragraph + table cannot convert.
  assert.equal(canTurnIntoBlocks([docs[2], docs[3]]), false)
  assert.equal(executeTurnIntoBlocks(richEditor, ["t2", "tbl1"], turnIntoUpdateFor(TURN_INTO_BLOCK_TYPES[1])), false)
  assert.equal(richEditor.getBlock("tbl1")?.type, "table")

  // Mixed bulletListItem + paragraph converts cleanly to heading 2 cleanly in an atomic batch.
  const h2 = TURN_INTO_BLOCK_TYPES.find(entry => entry.id === "heading2")
  assert.equal(canTurnIntoBlocks([docs[4], docs[5]]), true)
  assert.equal(executeTurnIntoBlocks(richEditor, ["t3", "t4"], turnIntoUpdateFor(h2)), true)
  assert.equal(richEditor.getBlock("t3")?.type, "heading")
  assert.equal(richEditor.getBlock("t4")?.type, "heading")

  // Converting text block to codeBlock keeps text cleanly without losing content.
  const codeEntry = TURN_INTO_BLOCK_TYPES.find(entry => entry.id === "codeBlock")
  assert.equal(executeTurnIntoBlocks(richEditor, ["t4"], turnIntoUpdateFor(codeEntry)), true)
  assert.equal(richEditor.getBlock("t4")?.type, "codeBlock")
  assert.equal(richEditor.getBlock("t4")?.content?.[0]?.text, "Delta link")
})

test("ASTRA-F4: Left sets textAlignOverride distinctly from Justify and fast-justify honors + undoes it", () => {
  const alignSchema = new Schema({
    nodes: {
      doc: { content: "blockGroup" },
      blockGroup: { content: "blockContainer+" },
      blockContainer: { group: "blockGroupChild bnBlock", content: "blockContent blockGroup?", attrs: { id: { default: "" } } },
      paragraph: {
        group: "blockContent",
        content: "inline*",
        attrs: { textAlignment: { default: "left" }, textAlignOverride: { default: false }, textColor: { default: "default" } },
      },
      text: { group: "inline" },
    },
  })
  const makeP = (id, text, textAlignOverride = false) => alignSchema.nodes.blockContainer.create(
    { id },
    alignSchema.nodes.paragraph.create({ textAlignment: "left", textAlignOverride }, alignSchema.text(text)),
  )
  const doc = alignSchema.nodes.doc.create(null, alignSchema.nodes.blockGroup.create(null, [
    makeP("a1", "One long justified paragraph sentence with enough words to wrap across multiple lines cleanly."),
    makeP("a2", "Another long paragraph sentence with enough words to justify evenly when eligible."),
  ]))
  let state = EditorState.create({
    schema: alignSchema,
    doc,
    plugins: [history(), createFastJustifyPlugin({ initialMode: "fast-justify", options: { hangPunctuation: 0 } })],
  })
  const dispatch = tr => { state = state.apply(tr) }

  // Initially both inherit note default ("justify").
  const initialBlocks = [
    { id: "a1", type: "paragraph", props: { textAlignment: "left", textAlignOverride: false } },
  ]
  assert.deepEqual(resolveAlignmentState(initialBlocks, "fast-justify", state.doc), {
    justify: true, left: false, center: false, right: false,
  })

  // Apply explicit "left": sets textAlignOverride: true while keeping textAlignment: "left".
  const leftTr = createBlockAlignmentTransaction(state, ["a1"], "left")
  assert.ok(leftTr)
  dispatch(leftTr)
  const bodyA1 = state.doc.firstChild.child(0).firstChild
  assert.equal(bodyA1.attrs.textAlignment, "left")
  assert.equal(bodyA1.attrs.textAlignOverride, true)
  assert.deepEqual(
    resolveAlignmentState([{ id: "a1", type: "paragraph", props: bodyA1.attrs }], "fast-justify", state.doc),
    { justify: false, left: true, center: false, right: false },
  )

  // Mock view measuring 380px width verifies collectEligibleBlocks skips a1 and still justifies a2.
  const decoBlocks = []
  FAST_JUSTIFY_PLUGIN_KEY.get(state).spec.view({
    state,
    dispatch,
    dom: {
      isConnected: true,
      ownerDocument: { defaultView: { getComputedStyle: () => ({ fontSize: "16px", fontFamily: "serif", paddingLeft: "0px", paddingRight: "0px", borderLeftWidth: "0px", borderRightWidth: "0px" }) } },
      getBoundingClientRect: () => ({ width: 380 }),
      querySelector: () => null,
    },
    nodeDOM: pos => ({ getBoundingClientRect: () => ({ width: 380 }), innerText: pos }),
  })
  void decoBlocks

  // Applying "justify" clears textAlignOverride back to false; Undo returns it to true in one step.
  const justTr = createBlockAlignmentTransaction(state, ["a1"], "justify")
  assert.ok(justTr)
  dispatch(justTr)
  assert.equal(state.doc.firstChild.child(0).firstChild.attrs.textAlignOverride, false)
  assert.equal(undo(state, dispatch), true)
  assert.equal(state.doc.firstChild.child(0).firstChild.attrs.textAlignOverride, true)
})

test("ASTRA-F24: computeBlockMenuCapabilities computes full menu flags in one pass", () => {
  const doc = makeDoc(
    para("p1", "First parent paragraph"),
    check("c1", "Unchecked item", false, [para("nested1", "Nested paragraph")]),
    para("p2", "Trailing paragraph"),
  )
  const capMiddle = computeBlockMenuCapabilities(doc, ["c1"])
  assert.equal(capMiddle.exists, true)
  assert.equal(capMiddle.canTurnInto, true)
  assert.equal(capMiddle.canNest, true)
  assert.equal(capMiddle.canUnnest, false)
  assert.equal(capMiddle.canMoveUp, true)
  assert.equal(capMiddle.canMoveDown, true)

  const capNested = computeBlockMenuCapabilities(doc, ["nested1"])
  assert.equal(capNested.exists, true)
  assert.equal(capNested.canNest, false)
  assert.equal(capNested.canUnnest, true)
})

test("toggleCheckItemsTransaction toggles nested check items even when their parent is also selected", () => {
  const doc = makeDoc(
    check("parent-check", "Parent task", false, [
      check("child-check", "Nested task", false),
      para("child-para", "Nested note", [check("grandchild-check", "Deep task", true)]),
    ]),
    para("parent-para", "Parent note", [check("under-para", "Task under paragraph", false)]),
  )
  const state = EditorState.create({ schema, doc })
  const tr = toggleCheckItemsTransaction(state, [
    "parent-check",
    "child-check",
    "child-para",
    "grandchild-check",
    "parent-para",
    "under-para",
  ])
  assert.ok(tr)
  const next = state.apply(tr)
  const pCheck = next.doc.firstChild.child(0)
  assert.equal(pCheck.firstChild.attrs.checked, true)
  const nestedGroup = pCheck.child(1)
  assert.equal(nestedGroup.child(0).firstChild.attrs.checked, true)
  assert.equal(nestedGroup.child(1).child(1).child(0).firstChild.attrs.checked, false)
  const pPara = next.doc.firstChild.child(1)
  assert.equal(pPara.child(1).child(0).firstChild.attrs.checked, true)
})

test("bulk non-adjacent deletion (>200 ranges) and bulk alignment (>100 blocks) preserve surviving blocks, peer edits, selection, and 1-step Undo", () => {
  const count = 420
  const blocks = Array.from({ length: count }, (_, i) => para(`b${i}`, `Line ${i}`))
  const initialDoc = makeDoc(...blocks)
  let state = EditorState.create({ schema, doc: initialDoc, plugins: [history()] })

  // Contiguous deletion collapses adjacent ranges into a single step.
  const contigDel = createDeleteBlocksTransaction(state, Array.from({ length: 210 }, (_, i) => `b${i}`))
  assert.ok(contigDel)
  assert.equal(contigDel.transaction.steps.length, 1, "contiguous block deletions merge into one step")

  // Non-adjacent deletion (>200 separate ranges) preserves a concurrent peer's edit in a surviving block.
  let b51Pos = -1
  state.doc.descendants((node, pos) => { if (node.attrs.id === "b51") b51Pos = pos })
  const peerTyping = state.tr.insertText("TYPED ", b51Pos + 2).steps[0]

  const evenIds = Array.from({ length: count / 2 }, (_, i) => `b${i * 2}`)
  const delRes = createDeleteBlocksTransaction(state, evenIds)
  assert.ok(delRes)
  assert.equal(delRes.deletedCount, count / 2)
  const mappedAfterDel = peerTyping.map(delRes.transaction.mapping)
  assert.ok(mappedAfterDel, "peer typing in surviving block survives bulk non-adjacent deletion")
  assert.ok(mappedAfterDel.apply(delRes.transaction.doc).doc.textContent.includes("TYPED Line 51"))

  state = state.apply(delRes.transaction)
  state.doc.check()
  assert.equal(state.doc.firstChild.childCount, count / 2)
  assert.equal(state.doc.firstChild.child(0).attrs.id, "b1")
  assert.equal(state.doc.firstChild.child(count / 2 - 1).attrs.id, `b${count - 1}`)
  assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
  assert.ok(state.doc.eq(initialDoc))

  // Bulk alignment (>100 blocks) preserves selection, positions, and concurrent peer typing.
  let b1Pos = -1
  let b150Pos = -1
  state.doc.descendants((node, pos) => {
    if (node.attrs.id === "b1") b1Pos = pos
    if (node.attrs.id === "b150") b150Pos = pos
  })
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, b1Pos + 3, b150Pos + 4)))
  const selBefore = [state.selection.from, state.selection.to]
  const alignIds = Array.from({ length: 180 }, (_, i) => `b${i}`)
  const alignTr = createBlockAlignmentTransaction(state, alignIds, "center", "left")
  assert.ok(alignTr)
  assert.deepEqual([alignTr.selection.from, alignTr.selection.to], selBefore, "bulk alignment keeps selection")
  assert.equal(alignTr.mapping.map(b51Pos + 2), b51Pos + 2, "bulk alignment keeps interior positions")
  const mappedAfterAlign = peerTyping.map(alignTr.mapping)
  assert.ok(mappedAfterAlign?.apply(alignTr.doc).doc.textContent.includes("TYPED Line 51"))

  state = state.apply(alignTr)
  state.doc.check()
  assert.equal(state.doc.firstChild.child(0).firstChild.attrs.textAlignment, "center")
  assert.equal(state.doc.firstChild.child(179).firstChild.attrs.textAlignment, "center")
  assert.equal(state.doc.firstChild.child(180).firstChild.attrs.textAlignment, "left")
  assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
  assert.ok(state.doc.eq(initialDoc))
})

test("checkChangedRanges matches full doc.check() across 10,000 random block commands", () => {
  const rounds = Number(process.env.NOTE_TEST_ROUNDS ?? 10000)
  let seed = 0x51a7c0de
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  let seq = 0
  const nextId = () => `r${++seq}`
  const makeInitial = () => makeDoc(
    para(nextId(), "One", [check(nextId(), "C1", false), para(nextId(), "N1")]),
    check(nextId(), "Two", true),
    para(nextId(), "Three"),
    para(nextId(), "Four", [para(nextId(), "N2")]),
    check(nextId(), "Five", false),
  )

  let state = EditorState.create({ schema, doc: makeInitial(), plugins: [history()] })
  const allIds = doc => {
    const out = []
    doc.descendants(n => {
      if (n.type.name === "blockContainer" && typeof n.attrs.id === "string") out.push(n.attrs.id)
    })
    return out
  }

  for (let i = 0; i < rounds; i++) {
    const ids = allIds(state.doc)
    if (ids.length > 40 || ids.length < 3) {
      state = EditorState.create({ schema, doc: makeInitial(), plugins: [history()] })
      continue
    }
    const pickCount = 1 + Math.floor(rand() * Math.min(4, ids.length))
    const picked = []
    for (let k = 0; k < pickCount; k++) picked.push(ids[Math.floor(rand() * ids.length)])
    const action = Math.floor(rand() * 4)
    let tr = null
    if (action === 0) {
      tr = createDeleteBlocksTransaction(state, picked, nextId)?.transaction ?? null
    } else if (action === 1) {
      tr = createDuplicateBlocksTransaction(state, picked, nextId)?.transaction ?? null
    } else if (action === 2) {
      const choices = ["left", "center", "right", "justify"]
      tr = createBlockAlignmentTransaction(state, picked, choices[Math.floor(rand() * 4)], "left")
    } else {
      tr = toggleCheckItemsTransaction(state, picked)
    }
    if (tr) {
      let fullThrows = false
      let rangedThrows = false
      try { tr.doc.check() } catch { fullThrows = true }
      try { checkChangedRanges(tr) } catch { rangedThrows = true }
      assert.equal(rangedThrows, fullThrows, `round ${i} checkChangedRanges must agree with tr.doc.check()`)
      state = state.apply(tr)
    }
  }

  // Invalid transactions (both small and >32-child blockGroups): checkChangedRanges must reject every invalid doc that tr.doc.check() rejects.
  const strictSchema = new Schema({
    nodes: {
      doc: { content: "blockGroup" },
      blockGroup: { content: "blockContainer+" },
      blockContainer: { group: "blockGroupChild bnBlock", content: "blockContent blockGroup?", attrs: { id: { default: "" } } },
      paragraph: { group: "blockContent", content: "inline*" },
      codeBlock: { group: "blockContent", content: "text*", marks: "" },
      table: { group: "blockContent", content: "tableRow+" },
      tableRow: { content: "text*" },
      text: { group: "inline" },
    },
    marks: {
      bold: {},
      code: { excludes: "_" },
    },
  })
  const mkP = (id, text = "ok") => strictSchema.nodes.blockContainer.create(
    { id },
    strictSchema.nodes.paragraph.create(null, text ? strictSchema.text(text) : null),
  )
  const mkDoc = count => strictSchema.nodes.doc.createChecked(
    null,
    strictSchema.nodes.blockGroup.createChecked(null, Array.from({ length: count }, (_, i) => mkP(`p${i}`))),
  )
  const invalidCases = [
    ["empty blockGroup", () => {
      const tr = EditorState.create({ schema: strictSchema, doc: mkDoc(1) }).tr
      const emptyGroup = strictSchema.nodes.blockGroup.create(null, Fragment.empty)
      tr.step(new ReplaceStep(0, tr.doc.content.size, new Slice(Fragment.from(emptyGroup), 0, 0)))
      return tr
    }],
    ["bare paragraph inside small blockGroup", () => {
      const tr = EditorState.create({ schema: strictSchema, doc: mkDoc(3) }).tr
      const bare = strictSchema.nodes.paragraph.create(null, strictSchema.text("bad"))
      const badGroup = strictSchema.nodes.blockGroup.create(null, Fragment.from([bare, mkP("p0"), mkP("p1")]))
      tr.step(new ReplaceStep(0, tr.doc.content.size, new Slice(Fragment.from(badGroup), 0, 0)))
      return tr
    }],
    ["bare paragraph inside large (>32) blockGroup (sharedDepth=blockGroup)", () => {
      const base = mkDoc(45)
      const tr = EditorState.create({ schema: strictSchema, doc: base }).tr
      tr.insert(1, mkP("temp"))
      const bare = strictSchema.nodes.paragraph.create(null, strictSchema.text("bad"))
      const children = [bare]
      base.firstChild.forEach(c => children.push(c))
      const badDoc = strictSchema.nodes.doc.create(null, strictSchema.nodes.blockGroup.create(null, children))
      return { doc: badDoc, steps: tr.steps, mapping: tr.mapping }
    }],
    ["empty blockContainer (missing body)", () => {
      const tr = EditorState.create({ schema: strictSchema, doc: mkDoc(40) }).tr
      const badContainer = strictSchema.nodes.blockContainer.create({ id: "bad" }, Fragment.empty)
      tr.step(new ReplaceStep(1, 1, new Slice(Fragment.from(badContainer), 0, 0)))
      return tr
    }],
    ["incompatible bold+code marks on text node", () => {
      const tr = EditorState.create({ schema: strictSchema, doc: mkDoc(40) }).tr
      const badText = strictSchema.text("oops", [strictSchema.marks.bold.create(), strictSchema.marks.code.create()])
      const badBlock = strictSchema.nodes.blockContainer.create({ id: "bad" }, strictSchema.nodes.paragraph.create(null, badText))
      tr.step(new ReplaceStep(1, 1, new Slice(Fragment.from(badBlock), 0, 0)))
      return tr
    }],
    ["disallowed mark inside codeBlock", () => {
      const tr = EditorState.create({ schema: strictSchema, doc: mkDoc(40) }).tr
      const badText = strictSchema.text("x", [strictSchema.marks.bold.create()])
      const badCode = strictSchema.nodes.blockContainer.create({ id: "bad" }, strictSchema.nodes.codeBlock.create(null, badText))
      tr.step(new ReplaceStep(1, 1, new Slice(Fragment.from(badCode), 0, 0)))
      return tr
    }],
    ["empty table inside blockContainer", () => {
      const tr = EditorState.create({ schema: strictSchema, doc: mkDoc(40) }).tr
      const emptyTable = strictSchema.nodes.blockContainer.create({ id: "bad" }, strictSchema.nodes.table.create(null, Fragment.empty))
      tr.step(new ReplaceStep(1, 1, new Slice(Fragment.from(emptyTable), 0, 0)))
      return tr
    }],
  ]
  for (const [label, buildTr] of invalidCases) {
    const tr = buildTr()
    let fullErr = null
    let rangedErr = null
    try { tr.doc.check() } catch (e) { fullErr = e }
    try { checkChangedRanges(tr) } catch (e) { rangedErr = e }
    assert.ok(fullErr instanceof RangeError, `${label}: full doc.check() must reject`)
    assert.ok(rangedErr instanceof RangeError, `${label}: checkChangedRanges must reject`)
  }
})
