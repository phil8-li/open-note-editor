import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { BlockNoteEditor } from "@blocknote/core"
import { history, undo } from "@tiptap/pm/history"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import { createLocalVoiceProvider } from "../dist/local-voice-provider.js"
import { useVoiceNote } from "../dist/use-voice-note.js"
import { formatVoiceTranscriptHeuristic } from "../dist/voice-format.js"
import { detectExecutableSelectionFormat } from "../dist/format-detector.js"
import * as transactions from "../dist/transactions.js"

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
  function Probe(props) {
    controller = useVoiceNote(props)
    return null
  }
  const root = createRoot(container)
  await act(async () => root.render(createElement(Probe, initialProps)))
  return {
    get current() { return controller },
    run: async (cb) => { let value; await act(async () => { value = await cb(controller) }); return value },
    wait: (ms) => act(() => new Promise(r => setTimeout(r, ms))),
    rerender: (props) => act(async () => root.render(createElement(Probe, props))),
    unmount: () => act(async () => root.unmount()),
  }
}

function fakeProvider() {
  const sessions = []
  return {
    sessions,
    provider: {
      id: "fake",
      label: "Fake",
      startCapture: (callbacks, options) => {
        const session = { callbacks, options, stopped: 0, aborted: 0 }
        sessions.push(session)
        return { stop: () => { session.stopped++ }, abort: () => { session.aborted++ } }
      },
      formatTranscript: async (req) => formatVoiceTranscriptHeuristic(req),
      checkHealth: async () => ({ kind: "local-mlx", label: "Local · Fake" }),
    },
  }
}

const take = (text, extra = {}) => ({
  text,
  rawText: text,
  segments: [],
  language: "en",
  detectedLanguages: ["en"],
  durationMs: 1200,
  inferenceMs: 25,
  model: "fake-asr",
  ...extra,
})

test("REPRO-1: TextSelection across non-paragraph and mixed BlockNote blocks emits zero blockContainer warnings", () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const block = (id, type, text) =>
    schema.nodes.blockContainer.create(
      { id },
      schema.nodes[type].create(type === "heading" ? { level: 2, isToggleable: false } : null, schema.text(text)),
    )
  const doc = (...blocks) => schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))

  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.map(String).join(" "))
  try {
    const onlyNonPara = doc(block("h1", "heading", "Section title"), block("li1", "bulletListItem", "Bullet one"))
    // Valid inline-content positions inside first heading (3) and end of last list item (size - 3)
    const nonParaState = EditorState.create({
      schema,
      doc: onlyNonPara,
      selection: TextSelection.create(onlyNonPara, 3, onlyNonPara.content.size - 3),
    })
    assert.equal(detectExecutableSelectionFormat(nonParaState).eligible, false)

    const mixed = doc(block("h1", "heading", "Title"), block("p1", "paragraph", "Unformatted prose here."))
    const mixedState = EditorState.create({
      schema,
      doc: mixed,
      selection: TextSelection.create(mixed, 3, mixed.content.size - 3),
    })
    assert.equal(detectExecutableSelectionFormat(mixedState).eligible, true)
  } finally {
    console.warn = origWarn
  }
  assert.deepEqual(
    warnings.filter(w => w.includes("blockContainer") || w.includes("inline content")),
    [],
    `Unexpected ProseMirror warnings: ${warnings.join(" | ")}`,
  )
})

test("REPRO-2: local-voice-provider guards transcribeFinal() against duplicate upload/onFinal when stop() throws and late onstop fires", async () => {
  const saved = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    MediaRecorder: Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder"),
  }
  const health = {
    ok: true,
    asr: { ready: true, loading: false, model: "Qwen3-ASR-1.7B", engine: "mlx" },
    formatter: { ready: true, mode: "heuristic", model: "heuristic", engine: "rules" },
    languages: ["en", "zh"],
  }
  let recorderInstance = null
  let transcribeCalls = 0
  let releaseFirstFetch
  try {
    const stream = { getTracks: () => [{ stop() {} }] }
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      writable: true,
      value: { mediaDevices: { getUserMedia: async () => stream } },
    })
    Object.defineProperty(globalThis, "MediaRecorder", {
      configurable: true,
      writable: true,
      value: class FakeRecorder {
        static isTypeSupported() { return true }
        constructor() {
          recorderInstance = this
          this.state = "inactive"
          this.mimeType = "audio/webm"
          this.ondataavailable = null
          this.onstop = null
          this.onerror = null
        }
        start() {
          this.state = "recording"
          this.ondataavailable?.({ data: new Blob(["synthetic-pcm-bytes"], { type: "audio/webm" }) })
        }
        requestData() {}
        stop() {
          this.state = "inactive"
          throw new Error("recorder stop transient throw")
        }
      },
    })

    const provider = createLocalVoiceProvider({
      fetcher: async (url) => {
        if (String(url).endsWith("/health")) return Response.json(health)
        transcribeCalls++
        await new Promise(resolve => { releaseFirstFetch = resolve })
        return Response.json({
          text: "Ship the release checklist today.",
          rawText: "Ship the release checklist today.",
          segments: [],
          language: "en",
          detectedLanguages: ["en"],
          durationMs: 1200,
          inferenceMs: 40,
          model: "Qwen3-ASR-1.7B",
        })
      },
    })

    const finals = []
    let endedCount = 0
    let startedResolve
    const startedPromise = new Promise(r => { startedResolve = r })
    const session = provider.startCapture({
      onStarted: () => startedResolve(),
      onFinal: result => finals.push(result.text),
      onError: () => {},
      onEnd: () => { endedCount++ },
    })
    await startedPromise
    // stop() throws -> triggers transcribeFinal() in catch block, then late onstop fires while fetch is still in flight!
    session.stop()
    await new Promise(r => setTimeout(r, 15))
    // Fire late onstop before the first upload resolves
    recorderInstance.onstop?.()
    await new Promise(r => setTimeout(r, 15))
    releaseFirstFetch?.()
    await new Promise(r => setTimeout(r, 25))

    assert.equal(transcribeCalls, 1, `Expected exactly 1 /transcribe upload, got ${transcribeCalls}`)
    assert.equal(finals.length, 1, `Expected exactly 1 onFinal callback, got ${finals.length}`)
    assert.equal(endedCount, 1, `Expected exactly 1 onEnd callback, got ${endedCount}`)
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d)
      else delete globalThis[k]
    }
  }
})

test("REPRO-3: standalone useVoiceNote clears deletedRef and discardedRef on noteId switch (zero cross-note restore leak)", async () => {
  const { provider } = fakeProvider()
  const recordA = {
    id: "rec-from-note-a",
    createdAt: 1,
    rawTranscript: "Confidential note A transcript",
    detectedLanguages: ["en"],
    isMixedLanguage: false,
    formattedBlocks: [{ id: "b1", type: "paragraph", text: "Confidential note A transcript" }],
    corrections: [],
    engine: "fake",
  }
  const baseProps = {
    noteId: "note-a",
    provider,
    initialRecords: [recordA],
    onInsertFormatted: () => ["blk-1"],
    onInsertRaw: () => ["blk-1"],
  }
  const hook = await renderVoiceHook(baseProps)
  try {
    // Delete Note A's record and discard a Note A draft.
    await hook.run(v => v.deleteRecord("rec-from-note-a"))
    assert.equal(hook.current.records.length, 0)
    await hook.run(v => v.loadSampleTranscript("Note A draft words", { mode: "instant" }))
    await hook.wait(10)
    await hook.run(v => v.discardDraft())
    assert.equal(hook.current.canUndoDiscard, true)

    // Switch to Note B (same hook instance, no remount).
    await hook.rerender({ ...baseProps, noteId: "note-b", initialRecords: [] })
    assert.equal(hook.current.records.length, 0)
    assert.equal(hook.current.canUndoDiscard, false)

    // Attempt to restore Note A's deleted record and discarded draft into Note B.
    await hook.run(v => v.restoreRecord("rec-from-note-a"))
    await hook.run(v => v.undoDiscard())

    assert.deepEqual(
      hook.current.records.map(r => r.id),
      [],
      "Deleted record from Note A must NEVER be restored into Note B",
    )
    assert.equal(
      hook.current.rawOriginal,
      "",
      "Discarded draft from Note A must NEVER be restored into Note B",
    )
  } finally {
    await hook.unmount()
  }
})

test("REPRO-4: useVoiceNote commit() preserves draft on empty insert [] and throw, and rejects duplicate onFinal", async () => {
  const { provider, sessions } = fakeProvider()
  let mode = "empty"
  const hook = await renderVoiceHook({
    noteId: "note-commit",
    provider,
    onInsertFormatted: () => {
      if (mode === "empty") return []
      if (mode === "throw") throw new Error("The note is read-only.")
      return ["ok-1"]
    },
    onInsertRaw: () => {
      if (mode === "empty") return []
      if (mode === "throw") throw new Error("The note is read-only.")
      return ["ok-raw-1"]
    },
  })
  try {
    await hook.run(v => v.startRecording())
    await hook.run(() => {
      sessions[0].callbacks.onFinal(take("First take once."))
      // Duplicate onFinal from a misbehaving provider must be ignored!
      sessions[0].callbacks.onFinal(take("Duplicate take ignored."))
    })
    await hook.wait(10)
    assert.equal(hook.current.rawOriginal, "First take once.")
    assert.equal(hook.current.phase, "review")
    assert.ok(hook.current.formattedBlocks.length > 0)

    // Empty insert [] must preserve the draft and surface an explicit error!
    mode = "empty"
    const emptyRes = await hook.run(v => v.commitFormatted())
    assert.equal(emptyRes, null, "empty insert must return null")
    assert.equal(hook.current.rawOriginal, "First take once.", "draft rawOriginal must survive empty insert")
    assert.ok(hook.current.formattedBlocks.length > 0, "draft formattedBlocks must survive empty insert")
    assert.equal(hook.current.phase, "review", "phase must remain review for retry")
    assert.ok(hook.current.error, "explicit error must be surfaced on empty insert")
    assert.equal(hook.current.records.length, 0, "no empty record saved")

    // Throwing insert must preserve the draft too.
    mode = "throw"
    const throwRes = await hook.run(v => v.commitFormatted())
    assert.equal(throwRes, null)
    assert.equal(hook.current.rawOriginal, "First take once.")
    assert.ok(hook.current.error)

    // Retry succeeds cleanly.
    mode = "ok"
    const okRes = await hook.run(v => v.commitFormatted())
    assert.deepEqual(okRes, ["ok-1"])
    assert.equal(hook.current.rawOriginal, "")
    assert.equal(hook.current.records.length, 1)
  } finally {
    await hook.unmount()
  }
})

test("REPRO-5: VoiceInsertionAnchor tracks stable blockId across peer edits and rejects stale deleted anchors without losing draft", () => {
  assert.equal(typeof transactions.captureVoiceInsertionAnchor, "function", "captureVoiceInsertionAnchor must be exported")
  assert.equal(typeof transactions.mapVoiceInsertionAnchor, "function", "mapVoiceInsertionAnchor must be exported")
  assert.equal(typeof transactions.VoiceAnchorStaleError, "function", "VoiceAnchorStaleError must be exported")

  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const block = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined))
  const doc = schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [
    block("b1", "Alpha block"),
    block("b2", "Anchor block"),
    block("b3", "Omega block"),
  ]))

  let state = EditorState.create({ schema, doc, plugins: [history()] })
  // Place caret inside b2
  let b2Pos = -1
  state.doc.descendants((node, pos) => {
    if (node.type.name === "blockContainer" && node.attrs.id === "b2") { b2Pos = pos + 2 + 3; return false }
  })
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, b2Pos)))

  let anchor = transactions.captureVoiceInsertionAnchor(state)
  assert.equal(anchor.blockId, "b2")

  // Peer B inserts two large blocks BEFORE b1 (drifting integer offsets significantly!)
  const peerInsertTr = state.tr.insert(1, [
    block("peer-1", "Peer B inserted a long introductory paragraph before the anchor."),
    block("peer-2", "Peer B inserted a second paragraph before the anchor."),
  ]).setMeta("addToHistory", false)
  anchor = transactions.mapVoiceInsertionAnchor(anchor, peerInsertTr)
  state = state.apply(peerInsertTr)

  // Confirming voice insertion lands right after b2 (NOT shifted into peer-1 or b1!)
  const res = transactions.createVoiceInsertAtAnchorTransaction(
    state,
    [{ id: "v1", type: "paragraph", text: "Voice note confirmed." }],
    anchor,
    () => "voice-1",
  )
  assert.ok(res)
  state = state.apply(res.transaction)
  const idsAfterInsert = []
  state.doc.firstChild.forEach(c => idsAfterInsert.push(c.attrs.id))
  assert.deepEqual(idsAfterInsert, ["peer-1", "peer-2", "b1", "b2", "voice-1", "b3"])

  // One Undo removes ONLY voice-1 while preserving peer-1 and peer-2!
  assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
  const idsAfterUndo = []
  state.doc.firstChild.forEach(c => idsAfterUndo.push(c.attrs.id))
  assert.deepEqual(idsAfterUndo, ["peer-1", "peer-2", "b1", "b2", "b3"])

  // Now Peer B deletes b2 -> anchor becomes stale -> MUST throw VoiceAnchorStaleError (not dump at end!)
  let b2From = -1, b2To = -1
  state.doc.firstChild.forEach((child, offset) => {
    if (child.attrs.id === "b2") { b2From = 1 + offset; b2To = b2From + child.nodeSize }
  })
  const peerDeleteTr = state.tr.delete(b2From, b2To).setMeta("addToHistory", false)
  anchor = transactions.mapVoiceInsertionAnchor(anchor, peerDeleteTr)
  state = state.apply(peerDeleteTr)
  assert.equal(anchor.valid, false)

  assert.throws(
    () => transactions.createVoiceInsertAtAnchorTransaction(
      state,
      [{ id: "v2", type: "paragraph", text: "Should not dump silently." }],
      anchor,
    ),
    err => err instanceof transactions.VoiceAnchorStaleError && err.code === "anchor-stale" && err.blockId === "b2",
  )
})
