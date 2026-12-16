/**
 * Siri (legacy alias of "siri-wave") for @phil8-li/open-note-editor.
 *
 * Every runtime entry point here delegates to the content-only Siri Wave engine in
 * `./siri-wave-transition.ts`: the v1 Siri in-place treatment, calm and clean. Source lines take a
 * glyph-clipped Apple Intelligence sweep, then dissolve in place top-to-bottom while the formatted
 * lines materialize in place under one refractive wavefront (WebGL2 content canvas, or the DOM
 * per-line fallback). No word flies sideways. The old container effects are gone for good: no
 * conic perimeter aura, no aura edge or halo, no luminous mist band, nothing appended to
 * `canvasEl`.
 *
 * Kept for callers of `./siri`:
 * - `runSiriTransform` → `runSiriWaveTransform` (the layer also carries `.one-siri-layer`).
 * - `startSiriPondering` → word-only pondering breath from `startSiriWaveAnticipation`.
 * - Types, constants and pure helpers (`computeSiriPhase`, `computeSiriLineSchedule`,
 *   `detectSiriTheme`). Timing constants report the Siri Wave values (980 / 680 / 160ms).
 * - `perimeterAura` and `ponderCycles` are accepted and ignored.
 *
 * MIT licensed. Original implementation for @phil8-li/open-note-editor.
 */
import { computeSiriWavePhase, detectSiriWaveTheme, runSiriWaveTransform, startSiriWaveAnticipation, SIRI_WAVE_BREATH_CYCLE_MS, SIRI_WAVE_DURATION_MS, SIRI_WAVE_PHASE_WINDOWS, SIRI_WAVE_REDUCED_MOTION_MS, SIRI_WAVE_REVERSE_DURATION_MS, } from "./siri-wave-transition.js";
// ---------------------------------------------------------------------------------------------
// Public constants (Siri Wave timings)
// ---------------------------------------------------------------------------------------------
export const SIRI_DURATION_MS = SIRI_WAVE_DURATION_MS;
export const SIRI_REVERSE_DURATION_MS = SIRI_WAVE_REVERSE_DURATION_MS;
export const SIRI_REDUCED_MOTION_MS = SIRI_WAVE_REDUCED_MOTION_MS;
export const SIRI_PONDER_CYCLE_MS = SIRI_WAVE_BREATH_CYCLE_MS;
export const SIRI_PHASE_WINDOWS = SIRI_WAVE_PHASE_WINDOWS;
/** Apple Intelligence 6-stop spectrum (now clipped to glyphs, never painted on a perimeter). */
export const SIRI_PERIMETER_SPECTRUM = [
    "#8d9fff",
    "#aa6eee",
    "#bc82f3",
    "#f5b9ea",
    "#ff6778",
    "#ffba71",
];
// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------
/** Normalized phase progress across the Siri Wave windows (prepare sweep, active, reveal, settle). */
export function computeSiriPhase(elapsedMs, durationMs = SIRI_DURATION_MS) {
    return computeSiriWavePhase(elapsedMs, durationMs);
}
/**
 * Legacy per-line timing helper: 50ms/line dissolve (~80ms fade), ~110ms lag and 40–50ms/line
 * materialization (~250ms sharpen), scaling gently so every line fits the window. Pure; the
 * Siri Wave engine schedules each line from its arrival on the wavefront instead.
 */
export function computeSiriLineSchedule(lineCount, windowMs, baseStaggerMs = 50) {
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
/**
 * Resolves light vs dark theme: explicit override -> nearest ancestor class/attribute
 * (.dark, [data-theme], [data-color-scheme]) -> nearest opaque background luminance (Y <= 0.30) ->
 * prefers-color-scheme: dark media query.
 */
export function detectSiriTheme(el, override) {
    return detectSiriWaveTheme(el, override);
}
// ---------------------------------------------------------------------------------------------
// Runtime entry points (delegating to the content-only Siri Wave engine)
// ---------------------------------------------------------------------------------------------
/**
 * Glyph-only pondering while the model works: a slow glyph-clipped iridescent breath on the
 * words inside `stageEl` (1500ms cycle). No word moves; no aura, no sweep layer over whitespace,
 * no container change. Reduced motion mounts nothing. `stop()` is synchronous and idempotent.
 */
export function startSiriPondering(stageEl, options = {}) {
    const mount = stageEl ?? options.canvasEl;
    const anticipation = startSiriWaveAnticipation({
        stageEl: mount,
        targetEl: mount,
        mode: "ponder",
        theme: options.theme,
        reducedMotion: options.reducedMotion,
        scheduler: options.scheduler,
    });
    return { stop: () => anticipation.cancel() };
}
/**
 * Plays the Siri transformation through the content-only Siri Wave engine. Starting a new run on
 * the same stage cancels the in-flight run and any pondering glaze over it.
 */
export function runSiriTransform(options) {
    const { perimeterAura: _perimeterAura, ponderCycles: _ponderCycles, ...rest } = options;
    return runSiriWaveTransform({ ...rest, layerClass: "one-siri-layer" });
}
