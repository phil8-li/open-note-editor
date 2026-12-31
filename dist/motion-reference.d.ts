/**
 * Pure TypeScript reference evaluators for Auto Format transitions (noise, timing, curves,
 * press calibration, OKLab spectrum, and exact CPU pixel-shader evaluators matching GLSL/Metal).
 *
 * Used by cross-platform parity tests and picture comparison (`scripts/motion-picture-parity.mjs`).
 * Never imported by `./core` so the core bundle size budget is unaffected.
 * Zero DOM, React, or runtime imports.
 */
export type MotionTheme = "light" | "dark";
export type MotionDirection = "raw-to-formatted" | "formatted-to-raw";
export type MotionRGB = readonly [number, number, number];
export type MotionImageBuffer = {
    width: number;
    height: number;
    /** Premultiplied-alpha RGBA bytes, row-major top-to-bottom. */
    data: Uint8Array;
};
export type InkLineBand = {
    bandX: number;
    bandY: number;
    bandW: number;
    bandH: number;
    destX: number;
    destY: number;
    destW: number;
    destH: number;
    startMs: number;
    spanMs: number;
    amount: number;
    leadMs: number;
    bulletX: number;
    bulletY: number;
    hasBullet: boolean;
    holdMs: number;
};
export type InkRenderParams = {
    frameX: number;
    frameY: number;
    scale: number;
    timeMs: number;
    seed: number;
    theme: MotionTheme;
    inkRgb: MotionRGB;
    gain: number;
    lines: readonly InkLineBand[];
};
export type SiriWaveRenderParams = {
    scale: number;
    t: number;
    theme: MotionTheme;
    originX: number;
    originY: number;
    eMin: number;
    eRange: number;
    crestWidth: number;
    gain: number;
    speed: number;
};
export type BlueprintLineBand = {
    x: number;
    y: number;
    w: number;
    h: number;
    normY: number;
    isPromotedHeading: boolean;
};
export type BlueprintRenderParams = {
    scale: number;
    t: number;
    theme: MotionTheme;
    lines: readonly BlueprintLineBand[];
};
export type PressCalibration = {
    radiusMean: number;
    radiusSpread: number;
    radiusCount: number;
    lengthMean: number;
    lengthSpread: number;
    lengthCount: number;
};
export declare function clamp(v: number, lo: number, hi: number): number;
export declare function clamp01(v: number): number;
export declare function lerp(a: number, b: number, t: number): number;
export declare function span(t: number, start: number, end: number): number;
export declare function smoothstep(edge0: number, edge1: number, x: number): number;
export declare function fract(x: number): number;
export declare function easeInOutSine(x: number): number;
export declare function hexToRgb01(hex: string): MotionRGB;
export declare function srgbToLinear(c: number): number;
export declare function linearToSrgb(c: number): number;
export declare function srgbToOklab(rgb: MotionRGB): MotionRGB;
export declare function oklabToSrgb(lab: MotionRGB): MotionRGB;
export declare function shouldSkipFirstFrame(elapsedMs: number): boolean;
export declare function seedOffset(seed: number): readonly [number, number];
export declare function hashCell(cx: number, cy: number): number;
export declare function motionGrain(px: number, py: number, ox: number, oy: number): number;
export declare function motionNoise(px: number, py: number, ox: number, oy: number): number;
export declare function createPressCalibration(): PressCalibration;
export declare function updatePressCalibration(cal: PressCalibration, lengthSec: number, radiusPt?: number): PressCalibration;
export declare function combinePressSignal(cal: PressCalibration, lengthSec: number, radiusPt?: number, force?: number): number;
export declare function pressRiseProgress(elapsedMs: number): number;
export declare function inkLineTiming(distance: number, width: number, heading: boolean, rtl: boolean): {
    startMs: number;
    spanMs: number;
    leadMs: number;
};
export declare function inkPressureGain(pressure: number): number;
export declare function inkGlideProgress(elapsedMs: number): number;
export declare function siriWaveFrontSpeed(pressure: number): number;
export declare function siriWaveCrestGain(pressure: number, anticipation?: number): number;
export declare function siriWaveFront(t: number, speed?: number): number;
export declare function siriWaveSpectrum(theme: MotionTheme, u: number): MotionRGB;
export declare function siriWaveUnitFrame(waveS: number, t: number, speed?: number, gain?: number, crestWidth?: number): {
    front: number;
    d: number;
    gate: number;
    lens: number;
    crest: number;
    done: number;
    cool: number;
    morph: number;
    dissolve: number;
    emerge: number;
    pushPx: number;
    blurPx: number;
    wake: number;
    glow: number;
    fringe: number;
};
export declare function cubicBezier(t: number, x1: number, y1: number, x2: number, y2: number): number;
export declare function blueprintLineState(t: number, normY: number, isPromotedHeading: boolean): {
    sourceOpacity: number;
    reveal: number;
    revealOpacity: number;
    wireOpacity: number;
    outlineOpacity: number;
    tint: number;
};
export declare function renderInkReference(before: MotionImageBuffer, after: MotionImageBuffer, params: InkRenderParams): MotionImageBuffer;
export declare function renderSiriWaveReference(before: MotionImageBuffer, after: MotionImageBuffer, params: SiriWaveRenderParams): MotionImageBuffer;
export declare function renderBlueprintReference(before: MotionImageBuffer, after: MotionImageBuffer, params: BlueprintRenderParams): MotionImageBuffer;
