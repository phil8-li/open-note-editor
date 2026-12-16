import type { DictationProvider, VoiceFormatter, VoiceLanguageMode, VoiceProvider, VoiceServerHealth, VoiceTranscriptionResult } from "./voice.ts";
/**
 * Browser adapter for the local open-source voice server (`npm run voice:server`,
 * MLX Qwen3-ASR + a local formatter LLM on 127.0.0.1). Every browser API is used
 * inside functions behind feature checks, so importing this module is safe in
 * Node, workers and server rendering.
 */
export declare const DEFAULT_LOCAL_VOICE_SERVER_URL = "http://127.0.0.1:8765";
export type LocalVoiceProviderOptions = {
    serverUrl?: string;
    fetcher?: typeof fetch;
    /** Used when the local server is not running or its speech model failed to load. */
    fallbackDictation?: DictationProvider;
    /** How often audio recorded so far is re-transcribed for live text. Default 1600 ms. */
    interimIntervalMs?: number;
    language?: VoiceLanguageMode;
    hotwords?: readonly string[];
    /**
     * How long to wait for the microphone (permission prompt included) before the take fails
     * with a clear message. Default 30 000 ms. `stop()` before the microphone opens ends the
     * take at once with an empty transcript.
     */
    micTimeoutMs?: number;
    /** How the fallback recognizer treats audio, for an honest engine label. Default "browser-managed". */
    fallbackKind?: "browser-on-device" | "browser-managed";
};
type ServerErrorCode = "server-unreachable" | "transcription-failed";
/** Failure of a local voice server request. `loading` is true while the speech model warms up (HTTP 503). */
export declare class LocalVoiceServerError extends Error {
    readonly code: ServerErrorCode;
    readonly status?: number;
    readonly loading: boolean;
    constructor(code: ServerErrorCode, message: string, options?: {
        status?: number;
        loading?: boolean;
        cause?: unknown;
    });
}
/** `GET /health`. Resolves null when the server is unreachable, slow (default 1500 ms) or answers nonsense. */
export declare function checkLocalVoiceServerHealth(serverUrl?: string, options?: {
    fetcher?: typeof fetch;
    signal?: AbortSignal;
    timeoutMs?: number;
}): Promise<VoiceServerHealth | null>;
/** Alias of `checkLocalVoiceServerHealth`. */
export declare const checkLocalVoiceServer: typeof checkLocalVoiceServerHealth;
/**
 * Transcribe recorded, uploaded or sample audio with the local server
 * (`POST /transcribe`, multipart). EN, ZH and code-switched speech are
 * recognized together when `language` is "auto".
 */
export declare function transcribeAudioBlob(audio: Blob, options?: {
    serverUrl?: string;
    language?: VoiceLanguageMode;
    interim?: boolean;
    hotwords?: readonly string[];
    fetcher?: typeof fetch;
    signal?: AbortSignal;
}): Promise<VoiceTranscriptionResult>;
/** A formatter bound to one server. Falls back to the local heuristic formatter when the server is unavailable. */
export declare function createLocalVoiceFormatter(server?: string | {
    serverUrl?: string;
    fetcher?: typeof fetch;
    timeoutMs?: number;
}): VoiceFormatter;
/** Perceptual 0..1 loudness of time-domain samples (-1..1): RMS with a gentle curve so speech fills the meter. */
export declare function measureVoiceLevel(samples: ArrayLike<number>): number;
/** `count` log-spaced 0..1 band energies (80 Hz to 8 kHz) from analyser byte frequency data. */
export declare function measureVoiceBands(spectrum: ArrayLike<number>, sampleRate: number, count?: number): number[];
/**
 * Microphone capture through the local voice server: MediaRecorder (WebM/Opus,
 * MP4 or Ogg), a 60 ms AnalyserNode meter (`onLevel` with level and bands),
 * periodic `interim=true` uploads for live text, and one final full-audio
 * upload on stop for the most accurate EN + ZH transcript. When the server is
 * offline, `fallbackDictation` (for example browser speech) takes over.
 * `abort()` releases the microphone, audio graph, timers and requests at once.
 */
export declare function createLocalVoiceProvider(options?: LocalVoiceProviderOptions): VoiceProvider;
export {};
