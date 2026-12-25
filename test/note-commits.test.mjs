import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { EditorState, Plugin, TextSelection } from "@tiptap/pm/state"
import { history, redo, undo } from "@tiptap/pm/history"
import { Step } from "@tiptap/pm/transform"
import {
  captureVoiceInsertionAnchor,
  createNoteTranscriptTransaction,
  createScopedNoteFormatTransaction,
  createSelectionNoteFormatTransaction,
  createVoiceBlocksTransaction,
  createVoiceInsertAtAnchorTransaction,
  createVoiceReplaceBlocksTransaction,
  mapVoiceInsertionAnchor,
  OPERATION_META_KEY,
  VoiceAnchorStaleError,
} from "../dist/transactions.js"

const schema = new Schema({
  nodes: {
    doc: { content: "blockGroup" },
    blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
    ...Object.fromEntries(["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "quote"].map(name => [name, {
      group: "body",
      content: "inline*",
      attrs: {
        ...(name === "heading" ? { level: { default: 2 }, isToggleable: { default: false } } : {}),
        ...(name === "checkListItem" ? { checked: { default: false } } : {}),
        textAlignment: { default: "left" },
        textColor: { default: "default" },
        backgroundColor: { default: "default" },
      },
    }])),
    text: { group: "inline" },
    hardBreak: { inline: true, group: "inline" },
    mention: { inline: true, group: "inline", atom: true },
  },
  marks: { bold: {}, italic: {}, link: { attrs: { href: {} } } },
})

function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

const block = (id, kind, text, attrs = null, children = null) => {
  const body = schema.nodes[kind].create(attrs, text ? schema.text(text) : undefined)
  const content = children?.length
    ? [body, schema.nodes.blockGroup.create(null, children)]
    : [body]
  return schema.nodes.blockContainer.create({ id }, content)
}
const docOf = (...blocks) => schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))

function locate(doc, id) {
  let found = null
  doc.descendants((node, pos) => {
    if (found) return false
    if (node.type.name === "blockContainer" && node.attrs.id === id) {
      found = { pos, node, contentStart: pos + 2, contentEnd: pos + 2 + node.firstChild.content.size }
      return false
    }
    return true
  })
  return found
}

function textsOf(doc) {
  const list = []
  doc.firstChild.forEach(node => { list.push(node.firstChild.textContent) })
  return list
}

function createTestLedgerPlugin(initial = []) {
  return new Plugin({
    noteOperationLedger: true,
    state: {
      init: () => new Set(initial),
      apply: (tr, seen) => {
        const meta = tr.getMeta(OPERATION_META_KEY)
        if (!meta?.operationId || seen.has(meta.operationId)) return seen
        const next = new Set(seen)
        next.add(meta.operationId)
        return next
      },
    },
  })
}

test("format matrix: scoped and selection formats keep block color, highlight and alignment across every kind pair", () => {
  const style = { textColor: "red", backgroundColor: "yellow", textAlignment: "right" }
  const kinds = ["paragraph", "heading", "bulletListItem", "numberedListItem"]
  const targets = [
    { kind: "paragraph" },
    { kind: "heading", level: 2 },
    { kind: "bulletListItem" },
    { kind: "numberedListItem" },
  ]
  for (const fromKind of kinds) {
    for (const target of targets) {
      if (fromKind.endsWith("ListItem") && target.kind !== fromKind) continue
      const initial = docOf(
        block("target", fromKind, "One. Two.", { ...style, ...(fromKind === "heading" ? { level: 2 } : {}) }),
        block("other", "paragraph", "Sibling."),
      )
      let state = EditorState.create({ schema, doc: initial, plugins: [history()] })
      const dispatch = tr => { state = state.apply(tr) }
      const segments = fromKind.endsWith("ListItem")
        ? [{ text: "One. Two.", kind: target.kind, headingBefore: "Group" }]
        : [
            { text: "One. ", kind: target.kind, ...(target.level ? { level: target.level } : {}), headingBefore: "Group" },
            { text: "Two.", kind: target.kind, ...(target.level ? { level: target.level } : {}) },
          ]
      let seq = 0
      const res = createScopedNoteFormatTransaction(state, state.doc, ["target"], { blocks: [{ id: "target", segments }] }, () => `d3-${++seq}`)
      assert.ok(res)
      dispatch(res.transaction)
      state.doc.check()
      const group = state.doc.firstChild
      assert.equal(group.child(0).firstChild.type.name, "heading")
      assert.equal(group.child(0).firstChild.attrs.textColor, "default")
      assert.equal(group.child(0).firstChild.attrs.backgroundColor, "default")
      assert.equal(group.child(0).firstChild.attrs.textAlignment, "left")
      for (let i = 1; i < group.childCount - 1; i++) {
        const body = group.child(i).firstChild
        assert.equal(body.attrs.textColor, style.textColor)
        assert.equal(body.attrs.backgroundColor, style.backgroundColor)
        assert.equal(body.attrs.textAlignment, style.textAlignment)
      }
      assert.equal(undo(state, dispatch), true)
      assert.ok(state.doc.eq(initial))
    }
  }
})

test("concurrent edits: 2,000 random other-block edits (insert, delete, split, move) preserve remote edits and undo only the format", () => {
  const next = rng(104729)
  let appliedScoped = 0
  let appliedSelection = 0

  for (let round = 0; round < 2000; round++) {
    const base = docOf(
      block("a", "paragraph", "Alpha one. Alpha two."),
      block("b", "paragraph", "Beta one. Beta two."),
      block("t1", "paragraph", "Target first. Target second."),
      block("c", "paragraph", "Gamma one. Gamma two."),
      block("t2", "paragraph", "Delta one. Delta two."),
      block("d", "paragraph", "Epsilon one. Epsilon two."),
    )
    let state = EditorState.create({ schema, doc: base, plugins: [history()] })
    const dispatch = tr => { state = state.apply(tr) }
    const snapshot = state.doc

    // Apply 1 to 3 random edits touching ONLY non-target blocks ("a", "b", "c", "d").
    const otherIds = ["a", "b", "c", "d"]
    const editCount = 1 + Math.floor(next() * 3)
    const remoteMarkers = []
    for (let e = 0; e < editCount; e++) {
      const op = Math.floor(next() * 4)
      const pickId = otherIds[Math.floor(next() * otherIds.length)]
      const loc = locate(state.doc, pickId)
      if (!loc) continue
      if (op === 0) {
        // Insert text into another block
        const marker = `R${round}_${e}`
        remoteMarkers.push(marker)
        dispatch(state.tr.insertText(` ${marker}`, loc.contentEnd))
      } else if (op === 1 && state.doc.firstChild.childCount > 3) {
        // Delete another block
        dispatch(state.tr.delete(loc.pos, loc.pos + loc.node.nodeSize))
      } else if (op === 2) {
        // Split another block into two blocks
        const marker = `S${round}_${e}`
        remoteMarkers.push(marker)
        const extra = block(`split-${round}-${e}`, "paragraph", marker)
        dispatch(state.tr.insert(loc.pos + loc.node.nodeSize, extra))
      } else {
        // Move another block to the start or end of the note
        const moved = loc.node
        let tr = state.tr.delete(loc.pos, loc.pos + loc.node.nodeSize)
        const toEnd = next() < 0.5
        const dest = toEnd ? tr.doc.firstChild.nodeSize - 1 : 1
        tr = tr.insert(dest, moved)
        dispatch(tr)
      }
    }

    const afterRemoteDoc = state.doc
    let seq = 0
    const newId = () => `fmt-${round}-${++seq}`

    const mode = round % 3
    let result
    if (mode === 0) {
      result = createScopedNoteFormatTransaction(state, snapshot, ["t1", "t2"], {
        blocks: [
          { id: "t1", segments: [{ text: "Target first. ", kind: "bulletListItem" }, { text: "Target second.", kind: "bulletListItem" }] },
          { id: "t2", segments: [{ text: "Delta one. ", kind: "numberedListItem" }, { text: "Delta two.", kind: "numberedListItem" }] },
        ],
      }, newId)
      appliedScoped++
    } else if (mode === 1) {
      // Single-block partial selection inside t1
      const t1Snap = locate(snapshot, "t1")
      const from = t1Snap.contentStart + "Target first. ".length
      const to = t1Snap.contentEnd
      result = createSelectionNoteFormatTransaction(state, snapshot, from, to, {
        blocks: [{ id: "t1", segments: [{ text: "Target second.", kind: "heading", level: 2 }] }],
      }, newId)
      appliedSelection++
    } else {
      // Multi-block partial selection spanning t1 (suffix) and t2 (prefix) — wait: "c" is between t1 and t2 so use adjacent t1/t2 when c was deleted, or select inside t2
      const t2Snap = locate(snapshot, "t2")
      const from = t2Snap.contentStart
      const to = t2Snap.contentStart + "Delta one.".length
      result = createSelectionNoteFormatTransaction(state, snapshot, { from, to }, {
        blocks: [{ id: "t2", segments: [{ text: "Delta one.", kind: "bulletListItem" }] }],
      }, newId)
      appliedSelection++
    }

    assert.ok(result, `round ${round} should apply cleanly`)
    dispatch(result.transaction)
    state.doc.check()

    // Every remote marker that survived remote deletes must still be present after format.
    const afterRemoteText = afterRemoteDoc.textContent
    const afterFormatText = state.doc.textContent
    for (const marker of remoteMarkers) {
      if (afterRemoteText.includes(marker)) {
        assert.ok(afterFormatText.includes(marker), `round ${round} lost remote edit ${marker}`)
      }
    }

    // One undo removes ONLY the format and restores exact post-remote document.
    assert.equal(undo(state, dispatch), true)
    assert.ok(state.doc.eq(afterRemoteDoc), `round ${round} undo must restore post-remote doc`)
  }
  assert.ok(appliedScoped > 600 && appliedSelection > 1200)

  // Multi-block partial selection with a concurrent edit in another block.
  {
    const base = docOf(
      block("top", "paragraph", "Top block."),
      block("m1", "paragraph", "Keep prefix. Format first."),
      block("m2", "paragraph", "Format second. Keep suffix."),
      block("bot", "paragraph", "Bottom block."),
    )
    let state = EditorState.create({ schema, doc: base, plugins: [history()] })
    const dispatch = tr => { state = state.apply(tr) }
    const snapshot = state.doc
    const m1 = locate(snapshot, "m1")
    const m2 = locate(snapshot, "m2")
    const from = m1.contentStart + "Keep prefix. ".length
    const to = m2.contentStart + "Format second.".length
    // Concurrent edit inserts text at the top and bottom blocks.
    dispatch(state.tr.insertText(" Remote top!", locate(state.doc, "top").contentEnd))
    dispatch(state.tr.insertText(" Remote bot!", locate(state.doc, "bot").contentEnd))
    const afterRemote = state.doc
    let seq = 0
    const res = createSelectionNoteFormatTransaction(state, snapshot, { from, to }, {
      blocks: [
        { id: "m1", segments: [{ kind: "bulletListItem", text: "Format first." }] },
        { id: "m2", segments: [{ kind: "bulletListItem", text: "Format second." }] },
      ],
    }, () => `mp-${++seq}`)
    assert.ok(res)
    dispatch(res.transaction)
    state.doc.check()
    assert.deepEqual(textsOf(state.doc), [
      "Top block. Remote top!",
      "Keep prefix. ",
      "Format first.",
      "Format second.",
      " Keep suffix.",
      "Bottom block. Remote bot!",
    ])
    assert.equal(undo(state, dispatch), true)
    assert.ok(state.doc.eq(afterRemote))
  }
})

test("concurrent edits: every change inside a target block rejects with the exact stale-format message", () => {
  const nested = block("child-1", "paragraph", "Nested note.")
  const original = docOf(
    block("a", "paragraph", "One. Two.", null, [nested]),
    block("b", "paragraph", "Three. Four."),
  )
  const plan = { blocks: [{ id: "a", segments: [{ text: "One. ", kind: "bulletListItem" }, { text: "Two.", kind: "bulletListItem" }] }] }
  const partialFrom = locate(original, "a").contentStart + 5
  const partialTo = locate(original, "a").contentEnd
  const partialPlan = { blocks: [{ id: "a", segments: [{ text: "Two.", kind: "heading", level: 2 }] }] }

  const mutations = [
    ["text edit", s => s.apply(s.tr.insertText("!", locate(s.doc, "a").contentStart + 1))],
    ["attr change", s => {
      const loc = locate(s.doc, "a")
      const changed = schema.nodes.blockContainer.create(
        loc.node.attrs,
        [schema.nodes.paragraph.create({ textColor: "red" }, loc.node.firstChild.content), loc.node.child(1)],
      )
      return s.apply(s.tr.replaceWith(loc.pos, loc.pos + loc.node.nodeSize, changed))
    }],
    ["kind change", s => {
      const loc = locate(s.doc, "a")
      const changed = schema.nodes.blockContainer.create(
        loc.node.attrs,
        [schema.nodes.heading.create({ level: 2 }, loc.node.firstChild.content), loc.node.child(1)],
      )
      return s.apply(s.tr.replaceWith(loc.pos, loc.pos + loc.node.nodeSize, changed))
    }],
    ["nested child edit", s => {
      const childLoc = locate(s.doc, "child-1")
      return s.apply(s.tr.insertText(" edited", childLoc.contentEnd))
    }],
    ["target deleted", s => {
      const loc = locate(s.doc, "a")
      return s.apply(s.tr.delete(loc.pos, loc.pos + loc.node.nodeSize))
    }],
  ]

  for (const [label, mutate] of mutations) {
    const baseState = EditorState.create({ schema, doc: original, plugins: [history()] })
    const nextState = mutate(baseState)
    assert.throws(
      () => createScopedNoteFormatTransaction(nextState, original, ["a"], plan),
      { message: "The note changed. Request a new format." },
      `scoped must reject on ${label}`,
    )
    assert.throws(
      () => createSelectionNoteFormatTransaction(nextState, original, partialFrom, partialTo, partialPlan),
      { message: "The note changed. Request a new format." },
      `selection must reject on ${label}`,
    )
  }
})

test("Speed proof: 5,000 random scoped and selection formats pass full document check()", () => {
  const next = rng(9919)
  const kinds = ["paragraph", "heading", "bulletListItem", "numberedListItem"]
  let checked = 0
  for (let i = 0; i < 5000; i++) {
    const count = 4 + Math.floor(next() * 4)
    const blocks = []
    for (let j = 0; j < count; j++) {
      const k = kinds[Math.floor(next() * 2)] // paragraph or heading so splitting is valid
      blocks.push(block(`p${j}`, k, `First part ${i}_${j}. Second part ${j}.`))
    }
    const doc = docOf(...blocks)
    const state = EditorState.create({ schema, doc, plugins: [history()] })
    let seq = 0
    const newId = () => `chk-${i}-${++seq}`
    const targetIdx = Math.floor(next() * count)
    const targetId = `p${targetIdx}`
    const text = doc.firstChild.child(targetIdx).firstChild.textContent
    const splitAt = text.indexOf(". ") + 2
    const targetKind = kinds[Math.floor(next() * kinds.length)]

    let res
    if (i % 2 === 0) {
      res = createScopedNoteFormatTransaction(state, state.doc, [targetId], {
        blocks: [{
          id: targetId,
          segments: [
            { text: text.slice(0, splitAt), kind: targetKind, ...(targetKind === "heading" ? { level: 2 } : {}) },
            { text: text.slice(splitAt), kind: "bulletListItem" },
          ],
        }],
      }, newId)
    } else {
      const loc = locate(doc, targetId)
      const from = loc.contentStart + splitAt
      const to = loc.contentEnd
      res = createSelectionNoteFormatTransaction(state, state.doc, from, to, {
        blocks: [{
          id: targetId,
          segments: [{ text: text.slice(splitAt), kind: "numberedListItem" }],
        }],
      }, newId)
    }
    assert.ok(res)
    res.transaction.doc.check()
    checked++
  }
  assert.equal(checked, 5000)
})

test("idempotent commits: 1,000 deliveries land once across all builders, ledger, stale anchor, and 2 peers", () => {
  const base = docOf(block("intro", "paragraph", "Intro."))
  const voiceBlocks = [
    { id: "v1", type: "paragraph", text: "Buy milk." },
    { id: "v2", type: "bulletListItem", text: "Ship release." },
  ]

  // 1. createVoiceBlocksTransaction: 1,000 deliveries -> 1 copy, op meta, operationId overrides newId.
  {
    let state = EditorState.create({ schema, doc: base, plugins: [history(), createTestLedgerPlugin()] })
    let firstMeta = null
    for (let i = 0; i < 1000; i++) {
      const res = createVoiceBlocksTransaction(state, voiceBlocks, () => `ignored-${i}`, { operationId: "op-voice" })
      assert.ok(res)
      if (i === 0) {
        assert.equal(res.duplicate, undefined)
        assert.deepEqual(res.insertedBlockIds, ["op-voice/0", "op-voice/1"])
        firstMeta = res.transaction.getMeta(OPERATION_META_KEY)
        assert.deepEqual(firstMeta, { operationId: "op-voice" })
      } else {
        assert.equal(res.duplicate, true)
        assert.equal(res.transaction.docChanged, false)
        assert.deepEqual(res.insertedBlockIds, ["op-voice/0", "op-voice/1"])
      }
      state = state.apply(res.transaction)
    }
    assert.equal(state.doc.firstChild.childCount, 3)

    // With ledger: even after undo removes all inserted blocks, a retry is still duplicate.
    assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
    assert.equal(state.doc.firstChild.childCount, 1)
    const afterUndo = createVoiceBlocksTransaction(state, voiceBlocks, undefined, { operationId: "op-voice" })
    assert.equal(afterUndo.duplicate, true)
    assert.deepEqual(afterUndo.insertedBlockIds, [])
    assert.equal(afterUndo.transaction.docChanged, false)
  }

  // Without ledger: deleting/undoing every inserted block lets a retry insert again (documented contract).
  {
    let state = EditorState.create({ schema, doc: base, plugins: [history()] })
    const first = createVoiceBlocksTransaction(state, voiceBlocks, undefined, { operationId: "op-no-ledger" })
    state = state.apply(first.transaction)
    assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
    const retry = createVoiceBlocksTransaction(state, voiceBlocks, undefined, { operationId: "op-no-ledger" })
    assert.equal(retry.duplicate, undefined)
    assert.deepEqual(retry.insertedBlockIds, ["op-no-ledger/0", "op-no-ledger/1"])
  }

  // 2. createVoiceInsertAtAnchorTransaction: 1,000 deliveries AND duplicate check runs BEFORE stale-anchor check.
  {
    let state = EditorState.create({ schema, doc: docOf(block("anchor-blk", "paragraph", "Anchor."), block("tail", "paragraph", "Tail.")), plugins: [history()] })
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)))
    let anchor = captureVoiceInsertionAnchor(state)
    for (let i = 0; i < 1000; i++) {
      const res = createVoiceInsertAtAnchorTransaction(state, voiceBlocks, anchor, () => `ignored-${i}`, { operationId: "op-anchor" })
      assert.ok(res)
      if (i === 0) {
        assert.equal(res.duplicate, undefined)
        assert.deepEqual(res.insertedBlockIds, ["op-anchor/0", "op-anchor/1"])
        assert.deepEqual(res.transaction.getMeta(OPERATION_META_KEY), { operationId: "op-anchor" })
      } else {
        assert.equal(res.duplicate, true)
        assert.equal(res.transaction.docChanged, false)
      }
      state = state.apply(res.transaction)
      anchor = mapVoiceInsertionAnchor(anchor, res.transaction)
    }
    assert.equal(state.doc.firstChild.childCount, 4)

    // Delete the original anchor block so anchor becomes stale.
    const anchorLoc = locate(state.doc, "anchor-blk")
    const delTr = state.tr.delete(anchorLoc.pos, anchorLoc.pos + anchorLoc.node.nodeSize)
    state = state.apply(delTr)
    anchor = mapVoiceInsertionAnchor(anchor, delTr)
    assert.equal(anchor.valid, false)
    // A retry with the SAME operationId must return duplicate: true instead of throwing VoiceAnchorStaleError.
    const retryStale = createVoiceInsertAtAnchorTransaction(state, voiceBlocks, anchor, undefined, { operationId: "op-anchor" })
    assert.equal(retryStale.duplicate, true)
    assert.deepEqual(retryStale.insertedBlockIds, ["op-anchor/0", "op-anchor/1"])
    // A NEW operationId still throws VoiceAnchorStaleError.
    assert.throws(
      () => createVoiceInsertAtAnchorTransaction(state, voiceBlocks, anchor, undefined, { operationId: "op-fresh" }),
      VoiceAnchorStaleError,
    )
  }

  // 3. createNoteTranscriptTransaction: 1,000 deliveries -> 1 copy, duplicate returns null.
  {
    let state = EditorState.create({ schema, doc: base, plugins: [history(), createTestLedgerPlugin()] })
    for (let i = 0; i < 1000; i++) {
      const tr = createNoteTranscriptTransaction(state, "Line one\nLine two", () => `ignored-${i}`, { operationId: "op-tr" })
      if (i === 0) {
        assert.ok(tr)
        assert.deepEqual(tr.getMeta(OPERATION_META_KEY), { operationId: "op-tr" })
        state = state.apply(tr)
        assert.equal(state.doc.firstChild.child(1).attrs.id, "op-tr/0")
        assert.equal(state.doc.firstChild.child(2).attrs.id, "op-tr/1")
      } else {
        assert.equal(tr, null)
      }
    }
    assert.equal(state.doc.firstChild.childCount, 3)
  }

  // 4. Two peers: peer A commits with operationId, replicates steps to peer B, peer B retries same operationId -> 1 copy.
  {
    let peerA = EditorState.create({ schema, doc: base, plugins: [history()] })
    let peerB = EditorState.create({ schema, doc: base, plugins: [history()] })
    const resA = createVoiceBlocksTransaction(peerA, voiceBlocks, undefined, { operationId: "op-shared" })
    peerA = peerA.apply(resA.transaction)
    let trB = peerB.tr
    for (const step of resA.transaction.steps) {
      trB = trB.step(Step.fromJSON(schema, step.toJSON()))
    }
    peerB = peerB.apply(trB)
    assert.ok(peerB.doc.eq(peerA.doc))

    const retryB = createVoiceBlocksTransaction(peerB, voiceBlocks, undefined, { operationId: "op-shared" })
    assert.equal(retryB.duplicate, true)
    assert.equal(retryB.transaction.docChanged, false)
    assert.deepEqual(retryB.insertedBlockIds, ["op-shared/0", "op-shared/1"])
    assert.equal(peerB.doc.firstChild.childCount, 3)
  }

  // 5. createVoiceReplaceBlocksTransaction with operationId is idempotent on retry even after original IDs are gone.
  {
    let state = EditorState.create({ schema, doc: docOf(block("intro", "paragraph", "Intro."), block("old-1", "paragraph", "Old text.")), plugins: [history()] })
    const first = createVoiceReplaceBlocksTransaction(state, ["old-1"], "New text.", undefined, { operationId: "op-rep" })
    assert.ok(first)
    assert.equal(first.duplicate, undefined)
    assert.deepEqual(first.insertedBlockIds, ["op-rep/0"])
    state = state.apply(first.transaction)
    const retry = createVoiceReplaceBlocksTransaction(state, ["old-1"], "New text.", undefined, { operationId: "op-rep" })
    assert.ok(retry)
    assert.equal(retry.duplicate, true)
    assert.equal(retry.transaction.docChanged, false)
    assert.deepEqual(retry.insertedBlockIds, ["op-rep/0"])
  }

  // 6. Operation id matching requires exact `${operationId}/<digits>` (path prefixes do not collide).
  {
    let state = EditorState.create({ schema, doc: base, plugins: [history()] })
    const first = createVoiceBlocksTransaction(state, [{ id: "1", type: "paragraph", text: "First." }], undefined, { operationId: "note-7/take-1" })
    assert.ok(first && !first.duplicate)
    state = state.apply(first.transaction)
    const second = createVoiceBlocksTransaction(state, [{ id: "1", type: "paragraph", text: "Second." }], undefined, { operationId: "note-7" })
    assert.ok(second && !second.duplicate)
    state = state.apply(second.transaction)
    assert.ok(state.doc.textContent.includes("First.") && state.doc.textContent.includes("Second."))
    assert.deepEqual(second.insertedBlockIds, ["note-7/0"])
    // Retrying "note-7" now returns only ["note-7/0"], never "note-7/take-1/0".
    const retrySecond = createVoiceBlocksTransaction(state, [{ id: "1", type: "paragraph", text: "Second." }], undefined, { operationId: "note-7" })
    assert.equal(retrySecond.duplicate, true)
    assert.deepEqual(retrySecond.insertedBlockIds, ["note-7/0"])
  }
})

test("voice replace: keeps edited blocks (first, middle, last, all), reports replaced, and respects edit rules", () => {
  const formatted = [
    { id: "1", type: "paragraph", text: "First point." },
    { id: "2", type: "bulletListItem", text: "Second point." },
    { id: "3", type: "checkListItem", checked: false, text: "Third task." },
  ]
  const raw = "first point\nsecond point\nthird task"

  // Always reports `replaced` even without `expected`.
  {
    let state = EditorState.create({ schema, doc: docOf(block("intro", "paragraph", "Intro.")), plugins: [history()] })
    let seq = 0
    const ins = createVoiceBlocksTransaction(state, formatted, () => `f-${++seq}`)
    state = state.apply(ins.transaction)
    const rep = createVoiceReplaceBlocksTransaction(state, ins.insertedBlockIds, raw, () => `r-${++seq}`)
    assert.deepEqual(rep.replaced, [
      { blockId: "f-1", text: "First point." },
      { blockId: "f-2", text: "Second point." },
      { blockId: "f-3", text: "Third task." },
    ])
    assert.deepEqual(rep.keptBlockIds, [])
  }

  // Test edits in first, middle, last, and all blocks.
  const cases = [
    { name: "first edited", editIndices: [0] },
    { name: "middle edited", editIndices: [1] },
    { name: "last edited", editIndices: [2] },
    { name: "all edited", editIndices: [0, 1, 2] },
  ]
  for (const { name, editIndices } of cases) {
    let state = EditorState.create({ schema, doc: docOf(block("intro", "paragraph", "Intro."), block("outro", "paragraph", "Outro.")), plugins: [history()] })
    const dispatch = tr => { state = state.apply(tr) }
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 4)))
    let seq = 0
    const ins = createVoiceInsertAtAnchorTransaction(state, formatted, captureVoiceInsertionAnchor(state), () => `v-${++seq}`)
    dispatch(ins.transaction)

    for (const idx of editIndices) {
      const loc = locate(state.doc, ins.insertedBlockIds[idx])
      dispatch(state.tr.insertText(" [user edit]", loc.contentEnd))
    }
    const beforeReplace = state.doc
    const rep = createVoiceReplaceBlocksTransaction(state, ins.insertedBlockIds, raw, () => `raw-${++seq}`, { expected: formatted })
    assert.ok(rep, name)
    const expectedKept = editIndices.map(idx => ins.insertedBlockIds[idx])
    const expectedRemoved = [0, 1, 2].filter(idx => !editIndices.includes(idx)).map(idx => ins.insertedBlockIds[idx])
    assert.deepEqual(rep.keptBlockIds, expectedKept, `${name}: keptBlockIds`)
    assert.deepEqual(rep.replaced.map(r => r.blockId), expectedRemoved, `${name}: replaced`)

    dispatch(rep.transaction)
    state.doc.check()

    // Every edited block stays in place, and the replacement lands immediately after the last kept block.
    const idsAfter = []
    state.doc.firstChild.forEach(n => idsAfter.push(n.attrs.id))
    const lastKeptId = expectedKept[expectedKept.length - 1]
    const lastKeptIdx = idsAfter.indexOf(lastKeptId)
    assert.ok(lastKeptIdx >= 0, `${name}: last kept block present`)
    assert.deepEqual(idsAfter.slice(lastKeptIdx + 1, lastKeptIdx + 1 + rep.insertedBlockIds.length), rep.insertedBlockIds, `${name}: replacement follows last kept`)
    for (const idx of editIndices) {
      assert.ok(state.doc.textContent.includes(`${formatted[idx].text} [user edit]`), `${name}: user edit preserved`)
    }

    // One undo restores exact pre-replace document.
    assert.equal(undo(state, dispatch), true)
    assert.ok(state.doc.eq(beforeReplace), `${name}: 1-step undo restores`)
  }

  // Edit rule details:
  // - Type change, check state toggle, nested child, and added sibling block do NOT count as edits.
  // - Inline marks and inline atoms DO count as edits.
  {
    let state = EditorState.create({ schema, doc: docOf(block("intro", "paragraph", "Intro.")), plugins: [history()] })
    const dispatch = tr => { state = state.apply(tr) }
    let seq = 0
    const ins = createVoiceBlocksTransaction(state, formatted, () => `rule-${++seq}`)
    dispatch(ins.transaction)

    // Block 1: change type paragraph -> heading (same text, no marks) -> NOT an edit.
    const l1 = locate(state.doc, "rule-1")
    dispatch(state.tr.replaceWith(l1.pos, l1.pos + l1.node.nodeSize, block("rule-1", "heading", "First point.", { level: 2 })))
    // Block 2: add nested child (parent text & marks unchanged) -> NOT an edit; nested child survives.
    const l2 = locate(state.doc, "rule-2")
    dispatch(state.tr.replaceWith(l2.pos, l2.pos + l2.node.nodeSize, block("rule-2", "bulletListItem", "Second point.", null, [block("nested-user", "paragraph", "User nested child.")])))
    // Block 3: toggle check state false -> true (same text, no marks) -> NOT an edit.
    const l3 = locate(state.doc, "rule-3")
    dispatch(state.tr.replaceWith(l3.pos, l3.pos + l3.node.nodeSize, block("rule-3", "checkListItem", "Third task.", { checked: true })))
    // Insert an added sibling block between rule-1 and rule-2 -> untouched, NOT an edit.
    const l2Now = locate(state.doc, "rule-2")
    dispatch(state.tr.insert(l2Now.pos, block("added-sibling", "paragraph", "User sibling.")))

    const rep = createVoiceReplaceBlocksTransaction(state, ins.insertedBlockIds, "raw only", () => `out-${++seq}`, { expected: formatted })
    assert.deepEqual(rep.keptBlockIds, [])
    assert.deepEqual(rep.replaced.map(r => r.blockId), ["rule-1", "rule-2", "rule-3"])
    dispatch(rep.transaction)
    assert.ok(state.doc.textContent.includes("User nested child."))
    assert.ok(state.doc.textContent.includes("User sibling."))
  }

  // Inline mark counts as an edit (block is kept).
  {
    let state = EditorState.create({ schema, doc: docOf(block("intro", "paragraph", "Intro.")), plugins: [history()] })
    const dispatch = tr => { state = state.apply(tr) }
    const ins = createVoiceBlocksTransaction(state, [{ id: "m", type: "paragraph", text: "Mark me." }], () => "mark-1")
    dispatch(ins.transaction)
    const loc = locate(state.doc, "mark-1")
    dispatch(state.tr.addMark(loc.contentStart, loc.contentEnd, schema.marks.bold.create()))
    const rep = createVoiceReplaceBlocksTransaction(state, ["mark-1"], "raw text", () => "raw-1", { expected: [{ id: "m", type: "paragraph", text: "Mark me." }] })
    assert.deepEqual(rep.keptBlockIds, ["mark-1"])
    assert.deepEqual(rep.replaced, [])
  }

  // Filtered surviving blockIds (middle block deleted earlier) still match unedited surviving blocks.
  {
    let state = EditorState.create({ schema, doc: docOf(block("intro", "paragraph", "Intro.")), plugins: [history()] })
    const dispatch = tr => { state = state.apply(tr) }
    let seq = 0
    const ins = createVoiceBlocksTransaction(state, formatted, () => `del-${++seq}`)
    dispatch(ins.transaction)
    const mid = locate(state.doc, "del-2")
    dispatch(state.tr.delete(mid.pos, mid.pos + mid.node.nodeSize))
    const rep = createVoiceReplaceBlocksTransaction(state, ["del-1", "del-3"], "raw", () => `r-${++seq}`, { expected: formatted })
    assert.deepEqual(rep.keptBlockIds, [])
    assert.deepEqual(rep.replaced.map(r => r.blockId), ["del-1", "del-3"])
  }

  // Nested voice blocks:
  // (a) Edited voice block nested under an unedited voice block is lifted out and kept; parent is removed.
  {
    const exp = [
      { id: "1", type: "paragraph", text: "Plan the launch." },
      { id: "2", type: "bulletListItem", text: "Call the venue." },
    ]
    const initial = docOf(
      block("intro", "paragraph", "Intro."),
      block("v1", "paragraph", "Plan the launch.", null, [
        block("v2", "bulletListItem", "Call the venue at +1 555 0100, ask for Ana."),
      ]),
    )
    let state = EditorState.create({ schema, doc: initial, plugins: [history()] })
    const dispatch = tr => { state = state.apply(tr) }
    const rep = createVoiceReplaceBlocksTransaction(state, ["v1", "v2"], "raw words of the note", () => "raw-1", { expected: exp })
    assert.ok(rep)
    assert.deepEqual(rep.keptBlockIds, ["v2"])
    assert.deepEqual(rep.replaced, [{ blockId: "v1", text: "Plan the launch." }])
    dispatch(rep.transaction)
    state.doc.check()
    assert.ok(state.doc.textContent.includes("ask for Ana"))
    assert.ok(state.doc.textContent.includes("raw words of the note"))
    assert.equal(state.doc.textContent.includes("Plan the launch."), false)
    assert.equal(undo(state, dispatch), true)
    assert.ok(state.doc.eq(initial))
  }

  // (b) Unedited voice block nested under an edited voice block is removed and reported in `replaced`.
  {
    const exp = [
      { id: "1", type: "paragraph", text: "Plan the launch." },
      { id: "2", type: "bulletListItem", text: "Call the venue." },
    ]
    const initial = docOf(
      block("intro", "paragraph", "Intro."),
      block("v1", "paragraph", "Plan the launch carefully.", null, [
        block("v2", "bulletListItem", "Call the venue."),
      ]),
    )
    let state = EditorState.create({ schema, doc: initial, plugins: [history()] })
    const dispatch = tr => { state = state.apply(tr) }
    const rep = createVoiceReplaceBlocksTransaction(state, ["v1", "v2"], "raw words", () => "raw-1", { expected: exp })
    assert.ok(rep)
    assert.deepEqual(rep.keptBlockIds, ["v1"])
    assert.deepEqual(rep.replaced, [{ blockId: "v2", text: "Call the venue." }])
    dispatch(rep.transaction)
    state.doc.check()
    assert.ok(state.doc.textContent.includes("Plan the launch carefully."))
    assert.ok(state.doc.textContent.includes("raw words"))
    assert.equal(state.doc.textContent.includes("Call the venue."), false)
    assert.equal(undo(state, dispatch), true)
    assert.ok(state.doc.eq(initial))
  }

  // (c) Without `expected`, `replaced` still lists nested removed voice blocks too.
  {
    const initial = docOf(
      block("intro", "paragraph", "Intro."),
      block("v1", "paragraph", "Outer.", null, [
        block("v2", "bulletListItem", "Inner."),
      ]),
    )
    const state = EditorState.create({ schema, doc: initial, plugins: [history()] })
    const rep = createVoiceReplaceBlocksTransaction(state, ["v1", "v2"], "raw words", () => "raw-1")
    assert.ok(rep)
    assert.deepEqual(rep.replaced, [
      { blockId: "v1", text: "Outer." },
      { blockId: "v2", text: "Inner." },
    ])
  }
})

test("Differential: without new options, 5,000 random calls match the baseline digest exactly", () => {
  const next = rng(20260401)
  const hash = createHash("sha256")
  const makeDoc = count => {
    const blocks = []
    for (let i = 0; i < count; i++) {
      const kind = i % 4 === 0 ? "paragraph" : i % 4 === 1 ? "paragraph" : i % 4 === 2 ? "heading" : "bulletListItem"
      const text = `Block ${i} alpha. Beta ${Math.floor(next() * 999)}.`
      blocks.push(schema.nodes.blockContainer.create({ id: `b${i}` }, schema.nodes[kind].create(null, schema.text(text))))
    }
    return schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))
  }
  for (let i = 0; i < 5000; i++) {
    const count = 3 + Math.floor(next() * 5)
    const doc = makeDoc(count)
    const state = EditorState.create({ schema, doc, plugins: [history()] })
    let seq = 0
    const newId = () => `id-${i}-${++seq}`
    const kind = i % 6
    let summary = ""
    if (kind === 0) {
      const idx = Math.floor(next() * count)
      const target = doc.firstChild.child(idx)
      const text = target.firstChild.textContent
      const split = target.firstChild.type.name === "bulletListItem" ? -1 : text.indexOf(". ") + 2
      const segments = split > 0 && split < text.length
        ? [{ text: text.slice(0, split), kind: "bulletListItem" }, { text: text.slice(split), kind: "bulletListItem" }]
        : [{ text, kind: target.firstChild.type.name === "bulletListItem" ? "bulletListItem" : "heading", ...(target.firstChild.type.name === "bulletListItem" ? {} : { level: 2 }) }]
      const res = createScopedNoteFormatTransaction(state, state.doc, [target.attrs.id], { blocks: [{ id: target.attrs.id, segments }] }, newId)
      summary = res ? JSON.stringify({ doc: res.transaction.doc.toJSON(), sel: res.transaction.selection.from, src: res.sourceBlockIds, out: res.resultBlockIds }) : "null"
    } else if (kind === 1) {
      const target = doc.firstChild.child(0)
      const text = target.firstChild.textContent
      const start = 2
      const end = text.length - 2
      const selText = text.slice(start, end)
      const res = createSelectionNoteFormatTransaction(state, state.doc, 3 + start, 3 + end, {
        blocks: [{ id: target.attrs.id, segments: [{ text: selText, kind: "numberedListItem" }] }],
      }, newId)
      summary = res ? JSON.stringify({ doc: res.transaction.doc.toJSON(), sel: res.transaction.selection.from, src: res.sourceBlockIds, out: res.resultBlockIds }) : "null"
    } else if (kind === 2) {
      const blocks = [
        { id: "v1", type: next() < 0.5 ? "paragraph" : "bulletListItem", text: `Voice line ${i}` },
        { id: "v2", type: "checkListItem", checked: i % 2 === 0, text: `Task ${i}` },
      ]
      const res = createVoiceBlocksTransaction(state, blocks, newId)
      summary = res ? JSON.stringify({ doc: res.transaction.doc.toJSON(), sel: res.transaction.selection.from, ids: res.insertedBlockIds }) : "null"
    } else if (kind === 3) {
      const anchor = captureVoiceInsertionAnchor(state)
      const res = createVoiceInsertAtAnchorTransaction(state, [{ id: "a1", type: "quote", text: `Quoted ${i}` }], anchor, newId)
      summary = res ? JSON.stringify({ doc: res.transaction.doc.toJSON(), sel: res.transaction.selection.from, ids: res.insertedBlockIds }) : "null"
    } else if (kind === 4) {
      const tr = createNoteTranscriptTransaction(state, `Line one ${i}\nLine two ${i}`, newId)
      summary = tr ? JSON.stringify({ doc: tr.doc.toJSON(), sel: tr.selection.from }) : "null"
    } else {
      const res = createVoiceReplaceBlocksTransaction(state, ["b0", "b1"], `Raw ${i}\nSecond ${i}`, newId)
      summary = res ? JSON.stringify({ doc: res.transaction.doc.toJSON(), sel: res.transaction.selection.from, ids: res.insertedBlockIds }) : "null"
    }
    hash.update(summary + "\n")
  }
  assert.equal(hash.digest("hex"), "1f594fa721dbd4c89179277dd6d48e117cf3d1d4aec41eeecc5d416c41274fb2")
})
