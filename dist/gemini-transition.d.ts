/**
 * Gemini Clean Content-Only Luminous Transition (`"gemini"`):
 * Calm, crisp, strictly content-level note transformation (920ms forward / 640ms reverse /
 * 160ms reduced motion) inspired by Google's Gemini in Gmail text polish — with ZERO container
 * effects and ZERO horizontal word flying.
 *
 * Strictly ZERO container effects:
 *   - No tinted container wash (`.one-gem-wash`), no full-width rectangular curtain ribbon
 *     (`.one-gem-ribbon`), and no floating orbiting status pill box (`.one-gem-pill`).
 *   - Empty whitespace, editor toolbar, and outer container borders remain 100% untouched.
 *
 * Clean 4-phase content-only choreography (strictly cool azure/blue/cyan/periwinkle/lavender):
 *   1. Phase 1 (0–20%, Prepare — Dimmed Cool Glyph Shimmer in Place):
 *      Source text stays calmly in place, softly dimming to cool slate-periwinkle
 *      (`#8291A7` light / `#6C7E98` dark) with a smooth 105deg cool-blue/cyan shimmer clipped
 *      strictly to glyphs (`background-clip: text`), then gently crossfading out.
 *   2. Phase 2 (15–52%, Active — Clean Content-Fitted Shimmer Lines):
 *      Block-aware cool periwinkle shimmer lines sized tightly to the actual formatted text line
 *      bounds (18px headings, 12px body lines, 6px bullets, 12px checkbox outlines, 2.5px quote
 *      rails) plus element-fitted rounded shimmer frames strictly matching rich media bounds
 *      (`<img>`, `<figure>`, tables, code blocks). Staggered +32ms/block with a 1400ms 105deg wave.
 *   3. Phase 3 (44–80%, Reveal — Feathered Content Reveal in Gemini Ink):
 *      Top-to-bottom feathered vertical alpha reveal strictly over formatted blocks (bottom-to-top
 *      in reverse), crossfading shimmer lines cleanly into live formatted typography tinted in
 *      Cobalt Blue (`#2865B9` light) / Ice-Blue (`#8AB4F8` dark) with a calm 3px vertical settle
 *      (zero horizontal movement). Optional single bare 14px 4-point Gemini sparkle glints beside
 *      the first heading's leading edge and fades cleanly by 78%.
 *   4. Phase 4 (74–100%, Settle — Crisp Ink Cool-Down):
 *      Feathered mask clears cleanly by 80% (`StyleLedger` clears both `mask-image` and
 *      `-webkit-mask-image` alias-safely) and Cobalt / Ice-Blue ink settles smoothly into crisp
 *      host `var(--foreground)`.
 *
 * Pure DOM/TS/SVG. Zero React, zero design-system/icon imports, SSR safe, strictly cool luminous
 * palette (zero warm coral/orange/red), and synchronously interruptible via cancel()/settle().
 *
 * MIT licensed. Original implementation for @phil8-li/open-note-editor.
 */
export type GeminiDirection = "raw-to-formatted" | "formatted-to-raw";
export type GeminiPhase = "prepare" | "active" | "reveal" | "settle" | "done";
export type GeminiBlockType = "heading" | "paragraph" | "bulletListItem" | "numberedListItem" | "checkListItem" | "quote";
export type GeminiTargetBlock = {
    id: string;
    type: GeminiBlockType;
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
export type GeminiScheduler = {
    now: () => number;
    requestFrame: (callback: (time: number) => void) => unknown;
    cancelFrame: (handle: unknown) => void;
};
export type GeminiOrigin = {
    x: number;
    y: number;
    width?: number;
    height?: number;
    coordinateSpace?: "viewport" | "stage";
};
export type GeminiTheme = "light" | "dark";
export type GeminiTransitionOptions = {
    stageEl: HTMLElement;
    rawEl: HTMLElement;
    formattedEl: HTMLElement;
    rawTranscript: string;
    formattedBlocks: readonly GeminiTargetBlock[];
    detectedLanguages?: readonly ("en" | "zh")[];
    /** Default "raw-to-formatted". */
    direction?: GeminiDirection;
    /** Total duration in ms; 0 settles synchronously. Default 920ms forward, 640ms reverse. */
    durationMs?: number;
    /** Forces reduced-motion 160ms opacity crossfade. OS prefers-reduced-motion always applies. */
    reducedMotion?: boolean;
    /** Settle immediately on pointerdown on stageEl. Default true. */
    settleOnPointerDown?: boolean;
    scheduler?: GeminiScheduler;
    onPhaseChange?: (phase: GeminiPhase) => void;
    onComplete?: () => void;
    /** Outer editor/page surface for theme detection. Defaults to stageEl. */
    canvasEl?: HTMLElement;
    origin?: GeminiOrigin;
    pressure?: number;
    /** Explicit theme override. Auto-detected when omitted. */
    theme?: GeminiTheme;
    /** Retained for caller backwards compatibility; status pills are never mounted in content-only mode. */
    showStatusPill?: boolean;
    /** Retained for caller backwards compatibility; status pills are never mounted in content-only mode. */
    statusLabel?: string;
    /** Show the bare 14px 4-point Gemini sparkle glint beside the first heading's leading edge. Default true. */
    showSparkle?: boolean;
};
export type GeminiTransitionHandle = {
    /** Stops immediately, restores all snapshotted inline styles/attributes, removes overlay. Idempotent. */
    cancel: () => void;
    /** Jumps to settled state, restores all styles/attributes, fires onComplete once. Idempotent. */
    settle: () => void;
    readonly finished: Promise<"completed" | "cancelled">;
};
export type GeminiPhaseProgress = {
    /** Normalized overall progress in [0, 1]. */
    t: number;
    phase: GeminiPhase;
    prepare: number;
    active: number;
    reveal: number;
    settle: number;
};
export type GeminiSkeletonBarKind = "line" | "heading" | "bullet" | "checkbox" | "quote-rail";
export type GeminiSkeletonBlockInput = {
    id: string;
    type: GeminiBlockType;
    x: number;
    y: number;
    w: number;
    h: number;
    level?: 2 | 3;
    checked?: boolean;
    text?: string;
};
export type GeminiSkeletonBar = {
    blockId: string;
    blockIndex: number;
    blockType: GeminiBlockType;
    kind: GeminiSkeletonBarKind;
    x: number;
    y: number;
    w: number;
    h: number;
    radius: number;
    delayMs: number;
    lineIndex: number;
};
export declare const GEMINI_DURATION_MS = 920;
export declare const GEMINI_REVERSE_DURATION_MS = 640;
export declare const GEMINI_REDUCED_MOTION_MS = 160;
export declare const GEMINI_SPARKLE_PERIOD_MS = 2133;
export declare const GEMINI_SHIMMER_PERIOD_MS = 1400;
export declare const GEMINI_ORBIT_PERIOD_MS = 1900;
export declare const GEMINI_PHASE_WINDOWS: {
    readonly prepare: readonly [number, number];
    readonly active: readonly [number, number];
    readonly reveal: readonly [number, number];
    readonly settle: readonly [number, number];
};
/**
 * Preserved line-coherent glide timing constants for downstream contract & test compatibility.
 */
export declare const GEMINI_GLIDE_STAGGER = 0.24;
export declare const GEMINI_GLIDE_SPAN = 0.6;
/**
 * Computes normalized progress and phase sub-progress across Gemini's 4 calm phases:
 * prepare (0–20%), active (20–44%), reveal (44–74%), settle (74–100%).
 */
export declare function computeGeminiPhase(elapsedMs: number, durationMs?: number): GeminiPhaseProgress;
/**
 * Preserved line-coherent glide phase helper for downstream contract & test compatibility.
 */
export declare function geminiLinePhase(t: number, moveS: number): number;
/**
 * Preserved easeOutCubic glide curve helper for downstream contract & test compatibility.
 */
export declare function geminiGlideAt(t: number, moveS: number): number;
/**
 * Returns the 24x24 SVG path for the 4-point Gemini sparkle (`✦`), interpolating seamlessly
 * between the plumper active star (`sharpness = 0`, tip = 2.5) and the razor-pointed
 * resting Gemini star (`sharpness = 1`, tip = 1.0) with identical 4-cubic command topology.
 */
export declare function geminiSparklePath(sharpness: number): string;
/**
 * Pure block-aware content shimmer bar planner:
 * - Headings: 18px rounded bar (`border-radius: 6px`), tightly fitted to heading text width
 * - Body lines: 12px rounded bars (`border-radius: 4px`), fitted to content bounds
 * - Bullets / numbers: 6px dot + indented 12px lines
 * - Checklists: 12px outline box + indented 12px lines
 * - Quotes: 2.5px vertical cool rail + indented 12px lines
 * - Staggered gently top-to-bottom (+32ms/block)
 */
export declare function planGeminiSkeletonBars(blocks: readonly GeminiSkeletonBlockInput[]): GeminiSkeletonBar[];
/**
 * Resolves the active Gemini theme ("light" | "dark"): explicit override -> ancestor
 * `.dark` / `[data-theme]` / `[data-color-scheme]` -> opaque background relative luminance
 * (`Y <= 0.30` => `"dark"`) -> `prefers-color-scheme: dark` -> `"light"`.
 */
export declare function detectGeminiTheme(el: HTMLElement | null | undefined, override?: GeminiTheme): GeminiTheme;
/**
 * Runs the calm, strictly content-only Gemini transition between `rawEl` and `formattedEl`
 * inside `stageEl`. Starting a new run on the same stage synchronously cancels the prior run.
 */
export declare function runGeminiTransform(options: GeminiTransitionOptions): GeminiTransitionHandle;
