import type { VoiceServerHealth } from "./voice.ts";
export declare const DEFAULT_LOCAL_VOICE_SERVER_URL = "http://127.0.0.1:8765";
export declare const baseUrl: (serverUrl?: string) => string;
export declare const resolveFetch: (fetcher?: typeof fetch) => typeof fetch | undefined;
export declare const text: (value: unknown, fallback?: string) => string;
/** `GET /health`. Resolves null when the server is unreachable, slow (default 1500 ms) or answers nonsense. */
export declare function checkLocalVoiceServerHealth(serverUrl?: string, options?: {
    fetcher?: typeof fetch;
    signal?: AbortSignal;
    timeoutMs?: number;
}): Promise<VoiceServerHealth | null>;
/** Alias of `checkLocalVoiceServerHealth`. */
export declare const checkLocalVoiceServer: typeof checkLocalVoiceServerHealth;
