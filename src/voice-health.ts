import type { VoiceServerHealth } from "./voice.ts"

export const DEFAULT_LOCAL_VOICE_SERVER_URL = "http://127.0.0.1:8765"

export const baseUrl = (serverUrl?: string) => (serverUrl ?? DEFAULT_LOCAL_VOICE_SERVER_URL).trim().replace(/\/+$/u, "")
export const resolveFetch = (fetcher?: typeof fetch) => fetcher ?? (typeof fetch === "function" ? fetch.bind(globalThis) : undefined)
export const text = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback)

/** An AbortSignal that fires on the caller's abort or after `ms`. */
function deadline(outer: AbortSignal | undefined, ms: number) {
  const controller = new AbortController()
  const relay = () => controller.abort(outer?.reason)
  if (outer?.aborted) controller.abort(outer.reason)
  else outer?.addEventListener("abort", relay, { once: true })
  const timer = setTimeout(() => controller.abort(new DOMException("The request timed out.", "TimeoutError")), ms)
  return {
    signal: controller.signal,
    done: () => { clearTimeout(timer); outer?.removeEventListener("abort", relay) },
  }
}

function readHealth(value: unknown): VoiceServerHealth | null {
  if (!value || typeof value !== "object") return null
  const record = value as Record<string, unknown>
  const asr = record.asr as Record<string, unknown> | undefined
  const formatter = record.formatter as Record<string, unknown> | undefined
  if (!asr || typeof asr !== "object") return null
  return {
    ok: record.ok !== false,
    asr: {
      ready: asr.ready === true,
      model: text(asr.model, "unknown"),
      engine: text(asr.engine, "mlx-audio"),
      loading: asr.loading === true,
      error: typeof asr.error === "string" && asr.error ? asr.error : null,
    },
    formatter: {
      ready: formatter?.ready === true,
      model: text(formatter?.model, "bilingual-heuristic-v1"),
      engine: text(formatter?.engine, "heuristic"),
      mode: formatter?.mode === "local-llm" ? "local-llm" : "heuristic",
    },
    languages: Array.isArray(record.languages) ? record.languages.filter((item): item is string => typeof item === "string") : ["auto", "en", "zh"],
  }
}

/** `GET /health`. Resolves null when the server is unreachable, slow (default 1500 ms) or answers nonsense. */
export async function checkLocalVoiceServerHealth(
  serverUrl: string = DEFAULT_LOCAL_VOICE_SERVER_URL,
  options: { fetcher?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<VoiceServerHealth | null> {
  const fetcher = resolveFetch(options.fetcher)
  if (!fetcher || options.signal?.aborted) return null
  const limit = deadline(options.signal, options.timeoutMs ?? 1500)
  try {
    const response = await fetcher(`${baseUrl(serverUrl)}/health`, { method: "GET", headers: { accept: "application/json" }, signal: limit.signal })
    if (!response.ok) return null
    return readHealth(await response.json())
  } catch {
    return null
  } finally {
    limit.done()
  }
}

/** Alias of `checkLocalVoiceServerHealth`. */
export const checkLocalVoiceServer = checkLocalVoiceServerHealth
