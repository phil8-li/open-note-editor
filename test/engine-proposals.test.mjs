import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { history, undo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import {
  acceptNoteProposal,
  appendNoteProposalText,
  applyNoteOperations,
  bindNoteProvenance,
  checkNoteProposal,
  createNoteFormatProposal,
  createNoteOperationLedger,
  createNoteProposal,
  createNoteSession,
  extendNoteProposal,
  findNoteText,
  finishNoteProposal,
  getNoteBlockSchema,
  noteBlocks,
  noteOperationLedgerRecord,
  NoteProposalError,
  openNote,
  previewNoteProposal,
  readNoteProvenance,
  rejectNoteProposal,
  relocateNoteHunk,
  reviewNoteProposal,
} from "../dist/engine/index.js"
import { createNoteAuthority, createNoteSync, noteSyncPlugin } from "../dist/sync.js"

function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

test("proposals (1,000 rounds): three hunks, one remote edit in a random block, random subset accept, exact conflicts and 1-step undo", () => {
  const rounds = Number(process.env.NOTE_TEST_ROUNDS ? Math.min(10000, Number(process.env.NOTE_TEST_ROUNDS)) : 1000)
  const rand = rng(0x9e3779b9)

  for (let r = 0; r < rounds; r++) {
    const initialBlocks = [
      { id: "b0", type: "paragraph", content: `Alpha zero ${r}` },
      { id: "b1", type: "paragraph", content: `Beta one ${r}` },
      { id: "b2", type: "paragraph", content: `Gamma two ${r}` },
      { id: "b3", type: "paragraph", content: `Delta three ${r}` },
    ]
    const { doc } = openNote(initialBlocks)
    let state = EditorState.create({
      schema: doc.type.schema,
      doc,
      plugins: [history(), createNoteOperationLedger()],
    })

    let proposal = createNoteProposal({
      id: `prop-${r}`,
      author: { kind: "agent", id: "assistant", name: "Assistant" },
      sources: [{ id: "s1", blockId: "b0" }],
    })
    proposal = extendNoteProposal(proposal, state.doc, [
      { type: "replace", id: "b0", blocks: [{ type: "paragraph", content: `Hunk0 ${r}` }] },
      { type: "replace", id: "b1", blocks: [{ type: "paragraph", content: `Hunk1 ${r}` }] },
      { type: "replace", id: "b2", blocks: [{ type: "paragraph", content: `Hunk2 ${r}` }] },
    ])
    proposal = finishNoteProposal(proposal, "ready")

    // Remote edit touches one random block out of b0..b3.
    const touchedIdx = Math.floor(rand() * 4)
    const touchedId = `b${touchedIdx}`
    const remote = applyNoteOperations(state, [
      { type: "replaceText", id: touchedId, from: 0, to: 0, expect: "", text: "REMOTE " },
    ])
    assert.equal(remote.status, "applied")
    state = state.apply(remote.transaction)
    const docBeforeAccept = state.doc

    // Round-trip proposal through JSON before accepting a random non-empty subset of hunks.
    const storedProposal = JSON.parse(JSON.stringify(proposal))
    const mask = 1 + Math.floor(rand() * 7) // 1..7 -> non-empty subset of h1, h2, h3
    const chosen = []
    if (mask & 1) chosen.push("h1")
    if (mask & 2) chosen.push("h2")
    if (mask & 4) chosen.push("h3")

    const expectedAccepted = []
    const expectedConflicted = []
    for (const hId of chosen) {
      const idx = Number(hId.slice(1)) - 1
      if (idx === touchedIdx) expectedConflicted.push(hId)
      else expectedAccepted.push(hId)
    }

    const result = acceptNoteProposal(state, storedProposal, chosen)
    assert.deepEqual(result.accepted, expectedAccepted, `round ${r} accepted mismatch`)
    assert.deepEqual(result.conflicts.map(c => c.hunkId), expectedConflicted, `round ${r} conflicts mismatch`)
    for (const c of result.conflicts) {
      assert.equal(c.reason, "block-changed")
      assert.equal(c.blockId, touchedId)
    }

    if (expectedAccepted.length > 0) {
      assert.ok(result.transaction)
      state = state.apply(result.transaction)
      const blocksAfter = noteBlocks(state.doc)
      for (const hId of expectedAccepted) {
        const idx = Number(hId.slice(1)) - 1
        assert.equal(blocksAfter[idx].content[0].text, `Hunk${idx} ${r}`)
      }
      // Untouched & conflicted blocks keep their exact text.
      assert.ok(blocksAfter[touchedIdx].content[0].text.startsWith("REMOTE "))

      // Accepting the same proposal twice returns transaction: null and never duplicates.
      const second = acceptNoteProposal(state, result.proposal, chosen)
      assert.equal(second.transaction, null)
      const staleRetry = acceptNoteProposal(state, storedProposal, chosen)
      assert.equal(staleRetry.transaction, null)

      // One Undo restores the exact pre-accept document (preserving the remote edit).
      assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
      assert.ok(state.doc.eq(docBeforeAccept), `round ${r} one undo must restore pre-accept doc`)
    } else {
      assert.equal(result.transaction, null)
    }
  }
})

test("streaming (1,000 runs): random chunk cuts inside emoji and Chinese text, random cancel, document untouched before accept", () => {
  const runs = Number(process.env.NOTE_TEST_ROUNDS ? Math.min(10000, Number(process.env.NOTE_TEST_ROUNDS)) : 1000)
  const rand = rng(0x1337c0de)
  const samples = [
    "发布计划 🚀👨‍👩‍👧‍👦 完成测试与验证，准备上线！",
    "总结：中文与 English 混排，包含组合字符 e\u0301 和旗帜 🇨🇳✨。",
    "Step 1️⃣: 检查离线队列；Step 2️⃣: 验证中文输入法 🎉。",
  ]

  for (let i = 0; i < runs; i++) {
    const fullText = samples[i % samples.length]
    const { doc } = openNote([{ id: "p1", type: "paragraph", content: "Anchor line" }])
    const state = EditorState.create({ schema: doc.type.schema, doc, plugins: [history(), createNoteOperationLedger()] })
    const initialDoc = state.doc

    let proposal = createNoteProposal({
      id: `stream-${i}`,
      author: { kind: "agent", id: "streamer" },
    })
    proposal = extendNoteProposal(
      proposal,
      state.doc,
      [{ type: "insert", place: { after: "p1" }, blocks: [{ type: "paragraph", content: "" }] }],
      { open: true },
    )

    // Cut the string at arbitrary UTF-16 code-unit positions (including inside surrogate pairs / emoji ZWJ).
    const cancelAt = rand() < 0.3 ? Math.floor(rand() * fullText.length) : -1
    let cursor = 0
    let cancelled = false
    while (cursor < fullText.length) {
      const step = 1 + Math.floor(rand() * 5)
      const nextCursor = Math.min(fullText.length, cursor + step)
      proposal = appendNoteProposalText(proposal, "h1", fullText.slice(cursor, nextCursor))
      cursor = nextCursor

      // Document is never mutated during streaming.
      assert.ok(state.doc.eq(initialDoc))

      if (cancelAt >= 0 && cursor >= cancelAt) {
        proposal = finishNoteProposal(proposal, "cancelled")
        cancelled = true
        break
      }
    }

    if (cancelled) {
      assert.equal(proposal.status, "cancelled")
      assert.throws(
        () => acceptNoteProposal(state, proposal),
        err => err instanceof NoteProposalError && err.code === "proposal-closed",
      )
      assert.ok(state.doc.eq(initialDoc))
    } else {
      // Open hunk cannot be accepted before finishNoteProposal.
      assert.throws(
        () => acceptNoteProposal(state, proposal),
        err => err instanceof NoteProposalError && err.code === "proposal-closed",
      )
      proposal = finishNoteProposal(proposal, "ready")
      const preview = previewNoteProposal(state, proposal)
      assert.equal(preview.conflicts.length, 0)
      assert.ok(state.doc.eq(initialDoc))

      const res = acceptNoteProposal(state, proposal)
      assert.equal(res.conflicts.length, 0)
      assert.ok(res.transaction)
      const nextState = state.apply(res.transaction)
      const saved = noteBlocks(nextState.doc)
      assert.equal(saved.length, 2)
      assert.equal(saved[1].content[0].text, fullText)
    }
  }
})

test("replaceText rebasing, dependent hunks (needs), format proposals, reject, and cross-schema acceptance work cleanly", () => {
  const { doc } = openNote([
    { id: "a", type: "paragraph", content: "Ship on Friday please." },
    { id: "z", type: "paragraph", content: "Unrelated block" },
  ])
  let state = EditorState.create({ schema: doc.type.schema, doc, plugins: [history(), createNoteOperationLedger()] })

  // 1. replaceText rebases when `expect` still appears uniquely after an earlier edit in the same block.
  let p = createNoteProposal({ id: "rebase-1", author: { kind: "agent", id: "a1" } })
  p = extendNoteProposal(p, state.doc, [
    { type: "replaceText", id: "a", from: 8, to: 14, expect: "Friday", text: "Monday" },
  ])
  p = finishNoteProposal(p, "ready")

  // Prefix added to block "a" shifts "Friday" right, still unique on grapheme boundaries.
  state = state.apply(applyNoteOperations(state, [
    { type: "replaceText", id: "a", from: 0, to: 0, expect: "", text: "Note: " },
  ]).transaction)
  assert.deepEqual(checkNoteProposal(state.doc, p), [])
  const accRebased = acceptNoteProposal(state, p)
  assert.equal(accRebased.conflicts.length, 0)
  assert.ok(accRebased.transaction)
  const rebasedBlocks = noteBlocks(state.apply(accRebased.transaction).doc)
  assert.equal(rebasedBlocks[0].content[0].text, "Note: Ship on Monday please.")

  // If "Friday" now occurs twice, replaceText conflicts with text-changed.
  const dupState = state.apply(applyNoteOperations(state, [
    { type: "replaceText", id: "a", from: 28, to: 28, expect: "", text: " Friday" },
  ]).transaction)
  const dupConflicts = checkNoteProposal(dupState.doc, p)
  assert.equal(dupConflicts.length, 1)
  assert.equal(dupConflicts[0].reason, "text-changed")

  // 2. Dependent hunks (`needs`): hunk 2 edits a block inserted by hunk 1.
  let dep = createNoteProposal({ id: "dep-1", author: { kind: "agent", id: "a1" } })
  dep = extendNoteProposal(dep, doc, [
    { type: "insert", place: { after: "z" }, blocks: [{ type: "paragraph", content: "Draft" }] },
  ])
  const insertedId = dep.hunks[0].operation.blocks[0].id
  assert.equal(insertedId, "dep-1/h1/0")
  dep = extendNoteProposal(dep, doc, [
    { type: "replaceText", id: insertedId, from: 0, to: 5, expect: "Draft", text: "Published" },
  ])
  assert.deepEqual(dep.hunks[1].needs, ["h1"])
  dep = finishNoteProposal(dep, "ready")

  const freshState = EditorState.create({ schema: doc.type.schema, doc, plugins: [history(), createNoteOperationLedger()] })
  const onlyH2 = acceptNoteProposal(freshState, dep, ["h2"])
  assert.equal(onlyH2.transaction, null)
  assert.equal(onlyH2.conflicts[0].reason, "needs-hunk")

  const both = acceptNoteProposal(freshState, dep, ["h1", "h2"])
  assert.equal(both.conflicts.length, 0)
  assert.deepEqual(both.accepted, ["h1", "h2"])
  assert.equal(noteBlocks(freshState.apply(both.transaction).doc)[2].content[0].text, "Published")

  // 3. Reject marks hunks rejected and prevents acceptance.
  const rejected = rejectNoteProposal(dep, ["h1"])
  assert.equal(rejected.hunks[0].status, "rejected")
  assert.equal(rejected.hunks[1].status, "pending")

  // 4. createNoteFormatProposal survives an unrelated edit in block z AND works on another schema instance!
  const fmtPlan = {
    blocks: [
      { id: "a", segments: [{ text: "Ship on ", kind: "heading", level: 2 }, { text: "Friday please.", kind: "paragraph" }] },
      { id: "z", segments: [{ text: "Unrelated block", kind: "paragraph" }] },
    ],
  }
  const fmtProposal = createNoteFormatProposal(doc, fmtPlan, {
    id: "fmt-1",
    author: { kind: "agent", id: "formatter" },
  })
  assert.equal(fmtProposal.status, "ready")
  assert.equal(fmtProposal.hunks.length, 1, "unchanged block z creates no hunk")

  // Create a completely separate BlockNoteEditor (different pmSchema instance) and edit block z.
  const otherEditor = BlockNoteEditor.create({
    schema: getNoteBlockSchema(),
    initialContent: noteBlocks(doc),
  })
  let otherState = EditorState.create({
    schema: otherEditor.pmSchema,
    doc: otherEditor.prosemirrorState.doc,
    plugins: [history(), createNoteOperationLedger()],
  })
  otherState = otherState.apply(applyNoteOperations(otherState, [
    { type: "replaceText", id: "z", from: 0, to: 9, expect: "Unrelated", text: "Edited" },
  ]).transaction)

  const appliedAcrossSchema = acceptNoteProposal(otherState, JSON.parse(JSON.stringify(fmtProposal)))
  assert.equal(appliedAcrossSchema.conflicts.length, 0)
  assert.ok(appliedAcrossSchema.transaction)
  const finalBlocks = noteBlocks(otherState.apply(appliedAcrossSchema.transaction).doc)
  assert.equal(finalBlocks[0].type, "heading")
  assert.equal(finalBlocks[1].type, "paragraph")
  assert.equal(finalBlocks[2].content[0].text, "Edited block")
})

test("streaming proposals handle mid-stream accepts/edits, nested needs, hostile stored proposals, limits, and duplicate replaceText without ledger", () => {
  const agent = { kind: "agent", id: "a" }
  const makeState = (blocks, withLedger = true) => {
    const { doc } = openNote(blocks)
    return EditorState.create({ schema: doc.type.schema, doc, plugins: [history(), ...(withLedger ? [createNoteOperationLedger()] : [])] })
  }

  // 1. extendNoteProposal succeeds after hunk 1 was accepted, its block was edited, or its block was removed.
  const baseBlocks = [
    { id: "a", type: "paragraph", content: "Hello cat" },
    { id: "b", type: "paragraph", content: "Beta" },
    { id: "c", type: "paragraph", content: "Gamma" },
  ]
  const catToDog = { type: "replaceText", id: "a", from: 6, to: 9, expect: "cat", text: "dog" }
  const addAfterA = { type: "insert", place: { after: "a" }, blocks: [{ type: "paragraph", content: "new" }] }
  const nextForC = [{ type: "update", id: "c", blockType: "heading" }]

  for (const op of [addAfterA, catToDog]) {
    let s = makeState(baseBlocks)
    const p1 = extendNoteProposal(createNoteProposal({ id: "p", author: agent }), s.doc, [op])
    const acc = acceptNoteProposal(s, p1)
    s = s.apply(acc.transaction)
    const p2 = extendNoteProposal(acc.proposal, s.doc, nextForC)
    assert.equal(p2.hunks.length, 2)
  }
  for (const edit of [
    { type: "replaceText", id: "a", from: 0, to: 0, expect: "", text: "Oh " },
    { type: "remove", ids: ["a"] },
  ]) {
    let s = makeState(baseBlocks)
    const p1 = extendNoteProposal(createNoteProposal({ id: "p", author: agent }), s.doc, [catToDog])
    s = s.apply(applyNoteOperations(s, [edit]).transaction)
    const p2 = extendNoteProposal(p1, s.doc, nextForC)
    assert.equal(p2.hunks.length, 2)
  }

  // 2. needs detects earlier hunks that edit, insert, or remove nested child blocks.
  for (const childOp of [
    { type: "replaceText", id: "c", from: 0, to: 5, expect: "child", text: "kid" },
    { type: "insert", place: { inside: "p" }, blocks: [{ id: "n", type: "paragraph", content: "new" }] },
    { type: "remove", ids: ["c"] },
  ]) {
    const s = makeState([
      { id: "p", type: "paragraph", content: "Parent", children: [{ id: "c", type: "paragraph", content: "child" }] },
      { id: "z", type: "paragraph", content: "z" },
    ])
    const p = extendNoteProposal(createNoteProposal({ id: "p", author: agent }), s.doc, [childOp, { type: "remove", ids: ["p"] }])
    assert.deepEqual(p.hunks[1].needs, ["h1"])
    assert.equal(acceptNoteProposal(s, p, ["h2"]).conflicts[0]?.reason, "needs-hunk")
  }

  // 3. Stored proposals with malformed/null/unknown operations throw NoteProposalError (never TypeError or block-changed).
  const sBase = makeState(baseBlocks)
  const stored = op => ({
    version: 1,
    id: "p",
    author: agent,
    sources: [],
    status: "ready",
    hunks: [{ id: "h1", operation: op, base: {}, needs: [], open: false, status: "pending" }],
  })
  for (const badOp of [null, { type: "remove" }, { type: "explode" }]) {
    assert.throws(() => checkNoteProposal(sBase.doc, stored(badOp)), err => err instanceof NoteProposalError && err.code === "invalid-proposal")
    assert.throws(() => acceptNoteProposal(sBase, stored(badOp)), err => err instanceof NoteProposalError && err.code === "invalid-proposal")
    assert.throws(() => finishNoteProposal(stored(badOp)), err => err instanceof NoteProposalError && err.code === "invalid-proposal")
  }

  // 4. Proposal ID length limit ensures derived block IDs are always valid, and proposal/source character limits are enforced.
  assert.throws(
    () => createNoteProposal({ id: "o".repeat(200), author: agent }),
    err => err instanceof NoteProposalError && err.code === "invalid-proposal",
  )
  const maxProp = extendNoteProposal(createNoteProposal({ id: "o".repeat(160), author: agent }), sBase.doc, [
    { type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "x" }] },
  ])
  assert.equal(maxProp.hunks.length, 1)
  assert.throws(
    () => createNoteProposal({ id: "big-src", author: agent, sources: Array.from({ length: 1001 }, (_, i) => ({ id: `s${i}` })) }),
    err => err instanceof NoteProposalError && err.code === "too-large",
  )
  assert.throws(
    () => createNoteProposal({ id: "big-src-text", author: agent, sources: [{ id: "s1", title: "x".repeat(1_200_000) }] }),
    err => err instanceof NoteProposalError && err.code === "too-large",
  )
  assert.throws(
    () => extendNoteProposal(createNoteProposal({ id: "big-op", author: agent }), sBase.doc, [
      { type: "insert", place: { at: "end" }, blocks: [{ type: "chart", data: "x".repeat(1_200_000) }] },
    ]),
    err => err instanceof NoteProposalError && err.code === "too-large",
  )

  // 5. Streaming hunks one-by-one produces identical hunks as a single batched call (and uses simulation cache).
  const many = makeState(Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, type: "paragraph", content: `Line ${i}` })))
  const ops = Array.from({ length: 100 }, (_, i) => ({ type: "replaceText", id: `m${i}`, from: 0, to: 4, expect: "Line", text: "Item" }))
  let streamed = createNoteProposal({ id: "st", author: agent })
  for (const op of ops) streamed = extendNoteProposal(streamed, many.doc, [op])
  const batched = extendNoteProposal(createNoteProposal({ id: "st", author: agent }), many.doc, ops)
  assert.deepEqual(streamed, batched)

  // 6. Without a ledger, re-accepting a stored replaceText proposal whose replacement contains `expect` never applies twice.
  let noLedger = makeState([{ id: "a", type: "paragraph", content: "one cat" }], false)
  const storedTextProp = JSON.stringify(
    extendNoteProposal(createNoteProposal({ id: "dup-rt", author: agent }), noLedger.doc, [
      { type: "replaceText", id: "a", from: 4, to: 7, expect: "cat", text: "cat and dog" },
    ]),
  )
  const first = acceptNoteProposal(noLedger, JSON.parse(storedTextProp))
  assert.ok(first.transaction)
  noLedger = noLedger.apply(first.transaction)
  const second = acceptNoteProposal(noLedger, JSON.parse(storedTextProp))
  assert.equal(second.transaction, null)
  assert.equal(second.conflicts[0]?.reason, "text-changed")
  assert.equal(noteBlocks(noLedger.doc)[0].content[0].text, "one cat and dog")
})

// --- Companion per-hunk provenance, relocation & 300-paragraph adversarial suite ---

const DUPLICATE_WARNING = "Disconnect the power before you open the cover."
const UPDATED_WARNING = "Disconnect the power before you remove the cover."
const MANUAL_STRICT = { documentId: "thermal-pump-manual-a" }

function deepFreeze(value) {
  if (!value || typeof value !== "object") return value
  Object.freeze(value)
  for (const key of Object.keys(value)) deepFreeze(value[key])
  return value
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

function buildManualBlocks() {
  return Array.from({ length: 300 }, (_, idx) => {
    const n = idx + 1
    const content = n === 40 || n === 140 || n === 240
      ? DUPLICATE_WARNING
      : n % 2 === 1
        ? `Section ${n}: the thermal pump controller reads sensor ${n} every 5 seconds.`
        : `第${n}节：热泵控制器每5秒读取一次传感器${n}。`
    return { id: `p${n}`, type: "paragraph", content }
  })
}

function blockText(doc, id) {
  const block = noteBlocks(doc).find(b => b.id === id)
  if (!block || !Array.isArray(block.content)) return ""
  return block.content.map(c => (typeof c === "string" ? c : c.text ?? "")).join("")
}

function docSignature(doc) {
  return noteBlocks(doc).map(b => `${b.id}|${Array.isArray(b.content) ? b.content.map(c => c.text ?? "").join("") : ""}|${b.props?.textColor ?? "default"}`)
}

function replaceTextOp(doc, id, expect, text) {
  const full = blockText(doc, id)
  const from = full.indexOf(expect)
  assert.ok(from >= 0, `expected "${expect}" in block ${id}`)
  return { type: "replaceText", id, from, to: from + expect.length, expect, text }
}

function buildManualFixture() {
  const blocks = buildManualBlocks()
  const { doc } = openNote(blocks)
  const sources = Array.from({ length: 12 }, (_, i) => ({ id: `s${i + 1}`, title: `Thermal pump data sheet ${i + 1}` }))
  let proposal = createNoteProposal({ id: "rev-7", author: { kind: "agent", id: "manual-editor" }, sources })
  proposal = extendNoteProposal(proposal, doc, [
    replaceTextOp(doc, "p11", "5 seconds", "2 seconds"),
    replaceTextOp(doc, "p12", "每5秒", "每2秒"),
    { type: "update", id: "p20", props: { textColor: "red" } },
    replaceTextOp(doc, "p140", "open", "remove"),
    { type: "insert", place: { after: "p50" }, blocks: [{ type: "paragraph", content: "Calibrate the thermal sensor at 25 °C." }] },
    { type: "insert", place: { after: "rev-7/h5/0" }, blocks: [{ type: "paragraph", content: "在25 °C下校准温度传感器。" }] },
    { type: "replace", id: "p75", blocks: [{ type: "paragraph", content: "Set the pump pressure to 3 bar." }] },
    { type: "replaceText", id: "p75", from: 25, to: 30, expect: "3 bar", text: "4 bar" },
    { type: "move", ids: ["p100"], place: { after: "p200" } },
    { type: "remove", ids: ["p250"] },
    replaceTextOp(doc, "p160", "热泵控制器", "温控阀控制器"),
    { type: "insert", place: { after: "p299" }, blocks: [{ type: "paragraph", content: "End of checklist. 检查表结束。" }] },
  ])
  proposal = finishNoteProposal(proposal, "ready")
  const hunkIds = proposal.hunks.map(h => h.id)
  const sourceVersions = hunkIds.map((_, i) => ({ id: `s${i + 1}`, version: "A" }))
  const provenance = bindNoteProvenance(
    proposal,
    hunkIds.map((hunkId, i) => ({
      hunkId,
      sourceId: `s${i + 1}`,
      sourceVersion: "A",
      place: { blockId: `src-${i + 1}`, from: 0, to: 12, quote: `Spec line ${i + 1}` },
    })),
  )
  return { blocks, doc, proposal, hunkIds, sourceVersions, provenance }
}

function openStrictState(doc, strict = MANUAL_STRICT, record = undefined) {
  return EditorState.create({
    schema: doc.type.schema,
    doc,
    plugins: [history(), createNoteOperationLedger({ strict, ...(record ? { record } : {}) })],
  })
}

function applyAccepted(state, proposal, hunkIds) {
  const res = acceptNoteProposal(state, proposal, hunkIds)
  return [res.transaction ? state.apply(res.transaction) : state, res]
}

function createMemoryStorage() {
  const store = new Map()
  return {
    get: async key => store.get(key) ?? null,
    set: async (key, value) => { store.set(key, value) },
    delete: async key => { store.delete(key) },
  }
}

// Shared verifiers reused across positive cases and negative controls.
function verifySourceSwap(reviews, changedId, depAffectedIds, expectedValidCount) {
  const byId = new Map(reviews.map(r => [r.hunkId, r]))
  assert.equal(byId.get(changedId)?.source, "source-changed", `${changedId} must be source-changed`)
  for (const depId of depAffectedIds) {
    assert.equal(byId.get(depId)?.source, "dependency-affected", `${depId} must be dependency-affected`)
    assert.ok(byId.get(depId)?.through.includes(changedId), `${depId}.through must include ${changedId}`)
  }
  const validRows = reviews.filter(r => r.source === "valid")
  assert.equal(validRows.length, expectedValidCount, `expected exactly ${expectedValidCount} valid hunks`)
}

function verifyResultDoc(doc, goldenSignature, label = "result doc") {
  assert.deepEqual(docSignature(doc), goldenSignature, `${label} must equal fixed-order golden document`)
  const ids = noteBlocks(doc).map(b => b.id)
  assert.equal(new Set(ids).size, ids.length, `${label} must have unique block ids`)
}

function verifyDuplicateSentenceTarget(doc, targetId, untouchedIds, originalSentence, updatedSentence) {
  assert.equal(blockText(doc, targetId), updatedSentence, `${targetId} must contain the updated sentence`)
  for (const id of untouchedIds) {
    assert.equal(blockText(doc, id), originalSentence, `${id} must remain untouched`)
  }
}

function verifyDependencyImpact(reviews, dependentId, rootId) {
  const row = reviews.find(r => r.hunkId === dependentId)
  assert.ok(row, `review row for ${dependentId} must exist`)
  assert.equal(row.source, "dependency-affected", `${dependentId} must be dependency-affected`)
  assert.ok(row.through.includes(rootId), `${dependentId}.through must include ${rootId}`)
}

function verifyUniqueInsertedText(doc, insertedText) {
  const hits = noteBlocks(doc).filter(b => Array.isArray(b.content) && b.content.map(c => c.text ?? "").join("") === insertedText)
  assert.equal(hits.length, 1, `inserted text "${insertedText}" must appear exactly once, saw ${hits.length}`)
}

function verifyReadOnlyReview(doc, proposal, provenance, sources, beforeProposalJson, beforeProvenanceJson) {
  const frozenProposal = deepFreeze(cloneJson(proposal))
  const frozenProvenance = provenance === null ? null : deepFreeze(cloneJson(provenance))
  const frozenSources = deepFreeze(cloneJson(sources))
  const reviews = reviewNoteProposal(doc, frozenProposal, frozenProvenance, frozenSources)
  assert.equal(JSON.stringify(frozenProposal), beforeProposalJson, "proposal JSON must remain byte-identical")
  if (beforeProvenanceJson !== null) {
    assert.equal(JSON.stringify(frozenProvenance), beforeProvenanceJson, "provenance JSON must remain byte-identical")
  }
  return reviews
}

test("provenance: source swaps, transitive dependency impact (2-hop & 3+ hop), cycles, and status precedence", () => {
  const { doc, proposal, sourceVersions, provenance } = buildManualFixture()
  assert.deepEqual(proposal.hunks.find(h => h.id === "h6").needs, ["h5"])
  assert.deepEqual(proposal.hunks.find(h => h.id === "h8").needs, ["h7"])

  // 1. Swap s5 (A -> B): h5 source-changed, h6 dependency-affected through h5, only 10 remaining hunks valid.
  const swapSource = (id, version = "B") => sourceVersions.map(s => (s.id === id ? { ...s, version } : s))
  const reviewS5 = reviewNoteProposal(doc, proposal, provenance, swapSource("s5"))
  verifySourceSwap(reviewS5, "h5", ["h6"], 10)
  const h5Row = reviewS5.find(r => r.hunkId === "h5")
  const h6Row = reviewS5.find(r => r.hunkId === "h6")
  assert.deepEqual(h5Row.changedSources, ["s5"])
  assert.deepEqual(h5Row.missingSources, [])
  assert.deepEqual(h5Row.through, [])
  assert.equal(h5Row.entries.length, 1)
  assert.equal(h5Row.entries[0].sourceId, "s5")
  assert.equal(h5Row.conflict, null)
  assert.deepEqual(h6Row.changedSources, [])
  assert.deepEqual(h6Row.through, ["h5"])
  assert.equal(h6Row.conflict, null)

  // Accepting only the 10 valid hunks applies cleanly without touching h5 or h6.
  const validIdsAfterS5 = reviewS5.filter(r => r.source === "valid").map(r => r.hunkId)
  assert.equal(validIdsAfterS5.length, 10)
  const [after10, acc10] = applyAccepted(openStrictState(doc), proposal, validIdsAfterS5)
  assert.deepEqual(acc10.accepted, validIdsAfterS5)
  assert.deepEqual(acc10.conflicts, [])
  assert.deepEqual(acc10.refused, [])
  assert.equal(blockText(after10.doc, "rev-7/h5/0"), "")
  assert.equal(blockText(after10.doc, "rev-7/h6/0"), "")

  // 2. Swap s7 -> h7 source-changed, h8 dependency-affected through h7, 10 valid.
  verifySourceSwap(reviewNoteProposal(doc, proposal, provenance, swapSource("s7")), "h7", ["h8"], 10)

  // 3. Swap independent s1 -> only h1 source-changed, 11 valid.
  verifySourceSwap(reviewNoteProposal(doc, proposal, provenance, swapSource("s1")), "h1", [], 11)

  // 4. 3+ hop dependency chain: h1 -> h2 -> h3 -> h4.
  const chainDoc = openNote([{ id: "root", type: "paragraph", content: "Start" }]).doc
  let chainProp = createNoteProposal({
    id: "chain-1",
    author: { kind: "agent", id: "planner" },
    sources: [{ id: "c1" }, { id: "c2" }, { id: "c3" }, { id: "c4" }],
  })
  chainProp = finishNoteProposal(extendNoteProposal(chainProp, chainDoc, [
    { type: "insert", place: { after: "root" }, blocks: [{ type: "paragraph", content: "Hop 1" }] },
    { type: "insert", place: { after: "chain-1/h1/0" }, blocks: [{ type: "paragraph", content: "Hop 2" }] },
    { type: "insert", place: { after: "chain-1/h2/0" }, blocks: [{ type: "paragraph", content: "Hop 3" }] },
    { type: "replaceText", id: "chain-1/h3/0", from: 0, to: 5, expect: "Hop 3", text: "Hop 4" },
  ]), "ready")
  assert.deepEqual(chainProp.hunks.map(h => h.needs), [[], ["h1"], ["h2"], ["h3"]])
  const chainProv = bindNoteProvenance(chainProp, [
    { hunkId: "h1", sourceId: "c1", sourceVersion: "v1" },
    { hunkId: "h2", sourceId: "c2", sourceVersion: "v1" },
    { hunkId: "h3", sourceId: "c3", sourceVersion: "v1" },
    { hunkId: "h4", sourceId: "c4", sourceVersion: "v1" },
  ])
  const chainReview = reviewNoteProposal(chainDoc, chainProp, chainProv, [
    { id: "c1", version: "v2" },
    { id: "c2", version: "v1" },
    { id: "c3", version: "v1" },
    { id: "c4", version: "v1" },
  ])
  verifySourceSwap(chainReview, "h1", ["h2", "h3", "h4"], 0)
  for (const id of ["h2", "h3", "h4"]) verifyDependencyImpact(chainReview, id, "h1")

  // 5. Status precedence (source-changed > unknown > dependency-affected > valid) + cyclic needs + prototype-name ids.
  const precDoc = openNote([
    { id: "b1", type: "paragraph", content: "Alpha" },
    { id: "b2", type: "paragraph", content: "Beta" },
    { id: "b3", type: "paragraph", content: "Gamma" },
    { id: "b4", type: "paragraph", content: "Delta" },
  ]).doc
  const cyclicProp = {
    version: 1,
    id: "prec-1",
    author: { kind: "agent", id: "a" },
    sources: [{ id: "constructor" }, { id: "s2" }, { id: "s3" }, { id: "s4" }],
    status: "ready",
    hunks: [
      { id: "__proto__", operation: { type: "replaceText", id: "b1", from: 0, to: 5, expect: "Alpha", text: "A1" }, base: {}, needs: ["h2"], open: false, status: "pending" },
      { id: "h2", operation: { type: "replaceText", id: "b2", from: 0, to: 4, expect: "Beta", text: "B1" }, base: {}, needs: ["__proto__"], open: false, status: "pending" },
      { id: "h3", operation: { type: "replaceText", id: "b3", from: 0, to: 5, expect: "Gamma", text: "G1" }, base: {}, needs: ["__proto__", "h2", "h3"], open: false, status: "pending" },
      { id: "h4", operation: { type: "replaceText", id: "b4", from: 0, to: 5, expect: "Delta", text: "D1" }, base: {}, needs: ["h2"], open: false, status: "pending" },
    ],
  }
  const cyclicProv = bindNoteProvenance(cyclicProp, [
    // __proto__ has BOTH a changed source (constructor) AND a missing source (s2) -> source-changed wins, both exposed!
    { hunkId: "__proto__", sourceId: "constructor", sourceVersion: "v1" },
    { hunkId: "__proto__", sourceId: "s2", sourceVersion: "v1" },
    // h2 has no entry -> unknown
    // h3 has valid own source s3, needs __proto__ (source-changed) AND h2 (unknown) + self-cycle -> unknown wins over dependency-affected!
    { hunkId: "h3", sourceId: "s3", sourceVersion: "v1" },
    // h4 has changed own source s4 AND needs h2 (unknown) -> source-changed wins over unknown, through exposes h2!
    { hunkId: "h4", sourceId: "s4", sourceVersion: "v1" },
  ])
  const precReview = reviewNoteProposal(precDoc, cyclicProp, cyclicProv, [
    { id: "constructor", version: "v2" },
    { id: "s3", version: "v1" },
    { id: "s4", version: "v2" },
  ])
  const byPrec = new Map(precReview.map(r => [r.hunkId, r]))
  assert.equal(byPrec.get("__proto__").source, "source-changed")
  assert.deepEqual(byPrec.get("__proto__").changedSources, ["constructor"])
  assert.deepEqual(byPrec.get("__proto__").missingSources, ["s2"])
  assert.deepEqual(byPrec.get("__proto__").through, ["h2"])
  assert.equal(byPrec.get("h2").source, "unknown")
  assert.deepEqual(byPrec.get("h2").through, ["__proto__"])
  assert.equal(byPrec.get("h3").source, "unknown")
  assert.deepEqual(new Set(byPrec.get("h3").through), new Set(["__proto__", "h2"]))
  assert.equal(byPrec.get("h4").source, "source-changed")
  assert.deepEqual(byPrec.get("h4").changedSources, ["s4"])
  assert.deepEqual(byPrec.get("h4").through, ["h2", "__proto__"])

  // 6. Dangling needs id -> unknown with missing id in through; accepted prerequisite whose source changed still flags dependent.
  const danglingProp = cloneJson(chainProp)
  danglingProp.hunks[1].needs = ["missing-dep"]
  const danglingReview = reviewNoteProposal(chainDoc, danglingProp, chainProv, [
    { id: "c1", version: "v1" },
    { id: "c2", version: "v1" },
    { id: "c3", version: "v1" },
    { id: "c4", version: "v1" },
  ])
  assert.equal(danglingReview[1].source, "unknown")
  assert.deepEqual(danglingReview[1].through, ["missing-dep"])
  assert.equal(danglingReview[2].source, "unknown")

  const [afterH5, accH5] = applyAccepted(openStrictState(doc), proposal, ["h5"])
  assert.deepEqual(accH5.accepted, ["h5"])
  const acceptedSwapReview = reviewNoteProposal(afterH5.doc, accH5.proposal, provenance, swapSource("s5"))
  assert.equal(acceptedSwapReview.find(r => r.hunkId === "h5").hunk, "accepted")
  assert.equal(acceptedSwapReview.find(r => r.hunkId === "h5").source, "source-changed")
  assert.equal(acceptedSwapReview.find(r => r.hunkId === "h6").source, "dependency-affected")
  assert.deepEqual(acceptedSwapReview.find(r => r.hunkId === "h6").through, ["h5"])
})

test("provenance: missing proof stays unknown, conflicting source versions and hostile JSON fail without leaking quotes", () => {
  const { doc, proposal, sourceVersions, provenance } = buildManualFixture()

  // 1. provenance = null -> every hunk is unknown, never guesses first source.
  const noProv = reviewNoteProposal(doc, proposal, null, sourceVersions)
  assert.equal(noProv.length, 12)
  assert.ok(noProv.every(r => r.source === "unknown" && r.entries.length === 0))

  // 2. Omitted hunk entry -> h5 and dependent h6 are unknown, untouched 10 stay valid.
  const partialProv = bindNoteProvenance(proposal, provenance.entries.filter(e => e.hunkId !== "h5"))
  const partialReview = reviewNoteProposal(doc, proposal, partialProv, sourceVersions)
  assert.equal(partialReview.find(r => r.hunkId === "h5").source, "unknown")
  assert.equal(partialReview.find(r => r.hunkId === "h6").source, "unknown")
  assert.deepEqual(partialReview.find(r => r.hunkId === "h6").through, ["h5"])
  assert.equal(partialReview.filter(r => r.source === "valid").length, 10)

  // 3. Missing source in sources -> h5 unknown with missingSources:["s5"], h6 unknown through h5, untouched 10 valid.
  const missingS5 = reviewNoteProposal(doc, proposal, provenance, sourceVersions.filter(s => s.id !== "s5"))
  assert.equal(missingS5.find(r => r.hunkId === "h5").source, "unknown")
  assert.deepEqual(missingS5.find(r => r.hunkId === "h5").missingSources, ["s5"])
  assert.equal(missingS5.find(r => r.hunkId === "h6").source, "unknown")
  assert.deepEqual(missingS5.find(r => r.hunkId === "h6").through, ["h5"])
  assert.equal(missingS5.filter(r => r.source === "valid").length, 10)

  // 4. Duplicate source.id with conflicting versions throws invalid-proposal; identical duplicate succeeds.
  assert.throws(
    () => reviewNoteProposal(doc, proposal, provenance, [...sourceVersions, { id: "s1", version: "B" }]),
    err => err instanceof NoteProposalError && err.code === "invalid-proposal",
  )
  const dupSame = reviewNoteProposal(doc, proposal, provenance, [...sourceVersions, { id: "s1", version: "A" }])
  assert.ok(dupSame.every(r => r.source === "valid"))

  // 5. Non-null falsy provenance values are rejected strictly (never silently treated as null).
  for (const badProv of [undefined, false, "", 0, []]) {
    assert.throws(
      () => reviewNoteProposal(doc, proposal, badProv, sourceVersions),
      err => err instanceof NoteProposalError && err.code === "invalid-proposal",
    )
  }

  // 6. Hostile / inherited / accessor / non-enumerable / symbol / sparse / __proto__ inputs are rejected and getters never run.
  let getterRan = false
  const withGetter = { version: 1, proposalId: proposal.id, get entries() { getterRan = true; return [] } }
  const nonEnum = { version: 1, proposalId: proposal.id, entries: [] }
  Object.defineProperty(nonEnum, "toJSON", { value: () => ({}), enumerable: false })
  const withSymbol = { version: 1, proposalId: proposal.id, entries: [], [Symbol("x")]: 1 }
  const inherited = Object.create({ version: 1, proposalId: proposal.id, entries: [] })
  const protoPolluted = JSON.parse(`{"__proto__":{"polluted":true},"version":1,"proposalId":"${proposal.id}","entries":[]}`)
  const sparseEntries = new Array(2)
  const extraPropArray = Object.assign([], { extra: 1 })
  class SubArray extends Array {}
  const subEntries = new SubArray()

  for (const hostile of [
    withGetter,
    nonEnum,
    withSymbol,
    inherited,
    protoPolluted,
    { version: 2, proposalId: proposal.id, entries: [] },
    { version: 1, proposalId: "other-proposal", entries: [] },
    { version: 1, proposalId: proposal.id, entries: [], extra: true },
    { version: 1, proposalId: proposal.id, entries: sparseEntries },
    { version: 1, proposalId: proposal.id, entries: extraPropArray },
    { version: 1, proposalId: proposal.id, entries: subEntries },
  ]) {
    assert.throws(
      () => readNoteProvenance(proposal, hostile),
      err => err instanceof NoteProposalError && err.code === "invalid-proposal",
    )
  }
  assert.equal(getterRan, false, "hostile getter must never execute")
  assert.throws(
    () => bindNoteProvenance(null, []),
    err => err instanceof NoteProposalError && err.code === "invalid-proposal",
  )

  // Malformed source version items (getter, extra key, inherited, sparse array, bad version length).
  let srcGetterRan = false
  const badSrcItem = { id: "s1", get version() { srcGetterRan = true; return "A" } }
  const sparseSources = new Array(1)
  for (const badSources of [
    "not-array",
    [badSrcItem],
    [{ id: "s1", version: "A", extra: 1 }],
    [{ id: "s1", version: "" }],
    [{ id: "s1", version: "v".repeat(201) }],
    [Object.create({ id: "s1", version: "A" })],
    sparseSources,
  ]) {
    assert.throws(
      () => reviewNoteProposal(doc, proposal, provenance, badSources),
      err => err instanceof NoteProposalError && err.code === "invalid-proposal",
    )
  }
  assert.equal(srcGetterRan, false, "hostile source getter must never execute")
  assert.throws(
    () => reviewNoteProposal(doc, proposal, provenance, Array.from({ length: 5001 }, (_, i) => ({ id: `x${i}`, version: "A" }))),
    err => err instanceof NoteProposalError && err.code === "too-large",
  )

  // Duplicate hunk ids in a hand-crafted proposal are rejected by all provenance functions.
  const dupHunkProp = cloneJson(proposal)
  dupHunkProp.hunks[1].id = dupHunkProp.hunks[0].id
  for (const fn of [
    () => bindNoteProvenance(dupHunkProp, []),
    () => readNoteProvenance(dupHunkProp, { version: 1, proposalId: dupHunkProp.id, entries: [] }),
    () => reviewNoteProposal(doc, dupHunkProp, null, sourceVersions),
    () => relocateNoteHunk(doc, dupHunkProp, "h1", { id: "p11", from: 0, to: 1 }),
  ]) {
    assert.throws(fn, err => err instanceof NoteProposalError && err.code === "invalid-proposal")
  }

  // 7. Bounds and Invariant 10: zero quote text ever leaked in NoteProposalError messages.
  const canary = "SECRET_QUOTE_CANARY_98765"
  const badEntryCases = [
    { entries: [{ hunkId: "missing", sourceId: "s1", sourceVersion: "A", place: { quote: canary } }], code: "invalid-proposal" },
    { entries: [{ hunkId: "h1", sourceId: "missing", sourceVersion: "A", place: { quote: canary } }], code: "invalid-proposal" },
    { entries: [{ hunkId: "h1", sourceId: "s1", sourceVersion: "", place: { quote: canary } }], code: "invalid-proposal" },
    { entries: [{ hunkId: "h1", sourceId: "s1", sourceVersion: "A", place: { from: 4, quote: canary } }], code: "invalid-proposal" },
    { entries: [{ hunkId: "h1", sourceId: "s1", sourceVersion: "A", place: { from: 8, to: 3, quote: canary } }], code: "invalid-proposal" },
    { entries: [{ hunkId: "h1", sourceId: "s1", sourceVersion: "A", place: { cell: [-1, 0], quote: canary } }], code: "invalid-proposal" },
    { entries: [{ hunkId: "h1", sourceId: "s1", sourceVersion: "A", place: { cell: new Array(10_000), quote: canary } }], code: "invalid-proposal" },
    {
      entries: [
        { hunkId: "h1", sourceId: "s1", sourceVersion: "A", place: { quote: canary } },
        { hunkId: "h1", sourceId: "s1", sourceVersion: "B", place: { quote: canary } },
      ],
      code: "invalid-proposal",
    },
    { entries: [{ hunkId: "h1", sourceId: "s1", sourceVersion: "A", place: { quote: `${canary}${"x".repeat(1_000_000)}` } }], code: "too-large" },
    { entries: Array.from({ length: 5001 }, () => ({ hunkId: "h1", sourceId: "s1", sourceVersion: "A", place: { quote: canary } })), code: "too-large" },
  ]
  for (const { entries, code } of badEntryCases) {
    assert.throws(
      () => bindNoteProvenance(proposal, entries),
      err => {
        assert.ok(err instanceof NoteProposalError)
        assert.equal(err.code, code)
        assert.ok(!err.message.includes(canary), `error message leaked quote canary: ${err.message}`)
        return true
      },
    )
  }

  // 8. Owned copy isolation: mutating input or output never mutates the other.
  const mutableEntries = [{ hunkId: "h1", sourceId: "s1", sourceVersion: "A", place: { cell: [0, 1], quote: "alpha" } }]
  const bound = bindNoteProvenance(proposal, mutableEntries)
  mutableEntries[0].place.quote = "mutated-input"
  mutableEntries[0].place.cell[0] = 99
  assert.equal(bound.entries[0].place.quote, "alpha")
  assert.deepEqual(bound.entries[0].place.cell, [0, 1])

  const reviewRows = reviewNoteProposal(doc, proposal, bound, sourceVersions)
  reviewRows[0].entries[0].place.quote = "mutated-review"
  assert.equal(bound.entries[0].place.quote, "alpha")
})

test("provenance: item-by-item workflow, relocation, read-only freeze, and old-version round-trip", () => {
  const { blocks, doc, proposal, sourceVersions, provenance } = buildManualFixture()
  const proposalJsonBefore = JSON.stringify(proposal)
  const provenanceJsonBefore = JSON.stringify(provenance)

  // 1. Read-only mode: deeply frozen inputs never throw and never mutate doc/state/JSON.
  const baseState = openStrictState(doc)
  const reviews = verifyReadOnlyReview(doc, proposal, provenance, sourceVersions, proposalJsonBefore, provenanceJsonBefore)
  assert.equal(reviews.length, 12)
  assert.ok(reviews.every(r => r.source === "valid" && r.conflict === null))
  const frozenProp = deepFreeze(cloneJson(proposal))
  const previewDep = previewNoteProposal(baseState, frozenProp, deepFreeze(["h5", "h6"]))
  assert.deepEqual(previewDep.conflicts, [])
  assert.equal(blockText(previewDep.doc, "rev-7/h5/0"), "Calibrate the thermal sensor at 25 °C.")
  assert.equal(blockText(previewDep.doc, "rev-7/h6/0"), "在25 °C下校准温度传感器。")
  assert.ok(baseState.doc.eq(doc), "previewNoteProposal must not mutate live state")

  // 2. Old-version proposal JSON stays strict and byte-identical; old proposals work without provenance.
  assert.equal(JSON.stringify(proposal), proposalJsonBefore)
  assert.throws(
    () => checkNoteProposal(doc, { ...cloneJson(proposal), provenance }),
    err => err instanceof NoteProposalError && err.code === "invalid-proposal",
  )
  assert.throws(
    () => checkNoteProposal(doc, { ...cloneJson(proposal), hunks: [{ ...cloneJson(proposal.hunks[0]), provenance: [] }] }),
    err => err instanceof NoteProposalError && err.code === "invalid-proposal",
  )
  const [noProvState, noProvRes] = applyAccepted(openStrictState(doc), cloneJson(proposal))
  assert.equal(noProvRes.accepted.length, 12)
  assert.deepEqual(noProvRes.conflicts, [])

  // Strict NoteFile round-trip preserves blocks, appliedOperations, and operationLedger.
  const strictSession = createNoteSession(blocks, { strict: MANUAL_STRICT })
  const sesAcc = acceptNoteProposal(strictSession.state, proposal, ["h1"])
  assert.ok(sesAcc.transaction !== null)
  strictSession.dispatch(sesAcc.transaction)
  const roundTrippedFile = cloneJson(strictSession.toFile())
  assert.equal(roundTrippedFile.operationLedger.documentId, MANUAL_STRICT.documentId)
  assert.deepEqual(roundTrippedFile.appliedOperations, ["rev-7/h1"])
  const reopenedStrict = createNoteSession(roundTrippedFile, { strict: MANUAL_STRICT })
  const reopenedLegacy = createNoteSession(roundTrippedFile)
  assert.ok(reopenedStrict.state.doc.eq(strictSession.state.doc))
  assert.ok(reopenedLegacy.state.doc.eq(strictSession.state.doc))
  const repeatStrict = acceptNoteProposal(reopenedStrict.state, cloneJson(proposal), ["h1"])
  assert.ok(repeatStrict.transaction === null)
  assert.deepEqual(repeatStrict.refused, [])

  // 3. Item-by-item review, skip (reject), accept single/subset, and step-by-step relocation.
  let state = openStrictState(doc)
  // Peer modifies p11 so h1 conflicts with text-changed, and removes p50 so h5 conflicts with block-missing.
  const peerEdit = applyNoteOperations(state, [
    replaceTextOp(state.doc, "p11", "5 seconds", "9 seconds"),
    { type: "remove", ids: ["p50"] },
  ])
  assert.equal(peerEdit.status, "applied")
  state = state.apply(peerEdit.transaction.setMeta("addToHistory", false))

  const itemReviews = reviewNoteProposal(state.doc, proposal, provenance, sourceVersions)
  assert.equal(itemReviews.find(r => r.hunkId === "h1").conflict?.reason, "text-changed")
  assert.equal(itemReviews.find(r => r.hunkId === "h5").conflict?.reason, "block-missing")
  assert.equal(itemReviews.find(r => r.hunkId === "h6").conflict?.reason, "needs-hunk")

  // Skip h2 via rejectNoteProposal.
  let workingProp = rejectNoteProposal(proposal, ["h2"])
  assert.equal(reviewNoteProposal(state.doc, workingProp, provenance, sourceVersions).find(r => r.hunkId === "h2").hunk, "rejected")

  // Relocate h1 to explicit target p13 -> preserves id and index, accepts cleanly, 1-step undo restores p13 only.
  const p13Text = blockText(state.doc, "p13")
  const p13From = p13Text.indexOf("5 seconds")
  const relH1 = relocateNoteHunk(state.doc, workingProp, "h1", { id: "p13", from: p13From, to: p13From + 9 })
  assert.equal(relH1.status, "relocated")
  assert.equal(relH1.hunkId, "h1")
  assert.equal(relH1.proposal.hunks[0].id, "h1")
  assert.equal(relH1.proposal.hunks.length, 12)
  workingProp = relH1.proposal

  const docBeforeH1 = state.doc
  let accH1
  ;[state, accH1] = applyAccepted(state, workingProp, ["h1"])
  assert.deepEqual(accH1.accepted, ["h1"])
  assert.ok(blockText(state.doc, "p13").includes("2 seconds"))
  assert.ok(blockText(state.doc, "p11").includes("9 seconds"), "peer edit in p11 must stay intact")
  assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
  assert.ok(state.doc.eq(docBeforeH1), "1-step undo must reverse only relocated h1")

  // Relocate insert h5 after p51 -> preserves derived block id rev-7/h5/0 so h6 needs:["h5"] remains valid!
  const relH5 = relocateNoteHunk(state.doc, workingProp, "h5", { after: "p51" })
  assert.equal(relH5.status, "relocated")
  assert.equal(relH5.proposal.hunks[4].id, "h5")
  assert.equal(relH5.proposal.hunks[4].operation.blocks[0].id, "rev-7/h5/0")
  workingProp = relH5.proposal
  let accH56
  ;[state, accH56] = applyAccepted(state, workingProp, ["h5", "h6"])
  assert.deepEqual(accH56.accepted, ["h5", "h6"])
  assert.deepEqual(accH56.conflicts, [])
  assert.equal(blockText(state.doc, "rev-7/h5/0"), "Calibrate the thermal sensor at 25 °C.")
  assert.equal(blockText(state.doc, "rev-7/h6/0"), "在25 °C下校准温度传感器。")

  // Relocate move h9: succeeds when moved block p100 is unchanged, refuses with text-changed if p100 was edited.
  const relH9Ok = relocateNoteHunk(state.doc, workingProp, "h9", { after: "p201" })
  assert.equal(relH9Ok.status, "relocated")
  const editedP100 = state.apply(applyNoteOperations(state, [replaceTextOp(state.doc, "p100", "5秒", "8秒")]).transaction)
  const relH9Stale = relocateNoteHunk(editedP100.doc, workingProp, "h9", { after: "p201" })
  assert.equal(relH9Stale.status, "refused")
  assert.equal(relH9Stale.reason, "text-changed")

  // Relocation refuses replace (h7), update (h3), and remove (h10) with not-relocatable.
  for (const id of ["h3", "h7", "h10"]) {
    const res = relocateNoteHunk(state.doc, workingProp, id, { after: "p1" })
    assert.equal(res.status, "refused", `${id} must be refused`)
    assert.equal(res.reason, "not-relocatable")
  }

  // Relocation never guesses among duplicate sentences (p40, p140, p240); explicit choice relocates only chosen block.
  const badDupShape = relocateNoteHunk(state.doc, workingProp, "h4", { after: "p240" })
  assert.equal(badDupShape.status, "refused")
  assert.equal(badDupShape.reason, "invalid-place")
  const badDupRange = relocateNoteHunk(state.doc, workingProp, "h4", { id: "p240", from: 0, to: 4 })
  assert.equal(badDupRange.status, "refused")
  assert.equal(badDupRange.reason, "text-changed")
  const openHit = findNoteText(state.doc, "open").find(h => h.blockId === "p240")
  const relH4 = relocateNoteHunk(state.doc, workingProp, "h4", { id: "p240", from: openHit.from, to: openHit.to })
  assert.equal(relH4.status, "relocated")
  const [afterRelH4, accRelH4] = applyAccepted(state, relH4.proposal, ["h4"])
  assert.deepEqual(accRelH4.accepted, ["h4"])
  verifyDuplicateSentenceTarget(afterRelH4.doc, "p240", ["p40", "p140"], DUPLICATE_WARNING, UPDATED_WARNING)

  // All remaining relocation refusal reasons + table cell & grapheme-boundary checks.
  const openStream = extendNoteProposal(createNoteProposal({ id: "open-1", author: { kind: "agent", id: "a" } }), doc, [
    replaceTextOp(doc, "p1", "5 seconds", "3 seconds"),
  ])
  assert.equal(relocateNoteHunk(doc, openStream, "h1", { id: "p3", from: 0, to: 1 }).reason, "proposal-open")
  assert.equal(relocateNoteHunk(state.doc, workingProp, "h2", { id: "p12", from: 0, to: 1 }).reason, "hunk-closed")
  assert.equal(relocateNoteHunk(state.doc, workingProp, "h1", { id: "no-such-block", from: 0, to: 9 }).reason, "block-missing")
  assert.equal(relocateNoteHunk(state.doc, workingProp, "h9", { before: "p100" }).reason, "invalid-place")
  assert.equal(relocateNoteHunk(state.doc, workingProp, "h1", { id: "p13", from: p13From, to: p13From + 9, expect: "HACK" }).reason, "invalid-place")
  let placeGetterRan = false
  const hostilePlace = { get id() { placeGetterRan = true; return "p13" }, from: 0, to: 1 }
  assert.equal(relocateNoteHunk(state.doc, workingProp, "h1", hostilePlace).reason, "invalid-place")
  assert.equal(relocateNoteHunk(state.doc, workingProp, "h1", null).reason, "invalid-place")
  assert.equal(placeGetterRan, false, "hostile place getter must never execute")
  const halfOpenProp = cloneJson(workingProp)
  halfOpenProp.hunks[0].open = true
  assert.equal(relocateNoteHunk(state.doc, halfOpenProp, "h1", { id: "p13", from: p13From, to: p13From + 9 }).reason, "proposal-open")
  // Relocating a later insert hunk onto an earlier pending insert's block recomputes `needs`.
  const relAfterPending = relocateNoteHunk(doc, proposal, "h12", { after: "rev-7/h5/0" })
  assert.equal(relAfterPending.status, "relocated")
  assert.deepEqual(relAfterPending.needs, ["h5"])
  assert.throws(
    () => relocateNoteHunk(state.doc, finishNoteProposal(openStream, "cancelled"), "h1", { id: "p1", from: 0, to: 1 }),
    err => err instanceof NoteProposalError && err.code === "proposal-closed",
  )
  assert.throws(
    () => relocateNoteHunk(state.doc, workingProp, "h999", { at: "end" }),
    err => err instanceof NoteProposalError && err.code === "hunk-missing",
  )

  // Table cell & emoji grapheme boundary relocation checks.
  const tblDoc = openNote([
    { id: "t1", type: "table", content: { type: "tableContent", rows: [{ cells: ["Item", "5 seconds"] }, { cells: ["Backup", "5 seconds"] }] } },
    { id: "em", type: "paragraph", content: "🚀5 seconds" },
  ]).doc
  const tblProp = finishNoteProposal(extendNoteProposal(createNoteProposal({ id: "tbl-1", author: { kind: "agent", id: "a" } }), tblDoc, [
    { type: "replaceText", id: "t1", cell: [0, 1], from: 0, to: 9, expect: "5 seconds", text: "2 seconds" },
  ]), "ready")
  assert.equal(relocateNoteHunk(tblDoc, tblProp, "h1", { id: "t1", cell: [1, 1], from: 0, to: 9 }).status, "relocated")
  assert.equal(relocateNoteHunk(tblDoc, tblProp, "h1", { id: "t1", cell: [9, 9], from: 0, to: 9 }).reason, "invalid-place")
  assert.equal(relocateNoteHunk(tblDoc, tblProp, "h1", { id: "em", from: 1, to: 10 }).reason, "invalid-place")
  assert.equal(relocateNoteHunk(tblDoc, tblProp, "h1", { id: "em", from: 2, to: 11 }).status, "relocated")

  // 4. Relocating onto an already-accepted earlier hunk preserves `needs`, provenance dependency-affected, and strict replay protection.
  // (a) h7 (replace p75) accepted -> peer duplicates "3 bar" in p75 -> relocate h8 to second "3 bar".
  const [afterH7, accH7] = applyAccepted(openStrictState(doc), proposal, ["h7"])
  assert.deepEqual(accH7.accepted, ["h7"])
  const dupBarState = afterH7.apply(applyNoteOperations(afterH7, [
    { type: "replaceText", id: "p75", from: blockText(afterH7.doc, "p75").length, to: blockText(afterH7.doc, "p75").length, expect: "", text: " (alt 3 bar)" },
  ]).transaction)
  const secondBarFrom = blockText(dupBarState.doc, "p75").lastIndexOf("3 bar")
  const relH8 = relocateNoteHunk(dupBarState.doc, accH7.proposal, "h8", { id: "p75", from: secondBarFrom, to: secondBarFrom + 5 })
  assert.equal(relH8.status, "relocated")
  assert.deepEqual(relH8.needs, ["h7"])
  assert.deepEqual(relH8.proposal.hunks[7].needs, ["h7"])
  // Defensive copy check: mutating relH8.needs must not mutate proposal.hunks[7].needs.
  relH8.needs.push("mutated-copy")
  assert.deepEqual(relH8.proposal.hunks[7].needs, ["h7"])
  const swapS7 = sourceVersions.map(s => (s.id === "s7" ? { ...s, version: "B" } : s))
  verifyDependencyImpact(reviewNoteProposal(dupBarState.doc, relH8.proposal, provenance, swapS7), "h8", "h7")

  // Replaying relH8.proposal onto a strict peer X where h7 had a conflicting body must refuse h8 with needs-hunk.
  const altH7Prop = cloneJson(proposal)
  altH7Prop.hunks[6].operation.blocks[0].content = "Set the pump pressure to 3 bar (alt 3 bar)."
  const [peerXState, peerXAcc] = applyAccepted(openStrictState(doc), altH7Prop, ["h7"])
  assert.deepEqual(peerXAcc.accepted, ["h7"])
  const replayOnX = acceptNoteProposal(peerXState, cloneJson(relH8.proposal), ["h8"])
  assert.ok(replayOnX.transaction === null)
  assert.deepEqual(replayOnX.accepted, [])
  assert.deepEqual(replayOnX.conflicts, [{ hunkId: "h8", blockId: null, reason: "needs-hunk" }])

  // (b) h5 (insert rev-7/h5/0) accepted -> relocate h6 onto rev-7/h5/0 keeps needs:["h5"]; relocating away clears needs.
  const [afterH5Only, accH5Only] = applyAccepted(openStrictState(doc), proposal, ["h5"])
  const relH6Keep = relocateNoteHunk(afterH5Only.doc, accH5Only.proposal, "h6", { inside: "rev-7/h5/0" })
  assert.equal(relH6Keep.status, "relocated")
  assert.deepEqual(relH6Keep.needs, ["h5"])
  const swapS5Only = sourceVersions.map(s => (s.id === "s5" ? { ...s, version: "B" } : s))
  verifyDependencyImpact(reviewNoteProposal(afterH5Only.doc, relH6Keep.proposal, provenance, swapS5Only), "h6", "h5")
  const relH6Away = relocateNoteHunk(afterH5Only.doc, accH5Only.proposal, "h6", { after: "p10" })
  assert.equal(relH6Away.status, "relocated")
  assert.deepEqual(relH6Away.needs, [])
  assert.equal(reviewNoteProposal(afterH5Only.doc, relH6Away.proposal, provenance, swapS5Only).find(r => r.hunkId === "h6").source, "valid")

  // (c) Post-relocation conflict with a later hunk: relocating h1 onto p3 touched by later h2 makes h2 report block-changed.
  const laterProp = finishNoteProposal(extendNoteProposal(
    createNoteProposal({ id: "post-rel-1", author: { kind: "agent", id: "a" }, sources: [{ id: "s1" }, { id: "s2" }] }),
    doc,
    [
      replaceTextOp(doc, "p1", "5 seconds", "2 seconds"),
      { type: "update", id: "p3", props: { textColor: "blue" } },
    ],
  ), "ready")
  const p3From = blockText(doc, "p3").indexOf("5 seconds")
  const relOntoLater = relocateNoteHunk(doc, laterProp, "h1", { id: "p3", from: p3From, to: p3From + 9 })
  assert.equal(relOntoLater.status, "relocated")
  const postRelReview = reviewNoteProposal(doc, relOntoLater.proposal, null, [{ id: "s1", version: "A" }, { id: "s2", version: "A" }])
  assert.equal(postRelReview[0].conflict, null)
  assert.deepEqual(postRelReview[1].conflict, { hunkId: "h2", blockId: "p3", reason: "block-changed" })
  const [, postRelAccept] = applyAccepted(openStrictState(doc), relOntoLater.proposal)
  assert.deepEqual(postRelAccept.accepted, ["h1"])
  assert.deepEqual(postRelAccept.conflicts, [{ hunkId: "h2", blockId: "p3", reason: "block-changed" }])

  // (d) Hand-crafted insert hunk lacking block id receives deterministic block id on relocate.
  const handInsertProp = cloneJson(proposal)
  delete handInsertProp.hunks[4].operation.blocks[0].id
  const relHandInsert = relocateNoteHunk(doc, handInsertProp, "h5", { after: "p51" })
  assert.equal(relHandInsert.status, "relocated")
  assert.equal(relHandInsert.proposal.hunks[4].operation.blocks[0].id, "rev-7/h5/0")
})

test("300-paragraph manual: concurrent peer edits, source swap, and offline ./sync reconnect with undo", async () => {
  const { doc, proposal, sourceVersions, provenance } = buildManualFixture()

  // 1. Concurrent local peer edits before accept:
  //    - p11 target changed (h1 conflicts text-changed)
  //    - p140 moved to start (h4 still targets p140, leaving p40 & p240 untouched)
  //    - p160 edited in another part (h11 rebases cleanly!)
  //    - source s2 swapped A -> B
  const peerApply = (state, ops) => {
    const res = applyNoteOperations(state, ops)
    assert.equal(res.status, "applied")
    return state.apply(res.transaction.setMeta("addToHistory", false))
  }
  let state = openStrictState(doc)
  state = peerApply(state, [replaceTextOp(state.doc, "p11", "5 seconds", "9 seconds")])
  state = peerApply(state, [{ type: "move", ids: ["p140"], place: { at: "start" } }])
  state = peerApply(state, [replaceTextOp(state.doc, "p160", "传感器160", "传感器X")])

  const swappedS2 = sourceVersions.map(s => (s.id === "s2" ? { ...s, version: "B" } : s))
  const reviews = reviewNoteProposal(state.doc, proposal, provenance, swappedS2)
  assert.equal(reviews.find(r => r.hunkId === "h1").conflict?.reason, "text-changed")
  assert.equal(reviews.find(r => r.hunkId === "h2").source, "source-changed")
  assert.equal(reviews.find(r => r.hunkId === "h4").conflict, null)
  assert.equal(reviews.find(r => r.hunkId === "h11").conflict, null)

  // App accepts only source-valid hunks (11 candidates -> h1 conflicts, 10 accepted cleanly).
  const candidateIds = reviews.filter(r => r.source === "valid").map(r => r.hunkId)
  const [afterAccept, accRes] = applyAccepted(state, proposal, candidateIds)
  assert.deepEqual(accRes.conflicts.map(c => `${c.hunkId}:${c.reason}`), ["h1:text-changed"])
  assert.equal(accRes.accepted.length, 10)
  verifyDuplicateSentenceTarget(afterAccept.doc, "p140", ["p40", "p240"], DUPLICATE_WARNING, UPDATED_WARNING)
  assert.equal(blockText(afterAccept.doc, "p160"), "第160节：温控阀控制器每5秒读取一次传感器X。")
  assert.ok(blockText(afterAccept.doc, "p12").includes("每5秒"), "source-changed h2 was skipped")

  // Peer edits p30 after accept, then 1-step undo removes only the accept while keeping peer edits.
  let afterPeer2 = peerApply(afterAccept, [replaceTextOp(afterAccept.doc, "p30", "传感器30", "传感器30-PEER")])
  assert.equal(undo(afterPeer2, tr => { afterPeer2 = afterPeer2.apply(tr) }), true)
  const expectedAfterUndo = peerApply(state, [replaceTextOp(state.doc, "p30", "传感器30", "传感器30-PEER")])
  assert.ok(afterPeer2.doc.eq(expectedAfterUndo.doc), "undo must remove only the accept and keep all peer edits")

  // 2. Offline ./sync reconnect: A accepts offline while B edits p30; reconnect converges; A undoes and keeps B's edit.
  const server = createNoteAuthority({ doc })
  const makeDevice = clientId => ({
    state: EditorState.create({
      schema: doc.type.schema,
      doc,
      plugins: [history(), noteSyncPlugin({ clientId, version: 0 }), createNoteOperationLedger({ strict: MANUAL_STRICT })],
    }),
    dispatch(tr) { this.state = this.state.apply(tr) },
  })
  const devA = makeDevice("device-a")
  const devB = makeDevice("device-b")
  const syncA = createNoteSync({ view: devA, transport: server, storage: createMemoryStorage(), key: "manual-a" })
  const syncB = createNoteSync({ view: devB, transport: server, storage: createMemoryStorage(), key: "manual-b" })
  try {
    syncA.setOnline(false)
    const accA = acceptNoteProposal(devA.state, proposal)
    assert.equal(accA.accepted.length, 12)
    assert.ok(accA.transaction !== null)
    devA.dispatch(accA.transaction)

    const editB = applyNoteOperations(devB.state, [replaceTextOp(devB.state.doc, "p30", "传感器30", "传感器30-PEER")])
    assert.equal(editB.status, "applied")
    devB.dispatch(editB.transaction)
    await syncB.flush()

    syncA.setOnline(true)
    for (let i = 0; i < 6; i++) {
      await syncA.flush()
      await syncB.flush()
    }
    assert.ok(devA.state.doc.eq(devB.state.doc), "devices A and B must converge after reconnect")
    assert.ok(devA.state.doc.eq(server.doc), "devices must equal server after reconnect")
    assert.ok(blockText(devA.state.doc, "p30").includes("传感器30-PEER"))
    verifyDuplicateSentenceTarget(devA.state.doc, "p140", ["p40", "p240"], DUPLICATE_WARNING, UPDATED_WARNING)
    const syncedIds = noteBlocks(devA.state.doc).map(b => b.id)
    assert.equal(new Set(syncedIds).size, syncedIds.length, "block ids must remain unique after sync")

    // Device A undoes its accept -> removes only the accept while keeping B's peer edit on both devices.
    assert.equal(undo(devA.state, tr => devA.dispatch(tr)), true)
    for (let i = 0; i < 6; i++) {
      await syncA.flush()
      await syncB.flush()
    }
    assert.ok(devA.state.doc.eq(devB.state.doc), "devices must converge after undo")
    assert.ok(devA.state.doc.eq(server.doc), "server must match devices after undo")
    assert.ok(blockText(devA.state.doc, "p30").includes("传感器30-PEER"), "undo must preserve peer edit in p30")
    assert.equal(blockText(devA.state.doc, "p140"), DUPLICATE_WARNING, "undo must revert proposal edit in p140")
    assert.equal(blockText(devA.state.doc, "rev-7/h5/0"), "", "undo must remove inserted block h5")
  } finally {
    await syncA.close()
    await syncB.close()
  }
})

test("300-paragraph manual: crash recovery, cross-doc & payload mismatch, concurrent offline accept, repeated undo", async () => {
  const { blocks, doc, proposal, hunkIds } = buildManualFixture()

  // Fixed-order golden run + repeated undo check.
  const initialLedger = noteOperationLedgerRecord(openStrictState(doc))
  const [goldenState, goldenRes] = applyAccepted(openStrictState(doc), proposal)
  assert.deepEqual(goldenRes.accepted, hunkIds)
  assert.deepEqual(goldenRes.conflicts, [])
  assert.deepEqual(goldenRes.refused, [])
  const goldenSig = docSignature(goldenState.doc)
  verifyResultDoc(goldenState.doc, goldenSig, "fixed-order golden")
  verifyDuplicateSentenceTarget(goldenState.doc, "p140", ["p40", "p240"], DUPLICATE_WARNING, UPDATED_WARNING)
  verifyUniqueInsertedText(goldenState.doc, "Calibrate the thermal sensor at 25 °C.")

  // Repeated undo: first restores exact doc0; second returns false and mutates nothing.
  let undoState = goldenState
  assert.equal(undo(undoState, tr => { undoState = undoState.apply(tr) }), true)
  assert.ok(undoState.doc.eq(doc), "first undo must restore exact start document")
  const afterFirstUndo = undoState
  assert.equal(undo(undoState, tr => { undoState = undoState.apply(tr) }), false)
  assert.ok(undoState === afterFirstUndo, "second undo must not dispatch or mutate state")
  assert.ok(undoState.doc.eq(doc))

  // Crash before save: reopen from pre-save blocks & initial ledger -> 12 hunks apply once cleanly.
  const beforeCrashState = openStrictState(openNote(blocks).doc, MANUAL_STRICT, cloneJson(initialLedger))
  const [replayedState, replayedRes] = applyAccepted(beforeCrashState, cloneJson(proposal))
  assert.equal(replayedRes.accepted.length, 12)
  verifyResultDoc(replayedState.doc, goldenSig, "crash-before-save replay")

  // Crash after save: reopen from post-save blocks & strict ledger -> transaction === null, zero duplicates.
  const savedBlocks = cloneJson(noteBlocks(goldenState.doc))
  const savedLedger = cloneJson(noteOperationLedgerRecord(goldenState))
  const afterCrashState = openStrictState(openNote(savedBlocks).doc, MANUAL_STRICT, savedLedger)
  const retryAfterCrash = acceptNoteProposal(afterCrashState, cloneJson(proposal))
  assert.ok(retryAfterCrash.transaction === null)
  assert.deepEqual(retryAfterCrash.accepted, [])
  assert.deepEqual(retryAfterCrash.conflicts, [])
  assert.deepEqual(retryAfterCrash.refused, [])
  verifyResultDoc(afterCrashState.doc, goldenSig, "crash-after-save")

  // Torn save (blocks saved without strict ledger): independent inserts are refused as no-evidence, dependent h6 gets needs-hunk.
  const tornState = openStrictState(openNote(savedBlocks).doc, MANUAL_STRICT)
  const tornRes = acceptNoteProposal(tornState, cloneJson(proposal))
  for (const insertHunk of ["h5", "h12"]) {
    assert.ok(
      tornRes.refused.some(r => r.hunkId === insertHunk && r.status === "unknown" && r.reason === "no-evidence"),
      `torn save must refuse ${insertHunk} with no-evidence`,
    )
  }
  assert.ok(
    tornRes.conflicts.some(c => c.hunkId === "h6" && c.reason === "needs-hunk"),
    "torn save must block dependent h6 with needs-hunk",
  )

  // Cross-document operationId (document-mismatch): copied file opened on doc B, plus cross-doc command.
  const strictDocB = { documentId: "thermal-pump-manual-b" }
  const copiedToDocB = openStrictState(openNote(savedBlocks).doc, strictDocB, savedLedger)
  const crossDocProposal = acceptNoteProposal(copiedToDocB, cloneJson(proposal), ["h1"])
  assert.ok(crossDocProposal.transaction === null)
  assert.equal(crossDocProposal.refused.length, 1)
  assert.equal(crossDocProposal.refused[0].hunkId, "h1")
  assert.equal(crossDocProposal.refused[0].status, "conflict")
  assert.equal(crossDocProposal.refused[0].reason, "document-mismatch")
  assert.equal(crossDocProposal.proposal.hunks[0].status, "pending")

  const crossDocOp = applyNoteOperations(
    openStrictState(doc, strictDocB),
    [{ type: "insert", place: { after: "p1" }, blocks: [{ type: "paragraph", content: "Cross doc" }] }],
    { operationId: "job-cross-1", strict: MANUAL_STRICT },
  )
  assert.equal(crossDocOp.status, "conflict")
  assert.equal(crossDocOp.reason, "document-mismatch")

  // Swapped body under same operationId (payload-mismatch): refused populated, hunks stay pending, dependent gets needs-hunk.
  const swappedH1Prop = cloneJson(proposal)
  swappedH1Prop.hunks[0].operation.text = "7 seconds"
  const beforeSwapped = afterCrashState
  const swappedH1Res = acceptNoteProposal(beforeSwapped, swappedH1Prop, ["h1"])
  assert.ok(swappedH1Res.transaction === null)
  assert.equal(swappedH1Res.refused.length, 1)
  assert.equal(swappedH1Res.refused[0].hunkId, "h1")
  assert.equal(swappedH1Res.refused[0].status, "conflict")
  assert.equal(swappedH1Res.refused[0].reason, "payload-mismatch")
  assert.equal(swappedH1Res.proposal.hunks[0].status, "pending")

  const swappedH5Prop = cloneJson(proposal)
  swappedH5Prop.hunks[4].operation.blocks[0].content = "Calibrate the thermal sensor at 30 °C."
  const swappedH5Res = acceptNoteProposal(beforeSwapped, swappedH5Prop, ["h5", "h6"])
  assert.ok(swappedH5Res.transaction === null)
  assert.equal(swappedH5Res.refused[0]?.hunkId, "h5")
  assert.equal(swappedH5Res.refused[0]?.reason, "payload-mismatch")
  assert.equal(swappedH5Res.conflicts[0]?.hunkId, "h6")
  assert.equal(swappedH5Res.conflicts[0]?.reason, "needs-hunk")
  assert.equal(swappedH5Res.proposal.hunks[4].status, "pending")
  assert.equal(swappedH5Res.proposal.hunks[5].status, "pending")

  // Concurrent offline accept on two peers -> reconnect -> zero duplicate block IDs, converges to exact golden doc.
  const server = createNoteAuthority({ doc })
  const makeDevice = clientId => ({
    state: EditorState.create({
      schema: doc.type.schema,
      doc,
      plugins: [history(), noteSyncPlugin({ clientId, version: 0 }), createNoteOperationLedger({ strict: MANUAL_STRICT })],
    }),
    dispatch(tr) { this.state = this.state.apply(tr) },
  })
  const peerA = makeDevice("peer-a")
  const peerB = makeDevice("peer-b")
  const syncA = createNoteSync({ view: peerA, transport: server, storage: createMemoryStorage(), key: "conc-a" })
  const syncB = createNoteSync({ view: peerB, transport: server, storage: createMemoryStorage(), key: "conc-b" })
  try {
    syncA.setOnline(false)
    syncB.setOnline(false)
    const accA = acceptNoteProposal(peerA.state, cloneJson(proposal))
    const accB = acceptNoteProposal(peerB.state, cloneJson(proposal))
    assert.ok(accA.transaction !== null && accB.transaction !== null)
    peerA.dispatch(accA.transaction)
    peerB.dispatch(accB.transaction)
    syncA.setOnline(true)
    syncB.setOnline(true)
    for (let i = 0; i < 6; i++) {
      await syncA.flush()
      await syncB.flush()
    }
    assert.ok(peerA.state.doc.eq(peerB.state.doc), "concurrent offline peers must converge")
    assert.ok(peerA.state.doc.eq(server.doc), "concurrent offline peers must match server")
    verifyResultDoc(peerA.state.doc, goldenSig, "concurrent offline accept")
  } finally {
    await syncA.close()
    await syncB.close()
  }
})

test("300-paragraph manual: seeded random acceptance orders converge to exact fixed-order document", () => {
  const { doc, proposal, hunkIds } = buildManualFixture()
  const [goldenState, goldenRes] = applyAccepted(openStrictState(doc), proposal)
  assert.deepEqual(goldenRes.accepted, hunkIds)
  const goldenSig = docSignature(goldenState.doc)

  const rounds = Math.min(500, Math.max(1, Number(process.env.NOTE_TEST_ROUNDS) || 200))
  for (let seed = 1; seed <= rounds; seed++) {
    const rand = rng(seed)
    const order = [...hunkIds]
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    let state = openStrictState(doc)
    let currentProp = cloneJson(proposal)
    const appliedSequence = []
    let pass = 0
    while (currentProp.hunks.some(h => h.status === "pending") && pass++ < 6) {
      for (const id of order) {
        if (currentProp.hunks.find(h => h.id === id).status !== "pending") continue
        const [nextState, res] = applyAccepted(state, cloneJson(currentProp), [id])
        if (res.accepted.length) appliedSequence.push(id)
        state = nextState
        currentProp = res.proposal
      }
    }
    const diag = `seed=${seed} order=[${order.join(",")}] applied=[${appliedSequence.join(",")}]`
    assert.ok(currentProp.hunks.every(h => h.status === "accepted"), `all hunks must finish accepted (${diag})`)
    verifyResultDoc(state.doc, goldenSig, diag)
    verifyDuplicateSentenceTarget(state.doc, "p140", ["p40", "p240"], DUPLICATE_WARNING, UPDATED_WARNING)
    const retry = acceptNoteProposal(state, cloneJson(proposal))
    assert.ok(retry.transaction === null, `retry must be no-op (${diag})`)
  }
})

test("300-paragraph manual: independent positive checks and negative controls detect injected faults", () => {
  const { doc, proposal, sourceVersions, provenance } = buildManualFixture()
  const [goldenState] = applyAccepted(openStrictState(doc), proposal)
  const goldenSig = docSignature(goldenState.doc)
  const swapS5 = sourceVersions.map(s => (s.id === "s5" ? { ...s, version: "B" } : s))
  const reviewsS5 = reviewNoteProposal(doc, proposal, provenance, swapS5)

  // Positive checks pass using the exact same shared verifiers.
  verifySourceSwap(reviewsS5, "h5", ["h6"], 10)
  verifyResultDoc(goldenState.doc, goldenSig, "positive golden")
  verifyDuplicateSentenceTarget(goldenState.doc, "p140", ["p40", "p240"], DUPLICATE_WARNING, UPDATED_WARNING)
  verifyDependencyImpact(reviewsS5, "h6", "h5")
  verifyUniqueInsertedText(goldenState.doc, "Calibrate the thermal sensor at 25 °C.")
  verifyReadOnlyReview(doc, proposal, provenance, sourceVersions, JSON.stringify(proposal), JSON.stringify(provenance))

  // Negative control 1: claiming all 11 other hunks are valid after s5 swap fails.
  assert.throws(() => verifySourceSwap(reviewsS5, "h5", ["h6"], 11), assert.AssertionError)

  // Negative control 2: altering one word in the result doc fails comparison against golden doc.
  const alteredState = goldenState.apply(applyNoteOperations(goldenState, [
    replaceTextOp(goldenState.doc, "p1", "thermal", "hydraulic"),
  ]).transaction)
  assert.throws(() => verifyResultDoc(alteredState.doc, goldenSig, "negative altered word"), assert.AssertionError)

  // Negative control 3: applying h4 to p40 instead of p140 fails duplicate-sentence target check.
  const wrongDupState = openStrictState(doc).apply(applyNoteOperations(openStrictState(doc), [
    replaceTextOp(doc, "p40", "open", "remove"),
  ]).transaction)
  assert.throws(
    () => verifyDuplicateSentenceTarget(wrongDupState.doc, "p140", ["p40", "p240"], DUPLICATE_WARNING, UPDATED_WARNING),
    assert.AssertionError,
  )

  // Negative control 4: dropping h5 from h6.needs causes dependency-impact check to fail.
  const brokenNeedsProp = cloneJson(proposal)
  brokenNeedsProp.hunks[5].needs = []
  const brokenReviews = reviewNoteProposal(doc, brokenNeedsProp, provenance, swapS5)
  assert.throws(() => verifyDependencyImpact(brokenReviews, "h6", "h5"), assert.AssertionError)

  // Negative control 5: duplicating an inserted block's text fails unique-insert check.
  const duplicatedInsertState = goldenState.apply(applyNoteOperations(goldenState, [
    { type: "insert", place: { after: "rev-7/h5/0" }, blocks: [{ type: "paragraph", content: "Calibrate the thermal sensor at 25 °C." }] },
  ]).transaction)
  assert.throws(
    () => verifyUniqueInsertedText(duplicatedInsertState.doc, "Calibrate the thermal sensor at 25 °C."),
    assert.AssertionError,
  )

  // Negative control 6: read-only review verifier fails if proposal JSON was mutated.
  assert.throws(
    () => verifyReadOnlyReview(doc, proposal, provenance, sourceVersions, JSON.stringify({ ...proposal, id: "mutated" }), JSON.stringify(provenance)),
    assert.AssertionError,
  )
})
