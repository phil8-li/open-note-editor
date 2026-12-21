/**
 * Shared word & rich-content transformation engine for Open Note Editor's snappy, strictly
 * content-only format transitions ("siri-wave", "gemini", "blueprint").
 *
 * Pipeline:
 *   1. `extractContentUnits(rootEl, stageRect, options)` measures every word (`WordUnit`), list /
 *      quote marker (`MarkerUnit`) and rich element (`RichUnit`: images, figures, tables, code,
 *      video, audio, files, embeds) in stage-relative coordinates with computed typography.
 *   2. `matchContentUnits(source, dest, options)` pairs source and destination units with an
 *      order-preserving monotonic matcher, computes FLIP vectors, an origin-anchored radial wave
 *      coordinate `waveS ∈ [0, 1]` (tint, shimmer, crest effects) and a line-coherent motion
 *      coordinate `moveS ∈ [0, 1]` (glide timing). Every unit on one line shares `moveS`, rows
 *      never launch before the row above, and rows travelling down move as one block, so with any
 *      engine timing curve that never runs ahead for a larger `moveS`, neighbours never overtake
 *      and stacked lines never cross. Re-wrapped words hand off (`flightAt`): they fade out riding
 *      with the line they leave and emerge riding with the line they join; entered and exited
 *      units ride with their line too (`LineRide`).
 *   3. `createStyleLedger()` snapshots inline styles and attributes once per element and restores
 *      them verbatim (whole-attribute restore, alias-safe CSSOM verification).
 *   4. `runReducedMotionCrossfade(options)` is the 140ms opacity-only path with zero overlays.
 *
 * Constraints:
 *   - Pure DOM/TS: zero React, zero design-system, zero icon-library, zero runtime dependencies.
 *   - SSR-safe: nothing reads `window`, `document`, `Intl` or `Range` at import time.
 *   - JSDOM / mock-DOM safe: when `document.createRange` is missing or `Range.getClientRects()`
 *     returns empty or zero-size rects, deterministic proportional geometry is synthesized from
 *     block / root / stage rects so headless runs produce stable, realistic layouts.
 *
 * FLIP convention: every match carries `dx = from.x - to.x`, `dy = from.y - to.y`,
 * `scaleX = from.w / to.w`, `scaleY = from.h / to.h`. With `transform-origin: 0 0`, a sprite laid
 * out at the destination rect and transformed by `translate(dx, dy) scale(scaleX, scaleY)` sits
 * exactly on the source rect (morph = 0); the identity transform puts it at the destination
 * (morph = 1). `flipAt(match, morph)` interpolates between the two.
 */

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

export type ContentRect = {
  x: number
  y: number
  w: number
  h: number
}

/** Any rect accepted at the API boundary: a `ContentRect`, a `DOMRect`, or a DOMRect-like object. */
export type ContentRectInput = {
  x?: number
  y?: number
  w?: number
  h?: number
  left?: number
  top?: number
  width?: number
  height?: number
}

export type TypographySnapshot = {
  font: string
  fontFamily: string
  fontSize: number
  fontWeight: string
  fontStyle: string
  lineHeight: number
  letterSpacing: string
  /** Inter-word spacing when non-default (e.g. fast-justify inline line runs). */
  wordSpacing?: string
  /** Ligature setting when non-default (e.g. "none" on fast-justify blocks). */
  fontVariantLigatures?: string
  color: string
  /** Visible text-decoration line ("line-through" on checked items, "underline" on links); "none" when absent. */
  textDecoration?: string
}

export type ContentBlockType =
  | "heading"
  | "paragraph"
  | "bulletListItem"
  | "numberedListItem"
  | "checkListItem"
  | "quote"
  | "image"
  | "table"
  | "codeBlock"
  | "file"
  | "other"

export type WordUnit = {
  id: string
  text: string
  /** Normalized matching key: lowercased, trimmed, stripped outer soft punctuation. */
  norm: string
  rect: ContentRect
  typography: TypographySnapshot
  blockId: string
  blockType: ContentBlockType
  headingLevel?: 2 | 3
  lineIndex: number
  wordIndex: number
  isCjk: boolean
}

export type MarkerKind = "bullet" | "number" | "checkbox" | "quote-rail"

export type MarkerUnit = {
  id: string
  kind: MarkerKind
  rect: ContentRect
  blockId: string
  label?: string
  checked?: boolean
  color: string
  fontSize: number
}

export type RichKind = "image" | "figure" | "video" | "audio" | "table" | "codeBlock" | "file" | "embed"

export type RichUnit = {
  id: string
  /** Stable matching identity across source/dest: blockId || img.src || kind:index. */
  matchKey: string
  kind: RichKind
  /** The whole rich block (media + caption + column whitespace): the clone's own box. */
  rect: ContentRect
  borderRadius: string
  /**
   * The visible media inside the block (`<img>`, `<video>`, `<pre>`, `<table>` … the largest one),
   * stage-relative. Sheens and drafting marks hug this box, never the column whitespace or caption.
   * Equals `rect` when the block has no inner media element.
   */
  mediaRect: ContentRect
  /** Corner radius of the media box (its own radius, else the block's). */
  mediaRadius: string
  /** Owning block id (`data-voice-block-id` / blockOuter `data-id`); "" when the element has no block. */
  blockId: string
  /** Live element for renderers that explicitly defer cloning. Never append this to an overlay. */
  sourceEl?: Element
  /** Inert, sanitized clone stripped of contenteditable, ids, and resize handles. */
  clone: HTMLElement
}

export type ContentExtraction = {
  words: WordUnit[]
  markers: MarkerUnit[]
  rich: RichUnit[]
  bounds: ContentRect
}

export type ContentBlockMeta = {
  id: string
  type: string
  level?: 2 | 3
  checked?: boolean
  text: string
}

export type ExtractContentOptions = {
  /** Skip blocks outside this vertical band in client coordinates (not stage coordinates). */
  viewport?: { top: number; bottom: number }
  /** Limit measurements to the selected block ids. */
  blockIds?: ReadonlySet<string>
  /** When false, defer sanitized clones until a DOM renderer actually requests them. */
  cloneRich?: boolean
  /** Maximum word sprites emitted (default 220). Beyond this, adjacent tokens coalesce into phrases for 60fps. */
  maxWords?: number
  /** Fallback text when rootEl is hidden or empty (e.g., hidden rawEl in VoiceMode). */
  fallbackText?: string
  /** Optional block metadata map for accurate blockType/level/id in mock DOMs. */
  blocks?: readonly ContentBlockMeta[]
  /** Prefix for unit ids (default "ct"): words are `${prefix}-w${i}`, markers `-m`, rich `-r`. */
  idPrefix?: string
}

/** One token produced by the bilingual tokenizer, with offsets into the tokenized string. */
export type ContentToken = {
  text: string
  start: number
  end: number
  isCjk: boolean
}

/** Structurally compatible with every engine's `FormatTransitionOrigin`. */
export type ContentTransformOrigin = {
  /** Viewport coordinates (default) or stage-relative coordinates. */
  x: number
  y: number
  width?: number
  height?: number
  coordinateSpace?: "viewport" | "stage"
}

export type MatchContentOptions = {
  /** Wave origin. Defaults to the top-center of the stage: `(stageW * 0.5, 0)`. */
  origin?: ContentTransformOrigin | null
  /**
   * Which way the line-coherent motion stagger (`moveS`) sweeps. "top-down" (default) launches upper
   * lines first; "bottom-up" launches lower lines first (symmetric reverse choreography).
   */
  motionOrder?: "top-down" | "bottom-up"
  /** Viewport rect of the stage; converts viewport-space origins and sizes the default origin. */
  stageRect?: ContentRectInput | null
  /** Pass-1 bounded lookahead window (default 28). */
  lookahead?: number
  /** Pass-2 Dice bigram threshold (default 0.55). */
  fuzzyThreshold?: number
}

export type MatchedWord = {
  kind: "match"
  source: WordUnit
  dest: WordUnit
  /** FLIP start-offset vector: source.rect - dest.rect (at morph=0 word sits at source; at morph=1 sits at dest). */
  dx: number
  dy: number
  scaleX: number
  scaleY: number
  fromFontSize: number
  toFontSize: number
  /**
   * Normalized radial wavefront arrival time in [0, 1] anchored to origin. Drives tint, shimmer and
   * crest effects only: two words on one line have different `waveS`.
   */
  waveS: number
  /** Line-coherent motion coordinate in [0, 1]: every unit on one line shares it (see `MotionRow`). */
  moveS: number
  /** Index into `ContentMatchResult.rows` (the destination line this word lands on). */
  row: number
  /**
   * A cross-line wrap: the word changes line relative to the rest of its line (every long wrap with
   * |dx| > 160px and |dy| >= 10px included). Instead of flying across live prose, it fades out near
   * its source and emerges at its destination with a bounded glide (`flightAt`).
   */
  handoff: boolean
  /**
   * A handoff fades out riding with the line it leaves: `outRide` is the FLIP vector of that line's
   * carried part and `outS` its motion coordinate, so the word moves in step with its old
   * neighbours (and the lines around them) until it is gone. `{0,0}` / `moveS` without one.
   */
  outRide: LineRide
  outS: number
  /**
   * … and emerges riding with the line it joins: `inRide` is that line's carried FLIP vector and
   * `inS` its motion coordinate (the word's own `moveS`).
   */
  inRide: LineRide
  inS: number
  /**
   * Morph (of `outS`) by which the handoff is fully faded out, and morph (of `inS`) at which it
   * starts to emerge. When the column edge stops it from riding fully with its neighbour, the
   * fade-out is shortened and the emergence delayed until the neighbour is within 2px.
   */
  outEnd: number
  inStart: number
  blockTypeChanged: boolean
  fromRect: ContentRect
  toRect: ContentRect
}

/**
 * FLIP-style offset of the line a non-flying unit sits on: an entered unit is laid out at its
 * destination and rides in from `ride` (offset `ride · (1 - morph)`); an exited unit is laid out at
 * its source and rides away with its line (offset `-ride · morph`). Either way it moves in step with
 * its line-mates and the lines around them instead of standing in their path. Clamped so it never
 * leaves the content column.
 */
export type LineRide = {
  dx: number
  dy: number
  /**
   * Px the unit cannot ride with its neighbour: the column clamp, or the reveal (fade) window it
   * needs to stay clear of a flying unit's path (see `rideReveal`, `rideFade`).
   */
  slack?: number
}

/**
 * Opacity factor for an entered unit riding in at glide progress `morph`: 1 when it rides freely;
 * with clamp slack it stays hidden until its neighbour is within 2px of it (then eases in).
 */
export function rideReveal(ride: LineRide | null | undefined, morph: number): number {
  const slack = finite(ride?.slack, 0)
  if (slack <= 0) return 1
  const start = Math.max(0, 1 - 4.9 / slack)
  const k = clamp((finite(morph) - start) / Math.max(1e-6, 1 - start), 0, 1)
  return k * k
}

/**
 * Opacity factor for an exited unit riding away at glide progress `morph`: 1 when it rides freely;
 * with clamp slack it is gone before its neighbour has moved 2px toward it.
 */
export function rideFade(ride: LineRide | null | undefined, morph: number): number {
  const slack = finite(ride?.slack, 0)
  if (slack <= 0) return 1
  const end = Math.min(1, 4.9 / slack)
  const k = clamp(finite(morph) / end, 0, 1)
  return (1 - k) * (1 - k)
}

export type EnteredWord = { kind: "enter"; dest: WordUnit; waveS: number; moveS: number; row: number; ride: LineRide; toRect: ContentRect }
export type ExitedWord = { kind: "exit"; source: WordUnit; waveS: number; moveS: number; row: number; ride: LineRide; fromRect: ContentRect }

export type MatchedRich = {
  kind: "match"
  source: RichUnit
  dest: RichUnit
  dx: number
  dy: number
  scaleX: number
  scaleY: number
  waveS: number
  moveS: number
  row: number
  fromRect: ContentRect
  toRect: ContentRect
}

export type EnteredRich = { kind: "enter"; dest: RichUnit; waveS: number; moveS: number; row: number; ride: LineRide; toRect: ContentRect }
export type ExitedRich = { kind: "exit"; source: RichUnit; waveS: number; moveS: number; row: number; ride: LineRide; fromRect: ContentRect }

export type MatchedMarker = {
  kind: "match"
  source: MarkerUnit
  dest: MarkerUnit
  dx: number
  dy: number
  waveS: number
  moveS: number
  row: number
}

export type EnteredMarker = { kind: "enter"; marker: MarkerUnit; waveS: number; moveS: number; row: number; ride: LineRide }
export type ExitedMarker = { kind: "exit"; marker: MarkerUnit; waveS: number; moveS: number; row: number; ride: LineRide }

/**
 * One visual line (or one rich block) in the space its units are laid out in: destination space
 * for matched and entered units, source space for exited units. Every unit on a row shares the
 * row's `moveS`, so neighbours on a line never overtake each other mid-flight.
 */
export type MotionRow = {
  index: number
  space: "dest" | "source"
  /** Union of the row's unit rects in its own space. */
  rect: ContentRect
  moveS: number
  /**
   * Vertical travel of the row's flying (non-handoff) units: "down" when any lands lower, "up"
   * when any lands higher (and none lower), "still" when they only travel sideways, "none" when
   * nothing on the row flies (entered, exited or handed-off units only).
   */
  travel: "down" | "up" | "still" | "none"
}

export type ContentMatchResult = {
  matchedWords: MatchedWord[]
  enteredWords: EnteredWord[]
  exitedWords: ExitedWord[]
  matchedRich: MatchedRich[]
  enteredRich: EnteredRich[]
  exitedRich: ExitedRich[]
  /** Markers present on both sides (same block, or the block whose first word moved). */
  matchedMarkers: MatchedMarker[]
  enteredMarkers: EnteredMarker[]
  exitedMarkers: ExitedMarker[]
  /** matched / max(source words, dest words); 1 when both sides are empty. */
  matchRatio: number
  /** Resolved stage-relative wave origin. */
  origin: { x: number; y: number }
  /** Motion rows, destination rows first (top to bottom), then source-only rows of exited units. */
  rows: MotionRow[]
  /**
   * Union of every resting unit rect on both sides (stage-relative). Lens, push and glow effects
   * keep units inside its left and right edges, so nothing paints past the content column.
   */
  extent: ContentRect
}

/** Injectable frame clock (structurally identical to every engine's scheduler type). */
export type ContentTransformScheduler = {
  now: () => number
  requestFrame: (callback: (time: number) => void) => unknown
  cancelFrame: (handle: unknown) => void
}

export type StyleLedger = {
  /** Records `hadStyle`, the exact `style` attribute and `cssText` once per element. */
  snapshot: (el: Element | null | undefined) => void
  /** Snapshots first, then `el.style.setProperty`. `""`/`null` removes the property. camelCase names are accepted. */
  setStyle: (el: Element | null | undefined, prop: string, value: string | number | null, priority?: string) => void
  setStyles: (el: Element | null | undefined, styles: Readonly<Record<string, string | number | null | undefined>>) => void
  /** Snapshots the attribute's prior value (string | null) once, then sets it. */
  setAttr: (el: Element | null | undefined, name: string, value: string) => void
  /** Snapshots the attribute's prior value (string | null) once, then removes it. */
  removeAttr: (el: Element | null | undefined, name: string) => void
  has: (el: Element | null | undefined) => boolean
  readonly size: number
  /** Restores every element's exact pre-transition inline style and attributes. Strictly idempotent. */
  restoreAll: () => void
}

export type ReducedMotionPhase = "reveal" | "done"

export type ReducedMotionCrossfadeOptions = {
  /** Structured (formatted) element. Target in the forward direction. */
  formattedEl?: HTMLElement | null
  /** Raw (unformatted) element. Source in the forward direction; faded only when visible. */
  rawEl?: HTMLElement | null
  /** Default "raw-to-formatted". The reverse direction fades rawEl in and formattedEl out. */
  direction?: "raw-to-formatted" | "formatted-to-raw"
  /** Default 140ms (`REDUCED_MOTION_DURATION_MS`). 0 settles synchronously. */
  durationMs?: number
  scheduler?: ContentTransformScheduler
  onPhaseChange?: (phase: ReducedMotionPhase) => void
  onComplete?: () => void
}

export type ReducedMotionCrossfadeHandle = {
  /** Stops immediately and restores every snapshotted style. Resolves `finished` with "cancelled". Idempotent. */
  cancel: () => void
  /** Jumps to the settled state, restores styles, fires "done" + onComplete once. Idempotent. */
  settle: () => void
  readonly finished: Promise<"completed" | "cancelled">
  readonly durationMs: number
}

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------

export const REDUCED_MOTION_DURATION_MS = 140
export const DEFAULT_MAX_WORDS = 220
export const WORD_MATCH_LOOKAHEAD = 28
export const FUZZY_MATCH_THRESHOLD = 0.55
/** Synthetic layout: line height = fontSize × 1.55. */
export const SYNTHETIC_LINE_HEIGHT_RATIO = 1.55
/** Synthetic layout advance per character, as a fraction of fontSize. */
export const SYNTHETIC_ADVANCE = { latin: 0.54, cjk: 1.0, space: 0.28 } as const

export const RICH_CONTENT_SELECTOR =
  '[data-content-type="image"], [data-content-type="video"], [data-content-type="audio"], ' +
  '[data-content-type="file"], [data-content-type="codeBlock"], [data-content-type="table"], ' +
  "figure, table, pre, img, video, audio, iframe"

export const CONTENT_SKIP_SELECTOR =
  '.bn-side-menu, .bn-formatting-toolbar, .bn-suggestion-menu, .one-block-format-pill, .one-format-pills, ' +
  '[aria-hidden="true"], style, script'

const WAVE_RADIAL_WEIGHT = 0.72
const WAVE_READING_WEIGHT = 0.28

/** A matched word whose flight is longer than this horizontally … */
export const WRAP_HANDOFF_MIN_DX = 160
/** … and changes line (at least this far vertically) hands off instead of flying across prose. */
export const WRAP_HANDOFF_MIN_DY = 10
/** A re-wrapped part of a line hands off once it also shifts sideways by more than this (px). */
export const WRAP_LATERAL_MIN_PX = 24
/** Upper bound of the (vertical) drift a handed-off word makes on each side of its opacity dip. */
export const WRAP_HANDOFF_GLIDE_PX = 28
/** Vertical travel (px) below which a row counts as moving sideways only. */
export const MOTION_TRAVEL_EPSILON_PX = 1

// ---------------------------------------------------------------------------------------------
// Small numeric & rect helpers
// ---------------------------------------------------------------------------------------------

const ELEMENT_NODE = 1
const TEXT_NODE = 3

function finite(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? n : fallback
}

function r2(value: number): number {
  const v = Math.round(value * 100) / 100
  return v === 0 ? 0 : v
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value))
}

function roundRect(r: ContentRect): ContentRect {
  return { x: r2(r.x), y: r2(r.y), w: r2(r.w), h: r2(r.h) }
}

function positive(r: ContentRect | null | undefined): r is ContentRect {
  return Boolean(r && r.w > 0 && r.h > 0)
}

/** Normalizes a ContentRect, DOMRect or DOMRect-like into `{ x, y, w, h }` (zeros for null). */
export function toContentRect(rect: ContentRectInput | null | undefined): ContentRect {
  if (!rect) return { x: 0, y: 0, w: 0, h: 0 }
  const x = finite(rect.x ?? rect.left)
  const y = finite(rect.y ?? rect.top)
  const w = finite(rect.w ?? rect.width)
  const h = finite(rect.h ?? rect.height)
  return { x, y, w: Math.max(0, w), h: Math.max(0, h) }
}

/** Converts a viewport rect into stage-relative coordinates. */
export function toStageRect(rect: ContentRectInput | null | undefined, stageRect: ContentRectInput | null | undefined): ContentRect {
  const r = toContentRect(rect)
  const s = toContentRect(stageRect)
  return { x: r.x - s.x, y: r.y - s.y, w: r.w, h: r.h }
}

/** Union of rects (zero-size rects are ignored); `{0,0,0,0}` when nothing has area. */
export function unionRects(rects: readonly (ContentRect | null | undefined)[]): ContentRect {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const r of rects) {
    if (!r || (r.w <= 0 && r.h <= 0)) continue
    x0 = Math.min(x0, r.x)
    y0 = Math.min(y0, r.y)
    x1 = Math.max(x1, r.x + r.w)
    y1 = Math.max(y1, r.y + r.h)
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 0, h: 0 }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

export function rectCenter(r: ContentRect): { x: number; y: number } {
  return { x: r.x + r.w * 0.5, y: r.y + r.h * 0.5 }
}

/** Interpolated FLIP transform at `morph ∈ [0, 1]` (0 = source pose, 1 = destination pose). */
export function flipAt(
  match: { dx: number; dy: number; scaleX: number; scaleY: number },
  morph: number,
): { tx: number; ty: number; sx: number; sy: number } {
  const m = clamp(finite(morph), 0, 1)
  const z = (v: number) => (v === 0 ? 0 : v)
  return {
    tx: z(match.dx * (1 - m)),
    ty: z(match.dy * (1 - m)),
    sx: z(match.scaleX + (1 - match.scaleX) * m),
    sy: z(match.scaleY + (1 - match.scaleY) * m),
  }
}

/**
 * True for a long flight (|dx| > 160px and |dy| >= 10px). A word that also changes line relative to
 * the rest of its line hands off (`MatchedWord.handoff`, `flightAt`); a whole line moving together
 * keeps flying, since its words share one morph.
 */
export function isWrapHandoff(dx: number, dy: number): boolean {
  return Math.abs(finite(dx)) > WRAP_HANDOFF_MIN_DX && Math.abs(finite(dy)) >= WRAP_HANDOFF_MIN_DY
}

/** A handoff is fully faded out by this morph (of its `outS`) … */
export const HANDOFF_OUT_END = 0.25
/** … and starts to emerge at this morph of its `inS`, riding with its new line. */
export const HANDOFF_IN_START = 0.8

export type FlightPose = {
  tx: number
  ty: number
  sx: number
  sy: number
  /** Sprite opacity factor (1 for ordinary flights; dips to 0 between a handoff's two phases). */
  opacity: number
  /** "glide" for an ordinary FLIP flight; "out" / "in" on either side of a handoff's dip. */
  phase: "glide" | "out" | "in"
}

/**
 * FLIP pose at `morph ∈ [0, 1]`. An ordinary flight equals `flipAt` at full opacity. A handoff
 * (`match.handoff`) never crosses the prose between its two lines. Over morph 0–`outEnd` (0.25 by
 * default; of `phases.out`, the morph at its `outS`) it fades out riding with the line it leaves
 * (`outRide`), drifting toward the line it joins (opacity is below 0.35 before the drift passes
 * 2px). It stays invisible while it changes line. Over morph `inStart`–1 (0.8 by default; of
 * `phases.in`, the morph at its `inS`) it emerges riding with the line it joins (`inRide`), from at
 * most the same drift. The drift runs across the lines only (vertical, at most
 * `WRAP_HANDOFF_GLIDE_PX` and half the line change), never sideways: horizontally the word sits
 * exactly where its line puts it, so it never pushes into a same-line neighbour (CJK runs have no
 * word gap to absorb a sideways glide). It switches from the source to the destination size while
 * invisible. Both phases default to `morph`.
 */
export function flightAt(
  match: {
    dx: number
    dy: number
    scaleX: number
    scaleY: number
    handoff?: boolean
    outRide?: LineRide
    inRide?: LineRide
    outEnd?: number
    inStart?: number
  },
  morph: number,
  phases: { out?: number; in?: number } = {},
): FlightPose {
  const m = clamp(finite(morph), 0, 1)
  if (!match.handoff) return { ...flipAt(match, m), opacity: 1, phase: "glide" }
  const mOut = clamp(finite(phases.out, m), 0, 1)
  const mIn = clamp(finite(phases.in, m), 0, 1)
  const z = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v)
  // Drift across the lines only: toward the destination line when fading out, from the source
  // line's side when emerging. Zero sideways component (see the doc comment).
  const dy = finite(match.dy)
  const glide = Math.min(WRAP_HANDOFF_GLIDE_PX, Math.abs(dy) * 0.5)
  const uy = dy > 0 ? -1 : dy < 0 ? 1 : 0
  const outEnd = clamp(finite(match.outEnd, HANDOFF_OUT_END), 0.02, 0.5)
  const inStart = clamp(finite(match.inStart, HANDOFF_IN_START), 0.5, 0.98)
  if (mIn < inStart) {
    const k = Math.min(1, mOut / outEnd)
    const travel = glide * k * k * k
    const ride = match.outRide ?? { dx: 0, dy: 0 }
    return {
      tx: z(match.dx - finite(ride.dx) * mOut),
      ty: z(match.dy - finite(ride.dy) * mOut + uy * travel),
      sx: match.scaleX,
      sy: match.scaleY,
      opacity: z((1 - k) * (1 - k)),
      phase: "out",
    }
  }
  const k = Math.max(0, (mIn - inStart) / (1 - inStart))
  const rest = glide * (1 - k) * (1 - k) * (1 - k)
  const ride = match.inRide ?? { dx: 0, dy: 0 }
  return {
    tx: z(finite(ride.dx) * (1 - mIn)),
    ty: z(finite(ride.dy) * (1 - mIn) - uy * rest),
    sx: 1,
    sy: 1,
    opacity: z(k * k),
    phase: "in",
  }
}

// ---------------------------------------------------------------------------------------------
// Bilingual tokenizer
// ---------------------------------------------------------------------------------------------

const CJK_TEST = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const CJK_CHAR_GLOBAL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu
const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u
const PUNCT_CHARS = /[\p{P}\p{S}]/gu
const TRAILING_PUNCT = new Set(Array.from("，。、；：！？）》」』】〉〕］｝〗”’…‥・％,.;:!?)]}%"))
const LEADING_PUNCT = new Set(Array.from("（《「『【〈〔［｛〖“‘([{"))
const FULLWIDTH_PUNCT = /[\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/u
const FALLBACK_CJK_SEGMENT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{P}\p{S}]|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{P}\p{S}]+/gu

let segmenterCache: Intl.Segmenter | null | undefined

function getSegmenter(): Intl.Segmenter | null {
  if (segmenterCache !== undefined) return segmenterCache
  segmenterCache = null
  try {
    const intl = (globalThis as { Intl?: typeof Intl }).Intl
    if (intl && typeof intl.Segmenter === "function") {
      segmenterCache = new intl.Segmenter("zh", { granularity: "word" })
    }
  } catch {
    segmenterCache = null
  }
  return segmenterCache
}

/** True when the text contains Han, Hiragana or Katakana characters. */
export function isCjkText(text: string): boolean {
  return CJK_TEST.test(text)
}

type CjkPiece = {
  text: string
  index: number
  core: number
  cjk: boolean
  pure: boolean
  endsPunct: boolean
  startsOpen: boolean
}

function makePiece(text: string, index: number, startsOpen: boolean, endsPunct: boolean): CjkPiece {
  const core = (text.match(CJK_CHAR_GLOBAL) ?? []).length
  const stripped = text.replace(PUNCT_CHARS, "")
  const pure = stripped.length > 0 && (stripped.match(CJK_CHAR_GLOBAL) ?? []).length === stripped.length
  return { text, index, core, cjk: core > 0, pure, endsPunct, startsOpen }
}

function joinPieces(a: CjkPiece, b: CjkPiece): CjkPiece {
  return makePiece(a.text + b.text, a.index, a.startsOpen, b.endsPunct)
}

function rawCjkSegments(chunk: string): { text: string; index: number }[] {
  const segmenter = getSegmenter()
  if (segmenter) {
    try {
      const out: { text: string; index: number }[] = []
      for (const s of segmenter.segment(chunk)) out.push({ text: s.segment, index: s.index })
      if (out.length > 0) return out
    } catch {
      // Fall through to the deterministic fallback.
    }
  }
  const out: { text: string; index: number }[] = []
  for (const m of chunk.matchAll(FALLBACK_CJK_SEGMENT)) out.push({ text: m[0], index: m.index ?? 0 })
  return out
}

function everyChar(text: string, set: Set<string>): boolean {
  const chars = Array.from(text)
  return chars.length > 0 && chars.every(c => set.has(c))
}

/** Attaches closing punctuation to the previous piece and opening punctuation to the next one (kinsoku). */
function attachPunctuation(segments: { text: string; index: number }[]): CjkPiece[] {
  const pieces: CjkPiece[] = []
  let lead = ""
  let leadIndex = 0
  for (const seg of segments) {
    if (!seg.text) continue
    if (everyChar(seg.text, LEADING_PUNCT)) {
      if (!lead) leadIndex = seg.index
      lead += seg.text
      continue
    }
    if (PUNCT_ONLY.test(seg.text)) {
      if (lead) {
        lead += seg.text
        continue
      }
      const last = pieces[pieces.length - 1]
      if (last) {
        pieces[pieces.length - 1] = makePiece(last.text + seg.text, last.index, last.startsOpen, true)
        continue
      }
      leadIndex = seg.index
      lead = seg.text
      continue
    }
    pieces.push(makePiece(lead + seg.text, lead ? leadIndex : seg.index, Boolean(lead), false))
    lead = ""
  }
  if (lead) {
    const last = pieces[pieces.length - 1]
    if (last) pieces[pieces.length - 1] = makePiece(last.text + lead, last.index, last.startsOpen, true)
    else pieces.push(makePiece(lead, leadIndex, false, true))
  }
  return pieces
}

const isSinglePiece = (p: CjkPiece): boolean => p.cjk && p.pure && p.core === 1

/** Groups lone CJK characters into natural 2–3 character tokens without crossing punctuation. */
function mergeTinyPieces(pieces: CjkPiece[]): CjkPiece[] {
  // Phase A: runs of consecutive single-character pieces become balanced 2–3 character groups.
  const grouped: CjkPiece[] = []
  for (let i = 0; i < pieces.length; ) {
    const p = pieces[i]
    if (isSinglePiece(p)) {
      let j = i
      while (j + 1 < pieces.length && isSinglePiece(pieces[j + 1]) && !pieces[j].endsPunct && !pieces[j + 1].startsOpen) j++
      const len = j - i + 1
      if (len >= 2) {
        const groups = Math.ceil(len / 3)
        const base = Math.floor(len / groups)
        let extra = len % groups
        let k = i
        for (let g = 0; g < groups; g++) {
          const size = base + (extra > 0 ? 1 : 0)
          if (extra > 0) extra--
          let acc = pieces[k]
          for (let m = 1; m < size; m++) acc = joinPieces(acc, pieces[k + m])
          grouped.push(acc)
          k += size
        }
        i = j + 1
        continue
      }
    }
    grouped.push(p)
    i++
  }
  // Phase B: a remaining lone character joins its shorter pure-CJK neighbour (<= 3 chars total).
  const out: CjkPiece[] = []
  for (let k = 0; k < grouped.length; k++) {
    const p = grouped[k]
    if (isSinglePiece(p)) {
      const prev = out[out.length - 1]
      if (prev && prev.cjk && prev.pure && prev.core <= 2 && !prev.endsPunct && !p.startsOpen) {
        out[out.length - 1] = joinPieces(prev, p)
        continue
      }
      const next = grouped[k + 1]
      if (next && next.cjk && next.pure && next.core <= 2 && !p.endsPunct && !next.startsOpen) {
        grouped[k + 1] = joinPieces(p, next)
        continue
      }
    }
    out.push(p)
  }
  return out
}

/**
 * Bilingual tokenizer. Latin runs split on whitespace (punctuation stays attached: `"rhythm."`).
 * CJK runs use a cached `Intl.Segmenter("zh", { granularity: "word" })` (deterministic fallback
 * when unavailable), attach closing punctuation to the previous token and opening punctuation to
 * the next, then group lone characters into natural 2–3 character tokens.
 */
export function tokenizeContentText(text: string): ContentToken[] {
  const source = String(text ?? "")
  const tokens: ContentToken[] = []
  for (const m of source.matchAll(/\S+/gu)) {
    const chunk = m[0]
    const start = m.index ?? 0
    if (!CJK_TEST.test(chunk)) {
      tokens.push({ text: chunk, start, end: start + chunk.length, isCjk: false })
      continue
    }
    const pieces = mergeTinyPieces(attachPunctuation(rawCjkSegments(chunk)))
    for (const piece of pieces) {
      const s = start + piece.index
      tokens.push({ text: piece.text, start: s, end: s + piece.text.length, isCjk: piece.cjk })
    }
  }
  return tokens
}

/** Matching key: NFKC, lowercased, trimmed, outer punctuation stripped (raw lowercase when only punctuation). */
export function normalizeWordKey(text: string): string {
  let t = String(text ?? "")
  try {
    t = t.normalize("NFKC")
  } catch {
    // Keep the raw string.
  }
  t = t.replace(/[\u2018\u2019\u02BC]/gu, "'").replace(/\s+/gu, " ").toLowerCase().trim()
  const stripped = t.replace(/^[\p{P}\s]+/u, "").replace(/[\p{P}\s]+$/u, "")
  return stripped || t
}

/** Proportional synthetic advance: fontSize × 0.54 Latin, × 1.0 CJK, × 0.28 whitespace. */
export function estimateTextWidth(text: string, fontSize: number): number {
  const size = finite(fontSize, 16) > 0 ? finite(fontSize, 16) : 16
  let w = 0
  for (const ch of Array.from(String(text ?? ""))) {
    if (/\s/u.test(ch)) w += size * SYNTHETIC_ADVANCE.space
    else if (CJK_TEST.test(ch) || FULLWIDTH_PUNCT.test(ch)) w += size * SYNTHETIC_ADVANCE.cjk
    else w += size * SYNTHETIC_ADVANCE.latin
  }
  return w
}

// ---------------------------------------------------------------------------------------------
// DOM access helpers (all guarded; work with real DOMs, JSDOM and minimal mocks)
// ---------------------------------------------------------------------------------------------

type ViewLike = {
  getComputedStyle?: (el: Element, pseudo?: string | null) => CSSStyleDeclaration
  matchMedia?: (query: string) => { matches: boolean }
  requestAnimationFrame?: (cb: (time: number) => void) => number
  cancelAnimationFrame?: (handle: number) => void
  setTimeout?: (cb: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  performance?: { now?: () => number }
}

function attr(el: Element | null | undefined, name: string): string | null {
  if (!el) return null
  try {
    const v = el.getAttribute?.(name)
    return v === undefined ? null : v
  } catch {
    return null
  }
}

function tagOf(el: Element | null | undefined): string {
  return String(el?.tagName ?? "").toUpperCase()
}

function classTokens(el: Element | null | undefined): string[] {
  const cls = attr(el, "class")
  return cls ? cls.split(/\s+/u).filter(Boolean) : []
}

function hasClass(el: Element | null | undefined, cls: string): boolean {
  return classTokens(el).includes(cls)
}

function childNodesOf(node: Node | null | undefined): Node[] {
  if (!node) return []
  try {
    return Array.from(node.childNodes ?? [])
  } catch {
    return []
  }
}

function childElementsOf(node: Node | null | undefined): Element[] {
  if (!node) return []
  const kids = (node as Element).children as unknown
  if (kids && typeof (kids as ArrayLike<Element>).length === "number") {
    try {
      return Array.from(kids as ArrayLike<Element>)
    } catch {
      // fall through
    }
  }
  return childNodesOf(node).filter(n => n.nodeType === ELEMENT_NODE) as Element[]
}

function parentElementOf(node: Node | null | undefined): Element | null {
  if (!node) return null
  const p = (node as Node).parentElement ?? null
  if (p) return p
  const pn = (node as Node).parentNode
  return pn && pn.nodeType === ELEMENT_NODE ? (pn as Element) : null
}

function descendantsOf(el: Element, limit = 20000): Element[] {
  const out: Element[] = []
  const stack = childElementsOf(el).reverse()
  while (stack.length > 0 && out.length < limit) {
    const n = stack.pop()!
    out.push(n)
    const kids = childElementsOf(n)
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
  }
  return out
}

function viewOf(node: Node | null | undefined): ViewLike | null {
  const doc = node?.ownerDocument as (Document & { defaultView?: unknown }) | null | undefined
  const view = doc?.defaultView as ViewLike | null | undefined
  if (view) return view
  if (typeof window !== "undefined") return window as unknown as ViewLike
  return null
}

function readRect(el: Element | null | undefined): ContentRect | null {
  if (!el || typeof (el as Element).getBoundingClientRect !== "function") return null
  try {
    return toContentRect(el.getBoundingClientRect())
  } catch {
    return null
  }
}

function textData(node: Node): string {
  const data = (node as Text).data ?? node.nodeValue ?? node.textContent ?? ""
  return typeof data === "string" ? data : String(data)
}

function readCss(style: CSSStyleDeclaration | null | undefined, name: string): string {
  if (!style) return ""
  try {
    const v = style.getPropertyValue?.(name)
    if (typeof v === "string" && v.trim()) return v.trim()
  } catch {
    // ignore
  }
  const camel = name.replace(/-([a-z])/gu, (_m, c: string) => c.toUpperCase())
  const v2 = (style as unknown as Record<string, unknown>)[camel]
  return typeof v2 === "string" ? v2.trim() : ""
}

class StyleReader {
  private cache = new Map<Element, CSSStyleDeclaration | null>()
  constructor(private readonly view: ViewLike | null) {}

  get(el: Element): CSSStyleDeclaration | null {
    if (this.cache.has(el)) return this.cache.get(el) ?? null
    let cs: CSSStyleDeclaration | null = null
    try {
      if (this.view && typeof this.view.getComputedStyle === "function") cs = this.view.getComputedStyle(el) ?? null
    } catch {
      cs = null
    }
    this.cache.set(el, cs)
    return cs
  }

  prop(el: Element | null | undefined, name: string): string {
    return el ? readCss(this.get(el), name) : ""
  }

  /** First non-empty value walking up ancestors (emulates inheritance in mock DOMs). */
  inherited(el: Element | null | undefined, name: string, depth = 32): string {
    let n: Element | null | undefined = el
    for (let i = 0; n && i < depth; i++, n = parentElementOf(n)) {
      const v = this.prop(n, name)
      if (v) return v
    }
    return ""
  }

  pseudo(el: Element | null | undefined, pseudo: string, name: string): string {
    if (!el || !this.view || typeof this.view.getComputedStyle !== "function") return ""
    try {
      return readCss(this.view.getComputedStyle(el, pseudo), name)
    } catch {
      return ""
    }
  }
}

function parsePx(value: string): number {
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : Number.NaN
}

function parseLineHeight(value: string, fontSize: number): number {
  const v = value.trim()
  if (!v) return fontSize * SYNTHETIC_LINE_HEIGHT_RATIO
  if (v === "normal") return fontSize * 1.2
  const n = Number.parseFloat(v)
  if (!Number.isFinite(n) || n <= 0) return fontSize * SYNTHETIC_LINE_HEIGHT_RATIO
  if (v.endsWith("%")) return (fontSize * n) / 100
  if (/^[\d.]+$/u.test(v)) return fontSize * n
  if (v.endsWith("em")) return fontSize * n
  return n
}

// ---------------------------------------------------------------------------------------------
// Block & rich classification
// ---------------------------------------------------------------------------------------------

const BLOCK_TYPE_MAP: Record<string, ContentBlockType> = {
  heading: "heading",
  paragraph: "paragraph",
  bulletListItem: "bulletListItem",
  numberedListItem: "numberedListItem",
  checkListItem: "checkListItem",
  quote: "quote",
  image: "image",
  table: "table",
  codeBlock: "codeBlock",
  file: "file",
}

const MARKER_TYPES = new Set<ContentBlockType>(["bulletListItem", "numberedListItem", "checkListItem", "quote"])
const RICH_CONTENT_TYPES: Record<string, RichKind> = {
  image: "image",
  video: "video",
  audio: "audio",
  file: "file",
  codeBlock: "codeBlock",
  table: "table",
}
const RICH_TAGS: Record<string, RichKind> = {
  FIGURE: "figure",
  TABLE: "table",
  PRE: "codeBlock",
  IMG: "image",
  VIDEO: "video",
  AUDIO: "audio",
  IFRAME: "embed",
}
const SKIP_TAGS = new Set(["STYLE", "SCRIPT", "TEMPLATE", "NOSCRIPT"])
const SKIP_CLASSES = new Set([
  "bn-side-menu",
  "bn-formatting-toolbar",
  "bn-suggestion-menu",
  "one-block-format-pill",
  "one-format-pills",
  "ProseMirror-separator",
  "ProseMirror-trailingBreak",
])
const LIST_ANCHOR_TAGS = new Set(["LI", "BLOCKQUOTE", "DT", "DD"])
const GENERIC_ANCHOR_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "P", "FIGCAPTION"])
const LEVEL_TAGS = new Set([
  "P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "SECTION", "ARTICLE", "UL", "OL",
  "DT", "DD", "FIGCAPTION", "TR", "TD", "TH", "HEADER", "FOOTER", "MAIN", "ASIDE", "NAV", "ADDRESS",
])

function toBlockType(value: string | null | undefined): ContentBlockType | null {
  if (!value) return null
  return BLOCK_TYPE_MAP[value] ?? "other"
}

function richKindOf(el: Element): RichKind | null {
  const ct = attr(el, "data-content-type")
  if (ct && RICH_CONTENT_TYPES[ct]) return RICH_CONTENT_TYPES[ct]
  const kind = RICH_TAGS[tagOf(el)]
  if (!kind) return null
  if (kind === "image" && hasClass(el, "ProseMirror-separator")) return null
  return kind
}

function isStrongAnchor(el: Element): boolean {
  if (attr(el, "data-voice-block-id") !== null) return true
  const nodeType = attr(el, "data-node-type")
  return nodeType === "blockOuter" || nodeType === "blockContainer"
}

function isCheckboxInput(el: Element): boolean {
  return tagOf(el) === "INPUT" && (attr(el, "type") ?? "").toLowerCase() === "checkbox"
}

/** Finds a descendant without entering nested blocks (block groups or other block anchors). */
function findOwn(el: Element | null | undefined, predicate: (n: Element) => boolean, maxDepth = 8): Element | null {
  if (!el) return null
  const visit = (node: Element, depth: number): Element | null => {
    if (depth > maxDepth) return null
    for (const child of childElementsOf(node)) {
      if (attr(child, "data-node-type") === "blockGroup") continue
      if (attr(child, "data-node-type") === "blockOuter" || attr(child, "data-voice-block-id") !== null) continue
      if (predicate(child)) return child
      const hit = visit(child, depth + 1)
      if (hit) return hit
    }
    return null
  }
  return visit(el, 0)
}

function findContentTypeEl(anchor: Element): Element | null {
  if (attr(anchor, "data-content-type") !== null) return anchor
  for (const child of childElementsOf(anchor)) {
    if (attr(child, "data-content-type") !== null) return child
    if (attr(child, "data-node-type") === "blockContainer") {
      for (const grand of childElementsOf(child)) {
        if (attr(grand, "data-content-type") !== null) return grand
      }
    }
  }
  return null
}

function tagBlockType(el: Element): ContentBlockType | null {
  const tag = tagOf(el)
  if (/^H[1-6]$/u.test(tag)) return "heading"
  if (tag === "BLOCKQUOTE") return "quote"
  if (tag === "P" || tag === "FIGCAPTION") return "paragraph"
  if (tag === "PRE") return "codeBlock"
  if (tag === "LI") {
    const parent = parentElementOf(el)
    const isCheck =
      attr(el, "data-checked") !== null ||
      attr(parent, "data-list") === "check" ||
      hasClass(parent, "contains-task-list") ||
      hasClass(el, "task-list-item") ||
      Boolean(findOwn(el, isCheckboxInput, 3))
    if (isCheck) return "checkListItem"
    if (tagOf(parent) === "OL") return "numberedListItem"
    return "bulletListItem"
  }
  return null
}

function headingLevelOf(...values: (string | number | null | undefined)[]): 2 | 3 {
  for (const v of values) {
    if (v === null || v === undefined || v === "") continue
    const n = typeof v === "number" ? v : Number.parseInt(String(v), 10)
    if (Number.isFinite(n)) return n >= 3 ? 3 : 2
  }
  return 2
}

// ---------------------------------------------------------------------------------------------
// Extraction internals
// ---------------------------------------------------------------------------------------------

type BlockCtx = {
  anchorEl: Element | null
  contentEl: Element | null
  id: string
  type: ContentBlockType
  level?: 2 | 3
  checked?: boolean
  ordinal: number
}

type TextSeg = { node: Text; start: number; length: number }

type TextRun = {
  kind: "text"
  block: BlockCtx
  segs: TextSeg[]
  text: string
  lastLevelEl: Element | null
}

type RichItem = { kind: "rich"; el: Element; richKind: RichKind }

type Item = TextRun | RichItem

type RawWord = {
  text: string
  start: number
  end: number
  isCjk: boolean
  run: number
  runText: string
  block: BlockCtx
  typography: TypographySnapshot
  measured: ContentRect[]
  rect: ContentRect | null
  lineIndex: number
}

type ExtractCtx = {
  root: Element | null
  doc: Document | null
  styles: StyleReader
  stage: ContentRect
  meta: readonly ContentBlockMeta[]
  metaById: Map<string, ContentBlockMeta>
  blocksByAnchor: Map<Element, BlockCtx>
  blockByParent: Map<Element, BlockCtx>
  levelByEl: Map<Element, Element | null>
  typoCache: Map<Element, TypographySnapshot>
  blockOrder: BlockCtx[]
  rootBlock: BlockCtx | null
  ordinal: number
  rootTypo: TypographySnapshot | null
  culled?: boolean
}

function emptyExtraction(): ContentExtraction {
  return { words: [], markers: [], rich: [], bounds: { x: 0, y: 0, w: 0, h: 0 } }
}

function promoteContainer(ctx: ExtractCtx, el: Element): Element {
  if (attr(el, "data-node-type") === "blockContainer" && el !== ctx.root) {
    const parent = parentElementOf(el)
    if (parent && attr(parent, "data-node-type") === "blockOuter") return parent
  }
  return el
}

/** Nearest semantic block anchor between `start` and the root (inclusive), or null. */
function findAnchor(ctx: ExtractCtx, start: Element | null): Element | null {
  let ctEl: Element | null = null
  let listEl: Element | null = null
  let genericEl: Element | null = null
  for (let n: Element | null = start, depth = 0; n && depth < 64; n = parentElementOf(n), depth++) {
    if (isStrongAnchor(n)) return promoteContainer(ctx, n)
    if (!ctEl && attr(n, "data-content-type") !== null) ctEl = n
    const tag = tagOf(n)
    if (!listEl && LIST_ANCHOR_TAGS.has(tag)) listEl = n
    if (!genericEl && GENERIC_ANCHOR_TAGS.has(tag)) genericEl = n
    if (n === ctx.root) break
  }
  return ctEl ?? listEl ?? genericEl
}

function peekType(ctx: ExtractCtx, anchor: Element): ContentBlockType | null {
  const known = ctx.blocksByAnchor.get(anchor)
  if (known) return known.type
  const contentEl = findContentTypeEl(anchor) ?? anchor
  const id = attr(anchor, "data-voice-block-id") || attr(anchor, "data-id") || ""
  const meta = id ? ctx.metaById.get(id) : undefined
  return (
    toBlockType(attr(anchor, "data-voice-block-type")) ??
    toBlockType(attr(contentEl, "data-content-type")) ??
    (meta ? toBlockType(meta.type) : null) ??
    tagBlockType(anchor)
  )
}

function blockForAnchor(ctx: ExtractCtx, anchor: Element): BlockCtx {
  const cached = ctx.blocksByAnchor.get(anchor)
  if (cached) return cached
  const contentEl = findContentTypeEl(anchor) ?? anchor
  const containerChild = childElementsOf(anchor).find(c => attr(c, "data-node-type") === "blockContainer") ?? null
  const explicitId = attr(anchor, "data-voice-block-id") || attr(anchor, "data-id") || attr(containerChild, "data-id") || ""
  const ordinal = ctx.ordinal++
  const meta = (explicitId ? ctx.metaById.get(explicitId) : undefined) ?? (!explicitId ? ctx.meta[ordinal] : undefined)
  const type =
    toBlockType(attr(anchor, "data-voice-block-type")) ??
    toBlockType(attr(contentEl, "data-content-type")) ??
    (meta ? toBlockType(meta.type) : null) ??
    tagBlockType(anchor) ??
    "paragraph"
  const block: BlockCtx = {
    anchorEl: anchor,
    contentEl,
    id: explicitId || meta?.id || `block-${ordinal}`,
    type,
    ordinal,
  }
  if (type === "heading") {
    const tagLevel = /^H([1-6])$/u.exec(tagOf(anchor))?.[1] ?? /^H([1-6])$/u.exec(tagOf(findOwn(contentEl, n => /^H[1-6]$/u.test(tagOf(n)), 2)))?.[1]
    block.level = headingLevelOf(attr(contentEl, "data-level"), attr(anchor, "data-level"), meta?.level, tagLevel)
  }
  if (type === "checkListItem") {
    const input = findOwn(contentEl, isCheckboxInput, 4) ?? findOwn(anchor, isCheckboxInput, 5)
    const inputChecked = input ? Boolean((input as HTMLInputElement).checked) || attr(input, "checked") !== null : false
    block.checked =
      attr(contentEl, "data-checked") === "true" ||
      attr(anchor, "data-checked") === "true" ||
      attr(anchor, "aria-checked") === "true" ||
      inputChecked ||
      Boolean(meta?.checked)
  }
  ctx.blocksByAnchor.set(anchor, block)
  ctx.blockOrder.push(block)
  return block
}

function rootBlockOf(ctx: ExtractCtx): BlockCtx {
  if (ctx.rootBlock) return ctx.rootBlock
  const root = ctx.root
  // A root nested inside a block (e.g. a cloned inline-content node) borrows that block's identity.
  for (let n = root ? parentElementOf(root) : null, i = 0; n && i < 8; n = parentElementOf(n), i++) {
    if (isStrongAnchor(n)) {
      ctx.rootBlock = blockForAnchor(ctx, promoteContainer(ctx, n))
      return ctx.rootBlock
    }
  }
  const type = toBlockType(attr(root, "data-voice-block-type")) ?? toBlockType(attr(root, "data-content-type")) ?? "paragraph"
  const block: BlockCtx = {
    anchorEl: root,
    contentEl: root,
    id: attr(root, "data-voice-block-id") || attr(root, "data-id") || "root",
    type,
    ordinal: ctx.ordinal++,
  }
  if (type === "heading") block.level = headingLevelOf(attr(root, "data-level"))
  ctx.rootBlock = block
  ctx.blockOrder.push(block)
  return block
}

function resolveBlock(ctx: ExtractCtx, parent: Element | null): BlockCtx {
  if (parent) {
    const cached = ctx.blockByParent.get(parent)
    if (cached) return cached
  }
  const anchor = findAnchor(ctx, parent)
  const block = anchor ? blockForAnchor(ctx, anchor) : rootBlockOf(ctx)
  if (parent) ctx.blockByParent.set(parent, block)
  return block
}

function nearestLevelEl(ctx: ExtractCtx, el: Element | null): Element | null {
  if (!el) return null
  if (ctx.levelByEl.has(el)) return ctx.levelByEl.get(el) ?? null
  let found: Element | null = null
  for (let n: Element | null = el, depth = 0; n && depth < 64; n = parentElementOf(n), depth++) {
    if (LEVEL_TAGS.has(tagOf(n)) || n === ctx.root) {
      found = n
      break
    }
  }
  ctx.levelByEl.set(el, found)
  return found
}

function isSkipped(ctx: ExtractCtx, el: Element): boolean {
  if (SKIP_TAGS.has(tagOf(el))) return true
  if (attr(el, "aria-hidden") === "true") return true
  if (attr(el, "hidden") !== null) return true
  for (const cls of classTokens(el)) if (SKIP_CLASSES.has(cls)) return true
  return ctx.styles.prop(el, "display") === "none"
}

function isHiddenRoot(ctx: ExtractCtx, root: Element): boolean {
  if (attr(root, "hidden") !== null) return true
  if ((root as HTMLElement).hidden === true) return true
  return ctx.styles.prop(root, "display") === "none"
}

function registerMarkerAnchor(ctx: ExtractCtx, el: Element): void {
  const candidate =
    isStrongAnchor(el) || attr(el, "data-content-type") !== null || LIST_ANCHOR_TAGS.has(tagOf(el))
  if (!candidate) return
  const anchor = findAnchor(ctx, el)
  if (!anchor || ctx.blocksByAnchor.has(anchor)) return
  const type = peekType(ctx, anchor)
  if (type && MARKER_TYPES.has(type)) blockForAnchor(ctx, anchor)
}

function collectItems(ctx: ExtractCtx, root: Element, { viewport, blockIds }: ExtractContentOptions): Item[] {
  // Reject an entire anchor before any style reads or text measurements. A BlockNote
  // blockContainer shares the bounds of its parent blockOuter; only measure the latter.
  const skipBlock = (el: Element): boolean => {
    if (!viewport && !blockIds) return false
    const outer = attr(el, "data-node-type") === "blockOuter"
    if (!isStrongAnchor(el) && !GENERIC_ANCHOR_TAGS.has(tagOf(el)) && !LIST_ANCHOR_TAGS.has(tagOf(el))) return false
    if (blockIds) {
      const id = attr(el, "data-voice-block-id") || attr(el, "data-id")
      // A nested group may still contain selected children even if its parent isn't selected.
      if (id && !blockIds.has(id) && !el.querySelector?.('[data-node-type="blockGroup"]')) return true
    }
    if (!viewport || (!outer && attr(parentElementOf(el), "data-node-type") === "blockOuter")) return false
    const box = readRect(el)
    return positive(box) && (box.y + box.h <= viewport.top || box.y >= viewport.bottom)
  }
  const items: Item[] = []
  const rootRich = richKindOf(root)
  if (rootRich) {
    items.push({ kind: "rich", el: root, richKind: rootRich })
    return items
  }
  let run: TextRun | null = null
  let pendingBreak = false
  const visit = (node: Node, depth: number): void => {
    if (depth > 256) return
    for (const child of childNodesOf(node)) {
      const nodeType = child.nodeType
      if (nodeType === TEXT_NODE) {
        const data = textData(child)
        if (!data) continue
        const parent = parentElementOf(child) ?? (node as Element)
        const whitespaceOnly = !/\S/u.test(data)
        const block = resolveBlock(ctx, parent)
        if (whitespaceOnly && (!run || run.block !== block)) continue
        const levelEl = nearestLevelEl(ctx, parent)
        if (!run || run.block !== block) {
          run = { kind: "text", block, segs: [], text: "", lastLevelEl: levelEl }
          items.push(run)
        } else if (pendingBreak || run.lastLevelEl !== levelEl) {
          run.text += "\n"
        }
        pendingBreak = false
        run.lastLevelEl = levelEl
        run.segs.push({ node: child as Text, start: run.text.length, length: data.length })
        run.text += data
      } else if (nodeType === ELEMENT_NODE) {
        const el = child as Element
        if (skipBlock(el)) {
          ctx.culled = true
          continue
        }
        if (isSkipped(ctx, el)) continue
        if (tagOf(el) === "BR") {
          pendingBreak = true
          continue
        }
        const richKind = richKindOf(el)
        if (richKind) {
          items.push({ kind: "rich", el, richKind })
          run = null
          continue
        }
        registerMarkerAnchor(ctx, el)
        visit(el, depth + 1)
      }
    }
  }
  registerMarkerAnchor(ctx, root)
  visit(root, 0)
  return items
}

function typographyDefaults(block: BlockCtx | null, base: TypographySnapshot | null): { fontSize: number; weight: string } {
  const baseSize = base?.fontSize ?? 16
  if (block?.type === "heading") return { fontSize: baseSize * (block.level === 3 ? 1.25 : 1.5), weight: "600" }
  return { fontSize: baseSize, weight: base?.fontWeight ?? "400" }
}

function composeFont(t: Omit<TypographySnapshot, "font">): string {
  return `${t.fontStyle} ${t.fontWeight} ${r2(t.fontSize)}px / ${r2(t.lineHeight)}px ${t.fontFamily || "sans-serif"}`
}

function decorationOf(ctx: ExtractCtx, el: Element, stop: Element | null): string {
  for (let n: Element | null = el, depth = 0; n && depth < 24; n = parentElementOf(n), depth++) {
    const raw = ctx.styles.prop(n, "text-decoration-line") || ctx.styles.prop(n, "text-decoration")
    const line = raw.split(/\s+/u).filter(part => /^(underline|overline|line-through|blink)$/u.test(part))
    if (line.length > 0) return line.join(" ")
    if (n === stop || n === ctx.root) break
  }
  return "none"
}

function typographyFor(ctx: ExtractCtx, el: Element | null, block: BlockCtx | null): TypographySnapshot {
  if (el) {
    const cached = ctx.typoCache.get(el)
    if (cached) return cached
  }
  const s = ctx.styles
  const defaults = typographyDefaults(block, el ? null : ctx.rootTypo)
  let fontSize = el ? parsePx(s.inherited(el, "font-size")) : Number.NaN
  if (!(fontSize > 0)) fontSize = defaults.fontSize
  const lineHeight = el ? parseLineHeight(s.inherited(el, "line-height"), fontSize) : fontSize * SYNTHETIC_LINE_HEIGHT_RATIO
  const wordSpacing = el ? s.inherited(el, "word-spacing") : ""
  const fontVariantLigatures = el ? s.inherited(el, "font-variant-ligatures") : ""
  const partial: Omit<TypographySnapshot, "font"> = {
    fontFamily: (el ? s.inherited(el, "font-family") : "") || ctx.rootTypo?.fontFamily || "",
    fontSize,
    fontWeight: (el ? s.inherited(el, "font-weight") : "") || defaults.weight,
    fontStyle: (el ? s.inherited(el, "font-style") : "") || "normal",
    lineHeight,
    letterSpacing: (el ? s.inherited(el, "letter-spacing") : "") || "normal",
    ...(wordSpacing && wordSpacing !== "normal" && wordSpacing !== "0px" ? { wordSpacing } : {}),
    ...(fontVariantLigatures && fontVariantLigatures !== "normal" ? { fontVariantLigatures } : {}),
    color: (el ? s.inherited(el, "color") : "") || ctx.rootTypo?.color || "currentColor",
    textDecoration: el ? decorationOf(ctx, el, block?.anchorEl ?? null) : "none",
  }
  const computedFont = el ? s.prop(el, "font") : ""
  const typo: TypographySnapshot = { font: computedFont || composeFont(partial), ...partial }
  if (el) ctx.typoCache.set(el, typo)
  return typo
}

function locateSeg(segs: TextSeg[], offset: number, isEnd: boolean, hint: number): number {
  for (let i = Math.max(0, hint); i < segs.length; i++) {
    const seg = segs[i]
    const end = seg.start + seg.length
    if (isEnd ? offset > seg.start && offset <= end : offset >= seg.start && offset < end) return i
  }
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    const end = seg.start + seg.length
    if (isEnd ? offset > seg.start && offset <= end : offset >= seg.start && offset < end) return i
  }
  return -1
}

function measureRange(
  range: Range | null,
  startNode: Node,
  startOffset: number,
  endNode: Node,
  endOffset: number,
  stage: ContentRect,
): ContentRect[] {
  if (!range) return []
  try {
    range.setStart(startNode, startOffset)
    range.setEnd(endNode, endOffset)
    const list = typeof range.getClientRects === "function" ? range.getClientRects() : null
    const rects = Array.from((list ?? []) as ArrayLike<DOMRect>)
      .map(r => toContentRect(r))
      .filter(positive)
    if (rects.length === 0 && typeof range.getBoundingClientRect === "function") {
      const box = toContentRect(range.getBoundingClientRect())
      if (positive(box)) rects.push(box)
    }
    return rects.map(r => ({ x: r.x - stage.x, y: r.y - stage.y, w: r.w, h: r.h }))
  } catch {
    return []
  }
}

/**
 * Splits a token whose measured rects sit on two or more lines into one piece per line, measured
 * by binary search over code-point boundaries. Returns null for a token on one line, and for coarse geometry (when a
 * single character reports the same rect list as the whole token), so mock layouts never split.
 */
function splitWrappedToken(
  range: Range | null,
  run: TextRun,
  tok: ContentToken,
  measured: ContentRect[],
  stage: ContentRect,
  hint: number,
): { start: number; end: number; measured: ContentRect[] }[] | null {
  if (!range || measured.length < 2) return null
  const first = measured[0]
  const onFirstLine = (r: ContentRect) => Math.abs(r.y + r.h / 2 - (first.y + first.h / 2)) <= Math.max(first.h, r.h) / 2
  if (measured.every(onFirstLine)) return null
  const signature = rectSignature(measured)
  const offsets = [tok.start]
  for (let i = tok.start; i < tok.end;) {
    i = Math.min(tok.end, i + ((run.text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1))
    offsets.push(i)
  }
  const pieces = []
  for (let i = 0; i < offsets.length - 1;) {
    const start = offsets[i]
    const si = locateSeg(run.segs, start, false, hint)
    if (si < 0) return null
    hint = si
    const probe = (end: number) => {
      const ei = locateSeg(run.segs, end, true, si)
      return ei < 0 ? [] : measureRange(range, run.segs[si].node, start - run.segs[si].start, run.segs[ei].node, end - run.segs[ei].start, stage)
    }
    let lo = i + 1
    let hi = offsets.length
    let line = probe(offsets[lo])
    if (line.length > 1 && rectSignature(line) === signature) return null
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      const rects = probe(offsets[mid])
      const first = rects[0]
      if (rects.some(r => Math.abs(r.y + r.h / 2 - (first.y + first.h / 2)) > Math.max(first.h, r.h) / 2)) {
        hi = mid
      } else {
        lo = mid
        line = rects
      }
    }
    if (!line.length || !run.text.slice(start, offsets[lo]).trim()) return null
    pieces.push({ start, end: offsets[lo], measured: [unionRects(line)] })
    i = lo
  }
  return pieces.length > 1 ? pieces : null
}

function rectSignature(rects: ContentRect[]): string {
  return rects.map(r => `${r2(r.x)},${r2(r.y)},${r2(r.w)},${r2(r.h)}`).join("|")
}

/** First rect, unioned with further rects on the same visual line (cross-element tokens). */
function primaryRect(rects: ContentRect[]): ContentRect {
  const first = rects[0]
  const cy = first.y + first.h * 0.5
  const sameLine = rects.filter(r => Math.abs(r.y + r.h * 0.5 - cy) <= Math.max(first.h, r.h) * 0.5)
  return unionRects(sameLine)
}

/**
 * Coarse geometry (mock ranges that return whole line boxes for every token): distributes the
 * tokens that share one identical rect list across those line boxes, proportionally by width.
 */
function distributeAcrossLines(group: RawWord[], lines: ContentRect[]): void {
  const spanStart = group[0].start
  const span = Math.max(1, group[group.length - 1].end - spanStart)
  const perLine = new Map<number, RawWord[]>()
  for (const word of group) {
    const center = (word.start + word.end) * 0.5 - spanStart
    const idx = clamp(Math.floor((center / span) * lines.length), 0, lines.length - 1)
    const list = perLine.get(idx) ?? []
    list.push(word)
    perLine.set(idx, list)
  }
  for (const [idx, words] of perLine) {
    const line = lines[idx]
    const widths = words.map(w => estimateTextWidth(w.text, w.typography.fontSize))
    const gaps = words.map((w, k) =>
      k === 0 ? 0 : /\s/u.test(w.runText.slice(words[k - 1].end, w.start)) ? w.typography.fontSize * SYNTHETIC_ADVANCE.space : 0,
    )
    const total = widths.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0)
    const scale = total > 0 ? line.w / total : 1
    let x = line.x
    words.forEach((word, k) => {
      x += gaps[k] * scale
      const w = widths[k] * scale
      word.rect = { x, y: line.y, w, h: line.h }
      x += w
    })
  }
}

function resolveMeasuredRun(words: RawWord[]): boolean {
  let anyMeasured = false
  for (let i = 0; i < words.length; ) {
    const sig = rectSignature(words[i].measured)
    if (!sig) {
      i++
      continue
    }
    anyMeasured = true
    let j = i
    while (j + 1 < words.length && rectSignature(words[j + 1].measured) === sig) j++
    if (j === i) words[i].rect = primaryRect(words[i].measured)
    else distributeAcrossLines(words.slice(i, j + 1), words[i].measured)
    i = j + 1
  }
  if (!anyMeasured) return false
  // Interpolate the rare unmeasured token from its measured neighbours.
  for (let i = 0; i < words.length; i++) {
    const word = words[i]
    if (word.rect) continue
    const fs = word.typography.fontSize
    const w = estimateTextWidth(word.text, fs)
    let prev: RawWord | null = null
    for (let k = i - 1; k >= 0; k--) if (words[k].rect) { prev = words[k]; break }
    if (prev?.rect) {
      word.rect = { x: prev.rect.x + prev.rect.w + fs * SYNTHETIC_ADVANCE.space, y: prev.rect.y, w, h: prev.rect.h }
      continue
    }
    let next: RawWord | null = null
    for (let k = i + 1; k < words.length; k++) if (words[k].rect) { next = words[k]; break }
    if (next?.rect) word.rect = { x: next.rect.x - fs * SYNTHETIC_ADVANCE.space - w, y: next.rect.y, w, h: next.rect.h }
  }
  return true
}

/** Deterministic proportional layout: wraps tokens inside `area` at fontSize × 1.55 line height. */
function layoutSynthetic(words: RawWord[], area: { x: number; y: number; w: number }, indent: number): number {
  const maxFs = Math.max(1, ...words.map(w => w.typography.fontSize))
  const lineH = maxFs * SYNTHETIC_LINE_HEIGHT_RATIO
  const left = area.x + indent
  const right = area.x + Math.max(area.w, indent + maxFs * 2)
  let x = left
  let y = area.y
  words.forEach((word, k) => {
    const fs = word.typography.fontSize
    const w = estimateTextWidth(word.text, fs)
    const h = fs * 1.25
    if (k > 0) {
      const between = word.runText.slice(words[k - 1].end, word.start)
      const breaks = (between.match(/\n/gu) ?? []).length
      const gap = between.length > 0 ? fs * SYNTHETIC_ADVANCE.space : 0
      if (breaks > 0) {
        y += lineH * Math.min(2, breaks)
        x = left
      } else if (x + gap + w > right + 0.01 && x > left) {
        y += lineH
        x = left
      } else {
        x += gap
      }
    }
    word.rect = { x, y: y + (lineH - h) * 0.5, w, h }
    x += w
  })
  return y + lineH
}

function syntheticIndent(type: ContentBlockType): number {
  if (type === "bulletListItem" || type === "numberedListItem" || type === "checkListItem") return 24
  if (type === "quote") return 14
  return 0
}

function relRect(ctx: ExtractCtx, el: Element | null | undefined): ContentRect | null {
  const r = readRect(el)
  if (!positive(r)) return null
  return { x: r.x - ctx.stage.x, y: r.y - ctx.stage.y, w: r.w, h: r.h }
}

function richDefaultHeight(kind: RichKind, width: number): number {
  switch (kind) {
    case "audio":
      return 54
    case "file":
      return 56
    case "table":
      return 120
    case "codeBlock":
      return 96
    default:
      return Math.min(320, Math.max(48, width * 0.5625))
  }
}

function borderRadiusOf(ctx: ExtractCtx, el: Element): string {
  const read = (n: Element | null): string => {
    if (!n) return ""
    const v = ctx.styles.prop(n, "border-radius") || ctx.styles.prop(n, "border-top-left-radius")
    return v
  }
  const isZero = (v: string): boolean => !v || /^0(px|%|em|rem)?(\s+0(px|%|em|rem)?)*$/u.test(v.trim())
  const own = read(el)
  if (!isZero(own)) return own
  const inner = findOwn(
    el,
    n => {
      const tag = tagOf(n)
      return tag === "IMG" || tag === "PRE" || tag === "TABLE" || tag === "VIDEO" || tag === "IFRAME" || hasClass(n, "bn-visual-media")
    },
    8,
  )
  const innerRadius = read(inner)
  if (!isZero(innerRadius)) return innerRadius
  return own || "0px"
}

const MEDIA_TAGS = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "AUDIO", "PRE", "TABLE", "PICTURE", "SVG"])

/**
 * The visible media box inside a rich block: the largest `<img>`, `<video>`, `<pre>`, `<table>` …
 * (or `.bn-visual-media` element) laid out inside the block. A block like BlockNote's image block
 * spans the whole column and its caption, while the picture itself is narrower; overlays that
 * should "hug the media" use this box. Falls back to the block box.
 */
function innerMediaOf(ctx: ExtractCtx, el: Element, box: ContentRect, blockRadius: string): { rect: ContentRect; radius: string } {
  const candidates = [el, ...descendantsOf(el, 600)].filter(n => {
    const tag = tagOf(n)
    if (tag === "SVG" && n !== el && hasSvgAncestor(n, el)) return false
    return MEDIA_TAGS.has(tag) || hasClass(n, "bn-visual-media")
  })
  let best: { el: Element; rect: ContentRect } | null = null
  for (const node of candidates) {
    const r = relRect(ctx, node)
    if (!r) continue
    const inside = r.x >= box.x - 1 && r.y >= box.y - 1 && r.x + r.w <= box.x + box.w + 1 && r.y + r.h <= box.y + box.h + 1
    if (!inside) continue
    if (!best || r.w * r.h > best.rect.w * best.rect.h + 0.5) best = { el: node, rect: r }
  }
  if (!best) return { rect: roundRect(box), radius: blockRadius }
  const own = ctx.styles.prop(best.el, "border-radius") || ctx.styles.prop(best.el, "border-top-left-radius")
  const zero = !own || /^0(px|%|em|rem)?(\s+0(px|%|em|rem)?)*$/u.test(own.trim())
  return { rect: roundRect(best.rect), radius: zero ? blockRadius : own }
}

const CLONE_STRIP_CLASSES = new Set(["bn-resize-handle", "bn-side-menu", "bn-formatting-toolbar", "bn-suggestion-menu"])
const CLONE_STRIP_TAGS = new Set(["BUTTON", "SCRIPT", "TEMPLATE"])
const CLONE_DISABLE_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA"])
const CLONE_STRIP_ATTRS = ["id", "contenteditable", "tabindex", "draggable", "autofocus", "autoplay", "loading"]

function removeNode(node: Element): void {
  try {
    if (typeof node.remove === "function") node.remove()
    else node.parentNode?.removeChild(node)
  } catch {
    // ignore
  }
}

function hasSvgAncestor(node: Element, stop: Element): boolean {
  for (let n = parentElementOf(node); n && n !== stop; n = parentElementOf(n)) if (tagOf(n) === "SVG") return true
  return tagOf(stop) === "SVG"
}

/** Sized, empty stand-in for an iframe so overlays never reload third-party embeds. */
function embedPlaceholder(doc: Document | null, iframe: Element): HTMLElement | null {
  if (!doc || typeof doc.createElement !== "function") return null
  try {
    const placeholder = doc.createElement("div")
    placeholder.setAttribute("class", "one-ct-embed-placeholder")
    const w = attr(iframe, "width")
    const h = attr(iframe, "height")
    if (w) placeholder.style?.setProperty?.("width", /^\d+$/u.test(w) ? `${w}px` : w)
    if (h) placeholder.style?.setProperty?.("height", /^\d+$/u.test(h) ? `${h}px` : h)
    return placeholder
  } catch {
    return null
  }
}

/**
 * Inert, sanitized deep clone for a rich element: strips ids, contenteditable, focus/drag/autoplay
 * attributes, inline event handlers, resize handles and interactive controls; iframes become
 * sized placeholders (no reload); media never autoplays; the root ignores pointer and selection.
 */
export function sanitizeRichClone(el: Element, rect?: ContentRect | null): HTMLElement | null {
  let clone: HTMLElement | null = null
  try {
    clone = typeof el.cloneNode === "function" ? (el.cloneNode(true) as HTMLElement) : null
  } catch {
    clone = null
  }
  if (!clone) return null
  const doc = el.ownerDocument
  if (tagOf(clone) === "IFRAME") {
    const placeholder = embedPlaceholder(doc, clone)
    if (!placeholder) return null
    clone = placeholder
  }
  for (const node of descendantsOf(clone)) {
    if (!node.parentNode) continue
    const stripStyle = tagOf(node) === "STYLE" && !hasSvgAncestor(node, clone)
    if (stripStyle || CLONE_STRIP_TAGS.has(tagOf(node)) || classTokens(node).some(c => CLONE_STRIP_CLASSES.has(c))) {
      removeNode(node)
      continue
    }
    if (CLONE_DISABLE_TAGS.has(tagOf(node))) {
      try {
        node.setAttribute("disabled", "")
      } catch {
        // ignore
      }
    }
    if (tagOf(node) === "IFRAME") {
      const placeholder = embedPlaceholder(doc, node)
      try {
        if (placeholder) node.parentNode.replaceChild(placeholder, node)
        else removeNode(node)
      } catch {
        removeNode(node)
      }
    }
  }
  for (const node of [clone, ...descendantsOf(clone)]) {
    for (const name of CLONE_STRIP_ATTRS) {
      try {
        node.removeAttribute?.(name)
      } catch {
        // ignore
      }
    }
    try {
      const attrs = Array.from(((node as Element).attributes ?? []) as ArrayLike<Attr>)
      for (const a of attrs) if (/^on/iu.test(a.name)) node.removeAttribute(a.name)
    } catch {
      // ignore
    }
    const tag = tagOf(node)
    if (tag === "VIDEO" || tag === "AUDIO") {
      try {
        node.setAttribute("preload", "none")
      } catch {
        // ignore
      }
    }
  }
  try {
    clone.setAttribute("aria-hidden", "true")
    clone.setAttribute("inert", "")
    const style = clone.style
    style?.setProperty?.("pointer-events", "none")
    style?.setProperty?.("user-select", "none")
    style?.setProperty?.("-webkit-user-select", "none")
    style?.setProperty?.("margin", "0")
    if (rect && rect.w > 0 && rect.h > 0) {
      style?.setProperty?.("box-sizing", "border-box")
      style?.setProperty?.("width", `${r2(rect.w)}px`)
      style?.setProperty?.("height", `${r2(rect.h)}px`)
    }
  } catch {
    // ignore
  }
  return clone
}

const imageSafety = new WeakMap<HTMLImageElement, { src: string; safe: boolean }>()
const imageProbes = new WeakMap<Document, HTMLCanvasElement>()

/** Verify a loaded image before it reaches a content raster. Unknown origins use a
 * throwaway pixel, never the raster itself. Discard the probe after a failed read. */
export function imageIsSafe(img: HTMLImageElement, doc: Document): boolean {
  if (!img.complete || !(img.naturalWidth > 0 && img.naturalHeight > 0)) return false
  const src = img.currentSrc || img.src
  if (!src) return false
  const prior = imageSafety.get(img)
  if (prior?.src === src) return prior.safe
  let safe = false
  try {
    const location = doc.defaultView?.location
    if (location?.origin && location.origin !== "null") {
      safe = src.startsWith("data:") || new URL(src, location.href).origin === location.origin
    }
    if (!safe) {
      let probe = imageProbes.get(doc)
      if (!probe) {
        probe = doc.createElement("canvas")
        probe.width = probe.height = 1
        imageProbes.set(doc, probe)
      }
      const ctx = probe.getContext("2d", { willReadFrequently: true })
      if (!ctx) return false
      ctx.drawImage(img, 0, 0, 1, 1)
      ctx.getImageData(0, 0, 1, 1)
      safe = true
    }
  } catch {
    imageProbes.delete(doc)
  }
  imageSafety.set(img, { src, safe })
  return safe
}

function richIdentity(ctx: ExtractCtx, el: Element, kind: RichKind, ordinal: number): { matchKey: string; blockId: string } {
  let blockId = ""
  for (let n: Element | null = el, depth = 0; n && depth < 32; n = parentElementOf(n), depth++) {
    const voiceId = attr(n, "data-voice-block-id")
    if (voiceId) {
      blockId = voiceId
      break
    }
    const nodeType = attr(n, "data-node-type")
    const dataId = attr(n, "data-id")
    if (dataId && (nodeType === "blockOuter" || nodeType === "blockContainer")) {
      blockId = dataId
      break
    }
    if (n === ctx.root) break
  }
  if (blockId) return { matchKey: `id:${blockId}`, blockId }
  const mediaTags = new Set(["IMG", "VIDEO", "AUDIO", "IFRAME", "SOURCE", "EMBED"])
  const media = mediaTags.has(tagOf(el)) && attr(el, "src") ? el : findOwn(el, n => mediaTags.has(tagOf(n)) && Boolean(attr(n, "src")), 10)
  const src = attr(media, "src")
  if (src) return { matchKey: `src:${src}`, blockId: "" }
  return { matchKey: `${kind}:${ordinal}`, blockId: "" }
}

function numberIndexFor(ctx: ExtractCtx, block: BlockCtx): number {
  const fromAttr = Number.parseInt(attr(block.contentEl, "data-index") ?? attr(block.anchorEl, "data-index") ?? "", 10)
  if (Number.isFinite(fromAttr)) return fromAttr
  const anchor = block.anchorEl
  if (anchor && tagOf(anchor) === "LI") {
    const parent = parentElementOf(anchor)
    if (tagOf(parent) === "OL") {
      const start = Number.parseInt(attr(parent, "start") ?? "1", 10)
      const items = childElementsOf(parent).filter(c => tagOf(c) === "LI")
      const idx = items.indexOf(anchor)
      if (idx >= 0) return (Number.isFinite(start) ? start : 1) + idx
    }
  }
  if (anchor) {
    const parent = parentElementOf(anchor)
    if (parent && parent !== anchor) {
      const siblings = childElementsOf(parent)
      const at = siblings.indexOf(anchor)
      if (at > 0) {
        let count = 0
        for (let k = at - 1; k >= 0; k--) {
          const sib = siblings[k]
          if (peekType(ctx, sib) !== "numberedListItem") break
          count++
          const sibContent = findContentTypeEl(sib) ?? sib
          const sibIndex = Number.parseInt(attr(sibContent, "data-index") ?? attr(sib, "data-index") ?? "", 10)
          if (Number.isFinite(sibIndex)) return sibIndex + count
        }
        if (count > 0 || peekType(ctx, siblings[at - 1]) !== null) return count + 1
      }
    }
  }
  // Fallback: consecutive numbered blocks in extraction order.
  const order = ctx.blockOrder
  const at = order.indexOf(block)
  let count = 0
  for (let k = at - 1; k >= 0 && order[k].type === "numberedListItem"; k--) count++
  return count + 1
}

function markerColor(ctx: ExtractCtx, el: Element | null, fallback: string): string {
  if (!el) return fallback
  return ctx.styles.pseudo(el, "::before", "color") || ctx.styles.inherited(el, "color") || fallback
}

function buildMarkers(ctx: ExtractCtx, firstWord: Map<BlockCtx, RawWord>, blockWords: Map<BlockCtx, RawWord[]>, prefix: string): MarkerUnit[] {
  const markers: MarkerUnit[] = []
  for (const block of ctx.blockOrder) {
    if (!MARKER_TYPES.has(block.type)) continue
    const first = firstWord.get(block)
    const contentEl = block.contentEl
    const inline = contentEl ? findOwn(contentEl, n => hasClass(n, "bn-inline-content"), 4) : null
    let w0: ContentRect | null = first?.rect ?? relRect(ctx, inline)
    if (!w0) {
      const box = relRect(ctx, contentEl) ?? relRect(ctx, block.anchorEl)
      if (box) w0 = { x: box.x + 24, y: box.y, w: Math.max(0, box.w - 24), h: Math.min(box.h, 24) }
    }
    if (!w0) continue
    const contentFs = parsePx(ctx.styles.inherited(contentEl, "font-size"))
    const fontSize = contentFs > 0 ? contentFs : first?.typography.fontSize ?? 16
    const inkFallback = first?.typography.color ?? ctx.rootTypo?.color ?? "currentColor"
    const id = `${prefix}-m${markers.length}`
    if (block.type === "bulletListItem") {
      markers.push({
        id,
        kind: "bullet",
        rect: roundRect({ x: Math.max(0, w0.x - 16), y: w0.y + w0.h * 0.5 - 2.5, w: 5, h: 5 }),
        blockId: block.id,
        label: "•",
        color: markerColor(ctx, contentEl, inkFallback),
        fontSize,
      })
    } else if (block.type === "numberedListItem") {
      const idx = numberIndexFor(ctx, block)
      markers.push({
        id,
        kind: "number",
        rect: roundRect({ x: Math.max(0, w0.x - 22), y: w0.y, w: 20, h: w0.h }),
        blockId: block.id,
        label: `${idx}.`,
        color: markerColor(ctx, contentEl, inkFallback),
        fontSize,
      })
    } else if (block.type === "checkListItem") {
      const input = contentEl ? findOwn(contentEl, isCheckboxInput, 4) : null
      const box = relRect(ctx, input)
      const rect = box ?? { x: Math.max(0, w0.x - 22), y: w0.y + w0.h * 0.5 - 7, w: 14, h: 14 }
      const accent = ctx.styles.prop(input, "accent-color")
      markers.push({
        id,
        kind: "checkbox",
        rect: roundRect(rect),
        blockId: block.id,
        checked: Boolean(block.checked),
        color: (accent && accent !== "auto" ? accent : "") || ctx.styles.inherited(input ?? contentEl, "color") || inkFallback,
        fontSize,
      })
    } else if (block.type === "quote") {
      const quoteEl =
        (block.anchorEl && tagOf(block.anchorEl) === "BLOCKQUOTE" ? block.anchorEl : null) ??
        (contentEl ? findOwn(contentEl, n => tagOf(n) === "BLOCKQUOTE", 4) : null) ??
        contentEl
      let q = relRect(ctx, quoteEl)
      if (!q) {
        const u = unionRects((blockWords.get(block) ?? []).map(w => w.rect))
        const base = positive(u) ? u : w0
        q = { x: Math.max(0, base.x - 14), y: base.y, w: base.w + 14, h: base.h }
      }
      const borderWidth = parsePx(ctx.styles.prop(quoteEl, "border-left-width") || ctx.styles.prop(quoteEl, "border-inline-start-width"))
      const borderColor = ctx.styles.prop(quoteEl, "border-left-color") || ctx.styles.prop(quoteEl, "border-inline-start-color")
      markers.push({
        id,
        kind: "quote-rail",
        rect: roundRect({ x: q.x, y: q.y + 2, w: 2.5, h: Math.max(16, q.h - 4) }),
        blockId: block.id,
        color: (borderWidth > 0 && borderColor ? borderColor : "") || ctx.styles.inherited(quoteEl, "color") || inkFallback,
        fontSize,
      })
    }
  }
  return markers
}

function assignLineIndices(words: RawWord[]): void {
  let line = -1
  let lineCy = Number.NaN
  let lineLh = 0
  let lastBlock: BlockCtx | null = null
  for (const word of words) {
    const r = word.rect!
    const cy = r.y + r.h * 0.5
    const lh = Math.max(word.typography.lineHeight, r.h)
    const sameLine =
      line >= 0 && word.block === lastBlock && Math.abs(cy - lineCy) <= 0.45 * Math.max(lh, lineLh)
    if (!sameLine) {
      line++
      lineCy = cy
      lineLh = lh
    }
    lastBlock = word.block
    word.lineIndex = line
  }
}

type WordGroup = { members: RawWord[] }

/** 60fps sprite budget: coalesces consecutive same-line tokens into phrases until count <= maxWords. */
function groupForBudget(words: RawWord[], maxWords: number): WordGroup[] {
  if (words.length <= maxWords) return words.map(w => ({ members: [w] }))
  const lines: RawWord[][] = []
  for (const word of words) {
    const last = lines[lines.length - 1]
    if (last && last[0].lineIndex === word.lineIndex && last[0].run === word.run) last.push(word)
    else lines.push([word])
  }
  const longest = Math.max(...lines.map(l => l.length))
  let size = Math.max(2, Math.ceil(words.length / maxWords))
  for (; size < longest; size++) {
    const count = lines.reduce((sum, l) => sum + Math.ceil(l.length / size), 0)
    if (count <= maxWords) break
  }
  const groups: WordGroup[] = []
  for (const l of lines) {
    for (let i = 0; i < l.length; i += size) groups.push({ members: l.slice(i, i + size) })
  }
  return groups
}

function syntheticBlock(ctx: ExtractCtx, id: string, type: ContentBlockType, level?: 2 | 3, checked?: boolean): BlockCtx {
  const block: BlockCtx = { anchorEl: null, contentEl: null, id, type, ordinal: ctx.ordinal++ }
  if (type === "heading") block.level = level === 3 ? 3 : 2
  if (type === "checkListItem") block.checked = Boolean(checked)
  ctx.blockOrder.push(block)
  return block
}

function finalizeExtraction(
  ctx: ExtractCtx,
  rawWords: RawWord[],
  rich: RichUnit[],
  maxWords: number,
  prefix: string,
  fallbackBounds: ContentRect | null,
  retainWords: boolean,
): ContentExtraction {
  const placed = rawWords.filter(w => w.rect)
  assignLineIndices(placed)
  const firstWord = new Map<BlockCtx, RawWord>()
  const blockWords = new Map<BlockCtx, RawWord[]>()
  for (const w of placed) {
    if (!firstWord.has(w.block)) firstWord.set(w.block, w)
    const list = blockWords.get(w.block) ?? []
    list.push(w)
    blockWords.set(w.block, list)
  }
  const markers = buildMarkers(ctx, firstWord, blockWords, prefix)
  const words = phraseUnits(placed, maxWords, prefix)
  const all: ContentRect[] = [...words.map(w => w.rect), ...markers.map(m => m.rect), ...rich.map(r => r.rect)]
  const union = unionRects(all)
  const bounds = union.w > 0 || union.h > 0 ? roundRect(union) : roundRect(fallbackBounds ?? union)
  const result = { words, markers, rich, bounds }
  if (retainWords) wordRuns.set(result, { placed, prefix })
  return result
}

// Only raster extractions retain the original token offsets for a possible DOM fallback.
const wordRuns = new WeakMap<ContentExtraction, { placed: RawWord[]; prefix: string }>()

/** Regroup measured words into same-line phrases without reading the DOM again. */
export function coalesceContentWords(ext: ContentExtraction, maxWords = DEFAULT_MAX_WORDS): WordUnit[] {
  const run = wordRuns.get(ext)
  const budget = Number.isFinite(maxWords) && maxWords >= 1 ? Math.floor(maxWords) : DEFAULT_MAX_WORDS
  return run && ext.words.length > budget ? phraseUnits(run.placed, budget, run.prefix) : ext.words
}

function phraseUnits(placed: RawWord[], maxWords: number, prefix: string): WordUnit[] {
  const groups = groupForBudget(placed, maxWords)
  return groups.map((group, i) => {
    const first = group.members[0]
    const last = group.members[group.members.length - 1]
    const text = group.members.length === 1 ? first.text : first.runText.slice(first.start, last.end).replace(/\s+/gu, " ")
    const unit: WordUnit = {
      id: `${prefix}-w${i}`,
      text,
      norm: normalizeWordKey(text),
      rect: roundRect(group.members.length === 1 ? first.rect! : unionRects(group.members.map(m => m.rect))),
      typography: first.typography,
      blockId: first.block.id,
      blockType: first.block.type,
      lineIndex: first.lineIndex,
      wordIndex: i,
      isCjk: group.members.some(m => m.isCjk),
    }
    if (first.block.type === "heading") unit.headingLevel = first.block.level === 3 ? 3 : 2
    return unit
  })
}

function synthesizeFallback(
  ctx: ExtractCtx,
  options: ExtractContentOptions,
  area: { x: number; y: number; w: number },
  maxWords: number,
  prefix: string,
): ContentExtraction | null {
  const sources: { block: BlockCtx; text: string }[] = []
  const fallbackText = typeof options.fallbackText === "string" ? options.fallbackText : ""
  if (fallbackText.trim()) {
    sources.push({ block: syntheticBlock(ctx, "fallback", "paragraph"), text: fallbackText })
  } else if (options.blocks && options.blocks.length > 0) {
    options.blocks.forEach((meta, i) => {
      if (!meta || !String(meta.text ?? "").trim() || (options.blockIds && !options.blockIds.has(meta.id))) return
      const type = toBlockType(meta.type) ?? "paragraph"
      sources.push({ block: syntheticBlock(ctx, meta.id || `block-${i}`, type, meta.level, meta.checked), text: String(meta.text) })
    })
  }
  if (sources.length === 0) return null
  const rawWords: RawWord[] = []
  let cursorY = area.y
  sources.forEach((src, runIndex) => {
    const typography = typographyFor(ctx, null, src.block)
    const words: RawWord[] = tokenizeContentText(src.text).map(tok => ({
      text: tok.text,
      start: tok.start,
      end: tok.end,
      isCjk: tok.isCjk,
      run: runIndex,
      runText: src.text,
      block: src.block,
      typography,
      measured: [],
      rect: null,
      lineIndex: 0,
    }))
    if (words.length === 0) return
    const bottom = layoutSynthetic(words, { x: area.x, y: cursorY, w: area.w }, syntheticIndent(src.block.type))
    cursorY = bottom + typography.fontSize * 0.5
    rawWords.push(...words)
  })
  return finalizeExtraction(ctx, rawWords, [], maxWords, prefix, { x: area.x, y: area.y, w: area.w, h: cursorY - area.y }, options.cloneRich === false)
}

/**
 * Extracts word, marker and rich units from `rootEl` in coordinates relative to `stageRect`
 * (a viewport rect; defaults to the root's own rect). Floating editor chrome, `[aria-hidden]`
 * descendants, `<style>`/`<script>` and `display: none` elements are skipped. A hidden or empty
 * root (or a null root during SSR) falls back to `options.fallbackText` (then `options.blocks`)
 * laid out synthetically.
 */
export function extractContentUnits(
  rootEl: Element | null | undefined,
  stageRect?: ContentRectInput | null,
  options: ExtractContentOptions = {},
): ContentExtraction {
  const maxWords =
    Number.isFinite(options.maxWords) && (options.maxWords ?? 0) >= 1 ? Math.floor(options.maxWords as number) : DEFAULT_MAX_WORDS
  const prefix = options.idPrefix || "ct"
  const view = rootEl ? viewOf(rootEl) : null
  const doc = (rootEl?.ownerDocument as Document | null | undefined) ?? null
  const rootBox = rootEl ? readRect(rootEl) : null
  const stage = stageRect ? toContentRect(stageRect) : rootBox && positive(rootBox) ? rootBox : { x: 0, y: 0, w: 0, h: 0 }
  const metaById = new Map<string, ContentBlockMeta>()
  for (const meta of options.blocks ?? []) if (meta?.id) metaById.set(meta.id, meta)
  const ctx: ExtractCtx = {
    root: rootEl ?? null,
    doc,
    styles: new StyleReader(view),
    stage,
    meta: options.blocks ?? [],
    metaById,
    blocksByAnchor: new Map(),
    blockByParent: new Map(),
    levelByEl: new Map(),
    typoCache: new Map(),
    blockOrder: [],
    rootBlock: null,
    ordinal: 0,
    rootTypo: null,
  }
  if (rootEl) ctx.rootTypo = typographyFor(ctx, rootEl, null)

  const rootRel: ContentRect | null = positive(rootBox) ? { x: rootBox.x - stage.x, y: rootBox.y - stage.y, w: rootBox.w, h: rootBox.h } : null
  const flowX = rootRel?.x ?? 0
  const flowY = rootRel?.y ?? 0
  const flowW = rootRel?.w || stage.w || 560

  const fallback = (): ContentExtraction => {
    const fresh: ExtractCtx = { ...ctx, blocksByAnchor: new Map(), blockByParent: new Map(), blockOrder: [], rootBlock: null, ordinal: 0 }
    return synthesizeFallback(fresh, options, { x: flowX, y: flowY, w: flowW }, maxWords, prefix) ?? emptyExtraction()
  }

  if (!rootEl) return fallback()
  if (isHiddenRoot(ctx, rootEl)) return fallback()

  const items = collectItems(ctx, rootEl, options)
  let range: Range | null = null
  try {
    range = doc && typeof doc.createRange === "function" ? doc.createRange() : null
  } catch {
    range = null
  }

  const rawWords: RawWord[] = []
  const rich: RichUnit[] = []
  const richOrdinals = new Map<RichKind, number>()
  let cursorY = flowY
  let started = false

  items.forEach((item, runIndex) => {
    if (item.kind === "rich") {
      const ordinal = richOrdinals.get(item.richKind) ?? 0
      richOrdinals.set(item.richKind, ordinal + 1)
      let box = relRect(ctx, item.el)
      if (!box) {
        const attrW = Number.parseFloat(attr(item.el, "width") ?? "")
        const attrH = Number.parseFloat(attr(item.el, "height") ?? "")
        const w = Number.isFinite(attrW) && attrW > 0 ? Math.min(attrW, flowW) : flowW
        const h =
          Number.isFinite(attrH) && attrH > 0
            ? Number.isFinite(attrW) && attrW > 0
              ? (attrH * w) / attrW
              : attrH
            : richDefaultHeight(item.richKind, w)
        box = { x: flowX, y: cursorY + (started ? 8 : 0), w, h }
      }
      cursorY = Math.max(cursorY, box.y + box.h + 8)
      started = true
      const el = item.el
      let clone = options.cloneRich === false ? null : sanitizeRichClone(el, box)
      if (!clone && options.cloneRich !== false) return
      const identity = richIdentity(ctx, item.el, item.richKind, ordinal)
      const borderRadius = borderRadiusOf(ctx, item.el)
      const media = innerMediaOf(ctx, item.el, box, borderRadius)
      const unit = {
        id: `${prefix}-r${rich.length}`,
        matchKey: identity.matchKey,
        kind: item.richKind,
        rect: roundRect(box),
        borderRadius,
        mediaRect: media.rect,
        mediaRadius: media.radius,
        blockId: identity.blockId,
      }
      rich.push(clone ? { ...unit, clone } : {
        ...unit,
        sourceEl: el,
        get clone() {
          return clone ??= sanitizeRichClone(el, box) ?? el.ownerDocument.createElement("div")
        },
      })
      return
    }
    const run = item
    const tokens = tokenizeContentText(run.text)
    if (tokens.length === 0) return
    let hintStart = 0
    let hintEnd = 0
    const words: RawWord[] = []
    for (const tok of tokens) {
      const si = locateSeg(run.segs, tok.start, false, hintStart)
      const ei = locateSeg(run.segs, tok.end, true, hintEnd)
      if (si < 0 || ei < 0) continue
      hintStart = si
      hintEnd = ei
      const sSeg = run.segs[si]
      const eSeg = run.segs[ei]
      const parent = parentElementOf(sSeg.node)
      const typography = typographyFor(ctx, parent, run.block)
      const measured = measureRange(range, sSeg.node, tok.start - sSeg.start, eSeg.node, tok.end - eSeg.start, stage)
      // A token the browser broke across two lines (CJK clause, hyphenated word) becomes one unit
      // per line, so no sprite ever draws text running past the line end.
      const pieces = splitWrappedToken(range, run, tok, measured, stage, si) ?? [{ start: tok.start, end: tok.end, measured }]
      for (const piece of pieces) {
        const text = run.text.slice(piece.start, piece.end)
        // A wrapped token that spans two inline spans (e.g. fast-justify line decorations) must
        // read each piece's own span typography so letter-spacing and word-spacing stay exact.
        const psi = pieces.length > 1 ? locateSeg(run.segs, piece.start, false, si) : si
        const pieceTypography =
          psi >= 0 && psi !== si ? typographyFor(ctx, parentElementOf(run.segs[psi].node), run.block) : typography
        words.push({
          text,
          start: piece.start,
          end: piece.end,
          isCjk: pieces.length > 1 ? isCjkText(text) : tok.isCjk,
          run: runIndex,
          runText: run.text,
          block: run.block,
          typography: pieceTypography,
          measured: piece.measured,
          rect: null,
          lineIndex: 0,
        })
      }
    }
    if (words.length === 0) return
    if (resolveMeasuredRun(words)) {
      const bottom = Math.max(...words.filter(w => w.rect).map(w => w.rect!.y + w.rect!.h))
      cursorY = Math.max(cursorY, bottom)
    } else {
      const anchor = run.block.anchorEl
      const blockBox = anchor && anchor !== rootEl ? relRect(ctx, anchor) : null
      const fs = words[0].typography.fontSize
      const area = blockBox
        ? { x: blockBox.x, y: blockBox.y, w: blockBox.w }
        : { x: flowX, y: cursorY + (started ? fs * 0.5 : 0), w: flowW }
      const bottom = layoutSynthetic(words, area, syntheticIndent(run.block.type))
      cursorY = Math.max(cursorY, bottom)
    }
    started = true
    rawWords.push(...words)
  })

  if (rawWords.length === 0 && rich.length === 0) {
    const hasFallback = Boolean(options.fallbackText?.trim()) || Boolean(options.blocks?.length)
    if (hasFallback && !ctx.culled) return fallback()
  }
  return finalizeExtraction(ctx, rawWords, rich, maxWords, prefix, rootRel, options.cloneRich === false)
}

// ---------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------

function bigrams(text: string): string[] {
  const chars = Array.from(text)
  if (chars.length < 2) return chars.length ? [chars[0]] : []
  const out: string[] = []
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1])
  return out
}

/** Dice coefficient over character bigrams (single characters compare as unigrams). */
export function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  const A = bigrams(a)
  const B = bigrams(b)
  if (A.length === 0 || B.length === 0) return 0
  const counts = new Map<string, number>()
  for (const g of A) counts.set(g, (counts.get(g) ?? 0) + 1)
  let overlap = 0
  for (const g of B) {
    const c = counts.get(g) ?? 0
    if (c > 0) {
      overlap++
      counts.set(g, c - 1)
    }
  }
  return (2 * overlap) / (A.length + B.length)
}

// Construct these only in unmatched gaps: exact anchors need no Unicode work. Each
// histogram is immutable, so comparing a word against a whole window allocates it once.
function fuzzyKey(text: string) {
  const length = Array.from(text).length
  const counts = new Map<string, number>()
  for (const g of bigrams(text)) counts.set(g, (counts.get(g) ?? 0) + 1)
  return { text, length, cjk: CJK_TEST.test(text), size: Math.max(1, length - 1), counts }
}

type FuzzyKey = ReturnType<typeof fuzzyKey>

function fuzzyEqual(a: FuzzyKey, b: FuzzyKey, threshold: number): boolean {
  if (!a.text || !b.text) return false
  if (a.text === b.text) return true
  const short = a.text.length <= b.text.length ? a : b
  const long = short === a ? b : a
  if (long.text.includes(short.text)) {
    const ratio = short.length / long.length
    if (short.cjk ? ratio >= 0.34 : short.length >= 2 && (ratio >= 0.34 || short.length >= 4)) return true
  }
  const total = short.size + long.size
  if ((2 * Math.min(short.size, long.size)) / total < threshold) return false
  let overlap = 0
  for (const [g, count] of short.counts) overlap += Math.min(count, long.counts.get(g) ?? 0)
  return (2 * overlap) / total >= threshold
}

/**
 * Order-preserving monotonic sequence matcher over normalized keys.
 * Pass 1: bounded-lookahead exact matching (minimize a + b, ties → smaller b).
 * Pass 2: inside each gap between Pass-1 anchors, in-order fuzzy pairing (containment or Dice ≥ threshold).
 * Returns strictly increasing `[sourceIndex, destIndex]` pairs.
 */
export function matchWordSequence(
  sourceKeys: readonly string[],
  destKeys: readonly string[],
  options: { lookahead?: number; fuzzyThreshold?: number } = {},
): [number, number][] {
  const W = Math.max(1, Math.floor(finite(options.lookahead, WORD_MATCH_LOOKAHEAD)))
  const threshold = clamp(finite(options.fuzzyThreshold, FUZZY_MATCH_THRESHOLD), 0, 1)
  const S = sourceKeys.length
  const D = destKeys.length
  const anchors: [number, number][] = []
  let si = 0
  let di = 0
  // Index the next position of each key once. As the window advances, retire
  // occurrences from its left edge instead of rebuilding the map at every gap.
  let firstDest: Map<string, number> | undefined
  let nextDest: Int32Array | undefined
  let retired = 0
  while (si < S && di < D) {
    const a0 = sourceKeys[si]
    if (a0 && a0 === destKeys[di]) {
      anchors.push([si, di])
      si++
      di++
      continue
    }
    if (!firstDest || !nextDest) {
      firstDest = new Map()
      nextDest = new Int32Array(D)
      for (let j = D - 1; j >= di; j--) {
        nextDest[j] = firstDest.get(destKeys[j]) ?? -1
        firstDest.set(destKeys[j], j)
      }
      retired = di
    }
    for (; retired < di; retired++) firstDest.set(destKeys[retired], nextDest[retired])
    let best = Infinity
    let bestB = Infinity
    for (let a = 0; a <= W && si + a < S && a <= best; a++) {
      const key = sourceKeys[si + a]
      if (!key) continue
      const j = firstDest.get(key)
      if (j === undefined || j < di || j > di + W) continue
      const b = j - di
      if (a + b < best || (a + b === best && b < bestB)) {
        best = a + b
        bestB = b
      }
    }
    if (best < Infinity) {
      si += best - bestB
      di += bestB
      continue
    }
    // Long insertions/deletions beyond the window: re-anchor on the current token if it recurs soon.
    const farDest = a0 ? firstDest.get(a0) ?? -1 : -1
    if (farDest > di + W && farDest < di + 4 * W) {
      di = farDest
      continue
    }
    let far = -1
    const d0 = destKeys[di]
    if (d0) for (let i = si + W + 1; i < Math.min(S, si + 4 * W); i++) if (sourceKeys[i] === d0) { far = i; break }
    if (far >= 0) {
      si = far
      continue
    }
    si++
    di++
  }

  const pairs: [number, number][] = []
  if (anchors.length === Math.min(S, D)) return anchors
  const keys = new Map<string, FuzzyKey>()
  const keyFor = (text: string) => {
    let key = keys.get(text)
    if (!key) keys.set(text, key = fuzzyKey(text))
    return key
  }
  const bounded: [number, number][] = [[-1, -1], ...anchors, [S, D]]
  for (let g = 0; g < bounded.length - 1; g++) {
    const [sPrev, dPrev] = bounded[g]
    const [sNext, dNext] = bounded[g + 1]
    let jStart = dPrev + 1
    for (let i = sPrev + 1; i < sNext && jStart < dNext; i++) {
      const a = keyFor(sourceKeys[i])
      for (let j = jStart; j < dNext && j <= jStart + W; j++) {
        if (fuzzyEqual(a, keyFor(destKeys[j]), threshold)) {
          pairs.push([i, j])
          jStart = j + 1
          break
        }
      }
    }
    if (g + 1 < bounded.length - 1) pairs.push(bounded[g + 1])
  }
  return pairs
}

/** Raw wave metric: 0.72 × radial distance from the origin + 0.28 × reading depth (y). */
export function computeWaveMetric(cx: number, cy: number, ox: number, oy: number): number {
  return WAVE_RADIAL_WEIGHT * Math.hypot(cx - ox, cy - oy) + WAVE_READING_WEIGHT * Math.max(0, cy)
}

/** Linear normalization to [0, 1] across [min, max]; all zeros when the range collapses. */
export function normalizeWaveMetrics(values: readonly number[]): number[] {
  if (values.length === 0) return []
  let lo = Infinity
  let hi = -Infinity
  for (const v of values) {
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
  }
  if (!(hi > lo)) return values.map(() => 0)
  return values.map(v => clamp((v - lo) / (hi - lo), 0, 1))
}

/** Resolves the wave origin into stage-relative coordinates (default: top-center of the stage). */
export function resolveWaveOrigin(
  origin: ContentTransformOrigin | null | undefined,
  stageRect: ContentRectInput | null | undefined,
  fallbackWidth = 0,
): { x: number; y: number } {
  const stage = stageRect ? toContentRect(stageRect) : null
  if (origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)) {
    if (origin.coordinateSpace === "stage" || !stage) return { x: origin.x, y: origin.y }
    return { x: origin.x - stage.x, y: origin.y - stage.y }
  }
  const w = stage && stage.w > 0 ? stage.w : fallbackWidth
  return { x: w * 0.5, y: 0 }
}

function flipBetween(from: ContentRect, to: ContentRect): { dx: number; dy: number; scaleX: number; scaleY: number } {
  return {
    dx: r2(from.x - to.x),
    dy: r2(from.y - to.y),
    scaleX: to.w > 0 && from.w > 0 ? clamp(from.w / to.w, 0.2, 5) : 1,
    scaleY: to.h > 0 && from.h > 0 ? clamp(from.h / to.h, 0.2, 5) : 1,
  }
}

function copyRect(r: ContentRect): ContentRect {
  return { x: r.x, y: r.y, w: r.w, h: r.h }
}

/** Row index of every rect: rects sorted by top edge share a row while their center sits in the row's band. */
function bandRows(rects: readonly ContentRect[]): number[] {
  const order = rects.map((_r, i) => i).sort((i, j) => rects[i].y - rects[j].y || rects[i].x - rects[j].x)
  const out = new Array<number>(rects.length).fill(0)
  let row = -1
  let top = 0
  let bottom = -Infinity
  for (const i of order) {
    const r = rects[i]
    const cy = r.y + r.h * 0.5
    if (row < 0 || cy < top || cy > bottom) {
      row++
      top = r.y
      bottom = r.y + r.h
    } else {
      bottom = Math.max(bottom, r.y + r.h)
    }
    out[i] = row
  }
  return out
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const v = [...values].sort((a, b) => a - b)
  const mid = v.length >> 1
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

/**
 * Re-wrapped words hand off instead of flying through their old line. When one source line lands
 * on several destination lines, the part that moves least sideways is carried (it glides as one
 * piece); every other part changes line *and* sideways position relative to it, so its flight would
 * sweep across the carried words. Those words hand off (`flightAt`): they fade out near their
 * source and emerge on their new line. This covers every long cross-line wrap (`isWrapHandoff`).
 * A whole line that moves together (a heading that grows, a paragraph pushed down) keeps flying:
 * its words share one morph and never cross.
 */
function markLineWrapHandoffs(matched: MatchedWord[]): void {
  if (matched.length < 2) return
  const src = bandRows(matched.map(m => m.fromRect))
  const dst = bandRows(matched.map(m => m.toRect))
  // `by` picks the line a part belongs to, `part` splits that line into parts.
  const pass = (by: number[], part: number[]): void => {
    const lines = new Map<number, Map<number, number[]>>()
    matched.forEach((m, i) => {
      if (m.handoff) return
      const groups = lines.get(by[i]) ?? new Map<number, number[]>()
      const list = groups.get(part[i]) ?? []
      list.push(i)
      groups.set(part[i], list)
      lines.set(by[i], groups)
    })
    for (const groups of lines.values()) {
      if (groups.size < 2) continue
      const parts = [...groups.values()].map(idx => ({
        idx,
        absDx: median(idx.map(i => Math.abs(matched[i].dx))),
        dx: median(idx.map(i => matched[i].dx)),
        dy: median(idx.map(i => matched[i].dy)),
      }))
      parts.sort((a, b) => a.absDx - b.absDx || b.idx.length - a.idx.length)
      const carried = parts[0]
      for (const p of parts.slice(1)) {
        for (const i of p.idx) {
          const m = matched[i]
          const changesLine = Math.abs(m.dy - carried.dy) >= WRAP_HANDOFF_MIN_DY
          const changesPlace = Math.abs(m.dx - carried.dx) > WRAP_LATERAL_MIN_PX
          if (changesLine && (changesPlace || isWrapHandoff(m.dx, m.dy))) m.handoff = true
        }
      }
    }
  }
  // A source line split across destination lines, then a destination line gathered from several
  // source lines: in both, only the part that moves least sideways keeps flying.
  pass(src, dst)
  pass(dst, src)
}

type LineMember = { x: number; r: number; dx: number; dy: number; moveS: number }
type LineMotion = { top: number; bottom: number; members: LineMember[] }

/**
 * Every line in one space ("dest": where units land, "source": where they start), with the flying
 * words on it, left to right.
 */
function lineMotions(matched: readonly MatchedWord[], space: "dest" | "source"): LineMotion[] {
  const flying = matched.filter(m => !m.handoff)
  if (flying.length === 0) return []
  const lineOf = bandRows(flying.map(m => (space === "dest" ? m.toRect : m.fromRect)))
  const lines = new Map<number, number[]>()
  flying.forEach((_m, i) => {
    const list = lines.get(lineOf[i]) ?? []
    list.push(i)
    lines.set(lineOf[i], list)
  })
  const out: LineMotion[] = []
  for (const idx of lines.values()) {
    const rects = idx.map(i => (space === "dest" ? flying[i].toRect : flying[i].fromRect))
    out.push({
      top: Math.min(...rects.map(r => r.y)),
      bottom: Math.max(...rects.map(r => r.y + r.h)),
      members: idx
        .map((i, k) => ({ x: rects[k].x, r: rects[k].x + rects[k].w, dx: flying[i].dx, dy: flying[i].dy, moveS: flying[i].moveS }))
        .sort((a, b) => a.x - b.x),
    })
  }
  return out.sort((a, b) => a.top - b.top)
}

/**
 * The ride of a unit sitting at `rect` in `space`: the exact FLIP vector and `moveS` of its nearest
 * flying neighbour on the same line (so the two move in lockstep and never meet), else the
 * vertical motion of the nearest neighbour on the nearest line. Clamped so the unit's other pose
 * (its virtual source for "dest", virtual destination for "source") stays inside `extent`.
 */
function rideFor(
  lines: readonly LineMotion[],
  rect: ContentRect,
  space: "dest" | "source",
  extent: ContentRect,
): { ride: LineRide; moveS: number | null; slack: number } {
  if (lines.length === 0) return { ride: { dx: 0, dy: 0 }, moveS: null, slack: 0 }
  const cy = rect.y + rect.h * 0.5
  // bandRows starts a new line only beyond the previous bottom, so bottoms
  // increase monotonically. Prefer the earlier line in overlaps and ties.
  let lo = 0
  let hi = lines.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (lines[mid].bottom < cy) lo = mid + 1
    else hi = mid
  }
  const sameLine = lo < lines.length && lines[lo].top <= cy
  if (!sameLine && lo > 0 && (lo === lines.length || cy - lines[lo - 1].bottom <= lines[lo].top - cy)) lo--
  const line = lines[lo]
  let near = line.members[0]
  let best = Infinity
  for (const m of line.members) {
    const gap = m.r <= rect.x ? rect.x - m.r : m.x >= rect.x + rect.w ? m.x - (rect.x + rect.w) : 0
    if (gap < best) {
      best = gap
      near = m
    }
  }
  let dx = sameLine ? near.dx : 0
  let dy = near.dy
  const wantDx = dx
  const wantDy = dy
  // The other pose is rect + ride ("dest") or rect - ride ("source"); keep it in the column.
  const sign = space === "dest" ? 1 : -1
  if (extent.w > 0) {
    const x = clamp(rect.x + sign * dx, extent.x, Math.max(extent.x, extent.x + extent.w - rect.w))
    dx = sign * (x - rect.x)
  }
  if (extent.h > 0) {
    const y = clamp(rect.y + sign * dy, extent.y, Math.max(extent.y, extent.y + extent.h - rect.h))
    dy = sign * (y - rect.y)
  }
  // Slack: how far the clamp keeps the unit from moving with its neighbour.
  return { ride: { dx: r2(dx) || 0, dy: r2(dy) || 0 }, moveS: near.moveS, slack: Math.hypot(wantDx - dx, wantDy - dy) }
}

/** A flying unit as the clearance check sees it: its destination box, FLIP vector and timing. */
type Flyer = {
  toRect: ContentRect
  dx: number
  dy: number
  scaleX: number
  scaleY: number
  sweep: ContentRect
  /** Furthest bottom of this and every earlier sweep, in order of top edge. */
  maxBottom: number
}

/** Morph step of the clearance scan (`rideClearSlack`). */
const RIDE_CLEAR_STEP = 0.02

function boxesMeet(a: ContentRect, b: ContentRect, min = 0.5): boolean {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > min && h > min
}

/**
 * Reveal (entered) or fade (exited) slack a riding unit needs so it is invisible wherever its
 * riding box meets a flying unit of the same `moveS`. Units that share `moveS` share one morph at
 * every frame on every engine curve, so this check holds for all of them. A unit on a line with no
 * flyers rides the nearest line, and a line below or above can still sweep through its slot (a
 * zero-gap CJK line, a diagonal re-flow); without this it would stand visible in that path.
 * Returns the slack in `rideReveal` / `rideFade` units (0 when the unit never meets a flyer).
 */
function rideClearSlack(rect: ContentRect, ride: LineRide, flyers: readonly Flyer[] | undefined, mode: "enter" | "exit"): number {
  if (!flyers || rect.w <= 0.5 || rect.h <= 0.5) return 0
  const enter = mode === "enter"
  const sign = enter ? 1 : -1
  const far = { ...rect, x: rect.x + sign * ride.dx, y: rect.y + sign * ride.dy }
  const sweep = unionRects([rect, far])
  const steps = Math.round(1 / RIDE_CLEAR_STEP)
  let hit = enter ? -1 : steps + 1
  let lo = 0
  let hi = 0
  const constrain = (start: number, end: number) => {
    // Parallel half-pixel edges can round to either side at individual samples.
    // Leave this degenerate constraint to the exact grid check below.
    if (Math.abs(start - 0.5) < 1e-9 && Math.abs(end - 0.5) < 1e-9) return true
    if (start < 0.5 - 1e-9 && end < 0.5 - 1e-9) return false
    const slope = end - start
    if (start < 0.5 - 1e-9) lo = Math.max(lo, Math.floor((0.5 - start) / slope / RIDE_CLEAR_STEP))
    if (end < 0.5 - 1e-9) hi = Math.min(hi, Math.ceil((0.5 - start) / slope / RIDE_CLEAR_STEP))
    return lo <= hi
  }
  // Even a full-document translation can put every flyer into a single timing
  // group. Skip the non-intersecting prefix in logarithmic time.
  let first = 0
  let end = flyers.length
  while (first < end) {
    const mid = (first + end) >>> 1
    if (flyers[mid].maxBottom <= sweep.y) first = mid + 1
    else end = mid
  }
  for (let index = first; index < flyers.length; index++) {
    const f = flyers[index]
    if (f.sweep.y >= sweep.y + sweep.h) break
    if (!boxesMeet(sweep, f.sweep, 0)) continue
    // Each edge gap is affine in morph. Intersect the open intervals where the
    // gap exceeds 0.5px, including the flyer's own size for very thin media.
    lo = enter ? 0 : 1
    hi = enter ? steps - 1 : steps
    const t = f.toRect
    const x = t.x + f.dx - (enter ? far.x : rect.x)
    const y = t.y + f.dy - (enter ? far.y : rect.y)
    const endX = t.x - (enter ? rect.x : far.x)
    const endY = t.y - (enter ? rect.y : far.y)
    if (!constrain(rect.w - x, rect.w - endX) || !constrain(rect.h - y, rect.h - endY) ||
        !constrain(x + t.w * f.scaleX, endX + t.w) || !constrain(y + t.h * f.scaleY, endY + t.h) ||
        !constrain(t.w * f.scaleX, t.w) || !constrain(t.h * f.scaleY, t.h)) continue
    // Check the rounded boundary on the original 0.02 grid with the original FLIP
    // arithmetic (strict equality at a half-pixel edge is not a collision).
    for (let i = enter ? hi : lo; i >= lo && i <= hi && (enter ? i > hit : i < hit); i -= sign) {
      const m = i * RIDE_CLEAR_STEP
      const off = enter ? 1 - m : m
      const box = { ...rect, x: rect.x + sign * ride.dx * off, y: rect.y + sign * ride.dy * off }
      const p = flipAt(f, m)
      if (boxesMeet(box, { x: t.x + p.tx, y: t.y + p.ty, w: t.w * p.sx, h: t.h * p.sy })) {
        hit = i
        break
      }
    }
  }
  if (hit < 0 || hit > steps) return 0
  if (enter) return 4.9 / (1 - Math.min(0.98, hit * RIDE_CLEAR_STEP + RIDE_CLEAR_STEP))
  return 4.9 / Math.max(RIDE_CLEAR_STEP, (hit - 1) * RIDE_CLEAR_STEP)
}

/**
 * Units that do not fly ride with the line they sit on, timed by that line: handoffs fade out
 * with their old line and emerge with their new one; entered units ride in with their line;
 * exited units ride away with theirs. Runs after `moveS` is assigned.
 */
function rideWithLines(
  plan: Pick<ContentMatchResult, "matchedWords" | "matchedRich" | "enteredWords" | "exitedWords" | "enteredRich" | "exitedRich" | "enteredMarkers" | "exitedMarkers">,
  extent: ContentRect,
): void {
  const riding = plan.enteredWords.length + plan.enteredRich.length + plan.enteredMarkers.length +
    plan.exitedWords.length + plan.exitedRich.length + plan.exitedMarkers.length
  if (!riding && !plan.matchedWords.some(m => m.handoff)) {
    for (const m of plan.matchedWords) m.outS = m.inS = m.moveS
    return
  }
  const dest = lineMotions(plan.matchedWords, "dest")
  const source = lineMotions(plan.matchedWords, "source")
  for (const m of plan.matchedWords) {
    m.outRide = { dx: 0, dy: 0 }
    m.inRide = { dx: 0, dy: 0 }
    m.outS = m.moveS
    m.inS = m.moveS
    m.outEnd = HANDOFF_OUT_END
    m.inStart = HANDOFF_IN_START
    if (!m.handoff) continue
    const out = rideFor(source, m.fromRect, "source", extent)
    m.outRide = out.ride
    if (out.moveS !== null) m.outS = out.moveS
    const inn = rideFor(dest, m.toRect, "dest", extent)
    m.inRide = inn.ride
    if (inn.moveS !== null) m.inS = Math.max(m.moveS, inn.moveS)
    // Opacity crosses 0.35 at 41% of each phase: keep the unridden slack under 2px by then.
    if (out.slack > 0) m.outEnd = Math.round(Math.min(HANDOFF_OUT_END, 4.9 / out.slack) * 10000) / 10000
    if (inn.slack > 0) m.inStart = Math.round(Math.max(HANDOFF_IN_START, 1 - 4.9 / inn.slack) * 10000) / 10000
  }
  if (!riding) return
  const flyers = new Map<number, Flyer[]>()
  for (const f of [...plan.matchedWords.filter(m => !m.handoff), ...plan.matchedRich]) {
    const group = flyers.get(f.moveS) ?? []
    group.push({
      toRect: f.toRect, dx: f.dx, dy: f.dy, scaleX: f.scaleX, scaleY: f.scaleY,
      sweep: unionRects([f.toRect, f.fromRect]), maxBottom: -Infinity,
    })
    flyers.set(f.moveS, group)
  }
  for (const group of flyers.values()) {
    group.sort((a, b) => a.sweep.y - b.sweep.y)
    let bottom = -Infinity
    for (const f of group) {
      bottom = Math.max(bottom, f.sweep.y + f.sweep.h)
      f.maxBottom = bottom
    }
  }
  const withSlack = (r: { ride: LineRide; slack: number }, clear: number): LineRide => {
    const slack = Math.max(r.slack, clear)
    return slack > 0.5 ? { ...r.ride, slack: Math.round(slack * 100) / 100 } : r.ride
  }
  const enter = (e: { ride: LineRide; moveS: number }, rect: ContentRect): void => {
    const r = rideFor(dest, rect, "dest", extent)
    e.ride = withSlack(r, rideClearSlack(rect, r.ride, flyers.get(e.moveS), "enter"))
  }
  for (const e of plan.enteredWords) enter(e, e.toRect)
  for (const e of plan.enteredRich) enter(e, e.toRect)
  for (const e of plan.enteredMarkers) enter(e, e.marker.rect)
  const exit = (x: { ride: LineRide; moveS: number }, rect: ContentRect): void => {
    const r = rideFor(source, rect, "source", extent)
    if (r.moveS !== null) x.moveS = r.moveS
    x.ride = withSlack(r, rideClearSlack(rect, r.ride, flyers.get(x.moveS), "exit"))
  }
  for (const x of plan.exitedWords) exit(x, x.fromRect)
  for (const x of plan.exitedRich) exit(x, x.fromRect)
  for (const x of plan.exitedMarkers) exit(x, x.marker.rect)
}

type MotionUnit = {
  rect: ContentRect
  waveS: number
  /** FLIP dy of a flying unit; null when it does not fly (entered, exited or handed off). */
  dy: number | null
  assign: (moveS: number, row: number) => void
}

/**
 * Groups units into visual rows and gives every row one line-coherent motion coordinate `moveS`.
 *
 * Rows: units sorted by top edge; a unit whose vertical center falls inside the current row's band
 * joins it, otherwise it opens a new row (a tall rich block forms its own row).
 *
 * moveS, for a top-down sweep ("bottom-up" mirrors every rule):
 *   1. A row starts from its earliest radial arrival (min `waveS`) and never launches before the
 *      row above it (cumulative max), so an upper line travelling up always leads the line below.
 *   2. Consecutive rows that travel down, with the sweep, share the first row's value and move as
 *      one block, so an upper line never lands on a lower line still at its source. Rows with
 *      nothing in flight inside such a run join it.
 * Each engine maps moveS to morph with one timing curve that never runs ahead for a larger moveS,
 * so vertically ordered units never cross mid-flight, and words on one line never overtake.
 */
function assignMotionRows(
  units: readonly MotionUnit[],
  space: "dest" | "source",
  order: "top-down" | "bottom-up",
  base: number,
): MotionRow[] {
  if (units.length === 0) return []
  const sorted = [...units].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
  type Group = { members: MotionUnit[]; top: number; bottom: number; travel: MotionRow["travel"]; moveS: number }
  const groups: Group[] = []
  for (const u of sorted) {
    const cy = u.rect.y + u.rect.h * 0.5
    const g = groups[groups.length - 1]
    if (g && cy >= g.top && cy <= g.bottom) {
      g.members.push(u)
      g.bottom = Math.max(g.bottom, u.rect.y + u.rect.h)
    } else {
      groups.push({ members: [u], top: u.rect.y, bottom: u.rect.y + u.rect.h, travel: "none", moveS: 0 })
    }
  }
  for (const g of groups) {
    let flying = false
    let down = false
    let up = false
    for (const m of g.members) {
      if (m.dy === null) continue
      flying = true
      // FLIP dy = source.y - dest.y: negative when the unit lands lower.
      if (m.dy < -MOTION_TRAVEL_EPSILON_PX) down = true
      else if (m.dy > MOTION_TRAVEL_EPSILON_PX) up = true
    }
    g.travel = !flying ? "none" : down ? "down" : up ? "up" : "still"
  }
  const topDown = order === "top-down"
  const withSweep: MotionRow["travel"] = topDown ? "down" : "up"
  const sequence = topDown ? groups : [...groups].reverse()
  let prev = 0
  let run: number | null = null
  for (const g of sequence) {
    let anchor = 1
    for (const m of g.members) anchor = Math.min(anchor, topDown ? m.waveS : 1 - m.waveS)
    if (g.travel === withSweep || (g.travel === "none" && run !== null)) {
      if (run === null) run = Math.max(anchor, prev)
      g.moveS = run
    } else {
      run = null
      g.moveS = Math.max(anchor, prev)
    }
    prev = g.moveS
  }
  return groups.map((g, i) => {
    const moveS = Math.round(clamp(g.moveS, 0, 1) * 10000) / 10000
    for (const m of g.members) m.assign(moveS, base + i)
    return { index: base + i, space, rect: roundRect(unionRects(g.members.map(m => m.rect))), moveS, travel: g.travel }
  })
}

/** Queues preserve source order, including duplicate ids. A later pass ignores all
 * indices consumed by a higher-priority match. */
function orderedIndex<T>(items: readonly T[], key: (item: T) => string, used: Set<number>) {
  const index = new Map<string, number[]>()
  for (let i = items.length - 1; i >= 0; i--) {
    const k = key(items[i])
    const entries = index.get(k) ?? []
    entries.push(i)
    index.set(k, entries)
  }
  return (k: string) => {
    const entries = index.get(k)
    while (entries?.length) {
      const i = entries.pop()!
      if (!used.has(i)) return i
    }
    return -1
  }
}

/**
 * Matches source and destination units: words via the monotonic two-pass matcher, rich units by
 * matchKey → blockId → same kind in order, markers by block (or by the block their first word
 * moved from). Every unit gets an origin-anchored arrival coordinate `waveS ∈ [0, 1]`.
 */
export function matchContentUnits(
  source: ContentExtraction | null | undefined,
  dest: ContentExtraction | null | undefined,
  options: MatchContentOptions = {},
): ContentMatchResult {
  const sw = source?.words ?? []
  const dw = dest?.words ?? []
  const pairs = matchWordSequence(
    sw.map(w => w.norm),
    dw.map(w => w.norm),
    { lookahead: options.lookahead, fuzzyThreshold: options.fuzzyThreshold },
  )

  const matchedS = new Set<number>()
  const matchedD = new Map<number, number>()
  const matchedWords: MatchedWord[] = []
  for (const [i, j] of pairs) {
    const s = sw[i]
    const d = dw[j]
    matchedS.add(i)
    matchedD.set(j, i)
    const flip = flipBetween(s.rect, d.rect)
    matchedWords.push({
      kind: "match",
      source: s,
      dest: d,
      ...flip,
      fromFontSize: s.typography.fontSize,
      toFontSize: d.typography.fontSize,
      waveS: 0,
      moveS: 0,
      row: -1,
      handoff: false,
      outRide: { dx: 0, dy: 0 },
      outS: 0,
      inRide: { dx: 0, dy: 0 },
      inS: 0,
      outEnd: HANDOFF_OUT_END,
      inStart: HANDOFF_IN_START,
      blockTypeChanged: s.blockType !== d.blockType || (s.headingLevel ?? 0) !== (d.headingLevel ?? 0),
      fromRect: copyRect(s.rect),
      toRect: copyRect(d.rect),
    })
  }
  markLineWrapHandoffs(matchedWords)
  const enteredWords: EnteredWord[] = dw
    .filter((_w, j) => !matchedD.has(j))
    .map(d => ({ kind: "enter", dest: d, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 }, toRect: copyRect(d.rect) }))
  const exitedWords: ExitedWord[] = sw
    .filter((_w, i) => !matchedS.has(i))
    .map(s => ({ kind: "exit", source: s, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 }, fromRect: copyRect(s.rect) }))

  // ---- Rich units ----
  const sr = source?.rich ?? []
  const dr = dest?.rich ?? []
  const usedS = new Set<number>()
  const richPairs = new Map<number, number>()
  for (const key of ["matchKey", "blockId", "kind"] as const) {
    if (!sr.length || richPairs.size === dr.length) break
    const take = orderedIndex(sr, s => s[key], usedS)
    dr.forEach((d, j) => {
      if (richPairs.has(j) || (key === "blockId" && !d.blockId)) return
      const i = take(d[key])
      if (i >= 0) {
        usedS.add(i)
        richPairs.set(j, i)
      }
    })
  }
  const matchedRich: MatchedRich[] = []
  const enteredRich: EnteredRich[] = []
  dr.forEach((d, j) => {
    const i = richPairs.get(j)
    if (i === undefined) {
      enteredRich.push({ kind: "enter", dest: d, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 }, toRect: copyRect(d.rect) })
      return
    }
    const s = sr[i]
    matchedRich.push({
      kind: "match",
      source: s,
      dest: d,
      ...flipBetween(s.rect, d.rect),
      waveS: 0,
      moveS: 0,
      row: -1,
      fromRect: copyRect(s.rect),
      toRect: copyRect(d.rect),
    })
  })
  const exitedRich: ExitedRich[] = sr
    .filter((_s, i) => !usedS.has(i))
    .map(s => ({ kind: "exit", source: s, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 }, fromRect: copyRect(s.rect) }))

  // ---- Markers ----
  const sm = source?.markers ?? []
  const dm = dest?.markers ?? []
  const usedM = new Set<number>()
  const takeMarker = orderedIndex(sm, s => `${s.kind}:${s.blockId}`, usedM)
  const firstDestWordByBlock = new Map<string, number>()
  if (dm.length) dw.forEach((w, j) => {
    if (!firstDestWordByBlock.has(w.blockId)) firstDestWordByBlock.set(w.blockId, j)
  })
  const matchedMarkers: MatchedMarker[] = []
  const enteredMarkers: EnteredMarker[] = []
  for (const marker of dm) {
    let i = takeMarker(`${marker.kind}:${marker.blockId}`)
    if (i < 0) {
      const j = firstDestWordByBlock.get(marker.blockId)
      const si = j === undefined ? undefined : matchedD.get(j)
      if (si !== undefined) {
        const srcBlock = sw[si].blockId
        i = takeMarker(`${marker.kind}:${srcBlock}`)
      }
    }
    if (i >= 0) {
      usedM.add(i)
      const s = sm[i]
      matchedMarkers.push({
        kind: "match",
        source: s,
        dest: marker,
        dx: r2(s.rect.x - marker.rect.x),
        dy: r2(s.rect.y - marker.rect.y),
        waveS: 0,
        moveS: 0,
        row: -1,
      })
    } else {
      enteredMarkers.push({ kind: "enter", marker, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 } })
    }
  }
  const exitedMarkers: ExitedMarker[] = sm
    .filter((_m, i) => !usedM.has(i))
    .map(marker => ({ kind: "exit", marker, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 } }))

  // ---- Origin-anchored wave coordinate ----
  const extent = unionRects([source?.bounds, dest?.bounds])
  const origin = resolveWaveOrigin(options.origin, options.stageRect, Math.max(extent.x + extent.w, 0))
  const targets: { rect: ContentRect; set: (s: number) => void }[] = []
  for (const m of matchedWords) targets.push({ rect: m.toRect, set: s => (m.waveS = s) })
  for (const e of enteredWords) targets.push({ rect: e.toRect, set: s => (e.waveS = s) })
  for (const x of exitedWords) targets.push({ rect: x.fromRect, set: s => (x.waveS = s) })
  for (const m of matchedRich) targets.push({ rect: m.toRect, set: s => (m.waveS = s) })
  for (const e of enteredRich) targets.push({ rect: e.toRect, set: s => (e.waveS = s) })
  for (const x of exitedRich) targets.push({ rect: x.fromRect, set: s => (x.waveS = s) })
  for (const m of matchedMarkers) targets.push({ rect: m.dest.rect, set: s => (m.waveS = s) })
  for (const e of enteredMarkers) targets.push({ rect: e.marker.rect, set: s => (e.waveS = s) })
  for (const x of exitedMarkers) targets.push({ rect: x.marker.rect, set: s => (x.waveS = s) })
  const metrics = targets.map(t => {
    const c = rectCenter(t.rect)
    return computeWaveMetric(c.x, c.y, origin.x, origin.y)
  })
  const normalized = normalizeWaveMetrics(metrics)
  targets.forEach((t, k) => t.set(Math.round(normalized[k] * 10000) / 10000))

  // ---- Line-coherent motion coordinate ----
  type Mover = { waveS: number; moveS: number; row: number }
  const unit = (m: Mover, rect: ContentRect, dy: number | null): MotionUnit => ({
    rect,
    waveS: m.waveS,
    dy,
    assign: (moveS, row) => {
      m.moveS = moveS
      m.row = row
    },
  })
  const destUnits: MotionUnit[] = [
    ...matchedWords.map(m => unit(m, m.toRect, m.handoff ? null : m.dy)),
    ...enteredWords.map(e => unit(e, e.toRect, null)),
    ...matchedRich.map(m => unit(m, m.toRect, m.dy)),
    ...enteredRich.map(e => unit(e, e.toRect, null)),
    ...matchedMarkers.map(m => unit(m, m.dest.rect, m.dy)),
    ...enteredMarkers.map(e => unit(e, e.marker.rect, null)),
  ]
  const sourceUnits: MotionUnit[] = [
    ...exitedWords.map(x => unit(x, x.fromRect, null)),
    ...exitedRich.map(x => unit(x, x.fromRect, null)),
    ...exitedMarkers.map(x => unit(x, x.marker.rect, null)),
  ]
  const order = options.motionOrder === "bottom-up" ? "bottom-up" : "top-down"
  const rows = assignMotionRows(destUnits, "dest", order, 0)
  rows.push(...assignMotionRows(sourceUnits, "source", order, rows.length))
  rideWithLines({ matchedWords, matchedRich, enteredWords, exitedWords, enteredRich, exitedRich, enteredMarkers, exitedMarkers }, extent)
  // Exited units now carry their source line's moveS: keep each source row's value in step.
  const minMoveSByRow = new Map<number, number>()
  for (const x of [...exitedWords, ...exitedRich, ...exitedMarkers]) {
    minMoveSByRow.set(x.row, Math.min(x.moveS, minMoveSByRow.get(x.row) ?? Infinity))
  }
  for (const [i, moveS] of minMoveSByRow) rows[i].moveS = moveS

  const denom = Math.max(sw.length, dw.length)
  return {
    matchedWords,
    enteredWords,
    exitedWords,
    matchedRich,
    enteredRich,
    exitedRich,
    matchedMarkers,
    enteredMarkers,
    exitedMarkers,
    matchRatio: denom === 0 ? 1 : matchedWords.length / denom,
    origin: { x: r2(origin.x), y: r2(origin.y) },
    rows,
    extent: roundRect(extent),
  }
}

// ---------------------------------------------------------------------------------------------
// StyleLedger
// ---------------------------------------------------------------------------------------------

type StyledElement = Element & { style?: CSSStyleDeclaration }

type LedgerEntry = {
  el: StyledElement
  hadStyle: boolean
  styleAttr: string | null
  styleCssText: string
  pristine: boolean
  styleTouched: boolean
  scratch: CSSStyleDeclaration | null | undefined
  props: Map<string, { value: string; priority: string }>
  attrs: Map<string, string | null>
  last: Map<string, string>
}

/** `maskImage` → `mask-image`, `webkitMaskImage`/`WebkitMaskImage` → `-webkit-mask-image`; custom props untouched. */
export function cssPropertyName(prop: string): string {
  const p = String(prop ?? "").trim()
  if (!p || p.startsWith("--") || p.includes("-") || !/[A-Z]/u.test(p)) return p
  const kebab = p.replace(/[A-Z]/gu, c => `-${c.toLowerCase()}`)
  if (/^(webkit|moz|ms|o)-/u.test(kebab)) return `-${kebab}`
  return kebab
}

/**
 * Creates a ledger that snapshots each touched element once (exact `style` attribute, `cssText`,
 * and first prior value of every touched attribute) and restores it verbatim.
 *
 * Alias safety: restore replaces the whole `style` attribute, so aliased longhands such as
 * `mask-image` / `-webkit-mask-image` can never resurrect each other. The per-property CSSOM
 * snapshot used for post-restore verification is read from the pristine element (first touch)
 * or from a detached scratch element parsed from the pristine `cssText`, never from a
 * half-mutated element.
 */
export function createStyleLedger(): StyleLedger {
  const entries = new Map<Element, LedgerEntry>()

  const ensure = (el: Element): LedgerEntry => {
    let entry = entries.get(el)
    if (entry) return entry
    const styled = el as StyledElement
    let hadStyle = false
    let styleAttr: string | null = null
    try {
      styleAttr = el.getAttribute?.("style") ?? null
      hadStyle = typeof el.hasAttribute === "function" ? el.hasAttribute("style") : styleAttr !== null
    } catch {
      hadStyle = false
    }
    let styleCssText = ""
    try {
      styleCssText = styled.style?.cssText ?? ""
    } catch {
      styleCssText = ""
    }
    entry = {
      el: styled,
      hadStyle,
      styleAttr,
      styleCssText,
      pristine: true,
      styleTouched: false,
      scratch: undefined,
      props: new Map(),
      attrs: new Map(),
      last: new Map(),
    }
    entries.set(el, entry)
    return entry
  }

  const scratchFor = (entry: LedgerEntry): CSSStyleDeclaration | null => {
    if (entry.scratch !== undefined) return entry.scratch
    entry.scratch = null
    try {
      const doc = entry.el.ownerDocument
      const probe = doc && typeof doc.createElement === "function" ? (doc.createElement("div") as StyledElement) : null
      if (probe?.style) {
        if (entry.styleAttr !== null && typeof probe.setAttribute === "function") probe.setAttribute("style", entry.styleAttr)
        else probe.style.cssText = entry.styleCssText
        entry.scratch = probe.style
      }
    } catch {
      entry.scratch = null
    }
    return entry.scratch
  }

  const snapshotProp = (entry: LedgerEntry, name: string): void => {
    if (entry.props.has(name)) return
    const style = entry.pristine ? entry.el.style : scratchFor(entry)
    if (!style) return
    try {
      entry.props.set(name, {
        value: style.getPropertyValue?.(name) ?? "",
        priority: style.getPropertyPriority?.(name) ?? "",
      })
    } catch {
      // Untrusted snapshot: skip verification for this property.
    }
  }

  const ledger: StyleLedger = {
    snapshot(el) {
      if (el) ensure(el)
    },
    setStyle(el, prop, value, priority = "") {
      const styled = el as StyledElement | null | undefined
      if (!styled?.style) return
      const name = cssPropertyName(prop)
      if (!name) return
      const entry = ensure(styled)
      snapshotProp(entry, name)
      const v = value === null || value === undefined ? "" : String(value)
      const memo = `${v}|${priority}`
      if (entry.last.get(name) === memo) return
      try {
        if (v === "") styled.style.removeProperty(name)
        else styled.style.setProperty(name, v, priority)
      } catch {
        return
      }
      entry.pristine = false
      entry.styleTouched = true
      entry.last.set(name, memo)
    },
    setStyles(el, styles) {
      for (const [prop, value] of Object.entries(styles)) ledger.setStyle(el, prop, value ?? null)
    },
    setAttr(el, name, value) {
      if (!el) return
      const entry = ensure(el)
      if (name.toLowerCase() === "style") {
        try {
          el.setAttribute("style", value)
        } catch {
          return
        }
        entry.pristine = false
        entry.styleTouched = true
        entry.last.clear()
        return
      }
      if (!entry.attrs.has(name)) entry.attrs.set(name, attr(el, name))
      try {
        if (el.getAttribute(name) !== value) el.setAttribute(name, value)
      } catch {
        // ignore
      }
    },
    removeAttr(el, name) {
      if (!el) return
      const entry = ensure(el)
      if (name.toLowerCase() === "style") {
        try {
          el.removeAttribute("style")
        } catch {
          return
        }
        entry.pristine = false
        entry.styleTouched = true
        entry.last.clear()
        return
      }
      if (!entry.attrs.has(name)) entry.attrs.set(name, attr(el, name))
      try {
        if (el.hasAttribute?.(name) !== false) el.removeAttribute(name)
      } catch {
        // ignore
      }
    },
    has(el) {
      return Boolean(el && entries.has(el))
    },
    get size() {
      return entries.size
    },
    restoreAll() {
      const all = [...entries.values()].reverse()
      entries.clear()
      for (const entry of all) {
        const el = entry.el
        try {
          for (const [name, prev] of entry.attrs) {
            if (prev === null) el.removeAttribute(name)
            else el.setAttribute(name, prev)
          }
        } catch {
          // Node removed by the host mid-run.
        }
        if (!entry.styleTouched) continue
        try {
          if (entry.hadStyle) {
            if (typeof el.setAttribute === "function") el.setAttribute("style", entry.styleAttr ?? entry.styleCssText)
            else if (el.style) el.style.cssText = entry.styleCssText
          } else {
            el.removeAttribute("style")
            if (el.style && (el.style.cssText ?? "").trim() !== "") {
              el.style.cssText = ""
              el.removeAttribute("style")
            }
          }
          // CSSOM verification (no-op in real browsers; repairs DOMs whose attribute and CSSOM drift).
          const style = el.style
          if (style) {
            for (const [name, snap] of entry.props) {
              const cur = style.getPropertyValue?.(name) ?? ""
              const curPriority = style.getPropertyPriority?.(name) ?? ""
              if (cur === snap.value && curPriority === snap.priority) continue
              if (snap.value) style.setProperty(name, snap.value, snap.priority)
              else style.removeProperty(name)
            }
          }
          if (!entry.hadStyle && el.getAttribute("style") !== null && (el.style?.cssText ?? "").trim() === "") {
            el.removeAttribute("style")
          }
        } catch {
          // Node removed by the host mid-run.
        }
      }
    },
  }
  return ledger
}

/** Vertical band in client coordinates; allow extra room for the incoming wave. */
export function transitionViewport(view: Window | null) {
  const height = finite(view?.innerHeight)
  return height > 0 ? { top: -160, bottom: height + 160 } : undefined
}

/** Move one fixed gradient instead of reparsing its color stops every frame.
 * `edge` is the transparent edge, measured from the leading side. Until the
 * feather enters fully, scale the mask to keep the solid stop at the origin. */
export function createFeatherMask(ledger: StyleLedger, el: Element | null, height: number, feather: number, forward = true) {
  const span = Math.ceil(height / feather) + 2
  const direction = forward ? "bottom" : "top"
  const gradient = `linear-gradient(to ${direction}, #000 0%, #000 ${100 - 100 / span}%, transparent 100%)`
  const set = (prop: string, value: string) => {
    ledger.setStyle(el, `mask-${prop}`, value)
    ledger.setStyle(el, `-webkit-mask-${prop}`, value)
  }
  let active: boolean | undefined
  return (edge: number | null) => {
    if (edge === null) {
      if (active === false) return
      set("image", "")
      if (active) {
        set("repeat", "")
        set("position", "")
        set("size", "")
      }
      active = false
      return
    }
    if (!active) {
      set("image", gradient)
      set("repeat", "no-repeat")
      active = true
    }
    const size = clamp(edge, 0, feather) * span
    const offset = r2(edge - size)
    set("size", `100% ${r2(size)}px`)
    set("position", forward ? `0 ${offset}px` : `left 0px bottom ${offset}px`)
  }
}

// ---------------------------------------------------------------------------------------------
// Reduced-motion crossfade
// ---------------------------------------------------------------------------------------------

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 8; i++) {
      const err = sampleX(t) - x
      if (Math.abs(err) < 1e-6) return sampleY(t)
      const d = slopeX(t)
      if (Math.abs(d) < 1e-6) break
      t -= err / d
    }
    let lo = 0
    let hi = 1
    t = x
    for (let i = 0; i < 32; i++) {
      const v = sampleX(t)
      if (Math.abs(v - x) < 1e-6) break
      if (v < x) lo = t
      else hi = t
      t = (lo + hi) * 0.5
    }
    return sampleY(t)
  }
}

/** Luminous standard easing `cubic-bezier(.4, 0, .2, 1)`. */
export const easeStandard = /* @__PURE__ */ cubicBezier(0.4, 0, 0.2, 1)

function defaultScheduler(view: ViewLike | null): ContentTransformScheduler | null {
  const g = (view ?? (globalThis as unknown as ViewLike)) as ViewLike
  const perf = g.performance ?? (globalThis as { performance?: { now?: () => number } }).performance
  const now = () => (perf && typeof perf.now === "function" ? perf.now() : Date.now())
  if (typeof g.requestAnimationFrame === "function") {
    return {
      now,
      requestFrame: cb => g.requestAnimationFrame!(cb),
      cancelFrame: handle => g.cancelAnimationFrame?.(handle as number),
    }
  }
  const setT = g.setTimeout ?? (globalThis as unknown as ViewLike).setTimeout
  const clearT = g.clearTimeout ?? (globalThis as unknown as ViewLike).clearTimeout
  if (typeof setT === "function") {
    return {
      now,
      requestFrame: cb => setT(() => cb(now()), 16),
      cancelFrame: handle => clearT?.(handle),
    }
  }
  return null
}

function isRendered(el: Element | null | undefined): boolean {
  if (!el) return false
  if (attr(el, "hidden") !== null || (el as HTMLElement).hidden === true) return false
  const styles = new StyleReader(viewOf(el))
  if (styles.prop(el, "display") === "none") return false
  return styles.prop(el, "visibility") !== "hidden"
}

export { prefersReducedMotion } from "./reduced-motion.ts"

/**
 * 140ms opacity-only crossfade: the target fades 0 → 1 and a visible source fades 1 → 0.
 * Mounts zero overlay layers and never writes transform or filter. Every inline style is
 * restored through a StyleLedger when the run completes, settles or is cancelled.
 */
export function runReducedMotionCrossfade(options: ReducedMotionCrossfadeOptions): ReducedMotionCrossfadeHandle {
  const forward = options.direction !== "formatted-to-raw"
  const targetEl = (forward ? options.formattedEl : options.rawEl) ?? null
  const sourceEl = (forward ? options.rawEl : options.formattedEl) ?? null
  const requested = options.durationMs
  const durationMs = typeof requested === "number" && Number.isFinite(requested) && requested >= 0 ? requested : REDUCED_MOTION_DURATION_MS
  const ledger = createStyleLedger()
  const scheduler = options.scheduler ?? defaultScheduler(viewOf(targetEl ?? sourceEl))
  const fadeSource = Boolean(sourceEl && sourceEl !== targetEl && isRendered(sourceEl))

  let state: "running" | "completed" | "cancelled" = "running"
  let frame: unknown = null
  let resolveFinished: (value: "completed" | "cancelled") => void = () => {}
  const finished = new Promise<"completed" | "cancelled">(resolve => {
    resolveFinished = resolve
  })

  const paint = (k: number): void => {
    const eased = easeStandard(clamp(k, 0, 1))
    const fmt = (v: number) => String(Math.round(v * 1000) / 1000)
    if (targetEl) ledger.setStyle(targetEl, "opacity", fmt(eased))
    if (fadeSource && sourceEl) ledger.setStyle(sourceEl, "opacity", fmt(1 - eased))
  }

  const finish = (kind: "completed" | "cancelled"): void => {
    if (state !== "running") return
    state = kind
    if (frame !== null && scheduler) {
      try {
        scheduler.cancelFrame(frame)
      } catch {
        // ignore
      }
    }
    frame = null
    ledger.restoreAll()
    if (kind === "completed") {
      try {
        options.onPhaseChange?.("done")
      } finally {
        try {
          options.onComplete?.()
        } finally {
          resolveFinished("completed")
        }
      }
    } else {
      resolveFinished("cancelled")
    }
  }

  const handle: ReducedMotionCrossfadeHandle = {
    cancel: () => finish("cancelled"),
    settle: () => finish("completed"),
    finished,
    durationMs,
  }

  paint(0)
  options.onPhaseChange?.("reveal")
  if (state !== "running") return handle
  if (durationMs <= 0 || !scheduler) {
    finish("completed")
    return handle
  }
  const startedAt = scheduler.now()
  const tick = (): void => {
    if (state !== "running") return
    const k = (scheduler.now() - startedAt) / durationMs
    if (k >= 1) {
      paint(1)
      finish("completed")
      return
    }
    paint(k)
    frame = scheduler.requestFrame(tick)
  }
  frame = scheduler.requestFrame(tick)
  return handle
}
