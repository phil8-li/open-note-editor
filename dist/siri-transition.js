// src/siri-transition.ts
import {
  computeSiriWavePhase,
  detectSiriWaveTheme,
  runSiriWaveTransform,
  startSiriWaveAnticipation,
  SIRI_WAVE_BREATH_CYCLE_MS,
  SIRI_WAVE_DURATION_MS,
  SIRI_WAVE_PHASE_WINDOWS,
  SIRI_WAVE_REDUCED_MOTION_MS,
  SIRI_WAVE_REVERSE_DURATION_MS
} from "./siri-wave-transition.js";
var SIRI_DURATION_MS = SIRI_WAVE_DURATION_MS;
var SIRI_REVERSE_DURATION_MS = SIRI_WAVE_REVERSE_DURATION_MS;
var SIRI_REDUCED_MOTION_MS = SIRI_WAVE_REDUCED_MOTION_MS;
var SIRI_PONDER_CYCLE_MS = SIRI_WAVE_BREATH_CYCLE_MS;
var SIRI_PHASE_WINDOWS = SIRI_WAVE_PHASE_WINDOWS;
var SIRI_PERIMETER_SPECTRUM = [
  "#8d9fff",
  "#aa6eee",
  "#bc82f3",
  "#f5b9ea",
  "#ff6778",
  "#ffba71"
];
function computeSiriPhase(elapsedMs, durationMs = SIRI_DURATION_MS) {
  return computeSiriWavePhase(elapsedMs, durationMs);
}
function computeSiriLineSchedule(lineCount, windowMs, baseStaggerMs = 50) {
  const n = Math.max(1, Math.floor(Number.isFinite(lineCount) ? lineCount : 1));
  const safeWindow = Math.max(1, Number.isFinite(windowMs) ? windowMs : 450);
  const baseStagger = Math.max(0, Number.isFinite(baseStaggerMs) ? baseStaggerMs : 50);
  const phaseLagMs = Math.min(110, safeWindow * 0.31);
  const dissolveMs = Math.min(80, Math.max(24, safeWindow * 0.24));
  const materializeMs = Math.min(250, Math.max(70, safeWindow * 0.65));
  if (n <= 1) {
    return { staggerMs: Math.min(baseStagger, safeWindow), phaseLagMs, dissolveMs, materializeMs };
  }
  const maxStaggerSpan = Math.max(0, safeWindow - Math.max(dissolveMs, phaseLagMs + 30));
  const staggerMs = Math.min(baseStagger, maxStaggerSpan / (n - 1));
  return { staggerMs, phaseLagMs, dissolveMs, materializeMs };
}
function detectSiriTheme(el, override) {
  return detectSiriWaveTheme(el, override);
}
function startSiriPondering(stageEl, options = {}) {
  const mount = stageEl ?? options.canvasEl;
  const anticipation = startSiriWaveAnticipation({
    stageEl: mount,
    targetEl: mount,
    mode: "ponder",
    theme: options.theme,
    reducedMotion: options.reducedMotion,
    scheduler: options.scheduler
  });
  return { stop: () => anticipation.cancel() };
}
function runSiriTransform(options) {
  const { perimeterAura: _perimeterAura, ponderCycles: _ponderCycles, ...rest } = options;
  return runSiriWaveTransform({ ...rest, layerClass: "one-siri-layer" });
}
export {
  SIRI_DURATION_MS,
  SIRI_PERIMETER_SPECTRUM,
  SIRI_PHASE_WINDOWS,
  SIRI_PONDER_CYCLE_MS,
  SIRI_REDUCED_MOTION_MS,
  SIRI_REVERSE_DURATION_MS,
  computeSiriLineSchedule,
  computeSiriPhase,
  detectSiriTheme,
  runSiriTransform,
  startSiriPondering
};
