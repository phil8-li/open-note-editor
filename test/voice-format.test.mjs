import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import VoiceRuntimeHost from "../dist/voice-runtime.js"
import { BlockNoteEditor, docToBlocks } from "@blocknote/core"
import { Schema } from "@tiptap/pm/model"
import { EditorState } from "@tiptap/pm/state"
import { history, undo, redo } from "@tiptap/pm/history"
import {
  VOICE_BLOCK_TYPES,
  DEFAULT_LOCAL_VOICE_SERVER_URL,
  LocalVoiceServerError,
  checkLocalVoiceServerHealth,
  createLocalVoiceFormatter,
  createLocalVoiceProvider,
  createNoteFormatTransaction,
  createNoteTranscriptTransaction,
  createStructuredVoiceBlocksTransaction,
  createVoiceBlocksTransaction,
  createVoiceReplaceBlocksTransaction,
  detectTranscriptLanguages,
  detectVoiceLanguages,
  formatVoiceTranscript,
  formatVoiceTranscriptDeterministic,
  formatVoiceTranscriptHeuristic,
  measureVoiceBands,
  measureVoiceLevel,
  readVoiceFormatResult,
  resolveVoiceRecordLiveState,
  summarizeVoiceCorrections,
  transcribeAudioBlob,
  validateVoiceFormatResult,
  voiceBlocksToPartialBlocks,
  voiceFormattedBlocksToMarkdown,
} from "../dist/core.js"

// The three realistic samples from the Voice Mode UX spec (raw ASR: no punctuation, fillers, slips).
const MIXED = "um 那个今天过一下 open note editor 的voice mode设计 主要是解决在BlockNote里边说边记的问题 首先是架构方面 我们默认跑本地的 mlx whisper 或者 onnx 模型零云端费用 然后如果浏览器没有本地服务就自动fallback到web speech 另外那个 design lead 昨天说的一句话我觉得很关键 原话是 people should never lose what they actually said even after formatting 所以下一步有三件事 第一 加上 formatted raw 和 split 三个视图切换 第二 把blueprint transition的grid和glyph trace做好 第三 todo 补齐light和dark双主题对比度测试 还有待办 验证keyboard和reduced motion"
const ENGLISH = "uh quick notes from the mobile editor walkthrough today people found the toolbar right away and like the draft stayed visible above the note one tester said i trust auto format way more when i can still see my exact words rollout plan step one verify 320 pixel reflow on safari step two confirm undo reverts the whole voice insert in one press action items todo fix iOS 16 pixel textarea zoom todo add copy raw shortcut to the collapsed drawer"
const CHINESE = "嗯 记录一下周四的产品评审纪要 语音转结构化笔记的核心体验有两点 第一个是中英文混说的时候自动修正标点和中英文空格 第二个是原始转录文本必须一直保留在笔记下面随时能切回去看 研发同学的原话是 一次插入必须对应一次撤回不能把编辑历史打碎 待办事项 确认本地语音模型首次加载的进度提示 待办 补充无障碍读屏和键盘焦点的回归测试"

const ids = (prefix = "b") => { let n = 0; return () => `${prefix}${++n}` }
const format = (rawTranscript, extra = {}) => formatVoiceTranscriptHeuristic({ rawTranscript, ...extra }, ids())

function assertSpans(raw, blocks) {
  let previousEnd = 0
  for (const block of blocks) {
    const span = block.sourceSpan
    assert.ok(span, `${block.type} "${block.text}" must point back to the raw transcript`)
    assert.ok(span.start >= previousEnd && span.end > span.start && span.end <= raw.length, `ordered, non-overlapping span for "${block.text}"`)
    assert.equal(raw.slice(span.start, span.end), span.rawText)
    previousEnd = span.end
  }
}

function assertHeadingHierarchy(blocks) {
  let seenH2 = false
  for (const block of blocks) {
    if (block.type !== "heading") {
      assert.equal(block.level, undefined, `${block.type} carries no level`)
      continue
    }
    assert.ok(block.level === 2 || block.level === 3)
    if (block.level === 3) assert.ok(seenH2, `H3 "${block.text}" must follow an H2`)
    else seenH2 = true
  }
  for (const block of blocks) if (block.type !== "checkListItem") assert.equal(block.checked, undefined)
}

// --- Language detection ------------------------------------------------------------

test("language detection separates English, Chinese and EN + ZH code-switching", () => {
  assert.deepEqual(detectVoiceLanguages("We shipped the voice editor today."), { detectedLanguages: ["en"], isMixedLanguage: false, language: "en" })
  assert.deepEqual(detectVoiceLanguages("语音转结构化笔记的核心体验有两点"), { detectedLanguages: ["zh"], isMixedLanguage: false, language: "zh" })
  assert.deepEqual(detectVoiceLanguages(MIXED), { detectedLanguages: ["en", "zh"], isMixedLanguage: true, language: "mixed" })
  assert.deepEqual(detectVoiceLanguages(""), { detectedLanguages: [], isMixedLanguage: false, language: "en" })
  // One acronym inside a long Chinese sentence is not code-switching.
  assert.deepEqual(detectVoiceLanguages("我们今天主要讨论一下第三季度的产品路线图和发布节奏 API").detectedLanguages, ["zh"])
  const report = detectTranscriptLanguages("先做调研 then ship it 再发布")
  assert.equal(report.isMixedLanguage, true)
  assert.deepEqual(report.spans.map(span => span.language), ["zh", "en", "zh"])
  assert.equal("先做调研 then ship it 再发布".slice(report.spans[1].start, report.spans[1].end), "then ship it")
  assert.ok(report.zhShare > 0 && report.enShare > 0 && Math.abs(report.zhShare + report.enShare - 1) < 1e-9)
})

// --- Heuristic formatter -------------------------------------------------------------

test("EN + 中文 sample: title, H3 sections, quote, numbered steps and tasks with CJK spacing and term casing", () => {
  const result = format(MIXED)
  assert.equal(result.mode, "heuristic")
  assert.equal(result.model, "bilingual-heuristic-v1")
  assert.deepEqual(result.detectedLanguages, ["en", "zh"])
  assert.equal(voiceFormattedBlocksToMarkdown(result.formattedBlocks), [
    "## Open note editor 的 voice mode 设计",
    "主要是解决在 BlockNote 里边说边记的问题。",
    "### 架构方面",
    "我们默认跑本地的 MLX Whisper 或者 ONNX 模型零云端费用，然后如果浏览器没有本地服务就自动 fallback 到 Web Speech。另外那个 design lead 昨天说的一句话我觉得很关键，原话是：",
    "> People should never lose what they actually said even after formatting.",
    "### 下一步有三件事",
    "1. 加上 formatted raw 和 split 三个视图切换\n2. 把 blueprint transition 的 grid 和 glyph trace 做好",
    "- [ ] 补齐 light 和 dark 双主题对比度测试\n- [ ] 验证 keyboard 和 reduced motion",
  ].join("\n\n"))
  assert.equal(result.summaryTitle, "Open note editor 的 voice mode 设计")
  assertSpans(MIXED, result.formattedBlocks)
  assertHeadingHierarchy(result.formattedBlocks)
  const breakdown = summarizeVoiceCorrections(result.corrections)
  for (const kind of ["filler", "punctuation", "spelling", "spacing", "structure"]) assert.ok(breakdown[kind] > 0, kind)
  assert.equal(breakdown.total, result.corrections.length)
  assert.ok(result.corrections.some(item => item.kind === "filler" && item.from === "um"))
  assert.ok(result.corrections.some(item => item.kind === "filler" && item.from === "那个"))
  assert.ok(result.corrections.some(item => item.kind === "spelling" && item.from === "mlx" && item.to === "MLX"))
  assert.ok(result.corrections.some(item => item.kind === "spacing" && item.from === "在BlockNote" && item.to === "在 BlockNote"))
  // The quote span is exactly the English sentence the design lead said.
  const quote = result.formattedBlocks.find(block => block.type === "quote")
  assert.equal(quote.sourceSpan.rawText, "people should never lose what they actually said even after formatting")
})

test("English sample: run-on speech becomes title, paragraph, quote, numbered rollout and checklist", () => {
  const result = format(ENGLISH)
  assert.deepEqual(result.detectedLanguages, ["en"])
  assert.equal(voiceFormattedBlocksToMarkdown(result.formattedBlocks), [
    "## Mobile editor walkthrough",
    "People found the toolbar right away and the draft stayed visible above the note. One tester said:",
    "> I trust auto format way more when I can still see my exact words.",
    "### Rollout plan",
    "1. Verify 320 pixel reflow on Safari\n2. Confirm undo reverts the whole voice insert in one press",
    "### Action items",
    "- [ ] Fix iOS 16 pixel textarea zoom\n- [ ] Add copy raw shortcut to the collapsed drawer",
  ].join("\n\n"))
  assertSpans(ENGLISH, result.formattedBlocks)
  assertHeadingHierarchy(result.formattedBlocks)
  assert.ok(result.corrections.some(item => item.kind === "filler" && item.from === "uh"))
  assert.ok(result.corrections.some(item => item.kind === "filler" && item.from === "like"))
  assert.ok(result.corrections.some(item => item.kind === "spelling" && item.from === "i" && item.to === "I"))
})

test("中文纪要 sample: Chinese fillers, enumerated bullets, quote and 待办 tasks", () => {
  const result = format(CHINESE)
  assert.deepEqual(result.detectedLanguages, ["zh"])
  assert.equal(voiceFormattedBlocksToMarkdown(result.formattedBlocks), [
    "## 周四的产品评审纪要",
    "语音转结构化笔记的核心体验有两点：",
    "- 中英文混说的时候自动修正标点和中英文空格\n- 原始转录文本必须一直保留在笔记下面随时能切回去看",
    "研发同学的原话是：",
    "> 一次插入必须对应一次撤回不能把编辑历史打碎。",
    "### 待办事项",
    "- [ ] 确认本地语音模型首次加载的进度提示\n- [ ] 补充无障碍读屏和键盘焦点的回归测试",
  ].join("\n\n"))
  assertSpans(CHINESE, result.formattedBlocks)
  assert.ok(result.corrections.some(item => item.kind === "filler" && item.from === "嗯"))
})

test("continuous Chinese without pauses (browser speech) keeps the same structure", () => {
  const continuous = MIXED.replace(/^um /u, "").replace(/\s+/gu, (space, offset, all) => (/[A-Za-z]/.test(all[offset - 1]) && /[A-Za-z]/.test(all[offset + space.length]) ? " " : ""))
  const result = format(continuous)
  assert.deepEqual(result.formattedBlocks.map(block => block.type), ["heading", "paragraph", "heading", "paragraph", "quote", "heading", "numberedListItem", "numberedListItem", "checkListItem", "checkListItem"])
  assert.equal(result.formattedBlocks[0].text, "Open note editor 的 voice mode 设计")
  assertSpans(continuous, result.formattedBlocks)
})

test("punctuated English yields all six block types and every H3 follows an H2", () => {
  const raw = "Summary. We shipped the the voice editor this week, and um the feedback was great. Note that the export must stay local. Regarding the export flow. First, update the docs. Then email the team. Second, record a demo. Action items. Todo: fix the Safari zoom bug. Key takeaways. Users trust raw transcripts. Local models are fast enough."
  const result = format(raw)
  assert.deepEqual(new Set(result.formattedBlocks.map(block => block.type)), new Set(VOICE_BLOCK_TYPES))
  assert.equal(voiceFormattedBlocksToMarkdown(result.formattedBlocks), [
    "## Summary",
    "We shipped the voice editor this week, and the feedback was great.",
    "> Note that the export must stay local.",
    "### Export flow",
    "1. Update the docs. Then email the team.\n2. Record a demo",
    "## Action items",
    "- [ ] Fix the Safari zoom bug",
    "## Key takeaways",
    "- Users trust raw transcripts\n- Local models are fast enough",
  ].join("\n\n"))
  assertSpans(raw, result.formattedBlocks)
  assertHeadingHierarchy(result.formattedBlocks)
  assert.ok(result.corrections.some(item => item.kind === "filler" && item.from === "the the" && item.to === "the"))
  // A sub-topic spoken before any section is a level 2 heading, never an orphan H3.
  const topicFirst = format("Regarding the export flow. We keep every file local.")
  assert.equal(topicFirst.formattedBlocks[0].level, 2)
})

test("punctuated Chinese: full-width punctuation, CJK-Latin spacing, callout, ordinal steps and 待办", () => {
  const raw = "嗯，我们用MLX跑模型,然后用BlockNote存储。注意：数据必须留在本地。下一步：首先，补测试；其次，更新文档。待办：确认首次加载的进度提示。"
  const result = format(raw)
  assert.equal(voiceFormattedBlocksToMarkdown(result.formattedBlocks), [
    "我们用 MLX 跑模型，然后用 BlockNote 存储。",
    "> 注意：数据必须留在本地。",
    "## 下一步",
    "1. 补测试\n2. 更新文档",
    "- [ ] 确认首次加载的进度提示",
  ].join("\n\n"))
  assertSpans(raw, result.formattedBlocks)
})

test("structure cues need real intent: lone ordinals, opinions and questions stay prose", () => {
  const cases = new Map([
    ["first time users loved the toolbar and the second half of the demo went well", "First time users loved the toolbar and the second half of the demo went well."],
    ["I think we need to rethink the approach because the latency is too high and users notice it", "I think we need to rethink the approach because the latency is too high and users notice it."],
    ["the first step is the hardest one", "The first step is the hardest one."],
    ["我觉得这个方案可以吗", "我觉得这个方案可以吗？"],
    ["这是第一次我们用这个流程 第一季度的目标是增长", "这是第一次我们用这个流程，第一季度的目标是增长。"],
    ["hello", "Hello."],
  ])
  for (const [raw, expected] of cases) {
    const result = format(raw)
    assert.deepEqual(result.formattedBlocks.map(block => block.type), ["paragraph"], raw)
    assert.equal(result.formattedBlocks[0].text, expected)
  }
  assert.equal(format("Remember to email Dana about the contract. Done: shipped the docs.").formattedBlocks.map(block => `${block.type}:${block.checked}:${block.text}`).join("|"),
    "checkListItem:false:Email Dana about the contract|checkListItem:true:Shipped the docs")
  assert.equal(format("Important the export must stay local").formattedBlocks[0].text, "Important: the export must stay local.")
})

test("edited raw text with Markdown markers and newline lists maps to native block types", () => {
  const result = format("## Plan\n- ship the beta\n- [x] write docs\n1. record demo\n2. publish\n> keep raw text")
  assert.deepEqual(result.formattedBlocks.map(block => [block.type, block.text, block.level ?? block.checked ?? null]), [
    ["heading", "Plan", 2], ["bulletListItem", "Ship the beta", null], ["checkListItem", "Write docs", true],
    ["numberedListItem", "Record demo", null], ["numberedListItem", "Publish", null], ["quote", "Keep raw text.", null],
  ])
  assert.equal(voiceFormattedBlocksToMarkdown(format("Groceries:\nmilk\neggs\nbread").formattedBlocks), "Groceries:\n\n- Milk\n- Eggs\n- Bread")
  assert.equal(voiceFormattedBlocksToMarkdown(format("Design review\nWe looked at the new toolbar and the layout felt calm.").formattedBlocks),
    "## Design review\n\nWe looked at the new toolbar and the layout felt calm.")
})

test("empty input, allowed block types and a custom vocabulary", () => {
  assert.deepEqual(format("   ").formattedBlocks, [])
  assert.deepEqual(format("").corrections, [])
  const limited = format(ENGLISH, { availableBlockTypes: ["paragraph", "bulletListItem"] })
  assert.ok(limited.formattedBlocks.every(block => block.type === "paragraph" || block.type === "bulletListItem"))
  assert.ok(limited.formattedBlocks.every(block => block.level === undefined && block.checked === undefined))
  assert.ok(limited.formattedBlocks.some(block => block.type === "bulletListItem" && block.text === "Fix iOS 16 pixel textarea zoom"))
  const custom = formatVoiceTranscriptDeterministic("we tested qwen three asr with block note", { vocabulary: ["Qwen3-ASR"], newId: ids() })
  assert.equal(custom.formattedBlocks[0].text, "We tested Qwen three ASR with BlockNote.")
  assert.equal(formatVoiceTranscriptDeterministic("we tested qwen3-asr today", { vocabulary: ["Qwen3-ASR"] }).formattedBlocks[0].text, "We tested Qwen3-ASR today.")
})

test("repeated clauses retain dictionary-priority corrections and source spans", () => {
  const clause = "we test api node js APIs and web speech with block note and open ai"
  const raw = `${clause}, ${clause}`
  const { formattedBlocks, corrections } = format(raw)
  assertSpans(raw, formattedBlocks)
  assert.equal(formattedBlocks[0].text,
    "We test API Node.js APIs and Web Speech with BlockNote and OpenAI, we test API Node.js APIs and Web Speech with BlockNote and OpenAI.")
  const order = ["Node.js", "Web Speech", "BlockNote", "OpenAI", "API"]
  assert.deepEqual(corrections.filter(c => c.kind === "spelling").map(c => c.to), [...order, ...order])
})

test("mixed pauses count adjacent Latin runs before choosing a separator", () => {
  assert.equal(format("one 中, two, three, 你好, hello").formattedBlocks[0].text, "One 中, two, three，你好, hello.")
  assert.equal(format("we 中 go, two 中").formattedBlocks[0].text, "We 中 go，two 中.")
})

test("indented list numbers and abbreviations survive long preceding text", () => {
  const raw = `the api works. dr. hu speaks.\n${" ".repeat(100)}1. open app\n\t2. select api`
  const { formattedBlocks } = format(raw)
  assertSpans(raw, formattedBlocks)
  assert.deepEqual(formattedBlocks.map(b => [b.type, b.text]), [
    ["paragraph", "The API works. Dr. hu speaks."],
    ["numberedListItem", "Open app"],
    ["numberedListItem", "Select API"],
  ])
})

test("the lazy runtime accepts null voice options from JavaScript hosts", () => {
  const host = createElement(VoiceRuntimeHost, { voice: null, options: { noteId: "test" }, publish() {} })
  assert.equal(renderToStaticMarkup(host), "")
})

// --- Validation of model output ------------------------------------------------------

test("readVoiceFormatResult normalizes valid replies and recomputes spans from the raw transcript", () => {
  const raw = "next steps ship it"
  const result = readVoiceFormatResult({
    formattedBlocks: [
      { id: "h", type: "heading", level: 3, text: " Next steps ", sourceSpan: { start: 0, end: 10, rawText: "tampered!!" } },
      { id: "h", type: "paragraph", level: 2, checked: true, text: "Ship it." },
      { id: "c", type: "checkListItem", text: "Ship", checked: "yes" },
      { id: "x", type: "heading", level: 1, text: "Later" },
      { id: "y", type: "heading", level: 6, text: "Detail", sourceSpan: { start: 5, end: 999 } },
      { id: "z", type: "quote", text: "   " },
    ],
    corrections: [{ from: "um", to: "", kind: "filler" }, { from: 1, to: "", kind: "filler" }, { from: "a", to: "b", kind: "style" }],
    summaryTitle: "  Next steps ",
    detectedLanguages: ["zh", "en", "fr"],
    mode: "local-llm",
    inferenceMs: 412.6,
    model: "mlx-community/Qwen3-4B-Instruct-2507-4bit",
    extra: "ignored",
  }, raw, ids("n"))
  assert.deepEqual(result.formattedBlocks, [
    { id: "h", type: "heading", level: 2, text: "Next steps", sourceSpan: { start: 0, end: 10, rawText: "next steps" } },
    { id: "n1", type: "paragraph", text: "Ship it." },
    { id: "c", type: "checkListItem", text: "Ship", checked: false },
    { id: "x", type: "heading", level: 2, text: "Later" },
    { id: "y", type: "heading", level: 3, text: "Detail" },
  ])
  assert.deepEqual(result.corrections, [{ from: "um", to: "", kind: "filler" }])
  assert.deepEqual(result.detectedLanguages, ["en", "zh"])
  assert.equal(result.summaryTitle, "Next steps")
  assert.equal(result.inferenceMs, 413)
  assert.equal(result.mode, "local-llm")
  // Model text wrapped in a JSON code fence is accepted.
  const fenced = readVoiceFormatResult("```json\n" + JSON.stringify({ formattedBlocks: [{ id: "a", type: "paragraph", text: "Hi." }], mode: "heuristic" }) + "\n```")
  assert.equal(fenced.formattedBlocks[0].text, "Hi.")
  assert.equal(fenced.mode, "heuristic")
  assert.equal(fenced.model, "unknown")
})

test("malformed model output throws without a fallback and falls back to the heuristic with one", () => {
  const bad = [
    null, "not json", [], { formattedBlocks: "x" }, { formattedBlocks: [{ type: "table", text: "x" }] },
    { formattedBlocks: [{ type: "paragraph", text: 4 }] }, { formattedBlocks: [] }, { formattedBlocks: [{ type: "paragraph", text: "x".repeat(600) }] },
  ]
  for (const input of bad.slice(0, 6)) assert.throws(() => readVoiceFormatResult(input), /could not be checked/, JSON.stringify(input)?.slice(0, 60))
  // An empty or runaway reply is only invalid against a transcript; with one it never reaches the editor.
  for (const input of bad) {
    const safe = readVoiceFormatResult(input, "um next steps ship the beta", ids())
    assert.equal(safe.mode, "heuristic")
    assert.deepEqual(safe.formattedBlocks.map(block => [block.type, block.text]), [["heading", "Next steps"], ["checkListItem", "Ship the beta"]])
  }
  assert.throws(() => readVoiceFormatResult({ formattedBlocks: [{ type: "quote", text: "x" }, "x"] }), /could not be checked/)
  assert.equal(validateVoiceFormatResult("{oops", "hello there").formattedBlocks[0].text, "Hello there.")
})

// --- Server formatting with fallback ----------------------------------------------------

test("formatVoiceTranscript posts to the local server and falls back to the heuristic on any failure", async () => {
  const reply = { formattedBlocks: [{ id: "s1", type: "heading", level: 2, text: "Launch" }, { id: "s2", type: "checkListItem", text: "Ship it" }],
    corrections: [{ from: "um", to: "", kind: "filler" }], detectedLanguages: ["en"], mode: "local-llm", inferenceMs: 480, model: "qwen3-4b" }
  const calls = []
  const ok = await formatVoiceTranscript({ rawTranscript: "um launch ship it", language: "en", existingNoteContext: "Earlier note", availableBlockTypes: VOICE_BLOCK_TYPES }, {
    serverUrl: "http://127.0.0.1:9999/",
    fetcher: async (url, init) => {
      calls.push(url)
      assert.equal(init.method, "POST")
      assert.deepEqual(JSON.parse(init.body), { rawTranscript: "um launch ship it", language: "en", existingNoteContext: "Earlier note", availableBlockTypes: [...VOICE_BLOCK_TYPES] })
      return Response.json(reply)
    },
  })
  assert.deepEqual(calls, ["http://127.0.0.1:9999/format-voice"])
  assert.equal(ok.mode, "local-llm")
  assert.deepEqual(ok.formattedBlocks.map(block => block.type), ["heading", "checkListItem"])
  assert.equal(ok.formattedBlocks[1].checked, false)

  const raw = "um next steps ship the beta"
  const failures = [
    async () => new Response("boom", { status: 500 }),
    async () => { throw new TypeError("fetch failed") },
    async () => new Response("<html>", { status: 200, headers: { "content-type": "application/json" } }),
    async () => Response.json({ formattedBlocks: [{ type: "video", text: "x" }] }),
  ]
  for (const fetcher of failures) {
    const result = await formatVoiceTranscript({ rawTranscript: raw }, { fetcher, newId: ids() })
    assert.equal(result.mode, "heuristic")
    assert.deepEqual(result.formattedBlocks.map(block => block.text), ["Next steps", "Ship the beta"])
  }
  const slow = await formatVoiceTranscript({ rawTranscript: raw }, { timeoutMs: 20, fetcher: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))) })
  assert.equal(slow.mode, "heuristic")
  let called = false
  const local = await formatVoiceTranscript({ rawTranscript: raw }, { preferHeuristic: true, fetcher: async () => { called = true } })
  assert.equal(called, false)
  assert.equal(local.mode, "heuristic")
  assert.deepEqual((await formatVoiceTranscript({ rawTranscript: "  " }, { fetcher: async () => { called = true } })).formattedBlocks, [])
  assert.equal(called, false)
  const limited = await formatVoiceTranscript({ rawTranscript: raw, availableBlockTypes: ["paragraph"] }, { fetcher: async () => Response.json(reply) })
  assert.ok(limited.formattedBlocks.every(block => block.type === "paragraph"))

  const controller = new AbortController()
  const pending = formatVoiceTranscript({ rawTranscript: raw }, { signal: controller.signal, fetcher: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))) })
  controller.abort()
  await assert.rejects(pending)
  await assert.rejects(formatVoiceTranscript({ rawTranscript: raw }, { signal: AbortSignal.abort() }))
  const bound = createLocalVoiceFormatter({ serverUrl: "http://127.0.0.1:9999", fetcher: async url => { assert.equal(url, "http://127.0.0.1:9999/format-voice"); return Response.json(reply) } })
  assert.equal((await bound({ rawTranscript: "launch" })).mode, "local-llm")
})

test("Markdown and BlockNote partial blocks round-trip the six block types", () => {
  const blocks = [
    { id: "1", type: "heading", level: 2, text: "Plan" }, { id: "2", type: "paragraph", text: "# not a heading" },
    { id: "3", type: "numberedListItem", text: "One" }, { id: "4", type: "numberedListItem", text: "Two" },
    { id: "5", type: "checkListItem", checked: true, text: "Done" }, { id: "6", type: "checkListItem", text: "Open" },
    { id: "7", type: "bulletListItem", text: "Point" }, { id: "8", type: "quote", text: "Line one\nLine two" }, { id: "9", type: "heading", level: 3, text: "Sub" },
  ]
  assert.equal(voiceFormattedBlocksToMarkdown(blocks), "## Plan\n\n\\# not a heading\n\n1. One\n2. Two\n\n- [x] Done\n- [ ] Open\n\n- Point\n\n> Line one\n> Line two\n\n### Sub")
  assert.deepEqual(voiceBlocksToPartialBlocks(blocks.slice(0, 1)), [{ type: "heading", props: { level: 2 }, content: "Plan" }])
  assert.deepEqual(voiceBlocksToPartialBlocks([blocks[4]], { keepIds: true }), [{ id: "5", type: "checkListItem", props: { checked: true }, content: "Done" }])
  const editor = BlockNoteEditor.create({ initialContent: voiceBlocksToPartialBlocks(format(ENGLISH).formattedBlocks) })
  assert.deepEqual(editor.document.map(block => [block.type, block.props.level ?? block.props.checked ?? null]),
    [["heading", 2], ["paragraph", null], ["quote", null], ["heading", 3], ["numberedListItem", null], ["numberedListItem", null], ["heading", 3], ["checkListItem", false], ["checkListItem", false]])
})

// --- Note transactions ------------------------------------------------------------------

const ALL_BLOCKS = [
  { id: "a", type: "heading", level: 2, text: "Sync" }, { id: "b", type: "paragraph", text: "Line one\nline two" },
  { id: "c", type: "bulletListItem", text: "Bullet" }, { id: "d", type: "numberedListItem", text: "Step" },
  { id: "e", type: "checkListItem", checked: true, text: "Task" }, { id: "f", type: "quote", text: "Quote" },
  { id: "g", type: "heading", level: 3, text: "Sub" }, { id: "h", type: "paragraph", text: "   " },
]

function blockNoteState(...lines) {
  const editor = BlockNoteEditor.create(lines.length ? { initialContent: lines.map(content => ({ type: "paragraph", content })) } : undefined)
  return EditorState.create({ schema: editor.pmSchema, doc: editor.prosemirrorState.doc, plugins: [history()] })
}
const summary = (doc) => docToBlocks(doc).map(block => [block.type, block.props.level ?? block.props.checked ?? null,
  (block.content ?? []).map(item => item.text ?? "").join("")])

test("createVoiceBlocksTransaction inserts native BlockNote 0.54 blocks as one undoable step", () => {
  let state = blockNoteState()
  const dispatch = tr => { state = state.apply(tr) }
  const empty = state.doc
  const inserted = createVoiceBlocksTransaction(state, ALL_BLOCKS, ids("n"))
  assert.deepEqual(inserted.insertedBlockIds, ["n1", "n2", "n3", "n4", "n5", "n6", "n7"])
  dispatch(inserted.transaction)
  state.doc.check()
  // The empty note's placeholder paragraph is replaced, not left above the voice note.
  assert.deepEqual(summary(state.doc), [["heading", 2, "Sync"], ["paragraph", null, "Line one\nline two"], ["bulletListItem", null, "Bullet"],
    ["numberedListItem", null, "Step"], ["checkListItem", true, "Task"], ["quote", null, "Quote"], ["heading", 3, "Sub"]])
  assert.deepEqual(docToBlocks(state.doc).map(block => block.id), inserted.insertedBlockIds)
  assert.equal(state.selection.empty, true)
  assert.equal(state.doc.resolve(state.selection.from).parent.textContent, "Sub")
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(empty))
  assert.equal(redo(state, dispatch), true)
  assert.equal(docToBlocks(state.doc).length, 7)
  assert.equal(createVoiceBlocksTransaction(state, [{ id: "x", type: "paragraph", text: " " }]), null)
  assert.equal(createStructuredVoiceBlocksTransaction, createVoiceBlocksTransaction)
})

test("voice blocks append after existing content and Undo keeps the earlier edit", () => {
  let state = blockNoteState("Existing line", "Second line")
  const dispatch = tr => { state = state.apply(tr) }
  dispatch(state.tr.insertText("!", 3))
  const prior = state.doc
  const result = createVoiceBlocksTransaction(state, format(MIXED).formattedBlocks, ids("v"))
  dispatch(result.transaction)
  state.doc.check()
  const blocks = docToBlocks(state.doc)
  assert.equal(blocks.length, docToBlocks(prior).length + result.insertedBlockIds.length)
  assert.deepEqual(blocks.slice(-result.insertedBlockIds.length).map(block => block.id), result.insertedBlockIds)
  assert.deepEqual(blocks.slice(-result.insertedBlockIds.length).map(block => block.type), format(MIXED).formattedBlocks.map(block => block.type))
  undo(state, dispatch)
  assert.ok(state.doc.eq(prior))
})

test("a host schema without checkListItem or quote still receives every word", () => {
  const schema = new Schema({ nodes: {
    doc: { content: "blockGroup" }, blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
    paragraph: { group: "body", content: "inline*" }, heading: { group: "body", content: "inline*", attrs: { level: { default: 1 } } },
    bulletListItem: { group: "body", content: "inline*" },
    text: { group: "inline" },
  } })
  const doc = schema.node("doc", null, schema.node("blockGroup", null, schema.node("blockContainer", { id: "first" }, schema.node("paragraph", null, schema.text("Keep")))))
  const state = EditorState.create({ doc })
  const { transaction } = createVoiceBlocksTransaction(state, ALL_BLOCKS, ids())
  transaction.doc.check()
  const types = []
  transaction.doc.firstChild.forEach(container => types.push([container.firstChild.type.name, container.firstChild.textContent]))
  assert.deepEqual(types, [["paragraph", "Keep"], ["heading", "Sync"], ["paragraph", "Line one line two"], ["bulletListItem", "Bullet"],
    ["paragraph", "Step"], ["bulletListItem", "Task"], ["paragraph", "Quote"], ["heading", "Sub"]])
})

test("createVoiceReplaceBlocksTransaction reverts to raw and restores formatted in single undoable steps", () => {
  let state = blockNoteState("Before the voice note")
  const dispatch = tr => { state = state.apply(tr) }
  const formatted = format(ENGLISH).formattedBlocks
  const inserted = createVoiceBlocksTransaction(state, formatted, ids("f"))
  dispatch(inserted.transaction)
  const afterInsert = state.doc
  const toRaw = createVoiceReplaceBlocksTransaction(state, inserted.insertedBlockIds, ENGLISH, ids("r"))
  dispatch(toRaw.transaction)
  state.doc.check()
  assert.deepEqual(summary(state.doc), [["paragraph", null, "Before the voice note"], ["paragraph", null, ENGLISH]])
  assert.deepEqual(toRaw.insertedBlockIds, ["r1"])
  const back = createVoiceReplaceBlocksTransaction(state, toRaw.insertedBlockIds, formatted, ids("g"))
  dispatch(back.transaction)
  assert.deepEqual(docToBlocks(state.doc).slice(1).map(block => block.type), formatted.map(block => block.type))
  undo(state, dispatch)
  assert.deepEqual(summary(state.doc).at(-1), ["paragraph", null, ENGLISH])
  undo(state, dispatch)
  assert.ok(state.doc.eq(afterInsert))
  redo(state, dispatch)
  assert.equal(docToBlocks(state.doc).length, 2)
  assert.equal(createVoiceReplaceBlocksTransaction(state, ["gone"], "raw"), null)
  assert.equal(createVoiceReplaceBlocksTransaction(state, [], "raw"), null)
  assert.equal(createVoiceReplaceBlocksTransaction(state, toRaw.insertedBlockIds, "   "), null)
})

test("replacing voice blocks keeps blocks the user nested under them and survives partial deletion", () => {
  const editor = BlockNoteEditor.create({ initialContent: [
    { id: "keep", type: "paragraph", content: "Mine" },
    { id: "v1", type: "heading", props: { level: 2 }, content: "Voice", children: [{ id: "child", type: "paragraph", content: "My nested note" }] },
    { id: "v2", type: "bulletListItem", content: "Point", children: [{ id: "v3", type: "paragraph", content: "Nested voice" }] },
  ] })
  let state = EditorState.create({ schema: editor.pmSchema, doc: editor.prosemirrorState.doc, plugins: [history()] })
  const result = createVoiceReplaceBlocksTransaction(state, ["v1", "v2", "v3", "deleted-earlier"], "raw words", ids("r"))
  state = state.apply(result.transaction)
  state.doc.check()
  assert.deepEqual(docToBlocks(state.doc).map(block => [block.id, block.children.length]), [["keep", 0], ["r1", 0], ["child", 0]])
})

test("existing note transactions keep their behavior", () => {
  let state = blockNoteState()
  const transcript = createNoteTranscriptTransaction(state, "line one\nline two", ids("t"))
  state = state.apply(transcript)
  assert.deepEqual(summary(state.doc).map(([type, , text]) => [type, text]), [["paragraph", ""], ["paragraph", "line one"], ["paragraph", "line two"]])
  assert.equal(typeof createNoteFormatTransaction, "function")
})

// --- Local voice server adapter ----------------------------------------------------------

const HEALTH = { ok: true, asr: { ready: true, model: "mlx-community/Qwen3-ASR-1.7B-8bit", engine: "mlx-audio", loading: false, error: null },
  formatter: { ready: true, model: "mlx-community/Qwen3-4B-Instruct-2507-4bit", engine: "mlx-lm", mode: "local-llm" }, languages: ["auto", "en", "zh", "zh-en"] }

test("checkLocalVoiceServerHealth reads /health and resolves null when the server is down or slow", async () => {
  assert.equal(DEFAULT_LOCAL_VOICE_SERVER_URL, "http://127.0.0.1:8765")
  let url
  assert.deepEqual(await checkLocalVoiceServerHealth(undefined, { fetcher: async target => { url = target; return Response.json(HEALTH) } }), HEALTH)
  assert.equal(url, "http://127.0.0.1:8765/health")
  assert.equal(await checkLocalVoiceServerHealth("http://x", { fetcher: async () => new Response("", { status: 500 }) }), null)
  assert.equal(await checkLocalVoiceServerHealth("http://x", { fetcher: async () => { throw new TypeError("refused") } }), null)
  assert.equal(await checkLocalVoiceServerHealth("http://x", { fetcher: async () => Response.json({ ok: true }) }), null)
  const started = Date.now()
  assert.equal(await checkLocalVoiceServerHealth("http://x", { timeoutMs: 30, fetcher: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))) }), null)
  assert.ok(Date.now() - started < 1000)
})

test("transcribeAudioBlob uploads multipart audio and reads the EN + ZH transcript", async () => {
  let seen
  const result = await transcribeAudioBlob(new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm;codecs=opus" }), {
    serverUrl: "http://127.0.0.1:8765/", language: "zh", interim: true, hotwords: ["BlockNote", " "],
    fetcher: async (target, init) => {
      seen = { target, language: init.body.get("language"), interim: init.body.get("interim"), hotwords: init.body.get("hotwords"), file: init.body.get("audio") }
      return Response.json({ text: "我们用 MLX", rawText: "我们用MLX", segments: [{ start: 0, end: 1.2, text: "我们用MLX", language: "mixed" }, { bad: true }],
        language: "mixed", detectedLanguages: ["zh", "en"], durationMs: 1200, inferenceMs: 40, rtf: 0.033, model: "mlx-community/Qwen3-ASR-1.7B-8bit" })
    },
  })
  assert.equal(seen.target, "http://127.0.0.1:8765/transcribe")
  assert.deepEqual([seen.language, seen.interim, seen.hotwords, seen.file.name, seen.file.size], ["zh", "true", JSON.stringify(["BlockNote"]), "audio.webm", 3])
  assert.deepEqual(result, { text: "我们用 MLX", rawText: "我们用MLX", segments: [{ start: 0, end: 1.2, text: "我们用MLX", language: "mixed" }],
    language: "mixed", detectedLanguages: ["en", "zh"], durationMs: 1200, inferenceMs: 40, rtf: 0.033, model: "mlx-community/Qwen3-ASR-1.7B-8bit" })
  await assert.rejects(transcribeAudioBlob(new Blob(["x"]), { fetcher: async () => new Response("", { status: 503 }) }),
    error => error instanceof LocalVoiceServerError && error.loading && error.status === 503)
  await assert.rejects(transcribeAudioBlob(new Blob(["x"]), { fetcher: async () => { throw new TypeError("refused") } }),
    error => error instanceof LocalVoiceServerError && error.code === "server-unreachable")
  await assert.rejects(transcribeAudioBlob(new Blob(["x"]), { fetcher: async () => new Response("", { status: 422 }) }), /HTTP 422/)
})

test("the local provider reports engine status, falls back to browser speech and fails clearly offline", async () => {
  const online = createLocalVoiceProvider({ fetcher: async () => Response.json(HEALTH) })
  assert.deepEqual(await online.checkHealth(), { kind: "local-mlx", label: "Local · Qwen3-ASR-1.7B", model: HEALTH.asr.model, formatterMode: "local-llm", formatterModel: HEALTH.formatter.model })
  const loading = createLocalVoiceProvider({ fetcher: async () => Response.json({ ...HEALTH, asr: { ...HEALTH.asr, ready: false, loading: true } }) })
  assert.equal((await loading.checkHealth()).loading, true)
  const offline = createLocalVoiceProvider({ fetcher: async () => { throw new TypeError("refused") } })
  assert.equal((await offline.checkHealth()).kind, "offline")

  // Offline server + browser speech fallback: live text, final transcript and one onEnd.
  const events = []
  const dictation = ({ onTranscript, onEnd }) => {
    setTimeout(() => onTranscript("hello 世界"), 5)
    return { stop: () => setTimeout(onEnd, 5), abort: () => events.push("fallback-abort") }
  }
  const withFallback = createLocalVoiceProvider({ fetcher: async () => { throw new TypeError("refused") }, fallbackDictation: dictation, fallbackKind: "browser-on-device" })
  assert.deepEqual(await withFallback.checkHealth(), { kind: "browser-on-device", label: "On-device · Browser" })
  const final = await new Promise((resolve, reject) => {
    const session = withFallback.startCapture({
      onEngine: status => events.push(`engine:${status.kind}`),
      onInterim: text => { events.push(`interim:${text}`); session.stop() },
      onFinal: resolve,
      onError: reject,
      onEnd: () => events.push("end"),
    })
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(final.rawText, "hello 世界")
  assert.deepEqual(final.detectedLanguages, ["en", "zh"])
  assert.equal(final.model, "browser-speech")
  assert.deepEqual(events, ["engine:browser-on-device", "interim:hello 世界", "end"])

  // Offline with no fallback, and an online server without a microphone API (Node).
  for (const [provider, code] of [[offline, "server-unreachable"], [online, "unsupported"]]) {
    const error = await new Promise(resolve => provider.startCapture({ onFinal: () => resolve(null), onError: resolve }))
    assert.equal(error.code, code)
    assert.ok(error.message.length > 10)
  }
  // abort() before the health check returns silences every callback.
  let calls = 0
  const session = offline.startCapture({ onFinal: () => calls++, onError: () => calls++, onEnd: () => calls++ })
  session.abort()
  session.abort()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(calls, 0)

  // Legacy DictationProvider view of the voice provider.
  const legacy = withFallback.asDictationProvider()
  const transcript = await new Promise(resolve => {
    let latest = ""
    const capture = legacy({ onTranscript: text => { latest = text; capture.stop() }, onEnd: () => resolve(latest), onError: () => resolve("error") })
  })
  assert.equal(transcript, "hello 世界")
  const formatted = await online.formatTranscript({ rawTranscript: "hello" })
  assert.equal(formatted.formattedBlocks[0].text, "Hello.")
})

// A fake browser microphone whose getUserMedia stays pending until the test settles it.
function fakeMicrophone() {
  const saved = { navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"), MediaRecorder: Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder") }
  const mic = { requests: [], stoppedTracks: 0, recorders: 0 }
  const track = { stop: () => { mic.stoppedTracks++ } }
  mic.stream = { getTracks: () => [track] }
  mic.requested = new Promise(resolve => { mic.onRequest = resolve })
  Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: { mediaDevices: {
    getUserMedia: () => new Promise((resolve, reject) => { mic.requests.push({ resolve, reject }); mic.onRequest() }),
  } } })
  Object.defineProperty(globalThis, "MediaRecorder", { configurable: true, writable: true, value: class { constructor() { mic.recorders++ } } })
  mic.restore = () => {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
  return mic
}

test("stop() aborts a pending interim before onstop, but lets the final upload finish", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const mic = fakeMicrophone()
  try {
    let recorder, interim, final
    globalThis.MediaRecorder = class {
      start() {
        recorder = this
        this.state = "recording"
        this.ondataavailable({ data: new Blob(["audio"]) })
      }
      requestData() {}
      stop() { this.state = "inactive" }
    }
    const provider = createLocalVoiceProvider({
      interimIntervalMs: 600,
      fetcher: async (url, { signal, body }) => {
        if (url.endsWith("/health")) return Response.json(HEALTH)
        if (body.get("interim") === "true") {
          interim = signal
          return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
        }
        final = signal
        return Response.json({ text: "full transcript" })
      },
    })
    const started = Promise.withResolvers()
    const ended = Promise.withResolvers()
    const events = []
    const session = provider.startCapture({
      onStarted: started.resolve,
      onInterim: text => events.push(text),
      onFinal: result => events.push(result.text),
      onError: error => events.push(error.code),
      onEnd: ended.resolve,
    })
    await mic.requested
    mic.requests[0].resolve(mic.stream)
    await started.promise
    t.mock.timers.tick(600)
    assert.equal(interim.aborted, false)
    session.stop()
    assert.equal(interim.aborted, true)
    assert.equal(final, undefined)
    recorder.onstop()
    await ended.promise
    assert.equal(final.aborted, false)
    assert.deepEqual(events, ["full transcript"])
    assert.equal(mic.stoppedTracks, 1)
  } finally { mic.restore() }
})

test("stop() while getUserMedia is still pending ends the take at once and releases a late stream", async () => {
  const mic = fakeMicrophone()
  try {
    const provider = createLocalVoiceProvider({ fetcher: async () => Response.json(HEALTH) })
    const events = []
    const ended = new Promise(resolve => {
      const session = provider.startCapture({
        onEngine: status => events.push(`engine:${status.kind}`),
        onFinal: result => events.push(`final:${JSON.stringify(result.rawText)}`),
        onError: error => events.push(`error:${error.code}`),
        onEnd: () => { events.push("end"); resolve() },
      })
      // The permission prompt is open (getUserMedia pending) when the user presses Stop.
      void mic.requested.then(() => session.stop())
    })
    const settled = await Promise.race([ended.then(() => "ended"), new Promise(resolve => setTimeout(() => resolve("hung"), 500))])
    assert.equal(settled, "ended", "stop() must not leave the take waiting for the microphone")
    assert.deepEqual(events, ["engine:local-mlx", 'final:""', "end"])
    // The prompt is answered later: the stream is released and nothing else fires.
    mic.requests[0].resolve(mic.stream)
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(mic.stoppedTracks, 1)
    assert.equal(mic.recorders, 0, "no recorder starts after stop")
    assert.deepEqual(events, ["engine:local-mlx", 'final:""', "end"])
  } finally { mic.restore() }
})

test("a microphone that never opens times out with a clear error, and a late stream is released", async () => {
  const mic = fakeMicrophone()
  try {
    const provider = createLocalVoiceProvider({ fetcher: async () => Response.json(HEALTH), micTimeoutMs: 30 })
    const events = []
    const error = await new Promise(resolve => provider.startCapture({
      onFinal: () => events.push("final"),
      onError: failure => { events.push("error"); resolve(failure) },
      onEnd: () => events.push("end"),
    }))
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.equal(error.code, "permission-denied")
    assert.match(error.message, /microphone did not open/)
    assert.deepEqual(events, ["error", "end"])
    mic.requests[0].resolve(mic.stream)
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(mic.stoppedTracks, 1)
    assert.equal(mic.recorders, 0)
  } finally { mic.restore() }
})

test("meter math turns samples and spectra into 0..1 level and bands", () => {
  assert.equal(measureVoiceLevel([]), 0)
  assert.equal(measureVoiceLevel(new Float32Array(512)), 0)
  const loud = Float32Array.from({ length: 512 }, (_, index) => Math.sin(index / 4) * 0.4)
  const soft = loud.map(value => value / 8)
  assert.ok(measureVoiceLevel(loud) > measureVoiceLevel(soft) && measureVoiceLevel(soft) > 0)
  assert.ok(measureVoiceLevel(loud.map(() => 1)) <= 1)
  const spectrum = new Uint8Array(512).map((_, index) => (index < 40 ? 255 : 0))
  const bands = measureVoiceBands(spectrum, 48_000)
  assert.equal(bands.length, 20)
  assert.ok(bands.every(value => value >= 0 && value <= 1))
  assert.ok(bands[0] > 0.9 && bands.at(-1) === 0)
})

// --- React hook (headless react-dom, no DOM output) ----------------------------------------

async function renderVoiceHook(initialProps) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.window ??= globalThis
  globalThis.HTMLIFrameElement ??= class {}
  const { createElement, act } = await import("react")
  const { createRoot } = await import("react-dom/client")
  const { useVoiceNote } = await import("../dist/use-voice-note.js")
  const container = { nodeType: 1, nodeName: "DIV", tagName: "DIV", addEventListener() {}, removeEventListener() {}, ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} } }
  let controller
  function Probe(props) { controller = useVoiceNote(props); return null }
  const root = createRoot(container)
  await act(async () => root.render(createElement(Probe, initialProps)))
  return {
    get current() { return controller },
    run: async (callback) => { let value; await act(async () => { value = await callback(controller) }); return value },
    wait: (ms) => act(() => new Promise(resolve => setTimeout(resolve, ms))),
    rerender: (props) => act(async () => root.render(createElement(Probe, props))),
    unmount: () => act(async () => root.unmount()),
  }
}

function fakeProvider() {
  const sessions = []
  return {
    sessions,
    provider: {
      id: "fake", label: "Fake",
      startCapture: (callbacks, options) => {
        const session = { callbacks, options, stopped: 0, aborted: 0 }
        sessions.push(session)
        return { stop: () => { session.stopped++ }, abort: () => { session.aborted++ } }
      },
      formatTranscript: async (request) => formatVoiceTranscriptHeuristic(request, ids("vb")),
      checkHealth: async () => ({ kind: "local-mlx", label: "Local · Fake" }),
    },
  }
}

const take = (text, extra = {}) => ({ text, rawText: text, segments: [], language: "en", detectedLanguages: ["en"], durationMs: 1500, inferenceMs: 30, model: "fake-asr", ...extra })

test("useVoiceNote: record, live text and meter, auto-format, Record more and commit with a saved raw record", async () => {
  const { provider, sessions } = fakeProvider()
  const inserted = []
  const announcements = []
  const changes = []
  const hook = await renderVoiceHook({
    noteId: "note-a", provider, hotwords: ["BlockNote"],
    onInsertFormatted: (blocks, record) => { inserted.push(["formatted", blocks.map(block => block.type), record.rawTranscript]); return ["n1", "n2"] },
    onInsertRaw: (text) => { inserted.push(["raw", text]); return ["r1"] },
    onRecordsChange: records => changes.push(records.length),
    onAnnounce: (message, priority) => announcements.push([message, priority ?? "polite"]),
  })
  try {
    assert.equal(hook.current.phase, "idle")
    assert.equal(hook.current.autoFormat, true)
    await hook.run(voice => voice.open())
    assert.equal(hook.current.isOpen, true)
    assert.equal(hook.current.engineStatus.label, "Local · Fake")
    await hook.run(voice => voice.startRecording())
    assert.equal(hook.current.phase, "connecting")
    assert.deepEqual(sessions[0].options, { language: "auto", hotwords: ["BlockNote"] })
    const levels = []
    const unsubscribe = hook.current.subscribeAudioLevel(level => levels.push(level))
    await hook.run(() => { sessions[0].callbacks.onInterim("um next steps"); sessions[0].callbacks.onLevel(0.6, [0.1, 0.2]) })
    assert.equal(hook.current.phase, "recording")
    assert.equal(hook.current.interimText, "um next steps")
    assert.deepEqual(levels, [0.6])
    await hook.run(voice => voice.stopRecording())
    assert.equal(hook.current.phase, "finishing")
    assert.equal(sessions[0].stopped, 1)
    const verbatim = "um next steps first update the docs second ship it"
    await hook.run(async () => { sessions[0].callbacks.onFinal(take(verbatim)); sessions[0].callbacks.onEnd() })
    await hook.wait(5)
    unsubscribe()
    assert.equal(hook.current.phase, "review")
    assert.equal(hook.current.reviewTab, "formatted")
    assert.equal(hook.current.rawOriginal, verbatim)
    assert.equal(hook.current.rawTranscript, verbatim)
    assert.deepEqual(hook.current.formattedBlocks.map(block => [block.type, block.text]), [["heading", "Next steps"], ["numberedListItem", "Update the docs"], ["numberedListItem", "Ship it"]])
    assert.equal(hook.current.blueprintRunId, 1)
    assert.equal(hook.current.formatMode, "heuristic")
    assert.equal(hook.current.correctionBreakdown.total, hook.current.corrections.length)
    assert.ok(levels.at(-1) === 0, "the meter falls to zero when the take ends")

    // Edit raw, then Record more appends a verbatim second take.
    await hook.run(voice => voice.editRaw(`${verbatim}!`))
    assert.equal(hook.current.isRawDirty, true)
    assert.equal(hook.current.isFormatStale, true)
    await hook.run(voice => voice.resetRaw())
    assert.equal(hook.current.isRawDirty, false)
    await hook.run(voice => voice.startRecording())
    await hook.run(() => sessions[1].callbacks.onFinal(take("third add tests")))
    await hook.wait(5)
    assert.equal(hook.current.rawOriginal, `${verbatim}\nthird add tests`)
    assert.equal(hook.current.blueprintRunId, 2)
    await hook.run(voice => voice.replayBlueprint())
    assert.equal(hook.current.blueprintRunId, 3)

    const blockIds = await hook.run(voice => voice.commitFormatted())
    assert.deepEqual(blockIds, ["n1", "n2"])
    assert.equal(hook.current.phase, "idle")
    assert.equal(hook.current.isOpen, false)
    assert.equal(hook.current.rawOriginal, "")
    assert.equal(hook.current.records.length, 1)
    const record = hook.current.records[0]
    assert.equal(record.rawTranscript, `${verbatim}\nthird add tests`)
    assert.deepEqual(record.insertedBlockIds, ["n1", "n2"])
    assert.equal(record.activeMode, "formatted")
    assert.equal(record.engine, "fake-asr")
    assert.equal(record.durationMs, 3000)
    assert.deepEqual(changes, [1])
    assert.deepEqual(hook.current.history, hook.current.records)
    assert.ok(announcements.some(([message]) => message === "Listening in English and Chinese."))
    assert.ok(announcements.some(([message]) => /^Formatted note ready\. 3 blocks, \d+ polish edits\./.test(message)))
    assert.ok(announcements.some(([message]) => message === "Voice note added. Raw transcript saved below. Use Undo to revert."))
  } finally {
    await hook.unmount()
  }
})

test("useVoiceNote: records toggle raw and formatted, degrade to an inserted copy, delete and restore", async () => {
  const { provider } = fakeProvider()
  const replaced = []
  let blocksExist = true
  const hook = await renderVoiceHook({
    noteId: "note-a", provider, defaultAutoFormat: false,
    onInsertFormatted: () => ["f1"],
    onInsertRaw: (text) => { replaced.push(["insert-raw", text]); return ["copy1"] },
    onReplaceBlocks: (blockIds, next) => { replaced.push([blockIds.join(","), typeof next === "string" ? next : next.map(block => block.type).join(",")]); return blocksExist ? ["x1"] : null },
  })
  await hook.run(voice => voice.loadSampleTranscript("Action items. Todo: fix the zoom bug.", { mode: "instant" }))
  assert.equal(hook.current.phase, "review")
  assert.equal(hook.current.reviewTab, "raw", "with Auto-format off the review opens on the raw text")
  assert.deepEqual(hook.current.formattedBlocks, [])
  assert.equal(hook.current.engineStatus.kind, "sample")
  // Raw insert still stores a formatted version for "Restore formatted".
  assert.deepEqual(await hook.run(voice => voice.commitRaw()), ["copy1"])
  const id = hook.current.records[0].id
  assert.equal(hook.current.records[0].activeMode, "raw")
  assert.deepEqual(hook.current.records[0].formattedBlocks.map(block => block.type), ["heading", "checkListItem"])
  assert.equal(await hook.run(voice => voice.toggleRecordMode(id)), "replaced")
  assert.equal(hook.current.records[0].activeMode, "formatted")
  assert.deepEqual(hook.current.records[0].insertedBlockIds, ["x1"])
  blocksExist = false
  assert.equal(await hook.run(voice => voice.toggleRecordMode(id)), "inserted-copy")
  assert.equal(hook.current.records[0].activeMode, "raw")
  assert.deepEqual(replaced, [["insert-raw", "Action items. Todo: fix the zoom bug."], ["copy1", "heading,checkListItem"], ["x1", "Action items. Todo: fix the zoom bug."], ["insert-raw", "Action items. Todo: fix the zoom bug."]])
  assert.equal(await hook.run(voice => voice.toggleRecordMode("missing")), "unavailable")
  await hook.run(voice => voice.reopenRecord(id))
  assert.equal(hook.current.phase, "review")
  assert.equal(hook.current.isOpen, true)
  assert.equal(hook.current.rawOriginal, "Action items. Todo: fix the zoom bug.")
  await hook.run(voice => voice.discardDraft())
  assert.equal(hook.current.canUndoDiscard, true)
  assert.equal(hook.current.rawOriginal, "")
  await hook.run(voice => voice.undoDiscard())
  assert.equal(hook.current.rawOriginal, "Action items. Todo: fix the zoom bug.")
  await hook.run(voice => voice.deleteRecord(id))
  assert.equal(hook.current.records.length, 0)
  await hook.run(voice => voice.restoreRecord(id))
  assert.equal(hook.current.records.length, 1)
  await hook.unmount()
})

test("useVoiceNote: Undo and Redo of Revert to raw are followed by the live note", async () => {
  const { provider } = fakeProvider()
  let state = blockNoteState("Before the voice note")
  const dispatch = tr => { state = state.apply(tr) }
  const inDoc = id => { let found = false; state.doc.descendants(node => { if (node.attrs?.id === id) found = true; return !found }); return found }
  const hook = await renderVoiceHook({
    noteId: "note-a", provider,
    onInsertFormatted: blocks => { const result = createVoiceBlocksTransaction(state, blocks, ids("f")); dispatch(result.transaction); return result.insertedBlockIds },
    onInsertRaw: raw => { const result = createVoiceBlocksTransaction(state, [{ id: "", type: "paragraph", text: raw }], ids("c")); dispatch(result.transaction); return result.insertedBlockIds },
    onReplaceBlocks: (blockIds, next) => {
      const result = createVoiceReplaceBlocksTransaction(state, blockIds, next, ids(typeof next === "string" ? "r" : "g"))
      if (!result) return null
      dispatch(result.transaction)
      return result.insertedBlockIds
    },
    hasBlock: inDoc,
  })
  await hook.run(voice => voice.loadSampleTranscript(ENGLISH, { mode: "instant" }))
  await hook.wait(5)
  const formattedIds = await hook.run(voice => voice.commitFormatted())
  assert.ok(formattedIds.length > 3)
  const id = hook.current.records[0].id
  assert.deepEqual(hook.current.records[0].formattedBlockIds, formattedIds)
  assert.deepEqual(hook.current.getRecordLiveState(id), { mode: "formatted", blockIds: formattedIds })

  // Revert to raw.
  assert.equal(await hook.run(voice => voice.toggleRecordMode(id)), "replaced")
  const record = hook.current.records[0]
  assert.deepEqual(record.rawBlockIds, ["r1"])
  assert.deepEqual(record.formattedBlockIds, formattedIds, "the replaced formatted IDs are kept")
  assert.equal(record.activeMode, "raw")
  assert.deepEqual(resolveVoiceRecordLiveState(record, inDoc), { mode: "raw", blockIds: ["r1"] })

  // ⌘Z in the note brings the formatted blocks back; the record has not changed.
  undo(state, dispatch)
  assert.ok(formattedIds.every(inDoc) && !inDoc("r1"))
  assert.equal(hook.current.records[0].activeMode, "raw")
  assert.deepEqual(resolveVoiceRecordLiveState(hook.current.records[0], inDoc), { mode: "formatted", blockIds: formattedIds })
  assert.deepEqual(hook.current.getRecordLiveState(id), { mode: "formatted", blockIds: formattedIds })

  // ⌘⇧Z: the raw paragraph is live again.
  redo(state, dispatch)
  assert.deepEqual(hook.current.getRecordLiveState(id), { mode: "raw", blockIds: ["r1"] })
  undo(state, dispatch)

  // The offered action matches the live note: Revert to raw replaces the live formatted blocks, not a copy.
  assert.equal(await hook.run(voice => voice.toggleRecordMode(id)), "replaced")
  assert.equal(hook.current.records[0].activeMode, "raw")
  assert.ok(formattedIds.every(id => !inDoc(id)))
  assert.equal(docToBlocks(state.doc).length, 2, "one raw paragraph replaced the formatted blocks; nothing was duplicated")
  const rawIds = hook.current.records[0].rawBlockIds
  assert.deepEqual(hook.current.getRecordLiveState(id), { mode: "raw", blockIds: rawIds })

  // Nothing of the record left in the note.
  assert.deepEqual(resolveVoiceRecordLiveState({ ...hook.current.records[0] }, () => false), { mode: null, blockIds: [] })
  // Records saved before both ID sets existed still resolve from insertedBlockIds + activeMode.
  assert.deepEqual(resolveVoiceRecordLiveState({ activeMode: "raw", insertedBlockIds: ["old"] }, id => id === "old"), { mode: "raw", blockIds: ["old"] })
  assert.deepEqual(resolveVoiceRecordLiveState({ insertedBlockIds: ["old"] }, id => id === "old"), { mode: "formatted", blockIds: ["old"] })
  await hook.unmount()
})

test("useVoiceNote: streamed samples, capture errors keep partial words, and a note switch aborts everything", async () => {
  const { provider, sessions } = fakeProvider()
  const announcements = []
  const props = { noteId: "note-a", provider, onInsertFormatted: () => [], onInsertRaw: () => [], onAnnounce: (message, priority) => announcements.push([message, priority]) }
  const hook = await renderVoiceHook(props)
  const levels = []
  hook.current.subscribeAudioLevel(level => levels.push(level))
  await hook.run(voice => voice.loadSampleTranscript("先做调研 then ship it 再发布", { durationMs: 120 }))
  assert.equal(hook.current.phase, "recording")
  await hook.wait(1100)
  assert.equal(hook.current.phase, "review")
  assert.equal(hook.current.rawOriginal, "先做调研 then ship it 再发布")
  assert.equal(hook.current.isMixedLanguage, true)
  assert.ok(levels.some(level => level > 0.1))
  assert.ok(hook.current.formattedBlocks.length > 0)

  // A failing capture keeps the words heard so far as an editable raw draft.
  await hook.run(voice => voice.discardDraft())
  await hook.run(voice => voice.startRecording())
  await hook.run(() => { sessions[0].callbacks.onInterim("partial words"); sessions[0].callbacks.onError({ code: "permission-denied", message: "Microphone access is blocked." }) })
  assert.equal(hook.current.phase, "review")
  assert.equal(hook.current.reviewTab, "raw")
  assert.equal(hook.current.rawOriginal, "partial words")
  assert.equal(hook.current.error.code, "permission-denied")
  assert.deepEqual(announcements.at(-1), ["Microphone access is blocked.", "assertive"])

  // Switching notes aborts the live capture and starts from the new note's records.
  await hook.run(voice => voice.startRecording())
  const live = sessions.at(-1)
  await hook.rerender({ ...props, noteId: "note-b", initialRecords: [{ id: "old", createdAt: 1, rawTranscript: "b", detectedLanguages: ["en"], isMixedLanguage: false, formattedBlocks: [], corrections: [], engine: "x" }] })
  assert.equal(live.aborted, 1)
  assert.equal(hook.current.phase, "idle")
  assert.equal(hook.current.rawOriginal, "")
  assert.deepEqual(hook.current.records.map(record => record.id), ["old"])
  await hook.run(() => live.callbacks.onFinal(take("late words from note a")))
  assert.equal(hook.current.rawOriginal, "", "a stale capture cannot write into the new note")
  await hook.unmount()
})

// --- Verification findings F3-F5 ------------------------------------------------------------

const DEMO_SAMPLES = {
  mixed: "um 那个今天过一下 open note editor 的voice mode设计 主要是解决在BlockNote里边说边记的问题 首先是架构方面 我们默认跑本地的 qwen3 asr 模型 formatter也用本地的 llm 零云端费用 如果本地服务没开就自动fallback到web speech 另外那个 design lead 昨天说的一句话我觉得很关键 原话是 people should never lose what they actually said even after formatting 所以下一步有三件事 第一 加上 formatted raw 和 split 三个视图切换 第二 把blueprint transition的grid和glyph trace做好 第三 下周三之前rollout给design team 待办 补齐light和dark双主题对比度测试 还有待办 验证keyboard和reduced motion",
  english: "uh quick notes from the voice mode product review today people loved that the draft stays visible above the note and like the transcript showed up in under a second on the M5 the main issue is that the formatter sometimes turned a whole sentence into a heading one reviewer said i trust auto format way more when i can still see my exact words rollout plan step one ship the local server behind a flag step two run a two week beta with the research team action items todo fix the iOS 16 pixel textarea zoom todo add a keyboard shortcut for replay transform",
  chinese: "嗯 记录一下语音笔记项目的复盘 做得好的地方有两点 第一个是本地模型识别很快 十几秒的录音不到一秒就出结果 第二个是中英文混说的时候标点和空格基本都对 然后呢 问题方面 首次加载模型要等五秒左右 而且没有进度提示 产品经理的原话是 用户必须随时能看到自己原本说的话 下一步有三件事 第一 加上模型加载进度 第二 优化长段落的自动分段 第三 补充键盘和读屏的回归测试 待办事项 周五之前更新使用文档 待办 和设计确认蓝图动画的时长",
}
const SPOKEN_FILLERS = new Set(["um", "uh", "like", "you know", "那个", "嗯", "呃", "就是说", "然后呢"])

test("F3: demo sample corrections call only spoken fillers fillers and spoken cues structure", () => {
  const cues = { mixed: ["今天过一下", "首先是架构方面", "第一", "待办"], english: ["quick notes from", "step one", "todo", "rollout plan"], chinese: ["记录一下", "第一个是", "第一", "待办事项"] }
  for (const [name, raw] of Object.entries(DEMO_SAMPLES)) {
    const { corrections } = formatVoiceTranscriptHeuristic({ rawTranscript: raw })
    const fillers = corrections.filter(c => c.kind === "filler")
    assert.ok(fillers.length >= 1, name)
    for (const c of fillers) assert.ok(SPOKEN_FILLERS.has(c.from.toLowerCase()), `${name}: "${c.from}" is not a spoken filler`)
    for (const c of corrections.filter(c => c.kind === "spelling")) {
      assert.ok(c.to, `${name}: a deleted word "${c.from}" is labelled a recognition fix`)
      assert.doesNotMatch(c.from, /首先|其次|第[一二三]|step (?:one|two)|action items|todo|待办/iu, name)
    }
    const structure = corrections.filter(c => c.kind === "structure").map(c => c.from).join(" | ")
    for (const cue of cues[name]) assert.ok(structure.includes(cue), `${name}: "${cue}" missing from structure edits: ${structure}`)
    for (const content of ["today", "今天过一下", "quick notes from the"]) {
      assert.ok(!fillers.some(c => c.from.includes(content)), `${name}: content "${content}" labelled a filler`)
    }
  }
})

test("F4 and F5: voice preview CSS draws checkboxes from tokens and stacks Split in source order", async () => {
  const { readFile } = await import("node:fs/promises")
  const postcss = (await import("postcss")).default
  const root = postcss.parse(await readFile(new URL("../src/editor.css", import.meta.url), "utf8"))
  const declarations = selector => {
    const found = []
    root.walkRules(rule => { if (rule.parent.type === "root" && rule.selectors.includes(selector)) rule.walkDecls(decl => { found.push([decl.prop, decl.value]) }) })
    return found
  }
  // F5: no rule reorders the Split columns, at any container width.
  root.walkRules(rule => {
    if (!rule.selector.includes("one-voice-split") && !rule.selector.includes("one-voice-column")) return
    rule.walkDecls(decl => assert.notEqual(decl.prop, "order", `${rule.selector} reorders Split columns`))
  })
  const stacked = []
  root.walkAtRules("container", at => at.walkRules(".one-voice-split > .one-voice-column + .one-voice-column", rule => rule.walkDecls(d => { stacked.push(d.prop) })))
  assert.ok(stacked.includes("border-block-start") && !stacked.includes("border-block-end"), "the Formatted column follows Raw when stacked")
  // F4: a token-drawn checkbox, centred on the first line, never the native light box.
  const check = new Map(declarations('.one-voice-doc [data-list="check"] input'))
  assert.equal(check.get("appearance"), "none")
  assert.equal(check.get("background"), "var(--background)")
  assert.match(check.get("border"), /var\(--muted-foreground\)/u)
  assert.match(check.get("margin-block-start"), /1lh/u)
  assert.ok(!check.has("accent-color"))
  const checked = new Map(declarations('.one-voice-doc [data-list="check"] input:checked'))
  assert.equal(checked.get("background"), "var(--foreground)")
  assert.ok(declarations('.one-voice-doc [data-list="check"] input:focus-visible').some(([prop, value]) => prop === "outline" && value.includes("var(--ring)")))
})

test("ASTRA-F12, ASTRA-F13 & ASTRA-F25: voice draft preserves checklist overrides across hide/resume and requires readiness to enter recording", async () => {
  const { provider, sessions } = fakeProvider()
  const inserted = []
  const hook = await renderVoiceHook({
    noteId: "note-checks",
    provider,
    onInsertFormatted: blocks => { inserted.push(...blocks); return ["c1", "c2"] },
    onInsertRaw: () => [],
  })
  try {
    await hook.run(voice => voice.loadSampleTranscript("Action items. Todo: verify persistence.", { mode: "instant" }))
    await hook.wait(10)
    const todo = hook.current.formattedBlocks.find(block => block.type === "checkListItem")
    assert.ok(todo)
    assert.equal(todo.checked, false)

    await hook.run(voice => voice.setCheckOverride(todo.id, true))
    assert.equal(hook.current.checkOverrides[todo.id], true)
    await hook.run(voice => voice.close())
    assert.equal(hook.current.isOpen, false)
    assert.equal(hook.current.checkOverrides[todo.id], true)
    await hook.run(voice => voice.open())
    assert.equal(hook.current.isOpen, true)
    assert.equal(hook.current.checkOverrides[todo.id], true)

    await hook.run(voice => voice.commitFormatted())
    const committedTodo = inserted.find(block => block.type === "checkListItem")
    assert.equal(committedTodo?.checked, true)

    // Silent provider stays in connecting even past 150ms until explicit readiness (onStarted/audio) fires.
    await hook.run(voice => voice.startRecording())
    const active = sessions.at(-1)
    assert.equal(hook.current.phase, "connecting")
    await hook.wait(160)
    assert.equal(hook.current.phase, "connecting")
    await hook.run(() => active.callbacks.onEngine?.({ kind: "local-mlx", label: "Qwen3-ASR" }))
    assert.equal(hook.current.phase, "connecting", "engine discovery alone must not claim recording before capture starts")
    await hook.run(() => active.callbacks.onStarted?.())
    assert.equal(hook.current.phase, "recording")
  } finally {
    await hook.unmount()
  }
})
