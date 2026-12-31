/**
 * Simplified, Calm, Strictly Content-Only Blueprint Transition (`"blueprint"`).
 *
 * Calm architectural drafting: 900ms forward / 640ms reverse / 160ms reduced-motion opacity crossfade.
 * Built on `./content-transform.ts` with ZERO container effects (no drafting ground wash,
 * no container grid, no dot matrix, no corner registration crosses, no scan beam curtain,
 * no status telemetry badge, no reticle inspection boxes, no Canvas2D marching squares)
 * and ZERO chaotic horizontal word flying.
 *
 * Clean 3-phase content-only drafting choreography (900ms forward):
 * - Phase 1 (0-28%, Scan): Raw text lines calmly crossfade into crisp 1.5px dotted wireframe
 *   strokes (`stroke-dasharray: 0 4.8`, gentle dot flow in `--one-bp-ink`) drawn strictly over
 *   each measured text line's own width and vertical midpoint.
 * - Phase 2 (22-68%, Draft): Dotted line wireframes glide smoothly in Y-position and width ONLY
 *   onto the formatted paragraph & list line rects. Newly promoted H2/H3 headings render as crisp
 *   dotted-stroke SVG `<text>` glyph outlines (`.one-bp-glyph-text`, Latin & CJK safe) paired with
 *   a single 1px dotted baseline rule strictly matching the heading's text width. Newly formed
 *   lists get a single 1px dotted vertical indent guide + minimal marker ornaments + quiet
 *   borderless monospace stamps (`H2`, `H3`; `•` / `1.` only for a list run that draws no marker).
 *   Wires never slash across a promoted heading's band (they fade while crossing it) and never
 *   reach into a list's marker gutter (their left end starts at the list's text). Rich elements (`<img>`, `<figure>`,
 *   tables, code blocks) perform a calm vertical FLIP glide framed by 4px architectural corner
 *   ticks + thin dotted outline tightly hugging their visible media bounds.
 * - Phase 3 (60-100%, Resolve): A clean feathered top-to-bottom reveal sharpens the live formatted
 *   text & rich media in place (brief `--one-bp-ink` tint settling cleanly to `var(--foreground)`),
 *   while all dotted wireframes, stroked heading outlines, guides, ticks, and stamps dissolve to 0.
 *
 * Pure DOM/TS/SVG. Zero React, zero design-system, zero icon-library imports. SSR safe and
 * synchronously interruptible (`cancel()` / `settle()` leave 0 residual nodes or inline styles).
 *
 * MIT licensed. Original implementation for @phil8-li/open-note-editor.
 */

import {
  createFeatherMask,
  createStyleLedger,
  transitionViewport,
  extractContentUnits,
  flipAt,
  matchContentUnits,
  runReducedMotionCrossfade,
  toContentRect,
  unionRects,
  type ContentBlockMeta,
  type ContentExtraction,
  type ContentMatchResult,
  type ContentRect,
  type ContentTransformOrigin,
  type EnteredMarker,
  type EnteredRich,
  type ExitedMarker,
  type ExitedRich,
  type MatchedMarker,
  type MatchedRich,
  type MarkerUnit,
  type TypographySnapshot,
  type WordUnit,
} from "./content-transform.ts"

// ---------------------------------------------------------------------------------------------
// Public types (100% backwards-compatible with downstream callers)
// ---------------------------------------------------------------------------------------------

export type BlueprintBlockType =
  | "heading"
  | "paragraph"
  | "bulletListItem"
  | "numberedListItem"
  | "checkListItem"
  | "quote"

/** Structurally identical to `VoiceFormattedBlock`, so formatter output passes straight in. */
export type BlueprintTargetBlock = {
  id: string
  type: BlueprintBlockType
  level?: 2 | 3
  checked?: boolean
  text: string
  sourceSpan?: { start: number; end: number; rawText: string }
}

export type BlueprintBlockTag = "H2" | "H3" | "LIST" | "1. LIST" | "CHECKLIST" | "QUOTE" | "TEXT"

export type BlueprintPhaseName = "scan-in" | "morph" | "resolve" | "done" | "cancelled"

/** The short phase names reported to `onPhaseChange`. */
export type BlueprintPhase = "scan" | "morph" | "resolve" | "done"

export type BlueprintDirection = "raw-to-formatted" | "formatted-to-raw"

export type BlueprintRect = {
  x: number
  y: number
  w: number
  h: number
  text?: string
  start?: number
  end?: number
}

export type BlueprintBlockRect = BlueprintRect & {
  id: string
  type: BlueprintBlockType
  level?: 2 | 3
  checked?: boolean
  tag: BlueprintBlockTag
  sourceSpan?: { start: number; end: number; rawText: string }
}

export type BlueprintMorphPair = {
  kind: "matched" | "added" | "gone"
  from?: BlueprintRect
  to?: BlueprintBlockRect
}

/** A frame clock. Tests inject one; browsers use `requestAnimationFrame`. */
export type BlueprintScheduler = {
  now: () => number
  requestFrame: (callback: (time: number) => void) => unknown
  cancelFrame: (handle: unknown) => void
}

type BlueprintSharedOptions = {
  stageEl: HTMLElement
  /** Default `"raw-to-formatted"`. */
  direction?: BlueprintDirection
  /** Default 900ms raw to formatted, 640ms formatted to raw. `0` settles at once. */
  durationMs?: number
  /** Forces the reduced path. The OS `prefers-reduced-motion: reduce` setting always applies. */
  reducedMotion?: boolean
  onPhase?: (phase: BlueprintPhaseName) => void
  onPhaseChange?: (phase: BlueprintPhase) => void
  onComplete?: () => void
  /** Settle when the user presses on the stage. Default `true`. Keyboard settling belongs to the host. */
  settleOnPointerDown?: boolean
  scheduler?: BlueprintScheduler
  /** Accepted for uniform dispatcher compatibility. */
  origin?: ContentTransformOrigin | null
  /** Optional explicit theme hint (auto-inherited from CSS roles by default). */
  theme?: "light" | "dark"
  /** Accepted for uniform dispatcher compatibility; ignored (zero container effects). */
  canvasEl?: HTMLElement
  /** Accepted for uniform dispatcher compatibility. */
  pressure?: number
}

export type BlueprintTransitionOptions = BlueprintSharedOptions & {
  rawEl: HTMLElement
  formattedEl: HTMLElement
  rawTranscript: string
  formattedBlocks: readonly BlueprintTargetBlock[]
  detectedLanguages?: readonly ("en" | "zh")[]
}

/** Loose semantic metadata for the generic from/to form. */
export type BlueprintBlockMeta = {
  id?: string
  type: string
  level?: number
  checked?: boolean
  text: string
  sourceSpan?: { start: number; end: number; rawText?: string }
}

export type BlueprintTransformOptions = BlueprintSharedOptions & {
  fromEl: HTMLElement
  toEl: HTMLElement
  blocks?: readonly BlueprintBlockMeta[]
  detectedLanguages?: readonly string[]
  rawTranscript?: string
}

export type BlueprintTransitionHandle = {
  /** Stops at once, restores every inline style, resolves `finished` with `"cancelled"`. Idempotent. */
  cancel: () => void
  /** Jumps to the end state, restores every inline style, resolves `finished` with `"completed"`. Idempotent. */
  settle: () => void
  readonly finished: Promise<"completed" | "cancelled">
}

export type BlueprintTransformHandle = BlueprintTransitionHandle

export type BlueprintPhaseProgress = {
  /** Overall progress, 0 to 1. */
  t: number
  phase: BlueprintPhase
  scan: number
  morph: number
  resolve: number
}

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

export const BLUEPRINT_DURATION_MS = 900
export const BLUEPRINT_REVERSE_DURATION_MS = 640
export const BLUEPRINT_REDUCED_MOTION_MS = 160

/** Calm overlapping 3-phase windows: Scan (0-28%), Draft/Morph (22-68%), Resolve (60-100%). */
export const BLUEPRINT_PHASE_WINDOWS: Readonly<Record<"scan" | "morph" | "resolve", readonly [number, number]>> = {
  scan: [0, 0.28],
  morph: [0.22, 0.68],
  resolve: [0.60, 1],
}

export const BLUEPRINT_CJK_PATTERN = /[\u2E80-\u2FFF\u3000-\u30FF\u3100-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/

const SVG_NS = "http://www.w3.org/2000/svg"
const BLOCK_TYPES: readonly BlueprintBlockType[] = [
  "heading", "paragraph", "bulletListItem", "numberedListItem", "checkListItem", "quote",
]

// ---------------------------------------------------------------------------------------------
// Easing and small math
// ---------------------------------------------------------------------------------------------

/** A CSS `cubic-bezier()` timing function as a plain function of progress. */
export function cubicBezierEasing(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sampleX = (s: number) => ((ax * s + bx) * s + cx) * s
  const sampleY = (s: number) => ((ay * s + by) * s + cy) * s
  const slopeX = (s: number) => (3 * ax * s + 2 * bx) * s + cx
  return (t: number) => {
    if (!(t > 0)) return 0
    if (t >= 1) return 1
    let s = t
    for (let i = 0; i < 8; i++) {
      const error = sampleX(s) - t
      if (Math.abs(error) < 1e-6) return sampleY(s)
      const slope = slopeX(s)
      if (Math.abs(slope) < 1e-6) break
      s -= error / slope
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
      s = (lo + hi) / 2
    }
    return sampleY(s)
  }
}

/** Crisp architectural rule sketch (`cubic-bezier(0.16, 1, 0.3, 1)`). */
const EASE_DRAW = cubicBezierEasing(0.16, 1, 0.3, 1)
/** Calm, deliberate vertical wireframe glide (`cubic-bezier(0.25, 0.9, 0.3, 1)`). */
const EASE_MORPH = cubicBezierEasing(0.25, 0.9, 0.3, 1)
/** Quiet opacity reveals and feathered resolve (`cubic-bezier(0.22, 1, 0.36, 1)`). */
const EASE_REVEAL = cubicBezierEasing(0.22, 1, 0.36, 1)

const clamp01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const span = (v: number, a: number, b: number) => (b <= a ? (v >= b ? 1 : 0) : clamp01((v - a) / (b - a)))
const fmt = (n: number) => {
  const v = Math.round(n * 100) / 100
  return String(v === 0 ? 0 : v)
}
const px = (n: number) => `${fmt(n)}px`

/** Progress at which a matched (already listed) marker starts to fade in. */
const MARKER_MATCHED_FADE_IN = 0.04
/** Progress at which a newly entered marker starts to fade in (lower rows start later). */
const enteredMarkerStart = (moveS: number) => 0.26 + moveS * 0.10
/** Progress at which a promoted heading's dotted outline starts to draw (lower rows start later). */
const headingOutlineStart = (normY: number) => 0.26 + normY * 0.075
/** A wire guard reaches full strength over this much progress, ending as its mark starts to draw. */
const GUARD_LEAD = 0.10
/** Symmetric ease (smoothstep) for the wire guards: no steep start, so a wire never snaps. */
const guardOn = (f: number, start: number) => {
  const t = span(f, Math.max(0, start - GUARD_LEAD), start)
  return t * t * (3 - 2 * t)
}
/** Vertical feather (px) over which a wire fades as it nears a promoted heading's band. */
const HEADING_FEATHER_PX = 12
/** Vertical feather (px) over which a wire's left end steps into a list run's text start. */
const GUTTER_FEATHER_PX = 12

// ---------------------------------------------------------------------------------------------
// Preserved label helpers
// ---------------------------------------------------------------------------------------------

function normalizeLanguage(value: string): "en" | "zh" | null {
  const v = value.trim().toLowerCase()
  if (v.startsWith("zh") || v === "cmn" || v === "chinese" || v === "中文") return "zh"
  if (v.startsWith("en") || v === "english") return "en"
  return null
}

export function blueprintTagForBlock(block: Pick<BlueprintTargetBlock, "type" | "level">): BlueprintBlockTag {
  switch (block.type) {
    case "heading": return block.level === 3 ? "H3" : "H2"
    case "bulletListItem": return "LIST"
    case "numberedListItem": return "1. LIST"
    case "checkListItem": return "CHECKLIST"
    case "quote": return "QUOTE"
    default: return "TEXT"
  }
}

export function blueprintRawTag(detectedLanguages?: readonly string[]): string {
  const found = new Set((detectedLanguages ?? []).map(normalizeLanguage))
  const en = found.has("en")
  const zh = found.has("zh")
  if (en && zh) return "RAW · EN+ZH"
  if (zh) return "RAW · ZH"
  if (en) return "RAW · EN"
  return "RAW"
}

/** The architectural callout a block earns, for example `H2 · HEADING` or `CHECK · ACTION`. */
export function blueprintCalloutForBlock(block: { type: string; level?: number; checked?: boolean }): string {
  const type = coerceBlockType(block.type, block.level)
  switch (type.type) {
    case "heading": return `H${type.level === 3 ? 3 : 2} · HEADING`
    case "bulletListItem": return "UL · BULLET"
    case "numberedListItem": return "OL · STEP"
    case "checkListItem": return block.checked ? "CHECK · DONE" : "CHECK · ACTION"
    case "quote": return "QUOTE"
    default: return "P · PROSE"
  }
}

/** Languages in the order given, for example `ZH + EN`. */
export function blueprintLanguageLabel(detectedLanguages?: readonly string[]): string {
  const seen: string[] = []
  for (const value of detectedLanguages ?? []) {
    const lang = normalizeLanguage(value)
    if (lang && !seen.includes(lang)) seen.push(lang)
  }
  return seen.map(lang => lang.toUpperCase()).join(" + ")
}

/** The status line, for example `ZH + EN · STRUCTURING`. */
export function blueprintTelemetry(
  detectedLanguages: readonly string[] | undefined,
  phase: BlueprintPhase,
  direction: BlueprintDirection = "raw-to-formatted",
): string {
  const words = direction === "raw-to-formatted"
    ? { scan: "SCANNING", morph: "STRUCTURING", resolve: "POLISHING", done: "POLISHED" }
    : { scan: "SCANNING", morph: "RESTORING RAW", resolve: "RESOLVING", done: "RAW" }
  const label = blueprintLanguageLabel(detectedLanguages)
  return label ? `${label} · ${words[phase]}` : words[phase]
}

// ---------------------------------------------------------------------------------------------
// Preserved pure geometry helpers
// ---------------------------------------------------------------------------------------------

/** Linear progress of each overlapping phase window at `elapsedMs`. */
export function computePhaseProgress(elapsedMs: number, durationMs: number = BLUEPRINT_DURATION_MS): BlueprintPhaseProgress {
  const t = durationMs > 0 ? clamp01(elapsedMs / durationMs) : 1
  const w = BLUEPRINT_PHASE_WINDOWS
  const phase: BlueprintPhase = t >= 1 ? "done" : t >= w.resolve[0] ? "resolve" : t >= w.morph[0] ? "morph" : "scan"
  return {
    t,
    phase,
    scan: span(t, w.scan[0], w.scan[1]),
    morph: span(t, w.morph[0], w.morph[1]),
    resolve: span(t, w.resolve[0], w.resolve[1]),
  }
}

/** Linear interpolation of position and size. Progress is clamped, so nothing overshoots. */
export function interpolateRect(from: BlueprintRect, to: BlueprintRect, t: number): BlueprintRect {
  const k = clamp01(t)
  return { x: lerp(from.x, to.x, k), y: lerp(from.y, to.y, k), w: lerp(from.w, to.w, k), h: lerp(from.h, to.h, k) }
}

const MAX_MATCH_COST = 0.6

/**
 * Pairs raw line rects with target block rects. Source spans decide first, then greedy lowest
 * normalized geometric cost. Unpaired raw lines are `gone`; unpaired targets are `added`.
 */
export function matchBlueprintRects(
  rawRects: readonly BlueprintRect[],
  targetRects: readonly BlueprintBlockRect[],
): BlueprintMorphPair[] {
  type Ranked = { pair: BlueprintMorphPair; target: number; raw: number }
  const ranked: Ranked[] = []
  const usedRaw = new Set<number>()
  const usedTarget = new Set<number>()

  targetRects.forEach((target, ti) => {
    const sourceSpan = target.sourceSpan
    if (!sourceSpan || !(sourceSpan.end > sourceSpan.start)) return
    rawRects.forEach((raw, ri) => {
      if (typeof raw.start !== "number" || typeof raw.end !== "number") return
      const overlap = Math.min(sourceSpan.end, raw.end) - Math.max(sourceSpan.start, raw.start)
      if (overlap <= 0) return
      ranked.push({ pair: { kind: "matched", from: raw, to: target }, target: ti, raw: ri })
      usedRaw.add(ri)
      usedTarget.add(ti)
    })
  })

  const all = [...rawRects, ...targetRects]
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const r of all) {
    minX = Math.min(minX, r.x)
    minY = Math.min(minY, r.y)
    maxX = Math.max(maxX, r.x + r.w)
    maxY = Math.max(maxY, r.y + r.h)
  }
  const extentW = Math.max(1, maxX - minX)
  const extentH = Math.max(1, maxY - minY)
  const candidates: Array<{ cost: number; raw: number; target: number }> = []
  rawRects.forEach((raw, ri) => {
    if (usedRaw.has(ri)) return
    targetRects.forEach((target, ti) => {
      if (usedTarget.has(ti)) return
      const dx = (raw.x + raw.w / 2 - (target.x + target.w / 2)) / extentW
      const dy = (raw.y + raw.h / 2 - (target.y + target.h / 2)) / extentH
      const size = Math.abs(raw.w - target.w) / Math.max(raw.w, target.w, 1)
        + Math.abs(raw.h - target.h) / Math.max(raw.h, target.h, 1)
      candidates.push({ cost: Math.hypot(dx, dy) + 0.35 * size, raw: ri, target: ti })
    })
  })
  candidates.sort((a, b) => a.cost - b.cost || a.raw - b.raw || a.target - b.target)
  for (const candidate of candidates) {
    if (candidate.cost > MAX_MATCH_COST) break
    if (usedRaw.has(candidate.raw) || usedTarget.has(candidate.target)) continue
    usedRaw.add(candidate.raw)
    usedTarget.add(candidate.target)
    ranked.push({
      pair: { kind: "matched", from: rawRects[candidate.raw], to: targetRects[candidate.target] },
      target: candidate.target,
      raw: candidate.raw,
    })
  }

  targetRects.forEach((target, ti) => {
    if (!usedTarget.has(ti)) ranked.push({ pair: { kind: "added", to: target }, target: ti, raw: -1 })
  })
  rawRects.forEach((raw, ri) => {
    if (!usedRaw.has(ri)) ranked.push({ pair: { kind: "gone", from: raw }, target: Infinity, raw: ri })
  })
  ranked.sort((a, b) => a.target - b.target || a.raw - b.raw)
  return ranked.map(item => item.pair)
}

/** `matchBlueprintRects` for loosely described blocks. */
export function matchLineToBlocks(
  lines: readonly BlueprintRect[],
  blocks: readonly (BlueprintRect & Partial<Omit<BlueprintBlockRect, keyof BlueprintRect>>)[],
): BlueprintMorphPair[] {
  return matchBlueprintRects(lines, blocks.map((block, index) => {
    const type = coerceBlockType(block.type ?? "paragraph", block.level)
    return {
      ...block,
      id: block.id ?? `block-${index}`,
      type: type.type,
      level: type.level,
      tag: block.tag ?? blueprintTagForBlock(type),
    }
  }))
}

// ---------------------------------------------------------------------------------------------
// Option normalization & DOM helpers
// ---------------------------------------------------------------------------------------------

function coerceBlockType(value: string, level?: number): { type: BlueprintBlockType; level?: 2 | 3 } {
  const v = (value || "").trim()
  if ((BLOCK_TYPES as readonly string[]).includes(v)) {
    const type = v as BlueprintBlockType
    return type === "heading" ? { type, level: level === 3 || (level ?? 2) > 3 ? 3 : 2 } : { type }
  }
  const key = v.toLowerCase()
  const heading = /^h([1-6])$/.exec(key)
  if (heading) return { type: "heading", level: Number(heading[1]) >= 3 ? 3 : 2 }
  if (["bullet", "bullets", "ul", "bulleted", "list", "bulletlist"].includes(key)) return { type: "bulletListItem" }
  if (["numbered", "ol", "ordered", "step", "steps", "1. list"].includes(key)) return { type: "numberedListItem" }
  if (["check", "checklist", "todo", "task", "action"].includes(key)) return { type: "checkListItem" }
  if (["quote", "blockquote"].includes(key)) return { type: "quote" }
  if (key === "heading") return { type: "heading", level: level === 3 ? 3 : 2 }
  return { type: "paragraph" }
}

type Normalized = {
  stage: HTMLElement
  fromEl: HTMLElement | null
  toEl: HTMLElement | null
  rawEl: HTMLElement | null
  formattedEl: HTMLElement | null
  direction: BlueprintDirection
  blocks: ContentBlockMeta[]
  duration: number
  reducedOption: boolean
  transcript: string | null
  origin: ContentTransformOrigin | null
  onPhase?: (phase: BlueprintPhaseName) => void
  onPhaseChange?: (phase: BlueprintPhase) => void
  onComplete?: () => void
  settleOnPointerDown: boolean
  scheduler?: BlueprintScheduler
}

function normalizeOptions(options: BlueprintTransitionOptions | BlueprintTransformOptions): Normalized {
  const direction: BlueprintDirection = options.direction === "formatted-to-raw" ? "formatted-to-raw" : "raw-to-formatted"
  let rawEl: HTMLElement | null
  let formattedEl: HTMLElement | null
  let rawBlocks: readonly (BlueprintBlockMeta | BlueprintTargetBlock)[]
  let transcript: string | null

  if ("fromEl" in options || "toEl" in options) {
    const generic = options as BlueprintTransformOptions
    rawEl = (direction === "raw-to-formatted" ? generic.fromEl : generic.toEl) ?? null
    formattedEl = (direction === "raw-to-formatted" ? generic.toEl : generic.fromEl) ?? null
    rawBlocks = generic.blocks ?? []
    transcript = typeof generic.rawTranscript === "string" ? generic.rawTranscript : null
  } else {
    const contract = options as BlueprintTransitionOptions
    rawEl = contract.rawEl ?? null
    formattedEl = contract.formattedEl ?? null
    rawBlocks = contract.formattedBlocks ?? []
    transcript = typeof contract.rawTranscript === "string" ? contract.rawTranscript : null
  }

  const blocks: ContentBlockMeta[] = rawBlocks.map((b, index) => {
    const coerced = coerceBlockType(b.type, b.level)
    return {
      id: b.id || `block-${index}`,
      type: coerced.type,
      level: coerced.level,
      checked: coerced.type === "checkListItem" ? Boolean(b.checked) : undefined,
      text: b.text ?? "",
    }
  })

  const fallbackDuration = direction === "raw-to-formatted" ? BLUEPRINT_DURATION_MS : BLUEPRINT_REVERSE_DURATION_MS
  const duration = typeof options.durationMs === "number" && Number.isFinite(options.durationMs)
    ? Math.max(0, options.durationMs)
    : fallbackDuration

  return {
    stage: options.stageEl,
    fromEl: direction === "raw-to-formatted" ? rawEl : formattedEl,
    toEl: direction === "raw-to-formatted" ? formattedEl : rawEl,
    rawEl,
    formattedEl,
    direction,
    blocks,
    duration,
    reducedOption: options.reducedMotion === true,
    transcript,
    origin: options.origin ?? null,
    onPhase: options.onPhase,
    onPhaseChange: options.onPhaseChange,
    onComplete: options.onComplete,
    settleOnPointerDown: options.settleOnPointerDown !== false,
    scheduler: options.scheduler,
  }
}

type StyledNode = Element & ElementCSSInlineStyle

function boxOf(el: Element | null | undefined): ContentRect | null {
  try {
    const r = el?.getBoundingClientRect?.()
    return r ? toContentRect(r) : null
  } catch {
    return null
  }
}

function computed(win: Window, el: Element | null | undefined): CSSStyleDeclaration | null {
  try {
    return el ? win.getComputedStyle(el) : null
  } catch {
    return null
  }
}

function cssValue(style: CSSStyleDeclaration | null, prop: string): string {
  try {
    return style?.getPropertyValue(prop)?.trim() ?? ""
  } catch {
    return ""
  }
}

function cssNumber(style: CSSStyleDeclaration | null, prop: string, fallback = 0): number {
  const value = parseFloat(cssValue(style, prop))
  return Number.isFinite(value) ? value : fallback
}

function isRendered(win: Window, el: HTMLElement | null): boolean {
  if (!el || el.isConnected === false) return false
  try {
    if (el.hasAttribute?.("hidden") || el.hidden === true) return false
  } catch {
    return false
  }
  const box = boxOf(el)
  if (!box || box.w * box.h <= 0) return false
  const style = computed(win, el)
  if (cssValue(style, "display") === "none") return false
  if (cssValue(style, "visibility") === "hidden") return false
  const opacity = parseFloat(cssValue(style, "opacity"))
  return !(Number.isFinite(opacity) && opacity < 0.05)
}

function overlapRatio(a: ContentRect, b: ContentRect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  return (w * h) / Math.max(1, Math.min(a.w * a.h, b.w * b.h))
}

/** 4px architectural L-shaped corner ticks tightly hugging a rich element's 4 corners. */
function cornerTicksPath(r: ContentRect, arm = 4): string {
  const a = Math.max(1, Math.min(arm, r.w * 0.4, r.h * 0.4))
  const x0 = fmt(r.x)
  const y0 = fmt(r.y)
  const x1 = fmt(r.x + r.w)
  const y1 = fmt(r.y + r.h)
  return `M${x0} ${fmt(r.y + a)}V${y0}H${fmt(r.x + a)}`
    + `M${fmt(r.x + r.w - a)} ${y0}H${x1}V${fmt(r.y + a)}`
    + `M${x1} ${fmt(r.y + r.h - a)}V${y1}H${fmt(r.x + r.w - a)}`
    + `M${fmt(r.x + a)} ${y1}H${x0}V${fmt(r.y + r.h - a)}`
}

class Painter {
  private cache = new WeakMap<object, Map<string, string>>()

  private memo(node: object): Map<string, string> {
    let map = this.cache.get(node)
    if (!map) {
      map = new Map()
      this.cache.set(node, map)
    }
    return map
  }

  attr(node: Element, name: string, value: string | number): void {
    const v = typeof value === "number" ? fmt(value) : value
    const memo = this.memo(node)
    if (memo.get(name) === v) return
    memo.set(name, v)
    node.setAttribute(name, v)
  }

  css(node: StyledNode, prop: string, value: string): void {
    const key = `style:${prop}`
    const memo = this.memo(node)
    if (memo.get(key) === value) return
    memo.set(key, value)
    if (value === "") node.style.removeProperty(prop)
    else node.style.setProperty(prop, value)
  }

  opacity(node: StyledNode, value: number): void {
    this.css(node, "opacity", String(Math.round(clamp01(value) * 1000) / 1000))
  }
}

function html(doc: Document, tag: string, className: string, styles: Record<string, string> = {}): HTMLElement {
  const el = doc.createElement(tag)
  el.setAttribute("class", className)
  for (const [prop, value] of Object.entries(styles)) el.style?.setProperty(prop, value)
  return el
}

function svg(doc: Document, tag: string, className: string | null, attrs: Record<string, string | number> = {}): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag) as SVGElement
  if (className) el.setAttribute("class", className)
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, typeof value === "number" ? fmt(value) : value)
  return el
}

function defaultScheduler(win: Window): BlueprintScheduler {
  const perf = win.performance ?? (globalThis as { performance?: Performance }).performance
  const now = () => (perf && typeof perf.now === "function" ? perf.now() : Date.now())
  if (typeof win.requestAnimationFrame === "function") {
    return {
      now,
      requestFrame: callback => win.requestAnimationFrame(callback),
      cancelFrame: handle => win.cancelAnimationFrame(handle as number),
    }
  }
  return {
    now,
    requestFrame: callback => win.setTimeout(() => callback(now()), 16),
    cancelFrame: handle => win.clearTimeout(handle as number),
  }
}

function applyTypographyStyles(el: StyledNode, t: TypographySnapshot): void {
  if (t.fontFamily) el.style?.setProperty("font-family", t.fontFamily)
  if (t.fontSize > 0) el.style?.setProperty("font-size", px(t.fontSize))
  if (t.fontWeight) el.style?.setProperty("font-weight", t.fontWeight)
  if (t.fontStyle && t.fontStyle !== "normal") el.style?.setProperty("font-style", t.fontStyle)
  if (t.lineHeight > 0) el.style?.setProperty("line-height", px(t.lineHeight))
  if (t.letterSpacing && t.letterSpacing !== "normal") el.style?.setProperty("letter-spacing", t.letterSpacing)
  if (t.wordSpacing && t.wordSpacing !== "normal" && t.wordSpacing !== "0px") {
    el.style?.setProperty("word-spacing", t.wordSpacing)
  }
  if (t.fontVariantLigatures && t.fontVariantLigatures !== "normal") {
    el.style?.setProperty("font-variant-ligatures", t.fontVariantLigatures)
  }
}

function buildMarkerNode(doc: Document, marker: MarkerUnit): HTMLElement {
  const el = buildMarkerShape(doc, marker)
  if (marker.blockId) el.setAttribute("data-bp-block", marker.blockId)
  return el
}

function buildMarkerShape(doc: Document, marker: MarkerUnit): HTMLElement {
  const base: Record<string, string> = {
    left: px(marker.rect.x),
    top: px(marker.rect.y),
    width: px(marker.rect.w),
    height: px(marker.rect.h),
  }
  if (marker.kind === "bullet") {
    return html(doc, "span", "one-bp-marker one-bp-marker-bullet", base)
  }
  if (marker.kind === "number") {
    const el = html(doc, "span", "one-bp-marker one-bp-marker-number", {
      ...base,
      "font-size": px(marker.fontSize),
      "line-height": px(marker.rect.h),
    })
    el.textContent = marker.label ?? "1."
    return el
  }
  if (marker.kind === "checkbox") {
    return html(
      doc,
      "span",
      `one-bp-marker one-bp-marker-checkbox${marker.checked ? " is-checked" : ""}`,
      base,
    )
  }
  return html(doc, "span", "one-bp-marker one-bp-marker-quote", base)
}

// ---------------------------------------------------------------------------------------------
// Visual line extraction & calm vertical/width-only wireframe planning
// ---------------------------------------------------------------------------------------------

type VisualLine = {
  lineIndex: number
  blockId: string
  blockType: WordUnit["blockType"]
  headingLevel?: 2 | 3
  rect: ContentRect
  midY: number
  baselineY: number
  text: string
  typography: TypographySnapshot
  words: WordUnit[]
}

const NO_SPACE_BEFORE = /^[,.;:!?)\]}%]/
const NO_SPACE_AFTER = /[(\[{]$/

function joinLineText(words: readonly WordUnit[]): string {
  if (words.length === 0) return ""
  let out = words[0].text
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1]
    const next = words[i]
    const gap = next.rect.x - (prev.rect.x + prev.rect.w)
    const threshold = Math.max(1.2, prev.typography.fontSize * 0.08)
    let needsSpace: boolean
    if (prev.isCjk || next.isCjk) {
      needsSpace = gap > Math.max(2.4, prev.typography.fontSize * 0.16)
    } else if (NO_SPACE_BEFORE.test(next.text) || NO_SPACE_AFTER.test(prev.text)) {
      needsSpace = false
    } else {
      needsSpace = gap > threshold || Math.abs(gap) < 0.05
    }
    out += needsSpace ? ` ${next.text}` : next.text
  }
  return out
}

/** Collapses extracted words into exact per-visual-line rectangles (never full container width). */
function extractVisualLines(extraction: ContentExtraction): VisualLine[] {
  const buckets = new Map<string, WordUnit[]>()
  for (const w of extraction.words) {
    if (w.rect.w <= 0 || w.rect.h <= 0) continue
    const key = `${w.blockId}\u0000${w.lineIndex}`
    let list = buckets.get(key)
    if (!list) {
      list = []
      buckets.set(key, list)
    }
    list.push(w)
  }

  const lines: VisualLine[] = []
  for (const list of buckets.values()) {
    list.sort((a, b) => a.rect.x - b.rect.x || a.wordIndex - b.wordIndex)
    const x1 = Math.min(...list.map(w => w.rect.x))
    const y1 = Math.min(...list.map(w => w.rect.y))
    const x2 = Math.max(...list.map(w => w.rect.x + w.rect.w))
    const y2 = Math.max(...list.map(w => w.rect.y + w.rect.h))
    const w = Math.max(2, x2 - x1)
    const h = Math.max(2, y2 - y1)
    const first = list[0]
    const fs = first.typography.fontSize > 0 ? first.typography.fontSize : h * 0.72
    const rawBaseline = y1 + (h - fs) * 0.5 + fs * 0.82
    const baselineY = Math.max(y1 + h * 0.68, Math.min(y1 + h * 0.9, rawBaseline))
    lines.push({
      lineIndex: first.lineIndex,
      blockId: first.blockId,
      blockType: first.blockType,
      headingLevel: first.headingLevel,
      rect: { x: x1, y: y1, w, h },
      midY: y1 + h * 0.5,
      baselineY,
      text: joinLineText(list),
      typography: first.typography,
      words: list,
    })
  }

  lines.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
  return lines
}

type WireSpec = {
  kind: "matched" | "added" | "gone"
  /** Destination block id ("" for a gone source line), so a wire never yields to its own heading. */
  blockId: string
  fromX: number
  toX: number
  fromY: number
  toY: number
  fromW: number
  toW: number
  normY: number
  /** True when the destination line is a newly promoted H2/H3 heading handed off to `.one-bp-glyph-text`. */
  isPromotedHeading: boolean
}

/**
 * Plans calm, strictly vertical & width-only dotted wireframe paths between source and destination
 * visual lines. Enforces monotonic top-to-bottom ordering and caps horizontal shift to small list
 * indents (0px in split-view, 0px for same-margin paragraphs/headings) so nothing ever scrambles.
 */
function planLineWireframes(
  srcLines: readonly VisualLine[],
  dstLines: readonly VisualLine[],
  match: ContentMatchResult,
  promotedHeadingIds: ReadonlySet<string>,
  persistentSource: boolean,
  targetPaneW: number,
): WireSpec[] {
  const specs: WireSpec[] = []
  const allYs = [...srcLines.map(l => l.midY), ...dstLines.map(l => l.midY)]
  const minY = allYs.length ? Math.min(...allYs) : 0
  const maxY = allYs.length ? Math.max(...allYs) : 1
  const spanY = Math.max(1, maxY - minY)
  const normOf = (y: number) => clamp01((y - minY) / spanY)

  // Map source lineIndex -> array index in srcLines.
  const srcIndexByLine = new Map<number, number>()
  srcLines.forEach((line, i) => srcIndexByLine.set(line.lineIndex, i))

  // Majority vote from matched words: for each destination lineIndex, pick its primary source line.
  const votesByDstLine = new Map<number, Map<number, number>>()
  for (const m of match.matchedWords) {
    const si = srcIndexByLine.get(m.source.lineIndex)
    if (si === undefined) continue
    let counts = votesByDstLine.get(m.dest.lineIndex)
    if (!counts) {
      counts = new Map()
      votesByDstLine.set(m.dest.lineIndex, counts)
    }
    counts.set(si, (counts.get(si) ?? 0) + 1)
  }

  // Assign each destination line a monotonic source anchor index (if srcLines exist).
  const srcCount = srcLines.length
  const dstCount = dstLines.length
  const usedSrc = new Set<number>()
  let lastSrc = -1

  const clampFromW = (w: number) => (persistentSource && targetPaneW > 0 ? Math.min(w, targetPaneW) : w)
  const resolveStartX = (fromX: number, toX: number) => {
    if (persistentSource) return toX
    // Allow only a gentle list-indent settle (<= 44px); never fly horizontally across columns.
    return Math.abs(toX - fromX) <= 44 ? fromX : toX
  }
  /**
   * A wire never reaches left of its destination line's start. When the destination is indented
   * (a list item, a quote), the left end starts at the indent and only the right end and the width
   * glide, so the wire never runs across the gutter where that line's `1.` / `•` marker draws.
   */
  const anchorLeft = (fromX: number, fromW: number, toX: number) =>
    fromX < toX ? { fromX: toX, fromW: Math.max(2, fromW - (toX - fromX)) } : { fromX, fromW }

  const dstAnchors: number[] = dstLines.map((dst, di) => {
    if (srcCount === 0) return -1
    const counts = votesByDstLine.get(dst.lineIndex)
    let bestSi = -1
    let bestVotes = 0
    if (counts) {
      for (const [si, count] of counts) {
        if (count > bestVotes || (count === bestVotes && si < bestSi)) {
          bestVotes = count
          bestSi = si
        }
      }
    }
    if (bestSi < 0) {
      bestSi = dstCount <= 1 ? 0 : Math.round((di * (srcCount - 1)) / (dstCount - 1))
    }
    if (bestSi < lastSrc) bestSi = lastSrc
    bestSi = Math.max(0, Math.min(srcCount - 1, bestSi))
    lastSrc = bestSi
    return bestSi
  })

  // First destination line claiming a given source line becomes "matched"; subsequent lines sharing
  // that source line become "added" (unfurling smoothly vertically from the same source line!).
  dstLines.forEach((dst, di) => {
    const si = dstAnchors[di]
    const isPromotedHeading = promotedHeadingIds.has(dst.blockId)
    if (si >= 0) {
      const src = srcLines[si]
      const firstClaim = !usedSrc.has(si)
      usedSrc.add(si)
      const start = anchorLeft(resolveStartX(src.rect.x, dst.rect.x), clampFromW(src.rect.w), dst.rect.x)
      specs.push({
        kind: firstClaim ? "matched" : "added",
        blockId: dst.blockId,
        fromX: start.fromX,
        toX: dst.rect.x,
        fromY: src.midY,
        toY: dst.midY,
        fromW: start.fromW,
        toW: dst.rect.w,
        normY: normOf(dst.midY),
        isPromotedHeading,
      })
    } else {
      specs.push({
        kind: "added",
        blockId: dst.blockId,
        fromX: dst.rect.x,
        toX: dst.rect.x,
        fromY: dst.midY,
        toY: dst.midY,
        fromW: dst.rect.w * 0.72,
        toW: dst.rect.w,
        normY: normOf(dst.midY),
        isPromotedHeading,
      })
    }
  })

  // Unclaimed source lines gently drift vertically toward the nearest destination line and dissolve.
  // In split-view (`persistentSource`), never draw wireframes over the left persistent raw pane.
  if (!persistentSource) {
    srcLines.forEach((src, si) => {
      if (usedSrc.has(si)) return
      let nearestY = src.midY
      let bestDist = Infinity
      for (const dst of dstLines) {
        const dist = Math.abs(dst.midY - src.midY)
        if (dist < bestDist) {
          bestDist = dist
          nearestY = dst.midY
        }
      }
      specs.push({
        kind: "gone",
        blockId: "",
        fromX: src.rect.x,
        toX: src.rect.x,
        fromY: src.midY,
        toY: lerp(src.midY, nearestY, 0.35),
        fromW: src.rect.w,
        toW: src.rect.w * 0.85,
        normY: normOf(src.midY),
        isPromotedHeading: false,
      })
    })
  }

  return specs
}

// ---------------------------------------------------------------------------------------------
// Architectural content-anchored mark planning (forward structural changes only)
// ---------------------------------------------------------------------------------------------

type HeadingOutlineSpec = {
  blockId: string
  x: number
  baselineY: number
  text: string
  typography: TypographySnapshot
  normY: number
}

type HeadingRuleSpec = {
  x1: number
  x2: number
  y: number
  normY: number
}

type ListGuideSpec = {
  x: number
  y1: number
  y2: number
  normY: number
}

type InlineStampSpec = {
  blockId: string
  text: string
  x: number
  y: number
  normY: number
}

/**
 * The vertical band a newly promoted heading draws in (outline, baseline rule and `H2` stamp).
 * Gliding wires of other blocks fade while they cross it, so no dotted line slashes the outline.
 */
type HeadingBandSpec = {
  blockId: string
  y1: number
  y2: number
  normY: number
}

/**
 * The vertical band of one contiguous list run and the x where its text starts. Left of
 * `contentX` sits the marker gutter (`1.`, `•`, checkbox); no wire crosses it once markers show.
 */
type ListBandSpec = {
  blockIds: string[]
  contentX: number
  y1: number
  y2: number
}

/** Distance from `y` to the band `[y1, y2]` (0 inside it). */
function bandDistance(y: number, y1: number, y2: number): number {
  return y < y1 ? y1 - y : y > y2 ? y - y2 : 0
}

function isListBlockType(type: WordUnit["blockType"]): boolean {
  return type === "bulletListItem" || type === "numberedListItem" || type === "checkListItem"
}

function planStructuralMarks(
  dest: ContentExtraction,
  dstLines: readonly VisualLine[],
  match: ContentMatchResult,
  stageW: number,
): {
  promotedHeadingIds: Set<string>
  headingOutlines: HeadingOutlineSpec[]
  headingRules: HeadingRuleSpec[]
  listGuides: ListGuideSpec[]
  stamps: InlineStampSpec[]
  headingBands: HeadingBandSpec[]
  listBands: ListBandSpec[]
} {
  const promotedHeadingIds = new Set<string>()
  const headingOutlines: HeadingOutlineSpec[] = []
  const headingRules: HeadingRuleSpec[] = []
  const listGuides: ListGuideSpec[] = []
  const stamps: InlineStampSpec[] = []
  const headingBands: HeadingBandSpec[] = []
  const listBands: ListBandSpec[] = []

  const minY = dstLines.length ? Math.min(...dstLines.map(l => l.rect.y)) : 0
  const maxY = dstLines.length ? Math.max(...dstLines.map(l => l.rect.y + l.rect.h)) : 1
  const spanY = Math.max(1, maxY - minY)
  const normOf = (y: number) => clamp01((y - minY) / spanY)

  // Determine which destination blocks experienced a structural change or entered fresh.
  const changedBlocks = new Set<string>()
  for (const m of match.matchedWords) {
    if (m.blockTypeChanged) changedBlocks.add(m.dest.blockId)
  }
  for (const e of match.enteredWords) {
    changedBlocks.add(e.dest.blockId)
  }
  for (const e of match.enteredMarkers) {
    changedBlocks.add(e.marker.blockId)
  }

  // Group destination lines by block in document order.
  type BlockGroup = {
    blockId: string
    blockType: WordUnit["blockType"]
    headingLevel?: 2 | 3
    lines: VisualLine[]
    changed: boolean
  }
  const blockOrder: BlockGroup[] = []
  const byId = new Map<string, BlockGroup>()
  for (const line of dstLines) {
    let group = byId.get(line.blockId)
    if (!group) {
      group = {
        blockId: line.blockId,
        blockType: line.blockType,
        headingLevel: line.headingLevel,
        lines: [],
        changed: changedBlocks.has(line.blockId),
      }
      byId.set(line.blockId, group)
      blockOrder.push(group)
    }
    group.lines.push(line)
  }

  // 1. Newly promoted H2/H3 headings: dotted-stroke SVG <text> outlines + 1px dotted baseline rules + stamps.
  for (const group of blockOrder) {
    if (group.blockType !== "heading" || !group.changed || group.lines.length === 0) continue
    promotedHeadingIds.add(group.blockId)
    for (const line of group.lines) {
      const ny = normOf(line.midY)
      if (line.text.trim()) {
        headingOutlines.push({
          blockId: group.blockId,
          x: line.rect.x,
          baselineY: line.baselineY,
          text: line.text,
          typography: line.typography,
          normY: ny,
        })
      }
      if (line.rect.w > 2) {
        headingRules.push({
          x1: line.rect.x,
          x2: line.rect.x + line.rect.w,
          y: line.rect.y + line.rect.h + 2,
          normY: ny,
        })
      }
    }
    const first = group.lines[0]
    const label = group.headingLevel === 3 ? "H3" : "H2"
    const stampW = 20
    const rightEdge = first.rect.x + first.rect.w
    const placeRight = stageW <= 0 || rightEdge + 8 + stampW <= stageW + 12
    stamps.push({
      blockId: group.blockId,
      text: label,
      x: placeRight ? rightEdge + 8 : Math.max(0, first.rect.x - stampW - 4),
      y: first.rect.y + Math.max(0, (first.rect.h - 14) * 0.5),
      normY: normOf(first.midY),
    })
    // The band covers the outline, the baseline rule 2px under it, and the stamp beside it.
    headingBands.push({
      blockId: group.blockId,
      y1: Math.min(...group.lines.map(l => l.rect.y)) - 2,
      y2: Math.max(...group.lines.map(l => l.rect.y + l.rect.h)) + 4,
      normY: normOf(first.midY),
    })
  }

  // 2. Newly formed list blocks: contiguous runs get one crisp 1px vertical dotted indent guide, plus
  //    1 quiet stamp only when the run draws no marker of its own.
  const markersByBlock = new Map<string, MarkerUnit>()
  for (const m of dest.markers) {
    if (!markersByBlock.has(m.blockId)) markersByBlock.set(m.blockId, m)
  }

  // Marker gutters of every list run that draws markers (new or unchanged lists alike).
  for (let k = 0; k < blockOrder.length; ) {
    if (!isListBlockType(blockOrder[k].blockType) || !markersByBlock.has(blockOrder[k].blockId)) {
      k++
      continue
    }
    let end = k
    while (end + 1 < blockOrder.length && isListBlockType(blockOrder[end + 1].blockType) && markersByBlock.has(blockOrder[end + 1].blockId)) {
      end++
    }
    const run = blockOrder.slice(k, end + 1)
    const lines = run.flatMap(g => g.lines)
    if (lines.length) {
      listBands.push({
        blockIds: run.map(g => g.blockId),
        contentX: Math.min(...lines.map(l => l.rect.x)),
        y1: Math.min(...lines.map(l => l.rect.y)),
        y2: Math.max(...lines.map(l => l.rect.y + l.rect.h)),
      })
    }
    k = end + 1
  }

  let i = 0
  while (i < blockOrder.length) {
    const startBlock = blockOrder[i]
    if (!isListBlockType(startBlock.blockType) || !startBlock.changed || startBlock.lines.length === 0) {
      i++
      continue
    }
    let j = i
    while (
      j + 1 < blockOrder.length &&
      blockOrder[j + 1].blockType === startBlock.blockType &&
      blockOrder[j + 1].changed &&
      blockOrder[j + 1].lines.length > 0
    ) {
      j++
    }
    const run = blockOrder.slice(i, j + 1)
    const runLines = run.flatMap(g => g.lines)
    const firstWordX = Math.min(...runLines.map(l => l.rect.x))
    const y1 = Math.min(...runLines.map(l => l.rect.y))
    const y2 = Math.max(...runLines.map(l => l.rect.y + l.rect.h))
    const indentX = Math.max(1, firstWordX - 6)
    const ny = normOf(y1)

    if (y2 > y1 + 4) {
      listGuides.push({ x: indentX, y1, y2, normY: ny })
    }

    const first = run[0]
    const firstLine = first.lines[0]
    // A list stamp only labels a run that draws no marker of its own. When `.one-bp-marker` already
    // draws `1.` / `•` in the gutter, a second `1.` stamp there smears into `11.` and a double dot.
    if ((first.blockType === "bulletListItem" || first.blockType === "numberedListItem") && !markersByBlock.has(first.blockId)) {
      const label = first.blockType === "numberedListItem" ? "1." : "•"
      const firstRight = firstLine.rect.x + firstLine.rect.w
      const placeInGutter = indentX >= 14
      stamps.push({
        blockId: first.blockId,
        text: label,
        x: placeInGutter ? Math.max(0, indentX - 14) : firstRight + 8,
        y: firstLine.rect.y + Math.max(0, (firstLine.rect.h - 14) * 0.5),
        normY: ny,
      })
    }

    i = j + 1
  }

  return { promotedHeadingIds, headingOutlines, headingRules, listGuides, stamps, headingBands, listBands }
}

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

const activeRuns = new WeakMap<object, BlueprintTransitionHandle>()

const CONTRACT_PHASE: Record<BlueprintPhase, BlueprintPhaseName> = {
  scan: "scan-in",
  morph: "morph",
  resolve: "resolve",
  done: "done",
}

/**
 * Plays the simplified, calm, strictly content-only Blueprint transition between raw text and
 * structured blocks. Starting a run on a stage cancels any run already in flight on that stage.
 */
export function runBlueprintTransform(
  options: BlueprintTransitionOptions | BlueprintTransformOptions,
): BlueprintTransitionHandle {
  const input = normalizeOptions(options)
  const stage = input.stage
  const doc = stage?.ownerDocument ?? (globalThis as { document?: Document }).document
  const win = doc?.defaultView ?? (globalThis as { window?: Window }).window

  let resolveFinished: (value: "completed" | "cancelled") => void = () => {}
  const finished = new Promise<"completed" | "cancelled">(resolve => {
    resolveFinished = resolve
  })
  let stopped = false
  let lastPhase: BlueprintPhase | null = null
  const cleanups: Array<() => void> = []
  const ledger = createStyleLedger()

  const safely = (fn: (() => void) | undefined) => {
    try {
      fn?.()
    } catch {
      // A host callback that throws never strands the stage mid-transition.
    }
  }

  const emit = (phase: BlueprintPhase) => {
    if (lastPhase === phase) return
    lastPhase = phase
    safely(() => input.onPhase?.(CONTRACT_PHASE[phase]))
    safely(() => input.onPhaseChange?.(phase))
  }

  const finish = (outcome: "completed" | "cancelled") => {
    if (stopped) return
    stopped = true
    for (const cleanup of cleanups.splice(0).reverse()) safely(cleanup)
    ledger.restoreAll()
    if (stage && activeRuns.get(stage) === handle) activeRuns.delete(stage)
    if (outcome === "completed") {
      emit("done")
      safely(input.onComplete)
    } else {
      safely(() => input.onPhase?.("cancelled"))
    }
    resolveFinished(outcome)
  }

  const handle: BlueprintTransitionHandle = {
    cancel: () => finish("cancelled"),
    settle: () => finish("completed"),
    finished,
  }

  // Server rendering, detached stage, or no DOM at all: settle immediately and touch nothing.
  if (!stage || !doc || !win || typeof doc.createElement !== "function" || stage.isConnected === false) {
    finish("completed")
    return handle
  }

  activeRuns.get(stage)?.cancel()
  activeRuns.set(stage, handle)

  const scheduler = input.scheduler ?? defaultScheduler(win)
  const startTime = scheduler.now()
  let frameHandle: unknown = null
  cleanups.push(() => {
    if (frameHandle !== null) scheduler.cancelFrame(frameHandle)
    frameHandle = null
  })

  // Reduced-motion detection + live listener.
  let media: MediaQueryList | null = null
  try {
    media = typeof win.matchMedia === "function" ? win.matchMedia("(prefers-reduced-motion: reduce)") : null
  } catch {
    media = null
  }
  const reduced = input.reducedOption || media?.matches === true
  if (media) {
    const onChange = () => {
      if (media?.matches) finish("completed")
    }
    try {
      if (typeof media.addEventListener === "function") {
        media.addEventListener("change", onChange)
        cleanups.push(() => media?.removeEventListener("change", onChange))
      } else if (typeof media.addListener === "function") {
        media.addListener(onChange)
        cleanups.push(() => media?.removeListener(onChange))
      }
    } catch {
      // Older engines without listeners still honour the setting read at start.
    }
  }

  if (input.duration <= 0) {
    finish("completed")
    return handle
  }

  if (input.settleOnPointerDown) {
    const onPointer = () => finish("completed")
    try {
      stage.addEventListener("pointerdown", onPointer, true)
      cleanups.push(() => stage.removeEventListener("pointerdown", onPointer, true))
    } catch {
      // Not every shim has events.
    }
  }

  const startWidth = stage.clientWidth || boxOf(stage)?.w || 0
  const onResize = () => {
    const width = stage.clientWidth || boxOf(stage)?.w || 0
    if (Math.abs(width - startWidth) > 1) finish("completed")
  }
  try {
    win.addEventListener("resize", onResize)
    cleanups.push(() => win.removeEventListener("resize", onResize))
  } catch {
    // Not every shim has events.
  }

  // ---- Reduced-motion path: 160ms opacity crossfade, 0 overlays -------------------------------
  if (reduced) {
    const target = input.toEl
    const source = input.fromEl && input.fromEl !== target && isRendered(win, input.fromEl) ? input.fromEl : null
    const targetBox = target ? boxOf(target) : null
    const sourceBox = source ? boxOf(source) : null
    const overlapping = Boolean(source && targetBox && sourceBox && overlapRatio(sourceBox, targetBox) >= 0.3)

    const crossfade = runReducedMotionCrossfade({
      formattedEl: input.direction === "raw-to-formatted" ? target : (overlapping ? source : null),
      rawEl: input.direction === "raw-to-formatted" ? (overlapping ? source : null) : target,
      direction: input.direction,
      durationMs: Math.min(input.duration, BLUEPRINT_REDUCED_MOTION_MS),
      scheduler,
      onPhaseChange: phase => {
        if (stopped) return
        if (phase === "done") {
          emit("morph")
          emit("resolve")
        }
      },
      onComplete: () => {
        if (!stopped) finish("completed")
      },
    })
    cleanups.push(() => crossfade.cancel())
    emit("scan")
    return handle
  }

  // ---- Full calm content-only Blueprint choreography ------------------------------------------
  const painters: Array<(f: number) => void> = []
  const duration = input.duration

  try {
    setupContentBlueprint()
  } catch {
    finish("completed")
    return handle
  }
  if (stopped) return handle

  const order: BlueprintPhase[] = ["scan", "morph", "resolve"]
  let reached = -1
  const advanceTo = (index: number) => {
    while (reached < index && !stopped) emit(order[++reached])
  }

  let firstFrame = true
  const tick = () => {
    frameHandle = null
    if (stopped) return
    const now = scheduler.now()
    if (stage.isConnected === false || (firstFrame && now - startTime >= 250)) {
      finish("completed")
      return
    }
    firstFrame = false
    const f = clamp01((now - startTime) / duration)
    for (const paint of painters) paint(f)
    const phase = computePhaseProgress(f * duration, duration).phase
    advanceTo(phase === "done" ? 2 : order.indexOf(phase))
    if (f >= 1) {
      finish("completed")
      return
    }
    if (!stopped) frameHandle = scheduler.requestFrame(tick)
  }

  if (scheduler.now() - startTime >= 250) finish("completed")
  else frameHandle = scheduler.requestFrame(tick)
  return handle

  // -------------------------------------------------------------------------------------------

  function setupContentBlueprint(): void {
    const d = doc!
    const w = win!
    const forward = input.direction === "raw-to-formatted"
    const paint = new Painter()

    const stageStyle = computed(w, stage)
    const stageBox = boxOf(stage) ?? { x: 0, y: 0, w: 0, h: 0 }
    const borderTop = stage.clientTop || cssNumber(stageStyle, "border-top-width")
    const borderLeft = stage.clientLeft || cssNumber(stageStyle, "border-left-width")
    const stageRect: ContentRect = {
      x: stageBox.x + borderLeft - (stage.scrollLeft || 0),
      y: stageBox.y + borderTop - (stage.scrollTop || 0),
      w: stage.clientWidth || stageBox.w,
      h: stageBox.h,
    }

    const targetEl = input.toEl
    const sourceEl = input.fromEl && input.fromEl !== targetEl ? input.fromEl : null
    const sourceVisible = isRendered(w, sourceEl)
    const targetBox = targetEl ? boxOf(targetEl) : null
    const sourceBox = sourceVisible && sourceEl ? boxOf(sourceEl) : null
    const persistentSource = Boolean(sourceBox && targetBox && overlapRatio(sourceBox, targetBox) < 0.3)

    // 1. Extract visual lines, markers, and rich media via shared content-transform engine.
    const rawFallback = input.transcript
      ?? (input.rawEl ? ((input.rawEl as HTMLTextAreaElement).value ?? input.rawEl.textContent ?? "") : "")
    const viewport = transitionViewport(w)
    const sourceExtraction = extractContentUnits(sourceEl, stageRect, {
      viewport,
      cloneRich: false,
      idPrefix: "bp-src",
      fallbackText: forward ? rawFallback : undefined,
      blocks: forward ? undefined : input.blocks,
    })
    const destExtraction = extractContentUnits(targetEl, stageRect, {
      viewport,
      idPrefix: "bp-dst",
      fallbackText: forward ? undefined : rawFallback,
      blocks: forward ? input.blocks : undefined,
    })

    const match = matchContentUnits(sourceExtraction, destExtraction, {
      origin: input.origin,
      stageRect,
    })

    const srcLines = extractVisualLines(sourceExtraction)
    const dstLines = extractVisualLines(destExtraction)

    // 2. Lock stage height & positioning via StyleLedger (zero layout shift outside stage).
    const position = cssValue(stageStyle, "position")
    if (!position || position === "static") ledger.setStyle(stage, "position", "relative")
    ledger.setAttr(stage, "data-bp-active", "")
    ledger.setAttr(stage, "data-bp-direction", input.direction)
    ledger.setAttr(stage, "data-bp-phase", "scan")

    const naturalH = stageBox.h
    const contentUnion = unionRects([sourceExtraction.bounds, destExtraction.bounds])
    const contentBottom = Math.max(
      contentUnion.y + contentUnion.h,
      sourceBox ? (sourceBox.y - stageRect.y) + sourceBox.h : 0,
      targetBox ? (targetBox.y - stageRect.y) + targetBox.h : 0,
      0,
    )
    const padBottom = cssNumber(stageStyle, "padding-bottom")
    const borderBottom = cssNumber(stageStyle, "border-bottom-width")
    const requiredH = borderTop + contentBottom + padBottom + borderBottom
    const lockH = Math.max(naturalH, requiredH)
    const borderBox = cssValue(stageStyle, "box-sizing") === "border-box"
    const boxExtras = borderBox ? 0 : borderTop + borderBottom + cssNumber(stageStyle, "padding-top") + padBottom
    const lockValue = Math.max(0, lockH - boxExtras)
    const naturalValue = Math.max(0, naturalH - boxExtras)
    if (lockValue > 0) ledger.setStyle(stage, "min-block-size", px(lockValue))
    if (lockValue > naturalValue + 0.5) {
      painters.push(f => {
        const k = EASE_REVEAL(span(f, 0.6, 0.75))
        ledger.setStyle(stage, "min-block-size", px(lerp(lockValue, naturalValue, k)))
      })
    }

    // 3. Mount ONE strictly content-only overlay layer inside stageEl (zero container effects).
    const layer = html(d, "div", "one-bp-layer", {
      position: "absolute",
      inset: "0",
      "pointer-events": "none",
      "z-index": "25",
      overflow: "visible",
    })
    layer.setAttribute("aria-hidden", "true")
    layer.setAttribute("data-bp-direction", input.direction)
    cleanups.push(() => layer.remove())

    const ghostGroup = !sourceVisible && srcLines.length > 0 ? html(d, "div", "one-bp-ghost") : null
    const richGroup = html(d, "div", "one-bp-rich-layer")
    const markersGroup = html(d, "div", "one-bp-markers")
    const marksSvg = svg(d, "svg", "one-bp-marks", { width: "100%", height: "100%", overflow: "visible" })
    marksSvg.setAttribute("aria-hidden", "true")
    marksSvg.setAttribute("focusable", "false")
    const stampsGroup = html(d, "div", "one-bp-stamps")

    if (ghostGroup) layer.appendChild(ghostGroup)
    layer.append(richGroup, markersGroup, marksSvg, stampsGroup)

    // 4. Phase 1 source dissolution & Phase 3 feathered top-to-bottom target resolve.
    if (targetEl) {
      ledger.setStyle(targetEl, "opacity", "0")
    }

    // Keep the public phase callbacks stable. Let the letters linger into Draft and
    // bring the live feather in behind the gliding wires, not after the entire glide.
    const sourceFade = (f: number) => span(f, 0.10, 0.26) ** 4
    const revealStart = 0.42
    const settled = 0.75
    if (sourceVisible && sourceEl) {
      if (persistentSource) {
        // Split view: preserve the side-by-side raw/source pane cleanly (gentle dip, never hidden or clipped).
        painters.push(f => {
          const dip = Math.sin(Math.PI * clamp01(f / settled)) ** 2
          ledger.setStyle(sourceEl, "opacity", String(Math.round((1 - 0.12 * dip) * 1000) / 1000))
        })
      } else {
        // Stacked view: raw text crossfades into blueprint ink as the wires take shape.
        painters.push(f => {
          const out = sourceFade(f)
          const opacity = Math.round((1 - out) * 1000) / 1000
          ledger.setStyle(sourceEl, "opacity", String(opacity))
          const tintPct = opacity > 0.01 ? Math.round(out * 45) : 0
          if (tintPct > 1) {
            const mix = `color-mix(in srgb, var(--one-bp-ink) ${tintPct}%, var(--foreground, currentColor))`
            ledger.setStyle(sourceEl, "color", mix)
            ledger.setStyle(sourceEl, "--bn-colors-editor-text", mix)
          } else {
            ledger.setStyle(sourceEl, "color", "")
            ledger.setStyle(sourceEl, "--bn-colors-editor-text", "")
          }
        })
      }
    } else if (ghostGroup) {
      // Hidden rawEl (e.g. VoiceMode Formatted tab): static ghost lines calmly fade into wireframes.
      for (const line of srcLines) {
        const el = html(d, "span", "one-bp-ghost-line", {
          left: px(line.rect.x),
          top: px(line.rect.y),
        })
        applyTypographyStyles(el, line.typography)
        if (line.rect.h > 0) el.style?.setProperty("line-height", px(line.rect.h))
        el.textContent = line.text
        ghostGroup.appendChild(el)
      }
      painters.push(f => {
        const out = sourceFade(f)
        paint.opacity(ghostGroup, (1 - out) * 0.9)
      })
    }

    const revealHeight = targetBox?.h || stageRect.h || 100
    const revealMask = createFeatherMask(ledger, targetEl, revealHeight, revealHeight * 0.18)
    // Phase sync + Phase 3 clean feathered top-to-bottom reveal with brief --one-bp-ink tint.
    painters.push(f => {
      const phase = computePhaseProgress(f * duration, duration).phase
      ledger.setAttr(stage, "data-bp-phase", phase)
      if (f >= settled) paint.css(layer, "display", "none")

      if (targetEl) {
        if (f < revealStart) {
          ledger.setStyle(targetEl, "opacity", "0")
          revealMask(null)
          ledger.setStyle(targetEl, "color", "")
          ledger.setStyle(targetEl, "--bn-colors-editor-text", "")
        } else {
          const reveal = EASE_REVEAL(span(f, revealStart, settled))
          const op = EASE_REVEAL(span(f, revealStart, revealStart + 0.05))
          ledger.setStyle(targetEl, "opacity", String(Math.round(op * 1000) / 1000))

          // Retire the mask once it covers the page, before the last ink settles.
          revealMask(f < 0.73 ? revealHeight * 1.18 * reveal : null)

          // Brief --one-bp-ink tint on resolving typography settling cleanly to var(--foreground).
          const tint = (1 - span(f, revealStart, settled)) ** 2 * 0.44
          const pct = fmt(tint * 100)
          if (tint > 0) {
            const mix = `color-mix(in srgb, var(--one-bp-ink) ${pct}%, var(--foreground, currentColor))`
            ledger.setStyle(targetEl, "color", mix)
            ledger.setStyle(targetEl, "--bn-colors-editor-text", mix)
          } else {
            ledger.setStyle(targetEl, "color", "")
            ledger.setStyle(targetEl, "--bn-colors-editor-text", "")
          }
        }
      }

      // Rich clones stay solid over masked targetEl until targetEl is fully revealed underneath.
      const richHandoff = EASE_REVEAL(span(f, 0.6, 0.72))
      paint.opacity(richGroup, 1 - richHandoff)
    })

    // 5. Plan forward structural marks first so newly promoted H2/H3 heading lines hand off cleanly.
    const marks = forward
      ? planStructuralMarks(destExtraction, dstLines, match, stageRect.w)
      : {
          promotedHeadingIds: new Set<string>(),
          headingOutlines: [] as HeadingOutlineSpec[],
          headingRules: [] as HeadingRuleSpec[],
          listGuides: [] as ListGuideSpec[],
          stamps: [] as InlineStampSpec[],
          headingBands: [] as HeadingBandSpec[],
          listBands: [] as ListBandSpec[],
        }

    // Marker fade-in starts, shared by the marker painter (step 8) and the wire gutter guard below.
    const markerStartByBlock = new Map<string, number>()
    for (const m of match.matchedMarkers) markerStartByBlock.set(m.dest.blockId, MARKER_MATCHED_FADE_IN)
    for (const e of match.enteredMarkers) {
      const start = enteredMarkerStart(e.moveS)
      markerStartByBlock.set(e.marker.blockId, Math.min(start, markerStartByBlock.get(e.marker.blockId) ?? start))
    }

    // Wire guards. Each guard is fully on by the moment the mark it protects starts to draw.
    // - Heading band: a wire of another block fades while its line crosses a promoted heading.
    // - List gutter: a wire's left end steps to the list's text start while its line is in the run.
    const headingGuards = marks.headingBands.map(band => ({ ...band, on: 0, start: headingOutlineStart(band.normY) }))
    const gutterGuards = marks.listBands.flatMap(band => {
      const starts = band.blockIds.map(id => markerStartByBlock.get(id)).filter((s): s is number => s !== undefined)
      return starts.length ? [{ ...band, on: 0, start: Math.min(...starts) }] : []
    })

    // 6. Phase 1 & 2 Dotted Line Wireframes (`.one-bp-wire`, Y-position and width ONLY).
    const targetPaneW = targetBox?.w || stageRect.w
    const wireSpecs = planLineWireframes(
      srcLines,
      dstLines,
      match,
      marks.promotedHeadingIds,
      persistentSource,
      targetPaneW,
    )

    const wireNodes = wireSpecs.map(spec => {
      const el = svg(d, "line", "one-bp-wire", {
        x1: spec.fromX,
        y1: spec.fromY,
        x2: spec.fromX + spec.fromW,
        y2: spec.fromY,
        opacity: 0,
      })
      if (spec.blockId) el.setAttribute("data-bp-block", spec.blockId)
      marksSvg.appendChild(el)
      return {
        spec,
        el,
        glideStart: 0.20 + spec.normY * 0.12,
        resolveStart: revealStart + spec.normY * 0.14,
      }
    })

    painters.push(f => {
      const dashOffset = -14 * f
      for (const g of gutterGuards) g.on = guardOn(f, g.start)
      for (const g of headingGuards) g.on = guardOn(f, g.start)
      for (const item of wireNodes) {
        const s = item.spec
        let op: number
        if (s.kind === "matched") {
          const fadeIn = span(f, 0.06, 0.25)
          const fadeOut = s.isPromotedHeading
            ? 1 - EASE_REVEAL(span(f, item.glideStart + 0.02, item.glideStart + 0.18))
            : 1 - EASE_REVEAL(span(f, item.resolveStart, item.resolveStart + 0.16))
          op = fadeIn * fadeOut * 0.86
        } else if (s.kind === "added") {
          const fadeIn = EASE_REVEAL(span(f, Math.max(0.14, item.glideStart - 0.04), item.glideStart + 0.12))
          const fadeOut = s.isPromotedHeading
            ? 1 - EASE_REVEAL(span(f, item.glideStart + 0.02, item.glideStart + 0.18))
            : 1 - EASE_REVEAL(span(f, item.resolveStart, item.resolveStart + 0.16))
          op = fadeIn * fadeOut * 0.86
        } else {
          // Gone source line: appears in Phase 1, dissolves gently in early Phase 2.
          const fadeIn = span(f, 0.06, 0.25)
          const fadeOut = 1 - EASE_REVEAL(span(f, 0.22, 0.44))
          op = fadeIn * fadeOut * 0.78
        }
        if (op <= 0.001) {
          paint.attr(item.el, "opacity", 0)
          continue
        }
        const glide = EASE_MORPH(span(f, item.glideStart, item.glideStart + 0.36))
        let x1 = lerp(s.fromX, s.toX, glide)
        const y = lerp(s.fromY, s.toY, glide)
        let w = Math.max(2, lerp(s.fromW, s.toW, glide))

        // List gutter guard: inside a run whose markers show, the left end sits at the text start.
        for (const g of gutterGuards) {
          if (x1 >= g.contentX) continue
          const on = g.on
          const k = on * (1 - clamp01(bandDistance(y, g.y1, g.y2) / GUTTER_FEATHER_PX))
          if (k <= 0) continue
          const right = x1 + w
          x1 = lerp(x1, g.contentX, k)
          w = Math.max(2, right - x1)
        }

        // Heading band guard: never slash across another block's promoted heading outline.
        let yieldK = 1
        for (const g of headingGuards) {
          if (g.blockId === s.blockId) continue
          const on = g.on
          if (on <= 0) continue
          const k = 1 - on * (1 - clamp01(bandDistance(y, g.y1, g.y2) / HEADING_FEATHER_PX))
          if (k < yieldK) yieldK = k
        }

        op *= yieldK

        paint.attr(item.el, "x1", x1)
        paint.attr(item.el, "x2", x1 + w)
        paint.attr(item.el, "y1", y)
        paint.attr(item.el, "y2", y)
        paint.attr(item.el, "stroke-dashoffset", dashOffset)
        paint.attr(item.el, "opacity", op)
      }
    })

    // 7. Forward structural drafting marks:
    //    - Dotted-stroke SVG <text> heading glyph outlines (`.one-bp-glyph-text`, Latin & CJK safe)
    //    - Single 1px dotted baseline rule strictly under heading text width (`.one-bp-heading-rule`)
    //    - Single 1px dotted vertical list indent guide (`.one-bp-indent-guide`)
    //    - Quiet, minimal borderless monospace inline stamps (`H2`, `H3`; `•` / `1.` only without a marker)
    if (forward) {
      const outlineNodes = marks.headingOutlines.map(outline => {
        const el = svg(d, "text", "one-bp-glyph-text", {
          x: outline.x,
          y: outline.baselineY,
          opacity: 0,
        })
        applyTypographyStyles(el as unknown as StyledNode, outline.typography)
        el.textContent = outline.text
        el.setAttribute("data-bp-block", outline.blockId)
        marksSvg.appendChild(el)
        return {
          outline,
          el,
          start: headingOutlineStart(outline.normY),
          resolveStart: 0.47 + outline.normY * 0.11,
        }
      })

      const ruleNodes = marks.headingRules.map(rule => {
        const el = svg(d, "line", "one-bp-heading-rule", {
          x1: rule.x1,
          y1: rule.y,
          x2: rule.x1,
          y2: rule.y,
          opacity: 0,
        })
        marksSvg.appendChild(el)
        return { rule, el, start: headingOutlineStart(rule.normY) }
      })

      const guideNodes = marks.listGuides.map(guide => {
        const el = svg(d, "line", "one-bp-indent-guide", {
          x1: guide.x,
          y1: guide.y1,
          x2: guide.x,
          y2: guide.y1,
          opacity: 0,
        })
        marksSvg.appendChild(el)
        return { guide, el, start: 0.22 + guide.normY * 0.10 }
      })

      const stampNodes = marks.stamps.map(stamp => {
        const el = html(d, "span", "one-bp-stamp", {
          transform: `translate3d(${px(stamp.x)}, ${px(Math.max(0, stamp.y))}, 0)`,
          opacity: "0",
        })
        el.textContent = stamp.text
        el.setAttribute("data-bp-block", stamp.blockId)
        stampsGroup.appendChild(el)
        return { stamp, el, start: 0.24 + stamp.normY * 0.10 }
      })

      painters.push(f => {
        const glyphDashOffset = -10 * f
        for (const item of outlineNodes) {
          const fadeIn = EASE_REVEAL(span(f, item.start, item.start + 0.16))
          const fadeOut = 1 - EASE_REVEAL(span(f, item.resolveStart, item.resolveStart + 0.16))
          if (fadeIn * fadeOut <= 0.001) {
            paint.attr(item.el, "opacity", 0)
            continue
          }
          const settleY = lerp(2, 0, fadeIn)
          paint.attr(item.el, "y", item.outline.baselineY + settleY)
          paint.attr(item.el, "stroke-dashoffset", glyphDashOffset)
          paint.attr(item.el, "opacity", fadeIn * fadeOut * 0.92)
        }
        for (const item of ruleNodes) {
          const draw = EASE_DRAW(span(f, item.start, item.start + 0.24))
          const fadeOut = 1 - EASE_REVEAL(span(f, 0.54, settled))
          paint.attr(item.el, "x2", lerp(item.rule.x1, item.rule.x2, draw))
          paint.attr(item.el, "opacity", (draw > 0 ? 1 : 0) * fadeOut)
        }
        for (const item of guideNodes) {
          const draw = EASE_DRAW(span(f, item.start, item.start + 0.24))
          const fadeOut = 1 - EASE_REVEAL(span(f, 0.54, settled))
          paint.attr(item.el, "y2", lerp(item.guide.y1, item.guide.y2, draw))
          paint.attr(item.el, "opacity", (draw > 0 ? 1 : 0) * fadeOut)
        }
        for (const item of stampNodes) {
          const fadeIn = EASE_REVEAL(span(f, item.start, item.start + 0.14))
          const fadeOut = 1 - EASE_REVEAL(span(f, 0.54, settled))
          paint.opacity(item.el, fadeIn * fadeOut * 0.68)
        }
      })
    }

    // 8. Minimal block marker ornaments (bullets, numbers, checkboxes, quote rails).
    //    Calm vertical alignment only (zero horizontal scramble across columns).
    const matchedMarkerSprites = match.matchedMarkers.map((m: MatchedMarker) => {
      const el = buildMarkerNode(d, m.dest)
      paint.opacity(el, 0)
      markersGroup.appendChild(el)
      return { m, el, start: 0.20 + m.moveS * 0.12 }
    })
    const enteredMarkerSprites = match.enteredMarkers.map((e: EnteredMarker) => {
      const el = buildMarkerNode(d, e.marker)
      paint.opacity(el, 0)
      markersGroup.appendChild(el)
      return { e, el, start: enteredMarkerStart(e.moveS) }
    })
    const exitedMarkerSprites = persistentSource
      ? []
      : match.exitedMarkers.map((x: ExitedMarker) => {
          const el = buildMarkerNode(d, x.marker)
          markersGroup.appendChild(el)
          return { x, el }
        })

    painters.push(f => {
      const markerResolveOut = 1 - EASE_REVEAL(span(f, 0.53, settled))
      for (const item of matchedMarkerSprites) {
        const fadeIn = EASE_REVEAL(span(f, MARKER_MATCHED_FADE_IN, 0.22))
        const glide = EASE_MORPH(span(f, item.start, item.start + 0.36))
        const dx = persistentSource || Math.abs(item.m.dx) > 44 ? 0 : item.m.dx * (1 - glide)
        const dy = item.m.dy * (1 - glide)
        paint.opacity(item.el, fadeIn * markerResolveOut * 0.88)
        paint.css(item.el, "transform", `translate3d(${px(dx)}, ${px(dy)}, 0)`)
      }
      for (const item of enteredMarkerSprites) {
        const p = EASE_REVEAL(span(f, item.start, item.start + 0.18))
        paint.opacity(item.el, p * markerResolveOut * 0.88)
        paint.css(item.el, "transform", `scale(${fmt(0.86 + 0.14 * p)})`)
      }
      for (const item of exitedMarkerSprites) {
        const p = sourceFade(f)
        paint.opacity(item.el, (1 - p) * 0.85)
      }
    })

    // 9. Rich non-text elements (`<img>`, `<figure>`, tables, code blocks):
    //    Calm vertical FLIP glide + crisp 4px corner ticks + thin dotted outline tightly hugging visible media.
    const matchedRichSprites = match.matchedRich.map((m: MatchedRich) => {
      const wrap = html(d, "div", "one-bp-rich", {
        left: px(m.toRect.x),
        top: px(m.toRect.y),
        width: px(m.toRect.w),
        height: px(m.toRect.h),
        "border-radius": m.dest.borderRadius || "0px",
      })
      wrap.appendChild(m.dest.clone)
      richGroup.appendChild(wrap)

      // Corner ticks & dotted outline hug the visible media (<img>, table, code box), never empty column or caption.
      const initMedia = m.source.mediaRect ?? m.fromRect
      const outline = svg(d, "rect", "one-bp-rich-outline", {
        x: initMedia.x,
        y: initMedia.y,
        width: initMedia.w,
        height: initMedia.h,
        opacity: 0,
      })
      const ticks = svg(d, "path", "one-bp-rich-ticks", {
        d: cornerTicksPath(initMedia, 4),
        opacity: 0,
      })
      marksSvg.append(outline, ticks)

      const media = m.dest.mediaRect ?? m.toRect
      const inset = { x: media.x - m.toRect.x, y: media.y - m.toRect.y, w: media.w, h: media.h }
      const pinX = persistentSource && Math.abs(m.dx) > stageRect.w * 0.35
      // Begin vertical glide right as sourceEl finishes fading out (0.26) so no faint ghost shows behind media.
      return { m, wrap, outline, ticks, inset, pinX, start: 0.26 + m.moveS * 0.08 }
    })

    const enteredRichSprites = match.enteredRich.map((e: EnteredRich) => {
      const wrap = html(d, "div", "one-bp-rich is-enter", {
        left: px(e.toRect.x),
        top: px(e.toRect.y),
        width: px(e.toRect.w),
        height: px(e.toRect.h),
        "border-radius": e.dest.borderRadius || "0px",
        opacity: "0",
      })
      wrap.appendChild(e.dest.clone)
      richGroup.appendChild(wrap)
      const media = e.dest.mediaRect ?? e.toRect
      const outline = svg(d, "rect", "one-bp-rich-outline", {
        x: media.x,
        y: media.y,
        width: media.w,
        height: media.h,
        opacity: 0,
      })
      const ticks = svg(d, "path", "one-bp-rich-ticks", {
        d: cornerTicksPath(media, 4),
        opacity: 0,
      })
      marksSvg.append(outline, ticks)
      return { e, wrap, outline, ticks, start: 0.22 + e.moveS * 0.10 }
    })

    const exitedRichSprites = persistentSource
      ? []
      : match.exitedRich.map((x: ExitedRich) => {
          const wrap = html(d, "div", "one-bp-rich is-exit", {
            left: px(x.fromRect.x),
            top: px(x.fromRect.y),
            width: px(x.fromRect.w),
            height: px(x.fromRect.h),
            "border-radius": x.source.borderRadius || "0px",
          })
          wrap.appendChild(x.source.clone)
          richGroup.appendChild(wrap)
          return { x, wrap }
        })

    painters.push(f => {
      const markOut = 1 - EASE_REVEAL(span(f, 0.54, settled))

      for (const item of matchedRichSprites) {
        const glide = EASE_MORPH(span(f, item.start, item.start + 0.38))
        const { tx: rawTx, ty, sx, sy } = flipAt(item.m, glide)
        const tx = item.pinX ? 0 : rawTx
        paint.css(item.wrap, "transform", `translate3d(${px(tx)}, ${px(ty)}, 0) scale(${fmt(sx)}, ${fmt(sy)})`)

        const liveRect: ContentRect = {
          x: item.m.toRect.x + tx + item.inset.x * sx,
          y: item.m.toRect.y + ty + item.inset.y * sy,
          w: item.inset.w * sx,
          h: item.inset.h * sy,
        }
        const markIn = EASE_REVEAL(span(f, 0.06, 0.24))
        const op = markIn * markOut
        paint.attr(item.outline, "x", liveRect.x)
        paint.attr(item.outline, "y", liveRect.y)
        paint.attr(item.outline, "width", liveRect.w)
        paint.attr(item.outline, "height", liveRect.h)
        paint.attr(item.outline, "opacity", op * 0.72)
        paint.attr(item.ticks, "d", op > 0.001 ? cornerTicksPath(liveRect, 4) : "")
        paint.attr(item.ticks, "opacity", op)
      }

      for (const item of enteredRichSprites) {
        const p = EASE_REVEAL(span(f, item.start, item.start + 0.36))
        paint.opacity(item.wrap, p)
        paint.css(item.wrap, "transform", `scale(${fmt(0.985 + 0.015 * p)})`)
        const markIn = EASE_REVEAL(span(f, item.start, item.start + 0.16))
        const op = markIn * markOut
        paint.attr(item.outline, "opacity", op * 0.72)
        paint.attr(item.ticks, "opacity", op)
      }

      for (const item of exitedRichSprites) {
        const p = EASE_REVEAL(span(f, 0.04, 0.28))
        paint.opacity(item.wrap, 1 - p)
      }
    })

    // Immediate frame-0 paint before browser paints so there is zero flash of final state.
    for (const painter of painters) painter(0)
    stage.appendChild(layer)
  }
}
