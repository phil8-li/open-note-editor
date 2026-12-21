/**
 * Siri Wave: the default, calm and strictly content-only format transition for
 * @phil8-li/open-note-editor. Text never flies: every word, list marker and rich element stays
 * where it is laid out. The raw content dissolves IN PLACE and the formatted content materializes
 * IN PLACE under one refractive liquid-glass wavefront, wearing Apple Intelligence glyph-clipped
 * iridescence. Nothing paints on the container: no aura, no rim, no wash, no mist band, no
 * full-surface canvas, and background pixels stay untouched.
 *
 * Choreography over `t ∈ [0, 1]` (980ms forward, 680ms reverse):
 * - `0.00–0.22` Luminous sweep: a broad glyph-clipped iridescent band lights the source text
 *   top-to-bottom (content pixels only).
 * - `0.16–0.78` Refractive crest swap: one single-SDF wavefront `d = s(p) − sFront(t)` sweeps from
 *   the trigger origin (an arched front, rx:ry = 5:1). At `|d| < crest` the glyphs bend gently
 *   along the wave normal (≤ 3px), split into a 5-tap spectral fringe and soften (≤ 1.6px), while
 *   `mix(src, dst, smoothstep(−crest, crest, −d))` swaps raw → formatted in place. Formatted lines
 *   settle up by at most 4px; nothing moves sideways.
 * - `0.72–1.00` Iridescent ink settle: the remaining lilac/orchid glyph tint cools into
 *   `var(--foreground)`; the live formatted DOM returns underneath at 0.88 and the layer fades off.
 *
 * Renderers:
 * - Tier 1 (WebGL2): the transforming content only (words via their measured Range rects, list
 *   markers, and rich elements such as `<img>` drawn inside their own radius and object-fit) is
 *   rasterized onto TRANSPARENT offscreen canvases; a transparent WebGL2 canvas
 *   (`alpha`, `premultipliedAlpha`, `clearColor(0, 0, 0, 0)`) inside `stageEl` refracts them.
 *   Where both content alphas are zero the shader writes `vec4(0.0)`.
 * - Tier 2 (DOM, when WebGL2 is unavailable or software-only): the v1 Siri per-line choreography:
 *   source lines blur-dissolve top-to-bottom in place, formatted lines materialize in place with
 *   a 4px settle, a chromatic micro-fringe at the crest and glyph-clipped iridescence.
 * - Reduced motion: a 160ms opacity crossfade with zero overlay nodes.
 *
 * Every host write goes through a StyleLedger, so `cancel()` and `settle()` are synchronous,
 * idempotent and leave zero residual nodes or inline styles. Split view never hides or paints over
 * a visible raw pane.
 *
 * `startSiriWaveAnticipation` adds a glyph-only iridescent breath (no movement) while the Format
 * control is held, learns tap pressure with a log-space EWMA, and hands a `SiriWaveHandoff` to
 * `runSiriWaveTransform` for a slightly richer crest.
 *
 * Pure DOM/TS: imports only `./content-transform.ts`. Zero React, design-system or icon imports.
 * SSR safe: nothing reads `window` or `document` at import time.
 *
 * MIT licensed. Original implementation for @phil8-li/open-note-editor.
 */
import { imageIsSafe } from "./content-transform.ts";
export { imageIsSafe };
export type SiriWaveDirection = "raw-to-formatted" | "formatted-to-raw";
export type SiriWavePhase = "prepare" | "active" | "reveal" | "settle" | "done";
export type SiriWaveBlockType = "heading" | "paragraph" | "bulletListItem" | "numberedListItem" | "checkListItem" | "quote" | "image" | "table" | "codeBlock" | "file" | "other";
export type SiriWaveBlock = {
    id: string;
    type: SiriWaveBlockType | (string & {});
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
export type SiriWaveScheduler = {
    now: () => number;
    requestFrame: (callback: (time: number) => void) => unknown;
    cancelFrame: (handle: unknown) => void;
};
export type SiriWaveOrigin = {
    /** Viewport coordinates (default) or stage-relative coordinates. */
    x: number;
    y: number;
    width?: number;
    height?: number;
    coordinateSpace?: "viewport" | "stage";
};
/** Released by `startSiriWaveAnticipation().release()`; structurally compatible with `WavesHandoff`. */
export type SiriWaveHandoff = {
    pressure: number;
    holdDurationMs: number;
    origin: SiriWaveOrigin;
    /** Always null: Siri Wave never rasterizes the surface. Kept for `WavesHandoff` compatibility. */
    preCapturedRawCanvas?: HTMLCanvasElement | null;
    anticipationProgress: number;
};
/** Which tier painted a run: the WebGL2 content wave or the DOM per-line fallback. */
export type SiriWaveRenderer = "webgl2" | "dom";
export type SiriWaveTransitionOptions = {
    /** Container hosting rawEl and formattedEl. Every overlay node mounts inside it. */
    stageEl: HTMLElement;
    /** Source (unformatted) element. May be hidden, stacked behind formattedEl, or side by side. */
    rawEl: HTMLElement;
    /** Target (structured) element rendered in its final layout. */
    formattedEl: HTMLElement;
    /** Raw text (fallback when rawEl is hidden, empty or in mock DOMs). */
    rawTranscript: string;
    /** Structured blocks in display order (block metadata for mock DOMs). */
    formattedBlocks: readonly SiriWaveBlock[];
    detectedLanguages?: readonly ("en" | "zh")[];
    /** Default "raw-to-formatted". */
    direction?: SiriWaveDirection;
    /** Total duration in ms; 0 settles synchronously. Default 980ms forward, 680ms reverse. */
    durationMs?: number;
    /** Forces the 160ms opacity crossfade. OS `prefers-reduced-motion: reduce` always applies. */
    reducedMotion?: boolean;
    /** Settle on pointerdown inside stageEl and on Escape. Default true. */
    settleOnPointerDown?: boolean;
    scheduler?: SiriWaveScheduler;
    onPhaseChange?: (phase: SiriWavePhase) => void;
    onComplete?: () => void;
    /** Accepted for API compatibility. Siri Wave never reads, styles or mounts anything on it. */
    canvasEl?: HTMLElement;
    /** Wave origin: triggering control or selection center. Defaults to the content's top-center. */
    origin?: SiriWaveOrigin;
    /** Normalized tap pressure in [0, 1] (0.5 = usual click). Falls back to `handoff.pressure`. */
    pressure?: number;
    /** Explicit theme override. Auto-detected when omitted. */
    theme?: "light" | "dark";
    /** Anticipation handoff: pressure, origin and a slightly richer crest. */
    handoff?: SiriWaveHandoff | null;
    /** Extra class names on the content layer (legacy `.one-siri-layer` / `.one-waves-layer` hooks). */
    layerClass?: string;
    /** DOM-tier word budget (default 220; denser notes coalesce into short phrases). */
    maxWords?: number;
    /**
     * "auto" (default): WebGL2 when a hardware context is available, else the DOM tier.
     * "webgl2" forces the WebGL2 tier (software contexts allowed; falls back to DOM on failure).
     * "dom" forces the DOM tier.
     */
    renderer?: SiriWaveRenderer | "auto";
};
export type SiriWaveHandle = {
    /** Stops immediately, removes the layer, restores every inline style/attribute. Idempotent. */
    cancel: () => void;
    /** Jumps to the settled state, restores styles, fires "done" + onComplete once. Idempotent. */
    settle: () => void;
    readonly finished: Promise<"completed" | "cancelled">;
    readonly durationMs: number;
    /** The tier that paints this run ("crossfade" under reduced motion, "none" when nothing ran). */
    readonly renderer?: SiriWaveRenderer | "crossfade" | "none";
};
export type SiriWavePhaseProgress = {
    t: number;
    phase: SiriWavePhase;
    prepare: number;
    active: number;
    reveal: number;
    settle: number;
};
export type SiriWaveUnitTiming = {
    /** Normalized time when the crest reaches the unit's leading edge (`d = +crest`). */
    tLaunch: number;
    /** Normalized time when the crest is on the unit (`d = 0`, typography swap). */
    tCrest: number;
    /** Normalized time when the formatted unit has fully settled in place. */
    tSettle: number;
};
export type SiriWaveUnitFrame = {
    /** Signed distance to the wavefront in wave space (positive = ahead of the crest). */
    d: number;
    /** Symmetric crest envelope `exp(-(d / crest)²)`. */
    crest: number;
    /** Asymmetric refraction envelope (0.85× leading, 1.5× trailing width). */
    lens: number;
    /** The same lens envelope on `moveS` (equals `lens` when `moveS` is omitted). */
    moveLens: number;
    /** In-place swap mix `smoothstep(-crest, crest, -d)`: 0 = source only, 1 = formatted only. */
    morph: number;
    /** True once the crest has crossed the unit. */
    swapped: boolean;
    /** Glyph-clipped iridescence on the formatted unit (0…1), cooling to ink by the end. */
    wake: number;
    /** Chromatic micro-fringe envelope at the crest. */
    fringe: number;
    /** Crest softness in px (both sides). */
    blurPx: number;
    /** Vertical settle of the formatted unit in px (positive = below its rest; never sideways). */
    pushPx: number;
    /** Refractive magnification at the crest (WebGL2 tier); the DOM tier never scales text. */
    magnify: number;
    /** Opacity of the formatted unit. */
    emerge: number;
    /** Opacity of the source unit. */
    dissolve: number;
    /** Luminous-sweep iridescence on the source unit (0…1) before the crest dissolves it. */
    glow: number;
};
export type SiriWaveFrameOptions = {
    /** Front speed factor from pressure (default 1). */
    speed?: number;
    /** Crest gain from pressure and handoff (default 1). */
    gain?: number;
    /** Optional second coordinate for `moveLens` (defaults to `waveS`). */
    moveS?: number;
    /** Crest half-width in wave space (the runtime derives it from ~30px of content). */
    crestWidth?: number;
};
export type SiriWavePointerSample = {
    pressure?: number;
    width?: number;
    height?: number;
    pointerType?: string;
    clientX?: number;
    clientY?: number;
};
export type SiriWavePressCalibration = {
    radiusMean: number;
    radiusSpread: number;
    radiusCount: number;
    lengthMean: number;
    lengthSpread: number;
    lengthCount: number;
};
export type SiriWavePressSignal = {
    lengthSec: number;
    radiusPt?: number;
    force?: number;
};
export type SiriWaveAnticipationOptions = {
    /** Accepted for API compatibility; never styled and never mounted on. */
    canvasEl?: HTMLElement;
    /** Hosts the word glaze layer (for example `.one-body`). Without it only pressure is tracked. */
    stageEl?: HTMLElement;
    /** Root whose words breathe. Defaults to stageEl. */
    targetEl?: HTMLElement;
    /** Limit the breath to these block ids (floating block pill). */
    blockIds?: readonly string[];
    /** Pointer or control origin; the breath ripples outward from it. */
    origin?: SiriWaveOrigin;
    pointerEvent?: SiriWavePointerSample;
    theme?: "light" | "dark";
    reducedMotion?: boolean;
    scheduler?: SiriWaveScheduler;
    /** Mutable calibration updated in place on a clean release (shared module calibration by default). */
    calibration?: SiriWavePressCalibration;
    /** "press" (default): quick breath. "ponder": slow breath that runs until stopped. */
    mode?: "press" | "ponder";
    /** Accepted for `WavesAnticipationOptions` compatibility; ignored. */
    waveType?: string;
    /** Accepted for `WavesAnticipationOptions` compatibility; ignored. */
    palette?: string;
};
export type SiriWaveAnticipationHandle = {
    update: (pointerEvent: SiriWavePointerSample) => void;
    /** Ends the breath, learns the tap, returns the handoff. Idempotent (returns the same object). */
    release: () => SiriWaveHandoff;
    /** Ends the breath without learning. Idempotent. */
    cancel: () => void;
    readonly pressure: number;
    readonly anticipationProgress: number;
};
export declare const SIRI_WAVE_DURATION_MS = 980;
export declare const SIRI_WAVE_REVERSE_DURATION_MS = 680;
export declare const SIRI_WAVE_REDUCED_MOTION_MS = 160;
/** Breath cycle of the anticipation / pondering glaze. */
export declare const SIRI_WAVE_BREATH_CYCLE_MS = 1500;
export declare const SIRI_WAVE_LAYER_CLASS = "one-sw-layer";
/**
 * Normalized choreography windows (they overlap on purpose). Phases are emitted in order:
 * prepare at 0, active at 0.16, reveal at 0.44, settle at 0.72, done at 1.
 */
export declare const SIRI_WAVE_PHASE_WINDOWS: {
    readonly prepare: readonly [0, 0.22];
    readonly active: readonly [0.16, 0.78];
    readonly reveal: readonly [0.44, 0.78];
    readonly settle: readonly [0.72, 1];
};
/** Apple Intelligence 6-stop spectrum (dark surfaces: vivid orchid pastels). */
export declare const SIRI_WAVE_SPECTRUM_DARK: readonly ["#8D9FFF", "#AA6EEE", "#BC82F3", "#F5B9EA", "#FF6778", "#FFBA71"];
/** Paper-safe OKLCH stops for light surfaces (every stop >= 4.3:1 on #fdfcfc). */
export declare const SIRI_WAVE_SPECTRUM_LIGHT_OKLCH: readonly ["oklch(0.52 0.16 277)", "oklch(0.51 0.18 300)", "oklch(0.53 0.17 322)", "oklch(0.55 0.16 352)", "oklch(0.56 0.17 22)", "oklch(0.58 0.13 58)"];
/** sRGB fallbacks of `SIRI_WAVE_SPECTRUM_LIGHT_OKLCH`. */
export declare const SIRI_WAVE_SPECTRUM_LIGHT: readonly ["#555AC2", "#7844BB", "#9742A5", "#B3417B", "#C43E45", "#B26417"];
/** Dual chromatic micro-fringe (DOM tier): offset in px and peak alphas per theme. */
export declare const SIRI_WAVE_FRINGE: {
    readonly cyan: "#46A0FF";
    readonly magenta: "#E85A96";
    readonly offsetPx: 1;
    readonly dark: readonly [0.4, 0.36];
    readonly light: readonly [0.26, 0.22];
};
/** Wave-space and normalized-time parameters of the single SDF wavefront. */
export declare const SIRI_WAVE_PARAMS: {
    /** Front position at `t <= frontDelay` (wave space; content spans 0…1). */
    readonly frontStart: -0.14;
    /** Distance the front travels; it parks at `frontStart + frontRange` = 1.14. */
    readonly frontRange: 1.28;
    /** Share of the run the front needs for its sweep at speed 1 (0.16 → 0.78). */
    readonly frontSpan: 0.62;
    /** Normalized time the front starts moving (after the luminous sweep has begun). */
    readonly frontDelay: 0.16;
    /** Blend between a linear and a sine in-out sweep (calm ends, steady middle). */
    readonly frontEase: 0.55;
    /** Default crest half-width in wave space (pure helpers). */
    readonly crestWidth: 0.1;
    /** Runtime crest half-width in px of content, converted to wave space and clamped. */
    readonly crestPx: 36;
    readonly crestMin: 0.06;
    /** Never wider than the front's parking margin (0.14), so frame 0 is the pure source. */
    readonly crestMax: 0.14;
    /** The DOM tier crosses each line over a 1.5× wider crest (a softer per-line crossfade). */
    readonly domCrestScale: 1.5;
    /** Refraction envelope widths relative to the crest. */
    readonly leadFactor: 0.85;
    readonly trailFactor: 1.5;
    /** Crest widths ahead of `d = 0` at which a unit starts to change (`tLaunch`). */
    readonly launchLead: 1;
    /**
     * Mist lag (v1 Siri): the source has faded by `+glideMin` crest widths behind `d = 0` and the
     * formatted unit starts at `-glideMin`, so the crest passes through a thin luminous mist instead
     * of a double exposure of the old and new lines.
     */
    readonly glideMin: 0.25;
    /** Crest widths behind `d = 0` at which the formatted unit has settled. */
    readonly glideMax: 2.4;
    /** Vertical settle of formatted units (px). Never sideways. */
    readonly pushPx: 4;
    /** Lens magnification reported by the frame (WebGL2 refraction proxy). */
    readonly lensScale: 0.02;
    /** Crest softness (px). */
    readonly blurPx: 1.6;
    /** Extra DOM-tier dissolve / materialize softness (px) at zero opacity. */
    readonly dissolveBlurPx: 2.4;
    /** Refraction displacement at the crest (px) and its 5-tap spectral split share. */
    readonly refractPx: 3;
    readonly aberration: 0.42;
    /** Arched front aspect (rx : ry). */
    readonly aspect: 5;
    /** Resting share of the formatted wake tint once its crest glow has decayed. */
    readonly wakeLead: 0.45;
    /** Wave-space decay length of the crest glow on formatted units. */
    readonly wakeLength: 0.3;
    /** Global ink settle window. */
    readonly coolStart: 0.74;
    readonly coolEnd: 0.95;
    /** WebGL2 entry handoff: layer fades in over live sourceEl before refraction opens (gateOpen 0.10). */
    readonly entryEnd: 0.06;
    /** The live formatted content returns at this time; the layer fades off over it. */
    readonly handoffStart: 0.88;
    /** Completion gate: whatever the crest width or speed, every unit has swapped and settled by 0.88. */
    readonly doneStart: 0.76;
    /** Crest gate (normalized time): opens before the front reaches content, closes after. */
    readonly gateOpen: 0.1;
    readonly gateFull: 0.18;
    readonly gateFade: 0.8;
    readonly gateClosed: 0.9;
    /** Luminous sweep over the source: band travel, width, resting tint and band peak. */
    readonly glowFrom: -0.25;
    readonly glowTo: 1.25;
    readonly glowSpan: 0.22;
    readonly glowWidth: 0.22;
    readonly glowRest: 0.5;
    readonly glowPeak: 0.35;
    /** Peak tint (mix toward the spectrum) per theme: source sweep and formatted wake. */
    readonly tintSrcLight: 0.5;
    readonly tintSrcDark: 0.55;
    readonly tintDstLight: 0.85;
    readonly tintDstDark: 0.8;
    /** Legacy (unused): rich elements never pop or scale. */
    readonly richPop: 0;
    /** Element-clipped iridescent sheen on rich media at the crest. */
    readonly sheenDark: 0.38;
    readonly sheenLight: 0.24;
    /** Pressure range of the front speed factor (subtle). */
    readonly speedMin: 0.94;
    readonly speedMax: 1.06;
};
/** Container-level effects this engine must never create (for tests and audits). */
export declare const SIRI_WAVE_BANNED_SELECTORS: readonly [".one-siri-aura", ".one-siri-aura-edge", ".one-siri-aura-halo", ".one-siri-mist-band", ".one-waves-fallback-rim", ".one-waves-fallback-band", ".one-waves-canvas"];
/** Front speed factor from normalized pressure: 0.94× (feather) … 1.06× (firm). */
export declare function siriWaveFrontSpeed(pressure?: number): number;
/** Crest gain from pressure and anticipation progress (0.85 … 1.15, +12% for a full handoff). */
export declare function siriWaveCrestGain(pressure?: number, anticipationProgress?: number): number;
/**
 * Wavefront position in wave space: parked at -0.14 until `t = 0.16`, then a calm sweep to 1.14
 * by `t = 0.16 + 0.62 / speed`.
 */
export declare function computeSiriWaveFront(t: number, speed?: number): number;
/** Inverse of `computeSiriWaveFront`: the earliest normalized time the front reaches `s`. */
export declare function siriWaveTimeAtFront(s: number, speed?: number): number;
/** Per-unit timing: crest arrival, swap, and in-place settle (landed by 0.9 at the latest). */
export declare function computeSiriWaveUnitTiming(waveS: number, speed?: number, crestWidth?: number): SiriWaveUnitTiming;
/**
 * Evaluates every per-unit envelope at normalized time `t` for a unit at wave coordinate `waveS`.
 * Pure and deterministic. The DOM tier paints these values per line; the WebGL2 shader evaluates
 * the same formulas per pixel.
 */
export declare function computeSiriWaveUnitFrame(waveS: number, t: number, options?: SiriWaveFrameOptions, timing?: SiriWaveUnitTiming): SiriWaveUnitFrame;
/** Phase progress for the Siri Wave windows (prepare, active, reveal, settle). */
export declare function computeSiriWavePhase(elapsedMs: number, durationMs?: number): SiriWavePhaseProgress;
export declare function createSiriWavePressCalibration(): SiriWavePressCalibration;
/** Learns from clean taps only (0.02s < length < 0.80s); bounces, drags and holds are ignored. */
export declare function updateSiriWavePressCalibration(cal: SiriWavePressCalibration, lengthSec: number, radiusPt?: number): SiriWavePressCalibration;
/** Fuses hold length, contact radius and hardware force into [0, 1] (0.5 = the user's usual tap). */
export declare function combineSiriWavePressSignal(signal: SiriWavePressSignal, cal: SiriWavePressCalibration): number;
/**
 * Light or dark: explicit override → nearest ancestor `.dark` / `[data-theme]` /
 * `[data-color-scheme]` → nearest opaque background luminance (Y <= 0.30 is dark) →
 * `prefers-color-scheme: dark`.
 */
export declare function detectSiriWaveTheme(el: Element | null | undefined, override?: "light" | "dark"): "light" | "dark";
/** Release all idle contexts immediately. A running transition owns its context exclusively. */
export declare function disposeSiriWaveGlPool(): void;
/**
 * Plays the content-only Siri Wave transform: the source content dissolves and the formatted
 * content materializes in place under one origin-anchored refractive wavefront. Never touches
 * `canvasEl`; every node mounts inside `stageEl` and is removed on completion.
 */
export declare function runSiriWaveTransform(options: SiriWaveTransitionOptions): SiriWaveHandle;
/**
 * Starts the glyph-only anticipation: while the Format control is held, the target words take a
 * soft glyph-clipped iridescent breath that ripples out from the origin. No word moves, and
 * nothing on the container, the toolbar or the editor chrome changes. `release()` learns the tap
 * and returns a `SiriWaveHandoff` for `runSiriWaveTransform`.
 */
export declare function startSiriWaveAnticipation(options: SiriWaveAnticipationOptions): SiriWaveAnticipationHandle;
