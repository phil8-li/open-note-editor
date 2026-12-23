import type { VoiceCaptureError, VoiceCaptureOptions, VoiceEngineStatus, VoiceFormatRequest, VoiceFormatResult, VoiceLongAudioProgress, VoiceLongAudioSessionHandle, VoiceProvider, VoiceTranscriptionResult } from "./voice.ts";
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
    emitProgress: (progress: VoiceLongAudioProgress) => void;
    /** Emit an interim transcript update (never mutates the editor document). */
    emitInterim: (text: string, meta?: Partial<VoiceTranscriptionResult>) => void;
    /** Emit input loudness meter samples (0..1). */
    emitLevel: (rms: number, bands?: readonly number[]) => void;
    /** Emit engine status updates. */
    emitEngine: (status: VoiceEngineStatus) => void;
    /** Signal active capture readiness (mic/stream opened). */
    emitStarted: () => void;
    /** Complete capture once with a final transcript (guarded against duplicate calls). */
    emitFinal: (result: VoiceTranscriptionResult) => void;
    /** Fail capture cleanly (preserves confirmed text on unrecoverable error; keeps resumable on recoverable). */
    emitError: (error: VoiceCaptureError) => void;
};
export type ExternalVoiceConnection = {
    /** Optional long-audio session handle (for example from `createLongAudioSession`). */
    session?: VoiceLongAudioSessionHandle;
    stop: () => void;
    abort?: () => void;
    resume?: () => void;
    cancel?: () => void;
};
export type ExternalVoiceProviderOptions = {
    id: string;
    label: string;
    model?: string;
    supportsLongAudio?: boolean;
    checkHealth?: (signal?: AbortSignal) => Promise<VoiceEngineStatus>;
    /**
     * Host-owned capture transport. Receives a guarded `ExternalVoiceSessionDriver`
     * that enforces at-most-once `onFinal`, suppresses post-abort/cancel callbacks,
     * and maps `VoiceLongAudioProgress` transitions to editor voice callbacks.
     */
    connect: (driver: ExternalVoiceSessionDriver, options: VoiceCaptureOptions) => ExternalVoiceConnection | Promise<ExternalVoiceConnection>;
    formatTranscript?: (request: VoiceFormatRequest, signal?: AbortSignal) => Promise<VoiceFormatResult>;
};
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
export declare function createExternalVoiceProvider(options: ExternalVoiceProviderOptions): VoiceProvider;
