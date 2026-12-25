"use client";

// src/use-voice-note.ts
import { useEffect, useMemo, useRef, useState } from "react";
import { createLocalVoiceProvider } from "./local-voice-provider.js";
import { detectVoiceLanguages, formatVoiceTranscript, formatVoiceTranscriptHeuristic, resolveVoiceRecordLiveState, summarizeVoiceCorrections } from "./voice-format.js";
var EMPTY_DRAFT = {
  rawOriginal: "",
  rawEdited: "",
  interimText: "",
  formattedFrom: "",
  formattedBlocks: [],
  corrections: [],
  detectedLanguages: [],
  formatMode: null,
  formatModel: null,
  inferenceMs: null,
  error: null,
  longAudioProgress: null,
  engine: "",
  durationMs: 0,
  reviewTab: "formatted",
  checkOverrides: {}
};
function initialState(options, previous) {
  return {
    ...EMPTY_DRAFT,
    noteId: options.noteId,
    isOpen: false,
    phase: "idle",
    languageMode: previous?.languageMode ?? options.defaultLanguage ?? "auto",
    autoFormat: previous?.autoFormat ?? options.defaultAutoFormat ?? true,
    elapsedMs: 0,
    isConnectionSlow: false,
    engineStatus: previous?.engineStatus ?? null,
    blueprintRunId: 0,
    records: [...options.initialRecords ?? []],
    canUndoDiscard: false
  };
}
function joinVoiceTranscripts(before, take) {
  const left = before.replace(/\s+$/u, "");
  const right = take.replace(/^\s+/u, "");
  if (!left) return right;
  if (!right) return left;
  return `${left}
${right}`;
}
function splitSampleTranscript(text) {
  return text.match(/\p{Script=Han}{1,2}\s*|[^\s\p{Script=Han}]+\s*|\s+/gu) ?? [];
}
function syntheticVoiceLevel(timeMs) {
  const seconds = timeMs / 1e3;
  const syllables = Math.abs(Math.sin(seconds * Math.PI * 4.2));
  const phrase = 0.55 + 0.45 * Math.sin(seconds * 1.35 + 0.8);
  const grain = Math.sin(seconds * 91.7) * 43758.5453 % 1;
  return Math.max(0, Math.min(1, 0.1 + 0.72 * syllables * phrase + 0.08 * Math.abs(grain)));
}
function syntheticVoiceBands(level, timeMs, count = 20) {
  return Array.from({ length: count }, (_, band) => {
    const position = band / Math.max(1, count - 1);
    const shape = Math.exp(-Math.pow((position - 0.28) / 0.32, 2));
    const shimmer = 0.75 + 0.25 * Math.sin(timeMs / 70 + band * 1.7);
    return Math.max(0, Math.min(1, level * shape * shimmer * 1.25));
  });
}
var LANGUAGE_LABEL = { auto: "English and Chinese", en: "English", zh: "Chinese" };
var editsLabel = (count) => `${count} polish ${new Intl.PluralRules("en").select(count) === "one" ? "edit" : "edits"}`;
var blocksLabel = (count) => `${count} ${new Intl.PluralRules("en").select(count) === "one" ? "block" : "blocks"}`;
function newRecordId() {
  const random = globalThis.crypto;
  if (random && typeof random.randomUUID === "function") return random.randomUUID();
  return `voice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
function useVoiceNote(options) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [, setRendered] = useState(null);
  const discardedRef = useRef(null);
  const deletedRef = useRef(/* @__PURE__ */ new Map());
  const stateRef = useRef(null);
  if (!stateRef.current) stateRef.current = initialState(options);
  if (stateRef.current.noteId !== options.noteId) {
    stateRef.current = initialState(options, stateRef.current);
    discardedRef.current = null;
    deletedRef.current.clear();
  }
  const hotwordsKey = options.hotwords?.join("\n") ?? "";
  const provider = useMemo(() => options.provider ?? createLocalVoiceProvider({
    serverUrl: options.serverUrl,
    fallbackDictation: options.fallbackDictation,
    hotwords: hotwordsKey ? hotwordsKey.split("\n") : void 0
  }), [options.provider, options.serverUrl, options.fallbackDictation, hotwordsKey]);
  const providerRef = useRef(provider);
  providerRef.current = provider;
  const levelRef = useRef(0);
  const listenersRef = useRef(/* @__PURE__ */ new Set());
  const activeRef = useRef(null);
  const formatRef = useRef(null);
  const healthRef = useRef(null);
  const timersRef = useRef({
    clock: void 0,
    sample: void 0,
    meter: void 0,
    connect: void 0
  });
  const mountedRef = useRef(true);
  const actions = useMemo(() => {
    const read = () => stateRef.current;
    const isEnabled = () => optionsRef.current.enabled !== false;
    const update = (patch) => {
      const current = read();
      const next = { ...current, ...typeof patch === "function" ? patch(current) : patch };
      stateRef.current = next;
      if (mountedRef.current) setRendered(next);
    };
    const announce = (message, priority = "polite") => {
      if (message) optionsRef.current.onAnnounce?.(message, priority);
    };
    const emitLevel = (level, bands) => {
      levelRef.current = level;
      listenersRef.current.forEach((listener) => listener(level, bands));
    };
    const timers = timersRef.current;
    const stopClock = () => {
      if (timers.clock) clearInterval(timers.clock);
      if (timers.sample) clearTimeout(timers.sample);
      if (timers.meter) clearInterval(timers.meter);
      if (timers.connect) clearTimeout(timers.connect);
      timers.clock = timers.sample = timers.meter = timers.connect = void 0;
    };
    const startClock = () => {
      stopClock();
      const started = Date.now();
      timers.clock = setInterval(() => update({ elapsedMs: Date.now() - started }), 250);
    };
    const abortCapture = () => {
      const active = activeRef.current;
      activeRef.current = null;
      stopClock();
      try {
        active?.session?.abort();
      } catch {
      }
      if (levelRef.current) emitLevel(0);
    };
    const abortFormat = () => {
      formatRef.current?.abort();
      formatRef.current = null;
    };
    const abortAll = () => {
      abortCapture();
      abortFormat();
      healthRef.current?.abort();
      healthRef.current = null;
    };
    const setRecords = (records) => {
      update({ records });
      optionsRef.current.onRecordsChange?.(records);
    };
    const languagesOf = (raw, claimed) => {
      const detected = claimed?.length ? [...claimed] : detectVoiceLanguages(raw).detectedLanguages;
      return ["en", "zh"].filter((language) => detected.includes(language));
    };
    const applyResult = (raw, result) => {
      const breakdown = summarizeVoiceCorrections(result.corrections);
      const hasBlocks = result.formattedBlocks.length > 0;
      update((state2) => ({
        phase: "review",
        reviewTab: hasBlocks ? state2.reviewTab === "split" ? "split" : "formatted" : "raw",
        formattedFrom: raw,
        formattedBlocks: result.formattedBlocks,
        checkOverrides: {},
        corrections: result.corrections,
        detectedLanguages: languagesOf(raw, result.detectedLanguages),
        formatMode: result.mode,
        formatModel: result.model,
        inferenceMs: result.inferenceMs,
        error: null,
        blueprintRunId: hasBlocks ? state2.blueprintRunId + 1 : state2.blueprintRunId
      }));
      announce(hasBlocks ? `Formatted note ready. ${blocksLabel(result.formattedBlocks.length)}, ${editsLabel(breakdown.total)}. Review in Formatted, Raw, or Split view.` : "No text to format. Review the raw transcript.");
    };
    const transform = async (raw) => {
      if (!raw.trim()) return;
      abortFormat();
      const controller = new AbortController();
      formatRef.current = controller;
      const noteId = read().noteId;
      update({ phase: "transforming", error: null });
      announce("Formatting transcript into structured note.");
      let context = "";
      try {
        context = optionsRef.current.existingNoteContext?.() ?? "";
      } catch {
        context = "";
      }
      const request = { rawTranscript: raw, language: read().languageMode, ...context ? { existingNoteContext: context } : {} };
      const current = () => formatRef.current === controller && read().noteId === noteId;
      try {
        const active = providerRef.current;
        const result = active.formatTranscript ? await active.formatTranscript(request, controller.signal) : await formatVoiceTranscript(request, { serverUrl: optionsRef.current.serverUrl, signal: controller.signal });
        if (!current()) return;
        formatRef.current = null;
        applyResult(raw, result);
      } catch {
        if (controller.signal.aborted || !current()) return;
        formatRef.current = null;
        try {
          applyResult(raw, formatVoiceTranscriptHeuristic(request));
        } catch {
          const message = "Could not format the transcript. Your raw transcript is kept. Try again or add the raw text.";
          update({ phase: "review", reviewTab: "raw", error: { code: "format-failed", message } });
          announce(message, "assertive");
        }
      }
    };
    const finishTake = (active, take, meta = {}) => {
      if (activeRef.current !== active) return;
      activeRef.current = null;
      stopClock();
      emitLevel(0);
      const words = take.trim();
      const rawOriginal = joinVoiceTranscripts(active.base, words);
      const rawEdited = active.baseEdited !== active.base ? joinVoiceTranscripts(active.baseEdited, words) : rawOriginal;
      const state2 = read();
      if (!words) {
        update({ phase: active.base ? "review" : "idle", interimText: "", reviewTab: active.base ? state2.reviewTab : "formatted" });
        announce("No speech detected. Check your microphone and record again.");
        return;
      }
      update((current) => ({
        rawOriginal,
        rawEdited,
        interimText: "",
        detectedLanguages: languagesOf(rawOriginal, active.base ? void 0 : meta.detectedLanguages),
        durationMs: current.durationMs + Math.max(0, meta.durationMs ?? current.elapsedMs),
        engine: meta.engine ?? meta.model ?? current.engine,
        phase: "review"
      }));
      if (read().autoFormat) void transform(rawEdited);
      else {
        update({ reviewTab: "raw" });
        announce("Transcript ready to review.");
      }
    };
    const failTake = (active, error) => {
      if (activeRef.current !== active) return;
      const resumable = Boolean(error.recoverable && active.session?.resume);
      if (!resumable) activeRef.current = null;
      stopClock();
      emitLevel(0);
      const current = read();
      const confirmedFromProgress = current.longAudioProgress?.finalText.trim() ?? "";
      const partial = confirmedFromProgress || current.interimText.trim();
      if (resumable) {
        update({ phase: "error", error });
      } else if (partial) {
        const rawOriginal = joinVoiceTranscripts(active.base, partial);
        update({
          rawOriginal,
          rawEdited: active.baseEdited !== active.base ? joinVoiceTranscripts(active.baseEdited, partial) : rawOriginal,
          detectedLanguages: languagesOf(rawOriginal),
          interimText: "",
          phase: "review",
          reviewTab: "raw",
          error
        });
      } else update({ phase: active.base ? "review" : "error", interimText: "", error });
      announce(error.message, error.code === "permission-denied" || error.code === "no-microphone" || error.code === "server-unreachable" ? "assertive" : "polite");
    };
    const hasPendingUpload = (state2) => Boolean(
      state2.phase === "error" && state2.error?.recoverable && state2.error.retry === "upload" && activeRef.current?.session?.resume
    );
    const startRecording = () => {
      if (!isEnabled()) return;
      const state2 = read();
      if (state2.phase === "connecting" || state2.phase === "recording" || state2.phase === "finishing" || state2.phase === "transforming") return;
      if (hasPendingUpload(state2)) {
        announce("Your last recording is not transcribed yet. Try again or discard it.", "assertive");
        return;
      }
      abortAll();
      optionsRef.current.onBeforeCaptureStart?.();
      const active = { kind: "mic", noteId: state2.noteId, base: state2.rawOriginal, baseEdited: state2.rawEdited };
      activeRef.current = active;
      discardedRef.current = null;
      const clearConnectTimer = () => {
        if (timers.connect !== void 0) {
          clearTimeout(timers.connect);
          timers.connect = void 0;
        }
      };
      const confirmConnected = () => {
        clearConnectTimer();
        if (!isEnabled()) return;
        if (activeRef.current !== active || read().noteId !== active.noteId) return;
        if (read().phase !== "connecting") return;
        update({ phase: "recording", isConnectionSlow: false });
        startClock();
        announce(`Listening in ${LANGUAGE_LABEL[read().languageMode]}.`);
      };
      update({ isOpen: true, phase: "connecting", interimText: "", error: null, longAudioProgress: null, elapsedMs: 0, isConnectionSlow: false, canUndoDiscard: false });
      announce("Connecting to microphone.");
      const live = () => isEnabled() && activeRef.current === active && read().noteId === active.noteId;
      try {
        const session = providerRef.current.startCapture({
          onStarted: () => {
            if (!live()) return;
            confirmConnected();
          },
          onInterim: (text) => {
            if (!live()) return;
            confirmConnected();
            update({ interimText: text });
          },
          onProgress: (progress) => {
            if (!live()) return;
            if (progress.state === "cancelled") {
              clearConnectTimer();
              activeRef.current = null;
              stopClock();
              emitLevel(0);
              update({
                longAudioProgress: progress,
                interimText: "",
                error: null,
                phase: active.base ? "review" : "idle",
                isConnectionSlow: false
              });
              announce("Voice recording cancelled.");
              return;
            }
            confirmConnected();
            const combined = progress.finalText && progress.partialText ? `${progress.finalText} ${progress.partialText}` : progress.finalText || progress.partialText;
            update({ longAudioProgress: progress, interimText: combined, elapsedMs: progress.elapsedMs });
          },
          onLevel: (level, bands) => {
            if (!live()) return;
            confirmConnected();
            emitLevel(level, bands);
          },
          onEngine: (status) => {
            if (!live()) return;
            update({ engineStatus: status, engine: status.model ?? status.label });
            if (status.kind === "browser-on-device" || status.kind === "browser-managed") announce("Local speech model unavailable. Switched to browser speech.");
          },
          onFinal: (result) => {
            clearConnectTimer();
            if (!live()) return;
            finishTake(active, result.rawText || result.text, { durationMs: result.durationMs, model: result.model, detectedLanguages: result.detectedLanguages, inferenceMs: result.inferenceMs });
          },
          onError: (error) => {
            clearConnectTimer();
            if (live()) failTake(active, error);
          },
          onEnd: () => {
            clearConnectTimer();
            if (activeRef.current === active) {
              const current = read();
              const keepResumable = current.phase === "error" && Boolean(current.error?.recoverable);
              stopClock();
              emitLevel(0);
              if (!keepResumable) {
                activeRef.current = null;
                if (current.phase === "connecting" || current.phase === "recording" || current.phase === "finishing") {
                  update({
                    phase: active.base ? "review" : "idle",
                    interimText: "",
                    isConnectionSlow: false
                  });
                }
              }
            }
          }
        }, { language: state2.languageMode, hotwords: optionsRef.current.hotwords });
        if (activeRef.current === active && isEnabled()) {
          active.session = {
            stop: () => {
              clearConnectTimer();
              session.stop();
            },
            abort: () => {
              clearConnectTimer();
              session.abort();
            },
            ...session.resume ? { resume: () => {
              clearConnectTimer();
              session.resume?.();
            } } : {},
            ...session.cancel ? { cancel: () => {
              clearConnectTimer();
              session.cancel?.();
            } } : {}
          };
          if (read().phase === "connecting") {
            timers.connect = setTimeout(() => {
              if (live() && read().phase === "connecting") update({ isConnectionSlow: true });
            }, 2200);
          }
        } else {
          clearConnectTimer();
          session.abort();
        }
      } catch {
        clearConnectTimer();
        failTake(active, { code: "unsupported", message: "Voice capture is not available in this browser." });
      }
    };
    const stopRecording = () => {
      const active = activeRef.current;
      const currentPhase = read().phase;
      if (!active || currentPhase !== "recording" && currentPhase !== "connecting") return;
      if (currentPhase === "connecting") {
        abortCapture();
        update((state2) => ({
          phase: state2.rawOriginal ? "review" : "idle",
          interimText: ""
        }));
        return;
      }
      update({ phase: "finishing" });
      if (timersRef.current.clock) clearInterval(timersRef.current.clock);
      timersRef.current.clock = void 0;
      announce("Finishing recording.");
      if (active.kind === "sample") {
        active.finish?.();
        return;
      }
      try {
        active.session?.stop();
      } catch {
        try {
          active.session?.abort();
        } catch {
        }
        failTake(active, { code: "transcription-failed", message: "Recording stopped. Check the transcript." });
      }
    };
    const resumeRecording = () => {
      if (!isEnabled()) return;
      const active = activeRef.current;
      const current = read();
      if (!active?.session?.resume || !current.error?.recoverable) return;
      const isUploadRetry = current.error.retry === "upload";
      if (isUploadRetry) {
        update({ phase: "finishing", error: null });
        announce("Transcribing your recording again.");
      } else {
        update({ phase: "recording", error: null });
        startClock();
      }
      try {
        active.session.resume();
      } catch {
        failTake(active, {
          code: "transcription-failed",
          message: isUploadRetry ? "Could not retry transcribing your recording." : "Could not resume recording.",
          recoverable: false
        });
      }
    };
    const reanchor = () => {
      optionsRef.current.onReanchor?.();
      update((current) => current.error?.code === "anchor-stale" ? { error: null } : {});
      announce("Insertion target updated. You can insert your voice note now.");
    };
    const partialOf = (state2) => state2.longAudioProgress?.finalText.trim() || state2.interimText.trim();
    const mergeKeptDraft = (state2) => {
      const partial = partialOf(state2);
      const rawOriginal = partial ? joinVoiceTranscripts(state2.rawOriginal, partial) : state2.rawOriginal;
      const rawEdited = partial ? state2.rawEdited !== state2.rawOriginal ? joinVoiceTranscripts(state2.rawEdited, partial) : rawOriginal : state2.rawEdited || state2.rawOriginal;
      return { partial, rawOriginal, rawEdited };
    };
    const snapshot = (state2) => {
      const { partial, rawOriginal, rawEdited } = mergeKeptDraft(state2);
      return {
        rawOriginal,
        rawEdited,
        interimText: "",
        formattedFrom: state2.formattedFrom,
        formattedBlocks: state2.formattedBlocks,
        corrections: state2.corrections,
        detectedLanguages: partial ? languagesOf(rawOriginal) : state2.detectedLanguages,
        formatMode: state2.formatMode,
        formatModel: state2.formatModel,
        inferenceMs: state2.inferenceMs,
        error: null,
        longAudioProgress: null,
        engine: state2.engine,
        durationMs: state2.durationMs,
        reviewTab: partial ? "raw" : state2.reviewTab,
        checkOverrides: { ...state2.checkOverrides }
      };
    };
    const reviewKeptText = () => {
      const state2 = read();
      const { partial, rawOriginal, rawEdited } = mergeKeptDraft(state2);
      if (!partial && !rawOriginal.trim() && !rawEdited.trim()) return;
      abortAll();
      update({
        rawOriginal,
        rawEdited,
        ...partial ? { detectedLanguages: languagesOf(rawOriginal) } : {},
        interimText: "",
        longAudioProgress: null,
        error: null,
        isConnectionSlow: false,
        phase: "review",
        reviewTab: "raw",
        isOpen: true
      });
      announce("Kept text ready to review.");
    };
    const discardDraft = () => {
      const state2 = read();
      const hadDraft = Boolean(state2.rawOriginal.trim() || state2.rawEdited.trim() || partialOf(state2));
      abortAll();
      discardedRef.current = hadDraft ? snapshot(state2) : null;
      update({ ...EMPTY_DRAFT, phase: "idle", isOpen: false, elapsedMs: 0, canUndoDiscard: hadDraft });
      if (hadDraft) announce("Voice draft discarded.");
    };
    const undoDiscard = () => {
      const draft = discardedRef.current;
      if (!draft) return;
      discardedRef.current = null;
      update({ ...draft, phase: "review", isOpen: true, canUndoDiscard: false });
      announce("Voice draft restored.");
    };
    const close = () => {
      const state2 = read();
      if (state2.phase === "finishing" || state2.phase === "transforming" || hasPendingUpload(state2)) {
        update({ isOpen: false });
        return;
      }
      if (state2.phase === "recording") {
        stopRecording();
        update({ isOpen: false });
        return;
      }
      const partial = state2.interimText.trim();
      abortAll();
      if (state2.phase === "connecting") {
        if (partial || state2.rawOriginal) {
          const rawOriginal = joinVoiceTranscripts(state2.rawOriginal, partial);
          update({
            rawOriginal,
            rawEdited: state2.rawEdited !== state2.rawOriginal ? joinVoiceTranscripts(state2.rawEdited, partial) : rawOriginal,
            interimText: "",
            isConnectionSlow: false,
            phase: "review",
            reviewTab: "raw",
            isOpen: false
          });
        } else update({ interimText: "", isConnectionSlow: false, phase: "idle", isOpen: false });
        return;
      }
      update({ isOpen: false, isConnectionSlow: false });
    };
    const disableAndCleanup = () => {
      const state2 = read();
      const { partial, rawOriginal, rawEdited } = mergeKeptDraft(state2);
      const wasResumableError = state2.phase === "error" && Boolean(state2.error?.recoverable);
      abortAll();
      if (state2.phase === "connecting" || state2.phase === "recording" || state2.phase === "finishing" || wasResumableError) {
        if (partial || rawOriginal.trim() || rawEdited.trim()) {
          update({
            rawOriginal,
            rawEdited,
            ...partial ? { detectedLanguages: languagesOf(rawOriginal) } : {},
            interimText: "",
            longAudioProgress: null,
            error: null,
            isConnectionSlow: false,
            phase: "review",
            reviewTab: "raw",
            isOpen: false
          });
        } else {
          update({
            interimText: "",
            longAudioProgress: null,
            error: null,
            isConnectionSlow: false,
            phase: "idle",
            isOpen: false
          });
        }
        return;
      }
      update({
        isOpen: false,
        isConnectionSlow: false,
        phase: state2.phase === "transforming" ? "review" : state2.phase,
        ...state2.phase === "transforming" ? { reviewTab: "raw" } : {}
      });
    };
    const refreshHealth = async () => {
      const active = providerRef.current;
      if (!active.checkHealth) return read().engineStatus;
      healthRef.current?.abort();
      const controller = new AbortController();
      healthRef.current = controller;
      const noteId = read().noteId;
      try {
        const status = await active.checkHealth(controller.signal);
        if (controller.signal.aborted || read().noteId !== noteId) return read().engineStatus;
        if (read().engineStatus?.kind !== "sample" || read().phase !== "recording") update({ engineStatus: status });
        return status;
      } catch {
        return read().engineStatus;
      } finally {
        if (healthRef.current === controller) healthRef.current = null;
      }
    };
    const open = () => {
      if (!isEnabled()) return;
      optionsRef.current.onBeforeCaptureStart?.();
      update({ isOpen: true });
      void refreshHealth();
    };
    const loadSampleTranscript = (text, sampleOptions = {}) => {
      if (!isEnabled()) return;
      if (hasPendingUpload(read())) {
        announce("Your last recording is not transcribed yet. Try again or discard it.", "assertive");
        return;
      }
      const sample = text.trim();
      if (!sample) return;
      abortAll();
      optionsRef.current.onBeforeCaptureStart?.();
      const state2 = read();
      const meta = { engine: "sample", model: "sample", ...sampleOptions.meta };
      const active = { kind: "sample", noteId: state2.noteId, base: "", baseEdited: "" };
      activeRef.current = active;
      discardedRef.current = null;
      update({
        ...EMPTY_DRAFT,
        isOpen: true,
        error: null,
        elapsedMs: 0,
        canUndoDiscard: false,
        engineStatus: { kind: "sample", label: sampleOptions.label ?? "Sample audio" }
      });
      if (sampleOptions.mode === "instant") {
        finishTake(active, sample, { ...meta, durationMs: meta.durationMs ?? 0 });
        return;
      }
      const tokens = splitSampleTranscript(sample);
      const duration = Math.max(600, sampleOptions.durationMs ?? Math.min(6e3, Math.max(2400, tokens.length * 70)));
      const step = duration / Math.max(1, tokens.length);
      const started = Date.now();
      let shown = 0;
      update({ phase: "recording" });
      startClock();
      announce("Playing sample transcript.");
      const playing = () => activeRef.current === active && read().noteId === active.noteId;
      timers.meter = setInterval(() => {
        if (!playing()) return;
        const elapsed = Date.now() - started;
        const level = syntheticVoiceLevel(elapsed);
        emitLevel(level, syntheticVoiceBands(level, elapsed));
      }, 60);
      active.finish = () => finishTake(active, splitSampleTranscript(sample).slice(0, Math.max(shown, 1)).join(""), { ...meta, durationMs: Date.now() - started });
      const tick = () => {
        if (!playing()) return;
        shown++;
        update({ interimText: tokens.slice(0, shown).join("") });
        if (shown >= tokens.length) {
          finishTake(active, sample, { ...meta, durationMs: meta.durationMs ?? duration });
          return;
        }
        const pause = /[,，。.!?！？]\s*$/u.test(tokens[shown - 1]) ? 2.6 : 1;
        timers.sample = setTimeout(tick, step * pause * (0.7 + shown * 37 % 7 / 10));
      };
      timers.sample = setTimeout(tick, step);
    };
    const buildRecord = (state2, activeMode, formattedBlocks, corrections) => {
      const detectedLanguages = state2.detectedLanguages.length ? state2.detectedLanguages : languagesOf(state2.rawOriginal);
      return {
        id: newRecordId(),
        createdAt: Date.now(),
        rawTranscript: state2.rawOriginal,
        ...state2.rawEdited.trim() && state2.rawEdited !== state2.rawOriginal ? { editedRawTranscript: state2.rawEdited } : {},
        ...state2.durationMs ? { durationMs: Math.round(state2.durationMs) } : {},
        languageMode: state2.languageMode,
        detectedLanguages,
        isMixedLanguage: detectedLanguages.length === 2,
        formattedBlocks,
        corrections,
        engine: state2.engine || state2.engineStatus?.model || state2.engineStatus?.label || "unknown",
        ...state2.inferenceMs !== null ? { inferenceMs: state2.inferenceMs } : {},
        activeMode
      };
    };
    const commit = (record, insert) => {
      let ids;
      try {
        ids = insert() ?? [];
      } catch (error) {
        const isStaleAnchor = Boolean(
          error && typeof error === "object" && error.code === "anchor-stale"
        );
        const message = isStaleAnchor ? error instanceof Error && error.message.trim() ? error.message : "The original insertion block was deleted. Select a new place in the note and try again." : "Could not add the voice note. Your transcript is kept.";
        update({ error: { code: isStaleAnchor ? "anchor-stale" : "format-failed", message } });
        announce(message, "assertive");
        return null;
      }
      if (!Array.isArray(ids) || ids.length === 0) {
        const message = "Could not add the voice note. No blocks were inserted; your transcript is kept. Try again.";
        update({ error: { code: "insert-failed", message } });
        announce(message, "assertive");
        return null;
      }
      const saved = {
        ...record,
        insertedBlockIds: [...ids],
        [record.activeMode === "raw" ? "rawBlockIds" : "formattedBlockIds"]: [...ids]
      };
      discardedRef.current = null;
      update({ ...EMPTY_DRAFT, phase: "idle", isOpen: false, elapsedMs: 0, canUndoDiscard: false });
      setRecords([...read().records, saved]);
      announce("Voice note added. Raw transcript saved below. Use Undo to revert.");
      return saved.insertedBlockIds;
    };
    const busy = (phase) => phase === "connecting" || phase === "recording" || phase === "finishing" || phase === "transforming";
    const setCheckOverride = (blockId, checked) => {
      update((state2) => ({
        checkOverrides: { ...state2.checkOverrides, [blockId]: checked }
      }));
    };
    const effectiveBlocksOf = (state2) => state2.formattedBlocks.map((block) => block.type === "checkListItem" && Object.hasOwn(state2.checkOverrides, block.id) ? { ...block, checked: state2.checkOverrides[block.id] } : block);
    const isStaleFormat = (state2) => state2.formattedBlocks.length > 0 && state2.formattedFrom !== state2.rawEdited;
    const commitFormatted = () => {
      if (!isEnabled()) return null;
      const state2 = read();
      if (busy(state2.phase) || !state2.formattedBlocks.length || isStaleFormat(state2)) return null;
      const effectiveBlocks = effectiveBlocksOf(state2);
      const record = buildRecord(state2, "formatted", effectiveBlocks, state2.corrections);
      return commit(record, () => optionsRef.current.onInsertFormatted([...effectiveBlocks], record));
    };
    const commitRaw = () => {
      if (!isEnabled()) return null;
      const state2 = read();
      const raw = state2.rawEdited.trim() || state2.rawOriginal.trim();
      if (busy(state2.phase) || !raw) return null;
      const formatted = state2.formattedBlocks.length && state2.formattedFrom === state2.rawEdited ? { formattedBlocks: effectiveBlocksOf(state2), corrections: state2.corrections } : formatVoiceTranscriptHeuristic({ rawTranscript: raw, language: state2.languageMode });
      const record = buildRecord(state2, "raw", formatted.formattedBlocks, formatted.corrections);
      return commit(record, () => optionsRef.current.onInsertRaw(raw, record));
    };
    const reopenRecord = (id) => {
      if (hasPendingUpload(read())) {
        announce("Your last recording is not transcribed yet. Try again or discard it.", "assertive");
        return;
      }
      const record = read().records.find((entry) => entry.id === id);
      if (!record) return;
      abortAll();
      const rawEdited = record.editedRawTranscript ?? record.rawTranscript;
      update({
        ...EMPTY_DRAFT,
        isOpen: true,
        phase: "review",
        rawOriginal: record.rawTranscript,
        rawEdited,
        formattedFrom: record.formattedBlocks.length ? rawEdited : "",
        formattedBlocks: record.formattedBlocks,
        corrections: record.corrections,
        detectedLanguages: record.detectedLanguages,
        languageMode: record.languageMode ?? read().languageMode,
        engine: record.engine,
        durationMs: record.durationMs ?? 0,
        inferenceMs: record.inferenceMs ?? null,
        reviewTab: record.formattedBlocks.length ? "formatted" : "raw",
        canUndoDiscard: false
      });
      announce("Voice transcript reopened for review.");
    };
    const liveStateOf = (record) => {
      const hasBlock = optionsRef.current.hasBlock;
      if (hasBlock) return resolveVoiceRecordLiveState(record, hasBlock);
      const ids = record.insertedBlockIds ?? [];
      return { mode: ids.length ? record.activeMode === "raw" ? "raw" : "formatted" : null, blockIds: [...ids] };
    };
    const getRecordLiveState = (id) => {
      const record = read().records.find((entry) => entry.id === id);
      return record ? liveStateOf(record) : { mode: null, blockIds: [] };
    };
    const toggleRecordMode = (id) => {
      const records = read().records;
      const index = records.findIndex((entry) => entry.id === id);
      const record = records[index];
      if (!record) return "unavailable";
      const live = liveStateOf(record);
      const current = live.mode ?? (record.activeMode === "raw" ? "raw" : "formatted");
      const target = current === "raw" ? "formatted" : "raw";
      const raw = (record.editedRawTranscript ?? record.rawTranscript).trim();
      if (target === "formatted" && !record.formattedBlocks.length) return "unavailable";
      if (target === "raw" && !raw) return "unavailable";
      const host = optionsRef.current;
      const expected = current === "raw" ? raw : [...record.formattedBlocks];
      let ids = null;
      let keptBlockIds = [];
      let outcome = "replaced";
      try {
        if (live.blockIds.length && host.onReplaceBlocks) {
          const result = host.onReplaceBlocks([...live.blockIds], target === "raw" ? raw : [...record.formattedBlocks], { expected });
          if (Array.isArray(result)) {
            ids = result;
          } else if (result) {
            ids = result.blockIds;
            keptBlockIds = result.keptBlockIds ?? [];
          }
        }
        if (!ids) {
          outcome = "inserted-copy";
          ids = target === "raw" ? host.onInsertRaw(raw, record) : host.onInsertFormatted([...record.formattedBlocks], record);
        } else if (keptBlockIds.length > 0) {
          outcome = "inserted-copy";
        }
      } catch {
        announce("Could not change the voice blocks. The note is unchanged.", "assertive");
        return "unavailable";
      }
      const nextIds = [...ids ?? []];
      if (!nextIds.length) {
        announce("Could not change the voice blocks. The note is unchanged.", "assertive");
        return "unavailable";
      }
      const currentKey = current === "raw" ? "rawBlockIds" : "formattedBlockIds";
      const next = [...records];
      next[index] = {
        ...record,
        [currentKey]: record[currentKey] ?? (live.blockIds.length ? [...live.blockIds] : void 0),
        [target === "raw" ? "rawBlockIds" : "formattedBlockIds"]: nextIds,
        insertedBlockIds: nextIds,
        activeMode: target
      };
      if (next[index][currentKey] === void 0) delete next[index][currentKey];
      setRecords(next);
      announce(keptBlockIds.length > 0 ? "You edited this text, so your version stays. The other version was added below it. Use Undo to remove it." : target === "raw" ? outcome === "replaced" ? "Reverted voice blocks to raw transcript. Use Undo to restore." : "Inserted a raw copy of the transcript. Use Undo to remove it." : outcome === "replaced" ? "Restored formatted voice blocks. Use Undo to revert." : "Inserted the formatted voice note. Use Undo to remove it.");
      return outcome;
    };
    const deleteRecord = (id) => {
      const records = read().records;
      const index = records.findIndex((entry) => entry.id === id);
      if (index < 0) return;
      deletedRef.current.set(id, { record: records[index], index });
      setRecords(records.filter((entry) => entry.id !== id));
      announce("Voice transcript deleted.");
    };
    const restoreRecord = (id) => {
      const deleted = deletedRef.current.get(id);
      if (!deleted || read().records.some((entry) => entry.id === id)) return;
      deletedRef.current.delete(id);
      const next = [...read().records];
      next.splice(Math.min(deleted.index, next.length), 0, deleted.record);
      setRecords(next);
      announce("Voice transcript restored.");
    };
    const setReviewTab = (tab) => update({ reviewTab: tab });
    const editRaw = (text) => update({ rawEdited: text });
    const transformNow = () => {
      const state2 = read();
      if (busy(state2.phase)) return;
      if (hasPendingUpload(state2)) {
        announce("Your last recording is not transcribed yet. Try again or discard it.", "assertive");
        return;
      }
      void transform(state2.rawEdited.trim() ? state2.rawEdited : state2.rawOriginal);
    };
    const commitAs = (mode) => mode === "formatted" ? commitFormatted() : commitRaw();
    return {
      open,
      close,
      startRecording,
      stopRecording,
      resumeRecording,
      reviewKeptText,
      reanchor,
      discardDraft,
      undoDiscard,
      setLanguageMode: (mode) => update({ languageMode: mode }),
      setAutoFormat: (on) => update({ autoFormat: on }),
      setReviewTab,
      editRaw,
      resetRaw: () => update((state2) => ({ rawEdited: state2.rawOriginal })),
      transformNow,
      replayBlueprint: () => update((state2) => state2.formattedBlocks.length ? { blueprintRunId: state2.blueprintRunId + 1, reviewTab: state2.reviewTab === "raw" ? "formatted" : state2.reviewTab } : {}),
      loadSampleTranscript,
      commitFormatted,
      commitRaw,
      reopenRecord,
      toggleRecordMode,
      getRecordLiveState,
      deleteRecord,
      restoreRecord,
      refreshHealth,
      setCheckOverride,
      subscribeAudioLevel: (listener) => {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
      abortAll,
      disableAndCleanup,
      start: startRecording,
      stop: stopRecording,
      cancel: discardDraft,
      submitSampleOrText: (rawText, meta) => loadSampleTranscript(rawText, { mode: "instant", ...meta ? { meta } : {} }),
      editRawTranscript: editRaw,
      retransform: transformNow,
      setViewMode: setReviewTab,
      applyToNote: commitAs
    };
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => () => {
    actions.abortAll();
    discardedRef.current = null;
    deletedRef.current.clear();
  }, [options.noteId, actions]);
  useEffect(() => {
    if (options.enabled === false) {
      actions.disableAndCleanup();
    }
  }, [options.enabled, actions]);
  const state = stateRef.current;
  const { abortAll: _abortAll, disableAndCleanup: _disableAndCleanup, ...controllerActions } = actions;
  return {
    ...controllerActions,
    isOpen: state.isOpen,
    phase: state.phase,
    reviewTab: state.reviewTab,
    languageMode: state.languageMode,
    autoFormat: state.autoFormat,
    elapsedMs: state.elapsedMs,
    isConnectionSlow: state.isConnectionSlow,
    audioLevel: levelRef.current,
    engineStatus: state.engineStatus,
    rawOriginal: state.rawOriginal,
    rawEdited: state.rawEdited,
    interimText: state.interimText,
    liveTranscript: state.phase === "connecting" || state.phase === "recording" || state.phase === "finishing" || state.phase === "error" && Boolean(state.error?.recoverable) ? joinVoiceTranscripts(state.rawOriginal, state.interimText) : state.rawOriginal,
    isRawDirty: state.rawEdited !== state.rawOriginal,
    isFormatStale: state.formattedBlocks.length > 0 && state.formattedFrom !== state.rawEdited,
    formattedBlocks: state.formattedBlocks,
    corrections: state.corrections,
    correctionBreakdown: summarizeVoiceCorrections(state.corrections),
    detectedLanguages: state.detectedLanguages,
    isMixedLanguage: state.detectedLanguages.length === 2,
    formatMode: state.formatMode,
    formatModel: state.formatModel,
    inferenceMs: state.inferenceMs,
    error: state.error,
    longAudioProgress: state.longAudioProgress,
    needsReanchor: state.error?.code === "anchor-stale",
    blueprintRunId: state.blueprintRunId,
    records: state.records,
    canUndoDiscard: state.canUndoDiscard,
    checkOverrides: state.checkOverrides,
    rawTranscript: state.rawOriginal,
    viewMode: state.reviewTab,
    history: state.records
  };
}
export {
  joinVoiceTranscripts,
  splitSampleTranscript,
  syntheticVoiceBands,
  syntheticVoiceLevel,
  useVoiceNote
};
