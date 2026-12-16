/**
 * Distortion Waves (legacy alias of "siri-wave") for @phil8-li/open-note-editor.
 *
 * The full-surface WebGL2 / Canvas2D renderer, its perimeter rim, fallback band and container
 * canvas were removed: they painted over the whole editor surface. `runWavesTransform` and
 * `startWavesAnticipation` now delegate to the content-only Siri Wave engine
 * (`./siri-wave-transition.ts`). Its single signed-distance wavefront keeps the Waves signature:
 * liquid-glass refraction, 5-tap spectral dispersion and soft crest blur, rendered on a
 * transparent WebGL2 canvas that samples only the transforming content (words, markers, rich
 * media) and writes `vec4(0.0)` on every background pixel. The raw content dissolves and the
 * formatted content materializes in place; nothing flies sideways. Nothing is appended to or
 * styled on `canvasEl`.
 *
 * Kept for callers of `./waves` (all pure, no DOM writes):
 * - Contract types (`FormatTransition*`, `Waves*`, `WaveFront*`, `PressCalibration`).
 * - OKLab color science (`srgbToOklab`, `oklabToSrgb`), palettes and the 5-tap spectral kernel.
 * - Self-calibrating tap pressure (`createPressCalibration`, `updatePressCalibration`,
 *   `combinePressSignal`, `scaleStyleByPressure`, `resolveWaveStyle`), now backed by the Siri
 *   Wave implementation.
 * - Single-SDF kinematics (`computeWaveScale`, `computeWaveDurationSec`, `computeWaveFront`,
 *   `evaluateWaveField`) and `detectWavesLightMode`.
 * - The taint-free Canvas2D surface rasterizer `rasterizeSurfaceToCanvas` (returns a detached
 *   canvas; it never mounts anything).
 * Timing constants report the Siri Wave values (980 / 680 / 160ms). `waveType`, `palette` and
 * pre-captured canvases are accepted and ignored by the transform.
 *
 * Zero React, design-system or icon imports. SSR safe.
 *
 * MIT licensed. Original implementation for @phil8-li/open-note-editor.
 */
export type FormatTransitionDirection = "raw-to-formatted" | "formatted-to-raw";
export type FormatTransitionPhase = "prepare" | "active" | "reveal" | "settle" | "done";
export type FormatTransitionBlockType = "heading" | "paragraph" | "bulletListItem" | "numberedListItem" | "checkListItem" | "quote";
export type FormatTransitionBlock = {
    id: string;
    type: FormatTransitionBlockType;
    level?: 2 | 3;
    checked?: boolean;
    text: string;
    sourceSpan?: {
        start: number;
        end: number;
        rawText: string;
    };
};
export type FormatTransitionScheduler = {
    now: () => number;
    requestFrame: (callback: (time: number) => void) => unknown;
    cancelFrame: (handle: unknown) => void;
};
export type FormatTransitionOrigin = {
    /** Coordinates in viewport space (default) or stage-relative space. */
    x: number;
    y: number;
    /** Optional triggering control bounds (used for pill/arc launch geometry in Waves). */
    width?: number;
    height?: number;
    coordinateSpace?: "viewport" | "stage";
};
export type FormatTransitionHandle = {
    /** Stops immediately, restores all snapshotted inline styles/attributes, removes mounted layers, resolves finished with "cancelled". Idempotent. */
    cancel: () => void;
    /** Jumps to settled state, restores all snapshotted inline styles/attributes, removes mounted layers, fires onComplete once, resolves finished with "completed". Idempotent. */
    settle: () => void;
    readonly finished: Promise<"completed" | "cancelled">;
};
export type WavesType = "vertical" | "horizontal" | "center";
export type WavesPaletteName = "colorful" | "mono" | "ocean" | "green";
export type WavesPaletteDef = {
    readonly colors: ReadonlyArray<readonly [number, number, number]>;
    readonly ahead: readonly [number, number, number];
    readonly behind: readonly [number, number, number];
    readonly lightHairlineZero?: boolean;
};
export type WavesPointerSample = {
    pressure?: number;
    width?: number;
    height?: number;
    pointerType?: string;
    clientX?: number;
    clientY?: number;
};
export type WavesHandoff = {
    pressure: number;
    holdDurationMs: number;
    origin: FormatTransitionOrigin;
    preCapturedRawCanvas?: HTMLCanvasElement | null;
    anticipationProgress: number;
};
export type PressCalibration = {
    radiusMean: number;
    radiusSpread: number;
    radiusCount: number;
    lengthMean: number;
    lengthSpread: number;
    lengthCount: number;
};
export type PressSignal = {
    lengthSec: number;
    radiusPt?: number;
    force?: number;
};
export type WaveStyleParams = {
    anticipation: number;
    travel: number;
    returnSpeed: number;
    linger: number;
    rimFade: number;
    hairlineLinger: number;
    hairlineFade: number;
    pull: number;
    inhale: number;
    launchGap: number;
    gatherGlow: number;
    gatherDots: number;
    orientation: number;
    amplitude: number;
    lensWidth: number;
    aberration: number;
    swell: number;
    blur: number;
    blurAhead: number;
    blurBehind: number;
    lead: number;
    tail: number;
    strength: number;
    rimWidth: number;
    rimUnevenness: number;
    rimStrength: number;
    rimSoftness: number;
    rimPulse: number;
    hairlineWidth: number;
    hairlineOpacity: number;
    hairlineWhite: number;
    particleCount: number;
    particleSize: number;
    particleReach: number;
    particleFlight: number;
    particleGap: number;
    particleLife: number;
    particleSpread: number;
    pressureResponse: number;
    pressureTiming: number;
    pressureDepth: number;
    pressureStrength: number;
};
export type WaveSourceRect = {
    x: number;
    y: number;
    w: number;
    h: number;
};
export type WaveFrontParams = {
    vw: number;
    vh: number;
    sourceRect?: WaveSourceRect;
    focus?: {
        x: number;
        y: number;
    } | null;
    waveType?: WavesType;
    style?: Partial<WaveStyleParams>;
    pressure?: number;
    light?: boolean;
    palette?: WavesPaletteName;
};
export type WaveFrontState = {
    ox: number;
    oy: number;
    spine: number;
    radius: number;
    squash: number;
    time: number;
    energy: number;
    swell: number;
    width: number;
    height: number;
    gravity: number;
    glow: number;
    clearRadius: number;
    rim: number;
    tilt: number;
    ring: number;
    hold: number;
    launched: number;
    hairClearRadius: number;
    hasCleared: boolean;
    durationSec: number;
    t: number;
    sinceLaunch: number;
    gathered: number;
    x: number;
    moved: number;
    startRadius: number;
    reach: number;
    crossed: number;
};
export type WaveFieldSample = {
    d: number;
    nx: number;
    ny: number;
    qx: number;
    qy: number;
    rawX: number;
    rawY: number;
    g: number;
    held: number;
};
export type RasterizeSurfaceOptions = {
    width?: number;
    height?: number;
    dpr?: number;
    background?: string;
    skipSelector?: string;
    fallbackText?: {
        text: string;
        rect: {
            x: number;
            y: number;
            w: number;
            h: number;
        };
        sourceEl?: HTMLElement;
    };
    hideElements?: ReadonlyArray<Element | null | undefined>;
    forceVisibleElements?: ReadonlyArray<Element | null | undefined>;
    theme?: "light" | "dark";
};
export type WavesAnticipationOptions = {
    /** Accepted for compatibility; never styled or mounted on. */
    canvasEl: HTMLElement;
    /** Hosts the word glaze (for example `.one-body`). Without it only pressure is tracked. */
    stageEl?: HTMLElement;
    /** Root whose words breathe. Defaults to stageEl. */
    targetEl?: HTMLElement;
    /** Limit the breath to these block ids (floating block pill). */
    blockIds?: readonly string[];
    origin: FormatTransitionOrigin;
    pointerEvent?: WavesPointerSample;
    waveType?: WavesType;
    palette?: WavesPaletteName;
    theme?: "light" | "dark";
    reducedMotion?: boolean;
    scheduler?: FormatTransitionScheduler;
    calibration?: PressCalibration;
};
export type WavesAnticipationHandle = {
    update: (pointerEvent: WavesPointerSample) => void;
    release: () => WavesHandoff;
    cancel: () => void;
    readonly pressure: number;
    readonly anticipationProgress: number;
};
export type WavesTransitionOptions = {
    stageEl: HTMLElement;
    rawEl: HTMLElement;
    formattedEl: HTMLElement;
    rawTranscript: string;
    formattedBlocks: readonly FormatTransitionBlock[];
    detectedLanguages?: readonly ("en" | "zh")[];
    direction?: FormatTransitionDirection;
    durationMs?: number;
    reducedMotion?: boolean;
    settleOnPointerDown?: boolean;
    scheduler?: FormatTransitionScheduler;
    onPhaseChange?: (phase: FormatTransitionPhase) => void;
    onComplete?: () => void;
    /** Accepted for compatibility; never styled or mounted on. */
    canvasEl?: HTMLElement;
    origin?: FormatTransitionOrigin;
    pressure?: number;
    theme?: "light" | "dark";
    /** Ignored (content-only wavefront). */
    waveType?: WavesType;
    palette?: WavesPaletteName;
    handoff?: WavesHandoff;
    preCapturedRawCanvas?: HTMLCanvasElement | null;
    preCapturedFormattedCanvas?: HTMLCanvasElement | null;
};
/** `runWavesTransform` delegates to Siri Wave, so these report the Siri Wave timings. */
export declare const WAVES_DURATION_MS = 980;
export declare const WAVES_REVERSE_DURATION_MS = 680;
export declare const WAVES_REDUCED_MOTION_MS = 160;
/** Legacy content-swap window around the crest (pure helpers only). */
export declare const WAVES_HANDOVER_MS = 120;
/** 5-tap continuous spectral dispersion kernel whose R, G, B column sums each equal 1.000. */
export declare const WAVES_SPECTRUM_WEIGHTS: readonly (readonly [number, number, number])[];
export declare const WAVES_PALETTES: Record<WavesPaletteName, {
    dark: WavesPaletteDef;
    light: WavesPaletteDef;
}>;
/** Converts sRGB channels (in [0, 1]; also normalizes [0, 255] if any channel > 1) to OKLab [L, a, b]. */
export declare function srgbToOklab(r: number, g: number, b: number): [number, number, number];
/** Converts OKLab [L, a, b] back to clamped sRGB channels in [0, 1]. */
export declare function oklabToSrgb(L: number, a: number, b: number): [number, number, number];
export declare function createPressCalibration(): PressCalibration;
/** Updates log-space EWMA baseline from clean taps (0.02s < length < 0.80s), ignoring drags/holds. */
export declare function updatePressCalibration(cal: PressCalibration, lengthSec: number, radiusPt?: number): PressCalibration;
/** Fuses hold length, touch contact radius, and hardware force into normalized [0, 1] (0.5 = usual). */
export declare function combinePressSignal(signal: PressSignal, cal: PressCalibration): number;
/** Scales anticipation pace (1.8^-x), pull depth (1.6^x), and wave power (1.5^x) around pressure = 0.5. */
export declare function scaleStyleByPressure(pressure: number, response?: number): {
    pace: number;
    depth: number;
    power: number;
};
/** Resolves effective wave style parameters after pressure scaling and 6-part Light Mode optimization. */
export declare function resolveWaveStyle(options: {
    waveType?: WavesType;
    pressure?: number;
    light?: boolean;
    palette?: WavesPaletteName;
    overrides?: Partial<WaveStyleParams>;
}): WaveStyleParams;
/** Converts CSS container dimensions into normalized wave points calibrated to a 393x852 viewport. */
export declare function computeWaveScale(w: number, h: number): {
    k: number;
    vw: number;
    vh: number;
};
export declare function computeWaveDurationSec(s: WaveStyleParams): number;
/** Evaluates the exact single-SDF WaveFront kinematic state at normalized progress `p` in [0, 1]. */
export declare function computeWaveFront(p: number, params: WaveFrontParams): WaveFrontState;
/** Evaluates signed distance `d`, outward unit normal `(nx, ny)`, and center `held` mask at wave point `(px, py)`. */
export declare function evaluateWaveField(px: number, py: number, front: WaveFrontState): WaveFieldSample;
/** Detects whether the wave surface is light mode (returns true) or dark mode (false). */
export declare function detectWavesLightMode(el: HTMLElement | null | undefined, override?: "light" | "dark"): boolean;
/**
 * Rasterizes `rootEl` (surface chrome, borders, hairlines, inline SVG icons, checkboxes,
 * list markers, and exact wrapped DOM text lines) onto a 100% taint-free offscreen 2D canvas.
 * Guaranteed never to throw `SecurityError` when uploaded via `gl.texImage2D`.
 */
export declare function rasterizeSurfaceToCanvas(rootEl: HTMLElement, options?: RasterizeSurfaceOptions): HTMLCanvasElement | null;
/**
 * Glyph-only tap-pressure anticipation (delegates to `startSiriWaveAnticipation`): the words inside
 * `stageEl` take a soft glyph-clipped iridescent breath while the control is held. No word moves;
 * no layer on `canvasEl`, no rim, no container blur or warp.
 */
export declare function startWavesAnticipation(options: WavesAnticipationOptions): WavesAnticipationHandle;
/**
 * Plays the Waves transformation through the content-only Siri Wave engine (layer also carries
 * `.one-waves-layer`): an in-place refractive crest swap on the content pixels only. Zero
 * container overlay: no full-surface canvas, rim or band.
 */
export declare function runWavesTransform(options: WavesTransitionOptions): FormatTransitionHandle;
