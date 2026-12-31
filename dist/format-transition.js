// src/format-transition.ts
import {
  normalizeFormatTransitionStyle
} from "./transition-style.js";
import {
  BLUEPRINT_DURATION_MS,
  BLUEPRINT_REDUCED_MOTION_MS,
  BLUEPRINT_REVERSE_DURATION_MS,
  runBlueprintTransform
} from "./blueprint-transition.js";
import {
  GEMINI_DURATION_MS,
  GEMINI_REDUCED_MOTION_MS,
  GEMINI_REVERSE_DURATION_MS,
  runGeminiTransform
} from "./gemini-transition.js";
import { INK_DURATION_MS, INK_REDUCED_MOTION_MS, INK_REVERSE_DURATION_MS, runInkTransform } from "./ink-transition.js";
import {
  runSiriWaveTransform,
  SIRI_WAVE_DURATION_MS,
  SIRI_WAVE_REDUCED_MOTION_MS,
  SIRI_WAVE_REVERSE_DURATION_MS,
  startSiriWaveAnticipation
} from "./siri-wave-transition.js";
import {
  startSiriPondering
} from "./siri-transition.js";
import {
  rasterizeSurfaceToCanvas,
  startWavesAnticipation
} from "./waves-transition.js";
export * from "./transition-style.js";
var FORMAT_TRANSITION_DURATIONS = {
  "siri-wave": {
    forward: SIRI_WAVE_DURATION_MS,
    reverse: SIRI_WAVE_REVERSE_DURATION_MS,
    reducedMotion: SIRI_WAVE_REDUCED_MOTION_MS
  },
  gemini: {
    forward: GEMINI_DURATION_MS,
    reverse: GEMINI_REVERSE_DURATION_MS,
    reducedMotion: GEMINI_REDUCED_MOTION_MS
  },
  ink: { forward: INK_DURATION_MS, reverse: INK_REVERSE_DURATION_MS, reducedMotion: INK_REDUCED_MOTION_MS },
  blueprint: {
    forward: BLUEPRINT_DURATION_MS,
    reverse: BLUEPRINT_REVERSE_DURATION_MS,
    reducedMotion: BLUEPRINT_REDUCED_MOTION_MS
  }
};
var LEGACY_LAYER_CLASS = {
  siri: "one-siri-layer",
  waves: "one-waves-layer"
};
function isLegacyStyle(style) {
  return style === "siri" || style === "waves";
}
function mapBlueprintPhase(phase) {
  switch (phase) {
    case "scan":
      return "active";
    case "morph":
      return "reveal";
    case "resolve":
      return "settle";
    case "done":
      return "done";
  }
}
function runFormatTransition(style, options) {
  const shared = {
    stageEl: options.stageEl,
    rawEl: options.rawEl,
    formattedEl: options.formattedEl,
    rawTranscript: options.rawTranscript,
    formattedBlocks: options.formattedBlocks,
    detectedLanguages: options.detectedLanguages,
    direction: options.direction,
    durationMs: options.durationMs,
    reducedMotion: options.reducedMotion,
    settleOnPointerDown: options.settleOnPointerDown,
    scheduler: options.scheduler,
    onComplete: options.onComplete,
    origin: options.origin,
    pressure: options.pressure,
    theme: options.theme
  };
  switch (normalizeFormatTransitionStyle(style)) {
    case "ink":
      return runInkTransform({ ...shared, onPhaseChange: options.onPhaseChange, seed: options.seed });
    case "gemini":
      return runGeminiTransform({
        ...shared,
        onPhaseChange: options.onPhaseChange,
        showSparkle: options.showSparkle
      });
    case "blueprint": {
      const onPhaseChange = options.onPhaseChange;
      return runBlueprintTransform({
        ...shared,
        onPhaseChange: onPhaseChange ? (phase) => onPhaseChange(mapBlueprintPhase(phase)) : void 0
      });
    }
    case "siri-wave":
    default: {
      const handoff = options.siriWaveHandoff ?? options.wavesHandoff ?? null;
      return runSiriWaveTransform({
        ...shared,
        onPhaseChange: options.onPhaseChange,
        handoff: handoff ? { ...handoff, preCapturedRawCanvas: null } : null,
        maxWords: options.maxWords,
        ...isLegacyStyle(style) ? { layerClass: LEGACY_LAYER_CLASS[style] } : {}
      });
    }
  }
}
export {
  FORMAT_TRANSITION_DURATIONS,
  rasterizeSurfaceToCanvas,
  runFormatTransition,
  startSiriPondering,
  startSiriWaveAnticipation,
  startWavesAnticipation
};
