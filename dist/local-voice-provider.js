// src/local-voice-provider.ts
import { formatVoiceTranscript } from "./voice-format.js";
import { detectVoiceLanguages } from "./voice-languages.js";
import { baseUrl, checkLocalVoiceServerHealth, resolveFetch, text } from "./voice-health.js";
import { checkLocalVoiceServer, checkLocalVoiceServerHealth as checkLocalVoiceServerHealth2, DEFAULT_LOCAL_VOICE_SERVER_URL } from "./voice-health.js";
var LocalVoiceServerError = class extends Error {
  code;
  status;
  loading;
  constructor(code, message, options = {}) {
    super(message, options.cause === void 0 ? void 0 : { cause: options.cause });
    this.name = "LocalVoiceServerError";
    this.code = code;
    this.status = options.status;
    this.loading = options.loading ?? false;
  }
};
var count = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
var abortReason = (signal) => signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
function readLanguage(value) {
  return value === "en" || value === "zh" || value === "mixed" ? value : void 0;
}
function readTranscription(value, durationFallback = 0) {
  if (!value || typeof value !== "object") throw new LocalVoiceServerError("transcription-failed", "The voice server sent an unreadable transcript.");
  const record = value;
  const spoken = text(record.text);
  const rawText = text(record.rawText, spoken);
  const segments = Array.isArray(record.segments) ? record.segments.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const segment = entry;
    if (typeof segment.text !== "string") return [];
    return [{ start: count(segment.start), end: count(segment.end), text: segment.text, language: readLanguage(segment.language) ?? "en" }];
  }) : [];
  const claimed = Array.isArray(record.detectedLanguages) ? record.detectedLanguages : [];
  let detectedLanguages = ["en", "zh"].filter((language2) => claimed.includes(language2));
  const detected = detectVoiceLanguages(rawText || spoken);
  if (!detectedLanguages.length) detectedLanguages = detected.detectedLanguages;
  const language = readLanguage(record.language) ?? (detectedLanguages.length === 2 ? "mixed" : detectedLanguages[0] ?? "en");
  return {
    text: spoken || rawText,
    rawText,
    segments,
    language,
    detectedLanguages,
    durationMs: Math.round(count(record.durationMs) || durationFallback),
    inferenceMs: Math.round(count(record.inferenceMs)),
    ...typeof record.rtf === "number" && Number.isFinite(record.rtf) ? { rtf: record.rtf } : {},
    model: text(record.model, "unknown")
  };
}
function fileName(type) {
  if (/mp4|m4a|aac/u.test(type)) return "audio.mp4";
  if (/ogg/u.test(type)) return "audio.ogg";
  if (/wav/u.test(type)) return "audio.wav";
  if (/mpeg|mp3/u.test(type)) return "audio.mp3";
  if (/flac/u.test(type)) return "audio.flac";
  return "audio.webm";
}
async function transcribeAudioBlob(audio, options = {}) {
  const fetcher = resolveFetch(options.fetcher);
  if (!fetcher) throw new LocalVoiceServerError("server-unreachable", "This environment cannot reach the local voice server.");
  if (options.signal?.aborted) throw abortReason(options.signal);
  const form = new FormData();
  form.append("audio", audio, fileName(audio.type));
  form.append("language", options.language ?? "auto");
  form.append("interim", options.interim ? "true" : "false");
  const hotwords = (options.hotwords ?? []).map((word) => word.trim()).filter(Boolean);
  if (hotwords.length) form.append("hotwords", JSON.stringify(hotwords));
  let response;
  try {
    response = await fetcher(`${baseUrl(options.serverUrl)}/transcribe`, { method: "POST", body: form, signal: options.signal });
  } catch (error) {
    if (options.signal?.aborted) throw abortReason(options.signal);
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
  } catch (error) {
    throw new LocalVoiceServerError("transcription-failed", "The voice server sent an unreadable transcript.", { cause: error });
  }
  return readTranscription(body);
}
function createLocalVoiceFormatter(server) {
  const settings = typeof server === "string" || server === void 0 ? { serverUrl: server } : server;
  return (request, signal) => formatVoiceTranscript(request, { ...settings, serverUrl: baseUrl(settings.serverUrl), signal });
}
function measureVoiceLevel(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index++) sum += samples[index] * samples[index];
  const rms = Math.sqrt(sum / samples.length);
  return Math.min(1, Math.pow(rms * 4.2, 0.72));
}
function measureVoiceBands(spectrum, sampleRate, count2 = 20) {
  const bins = spectrum.length;
  if (!bins || count2 < 1) return [];
  const nyquist = sampleRate / 2;
  const low = 80;
  const high = Math.min(8e3, nyquist);
  const bands = [];
  for (let band = 0; band < count2; band++) {
    const from = low * Math.pow(high / low, band / count2);
    const to = low * Math.pow(high / low, (band + 1) / count2);
    const start = Math.max(0, Math.floor(from / nyquist * bins));
    const end = Math.min(bins, Math.max(start + 1, Math.ceil(to / nyquist * bins)));
    let sum = 0;
    for (let index = start; index < end; index++) sum += spectrum[index];
    bands.push(Math.min(1, sum / (end - start) / 255));
  }
  return bands;
}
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
var MIC_TIMEOUT = /* @__PURE__ */ Symbol("microphone timeout");
function pickMimeType() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}
function textResult(spoken, durationMs, model) {
  const { detectedLanguages, language } = detectVoiceLanguages(spoken);
  return { text: spoken, rawText: spoken, segments: [], language, detectedLanguages, durationMs, inferenceMs: 0, model };
}
function createLocalVoiceProvider(options = {}) {
  const serverUrl = baseUrl(options.serverUrl);
  const fetcher = options.fetcher;
  let cached;
  const readServer = async (signal) => {
    const health = await checkLocalVoiceServerHealth(serverUrl, { fetcher, signal, timeoutMs: 1500 });
    cached = { at: Date.now(), health };
    return health;
  };
  const fallbackStatus = (error) => options.fallbackDictation ? { kind: options.fallbackKind ?? "browser-managed", label: options.fallbackKind === "browser-on-device" ? "On-device \xB7 Browser" : "Browser speech", ...error ? { error } : {} } : { kind: "offline", label: "Speech engine offline", error: error ?? "Start the local voice server with npm run voice:server." };
  const statusFrom = (health) => {
    if (!health) return fallbackStatus();
    const formatter = { formatterMode: health.formatter.mode, formatterModel: health.formatter.model };
    if (health.asr.ready) return { kind: "local-mlx", label: `Local \xB7 ${shortModel(health.asr.model)}`, model: health.asr.model, ...formatter };
    if (health.asr.loading) return { kind: "local-mlx", label: "Loading model", model: health.asr.model, loading: true, ...formatter };
    return { ...fallbackStatus(health.asr.error ?? "The local speech model did not load."), ...formatter };
  };
  const startCapture = (callbacks, captureOptions = {}) => {
    const language = captureOptions.language ?? options.language ?? "auto";
    const hotwords = captureOptions.hotwords ?? options.hotwords;
    const MAX_TIMEOUT_MS = 2147483647;
    const rawInterval = captureOptions.interimIntervalMs ?? options.interimIntervalMs;
    const interval = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(600, typeof rawInterval === "number" && Number.isFinite(rawInterval) ? rawInterval : 1600)
    );
    const rawWindowMs = options.interimWindowMs;
    const windowMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(5e3, typeof rawWindowMs === "number" && Number.isFinite(rawWindowMs) ? rawWindowMs : 2e4)
    );
    const rawMicTimeout = options.micTimeoutMs;
    const micTimeoutMs = Math.min(
      MAX_TIMEOUT_MS,
      Math.max(1, typeof rawMicTimeout === "number" && Number.isFinite(rawMicTimeout) ? rawMicTimeout : 3e4)
    );
    const MAX_PENDING_CLOSED_WINDOWS = 2;
    const LIVE_STOP_TIMEOUT_MS = 1e3;
    const controllers = /* @__PURE__ */ new Set();
    const timers = /* @__PURE__ */ new Set();
    const chunks = [];
    let aborted = false;
    let ended = false;
    let finalizing = false;
    let uploadingFinal = false;
    let stopRequested = false;
    let recording = false;
    let liveDisabled = false;
    let startedAt = Date.now();
    let stream;
    let audioContext;
    let meter;
    let recorder;
    let fallback;
    let pendingAudio;
    let mimeType = "";
    let windowSeq = 0;
    let activeWindow = { id: 0, chunks: [], seen: 0, text: "", sequence: 0, delivered: 0 };
    const closedSlots = [];
    const liveStopping = /* @__PURE__ */ new Set();
    let interimTimer;
    let windowTimer;
    const later = (run, ms) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        run();
      }, ms);
      timers.add(timer);
      return timer;
    };
    const clearTimer = (timer) => {
      if (timer === void 0) return;
      clearTimeout(timer);
      timers.delete(timer);
    };
    const teardownRecorder = (target) => {
      if (!target) return;
      target.ondataavailable = null;
      target.onstop = null;
      target.onerror = null;
      if (target.state !== "inactive") {
        try {
          target.stop();
        } catch {
        }
      }
    };
    const stopAllLiveRecorders = () => {
      clearTimer(interimTimer);
      interimTimer = void 0;
      clearTimer(windowTimer);
      windowTimer = void 0;
      teardownRecorder(activeWindow.recorder);
      activeWindow.recorder = void 0;
      liveStopping.forEach((live) => teardownRecorder(live));
      liveStopping.clear();
      closedSlots.forEach((slot) => {
        slot.chunks = void 0;
        slot.controller = void 0;
      });
    };
    const release = () => {
      recording = false;
      stopAllLiveRecorders();
      if (meter) clearInterval(meter);
      meter = void 0;
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
      stream?.getTracks().forEach((track) => track.stop());
      stream = void 0;
      const context = audioContext;
      audioContext = void 0;
      if (context && context.state !== "closed") void context.close().catch(() => {
      });
    };
    const finish = () => {
      if (ended) return;
      ended = true;
      pendingAudio = void 0;
      release();
      callbacks.onEnd?.();
    };
    const fail = (error) => {
      if (aborted || ended) return;
      stopAllLiveRecorders();
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
      teardownRecorder(recorder);
      callbacks.onError(error);
      finish();
    };
    const composeLiveTranscript = () => {
      const parts = [];
      for (const slot of closedSlots) {
        if (slot.status === "gap") parts.push("\u2026");
        else if (slot.text) parts.push(slot.text);
      }
      if (activeWindow.text) parts.push(activeWindow.text);
      return parts.join(" ");
    };
    const emitInterim = (result) => {
      if (aborted || ended || !recording) return;
      const spoken = composeLiveTranscript();
      if (!spoken) return;
      callbacks.onInterim?.(spoken, result);
    };
    const startMeter = (source) => {
      const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!Context || !callbacks.onLevel) return;
      try {
        const context = new Context();
        audioContext = context;
        void context.resume?.().catch(() => {
        });
        const analyser = context.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.55;
        context.createMediaStreamSource(source).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        const spectrum = new Uint8Array(analyser.frequencyBinCount);
        meter = setInterval(() => {
          if (aborted || ended) return;
          analyser.getFloatTimeDomainData(samples);
          analyser.getByteFrequencyData(spectrum);
          callbacks.onLevel?.(measureVoiceLevel(samples), measureVoiceBands(spectrum, context.sampleRate));
        }, 60);
      } catch {
      }
    };
    const startFallback = (health) => {
      const dictation = options.fallbackDictation;
      if (!dictation) return false;
      callbacks.onEngine?.(statusFrom(health && !health.asr.ready && !health.asr.loading ? health : null));
      startedAt = Date.now();
      let latest = "";
      let fallbackStarted = false;
      const devices = typeof navigator === "undefined" ? void 0 : navigator.mediaDevices;
      const markFallbackStarted = () => {
        if (fallbackStarted || aborted || ended) return;
        fallbackStarted = true;
        startedAt = Date.now();
        callbacks.onStarted?.();
        if (callbacks.onLevel) void devices?.getUserMedia?.({ audio: true }).then((source) => {
          if (aborted || ended) {
            source.getTracks().forEach((track) => track.stop());
            return;
          }
          stream = source;
          startMeter(source);
        }).catch(() => {
        });
      };
      try {
        fallback = dictation({
          onStart: markFallbackStarted,
          onTranscript: (spoken) => {
            if (aborted || ended) return;
            markFallbackStarted();
            latest = spoken;
            callbacks.onInterim?.(spoken);
          },
          onEnd: () => {
            if (aborted || ended) return;
            callbacks.onFinal(textResult(latest, Date.now() - startedAt, "browser-speech"));
            finish();
          },
          onError: () => fail({ code: "transcription-failed", message: "Browser speech stopped. Check microphone access and try again." })
        });
        if (aborted) fallback.abort();
        else if (stopRequested) fallback.stop();
      } catch {
        fail({ code: "unsupported", message: "Speech recognition is not available in this browser." });
      }
      return true;
    };
    const uploadFinal = async (blob, durationMs) => {
      if (aborted || ended || uploadingFinal) return;
      uploadingFinal = true;
      const until = Date.now() + 9e4;
      for (; ; ) {
        const controller = new AbortController();
        controllers.add(controller);
        try {
          const result = await transcribeAudioBlob(blob, { serverUrl, language, interim: false, hotwords, fetcher, signal: controller.signal });
          if (aborted || ended) {
            uploadingFinal = false;
            return;
          }
          uploadingFinal = false;
          pendingAudio = void 0;
          callbacks.onFinal({ ...result, durationMs: result.durationMs || durationMs });
          finish();
          return;
        } catch (error) {
          if (aborted || ended) {
            uploadingFinal = false;
            return;
          }
          if (error instanceof LocalVoiceServerError && error.loading && Date.now() < until) {
            await new Promise((resolve) => {
              later(resolve, 1500);
            });
            if (aborted || ended) {
              uploadingFinal = false;
              return;
            }
            continue;
          }
          uploadingFinal = false;
          pendingAudio = { blob, durationMs };
          const unreachable = error instanceof LocalVoiceServerError && error.code === "server-unreachable";
          callbacks.onError(unreachable ? {
            code: "server-unreachable",
            message: "The local voice server stopped answering. Your recording is kept. Start the server, then try again.",
            recoverable: true,
            retry: "upload",
            retryHint: "Start the local voice server, then try again.",
            audio: blob
          } : {
            code: "transcription-failed",
            message: error instanceof Error ? error.message : "Could not transcribe the recording.",
            recoverable: true,
            retry: "upload",
            retryHint: "Try transcribing your recording again.",
            audio: blob
          });
          return;
        } finally {
          controllers.delete(controller);
        }
      }
    };
    const transcribeFinal = async () => {
      if (aborted || ended || finalizing) return;
      finalizing = true;
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.onerror = null;
      }
      const durationMs = Date.now() - startedAt;
      const blob = new Blob(chunks, { type: mimeType || "audio/webm" });
      chunks.length = 0;
      release();
      if (aborted || ended) return;
      if (!blob.size) {
        callbacks.onFinal(textResult("", durationMs, "local"));
        finish();
        return;
      }
      await uploadFinal(blob, durationMs);
    };
    const reserveClosedSlot = (closed) => {
      const slot = {
        id: closed.id,
        status: "pending",
        text: closed.text
      };
      closedSlots.push(slot);
      const pending = closedSlots.filter((entry) => entry.status === "pending");
      let evicted = false;
      while (pending.length > MAX_PENDING_CLOSED_WINDOWS) {
        const oldest = pending.shift();
        oldest.status = "gap";
        oldest.text = "\u2026";
        oldest.chunks = void 0;
        if (oldest.controller) {
          oldest.controller.abort();
          controllers.delete(oldest.controller);
          oldest.controller = void 0;
        }
        evicted = true;
      }
      if (evicted) emitInterim();
      return slot;
    };
    const uploadClosedSlot = (slot, closed) => {
      const audioChunks = closed.chunks;
      closed.chunks = [];
      if (aborted || ended || !recording || liveDisabled || slot.status !== "pending") return;
      if (!audioChunks.length) {
        slot.status = "done";
        return;
      }
      const controller = new AbortController();
      slot.controller = controller;
      controllers.add(controller);
      const blob = new Blob(audioChunks, { type: mimeType || "audio/webm" });
      void transcribeAudioBlob(blob, { serverUrl, language, interim: true, hotwords, fetcher, signal: controller.signal }).then((result) => {
        if (aborted || ended || !recording || slot.status !== "pending") return;
        slot.status = "done";
        slot.text = (result.rawText || result.text).trim();
        emitInterim(result);
      }, () => {
        if (slot.status === "pending") slot.status = "done";
      }).finally(() => {
        controllers.delete(controller);
        if (slot.controller === controller) slot.controller = void 0;
      });
    };
    let interimBusy = false;
    const scheduleInterim = (delay) => {
      clearTimer(interimTimer);
      interimTimer = void 0;
      if (aborted || ended || !recording || liveDisabled) return;
      interimTimer = later(() => {
        interimTimer = void 0;
        void runInterim();
      }, delay);
    };
    const runInterim = async () => {
      if (aborted || ended || !recording || liveDisabled) return;
      const win = activeWindow;
      if (interimBusy || !win.chunks.length || win.chunks.length === win.seen) {
        scheduleInterim(interval);
        return;
      }
      interimBusy = true;
      win.seen = win.chunks.length;
      const sequence = ++win.sequence;
      const controller = new AbortController();
      win.activeController = controller;
      controllers.add(controller);
      const started = Date.now();
      try {
        const result = await transcribeAudioBlob(new Blob(win.chunks, { type: mimeType || "audio/webm" }), { serverUrl, language, interim: true, hotwords, fetcher, signal: controller.signal });
        if (!aborted && !ended && recording && activeWindow === win && sequence > win.delivered) {
          win.delivered = sequence;
          win.text = (result.rawText || result.text).trim();
          emitInterim(result);
        }
      } catch {
      } finally {
        controllers.delete(controller);
        if (win.activeController === controller) win.activeController = void 0;
        interimBusy = false;
        if (recording && !liveDisabled) scheduleInterim(Math.max(interval, (Date.now() - started) * 1.25));
      }
    };
    const scheduleWindowRotation = () => {
      clearTimer(windowTimer);
      windowTimer = void 0;
      if (aborted || ended || !recording || liveDisabled) return;
      windowTimer = later(() => {
        windowTimer = void 0;
        rotateWindow();
      }, windowMs);
    };
    const rotateWindow = () => {
      if (aborted || ended || !recording || liveDisabled || !stream) return;
      const prevWindow = activeWindow;
      const nextChunks = [];
      let nextRecorder;
      try {
        try {
          nextRecorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 64e3 } : void 0);
        } catch {
          nextRecorder = new MediaRecorder(stream);
        }
        nextRecorder.ondataavailable = (event) => {
          if (event.data?.size) nextChunks.push(event.data);
        };
        nextRecorder.onerror = () => {
        };
        nextRecorder.start(250);
      } catch {
        teardownRecorder(nextRecorder);
        teardownRecorder(prevWindow.recorder);
        prevWindow.recorder = void 0;
        prevWindow.chunks = [];
        liveDisabled = true;
        clearTimer(interimTimer);
        interimTimer = void 0;
        clearTimer(windowTimer);
        windowTimer = void 0;
        return;
      }
      if (prevWindow.activeController) {
        prevWindow.activeController.abort();
        controllers.delete(prevWindow.activeController);
        prevWindow.activeController = void 0;
      }
      const oldRecorder = prevWindow.recorder;
      prevWindow.recorder = void 0;
      if (!oldRecorder && recorder && recorder.state !== "inactive") {
        try {
          recorder.requestData();
        } catch {
        }
      }
      activeWindow = {
        id: ++windowSeq,
        chunks: nextChunks,
        recorder: nextRecorder,
        seen: 0,
        text: "",
        sequence: 0,
        delivered: 0
      };
      scheduleWindowRotation();
      const slot = prevWindow.chunks.length || oldRecorder || prevWindow.text ? reserveClosedSlot(prevWindow) : null;
      if (aborted || ended || !recording || liveDisabled) {
        teardownRecorder(oldRecorder);
        return;
      }
      if (!oldRecorder) {
        if (slot) uploadClosedSlot(slot, prevWindow);
        return;
      }
      liveStopping.add(oldRecorder);
      let settled = false;
      let stopTimer;
      const finishOld = () => {
        if (settled) return;
        settled = true;
        clearTimer(stopTimer);
        stopTimer = void 0;
        liveStopping.delete(oldRecorder);
        oldRecorder.ondataavailable = null;
        oldRecorder.onstop = null;
        oldRecorder.onerror = null;
        if (slot) uploadClosedSlot(slot, prevWindow);
      };
      oldRecorder.onstop = finishOld;
      oldRecorder.onerror = finishOld;
      stopTimer = later(finishOld, LIVE_STOP_TIMEOUT_MS);
      try {
        oldRecorder.requestData();
      } catch {
      }
      try {
        if (oldRecorder.state !== "inactive") oldRecorder.stop();
        else finishOld();
      } catch {
        finishOld();
      }
    };
    const startRecorder = async () => {
      const devices = typeof navigator === "undefined" ? void 0 : navigator.mediaDevices;
      if (!devices?.getUserMedia || typeof MediaRecorder === "undefined") {
        if (!startFallback(null)) fail({ code: "unsupported", message: "This browser cannot record audio here." });
        return;
      }
      let source;
      let lateReleased = false;
      try {
        const request = devices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        void request.then((late) => {
          if (!aborted && !ended) return;
          lateReleased = true;
          late.getTracks().forEach((track) => track.stop());
        }, () => {
        });
        source = await Promise.race([request, new Promise((_, reject) => {
          later(() => reject(MIC_TIMEOUT), micTimeoutMs);
        })]);
      } catch (error) {
        if (error === MIC_TIMEOUT) {
          fail({ code: "permission-denied", message: "The microphone did not open. Answer the browser's microphone prompt or allow access in settings, then try again." });
          return;
        }
        fail(micError(error));
        return;
      }
      if (aborted || ended) {
        if (!lateReleased) source.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = source;
      try {
        mimeType = pickMimeType();
        try {
          recorder = new MediaRecorder(source, mimeType ? { mimeType, audioBitsPerSecond: 64e3 } : void 0);
        } catch {
          recorder = new MediaRecorder(source);
        }
        mimeType = recorder.mimeType || mimeType;
        activeWindow = { id: 0, chunks: [], seen: 0, text: "", sequence: 0, delivered: 0 };
        recorder.ondataavailable = (event) => {
          if (!event.data?.size) return;
          chunks.push(event.data);
          if (activeWindow.id === 0 && !liveDisabled) activeWindow.chunks.push(event.data);
        };
        recorder.onstop = () => {
          void transcribeFinal();
        };
        recorder.onerror = () => fail({ code: "transcription-failed", message: "Recording stopped unexpectedly. Try again." });
        startedAt = Date.now();
        recorder.start(250);
      } catch {
        teardownRecorder(recorder);
        recorder = void 0;
        fail({ code: "unsupported", message: "Could not start microphone recording in this browser." });
        return;
      }
      recording = true;
      startMeter(source);
      callbacks.onStarted?.();
      scheduleInterim(interval);
      scheduleWindowRotation();
      if (stopRequested) stopRecorder();
    };
    const stopRecorder = () => {
      if (!recording) return;
      recording = false;
      stopAllLiveRecorders();
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
      if (!recorder || recorder.state === "inactive") return;
      try {
        recorder.requestData();
      } catch {
      }
      try {
        recorder.stop();
      } catch {
        void transcribeFinal();
      }
    };
    void (async () => {
      await Promise.resolve();
      if (aborted) return;
      const fresh = cached && Date.now() - cached.at < 4e3 ? cached.health : await readServer();
      if (aborted || ended) return;
      const usable = Boolean(fresh && (fresh.asr.ready || fresh.asr.loading));
      if (!usable) {
        if (startFallback(fresh)) return;
        fail({ code: "server-unreachable", message: fresh?.asr.error ? `The local speech model did not load: ${fresh.asr.error}` : "The local voice server is not running. Start it with npm run voice:server, or try a demo sample." });
        return;
      }
      callbacks.onEngine?.(statusFrom(fresh));
      try {
        await startRecorder();
      } catch {
        fail({ code: "transcription-failed", message: "Could not start microphone recording in this browser." });
      }
    })();
    return {
      stop: () => {
        if (aborted || ended || stopRequested) return;
        stopRequested = true;
        if (fallback) {
          try {
            fallback.stop();
          } catch {
            fallback.abort();
            fail({ code: "transcription-failed", message: "Browser speech stopped. Check the transcript." });
          }
          return;
        }
        if (!recorder) {
          callbacks.onFinal(textResult("", Date.now() - startedAt, "local"));
          finish();
          return;
        }
        stopRecorder();
      },
      resume: () => {
        if (aborted || ended || uploadingFinal || !pendingAudio) return;
        void uploadFinal(pendingAudio.blob, pendingAudio.durationMs);
      },
      abort: () => {
        if (aborted) return;
        aborted = true;
        pendingAudio = void 0;
        chunks.length = 0;
        controllers.forEach((controller) => controller.abort());
        controllers.clear();
        try {
          fallback?.abort();
        } catch {
        }
        teardownRecorder(recorder);
        release();
      }
    };
  };
  const provider = {
    id: "local-voice",
    label: "Local speech",
    kind: "local-asr",
    supportsLongAudio: false,
    checkHealth: async (signal) => statusFrom(await readServer(signal)),
    startCapture,
    formatTranscript: (request, signal) => formatVoiceTranscript(request, { serverUrl, fetcher, signal }),
    asDictationProvider: (captureOptions) => (callbacks) => {
      let failed = false;
      let session;
      session = provider.startCapture({
        onInterim: (spoken) => callbacks.onTranscript(spoken),
        onFinal: (result) => callbacks.onTranscript(result.rawText || result.text),
        onError: () => {
          failed = true;
          session?.abort();
          callbacks.onError();
        },
        onEnd: () => {
          if (!failed) callbacks.onEnd();
        }
      }, captureOptions);
      return session;
    }
  };
  return provider;
}
export {
  DEFAULT_LOCAL_VOICE_SERVER_URL,
  LocalVoiceServerError,
  checkLocalVoiceServer,
  checkLocalVoiceServerHealth2 as checkLocalVoiceServerHealth,
  createLocalVoiceFormatter,
  createLocalVoiceProvider,
  measureVoiceBands,
  measureVoiceLevel,
  transcribeAudioBlob
};
