#!/usr/bin/env node
/**
 * Deterministic motion recorder, strip/diff generator, MP4 exporter, wall-clock benchmark,
 * and Section 3 automated audit suite for `@phil8-li/open-note-editor`.
 *
 * Zero external runtime dependencies (uses repo's existing `esbuild`, Node 24 built-ins,
 * headless Chrome via CDP with WebGL2 SwiftShader, and `ffmpeg` for MP4 output).
 *
 * Examples:
 *   node scripts/motion-record.mjs --baseline --out /tmp/motion/baseline
 *   node scripts/motion-record.mjs --style siri-wave --renderer webgl2 --theme light --out /tmp/m
 *   node scripts/motion-record.mjs --repo ../one-wt-motion --style ink --renderer webgl2 --variant alpha --seed 1234 --mp4 --out /tmp/ink
 *   node scripts/motion-record.mjs --module /path/to/ink-transition.ts --variant beta --seed 1234 --out /tmp/ink
 */

import { spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import {
  computeStaticNoiseMask,
  contrastMap,
  contrastRatio,
  countInkPixels,
  cropImage,
  decodePng,
  diffAlignedRects,
  diffImages,
  encodePng,
  lineInkRetention,
  lineReadabilityScore,
  sampleBackgroundRgb,
} from "./motion-png.mjs"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = resolve(SCRIPT_DIR, "..")
const STRIP_PERCENTS = [0, 4, 8, 16, 25, 33, 42, 50, 62, 75, 88, 100]
const HANDOFF_PERCENTS = [88, 90, 92, 94, 96, 98, 99.5, 99.9]
const READABILITY_THRESHOLD = 0.5

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    repo: DEFAULT_ROOT,
    styles: [],
    renderer: "auto",
    variant: undefined,
    seed: 1234,
    themes: ["light", "dark"],
    note: "rich",
    module: undefined,
    css: undefined,
    out: resolve(tmpdir(), "open-note-editor-motion"),
    strip: true,
    diffs: true,
    mp4: false,
    bench: false,
    audit: false,
    baseline: false,
    saveFrames: false,
    fps: 60,
    width: 760,
    height: 980,
    dpr: 1,
    duration: undefined,
    origin: undefined,
    json: undefined,
    label: undefined,
    readabilityThreshold: READABILITY_THRESHOLD,
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`)
      return argv[++i]
    }
    if (arg === "--help" || arg === "-h") opts.help = true
    else if (arg === "--repo" || arg === "--cwd") opts.repo = resolve(next())
    else if (arg === "--style" || arg === "--styles") opts.styles.push(...next().split(",").map(s => s.trim()).filter(Boolean))
    else if (arg === "--renderer") opts.renderer = next()
    else if (arg === "--variant") opts.variant = next()
    else if (arg === "--seed") opts.seed = Number(next())
    else if (arg === "--theme") {
      const v = next()
      opts.themes = v === "both" ? ["light", "dark"] : v.split(",").map(s => s.trim()).filter(Boolean)
    } else if (arg === "--note") opts.note = next()
    else if (arg === "--module") opts.module = resolve(next())
    else if (arg === "--css") opts.css = resolve(next())
    else if (arg === "--out") opts.out = resolve(next())
    else if (arg === "--strip") opts.strip = true
    else if (arg === "--no-strip") opts.strip = false
    else if (arg === "--diffs") opts.diffs = true
    else if (arg === "--no-diffs") opts.diffs = false
    else if (arg === "--mp4") opts.mp4 = true
    else if (arg === "--no-mp4") opts.mp4 = false
    else if (arg === "--bench") opts.bench = true
    else if (arg === "--no-bench") opts.bench = false
    else if (arg === "--audit") opts.audit = true
    else if (arg === "--no-audit") opts.audit = false
    else if (arg === "--baseline") opts.baseline = true
    else if (arg === "--save-frames") opts.saveFrames = true
    else if (arg === "--fps") opts.fps = Number(next())
    else if (arg === "--width") opts.width = Number(next())
    else if (arg === "--height") opts.height = Number(next())
    else if (arg === "--dpr") opts.dpr = Number(next())
    else if (arg === "--duration") opts.duration = Number(next())
    else if (arg === "--label") opts.label = next()
    else if (arg === "--threshold") opts.readabilityThreshold = Number(next())
    else if (arg === "--json") opts.json = resolve(next())
    else if (arg === "--origin") {
      const [x, y] = next().split(",").map(Number)
      opts.origin = { x, y, coordinateSpace: "stage" }
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  if (opts.baseline) {
    opts.strip = true
    opts.diffs = true
    opts.mp4 = true
    opts.bench = true
    opts.audit = true
    if (!opts.json) opts.json = join(opts.out, "baseline-report.json")
  } else {
    if (!opts.styles.length) opts.styles = [opts.module ? "ink" : "siri-wave"]
    if (!opts.json) opts.json = join(opts.out, "report.json")
  }
  return opts
}

function printHelp() {
  console.log(`Usage: node scripts/motion-record.mjs [options]

Presets:
  --baseline                  Run siri-wave (webgl2 + dom), blueprint, gemini in light & dark
                              with strips, diffs, 1x/0.25x MP4s, CPU benchmarks, and Section 3 audit.

Target options:
  --repo <dir>                Target repository root (default: this repo)
  --style <names>             Comma-separated: siri-wave, blueprint, gemini, ink (default: siri-wave)
  --renderer <mode>           auto | webgl2 | dom (default: auto)
  --module <path>             Custom TS/JS transition module (exports runInkTransform / runFormatTransition)
  --css <path>                Optional companion CSS (auto-detected if sibling .css exists)
  --variant <name>            Variant passed to custom/ink module (e.g. alpha, beta, gamma)
  --seed <int>                Deterministic seed passed to module (default: 1234)
  --theme <light|dark|both>   Theme(s) to record (default: both)
  --note <rich|en|zh|short>   Synthetic note fixture (default: rich)
  --duration <ms>             Override transition duration
  --origin <x,y>              Stage-relative origin coordinates
  --label <prefix>            Override output filename prefix

Output options:
  --out <dir>                 Output directory (default: /tmp/open-note-editor-motion)
  --json <path>               JSON report path (default: <out>/report.json)
  --[no-]strip                12-frame strip PNG + 4x heading zoom (default: on)
  --[no-]diffs                Neighbor diffs + final-vs-live diff PNGs (default: on)
  --[no-]mp4                  Export 1x and 0.25x MP4 via ffmpeg (default: off; on with --baseline)
  --[no-]bench                Wall-clock frame timing benchmark at 1x & 4x CPU (default: off)
  --[no-]audit                Run automated Section 3 checks 1-15 (default: off)
  --save-frames               Also write individual frame PNGs for the 12 percentages
  --fps <n>                   MP4 capture framerate (default: 60)
  --width <px>                Viewport width (default: 760)
  --height <px>               Viewport height (default: 980)
  --dpr <n>                   Device scale factor (default: 1)`)
}

// ---------------------------------------------------------------------------
// Synthetic bilingual fixtures (100% generic, zero network requests)
// ---------------------------------------------------------------------------

const DIAGRAM_SVG = "data:image/svg+xml;utf8," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="72" viewBox="0 0 240 72">`
  + `<rect x="1" y="1" width="238" height="70" rx="8" fill="#e8edf5" stroke="#9aa8bc" stroke-width="1.5"/>`
  + `<rect x="16" y="18" width="56" height="36" rx="5" fill="#ffffff" stroke="#5b6f8a" stroke-width="1.5"/>`
  + `<rect x="92" y="18" width="56" height="36" rx="5" fill="#ffffff" stroke="#5b6f8a" stroke-width="1.5"/>`
  + `<rect x="168" y="18" width="56" height="36" rx="5" fill="#ffffff" stroke="#5b6f8a" stroke-width="1.5"/>`
  + `<line x1="72" y1="36" x2="92" y2="36" stroke="#3b5270" stroke-width="1.5"/>`
  + `<line x1="148" y1="36" x2="168" y2="36" stroke="#3b5270" stroke-width="1.5"/>`
  + `<circle cx="44" cy="36" r="6" fill="#4f6d9a"/><circle cx="120" cy="36" r="6" fill="#4f6d9a"/><circle cx="196" cy="36" r="6" fill="#4f6d9a"/>`
  + `</svg>`,
)

const NOTES = {
  rich: {
    languages: ["en", "zh"],
    headingBlockId: "b-h1",
    zhBlockId: "b-zh-h",
    linkBlockId: "b-link",
    imageBlockId: "b-img",
    raw: [
      { id: "b-h1", type: "paragraph", content: "Quarterly release notes" },
      { id: "b-intro", type: "paragraph", content: "The editor keeps every word unchanged when turning rough drafts into clean structure. This introductory paragraph wraps cleanly across multiple lines so we can verify café accents and baseline rhythm." },
      { id: "b-b1", type: "paragraph", content: "Capture visible lines with a small margin" },
      { id: "b-b2", type: "paragraph", content: "Cancel immediately on typing or resize" },
      { id: "b-b3", type: "paragraph", content: "Verify light and dark contrast separately" },
      { id: "b-zh-h", type: "paragraph", content: "中文排版与混合内容" },
      { id: "b-zh-body", type: "paragraph", content: "在自动排版时保留每一个汉字与英文词组，例如 WebGL2 shader 与 Metal 渲染管线，不拆分词语也不丢失标点。" },
      { id: "b-n1", type: "paragraph", content: "First render both text states once" },
      { id: "b-n2", type: "paragraph", content: "Second animate only the letterforms" },
      { id: "b-c1", type: "checkListItem", props: { checked: true }, content: "Check reduced motion crossfade" },
      { id: "b-c2", type: "checkListItem", props: { checked: false }, content: "Check selection-only pixel diff" },
      { id: "b-quote", type: "quote", content: "Only the letters move. Empty space stays empty." },
      {
        id: "b-link",
        type: "paragraph",
        content: [
          { type: "text", text: "See the ", styles: {} },
          { type: "link", href: "https://example.com/motion", content: [{ type: "text", text: "motion specification", styles: {} }] },
          { type: "text", text: " for limits.", styles: {} },
        ],
      },
      { id: "b-img", type: "image", props: { url: DIAGRAM_SVG, previewWidth: 240, caption: "" } },
    ],
    formatted: [
      { id: "b-h1", type: "heading", props: { level: 2 }, content: "Quarterly release notes" },
      { id: "b-intro", type: "paragraph", content: "The editor keeps every word unchanged when turning rough drafts into clean structure. This introductory paragraph wraps cleanly across multiple lines so we can verify café accents and baseline rhythm." },
      { id: "b-b1", type: "bulletListItem", content: "Capture visible lines with a small margin" },
      { id: "b-b2", type: "bulletListItem", content: "Cancel immediately on typing or resize" },
      { id: "b-b3", type: "bulletListItem", content: "Verify light and dark contrast separately" },
      { id: "b-zh-h", type: "heading", props: { level: 3 }, content: "中文排版与混合内容" },
      { id: "b-zh-body", type: "paragraph", content: "在自动排版时保留每一个汉字与英文词组，例如 WebGL2 shader 与 Metal 渲染管线，不拆分词语也不丢失标点。" },
      { id: "b-n1", type: "numberedListItem", content: "First render both text states once" },
      { id: "b-n2", type: "numberedListItem", content: "Second animate only the letterforms" },
      { id: "b-c1", type: "checkListItem", props: { checked: true }, content: "Check reduced motion crossfade" },
      { id: "b-c2", type: "checkListItem", props: { checked: false }, content: "Check selection-only pixel diff" },
      { id: "b-quote", type: "quote", content: "Only the letters move. Empty space stays empty." },
      {
        id: "b-link",
        type: "paragraph",
        content: [
          { type: "text", text: "See the ", styles: {} },
          { type: "link", href: "https://example.com/motion", content: [{ type: "text", text: "motion specification", styles: {} }] },
          { type: "text", text: " for limits.", styles: {} },
        ],
      },
      { id: "b-img", type: "image", props: { url: DIAGRAM_SVG, previewWidth: 240, caption: "" } },
    ],
  },
  en: {
    languages: ["en"],
    headingBlockId: "e-h1",
    raw: [
      { id: "e-h1", type: "paragraph", content: "Project architecture overview" },
      { id: "e-p1", type: "paragraph", content: "Auto format turns plain text into a structured note. Short lines become headings and runs of lines become lists without changing or dropping any word." },
      { id: "e-b1", type: "paragraph", content: "Fast start with a soft landing" },
      { id: "e-b2", type: "paragraph", content: "Every word changes where it sits" },
      { id: "e-b3", type: "paragraph", content: "Untouched text stays completely still" },
    ],
    formatted: [
      { id: "e-h1", type: "heading", props: { level: 2 }, content: "Project architecture overview" },
      { id: "e-p1", type: "paragraph", content: "Auto format turns plain text into a structured note. Short lines become headings and runs of lines become lists without changing or dropping any word." },
      { id: "e-b1", type: "bulletListItem", content: "Fast start with a soft landing" },
      { id: "e-b2", type: "bulletListItem", content: "Every word changes where it sits" },
      { id: "e-b3", type: "bulletListItem", content: "Untouched text stays completely still" },
    ],
  },
  zh: {
    languages: ["zh"],
    headingBlockId: "z-h1",
    zhBlockId: "z-h1",
    raw: [
      { id: "z-h1", type: "paragraph", content: "会议纪要与行动项" },
      { id: "z-p1", type: "paragraph", content: "自动排版只改变文档结构，不改写原始文字。短句会成为标题，连续条目会整理成列表，方便快速回看与分享。" },
      { id: "z-b1", type: "paragraph", content: "确认浅色与深色模式的文字对比度" },
      { id: "z-b2", type: "paragraph", content: "在输入任意按键时立即结束动画" },
      { id: "z-b3", type: "paragraph", content: "保持撤回操作一步完成" },
    ],
    formatted: [
      { id: "z-h1", type: "heading", props: { level: 2 }, content: "会议纪要与行动项" },
      { id: "z-p1", type: "paragraph", content: "自动排版只改变文档结构，不改写原始文字。短句会成为标题，连续条目会整理成列表，方便快速回看与分享。" },
      { id: "z-b1", type: "bulletListItem", content: "确认浅色与深色模式的文字对比度" },
      { id: "z-b2", type: "bulletListItem", content: "在输入任意按键时立即结束动画" },
      { id: "z-b3", type: "bulletListItem", content: "保持撤回操作一步完成" },
    ],
  },
  short: {
    languages: ["en"],
    headingBlockId: "s-h1",
    raw: [
      { id: "s-h1", type: "paragraph", content: "Morning check-in" },
      { id: "s-p1", type: "paragraph", content: "Keep the note calm and legible from start to finish." },
      { id: "s-b1", type: "paragraph", content: "Ship the recorder" },
      { id: "s-b2", type: "paragraph", content: "Review baseline strips" },
    ],
    formatted: [
      { id: "s-h1", type: "heading", props: { level: 2 }, content: "Morning check-in" },
      { id: "s-p1", type: "paragraph", content: "Keep the note calm and legible from start to finish." },
      { id: "s-b1", type: "bulletListItem", content: "Ship the recorder" },
      { id: "s-b2", type: "bulletListItem", content: "Review baseline strips" },
    ],
  },
}

function blockPlainText(block) {
  if (typeof block.content === "string") return block.content
  if (!Array.isArray(block.content)) return ""
  return block.content.map(item => {
    if (typeof item === "string") return item
    if (typeof item.text === "string") return item.text
    if (Array.isArray(item.content)) return item.content.map(c => c.text ?? "").join("")
    return ""
  }).join("")
}

function toTransitionBlocks(blocks) {
  return blocks.map(b => ({
    id: b.id,
    type: b.type,
    ...(b.props?.level ? { level: b.props.level } : {}),
    ...(typeof b.props?.checked === "boolean" ? { checked: b.props.checked } : {}),
    text: blockPlainText(b),
  }))
}

// ---------------------------------------------------------------------------
// Host page & compositor page bundles
// ---------------------------------------------------------------------------

function makeHostSource({ hasCustomModule, hasCustomCss, hasInkInRepo, hasInkCssInRepo }) {
  return `
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "./src/editor.css"
${hasInkCssInRepo && !hasCustomCss ? 'import "./src/ink-transition.css"' : ""}
${hasCustomCss ? 'import "custom:css"' : ""}
import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { TextSelection } from "@tiptap/pm/state"
import { NoteEditor } from "./src/note-editor.tsx"
import { runFormatTransition, FORMAT_TRANSITION_DURATIONS } from "./src/format-transition.ts"
import {
  runSiriWaveTransform,
  disposeSiriWaveGlPool,
  SIRI_WAVE_DURATION_MS,
  SIRI_WAVE_PARAMS,
  computeSiriWaveUnitFrame,
  computeSiriWavePhase,
} from "./src/siri-wave-transition.ts"
import { runBlueprintTransform, BLUEPRINT_DURATION_MS } from "./src/blueprint-transition.ts"
import { runGeminiTransform, GEMINI_DURATION_MS } from "./src/gemini-transition.ts"
${hasInkInRepo && !hasCustomModule ? 'import * as repoInk from "./src/ink-transition.ts"' : "const repoInk = null"}
${hasCustomModule ? 'import * as customMod from "custom:transition"' : "const customMod = null"}

// ---- Global timer / rAF / WebGL texture tracking for Check 13 & NoteEditor clock ----
const realRAF = window.requestAnimationFrame.bind(window)
const realCAF = window.cancelAnimationFrame.bind(window)
const realPerfNow = performance.now.bind(performance)
const realSetTimeout = window.setTimeout.bind(window)
const realClearTimeout = window.clearTimeout.bind(window)
const realSetInterval = window.setInterval.bind(window)
const realClearInterval = window.clearInterval.bind(window)

const tracker = {
  enabled: false,
  timeouts: new Set(),
  intervals: new Set(),
  rafs: new Set(),
  createdTextures: 0,
  deletedTextures: 0,
  reset() {
    this.timeouts.clear()
    this.intervals.clear()
    this.rafs.clear()
    this.createdTextures = 0
    this.deletedTextures = 0
  },
}

window.setTimeout = (fn, delay, ...args) => {
  if (!tracker.enabled) return realSetTimeout(fn, delay, ...args)
  let id
  const wrapped = typeof fn === "function" ? (...a) => { tracker.timeouts.delete(id); return fn(...a) } : fn
  id = realSetTimeout(wrapped, delay, ...args)
  tracker.timeouts.add(id)
  return id
}
window.clearTimeout = id => { tracker.timeouts.delete(id); return realClearTimeout(id) }
window.setInterval = (fn, delay, ...args) => {
  const id = realSetInterval(fn, delay, ...args)
  if (tracker.enabled) tracker.intervals.add(id)
  return id
}
window.clearInterval = id => { tracker.intervals.delete(id); return realClearInterval(id) }

if (typeof WebGL2RenderingContext !== "undefined") {
  const proto = WebGL2RenderingContext.prototype
  const origCreate = proto.createTexture
  const origDelete = proto.deleteTexture
  proto.createTexture = function (...args) {
    if (tracker.enabled) tracker.createdTextures++
    return origCreate.apply(this, args)
  }
  proto.deleteTexture = function (tex, ...args) {
    if (tracker.enabled && tex) tracker.deletedTextures++
    return origDelete.apply(this, [tex, ...args])
  }
}

// Optional global rAF virtual clock (used ONLY during NoteEditor integration checks)
const globalClock = {
  active: false,
  nowMs: 0,
  nextId: 1,
  queue: new Map(),
  enable(startMs = realPerfNow()) {
    this.active = true
    this.nowMs = startMs
    this.queue.clear()
  },
  disable() {
    this.active = false
    const pending = [...this.queue.values()]
    this.queue.clear()
    for (const cb of pending) realRAF(cb)
  },
  stepTo(ms) {
    this.nowMs = ms
    const batch = [...this.queue.entries()]
    this.queue.clear()
    for (const [id, cb] of batch) {
      tracker.rafs.delete(id)
      try { cb(this.nowMs) } catch (e) { host.errors.push(String(e)) }
    }
  },
  advance(dt) { this.stepTo(this.nowMs + dt) },
  pendingCount() { return this.queue.size },
}

window.requestAnimationFrame = cb => {
  if (globalClock.active) {
    const id = globalClock.nextId++
    globalClock.queue.set(id, cb)
    if (tracker.enabled) tracker.rafs.add(id)
    return id
  }
  if (!tracker.enabled) return realRAF(cb)
  let id
  id = realRAF(t => { tracker.rafs.delete(id); cb(t) })
  tracker.rafs.add(id)
  return id
}
window.cancelAnimationFrame = id => {
  tracker.rafs.delete(id)
  if (globalClock.active && globalClock.queue.delete(id)) return
  return realCAF(id)
}
performance.now = () => globalClock.active ? globalClock.nowMs : realPerfNow()

// Track created WebGL2 contexts so Check 12 can trigger context loss deterministically.
const activeGlContexts = []
const origGetContext = HTMLCanvasElement.prototype.getContext
let blockWebGL = false
HTMLCanvasElement.prototype.getContext = function (type, attrs) {
  if (blockWebGL && (type === "webgl2" || type === "webgl" || type === "experimental-webgl")) return null
  const ctx = origGetContext.call(this, type, attrs)
  if (ctx && (type === "webgl2" || type === "webgl")) {
    activeGlContexts.push({ canvas: this, gl: ctx })
    if (activeGlContexts.length > 32) activeGlContexts.shift()
  }
  return ctx
}

// ---- Helpers ----
const WHOLE_HIDE_CSS =
  ".one-body[data-format-transition] > .one-note-live{visibility:hidden;opacity:0}"
  + ".one-body[data-format-transition] > .one-note-live .bn-editor{visibility:visible}"
  + ".one-body[data-format-transition] .bn-block-outer,.one-body[data-format-transition] .bn-block-content,"
  + ".one-format-stage .bn-block-outer,.one-format-stage .bn-block-content{transition:none!important}"

function sanitizeClone(node) {
  const clone = node.cloneNode(true)
  clone.removeAttribute?.("id")
  for (const el of [clone, ...clone.querySelectorAll("*")]) {
    el.removeAttribute?.("id")
    if (el.getAttribute?.("contenteditable") === "true") el.setAttribute("contenteditable", "false")
    if (el.classList?.contains("ProseMirror-focused")) el.classList.remove("ProseMirror-focused")
    if (el.getAttribute?.("tabindex")) el.setAttribute("tabindex", "-1")
  }
  return clone
}

function waitFrames(n = 2) {
  return new Promise(resolve => {
    const step = k => k <= 0 ? resolve() : realRAF(() => step(k - 1))
    step(n)
  })
}

async function waitImages() {
  const imgs = [...document.querySelectorAll("img")]
  await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(r => {
    img.addEventListener("load", r, { once: true })
    img.addEventListener("error", r, { once: true })
    realSetTimeout(r, 1000)
  })))
}

function setTheme(theme) {
  const dark = theme === "dark"
  document.documentElement.classList.toggle("dark", dark)
  document.documentElement.setAttribute("data-theme", theme)
  document.documentElement.setAttribute("data-color-scheme", theme)
  document.documentElement.style.colorScheme = theme
  document.body.style.background = "var(--background)"
  document.body.style.color = "var(--foreground)"
}

function resolveRunner(style, { renderer, variant, seed } = {}) {
  const custom = customMod ?? (style === "ink" ? repoInk : null)
  if (custom && (style === "ink" || customMod)) {
    const fn = custom.runInkTransform ?? custom.runFormatTransition ?? custom.runTransition ?? custom.default
    if (typeof fn !== "function") throw new Error("Custom module exports no runInkTransform/runFormatTransition function")
    const defaultDur = custom.INK_DURATION_MS ?? 620
    return {
      defaultDurationMs: defaultDur,
      run: opts => fn({
        ...opts,
        ...(variant !== undefined ? { variant } : {}),
        ...(seed !== undefined ? { seed } : {}),
        ...(renderer && renderer !== "auto" ? { renderer } : { renderer }),
      }),
      mod: custom,
    }
  }
  if (style === "siri-wave") {
    return {
      defaultDurationMs: SIRI_WAVE_DURATION_MS,
      run: opts => runSiriWaveTransform({ ...opts, renderer: renderer || "auto" }),
    }
  }
  if (style === "blueprint") {
    return {
      defaultDurationMs: BLUEPRINT_DURATION_MS,
      run: opts => runBlueprintTransform(opts),
    }
  }
  if (style === "gemini") {
    return {
      defaultDurationMs: GEMINI_DURATION_MS,
      run: opts => runGeminiTransform(opts),
    }
  }
  return {
    defaultDurationMs: FORMAT_TRANSITION_DURATIONS[style]?.forward ?? 980,
    run: opts => runFormatTransition(style, opts),
  }
}

function makeScheduler(startMs = 1000) {
  let now = startMs
  let nextId = 1
  const pending = new Map()
  return {
    scheduler: {
      now: () => now,
      requestFrame: cb => { const id = nextId++; pending.set(id, cb); return id },
      cancelFrame: id => { pending.delete(id) },
    },
    get now() { return now },
    get startMs() { return startMs },
    get pendingCount() { return pending.size },
    stepTo(elapsedMs) {
      now = startMs + elapsedMs
      const entries = [...pending.entries()]
      pending.clear()
      for (const [, cb] of entries) cb(now)
    },
    stepRaw(absMs) {
      now = absMs
      const entries = [...pending.entries()]
      pending.clear()
      for (const [, cb] of entries) cb(now)
    },
    syncAnimations(elapsedMs) {
      try {
        for (const anim of document.getAnimations({ subtree: true })) {
          anim.pause()
          anim.currentTime = elapsedMs
        }
      } catch {}
    },
    flushPending() { pending.clear() },
  }
}

function measureLines(container, originX, originY) {
  const lines = []
  if (!container) return lines
  const outers = [...container.querySelectorAll('[data-node-type="blockOuter"]')]
  for (const outer of outers) {
    const blockId = outer.getAttribute("data-id") || ""
    const contentEl = outer.querySelector("[data-content-type]")
    const blockType = contentEl?.getAttribute("data-content-type") || "paragraph"
    if (blockType === "image" || blockType === "divider") continue
    const walker = document.createTreeWalker(outer, NodeFilter.SHOW_TEXT)
    const buckets = []
    let node
    while ((node = walker.nextNode())) {
      const txt = node.nodeValue || ""
      if (!txt.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue
        const x = r.left - originX
        const y = r.top - originY
        let bucket = buckets.find(b => Math.abs(b.cy - (y + r.height / 2)) < Math.max(4, r.height * 0.4))
        if (!bucket) {
          bucket = { x0: x, y0: y, x1: x + r.width, y1: y + r.height, cy: y + r.height / 2, text: "" }
          buckets.push(bucket)
        } else {
          bucket.x0 = Math.min(bucket.x0, x)
          bucket.y0 = Math.min(bucket.y0, y)
          bucket.x1 = Math.max(bucket.x1, x + r.width)
          bucket.y1 = Math.max(bucket.y1, y + r.height)
        }
        bucket.text += txt
      }
    }
    buckets.sort((a, b) => a.y0 - b.y0)
    buckets.forEach((b, lineIndex) => {
      lines.push({
        blockId,
        blockType,
        lineIndex,
        text: outer.textContent?.trim().slice(0, 60) || b.text.trim().slice(0, 60),
        rect: { x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 },
      })
    })
  }
  return lines
}

function parseRgbCss(str) {
  const m = String(str).match(/rgba?\\((\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)[,\\s]+(\\d+(?:\\.\\d+)?)/)
  if (!m) return null
  return [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))]
}

// Resolve any CSS color (including oklch) to sRGB [r,g,b] via a 1x1 canvas.
const colorCanvas = document.createElement("canvas")
colorCanvas.width = colorCanvas.height = 1
const colorCtx = colorCanvas.getContext("2d", { willReadFrequently: true })
function resolveColorRgb(cssColor) {
  if (!colorCtx) return parseRgbCss(cssColor)
  colorCtx.clearRect(0, 0, 1, 1)
  colorCtx.fillStyle = "#000000"
  colorCtx.fillStyle = cssColor
  colorCtx.fillRect(0, 0, 1, 1)
  const d = colorCtx.getImageData(0, 0, 1, 1).data
  return [d[0], d[1], d[2]]
}

function checkWebGL2Info() {
  const c = document.createElement("canvas")
  const gl = c.getContext("webgl2", { failIfMajorPerformanceCaveat: false })
  if (!gl) return { available: false }
  const dbg = gl.getExtension("WEBGL_debug_renderer_info")
  const info = {
    available: true,
    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    version: gl.getParameter(gl.VERSION),
    autoAvailable: Boolean(document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true })),
  }
  gl.getExtension("WEBGL_lose_context")?.loseContext()
  return info
}

// ---- Host API ----
let reactRoot = null
let editor = null
let activeStage = null
let activeRun = null
let cachedRawClone = null
let cachedFormattedClone = null
let cachedMeta = null
let formatDelayedResolve = null
let editorProps = {}

const host = window.host = {
  errors: [],
  format: null,
  changes: 0,
  ready: false,
  webgl2: checkWebGL2Info(),
  view: () => editor?.prosemirrorView ?? null,
  blocks: () => {
    const all = []
    editor?.prosemirrorView?.state.doc.firstChild.forEach(node => {
      all.push({ id: node.attrs.id, type: node.firstChild.type.name, text: node.firstChild.textContent, level: node.firstChild.attrs?.level })
    })
    return all
  },
  clearErrors() { this.errors.length = 0 },
  setTheme,
  disposeSiriWaveGlPool,
  tracker,
  globalClock,
  setBlockWebGL(flag) { blockWebGL = Boolean(flag) },

  async mountEditor(props) {
    this.unmountEditor()
    const mount = document.getElementById("root")
    reactRoot = createRoot(mount, { onUncaughtError: e => host.errors.push(String(e)) })
    editorProps = { ...props }
    flushSync(() => {
      reactRoot.render(createElement(NoteEditor, {
        noteId: props.noteId ?? "note-" + Math.random().toString(36).slice(2, 7),
        editorRef: v => { editor = v },
        formatHandleRef: v => { host.format = v },
        textJustify: "none",
        onChange: () => { host.changes++ },
        ...editorProps,
      }))
    })
    await document.fonts.ready
    await waitImages()
    await waitFrames(3)
    // Blur so no blinking caret contaminates pixel diffs.
    if (document.activeElement && typeof document.activeElement.blur === "function") document.activeElement.blur()
    await waitFrames(1)
  },

  unmountEditor() {
    this.teardownStage()
    if (reactRoot) {
      flushSync(() => reactRoot.unmount())
      reactRoot = null
    }
    editor = null
    host.format = null
  },

  async prepareFixture({ theme, rawBlocks, formattedBlocks, rawTranscript, transitionBlocks, languages, headingBlockId, zhBlockId, linkBlockId, imageBlockId }) {
    this.teardownStage()
    setTheme(theme)
    const shell = document.getElementById("root")
    shell.style.width = ""
    // 1. Mount raw and capture exact BlockNote DOM clone.
    await this.mountEditor({ theme, initialBlocks: rawBlocks, editable: false, noteId: "raw-" + theme })
    const rawBody = document.querySelector(".one-body")
    const rawContainer = rawBody.querySelector(".one-note-live .bn-container")
    cachedRawClone = sanitizeClone(rawContainer)

    // 2. Mount formatted (live editable=false to suppress side menu/toolbar noise? Keep editable=false for clean strip; NoteEditor audit uses editable=true).
    await this.mountEditor({ theme, initialBlocks: formattedBlocks, editable: false, noteId: "fmt-" + theme })
    const body = document.querySelector(".one-body")
    const fmtContainer = body.querySelector(".one-note-live .bn-container")
    cachedFormattedClone = sanitizeClone(fmtContainer)
    const byId = new Map(transitionBlocks.map(b => [b.id, b]))
    cachedFormattedClone.querySelectorAll('[data-node-type="blockOuter"]').forEach((node, idx) => {
      const id = node.getAttribute("data-id") ?? transitionBlocks[idx]?.id ?? ("block-" + idx)
      const meta = byId.get(id) ?? transitionBlocks[idx]
      node.setAttribute("data-voice-block-id", id)
      node.setAttribute("data-voice-block-type", meta?.type ?? "paragraph")
      if (meta?.type === "heading") node.setAttribute("data-level", String(meta.level === 3 ? 3 : 2))
    })

    // Measure crop box from .one-body (ensure even dimensions for libx264).
    const bodyRect = body.getBoundingClientRect()
    const rawHeightProbe = document.createElement("div")
    rawHeightProbe.className = "one-format-stage"
    rawHeightProbe.style.visibility = "hidden"
    const rw = document.createElement("div")
    rw.className = "one-format-raw"
    rw.appendChild(cachedRawClone.cloneNode(true))
    rawHeightProbe.appendChild(rw)
    body.appendChild(rawHeightProbe)
    const rawBottom = rw.getBoundingClientRect().bottom
    rawHeightProbe.remove()

    const maxBottom = Math.min(window.innerHeight - 8, Math.max(bodyRect.bottom, rawBottom) + 8)
    let x = Math.max(0, Math.floor(bodyRect.left))
    let y = Math.max(0, Math.floor(bodyRect.top))
    let w = Math.min(window.innerWidth - x, Math.ceil(bodyRect.width))
    let h = Math.max(40, Math.ceil(maxBottom - y))
    if (w % 2 === 1) w--
    if (h % 2 === 1) h--
    const clip = { x, y, width: w, height: h }

    // Theme colors for Check 15.
    const bodyCs = getComputedStyle(document.body)
    const editorEl = body.querySelector(".bn-editor")
    const edCs = getComputedStyle(editorEl)
    const bgRgb = resolveColorRgb(bodyCs.backgroundColor)
    const fgRgb = resolveColorRgb(edCs.color)

    // Measure heading crop rect (in clip-relative coords) + line rects for raw and formatted.
    const fmtLines = measureLines(body.querySelector(".one-note-live"), clip.x, clip.y)
    let headingRect = null
    if (headingBlockId) {
      const hEl = body.querySelector(\`[data-node-type="blockOuter"][data-id="\${CSS.escape(headingBlockId)}"] .bn-inline-content\`)
        ?? body.querySelector(\`[data-node-type="blockOuter"][data-id="\${CSS.escape(headingBlockId)}"]\`)
      if (hEl) {
        const range = document.createRange()
        range.selectNodeContents(hEl)
        const r = range.getBoundingClientRect()
        const box = r.width > 0 ? r : hEl.getBoundingClientRect()
        headingRect = { x: box.left - clip.x - 4, y: box.top - clip.y - 4, w: box.width + 8, h: box.height + 8 }
      }
    }
    let zhRect = null
    if (zhBlockId) {
      const zEl = body.querySelector(\`[data-node-type="blockOuter"][data-id="\${CSS.escape(zhBlockId)}"]\`)
      if (zEl) {
        const r = zEl.getBoundingClientRect()
        zhRect = { x: r.left - clip.x, y: r.top - clip.y, w: r.width, h: r.height }
      }
    }
    const linkHref = linkBlockId ? (body.querySelector(\`[data-id="\${CSS.escape(linkBlockId)}"] a\`)?.getAttribute("href") ?? null) : null
    const imgEl = imageBlockId ? body.querySelector(\`[data-id="\${CSS.escape(imageBlockId)}"] img\`) : null
    const imageInfo = imgEl ? { complete: imgEl.complete, naturalWidth: imgEl.naturalWidth, naturalHeight: imgEl.naturalHeight } : null
    const liveText = body.querySelector(".one-note-live .bn-editor")?.textContent ?? ""

    // Also measure raw lines once by briefly mounting stage.
    this.mountStage("probe")
    activeStage.formattedWrap.style.visibility = "hidden"
    await waitFrames(1)
    const rawLines = measureLines(activeStage.rawWrap, clip.x, clip.y)
    this.teardownStage()
    await waitFrames(1)

    cachedMeta = { theme, rawTranscript, transitionBlocks, languages, clip, rawLines, fmtLines, headingRect, zhRect, bgRgb, fgRgb, linkHref, imageInfo, liveText }
    return { clip, rawLines, fmtLines, headingRect, zhRect, bgRgb, fgRgb, linkHref, imageInfo, liveTextLength: liveText.length }
  },

  mountStage(styleTag = "siri-wave") {
    this.teardownStage()
    const body = document.querySelector(".one-body")
    if (!body || !cachedRawClone || !cachedFormattedClone) throw new Error("Fixture not prepared")
    const stage = document.createElement("div")
    stage.className = "one-format-stage one-bp-stage"
    stage.setAttribute("aria-hidden", "true")
    stage.inert = true
    const hide = document.createElement("style")
    hide.textContent = WHOLE_HIDE_CSS
    const rawWrap = document.createElement("div")
    rawWrap.className = "one-format-raw"
    rawWrap.appendChild(cachedRawClone.cloneNode(true))
    const formattedWrap = document.createElement("div")
    formattedWrap.className = "one-format-formatted"
    formattedWrap.appendChild(cachedFormattedClone.cloneNode(true))
    stage.append(hide, rawWrap, formattedWrap)
    body.appendChild(stage)
    body.setAttribute("data-format-transition", styleTag)
    activeStage = { body, stage, rawWrap, formattedWrap, hide }
  },

  async setStagePreview(mode) {
    // mode: "raw" | "formatted" | "live"
    if (mode === "live") {
      this.teardownStage()
      await waitFrames(2)
      return
    }
    if (!activeStage) this.mountStage("preview")
    activeStage.rawWrap.style.visibility = mode === "raw" ? "visible" : "hidden"
    activeStage.rawWrap.style.opacity = mode === "raw" ? "1" : "0"
    activeStage.formattedWrap.style.visibility = mode === "formatted" ? "visible" : "hidden"
    activeStage.formattedWrap.style.opacity = mode === "formatted" ? "1" : "0"
    await waitFrames(2)
  },

  teardownStage() {
    if (activeRun) {
      try { activeRun.handle.cancel() } catch {}
      activeRun = null
    }
    if (activeStage) {
      activeStage.stage.remove()
      activeStage.body.removeAttribute("data-format-transition")
      activeStage = null
    }
  },

  async startDeterministic({ style, renderer, variant, seed, durationMs, origin, reducedMotion = false }) {
    this.mountStage(style)
    const { stage, rawWrap, formattedWrap } = activeStage
    rawWrap.style.visibility = ""
    rawWrap.style.opacity = ""
    formattedWrap.style.visibility = ""
    formattedWrap.style.opacity = ""
    const runner = resolveRunner(style, { renderer, variant, seed })
    const clock = makeScheduler(1000)
    const phases = []
    let completed = false
    let outcome = null
    const dur = durationMs ?? runner.defaultDurationMs
    const tSetup0 = realPerfNow()
    const handle = runner.run({
      stageEl: stage,
      rawEl: rawWrap,
      formattedEl: formattedWrap,
      rawTranscript: cachedMeta.rawTranscript,
      formattedBlocks: cachedMeta.transitionBlocks,
      detectedLanguages: cachedMeta.languages,
      theme: cachedMeta.theme,
      durationMs: durationMs,
      reducedMotion,
      origin: origin ?? { x: cachedMeta.clip.width * 0.5, y: 12, coordinateSpace: "stage" },
      scheduler: clock.scheduler,
      onPhaseChange: p => phases.push({ phase: p, elapsedMs: clock.now - clock.startMs }),
      onComplete: () => { completed = true },
    })
    const setupMs = realPerfNow() - tSetup0
    const actualDuration = typeof handle.durationMs === "number" ? handle.durationMs : dur
    handle.finished.then(o => { outcome = o }, () => {})
    activeRun = { handle, clock, phases, durationMs: actualDuration, get completed() { return completed }, get outcome() { return outcome }, style, renderer }
    // Anchor frame 0 inside a real rAF so blueprint/gemini record startTime = startMs and WebGL2 composites.
    await new Promise(resolve => realRAF(() => {
      clock.stepTo(0)
      clock.syncAnimations(0)
      resolve()
    }))
    await waitFrames(2)
    return {
      durationMs: actualDuration,
      actualRenderer: handle.renderer ?? stage.querySelector("[data-sw-renderer]")?.getAttribute("data-sw-renderer") ?? (stage.querySelector("canvas") ? "webgl2" : "dom"),
      setupMs: Number(setupMs.toFixed(2)),
    }
  },

  isEffectActive() {
    if (!activeStage) return false
    const { stage, rawWrap, formattedWrap } = activeStage
    const isVisibleNode = el => {
      if (!el || !el.isConnected) return false
      const cs = getComputedStyle(el)
      return cs.display !== "none" && cs.visibility !== "hidden" && parseFloat(cs.opacity || "1") > 0.002
    }
    const hasVisiblePaint = root => {
      if (!isVisibleNode(root)) return false
      if (root.tagName === "CANVAS" || root.tagName === "IMG") return true
      // Walk descendants: a wrapper layer whose children/SVG shapes all faded to opacity 0 paints nothing.
      const stack = [root]
      while (stack.length) {
        const el = stack.pop()
        if (!isVisibleNode(el)) continue
        const tag = el.tagName.toUpperCase()
        if (tag === "CANVAS" || tag === "IMG" || tag === "LINE" || tag === "PATH" || tag === "RECT" || tag === "CIRCLE" || tag === "TEXT" || tag === "POLYLINE") {
          const opAttr = el.getAttribute?.("opacity")
          if (opAttr !== null && parseFloat(opAttr) <= 0.002) continue
          return true
        }
        if (el.children.length === 0) {
          const cs = getComputedStyle(el)
          const hasBg = cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent"
          const hasBgImg = cs.backgroundImage && cs.backgroundImage !== "none"
          const hasBorder = parseFloat(cs.borderTopWidth || "0") > 0 || parseFloat(cs.borderLeftWidth || "0") > 0
          const hasText = Boolean(el.textContent && el.textContent.trim().length > 0)
          if (hasBg || hasBgImg || hasBorder || hasText) return true
        } else {
          for (const c of el.children) stack.push(c)
        }
      }
      return false
    }
    for (const child of stage.children) {
      if (child === rawWrap || child === formattedWrap || child.tagName === "STYLE") continue
      if (hasVisiblePaint(child)) return true
    }
    if (isVisibleNode(rawWrap) && parseFloat(getComputedStyle(rawWrap).opacity || "1") > 0.002) {
      // Raw wrapper still visible while transitioning (only count if raw != hidden)
      return true
    }
    const fmtCs = getComputedStyle(formattedWrap)
    if (parseFloat(fmtCs.opacity || "1") < 0.998) return true
    const mask = fmtCs.maskImage || fmtCs.webkitMaskImage || "none"
    if (mask !== "none" && mask !== "") return true
    if (formattedWrap.style.color || formattedWrap.style.getPropertyValue("--bn-colors-editor-text")) return true
    if (formattedWrap.querySelector("[data-gem-block-tint]")) return true
    if (formattedWrap.querySelector('[data-node-type="blockOuter"][style*="transform"]')) return true
    return false
  },

  async probeLastEffectMs({ style, renderer, variant, seed, durationMs, origin }) {
    this.mountStage(style)
    const { stage, rawWrap, formattedWrap } = activeStage
    const runner = resolveRunner(style, { renderer, variant, seed })
    const clock = makeScheduler(8000)
    const handle = runner.run({
      stageEl: stage,
      rawEl: rawWrap,
      formattedEl: formattedWrap,
      rawTranscript: cachedMeta.rawTranscript,
      formattedBlocks: cachedMeta.transitionBlocks,
      detectedLanguages: cachedMeta.languages,
      theme: cachedMeta.theme,
      durationMs,
      origin: origin ?? { x: cachedMeta.clip.width * 0.5, y: 12, coordinateSpace: "stage" },
      scheduler: clock.scheduler,
    })
    const dur = typeof handle.durationMs === "number" ? handle.durationMs : (durationMs ?? runner.defaultDurationMs)
    let done = false
    handle.finished.then(() => { done = true }, () => {})
    clock.stepTo(0)
    let lastActive = this.isEffectActive() ? 0 : null
    // Scan at 2ms resolution; stop early if completed.
    const step = 2
    for (let ms = step; ms < dur && !done; ms += step) {
      clock.stepTo(ms)
      if (!done && this.isEffectActive()) lastActive = ms
    }
    if (!done) {
      const endMs = Math.max(0, dur - 0.1)
      clock.stepTo(endMs)
      if (!done && this.isEffectActive()) lastActive = Number(endMs.toFixed(1))
    }
    handle.cancel()
    this.teardownStage()
    // Refine to 0.5ms around [lastActive, lastActive + step] with a second fast pass.
    if (lastActive !== null && lastActive + step < dur) {
      this.mountStage(style)
      const clock2 = makeScheduler(9000)
      const h2 = runner.run({
        stageEl: activeStage.stage,
        rawEl: activeStage.rawWrap,
        formattedEl: activeStage.formattedWrap,
        rawTranscript: cachedMeta.rawTranscript,
        formattedBlocks: cachedMeta.transitionBlocks,
        detectedLanguages: cachedMeta.languages,
        theme: cachedMeta.theme,
        durationMs,
        origin: origin ?? { x: cachedMeta.clip.width * 0.5, y: 12, coordinateSpace: "stage" },
        scheduler: clock2.scheduler,
      })
      let done2 = false
      h2.finished.then(() => { done2 = true }, () => {})
      clock2.stepTo(0)
      if (lastActive > 0) clock2.stepTo(lastActive)
      for (let ms = lastActive + 0.5; ms <= Math.min(dur - 0.1, lastActive + step) && !done2; ms += 0.5) {
        clock2.stepTo(ms)
        if (!done2 && this.isEffectActive()) lastActive = Number(ms.toFixed(1))
      }
      h2.cancel()
      this.teardownStage()
    }
    return { durationMs: dur, lastVisibleEffectMs: lastActive }
  },

  async stepDeterministic(elapsedMs) {
    if (!activeRun) throw new Error("No active run")
    const { clock } = activeRun
    await new Promise(resolve => realRAF(() => {
      clock.stepTo(elapsedMs)
      clock.syncAnimations(elapsedMs)
      resolve()
    }))
    await waitFrames(2)
    const stage = activeStage?.stage
    const layer = stage?.querySelector(".one-sw-layer, .one-bp-layer, .one-gem-layer, .one-ink-layer, [data-ink-layer], [data-transition-layer]")
    const canvas = stage?.querySelector("canvas")
    return {
      elapsedMs,
      completed: activeRun.completed,
      outcome: activeRun.outcome,
      pendingFrames: clock.pendingCount,
      layerPresent: Boolean(layer),
      layerOpacity: layer ? getComputedStyle(layer).opacity : null,
      targetOpacity: activeStage ? getComputedStyle(activeStage.formattedWrap).opacity : null,
      targetMask: activeStage ? getComputedStyle(activeStage.formattedWrap).maskImage : null,
      canvasPresent: Boolean(canvas),
    }
  },

  async settleDeterministic() {
    if (!activeRun) return
    activeRun.handle.settle()
    await waitFrames(2)
    const out = { completed: activeRun.completed, outcome: activeRun.outcome, phases: activeRun.phases }
    activeRun = null
    return out
  },

  // Compute analytic readability for siri-wave (pure unit frame math).
  analyticSiriWave(durationMs = SIRI_WAVE_DURATION_MS) {
    const steps = 200
    const waveSamples = [0, 0.1, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 1.0]
    let maxUnreadableDomMs = 0
    let maxUnreadableGlMs = 0
    let worstS = 0
    let minVisAt75 = 1
    for (const s of waveSamples) {
      let curDom = 0, bestDom = 0, curGl = 0, bestGl = 0
      const dt = durationMs / steps
      for (let i = 0; i <= steps; i++) {
        const t = i / steps
        const fDom = computeSiriWaveUnitFrame(s, t, { crestWidth: SIRI_WAVE_PARAMS.crestWidth * SIRI_WAVE_PARAMS.domCrestScale })
        const fGl = computeSiriWaveUnitFrame(s, t, { crestWidth: SIRI_WAVE_PARAMS.crestWidth })
        const visDom = Math.max(fDom.dissolve, fDom.emerge)
        const visGl = Math.max(1 - fGl.morph, fGl.morph)
        if (visDom < 0.5) { curDom += dt; if (curDom > bestDom) bestDom = curDom } else curDom = 0
        if (visGl < 0.5) { curGl += dt; if (curGl > bestGl) bestGl = curGl } else curGl = 0
        if (Math.abs(t - 0.75) < 0.003) minVisAt75 = Math.min(minVisAt75, fDom.emerge)
      }
      if (bestDom > maxUnreadableDomMs) { maxUnreadableDomMs = bestDom; worstS = s }
      if (bestGl > maxUnreadableGlMs) maxUnreadableGlMs = bestGl
    }
    return {
      maxUnreadableDomMs: Math.round(maxUnreadableDomMs),
      maxUnreadableGlMs: Math.round(maxUnreadableGlMs),
      worstWaveS: worstS,
      minEmergeAt75: Number(minVisAt75.toFixed(3)),
      coolEndMs: Math.round(SIRI_WAVE_PARAMS.coolEnd * durationMs),
      handoffStartMs: Math.round(SIRI_WAVE_PARAMS.handoffStart * durationMs),
    }
  },

  // Wall-clock frame interval benchmark (real rAF + Long Tasks via PerformanceObserver).
  async benchRealClock({ style, renderer, variant, seed, runs = 4 }) {
    const runner = resolveRunner(style, { renderer, variant, seed })
    const allIntervals = []
    const setupTimes = []
    const runDurations = []
    const longTasks = []
    let observer = null
    if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
      observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          longTasks.push({ duration: Number(entry.duration.toFixed(2)), startTime: Number(entry.startTime.toFixed(2)) })
        }
      })
      try { observer.observe({ type: "longtask", buffered: false }) } catch { observer = null }
    }
    for (let r = 0; r < runs; r++) {
      this.mountStage(style)
      const { stage, rawWrap, formattedWrap } = activeStage
      await waitFrames(2)
      const intervals = []
      let prev = null
      const wrappedScheduler = {
        now: () => realPerfNow(),
        requestFrame: cb => realRAF(ts => {
          const now = realPerfNow()
          if (prev !== null) intervals.push(now - prev)
          prev = now
          cb(now)
        }),
        cancelFrame: id => realCAF(id),
      }
      const t0 = realPerfNow()
      const handle = runner.run({
        stageEl: stage,
        rawEl: rawWrap,
        formattedEl: formattedWrap,
        rawTranscript: cachedMeta.rawTranscript,
        formattedBlocks: cachedMeta.transitionBlocks,
        detectedLanguages: cachedMeta.languages,
        theme: cachedMeta.theme,
        origin: { x: cachedMeta.clip.width * 0.5, y: 12, coordinateSpace: "stage" },
        scheduler: wrappedScheduler,
      })
      const setupMs = realPerfNow() - t0
      setupTimes.push(setupMs)
      await handle.finished
      runDurations.push(realPerfNow() - t0)
      allIntervals.push(...intervals)
      this.teardownStage()
      await waitFrames(2)
    }
    observer?.disconnect()
    allIntervals.sort((a, b) => a - b)
    const pct = (arr, p) => arr.length ? Number(arr[Math.min(arr.length - 1, Math.floor(arr.length * p))].toFixed(2)) : 0
    return {
      runs,
      frames: allIntervals.length,
      p50Ms: pct(allIntervals, 0.5),
      p95Ms: pct(allIntervals, 0.95),
      maxMs: pct(allIntervals, 1),
      meanSetupMs: Number((setupTimes.reduce((a, b) => a + b, 0) / Math.max(1, setupTimes.length)).toFixed(2)),
      maxSetupMs: Number(Math.max(0, ...setupTimes).toFixed(2)),
      meanWallMs: Number((runDurations.reduce((a, b) => a + b, 0) / Math.max(1, runDurations.length)).toFixed(1)),
      longTaskCount: longTasks.length,
      maxLongTaskMs: longTasks.length ? Number(Math.max(...longTasks.map(l => l.duration)).toFixed(2)) : 0,
    }
  },

  // Check 11: reduced motion
  async checkReducedMotion({ style, renderer, variant, seed, viaOption }) {
    this.mountStage(style)
    const { stage, rawWrap, formattedWrap } = activeStage
    const runner = resolveRunner(style, { renderer, variant, seed })
    const clock = makeScheduler(2000)
    const handle = runner.run({
      stageEl: stage,
      rawEl: rawWrap,
      formattedEl: formattedWrap,
      rawTranscript: cachedMeta.rawTranscript,
      formattedBlocks: cachedMeta.transitionBlocks,
      detectedLanguages: cachedMeta.languages,
      theme: cachedMeta.theme,
      reducedMotion: viaOption ? true : undefined,
      scheduler: clock.scheduler,
    })
    clock.stepTo(0)
    clock.stepTo(80)
    await waitFrames(1)
    const midLayers = stage.querySelectorAll(".one-sw-layer, .one-bp-layer, .one-gem-layer, .one-ink-layer, canvas, svg").length
    const midFilter = getComputedStyle(formattedWrap).filter
    const midTransform = getComputedStyle(formattedWrap).transform
    let doneAt160 = false
    handle.finished.then(() => { doneAt160 = true })
    clock.stepTo(160)
    await Promise.resolve()
    await waitFrames(1)
    const stillPending = clock.pendingCount
    const reportedDur = handle.durationMs ?? null
    handle.cancel()
    this.teardownStage()
    return {
      pass: (reportedDur === null || reportedDur <= 160) && doneAt160 && midLayers === 0 && (midFilter === "none" || !midFilter),
      reportedDurationMs: reportedDur,
      doneAt160,
      stillPending,
      midLayers,
      midFilter,
      midTransform,
      actualRenderer: handle.renderer ?? null,
    }
  },

  // Check 12: failure modes (no GPU, lost context, slow first frame)
  async checkFailures({ style, renderer, variant, seed }) {
    const runner = resolveRunner(style, { renderer, variant, seed })
    const results = {}

    // 12a: No GPU (getContext('webgl2') returns null)
    this.clearErrors()
    blockWebGL = true
    disposeSiriWaveGlPool()
    try {
      this.mountStage(style)
      const clock = makeScheduler(3000)
      const h = runner.run({
        stageEl: activeStage.stage,
        rawEl: activeStage.rawWrap,
        formattedEl: activeStage.formattedWrap,
        rawTranscript: cachedMeta.rawTranscript,
        formattedBlocks: cachedMeta.transitionBlocks,
        theme: cachedMeta.theme,
        scheduler: clock.scheduler,
      })
      clock.stepTo(0)
      clock.stepTo(runner.defaultDurationMs)
      await h.finished
      const residual = activeStage.stage.querySelectorAll("canvas, .one-sw-layer, .one-bp-layer, .one-gem-layer, .one-ink-layer").length
      results.noGpu = { pass: host.errors.length === 0 && residual === 0, errors: [...host.errors], residual, renderer: h.renderer ?? null }
    } catch (e) {
      results.noGpu = { pass: false, error: String(e) }
    } finally {
      blockWebGL = false
      this.teardownStage()
    }

    // 12b: Lost WebGL context mid-run
    this.clearErrors()
    disposeSiriWaveGlPool()
    activeGlContexts.length = 0
    if (renderer === "webgl2" || style === "ink") {
      try {
        this.mountStage(style)
        const clock = makeScheduler(4000)
        let outcome = null
        const h = runner.run({
          stageEl: activeStage.stage,
          rawEl: activeStage.rawWrap,
          formattedEl: activeStage.formattedWrap,
          rawTranscript: cachedMeta.rawTranscript,
          formattedBlocks: cachedMeta.transitionBlocks,
          theme: cachedMeta.theme,
          scheduler: clock.scheduler,
        })
        h.finished.then(o => { outcome = o })
        clock.stepTo(0)
        clock.stepTo(runner.defaultDurationMs * 0.3)
        const canvas = activeStage.stage.querySelector("canvas")
        const entry = activeGlContexts.find(e => e.canvas === canvas) ?? activeGlContexts.at(-1)
        let triggered = false
        if (entry?.gl) {
          triggered = true
          entry.gl.getExtension("WEBGL_lose_context")?.loseContext()
          canvas?.dispatchEvent(new Event("webglcontextlost"))
        }
        await waitFrames(2)
        await Promise.resolve()
        if (!outcome) clock.stepTo(runner.defaultDurationMs)
        await waitFrames(1)
        const residual = activeStage.stage.querySelectorAll("canvas, .one-sw-layer, .one-bp-layer, .one-gem-layer, .one-ink-layer").length
        const fmtOpacity = getComputedStyle(activeStage.formattedWrap).opacity
        results.lostContext = {
          pass: host.errors.length === 0 && outcome !== null && residual === 0 && Number(fmtOpacity) >= 0.99,
          triggered,
          outcome,
          residual,
          fmtOpacity,
          errors: [...host.errors],
        }
      } catch (e) {
        results.lostContext = { pass: false, error: String(e) }
      } finally {
        this.teardownStage()
      }
    } else {
      results.lostContext = { pass: true, skipped: "non-WebGL2 renderer" }
    }

    // 12c: Slow first frame (> 250ms delay before first frame ticks -> should skip animation immediately)
    this.clearErrors()
    try {
      this.mountStage(style)
      let now = 5000
      let nextId = 1
      const pending = new Map()
      const slowScheduler = {
        now: () => now,
        requestFrame: cb => { const id = nextId++; pending.set(id, cb); return id },
        cancelFrame: id => pending.delete(id),
      }
      let outcome = null
      const h = runner.run({
        stageEl: activeStage.stage,
        rawEl: activeStage.rawWrap,
        formattedEl: activeStage.formattedWrap,
        rawTranscript: cachedMeta.rawTranscript,
        formattedBlocks: cachedMeta.transitionBlocks,
        theme: cachedMeta.theme,
        scheduler: slowScheduler,
      })
      h.finished.then(o => { outcome = o })
      // Simulate 320ms stall before the very first frame callback fires.
      now = 5320
      const firstBatch = [...pending.entries()]
      pending.clear()
      for (const [, cb] of firstBatch) cb(now)
      await Promise.resolve()
      const layersAfterSlowFirst = activeStage.stage.querySelectorAll(".one-sw-layer, .one-bp-layer, .one-gem-layer, .one-ink-layer").length
      const skipped = outcome !== null && pending.size === 0 && layersAfterSlowFirst === 0
      h.cancel()
      results.slowFirstFrame = {
        pass: skipped,
        skipped,
        outcome,
        pendingAfterFirstTick: pending.size,
        layersAfterSlowFirst,
        errors: [...host.errors],
      }
    } catch (e) {
      results.slowFirstFrame = { pass: false, error: String(e) }
    } finally {
      this.teardownStage()
    }

    return results
  },

  // Check 13: zero residuals after end, cancel, and 50 fast runs
  async checkResiduals({ style, renderer, variant, seed }) {
    disposeSiriWaveGlPool()
    this.mountStage(style)
    const { stage, rawWrap, formattedWrap } = activeStage
    rawWrap.style.cssText = ""
    formattedWrap.style.cssText = ""
    stage.style.cssText = ""
    const runner = resolveRunner(style, { renderer, variant, seed })

    const snapshot = () => ({
      stageChildren: stage.children.length,
      stageStyle: stage.getAttribute("style") || "",
      rawStyle: rawWrap.getAttribute("style") || "",
      fmtStyle: formattedWrap.getAttribute("style") || "",
      rawAttrs: rawWrap.attributes.length,
      fmtAttrs: formattedWrap.attributes.length,
      layers: document.querySelectorAll(".one-sw-layer, .one-bp-layer, .one-gem-layer, .one-ink-layer, [data-ink-layer]").length,
      domNodes: document.querySelectorAll("*").length,
    })

    const base = snapshot()
    tracker.reset()
    tracker.enabled = true

    const runOne = (mode) => {
      const clock = makeScheduler(10_000)
      const h = runner.run({
        stageEl: stage,
        rawEl: rawWrap,
        formattedEl: formattedWrap,
        rawTranscript: cachedMeta.rawTranscript,
        formattedBlocks: cachedMeta.transitionBlocks,
        theme: cachedMeta.theme,
        scheduler: clock.scheduler,
      })
      clock.stepTo(0)
      if (mode === "end") {
        clock.stepTo(runner.defaultDurationMs * 0.5)
        clock.stepTo(runner.defaultDurationMs)
      } else if (mode === "cancel") {
        clock.stepTo(runner.defaultDurationMs * 0.4)
        h.cancel()
      } else if (mode === "settle") {
        clock.stepTo(runner.defaultDurationMs * 0.25)
        h.settle()
      }
      return h
    }

    const diffSnap = (after) => ({
      extraStageChildren: after.stageChildren - base.stageChildren,
      extraDomNodes: after.domNodes - base.domNodes,
      stageStyleChanged: after.stageStyle !== base.stageStyle ? after.stageStyle : null,
      rawStyleChanged: after.rawStyle !== base.rawStyle ? after.rawStyle : null,
      fmtStyleChanged: after.fmtStyle !== base.fmtStyle ? after.fmtStyle : null,
      layers: after.layers - base.layers,
      activeTimeouts: tracker.timeouts.size,
      activeIntervals: tracker.intervals.size,
      activeRafs: tracker.rafs.size,
      leakedTextures: tracker.createdTextures - tracker.deletedTextures,
    })

    // 1. After end
    await runOne("end").finished
    const afterEnd = diffSnap(snapshot())

    // 2. After cancel
    await runOne("cancel").finished
    const afterCancel = diffSnap(snapshot())

    // 3. 50 fast overlapping/mixed runs
    const handles = []
    for (let i = 0; i < 50; i++) {
      const clock = makeScheduler(20_000 + i * 10)
      const h = runner.run({
        stageEl: stage,
        rawEl: rawWrap,
        formattedEl: formattedWrap,
        rawTranscript: cachedMeta.rawTranscript,
        formattedBlocks: cachedMeta.transitionBlocks,
        theme: cachedMeta.theme,
        scheduler: clock.scheduler,
      })
      if (i % 3 === 0) { clock.stepTo(0); clock.stepTo(runner.defaultDurationMs) }
      else if (i % 3 === 1) { clock.stepTo(0); h.cancel() }
      // i % 3 === 2: intentionally left running for next call to auto-cancel!
      handles.push(h)
    }
    handles.at(-1).settle()
    await Promise.all(handles.map(h => h.finished))
    const after50BeforeDispose = diffSnap(snapshot())
    disposeSiriWaveGlPool()
    const after50AfterDispose = diffSnap(snapshot())

    tracker.enabled = false
    this.teardownStage()

    const isClean = d => d.extraStageChildren === 0 && d.extraDomNodes === 0 && !d.stageStyleChanged && !d.rawStyleChanged && !d.fmtStyleChanged && d.layers === 0 && d.activeTimeouts === 0 && d.activeIntervals === 0 && d.activeRafs === 0 && d.leakedTextures === 0
    return {
      pass: isClean(afterEnd) && isClean(afterCancel) && isClean(after50BeforeDispose),
      passAfterPoolDispose: isClean(after50AfterDispose),
      afterEnd,
      afterCancel,
      after50BeforeDispose,
      after50AfterDispose,
    }
  },

  // ---- Full NoteEditor integration checks (Checks 2b, 3, 4, 5, 9, 10, 12-large) ----
  async mountLiveEditorForAudit({ style, theme = "light", blocks, delayMs = 0, formatMode = "headingAndBullets" }) {
    setTheme(theme)
    const requestFormat = async sources => {
      if (delayMs > 0) await new Promise(r => realSetTimeout(r, delayMs))
      if (delayMs < 0) await new Promise(r => { formatDelayedResolve = r })
      if (formatMode === "selectionSingle") {
        return {
          blocks: sources.map(s => ({
            id: s.id,
            segments: [{ text: s.text, kind: "bulletListItem" }],
          })),
        }
      }
      return {
        blocks: sources.map((s, idx) => ({
          id: s.id,
          segments: [{ text: s.text, kind: idx === 0 ? "heading" : "bulletListItem", ...(idx === 0 ? { level: 2 } : {}) }],
        })),
      }
    }
    await this.mountEditor({
      theme,
      initialBlocks: blocks,
      editable: true,
      formatTransition: style,
      formatReviewMode: "inline",
      requestFormat,
      noteId: "audit-" + style + "-" + Math.random().toString(36).slice(2, 6),
    })
  },

  resolveDelayedFormat() {
    formatDelayedResolve?.()
    formatDelayedResolve = null
  },

  selectBlock(id) {
    const view = this.view()
    let pos = -1
    view.state.doc.descendants((node, p) => {
      if (pos < 0 && node.type.name === "blockContainer" && node.attrs.id === id) pos = p
      return pos < 0
    })
    if (pos < 0) throw new Error("Block not found: " + id)
    const size = view.state.doc.nodeAt(pos).firstChild.content.size
    view.focus()
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 2, pos + 2 + size)))
  },

  caretAtEnd(id) {
    const view = this.view()
    let pos = -1
    view.state.doc.descendants((node, p) => {
      if (pos < 0 && node.type.name === "blockContainer" && node.attrs.id === id) pos = p
      return pos < 0
    })
    if (pos < 0) throw new Error("Block not found: " + id)
    const size = view.state.doc.nodeAt(pos).firstChild.content.size
    view.focus()
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 2 + size)))
  },

  triggerExternalEdit(id, text) {
    const view = this.view()
    let pos = -1
    view.state.doc.descendants((node, p) => {
      if (pos < 0 && node.type.name === "blockContainer" && node.attrs.id === id) pos = p
      return pos < 0
    })
    if (pos < 0) return false
    const size = view.state.doc.nodeAt(pos).firstChild.content.size
    view.dispatch(view.state.tr.insertText(text, pos + 2 + size))
    return true
  },

  realPause: ms => new Promise(r => realSetTimeout(r, ms)),
  waitRealFrames: waitFrames,
}

window.addEventListener("error", e => host.errors.push(String(e.message || e.error)))
window.addEventListener("unhandledrejection", e => host.errors.push(String(e.reason)))
host.ready = true
`
}

const COMPOSITOR_HTML = `<!doctype html>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; background: #111; }
  canvas { display: block; }
</style>
<script>
async function loadImg(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error("Failed to fetch " + url)
  const blob = await res.blob()
  return await createImageBitmap(blob)
}
async function postCanvas(canvas, outKey) {
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"))
  if (!blob) throw new Error("canvas.toBlob returned null for " + outKey + " (" + canvas.width + "x" + canvas.height + ")")
  const buf = await blob.arrayBuffer()
  const res = await fetch("/mem-out/" + encodeURIComponent(outKey), {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: buf,
  })
  if (!res.ok) throw new Error("Failed to post " + outKey + " status=" + res.status)
  return { width: canvas.width, height: canvas.height }
}
function drawHeader(ctx, width, title, subtitle, isDark) {
  ctx.fillStyle = isDark ? "#0e1116" : "#f3f4f6"
  ctx.fillRect(0, 0, width, 48)
  ctx.fillStyle = isDark ? "#f3f4f6" : "#111827"
  ctx.font = "600 16px ui-sans-serif, system-ui, sans-serif"
  ctx.fillText(title, 16, 22)
  ctx.fillStyle = isDark ? "#9ca3af" : "#4b5563"
  ctx.font = "400 12px ui-monospace, SFMono-Regular, monospace"
  ctx.fillText(subtitle, 16, 40)
  ctx.fillStyle = isDark ? "#262b33" : "#d1d5db"
  ctx.fillRect(0, 47, width, 1)
}
window.composeStrip = async ({ title, subtitle, isDark, frameKeys, labels, zoomRect, liveKey, outKey }) => {
  const imgs = await Promise.all(frameKeys.map(k => loadImg("/mem/" + encodeURIComponent(k))))
  const liveImg = liveKey ? await loadImg("/mem/" + encodeURIComponent(liveKey)) : imgs.at(-1)
  const srcW = imgs[0].width, srcH = imgs[0].height
  const cols = 4, rows = Math.ceil(imgs.length / cols)
  const pad = 12, labelH = 20, tileW = 360
  const tileH = Math.round(tileW * (srcH / srcW))
  const totalW = pad + cols * (tileW + pad)
  const gridH = rows * (tileH + labelH + pad)

  // 4x nearest-neighbor zoom section for the newly promoted heading.
  const hasZoom = Boolean(zoomRect && zoomRect.w > 4 && zoomRect.h > 4)
  const zoomScale = 4
  const cropW = hasZoom ? Math.min(Math.floor(tileW / zoomScale), Math.ceil(zoomRect.w), srcW) : 0
  const cropH = hasZoom ? Math.min(44, Math.ceil(zoomRect.h), srcH) : 0
  const zTileW = cropW * zoomScale
  const zTileH = cropH * zoomScale
  const zoomHeaderH = hasZoom ? 28 : 0
  const zoomRows = hasZoom ? rows : 0
  const zoomH = hasZoom ? zoomHeaderH + zoomRows * (zTileH + labelH + pad) : 0
  const totalH = 48 + pad + gridH + zoomH + 4

  const canvas = document.createElement("canvas")
  canvas.width = totalW
  canvas.height = totalH
  const ctx = canvas.getContext("2d")
  ctx.fillStyle = isDark ? "#151921" : "#e5e7eb"
  ctx.fillRect(0, 0, totalW, totalH)
  drawHeader(ctx, totalW, title, subtitle, isDark)

  const border = isDark ? "#2d3542" : "#cbd5e1"
  const labelBg = isDark ? "#1c222d" : "#ffffff"
  const labelFg = isDark ? "#e5e7eb" : "#111827"

  for (let i = 0; i < imgs.length; i++) {
    const c = i % cols, r = Math.floor(i / cols)
    const x = pad + c * (tileW + pad)
    const y = 48 + pad + r * (tileH + labelH + pad)
    ctx.fillStyle = labelBg
    ctx.fillRect(x, y, tileW, labelH)
    ctx.fillStyle = labelFg
    ctx.font = "500 11px ui-monospace, SFMono-Regular, monospace"
    ctx.fillText(labels[i], x + 6, y + 14)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = "high"
    ctx.drawImage(imgs[i], x, y + labelH, tileW, tileH)
    ctx.strokeStyle = border
    ctx.lineWidth = 1
    ctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, tileH + labelH - 1)
    imgs[i].close()
  }

  if (hasZoom) {
    const zTop = 48 + pad + gridH
    const sx = Math.max(0, Math.min(srcW - cropW, Math.round(zoomRect.x)))
    const sy = Math.max(0, Math.min(srcH - cropH, Math.round(zoomRect.y)))
    ctx.fillStyle = isDark ? "#e5e7eb" : "#111827"
    ctx.font = "600 12px ui-monospace, SFMono-Regular, monospace"
    ctx.fillText(\`4x heading zoom (nearest-neighbor, crop \${cropW}x\${cropH} at \${sx},\${sy})\`, pad, zTop + 18)
    const reImgs = await Promise.all(frameKeys.map(k => loadImg("/mem/" + encodeURIComponent(k))))
    for (let i = 0; i < reImgs.length; i++) {
      const c = i % cols, r = Math.floor(i / cols)
      const x = pad + c * (tileW + pad)
      const y = zTop + zoomHeaderH + r * (zTileH + labelH + pad)
      ctx.fillStyle = labelBg
      ctx.fillRect(x, y, tileW, labelH)
      ctx.fillStyle = labelFg
      ctx.font = "500 11px ui-monospace, SFMono-Regular, monospace"
      ctx.fillText(labels[i], x + 6, y + 14)
      ctx.fillStyle = isDark ? "#000000" : "#ffffff"
      ctx.fillRect(x, y + labelH, tileW, zTileH)
      ctx.imageSmoothingEnabled = false
      const dx = x + Math.floor((tileW - zTileW) / 2)
      ctx.drawImage(reImgs[i], sx, sy, cropW, cropH, dx, y + labelH, zTileW, zTileH)
      ctx.strokeStyle = border
      ctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, zTileH + labelH - 1)
      reImgs[i].close()
    }
  }
  liveImg?.close()
  return await postCanvas(canvas, outKey)
}

window.composeFinalCompare = async ({ title, subtitle, finalKey, liveKey, diffKey, maxDiffAt, outKey }) => {
  const [fImg, lImg, dImg] = await Promise.all([
    loadImg("/mem/" + encodeURIComponent(finalKey)),
    loadImg("/mem/" + encodeURIComponent(liveKey)),
    loadImg("/mem/" + encodeURIComponent(diffKey)),
  ])
  const pad = 12, labelH = 22, tileW = 420
  const tileH = Math.round(tileW * (fImg.height / fImg.width))
  const zoomSize = 180
  const hasHotspot = Boolean(maxDiffAt)
  const totalW = pad + 3 * (tileW + pad)
  const totalH = 48 + pad + labelH + tileH + pad + (hasHotspot ? labelH + zoomSize + pad : 0)
  const canvas = document.createElement("canvas")
  canvas.width = totalW
  canvas.height = totalH
  const ctx = canvas.getContext("2d")
  ctx.fillStyle = "#151921"
  ctx.fillRect(0, 0, totalW, totalH)
  drawHeader(ctx, totalW, title, subtitle, true)
  const items = [
    ["Last visible effect frame", fImg],
    ["Live settled formatted DOM", lImg],
    ["Amplified diff (cyan<=2, magenta<=16, red>16)", dImg],
  ]
  for (let i = 0; i < 3; i++) {
    const x = pad + i * (tileW + pad)
    const y = 48 + pad
    ctx.fillStyle = "#1c222d"
    ctx.fillRect(x, y, tileW, labelH)
    ctx.fillStyle = "#e5e7eb"
    ctx.font = "500 11px ui-monospace, SFMono-Regular, monospace"
    ctx.fillText(items[i][0], x + 6, y + 15)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(items[i][1], x, y + labelH, tileW, tileH)
    ctx.strokeStyle = "#2d3542"
    ctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, tileH + labelH - 1)
  }
  if (hasHotspot) {
    const cw = 45, ch = 45
    const sx = Math.max(0, Math.min(fImg.width - cw, maxDiffAt.x - Math.floor(cw / 2)))
    const sy = Math.max(0, Math.min(fImg.height - ch, maxDiffAt.y - Math.floor(ch / 2)))
    const y = 48 + pad + labelH + tileH + pad
    for (let i = 0; i < 3; i++) {
      const x = pad + i * (tileW + pad)
      ctx.fillStyle = "#1c222d"
      ctx.fillRect(x, y, tileW, labelH)
      ctx.fillStyle = "#e5e7eb"
      ctx.font = "500 11px ui-monospace, SFMono-Regular, monospace"
      ctx.fillText(\`4x hotspot at (\${maxDiffAt.x},\${maxDiffAt.y})\`, x + 6, y + 15)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(items[i][1], sx, sy, cw, ch, x + Math.floor((tileW - zoomSize) / 2), y + labelH, zoomSize, zoomSize)
      ctx.strokeStyle = "#2d3542"
      ctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, zoomSize + labelH - 1)
    }
  }
  fImg.close(); lImg.close(); dImg.close()
  return await postCanvas(canvas, outKey)
}
window.compositorReady = true
</script>`

// ---------------------------------------------------------------------------
// CDP browser launcher
// ---------------------------------------------------------------------------

async function createCdpClient(wsUrl, limitMs = 120_000) {
  const socket = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  const waiting = new Map()
  let lastId = 0
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(data)
    if (!msg.id) return
    const call = waiting.get(msg.id)
    if (!call) return
    waiting.delete(msg.id)
    if (msg.error) call.reject(new Error(`${call.method}: ${msg.error.message}`))
    else call.resolve(msg.result)
  }
  socket.onclose = () => {
    for (const call of waiting.values()) call.reject(new Error("Chrome CDP connection closed"))
    waiting.clear()
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++lastId
    const timer = setTimeout(() => {
      if (waiting.delete(id)) reject(new Error(`CDP timeout on ${method}`))
    }, limitMs)
    waiting.set(id, {
      method,
      resolve: v => { clearTimeout(timer); resolve(v) },
      reject: e => { clearTimeout(timer); reject(e) },
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const run = async (fn, ...args) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text ?? "Runtime.evaluate error")
    }
    return result?.value
  }
  return { send, run, close: () => socket.close() }
}

async function openRecorderBrowser(opts) {
  const chromePath = CHROME_CANDIDATES.find(p => p && existsSync(p))
  if (!chromePath) throw new Error("Google Chrome / Chromium not found. Set CHROME_BIN.")

  const repo = opts.repo
  const { demoDependencies } = await import(new URL(`file://${resolve(repo, "scripts/demo-dependencies.mjs")}`).href)
  const inkPath = resolve(repo, "src/ink-transition.ts")
  const inkCssPath = resolve(repo, "src/ink-transition.css")
  const hasInkInRepo = existsSync(inkPath)
  const hasInkCssInRepo = existsSync(inkCssPath)
  let cssPath = opts.css
  if (!cssPath && opts.module) {
    const sibling = opts.module.slice(0, -extname(opts.module).length) + ".css"
    if (existsSync(sibling)) cssPath = sibling
  }
  const hasCustomModule = Boolean(opts.module)
  const hasCustomCss = Boolean(cssPath && existsSync(cssPath))

  const hostSource = makeHostSource({ hasCustomModule, hasCustomCss, hasInkInRepo, hasInkCssInRepo })
  const { outputFiles } = await build({
    stdin: { contents: hostSource, resolveDir: repo, loader: "js" },
    jsx: "automatic",
    outdir: "/bundle",
    bundle: true,
    write: false,
    splitting: true,
    format: "esm",
    target: "es2022",
    conditions: ["style"],
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      demoDependencies,
      {
        name: "custom-transition",
        setup(b) {
          if (hasCustomModule) {
            b.onResolve({ filter: /^custom:transition$/ }, () => ({ path: opts.module }))
          }
          if (hasCustomCss) {
            b.onResolve({ filter: /^custom:css$/ }, () => ({ path: cssPath }))
          }
        },
      },
    ],
    logLevel: "error",
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl" },
  })

  const staticFiles = new Map(outputFiles.map(f => [f.path.replaceAll("\\", "/").replace(/^.*\/bundle/, ""), f.contents]))
  const memIn = new Map()
  const memOut = new Map()

  const server = http.createServer((req, res) => {
    const url = (req.url || "/").split("?")[0]
    if (url.startsWith("/mem/")) {
      const key = decodeURIComponent(url.slice(5))
      const buf = memIn.get(key)
      if (!buf) { res.writeHead(404).end(); return }
      res.writeHead(200, { "content-type": "image/png" }).end(buf)
      return
    }
    if (url.startsWith("/mem-out/") && req.method === "POST") {
      const key = decodeURIComponent(url.slice(9))
      const chunks = []
      req.on("data", c => chunks.push(c))
      req.on("end", () => {
        memOut.set(key, Buffer.concat(chunks))
        res.writeHead(200).end("ok")
      })
      return
    }
    if (url === "/compositor.js") {
      const js = COMPOSITOR_HTML.replace(/^[\s\S]*?<script>/, "").replace(/<\/script>[\s\S]*$/, "")
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }).end(js)
      return
    }
    const body = staticFiles.get(url)
    if (body) {
      res.writeHead(200, { "content-type": url.endsWith(".css") ? "text/css" : "text/javascript" }).end(body)
      return
    }
    if (url !== "/") { res.writeHead(404).end(); return }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">`
      + `<link rel="stylesheet" href="/stdin.css">`
      + `<style>html,body{margin:0;padding:0;background:var(--background,#fff);color:var(--foreground,#111)}#root{max-width:${opts.width}px;margin:0 auto;padding:12px 20px;box-sizing:border-box}</style>`
      + `<div id="root"></div><script src="/compositor.js"></script><script type="module" src="/stdin.js"></script>`,
    )
  })
  await new Promise((done, reject) => server.once("error", reject).listen(0, "127.0.0.1", done))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}`

  const profile = mkdtempSync(join(tmpdir(), "motion-record-"))
  const chromeArgs = [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--enable-webgl",
    "--ignore-gpu-blocklist",
    "--hide-scrollbars",
    "--force-color-profile=srgb",
    "--font-render-hinting=none",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    `--window-size=${opts.width},${opts.height}`,
    "about:blank",
  ]
  const chrome = spawn(chromePath, chromeArgs, { stdio: ["ignore", "ignore", "pipe"] })
  const exited = new Promise(done => { chrome.once("exit", done); chrome.once("error", done) })
  const kill = () => { try { chrome.kill("SIGKILL") } catch {} }
  process.once("exit", kill)

  let main = null, comp = null
  const close = async () => {
    process.off("exit", kill)
    try { main?.close() } catch {}
    try { comp?.close() } catch {}
    server.closeAllConnections()
    server.close()
    kill()
    await exited
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }

  try {
    const wsBrowser = await new Promise((resolveUrl, reject) => {
      let log = ""
      chrome.stderr.on("data", chunk => {
        log += chunk
        const m = log.match(/DevTools listening on (ws:\/\/\S+)/)
        if (m) resolveUrl(m[1])
      })
      chrome.once("error", reject)
      chrome.once("exit", code => reject(new Error(`Chrome exited (${code}): ${log.slice(-600)}`)))
    })
    const debugHost = new URL(wsBrowser).host
    const targets = await (await fetch(`http://${debugHost}/json/list`)).json()
    const firstPage = targets.find(t => t.type === "page")
    main = await createCdpClient(firstPage.webSocketDebuggerUrl)
    await main.send("Page.bringToFront")
    await main.send("Emulation.setDeviceMetricsOverride", {
      width: opts.width, height: opts.height, deviceScaleFactor: opts.dpr, mobile: false,
    })
    await main.send("Page.navigate", { url: `${baseUrl}/` })
    for (const end = Date.now() + 60_000; !(await main.run(() => Boolean(window.host?.ready && window.compositorReady)).catch(() => false));) {
      if (Date.now() > end) throw new Error("Recorder host page did not become ready")
      await new Promise(r => setTimeout(r, 100))
    }
    comp = main

    const captureClip = async (clip) => {
      const { data } = await main.send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: false,
        clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
      })
      const png = Buffer.from(data, "base64")
      return { png, img: decodePng(png) }
    }

    return { main, comp, memIn, memOut, captureClip, close }
  } catch (err) {
    await close()
    throw err
  }
}

// ---------------------------------------------------------------------------
// FFmpeg MP4 export
// ---------------------------------------------------------------------------

function writeMp4FromRgba(frames, width, height, outPath, { inputFps = 60, outputFps = 60, slowFactor = 1 } = {}) {
  return new Promise((resolveDone, reject) => {
    const vf = slowFactor === 1
      ? "pad=ceil(iw/2)*2:ceil(ih/2)*2"
      : `setpts=${slowFactor}*PTS,pad=ceil(iw/2)*2:ceil(ih/2)*2`
    const args = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "rawvideo",
      "-pixel_format", "rgba",
      "-video_size", `${width}x${height}`,
      "-framerate", String(inputFps),
      "-i", "pipe:0",
      "-vf", vf,
      "-r", String(outputFps),
      "-c:v", "libx264",
      "-preset", "medium",
      "-crf", "18",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      outPath,
    ]
    const ff = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] })
    let stderr = ""
    ff.stderr.on("data", c => { stderr += c })
    ff.once("error", reject)
    ff.once("close", code => code === 0 ? resolveDone() : reject(new Error(`ffmpeg exited ${code}: ${stderr}`)))
    for (const f of frames) ff.stdin.write(f.data)
    ff.stdin.end()
  })
}

// ---------------------------------------------------------------------------
// Readability analysis (Checks 6 & 7)
// ---------------------------------------------------------------------------

function analyzeReadability(samples, rawImg, fmtImg, rawLines, fmtLines, durationMs, dpr, threshold) {
  const bgRgb = sampleBackgroundRgb(fmtImg)
  const rawMap = contrastMap(rawImg, bgRgb)
  const fmtMap = contrastMap(fmtImg, bgRgb)
  const scale = r => ({ x: r.x * dpr, y: r.y * dpr, w: r.w * dpr, h: r.h * dpr })

  const rawByBlock = new Map()
  for (const rl of rawLines) {
    const arr = rawByBlock.get(rl.blockId) ?? []
    arr.push(rl)
    rawByBlock.set(rl.blockId, arr)
  }

  const scaledFmt = fmtLines.map(fl => {
    const sameBlock = rawByBlock.get(fl.blockId) ?? []
    const paired = sameBlock[Math.min(fl.lineIndex, Math.max(0, sameBlock.length - 1))] ?? null
    return {
      ...fl,
      sRect: scale(fl.rect),
      pairedRawRect: paired ? scale(paired.rect) : null,
    }
  })

  const frameMaps = samples.map(s => ({
    elapsedMs: s.elapsedMs,
    t: s.t,
    map: contrastMap(s.img, bgRgb),
  }))

  const shift = Math.round(4 * dpr)
  const maxGlide = Math.round(64 * dpr)
  const yBounds = (rect, other, trackGlide) => {
    if (!trackGlide || !other) return [-shift, shift]
    const delta = Math.max(-maxGlide, Math.min(maxGlide, Math.round(other.y - rect.y)))
    return [Math.min(0, delta) - shift, Math.max(0, delta) + shift]
  }
  const evaluate = (metricFn, thresh, trackGlide = true) => {
    const lineReports = []
    let maxUnreadableMs = 0
    let worstLine = null
    let minSimFmtAt75 = 1
    let allReadableAtPct = 0

    for (const line of scaledFmt) {
      const [fmtMinDy, fmtMaxDy] = yBounds(line.sRect, line.pairedRawRect, trackGlide)
      const [rawMinDy, rawMaxDy] = line.pairedRawRect ? yBounds(line.pairedRawRect, line.sRect, trackGlide) : [-shift, shift]
      const scoresFmt = []
      const scoresMax = []
      let curStart = null
      let bestSpan = 0
      let bestRange = null
      let totalUnreadable = 0
      let simAt75 = 1
      let closest75 = Infinity

      for (let i = 0; i < frameMaps.length; i++) {
        const fm = frameMaps[i]
        const sf = metricFn(fm.map, fmtMap, line.sRect, fmtMaxDy, fmtMinDy)
        const sr = line.pairedRawRect ? metricFn(fm.map, rawMap, line.pairedRawRect, rawMaxDy, rawMinDy) : 0
        const sm = Math.max(sf, sr)
        scoresFmt.push(sf)
        scoresMax.push(sm)
        if (Math.abs(fm.t - 0.75) < closest75) {
          closest75 = Math.abs(fm.t - 0.75)
          simAt75 = sf
        }
        const stepDt = i + 1 < frameMaps.length ? (frameMaps[i + 1].elapsedMs - fm.elapsedMs) : (i > 0 ? (fm.elapsedMs - frameMaps[i - 1].elapsedMs) : 0)
        if (sm < thresh) {
          totalUnreadable += stepDt
          if (curStart === null) curStart = fm.elapsedMs
          const span = (fm.elapsedMs + stepDt) - curStart
          if (span > bestSpan) {
            bestSpan = span
            bestRange = [Math.round(curStart), Math.round(fm.elapsedMs + stepDt)]
          }
        } else {
          curStart = null
        }
      }

      let fmtReadyIdx = frameMaps.length - 1
      for (let i = frameMaps.length - 1; i >= 0; i--) {
        if (scoresFmt[i] >= thresh) fmtReadyIdx = i
        else break
      }
      const fmtReadyPct = Number((frameMaps[fmtReadyIdx].t * 100).toFixed(1))
      if (fmtReadyPct > allReadableAtPct) allReadableAtPct = fmtReadyPct
      if (simAt75 < minSimFmtAt75) minSimFmtAt75 = simAt75

      const rep = {
        blockId: line.blockId,
        blockType: line.blockType,
        text: line.text.slice(0, 36),
        unreadableMaxSpanMs: Math.round(bestSpan),
        unreadableTotalMs: Math.round(totalUnreadable),
        unreadableRangeMs: bestRange,
        simFmtAt75: Number(simAt75.toFixed(3)),
        fmtReadyAtPct: fmtReadyPct,
        minCombinedSim: Number(Math.min(...scoresMax).toFixed(3)),
      }
      lineReports.push(rep)
      if (rep.unreadableMaxSpanMs > maxUnreadableMs) {
        maxUnreadableMs = rep.unreadableMaxSpanMs
        worstLine = rep
      }
    }
    return {
      threshold: thresh,
      maxUnreadableMs,
      worstLine,
      minSimFmtAt75: Number(minSimFmtAt75.toFixed(3)),
      allReadableAtPct,
      lines: lineReports,
    }
  }

  const dice50 = evaluate(lineReadabilityScore, 0.50, true)
  const dice70 = evaluate(lineReadabilityScore, 0.70, true)
  const ink50 = evaluate(lineInkRetention, 0.50, true)
  const ink50Fixed4 = evaluate(lineInkRetention, 0.50, false)
  const ink70 = evaluate(lineInkRetention, 0.70, true)
  const primary = threshold === 0.7 ? ink70 : (threshold === 0.5 ? ink50 : evaluate(lineReadabilityScore, threshold, true))

  return {
    threshold,
    bgRgb,
    lineCount: primary.lines.length,
    maxUnreadableMs: primary.maxUnreadableMs,
    worstLine: primary.worstLine,
    minSimFmtAt75: primary.minSimFmtAt75,
    allReadableAtPct: primary.allReadableAtPct,
    ink50: { maxUnreadableMs: ink50.maxUnreadableMs, allReadableAtPct: ink50.allReadableAtPct, minAt75: ink50.minSimFmtAt75, worstLine: ink50.worstLine?.blockId },
    ink50Fixed4: { maxUnreadableMs: ink50Fixed4.maxUnreadableMs, allReadableAtPct: ink50Fixed4.allReadableAtPct, minAt75: ink50Fixed4.minSimFmtAt75, worstLine: ink50Fixed4.worstLine?.blockId },
    ink70: { maxUnreadableMs: ink70.maxUnreadableMs, allReadableAtPct: ink70.allReadableAtPct, minAt75: ink70.minSimFmtAt75, worstLine: ink70.worstLine?.blockId },
    dice50: { maxUnreadableMs: dice50.maxUnreadableMs, allReadableAtPct: dice50.allReadableAtPct, minAt75: dice50.minSimFmtAt75, worstLine: dice50.worstLine?.blockId },
    dice70: { maxUnreadableMs: dice70.maxUnreadableMs, allReadableAtPct: dice70.allReadableAtPct, minAt75: dice70.minSimFmtAt75, worstLine: dice70.worstLine?.blockId },
    lines: primary.lines,
  }
}

// ---------------------------------------------------------------------------
// Single target run (strip + diffs + MP4 + readability + stage checks)
// ---------------------------------------------------------------------------

async function runTarget(browser, opts, target) {
  const { style, renderer, theme, variant, seed, label } = target
  const { main, comp, memIn, memOut, captureClip } = browser
  const note = NOTES[opts.note]
  if (!note) throw new Error(`Unknown note fixture: ${opts.note}`)
  const dpr = opts.dpr
  const rawTranscript = note.raw.map(blockPlainText).join("\n")
  const transitionBlocks = toTransitionBlocks(note.formatted)

  await main.run(() => window.host.clearErrors())
  const meta = await main.run(args => window.host.prepareFixture(args), {
    theme,
    rawBlocks: note.raw,
    formattedBlocks: note.formatted,
    rawTranscript,
    transitionBlocks,
    languages: note.languages,
    headingBlockId: note.headingBlockId,
    zhBlockId: note.zhBlockId,
    linkBlockId: note.linkBlockId,
    imageBlockId: note.imageBlockId,
  })
  const clip = meta.clip

  // Reference clean frames + static-capture noise baseline (#73): 4 live + 4 static formatted captures
  // with zero animation. Any pixel fluctuating > 0 is recorded; fail Check 8 if > 4 pixels flicker.
  await main.run(() => window.host.setStagePreview("live"))
  const liveCap = await captureClip(clip)
  const staticLiveFrames = [liveCap.img]
  for (let i = 0; i < 3; i++) {
    await main.run(() => window.host.waitRealFrames(1))
    staticLiveFrames.push((await captureClip(clip)).img)
  }
  await main.run(() => window.host.setStagePreview("raw"))
  const rawCap = await captureClip(clip)
  await main.run(() => window.host.setStagePreview("formatted"))
  const stageCleanCap = await captureClip(clip)
  const staticStageFrames = [stageCleanCap.img]
  for (let i = 0; i < 5; i++) {
    await main.run(() => window.host.waitRealFrames(1))
    staticStageFrames.push((await captureClip(clip)).img)
  }
  const liveNoise = computeStaticNoiseMask(staticLiveFrames)
  const stageNoise = computeStaticNoiseMask(staticStageFrames)
  // Merge live and static-stage per-pixel flicker ranges (also check live vs stageClean for identical baseline).
  const noiseRangeMap = new Uint8Array(liveCap.img.width * liveCap.img.height)
  const noisyPixels = []
  for (let p = 0; p < noiseRangeMap.length; p++) {
    const r = Math.max(liveNoise.rangeMap[p] || 0, stageNoise.rangeMap[p] || 0)
    if (r > 0) {
      noiseRangeMap[p] = r
      noisyPixels.push({ x: p % liveCap.img.width, y: Math.floor(p / liveCap.img.width), range: r })
    }
  }
  const staticNoiseOk = noisyPixels.length <= 4
  const activeNoiseMask = staticNoiseOk && noisyPixels.length > 0 ? noiseRangeMap : null
  await main.run(() => window.host.setStagePreview("live"))

  // 0. Probe exact lastVisibleEffectMs (to 0.5ms) so Check 8 never blindly samples after handoff!
  const probe = await main.run(args => window.host.probeLastEffectMs(args), {
    style, renderer, variant, seed, durationMs: opts.duration, origin: opts.origin,
  })
  const lastEffectMs = probe.lastVisibleEffectMs

  // 1. Deterministic 12-frame strip + 88..99.9% + 6 frames around the TRUE handoff (monotonic order)
  const startInfo = await main.run(args => window.host.startDeterministic(args), {
    style, renderer, variant, seed, durationMs: opts.duration, origin: opts.origin,
  })
  const durationMs = startInfo.durationMs
  const stripFrames = []
  let firstChangeMs = null
  let pre995 = null
  let pre999 = null
  let stateAt75 = null

  const clampStop = ms => Number(Math.max(0, Math.min(durationMs - 0.1, ms)).toFixed(2))
  const handoffOffsets = [-50, -33.3, -16.7, 0, 2, 16.7]
  const anchorMs = lastEffectMs !== null ? lastEffectMs : Math.max(0, durationMs - 0.1)
  const handoff6Specs = handoffOffsets.map(off => ({
    offsetMs: off,
    ms: clampStop(anchorMs + off),
    tag: off === 0 ? "last" : (off > 0 ? `+${off}` : `${off}`),
  }))

  // Collect all unique monotonic timestamps (ms) across strip, 88..99.9%, and true handoff window.
  const allMsSet = new Set()
  const stripMsMap = new Map()
  for (const pct of STRIP_PERCENTS.filter(p => p < 100)) {
    const ms = clampStop((pct / 100) * durationMs)
    stripMsMap.set(pct, ms)
    allMsSet.add(ms)
  }
  const curveMsMap = new Map()
  for (const pct of HANDOFF_PERCENTS) {
    const ms = pct === 99.9 ? clampStop(0.999 * durationMs) : clampStop((pct / 100) * durationMs)
    curveMsMap.set(pct, ms)
    allMsSet.add(ms)
  }
  for (const h of handoff6Specs) allMsSet.add(h.ms)
  const sortedMs = [...allMsSet].sort((a, b) => a - b)

  const capturedByMs = new Map()
  for (const ms of sortedMs) {
    const st = await main.run(t => window.host.stepDeterministic(t), ms)
    const active = await main.run(() => window.host.isEffectActive())
    const cap = await captureClip(clip)
    capturedByMs.set(ms, { ms, ...cap, state: { ...st, effectActive: active } })
    if (firstChangeMs === null && ms > 0) {
      const dRaw = diffImages(cap.img, rawCap.img)
      if (dRaw.changedPixels > 0) firstChangeMs = Number(ms.toFixed(1))
    }
  }

  for (const pct of STRIP_PERCENTS.filter(p => p < 100)) {
    const entry = capturedByMs.get(stripMsMap.get(pct))
    if (pct === 75) stateAt75 = entry.state
    stripFrames.push({ pct, ...entry })
  }
  const handoffCurve = []
  for (const pct of HANDOFF_PERCENTS) {
    const entry = capturedByMs.get(curveMsMap.get(pct))
    const dLive = diffImages(entry.img, liveCap.img)
    const dStage = diffImages(entry.img, stageCleanCap.img)
    handoffCurve.push({
      pct,
      ms: Number(entry.ms.toFixed(1)),
      effectActive: entry.state.effectActive,
      vsLiveMax: dLive.maxChannelDiff,
      vsLivePx: dLive.changedPixels,
      vsStageMax: dStage.maxChannelDiff,
      vsStagePx: dStage.changedPixels,
    })
    if (pct === 99.5) pre995 = entry
    if (pct === 99.9) pre999 = entry
  }

  const handoffWindow6 = handoff6Specs.map(spec => {
    const entry = capturedByMs.get(spec.ms)
    const dLive = diffImages(entry.img, liveCap.img, { amplify: 14, makeHeatmap: true, noiseRangeMap: activeNoiseMask })
    return {
      offsetMs: spec.offsetMs,
      tag: spec.tag,
      ms: Number(spec.ms.toFixed(1)),
      effectActive: entry.state.effectActive,
      maxChannelDiff: dLive.maxChannelDiff,
      rawMaxChannelDiff: dLive.rawMaxChannelDiff,
      changedPixels: dLive.changedPixels,
      rawChangedPixels: dLive.rawChangedPixels,
      excludedHits: dLive.excludedHits,
      maxDiffAt: dLive.maxDiffAt,
      entry,
      heatmap: dLive.heatmap,
    }
  })
  const lastVisSample = handoffWindow6.find(h => h.offsetMs === 0)
  const prev16Sample = handoffWindow6.find(h => h.offsetMs === -16.7)
  // Per #66: over the last 4 frames (-50, -33.3, -16.7, 0), diffs must decay smoothly (no upward jump > 1/255).
  const lead4 = handoffWindow6.filter(h => h.offsetMs <= 0).map(h => h.maxChannelDiff)
  const smoothDecay = lead4.every((v, i) => i === 0 || v <= lead4[i - 1] + 1)

  await main.run(() => window.host.settleDeterministic())
  await main.run(() => window.host.teardownStage())
  await main.run(() => window.host.waitRealFrames(2))
  const settledCap = await captureClip(clip)
  stripFrames.push({ pct: 100, ms: durationMs, ...settledCap, state: { settled: true } })

  // Also check Check 2 at finer 16ms resolution if firstChangeMs wasn't <= 100ms or wasn't found.
  if (firstChangeMs === null || firstChangeMs > 40) {
    await main.run(args => window.host.startDeterministic(args), {
      style, renderer, variant, seed, durationMs: opts.duration, origin: opts.origin,
    })
    for (let ms = 16; ms <= Math.min(durationMs - 1, 200); ms += 16) {
      await main.run(t => window.host.stepDeterministic(t), ms)
      const cap = await captureClip(clip)
      if (diffImages(cap.img, rawCap.img).changedPixels > 0) {
        firstChangeMs = Math.min(firstChangeMs ?? Infinity, ms)
        break
      }
    }
    await main.run(() => window.host.teardownStage())
  }

  // Exact Check 8 diffs (excluding only statically flickering <= 4 pixels within their static range)
  const diff995Live = diffImages(pre995.img, liveCap.img, { amplify: 14, makeHeatmap: false, noiseRangeMap: activeNoiseMask })
  const diff999Live = diffImages(pre999.img, liveCap.img, { amplify: 14, makeHeatmap: true, noiseRangeMap: activeNoiseMask })
  const diff999Stage = diffImages(pre999.img, stageCleanCap.img, { noiseRangeMap: activeNoiseMask })
  const diffStageLive = diffImages(stageCleanCap.img, liveCap.img, { noiseRangeMap: activeNoiseMask })
  const diffSettledLive = diffImages(settledCap.img, liveCap.img, { noiseRangeMap: activeNoiseMask })
  const handoffPeakVsLive = handoffCurve.reduce((best, cur) => (cur.vsLiveMax > best.vsLiveMax ? cur : best), { pct: 88, vsLiveMax: 0, vsLivePx: 0 })
  const handoffPeakVsStage = handoffCurve.reduce((best, cur) => (cur.vsStageMax > best.vsStageMax ? cur : best), { pct: 88, vsStageMax: 0, vsStagePx: 0 })

  // Save individual frames if requested
  const files = {}
  if (opts.saveFrames) {
    const fdir = join(opts.out, `${label}-frames`)
    mkdirSync(fdir, { recursive: true })
    for (const sf of stripFrames) {
      const p = join(fdir, `p${String(sf.pct).padStart(3, "0")}.png`)
      writeFileSync(p, sf.png)
    }
    files.framesDir = fdir
  }

  // Compose 12-frame strip PNG + 4x heading zoom
  if (opts.strip) {
    memIn.clear()
    memOut.clear()
    const keys = []
    const labels = []
    for (const sf of stripFrames) {
      const k = `f-${sf.pct}.png`
      memIn.set(k, sf.png)
      keys.push(k)
      labels.push(sf.pct === 100 ? `100% (${Math.round(sf.ms)}ms live)` : `${sf.pct}% (${Math.round(sf.ms)}ms)`)
    }
    memIn.set("live.png", liveCap.png)
    const zoomRect = meta.headingRect ? {
      x: meta.headingRect.x * dpr,
      y: meta.headingRect.y * dpr,
      w: meta.headingRect.w * dpr,
      h: meta.headingRect.h * dpr,
    } : null
    await comp.run(spec => window.composeStrip(spec), {
      title: `${label}  —  style=${style} renderer=${startInfo.actualRenderer}${variant ? ` variant=${variant}` : ""} theme=${theme}`,
      subtitle: `dur=${durationMs}ms | lastEff=${anchorMs}ms (max=${lastVisSample.maxChannelDiff}, -16.7ms=${prev16Sample.maxChannelDiff}) | 99.9%=${diff999Live.maxChannelDiff}/255 | stageVsLive=${diffStageLive.maxChannelDiff}`,
      isDark: theme === "dark",
      frameKeys: keys,
      labels,
      zoomRect,
      liveKey: "live.png",
      outKey: "strip",
    })
    const stripPath = join(opts.out, `${label}-strip.png`)
    writeFileSync(stripPath, memOut.get("strip"))
    files.strip = stripPath
  }

  // Compose neighbor diffs + final-vs-live diff sheet
  const neighborDiffs = []
  if (opts.diffs) {
    memIn.clear()
    memOut.clear()
    const diffKeys = []
    const diffLabels = []
    for (let i = 1; i < stripFrames.length; i++) {
      const a = stripFrames[i - 1], b = stripFrames[i]
      const d = diffImages(a.img, b.img, { amplify: 6, makeHeatmap: true })
      neighborDiffs.push({ fromPct: a.pct, toPct: b.pct, maxChannelDiff: d.maxChannelDiff, changedPixels: d.changedPixels })
      const k = `nd-${i}.png`
      memIn.set(k, encodePng(d.heatmap))
      diffKeys.push(k)
      diffLabels.push(`${a.pct}->${b.pct}% max=${d.maxChannelDiff} px=${d.changedPixels}`)
    }
    memIn.set("nd-final.png", encodePng(diff999Live.heatmap))
    diffKeys.push("nd-final.png")
    diffLabels.push(`99.9% vs LIVE max=${diff999Live.maxChannelDiff} px=${diff999Live.changedPixels}`)
    await comp.run(spec => window.composeStrip(spec), {
      title: `${label}  —  Neighbor & Final Diffs`,
      subtitle: `cyan<=2/255 | magenta<=16/255 | red>16/255 | 99.5% vs live: max=${diff995Live.maxChannelDiff}/255 | 99.9% vs live: max=${diff999Live.maxChannelDiff}/255`,
      isDark: true,
      frameKeys: diffKeys,
      labels: diffLabels,
      zoomRect: null,
      liveKey: null,
      outKey: "diffs",
    })
    const diffsPath = join(opts.out, `${label}-diffs.png`)
    writeFileSync(diffsPath, memOut.get("diffs"))
    files.diffs = diffsPath

    // Standalone final-vs-live comparison sheet anchored at the TRUE last visible effect frame!
    memIn.clear()
    memOut.clear()
    memIn.set("final.png", lastVisSample.entry.png)
    memIn.set("live.png", liveCap.png)
    memIn.set("diff.png", encodePng(lastVisSample.heatmap))
    await comp.run(spec => window.composeFinalCompare(spec), {
      title: `${label}  —  Check 8: Last Visible Effect Frame (${lastVisSample.ms}ms) vs Live DOM`,
      subtitle: `lastEff(${lastVisSample.ms}ms): max=${lastVisSample.maxChannelDiff}/255 (${lastVisSample.changedPixels}px) | -16.7ms(${prev16Sample.ms}ms): max=${prev16Sample.maxChannelDiff}/255 | 99.9%: ${diff999Live.maxChannelDiff}/255 | stageVsLive: ${diffStageLive.maxChannelDiff}/255`,
      finalKey: "final.png",
      liveKey: "live.png",
      diffKey: "diff.png",
      maxDiffAt: lastVisSample.maxChannelDiff > 0 ? lastVisSample.maxDiffAt : null,
      outKey: "final-cmp",
    })
    const finalCmpPath = join(opts.out, `${label}-final-diff.png`)
    writeFileSync(finalCmpPath, memOut.get("final-cmp"))
    files.finalDiff = finalCmpPath

    // 6-frame handoff strip around lastVisibleEffectMs (6 raw frames + 6 amplified diffs vs live).
    memIn.clear()
    memOut.clear()
    const hKeys = []
    const hLabels = []
    for (let i = 0; i < handoffWindow6.length; i++) {
      const h = handoffWindow6[i]
      const fk = `hf-${i}.png`
      memIn.set(fk, h.entry.png)
      hKeys.push(fk)
      hLabels.push(`${h.tag}ms (${h.ms}ms) ${h.effectActive ? "ACTIVE" : "live"} max=${h.maxChannelDiff}`)
    }
    for (let i = 0; i < handoffWindow6.length; i++) {
      const h = handoffWindow6[i]
      const dk = `hd-${i}.png`
      memIn.set(dk, encodePng(h.heatmap))
      hKeys.push(dk)
      hLabels.push(`diff ${h.tag}ms max=${h.maxChannelDiff} px=${h.changedPixels}`)
    }
    await comp.run(spec => window.composeStrip(spec), {
      title: `${label}  —  Handoff 6-Frame Window around ${anchorMs}ms`,
      subtitle: `lastVisibleEffectMs=${lastEffectMs}ms | last=${lastVisSample.maxChannelDiff}/255 | -16.7ms=${prev16Sample.maxChannelDiff}/255 | limit <= 2/255`,
      isDark: theme === "dark",
      frameKeys: hKeys,
      labels: hLabels,
      zoomRect: null,
      liveKey: null,
      outKey: "handoff6",
    })
    const handoff6Path = join(opts.out, `${label}-handoff-6.png`)
    writeFileSync(handoff6Path, memOut.get("handoff6"))
    files.handoff6 = handoff6Path
  }

  // 2. Dense 60fps capture for MP4 and/or Check 6 & 7 readability
  let readability = null
  const needDense = opts.mp4 || opts.audit
  if (needDense) {
    const fps = opts.mp4 ? opts.fps : 30
    const count = Math.max(20, Math.ceil((durationMs / 1000) * fps))
    const dense = []
    await main.run(args => window.host.startDeterministic(args), {
      style, renderer, variant, seed, durationMs: opts.duration, origin: opts.origin,
    })
    for (let i = 0; i < count; i++) {
      const t = Math.min(0.999, i / count)
      const ms = t * durationMs
      await main.run(x => window.host.stepDeterministic(x), ms)
      const cap = await captureClip(clip)
      dense.push({ elapsedMs: ms, t, img: cap.img })
    }
    await main.run(() => window.host.settleDeterministic())
    await main.run(() => window.host.teardownStage())
    dense.push({ elapsedMs: durationMs, t: 1, img: liveCap.img })

    readability = analyzeReadability(
      dense, rawCap.img, liveCap.img, meta.rawLines, meta.fmtLines, durationMs, dpr, opts.readabilityThreshold,
    )

    if (opts.mp4) {
      // Pad 0.25s lead-in (raw) and 0.4s lead-out (live) so viewers can clearly read before/after.
      const leadIn = Array.from({ length: Math.round(fps * 0.25) }, () => rawCap.img)
      const leadOut = Array.from({ length: Math.round(fps * 0.4) }, () => liveCap.img)
      const seq = [...leadIn, ...dense.map(d => d.img), ...leadOut]
      const mp4_1x = join(opts.out, `${label}-1x.mp4`)
      const mp4_025x = join(opts.out, `${label}-0.25x.mp4`)
      await writeMp4FromRgba(seq, liveCap.img.width, liveCap.img.height, mp4_1x, { inputFps: fps, outputFps: fps, slowFactor: 1 })
      await writeMp4FromRgba(seq, liveCap.img.width, liveCap.img.height, mp4_025x, { inputFps: fps, outputFps: fps, slowFactor: 4 })
      files.mp4_1x = mp4_1x
      files.mp4_025x = mp4_025x
    }
  }

  // 3. Stage-level automated checks (Check 11, 12, 13, 14, 15, analytic)
  let stageChecks = null
  if (opts.audit) {
    const rmOption = await main.run(a => window.host.checkReducedMotion(a), { style, renderer, variant, seed, viaOption: true })
    await main.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
    const rmMedia = await main.run(a => window.host.checkReducedMotion(a), { style, renderer, variant, seed, viaOption: false })
    await main.send("Emulation.setEmulatedMedia", { features: [] })

    const failures = await main.run(a => window.host.checkFailures(a), { style, renderer, variant, seed })
    const residuals = await main.run(a => window.host.checkResiduals(a), { style, renderer, variant, seed })
    const zhInkPixels = meta.zhRect ? countInkPixels(liveCap.img, meta.bgRgb ?? sampleBackgroundRgb(liveCap.img), {
      x: meta.zhRect.x * dpr, y: meta.zhRect.y * dpr, w: meta.zhRect.w * dpr, h: meta.zhRect.h * dpr,
    }) : null
    const wcag = (meta.bgRgb && meta.fgRgb) ? Number(contrastRatio(meta.bgRgb, meta.fgRgb).toFixed(2)) : null
    const analytic = style === "siri-wave" ? await main.run(d => window.host.analyticSiriWave(d), durationMs) : null

    stageChecks = {
      reducedMotion: { pass: rmOption.pass && rmMedia.pass, viaOption: rmOption, viaMedia: rmMedia },
      failures,
      residuals,
      textVariety: {
        pass: Boolean(
          (await main.run(() => window.host.errors.length)) === 0
          && (zhInkPixels === null || zhInkPixels > 100)
          && (!note.linkBlockId || meta.linkHref === "https://example.com/motion")
          && (!note.imageBlockId || (meta.imageInfo?.complete && meta.imageInfo.naturalWidth > 0))
          && meta.rawLines.length > 0 && meta.fmtLines.length > 0,
        ),
        zhInkPixels,
        linkHref: meta.linkHref,
        imageInfo: meta.imageInfo,
        rawLineCount: meta.rawLines.length,
        fmtLineCount: meta.fmtLines.length,
      },
      contrast: {
        pass: wcag !== null && wcag >= 4.5,
        bgRgb: meta.bgRgb,
        fgRgb: meta.fgRgb,
        wcagRatio: wcag,
      },
      analytic,
    }
  }

  // 4. Wall-clock benchmark (1x & 4x CPU)
  let bench = null
  if (opts.bench) {
    await main.send("Emulation.setCPUThrottlingRate", { rate: 1 })
    const cpu1x = await main.run(a => window.host.benchRealClock(a), { style, renderer, variant, seed, runs: 3 })
    await main.send("Emulation.setCPUThrottlingRate", { rate: 4 })
    const cpu4x = await main.run(a => window.host.benchRealClock(a), { style, renderer, variant, seed, runs: 3 })
    await main.send("Emulation.setCPUThrottlingRate", { rate: 1 })
    bench = { cpu1x, cpu4x }
  }

  const errors = await main.run(() => [...window.host.errors])
  const durLimit = style === "ink" ? 650 : 1000
  const unreadLimit = style === "blueprint" ? 300 : 120

  return {
    label,
    style,
    requestedRenderer: renderer,
    actualRenderer: startInfo.actualRenderer,
    variant: variant ?? null,
    seed,
    theme,
    note: opts.note,
    durationMs,
    durationLimitMs: durLimit,
    setupMs: startInfo.setupMs,
    firstChangeMs,
    stateAt75,
    endDiff: {
      pass: staticNoiseOk
        && lastEffectMs !== null
        && lastVisSample.maxChannelDiff <= 2
        && diff999Live.maxChannelDiff <= 2
        && smoothDecay
        && (style !== "ink" || prev16Sample.maxChannelDiff <= 2),
      smoothDecay,
      lastVisibleEffectMs: lastEffectMs,
      lastVisibleVsLive: { ms: lastVisSample.ms, maxChannelDiff: lastVisSample.maxChannelDiff, rawMaxChannelDiff: lastVisSample.rawMaxChannelDiff, changedPixels: lastVisSample.changedPixels, rawChangedPixels: lastVisSample.rawChangedPixels, excludedHits: lastVisSample.excludedHits, maxDiffAt: lastVisSample.maxDiffAt, effectActive: lastVisSample.effectActive },
      prev16msVsLive: { ms: prev16Sample.ms, maxChannelDiff: prev16Sample.maxChannelDiff, rawMaxChannelDiff: prev16Sample.rawMaxChannelDiff, changedPixels: prev16Sample.changedPixels, rawChangedPixels: prev16Sample.rawChangedPixels, excludedHits: prev16Sample.excludedHits, maxDiffAt: prev16Sample.maxDiffAt, effectActive: prev16Sample.effectActive },
      handoffWindow6: handoffWindow6.map(({ offsetMs, tag, ms, effectActive, maxChannelDiff, rawMaxChannelDiff, changedPixels, excludedHits, maxDiffAt }) => ({ offsetMs, tag, ms, effectActive, maxChannelDiff, rawMaxChannelDiff, changedPixels, excludedHits, maxDiffAt })),
      pre995VsLive: { maxChannelDiff: diff995Live.maxChannelDiff, rawMaxChannelDiff: diff995Live.rawMaxChannelDiff, changedPixels: diff995Live.changedPixels },
      pre999VsLive: { maxChannelDiff: diff999Live.maxChannelDiff, rawMaxChannelDiff: diff999Live.rawMaxChannelDiff, changedPixels: diff999Live.changedPixels, maxDiffAt: diff999Live.maxDiffAt },
      pre999VsStageClean: { maxChannelDiff: diff999Stage.maxChannelDiff, rawMaxChannelDiff: diff999Stage.rawMaxChannelDiff, changedPixels: diff999Stage.changedPixels },
      stageCleanVsLive: { maxChannelDiff: diffStageLive.maxChannelDiff, rawMaxChannelDiff: diffStageLive.rawMaxChannelDiff, changedPixels: diffStageLive.changedPixels },
      settledVsLive: { maxChannelDiff: diffSettledLive.maxChannelDiff, rawMaxChannelDiff: diffSettledLive.rawMaxChannelDiff, changedPixels: diffSettledLive.changedPixels },
      excludedStaticNoisePixels: { count: noisyPixels.length, limit: 4, pass: staticNoiseOk, pixels: noisyPixels.slice(0, 32) },
      handoffPeak88To999VsLive: { pct: handoffPeakVsLive.pct, maxChannelDiff: handoffPeakVsLive.vsLiveMax, changedPixels: handoffPeakVsLive.vsLivePx },
      handoffPeak88To999VsStage: { pct: handoffPeakVsStage.pct, maxChannelDiff: handoffPeakVsStage.vsStageMax, changedPixels: handoffPeakVsStage.vsStagePx },
      handoffCurve88To999: handoffCurve,
    },
    readability: readability ? {
      passCheck6: readability.maxUnreadableMs <= unreadLimit,
      unreadLimitMs: unreadLimit,
      passCheck7: readability.allReadableAtPct <= 75,
      maxUnreadableMs: readability.maxUnreadableMs,
      worstLine: readability.worstLine,
      minSimFmtAt75: readability.minSimFmtAt75,
      allReadableAtPct: readability.allReadableAtPct,
      ink50: readability.ink50,
      ink50Fixed4: readability.ink50Fixed4,
      ink70: readability.ink70,
      dice50: readability.dice50,
      dice70: readability.dice70,
      lineCount: readability.lineCount,
      lines: readability.lines,
    } : null,
    neighborDiffs,
    stageChecks,
    bench,
    errors,
    files,
  }
}

// ---------------------------------------------------------------------------
// Full NoteEditor integration audit (Checks 2b, 3, 4, 5, 9, 10, 12-large)
// ---------------------------------------------------------------------------

async function runEditorIntegrationAudit(browser, opts, style) {
  const { main, captureClip } = browser
  const dpr = opts.dpr
  const simpleBlocks = [
    { id: "a1", type: "paragraph", content: "Weekly sync summary" },
    { id: "a2", type: "paragraph", content: "Review motion timing curves across styles" },
    { id: "a3", type: "paragraph", content: "Verify undo and cancellation behavior" },
  ]
  const out = {}

  // Check 2b: Delayed response (>100ms) still triggers visible reaction within 100ms
  await main.run(args => window.host.mountLiveEditorForAudit(args), { style, blocks: simpleBlocks, delayMs: -1 })
  const toolbarBefore = await main.run(() => {
    const btn = document.querySelector(".one-format-btn")
    const acts = document.querySelector(".one-actions")
    return {
      hasBtn: Boolean(btn),
      disabled: btn?.disabled ?? null,
      text: btn?.textContent?.trim() ?? null,
      phase: acts?.getAttribute("data-format-phase") ?? null,
      ariaBusy: btn?.getAttribute("aria-busy") ?? null,
    }
  })
  const fmtPromise = main.run(() => {
    window.__fmtDone = window.host.format.format()
    return true
  })
  await fmtPromise
  await main.run(() => window.host.realPause(60))
  const toolbarDuring = await main.run(() => {
    const btn = document.querySelector(".one-format-btn")
    const acts = document.querySelector(".one-actions")
    return {
      disabled: btn?.disabled ?? null,
      text: btn?.textContent?.trim() ?? null,
      phase: acts?.getAttribute("data-format-phase") ?? null,
      ariaBusy: btn?.getAttribute("aria-busy") ?? null,
    }
  })
  await main.run(() => window.host.resolveDelayedFormat())
  await main.run(() => window.__fmtDone)
  await main.run(() => window.host.realPause(50))
  const phaseChanged = toolbarBefore.phase !== toolbarDuring.phase
  const btnChanged = toolbarBefore.disabled !== toolbarDuring.disabled || toolbarBefore.text !== toolbarDuring.text || toolbarBefore.ariaBusy !== toolbarDuring.ariaBusy
  out.check2DelayedReaction = {
    pass: phaseChanged || btnChanged,
    before: toolbarBefore,
    at60ms: toolbarDuring,
  }

  // Check 3: Doc changed & editable BEFORE first animated frame; key press not lost
  await main.run(args => window.host.mountLiveEditorForAudit(args), { style, blocks: simpleBlocks, delayMs: 0 })
  await main.run(() => {
    window.host.globalClock.enable(1000)
    window.__fmtP = window.host.format.format()
  })
  await main.run(() => window.__fmtP)
  // Still ZERO rAF frames stepped!
  const beforeFrame = await main.run(() => {
    const view = window.host.view()
    const blocks = window.host.blocks()
    return {
      docChanged: blocks[0]?.type === "heading",
      editable: view.editable,
      contentEditable: view.dom.getAttribute("contenteditable"),
      stageMounted: Boolean(document.querySelector(".one-format-stage")),
      firstBlockType: blocks[0]?.type,
      pendingRafs: window.host.globalClock.pendingCount(),
    }
  })
  await main.run(() => window.host.caretAtEnd("a3"))
  await main.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Z", text: "Z" })
  await main.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Z" })
  const afterKey = await main.run(() => {
    const blocks = window.host.blocks()
    const stageMounted = Boolean(document.querySelector(".one-format-stage"))
    window.host.globalClock.disable()
    return { textA3: blocks.find(b => b.id === "a3")?.text ?? "", stageMounted }
  })
  out.check3DocBeforeFrame = {
    pass: beforeFrame.docChanged && beforeFrame.editable && afterKey.textA3.endsWith("Z") && !afterKey.stageMounted,
    beforeFrame,
    afterKey,
  }

  // Helper to pause NoteEditor mid-transition (~35% through)
  const startMidFlight = async (blocks = simpleBlocks) => {
    await main.run(args => window.host.mountLiveEditorForAudit(args), { style, blocks, delayMs: 0 })
    await main.run(async () => {
      window.host.globalClock.enable(10_000)
      await window.host.format.format()
      await window.host.realPause(20)
      window.host.globalClock.stepTo(10_000)
      window.host.globalClock.stepTo(10_320)
    })
    return await main.run(() => Boolean(document.querySelector(".one-format-stage")))
  }

  // Check 4: Same-frame cancel on key, pointer, touch, compositionstart, external edit, window resize, container width change
  const check4 = {}
  for (const trigger of ["key", "pointer", "touch", "compositionstart", "externalEdit", "windowResize", "containerWidth"]) {
    const mounted = await startMidFlight()
    let cancelledSameFrame = false
    if (mounted) {
      if (trigger === "key") {
        cancelledSameFrame = await main.run(() => {
          document.querySelector(".ProseMirror").dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true }))
          return !document.querySelector(".one-format-stage")
        })
      } else if (trigger === "pointer") {
        cancelledSameFrame = await main.run(() => {
          document.querySelector(".ProseMirror").dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse", bubbles: true, cancelable: true }))
          return !document.querySelector(".one-format-stage")
        })
      } else if (trigger === "touch") {
        cancelledSameFrame = await main.run(() => {
          document.querySelector(".ProseMirror").dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch", bubbles: true, cancelable: true }))
          return !document.querySelector(".one-format-stage")
        })
      } else if (trigger === "compositionstart") {
        cancelledSameFrame = await main.run(() => {
          document.querySelector(".ProseMirror").dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "n" }))
          return !document.querySelector(".one-format-stage")
        })
      } else if (trigger === "externalEdit") {
        cancelledSameFrame = await main.run(() => {
          window.host.triggerExternalEdit("a2", " [sync]")
          return !document.querySelector(".one-format-stage")
        })
      } else if (trigger === "windowResize") {
        await main.send("Emulation.setDeviceMetricsOverride", { width: opts.width - 140, height: opts.height, deviceScaleFactor: dpr, mobile: false })
        cancelledSameFrame = await main.run(async () => {
          if (!document.querySelector(".one-format-stage")) return true
          await window.host.waitRealFrames(2)
          return !document.querySelector(".one-format-stage")
        })
        await main.send("Emulation.setDeviceMetricsOverride", { width: opts.width, height: opts.height, deviceScaleFactor: dpr, mobile: false })
      } else if (trigger === "containerWidth") {
        cancelledSameFrame = await main.run(async () => {
          const root = document.getElementById("root")
          root.style.maxWidth = "480px"
          root.style.width = "480px"
          // Allow 1 ResizeObserver microtask/frame if installed.
          await window.host.waitRealFrames(2)
          const gone = !document.querySelector(".one-format-stage")
          root.style.maxWidth = ""
          root.style.width = ""
          return gone
        })
      }
    }
    await main.run(() => window.host.globalClock.disable())
    check4[trigger] = { mounted, cancelled: cancelledSameFrame }
  }
  out.check4Cancel = {
    pass: Object.values(check4).every(v => v.mounted && v.cancelled),
    triggers: check4,
  }

  // Check 5: Scrolling — stage moves with text or ends immediately
  const tallBlocks = Array.from({ length: 45 }, (_, i) => ({
    id: `t${i}`, type: "paragraph", content: i === 0 ? "Scroll test heading" : `Paragraph ${i}: The effect must move with the text or end at once when scrolling.`,
  }))
  const scrollMounted = await startMidFlight(tallBlocks)
  const scrollRes = await main.run(async () => {
    const stage = document.querySelector(".one-format-stage")
    const live = document.querySelector(".one-note-live")
    if (!stage || !live) return { mounted: false }
    const before = {
      scrollY: window.scrollY,
      stageTop: stage.getBoundingClientRect().top,
      liveTop: live.getBoundingClientRect().top,
      delta: stage.getBoundingClientRect().top - live.getBoundingClientRect().top,
    }
    window.scrollTo(0, 180)
    // Wait one browser frame so Blink dispatches the `scroll` event for listeners that settle on scroll.
    if (document.querySelector(".one-format-stage")) await window.host.waitRealFrames(2)
    const stageAfter = document.querySelector(".one-format-stage")
    if (!stageAfter) {
      window.scrollTo(0, 0)
      return { mounted: true, ended: true, scrolledTo: 180 }
    }
    const after = {
      scrollY: window.scrollY,
      stageTop: stageAfter.getBoundingClientRect().top,
      liveTop: live.getBoundingClientRect().top,
      delta: stageAfter.getBoundingClientRect().top - live.getBoundingClientRect().top,
    }
    window.scrollTo(0, 0)
    return { mounted: true, ended: false, before, after, driftPx: Number(Math.abs(after.delta - before.delta).toFixed(2)) }
  })
  await main.run(() => window.host.globalClock.disable())
  out.check5Scroll = {
    pass: scrollMounted && (scrollRes.ended || (scrollRes.after?.scrollY > 50 && scrollRes.driftPx <= 1)),
    ...scrollRes,
  }

  // Check 9: Selection-only format leaves untouched text unchanged pixel-for-pixel (maxDiff == 0)
  const selBlocks = [
    { id: "u-top", type: "paragraph", content: "Untouched header line stays pixel identical during selection format." },
    { id: "u-mid", type: "paragraph", content: "Format only this selected middle line into a bullet item" },
    { id: "u-bot", type: "paragraph", content: "Untouched footer line stays pixel identical during selection format." },
  ]
  await main.run(args => window.host.mountLiveEditorForAudit(args), { style, blocks: selBlocks, delayMs: 0, formatMode: "selectionSingle" })
  // Hide the blinking text caret so selection-only pixel diff measures real rendering only.
  await main.run(() => {
    const st = document.createElement("style")
    st.id = "__motion-hide-caret"
    st.textContent = ".ProseMirror, .ProseMirror * { caret-color: transparent !important; }"
    document.head.appendChild(st)
  })
  const rectsBefore = await main.run(() => {
    const r = id => {
      const b = document.querySelector(`[data-node-type="blockOuter"][data-id="${id}"]`).getBoundingClientRect()
      return { x: Math.floor(b.left), y: Math.floor(b.top), w: Math.floor(b.width), h: Math.floor(b.height) }
    }
    const editor = document.querySelector(".one-editor").getBoundingClientRect()
    return {
      top: r("u-top"),
      bot: r("u-bot"),
      clip: { x: 0, y: 0, width: Math.min(window.innerWidth, Math.ceil(editor.right) + 4), height: Math.min(window.innerHeight, Math.ceil(editor.bottom) + 40) },
    }
  })
  const fullBefore = await captureClip(rectsBefore.clip)
  await main.run(() => {
    window.host.selectBlock("u-mid")
    window.host.globalClock.enable(30_000)
  })
  // Trigger Mod+Shift+F (Linux: Ctrl+Shift+F)
  await main.send("Input.dispatchKeyEvent", { type: "keyDown", key: "F", code: "KeyF", modifiers: 2 | 8 })
  await main.send("Input.dispatchKeyEvent", { type: "keyUp", key: "F", code: "KeyF", modifiers: 2 | 8 })
  await main.run(async () => {
    await window.host.realPause(120)
    window.host.globalClock.stepTo(30_000)
    window.host.globalClock.stepTo(30_350)
    await window.host.waitRealFrames(2)
  })
  const midInfo = await main.run(() => {
    const stage = document.querySelector('.one-format-stage[data-scope="scoped"]')
    const r = id => {
      const b = document.querySelector(`.one-note-live [data-node-type="blockOuter"][data-id="${id}"]`)?.getBoundingClientRect()
      return b ? { x: Math.floor(b.left), y: Math.floor(b.top), w: Math.floor(b.width), h: Math.floor(b.height) } : null
    }
    const sel = window.getSelection()
    const pill = document.querySelector(".one-block-format-pill, .bn-formatting-toolbar")
    return {
      scopedMounted: Boolean(stage),
      stageRect: stage ? { top: Math.round(stage.getBoundingClientRect().top), bottom: Math.round(stage.getBoundingClientRect().bottom) } : null,
      pillVisible: Boolean(pill),
      selText: sel?.toString() ?? "",
      top: r("u-top"),
      bot: r("u-bot"),
      blocks: window.host.blocks().map(b => b.type),
    }
  })
  const fullMid = await captureClip(rectsBefore.clip)
  await main.run(() => {
    document.getElementById("__motion-hide-caret")?.remove()
    window.host.globalClock.disable()
  })
  const scaleR = r => ({ x: r.x * dpr, y: r.y * dpr, w: r.w * dpr, h: r.h * dpr })
  const topDiff = midInfo.top ? diffAlignedRects(fullBefore.img, scaleR(rectsBefore.top), fullMid.img, scaleR(midInfo.top)) : { maxChannelDiff: -1, changedPixels: -1 }
  const botDiff = midInfo.bot ? diffAlignedRects(fullBefore.img, scaleR(rectsBefore.bot), fullMid.img, scaleR(midInfo.bot)) : { maxChannelDiff: -1, changedPixels: -1 }
  out.check9SelectionOnly = {
    pass: midInfo.scopedMounted && topDiff.maxChannelDiff === 0 && botDiff.maxChannelDiff === 0,
    scopedMounted: midInfo.scopedMounted,
    stageRect: midInfo.stageRect,
    pillVisible: midInfo.pillVisible,
    selText: midInfo.selText,
    blockTypes: midInfo.blocks,
    topDiff,
    botDiff,
  }

  // Check 10: Undo instant in 1 step; Undo chip appears AFTER animation (never over it)
  await main.run(args => window.host.mountLiveEditorForAudit(args), { style, blocks: simpleBlocks, delayMs: 0 })
  const beforeUndoBlocks = await main.run(() => window.host.blocks())
  const undoRes = await main.run(async () => {
    window.host.globalClock.enable(40_000)
    await window.host.format.format()
    await window.host.realPause(20)
    const samples = []
    for (const dt of [0, 200, 500, 800]) {
      window.host.globalClock.stepTo(40_000 + dt)
      await window.host.realPause(5)
      samples.push({
        dt,
        stage: Boolean(document.querySelector(".one-format-stage")),
        chip: Boolean(document.querySelector(".one-undo-chip")),
      })
    }
    const chipDuringAnim = samples.some(s => s.stage && s.chip)
    window.host.globalClock.stepTo(41_500)
    await window.host.realPause(50)
    window.host.globalClock.disable()
    await window.host.realPause(50)
    const stageAfter = Boolean(document.querySelector(".one-format-stage"))
    const chipAfter = Boolean(document.querySelector(".one-undo-chip"))
    const chipBtn = document.querySelector(".one-undo-chip-action")
    const t0 = performance.now()
    if (chipBtn) chipBtn.click()
    else window.host.format.undoFormat()
    await window.host.realPause(30)
    const undoMs = Number((performance.now() - t0).toFixed(1))
    const afterBlocks = window.host.blocks()
    return { samples, chipDuringAnim, stageAfter, chipAfter, undoMs, afterBlocks }
  })
  const restored = JSON.stringify(undoRes.afterBlocks.map(b => [b.type, b.text])) === JSON.stringify(beforeUndoBlocks.map(b => [b.type, b.text]))
  out.check10Undo = {
    pass: !undoRes.chipDuringAnim && !undoRes.stageAfter && undoRes.chipAfter && restored,
    chipDuringAnim: undoRes.chipDuringAnim,
    stageAfter: undoRes.stageAfter,
    chipAfter: undoRes.chipAfter,
    restoredInOneStep: restored,
    samples: undoRes.samples,
  }

  // Check 12d (large text): 2200 blocks should skip/window cleanly without hanging
  const largeBlocks = [
    ...Array.from({ length: 20 }, (_, i) => ({ id: `l${i}`, type: "paragraph", content: `Item ${i}: short note line` })),
    ...Array.from({ length: 2180 }, (_, i) => ({ id: `d${i}`, type: "divider" })),
  ]
  await main.run(args => window.host.mountLiveEditorForAudit(args), { style, blocks: largeBlocks, delayMs: 0 })
  const largeRes = await main.run(async () => {
    window.host.clearErrors()
    const t0 = performance.now()
    const ok = await window.host.format.format()
    const ms = Number((performance.now() - t0).toFixed(1))
    await window.host.realPause(30)
    return { ok, ms, errors: [...window.host.errors] }
  })
  out.check12LargeText = { pass: largeRes.ok && largeRes.errors.length === 0, ...largeRes }

  return out
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) { printHelp(); return }
  mkdirSync(opts.out, { recursive: true })

  const targets = []
  if (opts.baseline) {
    const specs = [
      { style: "siri-wave", renderer: "webgl2" },
      { style: "siri-wave", renderer: "dom" },
      { style: "blueprint", renderer: "dom" },
      { style: "gemini", renderer: "dom" },
    ]
    for (const s of specs) {
      for (const theme of opts.themes) {
        targets.push({ ...s, theme, seed: opts.seed, label: `${s.style}-${s.renderer}-${theme}` })
      }
    }
  } else {
    for (const style of opts.styles) {
      for (const theme of opts.themes) {
        const suffix = [
          opts.label || style,
          opts.variant || null,
          opts.renderer !== "auto" ? opts.renderer : null,
          opts.themes.length > 1 || !opts.label ? theme : null,
        ].filter(Boolean).join("-")
        targets.push({ style, renderer: opts.renderer, variant: opts.variant, theme, seed: opts.seed, label: suffix })
      }
    }
  }

  console.error(`[motion-record] launching Chrome (repo=${opts.repo}, targets=${targets.length}, out=${opts.out})`)
  const browser = await openRecorderBrowser(opts)
  try {
    const webgl2 = await browser.main.run(() => window.host.webgl2)
    console.error(`[motion-record] WebGL2: ${JSON.stringify(webgl2)}`)

    const results = []
    for (const target of targets) {
      console.error(`[motion-record] running ${target.label}...`)
      const res = await runTarget(browser, opts, target)
      results.push(res)
      const r6 = res.readability ? `unread=${res.readability.maxUnreadableMs}ms r75=${res.readability.allReadableAtPct}%` : ""
      const nz = res.endDiff.excludedStaticNoisePixels
      console.error(`[motion-record]   done ${target.label}: renderer=${res.actualRenderer} dur=${res.durationMs}ms first=${res.firstChangeMs}ms lastEff=${res.endDiff.lastVisibleEffectMs}ms (last=${res.endDiff.lastVisibleVsLive.maxChannelDiff}[raw=${res.endDiff.lastVisibleVsLive.rawMaxChannelDiff}], -16.7=${res.endDiff.prev16msVsLive.maxChannelDiff}, 99.9%=${res.endDiff.pre999VsLive.maxChannelDiff}, noise=${nz.count}px, pass=${res.endDiff.pass}) ${r6} errors=${res.errors.length}`)
    }

    let editorAudit = null
    if (opts.audit) {
      editorAudit = {}
      const uniqueStyles = [...new Set(targets.map(t => t.style))].filter(s => s === "siri-wave" || s === "blueprint" || s === "gemini" || (s === "ink" && existsSync(resolve(opts.repo, "src/ink-transition.ts")) && readFileSync(resolve(opts.repo, "src/transition-style.ts"), "utf8").includes('"ink"')))
      for (const style of uniqueStyles) {
        console.error(`[motion-record] running NoteEditor integration audit for ${style}...`)
        editorAudit[style] = await runEditorIntegrationAudit(browser, opts, style)
      }
    }

    const report = {
      generatedAt: new Date().toISOString(),
      repo: opts.repo,
      note: opts.note,
      viewport: { width: opts.width, height: opts.height, dpr: opts.dpr },
      webgl2,
      results,
      editorAudit,
    }
    mkdirSync(dirname(opts.json), { recursive: true })
    writeFileSync(opts.json, JSON.stringify(report, null, 2))
    console.error(`[motion-record] wrote ${opts.json}`)
  } finally {
    await browser.close()
  }
}

main().catch(err => {
  console.error("[motion-record] FATAL:", err?.stack || err)
  process.exit(1)
})
