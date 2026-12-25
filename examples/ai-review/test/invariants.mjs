/**
 * Deterministic invariant checker for AI Note Review.
 * Verifies all 6 invariants on a seeded schedule using the real libraries.
 */
import assert from "node:assert/strict"
import { noteBlocks, openNote, previewNoteProposal } from "@phil8-li/open-note-editor/engine"
import { loadNoteSync } from "@phil8-li/open-note-editor/sync"
import { createMemoryTransport } from "@phil8-li/open-resumable-chat-stream"
import { buildEditPlan, createReviewApp, createReviewStore, DEFAULT_BLOCKS, seededRng } from "../src/app.mjs"
import { blockPlainText } from "../src/diff.mjs"

const BASELINE_BLOCKS = noteBlocks(openNote(DEFAULT_BLOCKS).doc)
const BASELINE_BY_ID = new Map(BASELINE_BLOCKS.map(b => [b.id, b]))

function shuffle(list, rand) {
  const arr = list.slice()
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

function docFromSaved(saved) {
  if (!saved) return null
  let doc = saved.doc
  for (const step of saved.pending) {
    const res = step.apply(doc)
    if (res.failed) throw new Error(`Saved pending step failed: ${res.failed}`)
    doc = res.doc
  }
  return doc
}

/** Check whether a forbidden hunk's effect leaked into a document. */
function assertHunkAbsentFromDoc(doc, hunkId, plan, proposalId, peerTouched, label) {
  const blocks = noteBlocks(doc)
  const byId = new Map(blocks.map(b => [b.id, b]))
  const ids = blocks.map(b => b.id)
  if (hunkId === "h1" && !peerTouched.has("summary")) {
    const txt = blockPlainText(byId.get("summary"))
    assert.ok(!txt.includes(plan.day), `${label}: unaccepted h1 text "${plan.day}" leaked into summary`)
  }
  if (hunkId === "h2") {
    const leakedId = ids.find(id => id.startsWith(`${proposalId}/h2/`))
    assert.equal(leakedId, undefined, `${label}: unaccepted h2 block id ${leakedId} leaked`)
    assert.ok(!doc.textContent.includes("Run staged migration rehearsal"), `${label}: unaccepted h2 list item leaked`)
    assert.ok(!doc.textContent.includes(plan.streamedLine), `${label}: unaccepted h2 streamed text leaked`)
  }
  if (hunkId === "h3" && !peerTouched.has("schedule-table")) {
    const txt = blockPlainText(byId.get("schedule-table"))
    assert.ok(!txt.includes(plan.status), `${label}: unaccepted h3 table status "${plan.status}" leaked`)
  }
  if (hunkId === "h4" && !peerTouched.has("deprecated-note")) {
    assert.ok(byId.has("deprecated-note"), `${label}: unaccepted h4 removed deprecated-note`)
  }
  if (hunkId === "h5") {
    assert.ok(ids.indexOf("risks-heading") > ids.indexOf("closing-heading"), `${label}: unaccepted h5 moved risks section`)
  }
}

/** Check that no wire batch carries steps from an unaccepted hunk. */
function assertHunksAbsentFromWire(wire, forbiddenIds, plan, proposalId, peerTouched) {
  const allBatches = [...wire.pushed, ...wire.pulled]
  for (const batch of allBatches) {
    const json = JSON.stringify(batch.steps)
    for (const hId of forbiddenIds) {
      if (hId === "h1" && !peerTouched.has("summary")) {
        assert.ok(!json.includes(JSON.stringify(plan.day)), `wire leaked unaccepted h1 "${plan.day}"`)
      }
      if (hId === "h2") {
        assert.ok(!json.includes(`${proposalId}/h2/`), "wire leaked unaccepted h2 block id")
        assert.ok(!json.includes("Run staged migration rehearsal"), "wire leaked unaccepted h2 text")
      }
      if (hId === "h3" && !peerTouched.has("schedule-table")) {
        assert.ok(!json.includes(JSON.stringify(plan.status)), `wire leaked unaccepted h3 "${plan.status}"`)
      }
    }
  }
}

/** Check that every accepted hunk appears once and untouched blocks match baseline in full structure (type, props, content, order, count). */
function assertAcceptedOnceAndRestSame(doc, acceptedIds, plan, proposalId, peerMarkers) {
  const blocks = noteBlocks(doc)
  const byId = new Map(blocks.map(b => [b.id, b]))
  const ids = blocks.map(b => b.id)
  const set = new Set(acceptedIds)

  const expectedCount = BASELINE_BLOCKS.length + (set.has("h2") ? 2 : 0) - (set.has("h4") ? 1 : 0)
  assert.equal(blocks.length, expectedCount, `block count mismatch: expected ${expectedCount}, got ${blocks.length}`)

  if (set.has("h1")) {
    const txt = blockPlainText(byId.get("summary"))
    assert.equal(txt.split(plan.day).length - 1, 1, `h1 expected "${plan.day}" once`)
  }
  if (set.has("h2")) {
    const h2Blocks = blocks.filter(b => b.id.startsWith(`${proposalId}/h2/`))
    assert.equal(h2Blocks.length, 2, `h2 expected 2 inserted list blocks, got ${h2Blocks.length}`)
    assert.equal(blockPlainText(h2Blocks[1]), plan.streamedLine, "h2 streamed text mismatch")
  }
  if (set.has("h3")) {
    const txt = blockPlainText(byId.get("schedule-table"))
    assert.equal(txt.split(plan.status).length - 1, 1, `h3 expected "${plan.status}" once`)
  }
  if (set.has("h4")) assert.ok(!byId.has("deprecated-note"), "h4 should have removed deprecated-note")
  if (set.has("h5")) {
    const rIdx = ids.indexOf("risks-heading"), bIdx = ids.indexOf("risks-body"), cIdx = ids.indexOf("closing-heading")
    assert.ok(rIdx >= 0 && bIdx === rIdx + 1 && bIdx < cIdx, "h5 did not move risks section before closing-heading")
  }

  // Every untouched block must match baseline block-by-block (type, props, content, children) and preserve relative order.
  const touched = new Set(peerMarkers.map(m => m.blockId))
  if (set.has("h1")) touched.add("summary")
  if (set.has("h3")) touched.add("schedule-table")
  if (set.has("h4")) touched.add("deprecated-note")
  const moved = set.has("h5") ? new Set(["risks-heading", "risks-body"]) : new Set()
  let lastOrderIdx = -1
  for (const base of BASELINE_BLOCKS) {
    if (touched.has(base.id)) continue
    const live = byId.get(base.id)
    assert.ok(live, `untouched block ${base.id} disappeared`)
    assert.deepEqual(live, BASELINE_BY_ID.get(base.id), `untouched block ${base.id} changed (type/props/content)`)
    if (!moved.has(base.id)) {
      const pos = ids.indexOf(base.id)
      assert.ok(pos > lastOrderIdx, `untouched block ${base.id} moved out of order`)
      lastOrderIdx = pos
    }
  }
  for (const m of peerMarkers) assert.ok(doc.textContent.includes(m.marker), `peer/user edit "${m.marker}" was lost`)
}

export function createCounters() {
  return {
    schedules: 0,
    inv1_unaccepted_absent: 0,
    inv2_accepted_once_rest_same: 0,
    inv3_no_lost_edits: 0,
    inv4_subset_order_matches_preview: 0,
    inv5_undo_redo_keeps_peer: 0,
    inv6_faults_cancel_reload: 0,
    lostEdits: 0,
    unwantedChanges: 0,
    previewMismatches: 0,
    undoMismatches: 0,
    cancelCases: 0,
    cancelStreamCases: 0,
    failedCases: 0,
    evictionCases: 0,
    reloadCases: 0,
    requestNewCases: 0,
  }
}

/**
 * Run one deterministic schedule verifying all 6 invariants.
 * Returns updated counters; throws with diagnostic detail on any violation.
 */
export async function runSeededSchedule(seed, counters = createCounters(), options = {}) {
  const rand = seededRng(seed)
  const proposalId = `prop-${seed}`
  const modeRoll = rand()
  const isCancelCase = options.forceCancel ?? (modeRoll < 0.07)
  const isCancelStreamCase = !isCancelCase && (options.forceCancelStream ?? (modeRoll < 0.11))
  const isFailedCase = !isCancelCase && !isCancelStreamCase && (options.forceFailed ?? (modeRoll < 0.15))

  const plan = buildEditPlan(seed, {
    stream: `rev-${seed}`,
    epoch: `ep-${seed}`,
    cancelAt: isCancelCase ? 2 + Math.floor(rand() * 4) : -1,
    failAt: isFailedCase ? 2 + Math.floor(rand() * 4) : -1,
  })

  const splits = ["mid-utf8", "random", "1byte", "fixed"]
  const split = splits[Math.floor(rand() * splits.length)]
  const faults = []
  if (rand() < 0.75 && plan.frames.length > 3) {
    faults.push({ stream: plan.stream, sequence: 2 + Math.floor(rand() * (plan.frames.length - 2)), type: "disconnect" })
  }
  if (rand() < 0.6 && plan.frames.length > 3) {
    faults.push({ stream: plan.stream, sequence: 2 + Math.floor(rand() * (plan.frames.length - 2)), type: "duplicate" })
  }
  if (rand() < 0.35 && plan.frames.length > 4) {
    faults.push({ stream: plan.stream, sequence: 3, type: "close" })
  }
  const useReplayEviction = !isCancelCase && !isCancelStreamCase && !isFailedCase && plan.frames.length > 6 && rand() < 0.15
  if (useReplayEviction) counters.evictionCases++

  const transport = createMemoryTransport({
    frames: plan.frames, faults, split,
    chunkBytes: split === "1byte" ? 1 : 9 + Math.floor(rand() * 24),
    replayOverlap: rand() < 0.5 ? 2 : 0,
    ...(useReplayEviction ? { replayWindowFrames: 4 } : {}),
    seed, epoch: plan.epoch,
  })
  const connect = (cursor, signal) => transport.connect(cursor, signal)
  const onResyncSnapshot = async err => {
    const cut = Math.max(0, (err.earliestSequence ?? 1) - 1)
    return { frames: plan.frames.slice(0, cut), cursor: { stream: plan.stream, afterSequence: cut, epoch: plan.epoch } }
  }

  const storage = createReviewStore()
  const app = await createReviewApp({ seed, storage, proposalId, stream: plan.stream, epoch: plan.epoch })
  const schema = app.userView.state.schema
  const initialDoc = app.userView.state.doc

  try {
    // --- Step 1: Stream with optional mid-stream cancelStream / crash-reload & concurrent peer edit ---
    if (isCancelStreamCase) {
      let cancelPromise = null
      const stopFrame = 2 + Math.floor(rand() * 3)
      await app.streamFrames(connect, { onFrame: (_f, n) => { if (n === stopFrame) cancelPromise = app.cancelStream() }, onResyncSnapshot })
      await cancelPromise
      assert.equal(app.proposal.status, "cancelled", "cancelStream did not close proposal")
      await assert.rejects(() => app.accept(["h1"]), err => err?.code === "proposal-closed")
      // Verify cancellation survived in storage without calling reload()/saveReview().
      const crashed = await createReviewApp({ seed, storage: createReviewStore(storage.dump()), proposalId, stream: plan.stream, epoch: plan.epoch })
      assert.equal(crashed.proposal.status, "cancelled", "cancelled proposal not persisted")
      assert.ok(crashed.userView.state.doc.eq(initialDoc), "cancelStream mutated note")
      await crashed.close()
      counters.cancelStreamCases++
      counters.inv6_faults_cancel_reload++
      counters.schedules++
      return counters
    }

    const reloadMidStream = !useReplayEviction && rand() < 0.5
    const stopAt = reloadMidStream ? 1 + Math.floor(rand() * Math.max(1, plan.frames.length - 2)) : Infinity
    await app.streamFrames(connect, { stopAfter: stopAt, onResyncSnapshot })

    // Document must be untouched while streaming.
    assert.ok(app.userView.state.doc.eq(initialDoc), "document changed while streaming")
    assert.equal(app.wire.pushed.length, 0, "wire received batches during streaming")
    counters.inv1_unaccepted_absent++

    // Verify mid-stream cursor & proposal actually persisted in storage (catches missing saveReview in stream loop).
    if (reloadMidStream) {
      const probe = await createReviewApp({ seed, storage: createReviewStore(storage.dump()), proposalId, stream: plan.stream, epoch: plan.epoch })
      assert.equal(probe.streamCursor.afterSequence, app.streamCursor.afterSequence, "mid-stream cursor not persisted")
      assert.equal(probe.proposal.hunks.length, app.proposal.hunks.length, "mid-stream proposal not persisted")
      await probe.close()
      counters.reloadCases++
    }

    // Optional peer edit during review (online or offline), overlapping (1 or 2 conflicts) or disjoint.
    const peerMode = options.peerMode ?? (
      rand() < 0.18 ? "two-conflicts-request-new"
        : rand() < 0.42 ? "conflict-summary"
        : rand() < 0.62 ? "conflict-table"
        : rand() < 0.80 ? "safe-offline"
        : "safe-online"
    )
    const peerMarkers = []
    const peerTouched = new Set()
    const expectedConflicts = new Set()

    if (peerMode === "safe-offline" || peerMode === "conflict-summary") app.setPeerOnline(false)
    if (peerMode === "conflict-summary" || peerMode === "two-conflicts-request-new") {
      const marker = `PeerDay${seed}`
      await app.editAsPeer([{ type: "replaceText", id: "summary", from: 21, to: 27, expect: "Friday", text: marker }])
      peerMarkers.push({ blockId: "summary", marker }); peerTouched.add("summary"); expectedConflicts.add("h1")
    }
    if (peerMode === "two-conflicts-request-new") {
      const marker2 = `PeerKeep${seed}`
      await app.editAsPeer([{ type: "replaceText", id: "deprecated-note", from: 0, to: 10, expect: "Draft note", text: marker2 }])
      peerMarkers.push({ blockId: "deprecated-note", marker: marker2 }); peerTouched.add("deprecated-note"); expectedConflicts.add("h4")
    } else if (peerMode === "conflict-table") {
      const marker = `PeerNote${seed}`
      await app.editAsPeer([{
        type: "replace", id: "schedule-table",
        blocks: [{
          id: "schedule-table", type: "table",
          content: {
            type: "tableContent",
            rows: [
              { cells: ["Milestone", "Owner", "Status"] },
              { cells: ["Staging freeze", "Kai", "Pending"] },
              { cells: ["Rollout", "Lin", marker] },
            ],
          },
        }],
      }])
      peerMarkers.push({ blockId: "schedule-table", marker }); peerTouched.add("schedule-table"); expectedConflicts.add("h3")
    } else if (peerMode !== "conflict-summary") {
      const marker = `[Peer-${seed}]`
      const baseLen = DEFAULT_BLOCKS.find(b => b.id === "closing-body").content.length
      await app.editAsPeer([{ type: "replaceText", id: "closing-body", from: baseLen, to: baseLen, expect: "", text: ` ${marker}` }])
      peerMarkers.push({ blockId: "closing-body", marker }); peerTouched.add("closing-body")
    }

    // Optional user edit on title (disjoint block) to verify user's own edit is never lost.
    if (rand() < 0.35) {
      const userMarker = `(r${seed})`
      const tLen = DEFAULT_BLOCKS[0].content.length
      await app.editAsUser([{ type: "replaceText", id: "title", from: tLen, to: tLen, expect: "", text: ` ${userMarker}` }])
      peerMarkers.push({ blockId: "title", marker: userMarker }); peerTouched.add("title")
    }

    if (reloadMidStream) {
      await app.reload()
      await app.streamFrames(connect, { onResyncSnapshot })
    }

    app.setPeerOnline(true)
    await app.syncAll()

    // Cancelled or failed stream case: nothing can be accepted, document matches initial + human/peer edits only.
    if (isCancelCase || isFailedCase) {
      assert.equal(app.proposal.status, "cancelled")
      assert.equal(app.streamEnded, isFailedCase ? "failed" : "cancelled")
      await assert.rejects(() => app.accept(["h1"]), err => err?.code === "proposal-closed" || /cancelled/i.test(String(err)))
      await app.syncAll()
      assert.ok(app.userView.state.doc.eq(app.peerView.state.doc), "cancel/failed case peer divergence")
      for (const m of peerMarkers) assert.ok(app.userView.state.doc.textContent.includes(m.marker))
      if (isFailedCase) counters.failedCases++
      else counters.cancelCases++
      counters.inv6_faults_cancel_reload++
      counters.schedules++
      return counters
    }

    assert.equal(app.proposal.status, "ready", "proposal should be ready after full stream")

    // --- Step 2: Verify Invariant 6 against a clean reference run ---
    const cleanRef = await createReviewApp({ seed, proposalId, stream: plan.stream, epoch: plan.epoch })
    const cleanTx = createMemoryTransport({ frames: plan.frames, split: "fixed", seed, epoch: plan.epoch })
    await cleanRef.streamFrames((c, s) => cleanTx.connect(c, s))
    assert.deepEqual(app.proposal, cleanRef.proposal, "faulted/reloaded proposal differed from clean run")
    await cleanRef.close()
    counters.inv6_faults_cancel_reload++

    // --- Two-conflict + Request new branch (Invariant 3 on re-grounded proposal) ---
    if (peerMode === "two-conflicts-request-new") {
      const beforeConf = app.checkConflicts()
      assert.ok(beforeConf.some(c => c.hunkId === "h1") && beforeConf.some(c => c.hunkId === "h4"), "expected 2 conflicts before requestNew")
      await app.requestNew("h1")
      const afterConf = app.checkConflicts()
      assert.ok(!afterConf.some(c => c.hunkId === "h1"), "h1 should be resolved after requestNew")
      assert.ok(afterConf.some(c => c.hunkId === "h4"), "requestNew on h1 cleared unrelated conflict on h4")
      await app.acceptAll()
      await app.syncAll()
      for (const m of peerMarkers) {
        if (!app.userView.state.doc.textContent.includes(m.marker) || !app.peerView.state.doc.textContent.includes(m.marker)) {
          counters.lostEdits++
          assert.fail(`Invariant 3 violation after requestNew: edit "${m.marker}" was lost`)
        }
      }
      assert.ok(app.userView.state.doc.eq(app.peerView.state.doc), "peer diverged after requestNew + acceptAll")
      counters.requestNewCases++
      counters.inv3_no_lost_edits++
      counters.inv2_accepted_once_rest_same++
      counters.inv4_subset_order_matches_preview++
      counters.inv1_unaccepted_absent++
      counters.schedules++
      return counters
    }

    // --- Step 3: Pick random subset to accept, refuse some, leave some open ---
    const allIds = app.proposal.hunks.map(h => h.id)
    const acceptPick = [], refusePick = [], openPick = []
    for (const id of allIds) {
      if (expectedConflicts.has(id)) { acceptPick.push(id); continue }
      const r = rand()
      if (r < 0.5) acceptPick.push(id)
      else if (r < 0.8) refusePick.push(id)
      else openPick.push(id)
    }
    if (acceptPick.length === 0) {
      const pick = allIds[Math.floor(rand() * allIds.length)]
      acceptPick.push(pick)
      const rIdx = refusePick.indexOf(pick)
      if (rIdx >= 0) refusePick.splice(rIdx, 1)
    }

    if (refusePick.length) {
      const docBeforeReject = app.userView.state.doc
      const wireBeforeReject = app.wire.pushed.length
      await app.reject(refusePick)
      assert.ok(app.userView.state.doc.eq(docBeforeReject), "reject mutated document")
      assert.equal(app.wire.pushed.length, wireBeforeReject, "reject sent wire traffic")
      // Verify reject persisted to storage (catches M3).
      const rawRec = JSON.parse(await storage.get("note-review/review"))
      for (const rId of refusePick) {
        assert.equal(rawRec.proposal.hunks.find(h => h.id === rId).status, "rejected", `refused ${rId} not saved to storage`)
      }
    }

    const stateBeforeAccept = app.userView.state
    const expectedPreview = previewNoteProposal(stateBeforeAccept, app.proposal, acceptPick)

    const singleBatch = options.singleBatch ?? (rand() < 0.5)
    const permuted = shuffle(acceptPick, rand)
    const actualAccepted = [], actualConflicts = []

    if (singleBatch) {
      const res = await app.accept(permuted)
      actualAccepted.push(...res.accepted); actualConflicts.push(...res.conflicts)
      const retry = await app.accept(permuted)
      assert.equal(retry.accepted.length, 0, "duplicate accept applied twice")
    } else {
      for (let i = 0; i < permuted.length; i++) {
        const res = await app.accept([permuted[i]])
        actualAccepted.push(...res.accepted); actualConflicts.push(...res.conflicts)
        if (i === 0 && rand() < 0.4) { await app.reload(); counters.reloadCases++ }
      }
    }
    await app.syncAll()

    // Verify accepted decisions persisted to storage (catches M3).
    const rawAfterAccept = JSON.parse(await storage.get("note-review/review"))
    for (const aId of actualAccepted) {
      assert.equal(rawAfterAccept.proposal.hunks.find(h => h.id === aId).status, "accepted", `accepted ${aId} not saved to storage`)
    }

    // Invariant 4: document after accepting subset in any order === previewNoteProposal.
    if (!app.userView.state.doc.eq(expectedPreview.doc)) {
      counters.previewMismatches++
      assert.fail(`Invariant 4 violation on seed ${seed}: accepted order [${permuted}] differed from previewNoteProposal`)
    }
    counters.inv4_subset_order_matches_preview++

    // Invariant 3: peer conflict stayed open and no peer/user edit was lost.
    for (const cId of expectedConflicts) {
      const conf = actualConflicts.find(c => c.hunkId === cId)
      assert.ok(conf, `Invariant 3 violation: expected conflict on ${cId}`)
      assert.equal(app.proposal.hunks.find(h => h.id === cId).status, "pending", `conflicted hunk ${cId} must stay open`)
    }
    for (const m of peerMarkers) {
      if (!app.userView.state.doc.textContent.includes(m.marker) || !app.peerView.state.doc.textContent.includes(m.marker)) {
        counters.lostEdits++
        assert.fail(`Invariant 3 violation: edit "${m.marker}" was lost`)
      }
    }
    counters.inv3_no_lost_edits++

    // Invariant 1: refused and open hunks absent from user doc, peer doc, authority doc, saved note, and wire.
    const forbidden = allIds.filter(id => !actualAccepted.includes(id))
    await app.userSync.flush()
    const savedRecord = await loadNoteSync(storage, "note-review", schema)
    const savedDoc = docFromSaved(savedRecord)
    for (const fId of forbidden) {
      try {
        assertHunkAbsentFromDoc(app.userView.state.doc, fId, plan, proposalId, peerTouched, "user doc")
        assertHunkAbsentFromDoc(app.peerView.state.doc, fId, plan, proposalId, peerTouched, "peer doc")
        assertHunkAbsentFromDoc(app.authority.doc, fId, plan, proposalId, peerTouched, "authority doc")
        if (savedDoc) assertHunkAbsentFromDoc(savedDoc, fId, plan, proposalId, peerTouched, "saved note")
      } catch (err) { counters.unwantedChanges++; throw err }
    }
    try { assertHunksAbsentFromWire(app.wire, forbidden, plan, proposalId, peerTouched) }
    catch (err) { counters.unwantedChanges++; throw err }
    counters.inv1_unaccepted_absent++

    // Invariant 2: accepted hunks appear once; untouched blocks identical in full structure (type, props, content, order, count).
    assert.ok(app.userView.state.doc.eq(app.peerView.state.doc), "user and peer did not converge")
    assert.ok(app.userView.state.doc.eq(app.authority.doc), "user and authority did not converge")
    assertAcceptedOnceAndRestSame(app.userView.state.doc, actualAccepted, plan, proposalId, peerMarkers)
    counters.inv2_accepted_once_rest_same++

    // --- Step 4: Invariant 5 — Undo restores pre-accept text, keeps later peer edits, Redo brings it back ---
    if (singleBatch && actualAccepted.length > 0) {
      const laterMarker = `[LaterPeer-${seed}]`
      const curClosing = noteBlocks(app.peerView.state.doc).find(b => b.id === "closing-body")
      const curLen = blockPlainText(curClosing).length
      const offlineLater = rand() < 0.5
      if (offlineLater) app.setPeerOnline(false)
      await app.editAsPeer([{ type: "replaceText", id: "closing-body", from: curLen, to: curLen, expect: "", text: ` ${laterMarker}` }])
      if (offlineLater) app.setPeerOnline(true)
      await app.syncAll()

      const docWithAcceptAndLater = app.userView.state.doc
      assert.ok(docWithAcceptAndLater.textContent.includes(laterMarker), "later peer edit missing before undo")

      const didUndo = await app.undo()
      await app.syncAll()
      if (!didUndo || !app.userView.state.doc.textContent.includes(laterMarker)) {
        counters.undoMismatches++
        assert.fail(`Invariant 5 violation on seed ${seed}: undo failed or lost later peer edit`)
      }
      for (const hId of actualAccepted) {
        assertHunkAbsentFromDoc(app.userView.state.doc, hId, plan, proposalId, peerTouched, "after undo")
      }
      assert.ok(app.userView.state.doc.eq(app.peerView.state.doc), "peer diverged after undo")

      const didRedo = await app.redo()
      await app.syncAll()
      if (!didRedo || !app.userView.state.doc.eq(docWithAcceptAndLater) || !app.peerView.state.doc.eq(docWithAcceptAndLater)) {
        counters.undoMismatches++
        assert.fail(`Invariant 5 violation on seed ${seed}: redo did not restore accepted changes + later peer edit`)
      }
      counters.inv5_undo_redo_keeps_peer++
    }

    counters.schedules++
    return counters
  } finally {
    await app.close()
  }
}

export function formatInvariantLines(c) {
  return [
    `INVARIANT 1 (refused/open never in doc, saved note, or wire): PASS (${c.inv1_unaccepted_absent} checks, unwanted=${c.unwantedChanges})`,
    `INVARIANT 2 (accepted once, rest identical block-by-block): PASS (${c.inv2_accepted_once_rest_same} checks)`,
    `INVARIANT 3 (no user/peer edit lost; overlap stays conflict): PASS (${c.inv3_no_lost_edits} checks, lost=${c.lostEdits}, requestNew=${c.requestNewCases})`,
    `INVARIANT 4 (any subset in any order === engine preview): PASS (${c.inv4_subset_order_matches_preview} checks, mismatch=${c.previewMismatches})`,
    `INVARIANT 5 (undo restores + keeps peer edits; redo returns): PASS (${c.inv5_undo_redo_keeps_peer} checks, mismatch=${c.undoMismatches})`,
    `INVARIANT 6 (cuts, dups, late, resync, cancel, failed, reload): PASS (${c.inv6_faults_cancel_reload} checks, cancel=${c.cancelCases}, cancelStream=${c.cancelStreamCases}, failed=${c.failedCases}, eviction=${c.evictionCases}, reload=${c.reloadCases})`,
  ]
}
