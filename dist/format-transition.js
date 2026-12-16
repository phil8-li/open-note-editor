/**
 * Unified Format Transition Dispatcher for `@phil8-li/open-note-editor`.
 *
 * One contract over the three quick, strictly content-only note transformation engines:
 * - `"siri-wave"` (default) — Apple Intelligence glyph-clipped iridescence riding one refractive
 *   wavefront across the words, list markers and rich elements that change.
 * - `"gemini"` — cool luminous spectrum clipped to moving glyphs, arriving in cobalt ink.
 * - `"blueprint"` — words glide into place with minimal drafting marks hugging the changed blocks.
 *
 * Every engine mounts strictly inside `stageEl` and moves only content (words, markers, rich
 * elements): no aura, wash, grid, beam, rim or full-surface canvas ever paints on the editor
 * container. `canvasEl` is accepted for older callers and is never forwarded to an engine.
 *
 * Legacy styles `"siri"` and `"waves"` still run: both delegate to `"siri-wave"` (keeping the
 * `.one-siri-layer` / `.one-waves-layer` class hooks on its content layer).
 *
 * Pure DOM/TS. Zero React, zero Open Design System, and zero icon-library imports so the hosted
 * (`./react`), headless (`./core`) and standalone (`.`) entry points share one engine boundary.
 */
import { BLUEPRINT_DURATION_MS, BLUEPRINT_REDUCED_MOTION_MS, BLUEPRINT_REVERSE_DURATION_MS, runBlueprintTransform, } from "./blueprint-transition.js";
import { GEMINI_DURATION_MS, GEMINI_REDUCED_MOTION_MS, GEMINI_REVERSE_DURATION_MS, runGeminiTransform, } from "./gemini-transition.js";
import { runSiriWaveTransform, SIRI_WAVE_DURATION_MS, SIRI_WAVE_REDUCED_MOTION_MS, SIRI_WAVE_REVERSE_DURATION_MS, startSiriWaveAnticipation, } from "./siri-wave-transition.js";
import { startSiriPondering, } from "./siri-transition.js";
import { rasterizeSurfaceToCanvas, startWavesAnticipation, } from "./waves-transition.js";
export { 
/** @deprecated Siri Wave never rasterizes the surface. Kept for older callers. */
rasterizeSurfaceToCanvas, 
/** @deprecated Use `startSiriWaveAnticipation`. Delegates to its word-only "ponder" mode. */
startSiriPondering, startSiriWaveAnticipation, 
/** @deprecated Use `startSiriWaveAnticipation`. Delegates to it. */
startWavesAnticipation, };
/** The three canonical, content-only transition styles, in display order. */
export const FORMAT_TRANSITION_STYLES = ["siri-wave", "gemini", "blueprint"];
/** Same list as `FORMAT_TRANSITION_STYLES` (architecture-contract name). */
export const PRIMARY_FORMAT_TRANSITION_STYLES = FORMAT_TRANSITION_STYLES;
/** Older style names. Both run the content-only `"siri-wave"` engine. */
export const LEGACY_FORMAT_TRANSITION_STYLES = ["siri", "waves"];
export const DEFAULT_FORMAT_TRANSITION_STYLE = "siri-wave";
/** Calm timings per style: forward, reverse and the reduced-motion crossfade, in ms. */
export const FORMAT_TRANSITION_DURATIONS = {
    "siri-wave": {
        forward: SIRI_WAVE_DURATION_MS,
        reverse: SIRI_WAVE_REVERSE_DURATION_MS,
        reducedMotion: SIRI_WAVE_REDUCED_MOTION_MS,
    },
    gemini: {
        forward: GEMINI_DURATION_MS,
        reverse: GEMINI_REVERSE_DURATION_MS,
        reducedMotion: GEMINI_REDUCED_MOTION_MS,
    },
    blueprint: {
        forward: BLUEPRINT_DURATION_MS,
        reverse: BLUEPRINT_REVERSE_DURATION_MS,
        reducedMotion: BLUEPRINT_REDUCED_MOTION_MS,
    },
};
const LEGACY_LAYER_CLASS = {
    siri: "one-siri-layer",
    waves: "one-waves-layer",
};
function isLegacyStyle(style) {
    return style === "siri" || style === "waves";
}
/**
 * Resolves any style input to a canonical style: `"siri"` and `"waves"` become `"siri-wave"`,
 * and an unknown or missing value falls back to the `"siri-wave"` default.
 */
export function normalizeFormatTransitionStyle(style) {
    if (style === "gemini" || style === "blueprint" || style === "siri-wave")
        return style;
    return DEFAULT_FORMAT_TRANSITION_STYLE;
}
/** True when the style runs the Siri Wave engine, which supports press anticipation. */
export function isSiriWaveStyle(style) {
    return normalizeFormatTransitionStyle(style) === "siri-wave";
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
/**
 * Runs the selected auto-format / voice transformation transition with uniform phase callbacks,
 * cancellation, settling and reduced-motion behavior. Accepts the canonical styles plus the
 * legacy `"siri"` and `"waves"` names, which run `"siri-wave"`.
 */
export function runFormatTransition(style, options) {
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
        theme: options.theme,
    };
    switch (normalizeFormatTransitionStyle(style)) {
        case "gemini":
            return runGeminiTransform({
                ...shared,
                onPhaseChange: options.onPhaseChange,
                showSparkle: options.showSparkle,
            });
        case "blueprint": {
            const onPhaseChange = options.onPhaseChange;
            return runBlueprintTransform({
                ...shared,
                onPhaseChange: onPhaseChange ? phase => onPhaseChange(mapBlueprintPhase(phase)) : undefined,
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
                ...(isLegacyStyle(style) ? { layerClass: LEGACY_LAYER_CLASS[style] } : {}),
            });
        }
    }
}
