import assert from "node:assert/strict"
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"
import {
  BLUEPRINT_DURATION_MS,
  BLUEPRINT_PHASE_WINDOWS,
  BLUEPRINT_REDUCED_MOTION_MS,
  BLUEPRINT_REVERSE_DURATION_MS,
  blueprintCalloutForBlock,
  blueprintLanguageLabel,
  blueprintRawTag,
  blueprintTagForBlock,
  blueprintTelemetry,
  computePhaseProgress,
  cubicBezierEasing,
  interpolateRect,
  matchBlueprintRects,
  matchLineToBlocks,
  runBlueprintTransform,
} from "../dist/blueprint-transition.js"

const root = fileURLToPath(new URL("../", import.meta.url))
const css = await readFile(resolve(root, "src/blueprint-transition.css"), "utf8")
const source = await readFile(resolve(root, "src/blueprint-transition.ts"), "utf8")

// Strictly banned container effects, reticles, callouts, Canvas2D traces, and chaotic horizontal word-fly sprites.
const BANNED_CLASSES = [
  "one-bp-ground",
  "one-bp-grid",
  "one-bp-field",
  "one-bp-field-band",
  "one-bp-field-lit",
  "one-bp-reg-marks",
  "one-bp-reg",
  "one-bp-status-bar",
  "one-bp-beam",
  "one-bp-beam-glow",
  "one-bp-backdrop",
  "one-bp-reticle",
  "one-bp-handle",
  "one-bp-callout",
  "one-bp-trace",
  "one-bp-words",
  "one-bp-word",
]

// ---------------------------------------------------------------------------------------------
// Minimal deterministic DOM double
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
  get nextSibling() {
    const kids = this.parentNode?.childNodes
    return kids ? kids[kids.indexOf(this) + 1] ?? null : null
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
    return [...this.props].map(([key, { value, priority }]) => `${key}: ${value}${priority ? " !important" : ""};`).join(" ")
  }
  set cssText(text) {
    this.props.clear()
    for (const part of String(text).split(";")) {
      const at = part.indexOf(":")
      if (at > 0) this.setProperty(part.slice(0, at).trim(), part.slice(at + 1).trim())
    }
  }
}

const rectOf = r => ({ left: r.x, top: r.y, width: r.w, height: r.h, right: r.x + r.w, bottom: r.y + r.h, x: r.x, y: r.y })

function matchesSelector(el, selector) {
  return selector.split(",").some(part => {
    const match = /^([a-z0-9]*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i.exec(part.trim())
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
    this.lines = null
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
  get attributes() {
    return [...this.attrs.entries()].map(([name, value]) => ({ name, value }))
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
  insertBefore(child, reference) {
    if (!reference) return this.appendChild(child)
    child.remove()
    child.parentNode = this
    this.childNodes.splice(this.childNodes.indexOf(reference), 0, child)
    return child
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
    if (deep) for (const child of this.childNodes) copy.appendChild(child.cloneNode(true))
    return copy
  }
}

class MockRange {
  setStart(node, offset) {
    this.node = node
    this.start = offset
  }
  setEnd(node, offset) {
    this.end = offset
  }
  getClientRects() {
    const host = this.node?.parentNode
    if (host?.lines) return host.lines.filter(line => line.start < this.end && line.end > this.start).map(rectOf)
    return host?.rect && host.rect.w * host.rect.h > 0 ? [rectOf(host.rect)] : []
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
  "font-family": "Test Sans",
  "font-weight": "400",
  "font-style": "normal",
  color: "rgb(0, 0, 0)",
}

function createDom({ reduce = false } = {}) {
  const windowListeners = new Map()
  const media = {
    matches: reduce,
    listeners: new Set(),
    addEventListener(_type, listener) {
      this.listeners.add(listener)
    },
    removeEventListener(_type, listener) {
      this.listeners.delete(listener)
    },
  }
  const win = {
    getComputedStyle(el) {
      const values = { ...COMPUTED_DEFAULTS, ...el.computedStyle }
      if (el.hasAttribute?.("hidden")) values.display = "none"
      return { getPropertyValue: prop => values[prop] ?? "" }
    },
    matchMedia: () => media,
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
    createRange: () => new MockRange(),
  }
  doc.documentElement = new MockElement(doc, "html")
  doc.body = new MockElement(doc, "body")
  doc.documentElement.appendChild(doc.body)
  return { doc, win, media }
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

const TRANSCRIPT = "Sync overview. The sync went well. 架构步骤 Next steps. Ship the voice mode. First verify tests. Second review layout."

/** A stage holding raw and formatted views (stacked, split-view, or with rich media). */
function createStage({ reduce = false, rawHidden = false, rawTall = false, splitView = false, includeRich = false } = {}) {
  const dom = createDom({ reduce })
  const { doc } = dom
  const make = (tag, attrs = {}, rect = null, text = "") => {
    const el = doc.createElement(tag)
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
    el.rect = rect
    if (text) el.textContent = text
    return el
  }
  const stageW = splitView ? 1280 : 640
  const stage = make("div", { class: "one-voice-stage" }, { x: 0, y: 0, w: stageW, h: 280 })
  const rawRect = rawHidden
    ? null
    : splitView
      ? { x: 0, y: 0, w: 600, h: 120 }
      : { x: 0, y: 0, w: 640, h: rawTall ? 340 : 60 }
  const raw = make("div", rawHidden ? { hidden: "" } : {}, rawRect, TRANSCRIPT)
  if (!rawHidden) {
    raw.lines = rawTall
      ? [
        { x: 0, y: 0, w: 540, h: 26, start: 0, end: 36 },
        { x: 0, y: 150, w: 480, h: 26, start: 36, end: 76 },
        { x: 0, y: 310, w: 300, h: 26, start: 76, end: TRANSCRIPT.length },
      ]
      : [
        { x: 0, y: 0, w: 520, h: 26, start: 0, end: 56 },
        { x: 0, y: 28, w: 400, h: 26, start: 56, end: TRANSCRIPT.length },
      ]
    if (includeRich) {
      const srcFig = make("figure", { "data-voice-block-id": "img-1" }, { x: 0, y: 64, w: 320, h: 140 })
      srcFig.computedStyle = { "border-radius": "8px" }
      const srcImg = make("img", { src: "data:image/svg+xml,diagram", alt: "Diagram" }, { x: 0, y: 64, w: 320, h: 140 })
      srcFig.appendChild(srcImg)
      raw.appendChild(srcFig)
    }
  }
  const fmtX = splitView ? 660 : 0
  const formatted = make("div", { class: "one-voice-formatted" }, { x: fmtX, y: 0, w: 640, h: 280 })
  const blocks = [
    { id: "b1", type: "heading", level: 2, text: "Sync overview", rect: { x: fmtX, y: 0, w: 640, h: 36 }, lines: [{ x: fmtX, y: 4, w: 150, h: 28 }] },
    { id: "b2", type: "paragraph", text: "The sync went well.", rect: { x: fmtX, y: 44, w: 640, h: 26 }, lines: [{ x: fmtX, y: 44, w: 190, h: 26 }] },
    { id: "b3", type: "heading", level: 3, text: "架构步骤 Next steps", rect: { x: fmtX, y: 80, w: 640, h: 30 }, lines: [{ x: fmtX, y: 82, w: 180, h: 24 }] },
    { id: "b4", type: "bulletListItem", text: "Ship the voice mode", rect: { x: fmtX, y: 118, w: 640, h: 26 }, lines: [{ x: fmtX + 24, y: 118, w: 200, h: 26 }] },
    { id: "b5", type: "numberedListItem", text: "First verify tests", rect: { x: fmtX, y: 152, w: 640, h: 26 }, lines: [{ x: fmtX + 24, y: 152, w: 180, h: 26 }] },
    { id: "b6", type: "numberedListItem", text: "Second review layout", rect: { x: fmtX, y: 184, w: 640, h: 26 }, lines: [{ x: fmtX + 24, y: 184, w: 210, h: 26 }] },
  ]
  for (const block of blocks) {
    const attrs = { "data-voice-block-id": block.id, "data-voice-block-type": block.type }
    if (block.level) attrs["data-level"] = String(block.level)
    const el = make("div", attrs, block.rect, block.text)
    if (block.type === "heading") {
      el.computedStyle = { "font-size": block.level === 3 ? "20px" : "24px", "font-weight": "600" }
    }
    el.lines = block.lines.map(line => ({ ...line, start: 0, end: block.text.length }))
    formatted.appendChild(el)
    block.el = el
  }
  if (includeRich) {
    const dstFig = make("figure", { "data-voice-block-id": "img-1" }, { x: fmtX, y: 218, w: 360, h: 150 })
    dstFig.computedStyle = { "border-radius": "10px" }
    const dstImg = make("img", { src: "data:image/svg+xml,diagram", alt: "Diagram" }, { x: fmtX, y: 218, w: 360, h: 150 })
    dstFig.appendChild(dstImg)
    formatted.appendChild(dstFig)
  }
  blocks[1].el.setAttribute("style", "color: red")
  stage.append(raw, formatted)
  doc.body.appendChild(stage)
  return {
    ...dom,
    stage,
    raw,
    formatted,
    blocks,
    formattedBlocks: blocks.map(({ id, type, level, checked, text }) => ({ id, type, level, checked, text })),
  }
}

function snapshotStyles(fixture) {
  const nodes = [fixture.stage, fixture.raw, fixture.formatted, ...fixture.blocks.map(b => b.el)]
  return nodes.map(node => ({ style: node.getAttribute("style"), attrs: [...node.attrs.entries()].sort() }))
}

function findByClass(node, className) {
  return node.descendants().filter(el => el.className.split(/\s+/).includes(className))
}

function layerOf(stage) {
  return stage.children.find(child => child.className.split(/\s+/).includes("one-bp-layer")) ?? null
}

function recorder() {
  const phases = []
  const changes = []
  let completed = 0
  return {
    phases,
    changes,
    get completed() {
      return completed
    },
    onPhase: phase => phases.push(phase),
    onPhaseChange: phase => changes.push(phase),
    onComplete: () => {
      completed += 1
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Preserved backwards-compatible labels & geometry helpers
// ---------------------------------------------------------------------------------------------

test("block tags follow the contract for every block type", () => {
  assert.equal(blueprintTagForBlock({ type: "heading", level: 2 }), "H2")
  assert.equal(blueprintTagForBlock({ type: "heading" }), "H2")
  assert.equal(blueprintTagForBlock({ type: "heading", level: 3 }), "H3")
  assert.equal(blueprintTagForBlock({ type: "bulletListItem" }), "LIST")
  assert.equal(blueprintTagForBlock({ type: "numberedListItem" }), "1. LIST")
  assert.equal(blueprintTagForBlock({ type: "checkListItem" }), "CHECKLIST")
  assert.equal(blueprintTagForBlock({ type: "quote" }), "QUOTE")
  assert.equal(blueprintTagForBlock({ type: "paragraph" }), "TEXT")
})

test("the raw tag names the detected languages in a fixed order", () => {
  assert.equal(blueprintRawTag(["en", "zh"]), "RAW · EN+ZH")
  assert.equal(blueprintRawTag(["zh", "en"]), "RAW · EN+ZH")
  assert.equal(blueprintRawTag(["zh"]), "RAW · ZH")
  assert.equal(blueprintRawTag(["en"]), "RAW · EN")
  assert.equal(blueprintRawTag([]), "RAW")
  assert.equal(blueprintRawTag(), "RAW")
  assert.equal(blueprintRawTag(["zh-CN", "en-US"]), "RAW · EN+ZH")
})

test("callouts and telemetry remain backwards-compatible", () => {
  assert.equal(blueprintCalloutForBlock({ type: "heading", level: 2 }), "H2 · HEADING")
  assert.equal(blueprintCalloutForBlock({ type: "heading", level: 3 }), "H3 · HEADING")
  assert.equal(blueprintCalloutForBlock({ type: "bulletListItem" }), "UL · BULLET")
  assert.equal(blueprintCalloutForBlock({ type: "numberedListItem" }), "OL · STEP")
  assert.equal(blueprintCalloutForBlock({ type: "checkListItem" }), "CHECK · ACTION")
  assert.equal(blueprintCalloutForBlock({ type: "checkListItem", checked: true }), "CHECK · DONE")
  assert.equal(blueprintCalloutForBlock({ type: "quote" }), "QUOTE")
  assert.equal(blueprintCalloutForBlock({ type: "paragraph" }), "P · PROSE")
  assert.equal(blueprintLanguageLabel(["zh", "en", "zh"]), "ZH + EN")
  assert.equal(blueprintTelemetry(["zh", "en"], "morph"), "ZH + EN · STRUCTURING")
  assert.equal(blueprintTelemetry(["en"], "morph", "formatted-to-raw"), "EN · RESTORING RAW")
})

test("calm pacing timings (900/640/160ms) and 3-phase windows match the refined contract", () => {
  assert.equal(BLUEPRINT_DURATION_MS, 900)
  assert.equal(BLUEPRINT_REVERSE_DURATION_MS, 640)
  assert.equal(BLUEPRINT_REDUCED_MOTION_MS, 160)
  assert.deepEqual(BLUEPRINT_PHASE_WINDOWS, { scan: [0, 0.28], morph: [0.22, 0.68], resolve: [0.60, 1] })

  assert.deepEqual(computePhaseProgress(0, 900), { t: 0, phase: "scan", scan: 0, morph: 0, resolve: 0 })
  assert.equal(computePhaseProgress(120, 900).phase, "scan")
  assert.equal(computePhaseProgress(360, 900).phase, "morph")
  assert.equal(computePhaseProgress(680, 900).phase, "resolve")
  assert.deepEqual(computePhaseProgress(950, 900), { t: 1, phase: "done", scan: 1, morph: 1, resolve: 1 })
  assert.equal(computePhaseProgress(10, 0).phase, "done")
})

test("rects interpolate linearly and cubicBezierEasing stays monotonic", () => {
  const a = { x: 0, y: 10, w: 100, h: 20 }
  const b = { x: 24, y: 50, w: 300, h: 40 }
  assert.deepEqual(interpolateRect(a, b, 0.5), { x: 12, y: 30, w: 200, h: 30 })
  assert.deepEqual(interpolateRect(a, b, 1.4), b)
  assert.deepEqual(interpolateRect(a, b, -1), a)

  const ease = cubicBezierEasing(0.16, 1, 0.3, 1)
  assert.equal(ease(0), 0)
  assert.equal(ease(1), 1)
  let previous = 0
  for (let i = 1; i <= 50; i++) {
    const value = ease(i / 50)
    assert.ok(value >= previous - 1e-9)
    assert.ok(value <= 1 + 1e-9)
    previous = value
  }
  assert.ok(ease(0.3) > 0.8)
})

test("matchBlueprintRects and matchLineToBlocks preserve public behavior", () => {
  const raw = [
    { x: 0, y: 0, w: 600, h: 26, start: 0, end: 40 },
    { x: 0, y: 26, w: 500, h: 26, start: 40, end: 80 },
  ]
  const blocks = [
    { id: "h", type: "heading", level: 2, tag: "H2", x: 0, y: 0, w: 640, h: 36, sourceSpan: { start: 0, end: 12, rawText: "" } },
    { id: "p", type: "paragraph", tag: "TEXT", x: 0, y: 44, w: 640, h: 52, sourceSpan: { start: 12, end: 70, rawText: "" } },
  ]
  const pairs = matchBlueprintRects(raw, blocks)
  assert.equal(pairs.length, 3)
  assert.equal(pairs[0].kind, "matched")

  const loose = matchLineToBlocks([{ x: 0, y: 0, w: 200, h: 26, start: 0, end: 10 }], [
    { x: 0, y: 0, w: 640, h: 36, type: "h2", sourceSpan: { start: 0, end: 4, rawText: "" } },
  ])
  assert.equal(loose[0].to.tag, "H2")
  assert.equal(loose[0].to.id, "block-0")
})

// ---------------------------------------------------------------------------------------------
// Calm, simplified, strictly content-only 3-phase Blueprint run
// ---------------------------------------------------------------------------------------------

test("server rendering settles synchronously and touches nothing", async () => {
  assert.equal(typeof globalThis.window, "undefined")
  const calls = recorder()
  const handle = runBlueprintTransform({ stageEl: {}, rawEl: {}, formattedEl: {}, rawTranscript: "x", formattedBlocks: [], ...calls })
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(calls.phases, ["done"])
  assert.equal(calls.completed, 1)
  handle.cancel()
  handle.settle()
  assert.deepEqual(calls.phases, ["done"])
})

test("ZERO container effects & ZERO horizontal word-flying; clean 3-phase dotted wireframes, stroked heading outlines (Latin & CJK), list guides, stamps, rich ticks+outline, and feathered top-to-bottom resolve", async () => {
  const fixture = createStage({ rawTall: true, includeRich: true })
  const before = snapshotStyles(fixture)
  const scheduler = createScheduler()
  const calls = recorder()

  const handle = runBlueprintTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    detectedLanguages: ["en", "zh"],
    scheduler,
    ...calls,
  })

  const layer = layerOf(fixture.stage)
  assert.ok(layer, "one .one-bp-layer mounted")
  assert.equal(layer.getAttribute("aria-hidden"), "true")
  assert.equal(layer.style.getPropertyValue("pointer-events"), "none")
  assert.equal(fixture.stage.style.getPropertyValue("position"), "relative")
  assert.ok(fixture.stage.hasAttribute("data-bp-active"))

  // Verify ZERO banned container effects and ZERO horizontal word-fly sprites at frame 0.
  for (const banned of BANNED_CLASSES) {
    assert.equal(findByClass(layer, banned).length, 0, `banned element .${banned} must NOT exist`)
  }

  // ---- Phase 1 (0-28%, Scan): Raw text crossfades into dotted line wireframes strictly over text width ----
  const wires = findByClass(layer, "one-bp-wire")
  assert.ok(wires.length >= 6, `dotted line wireframes created (${wires.length})`)
  for (const wire of wires) {
    const w = Number(wire.getAttribute("x2")) - Number(wire.getAttribute("x1"))
    assert.ok(w > 0 && w < 600, `wireframe width (${w}) hugs measured text line width, never full 640px container`)
  }

  scheduler.advance(0)
  // Advance to ~14% (~128ms): raw text crossfading out, wireframes fading in with gentle dot flow.
  for (let i = 0; i < 8; i++) scheduler.advance(16)
  const rawMidScanOp = Number(fixture.raw.style.getPropertyValue("opacity"))
  assert.ok(rawMidScanOp > 0 && rawMidScanOp < 1, `raw text calmly crossfades out during Scan (${rawMidScanOp})`)
  assert.ok(wires.some(w => Number(w.getAttribute("opacity")) > 0.3), "dotted wireframes fade in during Scan")
  assert.ok(wires.some(w => Number(w.getAttribute("stroke-dashoffset")) < 0), "wireframes have gentle continuous dot flow")
  assert.equal(fixture.formatted.style.getPropertyValue("opacity"), "0", "formatted target stays hidden during Scan")

  // Capture wireframe x1/y1 at end of Scan (~24%, 216ms) before mid-Draft.
  for (let i = 0; i < 6; i++) scheduler.advance(16)
  const scanWireXs = wires.map(w => Number(w.getAttribute("x1")))
  const scanWireYs = wires.map(w => Number(w.getAttribute("y1")))

  // ---- Phase 2 (22-68%, Draft): Calm vertical+width glide, stroked heading outlines, list guides, stamps, rich ticks+outline ----
  // Advance to ~46% (~416ms)
  for (let i = 0; i < 12; i++) scheduler.advance(16)
  for (const banned of BANNED_CLASSES) {
    assert.equal(findByClass(layer, banned).length, 0, `mid-Draft .${banned} must NOT exist`)
  }

  const draftWireXs = wires.map(w => Number(w.getAttribute("x1")))
  const draftWireYs = wires.map(w => Number(w.getAttribute("y1")))
  assert.ok(
    draftWireYs.some((y, i) => Math.abs(y - scanWireYs[i]) > 1),
    "dotted wireframes glide smoothly vertically into formatted line slots",
  )
  // Same-margin paragraph wireframes keep x1 pinned (strictly Y-position and width, zero sideways scramble).
  assert.ok(
    draftWireXs.every((x, i) => Math.abs(x - scanWireXs[i]) <= 24.5),
    "no wireframe ever flies sideways across the column (only calm list indent <= 24px)",
  )

  // Stroked SVG <text> heading glyph outlines (Latin & CJK without Canvas2D marching squares).
  const glyphHeadings = findByClass(layer, "one-bp-glyph-text")
  assert.equal(glyphHeadings.length, 2, "H2 and H3 newly promoted headings render as dotted-stroke SVG <text> outlines")
  assert.equal(glyphHeadings[0].tagName, "TEXT")
  assert.ok(glyphHeadings.some(g => g.textContent.includes("Sync overview")), "Latin H2 outline rendered")
  assert.ok(glyphHeadings.some(g => g.textContent.includes("架构步骤")), "CJK + Latin H3 outline rendered cleanly")
  assert.ok(glyphHeadings.every(g => Number(g.getAttribute("opacity")) > 0.5), "heading glyph outlines visible in Draft")

  // Heading baseline rules: strictly under heading text width (NOT full 640px container width).
  const headingRules = findByClass(layer, "one-bp-heading-rule")
  assert.ok(headingRules.length >= 2, `H2 and H3 newly promoted headings get baseline rules (${headingRules.length})`)
  for (const rule of headingRules) {
    const x1 = Number(rule.getAttribute("x1"))
    const x2 = Number(rule.getAttribute("x2"))
    assert.ok(x2 > x1, "heading rule sketches left-to-right")
    assert.ok(x2 - x1 < 300, `heading rule width (${x2 - x1}) must hug heading text width, not container width 640`)
  }

  // List indent guides: crisp 1px vertical dotted guides hugging newly formed list runs.
  const indentGuides = findByClass(layer, "one-bp-indent-guide")
  assert.ok(indentGuides.length >= 2, `bullet and numbered list runs get indent guides (${indentGuides.length})`)
  for (const guide of indentGuides) {
    const y1 = Number(guide.getAttribute("y1"))
    const y2 = Number(guide.getAttribute("y2"))
    assert.ok(y2 > y1, "list indent guide sketches vertically down the list run")
  }

  // Quiet, minimal borderless inline stamps (`H2`, `H3`). Both list runs draw their own `•` / `1.`
  // markers, so no list stamp repeats them in the gutter (round-1 F2a: `11.` and a double dot).
  const stamps = findByClass(layer, "one-bp-stamp")
  const stampTexts = stamps.map(s => s.textContent)
  assert.ok(stampTexts.includes("H2"), "H2 stamp emitted")
  assert.ok(stampTexts.includes("H3"), "H3 stamp emitted")
  const listMarkers = findByClass(layer, "one-bp-marker")
  assert.ok(listMarkers.some(m => m.className.includes("one-bp-marker-bullet")), "the bullet run draws its own marker")
  assert.ok(listMarkers.some(m => m.className.includes("one-bp-marker-number")), "the numbered run draws its own marker")
  assert.ok(!stampTexts.includes("•") && !stampTexts.includes("1."), "no list stamp duplicates a drawn marker")
  assert.ok(stamps.some(s => Number(s.style.getPropertyValue("opacity")) > 0), "stamps visible in Draft")

  // Rich content vertical FLIP + crisp 4px corner ticks + thin dotted outline.
  const richNodes = findByClass(layer, "one-bp-rich")
  assert.equal(richNodes.length, 1, "rich figure/image FLIP sprite mounted")
  const richTicks = findByClass(layer, "one-bp-rich-ticks")
  assert.equal(richTicks.length, 1, "4px architectural corner ticks mounted for rich element")
  assert.match(richTicks[0].getAttribute("d") ?? "", /^M.*M.*M.*M/, "4 L-shaped corners")
  assert.ok(Number(richTicks[0].getAttribute("opacity")) > 0, "rich corner ticks visible during Draft")
  const richOutlines = findByClass(layer, "one-bp-rich-outline")
  assert.equal(richOutlines.length, 1, "thin dotted outline tightly hugging rich element")
  assert.ok(Number(richOutlines[0].getAttribute("opacity")) > 0, "rich dotted outline visible during Draft")

  // ---- Phase 3 (60-100%, Resolve): Feathered top-to-bottom reveal + brief --one-bp-ink tint + mark dissolve ----
  // Advance to ~72% (~656ms)
  for (let i = 0; i < 15; i++) scheduler.advance(16)
  const maskMid = fixture.formatted.style.getPropertyValue("mask-image")
  assert.match(maskMid, /^linear-gradient\(to bottom, #000/, "feathered top-to-bottom reveal mask active on live target")
  assert.equal(fixture.formatted.style.getPropertyValue("-webkit-mask-image"), maskMid, "WebKit mask parity set")
  assert.ok(
    fixture.formatted.style.getPropertyValue("color").includes("var(--one-bp-ink)"),
    "brief --one-bp-ink tint applied during early Resolve",
  )

  // Advance to ~92% (~832ms): all drafting marks dissolved cleanly to 0, tint settled back to foreground!
  for (let i = 0; i < 11; i++) scheduler.advance(16)
  for (const wire of wires) assert.equal(Number(wire.getAttribute("opacity")), 0, "wireframes dissolved cleanly before settle")
  for (const glyph of glyphHeadings) assert.equal(Number(glyph.getAttribute("opacity")), 0, "heading glyph outlines dissolved before settle")
  for (const rule of headingRules) assert.equal(Number(rule.getAttribute("opacity")), 0, "heading rules faded out")
  for (const guide of indentGuides) assert.equal(Number(guide.getAttribute("opacity")), 0, "indent guides faded out")
  for (const stamp of stamps) assert.equal(Number(stamp.style.getPropertyValue("opacity")), 0, "stamps faded out")
  for (const tick of richTicks) assert.equal(Number(tick.getAttribute("opacity")), 0, "rich ticks dissolved")
  for (const outline of richOutlines) assert.equal(Number(outline.getAttribute("opacity")), 0, "rich outlines dissolved")
  assert.equal(fixture.formatted.style.getPropertyValue("color"), "", "blueprint tint settled cleanly back to foreground")

  // Finish within 900ms!
  scheduler.run(BLUEPRINT_DURATION_MS + 32)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(calls.phases, ["scan-in", "morph", "resolve", "done"])
  assert.deepEqual(calls.changes, ["scan", "morph", "resolve", "done"])
  assert.equal(calls.completed, 1)
  assert.equal(layerOf(fixture.stage), null, "layer unmounted cleanly")
  assert.deepEqual(snapshotStyles(fixture), before, "0 residual inline styles or attributes")
  assert.equal(fixture.blocks[1].el.getAttribute("style"), "color: red;", "host styles survive verbatim")
  assert.equal(fixture.win.listenerCount(), 0)
  assert.equal(fixture.media.listeners.size, 0)
  assert.equal(fixture.stage.listeners.get("pointerdown")?.size ?? 0, 0)
  assert.equal(scheduler.pending, 0)
})

// ---------------------------------------------------------------------------------------------
// Round-1 F2: Blueprint mid-draft clashes (stamp on marker, wires across headings and gutters)
// ---------------------------------------------------------------------------------------------

/** Runs a forward Blueprint transform and hands every 16ms frame (0 → 100%) to `inspect`. */
async function sampleForwardRun(fixture, inspect) {
  const scheduler = createScheduler()
  const handle = runBlueprintTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    detectedLanguages: ["en", "zh"],
    scheduler,
  })
  const layer = layerOf(fixture.stage)
  assert.ok(layer, "layer mounted")
  scheduler.advance(0)
  for (let ms = 0; ms <= BLUEPRINT_DURATION_MS && layerOf(fixture.stage); ms += 16) {
    inspect(layer, ms)
    scheduler.advance(16)
  }
  scheduler.run(BLUEPRINT_DURATION_MS + 32)
  assert.equal(await handle.finished, "completed")
}

const opacityOf = el => {
  const attr = el.getAttribute("opacity")
  if (attr !== null) return Number(attr)
  const style = el.style.getPropertyValue("opacity")
  return style === "" ? 1 : Number(style)
}

function stampBox(stamp) {
  const match = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(stamp.style.getPropertyValue("transform"))
  const x = Number(match?.[1] ?? 0)
  const y = Number(match?.[2] ?? 0)
  // 10px monospace with 0.04em tracking: about 6.4px per character, 14px line.
  return { x, y, w: stamp.textContent.length * 6.4, h: 14 }
}

function markerBox(marker) {
  const read = prop => Number.parseFloat(marker.style.getPropertyValue(prop)) || 0
  return { x: read("left"), y: read("top"), w: read("width"), h: read("height") }
}

const boxesOverlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

test("F2a: no Blueprint stamp ever lands on a list marker (no `11.`, no double dot) in any frame", async () => {
  const fixture = createStage({ rawTall: true })
  let markerFrames = 0
  await sampleForwardRun(fixture, (layer, ms) => {
    const markers = findByClass(layer, "one-bp-marker").filter(m => opacityOf(m) > 0.01)
    const stamps = findByClass(layer, "one-bp-stamp").filter(s => opacityOf(s) > 0.01)
    if (markers.length) markerFrames++
    for (const stamp of stamps) {
      for (const marker of markers) {
        assert.ok(!boxesOverlap(stampBox(stamp), markerBox(marker)),
          `${ms}ms: stamp "${stamp.textContent}" overlaps marker "${marker.textContent || "•"}"`)
      }
    }
    for (const stamp of findByClass(layer, "one-bp-stamp")) {
      assert.ok(!/^(•|\d+\.)$/.test(stamp.textContent), `${ms}ms: list stamp "${stamp.textContent}" repeats a drawn marker`)
    }
  })
  assert.ok(markerFrames > 10, `list markers were on screen (${markerFrames} frames)`)
})

test("F2b: gliding wires never slash across a promoted heading or run into a list's marker gutter, and stay calm", async () => {
  const fixture = createStage({ rawTall: true })
  const [h2, , h3, bullet, firstNumbered, lastNumbered] = fixture.blocks
  const headingBands = [h2, h3].map(block => {
    const line = block.lines[0]
    return { id: block.id, y1: line.y - 2, y2: line.y + line.h + 4 }
  })
  const listContentX = bullet.lines[0].x
  const listY1 = bullet.lines[0].y
  const listY2 = lastNumbered.lines[0].y + lastNumbered.lines[0].h
  assert.equal(firstNumbered.lines[0].x, listContentX, "the fixture list starts its text at one indent")

  const exercised = { heading: 0, gutter: 0 }
  const previous = new Map()
  let maxStepX = 0
  let maxStepOpacity = 0
  await sampleForwardRun(fixture, (layer, ms) => {
    const wires = findByClass(layer, "one-bp-wire")
    const glyphs = findByClass(layer, "one-bp-glyph-text")
    const markersShown = findByClass(layer, "one-bp-marker").some(m => opacityOf(m) > 0.01)
    for (const wire of wires) {
      const x1 = Number(wire.getAttribute("x1"))
      const y = Number(wire.getAttribute("y1"))
      const op = opacityOf(wire)
      const block = wire.getAttribute("data-bp-block")

      // Heading bands: while an outline shows, no other block's wire is visible inside its band.
      for (const band of headingBands) {
        const glyph = glyphs.find(g => g.getAttribute("data-bp-block") === band.id)
        if (!glyph || opacityOf(glyph) <= 0.01 || block === band.id) continue
        if (y > band.y1 && y < band.y2) {
          exercised.heading++
          assert.ok(op <= 0.01, `${ms}ms: wire of ${block ?? "a gone line"} (opacity ${op}) slashes across heading ${band.id} at y=${y}`)
        }
      }

      // List gutter: while markers show, no visible wire inside the run starts left of the text.
      if (markersShown && op > 0.01 && y >= listY1 && y <= listY2) {
        exercised.gutter++
        assert.ok(x1 >= listContentX - 0.5, `${ms}ms: wire of ${block} starts at x=${x1}, inside the marker gutter (text at ${listContentX})`)
      }

      // Calm: the guards ease the line, never snap it.
      const last = previous.get(wire)
      if (last) {
        maxStepX = Math.max(maxStepX, Math.abs(x1 - last.x1))
        maxStepOpacity = Math.max(maxStepOpacity, Math.abs(op - last.op))
      }
      previous.set(wire, { x1, op })
    }
  })
  assert.ok(exercised.heading > 0, `wires crossed a heading band during the run (${exercised.heading} samples)`)
  assert.ok(exercised.gutter > 0, `wires rode through the list run while markers showed (${exercised.gutter} samples)`)
  assert.ok(maxStepX <= 12, `wire left ends move at most 12px per 16ms frame (max ${maxStepX.toFixed(2)})`)
  assert.ok(maxStepOpacity <= 0.5, `wire opacity changes at most 0.5 per 16ms frame (max ${maxStepOpacity.toFixed(3)})`)
})

test("F2b: an indented list wire keeps its left end at the list text and glides only its right end", async () => {
  const fixture = createStage({ rawTall: true })
  const listIds = new Set(fixture.blocks.filter(b => b.type.endsWith("ListItem")).map(b => b.id))
  const firstSeen = new Map()
  await sampleForwardRun(fixture, layer => {
    for (const wire of findByClass(layer, "one-bp-wire")) {
      const block = wire.getAttribute("data-bp-block")
      if (!listIds.has(block)) continue
      const x1 = Number(wire.getAttribute("x1"))
      assert.ok(x1 >= 24 - 0.5, `list wire of ${block} never starts left of its text (x1=${x1})`)
      if (!firstSeen.has(wire)) firstSeen.set(wire, Number(wire.getAttribute("x2")))
    }
  })
  assert.ok(firstSeen.size >= 3, `every list line has a wire (${firstSeen.size})`)
  // The right end starts at the raw source line's right edge (raw lines span 300-540px here).
  for (const x2 of firstSeen.values()) assert.ok(x2 > 200, `the right end starts on the raw line (x2=${x2})`)
})

test("a hidden raw view uses calm static ghost lines and dotted wireframes without ever styling rawEl", async () => {
  const fixture = createStage({ rawHidden: true })
  const before = snapshotStyles(fixture)
  const scheduler = createScheduler()
  const handle = runBlueprintTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
  })
  const layer = layerOf(fixture.stage)
  assert.ok(layer)
  assert.ok(findByClass(layer, "one-bp-ghost-line").length >= 1, "static ghost lines rendered for hidden rawEl")
  assert.ok(findByClass(layer, "one-bp-wire").length >= 1, "dotted wireframes created from fallback transcript")
  assert.equal(findByClass(layer, "one-bp-word").length, 0, "zero horizontal flying word sprites")
  assert.equal(fixture.raw.getAttribute("style"), null, "hidden rawEl is never styled")
  scheduler.run(BLUEPRINT_DURATION_MS + 32)
  assert.equal(await handle.finished, "completed")
  assert.equal(layerOf(fixture.stage), null)
  assert.deepEqual(snapshotStyles(fixture), before)
})

test("split-view preserves the side-by-side raw pane and pins wireframes inside the formatted pane (zero cross-gutter horizontal travel)", async () => {
  const fixture = createStage({ splitView: true })
  const before = snapshotStyles(fixture)
  const scheduler = createScheduler()
  const handle = runBlueprintTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
  })
  const layer = layerOf(fixture.stage)
  const wires = findByClass(layer, "one-bp-wire")
  scheduler.advance(0)
  for (let i = 0; i < 20; i++) {
    scheduler.advance(16)
    for (const wire of wires) {
      assert.ok(
        Number(wire.getAttribute("x1")) >= 660,
        `split-view wireframe x1 (${wire.getAttribute("x1")}) stays strictly inside right formatted pane`,
      )
    }
  }
  const rawOpacity = Number(fixture.raw.style.getPropertyValue("opacity") || "1")
  assert.ok(rawOpacity > 0.85, `split-view raw pane stays visible (${rawOpacity})`)
  assert.equal(fixture.raw.style.getPropertyValue("clip-path"), "", "raw pane is never clipped")
  scheduler.run(BLUEPRINT_DURATION_MS + 32)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(snapshotStyles(fixture), before)
})

test("cancel and settle are synchronous, idempotent, and leave 0 residual DOM nodes or inline styles", async () => {
  const fixture = createStage({ includeRich: true })
  const before = snapshotStyles(fixture)
  const scheduler = createScheduler()
  const calls = recorder()
  const handle = runBlueprintTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
    ...calls,
  })
  scheduler.advance(0)
  // Cancel mid-Resolve (when mask-image and color tint are actively applied on formattedEl).
  for (let i = 0; i < 40; i++) scheduler.advance(16)
  handle.cancel()
  assert.equal(layerOf(fixture.stage), null, "layer removed synchronously")
  assert.deepEqual(snapshotStyles(fixture), before, "styles (including mask-image & tint) restored synchronously")
  assert.equal(scheduler.pending, 0)
  handle.cancel()
  handle.settle()
  assert.equal(calls.phases.filter(p => p === "cancelled").length, 1)
  assert.equal(calls.phases.includes("done"), false)
  assert.equal(calls.completed, 0)
  assert.equal(await handle.finished, "cancelled")

  const f2 = createStage()
  const b2 = snapshotStyles(f2)
  const s2 = createScheduler()
  const c2 = recorder()
  const h2 = runBlueprintTransform({
    stageEl: f2.stage,
    rawEl: f2.raw,
    formattedEl: f2.formatted,
    rawTranscript: TRANSCRIPT,
    formattedBlocks: f2.formattedBlocks,
    scheduler: s2,
    ...c2,
  })
  s2.advance(0)
  s2.advance(32)
  h2.settle()
  assert.equal(layerOf(f2.stage), null)
  assert.deepEqual(snapshotStyles(f2), b2)
  assert.equal(await h2.finished, "completed")
  assert.equal(c2.completed, 1)
  assert.ok(c2.phases.includes("done"))
})

test("prefers-reduced-motion: reduce runs 160ms opacity crossfade with 0 overlays and full callback parity", async () => {
  for (const variant of [{ option: true, reduce: false }, { option: false, reduce: true }]) {
    const fixture = createStage({ reduce: variant.reduce })
    const before = snapshotStyles(fixture)
    const scheduler = createScheduler()
    const calls = recorder()
    const handle = runBlueprintTransform({
      stageEl: fixture.stage,
      rawEl: fixture.raw,
      formattedEl: fixture.formatted,
      rawTranscript: TRANSCRIPT,
      formattedBlocks: fixture.formattedBlocks,
      reducedMotion: variant.option,
      scheduler,
      ...calls,
    })
    assert.equal(layerOf(fixture.stage), null, "0 overlays in reduced motion")
    assert.equal(fixture.formatted.style.getPropertyValue("opacity"), "0")
    scheduler.advance(0)
    scheduler.advance(80)
    const mid = Number(fixture.formatted.style.getPropertyValue("opacity"))
    assert.ok(mid > 0 && mid < 1, `crossfading at 80ms (${mid})`)
    assert.equal(fixture.formatted.style.getPropertyValue("filter"), "")
    assert.equal(fixture.formatted.style.getPropertyValue("transform"), "")
    scheduler.advance(90) // 170ms >= 160ms
    assert.equal(await handle.finished, "completed")
    assert.deepEqual(calls.phases, ["scan-in", "morph", "resolve", "done"])
    assert.deepEqual(calls.changes, ["scan", "morph", "resolve", "done"])
    assert.equal(calls.completed, 1)
    assert.deepEqual(snapshotStyles(fixture), before)
  }
})

test("turning on reduced motion, width change, pointerdown, detach, and replay settle or cancel cleanly", async () => {
  // Mid-flight reduced motion change
  const rm = createStage()
  const rmHandle = runBlueprintTransform({
    stageEl: rm.stage, rawEl: rm.raw, formattedEl: rm.formatted, rawTranscript: TRANSCRIPT, formattedBlocks: rm.formattedBlocks, scheduler: createScheduler(),
  })
  rm.media.matches = true
  for (const listener of rm.media.listeners) listener()
  assert.equal(await rmHandle.finished, "completed")
  assert.equal(layerOf(rm.stage), null)

  // Width change
  const resize = createStage()
  const a = runBlueprintTransform({
    stageEl: resize.stage, rawEl: resize.raw, formattedEl: resize.formatted, rawTranscript: TRANSCRIPT, formattedBlocks: resize.formattedBlocks, scheduler: createScheduler(),
  })
  resize.win.dispatch("resize")
  assert.ok(layerOf(resize.stage), "same width keeps running")
  resize.stage.rect = { ...resize.stage.rect, w: 480 }
  resize.win.dispatch("resize")
  assert.equal(await a.finished, "completed")

  // Pointerdown
  const press = createStage()
  const b = runBlueprintTransform({
    stageEl: press.stage, rawEl: press.raw, formattedEl: press.formatted, rawTranscript: TRANSCRIPT, formattedBlocks: press.formattedBlocks, scheduler: createScheduler(),
  })
  press.stage.dispatch("pointerdown")
  assert.equal(await b.finished, "completed")

  // Detached stage
  const detach = createStage()
  const ds = createScheduler()
  const c = runBlueprintTransform({
    stageEl: detach.stage, rawEl: detach.raw, formattedEl: detach.formatted, rawTranscript: TRANSCRIPT, formattedBlocks: detach.formattedBlocks, scheduler: ds,
  })
  ds.advance(0)
  detach.stage.remove()
  ds.advance(16)
  assert.equal(await c.finished, "completed")
  assert.equal(layerOf(detach.stage), null)

  // Replay cancels prior run synchronously
  const replay = createStage()
  const before = snapshotStyles(replay)
  const rs = createScheduler()
  const opts = { stageEl: replay.stage, rawEl: replay.raw, formattedEl: replay.formatted, rawTranscript: TRANSCRIPT, formattedBlocks: replay.formattedBlocks, scheduler: rs }
  const first = runBlueprintTransform(opts)
  rs.advance(0)
  rs.advance(16)
  const second = runBlueprintTransform(opts)
  assert.equal(await first.finished, "cancelled")
  assert.equal(replay.stage.children.filter(ch => ch.className.includes("one-bp-layer")).length, 1)
  rs.run(BLUEPRINT_DURATION_MS + 32)
  assert.equal(await second.finished, "completed")
  assert.deepEqual(snapshotStyles(replay), before)
})

test("generic from/to form runs reverse (640ms, dotted wireframes with no forward structural marks/outlines), and durationMs: 0 settles immediately", async () => {
  const reverse = createStage()
  const reverseBefore = snapshotStyles(reverse)
  const reverseScheduler = createScheduler()
  const reverseCalls = recorder()
  const back = runBlueprintTransform({
    stageEl: reverse.stage,
    direction: "formatted-to-raw",
    fromEl: reverse.formatted,
    toEl: reverse.raw,
    blocks: reverse.formattedBlocks,
    rawTranscript: TRANSCRIPT,
    scheduler: reverseScheduler,
    ...reverseCalls,
  })
  reverseScheduler.advance(0)
  for (let i = 0; i < 16; i++) reverseScheduler.advance(16)
  const layer = layerOf(reverse.stage)
  assert.equal(layer.getAttribute("data-bp-direction"), "formatted-to-raw")
  assert.ok(findByClass(layer, "one-bp-wire").length >= 2, "dotted wireframes glide cleanly in reverse")
  assert.equal(findByClass(layer, "one-bp-glyph-text").length, 0, "no heading outlines when unstructuring")
  assert.equal(findByClass(layer, "one-bp-heading-rule").length, 0, "no heading rules when unstructuring")
  assert.equal(findByClass(layer, "one-bp-indent-guide").length, 0, "no indent guides when unstructuring")
  assert.equal(findByClass(layer, "one-bp-stamp").length, 0, "no stamps when unstructuring")
  reverseScheduler.run(BLUEPRINT_REVERSE_DURATION_MS + 32)
  assert.equal(await back.finished, "completed")
  assert.deepEqual(reverseCalls.changes, ["scan", "morph", "resolve", "done"])
  assert.deepEqual(snapshotStyles(reverse), reverseBefore)

  const instant = createStage()
  const instantCalls = recorder()
  const now = runBlueprintTransform({
    stageEl: instant.stage, rawEl: instant.raw, formattedEl: instant.formatted, rawTranscript: TRANSCRIPT, formattedBlocks: [], durationMs: 0, ...instantCalls,
  })
  assert.equal(await now.finished, "completed")
  assert.equal(layerOf(instant.stage), null)
  assert.deepEqual(instantCalls.phases, ["done"])
})

test("a throwing host callback never strands the stage", async () => {
  const fixture = createStage()
  const before = snapshotStyles(fixture)
  const scheduler = createScheduler()
  const handle = runBlueprintTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    scheduler,
    onPhase: () => {
      throw new Error("host bug")
    },
  })
  scheduler.run(BLUEPRINT_DURATION_MS + 32)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(snapshotStyles(fixture), before)
})

// ---------------------------------------------------------------------------------------------
// Isolation & stylesheet contract
// ---------------------------------------------------------------------------------------------

test("the engine imports ONLY ./content-transform.ts (no React, ODS, icons, or Canvas2D marching squares)", async () => {
  const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map(m => m[1])
  assert.deepEqual(imports, ["./content-transform.ts"])
  assert.doesNotMatch(source, /\brequire\(/)
  assert.doesNotMatch(source, /getImageData|traceAlphaContours|traceTextGlyphs/)
})

test("stylesheet defines theme-aware blueprint tokens, removes all banned container/word-fly classes, and styles content-only drafting classes", () => {
  assert.match(css, /--one-bp-ink: var\(--link, #1558d6\)/)
  assert.match(css, /--one-bp-ink: var\(--link, #8ab4f8\)/)
  for (const selector of [".dark", '[data-theme="dark"]', '[data-color-scheme="dark"]']) assert.ok(css.includes(selector), selector)
  for (const scope of [".one-editor", ".one-bp-stage", ".one-bp-layer"]) assert.ok(css.includes(scope), scope)

  // Hex values appear ONLY inside var(--..., #hex) fallbacks.
  const withoutFallbacks = css.replace(/var\(--[\w-]+,\s*#[0-9a-f]{3,8}\)/gi, "")
  assert.doesNotMatch(withoutFallbacks, /#[0-9a-f]{3,8}\b/i)

  // Every banned container-effect & horizontal word-fly selector is 100% gone from CSS.
  for (const banned of BANNED_CLASSES) {
    assert.doesNotMatch(css, new RegExp(`\\.${banned}\\b`), `CSS must not contain removed class .${banned}`)
  }

  // Every simplified content-only drafting class is styled.
  for (const cls of [
    "one-bp-layer", "one-bp-ghost", "one-bp-ghost-line", "one-bp-marks", "one-bp-wire",
    "one-bp-glyph-text", "one-bp-heading-rule", "one-bp-indent-guide", "one-bp-rich-outline",
    "one-bp-rich-ticks", "one-bp-markers", "one-bp-marker", "one-bp-rich-layer", "one-bp-rich",
    "one-bp-stamps", "one-bp-stamp",
  ]) {
    assert.match(css, new RegExp(`\\.${cls}\\b`), cls)
  }

  assert.match(css, /\.one-bp-layer \*\s*\{[^}]*pointer-events: none !important/)
  assert.match(css, /\.one-bp-layer\s*\{[^}]*z-index: 25/)
  assert.match(css, /\.one-bp-wire\s*\{[^}]*stroke-dasharray: 0 4\.8/)
  assert.match(css, /\.one-bp-glyph-text\s*\{[^}]*fill: none/)
  assert.match(css, /\.one-bp-heading-rule\s*\{[^}]*stroke-dasharray: 0 4/)
  assert.match(css, /\.one-bp-indent-guide\s*\{[^}]*stroke-dasharray: 0 4/)
  assert.match(css, /\.one-bp-rich-outline\s*\{[^}]*fill: none/)
  assert.match(css, /\.one-bp-stamp\s*\{[^}]*border: 0/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*\.one-bp-layer\s*\{[^}]*display: none/)
  assert.match(css, /@media \(forced-colors: active\)/)
})

test("the stylesheet survives Tailwind and bundling when editor.css imports it", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "open-note-blueprint-css-"))
  try {
    const editor = await readFile(resolve(root, "src/editor.css"), "utf8")
    const lines = editor.split("\n")
    const withImport = lines[1] === '@import url("./blueprint-transition.css");'
      ? editor
      : [lines[0], '@import url("./blueprint-transition.css");', ...lines.slice(1)].join("\n")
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
    for (const selector of [".one-editor", ".one-bp-layer", ".one-bp-wire", ".one-bp-glyph-text", ".one-bp-heading-rule", ".one-bp-rich-ticks"]) {
      assert.ok(compiled.includes(selector), `missing ${selector}`)
    }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

test("F2: rich corner ticks and dotted outline hug the visible media, never the block's empty column or caption", async () => {
  const fixture = createStage({ rawTall: true, includeRich: true })
  // BlockNote-style blocks: the figure spans the column (plus a caption); the picture is narrower.
  for (const fig of [...fixture.raw.descendants(), ...fixture.formatted.descendants()].filter(el => el.tagName === "FIGURE")) {
    const img = fig.descendants().find(el => el.tagName === "IMG")
    fig.rect = { ...img.rect, w: img.rect.w + 220, h: img.rect.h + 34 }
  }
  const dstImg = fixture.formatted.descendants().find(el => el.tagName === "IMG")
  const scheduler = createScheduler()
  const handle = runBlueprintTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: TRANSCRIPT,
    formattedBlocks: fixture.formattedBlocks,
    detectedLanguages: ["en"],
    scheduler,
  })
  const layer = layerOf(fixture.stage)
  const [wrap] = findByClass(layer, "one-bp-rich")
  const [ticks] = findByClass(layer, "one-bp-rich-ticks")
  const [outline] = findByClass(layer, "one-bp-rich-outline")
  let checked = 0
  scheduler.advance(0)
  for (let i = 0; i < 42; i++) {
    scheduler.advance(16)
    const d = ticks.getAttribute("d") ?? ""
    if (!d || Number(ticks.getAttribute("opacity")) <= 0) continue
    // Path commands: M x y, H x, V y.
    const xs = []
    const ys = []
    for (const [, cmd, args] of d.matchAll(/([MHV])([^MHV]+)/g)) {
      const v = args.trim().split(/[\s,]+/).map(Number)
      if (cmd === "M") {
        xs.push(v[0])
        ys.push(v[1])
      } else if (cmd === "H") xs.push(v[0])
      else ys.push(v[0])
    }
    const m = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0\) scale\(([\d.]+), ([\d.]+)\)/.exec(wrap.style.getPropertyValue("transform"))
    const [tx, ty, sx, sy] = m ? m.slice(1).map(Number) : [0, 0, 1, 1]
    const left = parseFloat(wrap.style.getPropertyValue("left")) + tx
    const top = parseFloat(wrap.style.getPropertyValue("top")) + ty
    assert.ok(Math.max(...xs) <= left + dstImg.rect.w * sx + 3, `frame ${i}: ticks stop at the image's right edge`)
    assert.ok(Math.max(...ys) <= top + dstImg.rect.h * sy + 3, `frame ${i}: ticks stop above the caption`)
    assert.ok(Math.min(...xs) >= left - 0.05 && Math.min(...ys) >= top - 0.05)

    // Thin dotted outline hugs the exact same visible media bounds.
    const ow = Number(outline.getAttribute("width"))
    const oh = Number(outline.getAttribute("height"))
    assert.ok(ow <= dstImg.rect.w * sx + 3, `frame ${i}: outline width hugs image, not column whitespace`)
    assert.ok(oh <= dstImg.rect.h * sy + 3, `frame ${i}: outline height hugs image, not caption`)
    checked++
  }
  assert.ok(checked > 8, "ticks & outline were visible and checked across Draft")
  scheduler.run(BLUEPRINT_DURATION_MS + 32)
  assert.equal(await handle.finished, "completed")
})

test("Blueprint keeps even the bottom line readable within 300 ms and hands off by 75%", async t => {
  for (const flags of [{}, { rawHidden: true }, { splitView: true }]) {
    const f = createStage(flags)
    const scheduler = createScheduler()
    const handle = runBlueprintTransform({
      stageEl: f.stage, rawEl: f.raw, formattedEl: f.formatted,
      rawTranscript: TRANSCRIPT, formattedBlocks: f.formattedBlocks, scheduler,
    })
    const layer = layerOf(f.stage)
    const source = flags.rawHidden ? findByClass(layer, "one-bp-ghost")[0] : f.raw
    const style = name => f.formatted.style.getPropertyValue(name)
    let unreadableMs = 0
    scheduler.advance(0)
    for (let ms = 5; ms <= 675; ms += 5) {
      scheduler.advance(5)
      // A downward feather makes the last pixel of the last line the worst case.
      const size = Number.parseFloat(style("mask-size").split(" ")[1])
      const offset = Number.parseFloat(style("mask-position").split(" ")[1])
      const coverage = style("mask-image") ? (offset + size - f.formatted.rect.h) / (size / 8) : 1
      if (!flags.splitView && opacityOf(source) > 0) {
        for (const glyph of findByClass(layer, "one-bp-glyph-text")) assert.equal(opacityOf(glyph), 0)
      }
      if (opacityOf(source) < 0.5 && opacityOf(f.formatted) * Math.min(1, coverage) < 0.5) unreadableMs += 5
    }
    t.diagnostic(`bottom line ${JSON.stringify(flags)}: ${unreadableMs} ms below 50%`)
    assert.ok(unreadableMs <= 300, `neither version readable for ${unreadableMs} ms`)
    assert.equal(style("mask-image"), "")
    assert.equal(style("-webkit-mask-image"), "")
    assert.equal(style("opacity"), "1")
    assert.equal(style("color"), "")
    if (flags.splitView) assert.equal(opacityOf(source), 1)
    for (const cls of ["wire", "glyph-text", "marker", "stamp", "indent-guide", "heading-rule"]) {
      for (const el of findByClass(layer, `one-bp-${cls}`)) assert.equal(opacityOf(el), 0, cls)
    }
    scheduler.run(250)
    assert.equal(await handle.finished, "completed")
  }
})

test("Blueprint skips a late first frame rather than hiding text for another 900 ms", async () => {
  const f = createStage()
  const before = snapshotStyles(f)
  const scheduler = createScheduler()
  const handle = runBlueprintTransform({ stageEl: f.stage, rawEl: f.raw, formattedEl: f.formatted, scheduler })
  scheduler.advance(251)
  assert.equal(scheduler.pending, 0)
  assert.equal(layerOf(f.stage), null)
  assert.deepEqual(snapshotStyles(f), before)
  assert.equal(await handle.finished, "completed")
})
