// src/external-voice-provider.ts
import { detectVoiceLanguages } from "./voice-languages.js";
function buildFinalFromProgress(progress, model) {
  const spoken = progress.finalText.trim();
  const { detectedLanguages, language } = detectVoiceLanguages(spoken);
  return {
    text: spoken,
    rawText: spoken,
    segments: [],
    language,
    detectedLanguages,
    durationMs: Math.max(0, Math.round(progress.elapsedMs)),
    inferenceMs: 0,
    model
  };
}
function createExternalVoiceProvider(options) {
  const modelName = options.model ?? options.id;
  const supportsLongAudio = options.supportsLongAudio ?? true;
  const startCapture = (callbacks, captureOptions = {}) => {
    let aborted = false;
    let terminal = false;
    let ended = false;
    let stopRequested = false;
    let stopDispatched = false;
    let connection = null;
    const hasExplicitRecordingId = captureOptions.recordingId !== void 0;
    const explicitRecordingIdValid = typeof captureOptions.recordingId === "string" && captureOptions.recordingId.trim().length > 0;
    const invalidExplicitRecordingId = hasExplicitRecordingId && !explicitRecordingIdValid;
    let expectedRecordingId = hasExplicitRecordingId && explicitRecordingIdValid ? captureOptions.recordingId : void 0;
    const finishOnce = () => {
      if (ended || aborted) return;
      ended = true;
      callbacks.onEnd?.();
    };
    const cleanupConnection = (conn) => {
      if (!conn) return;
      try {
        conn.session?.cancel?.();
      } catch {
      }
      try {
        if (typeof conn.abort === "function") conn.abort();
        else if (typeof conn.cancel === "function") conn.cancel();
      } catch {
      }
    };
    const deliverFinalOnce = (result) => {
      if (aborted || terminal || ended) return;
      terminal = true;
      callbacks.onFinal(result);
      if (!aborted) finishOnce();
    };
    const driver = {
      emitStarted: () => {
        if (aborted || terminal || ended) return;
        callbacks.onStarted?.();
      },
      emitEngine: (status) => {
        if (aborted || terminal || ended) return;
        callbacks.onEngine?.(status);
      },
      emitLevel: (rms, bands) => {
        if (aborted || terminal || ended) return;
        callbacks.onLevel?.(rms, bands);
      },
      emitInterim: (text, meta) => {
        if (aborted || terminal || ended) return;
        callbacks.onInterim?.(text, meta);
      },
      emitProgress: (progress) => {
        if (aborted || terminal || ended) return;
        if (invalidExplicitRecordingId) return;
        const incomingId = typeof progress.recordingId === "string" ? progress.recordingId : "";
        if (!incomingId.trim()) return;
        if (expectedRecordingId !== void 0 && incomingId !== expectedRecordingId) return;
        if (expectedRecordingId === void 0) expectedRecordingId = incomingId;
        const isTerminal = progress.state === "failed" || progress.state === "cancelled" || progress.state === "completed";
        if (isTerminal) terminal = true;
        callbacks.onProgress?.(progress);
        if (aborted || ended) return;
        if (progress.state === "recording") {
          if (terminal) return;
          const combined = progress.finalText && progress.partialText ? `${progress.finalText} ${progress.partialText}` : progress.finalText || progress.partialText;
          callbacks.onInterim?.(combined);
          return;
        }
        if (progress.state === "recoverable") {
          if (terminal) return;
          const err = progress.error;
          callbacks.onError({
            code: "transcription-failed",
            message: err?.reason ? `Voice capture paused (${err.reason}). ${err.retryHint || "Resume to continue."}` : "Voice capture paused on a recoverable error. Resume to continue.",
            recoverable: true,
            retryHint: err?.retryHint ?? "Resume from retryFromSample",
            retryFromSample: progress.retryFromSample
          });
          return;
        }
        if (progress.state === "failed") {
          const err = progress.error;
          callbacks.onError({
            code: "transcription-failed",
            message: err?.reason ? `Voice capture stopped (${err.reason}). Confirmed transcript is kept.` : "Voice capture failed. Confirmed transcript is kept.",
            recoverable: false,
            ...err?.retryHint ? { retryHint: err.retryHint } : {},
            retryFromSample: progress.retryFromSample
          });
          if (!aborted) finishOnce();
          return;
        }
        if (progress.state === "cancelled") {
          if (!aborted) finishOnce();
          return;
        }
        if (progress.state === "completed") {
          callbacks.onFinal(buildFinalFromProgress(progress, modelName));
          if (!aborted) finishOnce();
        }
      },
      emitFinal: (result) => {
        deliverFinalOnce(result);
      },
      emitError: (error) => {
        if (aborted || terminal || ended) return;
        if (!error.recoverable) terminal = true;
        callbacks.onError(error);
        if (!error.recoverable && !aborted) finishOnce();
      }
    };
    const stopSession = () => {
      if (aborted || terminal || ended) return;
      stopRequested = true;
      if (!connection || stopDispatched) return;
      stopDispatched = true;
      try {
        connection.stop();
        if (!aborted && !terminal && !ended) {
          const finished = connection.session?.finish?.();
          if (finished) driver.emitProgress(finished);
        }
      } catch (error) {
        driver.emitError({
          code: "transcription-failed",
          message: error instanceof Error && error.message ? error.message : "Failed to finalize external voice capture.",
          recoverable: false
        });
      }
    };
    const abortSession = () => {
      if (aborted) return;
      aborted = true;
      terminal = true;
      ended = true;
      const conn = connection;
      connection = null;
      cleanupConnection(conn);
    };
    const resumeSession = () => {
      if (aborted || terminal || ended || !connection) return;
      stopRequested = false;
      stopDispatched = false;
      try {
        const resumed = connection.session?.resume?.();
        connection.resume?.();
        if (resumed) driver.emitProgress(resumed);
      } catch (error) {
        driver.emitError({
          code: "transcription-failed",
          message: error instanceof Error && error.message ? error.message : "Failed to resume voice capture.",
          recoverable: false
        });
      }
    };
    const emitStatus = {
      kind: "external",
      label: options.label,
      model: modelName
    };
    void (async () => {
      await Promise.resolve();
      if (aborted || terminal || ended) return;
      callbacks.onEngine?.(emitStatus);
      if (aborted || terminal || ended) return;
      try {
        const maybeConnected = options.connect(driver, captureOptions);
        const connected = maybeConnected && typeof maybeConnected.then === "function" ? await maybeConnected : maybeConnected;
        if (aborted || ended) {
          cleanupConnection(connected);
          return;
        }
        connection = connected;
        if (stopRequested && !terminal) {
          stopSession();
        }
      } catch (error) {
        if (aborted || terminal || ended) return;
        terminal = true;
        callbacks.onError({
          code: "server-unreachable",
          message: error instanceof Error && error.message ? error.message : `Could not connect to ${options.label}.`,
          recoverable: false
        });
        if (!aborted) finishOnce();
      }
    })();
    return {
      stop: stopSession,
      abort: abortSession,
      cancel: abortSession,
      resume: resumeSession
    };
  };
  const provider = {
    id: options.id,
    label: options.label,
    kind: supportsLongAudio ? "long-audio" : "external",
    supportsLongAudio,
    checkHealth: options.checkHealth ?? (async () => ({
      kind: "external",
      label: options.label,
      model: modelName
    })),
    startCapture,
    ...options.formatTranscript ? { formatTranscript: options.formatTranscript } : {},
    asDictationProvider: (captureOptions) => (callbacks) => {
      let failed = false;
      return provider.startCapture({
        onStarted: () => callbacks.onStart?.(),
        onInterim: (spoken) => callbacks.onTranscript(spoken),
        onFinal: (result) => callbacks.onTranscript(result.rawText || result.text),
        onError: (err) => {
          if (!err.recoverable) {
            failed = true;
            callbacks.onError();
          }
        },
        onEnd: () => {
          if (!failed) callbacks.onEnd();
        }
      }, captureOptions);
    }
  };
  return provider;
}
export {
  createExternalVoiceProvider
};
