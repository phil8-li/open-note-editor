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

import {
  computeSiriWavePhase,
  detectSiriWaveTheme,
  runSiriWaveTransform,
  startSiriWaveAnticipation,
  SIRI_WAVE_BREATH_CYCLE_MS,
  SIRI_WAVE_DURATION_MS,
  SIRI_WAVE_PHASE_WINDOWS,
  SIRI_WAVE_REDUCED_MOTION_MS,
  SIRI_WAVE_REVERSE_DURATION_MS,
} from "./siri-wave-transition.ts"

// ---------------------------------------------------------------------------------------------
// Public types (unchanged shapes; structurally compatible with FormatTransitionOptions)
// ---------------------------------------------------------------------------------------------

export type SiriTransitionDirection = "raw-to-formatted" | "formatted-to-raw"

export type SiriTransitionPhase = "prepare" | "active" | "reveal" | "settle" | "done"

export type SiriBlockType =
  | "heading"
  | "paragraph"
  | "bulletListItem"
  | "numberedListItem"
  | "checkListItem"
  | "quote"

export type SiriTransitionBlock = {
  id: string
  type: SiriBlockType
  level?: 2 | 3
  checked?: boolean
  text: string
  sourceSpan?: { start: number; end: number; rawText: string }
}

/** Injectable frame clock. Browsers default to performance.now + requestAnimationFrame. */
export type SiriTransitionScheduler = {
  now: () => number
  requestFrame: (callback: (time: number) => void) => unknown
  cancelFrame: (handle: unknown) => void
}

export type SiriTransitionOrigin = {
  x: number
  y: number
  width?: number
  height?: number
  coordinateSpace?: "viewport" | "stage"
}

export type SiriTransitionOptions = {
  /** Container hosting rawEl and formattedEl. */
  stageEl: HTMLElement
  /** Source (unformatted) element. May be hidden, stacked, or side-by-side (split view). */
  rawEl: HTMLElement
  /** Target (structured) element rendered in its final layout. */
  formattedEl: HTMLElement
  /** Raw source text (fallback when rawEl is hidden or in mock DOMs). */
  rawTranscript: string
  /** Structured target blocks in display order. */
  formattedBlocks: readonly SiriTransitionBlock[]
  detectedLanguages?: readonly ("en" | "zh")[]
  /** Default "raw-to-formatted". */
  direction?: SiriTransitionDirection
  /** Total duration in ms; 0 settles synchronously. Default 980ms forward, 680ms reverse. */
  durationMs?: number
  /** Forces the 160ms opacity crossfade. OS prefers-reduced-motion: reduce always applies. */
  reducedMotion?: boolean
  /** Settle immediately on pointerdown on stageEl (and on Escape). Default true. */
  settleOnPointerDown?: boolean
  scheduler?: SiriTransitionScheduler
  onPhaseChange?: (phase: SiriTransitionPhase) => void
  onComplete?: () => void
  /** Accepted for compatibility. Never styled and never mounted on (zero container effects). */
  canvasEl?: HTMLElement
  origin?: SiriTransitionOrigin
  pressure?: number
  /** Explicit theme override. Auto-detected when omitted. */
  theme?: "light" | "dark"
  /** Ignored: the perimeter aura was removed (zero container effects). */
  perimeterAura?: boolean
  /** Ignored: pondering sweeps were replaced by the Siri Wave luminous sweep. */
  ponderCycles?: number
}

export type SiriTransitionHandle = {
  /** Stops immediately, restores every snapshotted style/attribute, removes overlays. Idempotent. */
  cancel: () => void
  /** Jumps to settled state, restores every snapshotted style/attribute, fires onComplete once. Idempotent. */
  settle: () => void
  readonly finished: Promise<"completed" | "cancelled">
}

export type SiriPhaseProgress = {
  /** Normalized overall progress in [0, 1]. */
  t: number
  phase: SiriTransitionPhase
  prepare: number
  active: number
  reveal: number
  settle: number
}

/** Legacy per-line schedule (kept for callers of `computeSiriLineSchedule`). */
export type SiriLineSchedule = {
  /** Delay between adjacent visual lines in ms (50ms nominal, gently scaled for long notes). */
  staggerMs: number
  /** Gap between source dissolve onset and destination emerge onset (~110ms). */
  phaseLagMs: number
  /** Per-line source dissolve duration (~80ms). */
  dissolveMs: number
  /** Per-line destination sharpen duration (~250ms). */
  materializeMs: number
}

export type SiriPonderingOptions = {
  /** Accepted for compatibility; never styled. Used as the mount only when the stage is missing. */
  canvasEl?: HTMLElement
  theme?: "light" | "dark"
  reducedMotion?: boolean
  scheduler?: SiriTransitionScheduler
  /** Ignored: the perimeter aura was removed. */
  perimeterAura?: boolean
}

export type SiriPonderingHandle = {
  /** Stops pondering synchronously, removes the word glaze, and restores all inline styles. */
  stop: () => void
}

// ---------------------------------------------------------------------------------------------
// Public constants (Siri Wave timings)
// ---------------------------------------------------------------------------------------------

export const SIRI_DURATION_MS = SIRI_WAVE_DURATION_MS
export const SIRI_REVERSE_DURATION_MS = SIRI_WAVE_REVERSE_DURATION_MS
export const SIRI_REDUCED_MOTION_MS = SIRI_WAVE_REDUCED_MOTION_MS
export const SIRI_PONDER_CYCLE_MS = SIRI_WAVE_BREATH_CYCLE_MS

export const SIRI_PHASE_WINDOWS = SIRI_WAVE_PHASE_WINDOWS

/** Apple Intelligence 6-stop spectrum (now clipped to glyphs, never painted on a perimeter). */
export const SIRI_PERIMETER_SPECTRUM = [
  "#8d9fff",
  "#aa6eee",
  "#bc82f3",
  "#f5b9ea",
  "#ff6778",
  "#ffba71",
] as const

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/** Normalized phase progress across the Siri Wave windows (prepare sweep, active, reveal, settle). */
export function computeSiriPhase(elapsedMs: number, durationMs = SIRI_DURATION_MS): SiriPhaseProgress {
  return computeSiriWavePhase(elapsedMs, durationMs)
}

/**
 * Legacy per-line timing helper: 50ms/line dissolve (~80ms fade), ~110ms lag and 40–50ms/line
 * materialization (~250ms sharpen), scaling gently so every line fits the window. Pure; the
 * Siri Wave engine schedules each line from its arrival on the wavefront instead.
 */
export function computeSiriLineSchedule(
  lineCount: number,
  windowMs: number,
  baseStaggerMs = 50,
): SiriLineSchedule {
  const n = Math.max(1, Math.floor(Number.isFinite(lineCount) ? lineCount : 1))
  const safeWindow = Math.max(1, Number.isFinite(windowMs) ? windowMs : 450)
  const baseStagger = Math.max(0, Number.isFinite(baseStaggerMs) ? baseStaggerMs : 50)

  const phaseLagMs = Math.min(110, safeWindow * 0.31)
  const dissolveMs = Math.min(80, Math.max(24, safeWindow * 0.24))
  const materializeMs = Math.min(250, Math.max(70, safeWindow * 0.65))

  if (n <= 1) {
    return { staggerMs: Math.min(baseStagger, safeWindow), phaseLagMs, dissolveMs, materializeMs }
  }

  const maxStaggerSpan = Math.max(0, safeWindow - Math.max(dissolveMs, phaseLagMs + 30))
  const staggerMs = Math.min(baseStagger, maxStaggerSpan / (n - 1))
  return { staggerMs, phaseLagMs, dissolveMs, materializeMs }
}

/**
 * Resolves light vs dark theme: explicit override -> nearest ancestor class/attribute
 * (.dark, [data-theme], [data-color-scheme]) -> nearest opaque background luminance (Y <= 0.30) ->
 * prefers-color-scheme: dark media query.
 */
export function detectSiriTheme(el: HTMLElement | null | undefined, override?: "light" | "dark"): "light" | "dark" {
  return detectSiriWaveTheme(el, override)
}

// ---------------------------------------------------------------------------------------------
// Runtime entry points (delegating to the content-only Siri Wave engine)
// ---------------------------------------------------------------------------------------------

/**
 * Glyph-only pondering while the model works: a slow glyph-clipped iridescent breath on the
 * words inside `stageEl` (1500ms cycle). No word moves; no aura, no sweep layer over whitespace,
 * no container change. Reduced motion mounts nothing. `stop()` is synchronous and idempotent.
 */
export function startSiriPondering(
  stageEl: HTMLElement,
  options: SiriPonderingOptions = {},
): SiriPonderingHandle {
  const mount = stageEl ?? options.canvasEl
  const anticipation = startSiriWaveAnticipation({
    stageEl: mount,
    targetEl: mount,
    mode: "ponder",
    theme: options.theme,
    reducedMotion: options.reducedMotion,
    scheduler: options.scheduler,
  })
  return { stop: () => anticipation.cancel() }
}

/**
 * Plays the Siri transformation through the content-only Siri Wave engine. Starting a new run on
 * the same stage cancels the in-flight run and any pondering glaze over it.
 */
export function runSiriTransform(options: SiriTransitionOptions): SiriTransitionHandle {
  const { perimeterAura: _perimeterAura, ponderCycles: _ponderCycles, ...rest } = options
  return runSiriWaveTransform({ ...rest, layerClass: "one-siri-layer" })
}
