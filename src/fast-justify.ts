import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"

/* -------------------------------------------------------------------------- */
/* Public Types & Defaults                                                    */
/* -------------------------------------------------------------------------- */

export type TextJustifyMode = "left" | "fast-justify" | "native-justify"

export type JustifyScriptTier = "latin" | "cjk" | "mixed"

export type JustifyOptions = {
  /** "balanced" relaxes wordSpacing to achieve flush edges; "strict" caps at stretch. */
  mode?: "balanced" | "strict"
  /** Max preferred space stretch as a fraction of measured space width (default 0.6). */
  stretch?: number
  /** Max space shrink as a fraction of measured space width (default 0.25). */
  shrink?: number
  /** Max micro letter-spacing magnitude in px per grapheme (default 0.3). */
  letterSpacing?: number
  /** Fraction of trailing punctuation hanging past right edge (default 1). */
  hangPunctuation?: number
  /** Fraction of opening quote hanging past left edge (default 0.3). */
  hangQuotes?: number
  /** Preferred minimum fill fraction of the final line (default 0.33). */
  lastLineFill?: number
  /** Enable English dictionary hyphenation (default false; always false in live editing). */
  hyphenate?: boolean
  /** Minimum word length for dictionary hyphenation (default 5). */
  minWordLength?: number
  /** Optional exact line-count constraint or "ragged" to match greedy natural count. */
  lineCount?: number | "ragged"
}

export type JustifyRun = {
  text: string
  style?: string
  kind?: "text" | "unbreakable"
  /** Extra non-text horizontal box advance at the start (e.g. inline code padding/border). */
  startEdge?: number
  /** Extra non-text horizontal box advance at the end (e.g. inline code padding/border). */
  endEdge?: number
}

export type TextMeasurer = (text: string, style?: string) => number

export type PreparedWord = {
  readonly text: string
  readonly style: string
  readonly startOffset: number
  readonly endOffset: number
  readonly width: number
  readonly characters: number
  readonly noBreakSpaces: number
  readonly unbreakable: boolean
  /** Natural width of the breakable gap immediately following this word (0 for last word or CJK glue). */
  readonly gapAfterWidth: number
  /** Number of stretchable spaces in the gap after this word (1 for ASCII space, 0 for CJK/hyphen). */
  readonly gapAfterSpaces: number
  /** Number of letter-spaceable graphemes in the gap after this word (1 for ASCII space, 0 otherwise). */
  readonly gapAfterChars: number
  /** Extra demerit penalty if a line breaks immediately after this word (e.g. 20 for explicit hyphen). */
  readonly breakAfterPenalty: number
  /** True if breaking immediately after this word ends the line on an explicit hyphen. */
  readonly explicitHyphenAfter: boolean
  /** Raw unscaled optical left protrusion width for opening quotes. */
  readonly rawStartHang: number
  readonly startHangLength: number
  /** Raw unscaled optical right protrusion width (already 0.5x for full-width CJK punctuation). */
  readonly rawEndHang: number
  readonly endHangLength: number
  /** Internal soft-hyphen (\u00AD) character offsets relative to this word's text. */
  readonly softHyphens: readonly number[]
}

type HyphenWordData = {
  readonly splits: readonly number[]
  readonly isSoft: readonly boolean[]
  readonly fragCount: number
  readonly hyphenWidth: number
  readonly fragWidths: Float64Array
  readonly fragHyphenWidths: Float64Array
  readonly fragChars: Float64Array
  readonly fragNbsp: Float64Array
}

export type PreparedParagraph = {
  readonly text: string
  readonly tier: JustifyScriptTier
  readonly cjkRatio: number
  readonly spaceWidth: number
  readonly words: readonly PreparedWord[]
  /** Flat prefix sums of length words.length + 1 for O(1) line evaluation. */
  readonly prefixWordWidth: Float64Array
  readonly prefixGapWidth: Float64Array
  readonly prefixWordChars: Float64Array
  readonly prefixGapChars: Float64Array
  readonly prefixWordSpaces: Float64Array
  readonly prefixGapSpaces: Float64Array
  readonly rawStartHangs: Float64Array
  readonly rawEndHangs: Float64Array
  readonly maxStartHang: number
  readonly maxEndHang: number
  /** Internal reference for lazy hyphenation if breakLines enables hyphenate on demand. */
  readonly _measure: TextMeasurer
  readonly _hyphenCache: Map<number, (HyphenWordData | null)[]>
  readonly _graphCache: Map<string, BreakGraph>
}

export type JustifiedLine = {
  start: number
  end: number
  startOffset: number
  endOffset: number
  text: string
  naturalWidth: number
  renderedWidth: number
  targetWidth: number
  wordSpacing: number
  letterSpacing: number
  startHang: number
  endHang: number
  startHangRange: { start: number; end: number } | null
  endHangRange: { start: number; end: number } | null
  residual: number
  spaces: number
  characters: number
  isLast: boolean
  hyphenated: boolean
  fitness: 0 | 1 | 2 | 3
  demerits: number
}

export type JustifiedLayout = {
  lines: JustifiedLine[]
  width: number
  pass: "fit" | "emergency" | "overflow"
  totalDemerits: number
  tier: JustifyScriptTier
  cjkRatio: number
}

export type JustificationQualityMetrics = {
  lineCount: number
  nonLastLineCount: number
  maxWordSpaceRatio: number
  minWordSpaceRatio: number
  wordSpaceStdDev: number
  letterSpacingStdDev: number
  maxRightEdgeError: number
  riverLineCount: number
  lastLineFillRatio: number
  totalDemerits: number
}

export type FastJustifyPluginOptions = {
  initialMode?: TextJustifyMode
  options?: JustifyOptions
  minBlockChars?: number
  activeDebounceMs?: number
  /** Above this many top-level blocks, justify only the visible viewport + caret window. Default 250. */
  largeDocBlockThreshold?: number
  /** Vertical overscan in CSS pixels above/below the viewport when windowed. Default 1200. */
  viewportOverscanPx?: number
}

export type FastJustifyPluginState = {
  mode: TextJustifyMode
  decorations: DecorationSet
  version: number
}

export type DomTextMeasurer = {
  measure: TextMeasurer
  prime: (
    runs: readonly { text: string; style?: string }[],
    fontCssForStyle?: (style: string) => string,
  ) => void
  clear: () => void
}

export type ApplyFastJustifyOptions = JustifyOptions & {
  textMode?: TextJustifyMode
  minBlockChars?: number
}

export type FastJustifyController = {
  refresh: () => void
  setMode: (mode: TextJustifyMode) => void
  destroy: () => void
}

export const FAST_JUSTIFY_DEFAULTS = Object.freeze({
  mode: "balanced" as const,
  stretch: 0.6,
  shrink: 0.25,
  letterSpacing: 0.3,
  hangPunctuation: 1,
  hangQuotes: 0.3,
  lastLineFill: 0.33,
  hyphenate: false,
  minWordLength: 5,
})

export const FAST_JUSTIFY_PLUGIN_KEY = /* @__PURE__ */ new PluginKey<FastJustifyPluginState>("one-fast-justify")

/* -------------------------------------------------------------------------- */
/* Exact Knuth–Plass & Bilingual Constants                                    */
/* -------------------------------------------------------------------------- */

const CBRT_2 = Math.cbrt(2)
const RESIDUAL_EPS = 0.01
const COMPRESSION_PENALTY = 2
const ADJACENT_PENALTY = 100
const HYPHEN_PENALTY = 50
const EXPLICIT_HYPHEN_PENALTY = 20
const CONSECUTIVE_HYPHEN_PENALTY = 200
const FINAL_HYPHEN_PENALTY = 200
const EMERGENCY_STRETCH_RATIO = 0.15
const MAX_ENDING_COST = 10000
const MIXED_MAX_STRETCH = 0.45
const MIXED_MAX_LETTER_SPACING = 0.45
const CJK_LATIN_AUTOSPACE_EM = 0.25
const LIVE_WIDTH_CUSHION = 0.5

const ASCII_PRINTABLE_RE = /^[\x20-\x7E]*$/
const HAN_KANA_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}]/u
const CJK_COUNT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/u
const VISIBLE_CHAR_RE = /[^\s\uFFFC\p{Default_Ignorable_Code_Point}]/u
const CURSIVE_OR_IGNORABLE_RE =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Mandaic}\p{Script=Phags_Pa}\p{Script=Hanifi_Rohingya}\p{Default_Ignorable_Code_Point}]/u

const KINSOKU_OPEN_RE = /^[（《「『【〈〔“‘]$/
const KINSOKU_CLOSE_RE = /^[，。、；：！？）》」』】〉〕”’]$/
const CJK_END_HANG_RE = /[，。、；：]+$/
const LATIN_END_HANG_RE = /[.,;:!?…’”'"»›«‹،؛؟]+$/
const START_QUOTE_RE = /^[“‘"'«‹»›„‚]/

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? /* @__PURE__ */ new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null

function isAsciiSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d
}

/* -------------------------------------------------------------------------- */
/* Script Classification & Grapheme Counting                                  */
/* -------------------------------------------------------------------------- */

/**
 * 3-tier bilingual script classifier:
 * - cjkRatio < 0.15  -> "latin" (includes Korean Hangul, which uses ASCII word spaces)
 * - cjkRatio > 0.70  -> "cjk"   (pure Chinese/Japanese ideographic prose)
 * - 0.15 .. 0.70     -> "mixed" (bilingual EN + 中文 / CJK + Latin prose)
 */
export function classifyParagraphScript(text: string): { tier: JustifyScriptTier; cjkRatio: number } {
  if (!text) return { tier: "latin", cjkRatio: 0 }
  if (ASCII_PRINTABLE_RE.test(text)) return { tier: "latin", cjkRatio: 0 }

  let visible = 0
  let cjk = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      if (code !== 0x20 && (code < 0x09 || code > 0x0d)) visible++
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      visible++
      cjk++
    } else {
      // Keep the Unicode tables authoritative for whitespace, ignorable characters,
      // and supplementary-plane ideographs (one visible character per code point).
      const point = text.codePointAt(i)!
      if (point > 0xffff) i++
      const ch = String.fromCodePoint(point)
      if (!VISIBLE_CHAR_RE.test(ch)) continue
      visible++
      if (CJK_COUNT_RE.test(ch)) cjk++
    }
  }

  if (visible === 0) return { tier: "latin", cjkRatio: 0 }
  const cjkRatio = cjk / visible
  const tier: JustifyScriptTier = cjkRatio < 0.15 ? "latin" : cjkRatio > 0.7 ? "cjk" : "mixed"
  return { tier, cjkRatio }
}

/**
 * Counts Chromium-accurate letter-spaceable grapheme clusters, excluding cursive
 * joining scripts (Arabic, Syriac, NKo, Mongolian, Mandaic, Phags-Pa, Hanifi Rohingya)
 * and Default_Ignorable_Code_Point characters (such as soft hyphens and ZWJ).
 */
export function countLetterSpaceableGraphemes(text: string): number {
  if (!text) return 0
  if (ASCII_PRINTABLE_RE.test(text)) return text.length

  if (!graphemeSegmenter) {
    let count = 0
    for (const ch of text) {
      if (!CURSIVE_OR_IGNORABLE_RE.test(ch)) count++
    }
    return count
  }

  let count = 0
  for (const { segment } of graphemeSegmenter.segment(text)) {
    if (!segment) continue
    if (segment.length === 1 && segment.charCodeAt(0) >= 0x20 && segment.charCodeAt(0) <= 0x7e) {
      count++
      continue
    }
    if (CURSIVE_OR_IGNORABLE_RE.test(segment)) {
      // Only exclude if every non-combining code point in the cluster is cursive/ignorable.
      let hasSpaceable = false
      for (const cp of segment) {
        if (!CURSIVE_OR_IGNORABLE_RE.test(cp)) {
          hasSpaceable = true
          break
        }
      }
      if (!hasSpaceable) continue
    }
    count++
  }
  return count
}

/* -------------------------------------------------------------------------- */
/* Compact TeX Liang English Hyphenator                                       */
/* -------------------------------------------------------------------------- */

type LiangTrieNode = {
  children: Map<string, LiangTrieNode>
  points: number[] | null
}

// Compact curated TeX US-English Liang patterns (prefixes, suffixes, morphology, cluster rules).
const LIANG_EN_PATTERNS =
  ".ach4 .ad4der .af1t .al3t .am5at .an5c .ang4 .ani5m .ant4 .an3te .anti5s .ar5s .ar4tie .ar4ty " +
  ".as3c .as1p .as1s .aster5 .atom5 .au1d .av4i .awn4 .ba4g .ba5na .bas4e .ber4 .be5ra .be3sm " +
  ".be5sto .bri2 .but4ti .cam4pe .can5c .capa5b .car5ol .ca4t .ce4la .ch4 .chill5i .ci2 .cit5r " +
  ".co3e .co4r .cor5ner .de4moi .de3o .de3ra .de3ri5 .des4c .dictio5 .do4t .du4c .dumb5 .earth5 " +
  ".eas3i .eb4 .eer4 .eg2 .el5d .el3em .enam3 .en3g .en3s .eq5ui5t .er4ri .es3 .eu3 .eye5 .fes3 " +
  ".for5mer .ga2 .ge2 .gen3t4 .ge5og .gi5a .gi4b .go4r .hand5i .han5k .he2 .hero5i .hes3 .het3 " +
  ".hi3b .hi3er .hon5ey .hon3o .hov5 .id4l .idol3 .im3m .im5pin .in1 .in3ci .ine2 .in2k .in3s " +
  ".ir5r .is4i .ju3r .la4cy .la4m .lat5er .lath5 .le2 .leg5e .len4 .lep5 .lev1 .li4g .lig5a " +
  ".li2n .li3o .li4t .mag5a5 .mal5o .man5a .mar5ti .me2 .mer3c .me5ter .mis1 .mist5i .mon3e " +
  ".mo3ro .mu5ta .muta5b .ni4c .od2 .odd5 .of5te .or5ato .or3c .or1d .or3t .os3 .os4tl .oth3 " +
  ".out3 .ped5al .pe5te .pe5tit .pi4e .pio5n .pi2t .pre3m .ra4c .ran4t .ratio5na .ree2 .re5mit " +
  ".res2 .re5stat .ri4g .rit5u .ro4q .ros5t .row5d .ru4d .sci3e .self5 .sell5 .se2n .se5rie " +
  ".sh2 .si2 .sing4 .st4 .sta5bl .sy2 .ta4 .te4 .ten5an .th2 .ti2 .til4 .tim5o5 .ting4 .tin5k " +
  ".ton4a .to4p .top5i .tou5s .trib5ut .un1a .un3ce .under5 .un1e .un5k .un5o .un3u .up3 .ure3 " +
  ".us5a .ven4de .ve5ra .wil5i .ye4 " +
  // Common prefixes & compound boundaries
  ".un3 .re3 .pre3 .dis3 .mis3 .non3 .sub3 .con3 .com3 .pro3 .ex3 .de3 .en3 .em3 .im3 .in3 " +
  ".inter3 .trans3 .under3 .over3 .super3 .micro3 .multi3 .auto3 .anti3 .counter3 .hyper3 " +
  ".para3 .hypo3 .meta3 .mono3 .poly3 .semi3 .tele3 .pseudo3 " +
  // High-frequency suffixes
  "3tion. 3sion. 3tions. 3sions. 3tious. 3cious. 3ment. 3ments. 3men3tal 3ness. 3able. 3ably. " +
  "3ible. 3ibly. 3a3bil3i3ty. 3i3bil3i3ty. 3ful. 3less. 3ing. 3ings. 3ive. 3ively. 3ous. 3ously. " +
  "3i3ty. 3i3ties. 3i3fy. 3ize. 3ise. 3ist. 3ism. 3al. 3ally. 3ic. 3ical. 3ics. 3er. 3ers. " +
  "3or. 3ors. 3ly. 3ry. 3cy. 3gy. 3phy. 3gra3phy. 3lo3gy. 3me3try. 3no3my. 3sco3py. " +
  "3ware. 3work. 3line. 3space. 3break. 3graph. 3graphs. 3gram. 3form. 3type. 3script. " +
  "3ti3fi3ca3tion 3fi3ca3tion 3ca3tion 3la3tion 3na3tion 3ra3tion 3ta3tion 3va3tion " +
  "3go3rithm 3rithm 3tec3ture 3tect 3for3mance 3man3ce 3ten3ce 3dan3ce 3gen3ce 3len3ce 3ren3ce " +
  "3ple3men3ta3tion 3men3ta3tion 3i3za3tion 3a3tion 3i3tion 3u3tion 3o3tion " +
  "3to3ri3al 3ri3al 3ti3al 3ci3al 3ni3al 3di3al 3vi3al 3si3al " +
  "3spon3sive 3spon3si3ble 3si3ble 3ti3ble 3ci3ble 3di3ble " +
  "3sis3tent 3sis3tence 3stan3tial 3sti3tute 3struc3ture 3duc3tion 3jec3tion 3pec3tion " +
  "3spec3tive 3fec3tive 3lec3tive 3nec3tive 3tec3tive 3ver3sion 3mis3sion 3ces3sion 3gres3sion " +
  "3pres3sion 3pas3sion 3ten3sion 3pen3sion 3ven3tion 3cep3tion 3scrip3tion 3sump3tion " +
  "3cu3ment 3gu3ment 3nu3ment 3ru3ment 3tu3ment 3op3ti3mal 3min3i3mal 3max3i3mal 3nor3mal " +
  "3hy3phen 3phen3a3tion 3jus3ti3fy 3jus3ti3fi 3ty3po 3po3gra 3al3go " +
  // Core English VC-CV / V-CV syllable boundaries
  "1ba 1be 1bi 1bo 1bu 1by 1ca 1ce 1ci 1co 1cu 1cy 1da 1de 1di 1do 1du 1dy " +
  "1fa 1fe 1fi 1fo 1fu 1fy 1ga 1ge 1gi 1go 1gu 1gy 1ha 1he 1hi 1ho 1hu 1hy " +
  "1ja 1je 1ji 1jo 1ju 1ka 1ke 1ki 1ko 1ku 1la 1le 1li 1lo 1lu 1ly " +
  "1ma 1me 1mi 1mo 1mu 1my 1na 1ne 1ni 1no 1nu 1ny 1pa 1pe 1pi 1po 1pu 1py " +
  "1ra 1re 1ri 1ro 1ru 1ry 1sa 1se 1si 1so 1su 1sy 1ta 1te 1ti 1to 1tu 1ty " +
  "1va 1ve 1vi 1vo 1vu 1wa 1we 1wi 1wo 1wu 1xa 1xe 1xi 1xo 1za 1ze 1zi 1zo " +
  // Double consonants split between them
  "b1b c1c d1d f1f g1g l1l m1m n1n p1p r1r s1s t1t z1z " +
  // Inseparable English digraphs & onset clusters (even numbers inhibit splitting)
  "2ch 2sh 2th 2ph 2wh 2gh 2ck 2qu 2ng 2nk 2st 2sp 2sk 2sm 2sn 2sw 2sl 2sc " +
  "2bl 2cl 2fl 2gl 2pl 2br 2cr 2dr 2fr 2gr 2pr 2tr 2wr 2kn 2gn " +
  "2str 2spr 2scr 2spl 2thr 2shr " +
  // Prevent breaking before silent trailing -e or consonant clusters at word end
  "2e. 2es. 2ed. 2s. 2d. 2t. 2n. 2r. 2l. 2k. 2g. 2p. 2m. 2b. 2c. 2f. 2v. 2w. 2x. 2y. 2z. " +
  "a2e a2i a2o a2u e2a e2e e2i e2o e2u i2e i2o o2a o2e o2i o2o o2u u2a u2e u2i u2o " +
  "c2h s2h t2h p2h w2h g2h c2k q2u " +
  "2b1l 2c1l 2f1l 2g1l 2p1l 2b1r 2c1r 2d1r 2f1r 2g1r 2p1r 2t1r " +
  "a1b2l e1b2l i1b2l o1b2l u1b2l a1c2l i1c2l o1c2l " +
  "1b2le. 1c2le. 1d2le. 1f2le. 1g2le. 1k2le. 1p2le. 1t2le. 1z2le. " +
  "2n1t 2r1t 2l1t 2s1t 2n1d 2r1d 2l1d 2n1c 2r1c 2l1c 2n1s 2r1s 2l1s 2m1p 2m1b 2r1m 2r1n 2r1k 2r1p 2r1b 2r1g 2r1v 2l1m 2l1f 2l1v 2l1p 2l1k 2c1t 2p1t 2f1t 2x1t"

let liangTrieRoot: LiangTrieNode | null = null

function getLiangTrie(): LiangTrieNode {
  if (liangTrieRoot) return liangTrieRoot
  const root: LiangTrieNode = { children: new Map(), points: null }
  for (const raw of LIANG_EN_PATTERNS.split(" ")) {
    if (!raw) continue
    let letters = ""
    const pts: number[] = []
    let digit = 0
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i)
      if (code >= 48 && code <= 57) {
        digit = code - 48
      } else {
        pts.push(digit)
        digit = 0
        letters += raw[i]
      }
    }
    pts.push(digit)
    let node = root
    for (let i = 0; i < letters.length; i++) {
      const ch = letters[i]
      let child = node.children.get(ch)
      if (!child) {
        child = { children: new Map(), points: null }
        node.children.set(ch, child)
      }
      node = child
    }
    if (!node.points) {
      node.points = pts
    } else {
      for (let i = 0; i < pts.length; i++) {
        if (pts[i] > node.points[i]) node.points[i] = pts[i]
      }
    }
  }
  liangTrieRoot = root
  return root
}

const ASCII_ALPHA_RE = /[A-Za-z]/

/**
 * Returns valid hyphenation split indices within an English word (minLeft=2, minRight=3).
 * Preserves leading/trailing punctuation offsets, honors explicit soft hyphens (\u00AD),
 * and skips short words, ALL-CAPS acronyms, URLs, and non-Latin tokens.
 */
export function hyphenateEnglishWord(word: string, minLength: number = FAST_JUSTIFY_DEFAULTS.minWordLength): number[] {
  if (!word || word.length < Math.max(5, minLength)) return []

  // Honor explicit soft hyphens directly if present.
  if (word.includes("\u00AD")) {
    const out: number[] = []
    for (let i = 2; i <= word.length - 3; i++) {
      if (word.charCodeAt(i) === 0x00ad) out.push(i)
    }
    return out
  }

  // Strip surrounding punctuation so tokens like `"justification."` hyphenate properly.
  let start = 0
  let end = word.length
  while (start < end && !ASCII_ALPHA_RE.test(word[start])) start++
  while (end > start && !ASCII_ALPHA_RE.test(word[end - 1])) end--

  const coreLen = end - start
  if (coreLen < Math.max(5, minLength)) return []

  const core = word.slice(start, end)
  // Must be pure ASCII letters and not ALL CAPS (acronyms) or camelCase URLs.
  let hasLower = false
  for (let i = 0; i < core.length; i++) {
    const c = core.charCodeAt(i)
    const isUpper = c >= 65 && c <= 90
    const isLower = c >= 97 && c <= 122
    if (!isUpper && !isLower) return []
    if (isLower) hasLower = true
  }
  if (!hasLower) return []

  const padded = `.${core.toLowerCase()}.`
  const points = new Uint8Array(padded.length + 1)
  const trie = getLiangTrie()

  for (let i = 0; i < padded.length; i++) {
    let node: LiangTrieNode | undefined = trie
    for (let j = i; j < padded.length; j++) {
      node = node.children.get(padded[j])
      if (!node) break
      if (node.points) {
        const pts = node.points
        for (let k = 0; k < pts.length; k++) {
          const val = pts[k]
          if (val > points[i + k]) points[i + k] = val
        }
      }
    }
  }

  const splits: number[] = []
  // padded index p corresponds to core index (p - 1).
  // Enforce TeX English bounds: minLeft = 2, minRight = 3.
  for (let coreIdx = 2; coreIdx <= coreLen - 3; coreIdx++) {
    if ((points[coreIdx + 1] & 1) === 1) {
      splits.push(start + coreIdx)
    }
  }
  return splits
}

/* -------------------------------------------------------------------------- */
/* Phase 1: prepareParagraph (Latin + Bilingual CJK Kinsoku Break Graph)      */
/* -------------------------------------------------------------------------- */

type RawPiece = {
  text: string
  style: string
  startOffset: number
  endOffset: number
  startEdge: number
  endEdge: number
  unbreakable: boolean
}

type RawToken = {
  pieces: RawPiece[]
  gapKindAfter: "none" | "space" | "cjk" | "cjk-latin" | "explicit-hyphen"
  gapSpaceStyle: string
  unbreakable: boolean
}

function measureCached(
  cache: Map<string, Map<string, number>>,
  measure: TextMeasurer,
  text: string,
  style: string,
): number {
  let byStyle = cache.get(style)
  if (!byStyle) {
    byStyle = new Map()
    cache.set(style, byStyle)
  }
  const hit = byStyle.get(text)
  if (hit !== undefined) return hit
  const raw = measure(text, style)
  const val = Number.isFinite(raw) && raw >= 0 ? raw : 0
  byStyle.set(text, val)
  return val
}

function tokenizeLatinRuns(runs: readonly JustifyRun[]): RawToken[] {
  const tokens: RawToken[] = []
  let current: RawToken | null = null
  let offset = 0

  const flush = (gapKind: RawToken["gapKindAfter"], gapStyle: string) => {
    if (current) {
      current.gapKindAfter = gapKind
      current.gapSpaceStyle = gapStyle
      tokens.push(current)
      current = null
    }
  }

  for (const run of runs) {
    const text = run.text
    const style = run.style ?? ""
    const runStart = offset
    offset += text.length
    if (!text.length) continue

    if (run.kind === "unbreakable") {
      if (!current) {
        current = { pieces: [], gapKindAfter: "none", gapSpaceStyle: style, unbreakable: true }
      } else {
        current.unbreakable = true
      }
      current.pieces.push({
        text,
        style,
        startOffset: runStart,
        endOffset: runStart + text.length,
        startEdge: run.startEdge ?? 0,
        endEdge: run.endEdge ?? 0,
        unbreakable: true,
      })
      continue
    }

    let i = 0
    while (i < text.length) {
      if (isAsciiSpace(text.charCodeAt(i))) {
        flush("space", style)
        while (i < text.length && isAsciiSpace(text.charCodeAt(i))) i++
        continue
      }
      const segStart = i
      while (i < text.length && !isAsciiSpace(text.charCodeAt(i))) i++
      const slice = text.slice(segStart, i)
      const absStart = runStart + segStart
      const absEnd = runStart + i
      if (!current) {
        current = { pieces: [], gapKindAfter: "none", gapSpaceStyle: style, unbreakable: false }
      }
      current.pieces.push({
        text: slice,
        style,
        startOffset: absStart,
        endOffset: absEnd,
        startEdge: segStart === 0 ? (run.startEdge ?? 0) : 0,
        endEdge: i === text.length ? (run.endEdge ?? 0) : 0,
        unbreakable: false,
      })
    }
  }

  flush("none", "")
  return splitExplicitHyphens(tokens)
}

type BilingualCharKind = "space" | "open" | "close" | "cjk" | "latin"

function classifyBilingualGrapheme(g: string): BilingualCharKind {
  if (g.length === 1 && isAsciiSpace(g.charCodeAt(0))) return "space"
  if (KINSOKU_OPEN_RE.test(g)) return "open"
  if (KINSOKU_CLOSE_RE.test(g)) return "close"
  if (HAN_KANA_RE.test(g)) return "cjk"
  return "latin"
}

/**
 * Bilingual CJK-Aware Kinsoku Break Graph Tokenizer (UAX #14 / W3C clreq):
 * - Han/Kana ideographs break individually with 0px glue.
 * - KinsokuOpen [（《「『【〈〔“‘] glues to the following token (never ends a line).
 * - KinsokuClose [，。、；：！？）》」』】〉〕”’] glues to the preceding token (never starts a line).
 * - Latin words and unbreakable runs remain intact; CJK<->Latin boundaries without ASCII
 *   whitespace receive a 0.25em virtual autospace credit.
 */
function tokenizeBilingualRuns(runs: readonly JustifyRun[]): RawToken[] {
  const tokens: RawToken[] = []
  let current: RawToken | null = null
  let currentTailKind: BilingualCharKind | null = null
  let offset = 0

  const appendToCurrent = (piece: RawPiece, tailKind: BilingualCharKind) => {
    if (!current) {
      current = { pieces: [piece], gapKindAfter: "none", gapSpaceStyle: piece.style, unbreakable: piece.unbreakable }
    } else {
      const last = current.pieces[current.pieces.length - 1]
      if (
        last &&
        last.style === piece.style &&
        last.unbreakable === piece.unbreakable &&
        last.endOffset === piece.startOffset &&
        last.endEdge === 0 &&
        piece.startEdge === 0
      ) {
        last.text += piece.text
        last.endOffset = piece.endOffset
      } else {
        current.pieces.push(piece)
      }
      if (piece.unbreakable) current.unbreakable = true
    }
    currentTailKind = tailKind
  }

  const flush = (gapKind: RawToken["gapKindAfter"], gapStyle: string) => {
    if (current) {
      current.gapKindAfter = gapKind
      current.gapSpaceStyle = gapStyle
      tokens.push(current)
      current = null
      currentTailKind = null
    }
  }

  for (const run of runs) {
    const text = run.text
    const style = run.style ?? ""
    const runStart = offset
    offset += text.length
    if (!text.length) continue

    if (run.kind === "unbreakable") {
      if (current && currentTailKind !== "open") {
        flush(currentTailKind === "cjk" || currentTailKind === "close" ? "cjk-latin" : "cjk", style)
      }
      appendToCurrent(
        {
          text,
          style,
          startOffset: runStart,
          endOffset: runStart + text.length,
          startEdge: run.startEdge ?? 0,
          endEdge: run.endEdge ?? 0,
          unbreakable: true,
        },
        "latin",
      )
      continue
    }

    const segments = graphemeSegmenter
      ? Array.from(graphemeSegmenter.segment(text), (s) => ({ segment: s.segment, index: s.index }))
      : Array.from(text, (ch, idx) => ({ segment: ch, index: idx }))

    let lastWasSpace = false
    for (let s = 0; s < segments.length; s++) {
      const { segment: g, index: relIdx } = segments[s]
      const kind = classifyBilingualGrapheme(g)
      if (kind === "space") {
        if (!lastWasSpace) flush("space", style)
        lastWasSpace = true
        continue
      }
      lastWasSpace = false
      const absStart = runStart + relIdx
      const absEnd = absStart + g.length
      const piece: RawPiece = {
        text: g,
        style,
        startOffset: absStart,
        endOffset: absEnd,
        startEdge: relIdx === 0 ? (run.startEdge ?? 0) : 0,
        endEdge: relIdx + g.length === text.length ? (run.endEdge ?? 0) : 0,
        unbreakable: false,
      }

      if (kind === "close") {
        // Never start a new line: always glue to the preceding token.
        appendToCurrent(piece, "close")
      } else if (kind === "open") {
        // Never end a line: break BEFORE open (unless previous was also open), then glue next char.
        // Full-width CJK open punctuation already carries leading half-em space, so use 0px glue.
        if (current && currentTailKind !== "open") {
          flush("cjk", style)
        }
        appendToCurrent(piece, "open")
      } else if (kind === "cjk") {
        if (current && currentTailKind !== "open") {
          flush(currentTailKind === "latin" ? "cjk-latin" : "cjk", style)
        }
        appendToCurrent(piece, "cjk")
      } else {
        // "latin"
        if (current && currentTailKind !== "latin" && currentTailKind !== "open") {
          // Only insert 0.25em autospace directly after a Han/Kana ideograph (not after full-width close punct).
          flush(currentTailKind === "cjk" ? "cjk-latin" : "cjk", style)
        }
        appendToCurrent(piece, "latin")
      }
    }
  }

  flush("none", "")
  return splitExplicitHyphens(tokens)
}

/** Splits non-unbreakable compound tokens on internal explicit hyphens (- or \u2010). */
function splitExplicitHyphens(tokens: RawToken[]): RawToken[] {
  const result: RawToken[] = []
  for (const tok of tokens) {
    if (tok.unbreakable || tok.pieces.length !== 1) {
      result.push(tok)
      continue
    }
    const piece = tok.pieces[0]
    const txt = piece.text
    if (txt.length < 5 || (!txt.includes("-") && !txt.includes("\u2010"))) {
      result.push(tok)
      continue
    }
    const cutPoints: number[] = []
    for (let i = 2; i <= txt.length - 3; i++) {
      const code = txt.charCodeAt(i)
      if ((code === 0x2d || code === 0x2010) && txt.charCodeAt(i - 1) !== 0x2d && txt.charCodeAt(i + 1) !== 0x2d) {
        cutPoints.push(i + 1)
      }
    }
    if (cutPoints.length === 0) {
      result.push(tok)
      continue
    }
    let prev = 0
    for (let c = 0; c <= cutPoints.length; c++) {
      const next = c < cutPoints.length ? cutPoints[c] : txt.length
      const sub = txt.slice(prev, next)
      const isLastSub = c === cutPoints.length
      result.push({
        pieces: [
          {
            text: sub,
            style: piece.style,
            startOffset: piece.startOffset + prev,
            endOffset: piece.startOffset + next,
            startEdge: prev === 0 ? piece.startEdge : 0,
            endEdge: isLastSub ? piece.endEdge : 0,
            unbreakable: false,
          },
        ],
        gapKindAfter: isLastSub ? tok.gapKindAfter : "explicit-hyphen",
        gapSpaceStyle: isLastSub ? tok.gapSpaceStyle : piece.style,
        unbreakable: false,
      })
      prev = next
    }
  }
  return result
}

function countInternalSpaces(text: string, unbreakable: boolean): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 0x00a0 || (unbreakable && code === 0x20)) count++
  }
  return count
}

function buildHyphenDataForWords(
  words: readonly PreparedWord[],
  measure: TextMeasurer,
  minWordLength: number,
): (HyphenWordData | null)[] {
  const cache = new Map<string, Map<string, number>>()
  const result: (HyphenWordData | null)[] = new Array(words.length).fill(null)

  for (let w = 0; w < words.length; w++) {
    const word = words[w]
    if (word.unbreakable) continue

    let splits: number[] = []
    let isSoft: boolean[] = []

    if (word.softHyphens.length > 0) {
      splits = [...word.softHyphens]
      isSoft = splits.map(() => true)
    } else if (word.text.length >= minWordLength) {
      splits = hyphenateEnglishWord(word.text, minWordLength)
      isSoft = splits.map(() => false)
    }

    if (splits.length === 0) continue

    const style = word.style
    const hyphenWidth = measureCached(cache, measure, "-", style)
    const boundaries = [0, ...splits, word.text.length]
    const k = boundaries.length - 1
    const stride = k + 1
    const fragWidths = new Float64Array(stride * stride)
    const fragHyphenWidths = new Float64Array(stride * stride)
    const fragChars = new Float64Array(stride * stride)
    const fragNbsp = new Float64Array(stride * stride)

    for (let a = 0; a < k; a++) {
      for (let b = a + 1; b <= k; b++) {
        const rawSlice = word.text.slice(boundaries[a], boundaries[b])
        const cleanSlice = rawSlice.includes("\u00AD") ? rawSlice.replaceAll("\u00AD", "") : rawSlice
        const idx = a * stride + b
        fragWidths[idx] = measureCached(cache, measure, cleanSlice, style)
        fragHyphenWidths[idx] =
          b < k ? measureCached(cache, measure, cleanSlice + "-", style) : fragWidths[idx]
        fragChars[idx] = countLetterSpaceableGraphemes(cleanSlice)
        fragNbsp[idx] = countInternalSpaces(cleanSlice, false)
      }
    }

    result[w] = {
      splits,
      isSoft,
      fragCount: k,
      hyphenWidth,
      fragWidths,
      fragHyphenWidths,
      fragChars,
      fragNbsp,
    }
  }

  return result
}

/**
 * Phase 1: Tokenizes, deduplicates width measurement, and computes flat Float64Array
 * prefix sums for O(1) candidate line evaluation inside breakLines.
 */
export function prepareParagraph(
  input: string | readonly JustifyRun[],
  measure: TextMeasurer,
  options?: JustifyOptions,
): PreparedParagraph {
  const runs: readonly JustifyRun[] =
    typeof input === "string" ? [{ text: input, style: "", kind: "text" }] : input

  return prepareTokens(tokenizeParagraph(runs), measure, options)
}

function tokenizeParagraph(runs: readonly JustifyRun[]) {
  let fullText = ""
  for (let i = 0; i < runs.length; i++) fullText += runs[i].text
  const { tier, cjkRatio } = classifyParagraphScript(fullText)
  const baseStyle = runs[0]?.style ?? ""
  const rawTokens = tier === "latin" ? tokenizeLatinRuns(runs) : tokenizeBilingualRuns(runs)
  return { fullText, tier, cjkRatio, baseStyle, rawTokens }
}

type ParagraphTokens = ReturnType<typeof tokenizeParagraph>

// Prime exactly the substrings the solver reads, including optical punctuation,
// explicit hyphen fragments, mixed-script runs, and soft-hyphen-free words.
type WidthProbe = { text: string; style?: string; fragment?: boolean }

function queueTokenWidths(tokens: ParagraphTokens, pending: WidthProbe[]): void {
  const queue = (text: string, style: string, fragment = false) => {
    if (text && !style.startsWith("atom:")) pending.push({ text, style, fragment })
  }
  queue(" ", tokens.baseStyle)
  if (tokens.tier !== "latin") queue("中", tokens.baseStyle)
  let afterHyphen = false
  for (const token of tokens.rawTokens) {
    const beforeHyphen = token.gapKindAfter === "explicit-hyphen"
    let text = ""
    for (const piece of token.pieces) {
      text += piece.text
      queue(piece.text.replaceAll("\u00ad", ""), piece.style, beforeHyphen || afterHyphen)
    }
    afterHyphen = beforeHyphen
    if (token.gapKindAfter === "space") queue(" ", token.gapSpaceStyle)
    const start = START_QUOTE_RE.exec(text)
    if (start) queue(start[0], token.pieces[0].style, true)
    const end = token.gapKindAfter === "explicit-hyphen" ? text.slice(-1)
      : (tokens.tier !== "latin" ? CJK_END_HANG_RE.exec(text)?.[0] : undefined) ?? LATIN_END_HANG_RE.exec(text)?.[0]
    if (end) queue(end, token.pieces[token.pieces.length - 1].style, end !== "-")
  }
}

function prepareTokens(
  { fullText, tier, cjkRatio, baseStyle, rawTokens }: ParagraphTokens,
  measure: TextMeasurer,
  options?: JustifyOptions,
): PreparedParagraph {
  const measureCache = new Map<string, Map<string, number>>()
  const rawSpace = measureCached(measureCache, measure, " ", baseStyle)
  const spaceWidth = rawSpace > 0 ? rawSpace : 4
  const cjkEmWidth =
    tier !== "latin" ? Math.max(spaceWidth * 2, measureCached(measureCache, measure, "中", baseStyle)) : spaceWidth * 2

  const wordCount = rawTokens.length

  const words: PreparedWord[] = new Array(wordCount)
  const prefixWordWidth = new Float64Array(wordCount + 1)
  const prefixGapWidth = new Float64Array(wordCount + 1)
  const prefixWordChars = new Float64Array(wordCount + 1)
  const prefixGapChars = new Float64Array(wordCount + 1)
  const prefixWordSpaces = new Float64Array(wordCount + 1)
  const prefixGapSpaces = new Float64Array(wordCount + 1)
  const rawStartHangs = new Float64Array(wordCount)
  const rawEndHangs = new Float64Array(wordCount)

  let maxStartHang = 0
  let maxEndHang = 0

  for (let w = 0; w < wordCount; w++) {
    const tok = rawTokens[w]
    let text = ""
    let width = 0
    let characters = 0
    let nbsp = 0
    const firstPiece = tok.pieces[0]
    const lastPiece = tok.pieces[tok.pieces.length - 1]

    for (let p = 0; p < tok.pieces.length; p++) {
      const piece = tok.pieces[p]
      text += piece.text
      const cleanText = piece.text.includes("\u00AD") ? piece.text.replaceAll("\u00AD", "") : piece.text
      width += measureCached(measureCache, measure, cleanText, piece.style) + piece.startEdge + piece.endEdge
      characters += countLetterSpaceableGraphemes(cleanText)
      nbsp += countInternalSpaces(cleanText, piece.unbreakable)
    }

    // Soft hyphen positions within this word.
    const softHyphens: number[] = []
    if (!tok.unbreakable && text.includes("\u00AD")) {
      for (let i = 1; i < text.length - 1; i++) {
        if (text.charCodeAt(i) === 0x00ad) softHyphens.push(i)
      }
    }

    // Optical opening quote protrusion.
    let rawStartHang = 0
    let startHangLength = 0
    const startMatch = START_QUOTE_RE.exec(text)
    if (startMatch) {
      rawStartHang = measureCached(measureCache, measure, startMatch[0], firstPiece.style)
      startHangLength = startMatch[0].length
      if (rawStartHang > maxStartHang) maxStartHang = rawStartHang
    }

    // Optical trailing punctuation / hyphen / CJK half-width punctuation protrusion.
    let rawEndHang = 0
    let endHangLength = 0
    if (tok.gapKindAfter === "explicit-hyphen") {
      rawEndHang = measureCached(measureCache, measure, text[text.length - 1], lastPiece.style)
      endHangLength = 1
    } else if (tier !== "latin" && CJK_END_HANG_RE.test(text)) {
      const m = CJK_END_HANG_RE.exec(text)!
      // Full-width CJK punctuation carries trailing half-em whitespace (W3C clreq §3.1.6).
      rawEndHang = measureCached(measureCache, measure, m[0], lastPiece.style) * 0.5
      endHangLength = m[0].length
    } else {
      const m = LATIN_END_HANG_RE.exec(text)
      if (m) {
        rawEndHang = measureCached(measureCache, measure, m[0], lastPiece.style)
        endHangLength = m[0].length
      }
    }
    if (rawEndHang > maxEndHang) maxEndHang = rawEndHang

    // Gap metrics following this word.
    let gapAfterWidth = 0
    let gapAfterSpaces = 0
    let gapAfterChars = 0
    let breakAfterPenalty = 0
    let explicitHyphenAfter = false

    if (w < wordCount - 1) {
      if (tok.gapKindAfter === "space") {
        const sw = measureCached(measureCache, measure, " ", tok.gapSpaceStyle)
        gapAfterWidth = sw > 0 ? sw : spaceWidth
        gapAfterSpaces = 1
        gapAfterChars = 1
      } else if (tok.gapKindAfter === "cjk-latin") {
        gapAfterWidth = cjkEmWidth * CJK_LATIN_AUTOSPACE_EM
        gapAfterSpaces = 0
        gapAfterChars = 0
      } else if (tok.gapKindAfter === "explicit-hyphen") {
        gapAfterWidth = 0
        gapAfterSpaces = 0
        gapAfterChars = 0
        breakAfterPenalty = EXPLICIT_HYPHEN_PENALTY
        explicitHyphenAfter = true
      }
    }

    const preparedWord: PreparedWord = {
      text,
      style: firstPiece.style,
      startOffset: firstPiece.startOffset,
      endOffset: lastPiece.endOffset,
      width,
      characters,
      noBreakSpaces: nbsp,
      unbreakable: tok.unbreakable,
      gapAfterWidth,
      gapAfterSpaces,
      gapAfterChars,
      breakAfterPenalty,
      explicitHyphenAfter,
      rawStartHang,
      startHangLength,
      rawEndHang,
      endHangLength,
      softHyphens,
    }

    words[w] = preparedWord
    prefixWordWidth[w + 1] = prefixWordWidth[w] + width
    prefixGapWidth[w + 1] = prefixGapWidth[w] + gapAfterWidth
    prefixWordChars[w + 1] = prefixWordChars[w] + characters
    prefixGapChars[w + 1] = prefixGapChars[w] + gapAfterChars
    prefixWordSpaces[w + 1] = prefixWordSpaces[w] + nbsp
    prefixGapSpaces[w + 1] = prefixGapSpaces[w] + gapAfterSpaces
    rawStartHangs[w] = rawStartHang
    rawEndHangs[w] = rawEndHang
  }

  const hyphenCache = new Map<number, (HyphenWordData | null)[]>()
  if (options?.hyphenate) {
    const minLen = options.minWordLength ?? FAST_JUSTIFY_DEFAULTS.minWordLength
    hyphenCache.set(minLen, buildHyphenDataForWords(words, measure, minLen))
  }

  return {
    text: fullText,
    tier,
    cjkRatio,
    spaceWidth,
    words,
    prefixWordWidth,
    prefixGapWidth,
    prefixWordChars,
    prefixGapChars,
    prefixWordSpaces,
    prefixGapSpaces,
    rawStartHangs,
    rawEndHangs,
    maxStartHang,
    maxEndHang,
    _measure: measure,
    _hyphenCache: hyphenCache,
    _graphCache: new Map(),
  }
}

/* -------------------------------------------------------------------------- */
/* Phase 2 & 3: 3-Pass Knuth–Plass DP Solver (< 0.1ms warm)                   */
/* -------------------------------------------------------------------------- */

type ScratchFit = {
  naturalWidth: number
  targetWidth: number
  wordSpacing: number
  letterSpacing: number
  startHang: number
  endHang: number
  residual: number
  spaces: number
  characters: number
  fitness: 0 | 1 | 2 | 3
  baseDemerits: number
  feasible: boolean
}

const SCRATCH_FIT: ScratchFit = {
  naturalWidth: 0,
  targetWidth: 0,
  wordSpacing: 0,
  letterSpacing: 0,
  startHang: 0,
  endHang: 0,
  residual: 0,
  spaces: 0,
  characters: 0,
  fitness: 1,
  baseDemerits: 0,
  feasible: false,
}

// Reusable flat DP workspace so warm breakLines calls perform zero typed-array allocations.
let dpCap = 0
let dpCosts = new Float64Array(0)
let dpPrevNode = new Int32Array(0)
let dpPrevFit = new Int32Array(0)
let dpReachable = new Uint8Array(0)
let dpHasAny = new Uint8Array(0)
let dpBestCost = new Float64Array(0)

function ensureDpWorkspace(nodeCount: number): void {
  if (nodeCount <= dpCap) return
  const nextCap = Math.max(64, nodeCount * 2)
  const states = nextCap * 4
  dpCap = nextCap
  dpCosts = new Float64Array(states)
  dpPrevNode = new Int32Array(states)
  dpPrevFit = new Int32Array(states)
  dpReachable = new Uint8Array(states)
  dpHasAny = new Uint8Array(nextCap)
  dpBestCost = new Float64Array(nextCap)
}

type ResolvedOptions = {
  mode: "balanced" | "strict"
  stretch: number
  shrink: number
  letterSpacing: number
  hangPunctuation: number
  hangQuotes: number
  lastLineFill: number
  hyphenate: boolean
  minWordLength: number
  lineCount: number | "ragged" | undefined
}

function resolveOptions(options: JustifyOptions | undefined, tier: JustifyScriptTier): ResolvedOptions {
  const mode = options?.mode ?? FAST_JUSTIFY_DEFAULTS.mode
  const rawStretch = Math.max(0, options?.stretch ?? FAST_JUSTIFY_DEFAULTS.stretch)
  const stretch = tier === "latin" ? rawStretch : Math.min(rawStretch, MIXED_MAX_STRETCH)
  const shrink = Math.min(1, Math.max(0, options?.shrink ?? FAST_JUSTIFY_DEFAULTS.shrink))
  const letterSpacing =
    options?.letterSpacing !== undefined
      ? Math.max(0, options.letterSpacing)
      : tier === "latin"
        ? FAST_JUSTIFY_DEFAULTS.letterSpacing
        : MIXED_MAX_LETTER_SPACING
  const hangPunctuation = Math.min(1, Math.max(0, options?.hangPunctuation ?? FAST_JUSTIFY_DEFAULTS.hangPunctuation))
  const hangQuotes = Math.min(1, Math.max(0, options?.hangQuotes ?? FAST_JUSTIFY_DEFAULTS.hangQuotes))
  const lastLineFill = Math.min(1, Math.max(0, options?.lastLineFill ?? FAST_JUSTIFY_DEFAULTS.lastLineFill))
  const hyphenate = options?.hyphenate ?? FAST_JUSTIFY_DEFAULTS.hyphenate
  const minWordLength = Math.max(5, options?.minWordLength ?? FAST_JUSTIFY_DEFAULTS.minWordLength)
  return {
    mode,
    stretch,
    shrink,
    letterSpacing,
    hangPunctuation,
    hangQuotes,
    lastLineFill,
    hyphenate,
    minWordLength,
    lineCount: options?.lineCount,
  }
}

type BreakGraph = {
  readonly count: number // number of break nodes (0 .. count - 1), lastBreak = count - 1
  readonly nodeWord: Int32Array
  readonly nodeFrag: Int32Array // 0 = start of nodeWord, >0 = internal split inside nodeWord
  readonly nodePenalty: Float64Array
  readonly nodeIsHyphen: Uint8Array
  readonly hyphenData: (HyphenWordData | null)[] | null
  readonly wholeWordOnly: boolean
  readonly hasMonotoneMinWidths: boolean
}

function buildBreakGraph(prepared: PreparedParagraph, opts: ResolvedOptions): BreakGraph {
  const cacheKey = `${opts.hyphenate ? opts.minWordLength : 0}|${opts.letterSpacing}|${opts.shrink}`
  const cachedGraph = prepared._graphCache.get(cacheKey)
  if (cachedGraph) return cachedGraph

  const words = prepared.words
  const W = words.length
  const s = prepared.spaceWidth

  let hyphenData: (HyphenWordData | null)[] | null = null
  let hasInternalSplits = false

  if (opts.hyphenate) {
    hyphenData = prepared._hyphenCache.get(opts.minWordLength) ?? null
    if (!hyphenData) {
      hyphenData = buildHyphenDataForWords(words, prepared._measure, opts.minWordLength)
      prepared._hyphenCache.set(opts.minWordLength, hyphenData)
    }
    for (let w = 0; w < W; w++) {
      if (hyphenData[w]) {
        hasInternalSplits = true
        break
      }
    }
  } else {
    // Soft hyphens (\u00AD) are always honored when present in the text.
    let anySoft = false
    for (let w = 0; w < W; w++) {
      if (words[w].softHyphens.length > 0) {
        anySoft = true
        break
      }
    }
    if (anySoft) {
      hyphenData = buildHyphenDataForWords(words, prepared._measure, 100000)
      hasInternalSplits = true
    }
  }

  let hasMonotoneMinWidths = true
  for (let w = 0; w < W; w++) {
    const wd = words[w]
    const minW = wd.width - wd.characters * opts.letterSpacing - wd.noBreakSpaces * s * opts.shrink
    const minGap = wd.gapAfterWidth - wd.gapAfterChars * opts.letterSpacing - wd.gapAfterSpaces * s * opts.shrink
    if (minW < 0 || minGap < -0.5) {
      hasMonotoneMinWidths = false
      break
    }
  }

  if (!hasInternalSplits) {
    const count = W + 1
    const nodeWord = new Int32Array(count)
    const nodeFrag = new Int32Array(count)
    const nodePenalty = new Float64Array(count)
    const nodeIsHyphen = new Uint8Array(count)
    for (let w = 0; w <= W; w++) {
      nodeWord[w] = w
      nodeFrag[w] = 0
      if (w > 0) {
        const prev = words[w - 1]
        nodePenalty[w] = prev.breakAfterPenalty
        nodeIsHyphen[w] = prev.explicitHyphenAfter ? 1 : 0
      }
    }
    const wholeGraph: BreakGraph = {
      count,
      nodeWord,
      nodeFrag,
      nodePenalty,
      nodeIsHyphen,
      hyphenData: null,
      wholeWordOnly: true,
      hasMonotoneMinWidths,
    }
    prepared._graphCache.set(cacheKey, wholeGraph)
    return wholeGraph
  }

  // Count total break nodes including internal hyphenation points.
  let total = 1
  for (let w = 0; w < W; w++) {
    const hd = hyphenData![w]
    total += hd ? hd.fragCount : 1
  }

  const nodeWord = new Int32Array(total)
  const nodeFrag = new Int32Array(total)
  const nodePenalty = new Float64Array(total)
  const nodeIsHyphen = new Uint8Array(total)

  let b = 0
  nodeWord[b] = 0
  nodeFrag[b] = 0
  b++

  for (let w = 0; w < W; w++) {
    const hd = hyphenData![w]
    if (hd) {
      for (let f = 1; f < hd.fragCount; f++) {
        nodeWord[b] = w
        nodeFrag[b] = f
        nodePenalty[b] = hd.isSoft[f - 1] ? EXPLICIT_HYPHEN_PENALTY : HYPHEN_PENALTY
        nodeIsHyphen[b] = 1
        b++
      }
    }
    const prev = words[w]
    nodeWord[b] = w + 1
    nodeFrag[b] = 0
    nodePenalty[b] = prev.breakAfterPenalty
    nodeIsHyphen[b] = prev.explicitHyphenAfter ? 1 : 0
    b++
  }

  const hyphGraph: BreakGraph = {
    count: total,
    nodeWord,
    nodeFrag,
    nodePenalty,
    nodeIsHyphen,
    hyphenData,
    wholeWordOnly: false,
    hasMonotoneMinWidths,
  }
  prepared._graphCache.set(cacheKey, hyphGraph)
  return hyphGraph
}

/**
 * Evaluates a candidate line [startNode, endNode] in O(1) time into SCRATCH_FIT.
 */
function fitCandidateLine(
  prepared: PreparedParagraph,
  graph: BreakGraph,
  startNode: number,
  endNode: number,
  width: number,
  pass: 0 | 1 | 2,
  opts: ResolvedOptions,
  out: ScratchFit,
): boolean {
  const lastBreak = graph.count - 1
  const isLast = endNode === lastBreak
  const s = prepared.spaceWidth

  let N: number
  let G: number
  let C: number
  let H_s: number
  let H_e: number

  if (graph.wholeWordOnly) {
    const i = startNode
    const j = endNode
    N =
      prepared.prefixWordWidth[j] -
      prepared.prefixWordWidth[i] +
      (prepared.prefixGapWidth[j - 1] - prepared.prefixGapWidth[i])
    G =
      prepared.prefixWordSpaces[j] -
      prepared.prefixWordSpaces[i] +
      (prepared.prefixGapSpaces[j - 1] - prepared.prefixGapSpaces[i])
    C =
      prepared.prefixWordChars[j] -
      prepared.prefixWordChars[i] +
      (prepared.prefixGapChars[j - 1] - prepared.prefixGapChars[i])
    H_s = prepared.rawStartHangs[i] * opts.hangQuotes
    H_e = prepared.rawEndHangs[j - 1] * opts.hangPunctuation
  } else {
    const sw = graph.nodeWord[startNode]
    const sf = graph.nodeFrag[startNode]
    const ew = graph.nodeWord[endNode]
    const ef = graph.nodeFrag[endNode]
    const hData = graph.hyphenData!

    if (sw === ew && ef > sf) {
      // Single-word mid-word fragment [sf, ef) inside word sw.
      const hd = hData[sw]!
      const idx = sf * (hd.fragCount + 1) + ef
      N = hd.fragHyphenWidths[idx]
      G = hd.fragNbsp[idx]
      C = hd.fragChars[idx] + 1 // trailing '-'
      H_s = sf === 0 ? prepared.rawStartHangs[sw] * opts.hangQuotes : 0
      H_e = hd.hyphenWidth * opts.hangPunctuation
    } else {
      const fullStart = sf > 0 ? sw + 1 : sw
      const fullEnd = ew
      N = 0
      G = 0
      C = 0

      if (sf > 0) {
        const hd = hData[sw]!
        const idx = sf * (hd.fragCount + 1) + hd.fragCount
        N += hd.fragWidths[idx]
        G += hd.fragNbsp[idx]
        C += hd.fragChars[idx]
        // Gap after word sw into fullStart (or ew).
        const wd = prepared.words[sw]
        N += wd.gapAfterWidth
        G += wd.gapAfterSpaces
        C += wd.gapAfterChars
      }

      if (fullEnd > fullStart) {
        N += prepared.prefixWordWidth[fullEnd] - prepared.prefixWordWidth[fullStart]
        G += prepared.prefixWordSpaces[fullEnd] - prepared.prefixWordSpaces[fullStart]
        C += prepared.prefixWordChars[fullEnd] - prepared.prefixWordChars[fullStart]
        const gapEnd = ef > 0 ? fullEnd : fullEnd - 1
        if (gapEnd > fullStart) {
          N += prepared.prefixGapWidth[gapEnd] - prepared.prefixGapWidth[fullStart]
          G += prepared.prefixGapSpaces[gapEnd] - prepared.prefixGapSpaces[fullStart]
          C += prepared.prefixGapChars[gapEnd] - prepared.prefixGapChars[fullStart]
        }
      }

      if (ef > 0) {
        const hd = hData[ew]!
        const idx = ef // 0 * stride + ef
        N += hd.fragHyphenWidths[idx]
        G += hd.fragNbsp[idx]
        C += hd.fragChars[idx] + 1
      }

      H_s = sf === 0 ? prepared.rawStartHangs[sw] * opts.hangQuotes : 0
      H_e =
        ef > 0
          ? hData[ew]!.hyphenWidth * opts.hangPunctuation
          : prepared.rawEndHangs[ew - 1] * opts.hangPunctuation
    }
  }

  const T = width + H_e + H_s
  const delta = isLast && N <= T ? 0 : T - N

  const spaceBudget = G * s * (delta >= 0 ? opts.stretch : opts.shrink)
  const letterBudget = C * opts.letterSpacing
  const K = spaceBudget + letterBudget

  const absDelta = Math.abs(delta)
  const sign = delta >= 0 ? 1 : -1
  const r = K > 0 ? Math.min(1, absDelta / K) : 0

  let wordSpacing = G > 0 ? (sign * r * spaceBudget) / G : 0
  let letterSpacing = C > 0 ? sign * r * opts.letterSpacing : 0
  const residual0 = delta - sign * r * K
  let residual = residual0

  // Balanced-mode relaxation.
  if (opts.mode === "balanced" && residual0 !== 0) {
    if (prepared.tier === "latin") {
      if (G > 0) {
        const minWs = -s * opts.shrink
        const relaxedWs = wordSpacing + residual0 / G
        if (relaxedWs >= minWs) {
          wordSpacing = relaxedWs
          residual = 0
        } else {
          wordSpacing = minWs
          residual = delta - (G * wordSpacing + C * letterSpacing)
        }
      }
    } else {
      // Bilingual CJK/Mixed guardrail: cap ASCII wordSpacing at MIXED_MAX_STRETCH (0.45 * s)
      // so English terms never create rivers; distribute positive slack smoothly across graphemes.
      if (residual0 > 0) {
        let rem = residual0
        if (G > 0) {
          const maxWs = s * Math.min(opts.stretch, MIXED_MAX_STRETCH)
          const room = Math.max(0, maxWs - wordSpacing)
          const addWs = Math.min(room, rem / G)
          wordSpacing += addWs
          rem -= addWs * G
        }
        if (rem > 0 && C > 1 && endNode - startNode > 1) {
          const maxExtraLs = pass === 0 ? opts.letterSpacing * 0.6 : Math.max(opts.letterSpacing * 3, s * 0.8)
          const addLs = Math.min(maxExtraLs, rem / C)
          letterSpacing += addLs
          rem -= addLs * C
        }
        residual = Math.abs(rem) < 1e-9 ? 0 : rem
      } else if (G > 0) {
        const minWs = -s * opts.shrink
        const relaxedWs = wordSpacing + residual0 / G
        if (relaxedWs >= minWs) {
          wordSpacing = relaxedWs
          residual = 0
        } else {
          wordSpacing = minWs
          residual = delta - (G * wordSpacing + C * letterSpacing)
        }
      }
    }
  }

  // Pass feasibility gates.
  if (pass === 0) {
    if (opts.mode === "balanced") {
      if (delta > K * CBRT_2 + RESIDUAL_EPS || Math.abs(residual) > RESIDUAL_EPS) {
        out.feasible = false
        return false
      }
    } else {
      if (Math.abs(residual) > RESIDUAL_EPS) {
        out.feasible = false
        return false
      }
    }
  } else if (pass === 1) {
    const emergencyRoom = Math.min(
      EMERGENCY_STRETCH_RATIO * width,
      Math.max(G * s, prepared.tier !== "latin" ? C * 0.75 : 0),
    )
    if (residual < -RESIDUAL_EPS) {
      out.feasible = false
      return false
    }
    if (delta > K + emergencyRoom + RESIDUAL_EPS) {
      out.feasible = false
      return false
    }
    if (opts.mode === "balanced" && Math.abs(residual) > RESIDUAL_EPS && !isLast) {
      out.feasible = false
      return false
    }
  }

  // TeX fitness class (0..3).
  const u = K > 0 ? delta / K : delta === 0 ? 0 : delta > 0 ? 10 : -10
  const fitness: 0 | 1 | 2 | 3 = u < -0.5 ? 0 : u <= 0.5 ? 1 : u <= 1.0 ? 2 : 3

  // Strain (cubic badness).
  let strain: number
  if (pass === 1 && delta > 0) {
    const emergencyDenom = Math.max(s, K + Math.min(EMERGENCY_STRETCH_RATIO * width, G * s))
    const ratio = delta / emergencyDenom
    strain = 100 * ratio * ratio * ratio
  } else if (opts.mode === "balanced") {
    const denom = Math.max(K, G * s, s)
    const eff = r + Math.abs(residual0) / denom
    strain = 100 * eff * eff * eff
  } else {
    strain = 100 * r * r * r
  }

  const weightedStrain = delta < 0 ? strain * COMPRESSION_PENALTY : strain

  let overflowPenalty = 0
  if (Math.abs(residual) > RESIDUAL_EPS) {
    if (opts.mode === "balanced" && residual < 0) {
      overflowPenalty = 1e6 + 1e4 * residual * residual
    } else {
      overflowPenalty = 1e4 + 100 * residual * residual
    }
  }

  let endingCost = 0
  if (isLast && startNode > 0 && opts.lastLineFill > 0) {
    const deficit = opts.lastLineFill * width - N
    if (deficit > 0) {
      const denom = Math.max(s, G * s * opts.stretch + C * opts.letterSpacing)
      const ratio = deficit / denom
      endingCost = Math.min(MAX_ENDING_COST, 100 * ratio * ratio * ratio)
    }
  }

  out.naturalWidth = N
  out.targetWidth = T
  out.wordSpacing = wordSpacing
  out.letterSpacing = letterSpacing
  out.startHang = H_s
  out.endHang = isLast && N <= width ? 0 : H_e
  out.residual = residual
  out.spaces = G
  out.characters = C
  out.fitness = fitness
  out.baseDemerits = 1 + weightedStrain + overflowPenalty + endingCost + graph.nodePenalty[endNode]
  out.feasible = true
  return true
}

/** Computes a fast greedy upper bound for the current pass to prune suboptimal DP branches. */
function computeGreedyUpperBound(
  prepared: PreparedParagraph,
  graph: BreakGraph,
  width: number,
  pass: 0 | 1 | 2,
  opts: ResolvedOptions,
): number {
  const lastBreak = graph.count - 1
  let start = 0
  let prevFitness: 0 | 1 | 2 | 3 = 1
  let total = 0

  while (start < lastBreak) {
    let bestEnd = -1
    let bestLineDemerits = Infinity
    let bestFit: 0 | 1 | 2 | 3 = 1

    for (let end = start + 1; end <= lastBreak; end++) {
      if (!fitCandidateLine(prepared, graph, start, end, width, pass, opts, SCRATCH_FIT)) {
        if (bestEnd !== -1 && SCRATCH_FIT.naturalWidth > width + prepared.maxStartHang + prepared.maxEndHang) {
          break
        }
        continue
      }
      bestEnd = end
      let d = SCRATCH_FIT.baseDemerits
      if (start > 0 && Math.abs(SCRATCH_FIT.fitness - prevFitness) > 1) d += ADJACENT_PENALTY
      if (graph.nodeIsHyphen[start] && graph.nodeIsHyphen[end]) d += CONSECUTIVE_HYPHEN_PENALTY
      if (end === lastBreak && graph.nodeIsHyphen[start]) d += FINAL_HYPHEN_PENALTY
      bestLineDemerits = d
      bestFit = SCRATCH_FIT.fitness
    }

    if (bestEnd === -1) return Infinity
    total += bestLineDemerits
    prevFitness = bestFit
    start = bestEnd
  }

  return total * (1 + 1e-9)
}

function isOverflowForced(prepared: PreparedParagraph, graph: BreakGraph, width: number, opts: ResolvedOptions): boolean {
  const s = prepared.spaceWidth
  if (graph.wholeWordOnly) {
    const words = prepared.words
    for (let w = 0; w < words.length; w++) {
      const wd = words[w]
      const minW = wd.width - wd.characters * opts.letterSpacing - wd.noBreakSpaces * s * opts.shrink
      const maxH = wd.rawStartHang * opts.hangQuotes + wd.rawEndHang * opts.hangPunctuation
      if (minW > width + maxH + RESIDUAL_EPS) return true
    }
    return false
  }
  for (let b = 0; b < graph.count - 1; b++) {
    if (!fitCandidateLine(prepared, graph, b, b + 1, width, 1, opts, SCRATCH_FIT) && SCRATCH_FIT.residual < -RESIDUAL_EPS) {
      return true
    }
  }
  return false
}

function runDpPass(
  prepared: PreparedParagraph,
  graph: BreakGraph,
  width: number,
  pass: 0 | 1 | 2,
  opts: ResolvedOptions,
): { breaks: number[]; totalDemerits: number } | null {
  const M = graph.count
  const lastBreak = M - 1
  ensureDpWorkspace(M)

  const stateCount = M * 4
  dpCosts.fill(Infinity, 0, stateCount)
  dpReachable.fill(0, 0, stateCount)
  dpHasAny.fill(0, 0, M)
  dpBestCost.fill(Infinity, 0, M)

  dpCosts[1] = 0 // node 0 starts in fitness 1 (decent)
  dpReachable[1] = 1
  dpPrevNode[1] = -1
  dpPrevFit[1] = -1
  dpHasAny[0] = 1
  dpBestCost[0] = 0

  const costBound = computeGreedyUpperBound(prepared, graph, width, pass, opts)
  const s = prepared.spaceWidth
  const maxHangSum = prepared.maxStartHang * opts.hangQuotes + prepared.maxEndHang * opts.hangPunctuation
  const canPruneWhole = graph.wholeWordOnly && graph.hasMonotoneMinWidths && pass < 2
  const canPruneHyph = !graph.wholeWordOnly && graph.hasMonotoneMinWidths && pass < 2
  const pWordW = prepared.prefixWordWidth
  const pGapW = prepared.prefixGapWidth
  const pWordC = prepared.prefixWordChars
  const pGapC = prepared.prefixGapChars
  const pWordS = prepared.prefixWordSpaces
  const pGapS = prepared.prefixGapSpaces

  let minStart = 0

  for (let end = 1; end < M; end++) {
    const isLast = end === lastBreak
    const endIsHyphen = graph.nodeIsHyphen[end] === 1

    if (canPruneWhole) {
      while (minStart < end) {
        const N = pWordW[end] - pWordW[minStart] + (pGapW[end - 1] - pGapW[minStart])
        const G = pWordS[end] - pWordS[minStart] + (pGapS[end - 1] - pGapS[minStart])
        const C = pWordC[end] - pWordC[minStart] + (pGapC[end - 1] - pGapC[minStart])
        const minNet = N - G * s * opts.shrink - C * opts.letterSpacing
        if (minNet > width + maxHangSum + RESIDUAL_EPS) {
          minStart++
        } else {
          break
        }
      }
    } else if (canPruneHyph) {
      // Strictly admissible lower bound: full words strictly inside (startNode, endNode).
      const ew = graph.nodeWord[end]
      while (minStart < end) {
        const sw = graph.nodeWord[minStart]
        const fullStart = graph.nodeFrag[minStart] > 0 ? sw + 1 : sw
        if (ew <= fullStart) break
        const N = pWordW[ew] - pWordW[fullStart] + (pGapW[ew - 1] - pGapW[fullStart])
        const G = pWordS[ew] - pWordS[fullStart] + (pGapS[ew - 1] - pGapS[fullStart])
        const C = pWordC[ew] - pWordC[fullStart] + (pGapC[ew - 1] - pGapC[fullStart])
        const minNet = N - G * s * opts.shrink - C * opts.letterSpacing
        if (minNet > width + maxHangSum + RESIDUAL_EPS) {
          minStart++
        } else {
          break
        }
      }
    }

    let endBest = Infinity
    const scanStart = canPruneWhole || canPruneHyph ? minStart : 0

    for (let start = scanStart; start < end; start++) {
      if (!dpHasAny[start]) continue
      if (dpBestCost[start] + 1 > costBound) continue

      if (!fitCandidateLine(prepared, graph, start, end, width, pass, opts, SCRATCH_FIT)) {
        // In Pass 0, once non-last line becomes provably too loose even with zero hang,
        // every larger start > current start will be even shorter & looser.
        if (canPruneWhole && pass === 0 && !isLast) {
          const N = SCRATCH_FIT.naturalWidth
          const K = SCRATCH_FIT.spaces * s * opts.stretch + SCRATCH_FIT.characters * opts.letterSpacing
          if (width - N > K * CBRT_2 + RESIDUAL_EPS) break
        }
        continue
      }

      const fit = SCRATCH_FIT.fitness
      const baseD = SCRATCH_FIT.baseDemerits
      const startIsHyphen = graph.nodeIsHyphen[start] === 1
      let hyphenExtra = 0
      if (startIsHyphen && endIsHyphen) hyphenExtra += CONSECUTIVE_HYPHEN_PENALTY
      if (isLast && startIsHyphen) hyphenExtra += FINAL_HYPHEN_PENALTY

      const dstIdx = end * 4 + fit
      const srcBase = start * 4
      let bestForFit = dpCosts[dstIdx]
      let bestPrevFit = -1

      for (let pf = 0; pf < 4; pf++) {
        if (!dpReachable[srcBase + pf]) continue
        let cand = dpCosts[srcBase + pf] + baseD + hyphenExtra
        if (start > 0 && Math.abs(fit - pf) > 1) cand += ADJACENT_PENALTY
        if (cand < bestForFit && cand <= costBound) {
          bestForFit = cand
          bestPrevFit = pf
        }
      }

      if (bestPrevFit !== -1) {
        dpCosts[dstIdx] = bestForFit
        dpPrevNode[dstIdx] = start
        dpPrevFit[dstIdx] = bestPrevFit
        dpReachable[dstIdx] = 1
        dpHasAny[end] = 1
        if (bestForFit < endBest) endBest = bestForFit
      }
    }

    if (dpHasAny[end]) dpBestCost[end] = endBest
  }

  if (!dpHasAny[lastBreak]) return null

  let bestFit = -1
  let bestCost = Infinity
  const lastBase = lastBreak * 4
  for (let f = 0; f < 4; f++) {
    if (dpReachable[lastBase + f] && dpCosts[lastBase + f] < bestCost) {
      bestCost = dpCosts[lastBase + f]
      bestFit = f
    }
  }
  if (bestFit === -1) return null

  const breaks: number[] = []
  let curNode = lastBreak
  let curFit = bestFit
  while (curNode > 0) {
    breaks.push(curNode)
    const idx = curNode * 4 + curFit
    curNode = dpPrevNode[idx]
    curFit = dpPrevFit[idx]
  }
  breaks.push(0)
  breaks.reverse()
  return { breaks, totalDemerits: bestCost }
}

/** Exact line-count constrained DP when options.lineCount is set. */
function runFixedLineCountDp(
  prepared: PreparedParagraph,
  graph: BreakGraph,
  width: number,
  targetLines: number,
  pass: 0 | 1 | 2,
  opts: ResolvedOptions,
): { breaks: number[]; totalDemerits: number } | null {
  const M = graph.count
  const lastBreak = M - 1
  const L = Math.max(1, Math.min(targetLines, lastBreak))
  const layerStride = M * 4
  const totalStates = (L + 1) * layerStride

  const costs = new Float64Array(totalStates).fill(Infinity)
  const prevNode = new Int32Array(totalStates).fill(-1)
  const prevFit = new Int32Array(totalStates).fill(-1)
  costs[1] = 0 // line 0, node 0, fit 1

  for (let line = 1; line <= L; line++) {
    const srcLayer = (line - 1) * layerStride
    const dstLayer = line * layerStride
    const endMin = line === L ? lastBreak : line
    const endMax = line === L ? lastBreak : lastBreak - (L - line)

    for (let end = endMin; end <= endMax; end++) {
      const startMin = line === 1 ? 0 : line - 1
      const startMax = line === 1 ? 0 : end - 1
      const isLast = end === lastBreak
      const endIsHyphen = graph.nodeIsHyphen[end] === 1

      for (let start = startMin; start <= startMax; start++) {
        let anySrc = false
        for (let pf = 0; pf < 4; pf++) {
          if (costs[srcLayer + start * 4 + pf] < Infinity) {
            anySrc = true
            break
          }
        }
        if (!anySrc) continue
        if (!fitCandidateLine(prepared, graph, start, end, width, pass, opts, SCRATCH_FIT)) continue

        const fit = SCRATCH_FIT.fitness
        const baseD = SCRATCH_FIT.baseDemerits
        const startIsHyphen = graph.nodeIsHyphen[start] === 1
        let hyphenExtra = 0
        if (startIsHyphen && endIsHyphen) hyphenExtra += CONSECUTIVE_HYPHEN_PENALTY
        if (isLast && startIsHyphen) hyphenExtra += FINAL_HYPHEN_PENALTY

        const dstIdx = dstLayer + end * 4 + fit
        for (let pf = 0; pf < 4; pf++) {
          const prevC = costs[srcLayer + start * 4 + pf]
          if (prevC === Infinity) continue
          let cand = prevC + baseD + hyphenExtra
          if (start > 0 && Math.abs(fit - pf) > 1) cand += ADJACENT_PENALTY
          if (cand < costs[dstIdx]) {
            costs[dstIdx] = cand
            prevNode[dstIdx] = start
            prevFit[dstIdx] = pf
          }
        }
      }
    }
  }

  const finalBase = L * layerStride + lastBreak * 4
  let bestFit = -1
  let bestCost = Infinity
  for (let f = 0; f < 4; f++) {
    if (costs[finalBase + f] < bestCost) {
      bestCost = costs[finalBase + f]
      bestFit = f
    }
  }
  if (bestFit === -1) return null

  const breaks: number[] = []
  let curLine = L
  let curNode = lastBreak
  let curFit = bestFit
  while (curLine > 0) {
    breaks.push(curNode)
    const idx = curLine * layerStride + curNode * 4 + curFit
    curNode = prevNode[idx]
    curFit = prevFit[idx]
    curLine--
  }
  breaks.push(0)
  breaks.reverse()
  return { breaks, totalDemerits: bestCost }
}

function materializeLines(
  prepared: PreparedParagraph,
  graph: BreakGraph,
  breaks: readonly number[],
  width: number,
  pass: 0 | 1 | 2,
  opts: ResolvedOptions,
): JustifiedLine[] {
  const words = prepared.words
  const lines: JustifiedLine[] = []
  const lastBreak = graph.count - 1
  let prevFitness: 0 | 1 | 2 | 3 = 1

  for (let k = 0; k < breaks.length - 1; k++) {
    const startNode = breaks[k]
    const endNode = breaks[k + 1]
    fitCandidateLine(prepared, graph, startNode, endNode, width, pass, opts, SCRATCH_FIT)

    const sw = graph.nodeWord[startNode]
    const sf = graph.nodeFrag[startNode]
    const ew = graph.nodeWord[endNode]
    const ef = graph.nodeFrag[endNode]

    const startOffset =
      sf === 0 ? words[sw].startOffset : words[sw].startOffset + graph.hyphenData![sw]!.splits[sf - 1]
    const endOffset =
      ef === 0 ? words[ew - 1].endOffset : words[ew].startOffset + graph.hyphenData![ew]!.splits[ef - 1]

    const insertedHyphen = ef > 0
    const rawSlice = prepared.text.slice(startOffset, endOffset)
    const cleanSlice = rawSlice.includes("\u00AD") ? rawSlice.replaceAll("\u00AD", "") : rawSlice
    const text = insertedHyphen ? cleanSlice + "-" : cleanSlice

    let startHangRange: { start: number; end: number } | null = null
    if (SCRATCH_FIT.startHang > 0 && sf === 0 && words[sw].startHangLength > 0) {
      startHangRange = { start: startOffset, end: startOffset + words[sw].startHangLength }
    }

    let endHangRange: { start: number; end: number } | null = null
    if (SCRATCH_FIT.endHang > 0 && ef === 0 && words[ew - 1].endHangLength > 0) {
      endHangRange = { start: endOffset - words[ew - 1].endHangLength, end: endOffset }
    }

    let demerits = SCRATCH_FIT.baseDemerits
    if (startNode > 0 && Math.abs(SCRATCH_FIT.fitness - prevFitness) > 1) demerits += ADJACENT_PENALTY
    if (graph.nodeIsHyphen[startNode] && graph.nodeIsHyphen[endNode]) demerits += CONSECUTIVE_HYPHEN_PENALTY
    if (endNode === lastBreak && graph.nodeIsHyphen[startNode]) demerits += FINAL_HYPHEN_PENALTY
    prevFitness = SCRATCH_FIT.fitness

    const renderedWidth =
      SCRATCH_FIT.naturalWidth +
      SCRATCH_FIT.spaces * SCRATCH_FIT.wordSpacing +
      SCRATCH_FIT.characters * SCRATCH_FIT.letterSpacing

    lines.push({
      start: startNode,
      end: endNode,
      startOffset,
      endOffset,
      text,
      naturalWidth: SCRATCH_FIT.naturalWidth,
      renderedWidth,
      targetWidth: width,
      wordSpacing: SCRATCH_FIT.wordSpacing,
      letterSpacing: SCRATCH_FIT.letterSpacing,
      startHang: SCRATCH_FIT.startHang,
      endHang: SCRATCH_FIT.endHang,
      startHangRange,
      endHangRange,
      residual: SCRATCH_FIT.residual,
      spaces: SCRATCH_FIT.spaces,
      characters: SCRATCH_FIT.characters,
      isLast: endNode === lastBreak,
      hyphenated: insertedHyphen,
      fitness: SCRATCH_FIT.fitness,
      demerits,
    })
  }

  return lines
}

/**
 * Exact 3-pass Knuth–Plass DP line breaker (fit -> emergency +0.15W -> overflow).
 */
export function breakLines(
  prepared: PreparedParagraph,
  width: number,
  options?: JustifyOptions,
): JustifiedLayout {
  if (prepared.words.length === 0 || !Number.isFinite(width) || width <= 0) {
    return {
      lines: [],
      width: Number.isFinite(width) && width > 0 ? width : 0,
      pass: "fit",
      totalDemerits: 0,
      tier: prepared.tier,
      cjkRatio: prepared.cjkRatio,
    }
  }

  const opts = resolveOptions(options, prepared.tier)
  const graph = buildBreakGraph(prepared, opts)

  let targetLines: number | null = null
  if (opts.lineCount === "ragged") {
    targetLines = breakLinesGreedyNative(prepared, width).lines.length
  } else if (typeof opts.lineCount === "number" && Number.isInteger(opts.lineCount) && opts.lineCount > 0) {
    targetLines = opts.lineCount
  }

  const passes: (0 | 1 | 2)[] = isOverflowForced(prepared, graph, width, opts) ? [2] : [0, 1, 2]
  const passNames = ["fit", "emergency", "overflow"] as const

  for (const pass of passes) {
    const solved =
      targetLines !== null
        ? runFixedLineCountDp(prepared, graph, width, targetLines, pass, opts)
        : runDpPass(prepared, graph, width, pass, opts)
    if (solved) {
      const lines = materializeLines(prepared, graph, solved.breaks, width, pass, opts)
      return {
        lines,
        width,
        pass: passNames[pass],
        totalDemerits: solved.totalDemerits,
        tier: prepared.tier,
        cjkRatio: prepared.cjkRatio,
      }
    }
  }

  // Fallback (unreachable unless fixed lineCount exceeds graph): run unconstrained overflow pass.
  const fallback = runDpPass(prepared, graph, width, 2, opts)!
  return {
    lines: materializeLines(prepared, graph, fallback.breaks, width, 2, opts),
    width,
    pass: "overflow",
    totalDemerits: fallback.totalDemerits,
    tier: prepared.tier,
    cjkRatio: prepared.cjkRatio,
  }
}

/**
 * Exact browser-native greedy first-fit `text-align: justify` simulator on the same
 * PreparedParagraph for objective side-by-side river / variance comparisons.
 */
export function breakLinesGreedyNative(prepared: PreparedParagraph, width: number): JustifiedLayout {
  const words = prepared.words
  const W = words.length
  if (W === 0 || !Number.isFinite(width) || width <= 0) {
    return { lines: [], width: Math.max(0, width || 0), pass: "fit", totalDemerits: 0, tier: prepared.tier, cjkRatio: prepared.cjkRatio }
  }

  const lines: JustifiedLine[] = []
  let i = 0

  while (i < W) {
    let j = i + 1
    while (j < W) {
      const nextN =
        prepared.prefixWordWidth[j + 1] -
        prepared.prefixWordWidth[i] +
        (prepared.prefixGapWidth[j] - prepared.prefixGapWidth[i])
      if (nextN <= width) j++
      else break
    }
    const isLast = j === W
    const N =
      prepared.prefixWordWidth[j] -
      prepared.prefixWordWidth[i] +
      (prepared.prefixGapWidth[j - 1] - prepared.prefixGapWidth[i])
    const G =
      prepared.prefixWordSpaces[j] -
      prepared.prefixWordSpaces[i] +
      (prepared.prefixGapSpaces[j - 1] - prepared.prefixGapSpaces[i])
    const C =
      prepared.prefixWordChars[j] -
      prepared.prefixWordChars[i] +
      (prepared.prefixGapChars[j - 1] - prepared.prefixGapChars[i])

    const delta = isLast ? 0 : width - N
    const wordSpacing = !isLast && G > 0 && delta > 0 ? delta / G : 0
    const residual = isLast ? Math.min(0, width - N) : delta - wordSpacing * G

    const startOffset = words[i].startOffset
    const endOffset = words[j - 1].endOffset
    lines.push({
      start: i,
      end: j,
      startOffset,
      endOffset,
      text: prepared.text.slice(startOffset, endOffset),
      naturalWidth: N,
      renderedWidth: N + G * wordSpacing,
      targetWidth: width,
      wordSpacing,
      letterSpacing: 0,
      startHang: 0,
      endHang: 0,
      startHangRange: null,
      endHangRange: null,
      residual,
      spaces: G,
      characters: C,
      isLast,
      hyphenated: false,
      fitness: 1,
      demerits: 0,
    })
    i = j
  }

  return {
    lines,
    width,
    pass: "fit",
    totalDemerits: 0,
    tier: prepared.tier,
    cjkRatio: prepared.cjkRatio,
  }
}

/** Convenience pure entrypoint: prepares and breaks plain text in one call. */
export function justifyParagraphText(
  text: string,
  width: number,
  measure: TextMeasurer,
  options?: JustifyOptions,
): JustifiedLayout {
  return breakLines(prepareParagraph(text, measure, options), width, options)
}

/** Convenience pure entrypoint: prepares runs/text and returns the justified lines array. */
export function computeJustifiedLines(
  input: string | readonly JustifyRun[],
  width: number,
  measure: TextMeasurer,
  options?: JustifyOptions,
): JustifiedLine[] {
  return breakLines(prepareParagraph(input, measure, options), width, options).lines
}

/**
 * Computes objective typographic quality metrics for a layout:
 * max/min word-space ratio, spacing standard deviation, right-edge error, river count, and last-line fill.
 */
export function measureJustificationQuality(
  layout: JustifiedLayout,
  naturalSpaceWidth: number,
): JustificationQualityMetrics {
  const s = naturalSpaceWidth > 0 ? naturalSpaceWidth : 4
  const lines = layout.lines
  const nonLast = lines.filter((l) => !l.isLast)

  if (nonLast.length === 0) {
    const last = lines[lines.length - 1]
    return {
      lineCount: lines.length,
      nonLastLineCount: 0,
      maxWordSpaceRatio: 1,
      minWordSpaceRatio: 1,
      wordSpaceStdDev: 0,
      letterSpacingStdDev: 0,
      maxRightEdgeError: 0,
      riverLineCount: 0,
      lastLineFillRatio: last && layout.width > 0 ? Math.min(1, last.naturalWidth / layout.width) : 0,
      totalDemerits: layout.totalDemerits,
    }
  }

  let maxRatio = -Infinity
  let minRatio = Infinity
  let maxErr = 0
  let rivers = 0
  const gaps: number[] = []
  const lss: number[] = []

  for (const line of nonLast) {
    const gapWidth = s + line.wordSpacing
    const ratio = line.spaces > 0 ? gapWidth / s : 1
    if (ratio > maxRatio) maxRatio = ratio
    if (ratio < minRatio) minRatio = ratio
    if (line.spaces > 0 && ratio > 2.0) rivers++
    if (line.spaces > 0) gaps.push(gapWidth)
    lss.push(line.letterSpacing)
    const err = Math.abs(line.residual)
    if (err > maxErr) maxErr = err
  }

  const stdDev = (values: number[]): number => {
    if (values.length <= 1) return 0
    let sum = 0
    for (let i = 0; i < values.length; i++) sum += values[i]
    const mean = sum / values.length
    let sq = 0
    for (let i = 0; i < values.length; i++) {
      const d = values[i] - mean
      sq += d * d
    }
    return Math.sqrt(sq / values.length)
  }

  const last = lines[lines.length - 1]
  return {
    lineCount: lines.length,
    nonLastLineCount: nonLast.length,
    maxWordSpaceRatio: maxRatio === -Infinity ? 1 : maxRatio,
    minWordSpaceRatio: minRatio === Infinity ? 1 : minRatio,
    wordSpaceStdDev: stdDev(gaps),
    letterSpacingStdDev: stdDev(lss),
    maxRightEdgeError: maxErr,
    riverLineCount: rivers,
    lastLineFillRatio: last && layout.width > 0 ? Math.min(1, last.naturalWidth / layout.width) : 0,
    totalDemerits: layout.totalDemerits,
  }
}

/* -------------------------------------------------------------------------- */
/* DOM Batched Text Measurer                                                  */
/* -------------------------------------------------------------------------- */

function fmtPx(value: number): string {
  if (Math.abs(value) < 0.0005) return "0"
  return Number(value.toFixed(3)).toString()
}

function parsePx(value: string | null | undefined): number {
  if (!value) return 0
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : 0
}

function estimateGlyphWidth(text: string, fontSize: number, styleKey: string): number {
  const isMono = styleKey.includes("code")
  const isBold = styleKey.includes("bold")
  const weightScale = isBold ? 1.05 : 1
  let total = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 0x00ad) continue
    if (code === 0x20 || code === 0x00a0) {
      total += fontSize * (isMono ? 0.6 : 0.28)
    } else if (isMono && code < 0x7f) {
      total += fontSize * 0.6
    } else if (code >= 0x2e80) {
      total += fontSize * 1.0
    } else if ("iljtI1.,;:'\"|!()[]{}".includes(text[i])) {
      total += fontSize * 0.3 * weightScale
    } else if ("MWmw@#%&".includes(text[i])) {
      total += fontSize * 0.78 * weightScale
    } else {
      total += fontSize * 0.54 * weightScale
    }
  }
  return total
}

function buildFontForStyle(
  base: { fontStyle: string; fontWeight: string; fontSize: string; fontFamily: string },
  styleKey: string,
): string {
  const fs = styleKey.includes("italic") ? "italic" : base.fontStyle || "normal"
  const fw = styleKey.includes("bold") ? "700" : base.fontWeight || "400"
  const sizeNum = parsePx(base.fontSize) || 16
  const fz = styleKey.includes("code") ? `${fmtPx(sizeNum * 0.875)}px` : base.fontSize || "16px"
  const ff = styleKey.includes("code")
    ? 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'
    : base.fontFamily || "sans-serif"
  return `${fs} ${fw} ${fz} ${ff}`
}

function readHostBaseFont(hostEl: HTMLElement) {
  const win = hostEl?.ownerDocument?.defaultView
  const cs = win && typeof win.getComputedStyle === "function" ? win.getComputedStyle(hostEl) : null
  const fontStyle = cs?.fontStyle || "normal"
  const fontWeight = cs?.fontWeight || "400"
  const fontSize = cs?.fontSize || "16px"
  const fontFamily = cs?.fontFamily || "sans-serif"
  const letterSpacing = cs?.letterSpacing || "normal"
  const wordSpacing = cs?.wordSpacing || "normal"
  const signature = `${fontStyle}|${fontWeight}|${fontSize}|${fontFamily}|${letterSpacing}|${wordSpacing}`
  return { fontStyle, fontWeight, fontSize, fontFamily, letterSpacing, wordSpacing, signature, sizePx: parsePx(fontSize) || 16 }
}

type HostFont = ReturnType<typeof readHostBaseFont>

// Keep widths local to the document's font set and bound retention even across
// long editing sessions. Never share estimates or entire long text runs.
const documentWidths = new WeakMap<Document, Map<string, number>>()
const MAX_SHARED_WIDTHS = 4096

function sharedWidths(doc: Document): Map<string, number> {
  const cached = documentWidths.get(doc)
  if (cached) return cached
  const widths = new Map<string, number>()
  documentWidths.set(doc, widths)
  doc.fonts?.addEventListener?.("loadingdone", () => widths.clear())
  return widths
}

function probeContainer(host: HTMLElement): HTMLElement {
  const parent = host.parentElement
  if (parent && !parent.isContentEditable) return parent
  return host.ownerDocument.body ?? host
}

/** Batched DOM measurement with the same kerning and ligature rules as `.one-fj-block`. */
export function createDomTextMeasurer(hostEl: HTMLElement): DomTextMeasurer {
  return makeTextMeasurer(hostEl)
}

function makeTextMeasurer(hostEl: HTMLElement) {
  const cache = new Map<string, Map<string, number>>()
  let baseFont: HostFont | undefined
  const font = () => baseFont ??= readHostBaseFont(hostEl)
  const reset = (base?: HostFont) => {
    cache.clear()
    baseFont = base
  }

  const getStyleMap = (style: string): Map<string, number> => {
    let m = cache.get(style)
    if (!m) {
      m = new Map()
      cache.set(style, m)
    }
    return m
  }

  const prime = (
    runs: readonly WidthProbe[],
    fontCssForStyle?: (style: string) => string,
  ): void => {
    const doc = hostEl?.ownerDocument
    if (!doc || typeof doc.createElement !== "function" || !hostEl.isConnected) return

    const base = font()
    const widths = sharedWidths(doc)
    const defaultFont = buildFontForStyle(base, "")
    const fonts = new Map<string, string>()
    const pending: { style: string; text: string; key: string; css: string; repeats: number }[] = []
    const seen = new Set<string>()
    const queue = (style: string, text: string, fragment = false) => {
      if (!text || cache.get(style)?.has(text)) return
      const id = `${style}\u0000${text}`
      if (seen.has(id)) return
      seen.add(id)
      let css = fonts.get(style)
      if (!css) {
        css = fontCssForStyle?.(style) ?? buildFontForStyle(base, style)
        fonts.set(style, css)
      }
      // Browser layout snaps each box to a subpixel grid. For a word split at
      // an explicit hyphen or optical punctuation, amortize that rounding over
      // multiple independent runs instead of rounding each fragment separately.
      const repeats = fragment && text.length <= 64 ? 32 : 1
      const key = text.length <= 128 ? `${css}|${base.letterSpacing}|${base.wordSpacing}|${repeats}\u0000${text}` : ""
      const hit = widths.get(key)
      if (hit !== undefined) {
        widths.delete(key)
        widths.set(key, hit)
        getStyleMap(style).set(text, hit)
      } else {
        pending.push({ style, text, key, css, repeats })
      }
    }

    const styles = new Set<string>()
    for (let i = 0; i < runs.length; i++) {
      const st = runs[i].style ?? ""
      styles.add(st)
      if (!runs[i].fragment) queue(st, runs[i].text)
    }
    for (const st of styles) {
      queue(st, " ")
      queue(st, "-")
    }
    for (const run of runs) {
      if (run.fragment) queue(run.style ?? "", run.text, true)
    }
    if (pending.length === 0) return

    const probeHost = doc.createElement("div")
    probeHost.setAttribute("aria-hidden", "true")
    probeHost.style.cssText =
      "position:absolute;visibility:hidden;pointer-events:none;top:-99999px;left:-99999px;" +
      `font:${defaultFont};letter-spacing:${base.letterSpacing};word-spacing:${base.wordSpacing};` +
      "white-space:pre;font-variant-ligatures:none;font-kerning:normal;contain:layout style;"

    const spans: HTMLSpanElement[] = new Array(pending.length)
    const frag = typeof doc.createDocumentFragment === "function" ? doc.createDocumentFragment() : probeHost

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i]
      const span = doc.createElement("span")
      if (item.css === defaultFont) span.style.display = "inline-block"
      else span.style.cssText = `display:inline-block;font:${item.css};font-variant-ligatures:none;font-kerning:normal;`
      span.textContent = item.repeats === 1 ? item.text : `${item.text}\u200b`.repeat(item.repeats)
      spans[i] = span
      frag.appendChild(span)
    }

    if (frag !== probeHost) probeHost.appendChild(frag)
    probeContainer(hostEl).appendChild(probeHost)
    try {
      // Single batched layout flush across all spans.
      for (let i = 0; i < pending.length; i++) {
        const rect = typeof spans[i].getBoundingClientRect === "function" ? spans[i].getBoundingClientRect() : null
        const w = (rect?.width ?? 0) / pending[i].repeats
        if (w > 0) {
          const { key, style, text } = pending[i]
          getStyleMap(style).set(text, w)
          if (key) {
            widths.set(key, w)
            if (widths.size > MAX_SHARED_WIDTHS) widths.delete(widths.keys().next().value!)
          }
        }
      }
    } finally {
      if (probeHost.parentNode) probeHost.parentNode.removeChild(probeHost)
    }
  }

  const measure: TextMeasurer = (text: string, style = ""): number => {
    if (!text) return 0
    const byStyle = getStyleMap(style)
    const hit = byStyle.get(text)
    if (hit !== undefined) return hit

    if (hostEl?.isConnected) {
      prime([{ text, style }])
      const measured = byStyle.get(text)
      if (measured !== undefined) return measured
    }
    const est = estimateGlyphWidth(text, font().sizePx, style)
    byStyle.set(text, est)
    return est
  }

  const clear = (): void => {
    reset()
    documentWidths.get(hostEl?.ownerDocument)?.clear()
  }

  return { measure, prime, clear, reset }
}

/* -------------------------------------------------------------------------- */
/* Read-Only DOM Controller (applyFastJustify / applyFastJustifyToElement)    */
/* -------------------------------------------------------------------------- */

const SKIP_DOM_TAGS = new Set([
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "PRE",
  "CODE",
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "TR",
  "TH",
  "TD",
  "SCRIPT",
  "STYLE",
  "SVG",
  "CANVAS",
  "BUTTON",
  "INPUT",
  "TEXTAREA",
  "SELECT",
])

type DomSnapshot = {
  el: HTMLElement
  hadClass: boolean
  className: string
  hadStyle: boolean
  styleCssText: string
  hadTier: boolean
  tierAttr: string | null
  hadMode: boolean
  modeAttr: string | null
  originalChildren: Node[]
}

type StyledDomRun = {
  text: string
  style: string
  kind: "text" | "unbreakable"
  startEdge: number
  endEdge: number
  startOffset: number
  endOffset: number
  wrappers: HTMLElement[]
}

function getElementContentWidth(el: HTMLElement): number {
  const win = el.ownerDocument?.defaultView
  const cs = win && typeof win.getComputedStyle === "function" ? win.getComputedStyle(el) : null
  const padL = parsePx(cs?.paddingLeft)
  const padR = parsePx(cs?.paddingRight)
  const clientWidth = el.clientWidth
  const rawW = clientWidth > 0 ? clientWidth : el.getBoundingClientRect?.().width ?? 0
  return Math.max(0, rawW - padL - padR)
}

function collectDomRunsFromNodes(
  nodes: readonly Node[],
  wrappers: HTMLElement[],
  out: StyledDomRun[],
  state: { offset: number; style: string; inCode: boolean; codeEdgePx: () => number },
): void {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node.nodeType === 3) {
      // Text node
      const text = node.nodeValue ?? ""
      if (!text) continue
      const start = state.offset
      state.offset += text.length
      out.push({
        text,
        style: state.style,
        kind: state.inCode ? "unbreakable" : "text",
        startEdge: state.inCode ? state.codeEdgePx() : 0,
        endEdge: state.inCode ? state.codeEdgePx() : 0,
        startOffset: start,
        endOffset: state.offset,
        wrappers: [...wrappers],
      })
    } else if (node.nodeType === 1) {
      const el = node as HTMLElement
      const tag = el.tagName?.toUpperCase() ?? ""
      if (tag === "BR") {
        // Treat hard break as space boundary in simple read-only blocks.
        const start = state.offset
        state.offset += 1
        out.push({
          text: " ",
          style: state.style,
          kind: "text",
          startEdge: 0,
          endEdge: 0,
          startOffset: start,
          endOffset: state.offset,
          wrappers: [...wrappers],
        })
        continue
      }
      const nextInCode = state.inCode || tag === "CODE" || tag === "KBD"
      const parts = state.style ? state.style.split("|") : []
      if ((tag === "STRONG" || tag === "B") && !parts.includes("bold")) parts.push("bold")
      if ((tag === "EM" || tag === "I") && !parts.includes("italic")) parts.push("italic")
      if (nextInCode && !parts.includes("code")) parts.push("code")
      const nextStyle = parts.sort().join("|")
      const prevStyle = state.style
      const prevInCode = state.inCode
      state.style = nextStyle
      state.inCode = nextInCode
      wrappers.push(el)
      collectDomRunsFromNodes(Array.from(el.childNodes), wrappers, out, state)
      wrappers.pop()
      state.style = prevStyle
      state.inCode = prevInCode
    }
  }
}

function findEligibleDomBlocks(containerEl: HTMLElement): HTMLElement[] {
  const blocks: HTMLElement[] = []
  const visit = (el: HTMLElement) => {
    const tag = el.tagName?.toUpperCase() ?? ""
    if (SKIP_DOM_TAGS.has(tag)) return
    if (el.getAttribute?.("contenteditable") === "true") return
    if (tag === "P" || tag === "BLOCKQUOTE") {
      blocks.push(el)
      return
    }
    if (tag === "LI") {
      // Only direct text list items without nested <p> blocks.
      const hasNestedP = Array.from(el.children ?? []).some((c) => c.tagName?.toUpperCase() === "P")
      if (!hasNestedP) {
        blocks.push(el)
        return
      }
    }
    const children = el.children ?? []
    for (let i = 0; i < children.length; i++) {
      visit(children[i] as HTMLElement)
    }
  }
  visit(containerEl)
  return blocks
}

function snapshotElement(el: HTMLElement): DomSnapshot {
  return {
    el,
    hadClass: el.hasAttribute("class"),
    className: el.getAttribute("class") ?? "",
    hadStyle: el.hasAttribute("style"),
    styleCssText: el.getAttribute("style") ?? "",
    hadTier: el.hasAttribute("data-fj-tier"),
    tierAttr: el.getAttribute("data-fj-tier"),
    hadMode: el.hasAttribute("data-fj-mode"),
    modeAttr: el.getAttribute("data-fj-mode"),
    originalChildren: Array.from(el.childNodes),
  }
}

function restoreElementSnapshot(snap: DomSnapshot): void {
  const { el } = snap
  if (typeof el.replaceChildren === "function") {
    el.replaceChildren(...snap.originalChildren)
  } else {
    while (el.firstChild) el.removeChild(el.firstChild)
    for (const child of snap.originalChildren) el.appendChild(child)
  }
  if (snap.hadClass) el.setAttribute("class", snap.className)
  else el.removeAttribute("class")
  if (snap.hadStyle) el.setAttribute("style", snap.styleCssText)
  else el.removeAttribute("style")
  if (snap.hadTier && snap.tierAttr !== null) el.setAttribute("data-fj-tier", snap.tierAttr)
  else el.removeAttribute("data-fj-tier")
  if (snap.hadMode && snap.modeAttr !== null) el.setAttribute("data-fj-mode", snap.modeAttr)
  else el.removeAttribute("data-fj-mode")
}

function renderReadOnlyLineNode(
  doc: Document,
  line: JustifiedLine,
  runs: readonly StyledDomRun[],
): HTMLSpanElement {
  const span = doc.createElement("span")
  span.className = "one-fj-read-line"
  const styles: string[] = []
  if (!line.isLast || Math.abs(line.wordSpacing) > 0.005) {
    styles.push(`word-spacing:${fmtPx(line.wordSpacing)}px`)
  }
  if (!line.isLast || Math.abs(line.letterSpacing) > 0.005) {
    styles.push(`letter-spacing:${fmtPx(line.letterSpacing)}px`)
  }
  if (line.startHang > 0.05) {
    styles.push(`margin-inline-start:-${fmtPx(line.startHang)}px`)
  }
  if (styles.length > 0) span.setAttribute("style", styles.join(";"))

  let lastTextNode: Text | null = null
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]
    if (run.endOffset <= line.startOffset || run.startOffset >= line.endOffset) continue
    const sliceStart = Math.max(0, line.startOffset - run.startOffset)
    const sliceEnd = Math.min(run.text.length, line.endOffset - run.startOffset)
    const slice = run.text.slice(sliceStart, sliceEnd).replaceAll("\u00AD", "")
    if (!slice) continue

    const txtNode = doc.createTextNode(slice)
    lastTextNode = txtNode
    let leaf: Node = txtNode
    for (let w = run.wrappers.length - 1; w >= 0; w--) {
      const clone = run.wrappers[w].cloneNode(false) as HTMLElement
      clone.appendChild(leaf)
      leaf = clone
    }
    span.appendChild(leaf)
  }

  if (line.hyphenated && lastTextNode) {
    lastTextNode.nodeValue = (lastTextNode.nodeValue ?? "") + "-"
  }
  return span
}

/**
 * Applies fast-justify safely to read-only note preview containers (`.one-voice-doc`,
 * `FormatReview`, exported prose). Tracks ResizeObserver changes and restores 100% of
 * original DOM children, classes, attributes, and inline styles on `destroy()`.
 */
export function applyFastJustify(
  containerEl: HTMLElement,
  options?: ApplyFastJustifyOptions,
): FastJustifyController {
  let activeMode: TextJustifyMode = options?.textMode ?? "fast-justify"
  const minBlockChars = options?.minBlockChars ?? 60
  const snapshots = new Map<HTMLElement, DomSnapshot>()
  const measurer = makeTextMeasurer(containerEl)
  let destroyed = false
  let rafId: number | null = null
  let lastWidth = -1

  const restoreAll = () => {
    for (const snap of snapshots.values()) {
      restoreElementSnapshot(snap)
    }
    snapshots.clear()
  }

  const render = () => {
    if (destroyed) return
    restoreAll()
    if (activeMode === "left") return

    const doc = containerEl.ownerDocument
    const blocks = findEligibleDomBlocks(containerEl)
    if (blocks.length === 0) return

    const fallbackWidth = getElementContentWidth(containerEl) || 480
    lastWidth = fallbackWidth

    const preparedEntries: {
      el: HTMLElement
      snap: DomSnapshot
      runs: StyledDomRun[]
      tokens: ParagraphTokens
      width: number
    }[] = []

    const primePieces: WidthProbe[] = []
    const base = readHostBaseFont(containerEl)
    measurer.reset(base)
    const codeMetrics = lazyCodeMetrics(containerEl, base)

    for (const el of blocks) {
      const text = (el.textContent ?? "").trim()
      if (!text) continue
      const isList = el.tagName?.toUpperCase() === "LI"
      const charThreshold = isList ? Math.max(90, minBlockChars) : minBlockChars
      const blockW = getElementContentWidth(el) || fallbackWidth
      const { tier } = classifyParagraphScript(text)

      // Skip short single-line blocks unless text likely wraps at this width.
      if (text.length < charThreshold && measurer.measure(text, "") <= blockW) continue

      const snap = snapshotElement(el)
      snapshots.set(el, snap)

      if (activeMode === "native-justify") {
        el.classList.add("one-fj-native")
        el.setAttribute("data-fj-mode", "native-justify")
        continue
      }

      if (tier === "cjk") {
        el.classList.add("one-fj-cjk")
        el.setAttribute("data-fj-tier", "cjk")
        el.setAttribute("data-fj-mode", "fast-justify")
        continue
      }

      const runs: StyledDomRun[] = []
      collectDomRunsFromNodes(snap.originalChildren, [], runs, {
        offset: 0,
        style: "",
        inCode: false,
        codeEdgePx: codeMetrics.edgePx,
      })
      const tokens = tokenizeParagraph(runs)
      queueTokenWidths(tokens, primePieces)
      preparedEntries.push({ el, snap, runs, tokens, width: blockW })
    }

    if (preparedEntries.length === 0) return
    measurer.prime(primePieces, codeMetrics.font)

    for (const entry of preparedEntries) {
      const prepared = prepareTokens(entry.tokens, measurer.measure, options)
      const layout = breakLines(prepared, entry.width, options)
      if (layout.lines.length < 2) {
        restoreElementSnapshot(entry.snap)
        snapshots.delete(entry.el)
        continue
      }

      entry.el.classList.add("one-fj-block")
      entry.el.setAttribute("data-fj-tier", layout.tier)
      entry.el.setAttribute("data-fj-mode", "fast-justify")

      const lineNodes = layout.lines.map((line) => renderReadOnlyLineNode(doc, line, entry.runs))
      if (typeof entry.el.replaceChildren === "function") {
        entry.el.replaceChildren(...lineNodes)
      } else {
        while (entry.el.firstChild) entry.el.removeChild(entry.el.firstChild)
        for (const ln of lineNodes) entry.el.appendChild(ln)
      }
    }
  }

  const win = containerEl?.ownerDocument?.defaultView
  const ResizeObs = win?.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : null)
  let resizeObserver: ResizeObserver | null = null

  const scheduleRefresh = () => {
    if (destroyed) return
    const raf = win?.requestAnimationFrame?.bind(win) ?? (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null)
    if (raf) {
      if (rafId !== null) return
      rafId = raf(() => {
        rafId = null
        render()
      })
    } else {
      render()
    }
  }

  if (ResizeObs) {
    resizeObserver = new ResizeObs(() => {
      const w = getElementContentWidth(containerEl)
      if (Math.abs(w - lastWidth) >= 0.5) scheduleRefresh()
    })
    resizeObserver.observe(containerEl)
  }

  render()

  return {
    refresh: () => {
      measurer.clear()
      render()
    },
    setMode: (mode: TextJustifyMode) => {
      activeMode = mode
      render()
    },
    destroy: () => {
      if (destroyed) return
      destroyed = true
      if (rafId !== null) {
        const caf =
          win?.cancelAnimationFrame?.bind(win) ?? (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : null)
        if (caf) caf(rafId)
        rafId = null
      }
      if (resizeObserver) {
        resizeObserver.disconnect()
        resizeObserver = null
      }
      restoreAll()
      measurer.reset()
    },
  }
}

/**
 * Convenience read-only helper matching the architect's contract: applies justification to
 * a non-editable container and returns an idempotent teardown callback.
 */
export function applyFastJustifyToElement(
  containerEl: HTMLElement,
  mode: TextJustifyMode,
  options?: JustifyOptions,
): () => void {
  const controller = applyFastJustify(containerEl, { ...options, textMode: mode })
  return controller.destroy
}

/* -------------------------------------------------------------------------- */
/* Zero-Corruption Live ProseMirror Plugin                                    */
/* -------------------------------------------------------------------------- */

type FastJustifyMeta =
  | { type: "set-mode"; mode: TextJustifyMode }
  | { type: "set-decorations"; decorations: DecorationSet; mode?: TextJustifyMode }
  | { type: "refresh" }

type PosMapSegment = {
  charStart: number
  charEnd: number
  pmStart: number
  pmEnd: number
  isAtom: boolean
}

type ExtractedParagraphSegment = {
  runs: JustifyRun[]
  text: string
  posMap: PosMapSegment[]
  hasAtoms: boolean
}

type EligibleBlock = {
  body: ProseMirrorNode
  bodyPos: number
  isListItem: boolean
}

const ELIGIBLE_BODY_TYPES = new Set([
  "paragraph",
  "quote",
  "blockquote",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
])

const SKIP_BODY_TYPES = new Set([
  "heading",
  "codeBlock",
  "code_block",
  "table",
  "image",
  "file",
  "video",
  "audio",
  "divider",
])

function charOffsetToPmPos(posMap: readonly PosMapSegment[], offset: number, side: "start" | "end"): number | null {
  if (posMap.length === 0) return null
  for (let i = 0; i < posMap.length; i++) {
    const seg = posMap[i]
    if (side === "start") {
      if (offset >= seg.charStart && offset < seg.charEnd) {
        return seg.isAtom ? seg.pmStart : seg.pmStart + (offset - seg.charStart)
      }
    } else {
      if (offset > seg.charStart && offset <= seg.charEnd) {
        return seg.isAtom ? seg.pmEnd : seg.pmStart + (offset - seg.charStart)
      }
    }
  }
  const last = posMap[posMap.length - 1]
  if (offset === last.charEnd) return last.pmEnd
  return null
}

function styleKeyFromMarks(marks: readonly { type: { name: string } }[]): { style: string; isCode: boolean } {
  if (marks.length === 0) return { style: "", isCode: false }
  let bold = false
  let italic = false
  let isCode = false
  for (let i = 0; i < marks.length; i++) {
    const name = marks[i].type.name
    if (name === "bold" || name === "strong") bold = true
    else if (name === "italic" || name === "em") italic = true
    else if (name === "code") isCode = true
  }
  const parts: string[] = []
  if (bold) parts.push("bold")
  if (isCode) parts.push("code")
  if (italic) parts.push("italic")
  return { style: parts.join("|"), isCode }
}

function measureInlineAtomWidth(view: EditorView, pos: number): number {
  try {
    const dom = typeof view.nodeDOM === "function" ? view.nodeDOM(pos) : null
    if (dom && dom.nodeType === 1) {
      const rect = (dom as HTMLElement).getBoundingClientRect?.()
      if (rect && rect.width > 0) return rect.width
    }
  } catch {
    // Fallback below.
  }
  return 24
}

/**
 * Walks a ProseMirror block node directly (zero DOM scraping), splitting cleanly around
 * hardBreak nodes and preserving exact UTF-16 -> ProseMirror document positions across
 * bold, italic, links, inline code (unbreakable), and inline atoms (\uFFFC).
 */
function extractBlockSegments(
  body: ProseMirrorNode,
  bodyPos: number,
  view: EditorView,
  codeEdgePx: () => number,
): ExtractedParagraphSegment[] {
  const segments: ExtractedParagraphSegment[] = []
  let runs: JustifyRun[] = []
  let posMap: PosMapSegment[] = []
  let text = ""
  let charOffset = 0
  let hasAtoms = false

  const flush = () => {
    if (runs.length > 0 && text.trim().length > 0) {
      segments.push({ runs, text, posMap, hasAtoms })
    }
    runs = []
    posMap = []
    text = ""
    charOffset = 0
    hasAtoms = false
  }

  // Keep offsets relative to the block: edits above it only shift bodyPos.
  body.forEach((child, offset) => {
    const pmStart = 1 + offset
    const pmEnd = pmStart + child.nodeSize
    if (child.isText && child.text) {
      const { style, isCode } = styleKeyFromMarks(child.marks)
      const len = child.text.length
      runs.push({
        text: child.text,
        style,
        kind: isCode ? "unbreakable" : "text",
        startEdge: isCode ? codeEdgePx() : 0,
        endEdge: isCode ? codeEdgePx() : 0,
      })
      posMap.push({ charStart: charOffset, charEnd: charOffset + len, pmStart, pmEnd, isAtom: false })
      text += child.text
      charOffset += len
    } else if (child.type.name === "hardBreak" || child.type.name === "hard_break") {
      flush()
    } else if (child.isInline && child.isAtom) {
      hasAtoms = true
      const atomWidth = measureInlineAtomWidth(view, bodyPos + pmStart)
      runs.push({
        text: "\uFFFC",
        style: `atom:${Math.round(atomWidth * 10)}`,
        kind: "unbreakable",
      })
      posMap.push({ charStart: charOffset, charEnd: charOffset + 1, pmStart, pmEnd, isAtom: true })
      text += "\uFFFC"
      charOffset += 1
    }
  })

  flush()
  return segments
}

type DirtyRange = { from: number; to: number }

type InternalJustifyStateMeta = {
  dirtyRanges: DirtyRange[]
  singleActiveBlockEdit: boolean
}

const internalJustifyMeta = new WeakMap<FastJustifyPluginState, InternalJustifyStateMeta>()

function mergeDirtyRanges(ranges: DirtyRange[]): DirtyRange[] {
  if (ranges.length <= 1) return ranges
  ranges.sort((a, b) => a.from - b.from)
  const merged: DirtyRange[] = [ranges[0]]
  for (let i = 1; i < ranges.length; i++) {
    const cur = ranges[i]
    const last = merged[merged.length - 1]
    if (cur.from <= last.to + 2) {
      if (cur.to > last.to) last.to = cur.to
    } else {
      merged.push(cur)
    }
  }
  return merged
}

function collectDirtyRangesFromTx(tr: Transaction, prevRanges: readonly DirtyRange[]): DirtyRange[] {
  const maxPos = tr.doc.content.size
  const ranges: DirtyRange[] = []
  for (let i = 0; i < prevRanges.length; i++) {
    const r = prevRanges[i]
    const from = Math.max(0, Math.min(maxPos, tr.mapping.map(r.from, -1)))
    const to = Math.max(from, Math.min(maxPos, tr.mapping.map(r.to, 1)))
    ranges.push({ from, to })
  }
  for (let i = 0; i < tr.mapping.maps.length; i++) {
    const map = tr.mapping.maps[i]
    const toFinal = tr.mapping.slice(i + 1)
    let stepMapped = false
    map.forEach((_oFrom, _oTo, nFrom, nTo) => {
      stepMapped = true
      const from = Math.max(0, Math.min(maxPos, toFinal.map(nFrom, -1)))
      const to = Math.max(from, Math.min(maxPos, toFinal.map(nTo, 1)))
      ranges.push({ from, to })
    })
    if (!stepMapped) {
      const step = tr.steps[i] as { pos?: unknown; from?: unknown; to?: unknown } | undefined
      if (typeof step?.pos === "number") {
        const docBeforeStep = tr.docs[i]
        const node = docBeforeStep?.nodeAt(step.pos)
        const end = node ? step.pos + node.nodeSize : Math.min(step.pos + 1, docBeforeStep?.content.size ?? step.pos)
        const from = Math.max(0, Math.min(maxPos, toFinal.map(step.pos, -1)))
        const to = Math.max(from, Math.min(maxPos, toFinal.map(end, 1)))
        ranges.push({ from, to })
      } else if (typeof step?.from === "number" && typeof step?.to === "number") {
        const from = Math.max(0, Math.min(maxPos, toFinal.map(step.from, -1)))
        const to = Math.max(from, Math.min(maxPos, toFinal.map(step.to, 1)))
        ranges.push({ from, to })
      } else {
        ranges.push({ from: 0, to: maxPos })
      }
    }
  }
  return mergeDirtyRanges(ranges)
}

function isSingleActiveBlockTransaction(tr: Transaction): boolean {
  if (tr.before.firstChild?.childCount !== tr.doc.firstChild?.childCount) return false
  const { $from } = tr.selection
  if (!$from.depth || !$from.parent.isTextblock || !ELIGIBLE_BODY_TYPES.has($from.parent.type.name)) return false
  const activeStart = $from.start()
  const activeEnd = $from.end()
  let hasRange = false
  for (let i = 0; i < tr.mapping.maps.length; i++) {
    const map = tr.mapping.maps[i]
    const toFinal = tr.mapping.slice(i + 1)
    let ok = true
    map.forEach((oFrom, oTo, nFrom, nTo) => {
      if (!ok) return
      hasRange = true
      const finalFrom = toFinal.map(nFrom, -1)
      const finalTo = toFinal.map(nTo, 1)
      if (finalFrom < activeStart || finalTo > activeEnd) {
        ok = false
        return
      }
      const beforeResolved = tr.docs[i].resolve(oFrom)
      const afterResolved = (tr.docs[i + 1] ?? tr.doc).resolve(nFrom)
      if (
        !beforeResolved.parent.isTextblock
        || oTo > beforeResolved.end()
        || nTo > afterResolved.end()
        || !beforeResolved.parent.sameMarkup(afterResolved.parent)
      ) {
        ok = false
      }
    })
    if (!ok) return false
  }
  return hasRange
}

function collectEligibleBlocksInRange(doc: ProseMirrorNode, rangeFrom: number, rangeTo: number): EligibleBlock[] {
  const blocks: EligibleBlock[] = []
  const clampedFrom = Math.max(0, Math.min(rangeFrom, doc.content.size))
  const clampedTo = Math.max(clampedFrom, Math.min(rangeTo, doc.content.size))
  doc.nodesBetween(clampedFrom, clampedTo, (node, pos, parent) => {
    const name = node.type.name
    if (name === "blockContainer") {
      const body = node.firstChild
      if (!body) return false
      const bodyName = body.type.name
      if (SKIP_BODY_TYPES.has(bodyName)) return true
      if (ELIGIBLE_BODY_TYPES.has(bodyName)) {
        const align = body.attrs?.textAlignment
        const explicitLeft = body.attrs?.textAlignOverride === true
        if ((!align || align === "left") && !explicitLeft) {
          blocks.push({
            body,
            bodyPos: pos + 1,
            isListItem: bodyName.endsWith("ListItem"),
          })
        }
      }
      return true
    }
    if (SKIP_BODY_TYPES.has(name)) return false
    if (name === "paragraph" || name === "quote" || name === "blockquote") {
      if (parent?.type.name !== "blockContainer") {
        const align = node.attrs?.textAlignment
        const explicitLeft = node.attrs?.textAlignOverride === true
        if ((!align || align === "left") && !explicitLeft) {
          blocks.push({ body: node, bodyPos: pos, isListItem: false })
        }
      }
      return false
    }
    return true
  })
  return blocks
}

/**
 * The first and the last block between two heights of the page, when the editor mounts only some blocks.
 * `posAtCoords` reads the box of each hidden block for a point outside the page: 50 ms with 100,000 blocks.
 */
function mountedRangeBetween(view: EditorView, top: number, bottom: number): DirtyRange | null {
  if (view.dom.dataset?.oneWindowed !== "true") return null
  const shown = Array.from(view.dom.querySelectorAll(":scope > .bn-block-group > .bn-block-outer:not([data-one-far])")).filter(el => {
    const box = el.getBoundingClientRect()
    return box.height > 0 && box.bottom > top && box.top < bottom
  })
  return shown.length ? { from: view.posAtDOM(shown[0], 0), to: view.posAtDOM(shown[shown.length - 1], 0) } : null
}

function expandRangeToEnclosingBlocks(doc: ProseMirrorNode, range: DirtyRange): DirtyRange {
  const maxPos = doc.content.size
  if (maxPos === 0) return { from: 0, to: 0 }
  const startPos = Math.max(0, Math.min(range.from, maxPos))
  const endPos = Math.max(startPos, Math.min(range.to, maxPos))
  const $start = doc.resolve(startPos)
  const $end = doc.resolve(endPos)
  let from = startPos
  let to = endPos
  for (let d = $start.depth; d >= 1; d--) {
    const n = $start.node(d)
    if (n.type.name === "blockContainer" || (d === 1 && n.isBlock && n.type.name !== "blockGroup")) {
      from = $start.before(d)
      if (n.type.name === "blockContainer" && d <= 2) break
    }
  }
  for (let d = $end.depth; d >= 1; d--) {
    const n = $end.node(d)
    if (n.type.name === "blockContainer" || (d === 1 && n.isBlock && n.type.name !== "blockGroup")) {
      to = $end.after(d)
      if (n.type.name === "blockContainer" && d <= 2) break
    }
  }
  return { from: Math.max(0, from), to: Math.min(maxPos, Math.max(from, to)) }
}

function collectEligibleBlocks(doc: ProseMirrorNode): EligibleBlock[] {
  return collectEligibleBlocksInRange(doc, 0, doc.content.size)
}

function resolveBlockWidth(view: EditorView, bodyPos: number, fallbackWidth: number): number {
  try {
    const dom = typeof view.nodeDOM === "function" ? view.nodeDOM(bodyPos) : null
    if (dom && dom.nodeType === 1) {
      const w = getElementContentWidth(dom as HTMLElement)
      if (w > 20) return w
    }
  } catch {
    // Fallback to editor root content width.
  }
  return fallbackWidth
}

type HostCodeMetrics = {
  edgePx: number
  fontCss: string | null
  fontSig: string
}

const codeMetricsCache = new WeakMap<HTMLElement, HostCodeMetrics>()

function lazyCodeMetrics(host: HTMLElement, base: HostFont) {
  let metrics: ReturnType<typeof codeMetricsForFont> | undefined
  const get = () => metrics ??= codeMetricsForFont(host, base)
  return {
    edgePx: () => get().edgePx,
    font: (style: string) => (style.includes("code") && get().fontCss) || buildFontForStyle(base, style),
  }
}

/**
 * Measures actual rendered inline `<code>` typography and horizontal padding + border once per
 * host font signature instead of assuming a hard-coded 4px edge padding.
 */
export function measureHostCodeMetrics(hostEl: HTMLElement | null | undefined): { edgePx: number; fontCss: string | null } {
  if (!hostEl) return { edgePx: 16 * 0.875 * 0.35, fontCss: null }
  return codeMetricsForFont(hostEl, readHostBaseFont(hostEl))
}

function codeMetricsForFont(hostEl: HTMLElement, base: HostFont) {
  const fontSig = base.signature
  const cached = codeMetricsCache.get(hostEl)
  if (cached && cached.fontSig === fontSig) {
    return { edgePx: cached.edgePx, fontCss: cached.fontCss }
  }

  const fallbackEdge = base.sizePx * 0.875 * 0.35
  const doc = hostEl.ownerDocument
  const win = doc?.defaultView
  if (
    !doc ||
    typeof doc.createElement !== "function" ||
    !win ||
    typeof win.getComputedStyle !== "function" ||
    !hostEl.isConnected ||
    typeof hostEl.querySelector !== "function" ||
    typeof hostEl.appendChild !== "function"
  ) {
    return { edgePx: fallbackEdge, fontCss: null }
  }

  const existing = hostEl.querySelector("code")
  if (existing && (typeof existing.closest !== "function" || !existing.closest("pre"))) {
    const cs = win.getComputedStyle(existing)
    const padL = parsePx(cs.paddingLeft) + parsePx(cs.borderLeftWidth)
    const padR = parsePx(cs.paddingRight) + parsePx(cs.borderRightWidth)
    const edgePx = Math.max(padL, padR) || fallbackEdge
    const fontCss = cs.fontSize && cs.fontFamily
      ? `${cs.fontStyle || "normal"} ${cs.fontWeight || "400"} ${cs.fontSize} ${cs.fontFamily}`
      : null
    codeMetricsCache.set(hostEl, { edgePx, fontCss, fontSig })
    return { edgePx, fontCss }
  }

  const wrap = doc.createElement("p")
  wrap.className = "bn-inline-content"
  wrap.contentEditable = "false"
  wrap.setAttribute("aria-hidden", "true")
  wrap.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;top:-99999px;left:-99999px;margin:0;"
  const probe = doc.createElement("code")
  probe.textContent = "x"
  wrap.appendChild(probe)
  // Prefer the non-editable container wrapper so we never append/remove DOM nodes inside live contenteditable.
  const outerHost = hostEl.closest?.<HTMLElement>(".one-note")
  const probeParent = outerHost && !outerHost.isContentEditable ? outerHost : probeContainer(hostEl)
  probeParent.appendChild(wrap)
  let edgePx = fallbackEdge
  let fontCss: string | null = null
  try {
    const cs = win.getComputedStyle(probe)
    const padL = parsePx(cs.paddingLeft) + parsePx(cs.borderLeftWidth)
    const padR = parsePx(cs.paddingRight) + parsePx(cs.borderRightWidth)
    edgePx = Math.max(padL, padR) || fallbackEdge
    if (cs.fontSize && cs.fontFamily) {
      fontCss = `${cs.fontStyle || "normal"} ${cs.fontWeight || "400"} ${cs.fontSize} ${cs.fontFamily}`
    }
  } finally {
    if (wrap.parentNode) wrap.parentNode.removeChild(wrap)
  }
  codeMetricsCache.set(hostEl, { edgePx, fontCss, fontSig })
  return { edgePx, fontCss }
}

/**
 * Updates the active text justification mode via a metadata-only ProseMirror transaction
 * (`addToHistory: false`). Never mutates `state.doc` or pollutes Undo/Redo history.
 */
export function setFastJustifyMode(view: EditorView, mode: TextJustifyMode): void {
  if (!view || !view.state) return
  const tr = view.state.tr
    .setMeta(FAST_JUSTIFY_PLUGIN_KEY, { type: "set-mode", mode } satisfies FastJustifyMeta)
    .setMeta("addToHistory", false)
  view.dispatch(tr)
}

/**
 * Requests an immediate fast-justify decoration refresh (`addToHistory: false`).
 */
export function refreshFastJustify(view: EditorView): void {
  if (!view || !view.state) return
  const tr = view.state.tr
    .setMeta(FAST_JUSTIFY_PLUGIN_KEY, { type: "refresh" } satisfies FastJustifyMeta)
    .setMeta("addToHistory", false)
  view.dispatch(tr)
}

type RelativeDecoration = { from: number; to: number; attrs: Record<string, string> }

function relative(from: number, to: number, attrs: Record<string, string>): RelativeDecoration {
  return { from, to, attrs }
}

type PreparedCacheEntry = {
  fontSig: string
  tier: JustifyScriptTier
  text: string
  preparedSegments: { seg: ExtractedParagraphSegment; prepared: PreparedParagraph }[]
  width?: number
  relDecorations?: RelativeDecoration[]
}

const solvedViews = new WeakMap<EditorView, { state: FastJustifyPluginState; width: number; font: string }>()

/** True only if this connected view has already been solved at its current size and mode. */
export function isFastJustifyCurrent(view: EditorView): boolean {
  const solved = solvedViews.get(view)
  return !!solved && view.dom.isConnected && solved.state === FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)
    && solved.width === getElementContentWidth(view.dom) && solved.font === readHostBaseFont(view.dom).signature
}

/**
 * Zero-corruption live ProseMirror plugin for BlockNote / TipTap editors:
 * - Emits ONLY `Decoration.node` and `Decoration.inline` (zero `Decoration.widget`,
 *   zero `display: block`, zero `state.doc` or history mutations).
 * - Uses `WeakMap<ProseMirrorNode, ...>` for O(1) caching of unchanged paragraphs.
 * - Hard-gates on `view.composing` for CJK/Japanese IME safety.
 * - Debounces active-paragraph re-solve by 300ms while keeping all other paragraphs justified.
 * - Automatically tracks `ResizeObserver` and `document.fonts` `loadingdone`.
 */
export function createFastJustifyPlugin(config?: FastJustifyPluginOptions): Plugin<FastJustifyPluginState> {
  const initialMode: TextJustifyMode = config?.initialMode ?? "left"
  const justifyOpts: JustifyOptions = { ...config?.options, hyphenate: false }
  const minBlockChars = config?.minBlockChars ?? 60
  const activeDebounceMs = config?.activeDebounceMs ?? 300
  const largeDocBlockThreshold = config?.largeDocBlockThreshold ?? 250
  const viewportOverscanPx = config?.viewportOverscanPx ?? 1200

  return new Plugin<FastJustifyPluginState>({
    key: FAST_JUSTIFY_PLUGIN_KEY,
    state: {
      init(): FastJustifyPluginState {
        const state: FastJustifyPluginState = {
          mode: initialMode,
          decorations: DecorationSet.empty,
          version: 0,
        }
        internalJustifyMeta.set(state, { dirtyRanges: [], singleActiveBlockEdit: false })
        return state
      },
      apply(tr: Transaction, prev: FastJustifyPluginState): FastJustifyPluginState {
        const meta = tr.getMeta(FAST_JUSTIFY_PLUGIN_KEY) as FastJustifyMeta | undefined
        if (meta) {
          if (meta.type === "set-mode") {
            const next: FastJustifyPluginState = {
              mode: meta.mode,
              decorations: meta.mode === "left" ? DecorationSet.empty : prev.decorations.map(tr.mapping, tr.doc),
              version: prev.version + 1,
            }
            internalJustifyMeta.set(next, { dirtyRanges: [], singleActiveBlockEdit: false })
            return next
          }
          if (meta.type === "set-decorations") {
            const next: FastJustifyPluginState = {
              mode: meta.mode ?? prev.mode,
              decorations: meta.decorations,
              version: prev.version,
            }
            internalJustifyMeta.set(next, { dirtyRanges: [], singleActiveBlockEdit: false })
            return next
          }
          if (meta.type === "refresh") {
            const next: FastJustifyPluginState = {
              mode: prev.mode,
              decorations: prev.decorations.map(tr.mapping, tr.doc),
              version: prev.version + 1,
            }
            internalJustifyMeta.set(next, { dirtyRanges: [], singleActiveBlockEdit: false })
            return next
          }
        }

        if (prev.mode === "left") {
          return prev.decorations === DecorationSet.empty
            ? prev
            : { mode: "left", decorations: DecorationSet.empty, version: prev.version }
        }

        if (tr.docChanged) {
          const prevMeta = internalJustifyMeta.get(prev)
          const next: FastJustifyPluginState = {
            mode: prev.mode,
            decorations: prev.decorations.map(tr.mapping, tr.doc),
            version: prev.version,
          }
          internalJustifyMeta.set(next, {
            dirtyRanges: collectDirtyRangesFromTx(tr, prevMeta?.dirtyRanges ?? []),
            singleActiveBlockEdit: isSingleActiveBlockTransaction(tr),
          })
          return next
        }
        return prev
      },
    },
    props: {
      decorations(state: EditorState): DecorationSet {
        return FAST_JUSTIFY_PLUGIN_KEY.getState(state)?.decorations ?? DecorationSet.empty
      },
    },
    view(editorView: EditorView) {
      let destroyed = false
      let isDispatching = false
      let rafId: number | null = null
      let scrollTimer: ReturnType<typeof setTimeout> | null = null
      let debounceTimer: ReturnType<typeof setTimeout> | null = null
      let deferredBlockPos: number | null = null
      let lastEditorWidth = -1
      let lastTopLevelBlockWidth = -1
      let lastBaseFont: HostFont | null = null
      let lastFontSig = ""
      let fontVersion = 0
      let hasSolvedInitial = false
      let solvedWindow: DirtyRange | null = null
      let largeDocAttrActive = false

      const syncLargeDocAttr = (doc: ProseMirrorNode) => {
        const nextLarge = isLargeDoc(doc)
        if (nextLarge === largeDocAttrActive) return
        largeDocAttrActive = nextLarge
        if (nextLarge) {
          solvedWindow = null
          hasSolvedInitial = false
          editorView.dom?.setAttribute?.("data-one-large-doc", "true")
        } else {
          solvedWindow = null
          editorView.dom?.removeAttribute?.("data-one-large-doc")
        }
      }

      const preparedCache = new WeakMap<ProseMirrorNode, PreparedCacheEntry>()
      const measurer = makeTextMeasurer(editorView.dom)

      const dispatchDecorations = (decorations: DecorationSet, mode: TextJustifyMode) => {
        isDispatching = true
        try {
          editorView.dispatch(
            editorView.state.tr
              .setMeta(FAST_JUSTIFY_PLUGIN_KEY, {
                type: "set-decorations",
                decorations,
                mode,
              } satisfies FastJustifyMeta)
              .setMeta("addToHistory", false),
          )
        } finally {
          isDispatching = false
        }
      }

      const measureWithAtoms: TextMeasurer = (text: string, style = ""): number => {
        if (style.startsWith("atom:")) {
          const parsed = Number.parseFloat(style.slice(5))
          return Number.isFinite(parsed) && parsed > 0 ? parsed / 10 : 24
        }
        return measurer.measure(text, style)
      }

      const clearDebounce = () => {
        if (debounceTimer !== null) {
          clearTimeout(debounceTimer)
          debounceTimer = null
        }
        deferredBlockPos = null
      }

      const isLargeDoc = (doc: ProseMirrorNode): boolean => {
        const group = doc.firstChild
        const count = group && group.type.name === "blockGroup" ? group.childCount : doc.childCount
        return count > largeDocBlockThreshold
      }

      const blockRangeAroundIndex = (doc: ProseMirrorNode, centerIdx: number, beforeBlocks: number, afterBlocks: number): DirtyRange => {
        const group = doc.firstChild
        if (!group || group.type.name !== "blockGroup" || group.childCount === 0) {
          return { from: 0, to: doc.content.size }
        }
        const startIdx = Math.max(0, centerIdx - beforeBlocks)
        const endIdx = Math.min(group.childCount - 1, centerIdx + afterBlocks)
        let pos = 1
        let from = 1
        let to = doc.content.size
        for (let i = 0; i <= endIdx; i++) {
          const sz = group.child(i).nodeSize
          if (i === startIdx) from = pos
          pos += sz
          if (i === endIdx) to = pos
        }
        return { from, to }
      }

      const computeLargeDocWindow = (view: EditorView, allowCoordsProbe = true): DirtyRange => {
        const doc = view.state.doc
        const selPos = Math.max(0, Math.min(view.state.selection.from, doc.content.size))
        let selCenterIdx = 0
        try {
          const $s = doc.resolve(Math.max(1, Math.min(selPos, Math.max(1, doc.content.size - 1))))
          if ($s.depth >= 1) selCenterIdx = $s.index(1)
        } catch {
          selCenterIdx = 0
        }
        const caretBand = blockRangeAroundIndex(doc, selCenterIdx, 40, 60)

        const domEl = view.dom
        const winView = domEl?.ownerDocument?.defaultView
        if (allowCoordsProbe && domEl?.isConnected && winView && typeof view.posAtCoords === "function") {
          try {
            const rect = domEl.getBoundingClientRect()
            const vh = winView.innerHeight || 900
            if (rect.width > 20 && rect.height > 20) {
              const probeX = rect.left + Math.min(rect.width * 0.5, 180)
              const topY = Math.max(rect.top + 4, -viewportOverscanPx)
              const bottomY = Math.min(rect.bottom - 4, vh + viewportOverscanPx)
              const shown = mountedRangeBetween(view, topY, bottomY)
              // Over a hidden run there is no block to justify yet. The window mounts it in the next frame and asks again.
              if (!shown && domEl.dataset?.oneWindowed === "true") return caretBand
              const startHit = shown ? { pos: shown.from } : view.posAtCoords({ left: probeX, top: topY })
              const endHit = shown ? { pos: shown.to } : view.posAtCoords({ left: probeX, top: bottomY })
              if (startHit && endHit) {
                const rawFrom = Math.min(startHit.pos, endHit.pos)
                const rawTo = Math.max(startHit.pos, endHit.pos)
                const expanded = expandRangeToEnclosingBlocks(doc, { from: rawFrom, to: rawTo })
                // A caret far from the view must not add every block between them.
                if (expanded.from > caretBand.to || expanded.to < caretBand.from) return expanded
                return {
                  from: Math.min(expanded.from, caretBand.from),
                  to: Math.max(expanded.to, caretBand.to),
                }
              }
            }
          } catch {
            // Fall through to caret-centered band.
          }
        }
        return caretBand
      }

      const solveBlocks = (
        blocks: readonly EligibleBlock[],
        mode: TextJustifyMode,
        reuseWidths: boolean,
        editorW: number,
        baseFont: HostFont,
        fontSig: string,
      ): Decoration[] => {
        const codeMetrics = lazyCodeMetrics(editorView.dom, baseFont)
        const decos: Decoration[] = []

        if (mode === "native-justify") {
          const short = new Map<EligibleBlock, string>()
          for (const b of blocks) {
            const text = b.body.textContent.trim()
            const threshold = b.isListItem ? Math.max(90, minBlockChars) : minBlockChars
            if (!text || text.length < threshold) short.set(b, text)
          }
          if (short.size) measurer.prime(Array.from(short.values(), text => ({ text })))
          for (const b of blocks) {
            const text = short.get(b)
            if (text !== undefined && (!text || measureWithAtoms(text) <= resolveBlockWidth(editorView, b.bodyPos, editorW))) continue
            decos.push(
              Decoration.node(b.bodyPos, b.bodyPos + b.body.nodeSize, {
                class: "one-fj-native",
                "data-fj-mode": "native-justify",
              }),
            )
          }
          return decos
        }

        // Mode === "fast-justify": batch-prime uncached runs once before solving.
        const pending: { entry: PreparedCacheEntry; seg: ExtractedParagraphSegment; tokens: ParagraphTokens }[] = []
        const primePieces: WidthProbe[] = []
        for (const b of blocks) {
          if (preparedCache.get(b.body)?.fontSig === fontSig) continue
          const text = b.body.textContent.trim()
          const { tier } = classifyParagraphScript(text)
          const entry: PreparedCacheEntry = { fontSig, tier, text, preparedSegments: [] }
          preparedCache.set(b.body, entry)
          if (!text) continue
          if (tier === "cjk") {
            if (text.length < (b.isListItem ? Math.max(90, minBlockChars) : minBlockChars)) primePieces.push({ text })
            continue
          }
          for (const seg of extractBlockSegments(b.body, b.bodyPos, editorView, codeMetrics.edgePx)) {
            const tokens = tokenizeParagraph(seg.runs)
            queueTokenWidths(tokens, primePieces)
            pending.push({ entry, seg, tokens })
          }
        }
        if (primePieces.length) measurer.prime(primePieces, codeMetrics.font)
        for (const { entry, seg, tokens } of pending) {
          entry.preparedSegments.push({ seg, prepared: prepareTokens(tokens, measureWithAtoms, justifyOpts) })
        }

        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i]
          const entry = preparedCache.get(b.body)!
          const { tier, text } = entry
          if (!text) continue
          const fastCachedW = reuseWidths && !b.isListItem && lastTopLevelBlockWidth > 20 ? lastTopLevelBlockWidth : undefined
          const blockW = reuseWidths && entry.width !== undefined
            ? entry.width
            : (fastCachedW ?? resolveBlockWidth(editorView, b.bodyPos, editorW))
          if (!b.isListItem && blockW > 20 && lastTopLevelBlockWidth <= 0) lastTopLevelBlockWidth = blockW
          const append = (d: RelativeDecoration) => {
            const make = d.from === 0 ? Decoration.node : Decoration.inline
            decos.push(make(b.bodyPos + d.from, b.bodyPos + d.to, d.attrs))
          }
          if (entry.width === blockW && entry.relDecorations) {
            entry.relDecorations.forEach(append)
            continue
          }
          entry.width = blockW
          entry.relDecorations = []
          const threshold = b.isListItem ? Math.max(90, minBlockChars) : minBlockChars
          const targetW = Math.max(40, blockW - LIVE_WIDTH_CUSHION)
          if (tier === "cjk") {
            if (text.length < threshold && measureWithAtoms(text, "") <= blockW) continue
            entry.relDecorations.push(relative(0, b.body.nodeSize, {
              class: "one-fj-cjk",
              "data-fj-tier": "cjk",
              "data-fj-mode": "fast-justify",
            }))
            entry.relDecorations.forEach(append)
            continue
          }
          let anyMultiLine = false
          let firstLineStartHang = 0
          let blockTier: JustifyScriptTier = tier
          const blockInlineDecos: RelativeDecoration[] = []

          for (let sIdx = 0; sIdx < entry.preparedSegments.length; sIdx++) {
            const { seg, prepared } = entry.preparedSegments[sIdx]
            const wCount = prepared.words.length
            const fullNaturalW =
              wCount > 0 ? prepared.prefixWordWidth[wCount] + prepared.prefixGapWidth[wCount - 1] : 0
            if (seg.text.length < threshold && fullNaturalW <= targetW) {
              continue
            }

            const layout = breakLines(prepared, targetW, justifyOpts)
            if (layout.lines.length < 2) continue
            anyMultiLine = true
            blockTier = layout.tier

            if (sIdx === 0 && layout.lines[0].startHang > 0.05) {
              firstLineStartHang = layout.lines[0].startHang
            }

            for (let k = 0; k < layout.lines.length; k++) {
              const line = layout.lines[k]
              const pmFrom = charOffsetToPmPos(seg.posMap, line.startOffset, "start")
              const pmTo = charOffsetToPmPos(seg.posMap, line.endOffset, "end")
              if (pmFrom === null || pmTo === null || pmFrom >= pmTo) continue

              const styleParts: string[] = []
              if (!line.isLast || Math.abs(line.wordSpacing) > 0.005 || Math.abs(line.letterSpacing) > 0.005) {
                styleParts.push(`word-spacing:${fmtPx(line.wordSpacing)}px`)
                styleParts.push(`letter-spacing:${fmtPx(line.letterSpacing)}px`)
              }
              if (!line.isLast && line.spaces === 0 && line.residual > 0.5) {
                styleParts.push(`margin-inline-end:${fmtPx(line.residual)}px`)
              }
              if (styleParts.length > 0) {
                blockInlineDecos.push(
                  relative(pmFrom, pmTo, {
                    class: "one-fj-line",
                    "data-fj-line": String(k),
                    style: styleParts.join(";"),
                  }),
                )
              }

              if (line.endHang > 0.05 && line.endHangRange) {
                const hFrom = charOffsetToPmPos(seg.posMap, line.endHangRange.start, "start")
                const hTo = charOffsetToPmPos(seg.posMap, line.endHangRange.end, "end")
                if (hFrom !== null && hTo !== null && hFrom < hTo) {
                  blockInlineDecos.push(
                    relative(hFrom, hTo, {
                      class: "one-fj-hang-end",
                      style: `margin-inline-end:-${fmtPx(line.endHang)}px`,
                    }),
                  )
                }
              }

              if (k > 0 && line.startHang > 0.05 && line.startHangRange) {
                const hFrom = charOffsetToPmPos(seg.posMap, line.startHangRange.start, "start")
                const hTo = charOffsetToPmPos(seg.posMap, line.startHangRange.end, "end")
                if (hFrom !== null && hTo !== null && hFrom < hTo) {
                  blockInlineDecos.push(
                    relative(hFrom, hTo, {
                      class: "one-fj-hang-start",
                      style: `margin-inline-start:-${fmtPx(line.startHang)}px`,
                    }),
                  )
                }
              }
            }
          }

          if (anyMultiLine) {
            const nodeAttrs: Record<string, string> = {
              class: "one-fj-block",
              "data-fj-tier": blockTier,
              "data-fj-mode": "fast-justify",
            }
            if (firstLineStartHang > 0.05) {
              nodeAttrs.style = `text-indent:-${fmtPx(firstLineStartHang)}px`
            }
            blockInlineDecos.unshift(relative(0, b.body.nodeSize, nodeAttrs))
            entry.relDecorations = blockInlineDecos
            entry.relDecorations.forEach(append)
          }
        }

        return decos
      }

      const recomputeDirty = (dirtyRanges: readonly DirtyRange[], reuseWidths = true): boolean => {
        if (destroyed || isDispatching || editorView.composing) return true
        if (!hasSolvedInitial || !dirtyRanges.length) return false
        const pluginState = FAST_JUSTIFY_PLUGIN_KEY.getState(editorView.state)
        if (!pluginState || pluginState.mode === "left") return true
        const doc = editorView.state.doc
        const large = isLargeDoc(doc)
        // On large documents (> largeDocBlockThreshold), avoid synchronous clientWidth/getComputedStyle
        // forced reflow immediately after ProseMirror mutates the DOM; ResizeObserver and font events
        // keep lastEditorWidth and lastBaseFont current.
        const width = large && lastEditorWidth > 0 ? lastEditorWidth : getElementContentWidth(editorView.dom)
        const baseFont = large && lastBaseFont ? lastBaseFont : readHostBaseFont(editorView.dom)
        const connected = editorView.dom.isConnected && width > 0
        const fontSig = `${baseFont.signature}#${fontVersion}#${connected}`
        if (width !== lastEditorWidth || fontSig !== lastFontSig) return false

        clearDebounce()
        const editorW = width || 560
        const expandedRanges = mergeDirtyRanges(dirtyRanges.map(r => expandRangeToEnclosingBlocks(doc, r)))
        if (large) {
          // Huge replacements (e.g. loading a 10k-block note into an existing editor) fall back
          // to windowed recompute rather than solving thousands of offscreen blocks at once.
          let dirtySpan = 0
          for (const r of expandedRanges) dirtySpan += r.to - r.from
          if (!solvedWindow || dirtySpan > 32_768) return false
        }
        measurer.reset(baseFont)
        let nextSet = pluginState.decorations
        const newDecos: Decoration[] = []
        for (const r of expandedRanges) {
          const stale = nextSet.find(r.from, r.to)
          if (stale.length) nextSet = nextSet.remove(stale)
          const blocks = collectEligibleBlocksInRange(doc, r.from, r.to)
          if (blocks.length) {
            newDecos.push(...solveBlocks(blocks, pluginState.mode, reuseWidths && large, editorW, baseFont, fontSig))
          }
        }
        if (newDecos.length) nextSet = nextSet.add(doc, newDecos)
        dispatchDecorations(nextSet, pluginState.mode)
        const state = FAST_JUSTIFY_PLUGIN_KEY.getState(editorView.state)
        if (connected && state && state.decorations === nextSet) {
          solvedViews.set(editorView, { state, width, font: baseFont.signature })
        }
        return true
      }

      const recompute = (reuseWidths = false) => {
        if (destroyed || isDispatching || editorView.composing) return
        clearDebounce()
        const pluginState = FAST_JUSTIFY_PLUGIN_KEY.getState(editorView.state)
        if (!pluginState) return
        const mode = pluginState.mode

        if (mode === "left") {
          hasSolvedInitial = false
          solvedWindow = null
          if (pluginState.decorations !== DecorationSet.empty) {
            dispatchDecorations(DecorationSet.empty, "left")
          }
          return
        }

        const doc = editorView.state.doc
        const width = getElementContentWidth(editorView.dom)
        const editorW = width || 560
        reuseWidths &&= width === lastEditorWidth
        if (width !== lastEditorWidth) lastTopLevelBlockWidth = -1
        lastEditorWidth = width

        const baseFont = readHostBaseFont(editorView.dom)
        lastBaseFont = baseFont
        const connected = editorView.dom.isConnected && width > 0
        const fontSig = `${baseFont.signature}#${fontVersion}#${connected}`
        if (fontSig !== lastFontSig) {
          codeMetricsCache.delete(editorView.dom)
          lastFontSig = fontSig
        }
        measurer.reset(baseFont)

        let blocks: EligibleBlock[]
        if (isLargeDoc(doc)) {
          solvedWindow = computeLargeDocWindow(editorView, hasSolvedInitial)
          blocks = collectEligibleBlocksInRange(doc, solvedWindow.from, solvedWindow.to)
        } else {
          solvedWindow = null
          blocks = collectEligibleBlocks(doc)
        }

        const decos = solveBlocks(blocks, mode, reuseWidths, editorW, baseFont, fontSig)
        const nextSet = decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty
        hasSolvedInitial = true
        dispatchDecorations(nextSet, mode)
        const state = FAST_JUSTIFY_PLUGIN_KEY.getState(editorView.state)
        if (connected && state && state.decorations === nextSet) {
          solvedViews.set(editorView, { state, width, font: baseFont.signature })
        }
      }

      const scheduleResizeRecompute = () => {
        if (destroyed || editorView.composing) return
        const win = editorView.dom?.ownerDocument?.defaultView
        const raf =
          win?.requestAnimationFrame?.bind(win) ?? (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null)
        if (raf) {
          if (rafId !== null) return
          rafId = raf(() => {
            rafId = null
            recompute()
          })
        } else {
          recompute()
        }
      }

      const scheduleScrollWindowCheck = () => {
        if (destroyed || editorView.composing || !hasSolvedInitial) return
        const pluginState = FAST_JUSTIFY_PLUGIN_KEY.getState(editorView.state)
        if (!pluginState || pluginState.mode === "left" || !isLargeDoc(editorView.state.doc)) return
        // Debounce scroll window updates off the active input-to-paint frame so typing/Enter
        // scroll adjustments never trigger a synchronous rAF recompute.
        if (scrollTimer !== null) clearTimeout(scrollTimer)
        scrollTimer = setTimeout(() => {
          scrollTimer = null
          if (destroyed || editorView.composing || debounceTimer !== null) return
          const nextWin = computeLargeDocWindow(editorView, true)
          if (
            !solvedWindow
            || nextWin.from < solvedWindow.from
            || nextWin.to > solvedWindow.to
          ) {
            recompute(true)
          }
        }, 180)
      }

      const flushDirtyOrFull = (reuseWidths = true) => {
        const st = FAST_JUSTIFY_PLUGIN_KEY.getState(editorView.state)
        const meta = st ? internalJustifyMeta.get(st) : undefined
        if (meta && meta.dirtyRanges.length > 0 && recomputeDirty(meta.dirtyRanges, reuseWidths)) return
        recompute(reuseWidths)
      }

      const defer = (pos: number | null) => {
        clearDebounce()
        deferredBlockPos = pos
        debounceTimer = setTimeout(() => {
          if (pos !== null) flushDirtyOrFull(true)
          else recompute(false)
        }, activeDebounceMs)
      }
      const onCompositionEnd = () => {
        if (!destroyed) defer(null)
      }

      const onFontsLoaded = () => {
        if (destroyed) return
        fontVersion += 1
        solvedViews.delete(editorView)
        measurer.clear()
        codeMetricsCache.delete(editorView.dom)
        scheduleResizeRecompute()
      }

      const dom = editorView.dom
      const doc = dom?.ownerDocument
      const win = doc?.defaultView
      dom?.addEventListener?.("compositionend", onCompositionEnd)
      doc?.fonts?.addEventListener?.("loadingdone", onFontsLoaded)
      win?.addEventListener?.("scroll", scheduleScrollWindowCheck, { passive: true, capture: true })

      const ResizeObs = win?.ResizeObserver ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : null)
      let resizeObserver: ResizeObserver | null = null
      if (ResizeObs && dom) {
        resizeObserver = new ResizeObs(() => {
          const w = getElementContentWidth(dom)
          if (Math.abs(w - lastEditorWidth) >= 0.5) scheduleResizeRecompute()
        })
        resizeObserver.observe(dom)
      }

      // Compute initial decorations if started in a non-"left" mode.
      syncLargeDocAttr(editorView.state.doc)
      if (FAST_JUSTIFY_PLUGIN_KEY.getState(editorView.state)?.mode !== "left") recompute()

      return {
        update(view: EditorView, prevState: EditorState) {
          if (destroyed || isDispatching || view.composing) return
          if (view.state.doc !== prevState.doc) syncLargeDocAttr(view.state.doc)
          const curr = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state)
          const prev = FAST_JUSTIFY_PLUGIN_KEY.getState(prevState)
          if (!curr || !prev) return

          // Explicit mode switch or manual refresh always updates immediately.
          if (curr.version !== prev.version || curr.mode !== prev.mode) {
            clearDebounce()
            if (curr.mode !== "left") recompute()
            return
          }
          if (curr.mode === "left") return
          const docChanged = view.state.doc !== prevState.doc
          if (!docChanged && deferredBlockPos === null) return
          const { $from } = view.state.selection
          const activePos = $from.depth ? $from.before() : null
          const meta = internalJustifyMeta.get(curr)
          const large = isLargeDoc(view.state.doc)
          if (deferredBlockPos !== null && activePos !== deferredBlockPos) {
            // The caret left a dirty paragraph. On large docs (> threshold), defer the dirty
            // decoration patch off the input-to-paint frame so Enter/block-split never triggers
            // a nested synchronous ProseMirror dispatch inside keydown.
            if (large && activeDebounceMs > 0) {
              defer(activePos)
            } else {
              flushDirtyOrFull(!docChanged)
            }
          } else if (docChanged) {
            // apply() already mapped decorations and captured exact dirtyRanges in O(1).
            if (activeDebounceMs > 0 && rafId === null && (large || (meta?.singleActiveBlockEdit ?? false))) {
              defer(activePos)
            } else if (meta && meta.dirtyRanges.length > 0 && recomputeDirty(meta.dirtyRanges, true)) {
              return
            } else {
              recompute(true)
            }
          }
        },
        destroy() {
          destroyed = true
          clearDebounce()
          const caf =
            win?.cancelAnimationFrame?.bind(win) ?? (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : null)
          if (rafId !== null) {
            if (caf) caf(rafId)
            rafId = null
          }
          if (scrollTimer !== null) {
            clearTimeout(scrollTimer)
            scrollTimer = null
          }
          if (resizeObserver) {
            resizeObserver.disconnect()
            resizeObserver = null
          }
          dom?.removeEventListener?.("compositionend", onCompositionEnd)
          doc?.fonts?.removeEventListener?.("loadingdone", onFontsLoaded)
          win?.removeEventListener?.("scroll", scheduleScrollWindowCheck, true)
          if (largeDocAttrActive) {
            editorView.dom?.removeAttribute?.("data-one-large-doc")
            largeDocAttrActive = false
          }
          solvedViews.delete(editorView)
          measurer.reset()
        },
      }
    },
  })
}

