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
export type ContentRect = {
    x: number;
    y: number;
    w: number;
    h: number;
};
/** Any rect accepted at the API boundary: a `ContentRect`, a `DOMRect`, or a DOMRect-like object. */
export type ContentRectInput = {
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    left?: number;
    top?: number;
    width?: number;
    height?: number;
};
export type TypographySnapshot = {
    font: string;
    fontFamily: string;
    fontSize: number;
    fontWeight: string;
    fontStyle: string;
    lineHeight: number;
    letterSpacing: string;
    /** Inter-word spacing when non-default (e.g. fast-justify inline line runs). */
    wordSpacing?: string;
    /** Ligature setting when non-default (e.g. "none" on fast-justify blocks). */
    fontVariantLigatures?: string;
    color: string;
    /** Visible text-decoration line ("line-through" on checked items, "underline" on links); "none" when absent. */
    textDecoration?: string;
};
export type ContentBlockType = "heading" | "paragraph" | "bulletListItem" | "numberedListItem" | "checkListItem" | "quote" | "image" | "table" | "codeBlock" | "file" | "other";
export type WordUnit = {
    id: string;
    text: string;
    /** Normalized matching key: lowercased, trimmed, stripped outer soft punctuation. */
    norm: string;
    rect: ContentRect;
    typography: TypographySnapshot;
    blockId: string;
    blockType: ContentBlockType;
    headingLevel?: 2 | 3;
    lineIndex: number;
    wordIndex: number;
    isCjk: boolean;
};
export type MarkerKind = "bullet" | "number" | "checkbox" | "quote-rail";
export type MarkerUnit = {
    id: string;
    kind: MarkerKind;
    rect: ContentRect;
    blockId: string;
    label?: string;
    checked?: boolean;
    color: string;
    fontSize: number;
};
export type RichKind = "image" | "figure" | "video" | "audio" | "table" | "codeBlock" | "file" | "embed";
export type RichUnit = {
    id: string;
    /** Stable matching identity across source/dest: blockId || img.src || kind:index. */
    matchKey: string;
    kind: RichKind;
    /** The whole rich block (media + caption + column whitespace): the clone's own box. */
    rect: ContentRect;
    borderRadius: string;
    /**
     * The visible media inside the block (`<img>`, `<video>`, `<pre>`, `<table>` … the largest one),
     * stage-relative. Sheens and drafting marks hug this box, never the column whitespace or caption.
     * Equals `rect` when the block has no inner media element.
     */
    mediaRect: ContentRect;
    /** Corner radius of the media box (its own radius, else the block's). */
    mediaRadius: string;
    /** Owning block id (`data-voice-block-id` / blockOuter `data-id`); "" when the element has no block. */
    blockId: string;
    /** Live element for renderers that explicitly defer cloning. Never append this to an overlay. */
    sourceEl?: Element;
    /** Inert, sanitized clone stripped of contenteditable, ids, and resize handles. */
    clone: HTMLElement;
};
export type ContentExtraction = {
    words: WordUnit[];
    markers: MarkerUnit[];
    rich: RichUnit[];
    bounds: ContentRect;
};
export type ContentBlockMeta = {
    id: string;
    type: string;
    level?: 2 | 3;
    checked?: boolean;
    text: string;
};
export type ExtractContentOptions = {
    /** Skip blocks outside this vertical band in client coordinates (not stage coordinates). */
    viewport?: {
        top: number;
        bottom: number;
    };
    /** Limit measurements to the selected block ids. */
    blockIds?: ReadonlySet<string>;
    /** When false, defer sanitized clones until a DOM renderer actually requests them. */
    cloneRich?: boolean;
    /** Maximum word sprites emitted (default 220). Beyond this, adjacent tokens coalesce into phrases for 60fps. */
    maxWords?: number;
    /** Fallback text when rootEl is hidden or empty (e.g., hidden rawEl in VoiceMode). */
    fallbackText?: string;
    /** Optional block metadata map for accurate blockType/level/id in mock DOMs. */
    blocks?: readonly ContentBlockMeta[];
    /** Prefix for unit ids (default "ct"): words are `${prefix}-w${i}`, markers `-m`, rich `-r`. */
    idPrefix?: string;
};
/** One token produced by the bilingual tokenizer, with offsets into the tokenized string. */
export type ContentToken = {
    text: string;
    start: number;
    end: number;
    isCjk: boolean;
};
/** Structurally compatible with every engine's `FormatTransitionOrigin`. */
export type ContentTransformOrigin = {
    /** Viewport coordinates (default) or stage-relative coordinates. */
    x: number;
    y: number;
    width?: number;
    height?: number;
    coordinateSpace?: "viewport" | "stage";
};
export type MatchContentOptions = {
    /** Wave origin. Defaults to the top-center of the stage: `(stageW * 0.5, 0)`. */
    origin?: ContentTransformOrigin | null;
    /**
     * Which way the line-coherent motion stagger (`moveS`) sweeps. "top-down" (default) launches upper
     * lines first; "bottom-up" launches lower lines first (symmetric reverse choreography).
     */
    motionOrder?: "top-down" | "bottom-up";
    /** Viewport rect of the stage; converts viewport-space origins and sizes the default origin. */
    stageRect?: ContentRectInput | null;
    /** Pass-1 bounded lookahead window (default 28). */
    lookahead?: number;
    /** Pass-2 Dice bigram threshold (default 0.55). */
    fuzzyThreshold?: number;
};
export type MatchedWord = {
    kind: "match";
    source: WordUnit;
    dest: WordUnit;
    /** FLIP start-offset vector: source.rect - dest.rect (at morph=0 word sits at source; at morph=1 sits at dest). */
    dx: number;
    dy: number;
    scaleX: number;
    scaleY: number;
    fromFontSize: number;
    toFontSize: number;
    /**
     * Normalized radial wavefront arrival time in [0, 1] anchored to origin. Drives tint, shimmer and
     * crest effects only: two words on one line have different `waveS`.
     */
    waveS: number;
    /** Line-coherent motion coordinate in [0, 1]: every unit on one line shares it (see `MotionRow`). */
    moveS: number;
    /** Index into `ContentMatchResult.rows` (the destination line this word lands on). */
    row: number;
    /**
     * A cross-line wrap: the word changes line relative to the rest of its line (every long wrap with
     * |dx| > 160px and |dy| >= 10px included). Instead of flying across live prose, it fades out near
     * its source and emerges at its destination with a bounded glide (`flightAt`).
     */
    handoff: boolean;
    /**
     * A handoff fades out riding with the line it leaves: `outRide` is the FLIP vector of that line's
     * carried part and `outS` its motion coordinate, so the word moves in step with its old
     * neighbours (and the lines around them) until it is gone. `{0,0}` / `moveS` without one.
     */
    outRide: LineRide;
    outS: number;
    /**
     * … and emerges riding with the line it joins: `inRide` is that line's carried FLIP vector and
     * `inS` its motion coordinate (the word's own `moveS`).
     */
    inRide: LineRide;
    inS: number;
    /**
     * Morph (of `outS`) by which the handoff is fully faded out, and morph (of `inS`) at which it
     * starts to emerge. When the column edge stops it from riding fully with its neighbour, the
     * fade-out is shortened and the emergence delayed until the neighbour is within 2px.
     */
    outEnd: number;
    inStart: number;
    blockTypeChanged: boolean;
    fromRect: ContentRect;
    toRect: ContentRect;
};
/**
 * FLIP-style offset of the line a non-flying unit sits on: an entered unit is laid out at its
 * destination and rides in from `ride` (offset `ride · (1 - morph)`); an exited unit is laid out at
 * its source and rides away with its line (offset `-ride · morph`). Either way it moves in step with
 * its line-mates and the lines around them instead of standing in their path. Clamped so it never
 * leaves the content column.
 */
export type LineRide = {
    dx: number;
    dy: number;
    /**
     * Px the unit cannot ride with its neighbour: the column clamp, or the reveal (fade) window it
     * needs to stay clear of a flying unit's path (see `rideReveal`, `rideFade`).
     */
    slack?: number;
};
/**
 * Opacity factor for an entered unit riding in at glide progress `morph`: 1 when it rides freely;
 * with clamp slack it stays hidden until its neighbour is within 2px of it (then eases in).
 */
export declare function rideReveal(ride: LineRide | null | undefined, morph: number): number;
/**
 * Opacity factor for an exited unit riding away at glide progress `morph`: 1 when it rides freely;
 * with clamp slack it is gone before its neighbour has moved 2px toward it.
 */
export declare function rideFade(ride: LineRide | null | undefined, morph: number): number;
export type EnteredWord = {
    kind: "enter";
    dest: WordUnit;
    waveS: number;
    moveS: number;
    row: number;
    ride: LineRide;
    toRect: ContentRect;
};
export type ExitedWord = {
    kind: "exit";
    source: WordUnit;
    waveS: number;
    moveS: number;
    row: number;
    ride: LineRide;
    fromRect: ContentRect;
};
export type MatchedRich = {
    kind: "match";
    source: RichUnit;
    dest: RichUnit;
    dx: number;
    dy: number;
    scaleX: number;
    scaleY: number;
    waveS: number;
    moveS: number;
    row: number;
    fromRect: ContentRect;
    toRect: ContentRect;
};
export type EnteredRich = {
    kind: "enter";
    dest: RichUnit;
    waveS: number;
    moveS: number;
    row: number;
    ride: LineRide;
    toRect: ContentRect;
};
export type ExitedRich = {
    kind: "exit";
    source: RichUnit;
    waveS: number;
    moveS: number;
    row: number;
    ride: LineRide;
    fromRect: ContentRect;
};
export type MatchedMarker = {
    kind: "match";
    source: MarkerUnit;
    dest: MarkerUnit;
    dx: number;
    dy: number;
    waveS: number;
    moveS: number;
    row: number;
};
export type EnteredMarker = {
    kind: "enter";
    marker: MarkerUnit;
    waveS: number;
    moveS: number;
    row: number;
    ride: LineRide;
};
export type ExitedMarker = {
    kind: "exit";
    marker: MarkerUnit;
    waveS: number;
    moveS: number;
    row: number;
    ride: LineRide;
};
/**
 * One visual line (or one rich block) in the space its units are laid out in: destination space
 * for matched and entered units, source space for exited units. Every unit on a row shares the
 * row's `moveS`, so neighbours on a line never overtake each other mid-flight.
 */
export type MotionRow = {
    index: number;
    space: "dest" | "source";
    /** Union of the row's unit rects in its own space. */
    rect: ContentRect;
    moveS: number;
    /**
     * Vertical travel of the row's flying (non-handoff) units: "down" when any lands lower, "up"
     * when any lands higher (and none lower), "still" when they only travel sideways, "none" when
     * nothing on the row flies (entered, exited or handed-off units only).
     */
    travel: "down" | "up" | "still" | "none";
};
export type ContentMatchResult = {
    matchedWords: MatchedWord[];
    enteredWords: EnteredWord[];
    exitedWords: ExitedWord[];
    matchedRich: MatchedRich[];
    enteredRich: EnteredRich[];
    exitedRich: ExitedRich[];
    /** Markers present on both sides (same block, or the block whose first word moved). */
    matchedMarkers: MatchedMarker[];
    enteredMarkers: EnteredMarker[];
    exitedMarkers: ExitedMarker[];
    /** matched / max(source words, dest words); 1 when both sides are empty. */
    matchRatio: number;
    /** Resolved stage-relative wave origin. */
    origin: {
        x: number;
        y: number;
    };
    /** Motion rows, destination rows first (top to bottom), then source-only rows of exited units. */
    rows: MotionRow[];
    /**
     * Union of every resting unit rect on both sides (stage-relative). Lens, push and glow effects
     * keep units inside its left and right edges, so nothing paints past the content column.
     */
    extent: ContentRect;
};
/** Injectable frame clock (structurally identical to every engine's scheduler type). */
export type ContentTransformScheduler = {
    now: () => number;
    requestFrame: (callback: (time: number) => void) => unknown;
    cancelFrame: (handle: unknown) => void;
};
export type StyleLedger = {
    /** Records `hadStyle`, the exact `style` attribute and `cssText` once per element. */
    snapshot: (el: Element | null | undefined) => void;
    /** Snapshots first, then `el.style.setProperty`. `""`/`null` removes the property. camelCase names are accepted. */
    setStyle: (el: Element | null | undefined, prop: string, value: string | number | null, priority?: string) => void;
    setStyles: (el: Element | null | undefined, styles: Readonly<Record<string, string | number | null | undefined>>) => void;
    /** Snapshots the attribute's prior value (string | null) once, then sets it. */
    setAttr: (el: Element | null | undefined, name: string, value: string) => void;
    /** Snapshots the attribute's prior value (string | null) once, then removes it. */
    removeAttr: (el: Element | null | undefined, name: string) => void;
    has: (el: Element | null | undefined) => boolean;
    readonly size: number;
    /** Restores every element's exact pre-transition inline style and attributes. Strictly idempotent. */
    restoreAll: () => void;
};
export type ReducedMotionPhase = "reveal" | "done";
export type ReducedMotionCrossfadeOptions = {
    /** Structured (formatted) element. Target in the forward direction. */
    formattedEl?: HTMLElement | null;
    /** Raw (unformatted) element. Source in the forward direction; faded only when visible. */
    rawEl?: HTMLElement | null;
    /** Default "raw-to-formatted". The reverse direction fades rawEl in and formattedEl out. */
    direction?: "raw-to-formatted" | "formatted-to-raw";
    /** Default 140ms (`REDUCED_MOTION_DURATION_MS`). 0 settles synchronously. */
    durationMs?: number;
    scheduler?: ContentTransformScheduler;
    onPhaseChange?: (phase: ReducedMotionPhase) => void;
    onComplete?: () => void;
};
export type ReducedMotionCrossfadeHandle = {
    /** Stops immediately and restores every snapshotted style. Resolves `finished` with "cancelled". Idempotent. */
    cancel: () => void;
    /** Jumps to the settled state, restores styles, fires "done" + onComplete once. Idempotent. */
    settle: () => void;
    readonly finished: Promise<"completed" | "cancelled">;
    readonly durationMs: number;
};
export declare const REDUCED_MOTION_DURATION_MS = 140;
export declare const DEFAULT_MAX_WORDS = 220;
export declare const WORD_MATCH_LOOKAHEAD = 28;
export declare const FUZZY_MATCH_THRESHOLD = 0.55;
/** Synthetic layout: line height = fontSize × 1.55. */
export declare const SYNTHETIC_LINE_HEIGHT_RATIO = 1.55;
/** Synthetic layout advance per character, as a fraction of fontSize. */
export declare const SYNTHETIC_ADVANCE: {
    readonly latin: 0.54;
    readonly cjk: 1;
    readonly space: 0.28;
};
export declare const RICH_CONTENT_SELECTOR: string;
export declare const CONTENT_SKIP_SELECTOR: string;
/** A matched word whose flight is longer than this horizontally … */
export declare const WRAP_HANDOFF_MIN_DX = 160;
/** … and changes line (at least this far vertically) hands off instead of flying across prose. */
export declare const WRAP_HANDOFF_MIN_DY = 10;
/** A re-wrapped part of a line hands off once it also shifts sideways by more than this (px). */
export declare const WRAP_LATERAL_MIN_PX = 24;
/** Upper bound of the (vertical) drift a handed-off word makes on each side of its opacity dip. */
export declare const WRAP_HANDOFF_GLIDE_PX = 28;
/** Vertical travel (px) below which a row counts as moving sideways only. */
export declare const MOTION_TRAVEL_EPSILON_PX = 1;
/** Normalizes a ContentRect, DOMRect or DOMRect-like into `{ x, y, w, h }` (zeros for null). */
export declare function toContentRect(rect: ContentRectInput | null | undefined): ContentRect;
/** Converts a viewport rect into stage-relative coordinates. */
export declare function toStageRect(rect: ContentRectInput | null | undefined, stageRect: ContentRectInput | null | undefined): ContentRect;
/** Union of rects (zero-size rects are ignored); `{0,0,0,0}` when nothing has area. */
export declare function unionRects(rects: readonly (ContentRect | null | undefined)[]): ContentRect;
export declare function rectCenter(r: ContentRect): {
    x: number;
    y: number;
};
/** Interpolated FLIP transform at `morph ∈ [0, 1]` (0 = source pose, 1 = destination pose). */
export declare function flipAt(match: {
    dx: number;
    dy: number;
    scaleX: number;
    scaleY: number;
}, morph: number): {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
};
/**
 * True for a long flight (|dx| > 160px and |dy| >= 10px). A word that also changes line relative to
 * the rest of its line hands off (`MatchedWord.handoff`, `flightAt`); a whole line moving together
 * keeps flying, since its words share one morph.
 */
export declare function isWrapHandoff(dx: number, dy: number): boolean;
/** A handoff is fully faded out by this morph (of its `outS`) … */
export declare const HANDOFF_OUT_END = 0.25;
/** … and starts to emerge at this morph of its `inS`, riding with its new line. */
export declare const HANDOFF_IN_START = 0.8;
export type FlightPose = {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    /** Sprite opacity factor (1 for ordinary flights; dips to 0 between a handoff's two phases). */
    opacity: number;
    /** "glide" for an ordinary FLIP flight; "out" / "in" on either side of a handoff's dip. */
    phase: "glide" | "out" | "in";
};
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
export declare function flightAt(match: {
    dx: number;
    dy: number;
    scaleX: number;
    scaleY: number;
    handoff?: boolean;
    outRide?: LineRide;
    inRide?: LineRide;
    outEnd?: number;
    inStart?: number;
}, morph: number, phases?: {
    out?: number;
    in?: number;
}): FlightPose;
/** True when the text contains Han, Hiragana or Katakana characters. */
export declare function isCjkText(text: string): boolean;
/**
 * Bilingual tokenizer. Latin runs split on whitespace (punctuation stays attached: `"rhythm."`).
 * CJK runs use a cached `Intl.Segmenter("zh", { granularity: "word" })` (deterministic fallback
 * when unavailable), attach closing punctuation to the previous token and opening punctuation to
 * the next, then group lone characters into natural 2–3 character tokens.
 */
export declare function tokenizeContentText(text: string): ContentToken[];
/** Matching key: NFKC, lowercased, trimmed, outer punctuation stripped (raw lowercase when only punctuation). */
export declare function normalizeWordKey(text: string): string;
/** Proportional synthetic advance: fontSize × 0.54 Latin, × 1.0 CJK, × 0.28 whitespace. */
export declare function estimateTextWidth(text: string, fontSize: number): number;
/**
 * Inert, sanitized deep clone for a rich element: strips ids, contenteditable, focus/drag/autoplay
 * attributes, inline event handlers, resize handles and interactive controls; iframes become
 * sized placeholders (no reload); media never autoplays; the root ignores pointer and selection.
 */
export declare function sanitizeRichClone(el: Element, rect?: ContentRect | null): HTMLElement | null;
/** Verify a loaded image before it reaches a content raster. Unknown origins use a
 * throwaway pixel, never the raster itself. Discard the probe after a failed read. */
export declare function imageIsSafe(img: HTMLImageElement, doc: Document): boolean;
/** Regroup measured words into same-line phrases without reading the DOM again. */
export declare function coalesceContentWords(ext: ContentExtraction, maxWords?: number): WordUnit[];
/**
 * Extracts word, marker and rich units from `rootEl` in coordinates relative to `stageRect`
 * (a viewport rect; defaults to the root's own rect). Floating editor chrome, `[aria-hidden]`
 * descendants, `<style>`/`<script>` and `display: none` elements are skipped. A hidden or empty
 * root (or a null root during SSR) falls back to `options.fallbackText` (then `options.blocks`)
 * laid out synthetically.
 */
export declare function extractContentUnits(rootEl: Element | null | undefined, stageRect?: ContentRectInput | null, options?: ExtractContentOptions): ContentExtraction;
/** Dice coefficient over character bigrams (single characters compare as unigrams). */
export declare function diceSimilarity(a: string, b: string): number;
/**
 * Order-preserving monotonic sequence matcher over normalized keys.
 * Pass 1: bounded-lookahead exact matching (minimize a + b, ties → smaller b).
 * Pass 2: inside each gap between Pass-1 anchors, in-order fuzzy pairing (containment or Dice ≥ threshold).
 * Returns strictly increasing `[sourceIndex, destIndex]` pairs.
 */
export declare function matchWordSequence(sourceKeys: readonly string[], destKeys: readonly string[], options?: {
    lookahead?: number;
    fuzzyThreshold?: number;
}): [number, number][];
/** Raw wave metric: 0.72 × radial distance from the origin + 0.28 × reading depth (y). */
export declare function computeWaveMetric(cx: number, cy: number, ox: number, oy: number): number;
/** Linear normalization to [0, 1] across [min, max]; all zeros when the range collapses. */
export declare function normalizeWaveMetrics(values: readonly number[]): number[];
/** Resolves the wave origin into stage-relative coordinates (default: top-center of the stage). */
export declare function resolveWaveOrigin(origin: ContentTransformOrigin | null | undefined, stageRect: ContentRectInput | null | undefined, fallbackWidth?: number): {
    x: number;
    y: number;
};
/**
 * Matches source and destination units: words via the monotonic two-pass matcher, rich units by
 * matchKey → blockId → same kind in order, markers by block (or by the block their first word
 * moved from). Every unit gets an origin-anchored arrival coordinate `waveS ∈ [0, 1]`.
 */
export declare function matchContentUnits(source: ContentExtraction | null | undefined, dest: ContentExtraction | null | undefined, options?: MatchContentOptions): ContentMatchResult;
/** `maskImage` → `mask-image`, `webkitMaskImage`/`WebkitMaskImage` → `-webkit-mask-image`; custom props untouched. */
export declare function cssPropertyName(prop: string): string;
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
export declare function createStyleLedger(): StyleLedger;
/** Vertical band in client coordinates; allow extra room for the incoming wave. */
export declare function transitionViewport(view: Window | null): {
    top: number;
    bottom: number;
} | undefined;
/** Move one fixed gradient instead of reparsing its color stops every frame.
 * `edge` is the transparent edge, measured from the leading side. Until the
 * feather enters fully, scale the mask to keep the solid stop at the origin. */
export declare function createFeatherMask(ledger: StyleLedger, el: Element | null, height: number, feather: number, forward?: boolean): (edge: number | null) => void;
/** Luminous standard easing `cubic-bezier(.4, 0, .2, 1)`. */
export declare const easeStandard: (x: number) => number;
export { prefersReducedMotion } from "./reduced-motion.ts";
/**
 * 140ms opacity-only crossfade: the target fades 0 → 1 and a visible source fades 1 → 0.
 * Mounts zero overlay layers and never writes transform or filter. Every inline style is
 * restored through a StyleLedger when the run completes, settles or is cancelled.
 */
export declare function runReducedMotionCrossfade(options: ReducedMotionCrossfadeOptions): ReducedMotionCrossfadeHandle;
