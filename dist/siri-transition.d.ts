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
export type SiriTransitionDirection = "raw-to-formatted" | "formatted-to-raw";
export type SiriTransitionPhase = "prepare" | "active" | "reveal" | "settle" | "done";
export type SiriBlockType = "heading" | "paragraph" | "bulletListItem" | "numberedListItem" | "checkListItem" | "quote";
export type SiriTransitionBlock = {
    id: string;
    type: SiriBlockType;
    level?: 2 | 3;
    checked?: boolean;
    text: string;
    sourceSpan?: {
        start: number;
        end: number;
        rawText: string;
    };
};
/** Injectable frame clock. Browsers default to performance.now + requestAnimationFrame. */
export type SiriTransitionScheduler = {
    now: () => number;
    requestFrame: (callback: (time: number) => void) => unknown;
    cancelFrame: (handle: unknown) => void;
};
export type SiriTransitionOrigin = {
    x: number;
    y: number;
    width?: number;
    height?: number;
    coordinateSpace?: "viewport" | "stage";
};
export type SiriTransitionOptions = {
    /** Container hosting rawEl and formattedEl. */
    stageEl: HTMLElement;
    /** Source (unformatted) element. May be hidden, stacked, or side-by-side (split view). */
    rawEl: HTMLElement;
    /** Target (structured) element rendered in its final layout. */
    formattedEl: HTMLElement;
    /** Raw source text (fallback when rawEl is hidden or in mock DOMs). */
    rawTranscript: string;
    /** Structured target blocks in display order. */
    formattedBlocks: readonly SiriTransitionBlock[];
    detectedLanguages?: readonly ("en" | "zh")[];
    /** Default "raw-to-formatted". */
    direction?: SiriTransitionDirection;
    /** Total duration in ms; 0 settles synchronously. Default 980ms forward, 680ms reverse. */
    durationMs?: number;
    /** Forces the 160ms opacity crossfade. OS prefers-reduced-motion: reduce always applies. */
    reducedMotion?: boolean;
    /** Settle immediately on pointerdown on stageEl (and on Escape). Default true. */
    settleOnPointerDown?: boolean;
    scheduler?: SiriTransitionScheduler;
    onPhaseChange?: (phase: SiriTransitionPhase) => void;
    onComplete?: () => void;
    /** Accepted for compatibility. Never styled and never mounted on (zero container effects). */
    canvasEl?: HTMLElement;
    origin?: SiriTransitionOrigin;
    pressure?: number;
    /** Explicit theme override. Auto-detected when omitted. */
    theme?: "light" | "dark";
    /** Ignored: the perimeter aura was removed (zero container effects). */
    perimeterAura?: boolean;
    /** Ignored: pondering sweeps were replaced by the Siri Wave luminous sweep. */
    ponderCycles?: number;
};
export type SiriTransitionHandle = {
    /** Stops immediately, restores every snapshotted style/attribute, removes overlays. Idempotent. */
    cancel: () => void;
    /** Jumps to settled state, restores every snapshotted style/attribute, fires onComplete once. Idempotent. */
    settle: () => void;
    readonly finished: Promise<"completed" | "cancelled">;
};
export type SiriPhaseProgress = {
    /** Normalized overall progress in [0, 1]. */
    t: number;
    phase: SiriTransitionPhase;
    prepare: number;
    active: number;
    reveal: number;
    settle: number;
};
/** Legacy per-line schedule (kept for callers of `computeSiriLineSchedule`). */
export type SiriLineSchedule = {
    /** Delay between adjacent visual lines in ms (50ms nominal, gently scaled for long notes). */
    staggerMs: number;
    /** Gap between source dissolve onset and destination emerge onset (~110ms). */
    phaseLagMs: number;
    /** Per-line source dissolve duration (~80ms). */
    dissolveMs: number;
    /** Per-line destination sharpen duration (~250ms). */
    materializeMs: number;
};
export type SiriPonderingOptions = {
    /** Accepted for compatibility; never styled. Used as the mount only when the stage is missing. */
    canvasEl?: HTMLElement;
    theme?: "light" | "dark";
    reducedMotion?: boolean;
    scheduler?: SiriTransitionScheduler;
    /** Ignored: the perimeter aura was removed. */
    perimeterAura?: boolean;
};
export type SiriPonderingHandle = {
    /** Stops pondering synchronously, removes the word glaze, and restores all inline styles. */
    stop: () => void;
};
export declare const SIRI_DURATION_MS = 980;
export declare const SIRI_REVERSE_DURATION_MS = 680;
export declare const SIRI_REDUCED_MOTION_MS = 160;
export declare const SIRI_PONDER_CYCLE_MS = 1500;
export declare const SIRI_PHASE_WINDOWS: {
    readonly prepare: readonly [0, 0.22];
    readonly active: readonly [0.16, 0.78];
    readonly reveal: readonly [0.44, 0.78];
    readonly settle: readonly [0.72, 1];
};
/** Apple Intelligence 6-stop spectrum (now clipped to glyphs, never painted on a perimeter). */
export declare const SIRI_PERIMETER_SPECTRUM: readonly ["#8d9fff", "#aa6eee", "#bc82f3", "#f5b9ea", "#ff6778", "#ffba71"];
/** Normalized phase progress across the Siri Wave windows (prepare sweep, active, reveal, settle). */
export declare function computeSiriPhase(elapsedMs: number, durationMs?: number): SiriPhaseProgress;
/**
 * Legacy per-line timing helper: 50ms/line dissolve (~80ms fade), ~110ms lag and 40–50ms/line
 * materialization (~250ms sharpen), scaling gently so every line fits the window. Pure; the
 * Siri Wave engine schedules each line from its arrival on the wavefront instead.
 */
export declare function computeSiriLineSchedule(lineCount: number, windowMs: number, baseStaggerMs?: number): SiriLineSchedule;
/**
 * Resolves light vs dark theme: explicit override -> nearest ancestor class/attribute
 * (.dark, [data-theme], [data-color-scheme]) -> nearest opaque background luminance (Y <= 0.30) ->
 * prefers-color-scheme: dark media query.
 */
export declare function detectSiriTheme(el: HTMLElement | null | undefined, override?: "light" | "dark"): "light" | "dark";
/**
 * Glyph-only pondering while the model works: a slow glyph-clipped iridescent breath on the
 * words inside `stageEl` (1500ms cycle). No word moves; no aura, no sweep layer over whitespace,
 * no container change. Reduced motion mounts nothing. `stop()` is synchronous and idempotent.
 */
export declare function startSiriPondering(stageEl: HTMLElement, options?: SiriPonderingOptions): SiriPonderingHandle;
/**
 * Plays the Siri transformation through the content-only Siri Wave engine. Starting a new run on
 * the same stage cancels the in-flight run and any pondering glaze over it.
 */
export declare function runSiriTransform(options: SiriTransitionOptions): SiriTransitionHandle;
