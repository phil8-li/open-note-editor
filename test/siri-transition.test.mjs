import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"

const MODULE_SPECIFIER = process.env.SIRI_MODULE_PATH ?? "../dist/siri-transition.js"
const {
  SIRI_DURATION_MS,
  SIRI_REVERSE_DURATION_MS,
  SIRI_REDUCED_MOTION_MS,
  SIRI_PONDER_CYCLE_MS,
  SIRI_PHASE_WINDOWS,
  SIRI_PERIMETER_SPECTRUM,
  computeSiriPhase,
  computeSiriLineSchedule,
  detectSiriTheme,
  runSiriTransform,
  startSiriPondering,
} = await import(MODULE_SPECIFIER)
const { SIRI_WAVE_BANNED_SELECTORS, SIRI_WAVE_PHASE_WINDOWS } = await import("../dist/siri-wave-transition.js")

const root = fileURLToPath(new URL("../", import.meta.url))
const css = await readFile(resolve(root, "src/siri-transition.css"), "utf8")
const source = await readFile(resolve(root, "src/siri-transition.ts"), "utf8")

// ---------------------------------------------------------------------------------------------
// Minimal deterministic DOM double (layout, Range.getClientRects, styles, attributes, events)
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
    const prev = this.getPropertyValue(name)
    this.props.delete(name)
    return prev
  }
  get cssText() {
    return [...this.props].map(([k, { value, priority }]) => `${k}: ${value}${priority ? " !important" : ""};`).join(" ")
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

function matchesPart(el, part) {
  const trimmed = part.trim()
  if (!trimmed) return false
  const m = /^([a-z0-9]*)((?:\.[\w-]+)*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i.exec(trimmed)
  if (!m) return false
  const [, tag, classes, attr, val] = m
  if (tag && el.tagName !== tag.toUpperCase()) return false
  if (classes) {
    const elClasses = el.className.split(/\s+/)
    for (const cls of classes.split(".").filter(Boolean)) {
      if (!elClasses.includes(cls)) return false
    }
  }
  if (attr) {
    const actual = el.getAttribute(attr)
    if (actual === null) return false
    if (val !== undefined && actual !== val) return false
  }
  return Boolean(tag || classes || attr)
}

function matchesSelector(el, selector) {
  return selector.split(",").some(part => matchesPart(el, part))
}

class MockElement extends MockNode {
  constructor(doc, tag) {
    super(doc)
    this.nodeType = 1
    this.tagName = tag.toUpperCase()
    this.attrs = new Map()
    this.style = new MockStyle(this)
    this.hasStyle = false
    this.listeners = new Map()
    this.rect = null
    this.lineRects = null
    this.computedStyle = {}
    this.clientTop = 0
    this.clientLeft = 0
    this.scrollTop = 0
    this.scrollLeft = 0
  }
  get clientWidth() {
    return this.rect?.w ?? 0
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
    return this.childNodes.filter(n => n.nodeType === 1)
  }
  get textContent() {
    return this.childNodes.map(n => n.textContent).join("")
  }
  set textContent(value) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    if (value) this.appendChild(new MockText(this.ownerDocument, String(value)))
  }
  get className() {
    return this.getAttribute("class") ?? ""
  }
  contains(other) {
    for (let n = other; n; n = n.parentNode) if (n === this) return true
    return false
  }
  descendants() {
    return this.children.flatMap(c => [c, ...c.descendants()])
  }
  querySelectorAll(selector) {
    return this.descendants().filter(el => matchesSelector(el, selector))
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type).add(fn)
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn)
  }
  dispatch(type) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type })
  }
  getBoundingClientRect() {
    return rectOf(this.rect ?? { x: 0, y: 0, w: 0, h: 0 })
  }
}

class MockRange {
  constructor() {
    this.node = null
    this.start = 0
    this.end = 0
  }
  setStart(node, offset) {
    this.node = node
    this.start = offset
  }
  setEnd(_node, offset) {
    this.end = offset
  }
  getClientRects() {
    const owner = this.node?.parentElement
    if (!owner) return []
    if (Array.isArray(owner.lineRects)) {
      const len = Math.max(1, this.node.data.length)
      const count = owner.lineRects.length
      if (this.end - this.start <= 1) {
        const idx = Math.min(count - 1, Math.floor((this.start / len) * count))
        return [rectOf(owner.lineRects[idx])]
      }
      return owner.lineRects.map(rectOf)
    }
    if (owner.rect && owner.rect.w > 0 && owner.rect.h > 0) return [rectOf(owner.rect)]
    return []
  }
}

function createEnv({ reducedMotion = false, darkMedia = false, withRange = true } = {}) {
  const reducedMedia = {
    matches: reducedMotion,
    listeners: new Set(),
    addEventListener(_t, fn) { this.listeners.add(fn) },
    removeEventListener(_t, fn) { this.listeners.delete(fn) },
  }
  const darkColorMedia = {
    matches: darkMedia,
    listeners: new Set(),
    addEventListener(_t, fn) { this.listeners.add(fn) },
    removeEventListener(_t, fn) { this.listeners.delete(fn) },
  }
  const winListeners = new Map()
  const win = {
    matchMedia(query) {
      if (query.includes("prefers-reduced-motion")) return reducedMedia
      if (query.includes("prefers-color-scheme: dark")) return darkColorMedia
      return { matches: false, addEventListener() {}, removeEventListener() {} }
    },
    getComputedStyle(el) {
      return {
        getPropertyValue(prop) {
          return el.style.getPropertyValue(prop) || el.computedStyle[prop] || ""
        },
      }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn)
    },
    dispatch(type) {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn({ type })
    },
  }
  const doc = {
    defaultView: win,
    documentElement: null,
    createElement(tag) {
      return new MockElement(doc, tag)
    },
    createRange: withRange ? () => new MockRange() : undefined,
  }
  doc.documentElement = new MockElement(doc, "html")
  return { doc, win, reducedMedia, darkColorMedia }
}

function createScheduler() {
  let now = 0
  let nextId = 1
  const pending = new Map()
  return {
    now: () => now,
    requestFrame(cb) {
      const id = nextId++
      pending.set(id, cb)
      return id
    },
    cancelFrame(id) {
      pending.delete(id)
    },
    advance(ms) {
      now += ms
      const batch = [...pending.entries()]
      pending.clear()
      for (const [, cb] of batch) cb(now)
    },
    run(totalMs, stepMs = 16) {
      const target = now + totalMs
      while (pending.size > 0 && now <= target) {
        this.advance(stepMs)
      }
    },
    pendingCount: () => pending.size,
  }
}

const RAW_TEXT = [
  "The team agreed to meet on Thursday morning to review the deck.",
  "Finance contributions will be included before the design review.",
  "Megan suggested moving the deadline so everyone can verify figures.",
  "Action items will be tracked in the shared engineering checklist.",
].join("\n")

const BILINGUAL_TEXT = [
  "Q4 launch checklist: finish the bilingual editor polish and verify typography.",
  "中文排版需要确认行距、标点避头尾以及深浅模式下的对比度表现。",
  "Next step: run Playwright visual diffs across light and dark surfaces.",
].join("\n")

function createStage({
  reducedMotion = false,
  darkMedia = false,
  withRange = true,
  splitView = false,
  hiddenRaw = false,
  tallerRaw = false,
  themeClass = "",
  rawText = RAW_TEXT,
  withCanvas = false,
} = {}) {
  const env = createEnv({ reducedMotion, darkMedia, withRange })
  const { doc } = env
  const rootEl = doc.createElement("div")
  if (themeClass) rootEl.setAttribute("class", themeClass)
  rootEl.computedStyle = { "background-color": themeClass.includes("dark") ? "rgb(27, 27, 27)" : "rgb(255, 255, 255)" }
  doc.documentElement.appendChild(rootEl)

  const canvas = withCanvas ? doc.createElement("div") : null
  if (canvas) {
    canvas.setAttribute("class", "one-editor")
    canvas.rect = { x: 0, y: 0, w: 720, h: 420 }
    canvas.computedStyle = { position: "static" }
    rootEl.appendChild(canvas)
  }

  const stage = doc.createElement("div")
  stage.setAttribute("class", "one-siri-stage")
  stage.rect = { x: 20, y: 20, w: splitView ? 700 : 600, h: 180 }
  stage.computedStyle = { position: "static", "box-sizing": "border-box" }
  ;(canvas ?? rootEl).appendChild(stage)

  const raw = doc.createElement("div")
  raw.setAttribute("class", "one-raw")
  raw.setAttribute("style", "padding: 4px;")
  const rawLinesList = rawText.split("\n")
  const rawH = tallerRaw ? 320 : rawLinesList.length * 24
  raw.rect = splitView
    ? { x: 20, y: 20, w: 320, h: rawH }
    : { x: 20, y: 20, w: 600, h: rawH }
  raw.computedStyle = {
    display: hiddenRaw ? "none" : "block",
    "font-family": "Inter, sans-serif",
    "font-size": "16px",
    "line-height": "24px",
    color: themeClass.includes("dark") ? "rgb(229, 229, 229)" : "rgb(29, 29, 31)",
  }
  if (hiddenRaw) raw.setAttribute("hidden", "")
  raw.textContent = rawText
  raw.lineRects = rawLinesList.map((_line, i) => ({
    x: raw.rect.x + 4,
    y: raw.rect.y + 4 + i * (tallerRaw ? 72 : 24),
    w: raw.rect.w - 24,
    h: 20,
  }))
  stage.appendChild(raw)

  const formatted = doc.createElement("div")
  formatted.setAttribute("class", "one-formatted")
  formatted.rect = splitView
    ? { x: 360, y: 20, w: 340, h: 160 }
    : { x: 20, y: 20, w: 600, h: 160 }
  formatted.computedStyle = {
    display: "block",
    "font-family": "Inter, sans-serif",
    "font-size": "16px",
    "line-height": "24px",
    color: themeClass.includes("dark") ? "rgb(229, 229, 229)" : "rgb(29, 29, 31)",
  }

  const formattedBlocks = [
    { id: "b1", type: "heading", level: 2, text: "Thursday Deck Review" },
    { id: "b2", type: "bulletListItem", text: "Include Finance contributions before review." },
    { id: "b3", type: "numberedListItem", text: "Verify figures ahead of Megan's deadline." },
    { id: "b4", type: "checkListItem", checked: true, text: "Track action items in engineering checklist." },
    { id: "b5", type: "quote", text: "Confirm alignment before sharing externally." },
  ]

  formattedBlocks.forEach((blk, idx) => {
    const tag = blk.type === "heading" ? "h2" : blk.type === "quote" ? "blockquote" : blk.type === "paragraph" ? "p" : "li"
    const el = doc.createElement(tag)
    el.setAttribute("data-voice-block-id", blk.id)
    el.setAttribute("data-voice-block-type", blk.type)
    el.rect = { x: formatted.rect.x + 20, y: formatted.rect.y + idx * 30, w: formatted.rect.w - 32, h: 24 }
    el.lineRects = [{ x: el.rect.x, y: el.rect.y + 2, w: el.rect.w - 12, h: 20 }]
    el.computedStyle = {
      "font-family": "Inter, sans-serif",
      "font-size": blk.type === "heading" ? "20px" : "16px",
      "font-weight": blk.type === "heading" ? "600" : "400",
      "line-height": "24px",
      color: themeClass.includes("dark") ? "rgb(229, 229, 229)" : "rgb(29, 29, 31)",
    }
    el.textContent = blk.text
    formatted.appendChild(el)
  })
  stage.appendChild(formatted)

  return { ...env, rootEl, canvas, stage, raw, formatted, formattedBlocks }
}

function snapshotElementState(el) {
  return {
    styleAttr: el.getAttribute("style"),
    attrs: Object.fromEntries([...el.attrs.entries()].sort()),
  }
}

function snapshotFixture(fixture) {
  const out = {
    stage: snapshotElementState(fixture.stage),
    raw: snapshotElementState(fixture.raw),
    formatted: snapshotElementState(fixture.formatted),
    blocks: fixture.formatted.children.map(snapshotElementState),
  }
  if (fixture.canvas) out.canvas = snapshotElementState(fixture.canvas)
  return out
}

const layerOf = el => el.querySelector(".one-siri-layer")
const auraOf = el => el.querySelector(".one-siri-aura")
const bannedIn = el => SIRI_WAVE_BANNED_SELECTORS.flatMap(sel => el.querySelectorAll(sel))

function runOn(fixture, extra = {}) {
  return runSiriTransform({
    stageEl: fixture.stage,
    canvasEl: fixture.canvas ?? undefined,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: RAW_TEXT,
    formattedBlocks: fixture.formattedBlocks,
    ...extra,
  })
}

// ---------------------------------------------------------------------------------------------
// 1. Backwards-compatible constants and pure helpers
// ---------------------------------------------------------------------------------------------

test("legacy constants now report the calm Siri Wave timings (980 / 680 / 160ms) and keep the 6-stop spectrum", () => {
  assert.equal(SIRI_DURATION_MS, 980)
  assert.equal(SIRI_REVERSE_DURATION_MS, 680)
  assert.equal(SIRI_REDUCED_MOTION_MS, 160)
  assert.equal(SIRI_PONDER_CYCLE_MS, 1500)
  assert.deepEqual(SIRI_PHASE_WINDOWS, SIRI_WAVE_PHASE_WINDOWS)
  assert.deepEqual([...SIRI_PERIMETER_SPECTRUM], ["#8d9fff", "#aa6eee", "#bc82f3", "#f5b9ea", "#ff6778", "#ffba71"])
})

test("computeSiriPhase delegates to the Siri Wave windows (luminous-sweep prepare, then the crest)", () => {
  assert.equal(computeSiriPhase(0).phase, "prepare")
  assert.equal(computeSiriPhase(16).phase, "prepare", "the luminous sweep lights the source first")
  assert.equal(computeSiriPhase(SIRI_DURATION_MS * 0.2).phase, "active")
  assert.equal(computeSiriPhase(SIRI_DURATION_MS * 0.5).phase, "reveal")
  assert.equal(computeSiriPhase(SIRI_DURATION_MS * 0.9).phase, "settle")
  assert.equal(computeSiriPhase(SIRI_DURATION_MS).phase, "done")
  assert.equal(computeSiriPhase(-50).t, 0)
  assert.equal(computeSiriPhase(0, 0).phase, "done")
})

test("computeSiriLineSchedule keeps its legacy pure behavior", () => {
  const std = computeSiriLineSchedule(6, 450, 50)
  assert.deepEqual(std, { staggerMs: 50, phaseLagMs: 110, dissolveMs: 80, materializeMs: 250 })
  const longNote = computeSiriLineSchedule(24, 450, 50)
  assert.ok(longNote.staggerMs < 50 && longNote.staggerMs > 5)
  assert.ok((24 - 1) * longNote.staggerMs + longNote.dissolveMs <= 450)
  const rev = computeSiriLineSchedule(5, 306, 42)
  assert.ok(rev.phaseLagMs >= 90 && rev.phaseLagMs <= 100)
})

test("detectSiriTheme resolves override, ancestor attributes/classes, background luminance, and matchMedia", () => {
  const env = createEnv({ darkMedia: true })
  const outer = env.doc.createElement("div")
  const inner = env.doc.createElement("div")
  outer.appendChild(inner)
  env.doc.documentElement.appendChild(outer)
  outer.setAttribute("class", "dark")
  assert.equal(detectSiriTheme(inner, "light"), "light")
  assert.equal(detectSiriTheme(inner), "dark")
  outer.removeAttribute("class")
  outer.setAttribute("data-theme", "dark")
  assert.equal(detectSiriTheme(inner), "dark")
  inner.setAttribute("data-theme", "light")
  assert.equal(detectSiriTheme(inner), "light")
  inner.removeAttribute("data-theme")
  outer.removeAttribute("data-theme")
  outer.setAttribute("data-color-scheme", "dark")
  assert.equal(detectSiriTheme(inner), "dark")
  outer.removeAttribute("data-color-scheme")
  outer.computedStyle = { "background-color": "rgb(253, 253, 253)" }
  inner.computedStyle = { "background-color": "rgba(0, 0, 0, 0)" }
  assert.equal(detectSiriTheme(inner), "light")
  outer.computedStyle = { "background-color": "#1b1b1b" }
  assert.equal(detectSiriTheme(inner), "dark")
  outer.computedStyle = { "background-color": "transparent" }
  assert.equal(detectSiriTheme(inner), "dark")
  env.darkColorMedia.matches = false
  assert.equal(detectSiriTheme(inner), "light")
})

// ---------------------------------------------------------------------------------------------
// 2. runSiriTransform delegates to the content-only Siri Wave engine
// ---------------------------------------------------------------------------------------------

test("runSiriTransform plays the calm in-place Siri Wave: zero aura or mist band at every frame, canvasEl untouched", async () => {
  const fixture = createStage({ withCanvas: true, tallerRaw: true })
  const before = snapshotFixture(fixture)
  const canvasKids = fixture.canvas.childNodes.length
  const scheduler = createScheduler()
  const phases = []
  let completed = 0
  const handle = runOn(fixture, {
    scheduler,
    perimeterAura: true,
    ponderCycles: 3,
    onPhaseChange: p => phases.push(p),
    onComplete: () => { completed++ },
  })

  const layer = layerOf(fixture.stage)
  assert.ok(layer, "content layer keeps the .one-siri-layer alias hook")
  assert.ok(layer.className.includes("one-sw-layer"))
  assert.equal(layer.parentNode, fixture.stage, "mounts inside stageEl")
  assert.equal(layer.getAttribute("aria-hidden"), "true")
  assert.equal(layer.getAttribute("data-sw-theme"), "light")
  assert.equal(auraOf(fixture.canvas), null, "perimeterAura: true is ignored")
  assert.ok(layer.querySelectorAll(".one-sw-word").length >= 20, "in-place copies of the raw and formatted words")
  const lines = layer.querySelectorAll(".one-sw-line")
  assert.ok(lines.some(l => l.getAttribute("data-sw-side") === "source") && lines.some(l => l.getAttribute("data-sw-side") === "target"))
  const rest = new Map(lines.map(l => [l, `${l.style.getPropertyValue("left")}|${l.style.getPropertyValue("top")}`]))

  let sawIridescent = false
  while (scheduler.pendingCount() > 0) {
    scheduler.advance(16)
    assert.equal(bannedIn(fixture.rootEl).length, 0, "no aura, halo, edge or mist band")
    assert.equal(fixture.canvas.childNodes.length, canvasKids)
    assert.deepEqual(snapshotElementState(fixture.canvas), before.canvas)
    for (const [l, pos] of rest) {
      assert.equal(`${l.style.getPropertyValue("left")}|${l.style.getPropertyValue("top")}`, pos, "lines stay where they are laid out")
      const transform = l.style.getPropertyValue("transform")
      if (transform && transform !== "none") assert.match(transform, /^translate3d\(0, [\d.]+px, 0\)$/, "vertical settle only")
      if ((parseFloat(l.querySelector(".one-sw-irid-layer").style.getPropertyValue("opacity")) || 0) > 0.05) sawIridescent = true
    }
  }
  assert.ok(sawIridescent, "glyph-clipped iridescence on the words")
  assert.ok(scheduler.now() <= SIRI_DURATION_MS + 16, `finished by ${scheduler.now()}ms`)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(phases, ["prepare", "active", "reveal", "settle", "done"])
  assert.equal(completed, 1)
  assert.equal(layerOf(fixture.stage), null)
  assert.deepEqual(snapshotFixture(fixture), before)
})

test("dark mode resolves the dark Siri Wave palette with no aura", async () => {
  const fixture = createStage({ themeClass: "dark", withCanvas: true })
  const scheduler = createScheduler()
  const handle = runOn(fixture, { scheduler })
  const layer = layerOf(fixture.stage)
  assert.equal(layer.getAttribute("data-sw-theme"), "dark")
  assert.ok(layer.querySelector(".one-sw-irid").style.getPropertyValue("background-image").includes("#8D9FFF"))
  scheduler.advance(16)
  scheduler.advance(160)
  assert.equal(bannedIn(fixture.rootEl).length, 0)
  scheduler.run(SIRI_DURATION_MS + 40)
  assert.equal(await handle.finished, "completed")
})

test("reverse direction (formatted-to-raw) runs 680ms with clean teardown", async () => {
  const fixture = createStage()
  const before = snapshotFixture(fixture)
  const scheduler = createScheduler()
  const handle = runOn(fixture, { scheduler, direction: "formatted-to-raw" })
  assert.equal(layerOf(fixture.stage).getAttribute("data-sw-direction"), "formatted-to-raw")
  scheduler.run(SIRI_REVERSE_DURATION_MS - 30)
  assert.ok(layerOf(fixture.stage))
  scheduler.run(60)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(snapshotFixture(fixture), before)
})

test("split view never writes to the visible raw pane", async () => {
  const fixture = createStage({ splitView: true })
  const before = snapshotFixture(fixture)
  const scheduler = createScheduler()
  const handle = runOn(fixture, { scheduler })
  assert.equal(layerOf(fixture.stage).getAttribute("data-sw-split"), "true")
  while (scheduler.pendingCount() > 0) {
    assert.deepEqual(snapshotElementState(fixture.raw), before.raw, "raw pane untouched at every frame")
    scheduler.advance(16)
  }
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(snapshotFixture(fixture), before)
})

test("hidden rawEl and mock DOM without Range synthesize bilingual EN+ZH words cleanly", async () => {
  const fixture = createStage({ hiddenRaw: true, withRange: false, rawText: BILINGUAL_TEXT })
  const before = snapshotFixture(fixture)
  const scheduler = createScheduler()
  const handle = runSiriTransform({
    stageEl: fixture.stage,
    rawEl: fixture.raw,
    formattedEl: fixture.formatted,
    rawTranscript: BILINGUAL_TEXT,
    formattedBlocks: [
      { id: "z1", type: "heading", level: 2, text: "Q4 Launch Checklist" },
      { id: "z2", type: "paragraph", text: "中文排版需要确认行距、标点避头尾以及深浅模式下的对比度表现。" },
    ],
    detectedLanguages: ["en", "zh"],
    scheduler,
  })
  const layer = layerOf(fixture.stage)
  const texts = layer.querySelectorAll(".one-sw-word").map(w => w.getAttribute("data-sw-text"))
  assert.ok(texts.length >= 6)
  assert.ok(texts.some(t => /[\u4e00-\u9fff]/.test(t)), "CJK segments travel as words")
  assert.equal(fixture.raw.style.getPropertyValue("opacity"), "", "hidden raw is never written")
  scheduler.run(SIRI_DURATION_MS + 50)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(snapshotFixture(fixture), before)
})

// ---------------------------------------------------------------------------------------------
// 3. Reduced motion and interruption
// ---------------------------------------------------------------------------------------------

test("reduced motion runs a 160ms pure opacity crossfade with zero overlay layers", async () => {
  const fixture = createStage({ reducedMotion: true, withCanvas: true })
  const before = snapshotFixture(fixture)
  const scheduler = createScheduler()
  let completed = 0
  const handle = runOn(fixture, { scheduler, onComplete: () => { completed++ } })
  assert.equal(layerOf(fixture.stage), null)
  assert.equal(fixture.stage.querySelector(".one-sw-layer"), null)
  assert.equal(bannedIn(fixture.rootEl).length, 0)
  scheduler.advance(80)
  const mid = parseFloat(fixture.formatted.style.getPropertyValue("opacity"))
  assert.ok(mid > 0.2 && mid < 0.9, `crossfade at 80ms (${mid})`)
  assert.equal(fixture.formatted.style.getPropertyValue("filter"), "")
  assert.equal(fixture.formatted.style.getPropertyValue("transform"), "")
  scheduler.run(100)
  assert.equal(await handle.finished, "completed")
  assert.equal(completed, 1)
  assert.deepEqual(snapshotFixture(fixture), before)
})

test("turning on reduced motion mid-flight settles immediately and unmounts the layer", async () => {
  const fixture = createStage()
  const scheduler = createScheduler()
  const handle = runOn(fixture, { scheduler })
  scheduler.advance(16)
  fixture.reducedMedia.matches = true
  for (const fn of [...fixture.reducedMedia.listeners]) fn({ matches: true })
  assert.equal(await handle.finished, "completed")
  assert.equal(layerOf(fixture.stage), null)
})

test("mid-flight cancel() and settle() are synchronous, idempotent, and restore every style/attribute", async () => {
  for (const method of ["cancel", "settle"]) {
    const fixture = createStage({ withCanvas: true })
    fixture.formatted.style.setProperty("letter-spacing", "0.2px")
    const before = snapshotFixture(fixture)
    const scheduler = createScheduler()
    let completed = 0
    const handle = runOn(fixture, { scheduler, onComplete: () => { completed++ } })
    scheduler.advance(16)
    scheduler.advance(200)
    handle[method]()
    handle[method]()
    assert.equal(layerOf(fixture.stage), null)
    assert.equal(scheduler.pendingCount(), 0)
    assert.deepEqual(snapshotFixture(fixture), before)
    assert.equal(await handle.finished, method === "cancel" ? "cancelled" : "completed")
    assert.equal(completed, method === "cancel" ? 0 : 1)
  }
})

test("pointerdown, width resize, detach, replay, durationMs=0, throwing callback, and SSR all stay clean", async () => {
  const fPtr = createStage()
  const hPtr = runOn(fPtr, { scheduler: createScheduler() })
  fPtr.stage.dispatch("pointerdown")
  assert.equal(await hPtr.finished, "completed")

  const fNoPtr = createStage()
  const hNoPtr = runOn(fNoPtr, { scheduler: createScheduler(), settleOnPointerDown: false })
  fNoPtr.stage.dispatch("pointerdown")
  assert.ok(layerOf(fNoPtr.stage))
  hNoPtr.cancel()
  assert.equal(await hNoPtr.finished, "cancelled")

  const fResize = createStage()
  const hResize = runOn(fResize, { scheduler: createScheduler() })
  fResize.win.dispatch("resize")
  assert.ok(layerOf(fResize.stage))
  fResize.stage.rect = { ...fResize.stage.rect, w: 480 }
  fResize.win.dispatch("resize")
  assert.equal(await hResize.finished, "completed")

  const fDetach = createStage()
  const sDetach = createScheduler()
  const hDetach = runOn(fDetach, { scheduler: sDetach })
  fDetach.stage.remove()
  sDetach.advance(16)
  assert.equal(await hDetach.finished, "completed")

  const fReplay = createStage()
  const beforeReplay = snapshotFixture(fReplay)
  const sReplay = createScheduler()
  const first = runOn(fReplay, { scheduler: sReplay })
  sReplay.advance(16)
  sReplay.advance(200)
  const second = runOn(fReplay, { scheduler: sReplay })
  assert.equal(await first.finished, "cancelled")
  assert.equal(fReplay.stage.children.filter(c => c.className.includes("one-siri-layer")).length, 1)
  sReplay.run(SIRI_DURATION_MS + 50)
  assert.equal(await second.finished, "completed")
  assert.deepEqual(snapshotFixture(fReplay), beforeReplay)

  const fZero = createStage()
  const zeroPhases = []
  let zeroDone = 0
  const hZero = runOn(fZero, { durationMs: 0, onPhaseChange: p => zeroPhases.push(p), onComplete: () => { zeroDone++ } })
  assert.equal(await hZero.finished, "completed")
  assert.deepEqual(zeroPhases, ["done"])
  assert.equal(zeroDone, 1)

  const fThrow = createStage()
  const beforeThrow = snapshotFixture(fThrow)
  const sThrow = createScheduler()
  const hThrow = runOn(fThrow, { scheduler: sThrow, onPhaseChange: () => { throw new Error("host error") } })
  sThrow.run(SIRI_DURATION_MS + 50)
  assert.equal(await hThrow.finished, "completed")
  assert.deepEqual(snapshotFixture(fThrow), beforeThrow)

  const fDetached = createStage()
  fDetached.stage.remove()
  const hSsr = runOn(fDetached, { formattedBlocks: [] })
  assert.equal(await hSsr.finished, "completed")
  assert.equal(layerOf(fDetached.stage), null)
})

// ---------------------------------------------------------------------------------------------
// 4. startSiriPondering: glyph-only breath, no aura, no movement
// ---------------------------------------------------------------------------------------------

test("startSiriPondering breathes iridescence inside the words only and stops cleanly", async () => {
  const fixture = createStage({ withCanvas: true })
  const before = snapshotFixture(fixture)
  const scheduler = createScheduler()
  const ponder = startSiriPondering(fixture.stage, { canvasEl: fixture.canvas, scheduler, perimeterAura: true })
  const glaze = fixture.stage.querySelector(".one-sw-layer")
  assert.ok(glaze, "glaze mounts in the stage")
  assert.equal(glaze.getAttribute("data-sw-mode"), "ponder")
  assert.equal(auraOf(fixture.canvas), null, "no perimeter aura")
  const words = glaze.querySelectorAll(".one-sw-word")
  assert.ok(words.length > 10 && words.every(w => w.className.includes("is-glaze")))
  const samples = []
  for (let i = 0; i < 12; i++) {
    scheduler.advance(125)
    assert.equal(bannedIn(fixture.rootEl).length, 0)
    assert.deepEqual(snapshotElementState(fixture.canvas), before.canvas)
    assert.equal(words[0].style.getPropertyValue("transform"), "none", "pondering never moves words")
    samples.push(parseFloat(words[0].querySelector(".one-sw-irid").style.getPropertyValue("opacity")) || 0)
  }
  assert.ok(Math.max(...samples) > 0.1, "breath reaches a visible tint")
  ponder.stop()
  ponder.stop()
  assert.equal(fixture.stage.querySelector(".one-sw-layer"), null)
  assert.equal(scheduler.pendingCount(), 0)
  assert.deepEqual(snapshotFixture(fixture), before)
})

test("startSiriPondering mounts nothing under reduced motion and hands off cleanly to runSiriTransform", async () => {
  const fixture = createStage({ reducedMotion: true })
  const before = snapshotFixture(fixture)
  const ponder = startSiriPondering(fixture.stage, { scheduler: createScheduler() })
  assert.equal(fixture.stage.querySelector(".one-sw-layer"), null)
  ponder.stop()
  assert.deepEqual(snapshotFixture(fixture), before)

  const fHandoff = createStage()
  const beforeHandoff = snapshotFixture(fHandoff)
  const sHandoff = createScheduler()
  startSiriPondering(fHandoff.stage, { scheduler: sHandoff })
  sHandoff.advance(150)
  assert.ok(fHandoff.stage.querySelector(".is-anticipation"))
  const handle = runOn(fHandoff, { scheduler: sHandoff })
  assert.equal(fHandoff.stage.querySelectorAll(".is-anticipation").length, 0, "pondering glaze ends before the run")
  assert.equal(fHandoff.stage.children.filter(c => c.className.includes("one-siri-layer")).length, 1)
  sHandoff.run(SIRI_DURATION_MS + 50)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(snapshotFixture(fHandoff), beforeHandoff)
})

// ---------------------------------------------------------------------------------------------
// 5. Isolation and CSS contract
// ---------------------------------------------------------------------------------------------

test("siri-transition only imports the content-only engine and never builds container effects", () => {
  const imports = [...source.matchAll(/from\s+["']([^"']+)["']/g)].map(m => m[1])
  assert.deepEqual(imports, ["./siri-wave-transition.ts"])
  assert.doesNotMatch(source, /react|@phil8-li\/open-(design-system|icon-library)/i)
  for (const cls of ["one-siri-aura", "one-siri-mist-band", "one-siri-aura-edge", "one-siri-aura-halo"]) {
    assert.ok(!source.includes(`"${cls}"`), `no ${cls} node creation`)
  }
})

test("siri-transition.css has zero container rules, never hides the layer, and bundles cleanly", async () => {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "")
  for (const sel of SIRI_WAVE_BANNED_SELECTORS) assert.ok(!rules.includes(sel), `CSS must not style ${sel}`)
  assert.doesNotMatch(rules, /conic-gradient|@property|mist|aura/)
  assert.doesNotMatch(rules, /\.one-siri-layer\s*\{[^}]*display:\s*none/)
  const processed = (await postcss([tailwind({ base: root, optimize: false })]).process(css, {
    from: resolve(root, "src/siri-transition.css"),
  })).css
  const bundled = (await build({
    stdin: { contents: processed, loader: "css", resolveDir: resolve(root, "src") },
    bundle: true,
    write: false,
    logLevel: "silent",
  })).outputFiles[0].text
  assert.ok(bundled.includes(".one-siri-layer"))
  assert.doesNotMatch(bundled, /one-siri-aura|one-siri-mist-band/)
})
