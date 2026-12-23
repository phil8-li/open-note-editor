"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { createLocalVoiceProvider } from "./local-voice-provider.ts"
import { detectVoiceLanguages, formatVoiceTranscript, formatVoiceTranscriptHeuristic, resolveVoiceRecordLiveState, summarizeVoiceCorrections } from "./voice-format.ts"
import type {
  DictationProvider,
  VoiceCaptureError,
  VoiceCaptureSession,
  VoiceCorrection,
  VoiceCorrectionBreakdown,
  VoiceDetectedLanguage,
  VoiceEngineStatus,
  VoiceFormatRequest,
  VoiceFormatResult,
  VoiceFormattedBlock,
  VoiceLanguageMode,
  VoiceLongAudioProgress,
  VoiceNoteRecord,
  VoiceProvider,
  VoiceRecordLiveState,
  VoiceTranscriptMeta,
} from "./voice.ts"

export type VoicePhase = "idle" | "connecting" | "recording" | "finishing" | "transforming" | "review" | "error"
export type VoiceReviewTab = "formatted" | "raw" | "split"
export type VoiceNoteError = {
  code: VoiceCaptureError["code"] | "format-failed" | "anchor-stale" | "insert-failed"
  message: string
  recoverable?: boolean
  retry?: "capture" | "upload"
  retryHint?: string
  retryFromSample?: number
  /** Retained final audio blob when upload fails, so the host can retry or save it. */
  audio?: Blob
}
export type VoiceLevelListener = (level: number, bands?: readonly number[]) => void
export type VoiceSampleOptions = {
  /** "stream" plays the text word by word with a voice-like meter; "instant" fills it at once. Default "stream". */
  mode?: "stream" | "instant"
  /** Playback length in stream mode. Default scales with the text, 2.4 to 6 s. */
  durationMs?: number
  /** Engine label shown while the sample plays. Default "Sample audio". */
  label?: string
  meta?: VoiceTranscriptMeta
}
export type VoiceRecordToggleResult = "replaced" | "inserted-copy" | "unavailable"

export type UseVoiceNoteOptions = {
  noteId: string
  /** When false, voice capture, timers, and opening actions are disabled and any active session aborts immediately. */
  enabled?: boolean
  provider?: VoiceProvider
  fallbackDictation?: DictationProvider
  serverUrl?: string
  initialRecords?: readonly VoiceNoteRecord[]
  defaultLanguage?: VoiceLanguageMode
  defaultAutoFormat?: boolean
  hotwords?: readonly string[]
  existingNoteContext?: () => string
  onBeforeCaptureStart?: () => void
  /** Optional host callback invoked when the user explicitly re-anchors after a stale-anchor error. */
  onReanchor?: () => void
  /** Insert formatted blocks into the note in one undoable step. Return the new block IDs. */
  onInsertFormatted: (blocks: VoiceFormattedBlock[], record: VoiceNoteRecord) => string[]
  /** Insert the raw transcript as literal paragraphs. Return the new block IDs. */
  onInsertRaw: (rawText: string, record: VoiceNoteRecord) => string[]
  /** Replace inserted blocks in one undoable step. Return the new IDs (or `{ blockIds, keptBlockIds }`), or null when none remain. */
  onReplaceBlocks?: (
    blockIds: string[],
    next: VoiceFormattedBlock[] | string,
    context?: { expected: VoiceFormattedBlock[] | string },
  ) => string[] | { blockIds: string[]; keptBlockIds: string[] } | null
  /**
   * Whether a block ID is in the note now. With it, records follow note Undo and Redo:
   * `getRecordLiveState` and `toggleRecordMode` read which block set is live instead of
   * trusting the last saved `activeMode`.
   */
  hasBlock?: (blockId: string) => boolean
  onRecordsChange?: (records: VoiceNoteRecord[]) => void
  onAnnounce?: (message: string, priority?: "polite" | "assertive") => void
}

export type UseVoiceNoteController = {
  isOpen: boolean
  phase: VoicePhase
  reviewTab: VoiceReviewTab
  languageMode: VoiceLanguageMode
  autoFormat: boolean
  /** Length of the current take, updated about four times a second while recording. */
  elapsedMs: number
  /** Last input level (0..1) at render time. Subscribe for per-frame values. */
  audioLevel: number
  /** Per-frame input level without React re-renders. Returns an unsubscribe function. */
  subscribeAudioLevel: (listener: VoiceLevelListener) => () => void
  engineStatus: VoiceEngineStatus | null
  /** Verbatim recognizer output. Never overwritten by formatting or edits; Record more appends a take. */
  rawOriginal: string
  /** The raw text the user may edit before transforming or inserting. */
  rawEdited: string
  /** Live words of the take being recorded. */
  interimText: string
  /** `rawOriginal` plus the live take, for display while recording. */
  liveTranscript: string
  isConnectionSlow: boolean
  isRawDirty: boolean
  /** True when formatted blocks exist but were made from a different raw text than `rawEdited`. */
  isFormatStale: boolean
  formattedBlocks: VoiceFormattedBlock[]
  corrections: VoiceCorrection[]
  correctionBreakdown: VoiceCorrectionBreakdown
  detectedLanguages: VoiceDetectedLanguage[]
  isMixedLanguage: boolean
  formatMode: "local-llm" | "heuristic" | null
  formatModel: string | null
  inferenceMs: number | null
  error: VoiceNoteError | null
  /** Live long-audio session progress when backed by a long-audio / external voice provider. */
  longAudioProgress: VoiceLongAudioProgress | null
  /** True when the last insert failed because the original insertion anchor was deleted. */
  needsReanchor: boolean
  /** Increments whenever a new formatted result should play the Blueprint transformation. */
  blueprintRunId: number
  records: VoiceNoteRecord[]
  canUndoDiscard: boolean
  checkOverrides: Readonly<Record<string, boolean>>
  setCheckOverride: (blockId: string, checked: boolean) => void

  open: () => void
  close: () => void
  startRecording: () => void
  stopRecording: () => void
  /** Resume a paused long-audio capture session or retry a failed final upload. */
  resumeRecording: () => void
  /** Drop a waiting upload retry and move any kept draft or live words into review. */
  reviewKeptText?: () => void
  /** Clear a stale-anchor error and re-capture a fresh insertion target from the host. */
  reanchor: () => void
  discardDraft: () => void
  undoDiscard: () => void
  setLanguageMode: (mode: VoiceLanguageMode) => void
  setAutoFormat: (on: boolean) => void
  setReviewTab: (tab: VoiceReviewTab) => void
  editRaw: (text: string) => void
  resetRaw: () => void
  transformNow: () => void
  replayBlueprint: () => void
  loadSampleTranscript: (text: string, options?: VoiceSampleOptions) => void
  commitFormatted: () => string[] | null
  commitRaw: () => string[] | null
  reopenRecord: (id: string) => void
  toggleRecordMode: (id: string) => VoiceRecordToggleResult
  /** Which version of a record is in the note now. Needs `hasBlock`; without it, the saved `activeMode` and IDs. */
  getRecordLiveState: (id: string) => VoiceRecordLiveState
  deleteRecord: (id: string) => void
  restoreRecord: (id: string) => void
  refreshHealth: () => Promise<VoiceEngineStatus | null>

  // Names from earlier drafts of the voice API.
  rawTranscript: string
  viewMode: VoiceReviewTab
  history: VoiceNoteRecord[]
  start: () => void
  stop: () => void
  cancel: () => void
  submitSampleOrText: (rawText: string, meta?: VoiceTranscriptMeta) => void
  editRawTranscript: (text: string) => void
  retransform: () => void
  setViewMode: (mode: VoiceReviewTab) => void
  applyToNote: (mode: "formatted" | "raw") => string[] | null
}

type State = {
  noteId: string
  isOpen: boolean
  phase: VoicePhase
  reviewTab: VoiceReviewTab
  languageMode: VoiceLanguageMode
  autoFormat: boolean
  elapsedMs: number
  isConnectionSlow: boolean
  engineStatus: VoiceEngineStatus | null
  rawOriginal: string
  rawEdited: string
  interimText: string
  formattedFrom: string
  formattedBlocks: VoiceFormattedBlock[]
  corrections: VoiceCorrection[]
  detectedLanguages: VoiceDetectedLanguage[]
  formatMode: "local-llm" | "heuristic" | null
  formatModel: string | null
  inferenceMs: number | null
  error: VoiceNoteError | null
  longAudioProgress: VoiceLongAudioProgress | null
  blueprintRunId: number
  records: VoiceNoteRecord[]
  canUndoDiscard: boolean
  checkOverrides: Readonly<Record<string, boolean>>
  engine: string
  durationMs: number
}

type Draft = Pick<State, "rawOriginal" | "rawEdited" | "interimText" | "formattedFrom" | "formattedBlocks" | "corrections" |
  "detectedLanguages" | "formatMode" | "formatModel" | "inferenceMs" | "error" | "longAudioProgress" | "engine" | "durationMs" | "reviewTab" | "checkOverrides">

const EMPTY_DRAFT: Draft = {
  rawOriginal: "", rawEdited: "", interimText: "", formattedFrom: "", formattedBlocks: [], corrections: [], detectedLanguages: [],
  formatMode: null, formatModel: null, inferenceMs: null, error: null, longAudioProgress: null, engine: "", durationMs: 0, reviewTab: "formatted",
  checkOverrides: {},
}

function initialState(options: UseVoiceNoteOptions, previous?: State): State {
  return {
    ...EMPTY_DRAFT,
    noteId: options.noteId,
    isOpen: false,
    phase: "idle",
    languageMode: previous?.languageMode ?? options.defaultLanguage ?? "auto",
    autoFormat: previous?.autoFormat ?? options.defaultAutoFormat ?? true,
    elapsedMs: 0,
    isConnectionSlow: false,
    engineStatus: previous?.engineStatus ?? null,
    blueprintRunId: 0,
    records: [...(options.initialRecords ?? [])],
    canUndoDiscard: false,
  }
}

/** Append a new take to a transcript. Each take stays verbatim on its own line. */
export function joinVoiceTranscripts(before: string, take: string) {
  const left = before.replace(/\s+$/u, "")
  const right = take.replace(/^\s+/u, "")
  if (!left) return right
  if (!right) return left
  return `${left}\n${right}`
}

/** Tokens for streamed sample playback. Joined, they equal the input exactly. */
export function splitSampleTranscript(text: string): string[] {
  return text.match(/\p{Script=Han}{1,2}\s*|[^\s\p{Script=Han}]+\s*|\s+/gu) ?? []
}

/** Deterministic speech-like level (0..1) for sample playback: syllable pulses under a phrase envelope. */
export function syntheticVoiceLevel(timeMs: number) {
  const seconds = timeMs / 1000
  const syllables = Math.abs(Math.sin(seconds * Math.PI * 4.2))
  const phrase = 0.55 + 0.45 * Math.sin(seconds * 1.35 + 0.8)
  const grain = (Math.sin(seconds * 91.7) * 43758.5453) % 1
  return Math.max(0, Math.min(1, 0.1 + 0.72 * syllables * phrase + 0.08 * Math.abs(grain)))
}

/** Band energies matching a level, shaped like a speech spectrum (most energy in the low middle). */
export function syntheticVoiceBands(level: number, timeMs: number, count = 20) {
  return Array.from({ length: count }, (_, band) => {
    const position = band / Math.max(1, count - 1)
    const shape = Math.exp(-Math.pow((position - 0.28) / 0.32, 2))
    const shimmer = 0.75 + 0.25 * Math.sin(timeMs / 70 + band * 1.7)
    return Math.max(0, Math.min(1, level * shape * shimmer * 1.25))
  })
}

const LANGUAGE_LABEL: Record<VoiceLanguageMode, string> = { auto: "English and Chinese", en: "English", zh: "Chinese" }
const editsLabel = (count: number) => `${count} polish ${new Intl.PluralRules("en").select(count) === "one" ? "edit" : "edits"}`
const blocksLabel = (count: number) => `${count} ${new Intl.PluralRules("en").select(count) === "one" ? "block" : "blocks"}`

function newRecordId() {
  const random = globalThis.crypto
  if (random && typeof random.randomUUID === "function") return random.randomUUID()
  return `voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

type Active = { kind: "mic" | "sample"; noteId: string; base: string; baseEdited: string; session?: VoiceCaptureSession; finish?: () => void }

/**
 * Voice Mode state for one note: capture (local MLX server, browser fallback or
 * a streamed sample), live meter, verbatim raw transcript, local formatting,
 * Formatted / Raw / Split review, commit into the note and the saved records
 * that keep every raw transcript inspectable after insertion and Undo.
 *
 * Everything is keyed to `noteId`: a new note or unmount aborts capture, requests,
 * timers, and any retained retry audio (hosts that want to persist failed audio
 * across note switches can read `error.audio`), and starts with that note's
 * `initialRecords`.
 */
export function useVoiceNote(options: UseVoiceNoteOptions): UseVoiceNoteController {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const [, setRendered] = useState<State | null>(null)
  const discardedRef = useRef<Draft | null>(null)
  const deletedRef = useRef(new Map<string, { record: VoiceNoteRecord; index: number }>())
  const stateRef = useRef<State | null>(null)
  if (!stateRef.current) stateRef.current = initialState(options)
  if (stateRef.current.noteId !== options.noteId) {
    stateRef.current = initialState(options, stateRef.current)
    discardedRef.current = null
    deletedRef.current.clear()
  }

  const hotwordsKey = options.hotwords?.join("\n") ?? ""
  const provider = useMemo(() => options.provider ?? createLocalVoiceProvider({
    serverUrl: options.serverUrl, fallbackDictation: options.fallbackDictation, hotwords: hotwordsKey ? hotwordsKey.split("\n") : undefined,
  }), [options.provider, options.serverUrl, options.fallbackDictation, hotwordsKey])
  const providerRef = useRef(provider)
  providerRef.current = provider

  const levelRef = useRef(0)
  const listenersRef = useRef(new Set<VoiceLevelListener>())
  const activeRef = useRef<Active | null>(null)
  const formatRef = useRef<AbortController | null>(null)
  const healthRef = useRef<AbortController | null>(null)
  const timersRef = useRef({
    clock: undefined as ReturnType<typeof setInterval> | undefined,
    sample: undefined as ReturnType<typeof setTimeout> | undefined,
    meter: undefined as ReturnType<typeof setInterval> | undefined,
    connect: undefined as ReturnType<typeof setTimeout> | undefined,
  })
  const mountedRef = useRef(true)

  const actions = useMemo(() => {
    const read = () => stateRef.current!
    const isEnabled = () => optionsRef.current.enabled !== false
    const update = (patch: Partial<State> | ((state: State) => Partial<State>)) => {
      const current = read()
      const next = { ...current, ...(typeof patch === "function" ? patch(current) : patch) }
      stateRef.current = next
      if (mountedRef.current) setRendered(next)
    }
    const announce = (message: string, priority: "polite" | "assertive" = "polite") => {
      if (message) optionsRef.current.onAnnounce?.(message, priority)
    }
    const emitLevel = (level: number, bands?: readonly number[]) => {
      levelRef.current = level
      listenersRef.current.forEach(listener => listener(level, bands))
    }
    const timers = timersRef.current
    const stopClock = () => {
      if (timers.clock) clearInterval(timers.clock)
      if (timers.sample) clearTimeout(timers.sample)
      if (timers.meter) clearInterval(timers.meter)
      if (timers.connect) clearTimeout(timers.connect)
      timers.clock = timers.sample = timers.meter = timers.connect = undefined
    }
    const startClock = () => {
      stopClock()
      const started = Date.now()
      timers.clock = setInterval(() => update({ elapsedMs: Date.now() - started }), 250)
    }
    const abortCapture = () => {
      const active = activeRef.current
      activeRef.current = null
      stopClock()
      try { active?.session?.abort() } catch { /* The session already ended. */ }
      if (levelRef.current) emitLevel(0)
    }
    const abortFormat = () => {
      formatRef.current?.abort()
      formatRef.current = null
    }
    const abortAll = () => {
      abortCapture()
      abortFormat()
      healthRef.current?.abort()
      healthRef.current = null
    }
    const setRecords = (records: VoiceNoteRecord[]) => {
      update({ records })
      optionsRef.current.onRecordsChange?.(records)
    }
    const languagesOf = (raw: string, claimed?: readonly VoiceDetectedLanguage[]) => {
      const detected = claimed?.length ? [...claimed] : detectVoiceLanguages(raw).detectedLanguages
      return (["en", "zh"] as const).filter(language => detected.includes(language))
    }

    const applyResult = (raw: string, result: VoiceFormatResult) => {
      const breakdown = summarizeVoiceCorrections(result.corrections)
      const hasBlocks = result.formattedBlocks.length > 0
      update(state => ({
        phase: "review",
        reviewTab: hasBlocks ? (state.reviewTab === "split" ? "split" : "formatted") : "raw",
        formattedFrom: raw,
        formattedBlocks: result.formattedBlocks,
        checkOverrides: {},
        corrections: result.corrections,
        detectedLanguages: languagesOf(raw, result.detectedLanguages),
        formatMode: result.mode,
        formatModel: result.model,
        inferenceMs: result.inferenceMs,
        error: null,
        blueprintRunId: hasBlocks ? state.blueprintRunId + 1 : state.blueprintRunId,
      }))
      announce(hasBlocks
        ? `Formatted note ready. ${blocksLabel(result.formattedBlocks.length)}, ${editsLabel(breakdown.total)}. Review in Formatted, Raw, or Split view.`
        : "No text to format. Review the raw transcript.")
    }

    const transform = async (raw: string) => {
      if (!raw.trim()) return
      abortFormat()
      const controller = new AbortController()
      formatRef.current = controller
      const noteId = read().noteId
      update({ phase: "transforming", error: null })
      announce("Formatting transcript into structured note.")
      let context = ""
      try { context = optionsRef.current.existingNoteContext?.() ?? "" } catch { context = "" }
      const request: VoiceFormatRequest = { rawTranscript: raw, language: read().languageMode, ...(context ? { existingNoteContext: context } : {}) }
      const current = () => formatRef.current === controller && read().noteId === noteId
      try {
        const active = providerRef.current
        const result = active.formatTranscript
          ? await active.formatTranscript(request, controller.signal)
          : await formatVoiceTranscript(request, { serverUrl: optionsRef.current.serverUrl, signal: controller.signal })
        if (!current()) return
        formatRef.current = null
        applyResult(raw, result)
      } catch {
        if (controller.signal.aborted || !current()) return
        formatRef.current = null
        try {
          applyResult(raw, formatVoiceTranscriptHeuristic(request))
        } catch {
          const message = "Could not format the transcript. Your raw transcript is kept. Try again or add the raw text."
          update({ phase: "review", reviewTab: "raw", error: { code: "format-failed", message } })
          announce(message, "assertive")
        }
      }
    }

    const finishTake = (active: Active, take: string, meta: VoiceTranscriptMeta = {}) => {
      if (activeRef.current !== active) return
      activeRef.current = null
      stopClock()
      emitLevel(0)
      const words = take.trim()
      const rawOriginal = joinVoiceTranscripts(active.base, words)
      const rawEdited = active.baseEdited !== active.base ? joinVoiceTranscripts(active.baseEdited, words) : rawOriginal
      const state = read()
      if (!words) {
        update({ phase: active.base ? "review" : "idle", interimText: "", reviewTab: active.base ? state.reviewTab : "formatted" })
        announce("No speech detected. Check your microphone and record again.")
        return
      }
      update(current => ({
        rawOriginal,
        rawEdited,
        interimText: "",
        detectedLanguages: languagesOf(rawOriginal, active.base ? undefined : meta.detectedLanguages),
        durationMs: current.durationMs + Math.max(0, meta.durationMs ?? current.elapsedMs),
        engine: meta.engine ?? meta.model ?? current.engine,
        phase: "review",
      }))
      if (read().autoFormat) void transform(rawEdited)
      else {
        update({ reviewTab: "raw" })
        announce("Transcript ready to review.")
      }
    }

    const failTake = (active: Active, error: VoiceCaptureError) => {
      if (activeRef.current !== active) return
      const resumable = Boolean(error.recoverable && active.session?.resume)
      if (!resumable) activeRef.current = null
      stopClock()
      emitLevel(0)
      const current = read()
      const confirmedFromProgress = current.longAudioProgress?.finalText.trim() ?? ""
      const partial = (confirmedFromProgress || current.interimText.trim())
      if (resumable) {
        update({ phase: "error", error })
      } else if (partial) {
        const rawOriginal = joinVoiceTranscripts(active.base, partial)
        update({ rawOriginal, rawEdited: active.baseEdited !== active.base ? joinVoiceTranscripts(active.baseEdited, partial) : rawOriginal,
          detectedLanguages: languagesOf(rawOriginal), interimText: "", phase: "review", reviewTab: "raw", error })
      } else update({ phase: active.base ? "review" : "error", interimText: "", error })
      announce(error.message, error.code === "permission-denied" || error.code === "no-microphone" || error.code === "server-unreachable" ? "assertive" : "polite")
    }

    const hasPendingUpload = (state: State) => Boolean(
      state.phase === "error"
      && state.error?.recoverable
      && state.error.retry === "upload"
      && activeRef.current?.session?.resume,
    )

    const startRecording = () => {
      if (!isEnabled()) return
      const state = read()
      if (state.phase === "connecting" || state.phase === "recording" || state.phase === "finishing" || state.phase === "transforming") return
      if (hasPendingUpload(state)) {
        announce("Your last recording is not transcribed yet. Try again or discard it.", "assertive")
        return
      }
      abortAll()
      optionsRef.current.onBeforeCaptureStart?.()
      const active: Active = { kind: "mic", noteId: state.noteId, base: state.rawOriginal, baseEdited: state.rawEdited }
      activeRef.current = active
      discardedRef.current = null
      const clearConnectTimer = () => {
        if (timers.connect !== undefined) {
          clearTimeout(timers.connect)
          timers.connect = undefined
        }
      }
      const confirmConnected = () => {
        clearConnectTimer()
        if (!isEnabled()) return
        if (activeRef.current !== active || read().noteId !== active.noteId) return
        if (read().phase !== "connecting") return
        update({ phase: "recording", isConnectionSlow: false })
        startClock()
        announce(`Listening in ${LANGUAGE_LABEL[read().languageMode]}.`)
      }
      update({ isOpen: true, phase: "connecting", interimText: "", error: null, longAudioProgress: null, elapsedMs: 0, isConnectionSlow: false, canUndoDiscard: false })
      announce("Connecting to microphone.")
      const live = () => isEnabled() && activeRef.current === active && read().noteId === active.noteId
      try {
        const session = providerRef.current.startCapture({
          onStarted: () => {
            if (!live()) return
            confirmConnected()
          },
          onInterim: text => {
            if (!live()) return
            confirmConnected()
            update({ interimText: text })
          },
          onProgress: progress => {
            if (!live()) return
            if (progress.state === "cancelled") {
              clearConnectTimer()
              activeRef.current = null
              stopClock()
              emitLevel(0)
              update({
                longAudioProgress: progress,
                interimText: "",
                error: null,
                phase: active.base ? "review" : "idle",
                isConnectionSlow: false,
              })
              announce("Voice recording cancelled.")
              return
            }
            confirmConnected()
            const combined = progress.finalText && progress.partialText
              ? `${progress.finalText} ${progress.partialText}`
              : (progress.finalText || progress.partialText)
            update({ longAudioProgress: progress, interimText: combined, elapsedMs: progress.elapsedMs })
          },
          onLevel: (level, bands) => {
            if (!live()) return
            confirmConnected()
            emitLevel(level, bands)
          },
          onEngine: status => {
            if (!live()) return
            update({ engineStatus: status, engine: status.model ?? status.label })
            if (status.kind === "browser-on-device" || status.kind === "browser-managed") announce("Local speech model unavailable. Switched to browser speech.")
          },
          onFinal: result => {
            clearConnectTimer()
            if (!live()) return
            finishTake(active, result.rawText || result.text, { durationMs: result.durationMs, model: result.model, detectedLanguages: result.detectedLanguages, inferenceMs: result.inferenceMs })
          },
          onError: error => {
            clearConnectTimer()
            if (live()) failTake(active, error)
          },
          onEnd: () => {
            clearConnectTimer()
            if (activeRef.current === active) {
              const current = read()
              const keepResumable = current.phase === "error" && Boolean(current.error?.recoverable)
              stopClock()
              emitLevel(0)
              if (!keepResumable) {
                activeRef.current = null
                if (current.phase === "connecting" || current.phase === "recording" || current.phase === "finishing") {
                  update({
                    phase: active.base ? "review" : "idle",
                    interimText: "",
                    isConnectionSlow: false,
                  })
                }
              }
            }
          },
        }, { language: state.languageMode, hotwords: optionsRef.current.hotwords })
        if (activeRef.current === active && isEnabled()) {
          active.session = {
            stop: () => { clearConnectTimer(); session.stop() },
            abort: () => { clearConnectTimer(); session.abort() },
            ...(session.resume ? { resume: () => { clearConnectTimer(); session.resume?.() } } : {}),
            ...(session.cancel ? { cancel: () => { clearConnectTimer(); session.cancel?.() } } : {}),
          }
          // After a grace delay, explain slow microphone setup instead of asserting recording has begun.
          if (read().phase === "connecting") {
            timers.connect = setTimeout(() => {
              if (live() && read().phase === "connecting") update({ isConnectionSlow: true })
            }, 2200)
          }
        } else {
          clearConnectTimer()
          session.abort()
        }
      } catch {
        clearConnectTimer()
        failTake(active, { code: "unsupported", message: "Voice capture is not available in this browser." })
      }
    }

    const stopRecording = () => {
      const active = activeRef.current
      const currentPhase = read().phase
      if (!active || (currentPhase !== "recording" && currentPhase !== "connecting")) return
      if (currentPhase === "connecting") {
        abortCapture()
        update(state => ({
          phase: state.rawOriginal ? "review" : "idle",
          interimText: "",
        }))
        return
      }
      update({ phase: "finishing" })
      if (timersRef.current.clock) clearInterval(timersRef.current.clock)
      timersRef.current.clock = undefined
      announce("Finishing recording.")
      if (active.kind === "sample") { active.finish?.(); return }
      try { active.session?.stop() } catch {
        try { active.session?.abort() } catch { /* Already stopped. */ }
        failTake(active, { code: "transcription-failed", message: "Recording stopped. Check the transcript." })
      }
    }

    const resumeRecording = () => {
      if (!isEnabled()) return
      const active = activeRef.current
      const current = read()
      if (!active?.session?.resume || !current.error?.recoverable) return
      const isUploadRetry = current.error.retry === "upload"
      if (isUploadRetry) {
        update({ phase: "finishing", error: null })
        announce("Transcribing your recording again.")
      } else {
        update({ phase: "recording", error: null })
        startClock()
      }
      try {
        active.session.resume()
      } catch {
        failTake(active, {
          code: "transcription-failed",
          message: isUploadRetry ? "Could not retry transcribing your recording." : "Could not resume recording.",
          recoverable: false,
        })
      }
    }

    const reanchor = () => {
      optionsRef.current.onReanchor?.()
      update(current => (current.error?.code === "anchor-stale" ? { error: null } : {}))
      announce("Insertion target updated. You can insert your voice note now.")
    }

    const partialOf = (state: State) => (state.longAudioProgress?.finalText.trim() || state.interimText.trim())

    const mergeKeptDraft = (state: State) => {
      const partial = partialOf(state)
      const rawOriginal = partial ? joinVoiceTranscripts(state.rawOriginal, partial) : state.rawOriginal
      const rawEdited = partial
        ? (state.rawEdited !== state.rawOriginal ? joinVoiceTranscripts(state.rawEdited, partial) : rawOriginal)
        : (state.rawEdited || state.rawOriginal)
      return { partial, rawOriginal, rawEdited }
    }

    const snapshot = (state: State): Draft => {
      const { partial, rawOriginal, rawEdited } = mergeKeptDraft(state)
      return {
        rawOriginal,
        rawEdited,
        interimText: "",
        formattedFrom: state.formattedFrom,
        formattedBlocks: state.formattedBlocks,
        corrections: state.corrections,
        detectedLanguages: partial ? languagesOf(rawOriginal) : state.detectedLanguages,
        formatMode: state.formatMode,
        formatModel: state.formatModel,
        inferenceMs: state.inferenceMs,
        error: null,
        longAudioProgress: null,
        engine: state.engine,
        durationMs: state.durationMs,
        reviewTab: partial ? "raw" : state.reviewTab,
        checkOverrides: { ...state.checkOverrides },
      }
    }

    const reviewKeptText = () => {
      const state = read()
      const { partial, rawOriginal, rawEdited } = mergeKeptDraft(state)
      if (!partial && !rawOriginal.trim() && !rawEdited.trim()) return
      abortAll()
      update({
        rawOriginal,
        rawEdited,
        ...(partial ? { detectedLanguages: languagesOf(rawOriginal) } : {}),
        interimText: "",
        longAudioProgress: null,
        error: null,
        isConnectionSlow: false,
        phase: "review",
        reviewTab: "raw",
        isOpen: true,
      })
      announce("Kept text ready to review.")
    }

    const discardDraft = () => {
      const state = read()
      const hadDraft = Boolean(state.rawOriginal.trim() || state.rawEdited.trim() || partialOf(state))
      abortAll()
      discardedRef.current = hadDraft ? snapshot(state) : null
      update({ ...EMPTY_DRAFT, phase: "idle", isOpen: false, elapsedMs: 0, canUndoDiscard: hadDraft })
      if (hadDraft) announce("Voice draft discarded.")
    }

    const undoDiscard = () => {
      const draft = discardedRef.current
      if (!draft) return
      discardedRef.current = null
      update({ ...draft, phase: "review", isOpen: true, canUndoDiscard: false })
      announce("Voice draft restored.")
    }

    const close = () => {
      const state = read()
      // Hiding while finishing, transforming, or holding a failed final upload keeps the session
      // alive so the user can reopen the panel and retry or save their recording.
      if (state.phase === "finishing" || state.phase === "transforming" || hasPendingUpload(state)) {
        update({ isOpen: false })
        return
      }
      if (state.phase === "recording") {
        stopRecording()
        update({ isOpen: false })
        return
      }
      const partial = state.interimText.trim()
      abortAll()
      if (state.phase === "connecting") {
        if (partial || state.rawOriginal) {
          const rawOriginal = joinVoiceTranscripts(state.rawOriginal, partial)
          update({ rawOriginal, rawEdited: state.rawEdited !== state.rawOriginal ? joinVoiceTranscripts(state.rawEdited, partial) : rawOriginal,
            interimText: "", isConnectionSlow: false, phase: "review", reviewTab: "raw", isOpen: false })
        } else update({ interimText: "", isConnectionSlow: false, phase: "idle", isOpen: false })
        return
      }
      update({ isOpen: false, isConnectionSlow: false })
    }

    const disableAndCleanup = () => {
      const state = read()
      const { partial, rawOriginal, rawEdited } = mergeKeptDraft(state)
      const wasResumableError = state.phase === "error" && Boolean(state.error?.recoverable)
      abortAll()
      if (state.phase === "connecting" || state.phase === "recording" || state.phase === "finishing" || wasResumableError) {
        if (partial || rawOriginal.trim() || rawEdited.trim()) {
          update({
            rawOriginal,
            rawEdited,
            ...(partial ? { detectedLanguages: languagesOf(rawOriginal) } : {}),
            interimText: "",
            longAudioProgress: null,
            error: null,
            isConnectionSlow: false,
            phase: "review",
            reviewTab: "raw",
            isOpen: false,
          })
        } else {
          update({
            interimText: "",
            longAudioProgress: null,
            error: null,
            isConnectionSlow: false,
            phase: "idle",
            isOpen: false,
          })
        }
        return
      }
      update({
        isOpen: false,
        isConnectionSlow: false,
        phase: state.phase === "transforming" ? "review" : state.phase,
        ...(state.phase === "transforming" ? { reviewTab: "raw" as const } : {}),
      })
    }

    const refreshHealth = async () => {
      const active = providerRef.current
      if (!active.checkHealth) return read().engineStatus
      healthRef.current?.abort()
      const controller = new AbortController()
      healthRef.current = controller
      const noteId = read().noteId
      try {
        const status = await active.checkHealth(controller.signal)
        if (controller.signal.aborted || read().noteId !== noteId) return read().engineStatus
        if (read().engineStatus?.kind !== "sample" || read().phase !== "recording") update({ engineStatus: status })
        return status
      } catch {
        return read().engineStatus
      } finally {
        if (healthRef.current === controller) healthRef.current = null
      }
    }

    const open = () => {
      if (!isEnabled()) return
      optionsRef.current.onBeforeCaptureStart?.()
      update({ isOpen: true })
      void refreshHealth()
    }

    const loadSampleTranscript = (text: string, sampleOptions: VoiceSampleOptions = {}) => {
      if (!isEnabled()) return
      if (hasPendingUpload(read())) {
        announce("Your last recording is not transcribed yet. Try again or discard it.", "assertive")
        return
      }
      const sample = text.trim()
      if (!sample) return
      abortAll()
      optionsRef.current.onBeforeCaptureStart?.()
      const state = read()
      const meta: VoiceTranscriptMeta = { engine: "sample", model: "sample", ...sampleOptions.meta }
      const active: Active = { kind: "sample", noteId: state.noteId, base: "", baseEdited: "" }
      activeRef.current = active
      discardedRef.current = null
      update({ ...EMPTY_DRAFT, isOpen: true, error: null, elapsedMs: 0, canUndoDiscard: false,
        engineStatus: { kind: "sample", label: sampleOptions.label ?? "Sample audio" } })
      if (sampleOptions.mode === "instant") {
        finishTake(active, sample, { ...meta, durationMs: meta.durationMs ?? 0 })
        return
      }
      const tokens = splitSampleTranscript(sample)
      const duration = Math.max(600, sampleOptions.durationMs ?? Math.min(6000, Math.max(2400, tokens.length * 70)))
      const step = duration / Math.max(1, tokens.length)
      const started = Date.now()
      let shown = 0
      update({ phase: "recording" })
      startClock()
      announce("Playing sample transcript.")
      const playing = () => activeRef.current === active && read().noteId === active.noteId
      timers.meter = setInterval(() => {
        if (!playing()) return
        const elapsed = Date.now() - started
        const level = syntheticVoiceLevel(elapsed)
        emitLevel(level, syntheticVoiceBands(level, elapsed))
      }, 60)
      active.finish = () => finishTake(active, splitSampleTranscript(sample).slice(0, Math.max(shown, 1)).join(""), { ...meta, durationMs: Date.now() - started })
      const tick = () => {
        if (!playing()) return
        shown++
        update({ interimText: tokens.slice(0, shown).join("") })
        if (shown >= tokens.length) {
          finishTake(active, sample, { ...meta, durationMs: meta.durationMs ?? duration })
          return
        }
        const pause = /[,，。.!?！？]\s*$/u.test(tokens[shown - 1]) ? 2.6 : 1
        timers.sample = setTimeout(tick, step * pause * (0.7 + ((shown * 37) % 7) / 10))
      }
      timers.sample = setTimeout(tick, step)
    }

    const buildRecord = (state: State, activeMode: "formatted" | "raw", formattedBlocks: VoiceFormattedBlock[], corrections: VoiceCorrection[]): VoiceNoteRecord => {
      const detectedLanguages = state.detectedLanguages.length ? state.detectedLanguages : languagesOf(state.rawOriginal)
      return {
        id: newRecordId(),
        createdAt: Date.now(),
        rawTranscript: state.rawOriginal,
        ...(state.rawEdited.trim() && state.rawEdited !== state.rawOriginal ? { editedRawTranscript: state.rawEdited } : {}),
        ...(state.durationMs ? { durationMs: Math.round(state.durationMs) } : {}),
        languageMode: state.languageMode,
        detectedLanguages,
        isMixedLanguage: detectedLanguages.length === 2,
        formattedBlocks,
        corrections,
        engine: state.engine || state.engineStatus?.model || state.engineStatus?.label || "unknown",
        ...(state.inferenceMs !== null ? { inferenceMs: state.inferenceMs } : {}),
        activeMode,
      }
    }

    const commit = (record: VoiceNoteRecord, insert: () => string[]) => {
      let ids: string[]
      try { ids = insert() ?? [] } catch (error) {
        const isStaleAnchor = Boolean(
          error && typeof error === "object" && (error as { code?: unknown }).code === "anchor-stale",
        )
        const message = isStaleAnchor
          ? (error instanceof Error && error.message.trim()
            ? error.message
            : "The original insertion block was deleted. Select a new place in the note and try again.")
          : "Could not add the voice note. Your transcript is kept."
        update({ error: { code: isStaleAnchor ? "anchor-stale" : "format-failed", message } })
        announce(message, "assertive")
        return null
      }
      if (!Array.isArray(ids) || ids.length === 0) {
        const message = "Could not add the voice note. No blocks were inserted; your transcript is kept. Try again."
        update({ error: { code: "insert-failed", message } })
        announce(message, "assertive")
        return null
      }
      const saved: VoiceNoteRecord = {
        ...record, insertedBlockIds: [...ids], [record.activeMode === "raw" ? "rawBlockIds" : "formattedBlockIds"]: [...ids],
      }
      discardedRef.current = null
      update({ ...EMPTY_DRAFT, phase: "idle", isOpen: false, elapsedMs: 0, canUndoDiscard: false })
      setRecords([...read().records, saved])
      announce("Voice note added. Raw transcript saved below. Use Undo to revert.")
      return saved.insertedBlockIds!
    }

    const busy = (phase: VoicePhase) => phase === "connecting" || phase === "recording" || phase === "finishing" || phase === "transforming"

    const setCheckOverride = (blockId: string, checked: boolean) => {
      update(state => ({
        checkOverrides: { ...state.checkOverrides, [blockId]: checked },
      }))
    }

    const effectiveBlocksOf = (state: State): VoiceFormattedBlock[] => state.formattedBlocks.map(block => (
      block.type === "checkListItem" && Object.hasOwn(state.checkOverrides, block.id)
        ? { ...block, checked: state.checkOverrides[block.id] }
        : block
    ))

    const isStaleFormat = (state: State): boolean => (
      state.formattedBlocks.length > 0 && state.formattedFrom !== state.rawEdited
    )

    const commitFormatted = () => {
      if (!isEnabled()) return null
      const state = read()
      if (busy(state.phase) || !state.formattedBlocks.length || isStaleFormat(state)) return null
      const effectiveBlocks = effectiveBlocksOf(state)
      const record = buildRecord(state, "formatted", effectiveBlocks, state.corrections)
      return commit(record, () => optionsRef.current.onInsertFormatted([...effectiveBlocks], record))
    }

    const commitRaw = () => {
      if (!isEnabled()) return null
      const state = read()
      const raw = state.rawEdited.trim() || state.rawOriginal.trim()
      if (busy(state.phase) || !raw) return null
      // Keep a formatted version (including live check overrides) on the record so "Restore formatted" works cleanly.
      const formatted = state.formattedBlocks.length && state.formattedFrom === state.rawEdited
        ? { formattedBlocks: effectiveBlocksOf(state), corrections: state.corrections }
        : formatVoiceTranscriptHeuristic({ rawTranscript: raw, language: state.languageMode })
      const record = buildRecord(state, "raw", formatted.formattedBlocks, formatted.corrections)
      return commit(record, () => optionsRef.current.onInsertRaw(raw, record))
    }

    const reopenRecord = (id: string) => {
      if (hasPendingUpload(read())) {
        announce("Your last recording is not transcribed yet. Try again or discard it.", "assertive")
        return
      }
      const record = read().records.find(entry => entry.id === id)
      if (!record) return
      abortAll()
      const rawEdited = record.editedRawTranscript ?? record.rawTranscript
      update({
        ...EMPTY_DRAFT,
        isOpen: true,
        phase: "review",
        rawOriginal: record.rawTranscript,
        rawEdited,
        formattedFrom: record.formattedBlocks.length ? rawEdited : "",
        formattedBlocks: record.formattedBlocks,
        corrections: record.corrections,
        detectedLanguages: record.detectedLanguages,
        languageMode: record.languageMode ?? read().languageMode,
        engine: record.engine,
        durationMs: record.durationMs ?? 0,
        inferenceMs: record.inferenceMs ?? null,
        reviewTab: record.formattedBlocks.length ? "formatted" : "raw",
        canUndoDiscard: false,
      })
      announce("Voice transcript reopened for review.")
    }

    const liveStateOf = (record: VoiceNoteRecord): VoiceRecordLiveState => {
      const hasBlock = optionsRef.current.hasBlock
      if (hasBlock) return resolveVoiceRecordLiveState(record, hasBlock)
      // Without a document probe, trust the record.
      const ids = record.insertedBlockIds ?? []
      return { mode: ids.length ? (record.activeMode === "raw" ? "raw" : "formatted") : null, blockIds: [...ids] }
    }

    const getRecordLiveState = (id: string): VoiceRecordLiveState => {
      const record = read().records.find(entry => entry.id === id)
      return record ? liveStateOf(record) : { mode: null, blockIds: [] }
    }

    const toggleRecordMode = (id: string): VoiceRecordToggleResult => {
      const records = read().records
      const index = records.findIndex(entry => entry.id === id)
      const record = records[index]
      if (!record) return "unavailable"
      // The live document decides: a note Undo may have brought the other block set back.
      const live = liveStateOf(record)
      const current = live.mode ?? (record.activeMode === "raw" ? "raw" : "formatted")
      const target = current === "raw" ? "formatted" : "raw"
      const raw = (record.editedRawTranscript ?? record.rawTranscript).trim()
      if (target === "formatted" && !record.formattedBlocks.length) return "unavailable"
      if (target === "raw" && !raw) return "unavailable"
      const host = optionsRef.current
      const expected: VoiceFormattedBlock[] | string = current === "raw" ? raw : [...record.formattedBlocks]
      let ids: string[] | null = null
      let keptBlockIds: string[] = []
      let outcome: VoiceRecordToggleResult = "replaced"
      try {
        if (live.blockIds.length && host.onReplaceBlocks) {
          const result = host.onReplaceBlocks([...live.blockIds], target === "raw" ? raw : [...record.formattedBlocks], { expected })
          if (Array.isArray(result)) {
            ids = result
          } else if (result) {
            ids = result.blockIds
            keptBlockIds = result.keptBlockIds ?? []
          }
        }
        if (!ids) {
          outcome = "inserted-copy"
          ids = target === "raw" ? host.onInsertRaw(raw, record) : host.onInsertFormatted([...record.formattedBlocks], record)
        } else if (keptBlockIds.length > 0) {
          outcome = "inserted-copy"
        }
      } catch {
        announce("Could not change the voice blocks. The note is unchanged.", "assertive")
        return "unavailable"
      }
      const nextIds = [...(ids ?? [])]
      if (!nextIds.length) {
        announce("Could not change the voice blocks. The note is unchanged.", "assertive")
        return "unavailable"
      }
      const currentKey = current === "raw" ? "rawBlockIds" : "formattedBlockIds"
      const next = [...records]
      // Keep the replaced set too, so an Undo that restores it is recognized.
      next[index] = {
        ...record,
        [currentKey]: record[currentKey] ?? (live.blockIds.length ? [...live.blockIds] : undefined),
        [target === "raw" ? "rawBlockIds" : "formattedBlockIds"]: nextIds,
        insertedBlockIds: nextIds,
        activeMode: target,
      }
      if (next[index][currentKey] === undefined) delete next[index][currentKey]
      setRecords(next)
      announce(keptBlockIds.length > 0
        ? "You edited this text, so your version stays. The other version was added below it. Use Undo to remove it."
        : target === "raw"
          ? outcome === "replaced" ? "Reverted voice blocks to raw transcript. Use Undo to restore." : "Inserted a raw copy of the transcript. Use Undo to remove it."
          : outcome === "replaced" ? "Restored formatted voice blocks. Use Undo to revert." : "Inserted the formatted voice note. Use Undo to remove it.")
      return outcome
    }

    const deleteRecord = (id: string) => {
      const records = read().records
      const index = records.findIndex(entry => entry.id === id)
      if (index < 0) return
      deletedRef.current.set(id, { record: records[index], index })
      setRecords(records.filter(entry => entry.id !== id))
      announce("Voice transcript deleted.")
    }

    const restoreRecord = (id: string) => {
      const deleted = deletedRef.current.get(id)
      if (!deleted || read().records.some(entry => entry.id === id)) return
      deletedRef.current.delete(id)
      const next = [...read().records]
      next.splice(Math.min(deleted.index, next.length), 0, deleted.record)
      setRecords(next)
      announce("Voice transcript restored.")
    }

    const setReviewTab = (tab: VoiceReviewTab) => update({ reviewTab: tab })
    const editRaw = (text: string) => update({ rawEdited: text })
    const transformNow = () => {
      const state = read()
      if (busy(state.phase)) return
      if (hasPendingUpload(state)) {
        announce("Your last recording is not transcribed yet. Try again or discard it.", "assertive")
        return
      }
      void transform(state.rawEdited.trim() ? state.rawEdited : state.rawOriginal)
    }
    const commitAs = (mode: "formatted" | "raw") => (mode === "formatted" ? commitFormatted() : commitRaw())

    return {
      open,
      close,
      startRecording,
      stopRecording,
      resumeRecording,
      reviewKeptText,
      reanchor,
      discardDraft,
      undoDiscard,
      setLanguageMode: (mode: VoiceLanguageMode) => update({ languageMode: mode }),
      setAutoFormat: (on: boolean) => update({ autoFormat: on }),
      setReviewTab,
      editRaw,
      resetRaw: () => update(state => ({ rawEdited: state.rawOriginal })),
      transformNow,
      replayBlueprint: () => update(state => state.formattedBlocks.length
        ? { blueprintRunId: state.blueprintRunId + 1, reviewTab: state.reviewTab === "raw" ? "formatted" : state.reviewTab }
        : {}),
      loadSampleTranscript,
      commitFormatted,
      commitRaw,
      reopenRecord,
      toggleRecordMode,
      getRecordLiveState,
      deleteRecord,
      restoreRecord,
      refreshHealth,
      setCheckOverride,
      subscribeAudioLevel: (listener: VoiceLevelListener) => {
        listenersRef.current.add(listener)
        return () => { listenersRef.current.delete(listener) }
      },
      abortAll,
      disableAndCleanup,
      start: startRecording,
      stop: stopRecording,
      cancel: discardDraft,
      submitSampleOrText: (rawText: string, meta?: VoiceTranscriptMeta) => loadSampleTranscript(rawText, { mode: "instant", ...(meta ? { meta } : {}) }),
      editRawTranscript: editRaw,
      retransform: transformNow,
      setViewMode: setReviewTab,
      applyToNote: commitAs,
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  // A different note (or unmount) ends every capture, request, timer, and per-note undo memory of the previous one.
  useEffect(() => () => {
    actions.abortAll()
    discardedRef.current = null
    deletedRef.current.clear()
  }, [options.noteId, actions])

  // Revoking voice/editing availability terminates live mic/requests while preserving any recoverable draft.
  useEffect(() => {
    if (options.enabled === false) {
      actions.disableAndCleanup()
    }
  }, [options.enabled, actions])

  const state = stateRef.current
  const { abortAll: _abortAll, disableAndCleanup: _disableAndCleanup, ...controllerActions } = actions
  return {
    ...controllerActions,
    isOpen: state.isOpen,
    phase: state.phase,
    reviewTab: state.reviewTab,
    languageMode: state.languageMode,
    autoFormat: state.autoFormat,
    elapsedMs: state.elapsedMs,
    isConnectionSlow: state.isConnectionSlow,
    audioLevel: levelRef.current,
    engineStatus: state.engineStatus,
    rawOriginal: state.rawOriginal,
    rawEdited: state.rawEdited,
    interimText: state.interimText,
    liveTranscript: state.phase === "connecting" || state.phase === "recording" || state.phase === "finishing" || (state.phase === "error" && Boolean(state.error?.recoverable))
      ? joinVoiceTranscripts(state.rawOriginal, state.interimText)
      : state.rawOriginal,
    isRawDirty: state.rawEdited !== state.rawOriginal,
    isFormatStale: state.formattedBlocks.length > 0 && state.formattedFrom !== state.rawEdited,
    formattedBlocks: state.formattedBlocks,
    corrections: state.corrections,
    correctionBreakdown: summarizeVoiceCorrections(state.corrections),
    detectedLanguages: state.detectedLanguages,
    isMixedLanguage: state.detectedLanguages.length === 2,
    formatMode: state.formatMode,
    formatModel: state.formatModel,
    inferenceMs: state.inferenceMs,
    error: state.error,
    longAudioProgress: state.longAudioProgress,
    needsReanchor: state.error?.code === "anchor-stale",
    blueprintRunId: state.blueprintRunId,
    records: state.records,
    canUndoDiscard: state.canUndoDiscard,
    checkOverrides: state.checkOverrides,
    rawTranscript: state.rawOriginal,
    viewMode: state.reviewTab,
    history: state.records,
  }
}
