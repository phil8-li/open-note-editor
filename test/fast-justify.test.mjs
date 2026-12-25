import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { performance } from "node:perf_hooks"
import test from "node:test"
import postcss from "postcss"
import { Schema } from "@tiptap/pm/model"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { history, undo } from "@tiptap/pm/history"
import {
  FAST_JUSTIFY_DEFAULTS,
  FAST_JUSTIFY_PLUGIN_KEY,
  applyFastJustify,
  applyFastJustifyToElement,
  breakLines,
  breakLinesGreedyNative,
  classifyParagraphScript,
  computeJustifiedLines,
  countLetterSpaceableGraphemes,
  createDomTextMeasurer,
  createFastJustifyPlugin,
  hyphenateEnglishWord,
  isFastJustifyCurrent,
  justifyParagraphText,
  measureHostCodeMetrics,
  measureJustificationQuality,
  prepareParagraph,
  refreshFastJustify,
  setFastJustifyMode,
} from "../dist/fast-justify.js"
import { effectiveJustification } from "../dist/content-options.js"

/* -------------------------------------------------------------------------- */
/* Deterministic Proportional Text Measurer (EB Garamond 22px & Body 16px)    */
/* -------------------------------------------------------------------------- */

function makeSerifMeasurer(fontSize = 22) {
  return (text, style = "") => {
    const isCode = style.includes("code")
    const isBold = style.includes("bold")
    const scale = isBold ? 1.05 : 1
    let w = 0
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      const code = text.charCodeAt(i)
      if (code === 0x00ad) continue
      if (ch === " " || code === 0x00a0) {
        w += fontSize * (isCode ? 0.44 : 0.235)
      } else if (isCode && code < 0x7f) {
        w += fontSize * 0.445
      } else if (code >= 0x2e80) {
        w += fontSize * 1.0
      } else if ("iljtI1.,;:'\"|!()-".includes(ch)) {
        w += fontSize * 0.252 * scale
      } else if ("fr".includes(ch)) {
        w += fontSize * 0.315 * scale
      } else if ("MWmw@#%&".includes(ch)) {
        w += fontSize * 0.685 * scale
      } else if (code >= 65 && code <= 90) {
        w += fontSize * 0.59 * scale
      } else {
        w += fontSize * 0.436 * scale
      }
    }
    return w
  }
}

const DEMO_PARAGRAPH_RUNS = [
  {
    text:
      "fast-justify is a paragraph justification engine for the web. It set this English paragraph " +
      "in 0.03 ms and sets it again on every resize. The source is on GitHub and the package is on " +
      "npm. Install it with ",
    style: "",
    kind: "text",
  },
  {
    text: "npm\u00A0i\u00A0fast-justify",
    style: "code",
    kind: "unbreakable",
  },
  {
    text: ".",
    style: "",
    kind: "text",
  },
]

const LONG_EDITORIAL_PROSE =
  "Typography quietly determines whether a long note feels effortless or exhausting to read. " +
  "Browser-native justification evaluates one line at a time using a greedy first-fit strategy, " +
  "packing words until the next identifier or polysyllabic term overflows and dumping every " +
  "remaining pixel into a handful of inter-word gaps. When a long compound expression like " +
  "micro-typography or implementation lands near the margin, the preceding line fractures into " +
  "vertical white-space rivers that interrupt eye tracking and create uneven gray texture across " +
  "the column. Donald Knuth and Michael Plass solved this problem in TeX by scoring every " +
  "possible line break across the entire paragraph simultaneously, balancing inter-word elasticity " +
  "with subtle micro-tracking and gentle compression so neighboring lines share consistent rhythm. " +
  "Modern editorial engines combine those global dynamic programming breaks with optical margin " +
  "alignment, allowing trailing commas, periods, and hyphens to protrude past the mathematical " +
  "column edge while keeping the final line naturally left-aligned and free of lonely orphans. " +
  "Because all word measurements are cached in flat typed prefix-sum arrays, reflowing an entire " +
  "document during interactive window resizing stays well inside a single display frame without " +
  "sacrificing cursor fidelity, inline links, emphasis marks, or undo history."

const PURE_CHINESE_PARAGRAPH =
  "今天我们重点讨论一下开放笔记编辑器的排版引擎设计与实现方案，核心目标是在不破坏实时编辑体验、光标定位、输入法组合状态与撤销历史的前提下，让长段落拥有出版物级别的行间均衡节奏与标点悬挂美感。传统的浏览器两端对齐往往采用逐行贪心断行策略，遇到较长的英文术语或代码片段时容易产生明显空洞。"

const MIXED_EN_ZH_PARAGRAPH =
  "今天过一下 open note editor 的 voice mode 设计，主要是解决在 BlockNote 里边说边记的问题。我们默认跑本地的 Qwen3-ASR 模型，再通过 format-with-AI 一键整理成标题、段落和清单，确保在 ProseMirror 的 contenteditable 环境里光标、链接与撤销历史完全不受影响。"

/* -------------------------------------------------------------------------- */
/* 1. Contract, Defaults, Dependency Hygiene & CSS Syntax                     */
/* -------------------------------------------------------------------------- */

test("defaults, zero forbidden imports, and clean CSS syntax", async () => {
  assert.deepEqual(FAST_JUSTIFY_DEFAULTS, {
    mode: "balanced",
    stretch: 0.6,
    shrink: 0.25,
    letterSpacing: 0.3,
    hangPunctuation: 1,
    hangQuotes: 0.3,
    lastLineFill: 0.33,
    hyphenate: false,
    minWordLength: 5,
  })
  assert.ok(FAST_JUSTIFY_PLUGIN_KEY)

  const tsSource = await readFile(new URL("../src/fast-justify.ts", import.meta.url), "utf8")
  const importMatches = [...tsSource.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1])
  assert.ok(importMatches.length > 0)
  for (const spec of importMatches) {
    assert.ok(
      spec === "@tiptap/pm/model" || spec === "@tiptap/pm/state" || spec === "@tiptap/pm/view",
      `Forbidden import in src/fast-justify.ts: ${spec}`,
    )
  }
  assert.doesNotMatch(tsSource, /react|@blocknote|open-design-system|open-icon-library/)

  const cssSource = await readFile(new URL("../src/fast-justify.css", import.meta.url), "utf8")
  const parsed = postcss.parse(cssSource)
  assert.doesNotMatch(cssSource, /#[0-9a-fA-F]{3,8}\b/, "CSS must contain zero raw hex colors")

  const selectors = []
  parsed.walkRules((rule) => {
    selectors.push(rule.selector)
    if (rule.selector === ".one-fj-line") {
      rule.walkDecls("display", (decl) => {
        assert.notEqual(decl.value.trim(), "block", ".one-fj-line must never use display: block")
      })
    }
  })
  for (const required of [".one-fj-block", ".one-fj-cjk", ".one-fj-native", ".one-fj-line", ".one-fj-read-line"]) {
    assert.ok(selectors.some((s) => s.includes(required)), `Missing CSS selector ${required}`)
  }
})

/* -------------------------------------------------------------------------- */
/* 2. Script Classification & Grapheme Counting                               */
/* -------------------------------------------------------------------------- */

test("classifyParagraphScript routes Latin, Korean, pure CJK, and mixed EN+ZH accurately", () => {
  assert.deepEqual(classifyParagraphScript(""), { tier: "latin", cjkRatio: 0 })
  assert.deepEqual(classifyParagraphScript("a\v\u200b\ufffc𠀀🙂中"), { tier: "mixed", cjkRatio: 0.5 })
  assert.deepEqual(classifyParagraphScript("\u02ea\u02eb"), { tier: "cjk", cjkRatio: 1 }, "Bopomofo tone marks")
  assert.deepEqual(classifyParagraphScript("   \t\n  "), { tier: "latin", cjkRatio: 0 })

  const en = classifyParagraphScript(LONG_EDITORIAL_PROSE)
  assert.equal(en.tier, "latin")
  assert.equal(en.cjkRatio, 0)

  // Hangul Korean uses ASCII word spaces and stays in the Latin fast-justify tier.
  const ko = classifyParagraphScript("fast-justify는 웹을 위한 단락 양쪽 맞춤 엔진입니다.")
  assert.equal(ko.tier, "latin")
  assert.equal(ko.cjkRatio, 0)

  const zh = classifyParagraphScript(PURE_CHINESE_PARAGRAPH)
  assert.equal(zh.tier, "cjk")
  assert.ok(zh.cjkRatio > 0.7, `Expected >0.70 CJK ratio, got ${zh.cjkRatio}`)

  const mixed = classifyParagraphScript(MIXED_EN_ZH_PARAGRAPH)
  assert.equal(mixed.tier, "mixed")
  assert.ok(mixed.cjkRatio >= 0.15 && mixed.cjkRatio <= 0.7, `Expected 0.15..0.70, got ${mixed.cjkRatio}`)
})

test("countLetterSpaceableGraphemes handles ASCII, combining marks, emoji, CJK, ignorable, and cursive scripts", () => {
  assert.equal(countLetterSpaceableGraphemes(""), 0)
  assert.equal(countLetterSpaceableGraphemes("hello world"), 11)
  assert.equal(countLetterSpaceableGraphemes("cafe\u0301"), 4)
  assert.equal(countLetterSpaceableGraphemes("ship 🚀 now"), 10)
  assert.equal(countLetterSpaceableGraphemes("中文排版"), 4)
  assert.equal(countLetterSpaceableGraphemes("\u00AD\u200D\u200C"), 0)
  assert.equal(countLetterSpaceableGraphemes("hy\u00ADphen"), 6)
  // Cursive Arabic must report 0 letter-spaceable graphemes.
  assert.equal(countLetterSpaceableGraphemes("مرحبا"), 0)
  assert.equal(countLetterSpaceableGraphemes("hi مرحبا"), 3)
})

/* -------------------------------------------------------------------------- */
/* 3. English Hyphenator                                                      */
/* -------------------------------------------------------------------------- */

test("hyphenateEnglishWord produces valid TeX-bounded splits and skips short/acronym words", () => {
  assert.deepEqual(hyphenateEnglishWord("cat"), [])
  assert.deepEqual(hyphenateEnglishWord("word"), [])
  assert.deepEqual(hyphenateEnglishWord("HTML"), [])
  assert.deepEqual(hyphenateEnglishWord("PROSEMIRROR"), [])
  assert.deepEqual(hyphenateEnglishWord("123456"), [])

  for (const sample of ["paragraph", "justification", "typography", "implementation", "algorithm", "international", "editorial"]) {
    const splits = hyphenateEnglishWord(sample)
    assert.ok(splits.length >= 1, `Expected hyphen splits for "${sample}"`)
    for (let i = 0; i < splits.length; i++) {
      assert.ok(splits[i] >= 2, `minLeft violation on "${sample}": ${splits[i]}`)
      assert.ok(splits[i] <= sample.length - 3, `minRight violation on "${sample}": ${splits[i]}`)
      if (i > 0) assert.ok(splits[i] > splits[i - 1], "splits must be strictly increasing")
    }
  }

  // Punctuation-wrapped token preserves exact outer character offsets.
  const wrapped = hyphenateEnglishWord('"justification."')
  const plain = hyphenateEnglishWord("justification")
  assert.deepEqual(wrapped, plain.map((i) => i + 1))

  // Soft hyphens take precedence.
  assert.deepEqual(hyphenateEnglishWord("hy\u00ADphen\u00ADate"), [2, 7])
})

/* -------------------------------------------------------------------------- */
/* 4. Knuth–Plass Optimal Breaking vs Native Greedy Justify (Zero Rivers)     */
/* -------------------------------------------------------------------------- */

test("fast-justify eliminates greedy native rivers on the Aiden Bai demo paragraph and hangs trailing period", () => {
  const measure = makeSerifMeasurer(22)
  const prepared = prepareParagraph(DEMO_PARAGRAPH_RUNS, measure)
  const width = 448

  const nativeLayout = breakLinesGreedyNative(prepared, width)
  const fastLayout = breakLines(prepared, width)

  const nativeQ = measureJustificationQuality(nativeLayout, prepared.spaceWidth)
  const fastQ = measureJustificationQuality(fastLayout, prepared.spaceWidth)

  // Greedy native justify breaks into 5 lines with a wide river on line 4 and an orphan line 5.
  assert.ok(nativeLayout.lines.length >= 5, `Expected native >=5 lines, got ${nativeLayout.lines.length}`)
  assert.ok(nativeQ.maxWordSpaceRatio > 2.0, `Expected native river >2x, got ${nativeQ.maxWordSpaceRatio}`)
  assert.ok(nativeQ.riverLineCount >= 1)

  // fast-justify pulls the inline code upward into 4 even lines with zero rivers (exact frame_035.png match)!
  assert.equal(fastLayout.pass, "fit")
  assert.equal(fastLayout.lines.length, 4)
  assert.deepEqual(
    fastLayout.lines.map((l) => l.text),
    [
      "fast-justify is a paragraph justification engine for the",
      "web. It set this English paragraph in 0.03 ms and sets it",
      "again on every resize. The source is on GitHub and the",
      "package is on npm. Install it with npm\u00A0i\u00A0fast-justify.",
    ],
  )
  assert.equal(fastQ.riverLineCount, 0)
  assert.ok(fastQ.maxWordSpaceRatio < 1.5, `Expected even gaps <1.5x, got ${fastQ.maxWordSpaceRatio}`)
  assert.ok(fastQ.wordSpaceStdDev < nativeQ.wordSpaceStdDev * 0.2)
  assert.ok(fastQ.maxRightEdgeError < 0.01)

  // Trailing period on compressed last line protrudes optically past right edge (matches frame_035.png).
  const lastLine = fastLayout.lines[fastLayout.lines.length - 1]
  assert.ok(lastLine.text.endsWith("."), "Last line should end with period")
  assert.ok(lastLine.endHang > 0, `Expected optical period hang > 0, got ${lastLine.endHang}`)
  assert.ok(lastLine.endHangRange !== null)
})

test("fast-justify achieves strictly lower gap variance and zero rivers on long multi-line prose", () => {
  const measure = makeSerifMeasurer(16)
  const prepared = prepareParagraph(LONG_EDITORIAL_PROSE, measure)
  const width = 460

  const nativeLayout = breakLinesGreedyNative(prepared, width)
  const fastLayout = breakLines(prepared, width)

  const nativeQ = measureJustificationQuality(nativeLayout, prepared.spaceWidth)
  const fastQ = measureJustificationQuality(fastLayout, prepared.spaceWidth)

  assert.equal(fastLayout.pass, "fit")
  assert.ok(fastLayout.lines.length >= 8)
  assert.equal(fastQ.riverLineCount, 0)
  assert.ok(
    fastQ.wordSpaceStdDev < nativeQ.wordSpaceStdDev,
    `Expected fast stdDev (${fastQ.wordSpaceStdDev.toFixed(3)}) < native (${nativeQ.wordSpaceStdDev.toFixed(3)})`,
  )
  assert.ok(
    fastQ.maxWordSpaceRatio < nativeQ.maxWordSpaceRatio,
    `Expected fast maxRatio (${fastQ.maxWordSpaceRatio.toFixed(3)}) < native (${nativeQ.maxWordSpaceRatio.toFixed(3)})`,
  )
  assert.ok(fastQ.maxRightEdgeError < 0.01)

  // Final line stays naturally left-aligned when its natural width <= target width.
  const last = fastLayout.lines[fastLayout.lines.length - 1]
  assert.equal(last.isLast, true)
  if (last.naturalWidth <= width) {
    assert.equal(last.wordSpacing, 0)
    assert.equal(last.letterSpacing, 0)
    assert.equal(last.endHang, 0)
  }

  // Convenience exports match prepareParagraph + breakLines identically.
  const viaText = justifyParagraphText(LONG_EDITORIAL_PROSE, width, measure)
  const viaLines = computeJustifiedLines(LONG_EDITORIAL_PROSE, width, measure)
  assert.equal(viaText.lines.length, fastLayout.lines.length)
  assert.deepEqual(
    viaLines.map((l) => l.text),
    fastLayout.lines.map((l) => l.text),
  )
})

test("pruned DP matches an exhaustive unpruned Knuth–Plass oracle exactly", () => {
  // Independent unpruned O(N^2) oracle verifying our greedy costBound + monotone window pruning is 100% admissible.
  function solveExhaustiveOracle(prepared, width) {
    const words = prepared.words
    const W = words.length
    const s = prepared.spaceWidth
    const CBRT_2 = Math.cbrt(2)
    const opts = FAST_JUSTIFY_DEFAULTS

    const evalLine = (i, j) => {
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
      const Hs = prepared.rawStartHangs[i] * opts.hangQuotes
      const He = prepared.rawEndHangs[j - 1] * opts.hangPunctuation
      const T = width + Hs + He
      const delta = isLast && N <= T ? 0 : T - N
      const sb = G * s * (delta >= 0 ? opts.stretch : opts.shrink)
      const lb = C * opts.letterSpacing
      const K = sb + lb
      const r = K > 0 ? Math.min(1, Math.abs(delta) / K) : 0
      const sign = delta >= 0 ? 1 : -1
      let ws = G > 0 ? (sign * r * sb) / G : 0
      const ls = C > 0 ? sign * r * opts.letterSpacing : 0
      const res0 = delta - sign * r * K
      let res = res0
      if (G > 0 && res0 !== 0) {
        const minWs = -s * opts.shrink
        const rel = ws + res0 / G
        if (rel >= minWs) {
          ws = rel
          res = 0
        } else {
          ws = minWs
          res = delta - (G * ws + C * ls)
        }
      }
      if (delta > K * CBRT_2 + 0.01 || Math.abs(res) > 0.01) return null
      const u = K > 0 ? delta / K : delta === 0 ? 0 : delta > 0 ? 10 : -10
      const fit = u < -0.5 ? 0 : u <= 0.5 ? 1 : u <= 1.0 ? 2 : 3
      const denom = Math.max(K, G * s, s)
      const eff = r + Math.abs(res0) / denom
      const strain = 100 * eff * eff * eff
      const weighted = delta < 0 ? strain * 2 : strain
      let ending = 0
      if (isLast && i > 0) {
        const def = opts.lastLineFill * width - N
        if (def > 0) {
          const d = Math.max(s, G * s * opts.stretch + C * opts.letterSpacing)
          ending = Math.min(10000, 100 * (def / d) ** 3)
        }
      }
      return { fit, demerits: 1 + weighted + ending + words[j - 1].breakAfterPenalty }
    }

    const dp = Array.from({ length: W + 1 }, () => [Infinity, Infinity, Infinity, Infinity])
    dp[0][1] = 0
    for (let j = 1; j <= W; j++) {
      for (let i = 0; i < j; i++) {
        const line = evalLine(i, j)
        if (!line) continue
        const sH = i > 0 && words[i - 1].explicitHyphenAfter
        const eH = words[j - 1].explicitHyphenAfter
        const hExtra = (sH && eH ? 200 : 0) + (j === W && sH ? 200 : 0)
        for (let pf = 0; pf < 4; pf++) {
          if (dp[i][pf] === Infinity) continue
          const adj = i > 0 && Math.abs(line.fit - pf) > 1 ? 100 : 0
          const c = dp[i][pf] + line.demerits + hExtra + adj
          if (c < dp[j][line.fit]) dp[j][line.fit] = c
        }
      }
    }
    return Math.min(...dp[W])
  }

  const measure = makeSerifMeasurer(16)
  const prepared = prepareParagraph(LONG_EDITORIAL_PROSE, measure)
  for (const w of [380, 440, 520, 620]) {
    const oracleCost = solveExhaustiveOracle(prepared, w)
    const fast = breakLines(prepared, w)
    assert.equal(fast.pass, "fit")
    assert.ok(
      Math.abs(fast.totalDemerits - oracleCost) < 1e-6,
      `Width ${w}: pruned=${fast.totalDemerits} != oracle=${oracleCost}`,
    )
  }
})

test("supports optical opening quotes, strict mode, 3-pass escalation, lineCount, and dictionary hyphenation", () => {
  const measure = makeSerifMeasurer(16)

  // Opening quote & trailing punctuation optical hang.
  const quoted =
    "“Typography is the craft of endowing human language with a durable visual form,” Robert Bringhurst wrote in his classic manual on page proportions, rhythm, and editorial harmony."
  const qLayout = justifyParagraphText(quoted, 360, measure)
  assert.ok(qLayout.lines[0].startHang > 0, "Expected opening quote hang on line 0")
  assert.deepEqual(qLayout.lines[0].startHangRange, { start: 0, end: 1 })

  const noHang = justifyParagraphText(quoted, 360, measure, { hangQuotes: 0, hangPunctuation: 0 })
  assert.equal(noHang.lines[0].startHang, 0)
  assert.ok(noHang.lines.every((l) => l.endHang === 0))

  // Strict mode never exceeds stretch cap.
  const strictLayout = justifyParagraphText(LONG_EDITORIAL_PROSE, 420, measure, { mode: "strict", stretch: 0.5 })
  const spaceW = measure(" ")
  for (const line of strictLayout.lines) {
    assert.ok(line.wordSpacing <= spaceW * 0.5 + 0.001, `Strict mode exceeded stretch: ${line.wordSpacing}`)
  }

  // Overflow pass on single mega-word wider than column.
  const overflowLayout = justifyParagraphText("supercalifragilisticexpialidociousword next", 80, measure)
  assert.equal(overflowLayout.pass, "overflow")
  assert.equal(overflowLayout.lines.length, 2)

  // lineCount constraint.
  const fixed = justifyParagraphText(LONG_EDITORIAL_PROSE, 500, measure, { lineCount: 11 })
  assert.equal(fixed.lines.length, 11)

  // Dictionary hyphenation breaks narrow column with fewer demerits than whole-word.
  const narrowText =
    "Internationalization and micro-typography implementation algorithms consistently demonstrate extraordinary justification performance."
  const whole = justifyParagraphText(narrowText, 190, measure, { hyphenate: false })
  const hyph = justifyParagraphText(narrowText, 190, measure, { hyphenate: true })
  assert.ok(hyph.lines.some((l) => l.hyphenated), "Expected at least one hyphenated line in narrow column")
  assert.ok(hyph.totalDemerits < whole.totalDemerits, "Hyphenation should reduce demerits on narrow columns")
})

/* -------------------------------------------------------------------------- */
/* 5. Bilingual EN + 中文 & Kinsoku Compliance                                */
/* -------------------------------------------------------------------------- */

const KINSOKU_OPEN_SET = new Set([..."（《「『【〈〔“‘"])
const KINSOKU_CLOSE_SET = new Set([..."，。、；：！？）》」』】〉〕”’"])

test("bilingual pure CJK and mixed EN+ZH avoid overflow, prevent +49px rivers, and obey Kinsoku rules", () => {
  const measure = makeSerifMeasurer(16)
  const spaceW = measure(" ")

  // Pure Chinese: zero catastrophic overflow, strict Kinsoku rules, half-width CJK punctuation hang.
  const zhPrepared = prepareParagraph(PURE_CHINESE_PARAGRAPH, measure)
  const zhLayout = breakLines(zhPrepared, 320)
  assert.equal(zhLayout.tier, "cjk")
  assert.ok(zhLayout.lines.length >= 4, `Expected multi-line CJK wrap, got ${zhLayout.lines.length}`)
  for (const line of zhLayout.lines) {
    assert.ok(line.residual >= -0.05, `Unexpected CJK overflow residual: ${line.residual}`)
    assert.ok(!KINSOKU_CLOSE_SET.has(line.text[0]), `Line started with forbidden KinsokuClose: "${line.text}"`)
    assert.ok(
      !KINSOKU_OPEN_SET.has(line.text[line.text.length - 1]),
      `Line ended with forbidden KinsokuOpen: "${line.text}"`,
    )
  }

  // Mixed EN + 中文: bounded Latin space stretch (<= 0.45x, zero +49px rivers!), strict Kinsoku!
  const mixedPrepared = prepareParagraph(MIXED_EN_ZH_PARAGRAPH, measure)
  const mixedLayout = breakLines(mixedPrepared, 340)
  assert.equal(mixedLayout.tier, "mixed")
  assert.ok(mixedLayout.lines.length >= 4)
  for (const line of mixedLayout.lines) {
    assert.ok(line.residual >= -0.05, `Unexpected mixed overflow residual: ${line.residual}`)
    if (!line.isLast && line.spaces > 0) {
      assert.ok(
        line.wordSpacing <= spaceW * 0.45 + 0.02,
        `Mixed EN+ZH river detected! wordSpacing=${line.wordSpacing.toFixed(2)}px > 0.45*${spaceW.toFixed(2)}px`,
      )
    }
    assert.ok(!KINSOKU_CLOSE_SET.has(line.text[0]), `Mixed line started with KinsokuClose: "${line.text}"`)
    assert.ok(
      !KINSOKU_OPEN_SET.has(line.text[line.text.length - 1]),
      `Mixed line ended with KinsokuOpen: "${line.text}"`,
    )
  }

  // Explicit Kinsoku bracket stress test: 「设计」 and （BlockNote） never split across brackets.
  const bracketSample =
    "我们今天重点验证「排版引擎」与（BlockNote）在窄列宽下的断行表现，确保所有标点《规范》、括号【边界】都严格遵循禁则。"
  const bLayout = justifyParagraphText(bracketSample, 210, measure)
  assert.ok(bLayout.lines.length >= 3)
  for (const line of bLayout.lines) {
    assert.ok(!KINSOKU_CLOSE_SET.has(line.text[0]), `Bracket KinsokuClose violation: "${line.text}"`)
    assert.ok(!KINSOKU_OPEN_SET.has(line.text[line.text.length - 1]), `Bracket KinsokuOpen violation: "${line.text}"`)
  }
  const punctHangLines = bLayout.lines.filter((l) => !l.isLast && /[，。、；：]$/.test(l.text))
  for (const line of punctHangLines) {
    assert.ok(line.endHang > 0, `Expected 0.5em CJK endHang on "${line.text}"`)
  }
})

/* -------------------------------------------------------------------------- */
/* 6. Edge Cases & Warm Performance Benchmark (< 0.1ms target)                */
/* -------------------------------------------------------------------------- */

test("handles empty text, whitespace, short single-line paragraphs, and invalid widths safely", () => {
  const measure = makeSerifMeasurer(16)
  assert.deepEqual(justifyParagraphText("", 400, measure).lines, [])
  assert.deepEqual(justifyParagraphText("   \n\t  ", 400, measure).lines, [])
  assert.deepEqual(justifyParagraphText("Hello world", 0, measure).lines, [])
  assert.deepEqual(justifyParagraphText("Hello world", -100, measure).lines, [])

  const short = justifyParagraphText("Short note.", 480, measure)
  assert.equal(short.lines.length, 1)
  assert.equal(short.lines[0].isLast, true)
  assert.equal(short.lines[0].wordSpacing, 0)
  assert.equal(short.lines[0].letterSpacing, 0)
})

test("warm breakLines runs under 0.1ms on demo prose and sub-millisecond on 200-word prose", () => {
  const measure22 = makeSerifMeasurer(22)
  const demoPrepared = prepareParagraph(DEMO_PARAGRAPH_RUNS, measure22)
  const measure16 = makeSerifMeasurer(16)
  const longPrepared = prepareParagraph(LONG_EDITORIAL_PROSE, measure16)

  // Warm up JIT.
  for (let i = 0; i < 100; i++) {
    breakLines(demoPrepared, 448)
    breakLines(longPrepared, 480)
  }

  const ITERS = 500
  const t0 = performance.now()
  for (let i = 0; i < ITERS; i++) breakLines(demoPrepared, 448)
  const demoAvgMs = (performance.now() - t0) / ITERS

  const t1 = performance.now()
  for (let i = 0; i < ITERS; i++) breakLines(longPrepared, 480)
  const longAvgMs = (performance.now() - t1) / ITERS

  assert.ok(demoAvgMs < 0.1, `Demo warm breakLines too slow: ${demoAvgMs.toFixed(4)}ms (target <0.1ms)`)
  assert.ok(longAvgMs < 0.5, `200-word warm breakLines too slow: ${longAvgMs.toFixed(4)}ms (target <0.5ms)`)
})

/* -------------------------------------------------------------------------- */
/* 7. Zero-Corruption Live ProseMirror Plugin Tests                           */
/* -------------------------------------------------------------------------- */

const pmSchema = new Schema({
  nodes: {
    doc: { content: "blockGroup" },
    blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
    ...Object.fromEntries(
      ["paragraph", "quote", "heading", "bulletListItem", "numberedListItem", "codeBlock", "table"].map((name) => [
        name,
        {
          group: "body",
          content: "inline*",
          attrs: {
            level: { default: 2 },
            textAlignment: { default: "left" },
          },
        },
      ]),
    ),
    text: { group: "inline" },
    personMention: { inline: true, group: "inline", atom: true },
    hardBreak: { inline: true, group: "inline" },
  },
  marks: {
    bold: {},
    italic: {},
    code: {},
    link: { attrs: { href: {} } },
  },
})

function pmBlock(id, kind, content) {
  const nodes = typeof content === "string" ? (content ? [pmSchema.text(content)] : []) : content
  return pmSchema.nodes.blockContainer.create({ id }, pmSchema.nodes[kind].create(null, nodes))
}

function createMockEditorView(initialState, width = 460) {
  const listeners = new Map()
  const dom = {
    clientWidth: width,
    isConnected: false,
    getBoundingClientRect: () => ({ width, height: 600 }),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    ownerDocument: {
      defaultView: {
        getComputedStyle: () => ({
          fontStyle: "normal",
          fontWeight: "400",
          fontSize: "16px",
          fontFamily: "Georgia, serif",
          paddingLeft: "0px",
          paddingRight: "0px",
        }),
      },
      fonts: {
        addEventListener() {},
        removeEventListener() {},
      },
    },
  }

  let state = initialState
  let pluginView = null
  const dispatchLog = []

  const view = {
    get state() {
      return state
    },
    dom,
    composing: false,
    nodeDOM: () => ({
      nodeType: 1,
      clientWidth: width,
      getBoundingClientRect: () => ({ width, height: 48 }),
      ownerDocument: dom.ownerDocument,
    }),
    dispatch(tr) {
      const prev = state
      dispatchLog.push({ docChanged: tr.docChanged, addToHistory: tr.getMeta("addToHistory") })
      state = state.apply(tr)
      pluginView?.update?.(view, prev)
    },
    emitDom(type) {
      for (const fn of listeners.get(type) ?? []) fn()
    },
    destroy() {
      pluginView?.destroy?.()
    },
    dispatchLog,
  }

  const fjPlugin = state.plugins.find((p) => p.spec.key === FAST_JUSTIFY_PLUGIN_KEY)
  pluginView = fjPlugin.spec.view(view)
  return view
}

test("ProseMirror plugin emits ONLY Decoration.node/inline, zero widgets/display:block, zero doc/history mutation", () => {
  const richEnglish = [
    pmSchema.text("Typography quietly determines whether a "),
    pmSchema.text("long editorial note", [pmSchema.marks.bold.create()]),
    pmSchema.text(" on "),
    pmSchema.text("GitHub", [pmSchema.marks.link.create({ href: "https://github.com" })]),
    pmSchema.text(" reads cleanly when installing "),
    pmSchema.text("npm i fast-justify", [pmSchema.marks.code.create()]),
    pmSchema.text(" alongside "),
    pmSchema.nodes.personMention.create(),
    pmSchema.text(" without creating ugly vertical white-space rivers across narrow columns."),
  ]

  const initialDoc = pmSchema.nodes.doc.create(
    null,
    pmSchema.nodes.blockGroup.create(null, [
      pmBlock("h1", "heading", "Section heading that should never be justified even when moderately long"),
      pmBlock("short", "paragraph", "Short line."),
      pmBlock("empty", "paragraph", ""),
      pmBlock("rich", "paragraph", richEnglish),
      pmBlock("quote", "quote", "“Good typography is invisible when line rhythm, spacing, and optical punctuation margins stay balanced across every line of a paragraph.”"),
      pmBlock("zh", "paragraph", PURE_CHINESE_PARAGRAPH),
      pmBlock("mixed", "paragraph", MIXED_EN_ZH_PARAGRAPH),
      pmBlock("bullet", "bulletListItem", "Compact bullet point stays left aligned."),
      pmBlock("code", "codeBlock", "const x = 1; // code blocks are strictly excluded from justification even if very long indeed"),
      pmBlock("table", "table", "Tabular data cells must never receive justification decorations even when long"),
    ]),
  )

  const state = EditorState.create({
    schema: pmSchema,
    doc: initialDoc,
    plugins: [history(), createFastJustifyPlugin({ initialMode: "left", activeDebounceMs: 25 })],
  })

  const view = createMockEditorView(state, 420)
  try {
    // Initially "left": zero decorations.
    assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find().length, 0)

    // Switch to fast-justify.
    setFastJustifyMode(view, "fast-justify")
    assert.ok(view.state.doc.eq(initialDoc), "state.doc must remain 100% immutable")

    const decos = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find()
    assert.ok(decos.length > 0, "Expected fast-justify decorations")

    // Inspect EVERY decoration: strictly node/inline, zero widgets, zero display:block!
    for (const d of decos) {
      assert.ok(d.from < d.to, `Found zero-width/widget decoration at ${d.from}..${d.to}`)
      assert.equal(typeof d.type?.toDOM, "undefined", "Decoration.widget is strictly forbidden")
      const style = d.type?.attrs?.style ?? ""
      assert.doesNotMatch(style, /display\s*:\s*block/i, "display: block is forbidden in live editor")
    }

    // Verify heading, short, empty, compact bullet, codeBlock, and table received ZERO decorations.
    const blockRanges = new Map()
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === "blockContainer") {
        blockRanges.set(node.attrs.id, [pos + 1, pos + 1 + node.firstChild.nodeSize])
      }
    })
    for (const skippedId of ["h1", "short", "empty", "bullet", "code", "table"]) {
      const [from, to] = blockRanges.get(skippedId)
      const hits = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find(from, to)
      assert.equal(hits.length, 0, `Block "${skippedId}" must be skipped, got ${hits.length} decorations`)
    }

    // Verify pure Chinese got ONLY .one-fj-cjk node decoration (zero .one-fj-line spans).
    const [zhFrom, zhTo] = blockRanges.get("zh")
    const zhDecos = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find(zhFrom, zhTo)
    assert.equal(zhDecos.length, 1)
    assert.equal(zhDecos[0].type.attrs.class, "one-fj-cjk")

    // Verify rich English block & mixed EN+ZH block received .one-fj-block + .one-fj-line inline spans.
    for (const id of ["rich", "quote", "mixed"]) {
      const [from, to] = blockRanges.get(id)
      const hits = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find(from, to)
      assert.ok(
        hits.some((d) => d.type.attrs?.class === "one-fj-block"),
        `Block "${id}" missing .one-fj-block`,
      )
      assert.ok(
        hits.some((d) => d.type.attrs?.class === "one-fj-line"),
        `Block "${id}" missing .one-fj-line`,
      )
    }

    // Switch to native-justify -> .one-fj-native on eligible blocks only.
    setFastJustifyMode(view, "native-justify")
    const nativeDecos = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find()
    assert.ok(nativeDecos.length >= 4)
    assert.ok(nativeDecos.every((d) => d.type.attrs?.class === "one-fj-native"))

    // Switch back to left -> empty DecorationSet.
    setFastJustifyMode(view, "left")
    assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find().length, 0)

    // Verify ZERO Undo history entries were created across all mode switches!
    assert.ok(view.state.doc.eq(initialDoc))
    assert.equal(undo(view.state, view.dispatch), false, "fast-justify must never add Undo history entries")
    assert.ok(view.dispatchLog.every((e) => e.docChanged === false && e.addToHistory === false))
  } finally {
    view.destroy()
  }
})

test("ProseMirror plugin enforces IME composing hard gate and 300ms active-paragraph debounce", async () => {
  const initialDoc = pmSchema.nodes.doc.create(
    null,
    pmSchema.nodes.blockGroup.create(null, [
      pmBlock("p1", "paragraph", LONG_EDITORIAL_PROSE.slice(0, 220)),
      pmBlock("p2", "paragraph", LONG_EDITORIAL_PROSE.slice(220, 440)),
    ]),
  )

  const state = EditorState.create({
    schema: pmSchema,
    doc: initialDoc,
    plugins: [createFastJustifyPlugin({ initialMode: "fast-justify", activeDebounceMs: 40 })],
  })

  const view = createMockEditorView(state, 420)
  try {
    const beforeCount = view.dispatchLog.length

    // IME composing hard gate: no decoration dispatch while composing!
    view.composing = true
    refreshFastJustify(view)
    // Only the refresh meta transaction itself was dispatched — recompute did NOT fire!
    assert.equal(view.dispatchLog.length, beforeCount + 1)

    // End IME composition -> debounced recompute fires cleanly.
    view.composing = false
    view.emitDom("compositionend")
    await new Promise((r) => setTimeout(r, 70))
    assert.ok(view.dispatchLog.length > beforeCount + 1, "Expected recompute after compositionend")

    // Active paragraph debounce: p2 keeps its mapped decorations until p1 settles.
    const p1Start = 3
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, p1Start)))
    const preEditLog = view.dispatchLog.length
    view.dispatch(view.state.tr.insertText("Edited ", p1Start))
    const immediateLog = view.dispatchLog.length
    await new Promise((r) => setTimeout(r, 75))
    assert.ok(view.dispatchLog.length > immediateLog, "Expected debounced re-solve of active block")
    assert.equal(immediateLog, preEditLog + 1)
  } finally {
    view.destroy()
  }
})

test("typing maps untouched paragraphs without extra dispatch or layout, then solves just the active one", async () => {
  const blocks = [0, 1, 2].map(i => pmBlock(String(i), "paragraph", LONG_EDITORIAL_PROSE.slice(260 * i, 260 * i + 260)))
  const state = EditorState.create({
    schema: pmSchema,
    doc: pmSchema.nodes.doc.create(null, pmSchema.nodes.blockGroup.create(null, blocks)),
    plugins: [createFastJustifyPlugin({ initialMode: "fast-justify", activeDebounceMs: 25 })],
  })
  const view = createMockEditorView(state, 420)
  const decorations = () => FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find()
  const second = () => decorations().filter(d => d.type.attrs.class === "one-fj-block")[1]
  try {
    const before = second()
    const reads = []
    const nodeDOM = view.nodeDOM
    view.nodeDOM = pos => { reads.push(pos); return nodeDOM(pos) }
    view.dom.getBoundingClientRect = () => assert.fail("clientWidth should suffice")
    const edits = " The quick brown fox jumps over the lazy."
    const start = view.dispatchLog.length
    for (const ch of edits) view.dispatch(view.state.tr.insertText(ch))
    assert.equal(view.dispatchLog.length - start, edits.length)
    assert.deepEqual(reads, [])
    assert.equal(second().from, before.from + edits.length)
    await new Promise(resolve => setTimeout(resolve, 55))
    assert.equal(view.dispatchLog.length - start, edits.length + 1)
    assert.deepEqual(reads, [2])
    assert.equal(second().from, before.from + edits.length)
    const after = decorations()
    const fresh = createMockEditorView(EditorState.create({ doc: view.state.doc, plugins: state.plugins }), 420)
    try {
      assert.deepEqual(after, FAST_JUSTIFY_PLUGIN_KEY.getState(fresh.state).decorations.find())
    } finally {
      fresh.destroy()
    }
    view.dispatch(view.state.tr.insertText("!"))
    const preMove = view.dispatchLog.length
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, second().from + 1)))
    assert.equal(view.dispatchLog.length, preMove + 2, "leaving the active block flushes immediately")
    view.dispatch(view.state.tr.insertText("!", 3))
    assert.equal(view.dispatchLog.length, preMove + 4, "editing a non-active block flushes immediately")
  } finally {
    view.destroy()
  }
})

/* -------------------------------------------------------------------------- */
/* 8. Read-Only DOM Controller & 100% Clean destroy() Restoration             */
/* -------------------------------------------------------------------------- */

function createMockDom() {
  class MockNode {
    constructor(nodeType) {
      this.nodeType = nodeType
      this.parentNode = null
      this.childNodes = []
    }
    get firstChild() {
      return this.childNodes[0] ?? null
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1)
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child.childNodes]) this.appendChild(c)
        return child
      }
      if (child.parentNode) child.parentNode.removeChild(child)
      child.parentNode = this
      this.childNodes.push(child)
      return child
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child)
      if (idx >= 0) {
        this.childNodes.splice(idx, 1)
        child.parentNode = null
      }
      return child
    }
    replaceChildren(...nodes) {
      for (const c of [...this.childNodes]) this.removeChild(c)
      for (const n of nodes) this.appendChild(n)
    }
  }

  class MockText extends MockNode {
    constructor(value) {
      super(3)
      this.nodeValue = value
    }
    get textContent() {
      return this.nodeValue
    }
    set textContent(v) {
      this.nodeValue = String(v)
    }
    cloneNode() {
      return new MockText(this.nodeValue)
    }
  }

  class MockElement extends MockNode {
    constructor(tagName, doc) {
      super(1)
      this.tagName = tagName.toUpperCase()
      this.ownerDocument = doc
      this.attrs = new Map()
      this.clientWidth = 440
      this.isConnected = true
      this.style = { cssText: "" }
      this.classList = {
        add: (...names) => {
          const cur = new Set((this.attrs.get("class") ?? "").split(/\s+/).filter(Boolean))
          for (const n of names) cur.add(n)
          this.attrs.set("class", [...cur].join(" "))
        },
        contains: (name) => (this.attrs.get("class") ?? "").split(/\s+/).includes(name),
      }
    }
    get className() {
      return this.attrs.get("class") ?? ""
    }
    set className(v) {
      this.attrs.set("class", v)
    }
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join("")
    }
    set textContent(v) {
      this.replaceChildren(new MockText(String(v)))
    }
    hasAttribute(name) {
      return this.attrs.has(name)
    }
    getAttribute(name) {
      return this.attrs.get(name) ?? null
    }
    setAttribute(name, value) {
      this.attrs.set(name, String(value))
    }
    removeAttribute(name) {
      this.attrs.delete(name)
    }
    getBoundingClientRect() {
      return { width: this.clientWidth, height: 32 }
    }
    cloneNode(deep = false) {
      const copy = new MockElement(this.tagName, this.ownerDocument)
      for (const [k, v] of this.attrs) copy.attrs.set(k, v)
      if (deep) {
        for (const c of this.childNodes) copy.appendChild(c.cloneNode(true))
      }
      return copy
    }
  }

  const doc = {
    defaultView: {
      getComputedStyle: () => ({
        fontStyle: "normal",
        fontWeight: "400",
        fontSize: "16px",
        fontFamily: "Georgia, serif",
        paddingLeft: "0px",
        paddingRight: "0px",
      }),
    },
    createElement(tag) {
      return new MockElement(tag, doc)
    },
    createTextNode(text) {
      return new MockText(text)
    },
    createDocumentFragment() {
      return new MockNode(11)
    },
  }
  return { doc, MockElement, MockText }
}

test("width probes stay outside editable content and share only matching document fonts", () => {
  const { doc } = createMockDom()
  const parent = doc.createElement("div")
  const fonts = new EventTarget()
  doc.fonts = fonts
  let batches = 0
  const append = parent.appendChild.bind(parent)
  parent.appendChild = child => { batches++; return append(child) }
  const makeHost = () => {
    const host = doc.createElement("div")
    host.parentElement = parent
    host.isContentEditable = true
    host.appendChild = () => assert.fail("measurement mutated editable DOM")
    return createDomTextMeasurer(host)
  }
  const runs = [{ text: "office" }, { text: "offline", style: "bold" }]
  makeHost().prime(runs)
  const other = makeHost()
  other.prime(runs)
  assert.equal(batches, 1)
  assert.equal(other.measure("office"), 440)
  const style = doc.defaultView.getComputedStyle()
  doc.defaultView.getComputedStyle = () => ({ ...style, fontSize: "23px" })
  makeHost().prime(runs)
  assert.equal(batches, 2)
  fonts.dispatchEvent(new Event("loadingdone"))
  makeHost().prime(runs)
  assert.equal(batches, 3, "font loads invalidate shared measurements")
  assert.equal(parent.childNodes.length, 0)
})

test("applyFastJustify & applyFastJustifyToElement render read-only blocks, preserve links/marks, and restore 100% on destroy()", () => {
  const { doc } = createMockDom()
  const container = doc.createElement("div")

  const h2 = doc.createElement("h2")
  h2.textContent = "Editorial Typography Heading"
  container.appendChild(h2)

  const pre = doc.createElement("pre")
  pre.textContent = "const keepMe = 'untouched code block with plenty of characters inside';"
  container.appendChild(pre)

  const shortP = doc.createElement("p")
  shortP.textContent = "Short sentence."
  container.appendChild(shortP)

  const richP = doc.createElement("p")
  richP.setAttribute("class", "custom-prose")
  richP.setAttribute("style", "color:inherit")
  const t1 = doc.createTextNode("Browser native justification creates ugly rivers whenever ")
  const link = doc.createElement("a")
  link.setAttribute("href", "https://example.com")
  link.textContent = "internationalization"
  const t2 = doc.createTextNode(" or ")
  const strong = doc.createElement("strong")
  strong.textContent = "micro-typography"
  const t3 = doc.createTextNode(" wraps near the right edge of a narrow column, leaving wide gaps across every preceding word.")
  richP.appendChild(t1)
  richP.appendChild(link)
  richP.appendChild(t2)
  richP.appendChild(strong)
  richP.appendChild(t3)
  container.appendChild(richP)

  const zhP = doc.createElement("p")
  zhP.textContent = PURE_CHINESE_PARAGRAPH
  container.appendChild(zhP)

  const mixedP = doc.createElement("p")
  mixedP.textContent = MIXED_EN_ZH_PARAGRAPH
  container.appendChild(mixedP)

  const originalRichChildren = [...richP.childNodes]
  const measurer = createDomTextMeasurer(container)
  assert.ok(measurer.measure("paragraph") > 0)
  measurer.clear()

  const controller = applyFastJustify(container, { hyphenate: true })

  // Heading, pre, and short paragraph stay 100% untouched.
  assert.equal(h2.hasAttribute("class"), false)
  assert.equal(pre.hasAttribute("class"), false)
  assert.equal(shortP.hasAttribute("class"), false)

  // Rich English paragraph renders .one-fj-read-line blocks preserving <a> and <strong>!
  assert.ok(richP.classList.contains("one-fj-block"))
  assert.ok(richP.children.length >= 2)
  assert.ok(richP.children.every((c) => c.className === "one-fj-read-line"))
  const allRenderedTags = []
  const collectTags = (el) => {
    for (const c of el.children) {
      allRenderedTags.push(c.tagName)
      collectTags(c)
    }
  }
  collectTags(richP)
  assert.ok(allRenderedTags.includes("A"), "Inline <a> link must survive read-only justification")
  assert.ok(allRenderedTags.includes("STRONG"), "Inline <strong> mark must survive read-only justification")

  // Pure Chinese gets native Kinsoku class; mixed gets block lines.
  assert.ok(zhP.classList.contains("one-fj-cjk"))
  assert.ok(mixedP.classList.contains("one-fj-block"))
  assert.ok(mixedP.children.length >= 2)

  // Mode switch to native-justify restores richP children and sets .one-fj-native.
  controller.setMode("native-justify")
  assert.ok(richP.classList.contains("one-fj-native"))
  assert.deepEqual(richP.childNodes, originalRichChildren)

  // destroy() restores 100% of original DOM children, classes, inline styles, and removes data-fj-*.
  controller.destroy()
  controller.destroy() // idempotent
  assert.deepEqual(richP.childNodes, originalRichChildren)
  assert.equal(richP.getAttribute("class"), "custom-prose")
  assert.equal(richP.getAttribute("style"), "color:inherit")
  assert.equal(richP.hasAttribute("data-fj-tier"), false)
  assert.equal(richP.hasAttribute("data-fj-mode"), false)
  assert.equal(zhP.hasAttribute("class"), false)
  assert.equal(zhP.hasAttribute("data-fj-tier"), false)
  assert.equal(mixedP.hasAttribute("class"), false)

  // Convenience applyFastJustifyToElement teardown also restores 100% cleanly.
  const teardown = applyFastJustifyToElement(container, "fast-justify")
  assert.ok(richP.classList.contains("one-fj-block"))
  teardown()
  assert.deepEqual(richP.childNodes, originalRichChildren)
  assert.equal(richP.getAttribute("class"), "custom-prose")
})

/* -------------------------------------------------------------------------- */
/* 9. Fast-justify is the default: justified on frame 1, zero history          */
/* -------------------------------------------------------------------------- */

test("initialMode fast-justify decorates synchronously when the view mounts, so the first frame is never ragged", () => {
  const initialDoc = pmSchema.nodes.doc.create(
    null,
    pmSchema.nodes.blockGroup.create(null, [
      pmBlock("p1", "paragraph", LONG_EDITORIAL_PROSE.slice(0, 260)),
      pmBlock("p2", "paragraph", LONG_EDITORIAL_PROSE.slice(260, 520)),
    ]),
  )
  const state = EditorState.create({
    schema: pmSchema,
    doc: initialDoc,
    plugins: [history(), createFastJustifyPlugin({ initialMode: "fast-justify", options: { hangPunctuation: 0 } })],
  })
  // No decorations exist before a view (nothing measured yet)...
  assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(state).decorations.find().length, 0)
  const view = createMockEditorView(state, 420)
  try {
    // ...and they exist the moment the plugin view is constructed: no frame, timer or effect in between.
    const decos = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find()
    assert.ok(decos.some(d => d.type.attrs?.class === "one-fj-block"), "paragraphs are justified at mount")
    assert.ok(decos.some(d => d.type.attrs?.class === "one-fj-line"), "lines are set at mount")
    assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).mode, "fast-justify")

    // The layout-effect refresh re-solves synchronously, never touches the doc, and adds no Undo entry.
    const before = view.dispatchLog.length
    assert.equal(isFastJustifyCurrent(view), false, "disconnected mounts need real DOM metrics")
    view.dom.isConnected = true
    assert.equal(isFastJustifyCurrent(view), false)
    refreshFastJustify(view)
    assert.equal(isFastJustifyCurrent(view), true)
    view.dom.clientWidth += 40
    assert.equal(isFastJustifyCurrent(view), false)
    assert.ok(view.dispatchLog.length >= before + 2, "refresh dispatches the meta and the new decorations at once")
    assert.ok(view.state.doc.eq(initialDoc))
    assert.ok(view.dispatchLog.every(entry => entry.docChanged === false && entry.addToHistory === false))
    assert.equal(undo(view.state, view.dispatch), false)
  } finally {
    view.destroy()
  }
})

test("a view far from the caret justifies only its own paragraphs, not every one between them", () => {
  const blocks = Array.from({ length: 1000 }, (_, i) => pmBlock(`p${i}`, "paragraph", `${i} ${LONG_EDITORIAL_PROSE.slice(0, 260)}`))
  const doc = pmSchema.nodes.doc.create(null, pmSchema.nodes.blockGroup.create(null, blocks))
  const start = index => 1 + blocks.slice(0, index).reduce((sum, block) => sum + block.nodeSize, 0)
  const view = createMockEditorView(EditorState.create({ schema: pmSchema, doc, plugins: [createFastJustifyPlugin({ initialMode: "fast-justify" })] }), 420)
  try {
    view.dom.isConnected = true
    view.dom.getBoundingClientRect = () => ({ left: 0, top: -30000, bottom: 30000, width: 420, height: 60000 })
    // The caret stays in the first block. The view shows the 40 blocks after `first`.
    const justifiedAt = first => {
      view.posAtCoords = ({ top }) => ({ pos: start(top < 0 ? first : first + 40) + 5 })
      refreshFastJustify(view)
      const found = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find().filter(deco => deco.type.attrs?.class === "one-fj-block")
      return found.map(deco => view.state.doc.resolve(deco.from).index(1))
    }
    const far = justifiedAt(800)
    assert.deepEqual([far[0], far.at(-1), far.length], [800, 840, 41])
    const near = justifiedAt(30)
    assert.deepEqual([near[0], near.at(-1), near.length], [0, 70, 71], "a view that touches the blocks around the caret joins them")
    assert.ok(view.state.doc.eq(doc))
  } finally {
    view.destroy()
  }
})

test("over a hidden run of a windowed note no block is asked for its place", () => {
  const blocks = Array.from({ length: 1000 }, (_, i) => pmBlock(`p${i}`, "paragraph", `${i} ${LONG_EDITORIAL_PROSE.slice(0, 260)}`))
  const doc = pmSchema.nodes.doc.create(null, pmSchema.nodes.blockGroup.create(null, blocks))
  const view = createMockEditorView(EditorState.create({ schema: pmSchema, doc, plugins: [createFastJustifyPlugin({ initialMode: "fast-justify" })] }), 420)
  try {
    view.dom.isConnected = true
    view.dom.dataset = { oneWindowed: "true" }
    view.dom.querySelectorAll = () => []
    view.dom.getBoundingClientRect = () => ({ left: 0, top: -30000, bottom: 30000, width: 420, height: 60000 })
    // For a point outside of the mounted blocks, `posAtCoords` reads the box of each hidden one.
    let asked = 0
    view.posAtCoords = () => { asked++; return { pos: 5 } }
    refreshFastJustify(view)
    assert.equal(asked, 0)
    const found = FAST_JUSTIFY_PLUGIN_KEY.getState(view.state).decorations.find().filter(deco => deco.type.attrs?.class === "one-fj-block")
    assert.ok(found.length > 0 && found.length < 200, "the blocks around the caret are justified")
  } finally {
    view.destroy()
  }
})

test("the plugin's own fallback stays left; every Open Note Editor surface opts into fast-justify by default", async () => {
  const state = EditorState.create({
    schema: pmSchema,
    doc: pmSchema.nodes.doc.create(null, pmSchema.nodes.blockGroup.create(null, [pmBlock("p", "paragraph", "Short.")])),
    plugins: [createFastJustifyPlugin()],
  })
  assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(state).mode, "left", "hosts calling the bare plugin keep the old default")

  const noteEditor = await readFile(new URL("../src/note-editor.tsx", import.meta.url), "utf8")
  const voiceMode = await readFile(new URL("../src/voice-mode.tsx", import.meta.url), "utf8")
  const demo = await readFile(new URL("../examples/demo.tsx", import.meta.url), "utf8")
  assert.match(noteEditor, /textJustify = "fast-justify", formatReviewMode/, "EditorSession")
  assert.match(noteEditor, /function FormatReview\(\{ blocks, theme, textJustify = "fast-justify"/, "FormatReview")
  assert.match(voiceMode, /formatTransition = "siri-wave", textJustify = "fast-justify"/, "VoiceMode")
  assert.match(voiceMode, /onLink, id, labelledBy, textJustify = "fast-justify"/, "VoiceFormattedPreview")
  assert.match(demo, /useState<TextJustifyMode>\("fast-justify"\)/, "demo")
  assert.doesNotMatch(noteEditor + voiceMode, /textJustify = "left"/, "no surface defaults to ragged text")
  // The read-only voice preview justifies in a layout effect too (before paint).
  assert.match(voiceMode, /useLayoutEffect\(\(\) => \{\s*const el = innerRef\.current\s*if \(!el \|\| hidden \|\| textJustify === "left"\) return/)
})

test("ASTRA-F22 & F23: effectiveJustification restricts 34em fallback to fast-justify and measureHostCodeMetrics mirrors inline-code padding", () => {
  assert.equal(effectiveJustification("fast-justify", 33 * 16, 16), "left")
  assert.equal(effectiveJustification("fast-justify", 35 * 16, 16), "fast-justify")
  assert.equal(effectiveJustification("native-justify", 25 * 16, 16), "native-justify")
  assert.equal(effectiveJustification("left", 45 * 16, 16), "left")

  const metrics = measureHostCodeMetrics(null)
  assert.ok(Math.abs(metrics.edgePx - 4.9) < 0.01, `expected ~4.9px code padding, got ${metrics.edgePx}`)
})
