import assert from "node:assert/strict"
import test from "node:test"
import { createLocalVoiceProvider } from "../dist/local-voice-provider.js"

const HEALTH = {
  ok: true,
  asr: { ready: true, loading: false, model: "mlx-community/Qwen3-ASR-0.6B-8bit", engine: "mlx" },
  formatter: { ready: true, model: "mlx-community/Qwen2.5-3B-Instruct-4bit", engine: "mlx", mode: "local-llm" },
  languages: ["en", "zh"],
}

const flush = () => new Promise(resolve => setImmediate(resolve))
const flushMany = async (n = 10) => { for (let i = 0; i < n; i++) await flush() }

function installFakeMedia({
  secondMode = "ok", // "ok" | "ctor-throws" | "start-throws" | "stop-throws" | "no-onstop"
} = {}) {
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")
  const savedMediaRecorder = Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder")
  const recorders = []
  let getUserMediaCalls = 0
  let stoppedTracks = 0

  const stream = {
    getTracks: () => [{ stop: () => { stoppedTracks++ } }],
  }

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          getUserMediaCalls++
          return stream
        },
      },
    },
  })

  globalThis.MediaRecorder = class FakeMediaRecorder {
    static isTypeSupported() { return true }
    constructor(_stream, opts) {
      this.index = recorders.length
      if (this.index >= 1 && secondMode === "ctor-throws") {
        throw new Error("second recorder constructor failed")
      }
      this.mimeType = opts?.mimeType || "audio/webm"
      this.state = "inactive"
      this.ondataavailable = null
      this.onstop = null
      this.onerror = null
      this.stopCalls = 0
      this.requestDataCalls = 0
      recorders.push(this)
    }
    start() {
      if (this.index >= 1 && secondMode === "start-throws") {
        throw new Error("second recorder start failed")
      }
      this.state = "recording"
    }
    requestData() {
      this.requestDataCalls++
    }
    stop() {
      this.stopCalls++
      if (this.index >= 1 && secondMode === "stop-throws") {
        this.state = "inactive"
        throw new Error("second recorder stop failed")
      }
      this.state = "inactive"
      if (this.index >= 1 && secondMode === "no-onstop") return
      this.onstop?.()
    }
    emitChunk(bytes = 2000) {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)], { type: this.mimeType }) })
    }
  }

  return {
    recorders,
    get getUserMediaCalls() { return getUserMediaCalls },
    get stoppedTracks() { return stoppedTracks },
    restore() {
      if (savedNavigator) Object.defineProperty(globalThis, "navigator", savedNavigator)
      else delete globalThis.navigator
      if (savedMediaRecorder) Object.defineProperty(globalThis, "MediaRecorder", savedMediaRecorder)
      else delete globalThis.MediaRecorder
    },
  }
}

async function renderVoiceHook(initialProps) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.window ??= globalThis
  globalThis.HTMLIFrameElement ??= class {}
  const { createElement, act } = await import("react")
  const { createRoot } = await import("react-dom/client")
  const { useVoiceNote } = await import("../dist/use-voice-note.js")
  const container = { nodeType: 1, nodeName: "DIV", tagName: "DIV", addEventListener() {}, removeEventListener() {}, ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} } }
  let controller
  function Probe(props) {
    controller = useVoiceNote(props)
    return null
  }
  const root = createRoot(container)
  await act(async () => { root.render(createElement(Probe, initialProps)) })
  return {
    get current() { return controller },
    act,
    rerender: async nextProps => { await act(async () => { root.render(createElement(Probe, nextProps)) }) },
    unmount: async () => { await act(async () => { root.unmount() }) },
  }
}

test("final upload retry: failure -> retry -> second failure -> success gives one onFinal and one onEnd", async () => {
  const media = installFakeMedia()
  try {
    let finalAttempts = 0
    const uploadedSizes = []
    const fetcher = async (url, init) => {
      if (url.endsWith("/health")) return Response.json(HEALTH)
      if (init.body.get("interim") === "false") {
        finalAttempts++
        const audio = init.body.get("audio")
        uploadedSizes.push(audio.size)
        if (finalAttempts === 1) throw new TypeError("fetch failed")
        if (finalAttempts === 2) return new Response("error", { status: 500 })
        return Response.json({ text: "Recovered recording.", rawText: "Recovered recording.", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 2500, inferenceMs: 40, model: "m" })
      }
      return Response.json({ text: "interim", rawText: "interim", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 100, inferenceMs: 10, model: "m" })
    }
    const events = []
    const provider = createLocalVoiceProvider({ fetcher, interimIntervalMs: 60000 })
    const session = provider.startCapture({
      onStarted: () => events.push({ type: "started" }),
      onFinal: result => events.push({ type: "final", text: result.text }),
      onError: error => events.push({ type: "error", error }),
      onEnd: () => events.push({ type: "end" }),
    })
    await flushMany()
    assert.equal(media.recorders.length, 1)
    media.recorders[0].emitChunk(4096)
    media.recorders[0].emitChunk(4096)
    session.stop()
    await flushMany()

    // First failure: microphone already released, blob retained, no onEnd yet.
    assert.equal(media.stoppedTracks, 1)
    assert.equal(events.filter(e => e.type === "end").length, 0)
    const firstErr = events.find(e => e.type === "error")?.error
    assert.ok(firstErr)
    assert.equal(firstErr.code, "server-unreachable")
    assert.equal(firstErr.message, "The local voice server stopped answering. Your recording is kept. Start the server, then try again.")
    assert.equal(firstErr.recoverable, true)
    assert.equal(firstErr.retry, "upload")
    assert.ok(firstErr.audio instanceof Blob)
    assert.equal(firstErr.audio.size, 8192)

    // First retry -> HTTP 500 (second failure), still recoverable and no onEnd.
    session.resume()
    await flushMany()
    assert.equal(finalAttempts, 2)
    assert.equal(events.filter(e => e.type === "error").length, 2)
    assert.equal(events.filter(e => e.type === "end").length, 0)
    const secondErr = events.filter(e => e.type === "error")[1].error
    assert.equal(secondErr.code, "transcription-failed")
    assert.equal(secondErr.recoverable, true)
    assert.equal(secondErr.retry, "upload")
    assert.equal(secondErr.audio.size, 8192)

    // Second retry -> success! Exactly one onFinal and one onEnd.
    session.resume()
    // Calling resume() twice concurrently must only send once.
    session.resume()
    await flushMany()
    assert.equal(finalAttempts, 3)
    assert.deepEqual(uploadedSizes, [8192, 8192, 8192])
    assert.deepEqual(events.filter(e => e.type === "final"), [{ type: "final", text: "Recovered recording." }])
    assert.equal(events.filter(e => e.type === "end").length, 1)

    // Calling resume() after success is a no-op.
    session.resume()
    await flushMany()
    assert.equal(finalAttempts, 3)
  } finally {
    media.restore()
  }
})

test("final upload failures: HTTP 500, HTTP 503 past 90s loading limit, and bad JSON all keep audio recoverable", async t => {
  const cases = [
    {
      name: "HTTP 500",
      responder: async () => new Response("server down", { status: 500 }),
      ticks: 0,
      expectedCode: "transcription-failed",
    },
    {
      name: "HTTP 503 past 90s limit",
      responder: async () => new Response("loading", { status: 503 }),
      ticks: 70, // 70 * 1500ms = 105s > 90s
      expectedCode: "transcription-failed",
    },
    {
      name: "bad JSON",
      responder: async () => new Response("{not-json", { status: 200, headers: { "content-type": "application/json" } }),
      ticks: 0,
      expectedCode: "transcription-failed",
    },
  ]

  for (const scenario of cases) {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] })
    const media = installFakeMedia()
    try {
      const events = []
      const provider = createLocalVoiceProvider({
        interimIntervalMs: 60000,
        fetcher: async (url, init) => {
          if (url.endsWith("/health")) return Response.json(HEALTH)
          if (init.body.get("interim") === "false") return scenario.responder()
          return Response.json({ text: "", rawText: "", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 0, inferenceMs: 0, model: "m" })
        },
      })
      const session = provider.startCapture({
        onFinal: result => events.push({ type: "final", result }),
        onError: error => events.push({ type: "error", error }),
        onEnd: () => events.push({ type: "end" }),
      })
      await flushMany()
      media.recorders[0].emitChunk(3000)
      session.stop()
      await flushMany()
      for (let i = 0; i < scenario.ticks; i++) {
        t.mock.timers.tick(1500)
        await flushMany(4)
      }
      const err = events.find(e => e.type === "error")?.error
      assert.ok(err, `${scenario.name}: should emit error`)
      assert.equal(err.code, scenario.expectedCode, scenario.name)
      assert.equal(err.recoverable, true, scenario.name)
      assert.equal(err.retry, "upload", scenario.name)
      assert.ok(err.audio instanceof Blob && err.audio.size === 3000, `${scenario.name}: keeps blob`)
      assert.equal(events.filter(e => e.type === "end").length, 0, `${scenario.name}: session stays open`)
      session.abort()
    } finally {
      media.restore()
      t.mock.timers.reset()
    }
  }
})

test("abort in each phase stops requests, drops audio, and emits no late callbacks", async () => {
  // 1. Abort during recording (after a live window rotated)
  {
    const media = installFakeMedia()
    try {
      const events = []
      const provider = createLocalVoiceProvider({
        interimIntervalMs: 60000,
        interimWindowMs: 5000,
        fetcher: async url => url.endsWith("/health")
          ? Response.json(HEALTH)
          : Response.json({ text: "x", rawText: "x", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 1, inferenceMs: 1, model: "m" }),
      })
      const session = provider.startCapture({
        onFinal: () => events.push("final"),
        onError: () => events.push("error"),
        onEnd: () => events.push("end"),
      })
      await flushMany()
      media.recorders[0].emitChunk(2000)
      session.abort()
      await flushMany()
      assert.equal(media.stoppedTracks, 1)
      assert.equal(media.recorders[0].ondataavailable, null)
      assert.equal(media.recorders[0].onstop, null)
      assert.equal(media.recorders[0].onerror, null)
      assert.deepEqual(events, [])
    } finally {
      media.restore()
    }
  }

  // 2. Abort during in-flight retry upload cancels the fetch signal and drops audio
  {
    const media = installFakeMedia()
    try {
      let attempt = 0
      let retrySignal = null
      const events = []
      const provider = createLocalVoiceProvider({
        interimIntervalMs: 60000,
        fetcher: async (url, init) => {
          if (url.endsWith("/health")) return Response.json(HEALTH)
          attempt++
          if (attempt === 1) throw new TypeError("fetch failed")
          retrySignal = init.signal
          return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }))
        },
      })
      const session = provider.startCapture({
        onFinal: () => events.push("final"),
        onError: error => events.push(`error:${error.code}`),
        onEnd: () => events.push("end"),
      })
      await flushMany()
      media.recorders[0].emitChunk(2048)
      session.stop()
      await flushMany()
      assert.deepEqual(events, ["error:server-unreachable"])

      session.resume()
      await flushMany()
      assert.ok(retrySignal)
      assert.equal(retrySignal.aborted, false)
      session.abort()
      await flushMany()
      assert.equal(retrySignal.aborted, true)
      assert.deepEqual(events, ["error:server-unreachable"])
      // Resume after abort is a no-op
      session.resume()
      await flushMany()
      assert.equal(attempt, 2)
    } finally {
      media.restore()
    }
  }

  // 3. asDictationProvider aborts on final error and reports error once
  {
    const media = installFakeMedia()
    try {
      const events = []
      const provider = createLocalVoiceProvider({
        interimIntervalMs: 60000,
        fetcher: async url => {
          if (url.endsWith("/health")) return Response.json(HEALTH)
          throw new TypeError("fetch failed")
        },
      })
      const dictation = provider.asDictationProvider()
      const session = dictation({
        onTranscript: text => events.push(`t:${text}`),
        onError: () => events.push("error"),
        onEnd: () => events.push("end"),
      })
      await flushMany()
      media.recorders[0].emitChunk(1024)
      session.stop()
      await flushMany()
      assert.deepEqual(events, ["error"])
    } finally {
      media.restore()
    }
  }
})

test("rolling live windows: 25 simulated minutes stay linear, keep single mic request, and clean up all recorders", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] })
  const media = installFakeMedia({ secondMode: "no-onstop" })
  try {
    let interimBytes = 0
    let interimUploads = 0
    const provider = createLocalVoiceProvider({
      interimIntervalMs: 1600,
      interimWindowMs: 20_000,
      fetcher: async (url, init) => {
        if (url.endsWith("/health")) return Response.json(HEALTH)
        const audio = init.body.get("audio")
        if (init.body.get("interim") === "true") {
          interimBytes += audio.size
          interimUploads++
        }
        return Response.json({ text: "spoken", rawText: "spoken", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 100, inferenceMs: 1, model: "m" })
      },
    })
    const session = provider.startCapture({
      onFinal: () => {},
      onError: error => { throw new Error(error.message) },
    })
    await flushMany()
    const totalChunks = 25 * 240 // 25 minutes at 250 ms slices
    for (let i = 0; i < totalChunks; i++) {
      // Main recorder gets every chunk; latest live recorder (if active) gets chunks after window 0.
      media.recorders[0].emitChunk(2000)
      if (media.recorders.length > 1) {
        media.recorders[media.recorders.length - 1].emitChunk(2000)
      }
      t.mock.timers.tick(250)
      if (i % 2 === 1) await flushMany(2)
    }
    const uploadedMB = interimBytes / 1e6
    assert.ok(uploadedMB <= 100, `25-minute live uploads ${uploadedMB.toFixed(1)} MB should stay <= 100 MB`)
    assert.equal(media.getUserMediaCalls, 1, "must never request microphone a second time")
    assert.ok(media.recorders.length >= 70, `expected rolling live recorders across 25 min, got ${media.recorders.length}`)
    assert.ok(interimUploads > 500)

    session.abort()
    await flushMany()
    assert.equal(media.stoppedTracks, 1)
    for (const rec of media.recorders) {
      assert.equal(rec.ondataavailable, null)
      assert.equal(rec.onstop, null)
      assert.equal(rec.onerror, null)
    }
  } finally {
    media.restore()
    t.mock.timers.reset()
  }
})

test("rolling live windows: second recorder throwing in constructor, start, or stop keeps main recording intact", async t => {
  for (const secondMode of ["ctor-throws", "start-throws", "stop-throws"]) {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] })
    const media = installFakeMedia({ secondMode })
    try {
      const interims = []
      let finalResult = null
      let finalBytes = 0
      const provider = createLocalVoiceProvider({
        interimIntervalMs: 1000,
        interimWindowMs: 5000,
        fetcher: async (url, init) => {
          if (url.endsWith("/health")) return Response.json(HEALTH)
          const audio = init.body.get("audio")
          if (init.body.get("interim") === "false") {
            finalBytes = audio.size
            return Response.json({ text: "complete final transcript", rawText: "complete final transcript", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 12000, inferenceMs: 20, model: "m" })
          }
          return Response.json({ text: "live words", rawText: "live words", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 1000, inferenceMs: 10, model: "m" })
        },
      })
      const session = provider.startCapture({
        onInterim: text => interims.push(text),
        onFinal: result => { finalResult = result },
        onError: error => { throw new Error(`${secondMode}: unexpected error ${error.message}`) },
      })
      await flushMany()
      // Simulate 12 seconds (crosses 2 window rotations at 5s and 10s so stop-throws triggers too)
      for (let i = 0; i < 48; i++) {
        media.recorders[0].emitChunk(1000)
        if (media.recorders.length > 1) {
          const latest = media.recorders[media.recorders.length - 1]
          if (latest.state === "recording") latest.emitChunk(1000)
        }
        t.mock.timers.tick(250)
        await flushMany(2)
      }
      assert.ok(interims.length >= 1, `${secondMode}: first window produced live text`)
      session.stop()
      await flushMany()
      assert.equal(finalResult?.text, "complete final transcript", `${secondMode}: final transcript must be complete`)
      assert.equal(finalBytes, 48 * 1000, `${secondMode}: main recorder captured all 48 chunks`)
    } finally {
      media.restore()
      t.mock.timers.reset()
    }
  }
})

test("rolling live windows: preserves window text order on late closed-window answer and caps pending windows at 2 with ellipsis gap", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] })
  const media = installFakeMedia()
  try {
    const interims = []
    const deferredClosed = []
    let uploadIndex = 0
    const provider = createLocalVoiceProvider({
      interimIntervalMs: 60_000, // Keep live interim timer past test horizon so only closed-window uploads fire
      interimWindowMs: 5_000,
      fetcher: async (url, init) => {
        if (url.endsWith("/health")) return Response.json(HEALTH)
        if (init.body.get("interim") === "false") {
          return Response.json({ text: "exact final audio", rawText: "exact final audio", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 20000, inferenceMs: 10, model: "m" })
        }
        const id = uploadIndex++
        const deferred = Promise.withResolvers()
        deferredClosed.push({ id, signal: init.signal, resolve: deferred.resolve, reject: deferred.reject })
        init.signal.addEventListener("abort", () => deferred.reject(init.signal.reason), { once: true })
        return deferred.promise
      },
    })
    const events = []
    const session = provider.startCapture({
      onInterim: text => interims.push(text),
      onFinal: result => events.push({ final: result.text }),
      onError: error => { throw new Error(error.message) },
    })
    await flushMany()

    // Window 0 (0..5s)
    media.recorders[0].emitChunk(1000)
    t.mock.timers.tick(5000)
    await flushMany()
    assert.equal(deferredClosed.length, 1, "window 0 closed upload started")

    // Window 1 (5..10s)
    media.recorders[media.recorders.length - 1].emitChunk(1000)
    t.mock.timers.tick(5000)
    await flushMany()
    assert.equal(deferredClosed.length, 2, "window 1 closed upload started")

    // Resolve window 1 BEFORE window 0 (late answer for window 0!)
    deferredClosed[1].resolve(Response.json({ text: "SECOND", rawText: "SECOND", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 5000, inferenceMs: 1, model: "m" }))
    await flushMany()
    assert.equal(interims.at(-1), "SECOND")

    deferredClosed[0].resolve(Response.json({ text: "FIRST", rawText: "FIRST", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 5000, inferenceMs: 1, model: "m" }))
    await flushMany()
    assert.equal(interims.at(-1), "FIRST SECOND", "late window 0 must land before window 1")

    // Now test the 2-pending-window cap: let windows 2, 3, 4 close without resolving.
    for (let w = 0; w < 3; w++) {
      media.recorders[media.recorders.length - 1].emitChunk(1000)
      t.mock.timers.tick(5000)
      await flushMany()
    }
    assert.equal(deferredClosed.length, 5)
    assert.equal(deferredClosed[2].signal.aborted, true, "oldest of 3 pending closed windows is aborted")
    assert.equal(deferredClosed[3].signal.aborted, false)
    assert.equal(deferredClosed[4].signal.aborted, false)
    assert.equal(interims.at(-1), "FIRST SECOND …", "evicted oldest window shows ellipsis in live text")

    // Final upload still has the complete audio with no ellipsis.
    session.stop()
    await flushMany()
    assert.deepEqual(events, [{ final: "exact final audio" }])
  } finally {
    media.restore()
    t.mock.timers.reset()
  }
})

test("useVoiceNote: retry upload goes to finishing without clock, survives panel close/reopen, blocks new recording, and drops audio on discard or noteId switch", async () => {
  const media = installFakeMedia()
  try {
    let finalAttempts = 0
    const provider = createLocalVoiceProvider({
      interimIntervalMs: 60000,
      fetcher: async (url, init) => {
        if (url.endsWith("/health")) return Response.json(HEALTH)
        if (init.body.get("interim") === "false") {
          finalAttempts++
          if (finalAttempts === 1) throw new TypeError("fetch failed")
          return Response.json({ text: "Retried text works.", rawText: "Retried text works.", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 1500, inferenceMs: 20, model: "m" })
        }
        return Response.json({ text: "", rawText: "", segments: [], language: "en", detectedLanguages: ["en"], durationMs: 0, inferenceMs: 0, model: "m" })
      },
    })
    const announcements = []
    const makeProps = noteId => ({
      noteId,
      provider,
      defaultAutoFormat: false,
      onInsertFormatted: () => ["f1"],
      onInsertRaw: () => ["r1"],
      onAnnounce: msg => announcements.push(msg),
    })
    const hook = await renderVoiceHook(makeProps("note-1"))

    await hook.act(async () => {
      hook.current.startRecording()
      await flushMany()
    })
    assert.equal(hook.current.phase, "recording")

    media.recorders[0].emitChunk(4096)
    await hook.act(async () => {
      hook.current.stopRecording()
      await flushMany()
    })
    assert.equal(hook.current.phase, "error")
    assert.equal(hook.current.error?.retry, "upload")
    assert.ok(hook.current.error?.audio instanceof Blob)

    // startRecording while a recording waits refuses and announces clearly.
    await hook.act(async () => {
      hook.current.startRecording()
      await flushMany()
    })
    assert.equal(hook.current.phase, "error")
    assert.equal(announcements.at(-1), "Your last recording is not transcribed yet. Try again or discard it.")
    assert.equal(media.recorders.length, 1, "no new capture started")

    // Closing and reopening the panel keeps the pending upload session alive.
    await hook.act(async () => { hook.current.close() })
    assert.equal(hook.current.isOpen, false)
    assert.equal(hook.current.phase, "error")
    assert.ok(hook.current.error?.audio instanceof Blob)
    await hook.act(async () => { hook.current.open() })
    assert.equal(hook.current.isOpen, true)

    // resumeRecording goes to finishing (not recording), starts no clock, announces, and completes.
    const elapsedBefore = hook.current.elapsedMs
    await hook.act(async () => {
      hook.current.resumeRecording()
    })
    assert.equal(announcements.includes("Transcribing your recording again."), true)
    await hook.act(async () => { await flushMany() })
    assert.equal(hook.current.phase, "review")
    assert.equal(hook.current.rawOriginal, "Retried text works.")
    assert.equal(hook.current.elapsedMs, elapsedBefore)

    // Verify noteId switch drops pending retry audio.
    finalAttempts = 0 // Next final upload fails again
    await hook.act(async () => {
      hook.current.discardDraft()
      hook.current.startRecording()
      await flushMany()
    })
    media.recorders[media.recorders.length - 1].emitChunk(2048)
    await hook.act(async () => {
      hook.current.stopRecording()
      await flushMany()
    })
    assert.equal(hook.current.phase, "error")
    assert.ok(hook.current.error?.audio instanceof Blob)

    await hook.rerender(makeProps("note-2"))
    assert.equal(hook.current.phase, "idle")
    assert.equal(hook.current.error, null)

    await hook.unmount()
  } finally {
    media.restore()
  }
})

test("useVoiceNote toggleRecordMode passes expected and announces when edited blocks are kept", async () => {
  const announcements = []
  let receivedContext = null
  const record = {
    id: "rec-1",
    createdAt: Date.now(),
    rawTranscript: "um ship on friday",
    detectedLanguages: ["en"],
    isMixedLanguage: false,
    formattedBlocks: [{ id: "1", type: "paragraph", text: "Ship on Friday." }],
    corrections: [],
    engine: "local",
    insertedBlockIds: ["f-1"],
    formattedBlockIds: ["f-1"],
    activeMode: "formatted",
  }
  const hook = await renderVoiceHook({
    noteId: "note-toggle",
    initialRecords: [record],
    hasBlock: id => id === "f-1",
    onInsertFormatted: () => ["f-new"],
    onInsertRaw: () => ["r-new"],
    onReplaceBlocks: (ids, _next, context) => {
      receivedContext = context
      return { blockIds: ["r-1"], keptBlockIds: ids }
    },
    onAnnounce: msg => announcements.push(msg),
  })
  let outcome
  await hook.act(async () => {
    outcome = hook.current.toggleRecordMode("rec-1")
  })
  assert.equal(outcome, "inserted-copy")
  assert.deepEqual(receivedContext, { expected: record.formattedBlocks })
  assert.equal(
    announcements.at(-1),
    "You edited this text, so your version stays. The other version was added below it. Use Undo to remove it.",
  )
  await hook.unmount()
})
