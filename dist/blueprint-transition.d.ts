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
import { type ContentTransformOrigin } from "./content-transform.ts";
export type BlueprintBlockType = "heading" | "paragraph" | "bulletListItem" | "numberedListItem" | "checkListItem" | "quote";
/** Structurally identical to `VoiceFormattedBlock`, so formatter output passes straight in. */
export type BlueprintTargetBlock = {
    id: string;
    type: BlueprintBlockType;
    level?: 2 | 3;
    checked?: boolean;
    text: string;
    sourceSpan?: {
        start: number;
        end: number;
        rawText: string;
    };
};
export type BlueprintBlockTag = "H2" | "H3" | "LIST" | "1. LIST" | "CHECKLIST" | "QUOTE" | "TEXT";
export type BlueprintPhaseName = "scan-in" | "morph" | "resolve" | "done" | "cancelled";
/** The short phase names reported to `onPhaseChange`. */
export type BlueprintPhase = "scan" | "morph" | "resolve" | "done";
export type BlueprintDirection = "raw-to-formatted" | "formatted-to-raw";
export type BlueprintRect = {
    x: number;
    y: number;
    w: number;
    h: number;
    text?: string;
    start?: number;
    end?: number;
};
export type BlueprintBlockRect = BlueprintRect & {
    id: string;
    type: BlueprintBlockType;
    level?: 2 | 3;
    checked?: boolean;
    tag: BlueprintBlockTag;
    sourceSpan?: {
        start: number;
        end: number;
        rawText: string;
    };
};
export type BlueprintMorphPair = {
    kind: "matched" | "added" | "gone";
    from?: BlueprintRect;
    to?: BlueprintBlockRect;
};
/** A frame clock. Tests inject one; browsers use `requestAnimationFrame`. */
export type BlueprintScheduler = {
    now: () => number;
    requestFrame: (callback: (time: number) => void) => unknown;
    cancelFrame: (handle: unknown) => void;
};
type BlueprintSharedOptions = {
    stageEl: HTMLElement;
    /** Default `"raw-to-formatted"`. */
    direction?: BlueprintDirection;
    /** Default 900ms raw to formatted, 640ms formatted to raw. `0` settles at once. */
    durationMs?: number;
    /** Forces the reduced path. The OS `prefers-reduced-motion: reduce` setting always applies. */
    reducedMotion?: boolean;
    onPhase?: (phase: BlueprintPhaseName) => void;
    onPhaseChange?: (phase: BlueprintPhase) => void;
    onComplete?: () => void;
    /** Settle when the user presses on the stage. Default `true`. Keyboard settling belongs to the host. */
    settleOnPointerDown?: boolean;
    scheduler?: BlueprintScheduler;
    /** Accepted for uniform dispatcher compatibility. */
    origin?: ContentTransformOrigin | null;
    /** Optional explicit theme hint (auto-inherited from CSS roles by default). */
    theme?: "light" | "dark";
    /** Accepted for uniform dispatcher compatibility; ignored (zero container effects). */
    canvasEl?: HTMLElement;
    /** Accepted for uniform dispatcher compatibility. */
    pressure?: number;
};
export type BlueprintTransitionOptions = BlueprintSharedOptions & {
    rawEl: HTMLElement;
    formattedEl: HTMLElement;
    rawTranscript: string;
    formattedBlocks: readonly BlueprintTargetBlock[];
    detectedLanguages?: readonly ("en" | "zh")[];
};
/** Loose semantic metadata for the generic from/to form. */
export type BlueprintBlockMeta = {
    id?: string;
    type: string;
    level?: number;
    checked?: boolean;
    text: string;
    sourceSpan?: {
        start: number;
        end: number;
        rawText?: string;
    };
};
export type BlueprintTransformOptions = BlueprintSharedOptions & {
    fromEl: HTMLElement;
    toEl: HTMLElement;
    blocks?: readonly BlueprintBlockMeta[];
    detectedLanguages?: readonly string[];
    rawTranscript?: string;
};
export type BlueprintTransitionHandle = {
    /** Stops at once, restores every inline style, resolves `finished` with `"cancelled"`. Idempotent. */
    cancel: () => void;
    /** Jumps to the end state, restores every inline style, resolves `finished` with `"completed"`. Idempotent. */
    settle: () => void;
    readonly finished: Promise<"completed" | "cancelled">;
};
export type BlueprintTransformHandle = BlueprintTransitionHandle;
export type BlueprintPhaseProgress = {
    /** Overall progress, 0 to 1. */
    t: number;
    phase: BlueprintPhase;
    scan: number;
    morph: number;
    resolve: number;
};
export declare const BLUEPRINT_DURATION_MS = 900;
export declare const BLUEPRINT_REVERSE_DURATION_MS = 640;
export declare const BLUEPRINT_REDUCED_MOTION_MS = 160;
/** Calm overlapping 3-phase windows: Scan (0-28%), Draft/Morph (22-68%), Resolve (60-100%). */
export declare const BLUEPRINT_PHASE_WINDOWS: Readonly<Record<"scan" | "morph" | "resolve", readonly [number, number]>>;
export declare const BLUEPRINT_CJK_PATTERN: RegExp;
/** A CSS `cubic-bezier()` timing function as a plain function of progress. */
export declare function cubicBezierEasing(x1: number, y1: number, x2: number, y2: number): (t: number) => number;
export declare function blueprintTagForBlock(block: Pick<BlueprintTargetBlock, "type" | "level">): BlueprintBlockTag;
export declare function blueprintRawTag(detectedLanguages?: readonly string[]): string;
/** The architectural callout a block earns, for example `H2 · HEADING` or `CHECK · ACTION`. */
export declare function blueprintCalloutForBlock(block: {
    type: string;
    level?: number;
    checked?: boolean;
}): string;
/** Languages in the order given, for example `ZH + EN`. */
export declare function blueprintLanguageLabel(detectedLanguages?: readonly string[]): string;
/** The status line, for example `ZH + EN · STRUCTURING`. */
export declare function blueprintTelemetry(detectedLanguages: readonly string[] | undefined, phase: BlueprintPhase, direction?: BlueprintDirection): string;
/** Linear progress of each overlapping phase window at `elapsedMs`. */
export declare function computePhaseProgress(elapsedMs: number, durationMs?: number): BlueprintPhaseProgress;
/** Linear interpolation of position and size. Progress is clamped, so nothing overshoots. */
export declare function interpolateRect(from: BlueprintRect, to: BlueprintRect, t: number): BlueprintRect;
/**
 * Pairs raw line rects with target block rects. Source spans decide first, then greedy lowest
 * normalized geometric cost. Unpaired raw lines are `gone`; unpaired targets are `added`.
 */
export declare function matchBlueprintRects(rawRects: readonly BlueprintRect[], targetRects: readonly BlueprintBlockRect[]): BlueprintMorphPair[];
/** `matchBlueprintRects` for loosely described blocks. */
export declare function matchLineToBlocks(lines: readonly BlueprintRect[], blocks: readonly (BlueprintRect & Partial<Omit<BlueprintBlockRect, keyof BlueprintRect>>)[]): BlueprintMorphPair[];
/**
 * Plays the simplified, calm, strictly content-only Blueprint transition between raw text and
 * structured blocks. Starting a run on a stage cancels any run already in flight on that stage.
 */
export declare function runBlueprintTransform(options: BlueprintTransitionOptions | BlueprintTransformOptions): BlueprintTransitionHandle;
export {};
