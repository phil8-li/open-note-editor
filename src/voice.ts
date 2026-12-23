export type DictationSession = { stop: () => void; abort: () => void }

export type DictationCallbacks = {
  /** The complete transcript so far, including the current interim words. */
  onTranscript: (text: string) => void
  onEnd: () => void
  onError: () => void
  /** Fires once the underlying speech recognizer reports active capture/readiness. */
  onStart?: () => void
}

export type DictationProvider = (callbacks: DictationCallbacks) => DictationSession

// --- Multilingual local voice contracts --------------------------------------
// Headless types shared by the local ASR server, the bilingual formatter, the
// React voice hook and the Blueprint transformation. No runtime code lives here.

/** What the speaker asked the recognizer to expect. "auto" allows EN + ZH code-switching. */
export type VoiceLanguageMode = "auto" | "en" | "zh"
export type VoiceDetectedLanguage = "en" | "zh"
export type VoiceBlockType =
  | "heading"
  | "paragraph"
  | "bulletListItem"
  | "numberedListItem"
  | "checkListItem"
  | "quote"

/** Exact slice of the raw transcript a formatted block came from: `raw.slice(start, end) === rawText`. */
export type VoiceSourceSpan = {
  start: number
  end: number
  rawText: string
}

export type VoiceFormattedBlock = {
  id: string
  type: VoiceBlockType
  /** Headings only. A level 3 heading never precedes a level 2 heading. */
  level?: 2 | 3
  /** Check list items only. */
  checked?: boolean
  text: string
  sourceSpan?: VoiceSourceSpan
}

export type VoiceCorrectionKind =
  | "filler"
  | "punctuation"
  | "spelling"
  | "spacing"
  | "structure"

export type VoiceCorrection = {
  from: string
  to: string
  kind: VoiceCorrectionKind
}

export type VoiceCorrectionBreakdown = {
  filler: number
  punctuation: number
  spelling: number
  spacing: number
  structure: number
  total: number
}

export type VoiceTranscriptSegment = {
  start: number
  end: number
  text: string
  language: "en" | "zh" | "mixed"
}

export type VoiceTranscriptionResult = {
  text: string
  rawText: string
  segments: VoiceTranscriptSegment[]
  language: "en" | "zh" | "mixed"
  detectedLanguages: VoiceDetectedLanguage[]
  durationMs: number
  inferenceMs: number
  rtf?: number
  model: string
}

export type VoiceFormatRequest = {
  rawTranscript: string
  language?: VoiceLanguageMode
  existingNoteContext?: string
  availableBlockTypes?: readonly VoiceBlockType[]
}

export type VoiceFormatResult = {
  formattedBlocks: VoiceFormattedBlock[]
  corrections: VoiceCorrection[]
  summaryTitle?: string
  detectedLanguages: VoiceDetectedLanguage[]
  mode: "local-llm" | "heuristic"
  inferenceMs: number
  model: string
}

/** A saved voice note. The verbatim raw transcript survives formatting, insertion and Undo. */
export type VoiceNoteRecord = {
  id: string
  createdAt: number
  rawTranscript: string
  editedRawTranscript?: string
  durationMs?: number
  languageMode?: VoiceLanguageMode
  detectedLanguages: VoiceDetectedLanguage[]
  isMixedLanguage: boolean
  formattedBlocks: VoiceFormattedBlock[]
  corrections: VoiceCorrection[]
  engine: string
  inferenceMs?: number
  /** IDs of the blocks the last insert or swap put in the note (the `activeMode` set). */
  insertedBlockIds?: string[]
  /**
   * IDs of the formatted blocks this record put in the note, kept after Revert to raw so a
   * note Undo that brings them back is recognized.
   */
  formattedBlockIds?: string[]
  /** IDs of the raw-text paragraphs this record put in the note, kept after Restore formatted. */
  rawBlockIds?: string[]
  /** The mode of the last insert or swap. The live mode follows note Undo: see `resolveVoiceRecordLiveState`. */
  activeMode?: "formatted" | "raw"
}

/** Which of a record's block sets is in the note now. `mode` is null when neither is. */
export type VoiceRecordLiveState = {
  mode: "formatted" | "raw" | null
  /** The IDs of the live set that are in the note. Empty when `mode` is null. */
  blockIds: string[]
}

/** `GET /health` of the local voice server. */
export type VoiceServerHealth = {
  ok: boolean
  asr: {
    ready: boolean
    model: string
    engine: string
    loading: boolean
    error?: string | null
  }
  formatter: {
    ready: boolean
    model: string
    engine: string
    mode: "local-llm" | "heuristic"
  }
  languages: string[]
}

export type VoiceEngineStatus = {
  kind: "local-mlx" | "browser-on-device" | "browser-managed" | "external" | "sample" | "offline"
  label: string
  model?: string
  formatterMode?: "local-llm" | "heuristic"
  formatterModel?: string
  loading?: boolean
  error?: string
}

export type VoiceCaptureError = {
  code:
    | "permission-denied"
    | "no-microphone"
    | "server-unreachable"
    | "transcription-failed"
    | "unsupported"
  message: string
  /** Optional long-audio recovery metadata (compatible with external / long-audio runtimes). */
  recoverable?: boolean
  retry?: "capture" | "upload"
  retryHint?: string
  retryFromSample?: number
  /** Retained final audio blob when upload fails, so the host can retry or save it. */
  audio?: Blob
}

// --- Long-audio & optional external provider contracts -----------------------
// Structurally aligned with `@phil8-li/open-local-voice-runtime` long-audio
// sessions (16 kHz half-open sample ranges, confirmed prefix, gaps, recovery)
// while keeping zero runtime dependency on any sibling package.

/** Half-open sample offsets in a 16 kHz mono stream, excluding decoder overlap. */
export type VoiceLongAudioRange = {
  startSample: number
  endSample: number
}

export type VoiceLongAudioError = {
  reason: string
  recoverable: boolean
  retryHint: string
}

export type VoiceLongAudioGap = VoiceLongAudioRange & VoiceLongAudioError

export type VoiceLongAudioState = "recording" | "recoverable" | "failed" | "cancelled" | "completed"

export type VoiceLongAudioProgress = {
  recordingId: string
  state: VoiceLongAudioState
  inputRange: VoiceLongAudioRange
  confirmedRange: VoiceLongAudioRange
  pendingTail: VoiceLongAudioRange
  gaps: VoiceLongAudioGap[]
  error: VoiceLongAudioError | null
  /** Next unconfirmed segment index, initially zero. */
  segmentIndex: number
  elapsedMs: number
  retryFromSample: number
  partialText: string
  finalText: string
}

export type VoiceLongAudioSessionHandle = {
  state: () => VoiceLongAudioProgress
  resume?: () => VoiceLongAudioProgress
  finish?: () => VoiceLongAudioProgress
  cancel?: () => VoiceLongAudioProgress
}

export type VoiceProviderKind = "local-asr" | "external" | "long-audio"

export type VoiceCaptureCallbacks = {
  /**
   * Live transcript update while recording. `text` is the full transcript so far across
   * the current take; when rolling live windows are used, the optional `result` payload
   * describes only the window that just finished transcribing (`result.text`,
   * `result.segments`, and `result.durationMs` are scoped to that window).
   */
  onInterim?: (text: string, result?: Partial<VoiceTranscriptionResult>) => void
  onFinal: (result: VoiceTranscriptionResult) => void
  /**
   * Input level about every 60 ms. `rms` is perceptual loudness in 0..1. `bands`
   * holds optional 0..1 frequency band energies (low to high) for a live waveform.
   */
  onLevel?: (rms: number, bands?: readonly number[]) => void
  onError: (error: VoiceCaptureError) => void
  /** Called once active audio capture has actually started (after mic permission and setup succeed). */
  onStarted?: () => void
  /** Called once when the capture session is over, after `onFinal` or `onError`. */
  onEnd?: () => void
  /** The engine the session actually uses, e.g. after a fallback to browser speech. */
  onEngine?: (status: VoiceEngineStatus) => void
  /** Optional long-audio progress updates (confirmedRange, gaps, retryFromSample, partial/final text). */
  onProgress?: (progress: VoiceLongAudioProgress) => void
}

export type VoiceCaptureOptions = {
  language?: VoiceLanguageMode
  hotwords?: readonly string[]
  interimIntervalMs?: number
  /** Optional unique recording ID for long-audio / external voice sessions. */
  recordingId?: string
}

export type VoiceCaptureSession = {
  stop: () => void
  abort: () => void
  /** Optional recovery hook for long-audio sessions paused in a recoverable error state. */
  resume?: () => void
  /** Optional explicit cancel hook distinct from abort. */
  cancel?: () => void
}

export type VoiceProvider = {
  readonly id: string
  readonly label: string
  /** Distinguishes the built-in local ASR adapter from optional external/long-audio providers. */
  readonly kind?: VoiceProviderKind
  readonly supportsLongAudio?: boolean
  checkHealth?: (signal?: AbortSignal) => Promise<VoiceEngineStatus>
  startCapture: (callbacks: VoiceCaptureCallbacks, options?: VoiceCaptureOptions) => VoiceCaptureSession
  formatTranscript?: (request: VoiceFormatRequest, signal?: AbortSignal) => Promise<VoiceFormatResult>
  asDictationProvider?: (options?: VoiceCaptureOptions) => DictationProvider
}

// --- Convenience names --------------------------------------------------------

export type DetectedLanguage = VoiceDetectedLanguage
export type VoiceSegment = VoiceTranscriptSegment
export type VoiceServerStatus = VoiceServerHealth
export type VoiceCaptureProvider = VoiceProvider
/** Polishes and structures a raw transcript. Must never lose the speaker's words. */
export type VoiceFormatter = (request: VoiceFormatRequest, signal?: AbortSignal) => Promise<VoiceFormatResult>
/** Optional metadata that travels with a transcript from any source (mic, upload, sample). */
export type VoiceTranscriptMeta = {
  durationMs?: number
  inferenceMs?: number
  rtf?: number
  model?: string
  engine?: string
  language?: "en" | "zh" | "mixed"
  detectedLanguages?: VoiceDetectedLanguage[]
  segments?: VoiceTranscriptSegment[]
}
