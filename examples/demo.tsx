import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { createRoot } from "react-dom/client"
import { Button } from "@phil8-li/open-design-system/react/button"
import { Moon, Play, RotateCcw, Sun, UploadCloudIcon } from "@phil8-li/open-icon-library/react"
import { ariaKeyshortcuts, formatShortcut } from "../src/editor-ui.ts"
import { DemoComments } from "./demo-comments.tsx"
import { createNoteComments } from "../src/comments.tsx"
import { NoteEditor } from "../src/note-editor.tsx"
import {
  type FormatTransitionOrigin, type FormatTransitionStyle, type NoteEditorFormatHandle, type NoteEditorSnapshot,
  type NoteEditorVoiceHandle, type NoteFormatRequestContext, type SiriWaveAnticipationHandle, type SiriWaveHandoff,
  type TextJustifyMode,
} from "../src/index.ts"
import { browserDictation } from "../src/browser-speech.ts"
import { proposeNoteFormat } from "../src/auto-format-server.ts"
import type { NoteFormatPlan, NoteFormatSegment, NoteFormatSource } from "../src/core.ts"
import { checkLocalVoiceServerHealth } from "../src/voice-health.ts"
import { shortVoiceModel } from "../src/voice-model.ts"
import { loadTransition, siriWave } from "../src/transition-loader.ts"
import type { VoiceFormatter, VoiceNoteRecord, VoiceServerHealth } from "../src/voice.ts"
import { hydratePostureFromQuery, useDevicePosture } from "../src/mobile-posture.ts"
import type { Editor } from "./mobile/editor-commands.ts"
import type { MobileDemoApi, MobileNote } from "./mobile/types.ts"
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "../src/editor.css"
import "../src/mobile-glass.css"
import "./demo.css"

// Deterministic previews (`?posture=…&theme=…&sat=…&sab=…&kbd=…`); a no-op without parameters.
const previewTheme = hydratePostureFromQuery().theme

// Phone chrome is a separate build entry (scripts/build-demo.mjs) next to demo.js: desktop never
// fetches it, and it shares React and the editor modules with this bundle through common chunks.
type MobileShellModule = typeof import("./mobile/mobile-shell.tsx")
const MOBILE_SHELL_URL = "./mobile-shell.js"
let mobileShell: Promise<MobileShellModule> | undefined
const loadMobileShell = () => (mobileShell ??= import(/* @vite-ignore */ MOBILE_SHELL_URL) as Promise<MobileShellModule>)

function useMobileShell(enabled: boolean): MobileShellModule | null {
  const [shell, setShell] = useState<MobileShellModule | null>(null)
  useEffect(() => {
    if (!enabled || shell) return
    let alive = true
    void loadMobileShell().then(module => { if (alive) setShell(module) })
    return () => { alive = false }
  }, [enabled, shell])
  return enabled ? shell : null
}

function excerptOf(blocks: NoteEditorSnapshot["blocks"] | undefined, title: string): string {
  for (const block of blocks ?? []) {
    const content = (block as { content?: unknown }).content
    const text = typeof content === "string" ? content
      : Array.isArray(content) ? content.map(item => (item && typeof item === "object" && "text" in item ? String(item.text) : "")).join("") : ""
    if (text.trim() && text.trim() !== title) return text.trim().slice(0, 120)
  }
  return ""
}

const VOICE_SERVER = "http://127.0.0.1:8765"

const TRANSITION_OPTIONS: readonly { value: FormatTransitionStyle; label: string }[] = [
  { value: "siri-wave", label: "Siri Wave" },
  { value: "gemini", label: "Gemini" },
  { value: "blueprint", label: "Blueprint" },
]

const ALIGNMENT_OPTIONS: readonly { value: TextJustifyMode; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "fast-justify", label: "Fast-justify" },
  { value: "native-justify", label: "Native justify" },
]

// Live microphone: local Qwen3-ASR through the voice server; browser speech only when it is offline.
const onDevice = typeof window !== "undefined" ? browserDictation({ processing: "on-device" }) : null
const speech = onDevice ?? (typeof window !== "undefined" ? browserDictation({ processing: "browser-managed" }) : null)
const voice: import("../src/note-editor.tsx").NoteEditorVoiceOptions = {
  serverUrl: VOICE_SERVER,
  fallbackDictation: speech ?? undefined,
  fallbackKind: onDevice ? "browser-on-device" : "browser-managed",
  hotwords: ["BlockNote", "Open Note Editor", "Qwen3", "MLX"],
}
/** The built-in bilingual rules, in the browser, for comparing against the local model. */
const rulesFormatter: VoiceFormatter = async request => (await import("../src/voice-format.ts")).formatVoiceTranscriptHeuristic(request)

/** Realistic raw ASR output: fillers, no punctuation, CJK and Latin run together. */
const SAMPLES = [
  {
    id: "mixed",
    label: "EN + 中文 mixed",
    text: "um 那个今天过一下 open note editor 的voice mode设计 主要是解决在BlockNote里边说边记的问题 首先是架构方面 我们默认跑本地的 qwen3 asr 模型 formatter也用本地的 llm 零云端费用 如果本地服务没开就自动fallback到web speech 另外那个 design lead 昨天说的一句话我觉得很关键 原话是 people should never lose what they actually said even after formatting 所以下一步有三件事 第一 加上 formatted raw 和 split 三个视图切换 第二 把blueprint transition的grid和glyph trace做好 第三 下周三之前rollout给design team 待办 补齐light和dark双主题对比度测试 还有待办 验证keyboard和reduced motion",
  },
  {
    id: "english",
    label: "English product review",
    text: "uh quick notes from the voice mode product review today people loved that the draft stays visible above the note and like the transcript showed up in under a second on the M5 the main issue is that the formatter sometimes turned a whole sentence into a heading one reviewer said i trust auto format way more when i can still see my exact words rollout plan step one ship the local server behind a flag step two run a two week beta with the research team action items todo fix the iOS 16 pixel textarea zoom todo add a keyboard shortcut for replay transform",
  },
  {
    id: "chinese",
    label: "中文项目复盘",
    text: "嗯 记录一下语音笔记项目的复盘 做得好的地方有两点 第一个是本地模型识别很快 十几秒的录音不到一秒就出结果 第二个是中英文混说的时候标点和空格基本都对 然后呢 问题方面 首次加载模型要等五秒左右 而且没有进度提示 产品经理的原话是 用户必须随时能看到自己原本说的话 下一步有三件事 第一 加上模型加载进度 第二 优化长段落的自动分段 第三 补充键盘和读屏的回归测试 待办事项 周五之前更新使用文档 待办 和设计确认蓝图动画的时长",
  },
] as const

export type DemoNote = { id: string; title: string; blocks?: NoteEditorSnapshot["blocks"]; records: VoiceNoteRecord[] }

/**
 * Offline editorial diagram for the Product review note: the two-step checkout prototype with the
 * delivery window inline beside the postal code, and the completion-time result. One neutral dark
 * card with hairline framing reads crisply on the light and the dark page; no network request.
 */
const CHECKOUT_DIAGRAM_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="600" viewBox="0 0 640 300">
<defs><linearGradient id="after" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#38bdf8"/><stop offset="1" stop-color="#3186ff"/></linearGradient></defs>
<rect x="0.5" y="0.5" width="639" height="299" rx="14" fill="#181b22" stroke="#cbd5e1" stroke-opacity="0.24"/>
<g font-family="Inter, 'Segoe UI', system-ui, -apple-system, sans-serif">
<text x="28" y="40" font-size="10.5" font-weight="600" letter-spacing="0.9" fill="#8b93a3">CHECKOUT · STEP 1 OF 2</text>
<circle cx="37" cy="64" r="9" fill="#3186ff"/><text x="37" y="67.6" font-size="10" font-weight="700" fill="#ffffff" text-anchor="middle">1</text>
<text x="53" y="68" font-size="12" font-weight="600" fill="#e6e8ee">Address</text>
<line x1="110" y1="64" x2="146" y2="64" stroke="#3a4150" stroke-width="1.5" stroke-linecap="round"/>
<circle cx="163" cy="64" r="8.25" fill="none" stroke="#5b6475" stroke-width="1.5"/><text x="163" y="67.6" font-size="10" font-weight="700" fill="#8b93a3" text-anchor="middle">2</text>
<text x="179" y="68" font-size="12" font-weight="500" fill="#8b93a3">Payment</text>
<text x="28" y="100" font-size="11" fill="#8b93a3">Street address</text>
<rect x="28.5" y="108.5" width="319" height="33" rx="8" fill="#20242c" stroke="#353c49"/>
<text x="40" y="129.5" font-size="13" fill="#e6e8ee">18 Harbour Lane, Unit 4</text>
<text x="28" y="164" font-size="11" fill="#8b93a3">Postal code</text>
<rect x="28.5" y="172.5" width="137" height="33" rx="8" fill="#20242c" stroke="#353c49"/>
<text x="40" y="193.5" font-size="13" fill="#e6e8ee">M5V 2T6</text>
<rect x="175.5" y="172.5" width="172" height="33" rx="8" fill="#3186ff" fill-opacity="0.14" stroke="#3186ff" stroke-opacity="0.6"/>
<rect x="187.5" y="182.5" width="13" height="13" rx="3" fill="none" stroke="#8cc0ff" stroke-width="1.4"/>
<line x1="187.5" y1="187" x2="200.5" y2="187" stroke="#8cc0ff" stroke-width="1.4"/>
<text x="209" y="193.5" font-size="12" font-weight="600" fill="#d6e8ff">Delivery Tue 10–12</text>
<rect x="28" y="226" width="320" height="38" rx="10" fill="#3186ff"/>
<text x="188" y="249.5" font-size="13" font-weight="600" fill="#ffffff" text-anchor="middle">Continue to payment</text>
<line x1="376" y1="28" x2="376" y2="272" stroke="#cbd5e1" stroke-opacity="0.14"/>
<text x="402" y="40" font-size="10.5" font-weight="600" letter-spacing="0.9" fill="#8b93a3">MEDIAN MOBILE COMPLETION</text>
<text x="402" y="78" font-size="30" font-weight="700" fill="#e6e8ee">1:24</text>
<text x="476" y="78" font-size="13" font-weight="600" fill="#38bdf8">−28 s</text>
<text x="438" y="114" font-size="11.5" font-weight="600" fill="#9aa3b2" text-anchor="middle">1:52</text>
<rect x="410" y="120" width="56" height="128" rx="6" fill="#3a4150"/>
<text x="528" y="146" font-size="11.5" font-weight="600" fill="#d6e8ff" text-anchor="middle">1:24</text>
<rect x="500" y="152" width="56" height="96" rx="6" fill="url(#after)"/>
<line x1="402" y1="248.5" x2="612" y2="248.5" stroke="#cbd5e1" stroke-opacity="0.22"/>
<text x="438" y="268" font-size="11" fill="#8b93a3" text-anchor="middle">Before</text>
<text x="528" y="268" font-size="11" fill="#8b93a3" text-anchor="middle">After</text>
</g>
</svg>`

const CHECKOUT_DIAGRAM_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(CHECKOUT_DIAGRAM_SVG)}`

function makeRawNotes(): DemoNote[] {
  return [
    {
      id: "editorial-essay",
      title: "Editorial essay",
      blocks: [
        { id: "ed-h1", type: "paragraph", content: "Typography and reading rhythm" },
        {
          id: "ed-p1",
          type: "paragraph",
          content:
            "“The eye tracks horizontal rhythm before it decodes a single syllable.” When a browser applies naive greedy justification across narrow editorial columns, long words like proportionality, micro-typography, and architecture push neighboring lines into glaring white rivers that break concentration mid-sentence. Dynamic line breaking evaluates every breakpoint in the paragraph simultaneously, trading tiny adjustments in inter-word stretch against gentle letter tracking so every line carries uniform typographic density. Optical punctuation hanging lets trailing periods, commas, and opening quotation marks rest fractionally beyond the text margin, keeping the vertical reading rail visually crisp without altering a single character in the underlying document.",
        },
        { id: "ed-h2", type: "paragraph", content: "Implementation principles" },
        {
          id: "ed-steps",
          type: "paragraph",
          content:
            "First, measure each styled text run with ligatures disabled so sub-pixel spacing remains accurate across viewport resizes. Second, keep live editor decorations strictly inline so native caret navigation, text selection, links, and undo history never break. Third, pause re-solving while an input method editor composes bilingual characters and settle quietly once typing pauses.",
        },
        { id: "ed-h3", type: "paragraph", content: "Open questions" },
        {
          id: "ed-qs",
          type: "paragraph",
          content:
            "Compare ragged-left and balanced justification on compact mobile widths below 420 pixels. Verify optical margin alignment for quotation marks and periods in both light and dark appearances.",
        },
      ] as unknown as NoteEditorSnapshot["blocks"],
      records: [],
    },
    {
      id: "product-review",
      title: "Product review",
      blocks: [
        { id: "pr-h1", type: "paragraph", content: "Checkout redesign observations" },
        {
          id: "pr-p1",
          type: "paragraph",
          content:
            "Sixteen returning customers completed the revised two-step checkout prototype across desktop Safari and mobile Chrome without facilitator prompts. “Seeing the delivery window beside the address input removed my hesitation immediately,” one participant noted during the debrief interview. Moving promotional code entry behind a quiet disclosure link reduced visual competition around the primary commitment button and stopped hesitant back-and-forth scrolling. Remaining friction clustered around international postal validation where strict formatting masks rejected valid Canadian and Japanese codes before submission.",
        },
        {
          id: "pr-img",
          type: "image",
          props: {
            url: CHECKOUT_DIAGRAM_URL,
            name: "Checkout prototype and mobile completion-time chart",
            caption: "Two-step checkout prototype with the delivery window inline beside the postal code.",
            showPreview: true,
            previewWidth: 640,
          },
        },
        { id: "pr-h2", type: "paragraph", content: "Key findings" },
        {
          id: "pr-bullets",
          type: "paragraph",
          content:
            "Address autocomplete trimmed median mobile completion time by 28 seconds across all tested handsets. Inline field guidance beside card expiration prevented duplicate submit clicks on slower connections. Surfacing estimated shipping cost before payment lowered late-stage abandonment noticeably.",
        },
        { id: "pr-h3", type: "paragraph", content: "Rollout sequence" },
        {
          id: "pr-steps",
          type: "paragraph",
          content:
            "Step 1: Ship the single-column address layout behind an opt-in experiment flag on Tuesday morning. Step 2: Monitor keyboard focus recovery and validation error rates across seven full days of live traffic. Step 3: Broaden coverage to international postal formats once server verification stays under 120 milliseconds.",
        },
        { id: "pr-h4", type: "paragraph", content: "Follow-up items" },
        {
          id: "pr-follow",
          type: "paragraph",
          content:
            "Audit screen-reader announcements when shipping totals update asynchronously. Confirm contrast ratios for inline validation text in dark appearance.",
        },
      ] as unknown as NoteEditorSnapshot["blocks"],
      records: [],
    },
    {
      id: "bilingual-sync",
      title: "EN + 中文 sync",
      blocks: [
        { id: "bi-h1", type: "paragraph", content: "双语排版与同步纪要" },
        {
          id: "bi-p1",
          type: "paragraph",
          content:
            "本周我们在 Open Note Editor 中集成了基于 Knuth–Plass 算法的 fast-justify 引擎，用来改善长段落与中英文混排的视觉密度。面对 ProseMirror 里的混合文本时，传统浏览器的 justification 常常会把英文单词拉开极大缝隙，而我们的双语路由器会区分纯中文、纯英文与混合段落，在遵守中文避头尾规则（Kinsoku）的同时保持行末全角标点视觉悬挂。此外，自动格式化现在直接在画布上通过单步撤销事务提交，保留原文一字不差，让审阅和回退都只需要一次点击或快捷键。",
        },
        {
          id: "bi-p2",
          type: "paragraph",
          content:
            "语音模式同样统一接入了三种过渡动效，确保从录音整理到正文落地的体验保持一致。在弱网或离线环境下，编辑器会自动回退到浏览器自带的语音识别能力，而本地推理服务启动后则继续以零云端成本运行。团队评审一致认为，任何自动整理都不应抹掉用户的原始记录，因此保留可随时对照的原文视图仍然是核心原则。",
        },
        { id: "bi-h2", type: "paragraph", content: "下一步计划" },
        {
          id: "bi-steps",
          type: "paragraph",
          content:
            "首先，完成三种格式化过渡动效在深浅双主题下的帧率与对比度检查。其次，验证中文输入法组合输入期间光标保持稳定且不触发额外重排。最后，整理设计评审反馈并在下周二之前开放内部试用。",
        },
        { id: "bi-h3", type: "paragraph", content: "待办事项" },
        {
          id: "bi-todo",
          type: "paragraph",
          content:
            "补充窄屏容器下的分段控件换行与触控热区测试。检查系统开启减弱动态效果时的淡入淡出时长是否严格受控。",
        },
      ] as unknown as NoteEditorSnapshot["blocks"],
      records: [],
    },
    { id: "voice-sync", title: "Voice mode sync", records: [] },
  ]
}

export const INITIAL_NOTES: DemoNote[] = makeRawNotes()

function computeCjkRatio(text: string): number {
  const compact = text.replace(/\s+/gu, "")
  if (!compact.length) return 0
  const cjk = compact.match(/[\u3400-\u9fff\u3000-\u303f]/gu)?.length ?? 0
  return cjk / compact.length
}

/** Splits text on real sentence boundaries while guaranteeing exact concatenation (`parts.join("") === text`). */
function splitSentencesExact(text: string): string[] {
  const breaks: number[] = []
  const re = /(?:[.!?]["”'’)]*\s+|[。！？][”’」』）】]*\s*)/gu
  for (const match of text.matchAll(re)) {
    const end = (match.index ?? 0) + match[0].length
    if (end > 0 && end < text.length) breaks.push(end)
  }
  if (!breaks.length) return [text]
  const raw: string[] = []
  let cursor = 0
  for (const pos of breaks) {
    raw.push(text.slice(cursor, pos))
    cursor = pos
  }
  raw.push(text.slice(cursor))
  // Merge tiny fragments (like an accidental abbreviation) with the neighbor so every sentence stays meaningful.
  const merged: string[] = []
  for (const part of raw) {
    if (merged.length && part.trim().length < 10) {
      merged[merged.length - 1] += part
    } else {
      merged.push(part)
    }
  }
  return merged
}

/** Splits text at the given start offsets; whitespace-only leading text joins the first piece. */
function splitAtStarts(text: string, starts: readonly number[]): { leading: string; pieces: string[] } | null {
  if (starts.length < 2) return null
  let leading = text.slice(0, starts[0])
  const pieces: string[] = []
  for (let i = 0; i < starts.length; i++) {
    const slice = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : text.length)
    if (slice.length) pieces.push(slice)
  }
  if (pieces.length < 2) return null
  if (leading.length && !leading.trim()) {
    pieces[0] = leading + pieces[0]
    leading = ""
  }
  return { leading, pieces }
}

function spacedStarts(text: string, re: RegExp): number[] {
  const starts: number[] = []
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0
    if (starts.length === 0 || idx > starts[starts.length - 1] + 4) starts.push(idx)
  }
  return starts
}

/** Splits explicit inline ordinal steps (`Step 1:`, `First,`, `首先`) while keeping exact original characters. */
function splitOrdinalStepsExact(text: string): { leading: string; steps: string[] } | null {
  const re = /(?:^|(?<=\s))(?:Step\s+\d+[:.)]?|First,|Second,|Third,|Fourth,|Fifth,)\s*|(?:^|(?<=[。！？；\s]))(?:第[一二三四五六七八九十]+[、.：:，,]?|首先[，,]?|其次[，,]?|最后[，,]?)/gu
  const split = splitAtStarts(text, spacedStarts(text, re))
  return split ? { leading: split.leading, steps: split.pieces } : null
}

/** Splits inline `- item`, `• item` or `todo:` runs into items (the markers stay: text is never rewritten). */
function splitInlineMarkersExact(text: string): { leading: string; items: string[] } | null {
  const bullets = splitAtStarts(text, spacedStarts(text, /(?:^|(?<=[\s;；。！？]))[-•*]\s+(?=\S)/gu))
  const todos = bullets ? null : splitAtStarts(text, spacedStarts(text, /(?:^|(?<=[\s;；。！？，,]))(?:todo(?:\s*[:：-]\s*|\s+)|待办(?:事项)?(?:\s*[:：]\s*|\s+))(?=\S)/giu))
  const split = bullets ?? todos
  return split ? { leading: split.leading, items: split.pieces } : null
}

const SUBSECTION_RE = /^(?:open questions|follow-?up(?: items?)?|action items?|details?|notes?|caveats?|待办(?:事项)?|行动项|补充|注意事项)/iu
const BULLET_HEADING_RE = /\b(?:findings?|questions?|actions?|items?|follow-?ups?|next steps|highlights?|risks?|takeaways?)\b|待办|要点|问题|发现/iu
const STEP_HEADING_RE = /\b(?:steps?|sequence|principles?|rollout|plan|phases?|process)\b|步骤|计划|流程|原则/iu

function isShortHeadingCandidate(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < 2 || trimmed.length > 42) return false
  if (/[\r\n.!?。！？]/u.test(trimmed)) return false
  if (/^(?:[-•*]|\d+[.)]|Step\s+\d+|First,|首先)/iu.test(trimmed)) return false
  return true
}

type SectionIntent = "prose" | "bullets" | "steps"

function intentOfHeading(text: string | undefined): SectionIntent {
  if (!text) return "prose"
  return BULLET_HEADING_RE.test(text) ? "bullets" : STEP_HEADING_RE.test(text) ? "steps" : "prose"
}

/** Same rule as the editor's format detector: 260 characters (95 for Chinese) and three sentences. */
function isDenseText(text: string, sentences: readonly string[]): boolean {
  const trimmed = text.trim()
  return computeCjkRatio(trimmed) > 0.3
    ? trimmed.length >= 95 && sentences.length >= 3
    : trimmed.length >= 260 && sentences.length >= 3
}

/**
 * Splits a dense paragraph at sentence boundaries into the fewest balanced paragraphs that are no
 * longer dense (usually two), so the editor's detector finds nothing left to suggest afterwards.
 */
function splitDenseParagraph(text: string, sentences: readonly string[]): string[] | null {
  if (sentences.length < 2) return null
  for (let parts = 2; parts <= sentences.length; parts++) {
    const pieces: string[] = []
    let cursor = 0
    let running = 0
    for (let part = 1; part < parts; part++) {
      const target = (text.length * part) / parts
      let best = -1
      let bestDelta = Infinity
      let sum = running
      // Each piece keeps at least one sentence and leaves room for the remaining pieces.
      for (let i = cursor; i < sentences.length - (parts - part); i++) {
        sum += sentences[i].length
        const delta = Math.abs(sum - target)
        if (delta < bestDelta) {
          bestDelta = delta
          best = i
        }
      }
      if (best < cursor) break
      const piece = sentences.slice(cursor, best + 1).join("")
      pieces.push(piece)
      running += piece.length
      cursor = best + 1
    }
    pieces.push(sentences.slice(cursor).join(""))
    if (pieces.length === parts && pieces.every(piece => piece.length && !isDenseText(piece, splitSentencesExact(piece)))) return pieces
  }
  return null
}

/** Dictated run-on text without sentence punctuation: split at word gaps into balanced paragraphs. */
function splitRunOnParagraph(text: string): string[] | null {
  const limit = computeCjkRatio(text) > 0.3 ? 95 : 200
  if (text.trim().length < limit || /[.!?。！？]/u.test(text)) return null
  const parts = Math.ceil(text.length / (limit - 10))
  const pieces: string[] = []
  let cursor = 0
  for (let part = 1; part < parts; part++) {
    const target = Math.round((text.length * part) / parts)
    let cut = -1
    for (let offset = 0; offset < 40 && cut < 0; offset++) {
      for (const at of [target + offset, target - offset]) {
        if (at > cursor && at < text.length && /\s/u.test(text[at - 1] ?? "") && !/\s/u.test(text[at] ?? "")) {
          cut = at
          break
        }
      }
    }
    if (cut < 0) return null
    pieces.push(text.slice(cursor, cut))
    cursor = cut
  }
  pieces.push(text.slice(cursor))
  return pieces.length > 1 ? pieces : null
}

const paragraph = (text: string): NoteFormatSegment => ({ kind: "paragraph", text })
const listOf = (kind: "bulletListItem" | "numberedListItem", leading: string, items: readonly string[]): NoteFormatSegment[] => [
  ...(leading.length ? [paragraph(leading)] : []),
  ...items.map(text => ({ kind, text })),
]

/** What the editor tells the formatter about a request (see `NoteFormatRequestContext`). */
export type DraftHint = Partial<NoteFormatRequestContext>

/**
 * One block on its own: a floating pill, a one-paragraph selection, or a fragment of a paragraph.
 * The pill's reason (or the heading above it) decides the structure, so "Make list" always makes a
 * list and "Split text" always splits; without a hint the text's own signals decide.
 */
function draftSingleBlock(source: NoteFormatSource, hint: DraftHint): NoteFormatPlan["blocks"][number] {
  const keep = (segments: NoteFormatSegment[]) => ({ id: source.id, segments })
  if (source.kind.endsWith("ListItem")) {
    return keep([{ kind: source.kind === "numberedListItem" ? "numberedListItem" : "bulletListItem", text: source.text }])
  }
  // A lone heading keeps its place in the hierarchy (a plan cannot open with H3).
  if (source.kind === "heading") return keep([{ kind: "heading", level: 2, text: source.text }])

  const text = source.text
  const reason = hint.reason
  const sentences = splitSentencesExact(text)
  const intent: SectionIntent = reason === "parallel-list" ? "bullets" : reason ? "prose" : intentOfHeading(hint.precedingHeading)
  const cjk = computeCjkRatio(text) > 0.3

  if (reason === "section-heading" || (!reason && isShortHeadingCandidate(text))) {
    return isShortHeadingCandidate(text) ? keep([{ kind: "heading", level: 2, text }]) : keep([paragraph(text)])
  }

  const ordinal = splitOrdinalStepsExact(text)
  if (ordinal) return keep(listOf("numberedListItem", ordinal.leading, ordinal.steps))

  const markers = splitInlineMarkersExact(text)
  if (markers) return keep(listOf("bulletListItem", markers.leading, markers.items))

  if ((intent === "bullets" || intent === "steps") && sentences.length >= 2) {
    return keep(listOf(intent === "steps" ? "numberedListItem" : "bulletListItem", "", sentences))
  }

  if (reason === "dense-paragraph" || (!reason && isDenseText(text, sentences))) {
    const pieces = splitDenseParagraph(text, sentences) ?? splitRunOnParagraph(text)
    if (pieces) return keep(pieces.map(paragraph))
  }

  // A selected fragment of two or more sentences is lifted out as a list of its points.
  if (!reason && hint.partial && sentences.length >= 2 && sentences.length <= 8) {
    return keep(listOf("bulletListItem", "", sentences))
  }
  // Three to six short parallel statements become bullets.
  const concise = sentences.every(sentence => sentence.trim().length <= (cjk ? 65 : 160))
  if (!reason && concise && !isDenseText(text, sentences) && sentences.length >= 3 && sentences.length <= 6) {
    return keep(listOf("bulletListItem", "", sentences))
  }

  return keep([paragraph(text)])
}

/**
 * Deterministic demo auto-formatter that builds real structural hierarchy (H2/H3, split balanced
 * paragraphs, bullet lists, and numbered steps) while strictly obeying `readNoteFormatPlan`'s
 * exact-text preservation contract (zero dropped, rewritten, or reordered characters). Single-block
 * requests (a floating pill, a one-block selection) use the pill's reason or the heading above.
 */
export function draftStructure(sources: NoteFormatSource[], hint: DraftHint = {}): NoteFormatPlan {
  if (sources.length === 1) return { blocks: [draftSingleBlock(sources[0], hint)] }

  let hasSection = false
  let sectionIntent: SectionIntent = intentOfHeading(hint.precedingHeading)
  const partialSet = hint.partialBlockIds ? new Set(hint.partialBlockIds) : null

  return {
    blocks: sources.map(source => {
      if (source.kind.endsWith("ListItem")) {
        return {
          id: source.id,
          segments: [{
            kind: source.kind === "numberedListItem" ? "numberedListItem" : "bulletListItem",
            text: source.text,
          }],
        }
      }

      if (source.kind === "heading") {
        const level: 2 | 3 = source.level === 3 && hasSection ? 3 : 2
        hasSection = true
        sectionIntent = intentOfHeading(source.text)
        return {
          id: source.id,
          segments: [{ kind: "heading", level, text: source.text }],
        }
      }

      const isPartialSource = Boolean(partialSet?.has(source.id))
      if (!isPartialSource && isShortHeadingCandidate(source.text)) {
        const level: 2 | 3 = hasSection && SUBSECTION_RE.test(source.text) ? 3 : 2
        hasSection = true
        sectionIntent = intentOfHeading(source.text)
        return {
          id: source.id,
          segments: [{ kind: "heading", level, text: source.text }],
        }
      }

      const ordinal = splitOrdinalStepsExact(source.text)
      if (ordinal) {
        sectionIntent = "prose"
        return { id: source.id, segments: listOf("numberedListItem", ordinal.leading, ordinal.steps) }
      }

      const sentences = splitSentencesExact(source.text)

      if ((sectionIntent === "bullets" || sectionIntent === "steps") && sentences.length >= 2) {
        const listKind = sectionIntent === "steps" ? "numberedListItem" : "bulletListItem"
        sectionIntent = "prose"
        return { id: source.id, segments: listOf(listKind, "", sentences) }
      }

      // Split dense walls of prose into balanced paragraphs (the detector's 260 / 95-character rule).
      if (isDenseText(source.text, sentences)) {
        const pieces = splitDenseParagraph(source.text, sentences)
        if (pieces) return { id: source.id, segments: pieces.map(paragraph) }
      }

      return {
        id: source.id,
        segments: [paragraph(source.text)],
      }
    }),
  }
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason ?? new DOMException("Aborted", "AbortError")); return }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
    }
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

async function requestFormat(sources: NoteFormatSource[], signal: AbortSignal, context?: NoteFormatRequestContext) {
  return proposeNoteFormat(sources, async prompt => {
    await waitAbortable(sources.length === 1 ? 90 : 120, signal)
    signal.throwIfAborted()
    const input: { sources: NoteFormatSource[] } = JSON.parse(prompt)
    return JSON.stringify(draftStructure(input.sources, context))
  })
}

function originOfElement(el: HTMLElement | null): FormatTransitionOrigin | undefined {
  if (!el) return undefined
  const rect = el.getBoundingClientRect()
  if (!rect.width && !rect.height) return undefined
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    width: rect.width,
    height: rect.height,
    coordinateSpace: "viewport",
  }
}

/** Polls the local voice server; null means offline, undefined means not checked yet. */
function useVoiceServerHealth(url: string) {
  const [health, setHealth] = useState<VoiceServerHealth | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let checking = false
    let previous: string | undefined
    let delay = 5000
    const check = async () => {
      clearTimeout(timer)
      if (checking || document.hidden) return
      checking = true
      const next = await checkLocalVoiceServerHealth(url, { timeoutMs: 1200 })
      checking = false
      if (!alive || document.hidden) return
      const serialized = JSON.stringify(next)
      if (serialized !== previous) {
        previous = serialized
        setHealth(next)
      }
      delay = next ? 5000 : Math.min(60000, delay * 2)
      timer = setTimeout(check, delay)
    }
    void check()
    window.addEventListener("focus", check)
    document.addEventListener("visibilitychange", check)
    return () => {
      alive = false
      clearTimeout(timer)
      window.removeEventListener("focus", check)
      document.removeEventListener("visibilitychange", check)
    }
  }, [url])
  return health
}

function healthLine(health: VoiceServerHealth | null | undefined) {
  if (health === undefined) return { tone: "neutral", text: "Checking the local voice server" }
  if (!health) {
    return { tone: "offline", text: `Offline fallback${speech ? ", browser speech" : ""} · start the server with npm run voice:server` }
  }
  const formatter = health.formatter.mode === "local-llm" ? shortVoiceModel(health.formatter.model) : "bilingual rules"
  if (health.asr.ready) return { tone: "ready", text: `Local ASR connected: ${shortVoiceModel(health.asr.model)} · ${formatter} · $0 local` }
  if (health.asr.loading) return { tone: "busy", text: `Local ASR loading: ${shortVoiceModel(health.asr.model)}` }
  return { tone: "offline", text: health.asr.error ?? "The local speech model did not load." }
}

function VoiceServerStatus() {
  const status = healthLine(useVoiceServerHealth(VOICE_SERVER))
  return <p className="demo-health" data-tone={status.tone}>
    <span className="demo-health-dot corner-round" aria-hidden="true" />
    <span>{status.text}</span>
  </p>
}

function Demo() {
  const [dark, setDark] = useState(() => {
    // An explicit preview theme wins over the OS appearance (`?theme=light` on a dark system).
    const initial = previewTheme ? previewTheme === "dark" : typeof document !== "undefined" && document.documentElement.classList.contains("dark")
      || (typeof window !== "undefined" && typeof window.matchMedia === "function"
        && window.matchMedia("(prefers-color-scheme: dark)").matches)
    if (typeof document !== "undefined") document.documentElement.classList.toggle("dark", initial)
    return initial
  })
  const [comments] = useState(createNoteComments)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [mode, setMode] = useState<"stream" | "instant">("stream")
  const [formatter, setFormatter] = useState<"model" | "rules">("model")
  const [transition, setTransition] = useState<FormatTransitionStyle>("siri-wave")
  const [alignment, setAlignment] = useState<TextJustifyMode>("fast-justify")
  const [notes, setNotes] = useState<DemoNote[]>(() => makeRawNotes())
  const [active, setActive] = useState<string>(INITIAL_NOTES[0].id)
  const [resetVersion, setResetVersion] = useState(0)
  const [canReplay, setCanReplay] = useState(false)
  const voiceHandle = useRef<NoteEditorVoiceHandle | null>(null)
  const formatHandle = useRef<NoteEditorFormatHandle | null>(null)
  const editorHostRef = useRef<HTMLDivElement>(null)
  const replayButtonRef = useRef<HTMLButtonElement>(null)
  const replayAnticipationRef = useRef<SiriWaveAnticipationHandle | null>(null)
  const replayAnticipationCleanupRef = useRef<(() => void) | null>(null)
  const replayHandoffRef = useRef<{ handoff: SiriWaveHandoff; timer: ReturnType<typeof setTimeout> } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const drafts = useRef(new Map<string, NoteEditorSnapshot["blocks"]>())
  const note = notes.find(entry => entry.id === active) ?? notes[0]
  const isVoiceTab = note.id === "voice-sync"
  const theme = dark ? "dark" : "light"
  const posture = useDevicePosture()
  const mobile = posture !== "desktop"
  const shell = useMobileShell(mobile)
  const scrollRef = useRef<HTMLElement>(null)
  const editorRef = useRef<Editor | null>(null)

  const clearReplayAnticipation = () => {
    replayAnticipationCleanupRef.current?.()
    replayAnticipationCleanupRef.current = null
    replayAnticipationRef.current?.cancel()
    replayAnticipationRef.current = null
  }
  const clearReplayHandoff = () => {
    if (replayHandoffRef.current) {
      clearTimeout(replayHandoffRef.current.timer)
      replayHandoffRef.current = null
    }
  }

  useEffect(() => {
    if (typeof document !== "undefined") document.documentElement.classList.toggle("dark", dark)
  }, [dark])
  useEffect(() => () => {
    clearReplayAnticipation()
    clearReplayHandoff()
  }, [])
  useEffect(() => {
    clearReplayAnticipation()
    clearReplayHandoff()
  }, [transition, active, resetVersion])

  useEffect(() => {
    if (canReplay) void loadTransition(transition)
  }, [canReplay, transition])

  // Capture a new seed only on a note switch or reset. Normal edits need no React work.
  const initialBlocks = useMemo(() => drafts.current.get(note.id) ?? note.blocks, [note.id, resetVersion])
  const save = useCallback((snapshot: NoteEditorSnapshot) => {
    drafts.current.set(note.id, snapshot.blocks)
    const records = snapshot.voiceRecords
    if (!records || (records.length === note.records.length && records.every((record, i) => record === note.records[i]))) return
    setNotes(current => current.map(entry => entry.id === note.id ? { ...entry, records } : entry))
  }, [note])

  const resetCurrentNote = () => {
    clearReplayAnticipation()
    clearReplayHandoff()
    const fresh = makeRawNotes().find(entry => entry.id === note.id)
    if (!fresh) return
    drafts.current.delete(note.id)
    setNotes(current => current.map(entry => entry.id === note.id ? fresh : entry))
    setResetVersion(version => version + 1)
    setCanReplay(false)
  }

  const onReplayPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (transition !== "siri-wave" || !canReplay || event.button !== 0) return
    const button = replayButtonRef.current
    const bodyEl = editorHostRef.current?.querySelector<HTMLElement>(".one-editor .one-body")
    const origin = originOfElement(button)
    if (!button || !bodyEl || !origin) return
    clearReplayAnticipation()
    clearReplayHandoff()
    // Content-only press anticipation: the note's words breathe; the editor frame never changes.
    if (!siriWave) return
    const anticipation = siriWave.startSiriWaveAnticipation({
      stageEl: bodyEl,
      targetEl: bodyEl.querySelector<HTMLElement>(".one-note-live") ?? bodyEl,
      origin,
      pointerEvent: event.nativeEvent,
      theme,
    })
    replayAnticipationRef.current = anticipation
    const win = button.ownerDocument.defaultView
    if (!win) return
    const onMove = (e: PointerEvent) => { anticipation.update(e) }
    const onCancel = () => { clearReplayAnticipation() }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") clearReplayAnticipation()
    }
    const onUp = (e: PointerEvent) => {
      replayAnticipationCleanupRef.current?.()
      replayAnticipationCleanupRef.current = null
      const activeAnt = replayAnticipationRef.current
      replayAnticipationRef.current = null
      if (!activeAnt) return
      const target = e.target as Node | null
      if (target && button.contains(target)) {
        const handoff = activeAnt.release()
        clearReplayHandoff()
        const timer = setTimeout(() => { replayHandoffRef.current = null }, 300)
        replayHandoffRef.current = { handoff, timer }
      } else {
        activeAnt.cancel()
      }
    }
    win.addEventListener("pointermove", onMove)
    win.addEventListener("pointerup", onUp, true)
    win.addEventListener("pointercancel", onCancel, true)
    win.addEventListener("keydown", onKeyDown, true)
    replayAnticipationCleanupRef.current = () => {
      win.removeEventListener("pointermove", onMove)
      win.removeEventListener("pointerup", onUp, true)
      win.removeEventListener("pointercancel", onCancel, true)
      win.removeEventListener("keydown", onKeyDown, true)
    }
  }

  const onReplayClick = () => {
    if (!canReplay) return
    let handoff: SiriWaveHandoff | undefined
    if (replayHandoffRef.current) {
      handoff = replayHandoffRef.current.handoff
      clearReplayHandoff()
    } else if (replayAnticipationRef.current) {
      replayAnticipationCleanupRef.current?.()
      replayAnticipationCleanupRef.current = null
      handoff = replayAnticipationRef.current.release()
      replayAnticipationRef.current = null
    }
    const origin = handoff?.origin ?? originOfElement(replayButtonRef.current)
    formatHandle.current?.replayLastTransition({
      style: transition,
      origin,
      pressure: handoff?.pressure,
      handoff,
    })
  }

  const clipInput = <input ref={fileInput} type="file" hidden accept="audio/*,.wav,.mp3,.m4a,.webm,.ogg,.flac"
    onChange={event => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ""
      if (file) void voiceHandle.current?.transcribeClip(file, file.name)
    }} />

  const voiceBar = <section className="demo-voice-bar" aria-label="Voice mode demo">
    <div className="demo-health-row">
      <VoiceServerStatus />
      <div className="demo-segmented" role="group" aria-label="Voice formatter">
        <button type="button" aria-pressed={formatter === "model"} onClick={() => setFormatter("model")}>Local model</button>
        <button type="button" aria-pressed={formatter === "rules"} onClick={() => setFormatter("rules")}>Bilingual rules</button>
      </div>
    </div>
    <div className="demo-voice-actions">
      <span className="demo-label">Samples</span>
      {SAMPLES.map(sample => <Button key={sample.id} type="button" variant="secondary"
        onClick={() => voiceHandle.current?.loadSample(sample.text, { mode })}>{sample.label}</Button>)}
      <div className="demo-segmented" role="group" aria-label="Sample playback">
        <button type="button" aria-pressed={mode === "stream"} onClick={() => setMode("stream")}>Stream</button>
        <button type="button" aria-pressed={mode === "instant"} onClick={() => setMode("instant")}>Instant</button>
      </div>
      <Button type="button" variant="ghost" onClick={() => fileInput.current?.click()}>
        <UploadCloudIcon size={16} />Test audio clip
      </Button>
      {clipInput}
    </div>
  </section>

  const mobileNotes: MobileNote[] = notes.map(entry => ({
    id: entry.id,
    title: entry.title,
    excerpt: excerptOf(drafts.current.get(entry.id) ?? entry.blocks, entry.title) || (entry.id === "voice-sync" ? "Dictate in English and 中文, then format" : ""),
    voiceCount: entry.records.length,
  }))
  const mobileApi: MobileDemoApi | null = mobile ? {
    posture,
    notes: mobileNotes,
    activeId: note.id,
    setActive,
    dark,
    setDark,
    transition,
    setTransition,
    transitionOptions: TRANSITION_OPTIONS,
    alignment,
    setAlignment,
    alignmentOptions: ALIGNMENT_OPTIONS,
    canReplay,
    replay: origin => { if (canReplay) formatHandle.current?.replayLastTransition({ style: transition, origin }) },
    format: origin => { void formatHandle.current?.format({ origin }) },
    canReset: !isVoiceTab,
    reset: resetCurrentNote,
    samples: SAMPLES,
    sampleMode: mode,
    setSampleMode: setMode,
    formatter,
    setFormatter,
    pickClip: () => fileInput.current?.click(),
    health: <VoiceServerStatus />,
    voiceHandle,
    formatHandle,
    editorRef,
    scrollRef,
  } : null

  return <main className="demo">
    {mobile ? null : <header className="demo-header">
      <div className="demo-header-row">
        <span className="demo-brand">Open Note Editor</span>
        <div className="demo-header-actions">
          <Button type="button" variant="ghost" title={`Comment · ${formatShortcut("Mod-Alt-m")}`}
            aria-keyshortcuts={ariaKeyshortcuts("Mod-Alt-m")} onMouseDown={event => event.preventDefault()}
            onClick={comments.start}>Comment</Button>
          <Button type="button" variant="ghost" className="demo-settings-toggle"
            aria-expanded={settingsOpen} aria-controls="demo-settings-panel"
            onClick={() => setSettingsOpen(open => !open)}>
            Demo settings
            <svg className="demo-chevron" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
              fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </Button>
          <Button type="button" variant="ghost" aria-pressed={dark} onClick={() => setDark(current => !current)}>
            {dark ? <Moon size={16} /> : <Sun size={16} />}Dark appearance
          </Button>
        </div>
      </div>
      <div id="demo-settings-panel" className="demo-settings-collapse" data-state={settingsOpen ? "open" : "closed"}
        aria-hidden={!settingsOpen || undefined} inert={!settingsOpen || undefined}>
        <div className="demo-settings-collapse-inner">
          <section className="demo-options-bar" aria-label="Demo settings">
            <div className="demo-options-row">
              <div className="demo-option-group">
                <span className="demo-label" id="demo-transition-label">Transition</span>
                <div className="demo-segmented" role="group" aria-labelledby="demo-transition-label">
                  {TRANSITION_OPTIONS.map(option => (
                    <button key={option.value} type="button" aria-pressed={transition === option.value}
                      onClick={() => setTransition(option.value)}>{option.label}</button>
                  ))}
                </div>
              </div>
              <div className="demo-option-actions">
                <Button type="button" ref={replayButtonRef} variant="ghost" disabled={!canReplay}
                  onPointerDown={onReplayPointerDown} onClick={onReplayClick}>
                  <Play size={16} />Replay transition
                </Button>
                {!isVoiceTab && <Button type="button" variant="ghost" onClick={resetCurrentNote}>
                  <RotateCcw size={16} />Reset to raw
                </Button>}
              </div>
            </div>
            <div className="demo-options-row">
              <div className="demo-option-group">
                <span className="demo-label" id="demo-alignment-label">Alignment</span>
                <div className="demo-segmented" role="group" aria-labelledby="demo-alignment-label">
                  {ALIGNMENT_OPTIONS.map(option => (
                    <button key={option.value} type="button" aria-pressed={alignment === option.value}
                      onClick={() => setAlignment(option.value)}>{option.label}</button>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </header>}
    {mobileApi && posture === "duo-open"
      ? shell ? <shell.DuoSidePane api={mobileApi} /> : <aside className="mob-duo-left one-duo-pane" />
      : null}
    <article className="demo-note" ref={scrollRef}>
      <div className="demo-title-row">
        <h1 className="demo-title">{note.title}</h1>
        {mobile ? null : <div className="demo-notes" role="group" aria-label="Notes">
          {notes.map(entry => <button key={entry.id} type="button" aria-pressed={entry.id === active}
            onClick={() => setActive(entry.id)}>{entry.title}{entry.records.length ? <span className="demo-count" aria-label={`, ${entry.records.length} voice transcripts`}>{entry.records.length}</span> : null}</button>)}
        </div>}
        {mobile ? null : <select
          className="demo-note-select"
          aria-label="Select sample note"
          value={active}
          onChange={event => setActive(event.target.value)}
        >
          {notes.map(entry => (
            <option key={entry.id} value={entry.id}>
              {entry.title}{entry.records.length ? ` (${entry.records.length})` : ""}
            </option>
          ))}
        </select>}
      </div>
      {isVoiceTab && !mobile && voiceBar}
      <div ref={editorHostRef} style={{ position: "relative" }}>
        <NoteEditor noteId={`${note.id}-${resetVersion}`} label={note.title}
          extensions={[comments.extension]}
          initialBlocks={initialBlocks}
          initialVoiceRecords={note.records}
          theme={theme}
          formatTransition={transition}
          textJustify={alignment}
          formatReviewMode="inline"
          requestFormat={requestFormat}
          formatHandleRef={formatHandle}
          onCanReplayChange={setCanReplay}
          voice={voice} voiceServerUrl={VOICE_SERVER} voiceHandleRef={voiceHandle}
          formatVoice={formatter === "rules" ? rulesFormatter : undefined}
          editorRef={editorRef}
          onChange={save} />
        {!mobile && <DemoComments controller={comments} noteId={note.id} />}
      </div>
      {!isVoiceTab && !mobile && voiceBar}
    </article>
    {mobileApi && shell ? <shell.MobileChrome api={mobileApi} /> : null}
    {mobile ? clipInput : null}
  </main>
}

const mountNode = typeof document !== "undefined" ? document.getElementById("app") : null
if (mountNode) createRoot(mountNode).render(<Demo />)
