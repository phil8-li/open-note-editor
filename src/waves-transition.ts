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

import {
  combineSiriWavePressSignal,
  createSiriWavePressCalibration,
  runSiriWaveTransform,
  startSiriWaveAnticipation,
  updateSiriWavePressCalibration,
  SIRI_WAVE_DURATION_MS,
  SIRI_WAVE_REDUCED_MOTION_MS,
  SIRI_WAVE_REVERSE_DURATION_MS,
} from "./siri-wave-transition.ts"

// ---------------------------------------------------------------------------------------------
// Canonical shared contract types (structurally identical to format-transition.ts)
// ---------------------------------------------------------------------------------------------

export type FormatTransitionDirection = "raw-to-formatted" | "formatted-to-raw"

export type FormatTransitionPhase = "prepare" | "active" | "reveal" | "settle" | "done"

export type FormatTransitionBlockType =
  | "heading"
  | "paragraph"
  | "bulletListItem"
  | "numberedListItem"
  | "checkListItem"
  | "quote"

export type FormatTransitionBlock = {
  id: string
  type: FormatTransitionBlockType
  level?: 2 | 3
  checked?: boolean
  text: string
  sourceSpan?: { start: number; end: number; rawText: string }
}

export type FormatTransitionScheduler = {
  now: () => number
  requestFrame: (callback: (time: number) => void) => unknown
  cancelFrame: (handle: unknown) => void
}

export type FormatTransitionOrigin = {
  /** Coordinates in viewport space (default) or stage-relative space. */
  x: number
  y: number
  /** Optional triggering control bounds (used for pill/arc launch geometry in Waves). */
  width?: number
  height?: number
  coordinateSpace?: "viewport" | "stage"
}

export type FormatTransitionHandle = {
  /** Stops immediately, restores all snapshotted inline styles/attributes, removes mounted layers, resolves finished with "cancelled". Idempotent. */
  cancel: () => void
  /** Jumps to settled state, restores all snapshotted inline styles/attributes, removes mounted layers, fires onComplete once, resolves finished with "completed". Idempotent. */
  settle: () => void
  readonly finished: Promise<"completed" | "cancelled">
}

// ---------------------------------------------------------------------------------------------
// Waves-specific public types & constants
// ---------------------------------------------------------------------------------------------

export type WavesType = "vertical" | "horizontal" | "center"

export type WavesPaletteName = "colorful" | "mono" | "ocean" | "green"

export type WavesPaletteDef = {
  readonly colors: ReadonlyArray<readonly [number, number, number]>
  readonly ahead: readonly [number, number, number]
  readonly behind: readonly [number, number, number]
  readonly lightHairlineZero?: boolean
}

export type WavesPointerSample = {
  pressure?: number
  width?: number
  height?: number
  pointerType?: string
  clientX?: number
  clientY?: number
}

export type WavesHandoff = {
  pressure: number
  holdDurationMs: number
  origin: FormatTransitionOrigin
  preCapturedRawCanvas?: HTMLCanvasElement | null
  anticipationProgress: number
}

export type PressCalibration = {
  radiusMean: number
  radiusSpread: number
  radiusCount: number
  lengthMean: number
  lengthSpread: number
  lengthCount: number
}

export type PressSignal = {
  lengthSec: number
  radiusPt?: number
  force?: number
}

export type WaveStyleParams = {
  anticipation: number
  travel: number
  returnSpeed: number
  linger: number
  rimFade: number
  hairlineLinger: number
  hairlineFade: number
  pull: number
  inhale: number
  launchGap: number
  gatherGlow: number
  gatherDots: number
  orientation: number
  amplitude: number
  lensWidth: number
  aberration: number
  swell: number
  blur: number
  blurAhead: number
  blurBehind: number
  lead: number
  tail: number
  strength: number
  rimWidth: number
  rimUnevenness: number
  rimStrength: number
  rimSoftness: number
  rimPulse: number
  hairlineWidth: number
  hairlineOpacity: number
  hairlineWhite: number
  particleCount: number
  particleSize: number
  particleReach: number
  particleFlight: number
  particleGap: number
  particleLife: number
  particleSpread: number
  pressureResponse: number
  pressureTiming: number
  pressureDepth: number
  pressureStrength: number
}

export type WaveSourceRect = {
  x: number
  y: number
  w: number
  h: number
}

export type WaveFrontParams = {
  vw: number
  vh: number
  sourceRect?: WaveSourceRect
  focus?: { x: number; y: number } | null
  waveType?: WavesType
  style?: Partial<WaveStyleParams>
  pressure?: number
  light?: boolean
  palette?: WavesPaletteName
}

export type WaveFrontState = {
  ox: number
  oy: number
  spine: number
  radius: number
  squash: number
  time: number
  energy: number
  swell: number
  width: number
  height: number
  gravity: number
  glow: number
  clearRadius: number
  rim: number
  tilt: number
  ring: number
  hold: number
  launched: number
  hairClearRadius: number
  hasCleared: boolean
  durationSec: number
  t: number
  sinceLaunch: number
  gathered: number
  x: number
  moved: number
  startRadius: number
  reach: number
  crossed: number
}

export type WaveFieldSample = {
  d: number
  nx: number
  ny: number
  qx: number
  qy: number
  rawX: number
  rawY: number
  g: number
  held: number
}

export type RasterizeSurfaceOptions = {
  width?: number
  height?: number
  dpr?: number
  background?: string
  skipSelector?: string
  fallbackText?: {
    text: string
    rect: { x: number; y: number; w: number; h: number }
    sourceEl?: HTMLElement
  }
  hideElements?: ReadonlyArray<Element | null | undefined>
  forceVisibleElements?: ReadonlyArray<Element | null | undefined>
  theme?: "light" | "dark"
}

export type WavesAnticipationOptions = {
  /** Accepted for compatibility; never styled or mounted on. */
  canvasEl: HTMLElement
  /** Hosts the word glaze (for example `.one-body`). Without it only pressure is tracked. */
  stageEl?: HTMLElement
  /** Root whose words breathe. Defaults to stageEl. */
  targetEl?: HTMLElement
  /** Limit the breath to these block ids (floating block pill). */
  blockIds?: readonly string[]
  origin: FormatTransitionOrigin
  pointerEvent?: WavesPointerSample
  waveType?: WavesType
  palette?: WavesPaletteName
  theme?: "light" | "dark"
  reducedMotion?: boolean
  scheduler?: FormatTransitionScheduler
  calibration?: PressCalibration
}

export type WavesAnticipationHandle = {
  update: (pointerEvent: WavesPointerSample) => void
  release: () => WavesHandoff
  cancel: () => void
  readonly pressure: number
  readonly anticipationProgress: number
}

export type WavesTransitionOptions = {
  stageEl: HTMLElement
  rawEl: HTMLElement
  formattedEl: HTMLElement
  rawTranscript: string
  formattedBlocks: readonly FormatTransitionBlock[]
  detectedLanguages?: readonly ("en" | "zh")[]
  direction?: FormatTransitionDirection
  durationMs?: number
  reducedMotion?: boolean
  settleOnPointerDown?: boolean
  scheduler?: FormatTransitionScheduler
  onPhaseChange?: (phase: FormatTransitionPhase) => void
  onComplete?: () => void
  /** Accepted for compatibility; never styled or mounted on. */
  canvasEl?: HTMLElement
  origin?: FormatTransitionOrigin
  pressure?: number
  theme?: "light" | "dark"
  /** Ignored (content-only wavefront). */
  waveType?: WavesType
  palette?: WavesPaletteName
  handoff?: WavesHandoff
  preCapturedRawCanvas?: HTMLCanvasElement | null
  preCapturedFormattedCanvas?: HTMLCanvasElement | null
}

// ---------------------------------------------------------------------------------------------
// Exported constants
// ---------------------------------------------------------------------------------------------

/** `runWavesTransform` delegates to Siri Wave, so these report the Siri Wave timings. */
export const WAVES_DURATION_MS = SIRI_WAVE_DURATION_MS
export const WAVES_REVERSE_DURATION_MS = SIRI_WAVE_REVERSE_DURATION_MS
export const WAVES_REDUCED_MOTION_MS = SIRI_WAVE_REDUCED_MOTION_MS
/** Legacy content-swap window around the crest (pure helpers only). */
export const WAVES_HANDOVER_MS = 120

/** 5-tap continuous spectral dispersion kernel whose R, G, B column sums each equal 1.000. */
export const WAVES_SPECTRUM_WEIGHTS: readonly (readonly [number, number, number])[] = [
  [0.571, 0.0, 0.0],
  [0.343, 0.206, 0.0],
  [0.086, 0.588, 0.086],
  [0.0, 0.206, 0.343],
  [0.0, 0.0, 0.571],
] as const

const PHONE_AREA = 393 * 852
const COVER_ZONE = 60
const ARC_SQUASH = 1.4
const RELEASE_SEC = 0.22
const GATHERED_GLOW = 0.5
const OVERSHOOT = 100
const MAX_TILT = 0.45
const SETTLE_START = 0.2
const SETTLE_END = 0.55
const MAX_TEXTURE_DIM = 2048


const BASE_ARC_STYLE: WaveStyleParams = {
  anticipation: 0.5,
  travel: 2.28,
  returnSpeed: 1.45,
  linger: -0.35,
  rimFade: 3.03,
  hairlineLinger: 0.47,
  hairlineFade: 3.0,
  pull: 24,
  inhale: 56,
  launchGap: 0,
  gatherGlow: 0.33,
  gatherDots: 1.0,
  orientation: 0.5,
  amplitude: 34,
  lensWidth: 150,
  aberration: 0.78,
  swell: 22,
  blur: 18,
  blurAhead: 90,
  blurBehind: 240,
  lead: 130,
  tail: 300,
  strength: 0.92,
  rimWidth: 14,
  rimUnevenness: 1.0,
  rimStrength: 0.82,
  rimSoftness: 343,
  rimPulse: 0.6,
  hairlineWidth: 1.5,
  hairlineOpacity: 0.9,
  hairlineWhite: 0.95,
  particleCount: 64,
  particleSize: 1.8,
  particleReach: 150,
  particleFlight: 30,
  particleGap: 24,
  particleLife: 2.19,
  particleSpread: 1.0,
  pressureResponse: 1.0,
  pressureTiming: 1.8,
  pressureDepth: 1.6,
  pressureStrength: 1.5,
}

const BASE_CENTER_STYLE: WaveStyleParams = {
  anticipation: 0.25,
  travel: 3.43,
  returnSpeed: 1.45,
  linger: -0.35,
  rimFade: 2.51,
  hairlineLinger: 0.96,
  hairlineFade: 3.0,
  pull: 14.4,
  inhale: 33.6,
  launchGap: 0,
  gatherGlow: 0,
  gatherDots: 0,
  orientation: 0,
  amplitude: 20.4,
  lensWidth: 90,
  aberration: 0,
  swell: 13.2,
  blur: 10.8,
  blurAhead: 54,
  blurBehind: 144,
  lead: 78,
  tail: 180,
  strength: 0.6,
  rimWidth: 14,
  rimUnevenness: 1.0,
  rimStrength: 0.6,
  rimSoftness: 205.8,
  rimPulse: 0.6,
  hairlineWidth: 1.5,
  hairlineOpacity: 0.9,
  hairlineWhite: 0.95,
  particleCount: 89,
  particleSize: 1.8,
  particleReach: 90,
  particleFlight: 18,
  particleGap: 11,
  particleLife: 3.93,
  particleSpread: 0.64,
  pressureResponse: 1.0,
  pressureTiming: 1.8,
  pressureDepth: 1.6,
  pressureStrength: 1.5,
}

export const WAVES_PALETTES: Record<WavesPaletteName, { dark: WavesPaletteDef; light: WavesPaletteDef }> = {
  colorful: {
    dark: {
      colors: [
        [255, 201, 21],
        [126, 196, 255],
        [180, 40, 230],
        [235, 100, 160],
        [255, 176, 122],
        [154, 160, 255],
        [127, 217, 238],
      ],
      ahead: [255, 122, 182],
      behind: [90, 190, 255],
    },
    light: {
      colors: [
        [255, 186, 0],
        [70, 160, 255],
        [180, 40, 230],
        [235, 90, 150],
        [255, 140, 80],
        [120, 110, 255],
        [40, 190, 220],
      ],
      ahead: [235, 90, 150],
      behind: [70, 160, 255],
    },
  },
  green: {
    dark: {
      colors: [
        [53, 186, 0],
        [140, 235, 90],
        [0, 196, 110],
        [190, 250, 130],
        [40, 160, 60],
        [110, 225, 160],
        [90, 210, 40],
      ],
      ahead: [196, 255, 120],
      behind: [0, 150, 70],
    },
    light: {
      colors: [
        [53, 186, 0],
        [40, 160, 60],
        [0, 196, 110],
        [90, 210, 40],
        [0, 150, 70],
        [60, 200, 120],
        [70, 180, 20],
      ],
      ahead: [53, 186, 0],
      behind: [0, 150, 70],
    },
  },
  ocean: {
    dark: {
      colors: [
        [40, 120, 255],
        [90, 200, 255],
        [20, 80, 200],
        [120, 230, 240],
        [60, 150, 255],
        [150, 180, 255],
        [0, 180, 220],
      ],
      ahead: [150, 230, 255],
      behind: [30, 70, 220],
    },
    light: {
      colors: [
        [40, 120, 255],
        [20, 80, 200],
        [60, 150, 255],
        [0, 140, 220],
        [30, 70, 220],
        [90, 130, 255],
        [0, 160, 230],
      ],
      ahead: [60, 150, 255],
      behind: [30, 70, 220],
    },
  },
  mono: {
    dark: {
      colors: [
        [240, 240, 245],
        [200, 205, 215],
        [255, 255, 255],
        [170, 175, 190],
        [225, 228, 235],
        [190, 195, 205],
        [245, 245, 250],
      ],
      ahead: [255, 255, 255],
      behind: [160, 165, 180],
    },
    light: {
      colors: [
        [150, 154, 162],
        [120, 124, 134],
        [175, 178, 186],
        [105, 109, 118],
        [140, 144, 152],
        [165, 168, 176],
        [128, 132, 140],
      ],
      ahead: [175, 178, 186],
      behind: [100, 104, 112],
      lightHairlineZero: true,
    },
  },
}

// ---------------------------------------------------------------------------------------------
// Pure math, easing & OKLab color science
// ---------------------------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0
  if (Math.abs(denom) < 1e-9) return x < edge0 ? 0 : 1
  const t = clamp01((x - edge0) / denom)
  return t * t * (3 - 2 * t)
}

function createCubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const ax = 3 * x1 - 3 * x2 + 1
  const bx = 3 * x2 - 6 * x1
  const cx = 3 * x1
  const ay = 3 * y1 - 3 * y2 + 1
  const by = 3 * y2 - 6 * y1
  const cy = 3 * y1
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t
  const sampleDX = (t: number) => (3 * ax * t + 2 * bx) * t + cx
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t
  return (x: number): number => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 6; i++) {
      const err = sampleX(t) - x
      const dx = sampleDX(t)
      if (Math.abs(err) < 1e-6 || Math.abs(dx) < 1e-6) break
      t = clamp01(t - err / dx)
    }
    let lo = 0
    let hi = 1
    for (let i = 0; i < 10; i++) {
      const mid = sampleX(t)
      if (Math.abs(mid - x) < 1e-6) break
      if (mid < x) lo = t
      else hi = t
      t = 0.5 * (lo + hi)
    }
    return sampleY(t)
  }
}

const TRAVEL_EASING = createCubicBezier(0.22, 1.0, 0.36, 1.0)
const RIM_EASING = createCubicBezier(0.42, 0.0, 0.58, 1.0)

function srgbChannelToLinear(c: number): number {
  const x = clamp01(c)
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
}

function linearChannelToSrgb(c: number): number {
  const x = clamp01(c)
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055
}

/** Converts sRGB channels (in [0, 1]; also normalizes [0, 255] if any channel > 1) to OKLab [L, a, b]. */
export function srgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const scale = r > 1 || g > 1 || b > 1 ? 1 / 255 : 1
  const rl = srgbChannelToLinear(r * scale)
  const gl = srgbChannelToLinear(g * scale)
  const bl = srgbChannelToLinear(b * scale)
  const l = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl)
  const m = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl)
  const s = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

/** Converts OKLab [L, a, b] back to clamped sRGB channels in [0, 1]. */
export function oklabToSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_
  const rl = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const gl = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  return [linearChannelToSrgb(rl), linearChannelToSrgb(gl), linearChannelToSrgb(bl)]
}

function relativeLuminanceSrgb(r255: number, g255: number, b255: number): number {
  return (
    0.2126 * srgbChannelToLinear(r255 / 255) +
    0.7152 * srgbChannelToLinear(g255 / 255) +
    0.0722 * srgbChannelToLinear(b255 / 255)
  )
}

type RgbaColor = { r: number; g: number; b: number; a: number }

function parseCssColor(raw: string | null | undefined): RgbaColor | null {
  if (!raw) return null
  const value = raw.trim().toLowerCase()
  if (!value || value === "transparent" || value === "none") return { r: 0, g: 0, b: 0, a: 0 }
  if (value === "white") return { r: 255, g: 255, b: 255, a: 1 }
  if (value === "black") return { r: 0, g: 0, b: 0, a: 1 }
  if (value.startsWith("#")) {
    const hex = value.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16)
      const g = parseInt(hex[1] + hex[1], 16)
      const b = parseInt(hex[2] + hex[2], 16)
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return { r, g, b, a }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return { r, g, b, a }
    }
    return null
  }
  const rgbMatch = /^rgba?\(([^)]+)\)$/.exec(value)
  if (rgbMatch) {
    const parts = rgbMatch[1].replace(/\//g, " ").trim().split(/[\s,]+/).filter(Boolean)
    if (parts.length >= 3) {
      const parseChan = (s: string) => (s.endsWith("%") ? (parseFloat(s) / 100) * 255 : parseFloat(s))
      const r = parseChan(parts[0])
      const g = parseChan(parts[1])
      const b = parseChan(parts[2])
      let a = 1
      if (parts.length >= 4) {
        a = parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])
      }
      if ([r, g, b, a].every(Number.isFinite)) {
        return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a: clamp01(a) }
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------------------------
// Self-calibrating tap pressure (log-space EWMA + multi-modal fusion + style scaling)
// ---------------------------------------------------------------------------------------------

export function createPressCalibration(): PressCalibration {
  return createSiriWavePressCalibration()
}

/** Updates log-space EWMA baseline from clean taps (0.02s < length < 0.80s), ignoring drags/holds. */
export function updatePressCalibration(
  cal: PressCalibration,
  lengthSec: number,
  radiusPt?: number,
): PressCalibration {
  return updateSiriWavePressCalibration(cal, lengthSec, radiusPt)
}

/** Fuses hold length, touch contact radius, and hardware force into normalized [0, 1] (0.5 = usual). */
export function combinePressSignal(signal: PressSignal, cal: PressCalibration): number {
  return combineSiriWavePressSignal(signal, cal)
}

/** Scales anticipation pace (1.8^-x), pull depth (1.6^x), and wave power (1.5^x) around pressure = 0.5. */
export function scaleStyleByPressure(
  pressure: number,
  response = 1.0,
): { pace: number; depth: number; power: number } {
  const p = Number.isFinite(pressure) ? clamp01(pressure) : 0.5
  const resp = Number.isFinite(response) ? clamp(response, 0, 2) : 1.0
  const x = clamp((p - 0.5) * 2, -1, 1) * resp
  return {
    pace: Math.pow(1.8, -x),
    depth: Math.pow(1.6, x),
    power: Math.pow(1.5, x),
  }
}

/** Resolves effective wave style parameters after pressure scaling and 6-part Light Mode optimization. */
export function resolveWaveStyle(options: {
  waveType?: WavesType
  pressure?: number
  light?: boolean
  palette?: WavesPaletteName
  overrides?: Partial<WaveStyleParams>
}): WaveStyleParams {
  const waveType = options.waveType ?? "vertical"
  const palette = options.palette ?? "colorful"
  const light = options.light === true
  const base: WaveStyleParams = {
    ...(waveType === "center" ? BASE_CENTER_STYLE : BASE_ARC_STYLE),
    ...(options.overrides ?? {}),
  }

  const p = typeof options.pressure === "number" && Number.isFinite(options.pressure) ? clamp01(options.pressure) : 0.5
  const x = clamp((p - 0.5) * 2, -1, 1) * clamp(base.pressureResponse, 0, 2)
  const depth = Math.pow(Math.max(base.pressureDepth, 1), x)
  const power = Math.pow(Math.max(base.pressureStrength, 1), x)
  const widthScale = Math.pow(1.2, x)

  let pull = base.pull * depth
  let inhale = base.inhale * depth
  let gatherGlow = Math.min(base.gatherGlow * depth, 2.0)
  let gatherDots = Math.min(base.gatherDots * depth, 1.0)
  let amplitude = base.amplitude * power
  let lensWidth = base.lensWidth * widthScale
  let swell = base.swell * power
  let aberration = Math.min(base.aberration * power, 1.0)
  let strength = Math.min(base.strength * power, 1.0)
  let rimStrength = Math.min(base.rimStrength * power, 1.0)
  let blur = base.blur
  let blurBehind = base.blurBehind
  let hairlineOpacity = base.hairlineOpacity

  // 6-part Light Mode optimization:
  // (a) color opacities x0.6, (b) blur x0.35 + proportional aberration x0.45, (c) blurBehind x0.5,
  // (d) dark specular disabled in shader via (1 - uLight),
  // (e) deeper light palettes + mono hairline 0, (f) hairline/particles #0D0D0D in shader.
  if (light) {
    strength *= 0.6
    rimStrength *= 0.6
    gatherGlow *= 0.6
    hairlineOpacity = palette === "mono" ? 0 : hairlineOpacity * 0.6
    blur *= 0.35
    blurBehind *= 0.5
    aberration *= 0.45
  }

  return {
    ...base,
    pull,
    inhale,
    gatherGlow,
    gatherDots,
    amplitude,
    lensWidth,
    swell,
    aberration,
    strength,
    rimStrength,
    blur,
    blurBehind,
    hairlineOpacity,
  }
}

// ---------------------------------------------------------------------------------------------
// Unified Single-SDF Kinematics & Field Evaluator
// ---------------------------------------------------------------------------------------------

/** Converts CSS container dimensions into normalized wave points calibrated to a 393x852 viewport. */
export function computeWaveScale(w: number, h: number): { k: number; vw: number; vh: number } {
  const safeW = Math.max(Number.isFinite(w) ? w : 393, 1)
  const safeH = Math.max(Number.isFinite(h) ? h : 852, 1)
  const k = clamp(Math.sqrt((safeW * safeH) / PHONE_AREA), 0.6, 2.2)
  return { k, vw: safeW / k, vh: safeH / k }
}

export function computeWaveDurationSec(s: WaveStyleParams): number {
  return (
    s.anticipation +
    Math.max(
      s.travel * 0.6,
      s.linger + s.rimFade,
      s.linger + s.hairlineLinger + s.hairlineFade,
      s.particleLife,
    )
  )
}

function computeWaveFrontWithStyle(
  p: number,
  params: WaveFrontParams,
  style: WaveStyleParams,
): WaveFrontState {
  const waveType = params.waveType ?? "vertical"
  const vw = Math.max(params.vw, 1)
  const vh = Math.max(params.vh, 1)
  const ring = waveType === "center"
  const sideways = waveType === "horizontal"
  const fullSquash = ring ? 1.0 : ARC_SQUASH
  const turned = sideways ? Math.PI * 0.5 : 0

  const sourceRect: WaveSourceRect = params.sourceRect ?? (ring
    ? { x: vw * 0.5 - 24, y: vh * 0.5 - 24, w: 48, h: 48 }
    : { x: vw * 0.5 - 50, y: 8, w: 100, h: 32 })

  const midX = sourceRect.x + sourceRect.w * 0.5
  const midY = sourceRect.y + sourceRect.h * 0.5
  const startRadius = Math.max(Math.min(sourceRect.w, sourceRect.h) * 0.5, 1)
  const spanLen = sideways ? sourceRect.h : sourceRect.w
  const startSpine = ring ? 0 : Math.max(0, spanLen * 0.5 - startRadius)

  const durationSec = Math.max(computeWaveDurationSec(style), 0.001)
  const clampedP = clamp01(p)
  const t = clampedP * durationSec
  const sinceLaunch = t - style.anticipation
  const gathered = style.anticipation > 1e-4 ? smoothstep(0, style.anticipation, t) : 1
  const x = clamp01(sinceLaunch / Math.max(style.travel, 0.001))
  const moved = TRAVEL_EASING(x)
  const launched = sinceLaunch >= 0 ? 1 : 0

  let lean = 0
  if (!ring && params.focus) {
    const delta = sideways ? params.focus.y - midY : params.focus.x - midX
    lean = clamp(delta / Math.max(spanLen * 0.5, 1), -1, 1)
  }
  const fullShift = lean * (spanLen * 0.5) * style.orientation
  const fullLean = lean * style.orientation * MAX_TILT
  const facing = smoothstep(0, 0.1, moved)
  const ox = midX + fullShift * facing * Math.cos(turned)
  const oy = midY + fullShift * facing * Math.sin(turned)
  const tilt = turned + fullLean * facing

  // Compute maximum elliptical corner reach in the launched wave frame.
  const fullOx = midX + fullShift * Math.cos(turned)
  const fullOy = midY + fullShift * Math.sin(turned)
  const fullTilt = turned + fullLean
  const csFull = Math.cos(fullTilt)
  const snFull = Math.sin(fullTilt)
  let reach = 0
  const corners: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [vw, 0],
    [vw, vh],
    [0, vh],
  ]
  for (const [cx, cy] of corners) {
    const rx = cx - fullOx
    const ry = cy - fullOy
    const qx = csFull * rx + snFull * ry
    const qy = -snFull * rx + csFull * ry
    const dist = Math.hypot(qx * fullSquash, qy)
    if (dist > reach) reach = dist
  }

  const crossed = reach + (style.swell + COVER_ZONE) * fullSquash
  const launchRadius = startRadius + Math.max(style.launchGap, 0)
  const radius = sinceLaunch < 0
    ? launchRadius + style.inhale * (1 - gathered)
    : launchRadius + (crossed + OVERSHOOT - launchRadius) * moved

  const opening = smoothstep(0, 0.45, moved)
  const spine = startSpine * (1 - opening)
  const squash = 1 + (fullSquash - 1) * smoothstep(0, 0.5, moved)
  const settling = 1 - smoothstep(SETTLE_START, SETTLE_END, x)
  const energy = smoothstep(0, 0.05, x) * settling
  const swell = style.swell * smoothstep(0, 0.3, moved)
  const gravity = style.pull * gathered * (1 - smoothstep(0, RELEASE_SEC, sinceLaunch))
  const gatheredGlow = Math.min(GATHERED_GLOW * Math.max(style.gatherGlow, 0), 1)
  const glow = sinceLaunch < 0
    ? gatheredGlow * gathered
    : (gatheredGlow + (1 - gatheredGlow) * smoothstep(0, 0.07, x)) * settling
  const rim = style.rimStrength * smoothstep(0, 0.1, x) * (1 - smoothstep(0.9, 1.0, t / durationSec))

  const clearStart = startRadius - style.rimSoftness
  const clearEnd = reach + (style.rimSoftness + style.swell) * fullSquash
  const rimClearT = clamp01((sinceLaunch - style.linger) / Math.max(style.rimFade, 0.01))
  const hairClearT = clamp01((sinceLaunch - style.linger - style.hairlineLinger) / Math.max(style.hairlineFade, 0.01))
  const clearRadius = lerp(clearStart, clearEnd, RIM_EASING(rimClearT))
  const hairClearRadius = lerp(clearStart, clearEnd, RIM_EASING(hairClearT))
  const hold = ring ? startRadius : 0
  const hasCleared = launched > 0.5 && radius > crossed

  return {
    ox,
    oy,
    spine,
    radius,
    squash,
    time: t,
    energy,
    swell,
    width: vw,
    height: vh,
    gravity,
    glow,
    clearRadius,
    rim,
    tilt,
    ring: ring ? 1 : 0,
    hold,
    launched,
    hairClearRadius,
    hasCleared,
    durationSec,
    t,
    sinceLaunch,
    gathered,
    x,
    moved,
    startRadius,
    reach,
    crossed,
  }
}

/** Evaluates the exact single-SDF WaveFront kinematic state at normalized progress `p` in [0, 1]. */
export function computeWaveFront(p: number, params: WaveFrontParams): WaveFrontState {
  const style = resolveWaveStyle({
    waveType: params.waveType ?? "vertical",
    pressure: params.pressure,
    light: params.light,
    palette: params.palette,
    overrides: params.style,
  })
  return computeWaveFrontWithStyle(p, params, style)
}

/** Evaluates signed distance `d`, outward unit normal `(nx, ny)`, and center `held` mask at wave point `(px, py)`. */
export function evaluateWaveField(px: number, py: number, front: WaveFrontState): WaveFieldSample {
  const rawX = px - front.ox
  const rawY = py - front.oy
  const cs = Math.cos(front.tilt)
  const sn = Math.sin(front.tilt)
  const qx = cs * rawX + sn * rawY
  const qy = -sn * rawX + cs * rawY
  const mx = qx * front.squash
  const vx = Math.max(Math.abs(mx) - front.spine, 0)
  const vy = qy
  const lv = Math.hypot(vx, vy)
  const l = Math.max(lv, 1e-3)
  let gx = 0
  let gy = 1
  if (lv > 1e-4) {
    const sgn = qx < 0 ? -1 : qx > 0 ? 1 : 0
    gx = (vx * sgn * front.squash) / lv
    gy = vy / lv
  }
  const g = Math.max(Math.hypot(gx, gy), 1e-3)
  let bend: number
  if (front.ring > 0.5) {
    const a = Math.atan2(qy, qx)
    bend = 0.62 * Math.sin(2.0 * a + front.time * 1.1) + 0.38 * Math.sin(3.0 * a - front.time * 1.5 + 1.7)
  } else {
    const s = mx * 0.0058
    bend = 0.62 * Math.sin(s + front.time * 1.1) + 0.38 * Math.sin(s * 2.1 - front.time * 1.5 + 1.7)
  }
  const d = (l - front.radius) / g + front.swell * bend
  const nLocalX = gx / g
  const nLocalY = gy / g
  const nx = cs * nLocalX - sn * nLocalY
  const ny = sn * nLocalX + cs * nLocalY
  const held = front.hold <= 0 ? 1 : smoothstep(front.hold * 0.9, front.hold * 1.8, Math.hypot(rawX, rawY))
  return { d, nx, ny, qx, qy, rawX, rawY, g, held }
}

// ---------------------------------------------------------------------------------------------
// DOM helpers & theme / surface luminance detection
// ---------------------------------------------------------------------------------------------

type BoxLike = { left: number; top: number; width: number; height: number }

function boxOf(el: Element | null | undefined): BoxLike | null {
  try {
    const r = el?.getBoundingClientRect?.()
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null
  } catch {
    return null
  }
}

function computedStyleOf(win: Window | null | undefined, el: Element | null | undefined, pseudo?: string): CSSStyleDeclaration | null {
  if (!win || !el || typeof win.getComputedStyle !== "function") return null
  try {
    return pseudo ? win.getComputedStyle(el, pseudo) : win.getComputedStyle(el)
  } catch {
    return null
  }
}

function cssProp(style: CSSStyleDeclaration | null, prop: string): string {
  if (!style) return ""
  try {
    const v = style.getPropertyValue?.(prop)
    if (typeof v === "string" && v.trim()) return v.trim()
    const camel = prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
    const direct = (style as unknown as Record<string, unknown>)[camel]
    return typeof direct === "string" ? direct.trim() : ""
  } catch {
    return ""
  }
}

function cssNum(style: CSSStyleDeclaration | null, prop: string, fallback = 0): number {
  const n = parseFloat(cssProp(style, prop))
  return Number.isFinite(n) ? n : fallback
}

function elementHasDarkMarker(el: Element): "dark" | "light" | null {
  try {
    const dt = el.getAttribute?.("data-theme")?.toLowerCase()
    if (dt === "dark") return "dark"
    if (dt === "light") return "light"
    const dc = el.getAttribute?.("data-color-scheme")?.toLowerCase()
    if (dc === "dark") return "dark"
    if (dc === "light") return "light"
    const cls = typeof el.getAttribute === "function" ? el.getAttribute("class") : (el as HTMLElement).className
    if (typeof cls === "string" && /\bdark\b/.test(cls)) return "dark"
  } catch {
    // Ignore shims without attributes.
  }
  return null
}

/** Detects whether the wave surface is light mode (returns true) or dark mode (false). */
export function detectWavesLightMode(el: HTMLElement | null | undefined, override?: "light" | "dark"): boolean {
  if (override === "light") return true
  if (override === "dark") return false
  if (!el) return true

  const doc = el.ownerDocument
  const win = doc?.defaultView ?? null

  let cur: Element | null = el
  while (cur) {
    const marker = elementHasDarkMarker(cur)
    if (marker === "dark") return false
    if (marker === "light") return true
    const st = computedStyleOf(win, cur)
    const bg = parseCssColor(cssProp(st, "background-color"))
    if (bg && bg.a >= 0.5) {
      return relativeLuminanceSrgb(bg.r, bg.g, bg.b) > 0.3
    }
    cur = cur.parentElement
  }

  const rootStyle = computedStyleOf(win, doc?.documentElement ?? null)
  const colorScheme = cssProp(rootStyle, "color-scheme").toLowerCase()
  if (colorScheme === "dark") return false
  if (colorScheme === "light") return true

  try {
    if (typeof win?.matchMedia === "function" && win.matchMedia("(prefers-color-scheme: dark)").matches) {
      return false
    }
  } catch {
    // Ignore media query errors in restricted environments.
  }
  return true
}

function resolveOpaqueBackground(el: HTMLElement, light: boolean, override?: string): string {
  if (override) {
    const parsed = parseCssColor(override)
    if (parsed && parsed.a >= 0.5) return `rgb(${Math.round(parsed.r)}, ${Math.round(parsed.g)}, ${Math.round(parsed.b)})`
  }
  const win = el.ownerDocument?.defaultView ?? null
  let cur: Element | null = el
  while (cur) {
    const st = computedStyleOf(win, cur)
    const bg = parseCssColor(cssProp(st, "background-color"))
    if (bg && bg.a >= 0.5) {
      return `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`
    }
    cur = cur.parentElement
  }
  return light ? "#ffffff" : "#131314"
}

// ---------------------------------------------------------------------------------------------
// 100% Taint-Free Canvas2D DOM Rasterizer
// ---------------------------------------------------------------------------------------------

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  rTL: number,
  rTR: number,
  rBR: number,
  rBL: number,
): void {
  const maxR = Math.min(w * 0.5, h * 0.5)
  const tl = clamp(rTL, 0, maxR)
  const tr = clamp(rTR, 0, maxR)
  const br = clamp(rBR, 0, maxR)
  const bl = clamp(rBL, 0, maxR)
  ctx.beginPath()
  ctx.moveTo(x + tl, y)
  ctx.lineTo(x + w - tr, y)
  if (tr > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + tr)
  ctx.lineTo(x + w, y + h - br)
  if (br > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h)
  ctx.lineTo(x + bl, y + h)
  if (bl > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - bl)
  ctx.lineTo(x, y + tl)
  if (tl > 0) ctx.quadraticCurveTo(x, y, x + tl, y)
  ctx.closePath()
}

function applyTextTransform(text: string, transform: string): string {
  if (transform === "uppercase") return text.toUpperCase()
  if (transform === "lowercase") return text.toLowerCase()
  if (transform === "capitalize") return text.replace(/\b\w/g, m => m.toUpperCase())
  return text
}

function matchesSkipElement(el: Element, skipSelector: string, hiddenSet: Set<Element>): boolean {
  if (hiddenSet.has(el)) return true
  const tag = (el.tagName ?? "").toUpperCase()
  if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEMPLATE" || tag === "NOSCRIPT") return true
  try {
    if (el.hasAttribute?.("hidden")) return true
    if (el.hasAttribute?.("data-wave-skip")) return true
    if (typeof el.matches === "function" && skipSelector && el.matches(skipSelector)) return true
  } catch {
    // Fallback check when matches selector isn't supported in minimal shims.
    const cls = el.getAttribute?.("class") ?? ""
    if (/\bone-waves-layer\b/.test(cls)) return true
  }
  return false
}

function drawInlineSvgElement(
  ctx: CanvasRenderingContext2D,
  svgEl: Element,
  win: Window | null,
  rootLeft: number,
  rootTop: number,
): void {
  const box = boxOf(svgEl)
  if (!box || box.width <= 0 || box.height <= 0) return
  const st = computedStyleOf(win, svgEl)
  const currentColor = cssProp(st, "color") || "#0d0d0d"
  const vbRaw = svgEl.getAttribute?.("viewBox") ?? ""
  const vbParts = vbRaw.trim().split(/[\s,]+/).map(Number)
  let vbX = 0
  let vbY = 0
  let vbW = box.width
  let vbH = box.height
  if (vbParts.length === 4 && vbParts.every(Number.isFinite) && vbParts[2] > 0 && vbParts[3] > 0) {
    ;[vbX, vbY, vbW, vbH] = vbParts
  }

  const sx = box.width / vbW
  const sy = box.height / vbH
  const scale = Math.min(sx, sy)
  const ox = box.left - rootLeft + (box.width - vbW * scale) * 0.5 - vbX * scale
  const oy = box.top - rootTop + (box.height - vbH * scale) * 0.5 - vbY * scale

  const resolvePaint = (raw: string | null | undefined, fallback: string): string | null => {
    const v = (raw ?? "").trim()
    if (!v) return fallback === "none" ? null : fallback
    if (v === "none" || v === "transparent") return null
    if (v === "currentColor" || v === "currentcolor") return currentColor
    if (v.startsWith("url(")) return null
    return v
  }

  const rootFill = resolvePaint(svgEl.getAttribute?.("fill") ?? cssProp(st, "fill"), "none")
  const rootStroke = resolvePaint(svgEl.getAttribute?.("stroke") ?? cssProp(st, "stroke"), "none")
  const rootStrokeW = parseFloat(svgEl.getAttribute?.("stroke-width") ?? cssProp(st, "stroke-width")) || 1.5

  ctx.save()
  ctx.translate(ox, oy)
  ctx.scale(scale, scale)

  const paintShape = (node: Element, parentFill: string | null, parentStroke: string | null, parentSw: number) => {
    const tag = (node.tagName ?? "").toLowerCase()
    if (tag === "defs" || tag === "clippath" || tag === "mask" || tag === "title" || tag === "desc") return
    const nst = computedStyleOf(win, node)
    const fill = resolvePaint(node.getAttribute?.("fill") ?? cssProp(nst, "fill"), parentFill ?? "none")
    const stroke = resolvePaint(node.getAttribute?.("stroke") ?? cssProp(nst, "stroke"), parentStroke ?? "none")
    const swAttr = node.getAttribute?.("stroke-width") ?? cssProp(nst, "stroke-width")
    const sw = parseFloat(swAttr) || parentSw
    const op = parseFloat(node.getAttribute?.("opacity") ?? cssProp(nst, "opacity"))

    ctx.save()
    if (Number.isFinite(op) && op < 1) ctx.globalAlpha *= clamp01(op)
    const cap = node.getAttribute?.("stroke-linecap") ?? cssProp(nst, "stroke-linecap")
    const join = node.getAttribute?.("stroke-linejoin") ?? cssProp(nst, "stroke-linejoin")
    if (cap === "round" || cap === "square" || cap === "butt") ctx.lineCap = cap
    if (join === "round" || join === "bevel" || join === "miter") ctx.lineJoin = join
    ctx.lineWidth = sw

    if (tag === "g" || tag === "svg") {
      const kids = node.children
      for (let i = 0; i < kids.length; i++) paintShape(kids[i], fill, stroke, sw)
      ctx.restore()
      return
    }

    if (tag === "path") {
      const d = node.getAttribute?.("d")
      if (d && typeof Path2D === "function") {
        try {
          const p2d = new Path2D(d)
          if (fill) {
            ctx.fillStyle = fill
            ctx.fill(p2d)
          }
          if (stroke && sw > 0) {
            ctx.strokeStyle = stroke
            ctx.stroke(p2d)
          }
        } catch {
          // Skip invalid path data cleanly.
        }
      }
    } else if (tag === "rect") {
      const x = parseFloat(node.getAttribute?.("x") ?? "0") || 0
      const y = parseFloat(node.getAttribute?.("y") ?? "0") || 0
      const w = parseFloat(node.getAttribute?.("width") ?? "0") || 0
      const h = parseFloat(node.getAttribute?.("height") ?? "0") || 0
      const rx = parseFloat(node.getAttribute?.("rx") ?? node.getAttribute?.("ry") ?? "0") || 0
      if (w > 0 && h > 0) {
        traceRoundedRect(ctx, x, y, w, h, rx, rx, rx, rx)
        if (fill) {
          ctx.fillStyle = fill
          ctx.fill()
        }
        if (stroke && sw > 0) {
          ctx.strokeStyle = stroke
          ctx.stroke()
        }
      }
    } else if (tag === "circle") {
      const cx = parseFloat(node.getAttribute?.("cx") ?? "0") || 0
      const cy = parseFloat(node.getAttribute?.("cy") ?? "0") || 0
      const r = parseFloat(node.getAttribute?.("r") ?? "0") || 0
      if (r > 0) {
        ctx.beginPath()
        ctx.arc(cx, cy, r, 0, Math.PI * 2)
        if (fill) {
          ctx.fillStyle = fill
          ctx.fill()
        }
        if (stroke && sw > 0) {
          ctx.strokeStyle = stroke
          ctx.stroke()
        }
      }
    } else if (tag === "ellipse") {
      const cx = parseFloat(node.getAttribute?.("cx") ?? "0") || 0
      const cy = parseFloat(node.getAttribute?.("cy") ?? "0") || 0
      const rx = parseFloat(node.getAttribute?.("rx") ?? "0") || 0
      const ry = parseFloat(node.getAttribute?.("ry") ?? "0") || 0
      if (rx > 0 && ry > 0) {
        ctx.beginPath()
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
        if (fill) {
          ctx.fillStyle = fill
          ctx.fill()
        }
        if (stroke && sw > 0) {
          ctx.strokeStyle = stroke
          ctx.stroke()
        }
      }
    } else if (tag === "line") {
      const x1 = parseFloat(node.getAttribute?.("x1") ?? "0") || 0
      const y1 = parseFloat(node.getAttribute?.("y1") ?? "0") || 0
      const x2 = parseFloat(node.getAttribute?.("x2") ?? "0") || 0
      const y2 = parseFloat(node.getAttribute?.("y2") ?? "0") || 0
      if (stroke && sw > 0) {
        ctx.beginPath()
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
        ctx.strokeStyle = stroke
        ctx.stroke()
      }
    } else if (tag === "polyline" || tag === "polygon") {
      const pts = (node.getAttribute?.("points") ?? "")
        .trim()
        .split(/[\s,]+/)
        .map(Number)
        .filter(Number.isFinite)
      if (pts.length >= 4) {
        ctx.beginPath()
        ctx.moveTo(pts[0], pts[1])
        for (let i = 2; i + 1 < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
        if (tag === "polygon") ctx.closePath()
        if (fill) {
          ctx.fillStyle = fill
          ctx.fill()
        }
        if (stroke && sw > 0) {
          ctx.strokeStyle = stroke
          ctx.stroke()
        }
      }
    }

    ctx.restore()
  }

  paintShape(svgEl, rootFill, rootStroke, rootStrokeW)
  ctx.restore()
}

function drawSafeImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  doc: Document,
  win: Window | null,
): void {
  if (!img.complete || !(img.naturalWidth > 0)) return
  const src = img.currentSrc || img.src || ""
  if (!src) return
  let safe = src.startsWith("data:") || src.startsWith("blob:")
  if (!safe && win?.location?.origin) {
    try {
      const url = new URL(src, win.location.href)
      safe = url.origin === win.location.origin
    } catch {
      safe = false
    }
  }
  if (!safe) return
  // Verify on a 1x1 probe canvas that reading pixels never throws SecurityError before touching main canvas.
  try {
    const probe = doc.createElement("canvas")
    probe.width = 1
    probe.height = 1
    const pctx = probe.getContext("2d")
    if (!pctx) return
    pctx.drawImage(img, 0, 0, 1, 1)
    pctx.getImageData(0, 0, 1, 1)
    ctx.drawImage(img, x, y, w, h)
  } catch {
    // Never taint the main raster canvas.
  }
}

function drawWrappedFallbackText(
  ctx: CanvasRenderingContext2D,
  text: string,
  rect: { x: number; y: number; w: number; h: number },
  sourceEl: HTMLElement | undefined,
  win: Window | null,
  light: boolean,
): void {
  if (!text.trim() || rect.w <= 4) return
  const st = computedStyleOf(win, sourceEl ?? null)
  const fontSize = cssNum(st, "font-size", 15)
  const fontWeight = cssProp(st, "font-weight") || "400"
  const fontStyle = cssProp(st, "font-style") || "normal"
  const fontFamily = cssProp(st, "font-family") || '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  const lineHeightRaw = cssProp(st, "line-height")
  const lineHeight = lineHeightRaw && lineHeightRaw !== "normal"
    ? (lineHeightRaw.endsWith("px") ? parseFloat(lineHeightRaw) : parseFloat(lineHeightRaw) * fontSize) || fontSize * 1.55
    : fontSize * 1.55
  const color = cssProp(st, "color") || (light ? "#1d1d1f" : "#e6e6e6")

  ctx.save()
  ctx.font = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`
  ctx.fillStyle = color
  ctx.textBaseline = "alphabetic"

  let ascentShare = 0.78
  try {
    const m = ctx.measureText("Hg")
    if (m.fontBoundingBoxAscent && m.fontBoundingBoxDescent) {
      ascentShare = m.fontBoundingBoxAscent / (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)
    }
  } catch {
    ascentShare = 0.78
  }

  const maxW = Math.max(rect.w, fontSize * 2)
  const paragraphs = text.split(/\r?\n/)
  let cursorY = rect.y + lineHeight * ascentShare
  const maxY = rect.y + Math.max(rect.h, lineHeight * 32) + lineHeight

  const isCjkChar = (ch: string) => {
    const code = ch.charCodeAt(0)
    return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x30ff) || (code >= 0xff00 && code <= 0xffef)
  }

  for (const para of paragraphs) {
    if (!para.trim()) {
      cursorY += lineHeight * 0.65
      continue
    }
    let line = ""
    let i = 0
    while (i < para.length) {
      // Grab either a single CJK character or a Latin word + trailing space.
      let token = para[i]
      if (!isCjkChar(token) && token !== " ") {
        let j = i + 1
        while (j < para.length && para[j] !== " " && !isCjkChar(para[j])) j++
        token = para.slice(i, j)
        i = j
      } else {
        i++
      }
      const next = line + token
      if (line && ctx.measureText(next).width > maxW) {
        ctx.fillText(line.trimEnd(), rect.x, cursorY)
        cursorY += lineHeight
        if (cursorY > maxY) break
        line = token === " " ? "" : token
      } else {
        line = next
      }
    }
    if (line.trim() && cursorY <= maxY) {
      ctx.fillText(line.trimEnd(), rect.x, cursorY)
      cursorY += lineHeight
    }
    if (cursorY > maxY) break
  }
  ctx.restore()
}

/**
 * Rasterizes `rootEl` (surface chrome, borders, hairlines, inline SVG icons, checkboxes,
 * list markers, and exact wrapped DOM text lines) onto a 100% taint-free offscreen 2D canvas.
 * Guaranteed never to throw `SecurityError` when uploaded via `gl.texImage2D`.
 */
export function rasterizeSurfaceToCanvas(
  rootEl: HTMLElement,
  options?: RasterizeSurfaceOptions,
): HTMLCanvasElement | null {
  const doc = rootEl?.ownerDocument
  const win = doc?.defaultView ?? null
  if (!doc || typeof doc.createElement !== "function") return null

  const rootBox = boxOf(rootEl)
  const cssW = Math.max(Math.round(options?.width ?? rootBox?.width ?? rootEl.clientWidth ?? 0), 1)
  const cssH = Math.max(Math.round(options?.height ?? rootBox?.height ?? rootEl.clientHeight ?? 0), 1)
  if (cssW <= 0 || cssH <= 0) return null

  const rawDpr = options?.dpr ?? (win?.devicePixelRatio || 1)
  let dpr = clamp(Number.isFinite(rawDpr) ? rawDpr : 1, 1, 2)
  const maxDim = Math.max(cssW, cssH)
  if (maxDim * dpr > MAX_TEXTURE_DIM) {
    dpr = MAX_TEXTURE_DIM / maxDim
  }
  const backingW = Math.max(1, Math.round(cssW * dpr))
  const backingH = Math.max(1, Math.round(cssH * dpr))

  const canvas = doc.createElement("canvas")
  canvas.width = backingW
  canvas.height = backingH
  let ctx: CanvasRenderingContext2D | null = null
  try {
    ctx = canvas.getContext("2d", { alpha: false }) ?? canvas.getContext("2d")
  } catch {
    return null
  }
  if (!ctx) return null

  const light = detectWavesLightMode(rootEl, options?.theme)
  const bgColor = resolveOpaqueBackground(rootEl, light, options?.background)
  const skipSelector = options?.skipSelector ?? "[data-wave-skip], .one-waves-layer"
  const hiddenSet = new Set<Element>()
  if (options?.hideElements) {
    for (const el of options.hideElements) {
      if (el) hiddenSet.add(el)
    }
  }
  const forceVisibleSet = new Set<Element>()
  if (options?.forceVisibleElements) {
    for (const el of options.forceVisibleElements) {
      if (el) forceVisibleSet.add(el)
    }
  }

  ctx.save()
  ctx.scale(backingW / cssW, backingH / cssH)
  // Fill square opaque surface background so corner refraction always samples surface fill.
  ctx.fillStyle = bgColor
  ctx.fillRect(0, 0, cssW, cssH)

  const rootLeft = rootBox?.left ?? 0
  const rootTop = rootBox?.top ?? 0
  const ascentCache = new Map<string, number>()

  const getAscentShare = (fontStr: string): number => {
    const cached = ascentCache.get(fontStr)
    if (cached !== undefined) return cached
    let share = 0.78
    try {
      ctx!.font = fontStr
      const m = ctx!.measureText("Hg")
      if (m.fontBoundingBoxAscent && m.fontBoundingBoxDescent) {
        share = m.fontBoundingBoxAscent / (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)
      }
    } catch {
      share = 0.78
    }
    ascentCache.set(fontStr, share)
    return share
  }

  const drawTextNode = (textNode: Text, parentEl: Element, st: CSSStyleDeclaration | null) => {
    const raw = textNode.data
    if (!raw || !raw.trim()) return
    const fontSize = cssNum(st, "font-size", 15)
    const fontWeight = cssProp(st, "font-weight") || "400"
    const fontStyle = cssProp(st, "font-style") || "normal"
    const fontFamily = cssProp(st, "font-family") || '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    const color = cssProp(st, "color") || (light ? "#1d1d1f" : "#e6e6e6")
    const textTransform = cssProp(st, "text-transform")
    const decoration = cssProp(st, "text-decoration-line") || cssProp(st, "text-decoration")
    const letterSpacing = cssProp(st, "letter-spacing")
    const wordSpacing = cssProp(st, "word-spacing")
    const fontStr = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`
    const ascentShare = getAscentShare(fontStr)

    ctx!.save()
    ctx!.font = fontStr
    ctx!.fillStyle = color
    ctx!.textBaseline = "alphabetic"
    const extCtx = ctx as CanvasRenderingContext2D & { letterSpacing?: string; wordSpacing?: string }
    try {
      if ("letterSpacing" in extCtx && letterSpacing && letterSpacing !== "normal") extCtx.letterSpacing = letterSpacing
      if ("wordSpacing" in extCtx && wordSpacing && wordSpacing !== "normal") extCtx.wordSpacing = wordSpacing
    } catch {
      // Optional Canvas2D typography extensions.
    }

    const paintLine = (slice: string, box: BoxLike) => {
      const display = applyTextTransform(slice, textTransform)
      if (!display.trim()) return
      const x = box.left - rootLeft
      const y = box.top - rootTop + box.height * ascentShare
      ctx!.fillText(display, x, y)
      if (decoration.includes("underline")) {
        ctx!.fillRect(x, y + Math.max(1.5, fontSize * 0.1), box.width, Math.max(1, fontSize * 0.06))
      }
      if (decoration.includes("line-through")) {
        ctx!.fillRect(x, y - fontSize * 0.3, box.width, Math.max(1, fontSize * 0.06))
      }
    }

    if (typeof doc.createRange === "function") {
      try {
        const range = doc.createRange()
        range.setStart(textNode, 0)
        range.setEnd(textNode, raw.length)
        const rawRects = Array.from(range.getClientRects?.() ?? []).filter(r => r.width > 0.25 && r.height > 0.5)
        if (rawRects.length === 1) {
          paintLine(raw, rawRects[0])
          ctx!.restore()
          return
        }
        if (rawRects.length > 1) {
          // Binary-search exact character boundaries per wrapped visual line.
          const charTopAt = (idx: number): number => {
            try {
              range.setStart(textNode, idx)
              range.setEnd(textNode, idx + 1)
              const rs = range.getClientRects?.()
              return rs && rs.length > 0 ? rs[rs.length - 1].top : -Infinity
            } catch {
              return -Infinity
            }
          }
          let pos = 0
          let guard = 0
          while (pos < raw.length && guard++ < 256) {
            while (pos < raw.length && (raw[pos] === "\n" || raw[pos] === "\r")) pos++
            if (pos >= raw.length) break
            const baseTop = charTopAt(pos)
            if (!Number.isFinite(baseTop)) {
              pos++
              continue
            }
            let lo = pos
            let hi = raw.length - 1
            let end = pos
            while (lo <= hi) {
              const mid = (lo + hi) >> 1
              const top = charTopAt(mid)
              if (Number.isFinite(top) && Math.abs(top - baseTop) <= 3.0) {
                end = mid
                lo = mid + 1
              } else {
                hi = mid - 1
              }
            }
            const sliceEnd = end + 1
            range.setStart(textNode, pos)
            range.setEnd(textNode, sliceEnd)
            const lineRects = Array.from(range.getClientRects?.() ?? []).filter(r => r.width > 0.25 && r.height > 0.5)
            const lineBox = lineRects[0] ?? range.getBoundingClientRect()
            if (lineBox && lineBox.width > 0) {
              paintLine(raw.slice(pos, sliceEnd), lineBox)
            }
            pos = sliceEnd
          }
          ctx!.restore()
          return
        }
      } catch {
        // Fall through to parent element box fallback.
      }
    }

    const pBox = boxOf(parentEl)
    if (pBox && pBox.width > 0 && pBox.height > 0) {
      paintLine(raw, pBox)
    }
    ctx!.restore()
  }

  const parseBeforeContent = (raw: string): string => {
    const trimmed = raw.trim()
    if (!trimmed || trimmed === "none" || trimmed === "normal" || trimmed === '""' || trimmed === "''") return ""
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1).replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    }
    return ""
  }

  const firstTextLineBox = (el: Element): BoxLike | null => {
    if (typeof doc.createRange !== "function") return null
    const findFirstText = (node: Node): Text | null => {
      for (let i = 0; i < node.childNodes.length; i++) {
        const child = node.childNodes[i]
        if (child.nodeType === 3 && (child as Text).data.trim()) return child as Text
        if (child.nodeType === 1) {
          const hit = findFirstText(child)
          if (hit) return hit
        }
      }
      return null
    }
    const textNode = findFirstText(el)
    if (!textNode) return null
    try {
      const range = doc.createRange()
      range.setStart(textNode, 0)
      range.setEnd(textNode, textNode.data.length)
      const rects = Array.from(range.getClientRects?.() ?? []).filter(r => r.width > 0.25 && r.height > 0.5)
      if (rects.length > 0) return rects[0]
      const r = range.getBoundingClientRect()
      if (r && r.width > 0.25 && r.height > 0.5) return r
    } catch {
      // Fall back to element box geometry.
    }
    return null
  }

  const drawListMarkerIfNeeded = (el: Element, box: BoxLike, st: CSSStyleDeclaration | null) => {
    const tag = (el.tagName ?? "").toUpperCase()
    const ownContentType = el.getAttribute?.("data-content-type") ?? ""
    const voiceBlockType = el.getAttribute?.("data-voice-block-type") ?? ""
    // BlockNote wraps `.bn-block-content[data-content-type]` inside `.bn-block-outer[data-voice-block-type]`;
    // skip the outer wrapper so the marker is drawn once on `.bn-block-content` with its ::before gutter.
    if (!ownContentType && voiceBlockType) {
      try {
        if (el.querySelector?.("[data-content-type]")) return
      } catch {
        // Ignore querySelector failures on minimal shims.
      }
    }
    const contentType = ownContentType || voiceBlockType
    const isBullet = contentType === "bulletListItem" || (tag === "LI" && (el.parentElement?.tagName ?? "").toUpperCase() === "UL")
    const isNumbered = contentType === "numberedListItem" || (tag === "LI" && (el.parentElement?.tagName ?? "").toUpperCase() === "OL")
    if (!isBullet && !isNumbered) return
    if (tag === "LI" && cssProp(st, "list-style-type") === "none" && !contentType) return
    try {
      if (el.querySelector?.("[data-voice-marker]")) return
    } catch {
      // Ignore.
    }

    let beforeSt: CSSStyleDeclaration | null = null
    try {
      if (win && typeof win.getComputedStyle === "function") {
        beforeSt = win.getComputedStyle(el, "::before")
      }
    } catch {
      beforeSt = null
    }
    const beforeContent = parseBeforeContent(cssProp(beforeSt, "content"))
    const rawBeforeW = Math.max(cssNum(beforeSt, "width", 0), cssNum(beforeSt, "min-width", 0))
    const beforeW = rawBeforeW >= 10 && rawBeforeW <= 64 ? rawBeforeW : 0
    const beforePadR = beforeW > 0 ? cssNum(beforeSt, "padding-right", 0) : 0
    const beforeJustify = beforeW > 0 ? cssProp(beforeSt, "justify-content") : ""
    const firstChildEl = (el as HTMLElement).firstElementChild ?? null
    const childBox = firstChildEl ? boxOf(firstChildEl) : null
    const childGutterW = childBox && childBox.left - box.left >= 12 && childBox.left - box.left <= 64
      ? childBox.left - box.left
      : 0
    const isBlockNoteItem = Boolean(ownContentType) || /\bbn-block-content\b/.test(el.getAttribute?.("class") ?? "")

    const color = (beforeContent || beforeW > 0 ? cssProp(beforeSt, "color") : "") || cssProp(st, "color") || (light ? "#1d1d1f" : "#e6e6e6")
    const fontSize = cssNum(st, "font-size", 15)
    const fontWeight = cssProp(st, "font-weight") || "400"
    const fontStyle = cssProp(st, "font-style") || "normal"
    const fontFamily = cssProp(st, "font-family") || '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    const fontStr = `${fontStyle} ${fontWeight} ${fontSize}px ${fontFamily}`
    const ascentShare = getAscentShare(fontStr)
    const padLeft = cssNum(st, "padding-left", 0)
    const padTop = cssNum(st, "padding-top", 0)
    const lineHeight = cssNum(st, "line-height", fontSize * 1.5)

    // Align marker vertically to the exact first line baseline (matching drawTextNode).
    const lineBox = firstTextLineBox(el)
    const firstTop = lineBox ? lineBox.top : box.top + padTop
    const firstH = lineBox ? lineBox.height : Math.min(Math.max(box.height - padTop, fontSize), lineHeight)
    const baselineY = firstTop - rootTop + firstH * ascentShare
    const midY = firstTop - rootTop + firstH * 0.5

    // Inline ::before flex gutter (BlockNote's 24px min-width gutter inside [box.left, box.left + gutterW]).
    const gutterW = beforeW >= 12
      ? beforeW
      : childGutterW >= 12
        ? childGutterW
        : isBlockNoteItem && padLeft < 12
          ? 24
          : 0

    const resolveNumberLabel = (): string => {
      if (beforeContent) return beforeContent
      const dataIndex = el.getAttribute?.("data-index")?.trim()
      if (dataIndex) return dataIndex.endsWith(".") ? dataIndex : `${dataIndex}.`
      // Walk BlockNote .bn-block-outer wrappers if present, otherwise direct siblings.
      const outer = (el as HTMLElement).closest?.(".bn-block-outer") ?? null
      if (outer && outer !== el) {
        const prevIndex = outer.getAttribute?.("data-prev-index")?.trim()
        if (prevIndex && prevIndex !== "none") return prevIndex.endsWith(".") ? prevIndex : `${prevIndex}.`
        let ordinal = 1
        let prev = outer.previousElementSibling
        while (prev) {
          let hasNum = false
          try {
            hasNum = Boolean(prev.querySelector?.('[data-content-type="numberedListItem"]'))
          } catch {
            hasNum = false
          }
          if (hasNum) ordinal++
          else break
          prev = prev.previousElementSibling
        }
        return `${ordinal}.`
      }
      let ordinal = 1
      let prev = el.previousElementSibling
      while (prev) {
        const pType = prev.getAttribute?.("data-content-type") ?? prev.getAttribute?.("data-voice-block-type") ?? ""
        if (prev.tagName === el.tagName && (!contentType || pType === contentType)) ordinal++
        else break
        prev = prev.previousElementSibling
      }
      return `${ordinal}.`
    }

    ctx!.save()
    ctx!.fillStyle = color
    if (gutterW >= 12) {
      const gutterLeft = box.left - rootLeft
      const contentW = Math.max(8, gutterW - (beforePadR || 4))
      const centerX = gutterLeft + contentW * 0.5
      if (isBullet) {
        if (beforeContent) {
          ctx!.font = fontStr
          ctx!.textAlign = "center"
          ctx!.textBaseline = "alphabetic"
          ctx!.fillText(beforeContent, centerX, baselineY)
        } else {
          ctx!.beginPath()
          ctx!.arc(centerX, midY, Math.max(2, fontSize * 0.14), 0, Math.PI * 2)
          ctx!.fill()
        }
      } else if (isNumbered) {
        const label = resolveNumberLabel()
        ctx!.font = fontStr
        ctx!.textBaseline = "alphabetic"
        if (!beforeJustify || beforeJustify === "center") {
          ctx!.textAlign = "center"
          ctx!.fillText(label, centerX, baselineY)
        } else {
          ctx!.textAlign = "right"
          ctx!.fillText(label, gutterLeft + Math.max(8, gutterW - 6), baselineY)
        }
      }
    } else {
      const markerX = box.left - rootLeft + (padLeft >= 14 ? padLeft - 10 : -12)
      if (isBullet) {
        ctx!.beginPath()
        ctx!.arc(markerX, midY, Math.max(2, fontSize * 0.14), 0, Math.PI * 2)
        ctx!.fill()
      } else if (isNumbered) {
        const label = resolveNumberLabel()
        ctx!.font = fontStr
        ctx!.textAlign = "right"
        ctx!.textBaseline = "alphabetic"
        ctx!.fillText(label, markerX + 5, baselineY)
      }
    }
    ctx!.restore()
  }

  const walkElement = (el: Element, isRoot: boolean) => {
    if (!isRoot && matchesSkipElement(el, skipSelector, hiddenSet)) return
    const st = computedStyleOf(win, el)
    const forcedVisible = forceVisibleSet.has(el)
    if (!isRoot) {
      if (cssProp(st, "display") === "none" || (!forcedVisible && cssProp(st, "visibility") === "hidden")) return
    }
    const rawOpacity = parseFloat(cssProp(st, "opacity"))
    const elOpacity = forcedVisible ? 1 : rawOpacity
    if (!isRoot && Number.isFinite(elOpacity) && elOpacity <= 0.005) return

    const box = boxOf(el)
    if (!box || box.width <= 0 || box.height <= 0) {
      // Inline display:contents wrappers may report zero rect; still walk their children.
      if (cssProp(st, "display") === "contents") {
        for (let i = 0; i < el.childNodes.length; i++) {
          const child = el.childNodes[i]
          if (child.nodeType === 1) walkElement(child as Element, false)
          else if (child.nodeType === 3) drawTextNode(child as Text, el, st)
        }
      }
      return
    }

    const x = box.left - rootLeft
    const y = box.top - rootTop
    const w = box.width
    const h = box.height
    if (!isRoot && (x + w < -2 || y + h < -2 || x > cssW + 2 || y > cssH + 2)) return

    const tag = (el.tagName ?? "").toUpperCase()
    const rTL = cssNum(st, "border-top-left-radius", 0)
    const rTR = cssNum(st, "border-top-right-radius", 0)
    const rBR = cssNum(st, "border-bottom-right-radius", 0)
    const rBL = cssNum(st, "border-bottom-left-radius", 0)

    ctx!.save()
    if (!isRoot && Number.isFinite(elOpacity) && elOpacity < 1) {
      ctx!.globalAlpha *= clamp01(elOpacity)
    }

    // 1. Background fill (skip solid fill on root since we already filled full square canvas).
    if (!isRoot) {
      const bg = parseCssColor(cssProp(st, "background-color"))
      if (bg && bg.a > 0.005) {
        traceRoundedRect(ctx!, x, y, w, h, rTL, rTR, rBR, rBL)
        ctx!.fillStyle = `rgba(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)}, ${bg.a})`
        ctx!.fill()
      }
    }

    // 2. Borders & hairlines (skip rootEl's own outer border, which frames .one-waves-layer via CSS,
    // so anticipation pull never drags a duplicate outer border inward; keep all inner chrome hairlines).
    const btW = isRoot ? 0 : cssNum(st, "border-top-width", 0)
    const brW = isRoot ? 0 : cssNum(st, "border-right-width", 0)
    const bbW = isRoot ? 0 : cssNum(st, "border-bottom-width", 0)
    const blW = isRoot ? 0 : cssNum(st, "border-left-width", 0)
    const btS = cssProp(st, "border-top-style")
    const brS = cssProp(st, "border-right-style")
    const bbS = cssProp(st, "border-bottom-style")
    const blS = cssProp(st, "border-left-style")
    const btC = cssProp(st, "border-top-color")
    const brC = cssProp(st, "border-right-color")
    const bbC = cssProp(st, "border-bottom-color")
    const blC = cssProp(st, "border-left-color")

    const uniformBorder =
      btW > 0 &&
      btW === brW &&
      btW === bbW &&
      btW === blW &&
      btS !== "none" &&
      btS === brS &&
      btS === bbS &&
      btS === blS &&
      btC === brC &&
      btC === bbC &&
      btC === blC

    if (uniformBorder) {
      const parsed = parseCssColor(btC)
      if (parsed && parsed.a > 0.005) {
        const inset = btW * 0.5
        traceRoundedRect(
          ctx!,
          x + inset,
          y + inset,
          Math.max(w - btW, 0),
          Math.max(h - btW, 0),
          Math.max(rTL - inset, 0),
          Math.max(rTR - inset, 0),
          Math.max(rBR - inset, 0),
          Math.max(rBL - inset, 0),
        )
        ctx!.strokeStyle = btC
        ctx!.lineWidth = btW
        ctx!.stroke()
      }
    } else {
      const drawEdge = (bw: number, bs: string, bc: string, x1: number, y1: number, x2: number, y2: number) => {
        if (bw <= 0 || !bs || bs === "none" || bs === "hidden") return
        const parsed = parseCssColor(bc)
        if (!parsed || parsed.a <= 0.005) return
        ctx!.beginPath()
        ctx!.moveTo(x1, y1)
        ctx!.lineTo(x2, y2)
        ctx!.strokeStyle = bc
        ctx!.lineWidth = bw
        ctx!.stroke()
      }
      drawEdge(btW, btS, btC, x, y + btW * 0.5, x + w, y + btW * 0.5)
      drawEdge(brW, brS, brC, x + w - brW * 0.5, y, x + w - brW * 0.5, y + h)
      drawEdge(bbW, bbS, bbC, x, y + h - bbW * 0.5, x + w, y + h - bbW * 0.5)
      drawEdge(blW, blS, blC, x + blW * 0.5, y, x + blW * 0.5, y + h)
    }

    // 3. Special replaced / vector elements.
    if (tag === "SVG") {
      drawInlineSvgElement(ctx!, el, win, rootLeft, rootTop)
      ctx!.restore()
      return
    }
    if (tag === "IMG") {
      drawSafeImage(ctx!, el as HTMLImageElement, x, y, w, h, doc, win)
      ctx!.restore()
      return
    }
    if (tag === "CANVAS") {
      try {
        const srcCanvas = el as HTMLCanvasElement
        if (srcCanvas.width > 0 && srcCanvas.height > 0) ctx!.drawImage(srcCanvas, x, y, w, h)
      } catch {
        // Ignore tainted foreign canvas.
      }
      ctx!.restore()
      return
    }
    if (tag === "INPUT") {
      const inp = el as HTMLInputElement
      if (inp.type === "checkbox") {
        const checked = inp.checked === true || inp.getAttribute("aria-checked") === "true"
        const size = Math.min(w, h, 16)
        const bx = x + (w - size) * 0.5
        const by = y + (h - size) * 0.5
        traceRoundedRect(ctx!, bx, by, size, size, 3, 3, 3, 3)
        if (checked) {
          ctx!.fillStyle = cssProp(st, "accent-color") || (light ? "#1558d6" : "#8ab4f8")
          ctx!.fill()
          ctx!.beginPath()
          ctx!.moveTo(bx + size * 0.24, by + size * 0.52)
          ctx!.lineTo(bx + size * 0.44, by + size * 0.72)
          ctx!.lineTo(bx + size * 0.78, by + size * 0.3)
          ctx!.strokeStyle = "#ffffff"
          ctx!.lineWidth = 1.75
          ctx!.lineCap = "round"
          ctx!.lineJoin = "round"
          ctx!.stroke()
        } else {
          ctx!.strokeStyle = cssProp(st, "border-color") || (light ? "rgba(0,0,0,0.28)" : "rgba(255,255,255,0.34)")
          ctx!.lineWidth = 1.25
          ctx!.stroke()
        }
      } else if (inp.value) {
        const padL = cssNum(st, "padding-left", 6)
        const fontSize = cssNum(st, "font-size", 14)
        const fontFamily = cssProp(st, "font-family") || "sans-serif"
        ctx!.font = `${cssProp(st, "font-weight") || "400"} ${fontSize}px ${fontFamily}`
        ctx!.fillStyle = cssProp(st, "color") || (light ? "#1d1d1f" : "#e6e6e6")
        ctx!.textBaseline = "middle"
        ctx!.fillText(inp.value, x + padL, y + h * 0.5)
      }
      ctx!.restore()
      return
    }
    if (tag === "TEXTAREA") {
      const ta = el as HTMLTextAreaElement
      if (ta.value) {
        const padL = cssNum(st, "padding-left", 6)
        const padT = cssNum(st, "padding-top", 6)
        drawWrappedFallbackText(
          ctx!,
          ta.value,
          { x: x + padL, y: y + padT, w: Math.max(w - padL * 2, 20), h: Math.max(h - padT * 2, 20) },
          ta,
          win,
          light,
        )
      }
      ctx!.restore()
      return
    }

    // 4. List markers.
    drawListMarkerIfNeeded(el, box, st)

    // 5. Clip overflow containers before painting descendants.
    const ov = cssProp(st, "overflow")
    const ovX = cssProp(st, "overflow-x")
    const ovY = cssProp(st, "overflow-y")
    const clips =
      !isRoot &&
      (ov === "hidden" ||
        ov === "clip" ||
        ov === "auto" ||
        ov === "scroll" ||
        ovX === "hidden" ||
        ovY === "hidden")
    if (clips) {
      traceRoundedRect(ctx!, x, y, w, h, rTL, rTR, rBR, rBL)
      ctx!.clip()
    }

    // 6. Walk children in DOM paint order (elements + text nodes).
    const kids = el.childNodes
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i]
      if (child.nodeType === 1) {
        walkElement(child as Element, false)
      } else if (child.nodeType === 3) {
        drawTextNode(child as Text, el, st)
      }
    }

    ctx!.restore()
  }

  walkElement(rootEl, true)

  if (options?.fallbackText && options.fallbackText.text.trim()) {
    drawWrappedFallbackText(
      ctx,
      options.fallbackText.text,
      options.fallbackText.rect,
      options.fallbackText.sourceEl,
      win,
      light,
    )
  }

  ctx.restore()
  return canvas
}

// ---------------------------------------------------------------------------------------------
// Runtime entry points (delegating to the content-only Siri Wave engine)
// ---------------------------------------------------------------------------------------------

/**
 * Glyph-only tap-pressure anticipation (delegates to `startSiriWaveAnticipation`): the words inside
 * `stageEl` take a soft glyph-clipped iridescent breath while the control is held. No word moves;
 * no layer on `canvasEl`, no rim, no container blur or warp.
 */
export function startWavesAnticipation(options: WavesAnticipationOptions): WavesAnticipationHandle {
  return startSiriWaveAnticipation({
    canvasEl: options.canvasEl,
    stageEl: options.stageEl,
    targetEl: options.targetEl,
    blockIds: options.blockIds,
    origin: options.origin,
    pointerEvent: options.pointerEvent,
    theme: options.theme,
    reducedMotion: options.reducedMotion,
    scheduler: options.scheduler,
    calibration: options.calibration,
  })
}

/**
 * Plays the Waves transformation through the content-only Siri Wave engine (layer also carries
 * `.one-waves-layer`): an in-place refractive crest swap on the content pixels only. Zero
 * container overlay: no full-surface canvas, rim or band.
 */
export function runWavesTransform(options: WavesTransitionOptions): FormatTransitionHandle {
  const {
    waveType: _waveType,
    palette: _palette,
    preCapturedRawCanvas: _preCapturedRawCanvas,
    preCapturedFormattedCanvas: _preCapturedFormattedCanvas,
    ...rest
  } = options
  return runSiriWaveTransform({ ...rest, layerClass: "one-waves-layer" })
}
