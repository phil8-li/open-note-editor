// src/voice-health.ts
var DEFAULT_LOCAL_VOICE_SERVER_URL = "http://127.0.0.1:8765";
var baseUrl = (serverUrl) => (serverUrl ?? DEFAULT_LOCAL_VOICE_SERVER_URL).trim().replace(/\/+$/u, "");
var resolveFetch = (fetcher) => fetcher ?? (typeof fetch === "function" ? fetch.bind(globalThis) : void 0);
var text = (value, fallback = "") => typeof value === "string" ? value : fallback;
function deadline(outer, ms) {
  const controller = new AbortController();
  const relay = () => controller.abort(outer?.reason);
  if (outer?.aborted) controller.abort(outer.reason);
  else outer?.addEventListener("abort", relay, { once: true });
  const timer = setTimeout(() => controller.abort(new DOMException("The request timed out.", "TimeoutError")), ms);
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", relay);
    }
  };
}
function readHealth(value) {
  if (!value || typeof value !== "object") return null;
  const record = value;
  const asr = record.asr;
  const formatter = record.formatter;
  if (!asr || typeof asr !== "object") return null;
  return {
    ok: record.ok !== false,
    asr: {
      ready: asr.ready === true,
      model: text(asr.model, "unknown"),
      engine: text(asr.engine, "mlx-audio"),
      loading: asr.loading === true,
      error: typeof asr.error === "string" && asr.error ? asr.error : null
    },
    formatter: {
      ready: formatter?.ready === true,
      model: text(formatter?.model, "bilingual-heuristic-v1"),
      engine: text(formatter?.engine, "heuristic"),
      mode: formatter?.mode === "local-llm" ? "local-llm" : "heuristic"
    },
    languages: Array.isArray(record.languages) ? record.languages.filter((item) => typeof item === "string") : ["auto", "en", "zh"]
  };
}
async function checkLocalVoiceServerHealth(serverUrl = DEFAULT_LOCAL_VOICE_SERVER_URL, options = {}) {
  const fetcher = resolveFetch(options.fetcher);
  if (!fetcher || options.signal?.aborted) return null;
  const limit = deadline(options.signal, options.timeoutMs ?? 1500);
  try {
    const response = await fetcher(`${baseUrl(serverUrl)}/health`, { method: "GET", headers: { accept: "application/json" }, signal: limit.signal });
    if (!response.ok) return null;
    return readHealth(await response.json());
  } catch {
    return null;
  } finally {
    limit.done();
  }
}
var checkLocalVoiceServer = checkLocalVoiceServerHealth;
export {
  DEFAULT_LOCAL_VOICE_SERVER_URL,
  baseUrl,
  checkLocalVoiceServer,
  checkLocalVoiceServerHealth,
  resolveFetch,
  text
};
