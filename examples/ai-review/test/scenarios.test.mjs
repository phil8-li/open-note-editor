/**
 * Scenarios, fault injection, regression checks, and invariant verification (`npm test`).
 * Prints one line per invariant with counts.
 */
import assert from "node:assert/strict"
import { noteBlocks, previewNoteProposal } from "@phil8-li/open-note-editor/engine"
import { createMemoryTransport } from "@phil8-li/open-resumable-chat-stream"
import { buildEditPlan, createReviewApp, createReviewStore, DEFAULT_BLOCKS } from "../src/app.mjs"
import { blockPlainText } from "../src/diff.mjs"
import { createCounters, formatInvariantLines, runSeededSchedule } from "./invariants.mjs"

const counters = createCounters()
const t0 = performance.now()
const textOf = (app, id) => blockPlainText(noteBlocks(app.userView.state.doc).find(b => b.id === id))
const txOf = (plan, opts = {}) => {
  const tx = createMemoryTransport({ frames: plan.frames, split: "fixed", seed: plan.seed, epoch: plan.epoch, ...opts })
  return (c, s) => tx.connect(c, s)
}

// 1. Streaming preview updates incrementally while document stays untouched.
{
  const plan = buildEditPlan(7, { stream: "s-live", epoch: "e1" })
  const app = await createReviewApp({ seed: 7, stream: "s-live", epoch: "e1" })
  const before = app.userView.state.doc
  const seen = []
  await app.streamFrames(txOf(plan, { split: "mid-utf8", chunkBytes: 11 }), {
    onFrame() { assert.ok(app.userView.state.doc.eq(before), "doc mutated mid-stream"); seen.push(app.preview().doc.textContent.length) },
  })
  assert.equal(seen.length, plan.frames.length)
  assert.ok(seen[seen.length - 1] > seen[0], "live preview did not grow while streaming")
  await app.close()
}

// 2. All 32 subsets reversed match previewNoteProposal exactly.
{
  const plan = buildEditPlan(42, { stream: "s-sub", epoch: "e42" })
  const ids = ["h1", "h2", "h3", "h4", "h5"]
  for (let mask = 1; mask < 32; mask++) {
    const subset = ids.filter((_, i) => (mask & (1 << i)) !== 0)
    const app = await createReviewApp({ seed: 42, stream: "s-sub", epoch: "e42" })
    await app.streamFrames(txOf(plan))
    const expected = previewNoteProposal(app.userView.state, app.proposal, subset)
    for (const id of subset.slice().reverse()) await app.accept([id])
    assert.ok(app.userView.state.doc.eq(expected.doc), `subset ${subset} reversed differed from preview`)
    counters.inv4_subset_order_matches_preview++
    await app.close()
  }
}

// 3. Crash-reload at EVERY frame step (cloning storage without calling reload()/saveReview()) matches clean proposal.
{
  const plan = buildEditPlan(19, { stream: "s-reload", epoch: "e19" })
  const clean = await createReviewApp({ seed: 19, stream: "s-reload", epoch: "e19" })
  await clean.streamFrames(txOf(plan))

  for (let cut = 1; cut < plan.frames.length; cut++) {
    const store = createReviewStore()
    const app1 = await createReviewApp({ seed: 19, storage: store, stream: "s-reload", epoch: "e19" })
    const tx = txOf(plan, { faults: [{ stream: "s-reload", sequence: Math.min(cut + 1, plan.frames.length), type: "disconnect" }], split: "mid-utf8", chunkBytes: 13, seed: 19 + cut })
    await app1.streamFrames(tx, { stopAfter: cut })
    const crashDump = store.dump()
    await app1.close()

    const app2 = await createReviewApp({ seed: 19, storage: createReviewStore(crashDump), stream: "s-reload", epoch: "e19" })
    assert.equal(app2.streamCursor.afterSequence, cut, `crash at frame ${cut} lost cursor`)
    await app2.streamFrames(tx)
    assert.deepEqual(app2.proposal, clean.proposal, `crash-reload at frame ${cut} altered proposal`)
    counters.inv6_faults_cancel_reload++
    counters.reloadCases++
    await app2.close()
  }
  await clean.close()
}

// 4. Two conflicts + Request new keeps the other conflict, preserves peer edits & table cells, and diff matches note verbatim.
{
  const plan = buildEditPlan(33, { stream: "s-conf", epoch: "e33" })
  const app = await createReviewApp({ seed: 33, stream: "s-conf", epoch: "e33" })
  await app.streamFrames(txOf(plan))
  await app.editAsPeer([{ type: "replaceText", id: "summary", from: 21, to: 27, expect: "Friday", text: "Wednesday" }])
  await app.editAsPeer([{ type: "replaceText", id: "deprecated-note", from: 0, to: 10, expect: "Draft note", text: "Peer kept note" }])
  const rows = [["Milestone", "Owner", "Status"], ["Staging freeze", "Kai", "Pending"], ["Rollout", "Lin", "PEER-CELL"]].map(cells => ({ cells }))
  await app.editAsPeer([{ type: "replace", id: "schedule-table", blocks: [{ id: "schedule-table", type: "table", content: { type: "tableContent", rows } }] }])
  await app.syncAll()

  const snapBefore = app.snapshotView()
  assert.ok(snapBefore.srSummary.includes("conflicts"), "new conflicts must be announced")
  assert.equal(app.checkConflicts().length, 3)

  const h1OwnerBefore = app.ownerProposalIdOf("h1")
  const h4OwnerBefore = app.ownerProposalIdOf("h4")
  await app.requestNew("h1")
  assert.notEqual(app.ownerProposalIdOf("h1"), h1OwnerBefore, "re-grounded h1 must get a new proposalId")
  assert.equal(app.ownerProposalIdOf("h4"), h4OwnerBefore, "unrelated h4 must keep its original slot and proposalId")
  assert.deepEqual(app.checkConflicts().map(c => c.hunkId).sort(), ["h3", "h4"], "other conflicts must remain open")

  const cardAfter = app.snapshotView().hunks[0].after
  await app.acceptAll()
  await app.syncAll()
  assert.equal(textOf(app, "summary"), cardAfter, "card preview after Request new must match note verbatim")
  assert.ok(app.peerView.state.doc.textContent.includes("Peer kept note"), "peer text deleted after Request new")
  assert.ok(textOf(app, "schedule-table").includes("PEER-CELL"), "peer table cell overwritten after Request new")
  counters.inv3_no_lost_edits++
  counters.requestNewCases++
  await app.close()
}

// 5. Request new mid-stream keeps stream running; failed Request new does not mutate baseDoc.
{
  const plan = buildEditPlan(1, { stream: "s-mid", epoch: "e1" })
  const app = await createReviewApp({ seed: 1, stream: "s-mid", epoch: "e1" })
  const tx = txOf(plan)
  await app.streamFrames(tx, { stopAfter: 1 })
  await app.editAsPeer([{ type: "replaceText", id: "summary", from: 21, to: 27, expect: "Friday", text: "Wednesday" }])
  await app.syncAll()
  await app.requestNew("h1")
  const res = await app.streamFrames(tx)
  assert.equal(res.ended, "completed")
  assert.equal(app.snapshotView().hunks.length, 5, "requestNew mid-stream must not drop remaining plan")

  await app.editAsPeer([{ type: "remove", ids: ["actions-heading"] }])
  await app.syncAll()
  const baseBefore = app.baseDoc
  const revBefore = app.revision
  await assert.rejects(() => app.requestNew("h2"), err => err?.code === "block-missing")
  assert.equal(app.baseDoc, baseBefore, "failed requestNew must not mutate baseDoc")
  assert.equal(app.revision, revBefore, "failed requestNew must not advance revision")
  await app.close()
}

// 6. Stream end:'failed' closes proposal as unusable and never writes cut text.
{
  const plan = buildEditPlan(1, { stream: "s-fail", epoch: "e1", failAt: 4 })
  const app = await createReviewApp({ seed: 1, stream: "s-fail", epoch: "e1" })
  await app.streamFrames(txOf(plan))
  assert.equal(app.streamEnded, "failed")
  assert.equal(app.proposal.status, "cancelled")
  assert.equal(app.snapshotView().reviewPhase, "failed")
  assert.ok(/failed/i.test(app.snapshotView().srSummary))
  await assert.rejects(() => app.acceptAll(), err => err?.code === "proposal-closed")
  assert.equal(noteBlocks(app.userView.state.doc).filter(b => b.type === "bulletListItem").length, 0, "cut list leaked")
  counters.failedCases++
  counters.inv6_faults_cancel_reload++
  await app.close()
}

// 7. Crash after EVERY storage write during offline accept never leaves accepted-but-missing state.
{
  const snaps = [], base = createReviewStore()
  const storage = { ...base, set: async (k, v) => { await base.set(k, v); snaps.push([k, base.dump()]) }, delete: async k => { await base.delete(k); snaps.push([`del:${k}`, base.dump()]) } }
  const plan = buildEditPlan(1, { stream: "s-crash", epoch: "e1" })
  const app = await createReviewApp({ seed: 1, storage, stream: "s-crash", epoch: "e1" })
  await app.streamFrames(txOf(plan))
  await app.syncAll()
  snaps.length = 0
  app.setUserOnline(false)
  await app.accept(["h1", "h2"])
  for (const [key, dump] of snaps) {
    const again = await createReviewApp({ seed: 1, storage: createReviewStore(dump), stream: "s-crash", epoch: "e1" })
    const st = again.proposal.hunks.find(h => h.id === "h1").status
    const has = textOf(again, "summary").includes(plan.day)
    assert.ok(!(st === "accepted" && !has), `crash after ${key} left h1 accepted without text in note`)
    assert.ok(!(st === "pending" && has), `crash after ${key} left h1 in note without accepted status`)
    await again.close()
  }
  await app.close()
}

// 8. Undo marks card 'undone', names user edits accurately, and announces reload history limit.
{
  const plan = buildEditPlan(1, { stream: "s-undo", epoch: "e1" })
  const app = await createReviewApp({ seed: 1, stream: "s-undo", epoch: "e1" })
  await app.streamFrames(txOf(plan))
  await app.accept(["h1"])
  await app.editAsUser([{ type: "replaceText", id: "title", from: 0, to: 0, expect: "", text: "Mine " }])
  assert.equal(await app.undo(), true)
  assert.equal(app.snapshotView().srSummary, "Undid your edit.")
  assert.equal(textOf(app, "title"), "Q3 Launch Checklist")
  assert.equal(await app.undo(), true)
  assert.equal(app.snapshotView().hunks[0].status, "undone")
  assert.equal(await app.redo(), true)
  assert.equal(app.snapshotView().hunks[0].status, "accepted")
  await app.reload()
  assert.equal(app.snapshotView().canUndo, false)
  assert.equal(await app.undo(), false)
  assert.ok(/reload/i.test(app.snapshotView().srSummary))
  await app.close()
}

// 9. Engine-refused frame (unknown block & > 1,000,000 chars) skips unusable change and completes cleanly.
for (const [name, mutate] of [
  ["unknown-block", p => { p.frames[1].data.delta.operation = { type: "remove", ids: ["nope"] } }],
  ["too-large", p => { p.frames.find(f => f.data.type === "text.delta").data.text = "x".repeat(1_000_001) }],
]) {
  const plan = buildEditPlan(1, { stream: `s-${name}`, epoch: "e1" })
  mutate(plan)
  const store = createReviewStore()
  const app = await createReviewApp({ seed: 1, storage: store, stream: plan.stream, epoch: "e1" })
  await app.streamFrames(txOf(plan))
  assert.equal(app.proposal.status, "ready", `${name}: stream got stuck`)
  assert.equal(app.streamErrors.length, 1, `${name}: missing streamError`)
  assert.ok(/skipped/i.test(app.snapshotView().srSummary), `${name}: person not told`)
  await app.reload()
  const second = await app.streamFrames(txOf(plan))
  assert.equal(second.framesApplied, 0, `${name}: retried after completion`)
  await app.close()
}

// 10. Persistent authority survives server restart without losing peer edits.
{
  const store = createReviewStore()
  const plan = buildEditPlan(1, { stream: "s-srv", epoch: "e1" })
  const a1 = await createReviewApp({ seed: 1, storage: store, stream: "s-srv", epoch: "e1" })
  await a1.streamFrames(txOf(plan))
  await a1.accept(["h1"])
  await a1.syncAll()
  await a1.close()

  // Simulate process restart: brand new createReviewApp on same storage (no shared in-memory authority).
  const a2 = await createReviewApp({ seed: 1, storage: store, stream: "s-srv", epoch: "e1" })
  await a2.syncAll()
  assert.equal(a2.userSync.status().phase, "synced")
  assert.equal(a2.userSync.status().error, null)
  await a2.accept(["h4"])
  for (let i = 1; i <= 3; i++) {
    const closing = noteBlocks(a2.peerView.state.doc).find(b => b.id === "closing-body")
    const len = blockPlainText(closing).length
    await a2.editAsPeer([{ type: "replaceText", id: "closing-body", from: len, to: len, expect: "", text: ` [Peer note #${i}]` }])
    await a2.syncAll()
  }
  const finalClosing = textOf(a2, "closing-body")
  assert.ok(finalClosing.includes("[Peer note #1]") && finalClosing.includes("[Peer note #2]") && finalClosing.includes("[Peer note #3]"), `lost peer note after restart: ${finalClosing}`)
  await a2.close()
}

// 11. Long paragraph (16,000 words) diff & snapshotView stays fast.
{
  const blocks = structuredClone(DEFAULT_BLOCKS)
  blocks[1].content += " word".repeat(16_000)
  const plan = buildEditPlan(1, { stream: "s-long", epoch: "e1" })
  const app = await createReviewApp({ seed: 1, initialBlocks: blocks, stream: "s-long", epoch: "e1" })
  await app.streamFrames(txOf(plan), { stopAfter: 1 })
  const dt = performance.now()
  const snap = app.snapshotView()
  const elapsed = performance.now() - dt
  assert.ok(snap.hunks[0].tokens.length > 0)
  assert.ok(elapsed < 250, `16,000-word snapshotView took ${elapsed.toFixed(1)} ms`)
  await app.close()
}

// 12. Out-of-order SEQUENCE_GAP recovery + late stream no-op.
{
  const plan = buildEditPlan(55, { stream: "s-ooo", epoch: "e55" })
  const store = createReviewStore()
  const app = await createReviewApp({ seed: 55, storage: store, stream: "s-ooo", epoch: "e55" })
  await assert.rejects(
    () => app.streamFrames(txOf(plan, { faults: [{ stream: "s-ooo", sequence: 3, type: "out-of-order" }] })),
    err => err?.code === "SEQUENCE_GAP",
  )
  await app.reload()
  const okTx = txOf(plan, { replayOverlap: 2, split: "mid-utf8" })
  await app.streamFrames(okTx)
  assert.equal(app.proposal.status, "ready")
  assert.equal((await app.streamFrames(okTx)).framesApplied, 0)
  counters.inv6_faults_cancel_reload++
  await app.close()
}

// 13. Forced cancel, cancelStream, failed, and 50 seeded full-matrix schedules.
await runSeededSchedule(1001, counters, { forceCancel: true })
await runSeededSchedule(1002, counters, { forceCancelStream: true })
await runSeededSchedule(1003, counters, { forceFailed: true })
for (let s = 1; s <= 50; s++) await runSeededSchedule(s, counters, { singleBatch: s % 2 === 0 })

assert.ok(counters.cancelCases >= 1, "cancel cases must run")
assert.ok(counters.cancelStreamCases >= 1, "cancelStream cases must run")
assert.ok(counters.failedCases >= 1, "failed stream cases must run")

const elapsedMs = (performance.now() - t0).toFixed(0)
for (const line of formatInvariantLines(counters)) console.log(line)
console.log(`SCENARIOS PASS: ${counters.schedules} schedules + 32 subsets + crash-reload + request-new + restart + fault checks in ${elapsedMs} ms`)
