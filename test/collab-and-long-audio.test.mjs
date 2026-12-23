import assert from "node:assert/strict"
import test from "node:test"
import { createElement, act } from "react"
import { createRoot } from "react-dom/client"
import { BlockNoteEditor } from "@blocknote/core"
import { history, undo } from "@tiptap/pm/history"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import { createExternalVoiceProvider } from "../dist/external-voice-provider.js"
import { createFastJustifyPlugin, FAST_JUSTIFY_PLUGIN_KEY } from "../dist/fast-justify.js"
import { detectFormatOpportunities, formatOpportunityExcerpt, updateFormatOpportunities } from "../dist/format-detector.js"
import {
  VOICE_HISTORY_META_KEY,
  VoiceAnchorStaleError,
  captureVoiceInsertionAnchor,
  createNoteFormatTransaction,
  createVoiceInsertAtAnchorTransaction,
  mapVoiceInsertionAnchor,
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

test("PERF-PARITY-2: createFastJustifyPlugin handles >250-block large doc in bounded windowed mode with O(1) incremental Enter updates", () => {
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
  const plugin = createFastJustifyPlugin({ initialMode: "fast-justify", activeDebounceMs: 300, largeDocBlockThreshold: 250 })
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

    // Structural insert (Enter/split) must do O(1) DOM reads (< 10), NEVER full-doc rescan!
    domReads = 0
    const afterFirst = 1 + view.state.doc.firstChild.child(0).nodeSize
    const splitBlock = schema.nodes.blockContainer.create(
      { id: "split-new" },
      schema.nodes.paragraph.create(null, schema.text(longText)),
    )
    view.dispatch(view.state.tr.insert(afterFirst, splitBlock))
    assert.ok(domReads <= 10, `Expected O(1) DOM reads on Enter/split, got ${domReads}`)
  } finally {
    pluginView.destroy()
  }
})
