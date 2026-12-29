import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { BlockNoteEditor } from "@blocknote/core"
import { closeHistory, history, undo } from "@tiptap/pm/history"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import postcss from "postcss"

import {
  DEFAULT_FORMAT_TRANSITION_STYLE,
  FORMAT_TRANSITION_DURATIONS,
  FORMAT_TRANSITION_STYLES,
  isSiriWaveStyle,
  LEGACY_FORMAT_TRANSITION_STYLES,
  normalizeFormatTransitionStyle,
  PRIMARY_FORMAT_TRANSITION_STYLES,
  rasterizeSurfaceToCanvas,
  runFormatTransition,
  startSiriPondering,
  startSiriWaveAnticipation,
  startWavesAnticipation,
} from "../dist/format-transition.js"
import {
  createFastJustifyPlugin,
  createNoteFormatTransaction,
  createScopedNoteFormatTransaction,
  createSelectionNoteFormatTransaction,
  detectFormatOpportunities,
  detectSelectionFormatOpportunity,
  FAST_JUSTIFY_PLUGIN_KEY,
  formatNoteDocument,
  noteFormatSources,
  noteSelectionFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources,
  setFastJustifyMode,
} from "../dist/core.js"

const root = fileURLToPath(new URL("../", import.meta.url))

// ---------------------------------------------------------------------------------------------
// Minimal deterministic DOM double shared across all 4 transition engines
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
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null
  }
  remove() {
    if (!this.parentNode) return
    const idx = this.parentNode.childNodes.indexOf(this)
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1)
    this.parentNode = null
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
    this.rect = { x: 0, y: 0, w: 560, h: 160 }
    this.computedStyle = {
      position: "relative",
      display: "block",
      visibility: "visible",
      opacity: "1",
      color: "rgb(17, 17, 17)",
      "background-color": "rgb(255, 255, 255)",
      "font-family": "Inter, sans-serif",
      "font-size": "16px",
      "line-height": "26px",
    }
    this.clientLeft = 0
    this.clientTop = 0
    this.scrollLeft = 0
    this.scrollTop = 0
  }
  get clientWidth() { return this.rect?.w ?? 0 }
  get clientHeight() { return this.rect?.h ?? 0 }
  get children() { return this.childNodes.filter(n => n.nodeType === 1) }
  get className() { return this.attrs.get("class") ?? "" }
  set className(v) { this.attrs.set("class", String(v)) }
  get classList() {
    const list = () => new Set(this.className.split(/\s+/).filter(Boolean))
    return {
      contains: name => list().has(name),
      add: (...names) => { const s = list(); names.forEach(n => s.add(n)); this.className = [...s].join(" ") },
      remove: (...names) => { const s = list(); names.forEach(n => s.delete(n)); this.className = [...s].join(" ") },
    }
  }
  get hidden() { return this.attrs.has("hidden") }
  set hidden(v) { if (v) this.attrs.set("hidden", ""); else this.attrs.delete("hidden") }
  get textContent() { return this.childNodes.map(n => n.textContent).join("") }
  set textContent(v) {
    this.childNodes = []
    if (v) this.appendChild(new MockText(this.ownerDocument, String(v)))
  }
  appendChild(child) {
    child.remove?.()
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(typeof n === "string" ? new MockText(this.ownerDocument, n) : n)
  }
  insertBefore(child, ref) {
    child.remove?.()
    child.parentNode = this
    const idx = ref ? this.childNodes.indexOf(ref) : -1
    if (idx < 0) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }
  setAttribute(name, value) {
    if (name === "style") { this.style.cssText = String(value); this.hasStyle = true; return }
    this.attrs.set(name, String(value))
  }
  getAttribute(name) {
    if (name === "style") return this.hasStyle ? this.style.cssText : null
    return this.attrs.has(name) ? this.attrs.get(name) : null
  }
  hasAttribute(name) {
    if (name === "style") return this.hasStyle
    return this.attrs.has(name)
  }
  removeAttribute(name) {
    if (name === "style") { this.style.props.clear(); this.hasStyle = false; return }
    this.attrs.delete(name)
  }
  getBoundingClientRect() {
    if (this.hidden) return rectOf({ x: 0, y: 0, w: 0, h: 0 })
    return rectOf(this.rect ?? { x: 0, y: 0, w: 0, h: 0 })
  }
  querySelectorAll(selector) {
    const out = []
    const walk = node => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue
        if (matchesSelector(child, selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  matches(selector) { return matchesSelector(this, selector) }
  closest(selector) {
    for (let el = this; el; el = el.parentElement) if (matchesSelector(el, selector)) return el
    return null
  }
  addEventListener(type, fn) {
    const set = this.listeners.get(type) ?? new Set()
    set.add(fn)
    this.listeners.set(type, set)
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn) }
  dispatchEvent(event) {
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event)
  }
  getContext() { return null }
}

function createMockHarness(theme = "light") {
  const doc = {
    documentElement: null,
    body: null,
    defaultView: null,
    createElement(tag) { return new MockElement(doc, tag) },
    createElementNS(_ns, tag) { return new MockElement(doc, tag) },
    createTextNode(text) { return new MockText(doc, text) },
  }
  const win = {
    document: doc,
    devicePixelRatio: 1,
    getComputedStyle(el) {
      return {
        getPropertyValue: prop => el.style.getPropertyValue(prop) || el.computedStyle?.[prop] || "",
        position: el.style.getPropertyValue("position") || el.computedStyle?.position || "relative",
        display: el.hidden ? "none" : (el.style.getPropertyValue("display") || el.computedStyle?.display || "block"),
        visibility: el.style.getPropertyValue("visibility") || el.computedStyle?.visibility || "visible",
        opacity: el.style.getPropertyValue("opacity") || el.computedStyle?.opacity || "1",
        color: el.style.getPropertyValue("color") || el.computedStyle?.color || "rgb(17, 17, 17)",
        backgroundColor: el.style.getPropertyValue("background-color") || el.computedStyle?.["background-color"] || "rgb(255, 255, 255)",
        fontFamily: el.computedStyle?.["font-family"] || "Inter, sans-serif",
        fontSize: el.computedStyle?.["font-size"] || "16px",
        lineHeight: el.computedStyle?.["line-height"] || "26px",
      }
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  }
  doc.defaultView = win
  const html = new MockElement(doc, "html")
  if (theme === "dark") html.className = "dark"
  const body = new MockElement(doc, "body")
  html.appendChild(body)
  doc.documentElement = html
  doc.body = body

  const canvasEl = new MockElement(doc, "section")
  canvasEl.className = "one-editor"
  canvasEl.rect = { x: 40, y: 20, w: 640, h: 320 }
  if (theme === "dark") {
    canvasEl.setAttribute("data-theme", "dark")
    canvasEl.computedStyle["background-color"] = "rgb(15, 15, 15)"
    canvasEl.computedStyle.color = "rgb(230, 230, 230)"
  }

  const stageEl = new MockElement(doc, "div")
  stageEl.className = "one-format-stage one-bp-stage"
  stageEl.rect = { x: 40, y: 72, w: 640, h: 240 }
  canvasEl.appendChild(stageEl)

  const rawEl = new MockElement(doc, "div")
  rawEl.className = "one-format-raw"
  rawEl.rect = { x: 40, y: 72, w: 640, h: 180 }
  const rawP = new MockElement(doc, "p")
  rawP.rect = { x: 40, y: 72, w: 640, h: 100 }
  rawP.textContent = "Typography and reading rhythm. First, measure runs cleanly. Second, balance spacing."
  rawEl.appendChild(rawP)

  const formattedEl = new MockElement(doc, "div")
  formattedEl.className = "one-format-formatted"
  formattedEl.rect = { x: 40, y: 72, w: 640, h: 200 }

  const h2 = new MockElement(doc, "h2")
  h2.setAttribute("data-voice-block-id", "b-1")
  h2.setAttribute("data-voice-block-type", "heading")
  h2.setAttribute("data-level", "2")
  h2.rect = { x: 40, y: 72, w: 320, h: 32 }
  h2.textContent = "Typography and reading rhythm"

  const p1 = new MockElement(doc, "p")
  p1.setAttribute("data-voice-block-id", "b-2")
  p1.setAttribute("data-voice-block-type", "paragraph")
  p1.rect = { x: 40, y: 112, w: 620, h: 52 }
  p1.textContent = "First, measure runs cleanly. Second, balance spacing."

  formattedEl.append(h2, p1)
  stageEl.append(rawEl, formattedEl)
  body.appendChild(canvasEl)

  const blocks = [
    { id: "b-1", type: "heading", level: 2, text: "Typography and reading rhythm" },
    { id: "b-2", type: "paragraph", text: "First, measure runs cleanly. Second, balance spacing." },
  ]

  return {
    doc,
    win,
    canvasEl,
    stageEl,
    rawEl,
    formattedEl,
    blocks,
    rawTranscript: rawP.textContent,
  }
}

function createClock() {
  let time = 0
  let nextId = 1
  const queue = new Map()
  return {
    scheduler: {
      now: () => time,
      requestFrame(cb) {
        const id = nextId++
        queue.set(id, cb)
        return id
      },
      cancelFrame(id) {
        queue.delete(id)
      },
    },
    step(ms) {
      time += ms
      const callbacks = [...queue.values()]
      queue.clear()
      for (const cb of callbacks) cb(time)
    },
    runToEnd(stepMs = 40, maxSteps = 120) {
      for (let i = 0; i < maxSteps && queue.size > 0; i++) {
        this.step(stepMs)
      }
    },
    get pendingCount() {
      return queue.size
    },
  }
}

// ---------------------------------------------------------------------------------------------
// 1. Unified dispatcher: 3 canonical content-only styles + legacy "siri" / "waves" aliases
// ---------------------------------------------------------------------------------------------

/** Every container-level effect the v2 contract bans from the DOM (and from the stylesheets). */
const BANNED_CONTAINER_SELECTORS = [
  ".one-siri-aura", ".one-siri-aura-edge", ".one-siri-aura-halo", ".one-siri-mist-band",
  ".one-gem-wash", ".one-gem-ribbon", ".one-gem-pill", ".one-gem-bars", ".one-gem-bar",
  ".one-bp-ground", ".one-bp-grid", ".one-bp-field", ".one-bp-field-lit", ".one-bp-field-band", ".one-bp-reg",
  ".one-bp-reg-marks", ".one-bp-status-bar", ".one-bp-beam", ".one-bp-beam-glow",
  ".one-waves-fallback-rim", ".one-waves-fallback-band", ".one-waves-canvas",
]

/** Canonical styles plus the two legacy names, with the content layer each one mounts. */
const STYLE_CASES = [
  { style: "siri-wave", layer: ".one-sw-layer", canonical: "siri-wave" },
  { style: "gemini", layer: ".one-gem-layer", canonical: "gemini" },
  { style: "blueprint", layer: ".one-bp-layer", canonical: "blueprint" },
  { style: "siri", layer: ".one-siri-layer", canonical: "siri-wave" },
  { style: "waves", layer: ".one-waves-layer", canonical: "siri-wave" },
]

function assertNoContainerEffects(h, label) {
  for (const selector of BANNED_CONTAINER_SELECTORS) {
    assert.equal(h.doc.documentElement.querySelector(selector), null, `${label}: banned container effect ${selector} in DOM`)
  }
  // The editor frame (canvasEl) is never styled, and gains no child besides the stage.
  assert.equal(h.canvasEl.hasStyle, false, `${label}: canvasEl must never receive inline styles`)
  assert.deepEqual(h.canvasEl.children, [h.stageEl], `${label}: nothing may mount on canvasEl`)
}

test("format-transition exports 3 canonical styles, legacy aliases, calm durations and anticipation helpers", () => {
  assert.deepEqual([...FORMAT_TRANSITION_STYLES], ["siri-wave", "gemini", "blueprint"])
  assert.deepEqual([...PRIMARY_FORMAT_TRANSITION_STYLES], ["siri-wave", "gemini", "blueprint"])
  assert.deepEqual([...LEGACY_FORMAT_TRANSITION_STYLES], ["siri", "waves"])
  assert.equal(DEFAULT_FORMAT_TRANSITION_STYLE, "siri-wave")
  for (const { style, canonical } of STYLE_CASES) assert.equal(normalizeFormatTransitionStyle(style), canonical, style)
  assert.equal(normalizeFormatTransitionStyle(undefined), "siri-wave")
  assert.equal(normalizeFormatTransitionStyle("unknown"), "siri-wave")
  assert.equal(isSiriWaveStyle("waves"), true)
  assert.equal(isSiriWaveStyle("siri"), true)
  assert.equal(isSiriWaveStyle("gemini"), false)
  assert.deepEqual(FORMAT_TRANSITION_DURATIONS, {
    "siri-wave": { forward: 980, reverse: 680, reducedMotion: 160 },
    gemini: { forward: 920, reverse: 640, reducedMotion: 160 },
    blueprint: { forward: 900, reverse: 640, reducedMotion: 160 },
  })
  assert.equal(typeof runFormatTransition, "function")
  assert.equal(typeof startSiriWaveAnticipation, "function")
  // Backwards-compatible helpers stay callable (both delegate to the content-only engine).
  assert.equal(typeof startWavesAnticipation, "function")
  assert.equal(typeof startSiriPondering, "function")
  assert.equal(typeof rasterizeSurfaceToCanvas, "function")
})

test("runFormatTransition runs every style and legacy alias content-only inside stageEl, with zero residue", async () => {
  for (const { style, layer } of STYLE_CASES) {
    const h = createMockHarness(style === "waves" ? "dark" : "light")
    const clock = createClock()
    const phases = []
    let completed = 0

    h.formattedEl.style.setProperty("letter-spacing", "0.2px")

    const handle = runFormatTransition(style, {
      stageEl: h.stageEl,
      // A legacy caller may still pass canvasEl: it must be ignored.
      canvasEl: h.canvasEl,
      rawEl: h.rawEl,
      formattedEl: h.formattedEl,
      rawTranscript: h.rawTranscript,
      formattedBlocks: h.blocks,
      detectedLanguages: ["en"],
      origin: { x: 240, y: 40, width: 120, height: 36, coordinateSpace: "viewport" },
      pressure: 0.65,
      scheduler: clock.scheduler,
      onPhaseChange: phase => phases.push(phase),
      onComplete: () => { completed++ },
    })

    clock.step(50)
    const mounted = h.stageEl.querySelector(layer)
    assert.ok(mounted, `${style} must mount ${layer} inside stageEl`)
    assert.equal(mounted.parentNode, h.stageEl, `${style} layer must be a direct child of stageEl`)
    assert.equal(mounted.getAttribute("aria-hidden"), "true", `${style} layer must be aria-hidden`)
    assertNoContainerEffects(h, `${style} @50ms`)

    for (let i = 0; i < 120 && clock.pendingCount > 0; i++) {
      clock.step(25)
      assertNoContainerEffects(h, `${style} mid-flight`)
    }
    const outcome = await handle.finished
    assert.equal(outcome, "completed", `${style} must complete cleanly`)
    assert.equal(completed, 1, `${style} must fire onComplete exactly once`)
    assert.equal(phases.at(-1), "done", `${style} final phase must be done`)
    assert.ok(phases.includes("reveal"), `${style} must emit reveal phase`)
    assert.equal(clock.pendingCount, 0, `${style} must leave zero scheduled frames`)
    assert.equal(h.stageEl.querySelector(layer), null, `${style} must remove its layer`)
    assert.equal(h.formattedEl.style.getPropertyValue("letter-spacing"), "0.2px", `${style} must preserve pre-existing inline styles`)
    assertNoContainerEffects(h, `${style} after`)
  }
})

async function measureDuration(style, options = {}) {
  const h = createMockHarness("light")
  const clock = createClock()
  let doneAt = null
  const handle = runFormatTransition(style, {
    stageEl: h.stageEl,
    rawEl: h.rawEl,
    formattedEl: h.formattedEl,
    rawTranscript: h.rawTranscript,
    formattedBlocks: h.blocks,
    scheduler: clock.scheduler,
    onComplete: () => { doneAt = clock.scheduler.now() },
    ...options,
  })
  for (let i = 0; i < 200 && doneAt === null && clock.pendingCount > 0; i++) clock.step(10)
  assert.equal(await handle.finished, "completed")
  return doneAt
}

test("every style has calm pacing: 980/920/900ms forward, 680/640/640ms reverse, 160ms reduced motion", async () => {
  for (const { style, canonical } of STYLE_CASES) {
    const expected = FORMAT_TRANSITION_DURATIONS[canonical]
    const forward = await measureDuration(style)
    assert.ok(forward >= expected.forward && forward <= expected.forward + 10, `${style} forward took ${forward}ms`)
    const reverse = await measureDuration(style, { direction: "formatted-to-raw" })
    assert.ok(reverse >= expected.reverse && reverse <= expected.reverse + 10, `${style} reverse took ${reverse}ms`)
    const reduced = await measureDuration(style, { reducedMotion: true })
    assert.ok(reduced >= expected.reducedMotion && reduced <= expected.reducedMotion + 10, `${style} reduced took ${reduced}ms`)
  }
})

test("all styles honor reducedMotion with zero overlay layers and clean completion", async () => {
  const overlaySelectors = [".one-sw-layer", ".one-bp-layer", ".one-siri-layer", ".one-gem-layer", ".one-waves-layer"]

  for (const { style } of STYLE_CASES) {
    const h = createMockHarness("light")
    const clock = createClock()
    let completed = 0

    const handle = runFormatTransition(style, {
      stageEl: h.stageEl,
      canvasEl: h.canvasEl,
      rawEl: h.rawEl,
      formattedEl: h.formattedEl,
      rawTranscript: h.rawTranscript,
      formattedBlocks: h.blocks,
      reducedMotion: true,
      scheduler: clock.scheduler,
      onComplete: () => { completed++ },
    })

    clock.step(40)
    for (const sel of overlaySelectors) {
      assert.equal(h.doc.documentElement.querySelector(sel), null, `${style} reducedMotion must not mount ${sel}`)
    }
    assertNoContainerEffects(h, `${style} reduced`)

    clock.runToEnd(40, 40)
    assert.equal(await handle.finished, "completed", `${style} reducedMotion completes`)
    assert.equal(completed, 1, `${style} reducedMotion calls onComplete once`)
    assert.equal(clock.pendingCount, 0)
  }
})

test("cancel(), settle(), durationMs: 0, and reverse direction behave consistently across every style", async () => {
  for (const { style } of STYLE_CASES) {
    // 1. Mid-flight cancel() is synchronous, idempotent, and does NOT fire onComplete.
    const hCancel = createMockHarness("light")
    const cCancel = createClock()
    let cancelCompleted = 0
    const handleCancel = runFormatTransition(style, {
      stageEl: hCancel.stageEl,
      rawEl: hCancel.rawEl,
      formattedEl: hCancel.formattedEl,
      rawTranscript: hCancel.rawTranscript,
      formattedBlocks: hCancel.blocks,
      scheduler: cCancel.scheduler,
      onComplete: () => { cancelCompleted++ },
    })
    cCancel.step(60)
    handleCancel.cancel()
    handleCancel.cancel()
    assert.equal(await handleCancel.finished, "cancelled", `${style} cancel resolves cancelled`)
    assert.equal(cancelCompleted, 0, `${style} cancel does not fire onComplete`)
    assert.equal(cCancel.pendingCount, 0)
    assert.equal(hCancel.stageEl.children.length, 2, `${style} cancel leaves only rawEl and formattedEl in the stage`)

    // 2. Mid-flight settle() is synchronous, idempotent, and fires onComplete exactly once.
    const hSettle = createMockHarness("dark")
    const cSettle = createClock()
    let settleCompleted = 0
    const handleSettle = runFormatTransition(style, {
      stageEl: hSettle.stageEl,
      rawEl: hSettle.rawEl,
      formattedEl: hSettle.formattedEl,
      rawTranscript: hSettle.rawTranscript,
      formattedBlocks: hSettle.blocks,
      direction: "formatted-to-raw",
      scheduler: cSettle.scheduler,
      onComplete: () => { settleCompleted++ },
    })
    cSettle.step(60)
    handleSettle.settle()
    handleSettle.settle()
    assert.equal(await handleSettle.finished, "completed", `${style} reverse settle resolves completed`)
    assert.equal(settleCompleted, 1, `${style} settle fires onComplete once`)
    assert.equal(cSettle.pendingCount, 0)

    // 3. durationMs: 0 completes synchronously on the same tick.
    const hInstant = createMockHarness("light")
    let instantDone = false
    const handleInstant = runFormatTransition(style, {
      stageEl: hInstant.stageEl,
      rawEl: hInstant.rawEl,
      formattedEl: hInstant.formattedEl,
      rawTranscript: hInstant.rawTranscript,
      formattedBlocks: hInstant.blocks,
      durationMs: 0,
      onComplete: () => { instantDone = true },
    })
    assert.equal(instantDone, true, `${style} durationMs=0 invokes onComplete synchronously`)
    assert.equal(await handleInstant.finished, "completed")
  }
})

test("format-transition.ts has zero React, design-system, or icon-library imports", async () => {
  const result = await build({
    entryPoints: [resolve(root, "dist/format-transition.js")],
    bundle: true,
    packages: "external",
    platform: "neutral",
    metafile: true,
    write: false,
  })
  const imports = Object.values(result.metafile.outputs).flatMap(o => o.imports.map(i => i.path))
  assert.deepEqual(imports, [], "format-transition bundle must have zero external dependencies")
})

// ---------------------------------------------------------------------------------------------
// 2. Fast-justify ProseMirror live mode switching without mutating doc or Undo history
// ---------------------------------------------------------------------------------------------

test("createFastJustifyPlugin live-switches left / fast-justify / native-justify with zero doc or history mutation", () => {
  const bn = BlockNoteEditor.create({
    initialContent: [
      {
        type: "paragraph",
        content:
          "Dynamic line breaking evaluates every breakpoint in the paragraph simultaneously, trading tiny adjustments in inter-word stretch against gentle letter tracking.",
      },
    ],
  })
  let state = EditorState.create({
    doc: bn.prosemirrorState.doc,
    plugins: [history(), createFastJustifyPlugin({ initialMode: "left" })],
  })
  const initialDoc = state.doc
  const view = {
    get state() { return state },
    dispatch(tr) { state = state.apply(tr) },
  }

  assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(state).mode, "left")

  setFastJustifyMode(view, "fast-justify")
  assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(state).mode, "fast-justify")
  assert.ok(state.doc.eq(initialDoc), "fast-justify mode switch must not mutate state.doc")
  assert.equal(undo(state, view.dispatch), false, "mode switch must not create an Undo history entry")

  setFastJustifyMode(view, "native-justify")
  assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(state).mode, "native-justify")
  assert.ok(state.doc.eq(initialDoc), "native-justify mode switch must not mutate state.doc")

  setFastJustifyMode(view, "left")
  assert.equal(FAST_JUSTIFY_PLUGIN_KEY.getState(state).mode, "left")
  assert.ok(state.doc.eq(initialDoc))
})

// ---------------------------------------------------------------------------------------------
// 3. Demo structural formatter & realistic presets contract (readNoteFormatPlan + atomic Undo)
// ---------------------------------------------------------------------------------------------

async function loadDemoExports() {
  const bundled = await build({
    entryPoints: [resolve(root, "examples/demo.tsx")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    jsx: "automatic",
    plugins: [
      {
        name: "stub-css-and-ui",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: "empty-css" }))
          pluginBuild.onLoad({ filter: /.*/, namespace: "empty-css" }, () => ({ contents: "", loader: "js" }))
          pluginBuild.onResolve({ filter: /^(\.\.\/src\/(index|note-editor|voice-mode|browser-speech|local-voice-provider|voice-format)|@phil8-li\/open-|react|react-dom)/ }, args => ({
            path: args.path,
            namespace: "stub-pkg",
          }))
          pluginBuild.onLoad({ filter: /.*/, namespace: "stub-pkg" }, () => ({
            contents: `
              export default {};
              export const createRoot = () => ({ render() {} });
              export const Button = () => null;
              export const Moon = () => null;
              export const Play = () => null;
              export const RotateCcw = () => null;
              export const Sun = () => null;
              export const UploadCloudIcon = () => null;
              export const NoteEditor = () => null;
              export const startSiriWaveAnticipation = () => null;
              export const browserDictation = () => null;
              export const checkLocalVoiceServerHealth = async () => null;
              export const createLocalVoiceProvider = () => ({});
              export const formatVoiceTranscriptHeuristic = () => ({});
              export const shortVoiceModel = () => "";
              export const useCallback = value => value;
              export const useMemo = fn => fn();
              export const useEffect = () => {};
              export const useRef = () => ({ current: null });
              export const useState = v => [typeof v === "function" ? v() : v, () => {}];
              export const jsx = () => null;
              export const jsxs = () => null;
              export const Fragment = () => null;
            `,
            loader: "js",
          }))
        },
      },
    ],
  })
  const code = bundled.outputFiles[0].text
  const url = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`
  return await import(url)
}

const demoPromise = loadDemoExports()

function presetState(preset) {
  const bn = BlockNoteEditor.create({ initialContent: preset.blocks })
  return EditorState.create({ doc: bn.prosemirrorState.doc, plugins: [history()] })
}

function topLevelBlocks(doc) {
  const blocks = []
  doc.firstChild.forEach((child, offset) => blocks.push({ node: child, id: child.attrs.id, pos: 1 + offset }))
  return blocks
}

function textOf(node) {
  let text = ""
  node?.forEach(inline => { if (inline.isText) text += inline.text })
  return text
}

/** Mirrors NoteEditor: the heading (or short label line) right before the block. */
function precedingHeading(doc, blockId) {
  const blocks = topLevelBlocks(doc)
  const index = blocks.findIndex(entry => entry.id === blockId)
  const body = index > 0 ? blocks[index - 1].node.firstChild : null
  if (!body) return undefined
  const text = textOf(body).trim()
  if (body.type.name === "heading") return text
  if (body.type.name === "paragraph" && text && text.length <= 48 && !/[\r\n.!?。！？]/u.test(text)) return text
  return undefined
}

test("demo presets and draftStructure satisfy readNoteFormatPlan, build real hierarchy, are idempotent, and undo in 1 step", async () => {
  const demo = await demoPromise
  assert.equal(typeof demo.draftStructure, "function")
  assert.ok(Array.isArray(demo.INITIAL_NOTES))
  assert.equal(demo.INITIAL_NOTES.length, 4, "demo ships 4 presets (Editorial, Product review, EN+ZH, Voice)")

  const prosePresets = demo.INITIAL_NOTES.filter(note => Array.isArray(note.blocks) && note.blocks.length > 0)
  assert.equal(prosePresets.length, 3)

  for (const preset of prosePresets) {
    let state = presetState(preset)
    const rawDoc = state.doc
    const sources = readNoteFormatSources(noteFormatSources(rawDoc))
    const rawPlan = demo.draftStructure(sources, { scope: "note" })
    const validated = readNoteFormatPlan(rawPlan, sources)

    // Verify exact character preservation across every source block.
    validated.blocks.forEach((blk, idx) => {
      assert.equal(
        blk.segments.map(s => s.text).join(""),
        sources[idx].text,
        `${preset.id} block ${blk.id} must preserve 100% exact text`,
      )
    })

    // Verify real structural hierarchy: headings (H2 + H3), split paragraphs, numbered steps, bullets.
    const allSegments = validated.blocks.flatMap(b => b.segments)
    assert.ok(allSegments.some(s => s.kind === "heading" && s.level === 2), `${preset.id} must produce H2 headings`)
    assert.ok(allSegments.some(s => s.kind === "heading" && s.level === 3), `${preset.id} must produce H3 subsection headings`)
    assert.ok(allSegments.some(s => s.kind === "numberedListItem"), `${preset.id} must produce numberedListItem steps`)
    assert.ok(allSegments.some(s => s.kind === "bulletListItem"), `${preset.id} must produce bulletListItem items`)
    assert.ok(
      validated.blocks.some(b => b.segments.length >= 2 && b.segments.every(s => s.kind === "paragraph")),
      `${preset.id} must split dense prose wall into balanced paragraphs`,
    )

    // Apply via real ProseMirror transaction + closeHistory and verify 1-step Undo restores exact original doc.
    const tx = createNoteFormatTransaction(state, rawDoc, validated)
    assert.ok(tx, `${preset.id} must produce a non-null formatting transaction`)
    state = state.apply(tx)
    state = state.apply(closeHistory(state.tr))
    assert.ok(!state.doc.eq(rawDoc), `${preset.id} formatted doc must differ from raw`)

    // Idempotency: re-running draftStructure on the formatted doc produces zero further edits...
    const secondSources = readNoteFormatSources(noteFormatSources(state.doc))
    const secondPlan = readNoteFormatPlan(demo.draftStructure(secondSources), secondSources)
    const secondDoc = formatNoteDocument(state.doc, secondPlan, () => "unused-id")
    assert.ok(secondDoc.eq(state.doc), `${preset.id} second format pass must be idempotent`)
    // ...and the floating-pill detector agrees: nothing left to suggest.
    assert.deepEqual(detectFormatOpportunities(state.doc), [], `${preset.id} leaves zero pills after Format with AI`)

    // Single-step atomic Undo restores the exact original pre-format document.
    const undone = undo(state, tr => { state = state.apply(tr) })
    assert.equal(undone, true, `${preset.id} format must be undoable`)
    assert.ok(state.doc.eq(rawDoc), `${preset.id} single-step Undo must restore original raw document verbatim`)
  }
})

test("Product review ships an offline inline-SVG image block between its prose sections, kept by every format", async () => {
  const demo = await demoPromise
  const review = demo.INITIAL_NOTES.find(note => note.id === "product-review")
  const ids = review.blocks.map(block => block.id)
  const image = review.blocks.find(block => block.type === "image")
  assert.ok(image, "Product review must include an image block")
  assert.equal(ids.indexOf(image.id), ids.indexOf("pr-p1") + 1, "the image sits right after the first prose section")
  assert.equal(ids.indexOf("pr-h2"), ids.indexOf(image.id) + 1, "and right before the next section label")
  assert.match(image.props.url, /^data:image\/svg\+xml/u, "offline data URI, no network request")
  const svg = decodeURIComponent(image.props.url.slice(image.props.url.indexOf(",") + 1))
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*viewBox="0 0 640 300"/u)
  assert.doesNotMatch(svg, /<(?:script|image|use|foreignObject)\b|href=/u, "self-contained vector art only")
  assert.ok(image.props.caption.length > 20, "the caption doubles as the image's text alternative")

  // Rich content survives a whole-note format untouched (same node, same props).
  let state = presetState(review)
  const rawImage = topLevelBlocks(state.doc).find(entry => entry.id === image.id).node
  const sources = readNoteFormatSources(noteFormatSources(state.doc))
  const plan = readNoteFormatPlan(demo.draftStructure(sources, { scope: "note" }), sources)
  state = state.apply(createNoteFormatTransaction(state, state.doc, plan))
  const formattedImage = topLevelBlocks(state.doc).find(entry => entry.id === image.id)?.node
  assert.ok(formattedImage?.eq(rawImage), "the image block is identical after formatting")
})

test("floating pills: draftStructure formats exactly the pill's block as promised, in one Undo step, and the pill returns on Undo", async () => {
  const demo = await demoPromise
  const expectedKinds = {
    "ordinal-steps": segments => segments.some(s => s.kind === "numberedListItem"),
    "parallel-list": segments => segments.length >= 2 && segments.every(s => s.kind === "bulletListItem"),
    "dense-paragraph": segments => segments.length >= 2 && segments.every(s => s.kind === "paragraph"),
    "section-heading": segments => segments.length === 1 && segments[0].kind === "heading" && segments[0].level === 2,
  }
  const seenReasons = new Set()
  for (const preset of demo.INITIAL_NOTES.filter(note => note.blocks?.length)) {
    const base = presetState(preset)
    const opportunities = detectFormatOpportunities(base.doc)
    assert.ok(opportunities.length >= 4, `${preset.id} offers pills on its raw blocks`)
    for (const opportunity of opportunities) {
      seenReasons.add(opportunity.reason)
      let state = base
      const rawDoc = state.doc
      const sources = readNoteFormatSources(noteFormatSources(rawDoc, { blockIds: opportunity.blockIds }))
      assert.equal(sources.length, 1, `${preset.id}/${opportunity.blockId} pill sends one source`)
      const context = { scope: "block", reason: opportunity.reason, precedingHeading: precedingHeading(rawDoc, opportunity.blockId) }
      const plan = readNoteFormatPlan(demo.draftStructure(sources, context), sources)
      const segments = plan.blocks[0].segments
      assert.equal(segments.map(s => s.text).join(""), sources[0].text, `${opportunity.blockId} keeps every character`)
      assert.ok(expectedKinds[opportunity.reason](segments), `${preset.id}/${opportunity.blockId} honors "${opportunity.label}"`)

      const result = createScopedNoteFormatTransaction(state, rawDoc, opportunity.blockIds, plan)
      assert.ok(result, `${opportunity.blockId} produces a scoped transaction`)
      assert.deepEqual(result.sourceBlockIds, [opportunity.blockId])
      state = state.apply(result.transaction)
      state = state.apply(closeHistory(state.tr))

      // Only that block changed: every other top-level block (the image included) is the same node.
      const before = new Map(topLevelBlocks(rawDoc).map(entry => [entry.id, entry.node]))
      const resultIds = new Set(result.resultBlockIds)
      for (const entry of topLevelBlocks(state.doc)) {
        if (resultIds.has(entry.id)) continue
        assert.ok(before.get(entry.id)?.eq(entry.node), `${opportunity.blockId} must leave ${entry.id} untouched`)
      }
      // The pill vanishes because the block is now formatted...
      assert.ok(!detectFormatOpportunities(state.doc).some(o => o.blockId === opportunity.blockId), `${opportunity.blockId} pill vanishes`)
      // ...a second pass on the formatted block changes nothing...
      for (const id of result.resultBlockIds) {
        const again = readNoteFormatSources(noteFormatSources(state.doc, { blockIds: [id] }))
        if (!again.length) continue
        const againPlan = readNoteFormatPlan(demo.draftStructure(again, { scope: "selection" }), again)
        assert.equal(createScopedNoteFormatTransaction(state, state.doc, [id], againPlan), null, `${id} is idempotent`)
      }
      // ...and one Undo restores the raw block and brings the pill back.
      assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
      assert.ok(state.doc.eq(rawDoc), `${opportunity.blockId} single Undo restores the raw note`)
      assert.ok(detectFormatOpportunities(state.doc).some(o => o.blockId === opportunity.blockId), `${opportunity.blockId} pill returns`)
    }
  }
  assert.deepEqual([...seenReasons].sort(), ["dense-paragraph", "ordinal-steps", "parallel-list", "section-heading"])
})

test("selection Auto-format: one paragraph, a short heading line, and a partial fragment format in one Undo step", async () => {
  const demo = await demoPromise
  const review = demo.INITIAL_NOTES.find(note => note.id === "product-review")
  const base = presetState(review)
  const blocks = topLevelBlocks(base.doc)
  const range = id => {
    const entry = blocks.find(block => block.id === id)
    return { from: entry.pos + 2, to: entry.pos + 2 + entry.node.firstChild.content.size }
  }
  const formatSelection = (from, to) => {
    let state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, from, to)))
    const opportunity = detectSelectionFormatOpportunity(state)
    assert.ok(opportunity, "a text selection is formatable")
    const selection = noteSelectionFormatSources(state.doc, opportunity.from, opportunity.to)
    const sources = readNoteFormatSources(selection.sources)
    const context = selection.isPartialBlock
      ? { scope: "selection", partial: true }
      : { scope: "selection", precedingHeading: precedingHeading(state.doc, sources[0].id) }
    const plan = demo.draftStructure(sources, context)
    const result = createSelectionNoteFormatTransaction(state, state.doc, opportunity.from, opportunity.to, plan)
    assert.ok(result, "selection produces a transaction")
    const rawDoc = state.doc
    state = state.apply(result.transaction)
    assert.ok(state.selection.empty, "the selection collapses so the toolbar closes")
    const formatted = state
    assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
    assert.ok(state.doc.eq(rawDoc), "one Undo restores the selection's text")
    return { formatted, result, selection }
  }

  // A short heading line becomes an H2.
  const heading = formatSelection(range("pr-h2").from, range("pr-h2").to)
  const h2 = topLevelBlocks(heading.formatted.doc).find(entry => entry.id === "pr-h2").node.firstChild
  assert.equal(h2.type.name, "heading")
  assert.equal(h2.attrs.level, 2)

  // One dense paragraph splits into balanced paragraphs.
  const dense = formatSelection(range("pr-p1").from, range("pr-p1").to)
  assert.ok(dense.result.resultBlockIds.length >= 2)
  assert.ok(dense.result.resultBlockIds.every(id => topLevelBlocks(dense.formatted.doc).find(e => e.id === id).node.firstChild.type.name === "paragraph"))

  // A fully selected list-intent paragraph (after "Key findings") becomes bullets.
  const bullets = formatSelection(range("pr-bullets").from, range("pr-bullets").to)
  assert.ok(bullets.result.resultBlockIds.every(id => topLevelBlocks(bullets.formatted.doc).find(e => e.id === id).node.firstChild.type.name === "bulletListItem"))

  // A fragment (two middle sentences of pr-p1) becomes bullets between kept prefix and suffix paragraphs.
  const p1 = blocks.find(block => block.id === "pr-p1")
  const text = textOf(p1.node.firstChild)
  const start = text.indexOf("“Seeing")
  const end = text.indexOf("Remaining friction")
  const fragment = formatSelection(p1.pos + 2 + start, p1.pos + 2 + end)
  assert.equal(fragment.selection.isPartialBlock, true)
  const kinds = fragment.result.resultBlockIds.map(id => topLevelBlocks(fragment.formatted.doc).find(e => e.id === id).node.firstChild.type.name)
  assert.deepEqual(kinds, ["paragraph", "bulletListItem", "bulletListItem", "paragraph"])
  const rebuilt = fragment.result.resultBlockIds.map(id => textOf(topLevelBlocks(fragment.formatted.doc).find(e => e.id === id).node.firstChild)).join("")
  assert.equal(rebuilt, text, "prefix + formatted fragment + suffix keep every character")
})

// ---------------------------------------------------------------------------------------------
// 4. Source contracts: defaults, content-only wiring, pills, selection toolbar, demo, stylesheet
// ---------------------------------------------------------------------------------------------

test("NoteEditor, VoiceMode and the demo default to Siri Wave + Fast-justify and never pass canvasEl", async () => {
  const noteEditorSrc = await readFile(resolve(root, "src/note-editor.tsx"), "utf8")
  const voiceModeSrc = await readFile(resolve(root, "src/voice-mode.tsx"), "utf8")
  const demoSrc = await readFile(resolve(root, "examples/demo.tsx"), "utf8")

  assert.match(noteEditorSrc, /formatTransition = "siri-wave", textJustify = "fast-justify"/)
  assert.match(noteEditorSrc, /function FormatReview\(\{ blocks, theme, textJustify = "fast-justify"/)
  assert.match(voiceModeSrc, /formatTransition = "siri-wave", textJustify = "fast-justify"/)
  assert.match(voiceModeSrc, /labelledBy, textJustify = "fast-justify"/)
  assert.match(demoSrc, /useState<FormatTransitionStyle>\("siri-wave"\)/)
  assert.match(demoSrc, /useState<TextJustifyMode>\("fast-justify"\)/)

  for (const [name, src] of [["note-editor.tsx", noteEditorSrc], ["voice-mode.tsx", voiceModeSrc], ["demo.tsx", demoSrc]]) {
    assert.doesNotMatch(src, /canvasEl\s*[:=,]/, `${name} must never hand the editor container to a transition`)
    assert.doesNotMatch(src, /startSiriPondering\(|startWavesAnticipation\(|rasterizeSurfaceToCanvas\(/, `${name} uses no container-era API`)
  }
  assert.match(noteEditorSrc, /startSiriWaveAnticipation\(\{/)
  assert.match(voiceModeSrc, /startSiriWaveAnticipation\(\{/)
  assert.match(demoSrc, /startSiriWaveAnticipation\(\{/)

  // Three transition options, in order.
  const options = [...demoSrc.matchAll(/\{ value: "([\w-]+)", label: "([^"]+)" \}/g)].map(m => [m[1], m[2]])
  assert.deepEqual(options.slice(0, 3), [["siri-wave", "Siri Wave"], ["gemini", "Gemini"], ["blueprint", "Blueprint"]])
  assert.doesNotMatch(demoSrc, /value: "(?:siri|waves)"/)
})

test("fast-justify applies before first paint in EditorSession and FormatReview (layout effects, no history)", async () => {
  const src = await readFile(resolve(root, "src/note-editor.tsx"), "utf8")
  const sessionStart = src.indexOf("function EditorSession(")
  const reviewStart = src.indexOf("function FormatReview(")
  const session = src.slice(sessionStart, src.indexOf("\nfunction ", sessionStart + 10))
  const review = src.slice(reviewStart, src.indexOf("\n}\n", reviewStart))
  for (const [name, body] of [["EditorSession", session], ["FormatReview", review]]) {
    const effect = body.match(/useLayoutEffect\(\(\) => \{[\s\S]*?\}, \[editor, textJustify\]\)/)?.[0]
    assert.ok(effect, `${name} switches justification in a layout effect`)
    assert.match(effect, /FAST_JUSTIFY_PLUGIN_KEY\.getState\(view\.state\)\?\.mode/, `${name} skips redundant mode switches`)
    assert.match(effect, /refreshFastJustify\(view\)/, `${name} re-solves with real DOM metrics before paint`)
    assert.doesNotMatch(body, /useEffect\(\(\) => \{[^}]*setFastJustifyMode/, `${name} never switches modes after paint`)
  }
})

test("floating pills and the selection Auto-format button are wired as the v2 contract says", async () => {
  const src = await readFile(resolve(root, "src/note-editor.tsx"), "utf8")
  // Single AI suggestion: detector-driven, debounced 220ms, IME-safe, 600ms caret idle, immediate on structural change / Undo / Redo.
  assert.match(src, /detectFormatOpportunities\(doc\)/)
  assert.match(src, /const PILL_DETECT_DEBOUNCE_MS = 220/)
  assert.match(src, /const SUGGESTION_REST_SIZE = 24/)
  assert.match(src, /const SUGGESTION_CARET_IDLE_MS = 600/)
  assert.match(src, /const SUGGESTION_POINTER_MOVE_PX = 4/)
  assert.match(src, /getEditorView\(editor\)\?\.composing/)
  assert.match(src, /transaction\.getMeta\("history\$"\)/)
  assert.match(src, /addEventListener\("compositionend"/)
  assert.match(src, /new ResizeObserver\(relayout\)/)
  assert.match(src, /const PILL_DESKTOP_MIN_WIDTH = 768/)
  assert.match(src, /className="one-format-pills" role="region" aria-label="Formatting suggestions"/)
  assert.match(src, /className="one-block-format-pill"/)
  assert.match(src, /data-visible=\{shown \? "true" : "false"\}/)
  assert.match(src, /<SparklesIcon size=\{14\} \/>/)
  // Narrow columns fall back cleanly; busy swaps the sparkle for a same-size spinner.
  assert.match(src, /data-compact=\{slot\.compact \? "" : undefined\}/)
  assert.match(src, /busy \? <LoaderCircle size=\{14\} className="one-spin" \/>/)
  assert.match(src, /onMouseDown=\{event => event\.preventDefault\(\)\}/)
  assert.match(src, /createApprovedNoteFormat\(current\.state, snapshotDoc, result,\s+target\.kind === "block" \? \{ blockIds: target\.opportunity\.blockIds \}/)
  assert.match(src, /"Block formatted\. Use Undo to restore the previous text\."/)
  // Format toolbar button + Mod+Shift+Enter + Undo safety helper.
  assert.match(src, /AI_LABELS\.note/)
  assert.match(src, /NOTE_SHORTCUTS\.formatNote/)
  assert.match(src, /isFormatUndoEligible\(postFormatDocRef\.current/)
  // Scoped stage: only the changed blocks are hidden and cloned.
  assert.match(src, /stage\.setAttribute\("data-scope", "scoped"\)/)
  assert.match(src, /\.one-body\[data-format-scope\] > \.one-note-live \[data-node-type="blockOuter"\]\[data-id=/)
  // Selection toolbar (src/selection-toolbar.tsx, mounted explicitly): fixed catalog controls
  // with host controls, hairlines and Mod+Shift+F.
  assert.match(src, /formattingToolbar=\{false\}/)
  assert.match(src, /<NoteFormattingToolbarController onComment=\{onComment\} toolbarItems=\{toolbarItems\} \/>/)
  assert.match(src, /<NoteActionsContext\.Provider value=\{noteActions\}>/)
  const toolbar = await readFile(resolve(root, "src/selection-toolbar.tsx"), "utf8")
  assert.match(toolbar, /<FormattingToolbarController formattingToolbar=\{SelectionFormattingToolbar\} floatingUIOptions=\{floatingUIOptions\} \/>/)
  assert.match(toolbar, /className="one-toolbar-sep" aria-hidden="true"/)
  assert.match(toolbar, /aria-label=\{AI_LABELS\.selectionLong\}/)
  assert.match(toolbar, /data-slot="selection-auto-format"/)
  assert.match(toolbar, /<SparklesIcon size=\{NOTE_ICON_SIZE\} strokeWidth=\{NOTE_ICON_STROKE\} aria-hidden="true" \/>\s*<span>\{AI_LABELS\.selection\}<\/span>/)
  assert.match(toolbar, /api\.pointerDownSelection\(/)
  assert.match(toolbar, /api\.formatSelection\(/)
  assert.doesNotMatch(toolbar, /TextAlignButton|NestBlockButton|UnnestBlockButton/)
  assert.match(src, /key === "f" \|\| event\.code === "KeyF"/)
  assert.match(src, /createApprovedNoteFormat\(current\.state, snapshotDoc, result,[^;]+: \{ range: range! \}\)/)
  assert.match(src, /"Selection is already formatted\."/)
  assert.match(src, /"Selection formatted\. Use Undo to restore the previous text\."/)
})

test("src/editor.css imports siri-wave first, drops container rules, and styles pills + toolbar on ODS tokens", async () => {
  const editorCss = await readFile(resolve(root, "src/editor.css"), "utf8")
  const lines = editorCss.split(/\r?\n/)
  assert.equal(lines[0], '@import url("@blocknote/mantine/style.css");')
  assert.equal(lines[1], '@import url("./siri-wave-transition.css");')
  for (const sheet of [
    "./siri-wave-transition.css",
    "./blueprint-transition.css",
    "./siri-transition.css",
    "./gemini-transition.css",
    "./waves-transition.css",
    "./fast-justify.css",
    "./toolbar.css",
  ]) {
    assert.ok(editorCss.includes(`@import url("${sheet}");`), `editor.css must import ${sheet}`)
  }
  const parsed = postcss.parse(editorCss)
  const rules = []
  parsed.walkRules(rule => rules.push(rule))
  for (const rule of rules) {
    assert.doesNotMatch(rule.selector, /\.one-editor\s*>\s*\.one-(?:siri-aura|waves-layer)/, "container-level transition rules are gone")
    for (const banned of BANNED_CONTAINER_SELECTORS) {
      assert.ok(!rule.selector.split(/[\s,>+~]+/).includes(banned), `editor.css must not style ${banned}`)
    }
  }
  const decls = selector => {
    const out = {}
    for (const rule of rules.filter(r => r.selector === selector)) rule.walkDecls(d => { out[d.prop] = d.value })
    return out
  }
  const pill = decls(".one-block-format-pill")
  assert.equal(pill["border-radius"], "var(--one-radius-pill)")
  assert.equal(pill["block-size"], "24px")
  assert.equal(pill["max-inline-size"], "24px")
  assert.equal(pill.background, "transparent")
  assert.equal(pill.color, "var(--one-ink)")
  assert.equal(pill.border, "1px solid transparent")
  assert.equal(pill["box-shadow"], "none")
  assert.equal(pill["font-size"], "var(--one-text-ui)")
  assert.equal(pill.position, "absolute", "suggestion never takes part in layout (CLS 0)")
  assert.equal(decls(".one-format-pills").position, "absolute")
  assert.equal(decls(".one-block-format-pill:focus-visible").outline, "var(--one-focus-width) solid var(--one-focus-ring)")
  const expanded = decls('.one-block-format-pill:is(:hover, :focus-visible, [data-state="busy"]):not([data-visible="false"])')
  assert.equal(expanded["block-size"], "28px")
  assert.equal(expanded.background, "var(--popover)")
  assert.equal(expanded["border-color"], "var(--one-rule-strong)")
  assert.equal(decls(".one-toolbar")["border-block-end"], undefined, "top toolbar has no bottom hairline")
  // One weight in every state: no hover, focus, active or muted rule changes font-weight.
  for (const rule of rules.filter(r => r.selector.includes(".one-block-format-pill") && r.selector !== ".one-block-format-pill")) {
    rule.walkDecls("font-weight", () => assert.fail(`${rule.selector} must not change font-weight`))
  }
  const toolbarCss = await readFile(resolve(root, "src/toolbar.css"), "utf8")
  for (const selector of [".one-toolbar-sep", ".one-selection-format-btn", ".one-selection-bar"]) {
    assert.ok(toolbarCss.includes(selector))
    assert.ok(!editorCss.includes(selector), selector + " belongs only to toolbar.css")
  }
  assert.ok(rules.some(r => r.selector === '.one-format-stage[data-scope="scoped"]'))
})

test("Regressions F2, F3, F4, F7 & F8: note-editor hide opacity, document Escape settle, raster-free handoffs, demo favicon, and FormatReview optical hanging", async () => {
  const noteEditorSrc = await readFile(resolve(root, "src/note-editor.tsx"), "utf8")
  const voiceModeSrc = await readFile(resolve(root, "src/voice-mode.tsx"), "utf8")
  const demoSrc = await readFile(resolve(root, "examples/demo.tsx"), "utf8")
  const indexHtml = await readFile(resolve(root, "examples/index.html"), "utf8")

  // F2: live editor hide rules set opacity:0 alongside visibility:hidden so BlockNote ::before markers never bleed through.
  assert.match(noteEditorSrc, /\.one-body\[data-format-transition\] > \.one-note-live\{visibility:hidden;opacity:0\}/)
  assert.match(noteEditorSrc, /data-voice-landing[\s\S]{0,140}\{visibility:hidden;opacity:0\}/)
  assert.match(noteEditorSrc, /data-format-scope[\s\S]{0,160}\{visibility:hidden;opacity:0\}/)

  // F3: document-level capture keydown Escape settles active runs even when focus sits outside .one-editor / VoiceMode.
  assert.match(noteEditorSrc, /doc\.addEventListener\("keydown",\s*onDocumentKeyDown,\s*true\)/)
  assert.match(noteEditorSrc, /if\s*\(event\.key !== "Escape"\)\s*return/)
  assert.match(voiceModeSrc, /doc\.addEventListener\("keydown",\s*onDocumentKeyDown,\s*true\)/)
  assert.match(demoSrc, /if\s*\(e\.key === "Escape"\)\s*clearReplayAnticipation\(\)/)

  // F4: Replay and every run strip any captured raster from the handoff (Siri Wave never rasterizes).
  assert.match(noteEditorSrc, /replayHandoff[\s\S]{0,160}preCapturedRawCanvas:\s*null/)
  assert.match(noteEditorSrc, /sanitizedHandoff[\s\S]{0,160}preCapturedRawCanvas:\s*null/)

  // F7: examples/index.html declares an inline SVG data-URI favicon to prevent GET /favicon.ico 404.
  assert.match(indexHtml, /<link\s+rel="icon"[^>]*href="data:image\/svg\+xml,/)

  // F8: live editable NoteEditor preserves hangPunctuation: 0 while read-only FormatReview enables full optical hanging.
  const reviewIdx = noteEditorSrc.indexOf("function FormatReview(")
  assert.ok(reviewIdx > 0)
  const livePart = noteEditorSrc.slice(0, reviewIdx)
  const reviewPart = noteEditorSrc.slice(reviewIdx)
  assert.match(livePart, /createFastJustifyPlugin\(\{\s*initialMode:\s*textJustify,\s*options:\s*\{\s*hangPunctuation:\s*0\s*\}\s*\}\)/)
  assert.doesNotMatch(reviewPart, /hangPunctuation:\s*0/)
  assert.match(reviewPart, /createFastJustifyPlugin\(\{\s*initialMode:\s*textJustify\s*\}\)/)
})

test("first-jitter regression: note-editor premounts raw shields before view.dispatch and suppresses BlockNote CSS transitions", async () => {
  const noteEditorSrc = await readFile(resolve(root, "src/note-editor.tsx"), "utf8")
  const editorCss = await readFile(resolve(root, "src/editor.css"), "utf8")

  // Whole-note commit must premount the raw shield BEFORE calling view.dispatch(transaction).
  const wholeStart = noteEditorSrc.indexOf("const commitFormatWithTransition =")
  const wholeEnd = noteEditorSrc.indexOf("const commitScopedFormat =", wholeStart)
  const wholeBody = noteEditorSrc.slice(wholeStart, wholeEnd)
  const shieldIdx = wholeBody.indexOf("premountWholeFormatShield(")
  const dispatchIdx = wholeBody.indexOf("view.dispatch(transaction)")
  assert.ok(shieldIdx > 0 && dispatchIdx > 0, "both shield premount and dispatch exist")
  assert.ok(shieldIdx < dispatchIdx, "raw shield mounts before view.dispatch(transaction) so formatted live DOM never flashes")

  // Scoped commit (pill / selection) must premount its raw shield BEFORE view.dispatch(result.transaction).
  const scopedEnd = noteEditorSrc.indexOf("const request =", wholeEnd)
  const scopedBody = noteEditorSrc.slice(wholeEnd, scopedEnd)
  const scopedShieldIdx = scopedBody.indexOf("premountScopedFormatShield(")
  const scopedDispatchIdx = scopedBody.indexOf("view.dispatch(result.transaction)")
  assert.ok(scopedShieldIdx > 0 && scopedDispatchIdx > 0)
  assert.ok(scopedShieldIdx < scopedDispatchIdx, "scoped raw shield mounts before view.dispatch(result.transaction)")

  // BlockNote's 200ms font-size/margin CSS transitions are suppressed during format commits, and
  // overlay stages inherit antialiased font smoothing matching .bn-container.
  assert.match(editorCss, /\.one-body\[data-format-transition\] \.bn-block-content[\s\S]*transition:\s*none !important/)
  assert.match(editorCss, /\.one-format-stage\s*\{[^}]*-webkit-font-smoothing:\s*antialiased/)
  assert.match(noteEditorSrc, /WHOLE_TRANSITION_HIDE_CSS[\s\S]*transition:none!important/)
})

test("ASTRA-F2: Escape aborts in-flight whole-note and scoped format requests cleanly", async () => {
  const noteEditorSrc = await readFile(resolve(root, "src/note-editor.tsx"), "utf8")
  const keyboardSrc = await readFile(resolve(root, "src/keyboard.ts"), "utf8")

  const escIdx = noteEditorSrc.indexOf("const onDocumentKeyDown =")
  assert.ok(escIdx > 0)
  const escBlock = noteEditorSrc.slice(escIdx, escIdx + 950)
  assert.match(escBlock, /if \(scopedPending\.current\) \{[\s\S]*?scopedPending\.current\.abort\(\)/)
  assert.match(escBlock, /else if \(pending\.current\) \{[\s\S]*?pending\.current\.abort\(\)[\s\S]*?setPhase\(current => \(current\.kind === "requesting" \? \{ kind: "idle" \} : current\)\)/)
  assert.match(escBlock, /announce\("Formatting cancelled\."\)/)
  assert.match(noteEditorSrc, /if \(controller\.signal\.aborted \|\| pending\.current !== controller\) return false/)
  assert.match(keyboardSrc, /onCaptureEscape[\s\S]*cancelledFormatEvents\.add\(event\)/)
})
