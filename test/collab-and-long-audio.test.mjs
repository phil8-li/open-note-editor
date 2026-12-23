import assert from "node:assert/strict"
import test from "node:test"
import { createElement, act } from "react"
import { createRoot } from "react-dom/client"
import { BlockNoteEditor } from "@blocknote/core"
import { history, undo } from "@tiptap/pm/history"
import { Plugin, EditorState, TextSelection } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import { createExternalVoiceProvider } from "../dist/external-voice-provider.js"
import { createFastJustifyPlugin, FAST_JUSTIFY_PLUGIN_KEY } from "../dist/fast-justify.js"
import { detectFormatOpportunities, formatOpportunityExcerpt, hasStructuralBlockChange, updateFormatOpportunities } from "../dist/format-detector.js"
import {
  VOICE_HISTORY_META_KEY,
  VoiceAnchorStaleError,
  captureVoiceInsertionAnchor,
  createNoteFormatTransaction,
  createVoiceInsertAtAnchorTransaction,
  dispatchWithCollabIsolation,
  findAppliedBlockIds,
  mapVoiceInsertionAnchor,
  resolveVoiceInsertionAnchor,
} from "../dist/transactions.js"
import { useVoiceNote } from "../dist/use-voice-note.js"
import { formatVoiceTranscriptHeuristic } from "../dist/voice-format.js"
import { createCollabAuthority, runThreePeerScenario } from "../examples/collab-three-peers.mjs"

globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.window ??= globalThis
globalThis.HTMLIFrameElement ??= class {}

async function renderVoiceHook(initialProps) {
  const container = {
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    addEventListener() {},
    removeEventListener() {},
    ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} },
  }
  let controller
  function Probe(props) { controller = useVoiceNote(props); return null }
  const root = createRoot(container)
  await act(async () => root.render(createElement(Probe, initialProps)))
  return {
    get current() { return controller },
    run: async cb => { let v; await act(async () => { v = await cb(controller) }); return v },
    wait: ms => act(() => new Promise(r => setTimeout(r, ms))),
    rerender: props => act(async () => root.render(createElement(Probe, props))),
    unmount: () => act(async () => root.unmount()),
  }
}

test("COLLAB-1: 3-peer collaboration example passes end-to-end (concurrent edits, offline reconnect, single undo, stale anchor)", () => {
  const result = runThreePeerScenario()
  assert.ok(result.convergedVersion >= 5)
  assert.deepEqual(result.finalBlockIds, ["peer-b-1", "peer-b-2", "b1", "b2", "opaque-code", "b3"])
})

test("COLLAB-2: stale deleted anchor preserves voice draft in useVoiceNote and commits cleanly after explicit reanchor()", async () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const para = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.paragraph.create(null, schema.text(text)))
  const doc = schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [
    para("p1", "Surviving first paragraph."),
    para("p2", "Block peer B will delete."),
    para("p3", "Surviving third paragraph."),
  ]))
  const hub = createCollabAuthority(schema, doc)
  const peerA = hub.addPeer("peer-a")
  const peerB = hub.addPeer("peer-b")

  let p2Pos = -1
  peerA.state.doc.descendants((node, pos) => {
    if (p2Pos < 0 && node.type.name === "blockContainer" && node.attrs.id === "p2") { p2Pos = pos + 2; return false }
  })
  peerA.dispatch(peerA.state.tr.setSelection(TextSelection.create(peerA.state.doc, p2Pos)))

  let activeDriver = null
  const provider = createExternalVoiceProvider({
    id: "ext-collab",
    label: "External Long Audio",
    connect: driver => {
      activeDriver = driver
      driver.emitStarted()
      return { stop() {} }
    },
    formatTranscript: async req => formatVoiceTranscriptHeuristic(req),
  })

  let seq = 0
  const hook = await renderVoiceHook({
    noteId: "collab-note",
    provider,
    onBeforeCaptureStart: () => {
      peerA.voiceAnchor = captureVoiceInsertionAnchor(peerA.state)
    },
    onReanchor: () => {
      // User explicitly picks p3 as the new insertion anchor.
      let p3Pos = -1
      peerA.state.doc.descendants((node, pos) => {
        if (p3Pos < 0 && node.type.name === "blockContainer" && node.attrs.id === "p3") { p3Pos = pos + 2; return false }
      })
      peerA.dispatch(peerA.state.tr.setSelection(TextSelection.create(peerA.state.doc, p3Pos)))
      peerA.voiceAnchor = captureVoiceInsertionAnchor(peerA.state)
    },
    onInsertFormatted: blocks => {
      const res = createVoiceInsertAtAnchorTransaction(peerA.state, blocks, peerA.voiceAnchor, () => `v-${++seq}`)
      if (!res) return []
      assert.equal(res.transaction.getMeta(VOICE_HISTORY_META_KEY)?.kind, "insert")
      peerA.dispatch(res.transaction)
      peerA.voiceAnchor = null
      return res.insertedBlockIds
    },
    onInsertRaw: raw => {
      const res = createVoiceInsertAtAnchorTransaction(peerA.state, [{ id: "", type: "paragraph", text: raw }], peerA.voiceAnchor, () => `vr-${++seq}`)
      if (!res) return []
      peerA.dispatch(res.transaction)
      peerA.voiceAnchor = null
      return res.insertedBlockIds
    },
  })

  try {
    await hook.run(v => v.startRecording())
    await hook.wait(10)
    assert.equal(peerA.voiceAnchor.blockId, "p2")

    // Peer B deletes p2 while Peer A is still dictating!
    let p2From = -1, p2To = -1
    peerB.state.doc.firstChild.forEach((child, offset) => {
      if (child.attrs.id === "p2") { p2From = 1 + offset; p2To = p2From + child.nodeSize }
    })
    peerB.dispatch(peerB.state.tr.delete(p2From, p2To))
    hub.syncAll()
    assert.equal(peerA.voiceAnchor.valid, false)

    // Peer A finishes dictation -> enters review.
    await hook.run(() => {
      activeDriver.emitFinal({
        text: "Step 1 confirm draft. Step 2 re-anchor cleanly.",
        rawText: "Step 1 confirm draft. Step 2 re-anchor cleanly.",
        segments: [],
        language: "en",
        detectedLanguages: ["en"],
        durationMs: 3000,
        inferenceMs: 50,
        model: "ext-long",
      })
    })
    await hook.wait(10)
    assert.equal(hook.current.phase, "review")

    // Attempting to commit against deleted p2 MUST fail with anchor-stale and preserve the entire draft!
    const failedIds = await hook.run(v => v.commitFormatted())
    assert.equal(failedIds, null)
    assert.equal(hook.current.needsReanchor, true)
    assert.equal(hook.current.error?.code, "anchor-stale")
    assert.equal(hook.current.phase, "review")
    assert.equal(hook.current.rawOriginal, "Step 1 confirm draft. Step 2 re-anchor cleanly.")
    assert.ok(hook.current.formattedBlocks.length > 0)
    assert.equal(peerA.state.doc.firstChild.childCount, 2, "document must NOT be mutated on stale anchor")

    // Explicit reanchor() clears error and chooses p3; retry commit succeeds and syncs to Peer B!
    await hook.run(v => v.reanchor())
    assert.equal(hook.current.needsReanchor, false)
    assert.equal(peerA.voiceAnchor.blockId, "p3")

    const okIds = await hook.run(v => v.commitFormatted())
    assert.ok(okIds && okIds.length > 0)
    hub.syncAll()
    assert.ok(peerA.state.doc.eq(peerB.state.doc))

    const idsAfter = []
    peerA.state.doc.firstChild.forEach(c => idsAfter.push(c.attrs.id))
    assert.deepEqual(idsAfter.slice(0, 2), ["p1", "p3"])
    assert.deepEqual(idsAfter.slice(2), okIds)

    // One Undo removes only the voice blocks and preserves p1, p3!
    assert.equal(undo(peerA.state, tr => peerA.dispatch(tr)), true)
    hub.syncAll()
    const idsUndo = []
    peerB.state.doc.firstChild.forEach(c => idsUndo.push(c.attrs.id))
    assert.deepEqual(idsUndo, ["p1", "p3"])
  } finally {
    await hook.unmount()
  }
})

test("LONG-AUDIO-1: external long-audio provider integrates progress/confirmedRange/gaps/recoverable resume/unrecoverable degrade without mutating concurrent user edits", async () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const para = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.paragraph.create(null, schema.text(text)))
  let pmState = EditorState.create({
    schema,
    doc: schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [
      para("u1", "User initial note."),
    ])),
    plugins: [history()],
  })
  let anchor = captureVoiceInsertionAnchor(pmState)
  const applyDoc = tr => {
    anchor = mapVoiceInsertionAnchor(anchor, tr)
    pmState = pmState.apply(tr)
  }

  let driver = null
  let resumedCount = 0
  let cancelledCount = 0
  const provider = createExternalVoiceProvider({
    id: "open-local-voice-runtime",
    label: "Long Audio Runtime",
    model: "whisper-base-int8",
    supportsLongAudio: true,
    connect: d => {
      driver = d
      d.emitStarted()
      return {
        stop() {},
        resume() { resumedCount++ },
        cancel() { cancelledCount++ },
      }
    },
    formatTranscript: async req => formatVoiceTranscriptHeuristic(req),
  })
  assert.equal(provider.kind, "long-audio")
  assert.equal(provider.supportsLongAudio, true)

  const hook = await renderVoiceHook({
    noteId: "long-audio-note",
    provider,
    onInsertFormatted: blocks => {
      const res = createVoiceInsertAtAnchorTransaction(pmState, blocks, anchor, (() => { let i = 0; return () => `la-${++i}` })())
      if (!res) return []
      applyDoc(res.transaction)
      return res.insertedBlockIds
    },
    onInsertRaw: raw => {
      const res = createVoiceInsertAtAnchorTransaction(pmState, [{ id: "", type: "paragraph", text: raw }], anchor, () => "la-raw")
      if (!res) return []
      applyDoc(res.transaction)
      return res.insertedBlockIds
    },
  })

  try {
    await hook.run(v => v.startRecording())
    await hook.wait(10)
    assert.equal(hook.current.phase, "recording")

    // Multi-minute streaming progress updates (5 minutes = 4,800,000 samples at 16 kHz)
    const docBeforeStream = pmState.doc
    await hook.run(() => {
      driver.emitProgress({
        recordingId: "rec-long-1",
        state: "recording",
        inputRange: { startSample: 0, endSample: 4_800_000 },
        confirmedRange: { startSample: 0, endSample: 4_320_000 },
        pendingTail: { startSample: 4_320_000, endSample: 4_800_000 },
        gaps: [],
        error: null,
        segmentIndex: 9,
        elapsedMs: 300_000,
        retryFromSample: 4_320_000,
        partialText: "and then finalize the rollout",
        finalText: "First review the latency budget. Second verify multi-minute capture.",
      })
    })
    assert.ok(pmState.doc.eq(docBeforeStream), "Long-audio progress MUST NEVER mutate the editor doc")
    assert.equal(hook.current.longAudioProgress?.confirmedRange.endSample, 4_320_000)
    assert.match(hook.current.interimText, /First review the latency budget/)

    // Concurrent user edit while long audio is streaming!
    applyDoc(pmState.tr.insertText(" [Concurrent user edit]", 3 + "User initial note.".length))
    assert.ok(pmState.doc.textContent.includes("[Concurrent user edit]"))

    // Recoverable error pauses cleanly with retryFromSample & retryHint, keeping confirmed prefix intact.
    await hook.run(() => {
      driver.emitProgress({
        recordingId: "rec-long-1",
        state: "recoverable",
        inputRange: { startSample: 0, endSample: 5_280_000 },
        confirmedRange: { startSample: 0, endSample: 4_800_000 },
        pendingTail: { startSample: 4_800_000, endSample: 5_280_000 },
        gaps: [{ startSample: 4_800_000, endSample: 5_280_000, reason: "worker-timeout", recoverable: true, retryHint: "Replay from sample 4800000" }],
        error: { reason: "worker-timeout", recoverable: true, retryHint: "Replay from sample 4800000" },
        segmentIndex: 10,
        elapsedMs: 330_000,
        retryFromSample: 4_800_000,
        partialText: "",
        finalText: "First review the latency budget. Second verify multi-minute capture.",
      })
    })
    assert.equal(hook.current.error?.recoverable, true)
    assert.equal(hook.current.error?.retryFromSample, 4_800_000)

    // Resume continues the same session!
    await hook.run(v => v.resumeRecording())
    assert.equal(resumedCount, 1)
    assert.equal(hook.current.phase, "recording")

    // Complete with duplicate completed event -> must deliver onFinal ONCE!
    const completedProgress = {
      recordingId: "rec-long-1",
      state: "completed",
      inputRange: { startSample: 0, endSample: 9_600_000 },
      confirmedRange: { startSample: 0, endSample: 9_600_000 },
      pendingTail: { startSample: 9_600_000, endSample: 9_600_000 },
      gaps: [],
      error: null,
      segmentIndex: 20,
      elapsedMs: 600_000,
      retryFromSample: 9_600_000,
      partialText: "",
      finalText: "First review the latency budget. Second verify multi-minute capture. Third confirm single undo.",
    }
    await hook.run(() => {
      driver.emitProgress(completedProgress)
      driver.emitProgress(completedProgress) // duplicate ignored!
    })
    await hook.wait(10)
    assert.equal(hook.current.phase, "review")
    assert.equal(
      hook.current.rawOriginal,
      "First review the latency budget. Second verify multi-minute capture. Third confirm single undo.",
    )

    // Confirm once -> inserts after user block WITHOUT overwriting concurrent user edit!
    const ids = await hook.run(v => v.commitFormatted())
    assert.ok(ids && ids.length >= 1)
    assert.ok(pmState.doc.textContent.includes("User initial note. [Concurrent user edit]"))
    assert.match(pmState.doc.textContent, /confirm single undo/i)

    // One Undo removes ONLY the voice blocks while preserving the concurrent user edit!
    assert.equal(undo(pmState, tr => applyDoc(tr)), true)
    assert.ok(pmState.doc.textContent.includes("User initial note. [Concurrent user edit]"))
    assert.doesNotMatch(pmState.doc.textContent, /confirm single undo/i)

    // Unrecoverable error degrades cleanly to reviewable draft keeping confirmed prefix!
    await hook.run(v => v.startRecording())
    await hook.wait(10)
    await hook.run(() => {
      driver.emitProgress({
        recordingId: "rec-long-2",
        state: "failed",
        inputRange: { startSample: 0, endSample: 960_000 },
        confirmedRange: { startSample: 0, endSample: 480_000 },
        pendingTail: { startSample: 480_000, endSample: 960_000 },
        gaps: [{ startSample: 480_000, endSample: 960_000, reason: "decoder-crash", recoverable: false, retryHint: "Restart capture" }],
        error: { reason: "decoder-crash", recoverable: false, retryHint: "Restart capture" },
        segmentIndex: 1,
        elapsedMs: 60_000,
        retryFromSample: 480_000,
        partialText: "",
        finalText: "Confirmed first minute survives crash.",
      })
    })
    assert.equal(hook.current.phase, "review")
    assert.equal(hook.current.rawOriginal, "Confirmed first minute survives crash.")
    assert.equal(hook.current.error?.recoverable, false)

    // Cancel silences late events.
    await hook.run(v => v.discardDraft())
    await hook.run(v => v.startRecording())
    await hook.wait(10)
    await hook.run(v => v.discardDraft())
    assert.ok(cancelledCount >= 1)
    await hook.run(() => driver.emitProgress(completedProgress))
    assert.equal(hook.current.rawOriginal, "")
  } finally {
    await hook.unmount()
  }
})

test("LONG-AUDIO-2: external voice provider supports stop() -> recoverable finish -> resume() -> stop() -> completed exactly once", async () => {
  let stopCalls = 0
  let resumeCalls = 0
  let finishPhase = 0
  const sessionHandle = {
    state: () => ({
      recordingId: "rec-retry",
      state: "recording",
      inputRange: { startSample: 0, endSample: 320_000 },
      confirmedRange: { startSample: 0, endSample: 160_000 },
      pendingTail: { startSample: 160_000, endSample: 320_000 },
      gaps: [],
      error: null,
      segmentIndex: 1,
      elapsedMs: 20_000,
      retryFromSample: 160_000,
      partialText: "",
      finalText: "First half confirmed.",
    }),
    finish: () => {
      finishPhase++
      if (finishPhase === 1) {
        return {
          recordingId: "rec-retry",
          state: "recoverable",
          inputRange: { startSample: 0, endSample: 320_000 },
          confirmedRange: { startSample: 0, endSample: 160_000 },
          pendingTail: { startSample: 160_000, endSample: 320_000 },
          gaps: [{ startSample: 160_000, endSample: 320_000, reason: "missing-final", recoverable: true, retryHint: "Replay from 160000" }],
          error: { reason: "missing-final", recoverable: true, retryHint: "Replay from 160000" },
          segmentIndex: 1,
          elapsedMs: 20_000,
          retryFromSample: 160_000,
          partialText: "",
          finalText: "First half confirmed.",
        }
      }
      return {
        recordingId: "rec-retry",
        state: "completed",
        inputRange: { startSample: 0, endSample: 320_000 },
        confirmedRange: { startSample: 0, endSample: 320_000 },
        pendingTail: { startSample: 320_000, endSample: 320_000 },
        gaps: [],
        error: null,
        segmentIndex: 2,
        elapsedMs: 20_000,
        retryFromSample: 320_000,
        partialText: "",
        finalText: "First half confirmed. Second half recovered.",
      }
    },
    resume: () => ({
      recordingId: "rec-retry",
      state: "recording",
      inputRange: { startSample: 0, endSample: 320_000 },
      confirmedRange: { startSample: 0, endSample: 160_000 },
      pendingTail: { startSample: 160_000, endSample: 320_000 },
      gaps: [],
      error: null,
      segmentIndex: 1,
      elapsedMs: 20_000,
      retryFromSample: 160_000,
      partialText: "",
      finalText: "First half confirmed.",
    }),
  }

  const provider = createExternalVoiceProvider({
    id: "ext-retry",
    label: "External Retry",
    connect: driver => {
      driver.emitStarted()
      return {
        session: sessionHandle,
        stop() { stopCalls++ },
        resume() { resumeCalls++ },
      }
    },
  })

  const finals = []
  const errors = []
  let ended = 0
  let startedResolve
  const started = new Promise(r => { startedResolve = r })
  const capture = provider.startCapture({
    onStarted: () => startedResolve(),
    onFinal: r => finals.push(r.text),
    onError: e => errors.push(e),
    onEnd: () => { ended++ },
  })
  await started
  // Duplicate stop() before resume dispatches stop once and enters recoverable error.
  capture.stop()
  capture.stop()
  assert.equal(stopCalls, 1)
  assert.equal(errors.length, 1)
  assert.equal(errors[0].recoverable, true)
  assert.equal(finals.length, 0)

  // Resume resets stop latch so the follow-up stop() completes once!
  capture.resume?.()
  assert.equal(resumeCalls, 1)
  capture.stop()
  capture.stop()
  assert.equal(stopCalls, 2)
  assert.deepEqual(finals, ["First half confirmed. Second half recovered."])
  assert.equal(ended, 1)
})

test("COLLAB-3: createNoteFormatTransaction emits minimal block-run diffs leaving untouched sibling blocks unmodified", () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const para = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.paragraph.create(null, schema.text(text)))
  const code = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.codeBlock.create({ language: "ts" }, schema.text(text)))
  const doc = schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [
    para("untouched-top", "Keep top paragraph intact."),
    para("target-1", "First item. Second item."),
    code("opaque-mid", "const preserved = 42;"),
    para("untouched-bot", "Keep bottom paragraph intact."),
  ]))
  const state = EditorState.create({ schema, doc, plugins: [history()] })
  const tr = createNoteFormatTransaction(state, doc, {
    blocks: [
      { id: "untouched-top", segments: [{ kind: "paragraph", text: "Keep top paragraph intact." }] },
      {
        id: "target-1",
        segments: [
          { kind: "bulletListItem", text: "First item. " },
          { kind: "bulletListItem", text: "Second item." },
        ],
      },
      { id: "untouched-bot", segments: [{ kind: "paragraph", text: "Keep bottom paragraph intact." }] },
    ],
  }, () => "fmt-new")

  assert.ok(tr)
  // Minimal diff replaces ONLY target-1 (1 step), NOT 0..doc.content.size!
  assert.equal(tr.steps.length, 1)
  const step = tr.steps[0]
  assert.ok(step.from > 1, "Must NOT overwrite untouched-top")
  assert.ok(step.to < doc.content.size - 1, "Must NOT overwrite opaque-mid or untouched-bot")
  assert.equal(tr.doc.firstChild.child(0), doc.firstChild.child(0), "Exact same node reference for untouched-top")
  assert.equal(tr.doc.firstChild.child(3), doc.firstChild.child(2), "Exact same node reference for opaque-mid")
  assert.equal(tr.doc.firstChild.child(4), doc.firstChild.child(3), "Exact same node reference for untouched-bot")
})

test("PERF-PARITY-1: updateFormatOpportunities matches full detectFormatOpportunities bit-for-bit across mixed edits", () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const block = (id, kind, text) =>
    schema.nodes.blockContainer.create(
      { id },
      schema.nodes[kind].create(kind === "heading" ? { level: 2, isToggleable: false } : null, text ? schema.text(text) : undefined),
    )

  const initialBlocks = []
  for (let i = 0; i < 400; i++) {
    if (i % 40 === 0) initialBlocks.push(block(`b-${i}`, "heading", "Key findings"))
    else if (i % 25 === 1) initialBlocks.push(block(`b-${i}`, "paragraph", ""))
    else if (i % 15 === 2) initialBlocks.push(block(`b-${i}`, "paragraph", "Step 1 check schema. Step 2 verify undo."))
    else initialBlocks.push(block(`b-${i}`, "paragraph", `Normal prose block number ${i} with clean text.`))
  }
  let state = EditorState.create({
    schema,
    doc: schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, initialBlocks)),
  })
  let opps = detectFormatOpportunities(state.doc)

  const applyAndVerify = tr => {
    const prevDoc = state.doc
    state = state.apply(tr)
    const inc = updateFormatOpportunities(prevDoc, opps, tr)
    const full = detectFormatOpportunities(state.doc)
    assert.deepEqual(inc, full)
    opps = inc
  }

  // 1. Inline edit turning a plain paragraph into an ordinal-steps opportunity.
  let pos10 = -1
  state.doc.firstChild.forEach((c, off) => { if (c.attrs.id === "b-10") pos10 = 1 + off + 2 })
  applyAndVerify(state.tr.insertText("Step 1 do alpha. Step 2 do beta. ", pos10))

  // 2. Insert a new block after b-10 (Enter/split).
  let after10 = -1
  state.doc.firstChild.forEach((c, off) => { if (c.attrs.id === "b-10") after10 = 1 + off + c.nodeSize })
  applyAndVerify(state.tr.insert(after10, block("inserted-1", "paragraph", "Action items")))

  // 3. Insert a two-sentence paragraph after "Action items" (triggers section-heading + parallel-list!).
  let afterIns = -1
  state.doc.firstChild.forEach((c, off) => { if (c.attrs.id === "inserted-1") afterIns = 1 + off + c.nodeSize })
  applyAndVerify(state.tr.insert(afterIns, block("inserted-2", "paragraph", "Ship tests today. Update handoff doc.")))

  // 4. Delete b-0 heading.
  const b0Size = state.doc.firstChild.child(0).nodeSize
  applyAndVerify(state.tr.delete(1, 1 + b0Size))

  // 5. Verify lazy excerpt lookup matches!
  const ex = formatOpportunityExcerpt(state.doc, "b-10")
  assert.ok(ex && ex.startsWith("Step 1 do alpha."))
})

test("PERF-PARITY-2: createFastJustifyPlugin handles >250-block large doc in bounded windowed mode with O(1) incremental Enter updates and attribute-step dirty tracking", async () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const longText = "Typography quietly determines whether a long note feels effortless or exhausting to read across ten thousand blocks with consistent editorial rhythm."
  const blocks = Array.from({ length: 600 }, (_, i) =>
    schema.nodes.blockContainer.create({ id: `p-${i}` }, schema.nodes.paragraph.create(null, schema.text(`${longText} #${i}`))),
  )
  const doc = schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))
  let domReads = 0
  const dom = {
    nodeType: 1,
    isConnected: true,
    clientWidth: 460,
    setAttribute() {},
    removeAttribute() {},
    getBoundingClientRect: () => ({ width: 460, height: 800, top: 0, left: 0, right: 460, bottom: 800 }),
    ownerDocument: {
      defaultView: {
        innerHeight: 800,
        getComputedStyle: () => {
          domReads++
          return { fontFamily: "Georgia", fontSize: "16px", fontWeight: "400", fontStyle: "normal", paddingLeft: "0px", paddingRight: "0px" }
        },
        addEventListener() {},
        removeEventListener() {},
      },
    },
  }
  const plugin = createFastJustifyPlugin({ initialMode: "fast-justify", activeDebounceMs: 20, largeDocBlockThreshold: 250 })
  let state = EditorState.create({ schema, doc, plugins: [plugin] })
  let pluginView = null
  const view = {
    get state() { return state },
    dom,
    composing: false,
    nodeDOM: () => dom,
    dispatch(tr) {
      const prev = state
      state = state.apply(tr)
      pluginView?.update(view, prev)
    },
  }
  pluginView = plugin.spec.view(view)
  try {
    // Initial mount on 600 blocks must be windowed (far fewer than 600 DOM reads!).
    assert.ok(domReads < 200, `Expected windowed initial DOM reads < 200 on 600-block doc, got ${domReads}`)
    assert.ok(FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find().length > 0)

    // Structural insert (Enter/split) defers off keydown (0 sync reads) and flushes in O(1) DOM reads (<= 10)!
    domReads = 0
    const afterFirst = 1 + view.state.doc.firstChild.child(0).nodeSize
    const splitBlock = schema.nodes.blockContainer.create(
      { id: "split-new" },
      schema.nodes.paragraph.create(null, schema.text(longText)),
    )
    view.dispatch(view.state.tr.insert(afterFirst, splitBlock))
    assert.equal(domReads, 0, "Large-doc Enter/split must not do sync DOM reads on keydown")
    await new Promise(r => setTimeout(r, 45))
    assert.ok(domReads <= 10, `Expected O(1) DOM reads on deferred Enter/split flush, got ${domReads}`)

    // Empty-StepMap attribute change (textAlignment -> center) marks block dirty and drops justification deco.
    const firstBodyPos = 2
    const beforeDecos = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find(firstBodyPos, firstBodyPos + view.state.doc.firstChild.child(0).firstChild.nodeSize)
    assert.ok(beforeDecos.length > 0)
    view.dispatch(view.state.tr.setNodeAttribute(firstBodyPos, "textAlignment", "center"))
    await new Promise(r => setTimeout(r, 45))
    const afterDecos = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find(firstBodyPos, firstBodyPos + view.state.doc.firstChild.child(0).firstChild.nodeSize)
    assert.equal(afterDecos.length, 0, "Center-aligned paragraph via AttrStep must clear fast-justify decorations")
  } finally {
    pluginView.destroy()
  }
})

function makeProgress(overrides = {}) {
  return {
    recordingId: "rec-a",
    state: "recording",
    inputRange: { startSample: 0, endSample: 16_000 },
    confirmedRange: { startSample: 0, endSample: 16_000 },
    pendingTail: { startSample: 16_000, endSample: 16_000 },
    gaps: [],
    error: null,
    segmentIndex: 1,
    elapsedMs: 1_000,
    retryFromSample: 16_000,
    partialText: "",
    finalText: "Confirmed text.",
    ...overrides,
  }
}

test("ASTRA-125-1: createExternalVoiceProvider pins expected or first-seen recordingId and rejects mismatched progress", async () => {
  let driver = null
  const provider = createExternalVoiceProvider({
    id: "ext-rec-id",
    label: "Ext RecId",
    connect: d => {
      driver = d
      d.emitStarted()
      return { stop() {} }
    },
  })

  // Case 1: explicit captureOptions.recordingId = "A" rejects "B" (including completed) and blank IDs.
  const eventsA = []
  let startedResolve
  const startedA = new Promise(r => { startedResolve = r })
  provider.startCapture({
    onStarted: () => startedResolve(),
    onProgress: p => eventsA.push(["progress", p.recordingId, p.state]),
    onInterim: t => eventsA.push(["interim", t]),
    onFinal: r => eventsA.push(["final", r.text]),
    onError: e => eventsA.push(["error", e.message]),
    onEnd: () => eventsA.push(["end"]),
  }, { recordingId: "A" })
  await startedA

  driver.emitProgress(makeProgress({ recordingId: "", state: "completed", finalText: "blank" }))
  driver.emitProgress(makeProgress({ recordingId: "   ", state: "completed", finalText: "whitespace" }))
  driver.emitProgress(makeProgress({ recordingId: " A ", state: "completed", finalText: "padded A must not match A" }))
  driver.emitProgress(makeProgress({ recordingId: "B", state: "recording", finalText: "wrong recording" }))
  driver.emitProgress(makeProgress({ recordingId: "B", state: "completed", finalText: "wrong completed" }))
  driver.emitProgress(makeProgress({ recordingId: "B", state: "failed", finalText: "wrong failed" }))
  assert.deepEqual(eventsA, [], "Mismatched, padded, or blank recordingId must be completely ignored")

  driver.emitProgress(makeProgress({ recordingId: "A", state: "completed", finalText: "Accepted A." }))
  assert.deepEqual(eventsA, [
    ["progress", "A", "completed"],
    ["final", "Accepted A."],
    ["end"],
  ])

  // Case 2: explicitly invalid captureOptions.recordingId ("" or "   ") rejects ALL progress instead of switching to first seen.
  for (const badId of ["", "   "]) {
    const eventsBad = []
    let badStartedResolve
    const badStarted = new Promise(r => { badStartedResolve = r })
    provider.startCapture({
      onStarted: () => badStartedResolve(),
      onProgress: p => eventsBad.push(["progress", p.recordingId, p.state]),
      onFinal: r => eventsBad.push(["final", r.text]),
      onEnd: () => eventsBad.push(["end"]),
    }, { recordingId: badId })
    await badStarted
    driver.emitProgress(makeProgress({ recordingId: "valid-id", state: "completed", finalText: "must not fire" }))
    assert.deepEqual(eventsBad, [], `Explicitly invalid recordingId=${JSON.stringify(badId)} must reject all progress`)
  }

  // Case 3: omitted captureOptions.recordingId pins exact original bytes (including padding) of the first valid recordingId.
  const eventsPin = []
  let startedPinResolve
  const startedPin = new Promise(r => { startedPinResolve = r })
  provider.startCapture({
    onStarted: () => startedPinResolve(),
    onProgress: p => eventsPin.push(["progress", p.recordingId, p.state]),
    onInterim: t => eventsPin.push(["interim", t]),
    onFinal: r => eventsPin.push(["final", r.text]),
    onError: e => eventsPin.push(["error", e.message]),
    onEnd: () => eventsPin.push(["end"]),
  })
  await startedPin

  driver.emitProgress(makeProgress({ recordingId: " first-1 ", state: "recording", finalText: "Hello", partialText: "world" }))
  driver.emitProgress(makeProgress({ recordingId: "first-1", state: "completed", finalText: "Trimmed mismatch must not hijack" }))
  driver.emitProgress(makeProgress({ recordingId: "other-2", state: "completed", finalText: "Hijacked" }))
  driver.emitProgress(makeProgress({ recordingId: " first-1 ", state: "completed", finalText: "Hello world." }))
  assert.deepEqual(eventsPin, [
    ["progress", " first-1 ", "recording"],
    ["interim", "Hello world"],
    ["progress", " first-1 ", "completed"],
    ["final", "Hello world."],
    ["end"],
  ])
})

test("ASTRA-125-2: reentrant abort() in onProgress and reentrant emitFinal() in onError cannot emit leaked callbacks", async () => {
  let driver = null
  const provider = createExternalVoiceProvider({
    id: "ext-reentrant",
    label: "Ext Reentrant",
    connect: d => {
      driver = d
      d.emitStarted()
      return { stop() {} }
    },
  })

  // Case 1: onProgress calls capture.abort() during recording -> onInterim and onEnd MUST NOT fire.
  const events1 = []
  let s1Resolve
  const s1 = new Promise(r => { s1Resolve = r })
  const cap1 = provider.startCapture({
    onStarted: () => s1Resolve(),
    onProgress: p => {
      events1.push(["progress", p.state])
      cap1.abort()
    },
    onInterim: t => events1.push(["interim", t]),
    onFinal: r => events1.push(["final", r.text]),
    onError: e => events1.push(["error", e.code]),
    onEnd: () => events1.push(["end"]),
  })
  await s1
  driver.emitProgress(makeProgress({ recordingId: "r1", state: "recording", partialText: "should not leak" }))
  assert.deepEqual(events1, [["progress", "recording"]])

  // Case 2: onProgress calls capture.abort() during completed -> onFinal and onEnd MUST NOT fire.
  const events2 = []
  let s2Resolve
  const s2 = new Promise(r => { s2Resolve = r })
  const cap2 = provider.startCapture({
    onStarted: () => s2Resolve(),
    onProgress: p => {
      events2.push(["progress", p.state])
      cap2.abort()
    },
    onFinal: r => events2.push(["final", r.text]),
    onError: e => events2.push(["error", e.code]),
    onEnd: () => events2.push(["end"]),
  })
  await s2
  driver.emitProgress(makeProgress({ recordingId: "r2", state: "completed", finalText: "aborted final" }))
  assert.deepEqual(events2, [["progress", "completed"]])

  // Case 3: onError reentrantly calls driver.emitFinal() during failed progress -> onFinal MUST NOT fire.
  const events3 = []
  let s3Resolve
  const s3 = new Promise(r => { s3Resolve = r })
  provider.startCapture({
    onStarted: () => s3Resolve(),
    onProgress: p => events3.push(["progress", p.state]),
    onFinal: r => events3.push(["final", r.text]),
    onError: e => {
      events3.push(["error", e.recoverable])
      driver.emitFinal({
        text: "sneaky final",
        rawText: "sneaky final",
        segments: [],
        language: "en",
        detectedLanguages: ["en"],
        durationMs: 100,
        inferenceMs: 0,
        model: "ext",
      })
    },
    onEnd: () => events3.push(["end"]),
  })
  await s3
  driver.emitProgress(makeProgress({
    recordingId: "r3",
    state: "failed",
    error: { reason: "crash", recoverable: false, retryHint: "restart" },
  }))
  assert.deepEqual(events3, [
    ["progress", "failed"],
    ["error", false],
    ["end"],
  ])
})

test("ASTRA-125-3: remote progress state='cancelled' notifies useVoiceNote, stops timers, clears active capture, and prevents cancelled draft insertion", async () => {
  let driver = null
  const provider = createExternalVoiceProvider({
    id: "ext-cancel",
    label: "Ext Cancel",
    connect: d => {
      driver = d
      d.emitStarted()
      return { stop() {} }
    },
    formatTranscript: async req => formatVoiceTranscriptHeuristic(req),
  })

  let insertedCalls = 0
  const hook = await renderVoiceHook({
    noteId: "cancel-note",
    provider,
    onInsertFormatted: () => { insertedCalls++; return ["v-1"] },
    onInsertRaw: () => { insertedCalls++; return ["v-1"] },
  })

  try {
    // Scenario A: cancelled while recording
    await hook.run(v => v.startRecording())
    await hook.wait(10)
    assert.equal(hook.current.phase, "recording")

    await hook.run(() => {
      driver.emitProgress(makeProgress({
        recordingId: "c1",
        state: "recording",
        partialText: "temporary cancelled words",
        finalText: "temporary confirmed prefix",
        elapsedMs: 1_200,
      }))
    })
    assert.equal(hook.current.phase, "recording")

    await hook.run(() => {
      driver.emitProgress(makeProgress({
        recordingId: "c1",
        state: "cancelled",
        partialText: "",
        finalText: "temporary confirmed prefix",
        elapsedMs: 1_500,
      }))
    })
    assert.equal(hook.current.phase, "idle")
    assert.equal(hook.current.interimText, "")
    assert.equal(hook.current.rawOriginal, "")
    assert.equal(hook.current.rawEdited, "")
    assert.equal(hook.current.longAudioProgress?.state, "cancelled")

    // Clock timer must be stopped (elapsedMs does not advance).
    const elapsedAfterCancel = hook.current.elapsedMs
    await hook.wait(180)
    assert.equal(hook.current.elapsedMs, elapsedAfterCancel)

    // Cancelled draft cannot be committed.
    assert.equal(await hook.run(v => v.commitFormatted()), null)
    assert.equal(await hook.run(v => v.commitRaw()), null)
    assert.equal(insertedCalls, 0)

    // Scenario B: cancelled while finishing (after stopRecording())
    await hook.run(v => v.startRecording())
    await hook.wait(10)
    await hook.run(v => v.stopRecording())
    assert.equal(hook.current.phase, "finishing")
    await hook.run(() => {
      driver.emitProgress(makeProgress({ recordingId: "c2", state: "cancelled", finalText: "cancelled during finish" }))
    })
    assert.equal(hook.current.phase, "idle")
    assert.equal(hook.current.rawOriginal, "")
    assert.equal(await hook.run(v => v.commitRaw()), null)
    assert.equal(insertedCalls, 0)
  } finally {
    await hook.unmount()
  }
})

test("ASTRA-125-4: abort preserves this-binding on session.cancel and transport abort/cancel, isolates session.cancel throws, and cleans late async connect", async () => {
  // Case 1: synchronous abort where session.cancel throws AND checks `this`; conn.abort MUST still run with `this === conn`.
  const log1 = []
  let started1Resolve
  const started1 = new Promise(r => { started1Resolve = r })
  const sessionObj1 = {
    tag: "session-1",
    state: () => makeProgress(),
    cancel() {
      log1.push(["session.cancel", this.tag])
      throw new Error("session cancel boom")
    },
  }
  const connObj1 = {
    tag: "conn-1",
    session: sessionObj1,
    stop() {},
    abort() {
      log1.push(["conn.abort", this.tag])
    },
  }
  const provider1 = createExternalVoiceProvider({
    id: "ext-abort-1",
    label: "Ext Abort 1",
    connect: d => {
      d.emitStarted()
      return connObj1
    },
  })
  const cap1 = provider1.startCapture({
    onStarted: () => started1Resolve(),
    onFinal: () => {},
    onError: () => {},
  })
  await started1
  cap1.abort()
  assert.deepEqual(log1, [
    ["session.cancel", "session-1"],
    ["conn.abort", "conn-1"],
  ])

  // Case 2: late async connect resolves AFTER abort() -> BOTH session.cancel (even if throwing) AND conn.cancel run with bound `this`.
  const log2 = []
  let resolveConnect
  const connectStarted = new Promise(r => { resolveConnect = r })
  let finishConnect
  const sessionObj2 = {
    tag: "session-2",
    state: () => makeProgress(),
    cancel() {
      log2.push(["session.cancel", this.tag])
      throw new Error("late session cancel boom")
    },
  }
  const connObj2 = {
    tag: "conn-2",
    session: sessionObj2,
    stop() {},
    cancel() {
      log2.push(["conn.cancel", this.tag])
    },
  }
  const provider2 = createExternalVoiceProvider({
    id: "ext-abort-2",
    label: "Ext Abort 2",
    connect: () => new Promise(resolve => {
      resolveConnect()
      finishConnect = () => resolve(connObj2)
    }),
  })
  const cap2 = provider2.startCapture({
    onFinal: () => {},
    onError: () => {},
  })
  await connectStarted
  cap2.abort()
  finishConnect()
  await new Promise(r => setTimeout(r, 10))
  assert.deepEqual(log2, [
    ["session.cancel", "session-2"],
    ["conn.cancel", "conn-2"],
  ])
})

test("ASTRA-126-1: dispatchWithCollabIsolation detects filtered transactions and isolates throwing isolateAfter so committed inserts never duplicate on retry", async () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const para = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.paragraph.create(null, schema.text(text)))
  const doc = schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [para("p1", "Base text.")]))

  // Subcase A: filtered transaction (filterTransaction returns false) -> applied: false, isolateAfter NOT called, draft preserved.
  const rejectAll = new Plugin({ filterTransaction: () => false })
  let filteredState = EditorState.create({ schema, doc, plugins: [history(), rejectAll] })
  const filteredView = {
    get state() { return filteredState },
    dispatch(tr) { filteredState = filteredState.apply(tr) },
  }
  let afterCallsA = 0
  const txA = createVoiceInsertAtAnchorTransaction(filteredView.state, [{ id: "", type: "paragraph", text: "Blocked voice" }], null, () => "v-blocked")
  const resA = dispatchWithCollabIsolation(filteredView, txA.transaction, {
    isolateAfter: () => { afterCallsA++ },
  })
  assert.equal(resA.applied, false)
  assert.equal(afterCallsA, 0)
  assert.deepEqual(findAppliedBlockIds(resA.docAfter, txA.insertedBlockIds), [])

  // Subcase B: view.dispatch succeeds, then isolateAfter throws -> applied: true, IDs returned, useVoiceNote clears draft (no retry dup).
  let stateB = EditorState.create({ schema, doc, plugins: [history()] })
  const viewB = {
    get state() { return stateB },
    dispatch(tr) { stateB = stateB.apply(tr) },
  }
  let isolateBeforeCalled = 0
  let isolateAfterCalled = 0
  const provider = createExternalVoiceProvider({
    id: "ext-iso",
    label: "Ext Iso",
    connect: d => {
      d.emitStarted()
      return { stop() {} }
    },
    formatTranscript: async req => formatVoiceTranscriptHeuristic(req),
  })
  const hook = await renderVoiceHook({
    noteId: "iso-note",
    provider,
    onInsertFormatted: blocks => {
      const built = createVoiceInsertAtAnchorTransaction(viewB.state, blocks, null, () => "v-committed-1")
      if (!built) return []
      const { applied, docAfter } = dispatchWithCollabIsolation(viewB, built.transaction, {
        isolateBefore: tr => { isolateBeforeCalled++; return tr },
        isolateAfter: () => { isolateAfterCalled++; throw new Error("yjs boundary warning") },
      })
      if (!applied) return []
      return findAppliedBlockIds(docAfter, built.insertedBlockIds, viewB.state.selection.from)
    },
    onInsertRaw: () => [],
  })
  try {
    await hook.run(v => v.loadSampleTranscript("Ship isolated commit once.", { mode: "instant" }))
    await hook.wait(10)
    assert.equal(hook.current.phase, "review")
    const ids = await hook.run(v => v.commitFormatted())
    assert.deepEqual(ids, ["v-committed-1"])
    assert.equal(isolateBeforeCalled, 1)
    assert.equal(isolateAfterCalled, 1)
    assert.equal(hook.current.phase, "idle", "draft must be cleared once blocks are committed")
    assert.equal(hook.current.error, null)
    assert.equal(viewB.state.doc.firstChild.childCount, 2)
  } finally {
    await hook.unmount()
  }
})

test("ASTRA-126-2: invalid voice anchor stays stale even if a peer later reuses the deleted block ID until explicit reanchor", () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const para = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.paragraph.create(null, schema.text(text)))
  let state = EditorState.create({
    schema,
    doc: schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [
      para("p1", "First paragraph."),
      para("p2", "Original anchored paragraph."),
    ])),
    plugins: [history()],
  })

  // Place caret inside p2 and capture anchor.
  let p2Pos = -1
  state.doc.firstChild.forEach((child, offset) => {
    if (child.attrs.id === "p2") p2Pos = 1 + offset + 2
  })
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, p2Pos)))
  let anchor = captureVoiceInsertionAnchor(state)
  assert.equal(anchor?.blockId, "p2")
  assert.equal(anchor?.valid, true)

  // Peer deletes p2 -> anchor becomes stale (valid: false).
  let p2From = -1, p2To = -1
  state.doc.firstChild.forEach((child, offset) => {
    if (child.attrs.id === "p2") { p2From = 1 + offset; p2To = p2From + child.nodeSize }
  })
  const delTr = state.tr.delete(p2From, p2To)
  anchor = mapVoiceInsertionAnchor(anchor, delTr)
  state = state.apply(delTr)
  assert.equal(anchor?.valid, false)

  // Peer later creates a brand-new block reusing id="p2"!
  const reuseTr = state.tr.insert(1, para("p2", "Brand new peer block reusing p2"))
  anchor = mapVoiceInsertionAnchor(anchor, reuseTr)
  state = state.apply(reuseTr)
  assert.equal(anchor?.valid, false, "Stale anchor must NEVER revive on ID reuse")
  assert.deepEqual(resolveVoiceInsertionAnchor(state.doc, anchor), { status: "stale", blockId: "p2" })
  assert.throws(
    () => createVoiceInsertAtAnchorTransaction(state, [{ id: "", type: "paragraph", text: "Voice note" }], anchor, () => "v-1"),
    VoiceAnchorStaleError,
  )

  // Explicit reanchor captures a fresh valid anchor.
  anchor = captureVoiceInsertionAnchor(state)
  assert.equal(anchor?.valid, true)
  const ok = createVoiceInsertAtAnchorTransaction(state, [{ id: "", type: "paragraph", text: "Voice note" }], anchor, () => "v-1")
  assert.ok(ok && ok.insertedBlockIds.length === 1)
})

test("ASTRA-131-1: updateFormatOpportunities and hasStructuralBlockChange handle empty-StepMap attribute steps standalone and in mixed transactions", () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const block = (id, kind, text) =>
    schema.nodes.blockContainer.create(
      { id },
      schema.nodes[kind].create(kind === "heading" ? { level: 2, isToggleable: false } : null, text ? schema.text(text) : undefined),
    )

  // Exact #131 repro: single-block doc with tr.setNodeAttribute(1, 'id', 'replacement')
  let state1 = EditorState.create({
    schema,
    doc: schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [
      block("orig-1", "paragraph", "Step 1 check schema. Step 2 verify undo."),
    ])),
  })
  let opps1 = detectFormatOpportunities(state1.doc)
  assert.equal(opps1.length, 1)
  assert.equal(opps1[0].blockId, "orig-1")

  const attrTr = state1.tr.setNodeAttribute(1, "id", "replacement")
  assert.equal(hasStructuralBlockChange(attrTr), true, "ID attribute change is a structural block change")
  const prevDoc1 = state1.doc
  state1 = state1.apply(attrTr)
  const inc1 = updateFormatOpportunities(prevDoc1, opps1, attrTr)
  const full1 = detectFormatOpportunities(state1.doc)
  assert.deepEqual(inc1, full1)
  assert.equal(inc1[0].blockId, "replacement")

  // Mixed transaction: inline text insert in block 2 + setNodeAttribute id rename on block 0 + heading level change on block 1
  let state2 = EditorState.create({
    schema,
    doc: schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [
      block("b-0", "paragraph", "Step 1 check schema. Step 2 verify undo."),
      block("b-1", "heading", "Key findings"),
      block("b-2", "paragraph", "Regular note paragraph."),
    ])),
  })
  let opps2 = detectFormatOpportunities(state2.doc)
  let h1BodyPos = -1
  let b2TextPos = -1
  state2.doc.firstChild.forEach((child, offset) => {
    if (child.attrs.id === "b-1") h1BodyPos = 1 + offset + 1
    if (child.attrs.id === "b-2") b2TextPos = 1 + offset + 2
  })
  const mixedTr = state2.tr
    .insertText("Added prefix. ", b2TextPos)
    .setNodeAttribute(1, "id", "b-0-renamed")
    .setNodeAttribute(h1BodyPos, "level", 3)
  assert.equal(hasStructuralBlockChange(mixedTr), true)
  const prevDoc2 = state2.doc
  state2 = state2.apply(mixedTr)
  const inc2 = updateFormatOpportunities(prevDoc2, opps2, mixedTr)
  const full2 = detectFormatOpportunities(state2.doc)
  assert.deepEqual(inc2, full2)
  assert.equal(inc2.some(o => o.blockId === "b-0-renamed"), true)
  assert.equal(inc2.some(o => o.blockId === "b-0"), false)

  // Non-structural inline mark step: hasStructuralBlockChange stays false and incremental matches full detect.
  const boldMark = schema.marks.bold?.create()
  if (boldMark) {
    const markTr = state2.tr.addMark(3, 8, boldMark)
    assert.equal(hasStructuralBlockChange(markTr), false)
    const prevDoc3 = state2.doc
    state2 = state2.apply(markTr)
    assert.deepEqual(
      updateFormatOpportunities(prevDoc3, inc2, markTr),
      detectFormatOpportunities(state2.doc),
    )
  }
})
