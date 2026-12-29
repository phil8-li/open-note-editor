import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state"
import { formatNoteDocument, noteFormatSources } from "../dist/auto-format.js"
import {
  detectFormatOpportunities,
  detectSelectionFormatOpportunity,
  updateFormatOpportunities,
} from "../dist/format-detector.js"

const schema = new Schema({
  nodes: {
    doc: { content: "blockGroup" },
    blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
    ...Object.fromEntries(
      [
        "paragraph",
        "heading",
        "bulletListItem",
        "numberedListItem",
        "checkListItem",
        "quote",
        "codeBlock",
        "table",
      ].map(name => [
        name,
        {
          group: "body",
          content: "inline*",
          attrs: {
            level: { default: 2 },
            textAlignment: { default: "left" },
            textColor: { default: "default" },
            backgroundColor: { default: "default" },
            isToggleable: { default: false },
            checked: { default: false },
          },
        },
      ]),
    ),
    ...Object.fromEntries(
      ["image", "video", "audio", "file", "divider"].map(name => [
        name,
        {
          group: "body",
          atom: true,
          attrs: {
            url: { default: "" },
            name: { default: "" },
            caption: { default: "" },
          },
        },
      ]),
    ),
    text: { group: "inline" },
    personMention: { inline: true, group: "inline", atom: true },
    hardBreak: { inline: true, group: "inline" },
  },
  marks: { bold: {}, link: { attrs: { href: {} } }, comment: { attrs: { threadId: {} } } },
})

const textBlock = (id, kind, text, attrs = null) =>
  schema.nodes.blockContainer.create(
    { id },
    schema.nodes[kind].create(attrs, text ? schema.text(text) : undefined),
  )
const richBlock = (id, kind, attrs = null) =>
  schema.nodes.blockContainer.create({ id }, schema.nodes[kind].create(attrs))
const makeDoc = (...blocks) =>
  schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))

/** Reference demo formatter aligned with architecture contract §6.4. */
function draftStructure(sources) {
  const SUBSECTION_RE =
    /^(?:open questions|follow-?up(?: items?)?|action items?|details?|notes?|caveats?|待办(?:事项)?|行动项|补充|注意事项)/iu
  const BULLET_HEADING_RE =
    /\b(?:findings?|questions?|actions?|items?|follow-?ups?|next steps|highlights?|risks?|takeaways?)\b|待办|要点|问题|发现|事项/iu
  const STEP_HEADING_RE = /\b(?:steps?|sequence|principles?|rollout|plan|phases?|process)\b|步骤|计划|流程|原则/iu

  const splitSentencesExact = (text) => {
    const breaks = []
    const re = /(?:[.!?]["”'’)]*\s+|[。！？][”’」』）】]*\s*)/gu
    for (const match of text.matchAll(re)) {
      const end = (match.index ?? 0) + match[0].length
      if (end > 0 && end < text.length) breaks.push(end)
    }
    if (!breaks.length) return [text]
    const raw = []
    let cursor = 0
    for (const pos of breaks) {
      raw.push(text.slice(cursor, pos))
      cursor = pos
    }
    raw.push(text.slice(cursor))
    const merged = []
    for (const part of raw) {
      if (merged.length && part.trim().length < 10) merged[merged.length - 1] += part
      else merged.push(part)
    }
    return merged
  }

  const splitOrdinalStepsExact = (text) => {
    const re =
      /(?:^|(?<=\s))(?:Step\s+\d+[:.)]?|First,|Second,|Third,|Fourth,|Fifth,)\s*|(?:^|(?<=[。！？；\s]))(?:第[一二三四五六七八九十]+[、.：:，,]?|首先[，,]?|其次[，,]?|最后[，,]?)/gu
    const starts = []
    for (const match of text.matchAll(re)) {
      const idx = match.index ?? 0
      if (starts.length === 0 || idx > starts[starts.length - 1] + 4) starts.push(idx)
    }
    if (starts.length < 2) return null
    const leading = text.slice(0, starts[0])
    const steps = []
    for (let i = 0; i < starts.length; i++) {
      const end = i + 1 < starts.length ? starts[i + 1] : text.length
      const slice = text.slice(starts[i], end)
      if (slice.length) steps.push(slice)
    }
    return steps.length >= 2 ? { leading, steps } : null
  }

  const isShortHeading = (text) => {
    const trimmed = text.trim()
    return (
      trimmed.length >= 2 &&
      trimmed.length <= 48 &&
      !/[\r\n.!?。！？]/u.test(trimmed) &&
      !/^(?:[-•*]|\d+[.)]|Step\s+\d+|First,|首先)/iu.test(trimmed)
    )
  }

  const cjkRatio = (text) => {
    const compact = text.replace(/\s+/gu, "")
    if (!compact.length) return 0
    return (compact.match(/[\u3400-\u9fff\u3000-\u303f]/gu)?.length ?? 0) / compact.length
  }

  let hasSection = false
  let sectionIntent = "prose"
  return {
    blocks: sources.map(source => {
      if (source.kind.endsWith("ListItem")) {
        return { id: source.id, segments: [{ kind: source.kind, text: source.text }] }
      }
      if (source.kind === "heading") {
        const level = source.level === 3 && hasSection ? 3 : 2
        hasSection = true
        sectionIntent = BULLET_HEADING_RE.test(source.text) ? "bullets" : STEP_HEADING_RE.test(source.text) ? "steps" : "prose"
        return { id: source.id, segments: [{ kind: "heading", level, text: source.text }] }
      }
      if (isShortHeading(source.text)) {
        const level = hasSection && SUBSECTION_RE.test(source.text) ? 3 : 2
        hasSection = true
        sectionIntent = BULLET_HEADING_RE.test(source.text) ? "bullets" : STEP_HEADING_RE.test(source.text) ? "steps" : "prose"
        return { id: source.id, segments: [{ kind: "heading", level, text: source.text }] }
      }
      const ordinal = splitOrdinalStepsExact(source.text)
      if (ordinal) {
        const segments = []
        if (ordinal.leading.length) segments.push({ kind: "paragraph", text: ordinal.leading })
        for (const step of ordinal.steps) segments.push({ kind: "numberedListItem", text: step })
        sectionIntent = "prose"
        return { id: source.id, segments }
      }
      const sentences = splitSentencesExact(source.text)
      if ((sectionIntent === "bullets" || sectionIntent === "steps") && sentences.length >= 2) {
        const listKind = sectionIntent === "steps" ? "numberedListItem" : "bulletListItem"
        sectionIntent = "prose"
        return { id: source.id, segments: sentences.map(sentence => ({ kind: listKind, text: sentence })) }
      }
      const threshold = cjkRatio(source.text) > 0.3 ? 95 : 260
      if (source.text.length >= threshold && sentences.length >= 3) {
        const target = source.text.length / 2
        let running = 0
        let bestIndex = -1
        let bestDelta = Infinity
        for (let i = 0; i < sentences.length - 1; i++) {
          running += sentences[i].length
          const delta = Math.abs(running - target)
          if (running >= source.text.length * 0.25 && running <= source.text.length * 0.75 && delta < bestDelta) {
            bestDelta = delta
            bestIndex = i + 1
          }
        }
        if (bestIndex > 0) {
          return {
            id: source.id,
            segments: [
              { kind: "paragraph", text: sentences.slice(0, bestIndex).join("") },
              { kind: "paragraph", text: sentences.slice(bestIndex).join("") },
            ],
          }
        }
      }
      return { id: source.id, segments: [{ kind: "paragraph", text: source.text }] }
    }),
  }
}

test("detectFormatOpportunities detects all 4 bilingual reasons with exact contract metadata", () => {
  const doc = makeDoc(
    textBlock("en-steps-1", "paragraph", "First, measure each styled text run. Second, keep decorations inline. Third, pause during IME."),
    textBlock("en-steps-2", "paragraph", "Step 1: Ship the flag. Step 2: Watch errors for seven days."),
    textBlock("en-steps-3", "paragraph", "1) Gather logs from Safari. 2) Inspect timing traces. 3) Patch the layout loop."),
    textBlock("zh-steps-1", "paragraph", "首先，检查深浅主题对比度。其次，验证中文输入法组合状态。最后，收集设计团队反馈。"),
    textBlock("zh-steps-2", "paragraph", "第一，加上模型加载进度条。第二，优化长段落分段策略。第三，补充键盘无障碍测试。"),
    textBlock("inline-bullets", "paragraph", "- Trim autocomplete latency - Add inline expiry hint - Show shipping before payment"),
    textBlock("inline-todos-en", "paragraph", "todo: fix iOS textarea zoom todo: add replay shortcut"),
    textBlock("inline-todos-zh", "paragraph", "待办：补齐双主题对比度测试。待办：验证键盘与减弱动态效果。"),
    textBlock("dense-en", "paragraph", "When a browser applies naive greedy justification across narrow editorial columns, long words push neighboring lines into glaring white rivers that break concentration mid-sentence. Dynamic line breaking evaluates every breakpoint simultaneously to keep visual density uniform. Optical punctuation hanging lets trailing periods rest fractionally beyond the text margin cleanly."),
    textBlock("dense-zh", "paragraph", "本周我们在编辑器中集成了基于动态规划的排版引擎，用来改善长段落与中英文混排的视觉密度。面对混合文本时，传统排版容易拉开过宽缝隙，而双语路由器会遵守避头尾规则并保持视觉平衡。此外，单步撤销事务能够完整保留原文内容，让每次审阅与回退都足够轻快。"),
    textBlock("raw-dictation-en", "paragraph", "uh quick notes from the review today people loved that the draft stays visible above the note and like everyone agreed we should test dark mode contrast and keep the layout calm before shipping next week"),
    textBlock("raw-dictation-zh", "paragraph", "嗯 那个今天过一下语音模式的设计主要是解决在编辑器里边说边记的问题然后呢大家都觉得需要保留原文对照视图并且保证深浅双主题下的对比度足够清晰稳定"),
    textBlock("sec-h", "paragraph", "Open questions"),
    textBlock("sec-list", "paragraph", "Compare ragged-left and balanced justification on mobile. Verify optical margin alignment in dark mode."),
  )

  const opps = detectFormatOpportunities(doc)
  const byId = new Map(opps.map(o => [o.blockId, o]))

  for (const id of ["en-steps-1", "en-steps-2", "en-steps-3", "zh-steps-1", "zh-steps-2"]) {
    const opp = byId.get(id)
    assert.ok(opp, `expected ordinal-steps for ${id}`)
    assert.equal(opp.reason, "ordinal-steps")
    assert.equal(opp.priority, 100)
    assert.equal(opp.label, "Format steps")
    assert.equal(opp.ariaLabel, "Auto-format as numbered steps")
    assert.equal(opp.tooltip, "Turn inline steps into a numbered list")
    assert.deepEqual(opp.blockIds, [id])
  }

  for (const id of ["inline-bullets", "inline-todos-en", "inline-todos-zh", "sec-list"]) {
    const opp = byId.get(id)
    assert.ok(opp, `expected parallel-list for ${id}`)
    assert.equal(opp.reason, "parallel-list")
    assert.equal(opp.priority, 85)
    assert.equal(opp.label, "Make list")
    assert.equal(opp.ariaLabel, "Auto-format as bullet list")
    assert.equal(opp.tooltip, "Split parallel items into a bullet list")
  }

  for (const id of ["dense-en", "dense-zh", "raw-dictation-en", "raw-dictation-zh"]) {
    const opp = byId.get(id)
    assert.ok(opp, `expected dense-paragraph for ${id}`)
    assert.equal(opp.reason, "dense-paragraph")
    assert.equal(opp.priority, 75)
    assert.equal(opp.label, "Split text")
    assert.equal(opp.ariaLabel, "Auto-format and split dense paragraph")
    assert.equal(opp.tooltip, "Break long paragraph at topic shift")
  }

  const headingOpp = byId.get("sec-h")
  assert.ok(headingOpp)
  assert.equal(headingOpp.reason, "section-heading")
  assert.equal(headingOpp.priority, 55)
  assert.equal(headingOpp.label, "Make heading")
  assert.equal(headingOpp.ariaLabel, "Auto-format as section heading")
  assert.equal(headingOpp.tooltip, "Promote short label into a section heading")
})

test("detectFormatOpportunities skips rich non-text blocks, already-formatted blocks, and clean short paragraphs", () => {
  const doc = makeDoc(
    textBlock("h1", "heading", "Already a heading", { level: 2 }),
    textBlock("p-clean", "paragraph", "Short clean prose stays untouched. Two concise sentences need no split."),
    richBlock("img1", "image", { url: "data:image/svg+xml,<svg/>", name: "diagram.svg" }),
    richBlock("vid1", "video", { url: "demo.mp4" }),
    richBlock("aud1", "audio", { url: "clip.mp3" }),
    richBlock("file1", "file", { url: "spec.pdf" }),
    richBlock("div1", "divider"),
    textBlock("code1", "codeBlock", "First, const a = 1; Second, const b = 2;"),
    textBlock("tbl1", "table", "Step 1: col A | Step 2: col B"),
    textBlock("b1", "bulletListItem", "First, keep existing bullets untouched. Second, never flag them."),
    textBlock("n1", "numberedListItem", "Step 1: already numbered. Step 2: still numbered."),
    textBlock("c1", "checkListItem", "First, check item. Second, verify item."),
    textBlock("q1", "quote", "First, a quoted passage. Second, stays quoted."),
    textBlock("toggle1", "paragraph", "Toggleable short label", { isToggleable: true }),
    textBlock("empty1", "paragraph", ""),
    textBlock("trailing-short", "paragraph", "Standalone trailing line"),
  )

  assert.deepEqual(detectFormatOpportunities(doc), [])
})

test("detectFormatOpportunities matches all 3 demo notes before format and returns [] after formatting", () => {
  const editorial = makeDoc(
    textBlock("ed-h1", "paragraph", "Typography and reading rhythm"),
    textBlock(
      "ed-p1",
      "paragraph",
      "“The eye tracks horizontal rhythm before it decodes a single syllable.” When a browser applies naive greedy justification across narrow editorial columns, long words like proportionality, micro-typography, and architecture push neighboring lines into glaring white rivers that break concentration mid-sentence. Dynamic line breaking evaluates every breakpoint in the paragraph simultaneously, trading tiny adjustments in inter-word stretch against gentle letter tracking so every line carries uniform typographic density. Optical punctuation hanging lets trailing periods, commas, and opening quotation marks rest fractionally beyond the text margin, keeping the vertical reading rail visually crisp without altering a single character in the underlying document.",
    ),
    richBlock("ed-img", "image", { url: "data:image/svg+xml,<svg/>", caption: "Knuth-Plass diagram" }),
    textBlock("ed-h2", "paragraph", "Implementation principles"),
    textBlock(
      "ed-steps",
      "paragraph",
      "First, measure each styled text run with ligatures disabled so sub-pixel spacing remains accurate across viewport resizes. Second, keep live editor decorations strictly inline so native caret navigation, text selection, links, and undo history never break. Third, pause re-solving while an input method editor composes bilingual characters and settle quietly once typing pauses.",
    ),
    textBlock("ed-h3", "paragraph", "Open questions"),
    textBlock(
      "ed-qs",
      "paragraph",
      "Compare ragged-left and balanced justification on compact mobile widths below 420 pixels. Verify optical margin alignment for quotation marks and periods in both light and dark appearances.",
    ),
  )

  const productReview = makeDoc(
    textBlock("pr-h1", "paragraph", "Checkout redesign observations"),
    textBlock(
      "pr-p1",
      "paragraph",
      "Sixteen returning customers completed the revised two-step checkout prototype across desktop Safari and mobile Chrome without facilitator prompts. “Seeing the delivery window beside the address input removed my hesitation immediately,” one participant noted during the debrief interview. Moving promotional code entry behind a quiet disclosure link reduced visual competition around the primary commitment button and stopped hesitant back-and-forth scrolling. Remaining friction clustered around international postal validation where strict formatting masks rejected valid Canadian and Japanese codes before submission.",
    ),
    richBlock("pr-img", "image", { url: "data:image/svg+xml,<svg/>", caption: "Two-step checkout prototype" }),
    textBlock("pr-h2", "paragraph", "Key findings"),
    textBlock(
      "pr-bullets",
      "paragraph",
      "Address autocomplete trimmed median mobile completion time by 28 seconds across all tested handsets. Inline field guidance beside card expiration prevented duplicate submit clicks on slower connections. Surfacing estimated shipping cost before payment lowered late-stage abandonment noticeably.",
    ),
    textBlock("pr-h3", "paragraph", "Rollout sequence"),
    textBlock(
      "pr-steps",
      "paragraph",
      "Step 1: Ship the single-column address layout behind an opt-in experiment flag on Tuesday morning. Step 2: Monitor keyboard focus recovery and validation error rates across seven full days of live traffic. Step 3: Broaden coverage to international postal formats once server verification stays under 120 milliseconds.",
    ),
    textBlock("pr-h4", "paragraph", "Follow-up items"),
    textBlock(
      "pr-follow",
      "paragraph",
      "Audit screen-reader announcements when shipping totals update asynchronously. Confirm contrast ratios for inline validation text in dark appearance.",
    ),
  )

  const bilingualSync = makeDoc(
    textBlock("bi-h1", "paragraph", "双语排版与同步纪要"),
    textBlock(
      "bi-p1",
      "paragraph",
      "本周我们在 Open Note Editor 中集成了基于 Knuth–Plass 算法的 fast-justify 引擎，用来改善长段落与中英文混排的视觉密度。面对 ProseMirror 里的混合文本时，传统浏览器的 justification 常常会把英文单词拉开极大缝隙，而我们的双语路由器会区分纯中文、纯英文与混合段落，在遵守中文避头尾规则（Kinsoku）的同时保持行末全角标点视觉悬挂。此外，自动格式化现在直接在画布上通过单步撤销事务提交，保留原文一字不差，让审阅和回退都只需要一次点击或快捷键。",
    ),
    textBlock(
      "bi-p2",
      "paragraph",
      "语音模式同样统一接入了四种过渡动效，确保从录音整理到正文落地的体验保持一致。在弱网或离线环境下，编辑器会自动回退到浏览器自带的语音识别能力，而本地推理服务启动后则继续以零云端成本运行。团队评审一致认为，任何自动整理都不应抹掉用户的原始记录，因此保留可随时对照的原文视图仍然是核心原则。",
    ),
    textBlock("bi-h2", "paragraph", "下一步计划"),
    textBlock(
      "bi-steps",
      "paragraph",
      "首先，完成四种格式化过渡动效在深浅双主题下的帧率与对比度检查。其次，验证中文输入法组合输入期间光标保持稳定且不触发额外重排。最后，整理设计评审反馈并在下周二之前开放内部试用。",
    ),
    textBlock("bi-h3", "paragraph", "待办事项"),
    textBlock(
      "bi-todo",
      "paragraph",
      "补充窄屏容器下的分段控件换行与触控热区测试。检查系统开启减弱动态效果时的淡入淡出时长是否严格受控。",
    ),
  )

  const edOpps = detectFormatOpportunities(editorial)
  assert.deepEqual(
    edOpps.map(o => [o.blockId, o.reason]),
    [
      ["ed-h1", "section-heading"],
      ["ed-p1", "dense-paragraph"],
      ["ed-h2", "section-heading"],
      ["ed-steps", "ordinal-steps"],
      ["ed-h3", "section-heading"],
      ["ed-qs", "parallel-list"],
    ],
  )

  const prOpps = detectFormatOpportunities(productReview)
  assert.deepEqual(
    prOpps.map(o => [o.blockId, o.reason]),
    [
      ["pr-h1", "section-heading"],
      ["pr-p1", "dense-paragraph"],
      ["pr-h2", "section-heading"],
      ["pr-bullets", "parallel-list"],
      ["pr-h3", "section-heading"],
      ["pr-steps", "ordinal-steps"],
      ["pr-h4", "section-heading"],
      ["pr-follow", "parallel-list"],
    ],
  )

  const biOpps = detectFormatOpportunities(bilingualSync)
  assert.deepEqual(
    biOpps.map(o => [o.blockId, o.reason]),
    [
      ["bi-h1", "section-heading"],
      ["bi-p1", "dense-paragraph"],
      ["bi-p2", "dense-paragraph"],
      ["bi-h2", "section-heading"],
      ["bi-steps", "ordinal-steps"],
      ["bi-h3", "section-heading"],
      ["bi-todo", "parallel-list"],
    ],
  )

  // Format every note and verify 0 opportunities remain + rich image blocks survive byte-for-byte.
  let seq = 0
  for (const rawDoc of [editorial, productReview, bilingualSync]) {
    const plan = draftStructure(noteFormatSources(rawDoc))
    const formatted = formatNoteDocument(rawDoc, plan, () => `fmt-${++seq}`)
    formatted.check()
    assert.deepEqual(detectFormatOpportunities(formatted), [])
  }
})

test("detectSelectionFormatOpportunity distinguishes partial, full, multi-block, empty, and rich image selections", () => {
  const doc = makeDoc(
    textBlock("p1", "paragraph", "Intro text. Step 1: Ship it. Step 2: Verify it. Outro text."),
    richBlock("img1", "image", { url: "data:image/svg+xml,<svg/>" }),
    textBlock("p2", "paragraph", "Second paragraph after image."),
  )

  const locateBlock = (id) => {
    let found = null
    doc.descendants((node, pos) => {
      if (node.type.name === "blockContainer" && node.attrs.id === id) {
        found = { pos, node, contentStart: pos + 2, contentEnd: pos + 2 + node.firstChild.content.size }
        return false
      }
    })
    return found
  }

  const b1 = locateBlock("p1")
  const bImg = locateBlock("img1")
  const b2 = locateBlock("p2")

  // 1. Collapsed cursor -> null
  const emptyState = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, b1.contentStart + 3),
  })
  assert.equal(detectSelectionFormatOpportunity(emptyState), null)

  // 2. Partial single-block selection ("Step 1: Ship it. Step 2: Verify it.")
  const sliceText = "Step 1: Ship it. Step 2: Verify it."
  const relStart = b1.node.firstChild.textContent.indexOf(sliceText)
  const partialFrom = b1.contentStart + relStart
  const partialTo = partialFrom + sliceText.length
  const partialState = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, partialFrom, partialTo),
  })
  assert.deepEqual(detectSelectionFormatOpportunity(partialState), {
    from: partialFrom,
    to: partialTo,
    blockIds: ["p1"],
    isPartialBlock: true,
    selectedLength: sliceText.length,
    label: "Auto-format",
  })

  // 3. Full single-block selection
  const fullState = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, b1.contentStart, b1.contentEnd),
  })
  assert.deepEqual(detectSelectionFormatOpportunity(fullState), {
    from: b1.contentStart,
    to: b1.contentEnd,
    blockIds: ["p1"],
    isPartialBlock: false,
    selectedLength: b1.node.firstChild.textContent.length,
    label: "Auto-format",
  })

  // 4. Multi-block selection spanning across the image skips the image cleanly
  const multiState = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, b1.contentStart + 5, b2.contentStart + 10),
  })
  const multiOpp = detectSelectionFormatOpportunity(multiState)
  assert.deepEqual(multiOpp, {
    from: b1.contentStart + 5,
    to: b2.contentStart + 10,
    blockIds: ["p1", "p2"],
    isPartialBlock: false,
    selectedLength: b1.node.firstChild.textContent.length - 5 + 10,
    label: "Auto-format",
  })

  // 5. Drag ending right at start of p2 (0 chars inside p2) does NOT include p2
  const boundaryState = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, b1.contentStart, b2.contentStart),
  })
  assert.deepEqual(detectSelectionFormatOpportunity(boundaryState)?.blockIds, ["p1"])

  // 6. NodeSelection directly on the image block -> null
  const imgState = EditorState.create({
    schema,
    doc,
    selection: NodeSelection.create(doc, bImg.pos + 1),
  })
  assert.equal(detectSelectionFormatOpportunity(imgState), null)

  // 7. Whitespace-only selection -> null
  const spacePos = b1.contentStart + "Intro".length
  const wsState = EditorState.create({
    schema,
    doc,
    selection: TextSelection.create(doc, spacePos, spacePos + 1),
  })
  assert.equal(detectSelectionFormatOpportunity(wsState), null)
})

test("format-detector source has zero React, DOM, or ODS imports", () => {
  const source = fs.readFileSync(path.resolve("src/format-detector.ts"), "utf8")
  assert.doesNotMatch(source, /from\s+["']react["']/u)
  assert.doesNotMatch(source, /@phil8-li\/open-design-system/u)
  assert.doesNotMatch(source, /@phil8-li\/open-icon-library/u)
  assert.doesNotMatch(source, /\bwindow\.|\bdocument\./u)
})

// A line that ends with a colon. Escapes keep the source in English: \uFF1A is the full-width colon.
const BODY = "The team reads each request on Monday, picks the three that help the most people, and answers all the others in writing."
const CJK_BODY = "\u6BCF\u5468\u4E00\u6211\u4EEC\u9605\u8BFB\u6240\u6709\u8BF7\u6C42\uFF0C\u9009\u51FA\u6700\u6709\u7528\u7684\u4E09\u4E2A\uFF0C\u5176\u4F59\u7684\u4E66\u9762\u56DE\u590D\u3002"
const colonReason = (line, next = BODY, kind = "paragraph") =>
  detectFormatOpportunities(makeDoc(textBlock("line", "paragraph", line), textBlock("next", kind, next))).find(entry => entry.blockId === "line")?.reason

test("a line that ends with a colon and is much shorter than the next paragraph is offered as a heading", () => {
  for (const line of [
    "How we choose:",
    "How we choose:  ",
    "Q:",
    "Version 2.0 goals:",
    "How the group chooses what it does next and why:", // 48 characters
    "How the group chooses what it does next, and why it says no:", // longer than other headings may be
  ]) assert.equal(colonReason(line), "section-heading", line)
  assert.equal(colonReason("\u9009\u62E9\u65B9\u6CD5\uFF1A", CJK_BODY), "section-heading")
  assert.equal(colonReason("\u6CE8\uFF1A", CJK_BODY), "section-heading")
  assert.equal(colonReason("How we choose\uFF1A", CJK_BODY), "section-heading")
  // A list after the line works as before.
  assert.equal(colonReason("Things to bring:", "Tent", "bulletListItem"), "section-heading")
})

test("a colon line before a short line, or a line that is not a label, is not offered as a heading", () => {
  for (const [line, next] of [
    ["Name:", "Robin"],
    ["Q:", "Yes"],
    ["\u6CE8\uFF1A", "\u65E0"],
    ["::", BODY],
    ["Date:", "The third of May"],
    ["Goals for this month:", "Finish the garden and paint the door."],
    ["The group met, talked for an hour, and in the end wrote down this:", "It is better to do one thing well than to begin three things at once and end none."],
    ["\u59D3\u540D\uFF1A", "\u5F20\u4E09\uFF0C\u5317\u4EAC\u3002"],
    ["We met on Monday. Here is the plan:", BODY],
    ["Really? Here is the plan:", BODY],
    ["- How we choose:", BODY],
    ["1. How we choose:", BODY],
    ["Step 2 of the plan:", BODY],
    ["\u9996\u5148\uFF1A", CJK_BODY],
    [":", BODY],
    [`${"A very long line that only ends like a label ".repeat(2)}:`, BODY.repeat(4)],
  ]) assert.equal(colonReason(line, next), undefined, line)
  const [hardBreak, mention] = [schema.nodes.hardBreak.create(), schema.nodes.personMention.create()]
  for (const inline of [hardBreak, mention]) {
    const line = schema.nodes.blockContainer.create({ id: "line" }, schema.nodes.paragraph.create(null, [schema.text("Notes for"), inline, schema.text("today:")]))
    assert.deepEqual(detectFormatOpportunities(makeDoc(line, textBlock("next", "paragraph", BODY))), [])
  }
  assert.deepEqual(detectFormatOpportunities(makeDoc(textBlock("line", "paragraph", "How we choose:"))), [], "nothing follows")
})

test("a colon line keeps every character as a heading, and the suggestion follows the length of the next paragraph", () => {
  const line = "How we choose:  "
  const doc = makeDoc(textBlock("line", "paragraph", line), textBlock("next", "paragraph", BODY))
  const formatted = formatNoteDocument(doc, { blocks: [
    { id: "line", segments: [{ text: line, kind: "heading", level: 2 }] },
    { id: "next", segments: [{ text: BODY, kind: "paragraph" }] },
  ] }, () => "new")
  assert.equal(formatted.firstChild.child(0).firstChild.type.name, "heading")
  assert.equal(formatted.textContent, line + BODY)

  let state = EditorState.create({ doc: makeDoc(textBlock("a", "paragraph", BODY), textBlock("line", "paragraph", "Reasons:"), textBlock("next", "paragraph", "Few.")) })
  let known = detectFormatOpportunities(state.doc)
  assert.deepEqual(known, [])
  const end = () => state.doc.content.size - 3
  for (const [change, offered] of [[tr => tr.insertText(` ${BODY}`, end()), true], [tr => tr.delete(end() - BODY.length, end()), false]]) {
    const tr = change(state.tr)
    known = updateFormatOpportunities(state.doc, known, tr)
    state = state.apply(tr)
    assert.deepEqual(known, detectFormatOpportunities(state.doc))
    assert.equal(known.length, offered ? 1 : 0)
  }
})
