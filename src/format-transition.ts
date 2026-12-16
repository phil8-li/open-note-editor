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

import {
  BLUEPRINT_DURATION_MS,
  BLUEPRINT_REDUCED_MOTION_MS,
  BLUEPRINT_REVERSE_DURATION_MS,
  runBlueprintTransform,
  type BlueprintPhase,
} from "./blueprint-transition.ts"
import {
  GEMINI_DURATION_MS,
  GEMINI_REDUCED_MOTION_MS,
  GEMINI_REVERSE_DURATION_MS,
  runGeminiTransform,
} from "./gemini-transition.ts"
import {
  runSiriWaveTransform,
  SIRI_WAVE_DURATION_MS,
  SIRI_WAVE_REDUCED_MOTION_MS,
  SIRI_WAVE_REVERSE_DURATION_MS,
  startSiriWaveAnticipation,
  type SiriWaveAnticipationHandle,
  type SiriWaveAnticipationOptions,
  type SiriWaveHandoff,
} from "./siri-wave-transition.ts"
import {
  startSiriPondering,
  type SiriPonderingHandle,
  type SiriPonderingOptions,
} from "./siri-transition.ts"
import {
  rasterizeSurfaceToCanvas,
  startWavesAnticipation,
  type FormatTransitionBlock,
  type FormatTransitionBlockType,
  type FormatTransitionDirection,
  type FormatTransitionHandle,
  type FormatTransitionOrigin,
  type FormatTransitionPhase,
  type FormatTransitionScheduler,
  type RasterizeSurfaceOptions,
  type WavesAnticipationHandle,
  type WavesAnticipationOptions,
  type WavesHandoff,
  type WavesPaletteName,
  type WavesType,
} from "./waves-transition.ts"

export type {
  FormatTransitionBlock,
  FormatTransitionBlockType,
  FormatTransitionDirection,
  FormatTransitionHandle,
  FormatTransitionOrigin,
  FormatTransitionPhase,
  FormatTransitionScheduler,
  RasterizeSurfaceOptions,
  SiriPonderingHandle,
  SiriPonderingOptions,
  SiriWaveAnticipationHandle,
  SiriWaveAnticipationOptions,
  SiriWaveHandoff,
  WavesAnticipationHandle,
  WavesAnticipationOptions,
  WavesHandoff,
  WavesPaletteName,
  WavesType,
}

export {
  /** @deprecated Siri Wave never rasterizes the surface. Kept for older callers. */
  rasterizeSurfaceToCanvas,
  /** @deprecated Use `startSiriWaveAnticipation`. Delegates to its word-only "ponder" mode. */
  startSiriPondering,
  startSiriWaveAnticipation,
  /** @deprecated Use `startSiriWaveAnticipation`. Delegates to it. */
  startWavesAnticipation,
}

/** The three canonical, content-only transition styles, in display order. */
export const FORMAT_TRANSITION_STYLES = ["siri-wave", "gemini", "blueprint"] as const

export type FormatTransitionStyle = (typeof FORMAT_TRANSITION_STYLES)[number]

/** Same list as `FORMAT_TRANSITION_STYLES` (architecture-contract name). */
export const PRIMARY_FORMAT_TRANSITION_STYLES = FORMAT_TRANSITION_STYLES

export type PrimaryFormatTransitionStyle = FormatTransitionStyle

/** Older style names. Both run the content-only `"siri-wave"` engine. */
export const LEGACY_FORMAT_TRANSITION_STYLES = ["siri", "waves"] as const

export type LegacyFormatTransitionStyle = (typeof LEGACY_FORMAT_TRANSITION_STYLES)[number]

/** What hosts may pass: a canonical style or a legacy alias. */
export type FormatTransitionStyleInput = FormatTransitionStyle | LegacyFormatTransitionStyle

export const DEFAULT_FORMAT_TRANSITION_STYLE: FormatTransitionStyle = "siri-wave"

/** Calm timings per style: forward, reverse and the reduced-motion crossfade, in ms. */
export const FORMAT_TRANSITION_DURATIONS: Readonly<Record<
  FormatTransitionStyle,
  { readonly forward: number; readonly reverse: number; readonly reducedMotion: number }
>> = {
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
}

const LEGACY_LAYER_CLASS: Readonly<Record<LegacyFormatTransitionStyle, string>> = {
  siri: "one-siri-layer",
  waves: "one-waves-layer",
}

function isLegacyStyle(style: unknown): style is LegacyFormatTransitionStyle {
  return style === "siri" || style === "waves"
}

/**
 * Resolves any style input to a canonical style: `"siri"` and `"waves"` become `"siri-wave"`,
 * and an unknown or missing value falls back to the `"siri-wave"` default.
 */
export function normalizeFormatTransitionStyle(style: unknown): FormatTransitionStyle {
  if (style === "gemini" || style === "blueprint" || style === "siri-wave") return style
  return DEFAULT_FORMAT_TRANSITION_STYLE
}

/** True when the style runs the Siri Wave engine, which supports press anticipation. */
export function isSiriWaveStyle(style: unknown): boolean {
  return normalizeFormatTransitionStyle(style) === "siri-wave"
}

export type FormatTransitionOptions = {
  /** Container hosting rawEl and formattedEl. Every transition node mounts inside it. */
  stageEl: HTMLElement
  /** Source (unformatted) element. May be hidden, stacked behind formattedEl, or side-by-side (split view). */
  rawEl: HTMLElement
  /** Target (structured) element rendered in its final layout. */
  formattedEl: HTMLElement
  /** Raw source text (fallback when rawEl is hidden or for line matching). */
  rawTranscript: string
  /** Structured target blocks in display order. */
  formattedBlocks: readonly FormatTransitionBlock[]
  detectedLanguages?: readonly ("en" | "zh")[]
  /** Default "raw-to-formatted". */
  direction?: FormatTransitionDirection
  /** Total duration in ms; 0 settles synchronously. Default is style-specific (see FORMAT_TRANSITION_DURATIONS). */
  durationMs?: number
  /** Forces the 160ms reduced-motion opacity crossfade. OS prefers-reduced-motion: reduce always applies. */
  reducedMotion?: boolean
  /** Settle immediately on pointerdown on stageEl. Default true. */
  settleOnPointerDown?: boolean
  scheduler?: FormatTransitionScheduler
  onPhaseChange?: (phase: FormatTransitionPhase) => void
  onComplete?: () => void
  /**
   * @deprecated Accepted for older callers and ignored: transitions never paint on the editor
   * container. Everything mounts inside `stageEl`.
   */
  canvasEl?: HTMLElement
  /** Triggering control or pointer origin coordinates; the wavefront starts there. */
  origin?: FormatTransitionOrigin
  /** Normalized tap pressure / hold intensity in [0, 1] (0.5 = usual click). */
  pressure?: number
  /** Explicit theme override. Auto-detected when omitted. */
  theme?: "light" | "dark"
}

export type FormatTransitionRunOptions = FormatTransitionOptions & {
  /** Siri Wave: handoff from `startSiriWaveAnticipation().release()` (pressure, origin, richer crest). */
  siriWaveHandoff?: SiriWaveHandoff | null
  /** Siri Wave: word sprite budget (default 220; denser notes coalesce into short phrases). */
  maxWords?: number
  /** Gemini: show the bare 14px sparkle glint beside the leading transformed word. Default true. */
  showSparkle?: boolean
  /** @deprecated Siri Wave: alias of `siriWaveHandoff` (a `WavesHandoff` has the same shape). */
  wavesHandoff?: WavesHandoff
  /** @deprecated Ignored: the perimeter aura was removed. */
  perimeterAura?: boolean
  /** @deprecated Ignored: no pondering sweeps run during the transform. */
  ponderCycles?: number
  /** @deprecated Ignored: content-only Gemini never mounts a status pill. */
  showStatusPill?: boolean
  /** @deprecated Ignored: content-only Gemini never mounts a status pill. */
  statusLabel?: string
  /** @deprecated Ignored: content-only Siri Wave has no palette choice. */
  wavesPalette?: WavesPaletteName
  /** @deprecated Ignored: content-only Siri Wave runs one origin-anchored wavefront. */
  wavesType?: WavesType
  /** @deprecated Ignored: Siri Wave never rasterizes the surface. */
  preCapturedRawCanvas?: HTMLCanvasElement | null
  /** @deprecated Ignored: Siri Wave never rasterizes the surface. */
  preCapturedFormattedCanvas?: HTMLCanvasElement | null
}

function mapBlueprintPhase(phase: BlueprintPhase): FormatTransitionPhase {
  switch (phase) {
    case "scan":
      return "active"
    case "morph":
      return "reveal"
    case "resolve":
      return "settle"
    case "done":
      return "done"
  }
}

/**
 * Runs the selected auto-format / voice transformation transition with uniform phase callbacks,
 * cancellation, settling and reduced-motion behavior. Accepts the canonical styles plus the
 * legacy `"siri"` and `"waves"` names, which run `"siri-wave"`.
 */
export function runFormatTransition(
  style: FormatTransitionStyleInput,
  options: FormatTransitionRunOptions,
): FormatTransitionHandle {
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
  }

  switch (normalizeFormatTransitionStyle(style)) {
    case "gemini":
      return runGeminiTransform({
        ...shared,
        onPhaseChange: options.onPhaseChange,
        showSparkle: options.showSparkle,
      })

    case "blueprint": {
      const onPhaseChange = options.onPhaseChange
      return runBlueprintTransform({
        ...shared,
        onPhaseChange: onPhaseChange ? phase => onPhaseChange(mapBlueprintPhase(phase)) : undefined,
      })
    }

    case "siri-wave":
    default: {
      const handoff = options.siriWaveHandoff ?? options.wavesHandoff ?? null
      return runSiriWaveTransform({
        ...shared,
        onPhaseChange: options.onPhaseChange,
        handoff: handoff ? { ...handoff, preCapturedRawCanvas: null } : null,
        maxWords: options.maxWords,
        ...(isLegacyStyle(style) ? { layerClass: LEGACY_LAYER_CLASS[style] } : {}),
      })
    }
  }
}
