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
    let closed = false;
    let finalized = false;
    let stopRequested = false;
    let stopDispatched = false;
    let connection = null;
    const finishOnce = () => {
      if (closed) return;
      closed = true;
      callbacks.onEnd?.();
    };
    const deliverFinalOnce = (result) => {
      if (closed || finalized) return;
      finalized = true;
      callbacks.onFinal(result);
      finishOnce();
    };
    const driver = {
      emitStarted: () => {
        if (closed || finalized) return;
        callbacks.onStarted?.();
      },
      emitEngine: (status) => {
        if (closed || finalized) return;
        callbacks.onEngine?.(status);
      },
      emitLevel: (rms, bands) => {
        if (closed || finalized) return;
        callbacks.onLevel?.(rms, bands);
      },
      emitInterim: (text, meta) => {
        if (closed || finalized) return;
        callbacks.onInterim?.(text, meta);
      },
      emitProgress: (progress) => {
        if (closed || finalized) return;
        callbacks.onProgress?.(progress);
        if (progress.state === "recording") {
          const combined = progress.finalText && progress.partialText ? `${progress.finalText} ${progress.partialText}` : progress.finalText || progress.partialText;
          callbacks.onInterim?.(combined);
          return;
        }
        if (progress.state === "recoverable") {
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
          finishOnce();
          return;
        }
        if (progress.state === "cancelled") {
          closed = true;
          return;
        }
        if (progress.state === "completed") {
          deliverFinalOnce(buildFinalFromProgress(progress, modelName));
        }
      },
      emitFinal: (result) => {
        deliverFinalOnce(result);
      },
      emitError: (error) => {
        if (closed || finalized) return;
        callbacks.onError(error);
        if (!error.recoverable) finishOnce();
      }
    };
    const stopSession = () => {
      if (closed || finalized) return;
      stopRequested = true;
      if (!connection || stopDispatched) return;
      stopDispatched = true;
      try {
        connection.stop();
        if (!closed && !finalized) {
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
      if (closed) return;
      closed = true;
      const conn = connection;
      connection = null;
      try {
        conn?.session?.cancel?.();
        (conn?.abort ?? conn?.cancel)?.();
      } catch {
      }
    };
    const resumeSession = () => {
      if (closed || finalized || !connection) return;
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
      if (closed) return;
      callbacks.onEngine?.(emitStatus);
      try {
        const maybeConnected = options.connect(driver, captureOptions);
        const connected = maybeConnected && typeof maybeConnected.then === "function" ? await maybeConnected : maybeConnected;
        if (closed) {
          try {
            (connected.cancel ?? connected.abort)?.();
          } catch {
          }
          return;
        }
        connection = connected;
        if (stopRequested) {
          stopSession();
        }
      } catch (error) {
        if (closed) return;
        callbacks.onError({
          code: "server-unreachable",
          message: error instanceof Error && error.message ? error.message : `Could not connect to ${options.label}.`,
          recoverable: false
        });
        finishOnce();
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
