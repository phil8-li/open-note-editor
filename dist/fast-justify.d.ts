import { Plugin, PluginKey } from "@tiptap/pm/state";
import { DecorationSet, type EditorView } from "@tiptap/pm/view";
export type TextJustifyMode = "left" | "fast-justify" | "native-justify";
export type JustifyScriptTier = "latin" | "cjk" | "mixed";
export type JustifyOptions = {
    /** "balanced" relaxes wordSpacing to achieve flush edges; "strict" caps at stretch. */
    mode?: "balanced" | "strict";
    /** Max preferred space stretch as a fraction of measured space width (default 0.6). */
    stretch?: number;
    /** Max space shrink as a fraction of measured space width (default 0.25). */
    shrink?: number;
    /** Max micro letter-spacing magnitude in px per grapheme (default 0.3). */
    letterSpacing?: number;
    /** Fraction of trailing punctuation hanging past right edge (default 1). */
    hangPunctuation?: number;
    /** Fraction of opening quote hanging past left edge (default 0.3). */
    hangQuotes?: number;
    /** Preferred minimum fill fraction of the final line (default 0.33). */
    lastLineFill?: number;
    /** Enable English dictionary hyphenation (default false; always false in live editing). */
    hyphenate?: boolean;
    /** Minimum word length for dictionary hyphenation (default 5). */
    minWordLength?: number;
    /** Optional exact line-count constraint or "ragged" to match greedy natural count. */
    lineCount?: number | "ragged";
};
export type JustifyRun = {
    text: string;
    style?: string;
    kind?: "text" | "unbreakable";
    /** Extra non-text horizontal box advance at the start (e.g. inline code padding/border). */
    startEdge?: number;
    /** Extra non-text horizontal box advance at the end (e.g. inline code padding/border). */
    endEdge?: number;
};
export type TextMeasurer = (text: string, style?: string) => number;
export type PreparedWord = {
    readonly text: string;
    readonly style: string;
    readonly startOffset: number;
    readonly endOffset: number;
    readonly width: number;
    readonly characters: number;
    readonly noBreakSpaces: number;
    readonly unbreakable: boolean;
    /** Natural width of the breakable gap immediately following this word (0 for last word or CJK glue). */
    readonly gapAfterWidth: number;
    /** Number of stretchable spaces in the gap after this word (1 for ASCII space, 0 for CJK/hyphen). */
    readonly gapAfterSpaces: number;
    /** Number of letter-spaceable graphemes in the gap after this word (1 for ASCII space, 0 otherwise). */
    readonly gapAfterChars: number;
    /** Extra demerit penalty if a line breaks immediately after this word (e.g. 20 for explicit hyphen). */
    readonly breakAfterPenalty: number;
    /** True if breaking immediately after this word ends the line on an explicit hyphen. */
    readonly explicitHyphenAfter: boolean;
    /** Raw unscaled optical left protrusion width for opening quotes. */
    readonly rawStartHang: number;
    readonly startHangLength: number;
    /** Raw unscaled optical right protrusion width (already 0.5x for full-width CJK punctuation). */
    readonly rawEndHang: number;
    readonly endHangLength: number;
    /** Internal soft-hyphen (\u00AD) character offsets relative to this word's text. */
    readonly softHyphens: readonly number[];
};
type HyphenWordData = {
    readonly splits: readonly number[];
    readonly isSoft: readonly boolean[];
    readonly fragCount: number;
    readonly hyphenWidth: number;
    readonly fragWidths: Float64Array;
    readonly fragHyphenWidths: Float64Array;
    readonly fragChars: Float64Array;
    readonly fragNbsp: Float64Array;
};
export type PreparedParagraph = {
    readonly text: string;
    readonly tier: JustifyScriptTier;
    readonly cjkRatio: number;
    readonly spaceWidth: number;
    readonly words: readonly PreparedWord[];
    /** Flat prefix sums of length words.length + 1 for O(1) line evaluation. */
    readonly prefixWordWidth: Float64Array;
    readonly prefixGapWidth: Float64Array;
    readonly prefixWordChars: Float64Array;
    readonly prefixGapChars: Float64Array;
    readonly prefixWordSpaces: Float64Array;
    readonly prefixGapSpaces: Float64Array;
    readonly rawStartHangs: Float64Array;
    readonly rawEndHangs: Float64Array;
    readonly maxStartHang: number;
    readonly maxEndHang: number;
    /** Internal reference for lazy hyphenation if breakLines enables hyphenate on demand. */
    readonly _measure: TextMeasurer;
    readonly _hyphenCache: Map<number, (HyphenWordData | null)[]>;
    readonly _graphCache: Map<string, BreakGraph>;
};
export type JustifiedLine = {
    start: number;
    end: number;
    startOffset: number;
    endOffset: number;
    text: string;
    naturalWidth: number;
    renderedWidth: number;
    targetWidth: number;
    wordSpacing: number;
    letterSpacing: number;
    startHang: number;
    endHang: number;
    startHangRange: {
        start: number;
        end: number;
    } | null;
    endHangRange: {
        start: number;
        end: number;
    } | null;
    residual: number;
    spaces: number;
    characters: number;
    isLast: boolean;
    hyphenated: boolean;
    fitness: 0 | 1 | 2 | 3;
    demerits: number;
};
export type JustifiedLayout = {
    lines: JustifiedLine[];
    width: number;
    pass: "fit" | "emergency" | "overflow";
    totalDemerits: number;
    tier: JustifyScriptTier;
    cjkRatio: number;
};
export type JustificationQualityMetrics = {
    lineCount: number;
    nonLastLineCount: number;
    maxWordSpaceRatio: number;
    minWordSpaceRatio: number;
    wordSpaceStdDev: number;
    letterSpacingStdDev: number;
    maxRightEdgeError: number;
    riverLineCount: number;
    lastLineFillRatio: number;
    totalDemerits: number;
};
export type FastJustifyPluginOptions = {
    initialMode?: TextJustifyMode;
    options?: JustifyOptions;
    minBlockChars?: number;
    activeDebounceMs?: number;
    /** Above this many top-level blocks, justify only the visible viewport + caret window. Default 250. */
    largeDocBlockThreshold?: number;
    /** Vertical overscan in CSS pixels above/below the viewport when windowed. Default 1200. */
    viewportOverscanPx?: number;
};
export type FastJustifyPluginState = {
    mode: TextJustifyMode;
    decorations: DecorationSet;
    version: number;
};
export type DomTextMeasurer = {
    measure: TextMeasurer;
    prime: (runs: readonly {
        text: string;
        style?: string;
    }[], fontCssForStyle?: (style: string) => string) => void;
    clear: () => void;
};
export type ApplyFastJustifyOptions = JustifyOptions & {
    textMode?: TextJustifyMode;
    minBlockChars?: number;
};
export type FastJustifyController = {
    refresh: () => void;
    setMode: (mode: TextJustifyMode) => void;
    destroy: () => void;
};
export declare const FAST_JUSTIFY_DEFAULTS: Readonly<{
    mode: "balanced";
    stretch: 0.6;
    shrink: 0.25;
    letterSpacing: 0.3;
    hangPunctuation: 1;
    hangQuotes: 0.3;
    lastLineFill: 0.33;
    hyphenate: false;
    minWordLength: 5;
}>;
export declare const FAST_JUSTIFY_PLUGIN_KEY: PluginKey<FastJustifyPluginState>;
/**
 * 3-tier bilingual script classifier:
 * - cjkRatio < 0.15  -> "latin" (includes Korean Hangul, which uses ASCII word spaces)
 * - cjkRatio > 0.70  -> "cjk"   (pure Chinese/Japanese ideographic prose)
 * - 0.15 .. 0.70     -> "mixed" (bilingual EN + 中文 / CJK + Latin prose)
 */
export declare function classifyParagraphScript(text: string): {
    tier: JustifyScriptTier;
    cjkRatio: number;
};
/**
 * Counts Chromium-accurate letter-spaceable grapheme clusters, excluding cursive
 * joining scripts (Arabic, Syriac, NKo, Mongolian, Mandaic, Phags-Pa, Hanifi Rohingya)
 * and Default_Ignorable_Code_Point characters (such as soft hyphens and ZWJ).
 */
export declare function countLetterSpaceableGraphemes(text: string): number;
/**
 * Returns valid hyphenation split indices within an English word (minLeft=2, minRight=3).
 * Preserves leading/trailing punctuation offsets, honors explicit soft hyphens (\u00AD),
 * and skips short words, ALL-CAPS acronyms, URLs, and non-Latin tokens.
 */
export declare function hyphenateEnglishWord(word: string, minLength?: number): number[];
/**
 * Phase 1: Tokenizes, deduplicates width measurement, and computes flat Float64Array
 * prefix sums for O(1) candidate line evaluation inside breakLines.
 */
export declare function prepareParagraph(input: string | readonly JustifyRun[], measure: TextMeasurer, options?: JustifyOptions): PreparedParagraph;
type BreakGraph = {
    readonly count: number;
    readonly nodeWord: Int32Array;
    readonly nodeFrag: Int32Array;
    readonly nodePenalty: Float64Array;
    readonly nodeIsHyphen: Uint8Array;
    readonly hyphenData: (HyphenWordData | null)[] | null;
    readonly wholeWordOnly: boolean;
    readonly hasMonotoneMinWidths: boolean;
};
/**
 * Exact 3-pass Knuth–Plass DP line breaker (fit -> emergency +0.15W -> overflow).
 */
export declare function breakLines(prepared: PreparedParagraph, width: number, options?: JustifyOptions): JustifiedLayout;
/**
 * Exact browser-native greedy first-fit `text-align: justify` simulator on the same
 * PreparedParagraph for objective side-by-side river / variance comparisons.
 */
export declare function breakLinesGreedyNative(prepared: PreparedParagraph, width: number): JustifiedLayout;
/** Convenience pure entrypoint: prepares and breaks plain text in one call. */
export declare function justifyParagraphText(text: string, width: number, measure: TextMeasurer, options?: JustifyOptions): JustifiedLayout;
/** Convenience pure entrypoint: prepares runs/text and returns the justified lines array. */
export declare function computeJustifiedLines(input: string | readonly JustifyRun[], width: number, measure: TextMeasurer, options?: JustifyOptions): JustifiedLine[];
/**
 * Computes objective typographic quality metrics for a layout:
 * max/min word-space ratio, spacing standard deviation, right-edge error, river count, and last-line fill.
 */
export declare function measureJustificationQuality(layout: JustifiedLayout, naturalSpaceWidth: number): JustificationQualityMetrics;
/** Batched DOM measurement with the same kerning and ligature rules as `.one-fj-block`. */
export declare function createDomTextMeasurer(hostEl: HTMLElement): DomTextMeasurer;
/**
 * Applies fast-justify safely to read-only note preview containers (`.one-voice-doc`,
 * `FormatReview`, exported prose). Tracks ResizeObserver changes and restores 100% of
 * original DOM children, classes, attributes, and inline styles on `destroy()`.
 */
export declare function applyFastJustify(containerEl: HTMLElement, options?: ApplyFastJustifyOptions): FastJustifyController;
/**
 * Convenience read-only helper matching the architect's contract: applies justification to
 * a non-editable container and returns an idempotent teardown callback.
 */
export declare function applyFastJustifyToElement(containerEl: HTMLElement, mode: TextJustifyMode, options?: JustifyOptions): () => void;
/**
 * Measures actual rendered inline `<code>` typography and horizontal padding + border once per
 * host font signature instead of assuming a hard-coded 4px edge padding.
 */
export declare function measureHostCodeMetrics(hostEl: HTMLElement | null | undefined): {
    edgePx: number;
    fontCss: string | null;
};
/**
 * Updates the active text justification mode via a metadata-only ProseMirror transaction
 * (`addToHistory: false`). Never mutates `state.doc` or pollutes Undo/Redo history.
 */
export declare function setFastJustifyMode(view: EditorView, mode: TextJustifyMode): void;
/**
 * Requests an immediate fast-justify decoration refresh (`addToHistory: false`).
 */
export declare function refreshFastJustify(view: EditorView): void;
/** True only if this connected view has already been solved at its current size and mode. */
export declare function isFastJustifyCurrent(view: EditorView): boolean;
/**
 * Zero-corruption live ProseMirror plugin for BlockNote / TipTap editors:
 * - Emits ONLY `Decoration.node` and `Decoration.inline` (zero `Decoration.widget`,
 *   zero `display: block`, zero `state.doc` or history mutations).
 * - Uses `WeakMap<ProseMirrorNode, ...>` for O(1) caching of unchanged paragraphs.
 * - Hard-gates on `view.composing` for CJK/Japanese IME safety.
 * - Debounces active-paragraph re-solve by 300ms while keeping all other paragraphs justified.
 * - Automatically tracks `ResizeObserver` and `document.fonts` `loadingdone`.
 */
export declare function createFastJustifyPlugin(config?: FastJustifyPluginOptions): Plugin<FastJustifyPluginState>;
export {};
