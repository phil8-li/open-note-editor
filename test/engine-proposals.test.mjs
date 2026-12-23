import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { history, undo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import {
  acceptNoteProposal,
  appendNoteProposalText,
  applyNoteOperations,
  checkNoteProposal,
  createNoteFormatProposal,
  createNoteOperationLedger,
  createNoteProposal,
  extendNoteProposal,
  finishNoteProposal,
  getNoteBlockSchema,
  noteBlocks,
  NoteProposalError,
  openNote,
  previewNoteProposal,
  rejectNoteProposal,
} from "../dist/engine/index.js"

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
