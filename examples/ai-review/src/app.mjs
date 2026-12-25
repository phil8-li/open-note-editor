/**
 * Streaming AI note review joining @phil8-li/open-resumable-chat-stream
 * and @phil8-li/open-note-editor (./engine, ./sync).
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { history, redo, undo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import {
  acceptNoteProposal, appendNoteProposalText, applyNoteOperations, checkNoteProposal,
  createNoteOperationLedger, createNoteProposal, extendNoteProposal, finishNoteProposal,
  noteBlocks, openNote, previewNoteProposal, rejectNoteProposal,
} from "@phil8-li/open-note-editor/engine"
import { createNoteAuthority, createNoteSync, loadNoteSync, noteSyncPlugin } from "@phil8-li/open-note-editor/sync"
import { longRunning, readResumableFrames } from "@phil8-li/open-resumable-chat-stream"
import { parseEvent } from "@phil8-li/open-resumable-chat-stream/events"
import { blockPlainText, describeHunk } from "./diff.mjs"

export const DEFAULT_BLOCKS = [
  { id: "title", type: "heading", props: { level: 1 }, content: "Q3 Launch Checklist" },
  { id: "summary", type: "paragraph", content: "The release ships on Friday after the staging check finishes." },
  { id: "actions-heading", type: "heading", props: { level: 2 }, content: "Action items" },
  { id: "table-heading", type: "heading", props: { level: 2 }, content: "Milestones" },
  {
    id: "schedule-table", type: "table",
    content: {
      type: "tableContent",
      rows: [
        { cells: ["Milestone", "Owner", "Status"] },
        { cells: ["Staging freeze", "Kai", "Pending"] },
        { cells: ["Rollout", "Lin", "Planned"] },
      ],
    },
  },
  { id: "deprecated-note", type: "paragraph", content: "Draft note: remove old feature flag before April." },
  { id: "closing-heading", type: "heading", props: { level: 2 }, content: "Sign-off" },
  { id: "closing-body", type: "paragraph", content: "All teams confirm readiness before opening traffic." },
  { id: "risks-heading", type: "heading", props: { level: 2 }, content: "Open risks" },
  { id: "risks-body", type: "paragraph", content: "Cache warmup takes four minutes under cold start." },
]

export const CONFLICT_REASONS = {
  "block-missing": "This block was removed after the assistant drafted the change.",
  "block-changed": "Another edit changed this block after the assistant read it.",
  "text-changed": "The words this change expects were edited by someone else.",
  "needs-hunk": "This change depends on an earlier change that is not accepted yet.",
}

export function seededRng(seed) {
  let s = (seed >>> 0) || 1
  s ^= s >>> 16; s = Math.imul(s, 0x85ebca6b) >>> 0
  s ^= s >>> 13; s = Math.imul(s, 0xc2b2ae35) >>> 0
  s ^= s >>> 16
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
  }
}

/** Build a deterministic 5-change edit plan and its NDJSON stream frames from a seed. */
export function buildEditPlan(seed = 1, { stream = "review-1", epoch = "run-1", cancelAt = -1, failAt = -1 } = {}) {
  const rand = seededRng(seed)
  const pick = arr => arr[Math.floor(rand() * arr.length)]
  const day = pick(["Tuesday", "Wednesday", "Thursday", "Monday"])
  const status = pick(["Verified", "Approved", "Ready", "Passed"])
  const streamedLine = pick([
    "Verify rollback steps and smoke check alerts.",
    "Confirm canary metrics and alert thresholds.",
    "Check backup restore timing before traffic shift.",
    "Archive release notes and notify support desk.",
  ])
  const items = [
    {
      hunkId: "h1", title: "Update release day", open: false,
      source: { id: "src-calendar", title: "Release calendar", blockId: "summary" },
      operation: { type: "replaceText", id: "summary", from: 21, to: 27, expect: "Friday", text: day },
    },
    {
      hunkId: "h2", title: "Insert readiness checklist", open: true,
      source: { id: "src-ops", title: "Ops readiness log", blockId: "actions-heading" },
      operation: {
        type: "insert", place: { after: "actions-heading" },
        blocks: [{ type: "bulletListItem", content: "Run staged migration rehearsal" }, { type: "bulletListItem", content: "" }],
      },
      chunks: streamedLine.match(/.{1,7}/g) ?? [streamedLine],
    },
    {
      hunkId: "h3", title: "Mark staging freeze status", open: false,
      source: { id: "src-ci", title: "Build status report", blockId: "schedule-table" },
      operation: {
        type: "replace", id: "schedule-table",
        blocks: [{
          id: "schedule-table", type: "table",
          content: {
            type: "tableContent",
            rows: [
              { cells: ["Milestone", "Owner", "Status"] },
              { cells: ["Staging freeze", "Kai", status] },
              { cells: ["Rollout", "Lin", "Planned"] },
            ],
          },
        }],
      },
    },
    {
      hunkId: "h4", title: "Remove outdated draft note", open: false,
      source: { id: "src-cleanup", title: "Cleanup audit", blockId: "deprecated-note" },
      operation: { type: "remove", ids: ["deprecated-note"] },
    },
    {
      hunkId: "h5", title: "Move open risks before sign-off", open: false,
      source: { id: "src-template", title: "Review template", blockId: "risks-heading" },
      operation: { type: "move", ids: ["risks-heading", "risks-body"], place: { before: "closing-heading" } },
    },
  ]

  const frames = []
  let seq = 0
  const push = (data, end) => frames.push({ stream, sequence: ++seq, epoch, ...(end ? { end } : {}), data })
  for (const it of items) {
    push({ type: "structured.delta", id: it.hunkId, delta: { kind: "hunk", title: it.title, source: it.source, open: it.open, operation: it.operation } })
    for (const text of it.chunks ?? []) push({ type: "text.delta", id: it.hunkId, text })
  }
  if (failAt >= 1 && failAt < frames.length) {
    frames.length = failAt
    seq = failAt
    push({ type: "task", id: stream, phase: "failed", label: "Assistant run failed" }, "failed")
  } else if (cancelAt >= 1 && cancelAt < frames.length) {
    frames.length = cancelAt
    seq = cancelAt
    push({ type: "task", id: stream, phase: "cancelled", label: "Assistant run cancelled" }, "cancelled")
  } else {
    push({ type: "task", id: stream, phase: "completed", label: "Edit plan ready" }, "completed")
  }
  return { seed, stream, epoch, day, status, streamedLine, items, frames }
}

/** In-memory store for both NoteSyncStorage and review metadata. */
export function createReviewStore(seedMap) {
  const map = new Map(seedMap ? Object.entries(seedMap) : [])
  return {
    get: async k => (map.has(k) ? map.get(k) : null),
    set: async (k, v) => { map.set(k, String(v)) },
    delete: async k => { map.delete(k) },
    dump: () => Object.fromEntries(map),
  }
}

/** File-backed atomic store (write temp + rename) for browser reloads. */
export function createFileReviewStore(filePath) {
  let data = {}
  try { data = JSON.parse(readFileSync(filePath, "utf8")) } catch { data = {} }
  const flush = () => { mkdirSync(dirname(filePath), { recursive: true }); writeFileSync(`${filePath}.tmp`, JSON.stringify(data, null, 2)); renameSync(`${filePath}.tmp`, filePath) }
  return {
    get: async k => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
    set: async (k, v) => { data[k] = String(v); flush() },
    delete: async k => { delete data[k]; flush() },
    clear: () => { data = {}; flush() },
    dump: () => ({ ...data }),
  }
}

/** Record every pushed and pulled NoteSyncBatch on the wire. */
export function createWireMonitor(authority) {
  const pushed = [], pulled = []
  return {
    pushed, pulled,
    transport: {
      async pull(since, signal) { const r = await authority.pull(since, signal); pulled.push(...r.batches); return r },
      async push(batch, signal) { pushed.push(batch); return authority.push(batch, signal) },
    },
  }
}

/** Wrap createNoteAuthority so accepted batches survive server restarts in the same store. */
async function createPersistentAuthority(storage, authKey, initialDoc) {
  const inner = createNoteAuthority({ doc: initialDoc })
  let batches = []
  const raw = await storage.get(authKey)
  if (raw) {
    const saved = JSON.parse(raw)
    batches = Array.isArray(saved.batches) ? saved.batches : []
    for (const b of batches) await inner.push(b)
  }
  return {
    get doc() { return inner.doc },
    get version() { return inner.version },
    pull: (since, signal) => inner.pull(since, signal),
    async push(batch, signal) {
      const before = inner.version
      const res = await inner.push(batch, signal)
      if (res.status === "accepted" && inner.version > before) {
        batches.push(batch)
        await storage.set(authKey, JSON.stringify({ batches }))
      }
      return res
    },
  }
}

function opBlockIds(op) {
  if (op.type === "remove") return op.ids
  if (op.type === "move") {
    const a = "before" in op.place ? op.place.before : "after" in op.place ? op.place.after : null
    return a ? [...op.ids, a] : op.ids
  }
  if (op.type === "insert") {
    const a = "before" in op.place ? op.place.before : "after" in op.place ? op.place.after : null
    return a ? [a] : []
  }
  return [op.id]
}

function pickBlockContext(byId, op) {
  const out = {}
  for (const id of opBlockIds(op)) { const b = byId.get(id); if (b) out[id] = b }
  return out
}

function hunkEffectPresent(ownerId, hunk, liveBlocks, liveById, baseById) {
  const op = hunk.operation
  if (op.type === "insert") return liveById.has(`${ownerId}/${hunk.id}/0`)
  if (op.type === "replaceText") {
    const base = baseById.get(op.id), live = liveById.get(op.id)
    if (!base || !live) return false
    const before = blockPlainText(base), now = blockPlainText(live)
    const from = Math.max(0, Math.min(before.length, op.from)), to = Math.max(from, Math.min(before.length, op.to))
    return now !== before && now === before.slice(0, from) + op.text + before.slice(to)
  }
  if (op.type === "replace") {
    const base = baseById.get(op.id), live = liveById.get(op.id)
    return Boolean(live && blockPlainText(live) === blockPlainText(op.blocks[0]) && blockPlainText(live) !== blockPlainText(base))
  }
  if (op.type === "remove") return op.ids.every(id => !liveById.has(id) && baseById.has(id))
  if (op.type === "move") {
    const ids = liveBlocks.map(b => b.id), first = ids.indexOf(op.ids[0])
    if (first < 0) return false
    if ("before" in op.place) return ids.indexOf(op.place.before) === first + op.ids.length
    if ("after" in op.place) return ids.indexOf(op.place.after) === first - 1
  }
  return false
}

/** Headless collaborative AI review session joining both libraries. */
export async function createReviewApp({
  seed = 1, initialBlocks = DEFAULT_BLOCKS, storage = createReviewStore(), key = "note-review",
  authority, stream = "review-1", epoch = "run-1", proposalId = `prop-${seed}`,
} = {}) {
  const opened = openNote(initialBlocks)
  const schema = opened.doc.type.schema
  const auth = authority ?? await createPersistentAuthority(storage, `${key}/authority`, opened.doc)
  const wire = createWireMonitor(auth)
  const reviewKey = `${key}/review`, baseKey = `${key}/base`
  const makeView = (doc, plugins) => ({ state: EditorState.create({ schema, doc, plugins }), dispatch(tr) { this.state = this.state.apply(tr) } })

  let userView = null, userSync = null, userOnline = true, peerOnline = true, activeAbort = null
  let baseDoc = opened.doc, revision = 0, hunkMeta = {}, revisions = {}, streamEnded = null
  let proposal = createNoteProposal({ id: proposalId, author: { kind: "agent", id: "assistant", name: "Review assistant" } })
  let streamCursor = { stream, afterSequence: 0 }
  let lastSummary = "Ready to review assistant changes.", lastConflictCount = 0
  let appliedOpIds = new Set(), undoneSlots = new Set(), streamErrors = [], streamIdMap = {}, failedStreamIds = new Set()
  let undoStack = [], redoStack = [], historyClearedByReload = false, syncedVersionAtSave = 0
  let cachedLive = { doc: null, blocks: null, byId: null }
  let cachedBase = { doc: null, byId: null }

  const peerView = makeView(auth.doc, [history(), noteSyncPlugin({ clientId: "peer-1", version: auth.version })])
  const peerSync = createNoteSync({ view: peerView, transport: wire.transport })

  const getBlockMap = doc => {
    if (doc === cachedLive.doc) return cachedLive
    const blocks = noteBlocks(doc)
    const entry = { doc, blocks, byId: new Map(blocks.map(b => [b.id, b])) }
    if (userView && doc === userView.state.doc) cachedLive = entry
    return entry
  }
  const getBaseById = () => {
    if (cachedBase.doc !== baseDoc) cachedBase = { doc: baseDoc, byId: new Map(noteBlocks(baseDoc).map(b => [b.id, b])) }
    return cachedBase.byId
  }

  const saveReview = () => {
    syncedVersionAtSave = userSync ? userSync.status().version : syncedVersionAtSave
    return storage.set(reviewKey, JSON.stringify({
      proposal, revisions, hunkMeta, streamCursor, streamEnded, revision, lastSummary,
      ledgerIds: [...appliedOpIds], undoneSlots: [...undoneSlots], streamErrors,
      streamIdMap, failedStreamIds: [...failedStreamIds], syncedVersionAtSave,
    }))
  }

  const ensureBaseSaved = async () => {
    if (await storage.get(baseKey) === null) await storage.set(baseKey, JSON.stringify(noteBlocks(baseDoc)))
  }

  function activeSlots() {
    const ids = proposal.hunks.map(h => h.id)
    for (const k of Object.keys(revisions)) if (!ids.includes(k)) ids.push(k)
    return ids
  }

  function slotEntry(slotId) {
    const rev = revisions[slotId]
    if (rev) return { slotId, owner: rev.proposal, hunk: rev.proposal.hunks[0], isRevision: true, rev, meta: rev.meta }
    const hunk = proposal.hunks.find(h => h.id === slotId)
    if (!hunk) return null
    return { slotId, owner: proposal, hunk, isRevision: false, rev: null, meta: hunkMeta[slotId] ?? { title: slotId, source: { id: "src", title: "Assistant" } } }
  }

  function checkConflicts() {
    const out = checkNoteProposal(userView.state.doc, proposal)
    for (const [slotId, rev] of Object.entries(revisions)) {
      for (const c of checkNoteProposal(userView.state.doc, rev.proposal)) out.push({ ...c, hunkId: slotId })
    }
    return out
  }

  function syncConflictAnnouncement() {
    if (proposal.status === "streaming") return
    const list = checkConflicts()
    if (list.length !== lastConflictCount) {
      lastConflictCount = list.length
      if (list.length === 1) lastSummary = `1 conflict detected on ${list[0].hunkId.toUpperCase()}. Review or request a new change.`
      else if (list.length > 1) lastSummary = `${list.length} conflicts detected. Review conflicted changes or request new ones.`
    }
  }

  async function mountUser() {
    const saved = await loadNoteSync(storage, key, schema)
    const rawBase = await storage.get(baseKey)
    const raw = await storage.get(reviewKey)
    if (rawBase) { baseDoc = openNote(JSON.parse(rawBase)).doc; cachedBase = { doc: null, byId: null } }
    if (raw) {
      const rec = JSON.parse(raw)
      proposal = rec.proposal; revisions = rec.revisions ?? {}; hunkMeta = rec.hunkMeta ?? {}
      streamCursor = rec.streamCursor ?? { stream, afterSequence: 0 }; streamEnded = rec.streamEnded ?? null
      revision = rec.revision ?? 0; lastSummary = rec.lastSummary ?? lastSummary
      appliedOpIds = new Set(rec.ledgerIds ?? []); undoneSlots = new Set(rec.undoneSlots ?? [])
      streamErrors = rec.streamErrors ?? []; streamIdMap = rec.streamIdMap ?? {}; failedStreamIds = new Set(rec.failedStreamIds ?? [])
      syncedVersionAtSave = rec.syncedVersionAtSave ?? 0
      historyClearedByReload = Boolean(appliedOpIds.size || saved?.pending?.length || (saved?.version ?? 0) > 0)
    } else {
      historyClearedByReload = false
    }
    undoStack = []; redoStack = []

    const start = saved ?? { clientId: `user-${seed}`, version: auth.version, doc: auth.doc, pending: [] }
    let loadedDoc = start.doc
    for (const step of start.pending) {
      const res = step.apply(loadedDoc)
      if (!res.failed) loadedDoc = res.doc
    }

    // Reconcile a crash between NoteSyncStorage commit (<key>/head) and review metadata save (<key>/review).
    let reconciled = false
    const hasLocalProgress = Boolean(saved && (saved.pending.length > 0 || saved.version > syncedVersionAtSave))
    if (hasLocalProgress && proposal.hunks.length) {
      const liveBlocks = noteBlocks(loadedDoc), liveById = new Map(liveBlocks.map(b => [b.id, b]))
      const baseById = getBaseById()
      const nextHunks = proposal.hunks.map(h => {
        if (h.status !== "pending" || h.open || revisions[h.id]) return h
        if (!hunkEffectPresent(proposal.id, h, liveBlocks, liveById, baseById)) return h
        appliedOpIds.add(`${proposal.id}/${h.id}`)
        reconciled = true
        return { ...h, status: "accepted" }
      })
      if (reconciled) proposal = { ...proposal, hunks: nextHunks }
      for (const [slotId, rev] of Object.entries(revisions)) {
        const rh = rev.proposal.hunks[0]
        if (rh && rh.status === "pending" && !rh.open) {
          const revBase = new Map(Object.entries(rev.baseContext ?? {}))
          if (hunkEffectPresent(rev.proposal.id, rh, liveBlocks, liveById, revBase)) {
            appliedOpIds.add(`${rev.proposal.id}/${rh.id}`)
            revisions[slotId] = { ...rev, proposal: { ...rev.proposal, hunks: [{ ...rh, status: "accepted" }] } }
            reconciled = true
          }
        }
      }
    }

    userView = makeView(start.doc, [history(), createNoteOperationLedger({ applied: [...appliedOpIds] }), noteSyncPlugin(start)])
    if (start.pending.length) {
      const tr = userView.state.tr
      for (const step of start.pending) tr.step(step)
      userView.dispatch(tr)
    }
    cachedLive = { doc: null, blocks: null, byId: null }
    userSync = createNoteSync({ view: userView, transport: wire.transport, storage, key })
    userSync.setOnline(userOnline)
    lastConflictCount = checkConflicts().length
    await ensureBaseSaved()
    if (!raw || reconciled) await saveReview()
  }
  await mountUser()

  function applyEvent(frame) {
    if (streamEnded) return false
    const ev = frame.data
    if (ev.type === "structured.delta" && ev.delta?.kind === "hunk") {
      const { title, source, open, operation } = ev.delta
      // Fingerprint against immutable baseDoc so concurrent peer edits during streaming become conflicts.
      proposal = extendNoteProposal(proposal, baseDoc, [operation], { open: Boolean(open) })
      const created = proposal.hunks[proposal.hunks.length - 1].id
      streamIdMap[ev.id] = created
      hunkMeta[created] = { title, source }
    } else if (ev.type === "text.delta") {
      if (!failedStreamIds.has(ev.id)) {
        const targetId = streamIdMap[ev.id] ?? ev.id
        proposal = appendNoteProposalText(proposal, targetId, ev.text)
      }
    }
    if (frame.end) {
      streamEnded = frame.end
      if (frame.end === "cancelled") {
        proposal = finishNoteProposal(proposal, "cancelled")
        lastSummary = "Assistant stream cancelled. Document unchanged."
      } else if (frame.end === "failed") {
        proposal = finishNoteProposal(proposal, "cancelled")
        lastSummary = "Assistant stream failed before completing. Document unchanged. Start a new review to retry."
      } else {
        proposal = finishNoteProposal(proposal, "ready")
        const conflicts = checkConflicts().length
        lastConflictCount = conflicts
        const errNote = streamErrors.length ? `, ${streamErrors.length} skipped` : ""
        lastSummary = `Proposal ready: ${activeSlots().length} changes${conflicts ? `, ${conflicts} conflict${conflicts === 1 ? "" : "s"}` : ""}${errNote}.`
      }
    }
    return true
  }

  async function streamFrames(connect, { stopAfter = Infinity, retryOptions, onResyncSnapshot, onFrame, signal } = {}) {
    if (streamEnded) return { framesApplied: 0, ended: streamEnded }
    activeAbort = new AbortController()
    const merged = signal ? AbortSignal.any([signal, activeAbort.signal]) : activeAbort.signal
    let applied = 0
    const reader = readResumableFrames(connect, {
      ...longRunning({ firstDelayMs: 0, baseDelayMs: 1, maxDelayMs: 10, giveUpAfterMs: 30_000, ...retryOptions }),
      cursor: streamCursor, parse: parseEvent, signal: merged,
      async onResync(err) {
        if (!onResyncSnapshot) throw err
        const snap = await onResyncSnapshot(err)
        proposal = createNoteProposal({ id: proposal.id, author: proposal.author })
        hunkMeta = {}; streamEnded = null; streamErrors = []; streamIdMap = {}; failedStreamIds = new Set()
        for (const f of snap.frames) applyEvent(f)
        streamCursor = snap.cursor; await saveReview(); return snap.cursor
      },
    })
    try {
      for await (const d of reader) {
        try {
          applyEvent(d.frame)
        } catch (err) {
          if (err?.name === "NoteOperationError" || err?.name === "NoteProposalError") {
            const ev = d.frame.data
            const evId = ev?.id ?? `frame-${d.frame.sequence}`
            const mapped = streamIdMap[evId] ?? evId
            if (proposal.hunks.some(h => h.id === mapped && h.status === "pending")) {
              proposal = rejectNoteProposal(proposal, [mapped])
            }
            if (!failedStreamIds.has(evId)) {
              failedStreamIds.add(evId)
              streamErrors.push({
                sequence: d.frame.sequence, id: evId,
                title: ev?.delta?.title ?? hunkMeta[mapped]?.title ?? evId,
                code: err.code ?? "invalid-proposal", message: err.message,
              })
            }
            lastSummary = `Skipped unusable change (${err.code ?? "error"}): ${err.message}`
            if (d.frame.end) {
              streamEnded = d.frame.end
              proposal = finishNoteProposal(proposal, d.frame.end === "completed" ? "ready" : "cancelled")
            }
          } else {
            throw err
          }
        }
        streamCursor = d.cursor; await saveReview(); d.ack()
        applied++
        onFrame?.(d.frame, applied)
        if (applied >= stopAfter) break
      }
    } catch (err) {
      if (merged.aborted) return { framesApplied: applied, ended: streamEnded, aborted: true }
      throw err
    } finally { activeAbort = null }
    return { framesApplied: applied, ended: streamEnded }
  }

  async function cancelStream() {
    activeAbort?.abort()
    if (proposal.status === "streaming") {
      proposal = finishNoteProposal(proposal, "cancelled"); streamEnded = "cancelled"
      lastSummary = "Assistant stream cancelled. Document unchanged."; await saveReview()
    }
    return proposal
  }

  async function accept(hunkIds) {
    const requested = hunkIds ?? activeSlots()
    const mainIds = [], revIds = []
    for (const id of requested) {
      if (revisions[id]) revIds.push(id)
      else if (proposal.hunks.some(h => h.id === id)) mainIds.push(id)
    }

    const acceptedAll = [], conflictsAll = [], pushedUndo = []
    let lastTr = null

    if (mainIds.length || (hunkIds === undefined && !revIds.length)) {
      const res = acceptNoteProposal(userView.state, proposal, hunkIds === undefined && !revIds.length ? undefined : mainIds)
      proposal = res.proposal
      if (res.transaction) {
        userView.dispatch(res.transaction); lastTr = res.transaction
        for (const id of res.accepted) { appliedOpIds.add(`${proposal.id}/${id}`); undoneSlots.delete(id) }
        const label = res.accepted.length === 1 ? `accepted change ${res.accepted[0].toUpperCase()}` : `${res.accepted.length} accepted changes`
        pushedUndo.push({ kind: "accept", slotIds: res.accepted, label })
      }
      acceptedAll.push(...res.accepted); conflictsAll.push(...res.conflicts)
    }
    for (const slotId of revIds) {
      const rev = revisions[slotId]
      if (!rev || rev.proposal.hunks[0]?.status !== "pending") continue
      const res = acceptNoteProposal(userView.state, rev.proposal)
      revisions[slotId] = { ...rev, proposal: res.proposal }
      if (res.transaction) {
        userView.dispatch(res.transaction); lastTr = res.transaction
        for (const id of res.accepted) { appliedOpIds.add(`${rev.proposal.id}/${id}`); undoneSlots.delete(slotId) }
        pushedUndo.push({ kind: "accept", slotIds: [slotId], label: `accepted change ${slotId.toUpperCase()}` })
        acceptedAll.push(slotId)
      }
      for (const c of res.conflicts) conflictsAll.push({ ...c, hunkId: slotId })
    }

    if (acceptedAll.length) {
      for (const entry of pushedUndo) undoStack.push(entry)
      redoStack = []; historyClearedByReload = false
      lastSummary = `Accepted ${acceptedAll.length} change${acceptedAll.length === 1 ? "" : "s"}${conflictsAll.length ? `; ${conflictsAll.length} conflict kept open` : ""}.`
      // Commit note FIRST so a crash between saves never marks a change accepted without saving the note.
      await userSync.flush()
    } else if (conflictsAll.length) {
      lastSummary = `${conflictsAll.length} change${conflictsAll.length === 1 ? "" : "s"} conflicted and stayed open.`
    }
    lastConflictCount = checkConflicts().length
    await saveReview()
    return { transaction: lastTr, proposal, accepted: acceptedAll, conflicts: conflictsAll }
  }

  async function reject(hunkIds) {
    const requested = hunkIds ?? activeSlots()
    const mainIds = requested.filter(id => !revisions[id] && proposal.hunks.some(h => h.id === id))
    if (mainIds.length) proposal = rejectNoteProposal(proposal, mainIds)
    for (const id of requested) {
      if (revisions[id]) revisions[id] = { ...revisions[id], proposal: rejectNoteProposal(revisions[id].proposal) }
    }
    lastSummary = `Refused ${hunkIds ? hunkIds.length : "remaining"} change${(hunkIds?.length ?? 2) === 1 ? "" : "s"}.`
    lastConflictCount = checkConflicts().length
    await saveReview(); return proposal
  }

  async function stepHistory(direction) {
    const fn = direction === "undo" ? undo : redo
    if (!fn(userView.state)) {
      lastSummary = direction === "undo"
        ? (historyClearedByReload ? "Nothing to undo (undo history does not survive a reload)." : "Nothing to undo.")
        : "Nothing to redo."
      return false
    }
    const ok = fn(userView.state, tr => userView.dispatch(tr))
    if (!ok) return false
    if (direction === "undo") {
      const entry = undoStack.pop()
      if (entry) {
        redoStack.push(entry)
        if (entry.kind === "accept") for (const id of entry.slotIds) undoneSlots.add(id)
        lastSummary = `Undid ${entry.label}.`
      } else lastSummary = "Undid last edit."
    } else {
      const entry = redoStack.pop()
      if (entry) {
        undoStack.push(entry)
        if (entry.kind === "accept") for (const id of entry.slotIds) undoneSlots.delete(id)
        lastSummary = `Redid ${entry.label}.`
      } else lastSummary = "Redid last edit."
    }
    await userSync.flush()
    await saveReview()
    return true
  }

  async function requestNew(slotId) {
    const entry = slotEntry(slotId)
    if (!entry) return null
    const { hunk: oldHunk, meta } = entry
    const { byId: liveById } = getBlockMap(userView.state.doc)
    const op = oldHunk.operation
    let freshOp = op
    if (op.type === "replaceText") {
      const live = liveById.get(op.id), text = blockPlainText(live)
      freshOp = live
        ? { type: "replaceText", id: op.id, from: text.length, to: text.length, expect: "", text: ` (revised: ${op.text})` }
        : { type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: `Follow-up: ${op.text}` }] }
    } else if (op.type === "replace" && op.id === "schedule-table" && liveById.has("schedule-table")) {
      const liveTbl = structuredClone(liveById.get("schedule-table"))
      if (liveTbl.content?.rows?.[1]?.cells) liveTbl.content.rows[1].cells[2] = op.blocks[0]?.content?.rows?.[1]?.cells?.[2] ?? "Verified"
      freshOp = { type: "replace", id: "schedule-table", blocks: [liveTbl] }
    } else if (op.type === "remove" && !liveById.has(op.ids[0])) {
      freshOp = { type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "Cleanup confirmed: draft note already removed." }] }
    }
    // Build & validate the fresh 1-hunk proposal FIRST before mutating any state.
    const nextRev = revision + 1
    let fresh = createNoteProposal({ id: `${proposalId}-r${nextRev}`, author: proposal.author })
    fresh = extendNoteProposal(fresh, userView.state.doc, [freshOp])
    fresh = finishNoteProposal(fresh, "ready")

    // Supersede only this slot; keep main proposal, baseDoc, streamEnded, and all other conflicts intact.
    if (!entry.isRevision && oldHunk.status === "pending") proposal = rejectNoteProposal(proposal, [slotId])
    revision = nextRev
    undoneSlots.delete(slotId)
    revisions[slotId] = {
      proposal: fresh,
      baseContext: pickBlockContext(liveById, freshOp),
      meta: { title: meta.title.endsWith(" (re-grounded)") ? meta.title : `${meta.title} (re-grounded)`, source: meta.source },
    }
    lastConflictCount = checkConflicts().length
    lastSummary = `Created fresh proposal for "${meta.title}" from the current note.`
    await saveReview(); return fresh
  }

  async function applyActorEdit(view, sync, online, author, operations) {
    const res = applyNoteOperations(view.state, operations, { author })
    if (res.status === "applied") {
      view.dispatch(res.transaction)
      if (view === userView) {
        undoStack.push({ kind: "user-edit", label: "your edit" })
        redoStack = []; historyClearedByReload = false
      }
      if (online) await sync.flush()
      syncConflictAnnouncement()
    }
    return res
  }

  async function syncAll() {
    if (userOnline) await userSync.flush()
    if (peerOnline) await peerSync.flush()
    if (userOnline) await userSync.flush()
    syncConflictAnnouncement()
  }

  async function reload() {
    activeAbort?.abort()
    await userSync.close()
    userView = null; userSync = null
    await mountUser()
    return snapshotView()
  }

  function preview(hunkIds) {
    if (!Object.keys(revisions).length) return previewNoteProposal(userView.state, proposal, hunkIds)
    const targetSet = hunkIds ? new Set(hunkIds) : null
    const mainIds = proposal.hunks.filter(h => !revisions[h.id] && (!targetSet || targetSet.has(h.id))).map(h => h.id)
    let cur = previewNoteProposal(userView.state, proposal, mainIds)
    const conflicts = [...cur.conflicts]
    let working = EditorState.create({ schema, doc: cur.doc })
    for (const [slotId, rev] of Object.entries(revisions)) {
      if (targetSet && !targetSet.has(slotId)) continue
      if (rev.proposal.hunks[0]?.status !== "pending") continue
      const p = previewNoteProposal(working, rev.proposal)
      working = EditorState.create({ schema, doc: p.doc })
      for (const c of p.conflicts) conflicts.push({ ...c, hunkId: slotId })
    }
    return { doc: working.doc, conflicts }
  }

  function ownerProposalIdOf(slotId) {
    return revisions[slotId]?.proposal.id ?? (proposal.hunks.some(h => h.id === slotId) ? proposal.id : null)
  }

  function snapshotView() {
    const conflictMap = new Map(checkConflicts().map(c => [c.hunkId, c]))
    const prev = preview()
    const { blocks: liveBlocks, byId: liveById } = getBlockMap(userView.state.doc)
    const baseById = getBaseById()
    const hunks = activeSlots().map(slotId => {
      const { owner, hunk: h, isRevision, rev, meta } = slotEntry(slotId)
      const c = conflictMap.get(slotId) ?? null
      const lookup = { liveById, baseById: isRevision ? new Map(Object.entries(rev.baseContext ?? {})) : baseById }
      const effectiveStatus = undoneSlots.has(slotId) && h.status === "accepted" ? "undone" : h.status
      return {
        id: slotId, proposalId: owner.id, title: meta.title, source: meta.source,
        status: effectiveStatus, open: h.open, needs: h.needs,
        ...describeHunk(h, userView.state.doc, baseDoc, lookup),
        conflict: c ? { ...c, explanation: CONFLICT_REASONS[c.reason] ?? c.reason } : null,
      }
    })
    const prevBlocks = prev.doc === userView.state.doc ? liveBlocks : noteBlocks(prev.doc)
    const reviewPhase = streamEnded === "failed" ? "failed" : proposal.status
    return {
      proposalId: proposal.id, proposalStatus: proposal.status, reviewPhase, revision,
      streamCursor, streamEnded, streamErrors,
      blocks: liveBlocks, previewBlocks: prevBlocks,
      hunks, sync: userSync.status(), peerSync: peerSync.status(), userOnline, peerOnline,
      syncConflicts: userSync.conflicts(),
      canUndo: undo(userView.state), canRedo: redo(userView.state), historyClearedByReload,
      srSummary: lastSummary,
    }
  }

  return {
    get authority() { return auth }, get wire() { return wire }, get storage() { return storage },
    get userView() { return userView }, get userSync() { return userSync },
    get peerView() { return peerView }, get peerSync() { return peerSync },
    get proposal() { return proposal }, get revisions() { return revisions }, get revision() { return revision },
    get baseDoc() { return baseDoc }, get streamCursor() { return streamCursor }, get streamEnded() { return streamEnded },
    get streamErrors() { return streamErrors },
    streamFrames, cancelStream, accept, acceptAll: () => accept(undefined), reject, requestNew,
    syncAll, reload, snapshotView, preview, checkConflicts, ownerProposalIdOf,
    undo: () => stepHistory("undo"),
    redo: () => stepHistory("redo"),
    editAsUser: ops => applyActorEdit(userView, userSync, userOnline, { kind: "person", id: "reviewer", name: "You" }, ops),
    editAsPeer: ops => applyActorEdit(peerView, peerSync, peerOnline, { kind: "person", id: "peer-1", name: "Teammate" }, ops),
    setUserOnline: v => { userOnline = v; userSync.setOnline(v) },
    setPeerOnline: v => { peerOnline = v; peerSync.setOnline(v) },
    async close() { activeAbort?.abort(); await Promise.all([userSync.close(), peerSync.close()]) },
  }
}
