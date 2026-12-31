/**
 * Pure TypeScript reference evaluators for Auto Format transitions (noise, timing, curves,
 * press calibration, OKLab spectrum, and exact CPU pixel-shader evaluators matching GLSL/Metal).
 *
 * Used by cross-platform parity tests and picture comparison (`scripts/motion-picture-parity.mjs`).
 * Never imported by `./core` so the core bundle size budget is unaffected.
 * Zero DOM, React, or runtime imports.
 */

import * as S from "./motion-spec.ts"

export type MotionTheme = "light" | "dark"
export type MotionDirection = "raw-to-formatted" | "formatted-to-raw"
export type MotionRGB = readonly [number, number, number] // [0, 1] sRGB

export type MotionImageBuffer = {
  width: number
  height: number
  /** Premultiplied-alpha RGBA bytes, row-major top-to-bottom. */
  data: Uint8Array
}

export type InkLineBand = {
  bandX: number
  bandY: number
  bandW: number
  bandH: number
  destX: number
  destY: number
  destW: number
  destH: number
  startMs: number
  spanMs: number
  amount: number // 1 for heading, INK_LIST for list, INK_PARAGRAPH for paragraph
  leadMs: number // negative for RTL
  bulletX: number
  bulletY: number
  hasBullet: boolean
  holdMs: number
}

export type InkRenderParams = {
  frameX: number
  frameY: number
  scale: number
  timeMs: number
  seed: number
  theme: MotionTheme
  inkRgb: MotionRGB
  gain: number
  lines: readonly InkLineBand[]
}

export type SiriWaveRenderParams = {
  scale: number
  t: number
  theme: MotionTheme
  originX: number
  originY: number
  eMin: number
  eRange: number
  crestWidth: number
  gain: number
  speed: number
}

export type BlueprintLineBand = {
  x: number
  y: number
  w: number
  h: number
  normY: number
  isPromotedHeading: boolean
}

export type BlueprintRenderParams = {
  scale: number
  t: number
  theme: MotionTheme
  lines: readonly BlueprintLineBand[]
}

export type PressCalibration = {
  radiusMean: number
  radiusSpread: number
  radiusCount: number
  lengthMean: number
  lengthSpread: number
  lengthCount: number
}

// ---------------------------------------------------------------------------
// Math & color helpers
// ---------------------------------------------------------------------------

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0
  return v >= 1 ? 1 : v
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export function span(t: number, start: number, end: number): number {
  if (end <= start) return t >= end ? 1 : 0
  return clamp01((t - start) / (end - start))
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0
  if (Math.abs(denom) < 1e-12) return x < edge0 ? 0 : 1
  const t = clamp01((x - edge0) / denom)
  return t * t * (3 - 2 * t)
}

export function fract(x: number): number {
  return x - Math.floor(x)
}

export function easeInOutSine(x: number): number {
  return 0.5 - 0.5 * Math.cos(Math.PI * clamp01(x))
}

export function hexToRgb01(hex: string): MotionRGB {
  const n = parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

export function srgbToLinear(c: number): number {
  const x = clamp01(c)
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
}

export function linearToSrgb(c: number): number {
  const x = clamp01(c)
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055
}

export function srgbToOklab(rgb: MotionRGB): MotionRGB {
  const r = srgbToLinear(rgb[0])
  const g = srgbToLinear(rgb[1])
  const b = srgbToLinear(rgb[2])
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

export function oklabToSrgb(lab: MotionRGB): MotionRGB {
  const [L, a, b] = lab
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]
}

export function shouldSkipFirstFrame(elapsedMs: number): boolean {
  return !Number.isFinite(elapsedMs) || elapsedMs >= S.MOTION_FIRST_FRAME_SKIP_MS
}

// ---------------------------------------------------------------------------
// Shared integer-hash noise (bit-identical across JS, GLSL, Swift, Metal)
// ---------------------------------------------------------------------------

export function seedOffset(seed: number): readonly [number, number] {
  const u = seed >>> 0
  return [u & 65535, u >>> 16]
}

export function hashCell(cx: number, cy: number): number {
  let v = (Math.imul(cx | 0, S.MOTION_HASH_MUL_X) ^ Math.imul(cy | 0, S.MOTION_HASH_MUL_Y)) >>> 0
  v = Math.imul(v ^ (v >>> 16), S.MOTION_HASH_MIX) >>> 0
  return ((v ^ (v >>> 13)) & S.MOTION_HASH_MASK) >>> 0
}

export function motionGrain(px: number, py: number, ox: number, oy: number): number {
  const cx = Math.floor(px + ox) | 0
  const cy = Math.floor(py + oy) | 0
  return hashCell(cx, cy) / S.MOTION_HASH_MASK
}

export function motionNoise(px: number, py: number, ox: number, oy: number): number {
  const bx = Math.floor(px)
  const by = Math.floor(py)
  const fx = smoothstep(0, 1, px - bx)
  const fy = smoothstep(0, 1, py - by)
  const a = lerp(motionGrain(bx, by, ox, oy), motionGrain(bx + 1, by, ox, oy), fx)
  const c = lerp(motionGrain(bx, by + 1, ox, oy), motionGrain(bx + 1, by + 1, ox, oy), fx)
  return lerp(a, c, fy)
}

// ---------------------------------------------------------------------------
// Press calibration (log-space EWMA)
// ---------------------------------------------------------------------------

export function createPressCalibration(): PressCalibration {
  return {
    radiusMean: Math.log(S.PRESS_TYPICAL_RADIUS_PT),
    radiusSpread: S.PRESS_RADIUS_SPREAD_INIT,
    radiusCount: 0,
    lengthMean: Math.log(S.PRESS_TYPICAL_LENGTH_SEC),
    lengthSpread: S.PRESS_LENGTH_SPREAD_INIT,
    lengthCount: 0,
  }
}

function updateLogEwma(mean: number, spread: number, count: number, sample: number, lo: number, hi: number): [number, number, number] {
  const n = count + 1
  const a = Math.max(1 / (n + S.PRESS_EWMA_ALPHA_OFFSET), S.PRESS_EWMA_ALPHA_MIN)
  const d = sample - mean
  const variance = (1 - a) * (spread * spread + a * d * d)
  return [mean + a * d, clamp(Math.sqrt(Math.max(variance, 0)), lo, hi), n]
}

export function updatePressCalibration(cal: PressCalibration, lengthSec: number, radiusPt?: number): PressCalibration {
  if (!Number.isFinite(lengthSec) || lengthSec <= S.PRESS_CLEAN_TAP_MIN_SEC || lengthSec >= S.PRESS_CLEAN_TAP_MAX_SEC) {
    return { ...cal }
  }
  const [lengthMean, lengthSpread, lengthCount] = updateLogEwma(
    cal.lengthMean,
    cal.lengthSpread,
    cal.lengthCount,
    Math.log(Math.max(lengthSec, S.PRESS_SHORTEST_SEC)),
    S.PRESS_LENGTH_SPREAD_MIN,
    S.PRESS_LENGTH_SPREAD_MAX,
  )
  let { radiusMean, radiusSpread, radiusCount } = cal
  if (typeof radiusPt === "number" && Number.isFinite(radiusPt) && radiusPt > 1) {
    ;[radiusMean, radiusSpread, radiusCount] = updateLogEwma(
      radiusMean,
      radiusSpread,
      radiusCount,
      Math.log(radiusPt),
      S.PRESS_RADIUS_SPREAD_MIN,
      S.PRESS_RADIUS_SPREAD_MAX,
    )
  }
  return { radiusMean, radiusSpread, radiusCount, lengthMean, lengthSpread, lengthCount }
}

export function combinePressSignal(
  cal: PressCalibration,
  lengthSec: number,
  radiusPt?: number,
  force?: number,
): number {
  const squash = (z: number) => 0.5 + 0.5 * Math.tanh(S.PRESS_SQUASH_GAIN * z)
  const length = Number.isFinite(lengthSec) ? Math.max(lengthSec, S.PRESS_SHORTEST_SEC) : S.PRESS_TYPICAL_LENGTH_SEC
  const longScore = squash((Math.log(length) - cal.lengthMean) / Math.max(cal.lengthSpread, 0.05))
  const bigScore = typeof radiusPt === "number" && Number.isFinite(radiusPt) && radiusPt > 1
    ? squash((Math.log(radiusPt) - cal.radiusMean) / Math.max(cal.radiusSpread, 0.05))
    : -1
  const firmScore = typeof force === "number" && Number.isFinite(force) && force >= 0
    ? 1 - Math.exp(-4 * force)
    : -1
  if (firmScore >= 0 && bigScore >= 0) return clamp01(0.45 * firmScore + 0.35 * bigScore + 0.2 * longScore)
  if (firmScore >= 0) return clamp01(0.65 * firmScore + 0.35 * longScore)
  if (bigScore >= 0) return clamp01(0.6 * bigScore + 0.4 * longScore)
  return clamp01(longScore)
}

export function pressRiseProgress(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0
  return smoothstep(0, S.MOTION_PRESS_RISE_MS, elapsedMs)
}

// ---------------------------------------------------------------------------
// Ink evaluators
// ---------------------------------------------------------------------------

export function inkLineTiming(distance: number, width: number, heading: boolean, rtl: boolean) {
  const spanMs = heading ? S.INK_HEADING_SPAN : S.INK_TEXT_SPAN
  const startMs = S.INK_FIRST_LINE + S.INK_STAGGER * distance * (1 - S.INK_ACCELERATION * (1 - distance))
  const lead = Math.min(S.INK_LEAD_MS, (spanMs * S.INK_LEAD_PX) / Math.max(1, width))
  return { startMs, spanMs, leadMs: rtl ? -lead : lead }
}

export function inkPressureGain(pressure: number): number {
  return S.INK_PRESSURE_MIN + S.INK_PRESSURE_GAIN * clamp01(pressure)
}

export function inkGlideProgress(elapsedMs: number): number {
  const u = clamp01(elapsedMs / S.INK_GLIDE_MS)
  return 1 - Math.pow(1 - u, S.INK_GLIDE_POWER)
}

// ---------------------------------------------------------------------------
// Siri Wave evaluators
// ---------------------------------------------------------------------------

const SW_LIGHT_LAB = [
  S.SIRI_WAVE_SPECTRUM_LIGHT_0, S.SIRI_WAVE_SPECTRUM_LIGHT_1, S.SIRI_WAVE_SPECTRUM_LIGHT_2,
  S.SIRI_WAVE_SPECTRUM_LIGHT_3, S.SIRI_WAVE_SPECTRUM_LIGHT_4, S.SIRI_WAVE_SPECTRUM_LIGHT_5,
].map(h => srgbToOklab(hexToRgb01(h)))

const SW_DARK_LAB = [
  S.SIRI_WAVE_SPECTRUM_DARK_0, S.SIRI_WAVE_SPECTRUM_DARK_1, S.SIRI_WAVE_SPECTRUM_DARK_2,
  S.SIRI_WAVE_SPECTRUM_DARK_3, S.SIRI_WAVE_SPECTRUM_DARK_4, S.SIRI_WAVE_SPECTRUM_DARK_5,
].map(h => srgbToOklab(hexToRgb01(h)))

export function siriWaveFrontSpeed(pressure: number): number {
  return lerp(S.SIRI_WAVE_SPEED_MIN, S.SIRI_WAVE_SPEED_MAX, clamp01(pressure))
}

export function siriWaveCrestGain(pressure: number, anticipation = 0): number {
  return (0.85 + 0.3 * clamp01(pressure)) * (1 + 0.12 * clamp01(anticipation))
}

export function siriWaveFront(t: number, speed = 1): number {
  const k = Math.max(0.1, speed)
  const u = clamp01(((clamp01(t) - S.SIRI_WAVE_FRONT_DELAY) * k) / S.SIRI_WAVE_FRONT_SPAN)
  const eased = (1 - S.SIRI_WAVE_FRONT_EASE) * u + S.SIRI_WAVE_FRONT_EASE * easeInOutSine(u)
  return S.SIRI_WAVE_FRONT_START + S.SIRI_WAVE_FRONT_RANGE * eased
}

export function siriWaveSpectrum(theme: MotionTheme, u: number): MotionRGB {
  const stops = theme === "dark" ? SW_DARK_LAB : SW_LIGHT_LAB
  const x = fract(u) * 6
  const i = Math.floor(x) % 6
  const j = i >= 5 ? 0 : i + 1
  let f = fract(x)
  f = f * f * (3 - 2 * f)
  return oklabToSrgb([
    lerp(stops[i][0], stops[j][0], f),
    lerp(stops[i][1], stops[j][1], f),
    lerp(stops[i][2], stops[j][2], f),
  ])
}

export function siriWaveUnitFrame(waveS: number, t: number, speed = 1, gain = 1, crestWidth = S.SIRI_WAVE_CREST_WIDTH) {
  const cw = clamp(crestWidth, 0.02, 0.3)
  const s = clamp01(waveS)
  const tt = clamp01(t)
  const front = siriWaveFront(tt, speed)
  const d = s - front
  const x = -d
  const gate = smoothstep(S.SIRI_WAVE_GATE_OPEN, S.SIRI_WAVE_GATE_FULL, tt) * (1 - smoothstep(S.SIRI_WAVE_GATE_FADE, S.SIRI_WAVE_GATE_CLOSED, tt))
  const lw = cw * (d >= 0 ? S.SIRI_WAVE_LEAD_FACTOR : S.SIRI_WAVE_TRAIL_FACTOR)
  const lens = Math.exp(-((d / lw) ** 2)) * gate
  const crest = Math.exp(-((d / cw) ** 2)) * gate
  const done = smoothstep(S.SIRI_WAVE_DONE_START, S.SIRI_WAVE_HANDOFF_START, tt)
  const cool = 1 - smoothstep(S.SIRI_WAVE_COOL_START, S.SIRI_WAVE_COOL_END, tt)
  const morph = Math.max(smoothstep(-cw, cw, x), done)
  const dissolve = Math.min(1 - smoothstep(-cw, cw * S.SIRI_WAVE_GLIDE_MIN, x), 1 - done)
  const emerge = Math.max(smoothstep(-cw * S.SIRI_WAVE_GLIDE_MIN, cw, x), done)
  const rise = Math.max(smoothstep(-cw * S.SIRI_WAVE_GLIDE_MIN, cw * S.SIRI_WAVE_GLIDE_MAX, x), done)
  let pushPx = S.SIRI_WAVE_PUSH_PX * (1 - rise)
  if (pushPx < 0.01) pushPx = 0
  let blurPx = S.SIRI_WAVE_BLUR_PX * Math.exp(-((d / (cw * 0.9)) ** 2)) * gate
  if (blurPx < 0.02) blurPx = 0
  let wake = emerge * (S.SIRI_WAVE_WAKE_LEAD + (1 - S.SIRI_WAVE_WAKE_LEAD) * Math.exp(-Math.max(0, x) / S.SIRI_WAVE_WAKE_LENGTH)) * cool
  if (wake < 0.004) wake = 0
  const band = S.SIRI_WAVE_GLOW_FROM + (S.SIRI_WAVE_GLOW_TO - S.SIRI_WAVE_GLOW_FROM) * easeInOutSine(tt / S.SIRI_WAVE_GLOW_SPAN)
  const glowRise = smoothstep(-0.1, 0.25, band - s)
  const gd = (s - band) / S.SIRI_WAVE_GLOW_WIDTH
  const glowGate = smoothstep(0, 0.03, tt)
  let glow = Math.min(1, S.SIRI_WAVE_GLOW_REST * glowRise + Math.exp(-(gd * gd)) * S.SIRI_WAVE_GLOW_PEAK) * glowGate * cool
  if (glow < 0.004) glow = 0
  const fringe = Math.exp(-((d / (cw * 0.7)) ** 2)) * gate * Math.min(gain, 1.2)
  return { front, d, gate, lens, crest, done, cool, morph, dissolve, emerge, pushPx, blurPx, wake, glow, fringe: fringe < 0.03 ? 0 : fringe }
}

// ---------------------------------------------------------------------------
// Blueprint evaluators
// ---------------------------------------------------------------------------

export function cubicBezier(t: number, x1: number, y1: number, x2: number, y2: number): number {
  if (!(t > 0)) return 0
  if (t >= 1) return 1
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sampleX = (s: number) => ((ax * s + bx) * s + cx) * s
  const sampleY = (s: number) => ((ay * s + by) * s + cy) * s
  const slopeX = (s: number) => (3 * ax * s + 2 * bx) * s + cx
  let s = t
  for (let i = 0; i < 8; i++) {
    const err = sampleX(s) - t
    if (Math.abs(err) < 1e-6) return sampleY(s)
    const sl = slopeX(s)
    if (Math.abs(sl) < 1e-6) break
    s -= err / sl
    if (s < 0 || s > 1) break
  }
  let lo = 0
  let hi = 1
  s = t
  for (let i = 0; i < 40; i++) {
    const x = sampleX(s)
    if (Math.abs(x - t) < 1e-6) break
    if (x < t) lo = s
    else hi = s
    s = (lo + hi) * 0.5
  }
  return sampleY(s)
}

export function blueprintLineState(t: number, normY: number, isPromotedHeading: boolean) {
  const f = clamp01(t)
  const easeReveal = (u: number) => cubicBezier(u, ...S.BLUEPRINT_EASE_REVEAL)
  const sourceFade = Math.pow(span(f, S.BLUEPRINT_SOURCE_FADE_START, S.BLUEPRINT_SOURCE_FADE_END), S.BLUEPRINT_SOURCE_FADE_POWER)
  const sourceOpacity = 1 - sourceFade
  const reveal = easeReveal(span(f, S.BLUEPRINT_REVEAL_START, S.BLUEPRINT_SETTLED))
  const revealOpacity = f < S.BLUEPRINT_REVEAL_START ? 0 : easeReveal(span(f, S.BLUEPRINT_REVEAL_START, S.BLUEPRINT_REVEAL_START + 0.05))
  const wireResolveStart = S.BLUEPRINT_WIRE_RESOLVE_BASE + normY * S.BLUEPRINT_WIRE_RESOLVE_STAGGER
  const wireFadeIn = easeReveal(span(f, 0, 0.22))
  const wireFadeOut = 1 - easeReveal(span(f, wireResolveStart, wireResolveStart + S.BLUEPRINT_WIRE_RESOLVE_SPAN))
  const outlineResolveStart = S.BLUEPRINT_OUTLINE_RESOLVE_BASE + normY * S.BLUEPRINT_OUTLINE_RESOLVE_STAGGER
  const outlineStart = S.BLUEPRINT_OUTLINE_START_BASE + normY * S.BLUEPRINT_OUTLINE_START_STAGGER
  const outlineOpacity = isPromotedHeading
    ? easeReveal(span(f, outlineStart, outlineStart + S.BLUEPRINT_OUTLINE_FADE_IN_SPAN)) * (1 - easeReveal(span(f, outlineResolveStart, outlineResolveStart + S.BLUEPRINT_OUTLINE_RESOLVE_SPAN))) * 0.92
    : 0
  const tint = f < S.BLUEPRINT_REVEAL_START ? 0 : (1 - easeReveal(span(f, S.BLUEPRINT_REVEAL_START + 0.02, S.BLUEPRINT_SETTLED))) * S.BLUEPRINT_TINT_PEAK
  return { sourceOpacity, reveal, revealOpacity, wireOpacity: wireFadeIn * wireFadeOut * 0.86, outlineOpacity, tint }
}

// ---------------------------------------------------------------------------
// Bilinear texture sampler (GL_LINEAR + GL_CLAMP_TO_EDGE)
// ---------------------------------------------------------------------------

function sampleBilinear(img: MotionImageBuffer, u: number, v: number): [number, number, number, number] {
  const { width, height, data } = img
  const cu = clamp01(u)
  const cv = clamp01(v)
  const fx = cu * width - 0.5
  const fy = cv * height - 0.5
  const x0 = clamp(Math.floor(fx), 0, width - 1)
  const y0 = clamp(Math.floor(fy), 0, height - 1)
  const x1 = clamp(x0 + 1, 0, width - 1)
  const y1 = clamp(y0 + 1, 0, height - 1)
  const tx = clamp01(fx - x0)
  const ty = clamp01(fy - y0)
  const i00 = (y0 * width + x0) * 4
  const i10 = (y0 * width + x1) * 4
  const i01 = (y1 * width + x0) * 4
  const i11 = (y1 * width + x1) * 4
  const w00 = (1 - tx) * (1 - ty)
  const w10 = tx * (1 - ty)
  const w01 = (1 - tx) * ty
  const w11 = tx * ty
  return [
    (data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11) / 255,
    (data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11) / 255,
    (data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11) / 255,
    (data[i00 + 3] * w00 + data[i10 + 3] * w10 + data[i01 + 3] * w01 + data[i11 + 3] * w11) / 255,
  ]
}

function sampleAlpha(img: MotionImageBuffer, u: number, v: number): number {
  return sampleBilinear(img, u, v)[3]
}

function toByte(v: number): number {
  return Math.round(clamp01(v) * 255)
}

// ---------------------------------------------------------------------------
// CPU Shader Reference 1: `ink` (1:1 with src/ink-shader.ts)
// ---------------------------------------------------------------------------

export function renderInkReference(before: MotionImageBuffer, after: MotionImageBuffer, params: InkRenderParams): MotionImageBuffer {
  const { width, height } = after
  const frameW = width / params.scale
  const frameH = height / params.scale
  const out = new Uint8Array(width * height * 4)
  const [ox, oy] = seedOffset(params.seed)
  const darkness = params.theme === "dark" ? 1 : 0
  const [ir, ig, ib] = params.inkRgb
  const cov = (px: number, py: number) => sampleAlpha(after, px / frameW, py / frameH)

  for (const line of params.lines) {
    const ix0 = Math.max(0, Math.floor((line.bandX - params.frameX) * params.scale))
    const iy0 = Math.max(0, Math.floor((line.bandY - params.frameY) * params.scale))
    const ix1 = Math.min(width, Math.ceil((line.bandX + line.bandW - params.frameX) * params.scale))
    const iy1 = Math.min(height, Math.ceil((line.bandY + line.bandH - params.frameY) * params.scale))
    const heading = line.amount === 1
    for (let iy = iy0; iy < iy1; iy++) {
      const pageY = params.frameY + (iy + 0.5) / params.scale
      const localY = pageY - line.destY
      const uvY = pageY - params.frameY
      for (let ix = ix0; ix < ix1; ix++) {
        const pageX = params.frameX + (ix + 0.5) / params.scale
        const localX = pageX - line.destX
        const uvX = pageX - params.frameX
        const dist = line.leadMs < 0 ? line.destW - localX : localX
        const x = clamp01(dist / line.destW)
        const sweep = params.timeMs - line.startMs - x * line.spanMs
        let a: number
        if (sweep < S.INK_SWEEP_BEFORE_MS) {
          a = sampleAlpha(before, uvX / frameW, uvY / frameH)
        } else if (sweep > S.INK_SWEEP_AFTER_MS) {
          a = cov(uvX, uvY)
        } else {
          const drop = line.hasBullet && localX < -1
          const amount = drop ? S.INK_DROP_AMOUNT : line.amount
          const f = motionGrain(pageX * S.INK_GRAIN_SCALE_X, pageY * S.INK_GRAIN_SCALE_Y, ox, oy)
          const pool = motionNoise(pageX * S.INK_POOL_SCALE_X, pageY * S.INK_POOL_SCALE_Y, ox, oy)
          const ripple = motionNoise(pageX * S.INK_RIPPLE_SCALE, pageY * S.INK_RIPPLE_SCALE, ox, oy) - 0.5
          const age = sweep - (S.INK_RIPPLE_AMP * ripple + S.INK_POOL_AMP * (pool - 0.5))
          const lift = smoothstep(S.INK_LIFT_IN_START, S.INK_LIFT_IN_END, age) * (1 - smoothstep(S.INK_LIFT_OUT_START, S.INK_LIFT_OUT_END, age))
          const wet = smoothstep(S.INK_WET_IN_START, S.INK_WET_IN_END, age) * (1 - smoothstep(S.INK_WET_OUT_START, S.INK_WET_OUT_END, age))
          const dy = S.INK_BEND * amount * params.gain * (wet - S.INK_LIFT_BEND_RATIO * lift)
          let oldInk = sampleAlpha(before, uvX / frameW, (uvY + dy) / frameH)
          const dry = smoothstep(
            S.INK_DRY_EDGE_0,
            S.INK_DRY_EDGE_1,
            S.INK_DRY_GRAIN_WEIGHT * motionGrain(pageX * S.INK_DRY_GRAIN_SCALE_X, pageY * S.INK_DRY_GRAIN_SCALE_Y, ox, oy) + S.INK_DRY_FINE_WEIGHT * f,
          )
          oldInk *= 1 - lift * amount * (S.INK_DRY_BASE + S.INK_DRY_GAIN * dry)
          const px = uvX
          const py = uvY + dy
          const c = cov(px, py)
          const pinch = 1 - smoothstep(S.INK_PINCH_START, S.INK_PINCH_END, age)
          const reach = (heading ? S.INK_HEADING_REACH : S.INK_BODY_REACH)
            * lerp(S.INK_REACH_MIN, S.INK_REACH_MAX, S.INK_REACH_FINE_WEIGHT * f + S.INK_REACH_POOL_WEIGHT * pool)
            * lerp(1, S.INK_REACH_DARK_SCALE, darkness)
          const r = lerp(reach, heading ? S.INK_PINCH_HEADING_RADIUS : S.INK_PINCH_BODY_RADIUS, pinch)
          const t0 = cov(px + r, py)
          const t1 = cov(px - r, py)
          const t2 = cov(px, py + r)
          const t3 = cov(px, py - r)
          const inner = Math.min(t0, t1, t2, t3)
          const outer = Math.max(t0, t1, t2, t3)
          const core = lerp(c, inner, pinch * amount * S.INK_PINCH_STRENGTH)
          const ring = (outer - c) * lerp(S.INK_RING_MIN, S.INK_RING_MAX, pool) * wet * amount * params.gain
          const fresh = core * (1 - wet * amount * (S.INK_INTERIOR_LIGHTEN_BASE + S.INK_INTERIOR_LIGHTEN_DRY * dry)) + ring
          const cross = age + S.INK_CROSS_GRAIN_AMP * (f - 0.5)
          const hold = line.holdMs
          a = oldInk * (1 - smoothstep(-S.INK_CROSS_EDGE_MS, hold, cross)) + fresh * smoothstep(-hold, S.INK_CROSS_EDGE_MS, cross)
          if (hold === S.INK_HOLD_SAME_MS) a = c + ring
          if (drop) {
            const ddx = pageX - line.bulletX
            const ddy = pageY - line.bulletY
            const d = Math.hypot(ddx, ddy)
            const ball = (1 - smoothstep(S.INK_DROP_RADIUS_INNER, S.INK_DROP_RADIUS_OUTER, d))
              * smoothstep(S.INK_DROP_IN_START, S.INK_DROP_IN_END, age)
              * (1 - smoothstep(S.INK_DROP_OUT_START, S.INK_DROP_OUT_END, age))
            a = Math.max(a, ball)
          }
          if (heading && localX >= 0 && localX < line.destW) {
            const absLead = Math.abs(line.leadMs)
            const hair = smoothstep(-absLead, 1 - absLead, sweep) * (1 - smoothstep(S.INK_HAIR_OUT_START, S.INK_HAIR_OUT_END, sweep))
            const edge = 1 - smoothstep(S.INK_HAIR_EDGE_INNER, S.INK_HAIR_EDGE_OUTER, Math.abs(line.destH - 0.5 - localY))
            a = Math.max(a, hair * edge * (S.INK_HAIR_ALPHA_BASE + S.INK_HAIR_ALPHA_GRAIN * f))
          }
        }
        a = clamp01(a)
        const idx = (iy * width + ix) * 4
        out[idx] = toByte(ir * a)
        out[idx + 1] = toByte(ig * a)
        out[idx + 2] = toByte(ib * a)
        out[idx + 3] = toByte(a)
      }
    }
  }
  return { width, height, data: out }
}

// ---------------------------------------------------------------------------
// CPU Shader Reference 2: `siri-wave` (1:1 with src/siri-wave-transition.ts)
// ---------------------------------------------------------------------------

const DISPERSION: readonly MotionRGB[] = [
  [0.571, 0.0, 0.0],
  [0.343, 0.206, 0.0],
  [0.086, 0.588, 0.086],
  [0.0, 0.206, 0.343],
  [0.0, 0.0, 0.571],
]

export function renderSiriWaveReference(before: MotionImageBuffer, after: MotionImageBuffer, params: SiriWaveRenderParams): MotionImageBuffer {
  const { width, height } = after
  const sizeX = width / params.scale
  const sizeY = height / params.scale
  const out = new Uint8Array(width * height * 4)
  const tt = clamp01(params.t)
  const uFront = siriWaveFront(tt, params.speed)
  const uGate = smoothstep(S.SIRI_WAVE_GATE_OPEN, S.SIRI_WAVE_GATE_FULL, tt) * (1 - smoothstep(S.SIRI_WAVE_GATE_FADE, S.SIRI_WAVE_GATE_CLOSED, tt))
  const uGlowBand = S.SIRI_WAVE_GLOW_FROM + (S.SIRI_WAVE_GLOW_TO - S.SIRI_WAVE_GLOW_FROM) * easeInOutSine(tt / S.SIRI_WAVE_GLOW_SPAN)
  const uGlowGate = smoothstep(0, 0.03, tt)
  const uCool = 1 - smoothstep(S.SIRI_WAVE_COOL_START, S.SIRI_WAVE_COOL_END, tt)
  const uDone = smoothstep(S.SIRI_WAVE_DONE_START, S.SIRI_WAVE_HANDOFF_START, tt)
  const uDrift = tt * S.SIRI_WAVE_DRIFT_SCALE
  const uDark = params.theme === "dark" ? 1 : 0
  const uSrcTint = params.theme === "dark" ? S.SIRI_WAVE_TINT_SRC_DARK : S.SIRI_WAVE_TINT_SRC_LIGHT
  const uDstTint = params.theme === "dark" ? S.SIRI_WAVE_TINT_DST_DARK : S.SIRI_WAVE_TINT_DST_LIGHT
  const uAmp = S.SIRI_WAVE_REFRACT_PX * Math.min(params.gain, 1.25)
  const uCw = params.crestWidth

  const tap = (tex: MotionImageBuffer, px: number, py: number) => sampleBilinear(tex, px / sizeX, py / sizeY)
  const softTap = (tex: MotionImageBuffer, px: number, py: number, r: number): [number, number, number, number] => {
    if (r < 0.3) return tap(tex, px, py)
    const k = r * 0.7071
    const c = tap(tex, px, py)
    const c1 = tap(tex, px + r, py), c2 = tap(tex, px - r, py), c3 = tap(tex, px, py + r), c4 = tap(tex, px, py - r)
    const d1 = tap(tex, px + k, py + k), d2 = tap(tex, px - k, py + k), d3 = tap(tex, px + k, py - k), d4 = tap(tex, px - k, py - k)
    return [
      c[0] * 0.36 + (c1[0] + c2[0] + c3[0] + c4[0]) * 0.12 + (d1[0] + d2[0] + d3[0] + d4[0]) * 0.04,
      c[1] * 0.36 + (c1[1] + c2[1] + c3[1] + c4[1]) * 0.12 + (d1[1] + d2[1] + d3[1] + d4[1]) * 0.04,
      c[2] * 0.36 + (c1[2] + c2[2] + c3[2] + c4[2]) * 0.12 + (d1[2] + d2[2] + d3[2] + d4[2]) * 0.04,
      c[3] * 0.36 + (c1[3] + c2[3] + c3[3] + c4[3]) * 0.12 + (d1[3] + d2[3] + d3[3] + d4[3]) * 0.04,
    ]
  }
  const refracted = (tex: MotionImageBuffer, px: number, py: number, sx: number, sy: number, r: number): [number, number, number, number] => {
    const s2 = sx * sx + sy * sy
    if (s2 < 0.0625 && r < 0.3) return tap(tex, px, py)
    if (s2 < 0.0625) return softTap(tex, px, py, r)
    let rr = 0, gg = 0, bb = 0, ar = 0, ag = 0, ab = 0
    for (let i = 0; i < 5; i++) {
      const f = i * 0.5 - 1
      const c = softTap(tex, px + sx * f, py + sy * f, r)
      const w = DISPERSION[i]
      rr += c[0] * w[0]; gg += c[1] * w[1]; bb += c[2] * w[2]
      ar += c[3] * w[0]; ag += c[3] * w[1]; ab += c[3] * w[2]
    }
    return [rr, gg, bb, Math.max(ar, ag, ab)]
  }

  for (let iy = 0; iy < height; iy++) {
    const py = (iy + 0.5) / params.scale
    const relY = py - params.originY
    for (let ix = 0; ix < width; ix++) {
      const px = (ix + 0.5) / params.scale
      const relX = px - params.originX
      const qx = relX / S.SIRI_WAVE_ASPECT
      const qy = relY
      const e = Math.hypot(qx, qy)
      const s = (e - params.eMin) / params.eRange
      let nx = 0, ny = 1
      if (e > 0.5) {
        const vx = qx / S.SIRI_WAVE_ASPECT
        const vl = Math.hypot(vx, qy)
        nx = vx / vl
        ny = qy / vl
      }
      const d = s - uFront
      const x = -d
      const lw = uCw * (d >= 0 ? S.SIRI_WAVE_LEAD_FACTOR : S.SIRI_WAVE_TRAIL_FACTOR)
      const lens = Math.exp(-(d * d) / (lw * lw)) * uGate
      const crest = Math.exp(-(d * d) / (uCw * uCw)) * uGate
      const dispX = nx * uAmp * lens
      const dispY = ny * uAmp * lens
      const splitX = dispX * S.SIRI_WAVE_ABERRATION
      const splitY = dispY * S.SIRI_WAVE_ABERRATION
      const blurR = S.SIRI_WAVE_BLUR_PX * Math.exp(-(d * d) / (0.81 * uCw * uCw)) * uGate
      const m = Math.max(smoothstep(-uCw, uCw, x), uDone)
      const rise = Math.max(smoothstep(-S.SIRI_WAVE_GLIDE_MIN * uCw, S.SIRI_WAVE_GLIDE_MAX * uCw, x), uDone)
      const settleY = S.SIRI_WAVE_PUSH_PX * (1 - rise)
      const dissolve = Math.min(1 - smoothstep(-uCw, S.SIRI_WAVE_GLIDE_MIN * uCw, x), 1 - uDone)
      const emerge = Math.max(smoothstep(-S.SIRI_WAVE_GLIDE_MIN * uCw, uCw, x), uDone)
      const src = m < 0.999 && dissolve > 0.0005 ? refracted(before, px - dispX, py - dispY, splitX, splitY, blurR) : [0, 0, 0, 0]
      const dst = m > 0.001 && emerge > 0.0005 ? refracted(after, px - dispX, py - dispY - settleY, splitX, splitY, blurR) : [0, 0, 0, 0]
      if (Math.max(src[3], dst[3]) < 0.0019) continue
      const colR = src[0] * dissolve + dst[0] * emerge
      const colG = src[1] * dissolve + dst[1] * emerge
      const colB = src[2] * dissolve + dst[2] * emerge
      const colA = src[3] * dissolve + dst[3] * emerge
      if (colA < 0.0019) continue
      const inkR = colR / colA, inkG = colG / colA, inkB = colB / colA
      const glowRise = smoothstep(-0.1, 0.25, uGlowBand - s)
      const gd = (s - uGlowBand) / S.SIRI_WAVE_GLOW_WIDTH
      const glow = Math.min(1, S.SIRI_WAVE_GLOW_REST * glowRise + Math.exp(-(gd * gd)) * S.SIRI_WAVE_GLOW_PEAK) * uGlowGate * uCool
      const wake = emerge * (S.SIRI_WAVE_WAKE_LEAD + (1 - S.SIRI_WAVE_WAKE_LEAD) * Math.exp(-Math.max(0, x) / S.SIRI_WAVE_WAKE_LENGTH)) * uCool
      const wS = src[3] * dissolve
      const wD = dst[3] * emerge
      const share = wD / Math.max(wS + wD, 1e-4)
      const tint = clamp01(lerp(glow * uSrcTint, wake * uDstTint, share))
      const irid = siriWaveSpectrum(params.theme, (px / S.SIRI_WAVE_FIELD_PX) * 0.9 + s * 0.35 + uDrift)
      let cr = lerp(inkR, irid[0], tint)
      let cg = lerp(inkG, irid[1], tint)
      let cb = lerp(inkB, irid[2], tint)
      const liftW = 0.4 * crest * uDark
      cr = lerp(cr, 1, liftW)
      cg = lerp(cg, 1, liftW)
      cb = lerp(cb, 1, liftW)
      const idx = (iy * width + ix) * 4
      out[idx] = toByte(cr * colA)
      out[idx + 1] = toByte(cg * colA)
      out[idx + 2] = toByte(cb * colA)
      out[idx + 3] = toByte(colA)
    }
  }
  return { width, height, data: out }
}

// ---------------------------------------------------------------------------
// CPU Shader Reference 3: `blueprint`
// ---------------------------------------------------------------------------

export function renderBlueprintReference(before: MotionImageBuffer, after: MotionImageBuffer, params: BlueprintRenderParams): MotionImageBuffer {
  const { width, height } = after
  const sizeX = width / params.scale
  const sizeY = height / params.scale
  const out = new Uint8Array(width * height * 4)
  const bpInk = hexToRgb01(params.theme === "dark" ? S.BLUEPRINT_INK_DARK : S.BLUEPRINT_INK_LIGHT)
  const global = blueprintLineState(params.t, 0.5, false)
  const feather = sizeY * S.BLUEPRINT_FEATHER_RATIO
  const edgeY = global.reveal < 0.995 ? sizeY * (1 + S.BLUEPRINT_FEATHER_RATIO) * global.reveal : sizeY + feather + 1
  const dashOffset = -14 * clamp01(params.t)

  for (let iy = 0; iy < height; iy++) {
    const py = (iy + 0.5) / params.scale
    const mask = global.reveal >= 0.995 ? 1 : 1 - smoothstep(edgeY - feather, edgeY, py)
    for (let ix = 0; ix < width; ix++) {
      const px = (ix + 0.5) / params.scale
      const src = sampleBilinear(before, px / sizeX, py / sizeY)
      const dst = sampleBilinear(after, px / sizeX, py / sizeY)
      const sa = src[3] * global.sourceOpacity
      const da = dst[3] * global.revealOpacity * mask
      const srcTint = (1 - global.sourceOpacity) * 0.45
      const sr = src[3] > 1e-4 ? lerp(src[0] / src[3], bpInk[0], srcTint) : 0
      const sg = src[3] > 1e-4 ? lerp(src[1] / src[3], bpInk[1], srcTint) : 0
      const sb = src[3] > 1e-4 ? lerp(src[2] / src[3], bpInk[2], srcTint) : 0
      const dr = dst[3] > 1e-4 ? lerp(dst[0] / dst[3], bpInk[0], global.tint) : 0
      const dg = dst[3] > 1e-4 ? lerp(dst[1] / dst[3], bpInk[1], global.tint) : 0
      const db = dst[3] > 1e-4 ? lerp(dst[2] / dst[3], bpInk[2], global.tint) : 0
      let r = sr * sa + dr * da * (1 - sa)
      let g = sg * sa + dg * da * (1 - sa)
      let b = sb * sa + db * da * (1 - sa)
      let a = sa + da * (1 - sa)

      // Dotted construction wire + dotted heading glyph outline overlay.
      let wireA = 0
      for (const line of params.lines) {
        if (px < line.x || px > line.x + line.w) continue
        const st = blueprintLineState(params.t, line.normY, line.isPromotedHeading)
        if (st.wireOpacity > 0.001) {
          const midY = line.y + line.h * 0.5
          const dy = Math.abs(py - midY)
          if (dy <= S.BLUEPRINT_WIRE_STROKE_PX * 0.75 + 0.5) {
            const phase = fract((px - line.x - dashOffset) / S.BLUEPRINT_WIRE_DASH_GAP_PX) * S.BLUEPRINT_WIRE_DASH_GAP_PX
            const dx = Math.min(phase, S.BLUEPRINT_WIRE_DASH_GAP_PX - phase)
            const dist = Math.hypot(dx, dy)
            const dot = 1 - smoothstep(S.BLUEPRINT_WIRE_STROKE_PX * 0.5 - 0.35, S.BLUEPRINT_WIRE_STROKE_PX * 0.5 + 0.35, dist)
            wireA = Math.max(wireA, dot * st.wireOpacity * 0.84)
          }
        }
        if (st.outlineOpacity > 0.001 && py >= line.y && py <= line.y + line.h) {
          const t0 = sampleAlpha(after, (px + 0.5) / sizeX, py / sizeY)
          const t1 = sampleAlpha(after, (px - 0.5) / sizeX, py / sizeY)
          const t2 = sampleAlpha(after, px / sizeX, (py + 0.5) / sizeY)
          const t3 = sampleAlpha(after, px / sizeX, (py - 0.5) / sizeY)
          const edge = Math.max(t0, t1, t2, t3) - Math.min(t0, t1, t2, t3)
          const dash = 1 - smoothstep(0.17, 0.36, Math.abs(fract((px + py) / 3) - 0.5))
          wireA = Math.max(wireA, edge * dash * st.outlineOpacity)
        }
      }
      if (wireA > 0) {
        r = bpInk[0] * wireA + r * (1 - wireA)
        g = bpInk[1] * wireA + g * (1 - wireA)
        b = bpInk[2] * wireA + b * (1 - wireA)
        a = wireA + a * (1 - wireA)
      }
      const idx = (iy * width + ix) * 4
      out[idx] = toByte(r)
      out[idx + 1] = toByte(g)
      out[idx + 2] = toByte(b)
      out[idx + 3] = toByte(a)
    }
  }
  return { width, height, data: out }
}
