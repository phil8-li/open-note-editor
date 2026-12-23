import type {
  DictationProvider,
  DictationSession,
  VoiceCaptureCallbacks,
  VoiceCaptureError,
  VoiceCaptureOptions,
  VoiceCaptureSession,
  VoiceDetectedLanguage,
  VoiceEngineStatus,
  VoiceFormatter,
  VoiceLanguageMode,
  VoiceProvider,
  VoiceServerHealth,
  VoiceTranscriptSegment,
  VoiceTranscriptionResult,
} from "./voice.ts"
import { formatVoiceTranscript } from "./voice-format.ts"
import { detectVoiceLanguages } from "./voice-languages.ts"
import { baseUrl, checkLocalVoiceServerHealth, resolveFetch, text } from "./voice-health.ts"
export { checkLocalVoiceServer, checkLocalVoiceServerHealth, DEFAULT_LOCAL_VOICE_SERVER_URL } from "./voice-health.ts"

/**
 * Browser adapter for the local open-source voice server (`npm run voice:server`,
 * MLX Qwen3-ASR + a local formatter LLM on 127.0.0.1). Every browser API is used
 * inside functions behind feature checks, so importing this module is safe in
 * Node, workers and server rendering.
 */

export type LocalVoiceProviderOptions = {
  serverUrl?: string
  fetcher?: typeof fetch
  /** Used when the local server is not running or its speech model failed to load. */
  fallbackDictation?: DictationProvider
  /** How often the active live window is transcribed for interim text. Default 1600 ms. */
  interimIntervalMs?: number
  /**
   * Rolling live window duration in ms. Default 20 000 ms, minimum 5 000 ms, capped below 2^31 ms.
   * Non-finite values fall back to the default. Each `onInterim(text, result)` passes the full
   * transcript so far as `text`, while `result` covers only the window that just finished transcribing.
   */
  interimWindowMs?: number
  language?: VoiceLanguageMode
  hotwords?: readonly string[]
  /**
   * How long to wait for the microphone (permission prompt included) before the take fails
   * with a clear message. Default 30 000 ms. `stop()` before the microphone opens ends the
   * take at once with an empty transcript.
   */
  micTimeoutMs?: number
  /** How the fallback recognizer treats audio, for an honest engine label. Default "browser-managed". */
  fallbackKind?: "browser-on-device" | "browser-managed"
}

type ServerErrorCode = "server-unreachable" | "transcription-failed"

/** Failure of a local voice server request. `loading` is true while the speech model warms up (HTTP 503). */
export class LocalVoiceServerError extends Error {
  readonly code: ServerErrorCode
  readonly status?: number
  readonly loading: boolean
  constructor(code: ServerErrorCode, message: string, options: { status?: number; loading?: boolean; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = "LocalVoiceServerError"
    this.code = code
    this.status = options.status
    this.loading = options.loading ?? false
  }
}

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0)
const abortReason = (signal: AbortSignal) => signal.reason ?? new DOMException("The operation was aborted.", "AbortError")

function readLanguage(value: unknown): "en" | "zh" | "mixed" | undefined {
  return value === "en" || value === "zh" || value === "mixed" ? value : undefined
}

function readTranscription(value: unknown, durationFallback = 0): VoiceTranscriptionResult {
  if (!value || typeof value !== "object") throw new LocalVoiceServerError("transcription-failed", "The voice server sent an unreadable transcript.")
  const record = value as Record<string, unknown>
  const spoken = text(record.text)
  const rawText = text(record.rawText, spoken)
  const segments: VoiceTranscriptSegment[] = Array.isArray(record.segments)
    ? record.segments.flatMap((entry): VoiceTranscriptSegment[] => {
      if (!entry || typeof entry !== "object") return []
      const segment = entry as Record<string, unknown>
      if (typeof segment.text !== "string") return []
      return [{ start: count(segment.start), end: count(segment.end), text: segment.text, language: readLanguage(segment.language) ?? "en" }]
    })
    : []
  const claimed = Array.isArray(record.detectedLanguages) ? record.detectedLanguages : []
  let detectedLanguages: VoiceDetectedLanguage[] = (["en", "zh"] as const).filter(language => claimed.includes(language))
  const detected = detectVoiceLanguages(rawText || spoken)
  if (!detectedLanguages.length) detectedLanguages = detected.detectedLanguages
  const language = readLanguage(record.language) ?? (detectedLanguages.length === 2 ? "mixed" : detectedLanguages[0] ?? "en")
  return {
    text: spoken || rawText,
    rawText,
    segments,
    language,
    detectedLanguages,
    durationMs: Math.round(count(record.durationMs) || durationFallback),
    inferenceMs: Math.round(count(record.inferenceMs)),
    ...(typeof record.rtf === "number" && Number.isFinite(record.rtf) ? { rtf: record.rtf } : {}),
    model: text(record.model, "unknown"),
  }
}

function fileName(type: string) {
  if (/mp4|m4a|aac/u.test(type)) return "audio.mp4"
  if (/ogg/u.test(type)) return "audio.ogg"
  if (/wav/u.test(type)) return "audio.wav"
  if (/mpeg|mp3/u.test(type)) return "audio.mp3"
  if (/flac/u.test(type)) return "audio.flac"
  return "audio.webm"
}

/**
 * Transcribe recorded, uploaded or sample audio with the local server
 * (`POST /transcribe`, multipart). EN, ZH and code-switched speech are
 * recognized together when `language` is "auto".
 */
export async function transcribeAudioBlob(audio: Blob, options: {
  serverUrl?: string
  language?: VoiceLanguageMode
  interim?: boolean
  hotwords?: readonly string[]
  fetcher?: typeof fetch
  signal?: AbortSignal
} = {}): Promise<VoiceTranscriptionResult> {
  const fetcher = resolveFetch(options.fetcher)
  if (!fetcher) throw new LocalVoiceServerError("server-unreachable", "This environment cannot reach the local voice server.")
  if (options.signal?.aborted) throw abortReason(options.signal)
  const form = new FormData()
  form.append("audio", audio, fileName(audio.type))
  form.append("language", options.language ?? "auto")
  form.append("interim", options.interim ? "true" : "false")
  const hotwords = (options.hotwords ?? []).map(word => word.trim()).filter(Boolean)
  if (hotwords.length) form.append("hotwords", JSON.stringify(hotwords))
  let response: Response
  try {
    response = await fetcher(`${baseUrl(options.serverUrl)}/transcribe`, { method: "POST", body: form, signal: options.signal })
  } catch (error) {
    if (options.signal?.aborted) throw abortReason(options.signal)
    throw new LocalVoiceServerError("server-unreachable", "Could not reach the local voice server.", { cause: error })
  }
  if (response.status === 503) {
    throw new LocalVoiceServerError("transcription-failed", "The local speech model is still loading.", { status: 503, loading: true })
  }
  if (!response.ok) {
    throw new LocalVoiceServerError("transcription-failed", `The local voice server could not transcribe the audio (HTTP ${response.status}).`, { status: response.status })
  }
  let body: unknown
  try { body = await response.json() } catch (error) {
    throw new LocalVoiceServerError("transcription-failed", "The voice server sent an unreadable transcript.", { cause: error })
  }
  return readTranscription(body)
}

/** A formatter bound to one server. Falls back to the local heuristic formatter when the server is unavailable. */
export function createLocalVoiceFormatter(server?: string | { serverUrl?: string; fetcher?: typeof fetch; timeoutMs?: number }): VoiceFormatter {
  const settings = typeof server === "string" || server === undefined ? { serverUrl: server } : server
  return (request, signal) => formatVoiceTranscript(request, { ...settings, serverUrl: baseUrl(settings.serverUrl), signal })
}

// --- Metering --------------------------------------------------------------------

/** Perceptual 0..1 loudness of time-domain samples (-1..1): RMS with a gentle curve so speech fills the meter. */
export function measureVoiceLevel(samples: ArrayLike<number>): number {
  if (!samples.length) return 0
  let sum = 0
  for (let index = 0; index < samples.length; index++) sum += samples[index] * samples[index]
  const rms = Math.sqrt(sum / samples.length)
  return Math.min(1, Math.pow(rms * 4.2, 0.72))
}

/** `count` log-spaced 0..1 band energies (80 Hz to 8 kHz) from analyser byte frequency data. */
export function measureVoiceBands(spectrum: ArrayLike<number>, sampleRate: number, count = 20): number[] {
  const bins = spectrum.length
  if (!bins || count < 1) return []
  const nyquist = sampleRate / 2
  const low = 80
  const high = Math.min(8000, nyquist)
  const bands: number[] = []
  for (let band = 0; band < count; band++) {
    const from = low * Math.pow(high / low, band / count)
    const to = low * Math.pow(high / low, (band + 1) / count)
    const start = Math.max(0, Math.floor((from / nyquist) * bins))
    const end = Math.min(bins, Math.max(start + 1, Math.ceil((to / nyquist) * bins)))
    let sum = 0
    for (let index = start; index < end; index++) sum += spectrum[index]
    bands.push(Math.min(1, sum / (end - start) / 255))
  }
  return bands
}

// --- Provider --------------------------------------------------------------------

function shortModel(model: string) {
  const name = model.split("/").at(-1) ?? model
  return name.replace(/-(?:\d+bit|fp16|bf16|mlx|asr-fp16)$/iu, "") || name
}

function micError(error: unknown): VoiceCaptureError {
  const name = (error as { name?: string } | undefined)?.name ?? ""
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return { code: "permission-denied", message: "Microphone access is blocked. Allow microphone access in browser settings, or try a demo sample." }
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
    return { code: "no-microphone", message: "No microphone found. Connect an input device and try again." }
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return { code: "no-microphone", message: "The microphone is in use by another app. Close it and try again." }
  }
  return { code: "unsupported", message: "This browser cannot record audio here." }
}

const MIC_TIMEOUT = Symbol("microphone timeout")

function pickMimeType() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return ""
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find(type => MediaRecorder.isTypeSupported(type)) ?? ""
}

function textResult(spoken: string, durationMs: number, model: string): VoiceTranscriptionResult {
  const { detectedLanguages, language } = detectVoiceLanguages(spoken)
  return { text: spoken, rawText: spoken, segments: [], language, detectedLanguages, durationMs, inferenceMs: 0, model }
}

/**
 * Microphone capture through the local voice server: MediaRecorder (WebM/Opus,
 * MP4 or Ogg), a 60 ms AnalyserNode meter (`onLevel` with level and bands),
 * periodic `interim=true` uploads for live text, and one final full-audio
 * upload on stop for the most accurate EN + ZH transcript. When the server is
 * offline, `fallbackDictation` (for example browser speech) takes over.
 * `abort()` releases the microphone, audio graph, timers and requests at once.
 */
export function createLocalVoiceProvider(options: LocalVoiceProviderOptions = {}): VoiceProvider {
  const serverUrl = baseUrl(options.serverUrl)
  const fetcher = options.fetcher
  let cached: { at: number; health: VoiceServerHealth | null } | undefined

  const readServer = async (signal?: AbortSignal) => {
    const health = await checkLocalVoiceServerHealth(serverUrl, { fetcher, signal, timeoutMs: 1500 })
    cached = { at: Date.now(), health }
    return health
  }

  const fallbackStatus = (error?: string): VoiceEngineStatus => options.fallbackDictation
    ? { kind: options.fallbackKind ?? "browser-managed", label: options.fallbackKind === "browser-on-device" ? "On-device · Browser" : "Browser speech", ...(error ? { error } : {}) }
    : { kind: "offline", label: "Speech engine offline", error: error ?? "Start the local voice server with npm run voice:server." }

  const statusFrom = (health: VoiceServerHealth | null): VoiceEngineStatus => {
    if (!health) return fallbackStatus()
    const formatter = { formatterMode: health.formatter.mode, formatterModel: health.formatter.model }
    if (health.asr.ready) return { kind: "local-mlx", label: `Local · ${shortModel(health.asr.model)}`, model: health.asr.model, ...formatter }
    if (health.asr.loading) return { kind: "local-mlx", label: "Loading model", model: health.asr.model, loading: true, ...formatter }
    return { ...fallbackStatus(health.asr.error ?? "The local speech model did not load."), ...formatter }
  }

  const startCapture = (callbacks: VoiceCaptureCallbacks, captureOptions: VoiceCaptureOptions = {}): VoiceCaptureSession => {
    const language = captureOptions.language ?? options.language ?? "auto"
    const hotwords = captureOptions.hotwords ?? options.hotwords
    const MAX_TIMEOUT_MS = 2_147_483_647
    const rawInterval = captureOptions.interimIntervalMs ?? options.interimIntervalMs
    const interval = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(600, typeof rawInterval === "number" && Number.isFinite(rawInterval) ? rawInterval : 1600),
    )
    const rawWindowMs = options.interimWindowMs
    const windowMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(5_000, typeof rawWindowMs === "number" && Number.isFinite(rawWindowMs) ? rawWindowMs : 20_000),
    )
    const rawMicTimeout = options.micTimeoutMs
    const micTimeoutMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(1, typeof rawMicTimeout === "number" && Number.isFinite(rawMicTimeout) ? rawMicTimeout : 30_000),
    )
    const MAX_PENDING_CLOSED_WINDOWS = 2
    const LIVE_STOP_TIMEOUT_MS = 1_000
    const controllers = new Set<AbortController>()
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const chunks: Blob[] = []
    let aborted = false
    let ended = false
    let finalizing = false
    let uploadingFinal = false
    let stopRequested = false
    let recording = false
    let liveDisabled = false
    let startedAt = Date.now()
    let stream: MediaStream | undefined
    let audioContext: AudioContext | undefined
    let meter: ReturnType<typeof setInterval> | undefined
    let recorder: MediaRecorder | undefined
    let fallback: DictationSession | undefined
    let pendingAudio: { blob: Blob; durationMs: number } | undefined
    let mimeType = ""

    type LiveWindow = {
      id: number
      chunks: Blob[]
      recorder?: MediaRecorder
      seen: number
      text: string
      sequence: number
      delivered: number
      activeController?: AbortController
    }
    type ClosedWindowSlot = {
      id: number
      status: "pending" | "done" | "gap"
      text: string
      controller?: AbortController
      chunks?: Blob[]
    }

    let windowSeq = 0
    let activeWindow: LiveWindow = { id: 0, chunks: [], seen: 0, text: "", sequence: 0, delivered: 0 }
    const closedSlots: ClosedWindowSlot[] = []
    const liveStopping = new Set<MediaRecorder>()
    let interimTimer: ReturnType<typeof setTimeout> | undefined
    let windowTimer: ReturnType<typeof setTimeout> | undefined

    const later = (run: () => void, ms: number) => {
      const timer = setTimeout(() => { timers.delete(timer); run() }, ms)
      timers.add(timer)
      return timer
    }
    const clearTimer = (timer: ReturnType<typeof setTimeout> | undefined) => {
      if (timer === undefined) return
      clearTimeout(timer)
      timers.delete(timer)
    }
    const teardownRecorder = (target: MediaRecorder | undefined) => {
      if (!target) return
      target.ondataavailable = null
      target.onstop = null
      target.onerror = null
      if (target.state !== "inactive") {
        try { target.stop() } catch { /* Already stopped. */ }
      }
    }
    const stopAllLiveRecorders = () => {
      clearTimer(interimTimer)
      interimTimer = undefined
      clearTimer(windowTimer)
      windowTimer = undefined
      teardownRecorder(activeWindow.recorder)
      activeWindow.recorder = undefined
      liveStopping.forEach(live => teardownRecorder(live))
      liveStopping.clear()
      closedSlots.forEach(slot => {
        slot.chunks = undefined
        slot.controller = undefined
      })
    }
    const release = () => {
      recording = false
      stopAllLiveRecorders()
      if (meter) clearInterval(meter)
      meter = undefined
      timers.forEach(timer => clearTimeout(timer))
      timers.clear()
      stream?.getTracks().forEach(track => track.stop())
      stream = undefined
      const context = audioContext
      audioContext = undefined
      if (context && context.state !== "closed") void context.close().catch(() => {})
    }
    const finish = () => {
      if (ended) return
      ended = true
      pendingAudio = undefined
      release()
      callbacks.onEnd?.()
    }
    const fail = (error: VoiceCaptureError) => {
      if (aborted || ended) return
      stopAllLiveRecorders()
      controllers.forEach(controller => controller.abort())
      controllers.clear()
      teardownRecorder(recorder)
      callbacks.onError(error)
      finish()
    }

    const composeLiveTranscript = () => {
      const parts: string[] = []
      for (const slot of closedSlots) {
        if (slot.status === "gap") parts.push("…")
        else if (slot.text) parts.push(slot.text)
      }
      if (activeWindow.text) parts.push(activeWindow.text)
      return parts.join(" ")
    }

    const emitInterim = (result?: Partial<VoiceTranscriptionResult>) => {
      if (aborted || ended || !recording) return
      const spoken = composeLiveTranscript()
      if (!spoken) return
      callbacks.onInterim?.(spoken, result)
    }

    const startMeter = (source: MediaStream) => {
      const Context = globalThis.AudioContext ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Context || !callbacks.onLevel) return
      try {
        const context = new Context()
        audioContext = context
        void context.resume?.().catch(() => {})
        const analyser = context.createAnalyser()
        analyser.fftSize = 1024
        analyser.smoothingTimeConstant = 0.55
        context.createMediaStreamSource(source).connect(analyser)
        const samples = new Float32Array(analyser.fftSize)
        const spectrum = new Uint8Array(analyser.frequencyBinCount)
        meter = setInterval(() => {
          if (aborted || ended) return
          analyser.getFloatTimeDomainData(samples)
          analyser.getByteFrequencyData(spectrum)
          callbacks.onLevel?.(measureVoiceLevel(samples), measureVoiceBands(spectrum, context.sampleRate))
        }, 60)
      } catch { /* The meter is decoration; recording continues without it. */ }
    }

    const startFallback = (health: VoiceServerHealth | null) => {
      const dictation = options.fallbackDictation
      if (!dictation) return false
      callbacks.onEngine?.(statusFrom(health && !health.asr.ready && !health.asr.loading ? health : null))
      startedAt = Date.now()
      let latest = ""
      let fallbackStarted = false
      const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices
      const markFallbackStarted = () => {
        if (fallbackStarted || aborted || ended) return
        fallbackStarted = true
        startedAt = Date.now()
        callbacks.onStarted?.()
        // Optional level meter beside browser speech once recognition is genuinely active.
        if (callbacks.onLevel) void devices?.getUserMedia?.({ audio: true }).then(source => {
          if (aborted || ended) { source.getTracks().forEach(track => track.stop()); return }
          stream = source
          startMeter(source)
        }).catch(() => {})
      }
      try {
        fallback = dictation({
          onStart: markFallbackStarted,
          onTranscript: spoken => {
            if (aborted || ended) return
            markFallbackStarted()
            latest = spoken
            callbacks.onInterim?.(spoken)
          },
          onEnd: () => {
            if (aborted || ended) return
            callbacks.onFinal(textResult(latest, Date.now() - startedAt, "browser-speech"))
            finish()
          },
          onError: () => fail({ code: "transcription-failed", message: "Browser speech stopped. Check microphone access and try again." }),
        })
        if (aborted) fallback.abort()
        else if (stopRequested) fallback.stop()
      } catch {
        fail({ code: "unsupported", message: "Speech recognition is not available in this browser." })
      }
      return true
    }

    const uploadFinal = async (blob: Blob, durationMs: number) => {
      if (aborted || ended || uploadingFinal) return
      uploadingFinal = true
      const until = Date.now() + 90_000
      for (;;) {
        const controller = new AbortController()
        controllers.add(controller)
        try {
          const result = await transcribeAudioBlob(blob, { serverUrl, language, interim: false, hotwords, fetcher, signal: controller.signal })
          if (aborted || ended) {
            uploadingFinal = false
            return
          }
          uploadingFinal = false
          pendingAudio = undefined
          callbacks.onFinal({ ...result, durationMs: result.durationMs || durationMs })
          finish()
          return
        } catch (error) {
          if (aborted || ended) {
            uploadingFinal = false
            return
          }
          if (error instanceof LocalVoiceServerError && error.loading && Date.now() < until) {
            await new Promise<void>(resolve => { later(resolve, 1500) })
            if (aborted || ended) {
              uploadingFinal = false
              return
            }
            continue
          }
          uploadingFinal = false
          pendingAudio = { blob, durationMs }
          const unreachable = error instanceof LocalVoiceServerError && error.code === "server-unreachable"
          // Keep the session open (no onEnd) so the host can call resume() or save error.audio.
          callbacks.onError(unreachable
            ? {
                code: "server-unreachable",
                message: "The local voice server stopped answering. Your recording is kept. Start the server, then try again.",
                recoverable: true,
                retry: "upload",
                retryHint: "Start the local voice server, then try again.",
                audio: blob,
              }
            : {
                code: "transcription-failed",
                message: error instanceof Error ? error.message : "Could not transcribe the recording.",
                recoverable: true,
                retry: "upload",
                retryHint: "Try transcribing your recording again.",
                audio: blob,
              })
          return
        } finally {
          controllers.delete(controller)
        }
      }
    }

    const transcribeFinal = async () => {
      // Guard synchronously BEFORE any async upload so recorder.stop() throwing
      // plus a late onstop event can NEVER double-upload or double-fire onFinal.
      if (aborted || ended || finalizing) return
      finalizing = true
      if (recorder) {
        recorder.ondataavailable = null
        recorder.onstop = null
        recorder.onerror = null
      }
      const durationMs = Date.now() - startedAt
      const blob = new Blob(chunks, { type: mimeType || "audio/webm" })
      chunks.length = 0
      release()
      if (aborted || ended) return
      if (!blob.size) {
        callbacks.onFinal(textResult("", durationMs, "local"))
        finish()
        return
      }
      await uploadFinal(blob, durationMs)
    }

    const reserveClosedSlot = (closed: LiveWindow): ClosedWindowSlot => {
      const slot: ClosedWindowSlot = {
        id: closed.id,
        status: "pending",
        text: closed.text,
      }
      closedSlots.push(slot)
      const pending = closedSlots.filter(entry => entry.status === "pending")
      let evicted = false
      while (pending.length > MAX_PENDING_CLOSED_WINDOWS) {
        const oldest = pending.shift()!
        oldest.status = "gap"
        oldest.text = "…"
        oldest.chunks = undefined
        if (oldest.controller) {
          oldest.controller.abort()
          controllers.delete(oldest.controller)
          oldest.controller = undefined
        }
        evicted = true
      }
      if (evicted) emitInterim()
      return slot
    }

    const uploadClosedSlot = (slot: ClosedWindowSlot, closed: LiveWindow) => {
      const audioChunks = closed.chunks
      closed.chunks = []
      if (aborted || ended || !recording || liveDisabled || slot.status !== "pending") return
      if (!audioChunks.length) {
        slot.status = "done"
        return
      }
      const controller = new AbortController()
      slot.controller = controller
      controllers.add(controller)
      const blob = new Blob(audioChunks, { type: mimeType || "audio/webm" })
      void transcribeAudioBlob(blob, { serverUrl, language, interim: true, hotwords, fetcher, signal: controller.signal })
        .then(result => {
          if (aborted || ended || !recording || slot.status !== "pending") return
          slot.status = "done"
          slot.text = (result.rawText || result.text).trim()
          emitInterim(result)
        }, () => {
          // Best effort: keep whatever text was already shown for this window and free the pending slot.
          if (slot.status === "pending") slot.status = "done"
        })
        .finally(() => {
          controllers.delete(controller)
          if (slot.controller === controller) slot.controller = undefined
        })
    }

    let interimBusy = false
    const scheduleInterim = (delay: number) => {
      clearTimer(interimTimer)
      interimTimer = undefined
      if (aborted || ended || !recording || liveDisabled) return
      interimTimer = later(() => { interimTimer = undefined; void runInterim() }, delay)
    }
    const runInterim = async () => {
      if (aborted || ended || !recording || liveDisabled) return
      const win = activeWindow
      if (interimBusy || !win.chunks.length || win.chunks.length === win.seen) { scheduleInterim(interval); return }
      interimBusy = true
      win.seen = win.chunks.length
      const sequence = ++win.sequence
      const controller = new AbortController()
      win.activeController = controller
      controllers.add(controller)
      const started = Date.now()
      try {
        const result = await transcribeAudioBlob(new Blob(win.chunks, { type: mimeType || "audio/webm" }), { serverUrl, language, interim: true, hotwords, fetcher, signal: controller.signal })
        if (!aborted && !ended && recording && activeWindow === win && sequence > win.delivered) {
          win.delivered = sequence
          win.text = (result.rawText || result.text).trim()
          emitInterim(result)
        }
      } catch { /* Live text is best effort; the final upload decides. */ } finally {
        controllers.delete(controller)
        if (win.activeController === controller) win.activeController = undefined
        interimBusy = false
        if (recording && !liveDisabled) scheduleInterim(Math.max(interval, (Date.now() - started) * 1.25))
      }
    }

    const scheduleWindowRotation = () => {
      clearTimer(windowTimer)
      windowTimer = undefined
      if (aborted || ended || !recording || liveDisabled) return
      windowTimer = later(() => { windowTimer = undefined; rotateWindow() }, windowMs)
    }

    const rotateWindow = () => {
      if (aborted || ended || !recording || liveDisabled || !stream) return
      const prevWindow = activeWindow
      const nextChunks: Blob[] = []
      let nextRecorder: MediaRecorder | undefined
      try {
        try {
          nextRecorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 64_000 } : undefined)
        } catch {
          nextRecorder = new MediaRecorder(stream)
        }
        nextRecorder.ondataavailable = event => { if (event.data?.size) nextChunks.push(event.data) }
        nextRecorder.onerror = () => { /* Live recorder failure does not stop the main recording. */ }
        nextRecorder.start(250)
      } catch {
        teardownRecorder(nextRecorder)
        teardownRecorder(prevWindow.recorder)
        prevWindow.recorder = undefined
        prevWindow.chunks = []
        liveDisabled = true
        clearTimer(interimTimer)
        interimTimer = undefined
        clearTimer(windowTimer)
        windowTimer = undefined
        return
      }

      if (prevWindow.activeController) {
        prevWindow.activeController.abort()
        controllers.delete(prevWindow.activeController)
        prevWindow.activeController = undefined
      }

      const oldRecorder = prevWindow.recorder
      prevWindow.recorder = undefined
      if (!oldRecorder && recorder && recorder.state !== "inactive") {
        try { recorder.requestData() } catch { /* Some engines refuse requestData mid-recording. */ }
      }

      activeWindow = {
        id: ++windowSeq,
        chunks: nextChunks,
        recorder: nextRecorder,
        seen: 0,
        text: "",
        sequence: 0,
        delivered: 0,
      }
      scheduleWindowRotation()

      // Reserve the closed slot immediately with the text already shown so live
      // transcript updates never drop a rotated window while waiting for `onstop`.
      const slot = (prevWindow.chunks.length || oldRecorder || prevWindow.text)
        ? reserveClosedSlot(prevWindow)
        : null

      if (aborted || ended || !recording || liveDisabled) {
        teardownRecorder(oldRecorder)
        return
      }

      if (!oldRecorder) {
        if (slot) uploadClosedSlot(slot, prevWindow)
        return
      }

      liveStopping.add(oldRecorder)
      let settled = false
      let stopTimer: ReturnType<typeof setTimeout> | undefined
      const finishOld = () => {
        if (settled) return
        settled = true
        clearTimer(stopTimer)
        stopTimer = undefined
        liveStopping.delete(oldRecorder)
        oldRecorder.ondataavailable = null
        oldRecorder.onstop = null
        oldRecorder.onerror = null
        if (slot) uploadClosedSlot(slot, prevWindow)
      }
      oldRecorder.onstop = finishOld
      oldRecorder.onerror = finishOld
      stopTimer = later(finishOld, LIVE_STOP_TIMEOUT_MS)
      try { oldRecorder.requestData() } catch { /* Some engines refuse requestData while stopping. */ }
      try {
        if (oldRecorder.state !== "inactive") oldRecorder.stop()
        else finishOld()
      } catch {
        finishOld()
      }
    }

    const startRecorder = async () => {
      const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices
      if (!devices?.getUserMedia || typeof MediaRecorder === "undefined") {
        if (!startFallback(null)) fail({ code: "unsupported", message: "This browser cannot record audio here." })
        return
      }
      let source: MediaStream
      let lateReleased = false
      try {
        const request = devices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
        // A stream that opens after stop, abort or the timeout is released at once.
        void request.then(late => {
          if (!aborted && !ended) return
          lateReleased = true
          late.getTracks().forEach(track => track.stop())
        }, () => {})
        source = await Promise.race([request, new Promise<never>((_, reject) => { later(() => reject(MIC_TIMEOUT), micTimeoutMs) })])
      } catch (error) {
        if (error === MIC_TIMEOUT) {
          fail({ code: "permission-denied", message: "The microphone did not open. Answer the browser's microphone prompt or allow access in settings, then try again." })
          return
        }
        fail(micError(error))
        return
      }
      if (aborted || ended) { if (!lateReleased) source.getTracks().forEach(track => track.stop()); return }
      stream = source
      try {
        mimeType = pickMimeType()
        try {
          recorder = new MediaRecorder(source, mimeType ? { mimeType, audioBitsPerSecond: 64_000 } : undefined)
        } catch {
          recorder = new MediaRecorder(source)
        }
        mimeType = recorder.mimeType || mimeType
        activeWindow = { id: 0, chunks: [], seen: 0, text: "", sequence: 0, delivered: 0 }
        recorder.ondataavailable = event => {
          if (!event.data?.size) return
          chunks.push(event.data)
          if (activeWindow.id === 0 && !liveDisabled) activeWindow.chunks.push(event.data)
        }
        recorder.onstop = () => { void transcribeFinal() }
        recorder.onerror = () => fail({ code: "transcription-failed", message: "Recording stopped unexpectedly. Try again." })
        startedAt = Date.now()
        recorder.start(250)
      } catch {
        teardownRecorder(recorder)
        recorder = undefined
        fail({ code: "unsupported", message: "Could not start microphone recording in this browser." })
        return
      }
      recording = true
      startMeter(source)
      callbacks.onStarted?.()
      scheduleInterim(interval)
      scheduleWindowRotation()
      if (stopRequested) stopRecorder()
    }

    const stopRecorder = () => {
      // While recording, every controller belongs to an interim upload. Stop it
      // even if the recorder has become inactive but onstop is still queued.
      if (!recording) return
      recording = false
      stopAllLiveRecorders()
      controllers.forEach(controller => controller.abort())
      controllers.clear()
      if (!recorder || recorder.state === "inactive") return
      try { recorder.requestData() } catch { /* Some engines refuse requestData while stopping. */ }
      try { recorder.stop() } catch { void transcribeFinal() }
    }

    void (async () => {
      // Callbacks never fire before startCapture has returned its session.
      await Promise.resolve()
      if (aborted) return
      const fresh = cached && Date.now() - cached.at < 4000 ? cached.health : await readServer()
      if (aborted || ended) return
      const usable = Boolean(fresh && (fresh.asr.ready || fresh.asr.loading))
      if (!usable) {
        if (startFallback(fresh)) return
        fail({ code: "server-unreachable", message: fresh?.asr.error
          ? `The local speech model did not load: ${fresh.asr.error}`
          : "The local voice server is not running. Start it with npm run voice:server, or try a demo sample." })
        return
      }
      callbacks.onEngine?.(statusFrom(fresh))
      try {
        await startRecorder()
      } catch {
        fail({ code: "transcription-failed", message: "Could not start microphone recording in this browser." })
      }
    })()

    return {
      stop: () => {
        if (aborted || ended || stopRequested) return
        stopRequested = true
        if (fallback) {
          try { fallback.stop() } catch {
            fallback.abort()
            fail({ code: "transcription-failed", message: "Browser speech stopped. Check the transcript." })
          }
          return
        }
        if (!recorder) {
          // Stop came before the microphone opened (health check or an unanswered permission
          // prompt). Nothing was captured, so end the take now; a stream that opens later is
          // released at once by the ended check in startRecorder.
          callbacks.onFinal(textResult("", Date.now() - startedAt, "local"))
          finish()
          return
        }
        stopRecorder()
      },
      resume: () => {
        if (aborted || ended || uploadingFinal || !pendingAudio) return
        void uploadFinal(pendingAudio.blob, pendingAudio.durationMs)
      },
      abort: () => {
        if (aborted) return
        aborted = true
        pendingAudio = undefined
        chunks.length = 0
        controllers.forEach(controller => controller.abort())
        controllers.clear()
        try { fallback?.abort() } catch { /* Already stopped. */ }
        teardownRecorder(recorder)
        release()
      },
    }
  }

  const provider: VoiceProvider = {
    id: "local-voice",
    label: "Local speech",
    kind: "local-asr",
    supportsLongAudio: false,
    checkHealth: async signal => statusFrom(await readServer(signal)),
    startCapture,
    formatTranscript: (request, signal) => formatVoiceTranscript(request, { serverUrl, fetcher, signal }),
    asDictationProvider: captureOptions => callbacks => {
      let failed = false
      let session: VoiceCaptureSession | undefined
      session = provider.startCapture({
        onInterim: spoken => callbacks.onTranscript(spoken),
        onFinal: result => callbacks.onTranscript(result.rawText || result.text),
        onError: () => {
          failed = true
          session?.abort()
          callbacks.onError()
        },
        onEnd: () => { if (!failed) callbacks.onEnd() },
      }, captureOptions)
      return session
    },
  }
  return provider
}
