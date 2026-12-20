import { detectVoiceLanguages, formatVoiceTranscript } from "./voice-format.js";
/**
 * Browser adapter for the local open-source voice server (`npm run voice:server`,
 * MLX Qwen3-ASR + a local formatter LLM on 127.0.0.1). Every browser API is used
 * inside functions behind feature checks, so importing this module is safe in
 * Node, workers and server rendering.
 */
export const DEFAULT_LOCAL_VOICE_SERVER_URL = "http://127.0.0.1:8765";
/** Failure of a local voice server request. `loading` is true while the speech model warms up (HTTP 503). */
export class LocalVoiceServerError extends Error {
    code;
    status;
    loading;
    constructor(code, message, options = {}) {
        super(message, options.cause === undefined ? undefined : { cause: options.cause });
        this.name = "LocalVoiceServerError";
        this.code = code;
        this.status = options.status;
        this.loading = options.loading ?? false;
    }
}
const baseUrl = (serverUrl) => (serverUrl ?? DEFAULT_LOCAL_VOICE_SERVER_URL).trim().replace(/\/+$/u, "");
const resolveFetch = (fetcher) => fetcher ?? (typeof fetch === "function" ? fetch.bind(globalThis) : undefined);
const text = (value, fallback = "") => (typeof value === "string" ? value : fallback);
const count = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
const abortReason = (signal) => signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
/** An AbortSignal that fires on the caller's abort or after `ms`. */
function deadline(outer, ms) {
    const controller = new AbortController();
    const relay = () => controller.abort(outer?.reason);
    if (outer?.aborted)
        controller.abort(outer.reason);
    else
        outer?.addEventListener("abort", relay, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException("The request timed out.", "TimeoutError")), ms);
    return {
        signal: controller.signal,
        done: () => { clearTimeout(timer); outer?.removeEventListener("abort", relay); },
    };
}
function readHealth(value) {
    if (!value || typeof value !== "object")
        return null;
    const record = value;
    const asr = record.asr;
    const formatter = record.formatter;
    if (!asr || typeof asr !== "object")
        return null;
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
        languages: Array.isArray(record.languages) ? record.languages.filter((item) => typeof item === "string") : ["auto", "en", "zh"],
    };
}
/** `GET /health`. Resolves null when the server is unreachable, slow (default 1500 ms) or answers nonsense. */
export async function checkLocalVoiceServerHealth(serverUrl = DEFAULT_LOCAL_VOICE_SERVER_URL, options = {}) {
    const fetcher = resolveFetch(options.fetcher);
    if (!fetcher || options.signal?.aborted)
        return null;
    const limit = deadline(options.signal, options.timeoutMs ?? 1500);
    try {
        const response = await fetcher(`${baseUrl(serverUrl)}/health`, { method: "GET", headers: { accept: "application/json" }, signal: limit.signal });
        if (!response.ok)
            return null;
        return readHealth(await response.json());
    }
    catch {
        return null;
    }
    finally {
        limit.done();
    }
}
/** Alias of `checkLocalVoiceServerHealth`. */
export const checkLocalVoiceServer = checkLocalVoiceServerHealth;
function readLanguage(value) {
    return value === "en" || value === "zh" || value === "mixed" ? value : undefined;
}
function readTranscription(value, durationFallback = 0) {
    if (!value || typeof value !== "object")
        throw new LocalVoiceServerError("transcription-failed", "The voice server sent an unreadable transcript.");
    const record = value;
    const spoken = text(record.text);
    const rawText = text(record.rawText, spoken);
    const segments = Array.isArray(record.segments)
        ? record.segments.flatMap((entry) => {
            if (!entry || typeof entry !== "object")
                return [];
            const segment = entry;
            if (typeof segment.text !== "string")
                return [];
            return [{ start: count(segment.start), end: count(segment.end), text: segment.text, language: readLanguage(segment.language) ?? "en" }];
        })
        : [];
    const claimed = Array.isArray(record.detectedLanguages) ? record.detectedLanguages : [];
    let detectedLanguages = ["en", "zh"].filter(language => claimed.includes(language));
    const detected = detectVoiceLanguages(rawText || spoken);
    if (!detectedLanguages.length)
        detectedLanguages = detected.detectedLanguages;
    const language = readLanguage(record.language) ?? (detectedLanguages.length === 2 ? "mixed" : detectedLanguages[0] ?? "en");
    return {
        text: spoken || rawText,
        rawText,
        segments,
        language,
        detectedLanguages,
        durationMs: Math.round(count(record.durationMs) || durationFallback),
        inferenceMs: Math.round(count(record.inferenceMs)),
        ...(typeof record.rtf === "number" && Number.isFinite(record.rtf) ? { rtf: record.rtf } : {}),
        model: text(record.model, "unknown"),
    };
}
function fileName(type) {
    if (/mp4|m4a|aac/u.test(type))
        return "audio.mp4";
    if (/ogg/u.test(type))
        return "audio.ogg";
    if (/wav/u.test(type))
        return "audio.wav";
    if (/mpeg|mp3/u.test(type))
        return "audio.mp3";
    if (/flac/u.test(type))
        return "audio.flac";
    return "audio.webm";
}
/**
 * Transcribe recorded, uploaded or sample audio with the local server
 * (`POST /transcribe`, multipart). EN, ZH and code-switched speech are
 * recognized together when `language` is "auto".
 */
export async function transcribeAudioBlob(audio, options = {}) {
    const fetcher = resolveFetch(options.fetcher);
    if (!fetcher)
        throw new LocalVoiceServerError("server-unreachable", "This environment cannot reach the local voice server.");
    if (options.signal?.aborted)
        throw abortReason(options.signal);
    const form = new FormData();
    form.append("audio", audio, fileName(audio.type));
    form.append("language", options.language ?? "auto");
    form.append("interim", options.interim ? "true" : "false");
    const hotwords = (options.hotwords ?? []).map(word => word.trim()).filter(Boolean);
    if (hotwords.length)
        form.append("hotwords", JSON.stringify(hotwords));
    let response;
    try {
        response = await fetcher(`${baseUrl(options.serverUrl)}/transcribe`, { method: "POST", body: form, signal: options.signal });
    }
    catch (error) {
        if (options.signal?.aborted)
            throw abortReason(options.signal);
        throw new LocalVoiceServerError("server-unreachable", "Could not reach the local voice server.", { cause: error });
    }
    if (response.status === 503) {
        throw new LocalVoiceServerError("transcription-failed", "The local speech model is still loading.", { status: 503, loading: true });
    }
    if (!response.ok) {
        throw new LocalVoiceServerError("transcription-failed", `The local voice server could not transcribe the audio (HTTP ${response.status}).`, { status: response.status });
    }
    let body;
    try {
        body = await response.json();
    }
    catch (error) {
        throw new LocalVoiceServerError("transcription-failed", "The voice server sent an unreadable transcript.", { cause: error });
    }
    return readTranscription(body);
}
/** A formatter bound to one server. Falls back to the local heuristic formatter when the server is unavailable. */
export function createLocalVoiceFormatter(server) {
    const settings = typeof server === "string" || server === undefined ? { serverUrl: server } : server;
    return (request, signal) => formatVoiceTranscript(request, { ...settings, serverUrl: baseUrl(settings.serverUrl), signal });
}
// --- Metering --------------------------------------------------------------------
/** Perceptual 0..1 loudness of time-domain samples (-1..1): RMS with a gentle curve so speech fills the meter. */
export function measureVoiceLevel(samples) {
    if (!samples.length)
        return 0;
    let sum = 0;
    for (let index = 0; index < samples.length; index++)
        sum += samples[index] * samples[index];
    const rms = Math.sqrt(sum / samples.length);
    return Math.min(1, Math.pow(rms * 4.2, 0.72));
}
/** `count` log-spaced 0..1 band energies (80 Hz to 8 kHz) from analyser byte frequency data. */
export function measureVoiceBands(spectrum, sampleRate, count = 20) {
    const bins = spectrum.length;
    if (!bins || count < 1)
        return [];
    const nyquist = sampleRate / 2;
    const low = 80;
    const high = Math.min(8000, nyquist);
    const bands = [];
    for (let band = 0; band < count; band++) {
        const from = low * Math.pow(high / low, band / count);
        const to = low * Math.pow(high / low, (band + 1) / count);
        const start = Math.max(0, Math.floor((from / nyquist) * bins));
        const end = Math.min(bins, Math.max(start + 1, Math.ceil((to / nyquist) * bins)));
        let sum = 0;
        for (let index = start; index < end; index++)
            sum += spectrum[index];
        bands.push(Math.min(1, sum / (end - start) / 255));
    }
    return bands;
}
// --- Provider --------------------------------------------------------------------
function shortModel(model) {
    const name = model.split("/").at(-1) ?? model;
    return name.replace(/-(?:\d+bit|fp16|bf16|mlx|asr-fp16)$/iu, "") || name;
}
function micError(error) {
    const name = error?.name ?? "";
    if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
        return { code: "permission-denied", message: "Microphone access is blocked. Allow microphone access in browser settings, or try a demo sample." };
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
        return { code: "no-microphone", message: "No microphone found. Connect an input device and try again." };
    }
    if (name === "NotReadableError" || name === "TrackStartError") {
        return { code: "no-microphone", message: "The microphone is in use by another app. Close it and try again." };
    }
    return { code: "unsupported", message: "This browser cannot record audio here." };
}
const MIC_TIMEOUT = Symbol("microphone timeout");
function pickMimeType() {
    if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function")
        return "";
    return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find(type => MediaRecorder.isTypeSupported(type)) ?? "";
}
function textResult(spoken, durationMs, model) {
    const { detectedLanguages, language } = detectVoiceLanguages(spoken);
    return { text: spoken, rawText: spoken, segments: [], language, detectedLanguages, durationMs, inferenceMs: 0, model };
}
/**
 * Microphone capture through the local voice server: MediaRecorder (WebM/Opus,
 * MP4 or Ogg), a 60 ms AnalyserNode meter (`onLevel` with level and bands),
 * periodic `interim=true` uploads for live text, and one final full-audio
 * upload on stop for the most accurate EN + ZH transcript. When the server is
 * offline, `fallbackDictation` (for example browser speech) takes over.
 * `abort()` releases the microphone, audio graph, timers and requests at once.
 */
export function createLocalVoiceProvider(options = {}) {
    const serverUrl = baseUrl(options.serverUrl);
    const fetcher = options.fetcher;
    let cached;
    const readServer = async (signal) => {
        const health = await checkLocalVoiceServerHealth(serverUrl, { fetcher, signal, timeoutMs: 1500 });
        cached = { at: Date.now(), health };
        return health;
    };
    const fallbackStatus = (error) => options.fallbackDictation
        ? { kind: options.fallbackKind ?? "browser-managed", label: options.fallbackKind === "browser-on-device" ? "On-device · Browser" : "Browser speech", ...(error ? { error } : {}) }
        : { kind: "offline", label: "Speech engine offline", error: error ?? "Start the local voice server with npm run voice:server." };
    const statusFrom = (health) => {
        if (!health)
            return fallbackStatus();
        const formatter = { formatterMode: health.formatter.mode, formatterModel: health.formatter.model };
        if (health.asr.ready)
            return { kind: "local-mlx", label: `Local · ${shortModel(health.asr.model)}`, model: health.asr.model, ...formatter };
        if (health.asr.loading)
            return { kind: "local-mlx", label: "Loading model", model: health.asr.model, loading: true, ...formatter };
        return { ...fallbackStatus(health.asr.error ?? "The local speech model did not load."), ...formatter };
    };
    const startCapture = (callbacks, captureOptions = {}) => {
        const language = captureOptions.language ?? options.language ?? "auto";
        const hotwords = captureOptions.hotwords ?? options.hotwords;
        const interval = Math.max(600, captureOptions.interimIntervalMs ?? options.interimIntervalMs ?? 1600);
        const micTimeoutMs = Math.max(1, options.micTimeoutMs ?? 30_000);
        const controllers = new Set();
        const timers = new Set();
        const chunks = [];
        let aborted = false;
        let ended = false;
        let stopRequested = false;
        let recording = false;
        let startedAt = Date.now();
        let stream;
        let audioContext;
        let meter;
        let recorder;
        let fallback;
        let mimeType = "";
        const later = (run, ms) => {
            const timer = setTimeout(() => { timers.delete(timer); run(); }, ms);
            timers.add(timer);
        };
        const release = () => {
            recording = false;
            if (meter)
                clearInterval(meter);
            meter = undefined;
            timers.forEach(timer => clearTimeout(timer));
            timers.clear();
            stream?.getTracks().forEach(track => track.stop());
            stream = undefined;
            const context = audioContext;
            audioContext = undefined;
            if (context && context.state !== "closed")
                void context.close().catch(() => { });
        };
        const finish = () => {
            if (ended)
                return;
            ended = true;
            release();
            callbacks.onEnd?.();
        };
        const fail = (error) => {
            if (aborted || ended)
                return;
            callbacks.onError(error);
            finish();
        };
        const startMeter = (source) => {
            const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
            if (!Context || !callbacks.onLevel)
                return;
            try {
                const context = new Context();
                audioContext = context;
                void context.resume?.().catch(() => { });
                const analyser = context.createAnalyser();
                analyser.fftSize = 1024;
                analyser.smoothingTimeConstant = 0.55;
                context.createMediaStreamSource(source).connect(analyser);
                const samples = new Float32Array(analyser.fftSize);
                const spectrum = new Uint8Array(analyser.frequencyBinCount);
                meter = setInterval(() => {
                    if (aborted || ended)
                        return;
                    analyser.getFloatTimeDomainData(samples);
                    analyser.getByteFrequencyData(spectrum);
                    callbacks.onLevel?.(measureVoiceLevel(samples), measureVoiceBands(spectrum, context.sampleRate));
                }, 60);
            }
            catch { /* The meter is decoration; recording continues without it. */ }
        };
        const startFallback = (health) => {
            const dictation = options.fallbackDictation;
            if (!dictation)
                return false;
            callbacks.onEngine?.(statusFrom(health && !health.asr.ready && !health.asr.loading ? health : null));
            startedAt = Date.now();
            let latest = "";
            let fallbackStarted = false;
            const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
            const markFallbackStarted = () => {
                if (fallbackStarted || aborted || ended)
                    return;
                fallbackStarted = true;
                startedAt = Date.now();
                callbacks.onStarted?.();
                // Optional level meter beside browser speech once recognition is genuinely active.
                if (callbacks.onLevel)
                    void devices?.getUserMedia?.({ audio: true }).then(source => {
                        if (aborted || ended) {
                            source.getTracks().forEach(track => track.stop());
                            return;
                        }
                        stream = source;
                        startMeter(source);
                    }).catch(() => { });
            };
            try {
                fallback = dictation({
                    onStart: markFallbackStarted,
                    onTranscript: spoken => {
                        if (aborted || ended)
                            return;
                        markFallbackStarted();
                        latest = spoken;
                        callbacks.onInterim?.(spoken);
                    },
                    onEnd: () => {
                        if (aborted || ended)
                            return;
                        callbacks.onFinal(textResult(latest, Date.now() - startedAt, "browser-speech"));
                        finish();
                    },
                    onError: () => fail({ code: "transcription-failed", message: "Browser speech stopped. Check microphone access and try again." }),
                });
                if (aborted)
                    fallback.abort();
                else if (stopRequested)
                    fallback.stop();
            }
            catch {
                fail({ code: "unsupported", message: "Speech recognition is not available in this browser." });
            }
            return true;
        };
        const transcribeFinal = async () => {
            const durationMs = Date.now() - startedAt;
            const blob = new Blob(chunks, { type: mimeType || "audio/webm" });
            release();
            if (aborted || ended)
                return;
            if (!blob.size) {
                callbacks.onFinal(textResult("", durationMs, "local"));
                finish();
                return;
            }
            const until = Date.now() + 90_000;
            for (;;) {
                const controller = new AbortController();
                controllers.add(controller);
                try {
                    const result = await transcribeAudioBlob(blob, { serverUrl, language, interim: false, hotwords, fetcher, signal: controller.signal });
                    if (aborted || ended)
                        return;
                    callbacks.onFinal({ ...result, durationMs: result.durationMs || durationMs });
                    finish();
                    return;
                }
                catch (error) {
                    if (aborted || ended)
                        return;
                    if (error instanceof LocalVoiceServerError && error.loading && Date.now() < until) {
                        await new Promise(resolve => later(resolve, 1500));
                        continue;
                    }
                    const unreachable = error instanceof LocalVoiceServerError && error.code === "server-unreachable";
                    fail(unreachable
                        ? { code: "server-unreachable", message: "The local voice server stopped answering. Your recording was not transcribed." }
                        : { code: "transcription-failed", message: error instanceof Error ? error.message : "Could not transcribe the recording." });
                    return;
                }
                finally {
                    controllers.delete(controller);
                }
            }
        };
        let interimBusy = false;
        let interimSeen = 0;
        let interimSequence = 0;
        let interimDelivered = 0;
        const scheduleInterim = (delay) => later(() => { void runInterim(); }, delay);
        const runInterim = async () => {
            if (aborted || ended || !recording)
                return;
            if (interimBusy || !chunks.length || chunks.length === interimSeen) {
                scheduleInterim(interval);
                return;
            }
            interimBusy = true;
            interimSeen = chunks.length;
            const sequence = ++interimSequence;
            const controller = new AbortController();
            controllers.add(controller);
            const started = Date.now();
            try {
                // WebM/MP4 chunks only decode from the start, so each interim pass sends the audio so far.
                const result = await transcribeAudioBlob(new Blob(chunks, { type: mimeType || "audio/webm" }), { serverUrl, language, interim: true, hotwords, fetcher, signal: controller.signal });
                if (!aborted && !ended && recording && sequence > interimDelivered) {
                    interimDelivered = sequence;
                    callbacks.onInterim?.(result.rawText || result.text, result);
                }
            }
            catch { /* Live text is best effort; the final upload decides. */ }
            finally {
                controllers.delete(controller);
                interimBusy = false;
                if (recording)
                    scheduleInterim(Math.max(interval, (Date.now() - started) * 1.25));
            }
        };
        const startRecorder = async () => {
            const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
            if (!devices?.getUserMedia || typeof MediaRecorder === "undefined") {
                if (!startFallback(null))
                    fail({ code: "unsupported", message: "This browser cannot record audio here." });
                return;
            }
            let source;
            let lateReleased = false;
            try {
                const request = devices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
                // A stream that opens after stop, abort or the timeout is released at once.
                void request.then(late => {
                    if (!aborted && !ended)
                        return;
                    lateReleased = true;
                    late.getTracks().forEach(track => track.stop());
                }, () => { });
                source = await Promise.race([request, new Promise((_, reject) => later(() => reject(MIC_TIMEOUT), micTimeoutMs))]);
            }
            catch (error) {
                if (error === MIC_TIMEOUT) {
                    fail({ code: "permission-denied", message: "The microphone did not open. Answer the browser's microphone prompt or allow access in settings, then try again." });
                    return;
                }
                fail(micError(error));
                return;
            }
            if (aborted || ended) {
                if (!lateReleased)
                    source.getTracks().forEach(track => track.stop());
                return;
            }
            stream = source;
            try {
                mimeType = pickMimeType();
                try {
                    recorder = new MediaRecorder(source, mimeType ? { mimeType, audioBitsPerSecond: 64_000 } : undefined);
                }
                catch {
                    recorder = new MediaRecorder(source);
                }
                mimeType = recorder.mimeType || mimeType;
                recorder.ondataavailable = event => { if (event.data?.size)
                    chunks.push(event.data); };
                recorder.onstop = () => { void transcribeFinal(); };
                recorder.onerror = () => fail({ code: "transcription-failed", message: "Recording stopped unexpectedly. Try again." });
                startedAt = Date.now();
                recorder.start(250);
            }
            catch {
                if (recorder) {
                    recorder.ondataavailable = null;
                    recorder.onstop = null;
                    recorder.onerror = null;
                    if (recorder.state !== "inactive")
                        try {
                            recorder.stop();
                        }
                        catch { /* Already stopped. */ }
                    recorder = undefined;
                }
                fail({ code: "unsupported", message: "Could not start microphone recording in this browser." });
                return;
            }
            recording = true;
            startMeter(source);
            callbacks.onStarted?.();
            scheduleInterim(interval);
            if (stopRequested)
                stopRecorder();
        };
        const stopRecorder = () => {
            recording = false;
            if (!recorder || recorder.state === "inactive")
                return;
            try {
                recorder.requestData();
            }
            catch { /* Some engines refuse requestData while stopping. */ }
            try {
                recorder.stop();
            }
            catch {
                void transcribeFinal();
            }
        };
        void (async () => {
            // Callbacks never fire before startCapture has returned its session.
            await Promise.resolve();
            if (aborted)
                return;
            const fresh = cached && Date.now() - cached.at < 4000 ? cached.health : await readServer();
            if (aborted || ended)
                return;
            const usable = Boolean(fresh && (fresh.asr.ready || fresh.asr.loading));
            if (!usable) {
                if (startFallback(fresh))
                    return;
                fail({ code: "server-unreachable", message: fresh?.asr.error
                        ? `The local speech model did not load: ${fresh.asr.error}`
                        : "The local voice server is not running. Start it with npm run voice:server, or try a demo sample." });
                return;
            }
            callbacks.onEngine?.(statusFrom(fresh));
            try {
                await startRecorder();
            }
            catch {
                fail({ code: "transcription-failed", message: "Could not start microphone recording in this browser." });
            }
        })();
        return {
            stop: () => {
                if (aborted || ended || stopRequested)
                    return;
                stopRequested = true;
                if (fallback) {
                    try {
                        fallback.stop();
                    }
                    catch {
                        fallback.abort();
                        fail({ code: "transcription-failed", message: "Browser speech stopped. Check the transcript." });
                    }
                    return;
                }
                if (!recorder) {
                    // Stop came before the microphone opened (health check or an unanswered permission
                    // prompt). Nothing was captured, so end the take now; a stream that opens later is
                    // released at once by the ended check in startRecorder.
                    callbacks.onFinal(textResult("", Date.now() - startedAt, "local"));
                    finish();
                    return;
                }
                stopRecorder();
            },
            abort: () => {
                if (aborted)
                    return;
                aborted = true;
                controllers.forEach(controller => controller.abort());
                controllers.clear();
                try {
                    fallback?.abort();
                }
                catch { /* Already stopped. */ }
                if (recorder) {
                    recorder.ondataavailable = null;
                    recorder.onstop = null;
                    recorder.onerror = null;
                    if (recorder.state !== "inactive")
                        try {
                            recorder.stop();
                        }
                        catch { /* Already stopped. */ }
                }
                release();
            },
        };
    };
    const provider = {
        id: "local-voice",
        label: "Local speech",
        checkHealth: async (signal) => statusFrom(await readServer(signal)),
        startCapture,
        formatTranscript: (request, signal) => formatVoiceTranscript(request, { serverUrl, fetcher, signal }),
        asDictationProvider: captureOptions => callbacks => {
            let failed = false;
            return provider.startCapture({
                onInterim: spoken => callbacks.onTranscript(spoken),
                onFinal: result => callbacks.onTranscript(result.rawText || result.text),
                onError: () => { failed = true; callbacks.onError(); },
                onEnd: () => { if (!failed)
                    callbacks.onEnd(); },
            }, captureOptions);
        },
    };
    return provider;
}
