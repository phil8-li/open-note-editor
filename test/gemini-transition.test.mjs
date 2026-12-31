import assert from "node:assert/strict"
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { build } from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"

const root = fileURLToPath(new URL("../", import.meta.url))
const moduleSpecifier = process.env.GEMINI_TRANSITION_MODULE
  ? pathToFileURL(resolve(root, process.env.GEMINI_TRANSITION_MODULE)).href
  : "../dist/gemini-transition.js"
const compiledFilePath = process.env.GEMINI_TRANSITION_MODULE
  ? resolve(root, process.env.GEMINI_TRANSITION_MODULE)
  : resolve(root, "dist/gemini-transition.js")

const {
  GEMINI_DURATION_MS,
  GEMINI_GLIDE_SPAN,
  GEMINI_GLIDE_STAGGER,
  GEMINI_ORBIT_PERIOD_MS,
  GEMINI_PHASE_WINDOWS,
  GEMINI_REDUCED_MOTION_MS,
  GEMINI_REVERSE_DURATION_MS,
  GEMINI_SHIMMER_PERIOD_MS,
  GEMINI_SPARKLE_PERIOD_MS,
  computeGeminiPhase,
  detectGeminiTheme,
  geminiGlideAt,
  geminiLinePhase,
  geminiSparklePath,
  planGeminiSkeletonBars,
  runGeminiTransform,
} = await import(moduleSpecifier)

const css = await readFile(resolve(root, "src/gemini-transition.css"), "utf8")
const source = await readFile(resolve(root, "src/gemini-transition.ts"), "utf8")

const BANNED_CONTAINER_SELECTORS = [
  ".one-gem-wash",
  ".one-gem-ribbon",
  ".one-gem-pill",
  ".one-gem-pill-label",
]

// ---------------------------------------------------------------------------------------------
// Minimal deterministic DOM double & scheduler
// ---------------------------------------------------------------------------------------------

class MockNode {
  constructor(doc) {
    this.ownerDocument = doc
    this.parentNode = null
    this.childNodes = []
  }
  get isConnected() {
    for (let node = this; node; node = node.parentNode) if (node === this.ownerDocument.documentElement) return true
    return false
  }
  remove() {
    if (!this.parentNode) return
    const kids = this.parentNode.childNodes
    const idx = kids.indexOf(this)
    if (idx >= 0) kids.splice(idx, 1)
    this.parentNode = null
  }
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null
  }
}

class MockText extends MockNode {
  constructor(doc, data) {
    super(doc)
    this.nodeType = 3
    this.data = data
  }
  get textContent() {
    return this.data
  }
  cloneNode() {
    return new MockText(this.ownerDocument, this.data)
  }
}

class MockStyle {
  constructor(owner) {
    this.owner = owner
    this.props = new Map()
  }
  setProperty(name, value, priority = "") {
    if (value === "" || value == null) return void this.removeProperty(name)
    this.props.set(name, { value: String(value), priority })
    this.owner.hasStyle = true
  }
  getPropertyValue(name) {
    return this.props.get(name)?.value ?? ""
  }
  getPropertyPriority(name) {
    return this.props.get(name)?.priority ?? ""
  }
  removeProperty(name) {
    const value = this.getPropertyValue(name)
    this.props.delete(name)
    return value
  }
  get cssText() {
    return [...this.props]
      .map(([key, { value, priority }]) => `${key}: ${value}${priority ? " !important" : ""};`)
      .join(" ")
  }
  set cssText(text) {
    this.props.clear()
    for (const part of String(text).split(";")) {
      const at = part.indexOf(":")
      if (at > 0) this.setProperty(part.slice(0, at).trim(), part.slice(at + 1).trim())
    }
  }
}

const rectOf = r => ({
  left: r.x,
  top: r.y,
  width: r.w,
  height: r.h,
  right: r.x + r.w,
  bottom: r.y + r.h,
  x: r.x,
  y: r.y,
})

function matchesSelector(el, selector) {
  return selector.split(",").some(part => {
    const trimmed = part.trim()
    if (trimmed.startsWith(".")) {
      const classes = trimmed.slice(1).split(".")
      const elClasses = el.className.split(/\s+/)
      return classes.every(c => elClasses.includes(c))
    }
    const match = /^([a-z0-9]*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i.exec(trimmed)
    if (!match) return false
    const [, tag, attribute, value] = match
    if (tag && el.tagName !== tag.toUpperCase()) return false
    if (attribute) {
      const actual = el.getAttribute(attribute)
      if (actual === null) return false
      if (value !== undefined && actual !== value) return false
    }
    return Boolean(tag || attribute)
  })
}

class MockElement extends MockNode {
  constructor(doc, tag, namespace = null) {
    super(doc)
    this.nodeType = 1
    this.tagName = tag.toUpperCase()
    this.namespaceURI = namespace
    this.attrs = new Map()
    this.style = new MockStyle(this)
    this.hasStyle = false
    this.listeners = new Map()
    this.rect = null
    this.computedStyle = {}
  }
  setAttribute(name, value) {
    if (name === "style") {
      this.style.cssText = value
      this.hasStyle = true
      return
    }
    this.attrs.set(name, String(value))
  }
  getAttribute(name) {
    if (name === "style") return this.hasStyle ? this.style.cssText : null
    return this.attrs.has(name) ? this.attrs.get(name) : null
  }
  hasAttribute(name) {
    return this.getAttribute(name) !== null
  }
  removeAttribute(name) {
    if (name === "style") {
      this.style.props.clear()
      this.hasStyle = false
      return
    }
    this.attrs.delete(name)
  }
  appendChild(child) {
    child.remove()
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  append(...kids) {
    for (const kid of kids) this.appendChild(typeof kid === "string" ? new MockText(this.ownerDocument, kid) : kid)
  }
  get children() {
    return this.childNodes.filter(node => node.nodeType === 1)
  }
  get textContent() {
    return this.childNodes.map(node => node.textContent).join("")
  }
  set textContent(value) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    if (value) this.appendChild(new MockText(this.ownerDocument, String(value)))
  }
  get className() {
    return this.getAttribute("class") ?? ""
  }
  contains(other) {
    for (let node = other; node; node = node.parentNode) if (node === this) return true
    return false
  }
  descendants() {
    return this.children.flatMap(child => [child, ...child.descendants()])
  }
  querySelectorAll(selector) {
    return this.descendants().filter(el => matchesSelector(el, selector))
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(listener)
  }
  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener)
  }
  dispatch(type) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type })
  }
  listenerCount() {
    return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0)
  }
  getBoundingClientRect() {
    return rectOf(this.rect ?? { x: 0, y: 0, w: 0, h: 0 })
  }
  getClientRects() {
    return this.rect && this.rect.w * this.rect.h > 0 ? [this.getBoundingClientRect()] : []
  }
  get clientWidth() {
    return this.rect?.w ?? 0
  }
  get clientTop() {
    return 0
  }
  get clientLeft() {
    return 0
  }
  get scrollTop() {
    return 0
  }
  get scrollLeft() {
    return 0
  }
  cloneNode(deep) {
    const copy = new MockElement(this.ownerDocument, this.tagName, this.namespaceURI)
    for (const [key, value] of this.attrs) copy.attrs.set(key, value)
    if (this.hasStyle) copy.setAttribute("style", this.style.cssText)
    copy.computedStyle = { ...this.computedStyle }
    copy.rect = this.rect ? { ...this.rect } : null
    if (deep) for (const child of this.childNodes) copy.appendChild(child.cloneNode(true))
    return copy
  }
}

const COMPUTED_DEFAULTS = {
  display: "block",
  visibility: "visible",
  opacity: "1",
  position: "static",
  "box-sizing": "border-box",
  "font-size": "16px",
  "line-height": "26px",
  "font-family": "Google Sans Flex, sans-serif",
  "font-weight": "400",
  "font-style": "normal",
  "background-color": "transparent",
  "border-radius": "0px",
  color: "rgb(31, 31, 31)",
}

function createDom({ reduce = false, darkMedia = false } = {}) {
  const windowListeners = new Map()
  const reduceMedia = {
    matches: reduce,
    listeners: new Set(),
    addEventListener(_type, listener) {
      this.listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      this.listeners.delete(listener)
    },
    trigger(next) {
      this.matches = next
      for (const fn of [...this.listeners]) fn({ matches: next })
    },
  }
  const colorMedia = { matches: darkMedia }
  const win = {
    getComputedStyle(el) {
      const values = { ...COMPUTED_DEFAULTS, ...el.computedStyle }
      if (el.hasAttribute?.("hidden")) values.display = "none"
      return { getPropertyValue: prop => values[prop] ?? "" }
    },
    matchMedia(query) {
      if (String(query).includes("prefers-color-scheme: dark")) return colorMedia
      return reduceMedia
    },
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set())
      windowListeners.get(type).add(listener)
    },
    removeEventListener(type, listener) {
      windowListeners.get(type)?.delete(listener)
    },
    dispatch(type) {
      for (const listener of [...(windowListeners.get(type) ?? [])]) listener({ type })
    },
    listenerCount: () => [...windowListeners.values()].reduce((sum, set) => sum + set.size, 0),
  }
  const doc = {
    defaultView: win,
    createElement: tag => new MockElement(doc, tag),
    createElementNS: (namespace, tag) => new MockElement(doc, tag, namespace),
  }
  doc.documentElement = new MockElement(doc, "html")
  doc.body = new MockElement(doc, "body")
  doc.documentElement.appendChild(doc.body)
  return { doc, win, reduceMedia, colorMedia }
}

function createScheduler() {
  let clock = 0
  let queue = []
  let id = 0
  return {
    now: () => clock,
    requestFrame(callback) {
      const handle = ++id
      queue.push({ handle, callback })
      return handle
    },
    cancelFrame(handle) {
      queue = queue.filter(item => item.handle !== handle)
    },
    advance(ms) {
      clock += ms
      const due = queue
      queue = []
      for (const item of due) item.callback(clock)
    },
    run(totalMs, step = 16) {
      this.advance(0)
      for (let t = 0; t < totalMs && queue.length; t += step) this.advance(step)
    },
    get pending() {
      return queue.length
    },
  }
}

const BILINGUAL_TRANSCRIPT =
  "Quarterly sync notes 那个 launch readiness looks solid across light and dark modes Polish Gemini transitions Verify dark mode contrast Run full automated test matrix Quiet luminous light marks only the AI moment."

function createStage({ reduce = false, rawHidden = false, splitView = false, dark = false, withRich = false } = {}) {
  const dom = createDom({ reduce })
  const { doc } = dom
  if (dark) {
    doc.documentElement.setAttribute("class", "dark")
  }
  const make = (tag, attrs = {}, rect = null, text = "") => {
    const el = doc.createElement(tag)
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
    el.rect = rect
    if (dark) el.computedStyle.color = "rgb(230, 230, 230)"
    if (text) el.textContent = text
    return el
  }

  const canvas = make("div", { class: "one-editor" }, { x: 0, y: 0, w: 960, h: 480 })
  const stageRect = splitView ? { x: 0, y: 0, w: 960, h: 440 } : { x: 0, y: 0, w: 600, h: 440 }
  const stage = make("div", { class: "one-gem-stage" }, stageRect)

  const rawRect = rawHidden
    ? null
    : splitView
      ? { x: 0, y: 0, w: 440, h: 160 }
      : { x: 0, y: 0, w: 600, h: 110 }
  const raw = make("div", rawHidden ? { hidden: "" } : { class: "one-raw" }, rawRect, BILINGUAL_TRANSCRIPT)

  if (withRich && !rawHidden) {
    const srcFig = make("figure", { "data-voice-block-id": "img-1" }, { x: 0, y: 120, w: 320, h: 120 })
    srcFig.computedStyle["border-radius"] = "12px"
    const srcImg = make("img", { src: "data:image/svg+xml,<svg/>", alt: "Checkout" }, { x: 0, y: 120, w: 320, h: 120 })
    srcImg.computedStyle["border-radius"] = "12px"
    srcFig.appendChild(srcImg)
    raw.appendChild(srcFig)
  }

  const fmtX = splitView ? 480 : 0
  const fmtW = splitView ? 460 : 600
  const formatted = make("div", { class: "one-formatted" }, { x: fmtX, y: 0, w: fmtW, h: 400 })

  const blocks = [
    { id: "b1", type: "heading", level: 2, text: "Quarterly Sync Notes", rect: { x: fmtX, y: 0, w: fmtW, h: 36 } },
    { id: "b2", type: "paragraph", text: "Launch readiness looks solid across light and dark modes.", rect: { x: fmtX, y: 44, w: fmtW, h: 68 } },
    { id: "b3", type: "bulletListItem", text: "Polish Gemini transitions", rect: { x: fmtX, y: 120, w: fmtW, h: 28 } },
    { id: "b4", type: "numberedListItem", text: "Verify dark mode contrast", rect: { x: fmtX, y: 156, w: fmtW, h: 28 } },
    { id: "b5", type: "checkListItem", checked: true, text: "Run full automated test matrix", rect: { x: fmtX, y: 192, w: fmtW, h: 28 } },
    { id: "b6", type: "quote", text: "Quiet luminous light marks only the AI moment.", rect: { x: fmtX, y: 228, w: fmtW, h: 52 } },
  ]
  for (const block of blocks) {
    const attrs = { "data-voice-block-id": block.id, "data-voice-block-type": block.type }
    if (block.checked) attrs["data-checked"] = "true"
    const el = make("div", attrs, block.rect, block.text)
    if (block.type === "heading") el.computedStyle["font-size"] = "24px"
    formatted.appendChild(el)
    block.el = el
  }

  if (withRich) {
    const dstFig = make("figure", { "data-voice-block-id": "img-1" }, { x: fmtX + 20, y: 292, w: 360, h: 132 })
    dstFig.computedStyle["border-radius"] = "12px"
    const dstImg = make("img", { src: "data:image/svg+xml,<svg/>", alt: "Checkout" }, { x: fmtX + 20, y: 292, w: 360, h: 132 })
    dstImg.computedStyle["border-radius"] = "12px"
    dstFig.appendChild(dstImg)
    formatted.appendChild(dstFig)
  }

  // Pre-existing inline style on one block to prove exact restoration.
  blocks[1].el.setAttribute("style", "color: rgb(18, 52, 86)")

  stage.append(raw, formatted)
  canvas.appendChild(stage)
  doc.body.appendChild(canvas)
  return {
    ...dom,
    canvas,
    stage,
    raw,
    formatted,
    blocks,
    formattedBlocks: blocks.map(({ id, type, level, checked, text }) => ({ id, type, level, checked, text })),
  }
}

function snapshotHostState(fixture) {
  const capture = el => ({
    style: el.getAttribute("style"),
    attrs: [...el.attrs.entries()].sort(([a], [b]) => a.localeCompare(b)),
  })
  return {
    canvas: capture(fixture.canvas),
    stage: capture(fixture.stage),
    raw: capture(fixture.raw),
    formatted: capture(fixture.formatted),
    blocks: fixture.blocks.map(b => capture(b.el)),
  }
}

function layerOf(stage) {
  return stage.querySelector(".one-gem-layer")
}

function assertZeroContainerEffects(rootEl, context) {
  for (const sel of BANNED_CONTAINER_SELECTORS) {
    assert.equal(
      rootEl.querySelector(sel),
      null,
      `${context}: banned container effect ${sel} must NEVER mount`,
    )
  }
}

// ---------------------------------------------------------------------------------------------
// 1. Calm pacing constants (920ms / 640ms / 160ms) & 4-phase clock (computeGeminiPhase)
// ---------------------------------------------------------------------------------------------

test("exports calm Gemini timing constants (920ms / 640ms / 160ms, 1400ms shimmer) and preserved helper constants", () => {
  assert.equal(GEMINI_DURATION_MS, 920)
  assert.equal(GEMINI_REVERSE_DURATION_MS, 640)
  assert.equal(GEMINI_REDUCED_MOTION_MS, 160)
  assert.equal(GEMINI_SHIMMER_PERIOD_MS, 1400)
  assert.equal(GEMINI_SPARKLE_PERIOD_MS, 2133)
  assert.equal(GEMINI_ORBIT_PERIOD_MS, 1900)
  assert.equal(GEMINI_GLIDE_STAGGER, 0.24)
  assert.equal(GEMINI_GLIDE_SPAN, 0.6)
  assert.deepEqual(GEMINI_PHASE_WINDOWS, {
    prepare: [0, 0.20],
    active: [0.20, 0.44],
    reveal: [0.44, 0.74],
    settle: [0.74, 1],
  })
})

test("computeGeminiPhase tracks all 4 calm phases monotonically across 920ms", () => {
  const p0 = computeGeminiPhase(0)
  assert.equal(p0.phase, "prepare")
  assert.equal(p0.t, 0)
  assert.equal(p0.prepare, 0)
  assert.equal(p0.active, 0)

  const pPrep = computeGeminiPhase(92) // 10%
  assert.equal(pPrep.phase, "prepare")
  assert.ok(Math.abs(pPrep.prepare - 0.5) < 0.01)

  const pAct = computeGeminiPhase(294.4) // 32%
  assert.equal(pAct.phase, "active")
  assert.equal(pAct.prepare, 1)
  assert.ok(Math.abs(pAct.active - 0.5) < 0.01)
  assert.equal(pAct.reveal, 0)

  const pRev = computeGeminiPhase(542.8) // 59%
  assert.equal(pRev.phase, "reveal")
  assert.equal(pRev.active, 1)
  assert.ok(Math.abs(pRev.reveal - 0.5) < 0.01)
  assert.equal(pRev.settle, 0)

  const pSet = computeGeminiPhase(800.4) // 87%
  assert.equal(pSet.phase, "settle")
  assert.equal(pSet.reveal, 1)
  assert.ok(Math.abs(pSet.settle - 0.5) < 0.01)

  const pDone = computeGeminiPhase(GEMINI_DURATION_MS)
  assert.equal(pDone.phase, "done")
  assert.equal(pDone.t, 1)
  assert.equal(pDone.settle, 1)

  assert.equal(computeGeminiPhase(10, 0).phase, "done")
  assert.equal(computeGeminiPhase(-50).phase, "prepare")
})

// ---------------------------------------------------------------------------------------------
// 2. Preserved pure helper exports: geminiSparklePath, planGeminiSkeletonBars, geminiGlideAt, theme
// ---------------------------------------------------------------------------------------------

test("geminiSparklePath morphs cubic Bezier concavity from plump tip 2.5 to sharp tip 1.0", () => {
  const plump = geminiSparklePath(0)
  const mid = geminiSparklePath(0.5)
  const sharp = geminiSparklePath(1)

  assert.equal(
    plump,
    "M12 2.5 C12.8 8.2 15.8 11.2 21.5 12 C15.8 12.8 12.8 15.8 12 21.5 C11.2 15.8 8.2 12.8 2.5 12 C8.2 11.2 11.2 8.2 12 2.5 Z",
  )
  assert.equal(
    sharp,
    "M12 1 C12.25 7.4 16.6 11.75 23 12 C16.6 12.25 12.25 16.6 12 23 C11.75 16.6 7.4 12.25 1 12 C7.4 11.75 11.75 7.4 12 1 Z",
  )
  assert.match(mid, /^M12 1\.75 C.* 22\.25 12 C.* 12 22\.25 C.* 1\.75 12 C.* 12 1\.75 Z$/)
  for (const path of [plump, mid, sharp]) {
    assert.deepEqual(path.match(/[MCZ]/g), ["M", "C", "C", "C", "C", "Z"])
  }
  assert.equal(geminiSparklePath(-3), plump)
  assert.equal(geminiSparklePath(5), sharp)
})

test("planGeminiSkeletonBars produces tight block-aware geometry (18px headings, 12px lines, 6px bullets, 12px checkboxes, 2.5px quote rails, +32ms stagger)", () => {
  const bars = planGeminiSkeletonBars([
    { id: "h", type: "heading", level: 2, text: "Q3 Plan", x: 0, y: 0, w: 600, h: 36 },
    { id: "p", type: "paragraph", x: 0, y: 44, w: 600, h: 72 },
    { id: "b", type: "bulletListItem", x: 0, y: 124, w: 600, h: 26 },
    { id: "c", type: "checkListItem", checked: false, x: 0, y: 192, w: 600, h: 26 },
    { id: "q", type: "quote", x: 0, y: 226, w: 600, h: 50 },
    { id: "skip", type: "paragraph", x: 0, y: 290, w: 0, h: 26 },
  ])
  const heading = bars.find(b => b.kind === "heading")
  const line = bars.find(b => b.kind === "line")
  const bullet = bars.find(b => b.kind === "bullet")
  const checkbox = bars.find(b => b.kind === "checkbox")
  const quoteRail = bars.find(b => b.kind === "quote-rail")

  assert.ok(heading && line && bullet && checkbox && quoteRail)
  assert.equal(heading.h, 18)
  assert.equal(heading.radius, 6)
  assert.ok(heading.w < 300, `short heading bar should fit text tightly, got ${heading.w}`)
  assert.equal(line.h, 12)
  assert.equal(line.radius, 4)
  assert.equal(bullet.w, 6)
  assert.equal(bullet.h, 6)
  assert.equal(checkbox.w, 12)
  assert.equal(checkbox.h, 12)
  assert.equal(quoteRail.w, 2.5)
  assert.equal(line.delayMs - heading.delayMs, 32)
  assert.equal(bars.filter(b => b.blockId === "skip").length, 0)
})

test("geminiLinePhase and geminiGlideAt exports remain monotonic and backwards compatible", () => {
  assert.equal(geminiLinePhase(0, 0), 0)
  assert.equal(geminiLinePhase(1, 1), 1)
  assert.ok(geminiGlideAt(0.3, 0) > geminiGlideAt(0.3, 0.5))
  assert.ok(geminiGlideAt(0.5, 0.2) >= geminiGlideAt(0.25, 0.2))
})

test("detectGeminiTheme honors explicit override, ancestor markers, luminance, and media fallback", () => {
  assert.equal(detectGeminiTheme(null), "light")
  assert.equal(detectGeminiTheme(null, "dark"), "dark")

  const { doc } = createDom({ darkMedia: false })
  const stage = doc.createElement("div")
  doc.body.appendChild(stage)
  assert.equal(detectGeminiTheme(stage), "light")

  doc.documentElement.setAttribute("class", "dark")
  assert.equal(detectGeminiTheme(stage), "dark")
  assert.equal(detectGeminiTheme(stage, "light"), "light")

  doc.body.setAttribute("data-theme", "light")
  assert.equal(detectGeminiTheme(stage), "light")

  doc.documentElement.removeAttribute("class")
  doc.body.removeAttribute("data-theme")
  doc.body.computedStyle["background-color"] = "rgb(19, 19, 20)"
  assert.equal(detectGeminiTheme(stage), "dark")
  doc.body.computedStyle["background-color"] = "#faf9f9"
  assert.equal(detectGeminiTheme(stage), "light")

  const darkDom = createDom({ darkMedia: true })
  const darkStage = darkDom.doc.createElement("div")
  darkDom.doc.body.appendChild(darkStage)
  assert.equal(detectGeminiTheme(darkStage), "dark")
})

// ---------------------------------------------------------------------------------------------
// 3. Clean 4-Phase Content-Only Forward Runtime:
//    ZERO container effects, ZERO horizontal word flying, Phase 1 dimmed glyph shimmer in place,
//    Phase 2 tight content-fitted shimmer lines, Phase 3 feathered reveal + Cobalt/Ice-Blue ink +
//    calm 3px vertical settle + bare 14px sparkle (fades by 78%), Phase 4 crisp ink settle
// ---------------------------------------------------------------------------------------------

test("runGeminiTransform runs clean 4-phase content-only choreography with ZERO container effects and ZERO horizontal word flying", async () => {
  const fixture = createStage({ dark: false })
  const before = snapshotHostState(fixture)
  const scheduler = createScheduler()
  const phases = []
  let completedCount = 0

  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    canvasEl: fixture.canvas,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    showStatusPill: true, // Even when explicitly true, ZERO status pill may mount!
    scheduler,
    onPhaseChange: phase => phases.push(phase),
    onComplete: () => {
      completedCount++
    },
  })

  // Frame 0: layer strictly inside stageEl, ZERO container effects, ZERO flying word sprites.
  const layer = layerOf(fixture.stage)
  assert.ok(layer)
  assert.equal(layer.parentNode, fixture.stage)
  assert.equal(fixture.canvas.children.length, 1, "must never append overlays to canvasEl")
  assert.equal(layer.getAttribute("aria-hidden"), "true")
  assert.equal(layer.hasAttribute("inert"), true)
  assert.equal(layer.getAttribute("data-gem-theme"), "light")
  assert.equal(fixture.formatted.style.getPropertyValue("opacity"), "0")
  assert.equal(layer.querySelectorAll(".one-gem-word").length, 0, "must NEVER mount horizontal-flying word sprites")
  assertZeroContainerEffects(fixture.canvas, "frame 0")

  // Source glyphs sit calmly in place with zero transform.
  const sourceGroup = layer.querySelector(".one-gem-source-group")
  const sourceGlyphs = layer.querySelectorAll(".one-gem-source-glyph")
  assert.ok(sourceGroup && sourceGlyphs.length >= 15)
  for (const glyph of sourceGlyphs) {
    assert.equal(glyph.style.getPropertyValue("transform"), "", "source glyphs must never fly horizontally")
  }

  // Content-fitted shimmer lines exist with tight geometry (heading bar narrower than full 600px column!).
  const contentLines = layer.querySelector(".one-gem-content-lines")
  assert.ok(contentLines)
  const bars = layer.querySelectorAll(".one-gem-content-bar")
  const barKinds = new Set(bars.map(b => b.getAttribute("data-gem-bar-kind")))
  for (const kind of ["heading", "line", "bullet", "checkbox", "quote-rail"]) {
    assert.ok(barKinds.has(kind), `missing content-fitted bar kind ${kind}`)
  }
  const headingBar = bars.find(b => b.getAttribute("data-gem-bar-kind") === "heading")
  assert.equal(headingBar.style.getPropertyValue("height"), "18px")
  assert.equal(headingBar.style.getPropertyValue("border-radius"), "6px")
  assert.ok(
    parseFloat(headingBar.style.getPropertyValue("width")) < 420,
    `heading shimmer bar must hug actual heading text width, got ${headingBar.style.getPropertyValue("width")}`,
  )
  const bodyBar = bars.find(b => b.getAttribute("data-gem-bar-kind") === "line")
  assert.equal(bodyBar.style.getPropertyValue("height"), "12px")
  assert.equal(bodyBar.style.getPropertyValue("border-radius"), "4px")

  // Bare 14px sparkle mounted directly on layer (never inside a pill).
  const sparkle = layer.querySelector(".one-gem-sparkle")
  const sparklePath = layer.querySelector(".one-gem-sparkle-path")
  assert.ok(sparkle && sparklePath)
  assert.equal(sparkle.getAttribute("width"), "14")
  assert.equal(sparkle.getAttribute("height"), "14")
  assert.equal(sparkle.parentNode, layer)

  // Phase 1 (~92ms = 10%): source glyphs stay stationary with 105deg cool glyph shimmer active.
  scheduler.advance(0)
  scheduler.advance(92)
  assertZeroContainerEffects(fixture.canvas, "Phase 1 (10%)")
  assert.equal(fixture.stage.getAttribute("data-gem-phase"), "prepare")
  const shimmeringGlyphs = layer.querySelectorAll(".one-gem-source-glyph.is-shimmer")
  assert.ok(shimmeringGlyphs.length > 0, "Phase 1 must apply glyph-clipped cool shimmer to source glyphs")
  assert.match(shimmeringGlyphs[0].style.getPropertyValue("background-position"), /% 0%$/)
  assert.equal(shimmeringGlyphs[0].style.getPropertyValue("transform"), "", "source glyphs stay completely still")

  // Phase 2 (~313ms = 34%): source faded out, content-fitted shimmer lines visibly shimmering, target still hidden.
  scheduler.advance(221)
  assertZeroContainerEffects(fixture.canvas, "Phase 2 (34%)")
  assert.equal(fixture.stage.getAttribute("data-gem-phase"), "active")
  assert.equal(parseFloat(sourceGroup.style.getPropertyValue("opacity")), 0)
  assert.ok(parseFloat(headingBar.style.getPropertyValue("opacity")) > 0.7)
  assert.equal(fixture.formatted.style.getPropertyValue("opacity"), "0")

  // Phase 3 (~534ms = 58%): feathered vertical alpha reveal active, blocks in Cobalt Blue (#2865B9),
  // calm vertical-only settle (0px X!), bare sparkle glinting & morphing concavity.
  scheduler.advance(221)
  assertZeroContainerEffects(fixture.canvas, "Phase 3 (58%)")
  assert.equal(fixture.stage.getAttribute("data-gem-phase"), "reveal")
  assert.equal(fixture.formatted.style.getPropertyValue("opacity"), "1")
  assert.match(fixture.formatted.style.getPropertyValue("mask-image"), /^linear-gradient\(to bottom,/)
  assert.match(fixture.formatted.style.getPropertyValue("-webkit-mask-image"), /^linear-gradient\(to bottom,/)
  assert.equal(fixture.blocks[0].el.style.getPropertyValue("color"), "rgb(40, 101, 185)")
  assert.equal(fixture.blocks[0].el.getAttribute("data-gem-block-tint"), "active")
  for (const block of fixture.blocks) {
    const tf = block.el.style.getPropertyValue("transform")
    if (tf) {
      const m = /^translate3d\(([^,]+),\s*([^,]+),\s*0\)$/.exec(tf)
      assert.ok(m, `block transform must be pure vertical translate3d, got ${tf}`)
      assert.equal(m[1], "0px", `zero horizontal block motion allowed, got ${tf}`)
      assert.ok(Math.abs(parseFloat(m[2])) <= 3.01, `vertical settle must stay <= 3px, got ${tf}`)
    }
  }
  assert.ok(parseFloat(sparkle.style.getPropertyValue("opacity")) > 0.5)
  assert.notEqual(sparklePath.getAttribute("d"), geminiSparklePath(0))

  // By 78% (~720ms): sparkle has faded cleanly to 0!
  scheduler.advance(186)
  assert.equal(parseFloat(sparkle.style.getPropertyValue("opacity")), 0, "sparkle must fade cleanly by 78%")

  // Phase 4 (~846ms = 92%): mask cleared cleanly, shimmer lines gone, Cobalt ink cooling smoothly to host ink.
  scheduler.advance(126)
  assertZeroContainerEffects(fixture.canvas, "Phase 4 (92%)")
  assert.equal(fixture.stage.getAttribute("data-gem-phase"), "settle")
  assert.equal(fixture.formatted.style.getPropertyValue("mask-image"), "")
  assert.equal(fixture.formatted.style.getPropertyValue("-webkit-mask-image"), "")
  assert.equal(parseFloat(headingBar.style.getPropertyValue("opacity")), 0)
  assert.equal(fixture.blocks[0].el.style.getPropertyValue("transform"), "")
  assert.notEqual(fixture.blocks[0].el.style.getPropertyValue("color"), "rgb(40, 101, 185)")

  // Completion past 920ms: zero residual DOM, zero listeners, verbatim host state (including pre-existing inline style!).
  scheduler.advance(90)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(phases, ["prepare", "active", "reveal", "settle", "done"])
  assert.equal(completedCount, 1)
  assert.equal(layerOf(fixture.stage), null)
  assert.equal(scheduler.pending, 0)
  assert.equal(fixture.win.listenerCount(), 0)
  assert.equal(fixture.stage.listenerCount(), 0)
  assert.deepEqual(snapshotHostState(fixture), before)
})

test("dark mode uses luminous Ice-Blue (#8AB4F8) arrival ink, cools to dark foreground, and leaves zero container effects", async () => {
  const fixture = createStage({ dark: true })
  const before = snapshotHostState(fixture)
  const scheduler = createScheduler()

  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    canvasEl: fixture.canvas,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
  })

  const layer = layerOf(fixture.stage)
  assert.equal(layer.getAttribute("data-gem-theme"), "dark")
  assertZeroContainerEffects(fixture.canvas, "dark start")

  // Phase 3 (~534ms = 58%): revealed block arrives in Ice-Blue rgb(138, 180, 248).
  scheduler.advance(0)
  scheduler.advance(534)
  assert.equal(fixture.blocks[0].el.style.getPropertyValue("color"), "rgb(138, 180, 248)")

  // Late Phase 4 (~905ms = ~98%): cooled cleanly to dark host foreground rgb(230, 230, 230).
  scheduler.advance(371)
  assert.equal(fixture.blocks[0].el.style.getPropertyValue("color"), "rgb(230, 230, 230)")

  scheduler.advance(40)
  assert.equal(await handle.finished, "completed")
  assert.equal(layerOf(fixture.stage), null)
  assert.deepEqual(snapshotHostState(fixture), before)
})

// ---------------------------------------------------------------------------------------------
// 4. Rich Content Elements (<img>/<figure> strictly element-fitted shimmer frame, zero bleed)
// ---------------------------------------------------------------------------------------------

test("rich content elements render an element-fitted rounded cool shimmer frame strictly matching media bounds & border-radius (zero bleed)", async () => {
  const fixture = createStage({ dark: true, withRich: true })
  // BlockNote-style wide <figure> with narrower <img> + caption below.
  const figures = fixture.formatted.querySelectorAll("figure")
  const fig = figures[figures.length - 1]
  const img = fig.querySelector("img")
  fig.rect = { ...img.rect, w: img.rect.w + 200, h: img.rect.h + 34 }
  img.computedStyle = { ...img.computedStyle, "border-radius": "14px" }

  const before = snapshotHostState(fixture)
  const scheduler = createScheduler()

  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    canvasEl: fixture.canvas,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
  })

  const layer = layerOf(fixture.stage)
  assertZeroContainerEffects(fixture.canvas, "rich start")

  const richFrame = layer.querySelector(".one-gem-content-rich")
  assert.ok(richFrame, "expected .one-gem-content-rich shimmer frame for <img>")
  assert.equal(richFrame.style.getPropertyValue("left"), `${img.rect.x}px`)
  assert.equal(richFrame.style.getPropertyValue("top"), `${img.rect.y}px`)
  assert.equal(richFrame.style.getPropertyValue("width"), `${img.rect.w}px`, "must match <img> width, never column whitespace")
  assert.equal(richFrame.style.getPropertyValue("height"), `${img.rect.h}px`, "must match <img> height, never caption")
  assert.equal(richFrame.style.getPropertyValue("border-radius"), "14px", "must match <img> border-radius")
  assert.equal(richFrame.style.getPropertyValue("overflow"), "hidden")

  // Phase 2 (~340ms = 37%): rich shimmer frame visible.
  scheduler.advance(0)
  scheduler.advance(340)
  assert.ok(parseFloat(richFrame.style.getPropertyValue("opacity")) > 0.6)

  // Phase 3 (~644ms = 70%): live figure materializes with calm vertical-only settle (0px X, zero scale distortion).
  scheduler.advance(304)
  const figTf = fig.style.getPropertyValue("transform")
  if (figTf) {
    assert.match(figTf, /^translate3d\(0px, -?\d+(?:\.\d+)?px, 0\)$/)
  }

  // Phase 4 (~840ms = 91%): rich shimmer frame faded cleanly to 0, figure settled cleanly.
  scheduler.advance(196)
  assert.equal(parseFloat(richFrame.style.getPropertyValue("opacity")), 0)
  assert.equal(fig.style.getPropertyValue("transform"), "")

  scheduler.advance(120)
  assert.equal(await handle.finished, "completed")
  assert.equal(layerOf(fixture.stage), null)
  assert.deepEqual(snapshotHostState(fixture), before)
})

// ---------------------------------------------------------------------------------------------
// 5. Hidden rawEl fallback, split-view preservation, and calm 640ms reverse direction
// ---------------------------------------------------------------------------------------------

test("hidden rawEl extracts Phase 1 source glyphs from rawTranscript fallback with zero container effects", async () => {
  const fixture = createStage({ rawHidden: true })
  const before = snapshotHostState(fixture)
  const scheduler = createScheduler()

  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    canvasEl: fixture.canvas,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
  })

  const layer = layerOf(fixture.stage)
  assertZeroContainerEffects(fixture.canvas, "hidden rawEl")
  assert.ok(layer.querySelectorAll(".one-gem-source-glyph").length >= 15)
  assert.ok(layer.querySelectorAll(".one-gem-content-bar").length >= 6)

  scheduler.run(GEMINI_DURATION_MS + 80)
  assert.equal(await handle.finished, "completed")
  assert.equal(layerOf(fixture.stage), null)
  assert.deepEqual(snapshotHostState(fixture), before)
})

test("split view preserves visible rawEl (gently dimmed, never hidden, no duplicate overlay) and restores verbatim", async () => {
  const fixture = createStage({ splitView: true })
  const before = snapshotHostState(fixture)
  const scheduler = createScheduler()

  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    canvasEl: fixture.canvas,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
  })

  const layer = layerOf(fixture.stage)
  assert.equal(layer.querySelector(".one-gem-source-group"), null, "split view must not duplicate source pane")

  scheduler.advance(0)
  scheduler.advance(460) // 50%
  const midOp = parseFloat(fixture.raw.style.getPropertyValue("opacity"))
  assert.ok(midOp >= 0.65 && midOp <= 0.85, `split-view rawEl should stay gently legible, got ${midOp}`)
  assertZeroContainerEffects(fixture.canvas, "split view")

  scheduler.run(GEMINI_DURATION_MS + 80)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(snapshotHostState(fixture), before)
})

test("reverse direction (formatted-to-raw, 640ms) runs bottom-to-top feathered reveal with zero container effects", async () => {
  const fixture = createStage()
  const before = snapshotHostState(fixture)
  const scheduler = createScheduler()
  const phases = []

  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    canvasEl: fixture.canvas,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    direction: "formatted-to-raw",
    scheduler,
    onPhaseChange: p => phases.push(p),
  })

  const layer = layerOf(fixture.stage)
  assert.equal(layer.getAttribute("data-gem-direction"), "formatted-to-raw")
  assertZeroContainerEffects(fixture.canvas, "reverse start")
  assert.ok(layer.querySelectorAll(".one-gem-content-bar").length >= 1)

  scheduler.advance(0)
  scheduler.advance(384) // 60% of 640ms (Phase 3 reverse reveal)
  assertZeroContainerEffects(fixture.canvas, "reverse mid")
  assert.match(fixture.raw.style.getPropertyValue("mask-image"), /^linear-gradient\(to top,/)
  assert.equal(fixture.raw.style.getPropertyValue("color"), "rgb(40, 101, 185)")

  scheduler.advance(280) // 664ms > 640ms completes
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(phases, ["prepare", "active", "reveal", "settle", "done"])
  assert.equal(layerOf(fixture.stage), null)
  assert.deepEqual(snapshotHostState(fixture), before)
})

// ---------------------------------------------------------------------------------------------
// 6. Reduced motion (160ms crossfade, 0 overlays, split-view safe, OS media query)
// ---------------------------------------------------------------------------------------------

test("reducedMotion performs a crisp 160ms opacity crossfade with zero overlays", async () => {
  const fixture = createStage()
  const before = snapshotHostState(fixture)
  const scheduler = createScheduler()
  const phases = []

  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    canvasEl: fixture.canvas,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    reducedMotion: true,
    scheduler,
    onPhaseChange: p => phases.push(p),
  })

  assert.equal(layerOf(fixture.stage), null, "zero .one-gem-layer in reduced motion")
  assert.equal(fixture.formatted.style.getPropertyValue("opacity"), "0")

  scheduler.advance(80) // halfway through 160ms crossfade
  const midTargetOp = parseFloat(fixture.formatted.style.getPropertyValue("opacity"))
  const midRawOp = parseFloat(fixture.raw.style.getPropertyValue("opacity"))
  assert.ok(midTargetOp > 0.2 && midTargetOp < 0.99)
  assert.ok(midRawOp > 0.01 && midRawOp < 0.8)

  scheduler.advance(85) // >= 160ms completes
  assert.equal(await handle.finished, "completed")
  assert.equal(phases[0], "reveal")
  assert.equal(phases[phases.length - 1], "done")
  assert.deepEqual(snapshotHostState(fixture), before)
})

test("OS prefers-reduced-motion media query triggers 160ms reduced mode and live toggle settles active runs", async () => {
  const reducedFixture = createStage({ reduce: true, splitView: true })
  const s1 = createScheduler()
  const r1 = runGeminiTransform({
    stageEl: reducedFixture.stage,
    rawEl: reducedFixture.raw,
    formattedEl: reducedFixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: reducedFixture.formattedBlocks,
    scheduler: s1,
  })
  assert.equal(layerOf(reducedFixture.stage), null)
  s1.advance(80)
  // Split-view rawEl stays untouched in reduced motion!
  assert.equal(reducedFixture.raw.style.getPropertyValue("opacity"), "")
  s1.advance(90)
  assert.equal(await r1.finished, "completed")

  // Live toggle mid-run settles synchronously.
  const liveFixture = createStage({ reduce: false })
  const before = snapshotHostState(liveFixture)
  const s2 = createScheduler()
  const r2 = runGeminiTransform({
    stageEl: liveFixture.stage,
    rawEl: liveFixture.raw,
    formattedEl: liveFixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: liveFixture.formattedBlocks,
    scheduler: s2,
  })
  assert.ok(layerOf(liveFixture.stage))
  liveFixture.reduceMedia.trigger(true)
  assert.equal(layerOf(liveFixture.stage), null)
  assert.equal(await r2.finished, "completed")
  assert.deepEqual(snapshotHostState(liveFixture), before)
})

// ---------------------------------------------------------------------------------------------
// 7. Synchronous idempotent cancel(), settle(), pointerdown, resize, re-entrancy, SSR, errors
// ---------------------------------------------------------------------------------------------

test("cancel() and settle() are synchronous, idempotent, and restore all styles/attributes verbatim", async () => {
  // cancel() mid-Phase-3 (while mask-image and Cobalt ink tint are active!)
  const f1 = createStage()
  const b1 = snapshotHostState(f1)
  const s1 = createScheduler()
  let completeCalls = 0
  const h1 = runGeminiTransform({
    stageEl: f1.stage,
    rawEl: f1.raw,
    formattedEl: f1.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: f1.formattedBlocks,
    scheduler: s1,
    onComplete: () => {
      completeCalls++
    },
  })
  s1.advance(0)
  s1.advance(550) // ~60% Phase 3
  assert.ok(layerOf(f1.stage))
  assert.ok(f1.formatted.style.getPropertyValue("mask-image"))
  h1.cancel()
  assert.equal(layerOf(f1.stage), null)
  assert.equal(s1.pending, 0)
  assert.deepEqual(snapshotHostState(f1), b1)
  h1.settle()
  h1.cancel()
  assert.equal(await h1.finished, "cancelled")
  assert.equal(completeCalls, 0)

  // settle() mid-Phase-3
  const f2 = createStage()
  const b2 = snapshotHostState(f2)
  const s2 = createScheduler()
  let doneCalls = 0
  const phases2 = []
  const h2 = runGeminiTransform({
    stageEl: f2.stage,
    rawEl: f2.raw,
    formattedEl: f2.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: f2.formattedBlocks,
    scheduler: s2,
    onPhaseChange: p => phases2.push(p),
    onComplete: () => {
      doneCalls++
    },
  })
  s2.advance(0)
  s2.advance(550)
  h2.settle()
  assert.equal(layerOf(f2.stage), null)
  assert.equal(s2.pending, 0)
  assert.deepEqual(snapshotHostState(f2), b2)
  h2.cancel()
  h2.settle()
  assert.equal(await h2.finished, "completed")
  assert.equal(doneCalls, 1)
  assert.equal(phases2[phases2.length - 1], "done")
})

test("pointerdown, resize, re-entrant runs, durationMs=0, SSR detached stage, and throwing callbacks stay safe", async () => {
  // pointerdown settles by default
  const fPtr = createStage()
  const bPtr = snapshotHostState(fPtr)
  const sPtr = createScheduler()
  const hPtr = runGeminiTransform({
    stageEl: fPtr.stage,
    rawEl: fPtr.raw,
    formattedEl: fPtr.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fPtr.formattedBlocks,
    scheduler: sPtr,
  })
  fPtr.stage.dispatch("pointerdown")
  assert.equal(layerOf(fPtr.stage), null)
  assert.equal(await hPtr.finished, "completed")
  assert.deepEqual(snapshotHostState(fPtr), bPtr)

  // settleOnPointerDown: false ignores pointerdown
  const fNoPtr = createStage()
  const sNoPtr = createScheduler()
  const hNoPtr = runGeminiTransform({
    stageEl: fNoPtr.stage,
    rawEl: fNoPtr.raw,
    formattedEl: fNoPtr.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fNoPtr.formattedBlocks,
    settleOnPointerDown: false,
    scheduler: sNoPtr,
  })
  fNoPtr.stage.dispatch("pointerdown")
  assert.ok(layerOf(fNoPtr.stage))
  hNoPtr.cancel()
  assert.equal(await hNoPtr.finished, "cancelled")

  // resize settles when width changes > 1px
  const fRes = createStage()
  const sRes = createScheduler()
  const hRes = runGeminiTransform({
    stageEl: fRes.stage,
    rawEl: fRes.raw,
    formattedEl: fRes.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fRes.formattedBlocks,
    scheduler: sRes,
  })
  fRes.stage.rect.w = 500
  fRes.win.dispatch("resize")
  assert.equal(layerOf(fRes.stage), null)
  assert.equal(await hRes.finished, "completed")

  // re-entrant run cancels previous run on same stage
  const fRe = createStage()
  const sRe = createScheduler()
  const first = runGeminiTransform({
    stageEl: fRe.stage,
    rawEl: fRe.raw,
    formattedEl: fRe.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fRe.formattedBlocks,
    scheduler: sRe,
  })
  const second = runGeminiTransform({
    stageEl: fRe.stage,
    rawEl: fRe.raw,
    formattedEl: fRe.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fRe.formattedBlocks,
    scheduler: sRe,
  })
  assert.equal(await first.finished, "cancelled")
  assert.equal(fRe.stage.querySelectorAll(".one-gem-layer").length, 1)
  sRe.run(GEMINI_DURATION_MS + 80)
  assert.equal(await second.finished, "completed")

  // durationMs: 0 fast path
  const fZero = createStage()
  const zeroPhases = []
  let zeroDone = 0
  const hZero = runGeminiTransform({
    stageEl: fZero.stage,
    rawEl: fZero.raw,
    formattedEl: fZero.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fZero.formattedBlocks,
    durationMs: 0,
    onPhaseChange: p => zeroPhases.push(p),
    onComplete: () => {
      zeroDone++
    },
  })
  assert.equal(layerOf(fZero.stage), null)
  assert.equal(await hZero.finished, "completed")
  assert.deepEqual(zeroPhases, ["done"])
  assert.equal(zeroDone, 1)

  // SSR / detached stage safety
  const detachedDom = createDom()
  const detachedStage = detachedDom.doc.createElement("div")
  const hDetached = runGeminiTransform({
    stageEl: detachedStage,
    rawEl: detachedDom.doc.createElement("div"),
    formattedEl: detachedDom.doc.createElement("div"),
    rawTranscript: "hello",
    formattedBlocks: [],
  })
  assert.equal(await hDetached.finished, "completed")

  // Throwing callbacks never strand the stage
  const fErr = createStage()
  const bErr = snapshotHostState(fErr)
  const sErr = createScheduler()
  const hErr = runGeminiTransform({
    stageEl: fErr.stage,
    rawEl: fErr.raw,
    formattedEl: fErr.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fErr.formattedBlocks,
    scheduler: sErr,
    onPhaseChange: () => {
      throw new Error("boom")
    },
    onComplete: () => {
      throw new Error("boom2")
    },
  })
  sErr.run(GEMINI_DURATION_MS + 80)
  assert.equal(await hErr.finished, "completed")
  assert.equal(layerOf(fErr.stage), null)
  assert.deepEqual(snapshotHostState(fErr), bErr)
})

// ---------------------------------------------------------------------------------------------
// 8. Pure engine imports, strictly COOL palette, zero banned CSS, PostCSS/Tailwind/esbuild
// ---------------------------------------------------------------------------------------------

test("src/gemini-transition.ts imports only ./content-transform (zero React, ODS, icon, or external deps)", async () => {
  const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map(m => m[1])
  assert.deepEqual(imports, ["./content-transform.ts"])
  assert.doesNotMatch(source, /\brequire\(/)

  const compiled = await readFile(compiledFilePath, "utf8")
  const compiledImports = [...compiled.matchAll(/from\s+["']([^"']+)["']/g)].map(m => m[1])
  assert.deepEqual(compiledImports, ["./content-transform.js"])
})

function rgbToHsl(r, g, b) {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min
  const l = (max + min) / 2
  if (d === 0) return { h: 0, s: 0, l }
  const s = d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (max === rn) h = ((gn - bn) / d) % 6
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  h *= 60
  if (h < 0) h += 360
  return { h, s, l }
}

test("strictly COOL luminous palette only in CSS & TS (zero warm coral/orange/red)", () => {
  const checkColors = (text, label) => {
    for (const match of text.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
      const hex = match[1]
      const r = hex.length === 3 ? parseInt(hex[0] + hex[0], 16) : parseInt(hex.slice(0, 2), 16)
      const g = hex.length === 3 ? parseInt(hex[1] + hex[1], 16) : parseInt(hex.slice(2, 4), 16)
      const b = hex.length === 3 ? parseInt(hex[2] + hex[2], 16) : parseInt(hex.slice(4, 6), 16)
      const { h, s } = rgbToHsl(r, g, b)
      if (s > 0.12) {
        assert.ok(h >= 185 && h <= 290, `${label} contains non-cool color #${hex} (hue=${h.toFixed(1)}deg)`)
      }
    }
    for (const match of text.matchAll(/rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?\s*\)/gi)) {
      const [, rs, gs, bs] = match
      const { h, s } = rgbToHsl(Number(rs), Number(gs), Number(bs))
      if (s > 0.12) {
        assert.ok(h >= 185 && h <= 290, `${label} contains non-cool rgb(${rs} ${gs} ${bs}) (hue=${h.toFixed(1)}deg)`)
      }
    }
  }
  checkColors(css, "gemini-transition.css")
  checkColors(source, "gemini-transition.ts")

  for (const hex of [
    "#147aff", "#4d9bff", "#4285f4", "#8ab4f8", "#7fcfff",
    "#6b8afd", "#8ea4ff", "#9b72cb", "#b689ff", "#2865b9",
    "#8291a7", "#6c7e98", "#d8e1fa", "#c6e1fb", "#f2f6fe",
  ]) {
    assert.ok(css.toLowerCase().includes(hex), `missing required cool token ${hex}`)
  }
})

test("stylesheet defines content-only .one-gem-* classes, omits all banned container selectors, and honors reduced-motion/forced-colors", () => {
  for (const required of [
    ".one-gem-layer",
    ".one-gem-source-group",
    ".one-gem-source-glyph",
    ".one-gem-source-glyph.is-shimmer",
    "background-clip: text",
    "-webkit-text-fill-color: transparent",
    ".one-gem-content-lines",
    ".one-gem-content-bar",
    ".one-gem-content-bar.is-heading",
    ".one-gem-content-bar.is-bullet",
    ".one-gem-content-bar.is-checkbox",
    ".one-gem-content-bar.is-quote-rail",
    ".one-gem-content-rich",
    ".one-gem-sparkle",
    "1400ms",
    "160ms",
    "@media (prefers-reduced-motion: reduce)",
    "@media (forced-colors: active)",
  ]) {
    assert.ok(css.includes(required), `missing stylesheet entry: ${required}`)
  }
  for (const banned of BANNED_CONTAINER_SELECTORS) {
    assert.equal(css.includes(banned), false, `banned container selector must be removed from CSS: ${banned}`)
  }
  assert.match(css, /\.one-gem-layer \*\s*\{[^}]*pointer-events: none !important/)
})

test("src/gemini-transition.css survives PostCSS + Tailwind + esbuild bundling via editor.css", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "open-note-gemini-css-"))
  try {
    const editor = await readFile(resolve(root, "src/editor.css"), "utf8")
    const lines = editor.split("\n")
    const withImport = editor.includes('@import url("./gemini-transition.css");')
      ? editor
      : [lines[0], '@import url("./gemini-transition.css");', ...lines.slice(1)].join("\n")
    const editorPath = join(temporary, "editor.css")
    await writeFile(editorPath, withImport)
    for (const match of withImport.matchAll(/@import url\("\.\/([^"]+)"\);/g)) {
      await copyFile(resolve(root, "src", match[1]), join(temporary, match[1]))
    }

    const processed = (await postcss([tailwind({ base: root, optimize: false })]).process(withImport, { from: editorPath })).css
    const compiled = (await build({
      stdin: { contents: processed, loader: "css", resolveDir: dirname(editorPath) },
      nodePaths: [join(root, "node_modules")],
      conditions: ["style"],
      bundle: true,
      write: false,
      logLevel: "silent",
    })).outputFiles[0].text

    assert.doesNotMatch(compiled, /@import\s/)
    for (const selector of [
      ".one-editor",
      ".one-gem-layer",
      ".one-gem-source-glyph",
      ".one-gem-content-lines",
      ".one-gem-content-bar",
      ".one-gem-content-rich",
      ".one-gem-sparkle",
    ]) {
      assert.ok(compiled.includes(selector), `compiled CSS missing ${selector}`)
    }
    for (const banned of BANNED_CONTAINER_SELECTORS) {
      assert.equal(compiled.includes(banned), false, `compiled CSS leaked banned selector ${banned}`)
    }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// 9. Zero mask-image aliasing corruption + StyleLedger exact restoration
// ---------------------------------------------------------------------------------------------

test("StyleLedger clears both mask-image and -webkit-mask-image cleanly with zero aliasing corruption", async () => {
  const fixture = createStage({ dark: false })
  const aliasStyle = fixture.formatted.style
  const origSet = aliasStyle.setProperty.bind(aliasStyle)
  const origGet = aliasStyle.getPropertyValue.bind(aliasStyle)
  const origRemove = aliasStyle.removeProperty.bind(aliasStyle)
  const canonicalMask = prop => (prop === "-webkit-mask-image" ? "mask-image" : prop)
  aliasStyle.setProperty = (name, value, priority = "") => origSet(canonicalMask(name), value, priority)
  aliasStyle.getPropertyValue = name => origGet(canonicalMask(name))
  aliasStyle.removeProperty = name => origRemove(canonicalMask(name))

  const before = snapshotHostState(fixture)
  const scheduler = createScheduler()

  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
  })

  // Phase 3 (~552ms = 60%): feathered vertical mask IS active.
  scheduler.advance(0)
  scheduler.advance(552)
  assert.match(fixture.formatted.style.getPropertyValue("mask-image"), /^linear-gradient\(to bottom,/)

  // Phase 4 (~773ms = 84%): mask cleared cleanly even under Chromium/WebKit alias semantics.
  scheduler.advance(221)
  assert.equal(fixture.formatted.style.getPropertyValue("mask-image"), "")
  assert.equal(fixture.formatted.style.getPropertyValue("-webkit-mask-image"), "")

  // Completion past 920ms: verbatim host state restored with zero mask resurrection.
  scheduler.advance(180)
  assert.equal(await handle.finished, "completed")
  assert.equal(fixture.formatted.style.getPropertyValue("mask-image"), "")
  assert.equal(fixture.formatted.style.getPropertyValue("-webkit-mask-image"), "")
  assert.deepEqual(snapshotHostState(fixture), before)

  // Also verify mid-Phase-3 cancel() under aliased CSSOM leaves zero residual mask.
  const scheduler2 = createScheduler()
  const h2 = runGeminiTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler: scheduler2,
  })
  scheduler2.advance(0)
  scheduler2.advance(552)
  assert.match(fixture.formatted.style.getPropertyValue("mask-image"), /^linear-gradient\(/)
  h2.cancel()
  assert.equal(await h2.finished, "cancelled")
  assert.equal(fixture.formatted.style.getPropertyValue("mask-image"), "")
  assert.equal(fixture.formatted.style.getPropertyValue("-webkit-mask-image"), "")
  assert.deepEqual(snapshotHostState(fixture), before)
})

test("first-jitter regression: Gemini source glyphs match Range rect height and preserve fast-justify word-spacing/ligatures", async () => {
  const fixture = createStage({ dark: false })
  // Simulate real browser metrics: block line-height is 24px while inline Range rect height is 18px.
  fixture.raw.computedStyle["line-height"] = "24px"
  fixture.raw.computedStyle["word-spacing"] = "1.783px"
  fixture.raw.computedStyle["font-variant-ligatures"] = "none"
  fixture.doc.createRange = () => {
    let startOffset = 0
    let endOffset = 0
    return {
      setStart(_n, o) { startOffset = o },
      setEnd(_n, o) { endOffset = o },
      getClientRects() {
        const w = Math.max(8, (endOffset - startOffset) * 7)
        return [{ left: 10 + startOffset * 7, top: 26, width: w, height: 18, right: 10 + startOffset * 7 + w, bottom: 44 }]
      },
      getBoundingClientRect() {
        return this.getClientRects()[0]
      },
    }
  }

  const scheduler = createScheduler()
  const handle = runGeminiTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
  })
  const glyph = layerOf(fixture.stage)?.querySelector(".one-gem-source-glyph")
  assert.ok(glyph)
  assert.equal(glyph.style.getPropertyValue("line-height"), "18px", "uses inline Range rect height, not outer 24px line-height")
  assert.equal(glyph.style.getPropertyValue("word-spacing"), "1.783px")
  assert.equal(glyph.style.getPropertyValue("font-variant-ligatures"), "none")

  const css = await readFile(resolve(root, "src/gemini-transition.css"), "utf8")
  assert.match(css, /\.one-gem-layer\s*\{[^}]*overflow:\s*visible/, "keeps hanging opening quotes unclipped")

  handle.cancel()
  assert.equal(await handle.finished, "cancelled")
})

test("Gemini overlaps readable glyphs and bars and restores native ink by 75%", async t => {
  for (const splitView of [false, true]) {
    const f = createStage({ dark: true, splitView })
    f.blocks[0].el.computedStyle.color = "oklch(98% 0 0)"
    f.blocks[5].el.computedStyle.color = "rgba(220, 220, 220, 0.7)"
    const before = snapshotHostState(f)
    const scheduler = createScheduler()
    const handle = runGeminiTransform({
      stageEl: f.stage, rawEl: f.raw, formattedEl: f.formatted, rawTranscript: BILINGUAL_TRANSCRIPT,
      formattedBlocks: f.formattedBlocks, scheduler,
    })
    const layer = layerOf(f.stage)
    const source = splitView ? f.raw : layer.querySelector(".one-gem-source-group")
    const style = key => f.formatted.style.getPropertyValue(key)
    let gap = 0
    scheduler.advance(0)
    for (let ms = 5; ms <= 690; ms += 5) {
      scheduler.advance(5)
      const height = Number.parseFloat(style("mask-size").split(" ")[1])
      const offset = Number.parseFloat(style("mask-position").split(" ")[1])
      const feather = Math.round(280 * 0.22)
      const coverage = style("mask-image") ? (offset + height - 280) / feather : 1
      if (!splitView && Number(source.style.getPropertyValue("opacity")) > 0) {
        for (const bar of layer.querySelectorAll(".one-gem-content-bar")) assert.equal(Number(bar.style.getPropertyValue("opacity")), 0)
      }
      if (Number(source.style.getPropertyValue("opacity")) < 0.5 && Number(style("opacity")) * Math.min(1, coverage) < 0.5) gap += 5
    }
    t.diagnostic(`last quote, split=${splitView}: ${gap} ms below 50%`)
    assert.ok(gap <= 250, `unreadable for ${gap} ms`)
    assert.equal(style("mask-image"), "")
    assert.equal(style("-webkit-mask-image"), "")
    assert.equal(style("opacity"), "1")
    if (splitView) assert.equal(Number(source.style.getPropertyValue("opacity")), 1)
    for (const { el } of f.blocks) {
      assert.equal(el.style.getPropertyValue("transform"), "")
      assert.equal(el.getAttribute("data-gem-block-tint"), null)
    }
    assert.equal(f.blocks[0].el.style.getPropertyValue("color"), "")
    assert.equal(f.blocks[1].el.style.getPropertyValue("color"), "rgb(18, 52, 86)")
    assert.equal(f.blocks[5].el.style.getPropertyValue("color"), "")
    scheduler.run(250)
    assert.equal(await handle.finished, "completed")
    assert.deepEqual(snapshotHostState(f), before)
  }
  assert.doesNotMatch(css, /data-gem-block-tint[^{}]*\{[^}]*!important/)
})

test("Gemini skips a delayed first frame without starting a second timeline", async () => {
  const f = createStage()
  const before = snapshotHostState(f)
  const scheduler = createScheduler()
  const handle = runGeminiTransform({ stageEl: f.stage, rawEl: f.raw, formattedEl: f.formatted, formattedBlocks: f.formattedBlocks, scheduler })
  assert.ok(layerOf(f.stage))
  scheduler.advance(251)
  assert.equal(scheduler.pending, 0)
  assert.equal(layerOf(f.stage), null)
  assert.deepEqual(snapshotHostState(f), before)
  assert.equal(await handle.finished, "completed")
})
