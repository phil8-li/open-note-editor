import type {
  DictationProvider,
  VoiceCaptureCallbacks,
  VoiceCaptureError,
  VoiceCaptureOptions,
  VoiceCaptureSession,
  VoiceEngineStatus,
  VoiceFormatRequest,
  VoiceFormatResult,
  VoiceLongAudioProgress,
  VoiceLongAudioSessionHandle,
  VoiceProvider,
  VoiceTranscriptionResult,
} from "./voice.ts"
import { detectVoiceLanguages } from "./voice-languages.ts"

/**
 * Optional external & long-audio voice provider adapter, cleanly separated from
 * the built-in local ASR server adapter (`./local-voice-provider.ts`).
 *
 * Aligns structurally with `@phil8-li/open-local-voice-runtime`'s
 * `createLongAudioSession` progress/confirmedRange/gaps/cancel/error contract
 * without adding any runtime dependency on a sibling package.
 */

export type ExternalVoiceSessionDriver = {
  /** Feed a new long-audio progress snapshot into the editor voice session. */
  emitProgress: (progress: VoiceLongAudioProgress) => void
  /** Emit an interim transcript update (never mutates the editor document). */
  emitInterim: (text: string, meta?: Partial<VoiceTranscriptionResult>) => void
  /** Emit input loudness meter samples (0..1). */
  emitLevel: (rms: number, bands?: readonly number[]) => void
  /** Emit engine status updates. */
  emitEngine: (status: VoiceEngineStatus) => void
  /** Signal active capture readiness (mic/stream opened). */
  emitStarted: () => void
  /** Complete capture once with a final transcript (guarded against duplicate calls). */
  emitFinal: (result: VoiceTranscriptionResult) => void
  /** Fail capture cleanly (preserves confirmed text on unrecoverable error; keeps resumable on recoverable). */
  emitError: (error: VoiceCaptureError) => void
}

export type ExternalVoiceConnection = {
  /** Optional long-audio session handle (for example from `createLongAudioSession`). */
  session?: VoiceLongAudioSessionHandle
  stop: () => void
  abort?: () => void
  resume?: () => void
  cancel?: () => void
}

export type ExternalVoiceProviderOptions = {
  id: string
  label: string
  model?: string
  supportsLongAudio?: boolean
  checkHealth?: (signal?: AbortSignal) => Promise<VoiceEngineStatus>
  /**
   * Host-owned capture transport. Receives a guarded `ExternalVoiceSessionDriver`
   * that enforces at-most-once `onFinal`, suppresses post-abort/cancel callbacks,
   * and maps `VoiceLongAudioProgress` transitions to editor voice callbacks.
   */
  connect: (
    driver: ExternalVoiceSessionDriver,
    options: VoiceCaptureOptions,
  ) => ExternalVoiceConnection | Promise<ExternalVoiceConnection>
  formatTranscript?: (request: VoiceFormatRequest, signal?: AbortSignal) => Promise<VoiceFormatResult>
}

function buildFinalFromProgress(progress: VoiceLongAudioProgress, model: string): VoiceTranscriptionResult {
  const spoken = progress.finalText.trim()
  const { detectedLanguages, language } = detectVoiceLanguages(spoken)
  return {
    text: spoken,
    rawText: spoken,
    segments: [],
    language,
    detectedLanguages,
    durationMs: Math.max(0, Math.round(progress.elapsedMs)),
    inferenceMs: 0,
    model,
  }
}

/**
 * Wraps an optional external or long-audio voice backend (such as
 * `@phil8-li/open-local-voice-runtime`'s `createLongAudioSession`) as a standard
 * `VoiceProvider` for `useVoiceNote` and `NoteEditor`.
 *
 * Guarantees:
 * - Interim & partial long-audio updates never mutate the editor document.
 * - `onFinal` and `onEnd` fire at most once even under duplicate completion events.
 * - Recoverable errors pause capture with `retryFromSample` & `retryHint` while
 *   keeping the confirmed prefix intact for `resume()`.
 * - Unrecoverable errors degrade cleanly to a reviewable draft of the confirmed prefix.
 * - `cancel()` / `abort()` immediately silences late events and releases transport state.
 */
export function createExternalVoiceProvider(options: ExternalVoiceProviderOptions): VoiceProvider {
  const modelName = options.model ?? options.id
  const supportsLongAudio = options.supportsLongAudio ?? true

  const startCapture = (
    callbacks: VoiceCaptureCallbacks,
    captureOptions: VoiceCaptureOptions = {},
  ): VoiceCaptureSession => {
    let closed = false
    let finalized = false
    let stopRequested = false
    let stopDispatched = false
    let connection: ExternalVoiceConnection | null = null

    const finishOnce = () => {
      if (closed) return
      closed = true
      callbacks.onEnd?.()
    }

    const deliverFinalOnce = (result: VoiceTranscriptionResult) => {
      if (closed || finalized) return
      finalized = true
      callbacks.onFinal(result)
      finishOnce()
    }

    const driver: ExternalVoiceSessionDriver = {
      emitStarted: () => {
        if (closed || finalized) return
        callbacks.onStarted?.()
      },
      emitEngine: status => {
        if (closed || finalized) return
        callbacks.onEngine?.(status)
      },
      emitLevel: (rms, bands) => {
        if (closed || finalized) return
        callbacks.onLevel?.(rms, bands)
      },
      emitInterim: (text, meta) => {
        if (closed || finalized) return
        callbacks.onInterim?.(text, meta)
      },
      emitProgress: progress => {
        if (closed || finalized) return
        callbacks.onProgress?.(progress)
        if (progress.state === "recording") {
          const combined = progress.finalText && progress.partialText
            ? `${progress.finalText} ${progress.partialText}`
            : (progress.finalText || progress.partialText)
          callbacks.onInterim?.(combined)
          return
        }
        if (progress.state === "recoverable") {
          const err = progress.error
          callbacks.onError({
            code: "transcription-failed",
            message: err?.reason
              ? `Voice capture paused (${err.reason}). ${err.retryHint || "Resume to continue."}`
              : "Voice capture paused on a recoverable error. Resume to continue.",
            recoverable: true,
            retryHint: err?.retryHint ?? "Resume from retryFromSample",
            retryFromSample: progress.retryFromSample,
          })
          return
        }
        if (progress.state === "failed") {
          const err = progress.error
          callbacks.onError({
            code: "transcription-failed",
            message: err?.reason
              ? `Voice capture stopped (${err.reason}). Confirmed transcript is kept.`
              : "Voice capture failed. Confirmed transcript is kept.",
            recoverable: false,
            ...(err?.retryHint ? { retryHint: err.retryHint } : {}),
            retryFromSample: progress.retryFromSample,
          })
          finishOnce()
          return
        }
        if (progress.state === "cancelled") {
          closed = true
          return
        }
        if (progress.state === "completed") {
          deliverFinalOnce(buildFinalFromProgress(progress, modelName))
        }
      },
      emitFinal: result => {
        deliverFinalOnce(result)
      },
      emitError: error => {
        if (closed || finalized) return
        callbacks.onError(error)
        if (!error.recoverable) finishOnce()
      },
    }

    const stopSession = () => {
      if (closed || finalized) return
      stopRequested = true
      if (!connection || stopDispatched) return
      stopDispatched = true
      try {
        connection.stop()
        if (!closed && !finalized) {
          const finished = connection.session?.finish?.()
          if (finished) driver.emitProgress(finished)
        }
      } catch (error) {
        driver.emitError({
          code: "transcription-failed",
          message: error instanceof Error && error.message ? error.message : "Failed to finalize external voice capture.",
          recoverable: false,
        })
      }
    }

    const abortSession = () => {
      if (closed) return
      closed = true
      const conn = connection
      connection = null
      try {
        conn?.session?.cancel?.()
        ;(conn?.abort ?? conn?.cancel)?.()
      } catch { /* Already stopped. */ }
    }

    const resumeSession = () => {
      if (closed || finalized || !connection) return
      stopRequested = false
      stopDispatched = false
      try {
        const resumed = connection.session?.resume?.()
        connection.resume?.()
        if (resumed) driver.emitProgress(resumed)
      } catch (error) {
        driver.emitError({
          code: "transcription-failed",
          message: error instanceof Error && error.message ? error.message : "Failed to resume voice capture.",
          recoverable: false,
        })
      }
    }

    const emitStatus: VoiceEngineStatus = {
      kind: "external",
      label: options.label,
      model: modelName,
    }

    void (async () => {
      await Promise.resolve()
      if (closed) return
      callbacks.onEngine?.(emitStatus)
      try {
        const maybeConnected = options.connect(driver, captureOptions)
        const connected = maybeConnected && typeof (maybeConnected as Promise<ExternalVoiceConnection>).then === "function"
          ? await maybeConnected
          : maybeConnected as ExternalVoiceConnection
        if (closed) {
          try { (connected.cancel ?? connected.abort)?.() } catch { /* Already stopped. */ }
          return
        }
        connection = connected
        if (stopRequested) {
          stopSession()
        }
      } catch (error) {
        if (closed) return
        callbacks.onError({
          code: "server-unreachable",
          message: error instanceof Error && error.message ? error.message : `Could not connect to ${options.label}.`,
          recoverable: false,
        })
        finishOnce()
      }
    })()

    return {
      stop: stopSession,
      abort: abortSession,
      cancel: abortSession,
      resume: resumeSession,
    }
  }

  const provider: VoiceProvider = {
    id: options.id,
    label: options.label,
    kind: supportsLongAudio ? "long-audio" : "external",
    supportsLongAudio,
    checkHealth: options.checkHealth ?? (async () => ({
      kind: "external",
      label: options.label,
      model: modelName,
    })),
    startCapture,
    ...(options.formatTranscript ? { formatTranscript: options.formatTranscript } : {}),
    asDictationProvider: (captureOptions): DictationProvider => callbacks => {
      let failed = false
      return provider.startCapture({
        onStarted: () => callbacks.onStart?.(),
        onInterim: spoken => callbacks.onTranscript(spoken),
        onFinal: result => callbacks.onTranscript(result.rawText || result.text),
        onError: err => { if (!err.recoverable) { failed = true; callbacks.onError() } },
        onEnd: () => { if (!failed) callbacks.onEnd() },
      }, captureOptions)
    },
  }
  return provider
}
