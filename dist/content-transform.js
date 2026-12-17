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
/**
 * Opacity factor for an entered unit riding in at glide progress `morph`: 1 when it rides freely;
 * with clamp slack it stays hidden until its neighbour is within 2px of it (then eases in).
 */
export function rideReveal(ride, morph) {
    const slack = finite(ride?.slack, 0);
    if (slack <= 0)
        return 1;
    const start = Math.max(0, 1 - 4.9 / slack);
    const k = clamp((finite(morph) - start) / Math.max(1e-6, 1 - start), 0, 1);
    return k * k;
}
/**
 * Opacity factor for an exited unit riding away at glide progress `morph`: 1 when it rides freely;
 * with clamp slack it is gone before its neighbour has moved 2px toward it.
 */
export function rideFade(ride, morph) {
    const slack = finite(ride?.slack, 0);
    if (slack <= 0)
        return 1;
    const end = Math.min(1, 4.9 / slack);
    const k = clamp(finite(morph) / end, 0, 1);
    return (1 - k) * (1 - k);
}
// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------
export const REDUCED_MOTION_DURATION_MS = 140;
export const DEFAULT_MAX_WORDS = 220;
export const WORD_MATCH_LOOKAHEAD = 28;
export const FUZZY_MATCH_THRESHOLD = 0.55;
/** Synthetic layout: line height = fontSize × 1.55. */
export const SYNTHETIC_LINE_HEIGHT_RATIO = 1.55;
/** Synthetic layout advance per character, as a fraction of fontSize. */
export const SYNTHETIC_ADVANCE = { latin: 0.54, cjk: 1.0, space: 0.28 };
export const RICH_CONTENT_SELECTOR = '[data-content-type="image"], [data-content-type="video"], [data-content-type="audio"], ' +
    '[data-content-type="file"], [data-content-type="codeBlock"], [data-content-type="table"], ' +
    "figure, table, pre, img, video, audio, iframe";
export const CONTENT_SKIP_SELECTOR = '.bn-side-menu, .bn-formatting-toolbar, .bn-suggestion-menu, .one-block-format-pill, .one-format-pills, ' +
    '[aria-hidden="true"], style, script';
const WAVE_RADIAL_WEIGHT = 0.72;
const WAVE_READING_WEIGHT = 0.28;
/** A matched word whose flight is longer than this horizontally … */
export const WRAP_HANDOFF_MIN_DX = 160;
/** … and changes line (at least this far vertically) hands off instead of flying across prose. */
export const WRAP_HANDOFF_MIN_DY = 10;
/** A re-wrapped part of a line hands off once it also shifts sideways by more than this (px). */
export const WRAP_LATERAL_MIN_PX = 24;
/** Upper bound of the (vertical) drift a handed-off word makes on each side of its opacity dip. */
export const WRAP_HANDOFF_GLIDE_PX = 28;
/** Vertical travel (px) below which a row counts as moving sideways only. */
export const MOTION_TRAVEL_EPSILON_PX = 1;
// ---------------------------------------------------------------------------------------------
// Small numeric & rect helpers
// ---------------------------------------------------------------------------------------------
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
function finite(value, fallback = 0) {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n : fallback;
}
function r2(value) {
    const v = Math.round(value * 100) / 100;
    return v === 0 ? 0 : v;
}
function clamp(value, lo, hi) {
    return Math.min(hi, Math.max(lo, value));
}
function roundRect(r) {
    return { x: r2(r.x), y: r2(r.y), w: r2(r.w), h: r2(r.h) };
}
function positive(r) {
    return Boolean(r && r.w > 0 && r.h > 0);
}
/** Normalizes a ContentRect, DOMRect or DOMRect-like into `{ x, y, w, h }` (zeros for null). */
export function toContentRect(rect) {
    if (!rect)
        return { x: 0, y: 0, w: 0, h: 0 };
    const x = finite(rect.x ?? rect.left);
    const y = finite(rect.y ?? rect.top);
    const w = finite(rect.w ?? rect.width);
    const h = finite(rect.h ?? rect.height);
    return { x, y, w: Math.max(0, w), h: Math.max(0, h) };
}
/** Converts a viewport rect into stage-relative coordinates. */
export function toStageRect(rect, stageRect) {
    const r = toContentRect(rect);
    const s = toContentRect(stageRect);
    return { x: r.x - s.x, y: r.y - s.y, w: r.w, h: r.h };
}
/** Union of rects (zero-size rects are ignored); `{0,0,0,0}` when nothing has area. */
export function unionRects(rects) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const r of rects) {
        if (!r || (r.w <= 0 && r.h <= 0))
            continue;
        x0 = Math.min(x0, r.x);
        y0 = Math.min(y0, r.y);
        x1 = Math.max(x1, r.x + r.w);
        y1 = Math.max(y1, r.y + r.h);
    }
    if (!Number.isFinite(x0))
        return { x: 0, y: 0, w: 0, h: 0 };
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
export function rectCenter(r) {
    return { x: r.x + r.w * 0.5, y: r.y + r.h * 0.5 };
}
/** Interpolated FLIP transform at `morph ∈ [0, 1]` (0 = source pose, 1 = destination pose). */
export function flipAt(match, morph) {
    const m = clamp(finite(morph), 0, 1);
    const z = (v) => (v === 0 ? 0 : v);
    return {
        tx: z(match.dx * (1 - m)),
        ty: z(match.dy * (1 - m)),
        sx: z(match.scaleX + (1 - match.scaleX) * m),
        sy: z(match.scaleY + (1 - match.scaleY) * m),
    };
}
/**
 * True for a long flight (|dx| > 160px and |dy| >= 10px). A word that also changes line relative to
 * the rest of its line hands off (`MatchedWord.handoff`, `flightAt`); a whole line moving together
 * keeps flying, since its words share one morph.
 */
export function isWrapHandoff(dx, dy) {
    return Math.abs(finite(dx)) > WRAP_HANDOFF_MIN_DX && Math.abs(finite(dy)) >= WRAP_HANDOFF_MIN_DY;
}
/** A handoff is fully faded out by this morph (of its `outS`) … */
export const HANDOFF_OUT_END = 0.25;
/** … and starts to emerge at this morph of its `inS`, riding with its new line. */
export const HANDOFF_IN_START = 0.8;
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
export function flightAt(match, morph, phases = {}) {
    const m = clamp(finite(morph), 0, 1);
    if (!match.handoff)
        return { ...flipAt(match, m), opacity: 1, phase: "glide" };
    const mOut = clamp(finite(phases.out, m), 0, 1);
    const mIn = clamp(finite(phases.in, m), 0, 1);
    const z = (v) => (Math.abs(v) < 1e-9 ? 0 : v);
    // Drift across the lines only: toward the destination line when fading out, from the source
    // line's side when emerging. Zero sideways component (see the doc comment).
    const dy = finite(match.dy);
    const glide = Math.min(WRAP_HANDOFF_GLIDE_PX, Math.abs(dy) * 0.5);
    const uy = dy > 0 ? -1 : dy < 0 ? 1 : 0;
    const outEnd = clamp(finite(match.outEnd, HANDOFF_OUT_END), 0.02, 0.5);
    const inStart = clamp(finite(match.inStart, HANDOFF_IN_START), 0.5, 0.98);
    if (mIn < inStart) {
        const k = Math.min(1, mOut / outEnd);
        const travel = glide * k * k * k;
        const ride = match.outRide ?? { dx: 0, dy: 0 };
        return {
            tx: z(match.dx - finite(ride.dx) * mOut),
            ty: z(match.dy - finite(ride.dy) * mOut + uy * travel),
            sx: match.scaleX,
            sy: match.scaleY,
            opacity: z((1 - k) * (1 - k)),
            phase: "out",
        };
    }
    const k = Math.max(0, (mIn - inStart) / (1 - inStart));
    const rest = glide * (1 - k) * (1 - k) * (1 - k);
    const ride = match.inRide ?? { dx: 0, dy: 0 };
    return {
        tx: z(finite(ride.dx) * (1 - mIn)),
        ty: z(finite(ride.dy) * (1 - mIn) - uy * rest),
        sx: 1,
        sy: 1,
        opacity: z(k * k),
        phase: "in",
    };
}
// ---------------------------------------------------------------------------------------------
// Bilingual tokenizer
// ---------------------------------------------------------------------------------------------
const CJK_TEST = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const CJK_CHAR_GLOBAL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;
const PUNCT_CHARS = /[\p{P}\p{S}]/gu;
const TRAILING_PUNCT = new Set(Array.from("，。、；：！？）》」』】〉〕］｝〗”’…‥・％,.;:!?)]}%"));
const LEADING_PUNCT = new Set(Array.from("（《「『【〈〔［｛〖“‘([{"));
const FULLWIDTH_PUNCT = /[\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/u;
const FALLBACK_CJK_SEGMENT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{P}\p{S}]|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{P}\p{S}]+/gu;
let segmenterCache;
function getSegmenter() {
    if (segmenterCache !== undefined)
        return segmenterCache;
    segmenterCache = null;
    try {
        const intl = globalThis.Intl;
        if (intl && typeof intl.Segmenter === "function") {
            segmenterCache = new intl.Segmenter("zh", { granularity: "word" });
        }
    }
    catch {
        segmenterCache = null;
    }
    return segmenterCache;
}
/** True when the text contains Han, Hiragana or Katakana characters. */
export function isCjkText(text) {
    return CJK_TEST.test(text);
}
function makePiece(text, index, startsOpen, endsPunct) {
    const core = (text.match(CJK_CHAR_GLOBAL) ?? []).length;
    const stripped = text.replace(PUNCT_CHARS, "");
    const pure = stripped.length > 0 && (stripped.match(CJK_CHAR_GLOBAL) ?? []).length === stripped.length;
    return { text, index, core, cjk: core > 0, pure, endsPunct, startsOpen };
}
function joinPieces(a, b) {
    return makePiece(a.text + b.text, a.index, a.startsOpen, b.endsPunct);
}
function rawCjkSegments(chunk) {
    const segmenter = getSegmenter();
    if (segmenter) {
        try {
            const out = [];
            for (const s of segmenter.segment(chunk))
                out.push({ text: s.segment, index: s.index });
            if (out.length > 0)
                return out;
        }
        catch {
            // Fall through to the deterministic fallback.
        }
    }
    const out = [];
    for (const m of chunk.matchAll(FALLBACK_CJK_SEGMENT))
        out.push({ text: m[0], index: m.index ?? 0 });
    return out;
}
function everyChar(text, set) {
    const chars = Array.from(text);
    return chars.length > 0 && chars.every(c => set.has(c));
}
/** Attaches closing punctuation to the previous piece and opening punctuation to the next one (kinsoku). */
function attachPunctuation(segments) {
    const pieces = [];
    let lead = "";
    let leadIndex = 0;
    for (const seg of segments) {
        if (!seg.text)
            continue;
        if (everyChar(seg.text, LEADING_PUNCT)) {
            if (!lead)
                leadIndex = seg.index;
            lead += seg.text;
            continue;
        }
        if (PUNCT_ONLY.test(seg.text)) {
            if (lead) {
                lead += seg.text;
                continue;
            }
            const last = pieces[pieces.length - 1];
            if (last) {
                pieces[pieces.length - 1] = makePiece(last.text + seg.text, last.index, last.startsOpen, true);
                continue;
            }
            leadIndex = seg.index;
            lead = seg.text;
            continue;
        }
        pieces.push(makePiece(lead + seg.text, lead ? leadIndex : seg.index, Boolean(lead), false));
        lead = "";
    }
    if (lead) {
        const last = pieces[pieces.length - 1];
        if (last)
            pieces[pieces.length - 1] = makePiece(last.text + lead, last.index, last.startsOpen, true);
        else
            pieces.push(makePiece(lead, leadIndex, false, true));
    }
    return pieces;
}
const isSinglePiece = (p) => p.cjk && p.pure && p.core === 1;
/** Groups lone CJK characters into natural 2–3 character tokens without crossing punctuation. */
function mergeTinyPieces(pieces) {
    // Phase A: runs of consecutive single-character pieces become balanced 2–3 character groups.
    const grouped = [];
    for (let i = 0; i < pieces.length;) {
        const p = pieces[i];
        if (isSinglePiece(p)) {
            let j = i;
            while (j + 1 < pieces.length && isSinglePiece(pieces[j + 1]) && !pieces[j].endsPunct && !pieces[j + 1].startsOpen)
                j++;
            const len = j - i + 1;
            if (len >= 2) {
                const groups = Math.ceil(len / 3);
                const base = Math.floor(len / groups);
                let extra = len % groups;
                let k = i;
                for (let g = 0; g < groups; g++) {
                    const size = base + (extra > 0 ? 1 : 0);
                    if (extra > 0)
                        extra--;
                    let acc = pieces[k];
                    for (let m = 1; m < size; m++)
                        acc = joinPieces(acc, pieces[k + m]);
                    grouped.push(acc);
                    k += size;
                }
                i = j + 1;
                continue;
            }
        }
        grouped.push(p);
        i++;
    }
    // Phase B: a remaining lone character joins its shorter pure-CJK neighbour (<= 3 chars total).
    const out = [];
    for (let k = 0; k < grouped.length; k++) {
        const p = grouped[k];
        if (isSinglePiece(p)) {
            const prev = out[out.length - 1];
            if (prev && prev.cjk && prev.pure && prev.core <= 2 && !prev.endsPunct && !p.startsOpen) {
                out[out.length - 1] = joinPieces(prev, p);
                continue;
            }
            const next = grouped[k + 1];
            if (next && next.cjk && next.pure && next.core <= 2 && !p.endsPunct && !next.startsOpen) {
                grouped[k + 1] = joinPieces(p, next);
                continue;
            }
        }
        out.push(p);
    }
    return out;
}
/**
 * Bilingual tokenizer. Latin runs split on whitespace (punctuation stays attached: `"rhythm."`).
 * CJK runs use a cached `Intl.Segmenter("zh", { granularity: "word" })` (deterministic fallback
 * when unavailable), attach closing punctuation to the previous token and opening punctuation to
 * the next, then group lone characters into natural 2–3 character tokens.
 */
export function tokenizeContentText(text) {
    const source = String(text ?? "");
    const tokens = [];
    for (const m of source.matchAll(/\S+/gu)) {
        const chunk = m[0];
        const start = m.index ?? 0;
        if (!CJK_TEST.test(chunk)) {
            tokens.push({ text: chunk, start, end: start + chunk.length, isCjk: false });
            continue;
        }
        const pieces = mergeTinyPieces(attachPunctuation(rawCjkSegments(chunk)));
        for (const piece of pieces) {
            const s = start + piece.index;
            tokens.push({ text: piece.text, start: s, end: s + piece.text.length, isCjk: piece.cjk });
        }
    }
    return tokens;
}
/** Matching key: NFKC, lowercased, trimmed, outer punctuation stripped (raw lowercase when only punctuation). */
export function normalizeWordKey(text) {
    let t = String(text ?? "");
    try {
        t = t.normalize("NFKC");
    }
    catch {
        // Keep the raw string.
    }
    t = t.replace(/[\u2018\u2019\u02BC]/gu, "'").replace(/\s+/gu, " ").toLowerCase().trim();
    const stripped = t.replace(/^[\p{P}\s]+/u, "").replace(/[\p{P}\s]+$/u, "");
    return stripped || t;
}
/** Proportional synthetic advance: fontSize × 0.54 Latin, × 1.0 CJK, × 0.28 whitespace. */
export function estimateTextWidth(text, fontSize) {
    const size = finite(fontSize, 16) > 0 ? finite(fontSize, 16) : 16;
    let w = 0;
    for (const ch of Array.from(String(text ?? ""))) {
        if (/\s/u.test(ch))
            w += size * SYNTHETIC_ADVANCE.space;
        else if (CJK_TEST.test(ch) || FULLWIDTH_PUNCT.test(ch))
            w += size * SYNTHETIC_ADVANCE.cjk;
        else
            w += size * SYNTHETIC_ADVANCE.latin;
    }
    return w;
}
function attr(el, name) {
    if (!el)
        return null;
    try {
        const v = el.getAttribute?.(name);
        return v === undefined ? null : v;
    }
    catch {
        return null;
    }
}
function tagOf(el) {
    return String(el?.tagName ?? "").toUpperCase();
}
function classTokens(el) {
    const cls = attr(el, "class");
    return cls ? cls.split(/\s+/u).filter(Boolean) : [];
}
function hasClass(el, cls) {
    return classTokens(el).includes(cls);
}
function childNodesOf(node) {
    if (!node)
        return [];
    try {
        return Array.from(node.childNodes ?? []);
    }
    catch {
        return [];
    }
}
function childElementsOf(node) {
    if (!node)
        return [];
    const kids = node.children;
    if (kids && typeof kids.length === "number") {
        try {
            return Array.from(kids);
        }
        catch {
            // fall through
        }
    }
    return childNodesOf(node).filter(n => n.nodeType === ELEMENT_NODE);
}
function parentElementOf(node) {
    if (!node)
        return null;
    const p = node.parentElement ?? null;
    if (p)
        return p;
    const pn = node.parentNode;
    return pn && pn.nodeType === ELEMENT_NODE ? pn : null;
}
function descendantsOf(el, limit = 20000) {
    const out = [];
    const stack = childElementsOf(el).reverse();
    while (stack.length > 0 && out.length < limit) {
        const n = stack.pop();
        out.push(n);
        const kids = childElementsOf(n);
        for (let i = kids.length - 1; i >= 0; i--)
            stack.push(kids[i]);
    }
    return out;
}
function viewOf(node) {
    const doc = node?.ownerDocument;
    const view = doc?.defaultView;
    if (view)
        return view;
    if (typeof window !== "undefined")
        return window;
    return null;
}
function readRect(el) {
    if (!el || typeof el.getBoundingClientRect !== "function")
        return null;
    try {
        return toContentRect(el.getBoundingClientRect());
    }
    catch {
        return null;
    }
}
function textData(node) {
    const data = node.data ?? node.nodeValue ?? node.textContent ?? "";
    return typeof data === "string" ? data : String(data);
}
function readCss(style, name) {
    if (!style)
        return "";
    try {
        const v = style.getPropertyValue?.(name);
        if (typeof v === "string" && v.trim())
            return v.trim();
    }
    catch {
        // ignore
    }
    const camel = name.replace(/-([a-z])/gu, (_m, c) => c.toUpperCase());
    const v2 = style[camel];
    return typeof v2 === "string" ? v2.trim() : "";
}
class StyleReader {
    view;
    cache = new Map();
    constructor(view) {
        this.view = view;
    }
    get(el) {
        if (this.cache.has(el))
            return this.cache.get(el) ?? null;
        let cs = null;
        try {
            if (this.view && typeof this.view.getComputedStyle === "function")
                cs = this.view.getComputedStyle(el) ?? null;
        }
        catch {
            cs = null;
        }
        this.cache.set(el, cs);
        return cs;
    }
    prop(el, name) {
        return el ? readCss(this.get(el), name) : "";
    }
    /** First non-empty value walking up ancestors (emulates inheritance in mock DOMs). */
    inherited(el, name, depth = 32) {
        let n = el;
        for (let i = 0; n && i < depth; i++, n = parentElementOf(n)) {
            const v = this.prop(n, name);
            if (v)
                return v;
        }
        return "";
    }
    pseudo(el, pseudo, name) {
        if (!el || !this.view || typeof this.view.getComputedStyle !== "function")
            return "";
        try {
            return readCss(this.view.getComputedStyle(el, pseudo), name);
        }
        catch {
            return "";
        }
    }
}
function parsePx(value) {
    const n = Number.parseFloat(value);
    return Number.isFinite(n) ? n : Number.NaN;
}
function parseLineHeight(value, fontSize) {
    const v = value.trim();
    if (!v)
        return fontSize * SYNTHETIC_LINE_HEIGHT_RATIO;
    if (v === "normal")
        return fontSize * 1.2;
    const n = Number.parseFloat(v);
    if (!Number.isFinite(n) || n <= 0)
        return fontSize * SYNTHETIC_LINE_HEIGHT_RATIO;
    if (v.endsWith("%"))
        return (fontSize * n) / 100;
    if (/^[\d.]+$/u.test(v))
        return fontSize * n;
    if (v.endsWith("em"))
        return fontSize * n;
    return n;
}
// ---------------------------------------------------------------------------------------------
// Block & rich classification
// ---------------------------------------------------------------------------------------------
const BLOCK_TYPE_MAP = {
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
};
const MARKER_TYPES = new Set(["bulletListItem", "numberedListItem", "checkListItem", "quote"]);
const RICH_CONTENT_TYPES = {
    image: "image",
    video: "video",
    audio: "audio",
    file: "file",
    codeBlock: "codeBlock",
    table: "table",
};
const RICH_TAGS = {
    FIGURE: "figure",
    TABLE: "table",
    PRE: "codeBlock",
    IMG: "image",
    VIDEO: "video",
    AUDIO: "audio",
    IFRAME: "embed",
};
const SKIP_TAGS = new Set(["STYLE", "SCRIPT", "TEMPLATE", "NOSCRIPT"]);
const SKIP_CLASSES = new Set([
    "bn-side-menu",
    "bn-formatting-toolbar",
    "bn-suggestion-menu",
    "one-block-format-pill",
    "one-format-pills",
    "ProseMirror-separator",
    "ProseMirror-trailingBreak",
]);
const LIST_ANCHOR_TAGS = new Set(["LI", "BLOCKQUOTE", "DT", "DD"]);
const GENERIC_ANCHOR_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "P", "FIGCAPTION"]);
const LEVEL_TAGS = new Set([
    "P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "SECTION", "ARTICLE", "UL", "OL",
    "DT", "DD", "FIGCAPTION", "TR", "TD", "TH", "HEADER", "FOOTER", "MAIN", "ASIDE", "NAV", "ADDRESS",
]);
function toBlockType(value) {
    if (!value)
        return null;
    return BLOCK_TYPE_MAP[value] ?? "other";
}
function richKindOf(el) {
    const ct = attr(el, "data-content-type");
    if (ct && RICH_CONTENT_TYPES[ct])
        return RICH_CONTENT_TYPES[ct];
    const kind = RICH_TAGS[tagOf(el)];
    if (!kind)
        return null;
    if (kind === "image" && hasClass(el, "ProseMirror-separator"))
        return null;
    return kind;
}
function isStrongAnchor(el) {
    if (attr(el, "data-voice-block-id") !== null)
        return true;
    const nodeType = attr(el, "data-node-type");
    return nodeType === "blockOuter" || nodeType === "blockContainer";
}
function isCheckboxInput(el) {
    return tagOf(el) === "INPUT" && (attr(el, "type") ?? "").toLowerCase() === "checkbox";
}
/** Finds a descendant without entering nested blocks (block groups or other block anchors). */
function findOwn(el, predicate, maxDepth = 8) {
    if (!el)
        return null;
    const visit = (node, depth) => {
        if (depth > maxDepth)
            return null;
        for (const child of childElementsOf(node)) {
            if (attr(child, "data-node-type") === "blockGroup")
                continue;
            if (attr(child, "data-node-type") === "blockOuter" || attr(child, "data-voice-block-id") !== null)
                continue;
            if (predicate(child))
                return child;
            const hit = visit(child, depth + 1);
            if (hit)
                return hit;
        }
        return null;
    };
    return visit(el, 0);
}
function findContentTypeEl(anchor) {
    if (attr(anchor, "data-content-type") !== null)
        return anchor;
    for (const child of childElementsOf(anchor)) {
        if (attr(child, "data-content-type") !== null)
            return child;
        if (attr(child, "data-node-type") === "blockContainer") {
            for (const grand of childElementsOf(child)) {
                if (attr(grand, "data-content-type") !== null)
                    return grand;
            }
        }
    }
    return null;
}
function tagBlockType(el) {
    const tag = tagOf(el);
    if (/^H[1-6]$/u.test(tag))
        return "heading";
    if (tag === "BLOCKQUOTE")
        return "quote";
    if (tag === "P" || tag === "FIGCAPTION")
        return "paragraph";
    if (tag === "PRE")
        return "codeBlock";
    if (tag === "LI") {
        const parent = parentElementOf(el);
        const isCheck = attr(el, "data-checked") !== null ||
            attr(parent, "data-list") === "check" ||
            hasClass(parent, "contains-task-list") ||
            hasClass(el, "task-list-item") ||
            Boolean(findOwn(el, isCheckboxInput, 3));
        if (isCheck)
            return "checkListItem";
        if (tagOf(parent) === "OL")
            return "numberedListItem";
        return "bulletListItem";
    }
    return null;
}
function headingLevelOf(...values) {
    for (const v of values) {
        if (v === null || v === undefined || v === "")
            continue;
        const n = typeof v === "number" ? v : Number.parseInt(String(v), 10);
        if (Number.isFinite(n))
            return n >= 3 ? 3 : 2;
    }
    return 2;
}
function emptyExtraction() {
    return { words: [], markers: [], rich: [], bounds: { x: 0, y: 0, w: 0, h: 0 } };
}
function promoteContainer(ctx, el) {
    if (attr(el, "data-node-type") === "blockContainer" && el !== ctx.root) {
        const parent = parentElementOf(el);
        if (parent && attr(parent, "data-node-type") === "blockOuter")
            return parent;
    }
    return el;
}
/** Nearest semantic block anchor between `start` and the root (inclusive), or null. */
function findAnchor(ctx, start) {
    let ctEl = null;
    let listEl = null;
    let genericEl = null;
    for (let n = start, depth = 0; n && depth < 64; n = parentElementOf(n), depth++) {
        if (isStrongAnchor(n))
            return promoteContainer(ctx, n);
        if (!ctEl && attr(n, "data-content-type") !== null)
            ctEl = n;
        const tag = tagOf(n);
        if (!listEl && LIST_ANCHOR_TAGS.has(tag))
            listEl = n;
        if (!genericEl && GENERIC_ANCHOR_TAGS.has(tag))
            genericEl = n;
        if (n === ctx.root)
            break;
    }
    return ctEl ?? listEl ?? genericEl;
}
function peekType(ctx, anchor) {
    const known = ctx.blocksByAnchor.get(anchor);
    if (known)
        return known.type;
    const contentEl = findContentTypeEl(anchor) ?? anchor;
    const id = attr(anchor, "data-voice-block-id") || attr(anchor, "data-id") || "";
    const meta = id ? ctx.metaById.get(id) : undefined;
    return (toBlockType(attr(anchor, "data-voice-block-type")) ??
        toBlockType(attr(contentEl, "data-content-type")) ??
        (meta ? toBlockType(meta.type) : null) ??
        tagBlockType(anchor));
}
function blockForAnchor(ctx, anchor) {
    const cached = ctx.blocksByAnchor.get(anchor);
    if (cached)
        return cached;
    const contentEl = findContentTypeEl(anchor) ?? anchor;
    const containerChild = childElementsOf(anchor).find(c => attr(c, "data-node-type") === "blockContainer") ?? null;
    const explicitId = attr(anchor, "data-voice-block-id") || attr(anchor, "data-id") || attr(containerChild, "data-id") || "";
    const ordinal = ctx.ordinal++;
    const meta = (explicitId ? ctx.metaById.get(explicitId) : undefined) ?? (!explicitId ? ctx.meta[ordinal] : undefined);
    const type = toBlockType(attr(anchor, "data-voice-block-type")) ??
        toBlockType(attr(contentEl, "data-content-type")) ??
        (meta ? toBlockType(meta.type) : null) ??
        tagBlockType(anchor) ??
        "paragraph";
    const block = {
        anchorEl: anchor,
        contentEl,
        id: explicitId || meta?.id || `block-${ordinal}`,
        type,
        ordinal,
    };
    if (type === "heading") {
        const tagLevel = /^H([1-6])$/u.exec(tagOf(anchor))?.[1] ?? /^H([1-6])$/u.exec(tagOf(findOwn(contentEl, n => /^H[1-6]$/u.test(tagOf(n)), 2)))?.[1];
        block.level = headingLevelOf(attr(contentEl, "data-level"), attr(anchor, "data-level"), meta?.level, tagLevel);
    }
    if (type === "checkListItem") {
        const input = findOwn(contentEl, isCheckboxInput, 4) ?? findOwn(anchor, isCheckboxInput, 5);
        const inputChecked = input ? Boolean(input.checked) || attr(input, "checked") !== null : false;
        block.checked =
            attr(contentEl, "data-checked") === "true" ||
                attr(anchor, "data-checked") === "true" ||
                attr(anchor, "aria-checked") === "true" ||
                inputChecked ||
                Boolean(meta?.checked);
    }
    ctx.blocksByAnchor.set(anchor, block);
    ctx.blockOrder.push(block);
    return block;
}
function rootBlockOf(ctx) {
    if (ctx.rootBlock)
        return ctx.rootBlock;
    const root = ctx.root;
    // A root nested inside a block (e.g. a cloned inline-content node) borrows that block's identity.
    for (let n = root ? parentElementOf(root) : null, i = 0; n && i < 8; n = parentElementOf(n), i++) {
        if (isStrongAnchor(n)) {
            ctx.rootBlock = blockForAnchor(ctx, promoteContainer(ctx, n));
            return ctx.rootBlock;
        }
    }
    const type = toBlockType(attr(root, "data-voice-block-type")) ?? toBlockType(attr(root, "data-content-type")) ?? "paragraph";
    const block = {
        anchorEl: root,
        contentEl: root,
        id: attr(root, "data-voice-block-id") || attr(root, "data-id") || "root",
        type,
        ordinal: ctx.ordinal++,
    };
    if (type === "heading")
        block.level = headingLevelOf(attr(root, "data-level"));
    ctx.rootBlock = block;
    ctx.blockOrder.push(block);
    return block;
}
function resolveBlock(ctx, parent) {
    if (parent) {
        const cached = ctx.blockByParent.get(parent);
        if (cached)
            return cached;
    }
    const anchor = findAnchor(ctx, parent);
    const block = anchor ? blockForAnchor(ctx, anchor) : rootBlockOf(ctx);
    if (parent)
        ctx.blockByParent.set(parent, block);
    return block;
}
function nearestLevelEl(ctx, el) {
    if (!el)
        return null;
    if (ctx.levelByEl.has(el))
        return ctx.levelByEl.get(el) ?? null;
    let found = null;
    for (let n = el, depth = 0; n && depth < 64; n = parentElementOf(n), depth++) {
        if (LEVEL_TAGS.has(tagOf(n)) || n === ctx.root) {
            found = n;
            break;
        }
    }
    ctx.levelByEl.set(el, found);
    return found;
}
function isSkipped(ctx, el) {
    if (SKIP_TAGS.has(tagOf(el)))
        return true;
    if (attr(el, "aria-hidden") === "true")
        return true;
    if (attr(el, "hidden") !== null)
        return true;
    for (const cls of classTokens(el))
        if (SKIP_CLASSES.has(cls))
            return true;
    return ctx.styles.prop(el, "display") === "none";
}
function isHiddenRoot(ctx, root) {
    if (attr(root, "hidden") !== null)
        return true;
    if (root.hidden === true)
        return true;
    return ctx.styles.prop(root, "display") === "none";
}
function registerMarkerAnchor(ctx, el) {
    const candidate = isStrongAnchor(el) || attr(el, "data-content-type") !== null || LIST_ANCHOR_TAGS.has(tagOf(el));
    if (!candidate)
        return;
    const anchor = findAnchor(ctx, el);
    if (!anchor || ctx.blocksByAnchor.has(anchor))
        return;
    const type = peekType(ctx, anchor);
    if (type && MARKER_TYPES.has(type))
        blockForAnchor(ctx, anchor);
}
function collectItems(ctx, root) {
    const items = [];
    const rootRich = richKindOf(root);
    if (rootRich) {
        items.push({ kind: "rich", el: root, richKind: rootRich });
        return items;
    }
    let run = null;
    let pendingBreak = false;
    const visit = (node, depth) => {
        if (depth > 256)
            return;
        for (const child of childNodesOf(node)) {
            const nodeType = child.nodeType;
            if (nodeType === TEXT_NODE) {
                const data = textData(child);
                if (!data)
                    continue;
                const parent = parentElementOf(child) ?? node;
                const whitespaceOnly = !/\S/u.test(data);
                const block = resolveBlock(ctx, parent);
                if (whitespaceOnly && (!run || run.block !== block))
                    continue;
                const levelEl = nearestLevelEl(ctx, parent);
                if (!run || run.block !== block) {
                    run = { kind: "text", block, segs: [], text: "", lastLevelEl: levelEl };
                    items.push(run);
                }
                else if (pendingBreak || run.lastLevelEl !== levelEl) {
                    run.text += "\n";
                }
                pendingBreak = false;
                run.lastLevelEl = levelEl;
                run.segs.push({ node: child, start: run.text.length, length: data.length });
                run.text += data;
            }
            else if (nodeType === ELEMENT_NODE) {
                const el = child;
                if (isSkipped(ctx, el))
                    continue;
                if (tagOf(el) === "BR") {
                    pendingBreak = true;
                    continue;
                }
                const richKind = richKindOf(el);
                if (richKind) {
                    items.push({ kind: "rich", el, richKind });
                    run = null;
                    continue;
                }
                registerMarkerAnchor(ctx, el);
                visit(el, depth + 1);
            }
        }
    };
    registerMarkerAnchor(ctx, root);
    visit(root, 0);
    return items;
}
function typographyDefaults(block, base) {
    const baseSize = base?.fontSize ?? 16;
    if (block?.type === "heading")
        return { fontSize: baseSize * (block.level === 3 ? 1.25 : 1.5), weight: "600" };
    return { fontSize: baseSize, weight: base?.fontWeight ?? "400" };
}
function composeFont(t) {
    return `${t.fontStyle} ${t.fontWeight} ${r2(t.fontSize)}px / ${r2(t.lineHeight)}px ${t.fontFamily || "sans-serif"}`;
}
function decorationOf(ctx, el, stop) {
    for (let n = el, depth = 0; n && depth < 24; n = parentElementOf(n), depth++) {
        const raw = ctx.styles.prop(n, "text-decoration-line") || ctx.styles.prop(n, "text-decoration");
        const line = raw.split(/\s+/u).filter(part => /^(underline|overline|line-through|blink)$/u.test(part));
        if (line.length > 0)
            return line.join(" ");
        if (n === stop || n === ctx.root)
            break;
    }
    return "none";
}
function typographyFor(ctx, el, block) {
    if (el) {
        const cached = ctx.typoCache.get(el);
        if (cached)
            return cached;
    }
    const s = ctx.styles;
    const defaults = typographyDefaults(block, el ? null : ctx.rootTypo);
    let fontSize = el ? parsePx(s.inherited(el, "font-size")) : Number.NaN;
    if (!(fontSize > 0))
        fontSize = defaults.fontSize;
    const lineHeight = el ? parseLineHeight(s.inherited(el, "line-height"), fontSize) : fontSize * SYNTHETIC_LINE_HEIGHT_RATIO;
    const wordSpacing = el ? s.inherited(el, "word-spacing") : "";
    const fontVariantLigatures = el ? s.inherited(el, "font-variant-ligatures") : "";
    const partial = {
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
    };
    const computedFont = el ? s.prop(el, "font") : "";
    const typo = { font: computedFont || composeFont(partial), ...partial };
    if (el)
        ctx.typoCache.set(el, typo);
    return typo;
}
function locateSeg(segs, offset, isEnd, hint) {
    for (let i = Math.max(0, hint); i < segs.length; i++) {
        const seg = segs[i];
        const end = seg.start + seg.length;
        if (isEnd ? offset > seg.start && offset <= end : offset >= seg.start && offset < end)
            return i;
    }
    for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        const end = seg.start + seg.length;
        if (isEnd ? offset > seg.start && offset <= end : offset >= seg.start && offset < end)
            return i;
    }
    return -1;
}
function measureRange(range, startNode, startOffset, endNode, endOffset, stage) {
    if (!range)
        return [];
    try {
        range.setStart(startNode, startOffset);
        range.setEnd(endNode, endOffset);
        const list = typeof range.getClientRects === "function" ? range.getClientRects() : null;
        const rects = Array.from((list ?? []))
            .map(r => toContentRect(r))
            .filter(positive);
        if (rects.length === 0 && typeof range.getBoundingClientRect === "function") {
            const box = toContentRect(range.getBoundingClientRect());
            if (positive(box))
                rects.push(box);
        }
        return rects.map(r => ({ x: r.x - stage.x, y: r.y - stage.y, w: r.w, h: r.h }));
    }
    catch {
        return [];
    }
}
/**
 * Splits a token whose measured rects sit on two or more lines into one piece per line, measured
 * code point by code point. Returns null for a token on one line, and for coarse geometry (when a
 * single character reports the same rect list as the whole token), so mock layouts never split.
 */
function splitWrappedToken(range, run, tok, measured, stage) {
    if (!range || measured.length < 2)
        return null;
    const first = measured[0];
    const onFirstLine = (r) => Math.abs(r.y + r.h / 2 - (first.y + first.h / 2)) <= Math.max(first.h, r.h) / 2;
    if (measured.every(onFirstLine))
        return null;
    const signature = rectSignature(measured);
    const pieces = [];
    let hint = 0;
    for (let offset = tok.start; offset < tok.end;) {
        const cp = run.text.codePointAt(offset) ?? 0;
        const next = Math.min(tok.end, offset + (cp > 0xffff ? 2 : 1));
        const si = locateSeg(run.segs, offset, false, hint);
        const ei = locateSeg(run.segs, next, true, hint);
        if (si >= 0)
            hint = si;
        const rects = si >= 0 && ei >= 0 ? measureRange(range, run.segs[si].node, offset - run.segs[si].start, run.segs[ei].node, next - run.segs[ei].start, stage) : [];
        if (rects.length > 1 && rectSignature(rects) === signature)
            return null;
        const r = rects[0];
        const last = pieces[pieces.length - 1];
        if (!r) {
            // An unmeasurable character (zero width) stays with its neighbours.
            if (last)
                last.end = next;
            else
                pieces.push({ start: offset, end: next, measured: [], cy: 0, h: 0 });
        }
        else if (last && last.measured.length === 0) {
            last.end = next;
            last.measured.push(r);
            last.cy = r.y + r.h / 2;
            last.h = r.h;
        }
        else if (!last || Math.abs(r.y + r.h / 2 - last.cy) > Math.max(r.h, last.h) / 2) {
            pieces.push({ start: offset, end: next, measured: [r], cy: r.y + r.h / 2, h: r.h });
        }
        else {
            last.end = next;
            last.measured.push(r);
        }
        offset = next;
    }
    if (pieces.length < 2 || pieces.some(p => p.measured.length === 0 || !run.text.slice(p.start, p.end).trim()))
        return null;
    return pieces.map(p => ({ start: p.start, end: p.end, measured: [unionRects(p.measured)] }));
}
function rectSignature(rects) {
    return rects.map(r => `${r2(r.x)},${r2(r.y)},${r2(r.w)},${r2(r.h)}`).join("|");
}
/** First rect, unioned with further rects on the same visual line (cross-element tokens). */
function primaryRect(rects) {
    const first = rects[0];
    const cy = first.y + first.h * 0.5;
    const sameLine = rects.filter(r => Math.abs(r.y + r.h * 0.5 - cy) <= Math.max(first.h, r.h) * 0.5);
    return unionRects(sameLine);
}
/**
 * Coarse geometry (mock ranges that return whole line boxes for every token): distributes the
 * tokens that share one identical rect list across those line boxes, proportionally by width.
 */
function distributeAcrossLines(group, lines) {
    const spanStart = group[0].start;
    const span = Math.max(1, group[group.length - 1].end - spanStart);
    const perLine = new Map();
    for (const word of group) {
        const center = (word.start + word.end) * 0.5 - spanStart;
        const idx = clamp(Math.floor((center / span) * lines.length), 0, lines.length - 1);
        const list = perLine.get(idx) ?? [];
        list.push(word);
        perLine.set(idx, list);
    }
    for (const [idx, words] of perLine) {
        const line = lines[idx];
        const widths = words.map(w => estimateTextWidth(w.text, w.typography.fontSize));
        const gaps = words.map((w, k) => k === 0 ? 0 : /\s/u.test(w.runText.slice(words[k - 1].end, w.start)) ? w.typography.fontSize * SYNTHETIC_ADVANCE.space : 0);
        const total = widths.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);
        const scale = total > 0 ? line.w / total : 1;
        let x = line.x;
        words.forEach((word, k) => {
            x += gaps[k] * scale;
            const w = widths[k] * scale;
            word.rect = { x, y: line.y, w, h: line.h };
            x += w;
        });
    }
}
function resolveMeasuredRun(words) {
    let anyMeasured = false;
    for (let i = 0; i < words.length;) {
        const sig = rectSignature(words[i].measured);
        if (!sig) {
            i++;
            continue;
        }
        anyMeasured = true;
        let j = i;
        while (j + 1 < words.length && rectSignature(words[j + 1].measured) === sig)
            j++;
        if (j === i)
            words[i].rect = primaryRect(words[i].measured);
        else
            distributeAcrossLines(words.slice(i, j + 1), words[i].measured);
        i = j + 1;
    }
    if (!anyMeasured)
        return false;
    // Interpolate the rare unmeasured token from its measured neighbours.
    for (let i = 0; i < words.length; i++) {
        const word = words[i];
        if (word.rect)
            continue;
        const fs = word.typography.fontSize;
        const w = estimateTextWidth(word.text, fs);
        let prev = null;
        for (let k = i - 1; k >= 0; k--)
            if (words[k].rect) {
                prev = words[k];
                break;
            }
        if (prev?.rect) {
            word.rect = { x: prev.rect.x + prev.rect.w + fs * SYNTHETIC_ADVANCE.space, y: prev.rect.y, w, h: prev.rect.h };
            continue;
        }
        let next = null;
        for (let k = i + 1; k < words.length; k++)
            if (words[k].rect) {
                next = words[k];
                break;
            }
        if (next?.rect)
            word.rect = { x: next.rect.x - fs * SYNTHETIC_ADVANCE.space - w, y: next.rect.y, w, h: next.rect.h };
    }
    return true;
}
/** Deterministic proportional layout: wraps tokens inside `area` at fontSize × 1.55 line height. */
function layoutSynthetic(words, area, indent) {
    const maxFs = Math.max(1, ...words.map(w => w.typography.fontSize));
    const lineH = maxFs * SYNTHETIC_LINE_HEIGHT_RATIO;
    const left = area.x + indent;
    const right = area.x + Math.max(area.w, indent + maxFs * 2);
    let x = left;
    let y = area.y;
    words.forEach((word, k) => {
        const fs = word.typography.fontSize;
        const w = estimateTextWidth(word.text, fs);
        const h = fs * 1.25;
        if (k > 0) {
            const between = word.runText.slice(words[k - 1].end, word.start);
            const breaks = (between.match(/\n/gu) ?? []).length;
            const gap = between.length > 0 ? fs * SYNTHETIC_ADVANCE.space : 0;
            if (breaks > 0) {
                y += lineH * Math.min(2, breaks);
                x = left;
            }
            else if (x + gap + w > right + 0.01 && x > left) {
                y += lineH;
                x = left;
            }
            else {
                x += gap;
            }
        }
        word.rect = { x, y: y + (lineH - h) * 0.5, w, h };
        x += w;
    });
    return y + lineH;
}
function syntheticIndent(type) {
    if (type === "bulletListItem" || type === "numberedListItem" || type === "checkListItem")
        return 24;
    if (type === "quote")
        return 14;
    return 0;
}
function relRect(ctx, el) {
    const r = readRect(el);
    if (!positive(r))
        return null;
    return { x: r.x - ctx.stage.x, y: r.y - ctx.stage.y, w: r.w, h: r.h };
}
function richDefaultHeight(kind, width) {
    switch (kind) {
        case "audio":
            return 54;
        case "file":
            return 56;
        case "table":
            return 120;
        case "codeBlock":
            return 96;
        default:
            return Math.min(320, Math.max(48, width * 0.5625));
    }
}
function borderRadiusOf(ctx, el) {
    const read = (n) => {
        if (!n)
            return "";
        const v = ctx.styles.prop(n, "border-radius") || ctx.styles.prop(n, "border-top-left-radius");
        return v;
    };
    const isZero = (v) => !v || /^0(px|%|em|rem)?(\s+0(px|%|em|rem)?)*$/u.test(v.trim());
    const own = read(el);
    if (!isZero(own))
        return own;
    const inner = findOwn(el, n => {
        const tag = tagOf(n);
        return tag === "IMG" || tag === "PRE" || tag === "TABLE" || tag === "VIDEO" || tag === "IFRAME" || hasClass(n, "bn-visual-media");
    }, 8);
    const innerRadius = read(inner);
    if (!isZero(innerRadius))
        return innerRadius;
    return own || "0px";
}
const MEDIA_TAGS = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "AUDIO", "PRE", "TABLE", "PICTURE", "SVG"]);
/**
 * The visible media box inside a rich block: the largest `<img>`, `<video>`, `<pre>`, `<table>` …
 * (or `.bn-visual-media` element) laid out inside the block. A block like BlockNote's image block
 * spans the whole column and its caption, while the picture itself is narrower; overlays that
 * should "hug the media" use this box. Falls back to the block box.
 */
function innerMediaOf(ctx, el, box, blockRadius) {
    const candidates = [el, ...descendantsOf(el, 600)].filter(n => {
        const tag = tagOf(n);
        if (tag === "SVG" && n !== el && hasSvgAncestor(n, el))
            return false;
        return MEDIA_TAGS.has(tag) || hasClass(n, "bn-visual-media");
    });
    let best = null;
    for (const node of candidates) {
        const r = relRect(ctx, node);
        if (!r)
            continue;
        const inside = r.x >= box.x - 1 && r.y >= box.y - 1 && r.x + r.w <= box.x + box.w + 1 && r.y + r.h <= box.y + box.h + 1;
        if (!inside)
            continue;
        if (!best || r.w * r.h > best.rect.w * best.rect.h + 0.5)
            best = { el: node, rect: r };
    }
    if (!best)
        return { rect: roundRect(box), radius: blockRadius };
    const own = ctx.styles.prop(best.el, "border-radius") || ctx.styles.prop(best.el, "border-top-left-radius");
    const zero = !own || /^0(px|%|em|rem)?(\s+0(px|%|em|rem)?)*$/u.test(own.trim());
    return { rect: roundRect(best.rect), radius: zero ? blockRadius : own };
}
const CLONE_STRIP_CLASSES = new Set(["bn-resize-handle", "bn-side-menu", "bn-formatting-toolbar", "bn-suggestion-menu"]);
const CLONE_STRIP_TAGS = new Set(["BUTTON", "SCRIPT", "TEMPLATE"]);
const CLONE_DISABLE_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA"]);
const CLONE_STRIP_ATTRS = ["id", "contenteditable", "tabindex", "draggable", "autofocus", "autoplay", "loading"];
function removeNode(node) {
    try {
        if (typeof node.remove === "function")
            node.remove();
        else
            node.parentNode?.removeChild(node);
    }
    catch {
        // ignore
    }
}
function hasSvgAncestor(node, stop) {
    for (let n = parentElementOf(node); n && n !== stop; n = parentElementOf(n))
        if (tagOf(n) === "SVG")
            return true;
    return tagOf(stop) === "SVG";
}
/** Sized, empty stand-in for an iframe so overlays never reload third-party embeds. */
function embedPlaceholder(doc, iframe) {
    if (!doc || typeof doc.createElement !== "function")
        return null;
    try {
        const placeholder = doc.createElement("div");
        placeholder.setAttribute("class", "one-ct-embed-placeholder");
        const w = attr(iframe, "width");
        const h = attr(iframe, "height");
        if (w)
            placeholder.style?.setProperty?.("width", /^\d+$/u.test(w) ? `${w}px` : w);
        if (h)
            placeholder.style?.setProperty?.("height", /^\d+$/u.test(h) ? `${h}px` : h);
        return placeholder;
    }
    catch {
        return null;
    }
}
/**
 * Inert, sanitized deep clone for a rich element: strips ids, contenteditable, focus/drag/autoplay
 * attributes, inline event handlers, resize handles and interactive controls; iframes become
 * sized placeholders (no reload); media never autoplays; the root ignores pointer and selection.
 */
export function sanitizeRichClone(el, rect) {
    let clone = null;
    try {
        clone = typeof el.cloneNode === "function" ? el.cloneNode(true) : null;
    }
    catch {
        clone = null;
    }
    if (!clone)
        return null;
    const doc = el.ownerDocument;
    if (tagOf(clone) === "IFRAME") {
        const placeholder = embedPlaceholder(doc, clone);
        if (!placeholder)
            return null;
        clone = placeholder;
    }
    for (const node of descendantsOf(clone)) {
        if (!node.parentNode)
            continue;
        const stripStyle = tagOf(node) === "STYLE" && !hasSvgAncestor(node, clone);
        if (stripStyle || CLONE_STRIP_TAGS.has(tagOf(node)) || classTokens(node).some(c => CLONE_STRIP_CLASSES.has(c))) {
            removeNode(node);
            continue;
        }
        if (CLONE_DISABLE_TAGS.has(tagOf(node))) {
            try {
                node.setAttribute("disabled", "");
            }
            catch {
                // ignore
            }
        }
        if (tagOf(node) === "IFRAME") {
            const placeholder = embedPlaceholder(doc, node);
            try {
                if (placeholder)
                    node.parentNode.replaceChild(placeholder, node);
                else
                    removeNode(node);
            }
            catch {
                removeNode(node);
            }
        }
    }
    for (const node of [clone, ...descendantsOf(clone)]) {
        for (const name of CLONE_STRIP_ATTRS) {
            try {
                node.removeAttribute?.(name);
            }
            catch {
                // ignore
            }
        }
        try {
            const attrs = Array.from((node.attributes ?? []));
            for (const a of attrs)
                if (/^on/iu.test(a.name))
                    node.removeAttribute(a.name);
        }
        catch {
            // ignore
        }
        const tag = tagOf(node);
        if (tag === "VIDEO" || tag === "AUDIO") {
            try {
                node.setAttribute("preload", "none");
            }
            catch {
                // ignore
            }
        }
    }
    try {
        clone.setAttribute("aria-hidden", "true");
        clone.setAttribute("inert", "");
        const style = clone.style;
        style?.setProperty?.("pointer-events", "none");
        style?.setProperty?.("user-select", "none");
        style?.setProperty?.("-webkit-user-select", "none");
        style?.setProperty?.("margin", "0");
        if (rect && rect.w > 0 && rect.h > 0) {
            style?.setProperty?.("box-sizing", "border-box");
            style?.setProperty?.("width", `${r2(rect.w)}px`);
            style?.setProperty?.("height", `${r2(rect.h)}px`);
        }
    }
    catch {
        // ignore
    }
    return clone;
}
function richIdentity(ctx, el, kind, ordinal) {
    let blockId = "";
    for (let n = el, depth = 0; n && depth < 32; n = parentElementOf(n), depth++) {
        const voiceId = attr(n, "data-voice-block-id");
        if (voiceId) {
            blockId = voiceId;
            break;
        }
        const nodeType = attr(n, "data-node-type");
        const dataId = attr(n, "data-id");
        if (dataId && (nodeType === "blockOuter" || nodeType === "blockContainer")) {
            blockId = dataId;
            break;
        }
        if (n === ctx.root)
            break;
    }
    if (blockId)
        return { matchKey: `id:${blockId}`, blockId };
    const mediaTags = new Set(["IMG", "VIDEO", "AUDIO", "IFRAME", "SOURCE", "EMBED"]);
    const media = mediaTags.has(tagOf(el)) && attr(el, "src") ? el : findOwn(el, n => mediaTags.has(tagOf(n)) && Boolean(attr(n, "src")), 10);
    const src = attr(media, "src");
    if (src)
        return { matchKey: `src:${src}`, blockId: "" };
    return { matchKey: `${kind}:${ordinal}`, blockId: "" };
}
function numberIndexFor(ctx, block) {
    const fromAttr = Number.parseInt(attr(block.contentEl, "data-index") ?? attr(block.anchorEl, "data-index") ?? "", 10);
    if (Number.isFinite(fromAttr))
        return fromAttr;
    const anchor = block.anchorEl;
    if (anchor && tagOf(anchor) === "LI") {
        const parent = parentElementOf(anchor);
        if (tagOf(parent) === "OL") {
            const start = Number.parseInt(attr(parent, "start") ?? "1", 10);
            const items = childElementsOf(parent).filter(c => tagOf(c) === "LI");
            const idx = items.indexOf(anchor);
            if (idx >= 0)
                return (Number.isFinite(start) ? start : 1) + idx;
        }
    }
    if (anchor) {
        const parent = parentElementOf(anchor);
        if (parent && parent !== anchor) {
            const siblings = childElementsOf(parent);
            const at = siblings.indexOf(anchor);
            if (at > 0) {
                let count = 0;
                for (let k = at - 1; k >= 0; k--) {
                    const sib = siblings[k];
                    if (peekType(ctx, sib) !== "numberedListItem")
                        break;
                    count++;
                    const sibContent = findContentTypeEl(sib) ?? sib;
                    const sibIndex = Number.parseInt(attr(sibContent, "data-index") ?? attr(sib, "data-index") ?? "", 10);
                    if (Number.isFinite(sibIndex))
                        return sibIndex + count;
                }
                if (count > 0 || peekType(ctx, siblings[at - 1]) !== null)
                    return count + 1;
            }
        }
    }
    // Fallback: consecutive numbered blocks in extraction order.
    const order = ctx.blockOrder;
    const at = order.indexOf(block);
    let count = 0;
    for (let k = at - 1; k >= 0 && order[k].type === "numberedListItem"; k--)
        count++;
    return count + 1;
}
function markerColor(ctx, el, fallback) {
    if (!el)
        return fallback;
    return ctx.styles.pseudo(el, "::before", "color") || ctx.styles.inherited(el, "color") || fallback;
}
function buildMarkers(ctx, firstWord, blockWords, prefix) {
    const markers = [];
    for (const block of ctx.blockOrder) {
        if (!MARKER_TYPES.has(block.type))
            continue;
        const first = firstWord.get(block);
        const contentEl = block.contentEl;
        const inline = contentEl ? findOwn(contentEl, n => hasClass(n, "bn-inline-content"), 4) : null;
        let w0 = first?.rect ?? relRect(ctx, inline);
        if (!w0) {
            const box = relRect(ctx, contentEl) ?? relRect(ctx, block.anchorEl);
            if (box)
                w0 = { x: box.x + 24, y: box.y, w: Math.max(0, box.w - 24), h: Math.min(box.h, 24) };
        }
        if (!w0)
            continue;
        const contentFs = parsePx(ctx.styles.inherited(contentEl, "font-size"));
        const fontSize = contentFs > 0 ? contentFs : first?.typography.fontSize ?? 16;
        const inkFallback = first?.typography.color ?? ctx.rootTypo?.color ?? "currentColor";
        const id = `${prefix}-m${markers.length}`;
        if (block.type === "bulletListItem") {
            markers.push({
                id,
                kind: "bullet",
                rect: roundRect({ x: Math.max(0, w0.x - 16), y: w0.y + w0.h * 0.5 - 2.5, w: 5, h: 5 }),
                blockId: block.id,
                label: "•",
                color: markerColor(ctx, contentEl, inkFallback),
                fontSize,
            });
        }
        else if (block.type === "numberedListItem") {
            const idx = numberIndexFor(ctx, block);
            markers.push({
                id,
                kind: "number",
                rect: roundRect({ x: Math.max(0, w0.x - 22), y: w0.y, w: 20, h: w0.h }),
                blockId: block.id,
                label: `${idx}.`,
                color: markerColor(ctx, contentEl, inkFallback),
                fontSize,
            });
        }
        else if (block.type === "checkListItem") {
            const input = contentEl ? findOwn(contentEl, isCheckboxInput, 4) : null;
            const box = relRect(ctx, input);
            const rect = box ?? { x: Math.max(0, w0.x - 22), y: w0.y + w0.h * 0.5 - 7, w: 14, h: 14 };
            const accent = ctx.styles.prop(input, "accent-color");
            markers.push({
                id,
                kind: "checkbox",
                rect: roundRect(rect),
                blockId: block.id,
                checked: Boolean(block.checked),
                color: (accent && accent !== "auto" ? accent : "") || ctx.styles.inherited(input ?? contentEl, "color") || inkFallback,
                fontSize,
            });
        }
        else if (block.type === "quote") {
            const quoteEl = (block.anchorEl && tagOf(block.anchorEl) === "BLOCKQUOTE" ? block.anchorEl : null) ??
                (contentEl ? findOwn(contentEl, n => tagOf(n) === "BLOCKQUOTE", 4) : null) ??
                contentEl;
            let q = relRect(ctx, quoteEl);
            if (!q) {
                const u = unionRects((blockWords.get(block) ?? []).map(w => w.rect));
                const base = positive(u) ? u : w0;
                q = { x: Math.max(0, base.x - 14), y: base.y, w: base.w + 14, h: base.h };
            }
            const borderWidth = parsePx(ctx.styles.prop(quoteEl, "border-left-width") || ctx.styles.prop(quoteEl, "border-inline-start-width"));
            const borderColor = ctx.styles.prop(quoteEl, "border-left-color") || ctx.styles.prop(quoteEl, "border-inline-start-color");
            markers.push({
                id,
                kind: "quote-rail",
                rect: roundRect({ x: q.x, y: q.y + 2, w: 2.5, h: Math.max(16, q.h - 4) }),
                blockId: block.id,
                color: (borderWidth > 0 && borderColor ? borderColor : "") || ctx.styles.inherited(quoteEl, "color") || inkFallback,
                fontSize,
            });
        }
    }
    return markers;
}
function assignLineIndices(words) {
    let line = -1;
    let lineCy = Number.NaN;
    let lineLh = 0;
    let lastBlock = null;
    for (const word of words) {
        const r = word.rect;
        const cy = r.y + r.h * 0.5;
        const lh = Math.max(word.typography.lineHeight, r.h);
        const sameLine = line >= 0 && word.block === lastBlock && Math.abs(cy - lineCy) <= 0.45 * Math.max(lh, lineLh);
        if (!sameLine) {
            line++;
            lineCy = cy;
            lineLh = lh;
        }
        lastBlock = word.block;
        word.lineIndex = line;
    }
}
/** 60fps sprite budget: coalesces consecutive same-line tokens into phrases until count <= maxWords. */
function groupForBudget(words, maxWords) {
    if (words.length <= maxWords)
        return words.map(w => ({ members: [w] }));
    const lines = [];
    for (const word of words) {
        const last = lines[lines.length - 1];
        if (last && last[0].lineIndex === word.lineIndex && last[0].run === word.run)
            last.push(word);
        else
            lines.push([word]);
    }
    const longest = Math.max(...lines.map(l => l.length));
    let size = Math.max(2, Math.ceil(words.length / maxWords));
    for (; size < longest; size++) {
        const count = lines.reduce((sum, l) => sum + Math.ceil(l.length / size), 0);
        if (count <= maxWords)
            break;
    }
    const groups = [];
    for (const l of lines) {
        for (let i = 0; i < l.length; i += size)
            groups.push({ members: l.slice(i, i + size) });
    }
    return groups;
}
function syntheticBlock(ctx, id, type, level, checked) {
    const block = { anchorEl: null, contentEl: null, id, type, ordinal: ctx.ordinal++ };
    if (type === "heading")
        block.level = level === 3 ? 3 : 2;
    if (type === "checkListItem")
        block.checked = Boolean(checked);
    ctx.blockOrder.push(block);
    return block;
}
function finalizeExtraction(ctx, rawWords, rich, maxWords, prefix, fallbackBounds) {
    const placed = rawWords.filter(w => w.rect);
    assignLineIndices(placed);
    const firstWord = new Map();
    const blockWords = new Map();
    for (const w of placed) {
        if (!firstWord.has(w.block))
            firstWord.set(w.block, w);
        const list = blockWords.get(w.block) ?? [];
        list.push(w);
        blockWords.set(w.block, list);
    }
    const markers = buildMarkers(ctx, firstWord, blockWords, prefix);
    const groups = groupForBudget(placed, maxWords);
    const words = groups.map((group, i) => {
        const first = group.members[0];
        const last = group.members[group.members.length - 1];
        const text = group.members.length === 1 ? first.text : first.runText.slice(first.start, last.end).replace(/\s+/gu, " ");
        const unit = {
            id: `${prefix}-w${i}`,
            text,
            norm: normalizeWordKey(text),
            rect: roundRect(group.members.length === 1 ? first.rect : unionRects(group.members.map(m => m.rect))),
            typography: first.typography,
            blockId: first.block.id,
            blockType: first.block.type,
            lineIndex: first.lineIndex,
            wordIndex: i,
            isCjk: group.members.some(m => m.isCjk),
        };
        if (first.block.type === "heading")
            unit.headingLevel = first.block.level === 3 ? 3 : 2;
        return unit;
    });
    const all = [...words.map(w => w.rect), ...markers.map(m => m.rect), ...rich.map(r => r.rect)];
    const union = unionRects(all);
    const bounds = union.w > 0 || union.h > 0 ? roundRect(union) : roundRect(fallbackBounds ?? union);
    return { words, markers, rich, bounds };
}
function synthesizeFallback(ctx, options, area, maxWords, prefix) {
    const sources = [];
    const fallbackText = typeof options.fallbackText === "string" ? options.fallbackText : "";
    if (fallbackText.trim()) {
        sources.push({ block: syntheticBlock(ctx, "fallback", "paragraph"), text: fallbackText });
    }
    else if (options.blocks && options.blocks.length > 0) {
        options.blocks.forEach((meta, i) => {
            if (!meta || !String(meta.text ?? "").trim())
                return;
            const type = toBlockType(meta.type) ?? "paragraph";
            sources.push({ block: syntheticBlock(ctx, meta.id || `block-${i}`, type, meta.level, meta.checked), text: String(meta.text) });
        });
    }
    if (sources.length === 0)
        return null;
    const rawWords = [];
    let cursorY = area.y;
    sources.forEach((src, runIndex) => {
        const typography = typographyFor(ctx, null, src.block);
        const words = tokenizeContentText(src.text).map(tok => ({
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
        }));
        if (words.length === 0)
            return;
        const bottom = layoutSynthetic(words, { x: area.x, y: cursorY, w: area.w }, syntheticIndent(src.block.type));
        cursorY = bottom + typography.fontSize * 0.5;
        rawWords.push(...words);
    });
    return finalizeExtraction(ctx, rawWords, [], maxWords, prefix, { x: area.x, y: area.y, w: area.w, h: cursorY - area.y });
}
/**
 * Extracts word, marker and rich units from `rootEl` in coordinates relative to `stageRect`
 * (a viewport rect; defaults to the root's own rect). Floating editor chrome, `[aria-hidden]`
 * descendants, `<style>`/`<script>` and `display: none` elements are skipped. A hidden or empty
 * root (or a null root during SSR) falls back to `options.fallbackText` (then `options.blocks`)
 * laid out synthetically.
 */
export function extractContentUnits(rootEl, stageRect, options = {}) {
    const maxWords = Number.isFinite(options.maxWords) && (options.maxWords ?? 0) >= 1 ? Math.floor(options.maxWords) : DEFAULT_MAX_WORDS;
    const prefix = options.idPrefix || "ct";
    const view = rootEl ? viewOf(rootEl) : null;
    const doc = rootEl?.ownerDocument ?? null;
    const rootBox = rootEl ? readRect(rootEl) : null;
    const stage = stageRect ? toContentRect(stageRect) : rootBox && positive(rootBox) ? rootBox : { x: 0, y: 0, w: 0, h: 0 };
    const metaById = new Map();
    for (const meta of options.blocks ?? [])
        if (meta?.id)
            metaById.set(meta.id, meta);
    const ctx = {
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
    };
    if (rootEl)
        ctx.rootTypo = typographyFor(ctx, rootEl, null);
    const rootRel = positive(rootBox) ? { x: rootBox.x - stage.x, y: rootBox.y - stage.y, w: rootBox.w, h: rootBox.h } : null;
    const flowX = rootRel?.x ?? 0;
    const flowY = rootRel?.y ?? 0;
    const flowW = rootRel?.w || stage.w || 560;
    const fallback = () => {
        const fresh = { ...ctx, blocksByAnchor: new Map(), blockByParent: new Map(), blockOrder: [], rootBlock: null, ordinal: 0 };
        return synthesizeFallback(fresh, options, { x: flowX, y: flowY, w: flowW }, maxWords, prefix) ?? emptyExtraction();
    };
    if (!rootEl)
        return fallback();
    if (isHiddenRoot(ctx, rootEl))
        return fallback();
    const items = collectItems(ctx, rootEl);
    let range = null;
    try {
        range = doc && typeof doc.createRange === "function" ? doc.createRange() : null;
    }
    catch {
        range = null;
    }
    const rawWords = [];
    const rich = [];
    const richOrdinals = new Map();
    let cursorY = flowY;
    let started = false;
    items.forEach((item, runIndex) => {
        if (item.kind === "rich") {
            const ordinal = richOrdinals.get(item.richKind) ?? 0;
            richOrdinals.set(item.richKind, ordinal + 1);
            let box = relRect(ctx, item.el);
            if (!box) {
                const attrW = Number.parseFloat(attr(item.el, "width") ?? "");
                const attrH = Number.parseFloat(attr(item.el, "height") ?? "");
                const w = Number.isFinite(attrW) && attrW > 0 ? Math.min(attrW, flowW) : flowW;
                const h = Number.isFinite(attrH) && attrH > 0
                    ? Number.isFinite(attrW) && attrW > 0
                        ? (attrH * w) / attrW
                        : attrH
                    : richDefaultHeight(item.richKind, w);
                box = { x: flowX, y: cursorY + (started ? 8 : 0), w, h };
            }
            cursorY = Math.max(cursorY, box.y + box.h + 8);
            started = true;
            const clone = sanitizeRichClone(item.el, box);
            if (!clone)
                return;
            const identity = richIdentity(ctx, item.el, item.richKind, ordinal);
            const borderRadius = borderRadiusOf(ctx, item.el);
            const media = innerMediaOf(ctx, item.el, box, borderRadius);
            rich.push({
                id: `${prefix}-r${rich.length}`,
                matchKey: identity.matchKey,
                kind: item.richKind,
                rect: roundRect(box),
                borderRadius,
                mediaRect: media.rect,
                mediaRadius: media.radius,
                blockId: identity.blockId,
                clone,
            });
            return;
        }
        const run = item;
        const tokens = tokenizeContentText(run.text);
        if (tokens.length === 0)
            return;
        let hintStart = 0;
        let hintEnd = 0;
        const words = [];
        for (const tok of tokens) {
            const si = locateSeg(run.segs, tok.start, false, hintStart);
            const ei = locateSeg(run.segs, tok.end, true, hintEnd);
            if (si < 0 || ei < 0)
                continue;
            hintStart = si;
            hintEnd = ei;
            const sSeg = run.segs[si];
            const eSeg = run.segs[ei];
            const parent = parentElementOf(sSeg.node);
            const typography = typographyFor(ctx, parent, run.block);
            const measured = measureRange(range, sSeg.node, tok.start - sSeg.start, eSeg.node, tok.end - eSeg.start, stage);
            // A token the browser broke across two lines (CJK clause, hyphenated word) becomes one unit
            // per line, so no sprite ever draws text running past the line end.
            const pieces = splitWrappedToken(range, run, tok, measured, stage) ?? [{ start: tok.start, end: tok.end, measured }];
            for (const piece of pieces) {
                const text = run.text.slice(piece.start, piece.end);
                // A wrapped token that spans two inline spans (e.g. fast-justify line decorations) must
                // read each piece's own span typography so letter-spacing and word-spacing stay exact.
                const psi = pieces.length > 1 ? locateSeg(run.segs, piece.start, false, si) : si;
                const pieceTypography = psi >= 0 && psi !== si ? typographyFor(ctx, parentElementOf(run.segs[psi].node), run.block) : typography;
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
                });
            }
        }
        if (words.length === 0)
            return;
        if (resolveMeasuredRun(words)) {
            const bottom = Math.max(...words.filter(w => w.rect).map(w => w.rect.y + w.rect.h));
            cursorY = Math.max(cursorY, bottom);
        }
        else {
            const anchor = run.block.anchorEl;
            const blockBox = anchor && anchor !== rootEl ? relRect(ctx, anchor) : null;
            const fs = words[0].typography.fontSize;
            const area = blockBox
                ? { x: blockBox.x, y: blockBox.y, w: blockBox.w }
                : { x: flowX, y: cursorY + (started ? fs * 0.5 : 0), w: flowW };
            const bottom = layoutSynthetic(words, area, syntheticIndent(run.block.type));
            cursorY = Math.max(cursorY, bottom);
        }
        started = true;
        rawWords.push(...words);
    });
    if (rawWords.length === 0 && rich.length === 0) {
        const hasFallback = Boolean(options.fallbackText?.trim()) || Boolean(options.blocks?.length);
        if (hasFallback)
            return fallback();
    }
    return finalizeExtraction(ctx, rawWords, rich, maxWords, prefix, rootRel);
}
// ---------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------
function bigrams(text) {
    const chars = Array.from(text);
    if (chars.length < 2)
        return chars.length ? [chars[0]] : [];
    const out = [];
    for (let i = 0; i < chars.length - 1; i++)
        out.push(chars[i] + chars[i + 1]);
    return out;
}
/** Dice coefficient over character bigrams (single characters compare as unigrams). */
export function diceSimilarity(a, b) {
    if (!a || !b)
        return 0;
    if (a === b)
        return 1;
    const A = bigrams(a);
    const B = bigrams(b);
    if (A.length === 0 || B.length === 0)
        return 0;
    const counts = new Map();
    for (const g of A)
        counts.set(g, (counts.get(g) ?? 0) + 1);
    let overlap = 0;
    for (const g of B) {
        const c = counts.get(g) ?? 0;
        if (c > 0) {
            overlap++;
            counts.set(g, c - 1);
        }
    }
    return (2 * overlap) / (A.length + B.length);
}
function fuzzyEqual(a, b, threshold) {
    if (!a || !b)
        return false;
    if (a === b)
        return true;
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    const shortLen = Array.from(short).length;
    const longLen = Array.from(long).length;
    if (long.includes(short)) {
        const cjk = CJK_TEST.test(short);
        if (cjk ? shortLen >= 1 && shortLen / longLen >= 0.34 : shortLen >= 2 && (shortLen / longLen >= 0.34 || shortLen >= 4))
            return true;
    }
    return diceSimilarity(a, b) >= threshold;
}
/**
 * Order-preserving monotonic sequence matcher over normalized keys.
 * Pass 1: bounded-lookahead exact matching (minimize a + b, ties → smaller b).
 * Pass 2: inside each gap between Pass-1 anchors, in-order fuzzy pairing (containment or Dice ≥ threshold).
 * Returns strictly increasing `[sourceIndex, destIndex]` pairs.
 */
export function matchWordSequence(sourceKeys, destKeys, options = {}) {
    const W = Math.max(1, Math.floor(finite(options.lookahead, WORD_MATCH_LOOKAHEAD)));
    const threshold = clamp(finite(options.fuzzyThreshold, FUZZY_MATCH_THRESHOLD), 0, 1);
    const S = sourceKeys.length;
    const D = destKeys.length;
    const anchors = [];
    let si = 0;
    let di = 0;
    while (si < S && di < D) {
        const a0 = sourceKeys[si];
        if (a0 && a0 === destKeys[di]) {
            anchors.push([si, di]);
            si++;
            di++;
            continue;
        }
        let found = null;
        search: for (let k = 1; k <= 2 * W; k++) {
            for (let b = Math.max(0, k - W); b <= Math.min(k, W); b++) {
                const a = k - b;
                if (si + a >= S || di + b >= D)
                    continue;
                const key = sourceKeys[si + a];
                if (key && key === destKeys[di + b]) {
                    found = [a, b];
                    break search;
                }
            }
        }
        if (found) {
            si += found[0];
            di += found[1];
            continue;
        }
        // Long insertions/deletions beyond the window: re-anchor on the current token if it recurs soon.
        let far = -1;
        if (a0)
            for (let j = di + W + 1; j < Math.min(D, di + 4 * W); j++)
                if (destKeys[j] === a0) {
                    far = j;
                    break;
                }
        if (far >= 0) {
            di = far;
            continue;
        }
        const d0 = destKeys[di];
        if (d0)
            for (let i = si + W + 1; i < Math.min(S, si + 4 * W); i++)
                if (sourceKeys[i] === d0) {
                    far = i;
                    break;
                }
        if (far >= 0) {
            si = far;
            continue;
        }
        si++;
        di++;
    }
    const pairs = [];
    const bounded = [[-1, -1], ...anchors, [S, D]];
    for (let g = 0; g < bounded.length - 1; g++) {
        const [sPrev, dPrev] = bounded[g];
        const [sNext, dNext] = bounded[g + 1];
        let jStart = dPrev + 1;
        for (let i = sPrev + 1; i < sNext; i++) {
            for (let j = jStart; j < dNext && j <= jStart + W; j++) {
                if (fuzzyEqual(sourceKeys[i], destKeys[j], threshold)) {
                    pairs.push([i, j]);
                    jStart = j + 1;
                    break;
                }
            }
        }
        if (g + 1 < bounded.length - 1)
            pairs.push(bounded[g + 1]);
    }
    pairs.sort((p, q) => p[0] - q[0]);
    return pairs;
}
/** Raw wave metric: 0.72 × radial distance from the origin + 0.28 × reading depth (y). */
export function computeWaveMetric(cx, cy, ox, oy) {
    return WAVE_RADIAL_WEIGHT * Math.hypot(cx - ox, cy - oy) + WAVE_READING_WEIGHT * Math.max(0, cy);
}
/** Linear normalization to [0, 1] across [min, max]; all zeros when the range collapses. */
export function normalizeWaveMetrics(values) {
    if (values.length === 0)
        return [];
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of values) {
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
    }
    if (!(hi > lo))
        return values.map(() => 0);
    return values.map(v => clamp((v - lo) / (hi - lo), 0, 1));
}
/** Resolves the wave origin into stage-relative coordinates (default: top-center of the stage). */
export function resolveWaveOrigin(origin, stageRect, fallbackWidth = 0) {
    const stage = stageRect ? toContentRect(stageRect) : null;
    if (origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)) {
        if (origin.coordinateSpace === "stage" || !stage)
            return { x: origin.x, y: origin.y };
        return { x: origin.x - stage.x, y: origin.y - stage.y };
    }
    const w = stage && stage.w > 0 ? stage.w : fallbackWidth;
    return { x: w * 0.5, y: 0 };
}
function flipBetween(from, to) {
    return {
        dx: r2(from.x - to.x),
        dy: r2(from.y - to.y),
        scaleX: to.w > 0 && from.w > 0 ? clamp(from.w / to.w, 0.2, 5) : 1,
        scaleY: to.h > 0 && from.h > 0 ? clamp(from.h / to.h, 0.2, 5) : 1,
    };
}
function copyRect(r) {
    return { x: r.x, y: r.y, w: r.w, h: r.h };
}
/** Row index of every rect: rects sorted by top edge share a row while their center sits in the row's band. */
function bandRows(rects) {
    const order = rects.map((_r, i) => i).sort((i, j) => rects[i].y - rects[j].y || rects[i].x - rects[j].x);
    const out = new Array(rects.length).fill(0);
    let row = -1;
    let top = 0;
    let bottom = -Infinity;
    for (const i of order) {
        const r = rects[i];
        const cy = r.y + r.h * 0.5;
        if (row < 0 || cy < top || cy > bottom) {
            row++;
            top = r.y;
            bottom = r.y + r.h;
        }
        else {
            bottom = Math.max(bottom, r.y + r.h);
        }
        out[i] = row;
    }
    return out;
}
function median(values) {
    if (values.length === 0)
        return 0;
    const v = [...values].sort((a, b) => a - b);
    const mid = v.length >> 1;
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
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
function markLineWrapHandoffs(matched) {
    if (matched.length < 2)
        return;
    const src = bandRows(matched.map(m => m.fromRect));
    const dst = bandRows(matched.map(m => m.toRect));
    // `by` picks the line a part belongs to, `part` splits that line into parts.
    const pass = (by, part) => {
        const lines = new Map();
        matched.forEach((m, i) => {
            if (m.handoff)
                return;
            const groups = lines.get(by[i]) ?? new Map();
            const list = groups.get(part[i]) ?? [];
            list.push(i);
            groups.set(part[i], list);
            lines.set(by[i], groups);
        });
        for (const groups of lines.values()) {
            if (groups.size < 2)
                continue;
            const parts = [...groups.values()].map(idx => ({
                idx,
                absDx: median(idx.map(i => Math.abs(matched[i].dx))),
                dx: median(idx.map(i => matched[i].dx)),
                dy: median(idx.map(i => matched[i].dy)),
            }));
            parts.sort((a, b) => a.absDx - b.absDx || b.idx.length - a.idx.length);
            const carried = parts[0];
            for (const p of parts.slice(1)) {
                for (const i of p.idx) {
                    const m = matched[i];
                    const changesLine = Math.abs(m.dy - carried.dy) >= WRAP_HANDOFF_MIN_DY;
                    const changesPlace = Math.abs(m.dx - carried.dx) > WRAP_LATERAL_MIN_PX;
                    if (changesLine && (changesPlace || isWrapHandoff(m.dx, m.dy)))
                        m.handoff = true;
                }
            }
        }
    };
    // A source line split across destination lines, then a destination line gathered from several
    // source lines: in both, only the part that moves least sideways keeps flying.
    pass(src, dst);
    pass(dst, src);
}
/**
 * Every line in one space ("dest": where units land, "source": where they start), with the flying
 * words on it, left to right.
 */
function lineMotions(matched, space) {
    const flying = matched.filter(m => !m.handoff);
    if (flying.length === 0)
        return [];
    const lineOf = bandRows(flying.map(m => (space === "dest" ? m.toRect : m.fromRect)));
    const lines = new Map();
    flying.forEach((_m, i) => {
        const list = lines.get(lineOf[i]) ?? [];
        list.push(i);
        lines.set(lineOf[i], list);
    });
    const out = [];
    for (const idx of lines.values()) {
        const rects = idx.map(i => (space === "dest" ? flying[i].toRect : flying[i].fromRect));
        out.push({
            top: Math.min(...rects.map(r => r.y)),
            bottom: Math.max(...rects.map(r => r.y + r.h)),
            members: idx
                .map((i, k) => ({ x: rects[k].x, r: rects[k].x + rects[k].w, dx: flying[i].dx, dy: flying[i].dy, moveS: flying[i].moveS }))
                .sort((a, b) => a.x - b.x),
        });
    }
    return out.sort((a, b) => a.top - b.top);
}
/**
 * The ride of a unit sitting at `rect` in `space`: the exact FLIP vector and `moveS` of its nearest
 * flying neighbour on the same line (so the two move in lockstep and never meet), else the
 * vertical motion of the nearest neighbour on the nearest line. Clamped so the unit's other pose
 * (its virtual source for "dest", virtual destination for "source") stays inside `extent`.
 */
function rideFor(lines, rect, space, extent) {
    if (lines.length === 0)
        return { ride: { dx: 0, dy: 0 }, moveS: null, slack: 0 };
    const cy = rect.y + rect.h * 0.5;
    let line = lines.find(l => cy >= l.top && cy <= l.bottom) ?? null;
    const sameLine = line !== null;
    if (!line) {
        let best = Infinity;
        for (const l of lines) {
            const dist = cy < l.top ? l.top - cy : cy - l.bottom;
            if (dist < best) {
                best = dist;
                line = l;
            }
        }
    }
    if (!line)
        return { ride: { dx: 0, dy: 0 }, moveS: null, slack: 0 };
    let near = line.members[0];
    let best = Infinity;
    for (const m of line.members) {
        const gap = m.r <= rect.x ? rect.x - m.r : m.x >= rect.x + rect.w ? m.x - (rect.x + rect.w) : 0;
        if (gap < best) {
            best = gap;
            near = m;
        }
    }
    let dx = sameLine ? near.dx : 0;
    let dy = near.dy;
    const wantDx = dx;
    const wantDy = dy;
    // The other pose is rect + ride ("dest") or rect - ride ("source"); keep it in the column.
    const sign = space === "dest" ? 1 : -1;
    if (extent.w > 0) {
        const x = clamp(rect.x + sign * dx, extent.x, Math.max(extent.x, extent.x + extent.w - rect.w));
        dx = sign * (x - rect.x);
    }
    if (extent.h > 0) {
        const y = clamp(rect.y + sign * dy, extent.y, Math.max(extent.y, extent.y + extent.h - rect.h));
        dy = sign * (y - rect.y);
    }
    // Slack: how far the clamp keeps the unit from moving with its neighbour.
    return { ride: { dx: r2(dx) || 0, dy: r2(dy) || 0 }, moveS: near.moveS, slack: Math.hypot(wantDx - dx, wantDy - dy) };
}
/** Morph step of the clearance scan (`rideClearSlack`). */
const RIDE_CLEAR_STEP = 0.02;
function boxesMeet(a, b, min = 0.5) {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > min && h > min;
}
/**
 * Reveal (entered) or fade (exited) slack a riding unit needs so it is invisible wherever its
 * riding box meets a flying unit of the same `moveS`. Units that share `moveS` share one morph at
 * every frame on every engine curve, so this check holds for all of them. A unit on a line with no
 * flyers rides the nearest line, and a line below or above can still sweep through its slot (a
 * zero-gap CJK line, a diagonal re-flow); without this it would stand visible in that path.
 * Returns the slack in `rideReveal` / `rideFade` units (0 when the unit never meets a flyer).
 */
function rideClearSlack(rect, ride, moveS, flyers, mode) {
    const sign = mode === "enter" ? 1 : -1;
    const far = { ...rect, x: rect.x + sign * ride.dx, y: rect.y + sign * ride.dy };
    const sweep = unionRects([rect, far]);
    const near = flyers.filter(f => f.moveS === moveS && boxesMeet(sweep, f.sweep, 0));
    if (near.length === 0)
        return 0;
    const meetsAt = (m) => {
        // Riding pose: entered units travel from rect + ride (m = 0) to rect; exited from rect to rect - ride.
        const off = mode === "enter" ? 1 - m : m;
        const box = { ...rect, x: rect.x + sign * ride.dx * off, y: rect.y + sign * ride.dy * off };
        for (const f of near) {
            const p = flipAt(f, m);
            if (boxesMeet(box, { x: f.toRect.x + p.tx, y: f.toRect.y + p.ty, w: f.toRect.w * p.sx, h: f.toRect.h * p.sy }))
                return true;
        }
        return false;
    };
    const steps = Math.round(1 / RIDE_CLEAR_STEP);
    if (mode === "enter") {
        // Hidden through the last meeting: `rideReveal` opens at `start`.
        let last = -1;
        for (let i = 0; i < steps; i++)
            if (meetsAt(i * RIDE_CLEAR_STEP))
                last = i * RIDE_CLEAR_STEP;
        if (last < 0)
            return 0;
        const start = Math.min(0.98, last + RIDE_CLEAR_STEP);
        return 4.9 / (1 - start);
    }
    // Gone before the first meeting: `rideFade` closes at `end`.
    for (let i = 1; i <= steps; i++) {
        if (!meetsAt(i * RIDE_CLEAR_STEP))
            continue;
        const end = Math.max(RIDE_CLEAR_STEP, (i - 1) * RIDE_CLEAR_STEP);
        return 4.9 / end;
    }
    return 0;
}
/**
 * Units that do not fly ride with the line they sit on, timed by that line: handoffs fade out
 * with their old line and emerge with their new one; entered units ride in with their line;
 * exited units ride away with theirs. Runs after `moveS` is assigned.
 */
function rideWithLines(plan, extent) {
    const dest = lineMotions(plan.matchedWords, "dest");
    const source = lineMotions(plan.matchedWords, "source");
    for (const m of plan.matchedWords) {
        m.outRide = { dx: 0, dy: 0 };
        m.inRide = { dx: 0, dy: 0 };
        m.outS = m.moveS;
        m.inS = m.moveS;
        m.outEnd = HANDOFF_OUT_END;
        m.inStart = HANDOFF_IN_START;
        if (!m.handoff)
            continue;
        const out = rideFor(source, m.fromRect, "source", extent);
        m.outRide = out.ride;
        if (out.moveS !== null)
            m.outS = out.moveS;
        const inn = rideFor(dest, m.toRect, "dest", extent);
        m.inRide = inn.ride;
        if (inn.moveS !== null)
            m.inS = Math.max(m.moveS, inn.moveS);
        // Opacity crosses 0.35 at 41% of each phase: keep the unridden slack under 2px by then.
        if (out.slack > 0)
            m.outEnd = Math.round(Math.min(HANDOFF_OUT_END, 4.9 / out.slack) * 10000) / 10000;
        if (inn.slack > 0)
            m.inStart = Math.round(Math.max(HANDOFF_IN_START, 1 - 4.9 / inn.slack) * 10000) / 10000;
    }
    const flyers = [...plan.matchedWords.filter(m => !m.handoff), ...plan.matchedRich].map(f => ({
        toRect: f.toRect,
        dx: f.dx,
        dy: f.dy,
        scaleX: f.scaleX,
        scaleY: f.scaleY,
        moveS: f.moveS,
        sweep: unionRects([f.toRect, f.fromRect]),
    }));
    const withSlack = (r, clear) => {
        const slack = Math.max(r.slack, clear);
        return slack > 0.5 ? { ...r.ride, slack: Math.round(slack * 100) / 100 } : r.ride;
    };
    const enter = (e, rect) => {
        const r = rideFor(dest, rect, "dest", extent);
        e.ride = withSlack(r, rideClearSlack(rect, r.ride, e.moveS, flyers, "enter"));
    };
    for (const e of plan.enteredWords)
        enter(e, e.toRect);
    for (const e of plan.enteredRich)
        enter(e, e.toRect);
    for (const e of plan.enteredMarkers)
        enter(e, e.marker.rect);
    const exit = (x, rect) => {
        const r = rideFor(source, rect, "source", extent);
        if (r.moveS !== null)
            x.moveS = r.moveS;
        x.ride = withSlack(r, rideClearSlack(rect, r.ride, x.moveS, flyers, "exit"));
    };
    for (const x of plan.exitedWords)
        exit(x, x.fromRect);
    for (const x of plan.exitedRich)
        exit(x, x.fromRect);
    for (const x of plan.exitedMarkers)
        exit(x, x.marker.rect);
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
function assignMotionRows(units, space, order, base) {
    if (units.length === 0)
        return [];
    const sorted = [...units].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
    const groups = [];
    for (const u of sorted) {
        const cy = u.rect.y + u.rect.h * 0.5;
        const g = groups[groups.length - 1];
        if (g && cy >= g.top && cy <= g.bottom) {
            g.members.push(u);
            g.bottom = Math.max(g.bottom, u.rect.y + u.rect.h);
        }
        else {
            groups.push({ members: [u], top: u.rect.y, bottom: u.rect.y + u.rect.h, travel: "none", moveS: 0 });
        }
    }
    for (const g of groups) {
        let flying = false;
        let down = false;
        let up = false;
        for (const m of g.members) {
            if (m.dy === null)
                continue;
            flying = true;
            // FLIP dy = source.y - dest.y: negative when the unit lands lower.
            if (m.dy < -MOTION_TRAVEL_EPSILON_PX)
                down = true;
            else if (m.dy > MOTION_TRAVEL_EPSILON_PX)
                up = true;
        }
        g.travel = !flying ? "none" : down ? "down" : up ? "up" : "still";
    }
    const topDown = order === "top-down";
    const withSweep = topDown ? "down" : "up";
    const sequence = topDown ? groups : [...groups].reverse();
    let prev = 0;
    let run = null;
    for (const g of sequence) {
        let anchor = 1;
        for (const m of g.members)
            anchor = Math.min(anchor, topDown ? m.waveS : 1 - m.waveS);
        if (g.travel === withSweep || (g.travel === "none" && run !== null)) {
            if (run === null)
                run = Math.max(anchor, prev);
            g.moveS = run;
        }
        else {
            run = null;
            g.moveS = Math.max(anchor, prev);
        }
        prev = g.moveS;
    }
    return groups.map((g, i) => {
        const moveS = Math.round(clamp(g.moveS, 0, 1) * 10000) / 10000;
        for (const m of g.members)
            m.assign(moveS, base + i);
        return { index: base + i, space, rect: roundRect(unionRects(g.members.map(m => m.rect))), moveS, travel: g.travel };
    });
}
/**
 * Matches source and destination units: words via the monotonic two-pass matcher, rich units by
 * matchKey → blockId → same kind in order, markers by block (or by the block their first word
 * moved from). Every unit gets an origin-anchored arrival coordinate `waveS ∈ [0, 1]`.
 */
export function matchContentUnits(source, dest, options = {}) {
    const sw = source?.words ?? [];
    const dw = dest?.words ?? [];
    const pairs = matchWordSequence(sw.map(w => w.norm), dw.map(w => w.norm), { lookahead: options.lookahead, fuzzyThreshold: options.fuzzyThreshold });
    const matchedS = new Set();
    const matchedD = new Map();
    const matchedWords = [];
    for (const [i, j] of pairs) {
        const s = sw[i];
        const d = dw[j];
        matchedS.add(i);
        matchedD.set(j, i);
        const flip = flipBetween(s.rect, d.rect);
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
        });
    }
    markLineWrapHandoffs(matchedWords);
    const enteredWords = dw
        .filter((_w, j) => !matchedD.has(j))
        .map(d => ({ kind: "enter", dest: d, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 }, toRect: copyRect(d.rect) }));
    const exitedWords = sw
        .filter((_w, i) => !matchedS.has(i))
        .map(s => ({ kind: "exit", source: s, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 }, fromRect: copyRect(s.rect) }));
    // ---- Rich units ----
    const sr = source?.rich ?? [];
    const dr = dest?.rich ?? [];
    const usedS = new Set();
    const richPairs = new Map();
    dr.forEach((d, j) => {
        const i = sr.findIndex((s, k) => !usedS.has(k) && s.matchKey === d.matchKey);
        if (i >= 0) {
            usedS.add(i);
            richPairs.set(j, i);
        }
    });
    dr.forEach((d, j) => {
        if (richPairs.has(j) || !d.blockId)
            return;
        const i = sr.findIndex((s, k) => !usedS.has(k) && s.blockId === d.blockId);
        if (i >= 0) {
            usedS.add(i);
            richPairs.set(j, i);
        }
    });
    const lastByKind = new Map();
    dr.forEach((d, j) => {
        if (richPairs.has(j))
            return;
        const after = lastByKind.get(d.kind) ?? -1;
        const i = sr.findIndex((s, k) => k > after && !usedS.has(k) && s.kind === d.kind);
        if (i >= 0) {
            usedS.add(i);
            richPairs.set(j, i);
            lastByKind.set(d.kind, i);
        }
    });
    const matchedRich = [];
    const enteredRich = [];
    dr.forEach((d, j) => {
        const i = richPairs.get(j);
        if (i === undefined) {
            enteredRich.push({ kind: "enter", dest: d, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 }, toRect: copyRect(d.rect) });
            return;
        }
        const s = sr[i];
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
        });
    });
    const exitedRich = sr
        .filter((_s, i) => !usedS.has(i))
        .map(s => ({ kind: "exit", source: s, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 }, fromRect: copyRect(s.rect) }));
    // ---- Markers ----
    const sm = source?.markers ?? [];
    const dm = dest?.markers ?? [];
    const usedM = new Set();
    const firstDestWordByBlock = new Map();
    dw.forEach((w, j) => {
        if (!firstDestWordByBlock.has(w.blockId))
            firstDestWordByBlock.set(w.blockId, j);
    });
    const matchedMarkers = [];
    const enteredMarkers = [];
    for (const marker of dm) {
        let i = sm.findIndex((s, k) => !usedM.has(k) && s.kind === marker.kind && s.blockId === marker.blockId);
        if (i < 0) {
            const j = firstDestWordByBlock.get(marker.blockId);
            const si = j === undefined ? undefined : matchedD.get(j);
            if (si !== undefined) {
                const srcBlock = sw[si].blockId;
                i = sm.findIndex((s, k) => !usedM.has(k) && s.kind === marker.kind && s.blockId === srcBlock);
            }
        }
        if (i >= 0) {
            usedM.add(i);
            const s = sm[i];
            matchedMarkers.push({
                kind: "match",
                source: s,
                dest: marker,
                dx: r2(s.rect.x - marker.rect.x),
                dy: r2(s.rect.y - marker.rect.y),
                waveS: 0,
                moveS: 0,
                row: -1,
            });
        }
        else {
            enteredMarkers.push({ kind: "enter", marker, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 } });
        }
    }
    const exitedMarkers = sm
        .filter((_m, i) => !usedM.has(i))
        .map(marker => ({ kind: "exit", marker, waveS: 0, moveS: 0, row: -1, ride: { dx: 0, dy: 0 } }));
    // ---- Origin-anchored wave coordinate ----
    const extent = unionRects([source?.bounds, dest?.bounds]);
    const origin = resolveWaveOrigin(options.origin, options.stageRect, Math.max(extent.x + extent.w, 0));
    const targets = [];
    for (const m of matchedWords)
        targets.push({ rect: m.toRect, set: s => (m.waveS = s) });
    for (const e of enteredWords)
        targets.push({ rect: e.toRect, set: s => (e.waveS = s) });
    for (const x of exitedWords)
        targets.push({ rect: x.fromRect, set: s => (x.waveS = s) });
    for (const m of matchedRich)
        targets.push({ rect: m.toRect, set: s => (m.waveS = s) });
    for (const e of enteredRich)
        targets.push({ rect: e.toRect, set: s => (e.waveS = s) });
    for (const x of exitedRich)
        targets.push({ rect: x.fromRect, set: s => (x.waveS = s) });
    for (const m of matchedMarkers)
        targets.push({ rect: m.dest.rect, set: s => (m.waveS = s) });
    for (const e of enteredMarkers)
        targets.push({ rect: e.marker.rect, set: s => (e.waveS = s) });
    for (const x of exitedMarkers)
        targets.push({ rect: x.marker.rect, set: s => (x.waveS = s) });
    const metrics = targets.map(t => {
        const c = rectCenter(t.rect);
        return computeWaveMetric(c.x, c.y, origin.x, origin.y);
    });
    const normalized = normalizeWaveMetrics(metrics);
    targets.forEach((t, k) => t.set(Math.round(normalized[k] * 10000) / 10000));
    const unit = (m, rect, dy) => ({
        rect,
        waveS: m.waveS,
        dy,
        assign: (moveS, row) => {
            m.moveS = moveS;
            m.row = row;
        },
    });
    const destUnits = [
        ...matchedWords.map(m => unit(m, m.toRect, m.handoff ? null : m.dy)),
        ...enteredWords.map(e => unit(e, e.toRect, null)),
        ...matchedRich.map(m => unit(m, m.toRect, m.dy)),
        ...enteredRich.map(e => unit(e, e.toRect, null)),
        ...matchedMarkers.map(m => unit(m, m.dest.rect, m.dy)),
        ...enteredMarkers.map(e => unit(e, e.marker.rect, null)),
    ];
    const sourceUnits = [
        ...exitedWords.map(x => unit(x, x.fromRect, null)),
        ...exitedRich.map(x => unit(x, x.fromRect, null)),
        ...exitedMarkers.map(x => unit(x, x.marker.rect, null)),
    ];
    const order = options.motionOrder === "bottom-up" ? "bottom-up" : "top-down";
    const rows = assignMotionRows(destUnits, "dest", order, 0);
    rows.push(...assignMotionRows(sourceUnits, "source", order, rows.length));
    rideWithLines({ matchedWords, matchedRich, enteredWords, exitedWords, enteredRich, exitedRich, enteredMarkers, exitedMarkers }, extent);
    // Exited units now carry their source line's moveS: keep each source row's value in step.
    for (const row of rows) {
        if (row.space !== "source")
            continue;
        const members = [...exitedWords, ...exitedRich, ...exitedMarkers].filter(x => x.row === row.index);
        if (members.length)
            row.moveS = Math.min(...members.map(x => x.moveS));
    }
    const denom = Math.max(sw.length, dw.length);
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
    };
}
/** `maskImage` → `mask-image`, `webkitMaskImage`/`WebkitMaskImage` → `-webkit-mask-image`; custom props untouched. */
export function cssPropertyName(prop) {
    const p = String(prop ?? "").trim();
    if (!p || p.startsWith("--") || p.includes("-") || !/[A-Z]/u.test(p))
        return p;
    const kebab = p.replace(/[A-Z]/gu, c => `-${c.toLowerCase()}`);
    if (/^(webkit|moz|ms|o)-/u.test(kebab))
        return `-${kebab}`;
    return kebab;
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
export function createStyleLedger() {
    const entries = new Map();
    const ensure = (el) => {
        let entry = entries.get(el);
        if (entry)
            return entry;
        const styled = el;
        let hadStyle = false;
        let styleAttr = null;
        try {
            styleAttr = el.getAttribute?.("style") ?? null;
            hadStyle = typeof el.hasAttribute === "function" ? el.hasAttribute("style") : styleAttr !== null;
        }
        catch {
            hadStyle = false;
        }
        let styleCssText = "";
        try {
            styleCssText = styled.style?.cssText ?? "";
        }
        catch {
            styleCssText = "";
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
        };
        entries.set(el, entry);
        return entry;
    };
    const scratchFor = (entry) => {
        if (entry.scratch !== undefined)
            return entry.scratch;
        entry.scratch = null;
        try {
            const doc = entry.el.ownerDocument;
            const probe = doc && typeof doc.createElement === "function" ? doc.createElement("div") : null;
            if (probe?.style) {
                if (entry.styleAttr !== null && typeof probe.setAttribute === "function")
                    probe.setAttribute("style", entry.styleAttr);
                else
                    probe.style.cssText = entry.styleCssText;
                entry.scratch = probe.style;
            }
        }
        catch {
            entry.scratch = null;
        }
        return entry.scratch;
    };
    const snapshotProp = (entry, name) => {
        if (entry.props.has(name))
            return;
        const style = entry.pristine ? entry.el.style : scratchFor(entry);
        if (!style)
            return;
        try {
            entry.props.set(name, {
                value: style.getPropertyValue?.(name) ?? "",
                priority: style.getPropertyPriority?.(name) ?? "",
            });
        }
        catch {
            // Untrusted snapshot: skip verification for this property.
        }
    };
    const ledger = {
        snapshot(el) {
            if (el)
                ensure(el);
        },
        setStyle(el, prop, value, priority = "") {
            const styled = el;
            if (!styled?.style)
                return;
            const name = cssPropertyName(prop);
            if (!name)
                return;
            const entry = ensure(styled);
            snapshotProp(entry, name);
            const v = value === null || value === undefined ? "" : String(value);
            const memo = `${v}|${priority}`;
            if (entry.last.get(name) === memo)
                return;
            try {
                if (v === "")
                    styled.style.removeProperty(name);
                else
                    styled.style.setProperty(name, v, priority);
            }
            catch {
                return;
            }
            entry.pristine = false;
            entry.styleTouched = true;
            entry.last.set(name, memo);
        },
        setStyles(el, styles) {
            for (const [prop, value] of Object.entries(styles))
                ledger.setStyle(el, prop, value ?? null);
        },
        setAttr(el, name, value) {
            if (!el)
                return;
            const entry = ensure(el);
            if (name.toLowerCase() === "style") {
                try {
                    el.setAttribute("style", value);
                }
                catch {
                    return;
                }
                entry.pristine = false;
                entry.styleTouched = true;
                entry.last.clear();
                return;
            }
            if (!entry.attrs.has(name))
                entry.attrs.set(name, attr(el, name));
            try {
                if (el.getAttribute(name) !== value)
                    el.setAttribute(name, value);
            }
            catch {
                // ignore
            }
        },
        removeAttr(el, name) {
            if (!el)
                return;
            const entry = ensure(el);
            if (name.toLowerCase() === "style") {
                try {
                    el.removeAttribute("style");
                }
                catch {
                    return;
                }
                entry.pristine = false;
                entry.styleTouched = true;
                entry.last.clear();
                return;
            }
            if (!entry.attrs.has(name))
                entry.attrs.set(name, attr(el, name));
            try {
                el.removeAttribute(name);
            }
            catch {
                // ignore
            }
        },
        has(el) {
            return Boolean(el && entries.has(el));
        },
        get size() {
            return entries.size;
        },
        restoreAll() {
            const all = [...entries.values()].reverse();
            entries.clear();
            for (const entry of all) {
                const el = entry.el;
                try {
                    for (const [name, prev] of entry.attrs) {
                        if (prev === null)
                            el.removeAttribute(name);
                        else
                            el.setAttribute(name, prev);
                    }
                }
                catch {
                    // Node removed by the host mid-run.
                }
                if (!entry.styleTouched)
                    continue;
                try {
                    if (entry.hadStyle) {
                        if (typeof el.setAttribute === "function")
                            el.setAttribute("style", entry.styleAttr ?? entry.styleCssText);
                        else if (el.style)
                            el.style.cssText = entry.styleCssText;
                    }
                    else {
                        el.removeAttribute("style");
                        if (el.style && (el.style.cssText ?? "").trim() !== "") {
                            el.style.cssText = "";
                            el.removeAttribute("style");
                        }
                    }
                    // CSSOM verification (no-op in real browsers; repairs DOMs whose attribute and CSSOM drift).
                    const style = el.style;
                    if (style) {
                        for (const [name, snap] of entry.props) {
                            const cur = style.getPropertyValue?.(name) ?? "";
                            const curPriority = style.getPropertyPriority?.(name) ?? "";
                            if (cur === snap.value && curPriority === snap.priority)
                                continue;
                            if (snap.value)
                                style.setProperty(name, snap.value, snap.priority);
                            else
                                style.removeProperty(name);
                        }
                    }
                    if (!entry.hadStyle && el.getAttribute("style") !== null && (el.style?.cssText ?? "").trim() === "") {
                        el.removeAttribute("style");
                    }
                }
                catch {
                    // Node removed by the host mid-run.
                }
            }
        },
    };
    return ledger;
}
// ---------------------------------------------------------------------------------------------
// Reduced-motion crossfade
// ---------------------------------------------------------------------------------------------
function cubicBezier(x1, y1, x2, y2) {
    const cx = 3 * x1;
    const bx = 3 * (x2 - x1) - cx;
    const ax = 1 - cx - bx;
    const cy = 3 * y1;
    const by = 3 * (y2 - y1) - cy;
    const ay = 1 - cy - by;
    const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
    const sampleY = (t) => ((ay * t + by) * t + cy) * t;
    const slopeX = (t) => (3 * ax * t + 2 * bx) * t + cx;
    return (x) => {
        if (x <= 0)
            return 0;
        if (x >= 1)
            return 1;
        let t = x;
        for (let i = 0; i < 8; i++) {
            const err = sampleX(t) - x;
            if (Math.abs(err) < 1e-6)
                return sampleY(t);
            const d = slopeX(t);
            if (Math.abs(d) < 1e-6)
                break;
            t -= err / d;
        }
        let lo = 0;
        let hi = 1;
        t = x;
        for (let i = 0; i < 32; i++) {
            const v = sampleX(t);
            if (Math.abs(v - x) < 1e-6)
                break;
            if (v < x)
                lo = t;
            else
                hi = t;
            t = (lo + hi) * 0.5;
        }
        return sampleY(t);
    };
}
/** Luminous standard easing `cubic-bezier(.4, 0, .2, 1)`. */
export const easeStandard = cubicBezier(0.4, 0, 0.2, 1);
function defaultScheduler(view) {
    const g = (view ?? globalThis);
    const perf = g.performance ?? globalThis.performance;
    const now = () => (perf && typeof perf.now === "function" ? perf.now() : Date.now());
    if (typeof g.requestAnimationFrame === "function") {
        return {
            now,
            requestFrame: cb => g.requestAnimationFrame(cb),
            cancelFrame: handle => g.cancelAnimationFrame?.(handle),
        };
    }
    const setT = g.setTimeout ?? globalThis.setTimeout;
    const clearT = g.clearTimeout ?? globalThis.clearTimeout;
    if (typeof setT === "function") {
        return {
            now,
            requestFrame: cb => setT(() => cb(now()), 16),
            cancelFrame: handle => clearT?.(handle),
        };
    }
    return null;
}
function isRendered(el) {
    if (!el)
        return false;
    if (attr(el, "hidden") !== null || el.hidden === true)
        return false;
    const styles = new StyleReader(viewOf(el));
    if (styles.prop(el, "display") === "none")
        return false;
    return styles.prop(el, "visibility") !== "hidden";
}
/** True when `prefers-reduced-motion: reduce` matches (false during SSR). */
export function prefersReducedMotion(el) {
    const view = viewOf(el ?? null);
    try {
        return Boolean(view?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    }
    catch {
        return false;
    }
}
/**
 * 140ms opacity-only crossfade: the target fades 0 → 1 and a visible source fades 1 → 0.
 * Mounts zero overlay layers and never writes transform or filter. Every inline style is
 * restored through a StyleLedger when the run completes, settles or is cancelled.
 */
export function runReducedMotionCrossfade(options) {
    const forward = options.direction !== "formatted-to-raw";
    const targetEl = (forward ? options.formattedEl : options.rawEl) ?? null;
    const sourceEl = (forward ? options.rawEl : options.formattedEl) ?? null;
    const requested = options.durationMs;
    const durationMs = typeof requested === "number" && Number.isFinite(requested) && requested >= 0 ? requested : REDUCED_MOTION_DURATION_MS;
    const ledger = createStyleLedger();
    const scheduler = options.scheduler ?? defaultScheduler(viewOf(targetEl ?? sourceEl));
    const fadeSource = Boolean(sourceEl && sourceEl !== targetEl && isRendered(sourceEl));
    let state = "running";
    let frame = null;
    let resolveFinished = () => { };
    const finished = new Promise(resolve => {
        resolveFinished = resolve;
    });
    const paint = (k) => {
        const eased = easeStandard(clamp(k, 0, 1));
        const fmt = (v) => String(Math.round(v * 1000) / 1000);
        if (targetEl)
            ledger.setStyle(targetEl, "opacity", fmt(eased));
        if (fadeSource && sourceEl)
            ledger.setStyle(sourceEl, "opacity", fmt(1 - eased));
    };
    const finish = (kind) => {
        if (state !== "running")
            return;
        state = kind;
        if (frame !== null && scheduler) {
            try {
                scheduler.cancelFrame(frame);
            }
            catch {
                // ignore
            }
        }
        frame = null;
        ledger.restoreAll();
        if (kind === "completed") {
            try {
                options.onPhaseChange?.("done");
            }
            finally {
                try {
                    options.onComplete?.();
                }
                finally {
                    resolveFinished("completed");
                }
            }
        }
        else {
            resolveFinished("cancelled");
        }
    };
    const handle = {
        cancel: () => finish("cancelled"),
        settle: () => finish("completed"),
        finished,
        durationMs,
    };
    paint(0);
    options.onPhaseChange?.("reveal");
    if (state !== "running")
        return handle;
    if (durationMs <= 0 || !scheduler) {
        finish("completed");
        return handle;
    }
    const startedAt = scheduler.now();
    const tick = () => {
        if (state !== "running")
            return;
        const k = (scheduler.now() - startedAt) / durationMs;
        if (k >= 1) {
            paint(1);
            finish("completed");
            return;
        }
        paint(k);
        frame = scheduler.requestFrame(tick);
    };
    frame = scheduler.requestFrame(tick);
    return handle;
}
