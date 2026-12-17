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
import { computeWaveMetric, createStyleLedger, extractContentUnits, normalizeWaveMetrics, prefersReducedMotion, rectCenter, resolveWaveOrigin, runReducedMotionCrossfade, unionRects, RICH_CONTENT_SELECTOR, } from "./content-transform.js";
// ---------------------------------------------------------------------------------------------
// Public constants
// ---------------------------------------------------------------------------------------------
export const SIRI_WAVE_DURATION_MS = 980;
export const SIRI_WAVE_REVERSE_DURATION_MS = 680;
export const SIRI_WAVE_REDUCED_MOTION_MS = 160;
/** Breath cycle of the anticipation / pondering glaze. */
export const SIRI_WAVE_BREATH_CYCLE_MS = 1500;
export const SIRI_WAVE_LAYER_CLASS = "one-sw-layer";
/**
 * Normalized choreography windows (they overlap on purpose). Phases are emitted in order:
 * prepare at 0, active at 0.16, reveal at 0.44, settle at 0.72, done at 1.
 */
export const SIRI_WAVE_PHASE_WINDOWS = {
    prepare: [0, 0.22],
    active: [0.16, 0.78],
    reveal: [0.44, 0.78],
    settle: [0.72, 1],
};
/** Apple Intelligence 6-stop spectrum (dark surfaces: vivid orchid pastels). */
export const SIRI_WAVE_SPECTRUM_DARK = ["#8D9FFF", "#AA6EEE", "#BC82F3", "#F5B9EA", "#FF6778", "#FFBA71"];
/** Paper-safe OKLCH stops for light surfaces (every stop >= 4.3:1 on #fdfcfc). */
export const SIRI_WAVE_SPECTRUM_LIGHT_OKLCH = [
    "oklch(0.52 0.16 277)",
    "oklch(0.51 0.18 300)",
    "oklch(0.53 0.17 322)",
    "oklch(0.55 0.16 352)",
    "oklch(0.56 0.17 22)",
    "oklch(0.58 0.13 58)",
];
/** sRGB fallbacks of `SIRI_WAVE_SPECTRUM_LIGHT_OKLCH`. */
export const SIRI_WAVE_SPECTRUM_LIGHT = ["#555AC2", "#7844BB", "#9742A5", "#B3417B", "#C43E45", "#B26417"];
/** Dual chromatic micro-fringe (DOM tier): offset in px and peak alphas per theme. */
export const SIRI_WAVE_FRINGE = {
    cyan: "#46A0FF",
    magenta: "#E85A96",
    offsetPx: 1,
    dark: [0.4, 0.36],
    light: [0.26, 0.22],
};
/** Wave-space and normalized-time parameters of the single SDF wavefront. */
export const SIRI_WAVE_PARAMS = {
    /** Front position at `t <= frontDelay` (wave space; content spans 0…1). */
    frontStart: -0.14,
    /** Distance the front travels; it parks at `frontStart + frontRange` = 1.14. */
    frontRange: 1.28,
    /** Share of the run the front needs for its sweep at speed 1 (0.16 → 0.78). */
    frontSpan: 0.62,
    /** Normalized time the front starts moving (after the luminous sweep has begun). */
    frontDelay: 0.16,
    /** Blend between a linear and a sine in-out sweep (calm ends, steady middle). */
    frontEase: 0.55,
    /** Default crest half-width in wave space (pure helpers). */
    crestWidth: 0.1,
    /** Runtime crest half-width in px of content, converted to wave space and clamped. */
    crestPx: 36,
    crestMin: 0.06,
    /** Never wider than the front's parking margin (0.14), so frame 0 is the pure source. */
    crestMax: 0.14,
    /** The DOM tier crosses each line over a 1.5× wider crest (a softer per-line crossfade). */
    domCrestScale: 1.5,
    /** Refraction envelope widths relative to the crest. */
    leadFactor: 0.85,
    trailFactor: 1.5,
    /** Crest widths ahead of `d = 0` at which a unit starts to change (`tLaunch`). */
    launchLead: 1,
    /**
     * Mist lag (v1 Siri): the source has faded by `+glideMin` crest widths behind `d = 0` and the
     * formatted unit starts at `-glideMin`, so the crest passes through a thin luminous mist instead
     * of a double exposure of the old and new lines.
     */
    glideMin: 0.25,
    /** Crest widths behind `d = 0` at which the formatted unit has settled. */
    glideMax: 2.4,
    /** Vertical settle of formatted units (px). Never sideways. */
    pushPx: 4,
    /** Lens magnification reported by the frame (WebGL2 refraction proxy). */
    lensScale: 0.02,
    /** Crest softness (px). */
    blurPx: 1.6,
    /** Extra DOM-tier dissolve / materialize softness (px) at zero opacity. */
    dissolveBlurPx: 2.4,
    /** Refraction displacement at the crest (px) and its 5-tap spectral split share. */
    refractPx: 3,
    aberration: 0.42,
    /** Arched front aspect (rx : ry). */
    aspect: 5,
    /** Resting share of the formatted wake tint once its crest glow has decayed. */
    wakeLead: 0.45,
    /** Wave-space decay length of the crest glow on formatted units. */
    wakeLength: 0.3,
    /** Global ink settle window. */
    coolStart: 0.74,
    coolEnd: 0.95,
    /** WebGL2 entry handoff: layer fades in over live sourceEl before refraction opens (gateOpen 0.10). */
    entryEnd: 0.06,
    /** The live formatted content returns at this time; the layer fades off over it. */
    handoffStart: 0.88,
    /** Completion gate: whatever the crest width or speed, every unit has swapped and settled by 0.88. */
    doneStart: 0.76,
    /** Crest gate (normalized time): opens before the front reaches content, closes after. */
    gateOpen: 0.1,
    gateFull: 0.18,
    gateFade: 0.8,
    gateClosed: 0.9,
    /** Luminous sweep over the source: band travel, width, resting tint and band peak. */
    glowFrom: -0.25,
    glowTo: 1.25,
    glowSpan: 0.22,
    glowWidth: 0.22,
    glowRest: 0.5,
    glowPeak: 0.35,
    /** Peak tint (mix toward the spectrum) per theme: source sweep and formatted wake. */
    tintSrcLight: 0.5,
    tintSrcDark: 0.55,
    tintDstLight: 0.85,
    tintDstDark: 0.8,
    /** Legacy (unused): rich elements never pop or scale. */
    richPop: 0,
    /** Element-clipped iridescent sheen on rich media at the crest. */
    sheenDark: 0.38,
    sheenLight: 0.24,
    /** Pressure range of the front speed factor (subtle). */
    speedMin: 0.94,
    speedMax: 1.06,
};
/** Container-level effects this engine must never create (for tests and audits). */
export const SIRI_WAVE_BANNED_SELECTORS = [
    ".one-siri-aura",
    ".one-siri-aura-edge",
    ".one-siri-aura-halo",
    ".one-siri-mist-band",
    ".one-waves-fallback-rim",
    ".one-waves-fallback-band",
    ".one-waves-canvas",
];
const PHASE_ORDER = ["prepare", "active", "reveal", "settle", "done"];
const IRIDESCENT_FIELD_PX = 420;
const VIEW_MARGIN_PX = 160;
const MAX_CANVAS_PX = 4096;
const MAX_RICH_UNIFORMS = 8;
const FRINGE_CYAN = [70, 160, 255];
const FRINGE_MAGENTA = [232, 90, 150];
const DARK_INK_FALLBACK = [230, 230, 230];
const LIGHT_INK_FALLBACK = [29, 29, 31];
const TYPICAL_RADIUS_PT = 26;
const TYPICAL_LENGTH_SEC = 0.11;
const SHORTEST_PRESS_SEC = 0.016;
const CLEAN_TAP_MIN_SEC = 0.02;
const CLEAN_TAP_MAX_SEC = 0.8;
function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}
function clamp01(v) {
    if (!Number.isFinite(v) || v <= 0)
        return 0;
    return v >= 1 ? 1 : v;
}
function lerp(a, b, t) {
    return a + (b - a) * t;
}
function smoothstep(edge0, edge1, x) {
    const denom = edge1 - edge0;
    if (Math.abs(denom) < 1e-9)
        return x < edge0 ? 0 : 1;
    const t = clamp01((x - edge0) / denom);
    return t * t * (3 - 2 * t);
}
function easeInOutSine(x) {
    return 0.5 - 0.5 * Math.cos(Math.PI * clamp01(x));
}
function finiteOr(value, fallback) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function fmt(value, digits = 3) {
    const p = Math.pow(10, digits);
    const rounded = Math.round(value * p) / p;
    return Object.is(rounded, -0) || rounded === 0 ? "0" : String(rounded);
}
/** Calm sweep: a linear core with sine-eased ends (no rush at the start, no drag at the end). */
function frontEase(u) {
    const x = clamp01(u);
    return (1 - SIRI_WAVE_PARAMS.frontEase) * x + SIRI_WAVE_PARAMS.frontEase * easeInOutSine(x);
}
/** Front speed factor from normalized pressure: 0.94× (feather) … 1.06× (firm). */
export function siriWaveFrontSpeed(pressure) {
    const p = clamp01(finiteOr(pressure, 0.5));
    return SIRI_WAVE_PARAMS.speedMin + (SIRI_WAVE_PARAMS.speedMax - SIRI_WAVE_PARAMS.speedMin) * p;
}
/** Crest gain from pressure and anticipation progress (0.85 … 1.15, +12% for a full handoff). */
export function siriWaveCrestGain(pressure, anticipationProgress = 0) {
    const p = clamp01(finiteOr(pressure, 0.5));
    return (0.85 + 0.3 * p) * (1 + 0.12 * clamp01(anticipationProgress));
}
/**
 * Wavefront position in wave space: parked at -0.14 until `t = 0.16`, then a calm sweep to 1.14
 * by `t = 0.16 + 0.62 / speed`.
 */
export function computeSiriWaveFront(t, speed = 1) {
    const P = SIRI_WAVE_PARAMS;
    const k = Math.max(0.1, finiteOr(speed, 1));
    return P.frontStart + P.frontRange * frontEase(((clamp01(t) - P.frontDelay) * k) / P.frontSpan);
}
/** Inverse of `computeSiriWaveFront`: the earliest normalized time the front reaches `s`. */
export function siriWaveTimeAtFront(s, speed = 1) {
    const P = SIRI_WAVE_PARAMS;
    const k = Math.max(0.1, finiteOr(speed, 1));
    const p = (finiteOr(s, 0) - P.frontStart) / P.frontRange;
    if (p <= 0)
        return P.frontDelay;
    if (p >= 1)
        return P.frontDelay + P.frontSpan / k;
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 64; i++) {
        const mid = (lo + hi) / 2;
        if (frontEase(mid) < p)
            lo = mid;
        else
            hi = mid;
    }
    return P.frontDelay + (((lo + hi) / 2) * P.frontSpan) / k;
}
function crestOf(width) {
    return clamp(finiteOr(width, SIRI_WAVE_PARAMS.crestWidth), 0.02, 0.3);
}
/** Per-unit timing: crest arrival, swap, and in-place settle (landed by 0.9 at the latest). */
export function computeSiriWaveUnitTiming(waveS, speed = 1, crestWidth) {
    const P = SIRI_WAVE_PARAMS;
    const cw = crestOf(crestWidth);
    const s = clamp01(finiteOr(waveS, 0));
    const tLaunch = siriWaveTimeAtFront(s - cw * P.launchLead, speed);
    const tCrest = siriWaveTimeAtFront(s, speed);
    let tSettle = Math.min(siriWaveTimeAtFront(s + cw * P.glideMax, speed), P.gateClosed);
    if (tSettle <= tCrest)
        tSettle = Math.min(1, tCrest + 0.01);
    return { tLaunch, tCrest, tSettle };
}
/** Crest gate: opens just before the front reaches content and closes after it has passed. */
function crestGate(t) {
    const P = SIRI_WAVE_PARAMS;
    return smoothstep(P.gateOpen, P.gateFull, t) * (1 - smoothstep(P.gateFade, P.gateClosed, t));
}
/** Luminous-sweep band position (wave space) at normalized time `t`. */
function glowBandAt(t) {
    const P = SIRI_WAVE_PARAMS;
    return P.glowFrom + (P.glowTo - P.glowFrom) * easeInOutSine(clamp01(t) / P.glowSpan);
}
/** Opens the luminous sweep over the first ~30ms so frame 0 is pixel-identical to the source. */
function glowGate(t) {
    return smoothstep(0, 0.03, t);
}
/** Completion gate (0 → 1): lands every swap and settle by the handoff. */
function doneAt(t) {
    return smoothstep(SIRI_WAVE_PARAMS.doneStart, SIRI_WAVE_PARAMS.handoffStart, t);
}
/** Global ink settle factor (1 → 0 over the cool window). */
function coolAt(t) {
    return 1 - smoothstep(SIRI_WAVE_PARAMS.coolStart, SIRI_WAVE_PARAMS.coolEnd, t);
}
/**
 * Evaluates every per-unit envelope at normalized time `t` for a unit at wave coordinate `waveS`.
 * Pure and deterministic. The DOM tier paints these values per line; the WebGL2 shader evaluates
 * the same formulas per pixel.
 */
export function computeSiriWaveUnitFrame(waveS, t, options = {}, timing) {
    const P = SIRI_WAVE_PARAMS;
    const speed = Math.max(0.1, finiteOr(options.speed, 1));
    const gain = Math.max(0, finiteOr(options.gain, 1));
    const cw = crestOf(options.crestWidth);
    const s = clamp01(finiteOr(waveS, 0));
    const ms = clamp01(finiteOr(options.moveS, s));
    const tt = clamp01(t);
    const front = computeSiriWaveFront(tt, speed);
    const d = s - front;
    const x = -d;
    const gate = crestGate(tt);
    const lensWidth = d >= 0 ? cw * P.leadFactor : cw * P.trailFactor;
    const lens = Math.exp(-((d / lensWidth) ** 2)) * gate;
    const dm = ms - front;
    const moveWidth = dm >= 0 ? cw * P.leadFactor : cw * P.trailFactor;
    const moveLens = Math.exp(-((dm / moveWidth) ** 2)) * gate;
    const crest = Math.exp(-((d / cw) ** 2)) * gate;
    const done = doneAt(tt);
    const morph = Math.max(smoothstep(-cw, cw, x), done);
    const swapped = timing ? tt >= timing.tCrest : x >= -1e-9;
    const dissolve = Math.min(1 - smoothstep(-cw, cw * P.glideMin, x), 1 - done);
    const emerge = Math.max(smoothstep(-cw * P.glideMin, cw, x), done);
    const rise = Math.max(smoothstep(-cw * P.glideMin, cw * P.glideMax, x), done);
    let pushPx = P.pushPx * (1 - rise);
    if (pushPx < 0.01)
        pushPx = 0;
    let blurPx = P.blurPx * Math.exp(-((d / (cw * 0.9)) ** 2)) * gate;
    if (blurPx < 0.02)
        blurPx = 0;
    let fringe = Math.exp(-((d / (cw * 0.7)) ** 2)) * gate * Math.min(gain, 1.2);
    if (fringe < 0.03)
        fringe = 0;
    const magnify = 1 + P.lensScale * lens * Math.min(gain, 1.25);
    let wake = emerge * (P.wakeLead + (1 - P.wakeLead) * Math.exp(-Math.max(0, x) / P.wakeLength)) * coolAt(tt);
    if (wake < 0.004)
        wake = 0;
    const band = glowBandAt(tt);
    const glowRise = smoothstep(-0.1, 0.25, band - s);
    const glowPeak = Math.exp(-(((s - band) / P.glowWidth) ** 2)) * P.glowPeak;
    let glow = Math.min(1, P.glowRest * glowRise + glowPeak) * glowGate(tt) * coolAt(tt);
    if (glow < 0.004)
        glow = 0;
    return { d, crest, lens, moveLens, morph, swapped, wake, fringe, blurPx, pushPx, magnify, emerge, dissolve, glow };
}
/** Phase progress for the Siri Wave windows (prepare, active, reveal, settle). */
export function computeSiriWavePhase(elapsedMs, durationMs = SIRI_WAVE_DURATION_MS) {
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
        return { t: 1, phase: "done", prepare: 1, active: 1, reveal: 1, settle: 1 };
    }
    const t = clamp01(elapsedMs / durationMs);
    const W = SIRI_WAVE_PHASE_WINDOWS;
    const span = (a, b) => (b <= a ? (t >= b ? 1 : 0) : clamp01((t - a) / (b - a)));
    let phase;
    if (t >= 1)
        phase = "done";
    else if (t >= W.settle[0])
        phase = "settle";
    else if (t >= W.reveal[0])
        phase = "reveal";
    else if (t >= W.active[0])
        phase = "active";
    else
        phase = "prepare";
    return {
        t,
        phase,
        prepare: span(W.prepare[0], W.prepare[1]),
        active: span(W.active[0], W.active[1]),
        reveal: span(W.reveal[0], W.reveal[1]),
        settle: span(W.settle[0], W.settle[1]),
    };
}
// ---------------------------------------------------------------------------------------------
// Color helpers (OKLab mixing)
// ---------------------------------------------------------------------------------------------
function parseColor(raw) {
    const value = String(raw ?? "").trim().toLowerCase();
    if (!value || value === "transparent" || value === "none")
        return null;
    const hex = /^#([0-9a-f]{3,8})$/u.exec(value);
    if (hex) {
        const h = hex[1];
        if (h.length === 3 || h.length === 4) {
            const c = (i) => parseInt(h[i] + h[i], 16);
            return { rgb: [c(0), c(1), c(2)], a: h.length === 4 ? c(3) / 255 : 1 };
        }
        if (h.length === 6 || h.length === 8) {
            const c = (i) => parseInt(h.slice(i, i + 2), 16);
            return { rgb: [c(0), c(2), c(4)], a: h.length === 8 ? c(6) / 255 : 1 };
        }
        return null;
    }
    const m = /^rgba?\(([^)]+)\)$/u.exec(value);
    if (!m)
        return null;
    const parts = m[1].replace(/\//gu, " ").trim().split(/[\s,]+/u).filter(Boolean);
    if (parts.length < 3)
        return null;
    const chan = (s) => (s.endsWith("%") ? (parseFloat(s) / 100) * 255 : parseFloat(s));
    const r = chan(parts[0]);
    const g = chan(parts[1]);
    const b = chan(parts[2]);
    let a = 1;
    if (parts[3] !== undefined)
        a = parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    if (![r, g, b, a].every(Number.isFinite))
        return null;
    return { rgb: [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)], a: clamp01(a) };
}
function srgbToLinear(c) {
    const x = clamp01(c / 255);
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}
function linearToSrgb(c) {
    const x = clamp01(c);
    return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
}
function toOklab(rgb) {
    const r = srgbToLinear(rgb[0]);
    const g = srgbToLinear(rgb[1]);
    const b = srgbToLinear(rgb[2]);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
}
function fromOklab(lab) {
    const [L, a, b] = lab;
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.291485548 * b;
    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;
    return [
        linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    ];
}
function mixOklab(a, b, t) {
    const k = clamp01(t);
    const A = toOklab(a);
    const B = toOklab(b);
    return fromOklab([lerp(A[0], B[0], k), lerp(A[1], B[1], k), lerp(A[2], B[2], k)]);
}
function rgbCss(rgb) {
    return `rgb(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])})`;
}
const DARK_SPECTRUM_RGB = SIRI_WAVE_SPECTRUM_DARK.map(h => parseColor(h).rgb);
const LIGHT_SPECTRUM_RGB = SIRI_WAVE_SPECTRUM_LIGHT.map(h => parseColor(h).rgb);
function spectrumStops(theme) {
    return theme === "dark" ? DARK_SPECTRUM_RGB : LIGHT_SPECTRUM_RGB;
}
/** Cyclic sample of the 6-stop spectrum, interpolated in OKLab. */
function spectrumAt(theme, phase) {
    const stops = spectrumStops(theme);
    const x = ((phase % 1) + 1) % 1;
    const pos = x * stops.length;
    const i = Math.floor(pos) % stops.length;
    return mixOklab(stops[i], stops[(i + 1) % stops.length], pos - Math.floor(pos));
}
function spectrumGradient(theme) {
    const fallback = theme === "dark" ? SIRI_WAVE_SPECTRUM_DARK : SIRI_WAVE_SPECTRUM_LIGHT;
    const stops = fallback.map((hex, i) => `var(--one-sw-c${i + 1}, ${hex})`);
    return `linear-gradient(90deg, ${stops.join(", ")}, ${stops[0]})`;
}
function sheenGradient(theme) {
    const f = theme === "dark" ? SIRI_WAVE_SPECTRUM_DARK : SIRI_WAVE_SPECTRUM_LIGHT;
    const c = (i) => `var(--one-sw-c${i + 1}, ${f[i]})`;
    return `linear-gradient(180deg, transparent 0%, transparent 34%, ${c(0)} 41%, ${c(2)} 46%, ${c(3)} 50%, ${c(4)} 54%, ${c(5)} 59%, transparent 66%, transparent 100%)`;
}
// ---------------------------------------------------------------------------------------------
// Self-calibrating tap pressure (log-space EWMA + multi-modal fusion)
// ---------------------------------------------------------------------------------------------
export function createSiriWavePressCalibration() {
    return {
        radiusMean: Math.log(TYPICAL_RADIUS_PT),
        radiusSpread: 0.28,
        radiusCount: 0,
        lengthMean: Math.log(TYPICAL_LENGTH_SEC),
        lengthSpread: 0.55,
        lengthCount: 0,
    };
}
function updateLogEwma(mean, spread, count, sample, lo, hi) {
    const n = count + 1;
    const a = Math.max(1 / (n + 2), 0.08);
    const d = sample - mean;
    const variance = (1 - a) * (spread * spread + a * d * d);
    return [mean + a * d, clamp(Math.sqrt(Math.max(variance, 0)), lo, hi), n];
}
/** Learns from clean taps only (0.02s < length < 0.80s); bounces, drags and holds are ignored. */
export function updateSiriWavePressCalibration(cal, lengthSec, radiusPt) {
    if (!Number.isFinite(lengthSec) || lengthSec <= CLEAN_TAP_MIN_SEC || lengthSec >= CLEAN_TAP_MAX_SEC)
        return { ...cal };
    const [lengthMean, lengthSpread, lengthCount] = updateLogEwma(cal.lengthMean, cal.lengthSpread, cal.lengthCount, Math.log(Math.max(lengthSec, SHORTEST_PRESS_SEC)), 0.3, 0.8);
    let { radiusMean, radiusSpread, radiusCount } = cal;
    if (typeof radiusPt === "number" && Number.isFinite(radiusPt) && radiusPt > 1) {
        ;
        [radiusMean, radiusSpread, radiusCount] = updateLogEwma(radiusMean, radiusSpread, radiusCount, Math.log(radiusPt), 0.16, 0.45);
    }
    return { radiusMean, radiusSpread, radiusCount, lengthMean, lengthSpread, lengthCount };
}
function squashZ(z) {
    return 0.5 + 0.5 * Math.tanh(0.9 * z);
}
/** Fuses hold length, contact radius and hardware force into [0, 1] (0.5 = the user's usual tap). */
export function combineSiriWavePressSignal(signal, cal) {
    const length = Number.isFinite(signal.lengthSec) ? Math.max(signal.lengthSec, SHORTEST_PRESS_SEC) : TYPICAL_LENGTH_SEC;
    const longScore = squashZ((Math.log(length) - cal.lengthMean) / Math.max(cal.lengthSpread, 0.05));
    const hasRadius = typeof signal.radiusPt === "number" && Number.isFinite(signal.radiusPt) && signal.radiusPt > 1;
    const bigScore = hasRadius ? squashZ((Math.log(signal.radiusPt) - cal.radiusMean) / Math.max(cal.radiusSpread, 0.05)) : -1;
    const hasForce = typeof signal.force === "number" && Number.isFinite(signal.force) && signal.force >= 0;
    const firmScore = hasForce ? 1 - Math.exp(-4 * signal.force) : -1;
    if (firmScore >= 0 && bigScore >= 0)
        return clamp01(0.45 * firmScore + 0.35 * bigScore + 0.2 * longScore);
    if (firmScore >= 0)
        return clamp01(0.65 * firmScore + 0.35 * longScore);
    if (bigScore >= 0)
        return clamp01(0.6 * bigScore + 0.4 * longScore);
    return clamp01(longScore);
}
function pointerMetrics(ev) {
    if (!ev)
        return { radiusPt: 0, force: -1 };
    let radiusPt = 0;
    if (ev.pointerType === "touch") {
        const dim = Math.max(finiteOr(ev.width, 0), finiteOr(ev.height, 0));
        if (dim > 2)
            radiusPt = dim * 0.5;
    }
    let force = -1;
    if (typeof ev.pressure === "number" && Number.isFinite(ev.pressure) && ev.pressure > 0) {
        // Mice report a constant 0.5 while pressed; only pens or non-0.5 hardware values are real force.
        if (ev.pointerType === "pen" || Math.abs(ev.pressure - 0.5) > 0.01)
            force = clamp01(ev.pressure);
    }
    return { radiusPt, force };
}
let sharedCalibration = createSiriWavePressCalibration();
function viewOf(el) {
    const view = (el?.ownerDocument?.defaultView ?? null);
    if (view)
        return view;
    return typeof window !== "undefined" ? window : null;
}
function computedProp(view, el, prop) {
    if (!view || !el || typeof view.getComputedStyle !== "function")
        return "";
    try {
        const cs = view.getComputedStyle(el);
        const v = cs?.getPropertyValue?.(prop);
        if (typeof v === "string" && v.trim())
            return v.trim();
        const camel = prop.replace(/-([a-z])/gu, (_m, c) => c.toUpperCase());
        const direct = cs?.[camel];
        return typeof direct === "string" ? direct.trim() : "";
    }
    catch {
        return "";
    }
}
function parsePx(raw) {
    const n = parseFloat(raw);
    return Number.isFinite(n) ? n : 0;
}
function boxOf(el) {
    if (!el || typeof el.getBoundingClientRect !== "function")
        return null;
    try {
        const r = el.getBoundingClientRect();
        return { x: r.left ?? r.x ?? 0, y: r.top ?? r.y ?? 0, w: r.width ?? 0, h: r.height ?? 0 };
    }
    catch {
        return null;
    }
}
function isConnected(el) {
    if (!el)
        return false;
    const flag = el.isConnected;
    return flag !== false;
}
function containsNode(outer, inner) {
    for (let n = inner; n; n = n.parentNode)
        if (n === outer)
            return true;
    return false;
}
/** Nearest element at or above `el` that is not editable (overlay nodes must stay outside ProseMirror). */
function nonEditableMount(el) {
    let cur = el;
    for (let depth = 0; cur && depth < 64; depth++) {
        const editable = cur.isContentEditable === true || cur.getAttribute?.("contenteditable") === "true";
        if (!editable)
            return cur;
        cur = cur.parentElement;
    }
    return null;
}
function isVisible(view, el) {
    if (!el)
        return false;
    try {
        if (el.hasAttribute?.("hidden") || el.hidden === true)
            return false;
    }
    catch {
        return false;
    }
    if (computedProp(view, el, "display") === "none")
        return false;
    if (computedProp(view, el, "visibility") === "hidden")
        return false;
    const op = parseFloat(computedProp(view, el, "opacity"));
    if (Number.isFinite(op) && op < 0.05)
        return false;
    const box = boxOf(el);
    return Boolean(box && box.w > 0 && box.h > 0);
}
function isSplitView(rawBox, fmtBox) {
    if (!rawBox || !fmtBox || rawBox.w <= 0 || fmtBox.w <= 0)
        return false;
    const overlap = Math.min(rawBox.x + rawBox.w, fmtBox.x + fmtBox.w) - Math.max(rawBox.x, fmtBox.x);
    return overlap <= Math.min(rawBox.w, fmtBox.w) * 0.1;
}
function hasClassToken(el, token) {
    const cls = el.getAttribute?.("class") ?? "";
    return cls.split(/\s+/u).includes(token);
}
/**
 * Light or dark: explicit override → nearest ancestor `.dark` / `[data-theme]` /
 * `[data-color-scheme]` → nearest opaque background luminance (Y <= 0.30 is dark) →
 * `prefers-color-scheme: dark`.
 */
export function detectSiriWaveTheme(el, override) {
    if (override === "light" || override === "dark")
        return override;
    if (!el)
        return "light";
    for (let cur = el; cur; cur = cur.parentElement) {
        const dt = cur.getAttribute?.("data-theme")?.toLowerCase();
        if (dt === "dark" || dt === "light")
            return dt;
        const cs = cur.getAttribute?.("data-color-scheme")?.toLowerCase();
        if (cs === "dark" || cs === "light")
            return cs;
        if (hasClassToken(cur, "dark"))
            return "dark";
    }
    const view = viewOf(el);
    for (let cur = el; cur; cur = cur.parentElement) {
        const bg = parseColor(computedProp(view, cur, "background-color"));
        if (bg && bg.a >= 0.5) {
            const y = 0.2126 * srgbToLinear(bg.rgb[0]) + 0.7152 * srgbToLinear(bg.rgb[1]) + 0.0722 * srgbToLinear(bg.rgb[2]);
            return y <= 0.3 ? "dark" : "light";
        }
    }
    try {
        if (view && typeof view.matchMedia === "function" && view.matchMedia("(prefers-color-scheme: dark)")?.matches)
            return "dark";
    }
    catch {
        // Restricted environments.
    }
    return "light";
}
function defaultScheduler(view) {
    const g = (view ?? (typeof globalThis !== "undefined" ? globalThis : null));
    if (!g)
        return null;
    const now = () => {
        try {
            if (g.performance && typeof g.performance.now === "function")
                return g.performance.now();
        }
        catch {
            // fall through
        }
        return Date.now();
    };
    if (typeof g.requestAnimationFrame === "function") {
        return {
            now,
            requestFrame: cb => g.requestAnimationFrame(cb),
            cancelFrame: handle => g.cancelAnimationFrame?.(handle),
        };
    }
    const st = g.setTimeout ?? globalThis.setTimeout;
    const ct = g.clearTimeout ?? globalThis.clearTimeout;
    if (typeof st !== "function")
        return null;
    return {
        now,
        requestFrame: cb => st(() => cb(now()), 16),
        cancelFrame: handle => ct?.(handle),
    };
}
function safeCall(fn, ...args) {
    if (!fn)
        return;
    try {
        fn(...args);
    }
    catch {
        // A host callback must never strand the stage.
    }
}
function mediaMatches(view, query) {
    try {
        return Boolean(view?.matchMedia?.(query)?.matches);
    }
    catch {
        return false;
    }
}
/** Inline-style writer with a per-node memo so unchanged values cost nothing per frame. */
class Paint {
    el;
    memo = new Map();
    constructor(el) {
        this.el = el;
    }
    set(prop, value) {
        if (this.memo.get(prop) === value)
            return;
        this.memo.set(prop, value);
        try {
            if (value === "")
                this.el.style.removeProperty(prop);
            else
                this.el.style.setProperty(prop, value);
        }
        catch {
            // Read-only style shims.
        }
    }
    attr(name, value) {
        const key = `@${name}`;
        if (this.memo.get(key) === value)
            return;
        this.memo.set(key, value);
        try {
            this.el.setAttribute(name, value);
        }
        catch {
            // ignore
        }
    }
}
function makeNode(doc, tag, className) {
    const el = doc.createElement(tag);
    el.setAttribute("class", className);
    return el;
}
function setText(el, text) {
    try {
        el.textContent = text;
    }
    catch {
        // ignore
    }
}
function placeBox(paint, rect, offset) {
    paint.set("position", "absolute");
    paint.set("left", `${fmt(rect.x + offset.x, 2)}px`);
    paint.set("top", `${fmt(rect.y + offset.y, 2)}px`);
    paint.set("margin", "0");
}
function sameInk(a, b) {
    const pa = parseColor(a);
    if (!pa || !b)
        return false;
    return Math.max(Math.abs(pa.rgb[0] - b[0]), Math.abs(pa.rgb[1] - b[1]), Math.abs(pa.rgb[2] - b[2])) <= 8;
}
/** Base-ink text cools to `var(--foreground)`; tinted text (links, code) keeps its own ink. */
function settledInk(color, baseInk) {
    if (!color || !parseColor(color))
        return "var(--foreground)";
    return sameInk(color, baseInk) ? `var(--foreground, ${color})` : color;
}
function buildWaveField(origin, extent) {
    const P = SIRI_WAVE_PARAMS;
    const ox = finiteOr(origin.x, extent.x + extent.w / 2);
    const oy = finiteOr(origin.y, extent.y);
    const aspect = P.aspect;
    const metric = (x, y) => Math.hypot((x - ox) / aspect, y - oy);
    const cx = clamp(ox, extent.x, extent.x + extent.w);
    const cy = clamp(oy, extent.y, extent.y + extent.h);
    const eMin = metric(cx, cy);
    const corners = [
        metric(extent.x, extent.y),
        metric(extent.x + extent.w, extent.y),
        metric(extent.x, extent.y + extent.h),
        metric(extent.x + extent.w, extent.y + extent.h),
    ];
    const eRange = Math.max(1, Math.max(...corners) - eMin);
    const cw = clamp(P.crestPx / eRange, P.crestMin, P.crestMax);
    return { ox, oy, aspect, eMin, eRange, cw, colX: cx };
}
/**
 * Row coordinate for the DOM tier: where the front first touches the row band of `rect`, measured
 * on the column's origin-side x. It depends on the row's height only, so an outgoing line and the
 * incoming line laid out over it always cross over together (calm top-to-bottom, never both
 * fully visible at once).
 */
function rowWaveCoordOf(field, rect) {
    const py = clamp(field.oy, rect.y, rect.y + rect.h);
    const e = Math.hypot((field.colX - field.ox) / field.aspect, py - field.oy);
    return clamp01((e - field.eMin) / field.eRange);
}
/**
 * Clips the layer to the content column (the union of every resting unit, both sides) on the
 * inline axis, snapped inward on the start edge to the first whole pixel. Nothing moves sideways;
 * the clip only trims the crest's softness and fringe so nothing paints into the margin beside the
 * editor. Block-axis overflow stays visible.
 */
function columnClipPath(stageBox, extent, offset) {
    if (!(extent.w > 0))
        return null;
    const left = Math.ceil(stageBox.x + extent.x - 0.001) - stageBox.x + offset.x;
    const right = Math.ceil(stageBox.x + extent.x + extent.w - 0.001) - stageBox.x + offset.x;
    if (!(right > left))
        return null;
    const far = 100000;
    return `polygon(${fmt(left, 2)}px -${far}px, ${fmt(right, 2)}px -${far}px, ${fmt(right, 2)}px ${far}px, ${fmt(left, 2)}px ${far}px)`;
}
/** DOM-tier frame options: the same front with a 1.5× wider crest (calmer per-line crossfade). */
function frameOptions(ctx) {
    return { speed: ctx.speed, gain: ctx.gain, crestWidth: Math.min(SIRI_WAVE_PARAMS.crestMax, ctx.field.cw * SIRI_WAVE_PARAMS.domCrestScale) };
}
function tintFor(theme, side) {
    const P = SIRI_WAVE_PARAMS;
    if (side === "source")
        return theme === "dark" ? P.tintSrcDark : P.tintSrcLight;
    return theme === "dark" ? P.tintDstDark : P.tintDstLight;
}
function buildRichSprite(ctx, side, unit) {
    const rect = unit.rect;
    const el = makeNode(ctx.doc, "div", "one-sw-rich");
    const paint = new Paint(el);
    paint.attr("data-sw-kind", unit.kind);
    paint.attr("data-sw-side", side);
    placeBox(paint, rect, ctx.offset);
    paint.set("width", `${fmt(Math.max(1, rect.w), 2)}px`);
    paint.set("height", `${fmt(Math.max(1, rect.h), 2)}px`);
    paint.set("overflow", "hidden");
    paint.set("border-radius", unit.borderRadius || "0px");
    paint.set("isolation", "isolate");
    paint.set("pointer-events", "none");
    try {
        const clone = unit.clone.cloneNode(true);
        clone.style?.setProperty?.("position", "absolute");
        clone.style?.setProperty?.("left", "0");
        clone.style?.setProperty?.("top", "0");
        el.appendChild(clone);
    }
    catch {
        // A clone that cannot be mounted leaves an empty, clipped wrapper (still content-only).
    }
    // The sheen hugs the media itself (image, table, code), never the column whitespace or caption
    // around it, and wears the media's own corner radius.
    const media = unit.mediaRect ?? rect;
    const box = { x: media.x - rect.x, y: media.y - rect.y, w: media.w, h: media.h };
    const s = new Paint(makeNode(ctx.doc, "span", "one-sw-rich-sheen"));
    s.attr("aria-hidden", "true");
    s.set("position", "absolute");
    s.set("left", `${fmt(box.x, 2)}px`);
    s.set("top", `${fmt(box.y, 2)}px`);
    s.set("width", `${fmt(Math.max(1, box.w), 2)}px`);
    s.set("height", `${fmt(Math.max(1, box.h), 2)}px`);
    s.set("border-radius", unit.mediaRadius || unit.borderRadius || "0px");
    s.set("overflow", "hidden");
    s.set("pointer-events", "none");
    s.set("background-image", sheenGradient(ctx.theme));
    s.set("background-size", "100% 300%");
    s.set("background-repeat", "no-repeat");
    s.set("mix-blend-mode", ctx.theme === "dark" ? "screen" : "soft-light");
    s.set("opacity", "0");
    let sheen = null;
    try {
        el.appendChild(s.el);
        sheen = s;
    }
    catch {
        sheen = null;
    }
    paint.set("opacity", side === "target" ? "0" : "1");
    return { side, s: rowWaveCoordOf(ctx.field, unit.mediaRect ?? rect), paint, sheen };
}
function paintRichSprite(sprite, t, ctx, opts) {
    const P = SIRI_WAVE_PARAMS;
    const f = computeSiriWaveUnitFrame(sprite.s, t, opts);
    const target = sprite.side === "target";
    const op = target ? f.emerge : f.dissolve;
    const soft = f.blurPx + (op > 0.004 && op < 0.996 ? P.dissolveBlurPx * (1 - op) * 0.6 : 0);
    sprite.paint.set("opacity", fmt(op));
    sprite.paint.set("filter", soft > 0.02 && op > 0.004 ? `blur(${soft.toFixed(2)}px)` : "none");
    sprite.paint.set("transform", target && f.pushPx > 0.01 ? `translate3d(0, ${fmt(f.pushPx, 2)}px, 0)` : "none");
    if (sprite.sheen) {
        const max = ctx.theme === "dark" ? P.sheenDark : P.sheenLight;
        const sheen = max * f.crest * (target ? f.emerge : f.dissolve);
        sprite.sheen.set("opacity", sheen > 0.004 ? fmt(sheen) : "0");
        // The band rides down the media with the crest (top → bottom), clipped to its silhouette.
        sprite.sheen.set("background-position", `0 ${fmt(50 - 50 * clamp(f.d / (opts.crestWidth * 1.6), -1, 1), 1)}%`);
    }
}
function applyWordTypography(paint, unit, color) {
    const t = unit.typography;
    paint.set("font-family", t.fontFamily || "");
    paint.set("font-size", `${fmt(t.fontSize || 16, 2)}px`);
    paint.set("font-weight", t.fontWeight || "");
    paint.set("font-style", t.fontStyle && t.fontStyle !== "normal" ? t.fontStyle : "");
    paint.set("letter-spacing", t.letterSpacing && t.letterSpacing !== "normal" ? t.letterSpacing : "");
    paint.set("word-spacing", t.wordSpacing && t.wordSpacing !== "normal" && t.wordSpacing !== "0px" ? t.wordSpacing : "");
    paint.set("font-variant-ligatures", t.fontVariantLigatures && t.fontVariantLigatures !== "normal" ? t.fontVariantLigatures : "");
    paint.set("line-height", `${fmt(Math.max(1, unit.rect.h), 2)}px`);
    if (color)
        paint.set("color", color);
    if (/\s/u.test(unit.text.trim()) && (!t.wordSpacing || t.wordSpacing === "normal" || t.wordSpacing === "0px")) {
        // A coalesced phrase without explicit word-spacing spreads its spaces to its measured width.
        paint.set("white-space", "nowrap");
        paint.set("width", `${fmt(Math.max(1, unit.rect.w), 2)}px`);
        paint.set("text-align", "justify");
        paint.set("text-align-last", "justify");
    }
    else {
        paint.set("white-space", "pre");
    }
}
/** A marker's box: over the live `::before` label when there is one, else its unit rect. */
function planMarker(ctx, marker, root, firstWord) {
    const pseudo = pseudoMarkerOf(marker, root, ctx.view, ctx.stageBox, firstWord);
    const rect = pseudo
        ? { x: pseudo.left, y: firstWord?.rect.y ?? marker.rect.y, w: pseudo.width, h: firstWord?.rect.h ?? marker.rect.h }
        : marker.rect;
    return { marker, rect, pseudo, line: firstWord };
}
function buildMarkerPaint(ctx, plan, at) {
    const { marker, rect, pseudo } = plan;
    const paint = new Paint(makeNode(ctx.doc, "span", "one-sw-marker"));
    paint.attr("data-sw-kind", marker.kind);
    paint.set("position", "absolute");
    paint.set("left", `${fmt(rect.x - at.x, 2)}px`);
    paint.set("top", `${fmt(rect.y - at.y, 2)}px`);
    paint.set("margin", "0");
    paint.set("width", `${fmt(Math.max(1, rect.w), 2)}px`);
    paint.set("height", `${fmt(Math.max(1, rect.h), 2)}px`);
    paint.set("box-sizing", "border-box");
    if (pseudo) {
        // The live BlockNote label (number or "•" glyph), set in its own font over its own gutter.
        paint.attr("data-sw-glyph", "true");
        paint.set("background-color", "transparent");
        paint.set("border-radius", "0");
        paint.set("white-space", "pre");
        paint.set("text-align", pseudo.align);
        paint.set("font-family", pseudo.fontFamily);
        paint.set("font-size", `${fmt(pseudo.fontSize, 2)}px`);
        paint.set("font-weight", pseudo.fontWeight);
        paint.set("font-style", pseudo.fontStyle && pseudo.fontStyle !== "normal" ? pseudo.fontStyle : "");
        paint.set("line-height", `${fmt(Math.max(1, rect.h), 2)}px`);
        setText(paint.el, pseudo.label);
    }
    else if (marker.kind === "bullet") {
        paint.set("border-radius", "50%");
        paint.set("background-color", "currentColor");
    }
    else if (marker.kind === "quote-rail") {
        paint.set("border-radius", "2px");
        paint.set("background-color", "currentColor");
    }
    else if (marker.kind === "checkbox") {
        paint.attr("data-sw-checked", marker.checked ? "true" : "false");
        paint.set("border", "1.5px solid currentColor");
        paint.set("border-radius", "4px");
        if (marker.checked)
            paint.set("background-color", "currentColor");
    }
    else {
        paint.set("white-space", "pre");
        paint.set("text-align", "end");
        paint.set("font-size", `${fmt(marker.fontSize || 16, 2)}px`);
        paint.set("line-height", `${fmt(Math.max(1, rect.h), 2)}px`);
        paint.set("font-variant-numeric", "tabular-nums");
        setText(paint.el, marker.label ?? "");
    }
    const color = pseudo && parseColor(pseudo.color) ? pseudo.color : marker.color;
    const ink = parseColor(color)?.rgb ?? ctx.baseInk ?? ctx.inkFallback;
    const settled = color && parseColor(color) ? settledInk(color, ctx.baseInk) : "var(--foreground)";
    paint.set("color", settled);
    return { paint, ink, settled };
}
function buildLineSprite(ctx, side, words, markers) {
    const box = unionRects([...words.map(w => w.rect), ...markers.map(m => m.rect)]);
    const el = makeNode(ctx.doc, "div", "one-sw-line");
    const paint = new Paint(el);
    paint.attr("data-sw-side", side);
    placeBox(paint, box, ctx.offset);
    paint.set("width", `${fmt(Math.max(1, box.w), 2)}px`);
    paint.set("height", `${fmt(Math.max(1, box.h), 2)}px`);
    paint.set("pointer-events", "none");
    const irid = new Paint(makeNode(ctx.doc, "div", "one-sw-irid-layer"));
    irid.attr("aria-hidden", "true");
    irid.set("position", "absolute");
    irid.set("left", "0");
    irid.set("top", "0");
    irid.set("width", `${fmt(Math.max(1, box.w), 2)}px`);
    irid.set("height", `${fmt(Math.max(1, box.h), 2)}px`);
    irid.set("pointer-events", "none");
    irid.set("opacity", "0");
    const gradient = spectrumGradient(ctx.theme);
    const markerPaints = markers.map(m => buildMarkerPaint(ctx, m, box));
    for (const m of markerPaints)
        el.appendChild(m.paint.el);
    for (const w of words) {
        const color = side === "target" ? settledInk(w.typography.color, ctx.baseInk) : w.typography.color || settledInk("", ctx.baseInk);
        const word = new Paint(makeNode(ctx.doc, "span", "one-sw-word"));
        word.attr("data-sw-text", w.text);
        word.set("position", "absolute");
        word.set("left", `${fmt(w.rect.x - box.x, 2)}px`);
        word.set("top", `${fmt(w.rect.y - box.y, 2)}px`);
        word.set("margin", "0");
        applyWordTypography(word, w, color);
        const decoration = w.typography.textDecoration;
        if (decoration && decoration !== "none")
            word.set("text-decoration", decoration);
        setText(word.el, w.text);
        el.appendChild(word.el);
        // The iridescent twin: same glyphs, the spectrum clipped strictly inside the letterforms.
        const twin = new Paint(makeNode(ctx.doc, "span", "one-sw-irid"));
        twin.set("position", "absolute");
        twin.set("left", `${fmt(w.rect.x - box.x, 2)}px`);
        twin.set("top", `${fmt(w.rect.y - box.y, 2)}px`);
        twin.set("margin", "0");
        applyWordTypography(twin, w, "");
        twin.set("background-image", gradient);
        twin.set("background-size", `${IRIDESCENT_FIELD_PX}px 100%`);
        twin.set("background-repeat", "repeat-x");
        twin.set("background-position", `${fmt(-(box.x + ctx.offset.x + w.rect.x - box.x), 1)}px 0`);
        twin.set("-webkit-background-clip", "text");
        twin.set("background-clip", "text");
        twin.set("-webkit-text-fill-color", "transparent");
        twin.set("color", "transparent");
        twin.set("text-shadow", "none");
        setText(twin.el, w.text);
        irid.el.appendChild(twin.el);
    }
    el.appendChild(irid.el);
    paint.set("opacity", side === "target" ? "0" : "1");
    return { side, s: rowWaveCoordOf(ctx.field, box), paint, irid, markers: markerPaints, tint: tintFor(ctx.theme, side) };
}
/** Groups the visible words into visual lines and attaches each block's marker to its first line. */
function buildLineSprites(ctx, ext, side, root) {
    const byLine = new Map();
    for (const w of ext.words) {
        if (!ctx.inView(w.rect))
            continue;
        const list = byLine.get(w.lineIndex) ?? [];
        list.push(w);
        byLine.set(w.lineIndex, list);
    }
    const firstLine = new Map();
    for (const [line, words] of byLine) {
        for (const w of words) {
            const cur = firstLine.get(w.blockId);
            if (cur === undefined || line < cur)
                firstLine.set(w.blockId, line);
        }
    }
    const firstWordOf = new Map();
    for (const w of ext.words)
        if (!firstWordOf.has(w.blockId))
            firstWordOf.set(w.blockId, w);
    const markersByLine = new Map();
    const loose = [];
    for (const m of ext.markers) {
        if (!ctx.inView(m.rect))
            continue;
        const plan = planMarker(ctx, m, root, firstWordOf.get(m.blockId));
        const line = firstLine.get(m.blockId);
        if (line === undefined)
            loose.push(plan);
        else
            markersByLine.set(line, [...(markersByLine.get(line) ?? []), plan]);
    }
    const sprites = [];
    for (const [line, words] of [...byLine].sort((a, b) => a[0] - b[0])) {
        sprites.push(buildLineSprite(ctx, side, words, markersByLine.get(line) ?? []));
    }
    for (const m of loose)
        sprites.push(buildLineSprite(ctx, side, [], [m]));
    return sprites;
}
function paintLineSprite(line, t, ctx, opts) {
    const P = SIRI_WAVE_PARAMS;
    const f = computeSiriWaveUnitFrame(line.s, t, opts);
    const target = line.side === "target";
    const op = target ? f.emerge : f.dissolve;
    const visible = op > 0.004;
    line.paint.set("opacity", visible ? fmt(op) : "0");
    // Softness: the crest's own blur plus a gentle dissolve / materialize blur while half-visible.
    const soft = f.blurPx + (visible && op < 0.996 ? P.dissolveBlurPx * (1 - op) : 0);
    const lift = target && ctx.theme === "dark" && f.crest > 0.02 ? ` brightness(${fmt(1 + 0.22 * f.crest, 3)})` : "";
    line.paint.set("filter", visible && (soft > 0.02 || lift) ? `${soft > 0.02 ? `blur(${soft.toFixed(2)}px)` : ""}${lift}`.trim() : "none");
    line.paint.set("transform", target && visible && f.pushPx > 0.01 ? `translate3d(0, ${fmt(f.pushPx, 2)}px, 0)` : "none");
    if (target && visible && f.fringe > 0) {
        const sep = SIRI_WAVE_FRINGE.offsetPx * Math.min(1, f.fringe);
        const [ac, am] = ctx.theme === "dark" ? SIRI_WAVE_FRINGE.dark : SIRI_WAVE_FRINGE.light;
        const k = Math.min(1, f.fringe);
        line.paint.set("text-shadow", `0 ${fmt(-sep, 2)}px 0 rgba(${FRINGE_CYAN.join(", ")}, ${fmt(ac * k)}), ` +
            `0 ${fmt(sep, 2)}px 0 rgba(${FRINGE_MAGENTA.join(", ")}, ${fmt(am * k)})`);
    }
    else {
        line.paint.set("text-shadow", "none");
    }
    const tint = visible ? (target ? f.wake : f.glow) * line.tint : 0;
    line.irid.set("opacity", tint > 0.004 ? fmt(tint) : "0");
    for (const m of line.markers) {
        if (tint > 0.01)
            m.paint.set("color", rgbCss(mixOklab(m.ink, spectrumAt(ctx.theme, line.s * 0.8 + t * 0.35), tint)));
        else
            m.paint.set("color", m.settled);
    }
}
function createDomRenderer(ctx, layer, source, dest, sourceRoot, destRoot) {
    const lines = [];
    const rich = [];
    if (source) {
        lines.push(...buildLineSprites(ctx, source, "source", sourceRoot));
        for (const unit of source.rich)
            if (ctx.inView(unit.rect))
                rich.push(buildRichSprite(ctx, "source", unit));
    }
    lines.push(...buildLineSprites(ctx, dest, "target", destRoot));
    for (const unit of dest.rich)
        if (ctx.inView(unit.rect))
            rich.push(buildRichSprite(ctx, "target", unit));
    if (lines.length === 0 && rich.length === 0)
        return null;
    // Source first so the formatted content paints above it while both are mid-swap.
    const ordered = [...rich.filter(r => r.side === "source"), ...lines.filter(l => l.side === "source"), ...rich.filter(r => r.side === "target"), ...lines.filter(l => l.side === "target")];
    for (const sprite of ordered)
        layer.appendChild(sprite.paint.el);
    layer.setAttribute("data-sw-units", String(lines.length + rich.length));
    const opts = frameOptions(ctx);
    const paint = (t) => {
        for (const line of lines)
            paintLineSprite(line, t, ctx, opts);
        for (const r of rich)
            paintRichSprite(r, t, ctx, opts);
    };
    return { kind: "dom", paint, destroy: () => { } };
}
const RICH_SKIP_CLASSES = ["bn-resize-handle", "bn-side-menu", "bn-formatting-toolbar", "bn-suggestion-menu", "bn-add-file-button"];
const RICH_UNSAFE_TAGS = new Set(["VIDEO", "IFRAME", "CANVAS", "AUDIO", "EMBED", "OBJECT", "SVG"]);
function fontString(fontStyle, fontWeight, fontSize, fontFamily) {
    const style = fontStyle && fontStyle !== "normal" ? `${fontStyle} ` : "";
    return `${style}${fontWeight || "400"} ${fmt(fontSize || 16, 2)}px ${fontFamily || "sans-serif"}`;
}
function traceRoundedRect(ctx, x, y, w, h, r) {
    const max = Math.max(0, Math.min(w, h) / 2);
    const [tl, tr, br, bl] = r.map(v => clamp(v, 0, max));
    ctx.beginPath();
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + w - tr, y);
    if (tr > 0)
        ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
    ctx.lineTo(x + w, y + h - br);
    if (br > 0)
        ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
    ctx.lineTo(x + bl, y + h);
    if (bl > 0)
        ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
    ctx.lineTo(x, y + tl);
    if (tl > 0)
        ctx.quadraticCurveTo(x, y, x + tl, y);
    ctx.closePath();
}
function radiusPx(raw, w, h) {
    const v = String(raw ?? "").trim().split(/\s+/u)[0] ?? "";
    if (v.endsWith("%"))
        return (parseFloat(v) / 100) * Math.min(w, h);
    return parsePx(v);
}
function radiiOf(view, el, w, h) {
    const corner = (name) => radiusPx(computedProp(view, el, name), w, h);
    const all = radiusPx(computedProp(view, el, "border-radius"), w, h);
    const tl = corner("border-top-left-radius");
    const tr = corner("border-top-right-radius");
    const br = corner("border-bottom-right-radius");
    const bl = corner("border-bottom-left-radius");
    if (tl || tr || br || bl)
        return [tl, tr, br, bl];
    return [all, all, all, all];
}
function measureBaseline(ctx, text, rect, fontSize) {
    let width = 0;
    let asc = fontSize * 0.8;
    let desc = fontSize * 0.2;
    try {
        const m = ctx.measureText(text);
        width = finiteOr(m.width, 0);
        if (m.fontBoundingBoxAscent > 0 && m.fontBoundingBoxDescent >= 0) {
            asc = m.fontBoundingBoxAscent;
            desc = m.fontBoundingBoxDescent;
        }
    }
    catch {
        // keep estimates
    }
    return { baseline: rect.y + (rect.h - (asc + desc)) / 2 + asc, width };
}
/** Draws `text` with its left edge at rect.x on the measured baseline, fitted to the measured width. */
function fillTextFitted(ctx, text, rect, fontSize, decoration) {
    const { baseline, width } = measureBaseline(ctx, text, rect, fontSize);
    let sx = 1;
    if (width > 0 && rect.w > 0) {
        const ratio = rect.w / width;
        if (Math.abs(rect.w - width) > 0.35 && ratio > 0.85 && ratio < 1.15)
            sx = ratio;
    }
    if (sx !== 1) {
        ctx.save();
        ctx.translate(rect.x, baseline);
        ctx.scale(sx, 1);
        ctx.fillText(text, 0, 0);
        ctx.restore();
    }
    else {
        ctx.fillText(text, rect.x, baseline);
    }
    if (decoration && decoration !== "none") {
        const thick = Math.max(1, fontSize * 0.065);
        if (decoration.includes("underline"))
            ctx.fillRect(rect.x, baseline + Math.max(1.5, fontSize * 0.1), rect.w, thick);
        if (decoration.includes("line-through"))
            ctx.fillRect(rect.x, baseline - fontSize * 0.3, rect.w, thick);
    }
}
function drawWordUnit(ctx, w, ink) {
    const t = w.typography;
    if (!w.text.trim())
        return;
    ctx.font = fontString(t.fontStyle, t.fontWeight, t.fontSize, t.fontFamily);
    ctx.fillStyle = parseColor(t.color) ? t.color : ink;
    try {
        if ("letterSpacing" in ctx)
            ctx.letterSpacing = t.letterSpacing && t.letterSpacing !== "normal" ? t.letterSpacing : "0px";
    }
    catch {
        // Optional Canvas2D typography extension.
    }
    fillTextFitted(ctx, w.text, w.rect, t.fontSize || 16, t.textDecoration);
}
function drawMarkerUnit(ctx, m, font, ink) {
    const r = m.rect;
    const color = parseColor(m.color) ? m.color : ink;
    ctx.save();
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    if (m.kind === "bullet") {
        ctx.beginPath();
        ctx.arc(r.x + r.w / 2, r.y + r.h / 2, Math.max(1, Math.min(r.w, r.h) / 2), 0, Math.PI * 2);
        ctx.fill();
    }
    else if (m.kind === "quote-rail") {
        traceRoundedRect(ctx, r.x, r.y, r.w, r.h, [2, 2, 2, 2]);
        ctx.fill();
    }
    else if (m.kind === "checkbox") {
        traceRoundedRect(ctx, r.x + 0.75, r.y + 0.75, Math.max(1, r.w - 1.5), Math.max(1, r.h - 1.5), [3.5, 3.5, 3.5, 3.5]);
        ctx.lineWidth = 1.5;
        if (m.checked) {
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(r.x + r.w * 0.26, r.y + r.h * 0.52);
            ctx.lineTo(r.x + r.w * 0.44, r.y + r.h * 0.7);
            ctx.lineTo(r.x + r.w * 0.76, r.y + r.h * 0.32);
            ctx.strokeStyle = "#ffffff";
            ctx.lineWidth = 1.6;
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.stroke();
        }
        else {
            ctx.stroke();
        }
    }
    else {
        const size = m.fontSize || 16;
        ctx.font = fontString("normal", font.weight, size, font.family);
        ctx.textAlign = "right";
        const { baseline } = measureBaseline(ctx, m.label ?? "", r, size);
        ctx.fillText(m.label ?? "", r.x + r.w, baseline);
    }
    ctx.restore();
}
function parsePseudoContent(raw) {
    const v = String(raw ?? "").trim();
    if (!v || v === "none" || v === "normal")
        return "";
    const m = /^(["'])(.*)\1$/su.exec(v);
    if (!m)
        return "";
    return m[2].replace(/\\([0-9a-fA-F]{1,6})\s?/gu, (_x, hex) => String.fromCodePoint(parseInt(hex, 16)));
}
/** The block content element (BlockNote `[data-content-type]`) of `blockId` inside `root`. */
function blockContentOf(root, blockId) {
    if (!root || !blockId || typeof root.querySelectorAll !== "function")
        return null;
    try {
        for (const outer of Array.from(root.querySelectorAll('[data-node-type="blockOuter"]'))) {
            const id = outer.getAttribute("data-id") ?? outer.getAttribute("data-voice-block-id");
            if (id !== blockId && outer.getAttribute("data-voice-block-id") !== blockId)
                continue;
            return outer.querySelector("[data-content-type]");
        }
    }
    catch {
        return null;
    }
    return null;
}
/**
 * Where BlockNote paints a number or bullet `::before` gutter label (content, width, padding,
 * justify, font and color), so both tiers draw the marker exactly over the live one. Null when the
 * block has no such pseudo-element (callers fall back to the marker's unit rect).
 */
function pseudoMarkerOf(m, root, view, stageBox, firstWord) {
    if (m.kind !== "number" && m.kind !== "bullet")
        return null;
    const el = blockContentOf(root, m.blockId);
    if (!el || !view || typeof view.getComputedStyle !== "function")
        return null;
    let pseudo = null;
    try {
        pseudo = view.getComputedStyle(el, "::before");
    }
    catch {
        pseudo = null;
    }
    const read = (prop) => String(pseudo?.getPropertyValue?.(prop) ?? "").trim();
    const label = parsePseudoContent(read("content"));
    const box = boxOf(el);
    if (!label || !box)
        return null;
    const contentLeft = box.x - stageBox.x + parsePx(computedProp(view, el, "padding-left")) + parsePx(computedProp(view, el, "border-left-width"));
    let gutter = firstWord ? firstWord.rect.x - contentLeft : 0;
    if (!(gutter >= 8 && gutter <= 80))
        gutter = Math.max(parsePx(read("width")), parsePx(read("min-width"))) || 24;
    const padL = parsePx(read("padding-left"));
    const padR = parsePx(read("padding-right"));
    const justify = read("justify-content") || read("text-align");
    return {
        label,
        left: contentLeft + padL,
        width: Math.max(1, gutter - padL - padR),
        align: /center/u.test(justify) ? "center" : /end|right/u.test(justify) ? "right" : "left",
        fontStyle: read("font-style"),
        fontWeight: read("font-weight"),
        fontSize: parsePx(read("font-size")) || m.fontSize || 16,
        fontFamily: read("font-family") || firstWord?.typography.fontFamily || "",
        color: read("color"),
    };
}
/** Draws a number or bullet marker over BlockNote's live `::before` label, on the first line's baseline. */
function drawPseudoMarker(ctx, m, root, env, firstWord) {
    const pm = pseudoMarkerOf(m, root, env.view, env.stageBox, firstWord);
    if (!pm)
        return false;
    // Baseline of the block's first line, measured with that line's own font.
    let baseline;
    if (firstWord) {
        const t = firstWord.typography;
        ctx.font = fontString(t.fontStyle, t.fontWeight, t.fontSize, t.fontFamily);
        baseline = measureBaseline(ctx, firstWord.text, firstWord.rect, t.fontSize || pm.fontSize).baseline;
    }
    else {
        baseline = measureBaseline(ctx, pm.label, m.rect, pm.fontSize).baseline;
    }
    ctx.save();
    ctx.font = fontString(pm.fontStyle, pm.fontWeight, pm.fontSize, pm.fontFamily);
    ctx.fillStyle = parseColor(pm.color) ? pm.color : parseColor(m.color) ? m.color : env.inkFallback;
    ctx.textAlign = pm.align;
    const x = pm.align === "center" ? pm.left + pm.width / 2 : pm.align === "right" ? pm.left + pm.width : pm.left;
    ctx.fillText(pm.label, x, baseline);
    ctx.restore();
    return true;
}
/** True when drawing `img` cannot taint a canvas (probe-read on a 1×1 canvas never throws). */
function imageIsSafe(img, doc) {
    try {
        if (!img.complete || !(finiteOr(img.naturalWidth, 0) > 0) || !(finiteOr(img.naturalHeight, 0) > 0))
            return false;
        const probe = doc.createElement("canvas");
        probe.width = 1;
        probe.height = 1;
        const p = probe.getContext?.("2d");
        if (!p)
            return false;
        p.drawImage(img, 0, 0, 1, 1);
        p.getImageData(0, 0, 1, 1);
        return true;
    }
    catch {
        return false;
    }
}
function drawImageFitted(ctx, img, box, env, radii) {
    if (!imageIsSafe(img, env.doc))
        return false;
    const view = env.view;
    const padL = parsePx(computedProp(view, img, "padding-left")) + parsePx(computedProp(view, img, "border-left-width"));
    const padR = parsePx(computedProp(view, img, "padding-right")) + parsePx(computedProp(view, img, "border-right-width"));
    const padT = parsePx(computedProp(view, img, "padding-top")) + parsePx(computedProp(view, img, "border-top-width"));
    const padB = parsePx(computedProp(view, img, "padding-bottom")) + parsePx(computedProp(view, img, "border-bottom-width"));
    const cx = box.x + padL;
    const cy = box.y + padT;
    const cwid = Math.max(0, box.w - padL - padR);
    const chei = Math.max(0, box.h - padT - padB);
    if (cwid <= 0 || chei <= 0)
        return true;
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    const fit = (computedProp(view, img, "object-fit") || "fill").toLowerCase();
    const pos = (computedProp(view, img, "object-position") || "50% 50%").split(/\s+/u);
    const frac = (v, free) => {
        if (!v)
            return 0.5 * free;
        if (v === "left" || v === "top")
            return 0;
        if (v === "right" || v === "bottom")
            return free;
        if (v === "center")
            return 0.5 * free;
        if (v.endsWith("%"))
            return (parseFloat(v) / 100) * free;
        return parsePx(v);
    };
    let dw = cwid;
    let dh = chei;
    if (fit === "contain" || fit === "cover" || fit === "none" || fit === "scale-down") {
        const scaleContain = Math.min(cwid / nw, chei / nh);
        const scaleCover = Math.max(cwid / nw, chei / nh);
        let k = fit === "contain" ? scaleContain : fit === "cover" ? scaleCover : 1;
        if (fit === "scale-down")
            k = Math.min(1, scaleContain);
        dw = nw * k;
        dh = nh * k;
    }
    const dx = cx + frac(pos[0], cwid - dw);
    const dy = cy + frac(pos[1] ?? pos[0], chei - dh);
    ctx.save();
    traceRoundedRect(ctx, box.x, box.y, box.w, box.h, radii);
    ctx.clip();
    try {
        ctx.drawImage(img, dx, dy, dw, dh);
    }
    catch {
        ctx.restore();
        return false;
    }
    ctx.restore();
    return true;
}
function drawTextNodeLines(ctx, node, parent, env) {
    const raw = node.data ?? "";
    if (!raw.trim() || !env.range)
        return;
    const view = env.view;
    const fontSize = parsePx(computedProp(view, parent, "font-size")) || 15;
    ctx.font = fontString(computedProp(view, parent, "font-style"), computedProp(view, parent, "font-weight"), fontSize, computedProp(view, parent, "font-family"));
    const color = computedProp(view, parent, "color");
    ctx.fillStyle = parseColor(color) ? color : env.inkFallback;
    const range = env.range;
    const rel = (r) => ({
        x: r.left - env.stageBox.x,
        y: r.top - env.stageBox.y,
        w: r.width,
        h: r.height,
    });
    const rectsOf = (start, end) => {
        try {
            range.setStart(node, start);
            range.setEnd(node, end);
            return Array.from((range.getClientRects?.() ?? []))
                .filter(r => r.width > 0.25 && r.height > 0.5)
                .map(rel);
        }
        catch {
            return [];
        }
    };
    const all = rectsOf(0, raw.length);
    if (all.length === 0)
        return;
    if (all.length === 1) {
        fillTextFitted(ctx, raw.replace(/\s+/gu, " ").trim(), all[0], fontSize);
        return;
    }
    // Wrapped or multi-line (pre) text: binary-search each visual line's character range.
    const topAt = (i) => {
        const rs = rectsOf(i, i + 1);
        return rs.length ? rs[rs.length - 1].y : Number.NaN;
    };
    let pos = 0;
    let guard = 0;
    while (pos < raw.length && guard++ < 512) {
        while (pos < raw.length && /[\r\n]/u.test(raw[pos]))
            pos++;
        if (pos >= raw.length)
            break;
        const top = topAt(pos);
        if (!Number.isFinite(top)) {
            pos++;
            continue;
        }
        let lo = pos;
        let hi = raw.length - 1;
        let end = pos;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const tm = topAt(mid);
            if (Number.isFinite(tm) && Math.abs(tm - top) <= 3) {
                end = mid;
                lo = mid + 1;
            }
            else {
                hi = mid - 1;
            }
        }
        const slice = raw.slice(pos, end + 1);
        const box = rectsOf(pos, end + 1)[0];
        if (box && slice.trim())
            fillTextFitted(ctx, slice.replace(/[\r\n]+/gu, "").replace(/\s+$/u, ""), box, fontSize);
        pos = end + 1;
    }
}
/**
 * Draws a rich element's own content (backgrounds and borders inside its silhouette, images with
 * object-fit and radius, caption or code text). Returns false when part of it cannot be drawn
 * faithfully or safely (video, iframe, inline SVG, tainted media): the caller then renders that
 * element as a DOM sprite instead.
 */
function drawRichElement(ctx, el, env) {
    const view = env.view;
    const tag = String(el.tagName ?? "").toUpperCase();
    if (computedProp(view, el, "display") === "none")
        return true;
    if (RICH_SKIP_CLASSES.some(c => hasClassToken(el, c)))
        return true;
    if (computedProp(view, el, "visibility") === "hidden")
        return true;
    if (RICH_UNSAFE_TAGS.has(tag))
        return false;
    const opacity = parseFloat(computedProp(view, el, "opacity"));
    if (Number.isFinite(opacity) && opacity < 0.01)
        return true;
    const vbox = boxOf(el);
    const box = vbox ? { x: vbox.x - env.stageBox.x, y: vbox.y - env.stageBox.y, w: vbox.w, h: vbox.h } : null;
    const walkKids = () => {
        const kids = el.childNodes ?? [];
        for (let i = 0; i < kids.length; i++) {
            const child = kids[i];
            if (child.nodeType === 1) {
                if (!drawRichElement(ctx, child, env))
                    return false;
            }
            else if (child.nodeType === 3) {
                drawTextNodeLines(ctx, child, el, env);
            }
        }
        return true;
    };
    if (!box || box.w <= 0 || box.h <= 0)
        return computedProp(view, el, "display") === "contents" ? walkKids() : true;
    ctx.save();
    if (Number.isFinite(opacity) && opacity < 1)
        ctx.globalAlpha *= clamp01(opacity);
    const radii = radiiOf(view, el, box.w, box.h);
    const bg = parseColor(computedProp(view, el, "background-color"));
    if (bg && bg.a > 0.004) {
        traceRoundedRect(ctx, box.x, box.y, box.w, box.h, radii);
        ctx.fillStyle = `rgba(${Math.round(bg.rgb[0])}, ${Math.round(bg.rgb[1])}, ${Math.round(bg.rgb[2])}, ${bg.a})`;
        ctx.fill();
    }
    const bw = parsePx(computedProp(view, el, "border-top-width"));
    const bstyle = computedProp(view, el, "border-top-style");
    const bcolor = parseColor(computedProp(view, el, "border-top-color"));
    const uniform = bw > 0 &&
        bstyle !== "none" &&
        bstyle !== "hidden" &&
        ["right", "bottom", "left"].every(side => Math.abs(parsePx(computedProp(view, el, `border-${side}-width`)) - bw) < 0.01);
    if (uniform && bcolor && bcolor.a > 0.004) {
        const inset = bw / 2;
        traceRoundedRect(ctx, box.x + inset, box.y + inset, Math.max(0, box.w - bw), Math.max(0, box.h - bw), [
            Math.max(0, radii[0] - inset),
            Math.max(0, radii[1] - inset),
            Math.max(0, radii[2] - inset),
            Math.max(0, radii[3] - inset),
        ]);
        ctx.strokeStyle = rgbCss(bcolor.rgb);
        ctx.globalAlpha *= bcolor.a;
        ctx.lineWidth = bw;
        ctx.stroke();
        ctx.globalAlpha /= bcolor.a;
    }
    if (tag === "IMG") {
        const ok = drawImageFitted(ctx, el, box, env, radii);
        ctx.restore();
        return ok;
    }
    const ov = `${computedProp(view, el, "overflow")} ${computedProp(view, el, "overflow-x")} ${computedProp(view, el, "overflow-y")}`;
    if (/hidden|clip|auto|scroll/u.test(ov)) {
        traceRoundedRect(ctx, box.x, box.y, box.w, box.h, radii);
        ctx.clip();
    }
    const ok = walkKids();
    ctx.restore();
    return ok;
}
/** Live rich elements of `root`, keyed to the extracted unit whose box they occupy. */
function liveRichElements(root, units, stageBox) {
    const out = new Map();
    if (!root || units.length === 0 || typeof root.querySelectorAll !== "function")
        return out;
    let candidates = [];
    try {
        candidates = Array.from(root.querySelectorAll(RICH_CONTENT_SELECTOR));
    }
    catch {
        candidates = [];
    }
    for (const unit of units) {
        for (const el of candidates) {
            const b = boxOf(el);
            if (!b)
                continue;
            const r = { x: b.x - stageBox.x, y: b.y - stageBox.y, w: b.w, h: b.h };
            if (Math.abs(r.x - unit.rect.x) <= 1.5 && Math.abs(r.y - unit.rect.y) <= 1.5 && Math.abs(r.w - unit.rect.w) <= 1.5 && Math.abs(r.h - unit.rect.h) <= 1.5) {
                out.set(unit, el);
                break;
            }
        }
    }
    return out;
}
/**
 * Rasterizes one side's transforming content onto a TRANSPARENT canvas (never a background fill,
 * never the toolbar, never the editor card): words at their measured rects, markers, and rich
 * elements inside their own silhouettes.
 */
function rasterizeContent(ext, root, frame, env, inView) {
    let canvas;
    let ctx = null;
    try {
        canvas = env.doc.createElement("canvas");
        canvas.width = frame.pw;
        canvas.height = frame.ph;
        ctx = canvas.getContext?.("2d", { alpha: true }) ?? null;
    }
    catch {
        return null;
    }
    if (!ctx)
        return null;
    try {
        ctx.clearRect(0, 0, frame.pw, frame.ph);
    }
    catch {
        // A fresh canvas is already transparent.
    }
    ctx.save();
    ctx.scale(frame.pw / frame.w, frame.ph / frame.h);
    ctx.translate(-frame.x, -frame.y);
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    try {
        if ("fontKerning" in ctx)
            ctx.fontKerning = "normal";
    }
    catch {
        // optional
    }
    for (const w of ext.words)
        if (inView(w.rect))
            drawWordUnit(ctx, w, env.inkFallback);
    const firstWordOf = new Map();
    for (const w of ext.words)
        if (!firstWordOf.has(w.blockId))
            firstWordOf.set(w.blockId, w);
    for (const m of ext.markers) {
        if (!inView(m.rect))
            continue;
        const first = firstWordOf.get(m.blockId);
        if (drawPseudoMarker(ctx, m, root, env, first))
            continue;
        const typo = first?.typography;
        drawMarkerUnit(ctx, m, { family: typo?.fontFamily || "sans-serif", weight: typo?.fontWeight || "400" }, env.inkFallback);
    }
    const drawnRich = [];
    const domRich = [];
    const live = liveRichElements(root, ext.rich, env.stageBox);
    for (const unit of ext.rich) {
        if (!inView(unit.rect))
            continue;
        const el = live.get(unit);
        if (!el) {
            domRich.push(unit);
            continue;
        }
        // Draw onto a scratch canvas first so a half-drawn unsafe element never lands on the raster.
        let scratch = null;
        let sctx = null;
        try {
            scratch = env.doc.createElement("canvas");
            scratch.width = frame.pw;
            scratch.height = frame.ph;
            sctx = scratch.getContext?.("2d", { alpha: true }) ?? null;
        }
        catch {
            sctx = null;
        }
        if (!scratch || !sctx) {
            domRich.push(unit);
            continue;
        }
        sctx.save();
        sctx.scale(frame.pw / frame.w, frame.ph / frame.h);
        sctx.translate(-frame.x, -frame.y);
        sctx.textBaseline = "alphabetic";
        const ok = drawRichElement(sctx, el, env);
        sctx.restore();
        if (!ok) {
            domRich.push(unit);
            continue;
        }
        try {
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.drawImage(scratch, 0, 0);
            ctx.restore();
            drawnRich.push(unit);
        }
        catch {
            domRich.push(unit);
        }
    }
    ctx.restore();
    return { canvas, drawnRich, domRich };
}
// ---------------------------------------------------------------------------------------------
// Tier 1: WebGL2 content-alpha-masked refractive wave
// ---------------------------------------------------------------------------------------------
const VERT_SRC = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;
/** Content-only fragment shader: where `max(src.a, dst.a)` is zero it writes `vec4(0.0)`. */
const FRAG_SRC = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uSrc;
uniform sampler2D uDst;
uniform vec2 uSize;
uniform float uDpr;
uniform vec2 uOrigin;
uniform float uAspect;
uniform float uEMin;
uniform float uERange;
uniform float uFront;
uniform float uCw;
uniform float uGate;
uniform float uAmp;
uniform float uAberr;
uniform float uBlur;
uniform float uSettle;
uniform float uEmergeLead;
uniform float uSettleTrail;
uniform float uDone;
uniform float uGlowBand;
uniform float uGlowGate;
uniform float uGlowWidth;
uniform float uGlowRest;
uniform float uGlowPeak;
uniform float uCool;
uniform float uSrcTint;
uniform float uDstTint;
uniform float uWakeRest;
uniform float uWakeLen;
uniform float uDark;
uniform float uField;
uniform float uDrift;
uniform float uSheen;
uniform vec3 uSpec[6];
uniform vec4 uRich[8];
uniform float uRichR[8];
uniform float uRichSide[8];
uniform int uRichCount;

out vec4 outColor;

const vec3 SPECTRUM[5] = vec3[5](
  vec3(0.571, 0.000, 0.000),
  vec3(0.343, 0.206, 0.000),
  vec3(0.086, 0.588, 0.086),
  vec3(0.000, 0.206, 0.343),
  vec3(0.000, 0.000, 0.571)
);

vec4 tap(sampler2D tex, vec2 p) {
  return texture(tex, p / uSize);
}

// Soft Gaussian crest blur (9 taps, weights sum to 1).
vec4 softTap(sampler2D tex, vec2 p, float r) {
  if (r < 0.3) return tap(tex, p);
  float k = r * 0.7071;
  vec4 c = tap(tex, p) * 0.36;
  c += (tap(tex, p + vec2(r, 0.0)) + tap(tex, p - vec2(r, 0.0)) + tap(tex, p + vec2(0.0, r)) + tap(tex, p - vec2(0.0, r))) * 0.12;
  c += (tap(tex, p + vec2(k, k)) + tap(tex, p + vec2(-k, k)) + tap(tex, p + vec2(k, -k)) + tap(tex, p - vec2(k, k))) * 0.04;
  return c;
}

// 5-tap white-preserving spectral dispersion along the wave normal (premultiplied-alpha safe).
vec4 refracted(sampler2D tex, vec2 p, vec2 split, float r) {
  if (dot(split, split) < 0.0625) return softTap(tex, p, r);
  vec3 rgb = vec3(0.0);
  vec3 aw = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    vec4 c = softTap(tex, p + split * (float(i) * 0.5 - 1.0), r);
    rgb += c.rgb * SPECTRUM[i];
    aw += c.a * SPECTRUM[i];
  }
  return vec4(rgb, max(aw.r, max(aw.g, aw.b)));
}

vec3 oklabToSrgb(vec3 c) {
  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  l = l * l * l;
  m = m * m * m;
  s = s * s * s;
  vec3 lin = clamp(vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s), 0.0, 1.0);
  return mix(12.92 * lin, 1.055 * pow(lin, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), lin));
}

// Apple Intelligence 6-stop ribbon, interpolated in OKLab.
vec3 spectrumAt(float u) {
  float x = fract(u) * 6.0;
  int i = int(floor(x));
  int j = i >= 5 ? 0 : i + 1;
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return oklabToSrgb(mix(uSpec[i], uSpec[j], f));
}

float roundedBox(vec2 p, vec4 r, float rad) {
  vec2 h = r.zw * 0.5;
  float rr = min(rad, min(h.x, h.y));
  vec2 q = abs(p - (r.xy + h)) - h + vec2(rr);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rr;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uSize.y * uDpr - gl_FragCoord.y) / uDpr;
  vec2 rel = p - uOrigin;
  vec2 q = vec2(rel.x / uAspect, rel.y);
  float e = length(q);
  float s = (e - uEMin) / uERange;
  vec2 n = e > 0.5 ? normalize(vec2(q.x / uAspect, q.y)) : vec2(0.0, 1.0);
  float d = s - uFront;
  float x = -d;
  float lw = uCw * (d >= 0.0 ? 0.85 : 1.5);
  float lens = exp(-(d * d) / (lw * lw)) * uGate;
  float crest = exp(-(d * d) / (uCw * uCw)) * uGate;
  vec2 disp = n * (uAmp * lens);
  vec2 split = disp * uAberr;
  float blurR = uBlur * exp(-(d * d) / (0.81 * uCw * uCw)) * uGate;
  float m = max(smoothstep(-uCw, uCw, x), uDone);
  float rise = max(smoothstep(-uEmergeLead * uCw, uSettleTrail * uCw, x), uDone);
  vec2 settle = vec2(0.0, uSettle * (1.0 - rise));
  vec4 src = m < 0.999 ? refracted(uSrc, p - disp, split, blurR) : vec4(0.0);
  vec4 dst = m > 0.001 ? refracted(uDst, p - disp - settle, split, blurR) : vec4(0.0);
  float contentAlpha = max(src.a, dst.a);
  if (contentAlpha < 0.0019) {
    outColor = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  }
  // In-place swap through a thin mist: the source has faded by the time the formatted pixel rises.
  float dissolve = min(1.0 - smoothstep(-uCw, uEmergeLead * uCw, x), 1.0 - uDone);
  float emerge = max(smoothstep(-uEmergeLead * uCw, uCw, x), uDone);
  vec4 col = src * dissolve + dst * emerge;
  if (col.a < 0.0019) {
    outColor = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  }
  vec3 ink = col.rgb / col.a;
  float glowRise = smoothstep(-0.1, 0.25, uGlowBand - s);
  float gd = (s - uGlowBand) / uGlowWidth;
  float glow = min(1.0, uGlowRest * glowRise + exp(-gd * gd) * uGlowPeak) * uGlowGate * uCool;
  float wake = emerge * (uWakeRest + (1.0 - uWakeRest) * exp(-max(0.0, x) / uWakeLen)) * uCool;
  float wS = src.a * dissolve;
  float wD = dst.a * emerge;
  float share = wD / max(wS + wD, 1e-4);
  float tint = clamp(mix(glow * uSrcTint, wake * uDstTint, share), 0.0, 1.0);
  float richMask = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= uRichCount) break;
    if (roundedBox(p, uRich[i], uRichR[i]) <= 0.5) {
      richMask = max(richMask, uRichSide[i] > 0.5 ? share : 1.0 - share);
    }
  }
  vec3 irid = spectrumAt(p.x / uField * 0.9 + s * 0.35 + uDrift);
  vec3 c = mix(ink, irid, tint * (1.0 - richMask));
  c = mix(c, vec3(1.0), 0.4 * crest * uDark * (1.0 - richMask));
  float sh = clamp(uSheen * crest * richMask, 0.0, 1.0);
  vec3 lit = mix(mix(c, irid, 0.5), vec3(1.0) - (vec3(1.0) - c) * (vec3(1.0) - irid), uDark);
  c = mix(c, lit, sh);
  outColor = vec4(c * col.a, col.a);
}
`;
function compileProgram(gl) {
    const shaders = [];
    const make = (type, src) => {
        const sh = gl.createShader(type);
        if (!sh)
            return null;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        shaders.push(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
            return null;
        return sh;
    };
    const vs = make(gl.VERTEX_SHADER, VERT_SRC);
    const fs = vs ? make(gl.FRAGMENT_SHADER, FRAG_SRC) : null;
    const program = vs && fs ? gl.createProgram() : null;
    if (!vs || !fs || !program) {
        for (const sh of shaders)
            gl.deleteShader(sh);
        return null;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        for (const sh of shaders)
            gl.deleteShader(sh);
        return null;
    }
    return { program, shaders };
}
function uploadTexture(gl, source) {
    const tex = gl.createTexture();
    if (!tex)
        return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    try {
        if (source)
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        else
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    }
    catch {
        gl.deleteTexture(tex);
        return null;
    }
    return tex;
}
/** Creates the transparent WebGL2 canvas and compiles the content shader, or returns null. */
function createGlSetup(doc, forced) {
    let canvas;
    let gl = null;
    try {
        canvas = doc.createElement("canvas");
        if (typeof canvas.getContext !== "function")
            return null;
        gl = canvas.getContext("webgl2", {
            alpha: true,
            premultipliedAlpha: true,
            antialias: false,
            depth: false,
            stencil: false,
            preserveDrawingBuffer: false,
            failIfMajorPerformanceCaveat: !forced,
        });
    }
    catch {
        return null;
    }
    if (!gl || typeof gl.createShader !== "function")
        return null;
    const compiled = compileProgram(gl);
    if (!compiled) {
        try {
            gl.getExtension?.("WEBGL_lose_context")?.loseContext();
        }
        catch {
            // ignore
        }
        return null;
    }
    return { canvas, gl, program: compiled.program, shaders: compiled.shaders };
}
function destroyGlSetup(setup, textures) {
    const { gl, canvas } = setup;
    try {
        for (const t of textures)
            if (t)
                gl.deleteTexture(t);
        gl.deleteProgram(setup.program);
        for (const sh of setup.shaders)
            gl.deleteShader(sh);
        gl.getExtension?.("WEBGL_lose_context")?.loseContext();
    }
    catch {
        // A lost context has nothing left to free.
    }
    try {
        canvas.remove();
    }
    catch {
        canvas.parentNode?.removeChild(canvas);
    }
}
/** Device-pixel-snapped raster frame covering the visible content extent. */
function rasterFrameFor(stageBox, extent, view, pad) {
    const innerHeight = finiteOr(view?.innerHeight, 0);
    let dpr = clamp(finiteOr(view?.devicePixelRatio, 1), 1, 2);
    let top = extent.y - pad;
    let bottom = extent.y + extent.h + pad;
    if (innerHeight > 0) {
        top = Math.max(top, -stageBox.y - VIEW_MARGIN_PX);
        bottom = Math.min(bottom, innerHeight - stageBox.y + VIEW_MARGIN_PX);
    }
    const left = extent.x - pad;
    const right = extent.x + extent.w + pad;
    if (!(bottom > top) || !(right > left))
        return null;
    const maxDim = Math.max(right - left, bottom - top);
    if (maxDim * dpr > MAX_CANVAS_PX)
        dpr = Math.max(0.5, MAX_CANVAS_PX / maxDim);
    // Snap the frame to device pixels so un-refracted texels map 1:1 (crisp text).
    const vx = Math.floor((stageBox.x + left) * dpr) / dpr;
    const vy = Math.floor((stageBox.y + top) * dpr) / dpr;
    const x = vx - stageBox.x;
    const y = vy - stageBox.y;
    const pw = Math.max(1, Math.ceil((right - x) * dpr));
    const ph = Math.max(1, Math.ceil((bottom - y) * dpr));
    return { x, y, w: pw / dpr, h: ph / dpr, dpr, pw, ph };
}
function createGlRenderer(ctx, layer, setup, frame, src, dst, domSprites, onLost) {
    const { gl, canvas, program } = setup;
    const P = SIRI_WAVE_PARAMS;
    canvas.width = frame.pw;
    canvas.height = frame.ph;
    canvas.setAttribute("class", "one-sw-gl");
    canvas.setAttribute("aria-hidden", "true");
    const cp = new Paint(canvas);
    cp.set("position", "absolute");
    cp.set("left", `${fmt(frame.x + ctx.offset.x, 3)}px`);
    cp.set("top", `${fmt(frame.y + ctx.offset.y, 3)}px`);
    cp.set("width", `${fmt(frame.w, 3)}px`);
    cp.set("height", `${fmt(frame.h, 3)}px`);
    cp.set("margin", "0");
    cp.set("display", "block");
    cp.set("pointer-events", "none");
    const texSrc = uploadTexture(gl, src?.canvas ?? null);
    const texDst = uploadTexture(gl, dst.canvas);
    if (!texSrc || !texDst) {
        for (const t of [texSrc, texDst])
            if (t)
                gl.deleteTexture(t);
        return null;
    }
    const loc = new Map();
    const u = (name) => {
        if (!loc.has(name))
            loc.set(name, gl.getUniformLocation(program, name));
        return loc.get(name) ?? null;
    };
    gl.useProgram(program);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, frame.pw, frame.ph);
    gl.uniform1i(u("uSrc"), 0);
    gl.uniform1i(u("uDst"), 1);
    gl.uniform2f(u("uSize"), frame.w, frame.h);
    gl.uniform1f(u("uDpr"), frame.dpr);
    gl.uniform2f(u("uOrigin"), ctx.field.ox - frame.x, ctx.field.oy - frame.y);
    gl.uniform1f(u("uAspect"), ctx.field.aspect);
    gl.uniform1f(u("uEMin"), ctx.field.eMin);
    gl.uniform1f(u("uERange"), ctx.field.eRange);
    gl.uniform1f(u("uCw"), ctx.field.cw);
    gl.uniform1f(u("uAmp"), P.refractPx * Math.min(ctx.gain, 1.25));
    gl.uniform1f(u("uAberr"), P.aberration);
    gl.uniform1f(u("uBlur"), P.blurPx);
    gl.uniform1f(u("uSettle"), P.pushPx);
    gl.uniform1f(u("uEmergeLead"), P.glideMin);
    gl.uniform1f(u("uSettleTrail"), P.glideMax);
    gl.uniform1f(u("uGlowWidth"), P.glowWidth);
    gl.uniform1f(u("uGlowRest"), P.glowRest);
    gl.uniform1f(u("uGlowPeak"), P.glowPeak);
    gl.uniform1f(u("uSrcTint"), tintFor(ctx.theme, "source"));
    gl.uniform1f(u("uDstTint"), tintFor(ctx.theme, "target"));
    gl.uniform1f(u("uWakeRest"), P.wakeLead);
    gl.uniform1f(u("uWakeLen"), P.wakeLength);
    gl.uniform1f(u("uDark"), ctx.theme === "dark" ? 1 : 0);
    gl.uniform1f(u("uField"), IRIDESCENT_FIELD_PX);
    gl.uniform1f(u("uSheen"), ctx.theme === "dark" ? P.sheenDark : P.sheenLight);
    const spec = new Float32Array(18);
    spectrumStops(ctx.theme).forEach((rgb, i) => spec.set(toOklab(rgb), i * 3));
    gl.uniform3fv(u("uSpec"), spec);
    const rich = [
        ...(src?.drawnRich ?? []).map(unit => ({ unit, side: 0 })),
        ...dst.drawnRich.map(unit => ({ unit, side: 1 })),
    ].slice(0, MAX_RICH_UNIFORMS);
    const rects = new Float32Array(MAX_RICH_UNIFORMS * 4);
    const radii = new Float32Array(MAX_RICH_UNIFORMS);
    const sides = new Float32Array(MAX_RICH_UNIFORMS);
    rich.forEach(({ unit, side }, i) => {
        const m = unit.mediaRect ?? unit.rect;
        rects.set([m.x - frame.x, m.y - frame.y, m.w, m.h], i * 4);
        radii[i] = radiusPx(unit.mediaRadius || unit.borderRadius || "0", m.w, m.h);
        sides[i] = side;
    });
    gl.uniform4fv(u("uRich"), rects);
    gl.uniform1fv(u("uRichR"), radii);
    gl.uniform1fv(u("uRichSide"), sides);
    gl.uniform1i(u("uRichCount"), rich.length);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texSrc);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, texDst);
    gl.clearColor(0, 0, 0, 0);
    const onContextLost = (event) => {
        try {
            event.preventDefault();
        }
        catch {
            // ignore
        }
        onLost();
    };
    try {
        canvas.addEventListener?.("webglcontextlost", onContextLost);
    }
    catch {
        // ignore
    }
    layer.appendChild(canvas);
    for (const sprite of domSprites)
        layer.appendChild(sprite.paint.el);
    layer.setAttribute("data-sw-units", String(1 + domSprites.length));
    const opts = frameOptions(ctx);
    const paint = (t) => {
        const tt = clamp01(t);
        gl.uniform1f(u("uFront"), computeSiriWaveFront(tt, ctx.speed));
        gl.uniform1f(u("uGate"), crestGate(tt));
        gl.uniform1f(u("uGlowBand"), glowBandAt(tt));
        gl.uniform1f(u("uGlowGate"), glowGate(tt));
        gl.uniform1f(u("uCool"), coolAt(tt));
        gl.uniform1f(u("uDone"), doneAt(tt));
        gl.uniform1f(u("uDrift"), tt * 0.35);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        for (const sprite of domSprites)
            paintRichSprite(sprite, tt, ctx, opts);
    };
    const destroy = () => {
        try {
            canvas.removeEventListener?.("webglcontextlost", onContextLost);
        }
        catch {
            // ignore
        }
        destroyGlSetup(setup, [texSrc, texDst]);
    };
    return { kind: "webgl2", paint, destroy };
}
// ---------------------------------------------------------------------------------------------
// Run registries (one transform per stage; anticipations end when a transform starts over them)
// ---------------------------------------------------------------------------------------------
const activeRuns = new WeakMap();
const activeAnticipations = new Set();
function cancelAnticipationsAround(stageEl) {
    for (const rec of [...activeAnticipations]) {
        if (rec.mountEl === stageEl || containsNode(rec.mountEl, stageEl) || containsNode(stageEl, rec.mountEl))
            rec.cancel();
    }
}
// ---------------------------------------------------------------------------------------------
// Runtime entry point 1: the content-only transform
// ---------------------------------------------------------------------------------------------
function settledHandle(onPhaseChange, onComplete, durationMs) {
    safeCall(onPhaseChange, "done");
    safeCall(onComplete);
    return { cancel: () => { }, settle: () => { }, finished: Promise.resolve("completed"), durationMs, renderer: "none" };
}
/**
 * Plays the content-only Siri Wave transform: the source content dissolves and the formatted
 * content materializes in place under one origin-anchored refractive wavefront. Never touches
 * `canvasEl`; every node mounts inside `stageEl` and is removed on completion.
 */
export function runSiriWaveTransform(options) {
    const stageEl = options.stageEl;
    const forward = options.direction !== "formatted-to-raw";
    const defaultDuration = forward ? SIRI_WAVE_DURATION_MS : SIRI_WAVE_REVERSE_DURATION_MS;
    const requested = options.durationMs;
    const durationMs = typeof requested === "number" && Number.isFinite(requested) && requested >= 0 ? requested : defaultDuration;
    const onPhaseChange = options.onPhaseChange;
    const onComplete = options.onComplete;
    if (stageEl) {
        activeRuns.get(stageEl)?.cancel();
        cancelAnticipationsAround(stageEl);
    }
    const doc = stageEl?.ownerDocument ?? null;
    if (!stageEl || !doc || !isConnected(stageEl) || durationMs <= 0 || typeof doc.createElement !== "function") {
        return settledHandle(onPhaseChange, onComplete, durationMs);
    }
    const view = viewOf(stageEl);
    const scheduler = options.scheduler ?? defaultScheduler(view);
    const rawEl = options.rawEl ?? null;
    const formattedEl = options.formattedEl ?? null;
    const rawVisible = isVisible(view, rawEl);
    const fmtVisible = isVisible(view, formattedEl);
    const split = rawVisible && fmtVisible && isSplitView(boxOf(rawEl), boxOf(formattedEl));
    // ---- Reduced motion: 160ms opacity crossfade, zero overlays ----
    const reduced = options.reducedMotion === true || prefersReducedMotion(stageEl);
    if (reduced) {
        const fade = runReducedMotionCrossfade({
            formattedEl: split && !forward ? null : formattedEl,
            rawEl: split ? null : rawEl,
            direction: forward ? "raw-to-formatted" : "formatted-to-raw",
            durationMs: Math.min(durationMs, SIRI_WAVE_REDUCED_MOTION_MS),
            scheduler: scheduler ?? undefined,
            onPhaseChange: phase => safeCall(onPhaseChange, phase),
            onComplete: () => safeCall(onComplete),
        });
        const record = { cancel: () => fade.cancel() };
        activeRuns.set(stageEl, record);
        void fade.finished.then(() => {
            if (activeRuns.get(stageEl) === record)
                activeRuns.delete(stageEl);
        });
        return { cancel: fade.cancel, settle: fade.settle, finished: fade.finished, durationMs: fade.durationMs, renderer: "crossfade" };
    }
    if (!scheduler)
        return settledHandle(onPhaseChange, onComplete, durationMs);
    // ---- Choose the tier (before measuring, so each tier extracts at its own granularity) ----
    const requestedRenderer = options.renderer ?? "auto";
    const forcedColors = mediaMatches(view, "(forced-colors: active)");
    let glSetup = null;
    if (requestedRenderer !== "dom" && !forcedColors)
        glSetup = createGlSetup(doc, requestedRenderer === "webgl2");
    // ---- Measure (before any write) ----
    const stageBox = boxOf(stageEl) ?? { x: 0, y: 0, w: 0, h: 0 };
    const blocks = options.formattedBlocks ?? [];
    const sourceEl = forward ? rawEl : formattedEl;
    const targetEl = forward ? formattedEl : rawEl;
    // In split view the visible raw pane stays live and untouched: only the formatted side moves.
    const sourceLive = split && sourceEl === rawEl;
    const extract = (fineGrained) => {
        const budget = fineGrained ? 100000 : options.maxWords;
        const rawOptions = { fallbackText: options.rawTranscript ?? "", maxWords: budget };
        // A hidden formatted element falls back to the typed block metadata (headings, lists, quotes).
        const fmtOptions = { blocks, maxWords: budget };
        try {
            const source = sourceLive || (split && !forward)
                ? null
                : extractContentUnits(sourceEl, stageBox, { ...(forward ? rawOptions : fmtOptions), idPrefix: "sw-src" });
            const dest = extractContentUnits(targetEl, stageBox, { ...(forward ? fmtOptions : rawOptions), idPrefix: "sw-dst" });
            return { source, dest };
        }
        catch {
            return null;
        }
    };
    let measured = extract(Boolean(glSetup));
    if (!measured) {
        if (glSetup)
            destroyGlSetup(glSetup, []);
        return settledHandle(onPhaseChange, onComplete, durationMs);
    }
    const handoff = options.handoff ?? null;
    const pressure = clamp01(finiteOr(options.pressure, finiteOr(handoff?.pressure, 0.5)));
    const speed = siriWaveFrontSpeed(pressure);
    const gain = siriWaveCrestGain(pressure, finiteOr(handoff?.anticipationProgress, 0));
    const theme = detectSiriWaveTheme(stageEl, options.theme);
    const offset = {
        x: -finiteOr(stageEl.clientLeft, 0) + finiteOr(stageEl.scrollLeft, 0),
        y: -finiteOr(stageEl.clientTop, 0) + finiteOr(stageEl.scrollTop, 0),
    };
    const innerHeight = finiteOr(view?.innerHeight, 0);
    const inView = (rect) => innerHeight <= 0 || (stageBox.y + rect.y + rect.h > -VIEW_MARGIN_PX && stageBox.y + rect.y < innerHeight + VIEW_MARGIN_PX);
    const extentOf = (m) => {
        const rects = [];
        for (const ext of [m.source, m.dest]) {
            if (!ext)
                continue;
            for (const w of ext.words)
                rects.push(w.rect);
            for (const mk of ext.markers)
                rects.push(mk.rect);
            for (const r of ext.rich)
                rects.push(r.rect);
        }
        return unionRects(rects);
    };
    let extent = extentOf(measured);
    if (!(extent.w > 0 && extent.h > 0)) {
        if (glSetup)
            destroyGlSetup(glSetup, []);
        return settledHandle(onPhaseChange, onComplete, durationMs);
    }
    const rtl = computedProp(view, stageEl, "direction") === "rtl";
    const originInput = options.origin ?? handoff?.origin ?? null;
    const origin = originInput
        ? resolveWaveOrigin(originInput, stageBox, stageBox.w)
        : { x: rtl ? extent.x + extent.w : extent.x + extent.w / 2, y: extent.y - 24 };
    const field = buildWaveField(origin, extent);
    const baseInk = parseColor(computedProp(view, targetEl ?? stageEl, "color"))?.rgb ?? null;
    const inkFallback = theme === "dark" ? DARK_INK_FALLBACK : LIGHT_INK_FALLBACK;
    const ctx = { doc, view, stageBox, theme, offset, baseInk, inkFallback, field, speed, gain, inView };
    // ---- Mount (all host writes go through the ledger or into our own layer) ----
    const ledger = createStyleLedger();
    const layer = makeNode(doc, "div", [SIRI_WAVE_LAYER_CLASS, options.layerClass ?? ""].join(" ").trim());
    const layerPaint = new Paint(layer);
    layer.setAttribute("aria-hidden", "true");
    layer.setAttribute("inert", "");
    layer.setAttribute("data-sw-theme", theme);
    layer.setAttribute("data-sw-direction", forward ? "raw-to-formatted" : "formatted-to-raw");
    layer.setAttribute("data-sw-split", split ? "true" : "false");
    layer.setAttribute("data-sw-phase", "prepare");
    layerPaint.set("position", "absolute");
    layerPaint.set("inset", "0");
    layerPaint.set("pointer-events", "none");
    layerPaint.set("overflow", "visible");
    const clip = columnClipPath(stageBox, extent, offset);
    if (clip)
        layerPaint.set("clip-path", clip);
    let state = "running";
    let finishRef = () => { };
    let renderer = null;
    if (glSetup) {
        const env = { doc, view, stageBox, range: null, inkFallback: rgbCss(baseInk ?? inkFallback) };
        try {
            env.range = typeof doc.createRange === "function" ? doc.createRange() : null;
        }
        catch {
            env.range = null;
        }
        const pad = Math.ceil(SIRI_WAVE_PARAMS.refractPx * 1.3 + SIRI_WAVE_PARAMS.blurPx * 2 + SIRI_WAVE_PARAMS.pushPx + 2);
        const frame = rasterFrameFor(stageBox, extent, view, pad);
        const src = frame && measured.source ? rasterizeContent(measured.source, sourceEl, frame, env, inView) : null;
        const dst = frame ? rasterizeContent(measured.dest, targetEl, frame, env, inView) : null;
        if (frame && dst && (src || !measured.source)) {
            const domSprites = [
                ...(src?.domRich ?? []).map(unit => buildRichSprite(ctx, "source", unit)),
                ...dst.domRich.map(unit => buildRichSprite(ctx, "target", unit)),
            ];
            try {
                renderer = createGlRenderer(ctx, layer, glSetup, frame, src, dst, domSprites, () => finishRef("completed"));
            }
            catch {
                // A driver that throws during setup falls back to the DOM tier.
                renderer = null;
            }
        }
        if (!renderer) {
            destroyGlSetup(glSetup, []);
            while (layer.firstChild)
                layer.removeChild(layer.firstChild);
            // Re-measure at the DOM tier's word budget.
            const coarse = extract(false);
            if (coarse) {
                measured = coarse;
                extent = extentOf(coarse);
            }
        }
    }
    if (!renderer)
        renderer = createDomRenderer(ctx, layer, measured.source, measured.dest, sourceEl, targetEl);
    if (!renderer) {
        // Nothing visible changes: never hide the content behind an empty timeline.
        return settledHandle(onPhaseChange, onComplete, durationMs);
    }
    layer.setAttribute("data-sw-renderer", renderer.kind);
    const position = computedProp(view, stageEl, "position");
    if (!position || position === "static")
        ledger.setStyle(stageEl, "position", "relative");
    // Split view keeps both panes on screen and never hides the raw pane: only a formatted target
    // waits underneath.
    const targetOpacity = targetEl?.style?.getPropertyValue?.("opacity") ?? "";
    const hideTarget = Boolean(targetEl) && !(split && targetEl === rawEl);
    if (hideTarget)
        ledger.setStyle(targetEl, "opacity", "0");
    const hasStackedSource = Boolean(sourceEl && sourceEl !== targetEl && !split && isVisible(view, sourceEl));
    // WebGL2 entry handoff: keep crisp DOM sourceEl visible at t=0 and fade the waking canvas over
    // it before refraction opens (gateOpen 0.10), eliminating the frame-0 font-smoothing weight pop.
    const entryHandoff = hasStackedSource && renderer.kind === "webgl2";
    if (hasStackedSource && !entryHandoff)
        ledger.setStyle(sourceEl, "opacity", "0");
    const activeRenderer = renderer;
    try {
        activeRenderer.paint(0);
    }
    catch {
        activeRenderer.destroy();
        ledger.restoreAll();
        return settledHandle(onPhaseChange, onComplete, durationMs);
    }
    if (entryHandoff)
        layerPaint.set("opacity", "0");
    stageEl.appendChild(layer);
    // ---- Lifecycle ----
    let frameHandle = null;
    let phaseIndex = -1;
    let entryHandedOff = !entryHandoff;
    let handedOff = false;
    const startedAt = scheduler.now();
    let resolveFinished = () => { };
    const finished = new Promise(resolve => {
        resolveFinished = resolve;
    });
    const emitThrough = (phase) => {
        const target = PHASE_ORDER.indexOf(phase);
        while (phaseIndex < target) {
            phaseIndex++;
            const p = PHASE_ORDER[phaseIndex];
            layerPaint.attr("data-sw-phase", p);
            if (p !== "done")
                safeCall(onPhaseChange, p);
        }
    };
    const listeners = [];
    const listen = (target, type, fn, capture = false) => {
        if (!target || typeof target.addEventListener !== "function")
            return;
        try {
            target.addEventListener(type, fn, capture);
            listeners.push(() => {
                try {
                    target.removeEventListener(type, fn, capture);
                }
                catch {
                    // ignore
                }
            });
        }
        catch {
            // ignore
        }
    };
    const finish = (kind) => {
        if (state !== "running")
            return;
        state = kind;
        if (frameHandle !== null) {
            try {
                scheduler.cancelFrame(frameHandle);
            }
            catch {
                // ignore
            }
            frameHandle = null;
        }
        for (const off of listeners.splice(0))
            off();
        activeRenderer.destroy();
        try {
            layer.remove();
        }
        catch {
            layer.parentNode?.removeChild(layer);
        }
        ledger.restoreAll();
        if (activeRuns.get(stageEl) === record)
            activeRuns.delete(stageEl);
        if (kind === "completed") {
            if (phaseIndex < PHASE_ORDER.length - 1) {
                phaseIndex = PHASE_ORDER.length - 1;
                safeCall(onPhaseChange, "done");
            }
            safeCall(onComplete);
        }
        resolveFinished(kind);
    };
    finishRef = finish;
    const paint = (t) => {
        const phase = computeSiriWavePhase(t * durationMs, durationMs).phase;
        if (phase !== "done")
            emitThrough(phase);
        try {
            activeRenderer.paint(t);
        }
        catch {
            // A renderer that fails mid-run hands the live content back at once.
            finish("completed");
            return;
        }
        if (entryHandoff && !entryHandedOff) {
            if (t >= SIRI_WAVE_PARAMS.entryEnd) {
                entryHandedOff = true;
                if (sourceEl)
                    ledger.setStyle(sourceEl, "opacity", "0");
                if (t < SIRI_WAVE_PARAMS.handoffStart)
                    layerPaint.set("opacity", "1");
            }
            else {
                layerPaint.set("opacity", fmt(smoothstep(0, SIRI_WAVE_PARAMS.entryEnd, t)));
            }
        }
        if (t >= SIRI_WAVE_PARAMS.handoffStart) {
            if (!handedOff && targetEl && hideTarget) {
                handedOff = true;
                // The real formatted content returns underneath; the layer fades off over it (no dip).
                ledger.setStyle(targetEl, "opacity", targetOpacity || null);
            }
            layerPaint.set("opacity", fmt(1 - smoothstep(SIRI_WAVE_PARAMS.handoffStart, 1, t)));
        }
    };
    const tick = () => {
        frameHandle = null;
        if (state !== "running")
            return;
        if (!isConnected(stageEl)) {
            finish("completed");
            return;
        }
        const t = clamp01((scheduler.now() - startedAt) / durationMs);
        paint(t);
        if (t >= 1) {
            finish("completed");
            return;
        }
        frameHandle = scheduler.requestFrame(tick);
    };
    const record = { cancel: () => finish("cancelled") };
    activeRuns.set(stageEl, record);
    if (options.settleOnPointerDown !== false) {
        listen(stageEl, "pointerdown", () => finish("completed"), true);
        listen(doc, "keydown", event => {
            if (event.key === "Escape")
                finish("completed");
        });
    }
    const initialWidth = stageBox.w;
    listen(view, "resize", () => {
        const box = boxOf(stageEl);
        if (box && Math.abs(box.w - initialWidth) > 1)
            finish("completed");
    });
    try {
        const mql = view?.matchMedia?.("(prefers-reduced-motion: reduce)");
        if (mql) {
            const onMotion = () => {
                if (mql.matches)
                    finish("completed");
            };
            if (typeof mql.addEventListener === "function")
                listen(mql, "change", onMotion);
            else if (typeof mql.addListener === "function") {
                ;
                mql.addListener(onMotion);
                listeners.push(() => mql.removeListener?.(onMotion));
            }
        }
    }
    catch {
        // ignore
    }
    emitThrough("prepare");
    if (state === "running")
        frameHandle = scheduler.requestFrame(tick);
    return {
        cancel: () => finish("cancelled"),
        settle: () => finish("completed"),
        finished,
        durationMs,
        renderer: activeRenderer.kind,
    };
}
/**
 * Starts the glyph-only anticipation: while the Format control is held, the target words take a
 * soft glyph-clipped iridescent breath that ripples out from the origin. No word moves, and
 * nothing on the container, the toolbar or the editor chrome changes. `release()` learns the tap
 * and returns a `SiriWaveHandoff` for `runSiriWaveTransform`.
 */
export function startSiriWaveAnticipation(options) {
    // The glaze mounts in stageEl only: never on canvasEl and never inside an editable tree, so
    // ProseMirror's DOM and the editor chrome stay untouched. Without stageEl only pressure is tracked.
    const mountEl = nonEditableMount(options.stageEl ?? null);
    const targetEl = options.targetEl ?? options.stageEl ?? null;
    const view = viewOf(mountEl);
    const scheduler = options.scheduler ?? defaultScheduler(view);
    const cal = options.calibration ?? sharedCalibration;
    const mode = options.mode === "ponder" ? "ponder" : "press";
    const origin = options.origin ?? null;
    const clock = () => (scheduler ? scheduler.now() : Date.now());
    const startedAt = clock();
    let lastSample = options.pointerEvent;
    let state = "running";
    let handoff = null;
    let frame = null;
    let layer = null;
    let words = [];
    let dirty = false;
    const ledger = createStyleLedger();
    const listeners = [];
    const holdSec = () => Math.max(0, clock() - startedAt) / 1000;
    const progress = () => 1 - Math.exp(-holdSec() / 0.14);
    const pressureNow = () => {
        const { radiusPt, force } = pointerMetrics(lastSample);
        return combineSiriWavePressSignal({ lengthSec: Math.max(holdSec(), SHORTEST_PRESS_SEC), radiusPt: radiusPt > 1 ? radiusPt : undefined, force: force >= 0 ? force : undefined }, cal);
    };
    for (const rec of [...activeAnticipations])
        if (mountEl && rec.mountEl === mountEl)
            rec.cancel();
    const reduced = options.reducedMotion === true || (mountEl ? prefersReducedMotion(mountEl) : false);
    const doc = mountEl?.ownerDocument ?? null;
    const theme = detectSiriWaveTheme(mountEl, options.theme);
    const removeLayer = () => {
        if (!layer)
            return;
        try {
            layer.remove();
        }
        catch {
            layer.parentNode?.removeChild(layer);
        }
        layer = null;
        words = [];
    };
    const build = () => {
        removeLayer();
        if (!mountEl || !doc || !targetEl || !isConnected(mountEl))
            return;
        const mountBox = boxOf(mountEl) ?? { x: 0, y: 0, w: 0, h: 0 };
        let units = [];
        try {
            units = extractContentUnits(targetEl, mountBox, { maxWords: 160, idPrefix: "sw-ant" }).words;
        }
        catch {
            units = [];
        }
        const scope = options.blockIds && options.blockIds.length > 0 ? new Set(options.blockIds) : null;
        if (scope)
            units = units.filter(w => scope.has(w.blockId));
        if (units.length === 0)
            return;
        const o = resolveWaveOrigin(origin, mountBox, mountBox.w);
        const fallbackOrigin = origin ? o : { x: 0, y: 0 };
        const metrics = normalizeWaveMetrics(units.map(w => {
            const c = rectCenter(w.rect);
            return computeWaveMetric(c.x, c.y, fallbackOrigin.x, fallbackOrigin.y);
        }));
        const offset = {
            x: -finiteOr(mountEl.clientLeft, 0) + finiteOr(mountEl.scrollLeft, 0),
            y: -finiteOr(mountEl.clientTop, 0) + finiteOr(mountEl.scrollTop, 0),
        };
        const position = computedProp(view, mountEl, "position");
        if (!position || position === "static")
            ledger.setStyle(mountEl, "position", "relative");
        const el = makeNode(doc, "div", `${SIRI_WAVE_LAYER_CLASS} is-anticipation`);
        el.setAttribute("aria-hidden", "true");
        el.setAttribute("inert", "");
        el.setAttribute("data-sw-theme", theme);
        el.setAttribute("data-sw-mode", mode);
        const lp = new Paint(el);
        lp.set("position", "absolute");
        lp.set("inset", "0");
        lp.set("pointer-events", "none");
        lp.set("overflow", "visible");
        words = units.map((unit, i) => {
            const paint = new Paint(makeNode(doc, "span", "one-sw-word is-glaze is-iridescent"));
            placeBox(paint, unit.rect, offset);
            paint.set("white-space", "pre");
            paint.set("font-family", unit.typography.fontFamily);
            paint.set("font-size", `${fmt(unit.typography.fontSize || 16, 2)}px`);
            paint.set("font-weight", unit.typography.fontWeight);
            paint.set("font-style", unit.typography.fontStyle);
            paint.set("letter-spacing", unit.typography.letterSpacing && unit.typography.letterSpacing !== "normal" ? unit.typography.letterSpacing : "");
            paint.set("word-spacing", unit.typography.wordSpacing && unit.typography.wordSpacing !== "normal" && unit.typography.wordSpacing !== "0px"
                ? unit.typography.wordSpacing
                : "");
            paint.set("font-variant-ligatures", unit.typography.fontVariantLigatures && unit.typography.fontVariantLigatures !== "normal"
                ? unit.typography.fontVariantLigatures
                : "");
            paint.set("line-height", `${fmt(Math.max(1, unit.rect.h), 2)}px`);
            paint.set("color", "transparent");
            paint.set("text-shadow", "none");
            paint.set("transform", "none");
            paint.attr("data-sw-text", unit.text);
            setText(paint.el, unit.text);
            const irid = new Paint(makeNode(doc, "span", "one-sw-irid"));
            irid.set("position", "absolute");
            irid.set("left", "0");
            irid.set("top", "0");
            irid.set("white-space", "pre");
            irid.set("background-image", spectrumGradient(theme));
            irid.set("background-size", `${IRIDESCENT_FIELD_PX}px 100%`);
            irid.set("background-repeat", "repeat-x");
            irid.set("-webkit-background-clip", "text");
            irid.set("background-clip", "text");
            irid.set("-webkit-text-fill-color", "transparent");
            irid.set("color", "transparent");
            irid.set("opacity", "0");
            setText(irid.el, unit.text);
            paint.el.appendChild(irid.el);
            el.appendChild(paint.el);
            return { paint, irid, waveS: metrics[i] ?? 0, layerX: unit.rect.x + offset.x };
        });
        mountEl.appendChild(el);
        layer = el;
    };
    const paintGlaze = () => {
        if (!layer)
            return;
        const holdMs = clock() - startedAt;
        const rise = progress();
        const p = pressureNow();
        const cycle = (holdMs / SIRI_WAVE_BREATH_CYCLE_MS) * Math.PI * 2;
        const breath = mode === "ponder" ? 0.5 - 0.5 * Math.cos(cycle) : 0.85 + 0.15 * Math.sin(cycle);
        // A soft breath, not a recolor: the spectrum tints the ink at most ~55% (45% while pondering).
        const peak = mode === "ponder" ? 0.45 : (0.3 + 0.25 * p) * (theme === "light" ? 0.85 : 1);
        const intensity = (mode === "ponder" ? Math.min(1, rise * 3) : rise) * breath * peak;
        for (const w of words) {
            const ripple = 0.72 + 0.28 * Math.cos(Math.PI * 2 * (w.waveS * 1.2 - holdMs / SIRI_WAVE_BREATH_CYCLE_MS));
            const op = intensity * ripple;
            w.irid.set("opacity", op > 0.004 ? fmt(op) : "0");
            w.irid.set("background-position", `${fmt(-w.layerX + (holdMs / 1000) * 90 + w.waveS * 140, 1)}px 0`);
        }
    };
    const stopFrames = () => {
        if (frame !== null && scheduler) {
            try {
                scheduler.cancelFrame(frame);
            }
            catch {
                // ignore
            }
        }
        frame = null;
    };
    const teardown = () => {
        stopFrames();
        for (const off of listeners.splice(0))
            off();
        removeLayer();
        ledger.restoreAll();
        activeAnticipations.delete(record);
    };
    const tick = () => {
        frame = null;
        if (state !== "running")
            return;
        if (mountEl && !isConnected(mountEl)) {
            teardown();
            return;
        }
        if (dirty) {
            dirty = false;
            build();
        }
        paintGlaze();
        if (scheduler)
            frame = scheduler.requestFrame(tick);
    };
    const cancel = () => {
        if (state !== "running")
            return;
        state = "cancelled";
        teardown();
    };
    const record = { mountEl: (mountEl ?? {}), cancel };
    if (mountEl)
        activeAnticipations.add(record);
    if (!reduced && mountEl) {
        build();
        paintGlaze();
        const invalidate = () => {
            dirty = true;
        };
        if (view && typeof view.addEventListener === "function") {
            view.addEventListener("resize", invalidate);
            listeners.push(() => view.removeEventListener?.("resize", invalidate));
        }
        if (mode === "ponder" && typeof mountEl.addEventListener === "function") {
            mountEl.addEventListener("input", invalidate);
            listeners.push(() => mountEl.removeEventListener?.("input", invalidate));
        }
        if (scheduler)
            frame = scheduler.requestFrame(tick);
    }
    return {
        update(sample) {
            if (state !== "running" || !sample)
                return;
            lastSample = { ...lastSample, ...sample };
        },
        release() {
            if (handoff)
                return handoff;
            const lengthSec = holdSec();
            const pressure = pressureNow();
            const anticipationProgress = progress();
            if (state === "running") {
                state = "released";
                const { radiusPt } = pointerMetrics(lastSample);
                const learned = updateSiriWavePressCalibration(cal, lengthSec, radiusPt > 1 ? radiusPt : undefined);
                Object.assign(cal, learned);
                if (cal === sharedCalibration)
                    sharedCalibration = cal;
                teardown();
            }
            handoff = {
                pressure,
                holdDurationMs: Math.round(lengthSec * 1000),
                origin: origin ?? { x: 0, y: 0 },
                preCapturedRawCanvas: null,
                anticipationProgress,
            };
            return handoff;
        },
        cancel,
        get pressure() {
            return handoff ? handoff.pressure : pressureNow();
        },
        get anticipationProgress() {
            return handoff ? handoff.anticipationProgress : progress();
        },
    };
}
