import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"

import {
  SIRI_WAVE_BANNED_SELECTORS,
  SIRI_WAVE_BREATH_CYCLE_MS,
  SIRI_WAVE_DURATION_MS,
  SIRI_WAVE_FRINGE,
  SIRI_WAVE_LAYER_CLASS,
  SIRI_WAVE_PARAMS,
  SIRI_WAVE_PHASE_WINDOWS,
  SIRI_WAVE_REDUCED_MOTION_MS,
  SIRI_WAVE_REVERSE_DURATION_MS,
  SIRI_WAVE_SPECTRUM_DARK,
  SIRI_WAVE_SPECTRUM_LIGHT,
  SIRI_WAVE_SPECTRUM_LIGHT_OKLCH,
  combineSiriWavePressSignal,
  computeSiriWaveFront,
  computeSiriWavePhase,
  computeSiriWaveUnitFrame,
  computeSiriWaveUnitTiming,
  createSiriWavePressCalibration,
  detectSiriWaveTheme,
  disposeSiriWaveGlPool,
  runSiriWaveTransform,
  siriWaveCrestGain,
  siriWaveFrontSpeed,
  siriWaveTimeAtFront,
  startSiriWaveAnticipation,
  updateSiriWavePressCalibration,
} from "../dist/siri-wave-transition.js"

const root = fileURLToPath(new URL("../", import.meta.url))
const cssText = await readFile(resolve(root, "src/siri-wave-transition.css"), "utf8")
const tsSource = await readFile(resolve(root, "src/siri-wave-transition.ts"), "utf8")

// ---------------------------------------------------------------------------------------------
// Deterministic DOM double: exact per-character Range geometry, cloneNode, styles, events,
// and optional Canvas2D / WebGL2 contexts through `doc.contextProvider`.
// ---------------------------------------------------------------------------------------------

class MockNode {
  constructor(doc) {
    this.ownerDocument = doc
    this.parentNode = null
    this.childNodes = []
  }
  get isConnected() {
    for (let n = this; n; n = n.parentNode) if (n === this.ownerDocument.documentElement) return true
    return false
  }
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null
  }
  remove() {
    if (!this.parentNode) return
    const kids = this.parentNode.childNodes
    const i = kids.indexOf(this)
    if (i >= 0) kids.splice(i, 1)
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
  const m = /^([a-z0-9]*)((?:\.[\w-]+)*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i.exec(part.trim())
  if (!m) return false
  const [, tag, classes, attr, val] = m
  if (tag && el.tagName !== tag.toUpperCase()) return false
  if (classes) {
    const own = el.className.split(/\s+/)
    for (const cls of classes.split(".").filter(Boolean)) if (!own.includes(cls)) return false
  }
  if (attr) {
    const actual = el.getAttribute(attr)
    if (actual === null) return false
    if (val !== undefined && actual !== val) return false
  }
  return Boolean(tag || classes || attr)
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
    this.charW = 8
    this.computedStyle = {}
    this.width = 0
    this.height = 0
  }
  get className() {
    return this.getAttribute("class") ?? ""
  }
  get attributes() {
    return [...this.attrs].map(([name, value]) => ({ name, value }))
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
  get src() {
    return this.getAttribute("src") ?? ""
  }
  get currentSrc() {
    return this.src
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
    for (const k of kids) this.appendChild(typeof k === "string" ? new MockText(this.ownerDocument, k) : k)
  }
  removeChild(child) {
    child.remove()
    return child
  }
  contains(other) {
    for (let n = other; n; n = n.parentNode) if (n === this) return true
    return false
  }
  cloneNode(deep) {
    const copy = new MockElement(this.ownerDocument, this.tagName)
    for (const [k, v] of this.attrs) copy.attrs.set(k, v)
    if (this.hasStyle) copy.setAttribute("style", this.style.cssText)
    copy.rect = this.rect ? { ...this.rect } : null
    copy.computedStyle = { ...this.computedStyle }
    for (const key of ["complete", "naturalWidth", "naturalHeight"]) if (key in this) copy[key] = this[key]
    if (deep) for (const c of this.childNodes) copy.appendChild(c.cloneNode(true))
    return copy
  }
  descendants() {
    return this.children.flatMap(c => [c, ...c.descendants()])
  }
  querySelectorAll(selector) {
    return this.descendants().filter(el => selector.split(",").some(p => matchesPart(el, p)))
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
  dispatch(type, event = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, preventDefault() {}, ...event })
  }
  listenerCount() {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0)
  }
  getBoundingClientRect() {
    return rectOf(this.rect ?? { x: 0, y: 0, w: 0, h: 0 })
  }
  getContext(type, attrs) {
    if (this.tagName !== "CANVAS") return null
    return this.ownerDocument.contextProvider?.(type, this, attrs) ?? null
  }
}

/** Exact single-line geometry: each character of a text node advances its parent's `charW`. */
class MockRange {
  setStart(node, offset) {
    this.node = node
    this.start = offset
  }
  setEnd(_node, offset) {
    this.end = offset
  }
  getClientRects() {
    const owner = this.node?.parentElement
    if (!owner?.rect) return []
    const w = owner.charW
    return [rectOf({ x: owner.rect.x + this.start * w, y: owner.rect.y, w: (this.end - this.start) * w, h: owner.rect.h })]
  }
  getBoundingClientRect() {
    return this.getClientRects()[0] ?? rectOf({ x: 0, y: 0, w: 0, h: 0 })
  }
}

function makeMedia(matches) {
  return {
    matches,
    listeners: new Set(),
    addEventListener(_t, fn) { this.listeners.add(fn) },
    removeEventListener(_t, fn) { this.listeners.delete(fn) },
    fire() { for (const fn of [...this.listeners]) fn({ matches: this.matches }) },
  }
}

function createEnv({ reducedMotion = false, darkMedia = false, forcedColors = false, contextProvider = null } = {}) {
  const reducedMedia = makeMedia(reducedMotion)
  const darkColorMedia = makeMedia(darkMedia)
  const forcedMedia = makeMedia(forcedColors)
  const winListeners = new Map()
  const docListeners = new Map()
  const win = {
    matchMedia(q) {
      if (q.includes("prefers-reduced-motion")) return reducedMedia
      if (q.includes("prefers-color-scheme: dark")) return darkColorMedia
      if (q.includes("forced-colors")) return forcedMedia
      return makeMedia(false)
    },
    getComputedStyle(el, pseudo) {
      if (pseudo) return { getPropertyValue: prop => el.pseudoStyle?.[pseudo]?.[prop] ?? "" }
      return { getPropertyValue: prop => el.style.getPropertyValue(prop) || el.computedStyle[prop] || "" }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set())
      winListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn) },
    dispatch(type) { for (const fn of [...(winListeners.get(type) ?? [])]) fn({ type }) },
    listenerCount: () => [...winListeners.values()].reduce((n, s) => n + s.size, 0),
  }
  const doc = {
    defaultView: win,
    documentElement: null,
    contextProvider,
    createElement: tag => new MockElement(doc, tag),
    createRange: () => new MockRange(),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
    dispatch(type, event = {}) { for (const fn of [...(docListeners.get(type) ?? [])]) fn({ type, ...event }) },
    listenerCount: () => [...docListeners.values()].reduce((n, s) => n + s.size, 0),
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
    cancelFrame(id) { pending.delete(id) },
    advance(ms) {
      now += ms
      const batch = [...pending.values()]
      pending.clear()
      for (const cb of batch) cb(now)
    },
    run(totalMs, stepMs = 16) {
      const target = now + totalMs
      while (pending.size > 0 && now < target) this.advance(Math.min(stepMs, target - now))
    },
    get time() { return now },
    pendingCount: () => pending.size,
  }
}

// ---------------------------------------------------------------------------------------------
// Canvas2D and WebGL2 doubles (Tier 1)
// ---------------------------------------------------------------------------------------------

function createMock2D(canvas, log) {
  const ops = []
  log.canvases.push({ canvas, ops })
  const ctx = {
    canvas,
    font: "",
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    letterSpacing: "0px",
    fontKerning: "auto",
    lineCap: "butt",
    lineJoin: "miter",
    save: () => ops.push({ op: "save" }),
    restore: () => ops.push({ op: "restore" }),
    scale: (x, y) => ops.push({ op: "scale", x, y }),
    translate: (x, y) => ops.push({ op: "translate", x, y }),
    setTransform: (...m) => ops.push({ op: "setTransform", m }),
    clip: () => ops.push({ op: "clip" }),
    clearRect: (x, y, w, h) => ops.push({ op: "clearRect", x, y, w, h }),
    fillRect: (x, y, w, h) => ops.push({ op: "fillRect", x, y, w, h, fill: ctx.fillStyle }),
    fill: () => ops.push({ op: "fill", fill: ctx.fillStyle }),
    stroke: () => ops.push({ op: "stroke", stroke: ctx.strokeStyle, composite: ctx.globalCompositeOperation }),
    beginPath: () => ops.push({ op: "beginPath" }),
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: (x, y, r) => ops.push({ op: "arc", x, y, r }),
    fillText: (text, x, y) => ops.push({ op: "fillText", text, x, y, fill: ctx.fillStyle, font: ctx.font }),
    drawImage: (img, ...rest) => ops.push({ op: "drawImage", img, rest }),
    measureText: text => ({ width: String(text).length * 7, fontBoundingBoxAscent: 13, fontBoundingBoxDescent: 4 }),
    getImageData: () => {
      log.probes++
      if (log.taint) throw new Error("SecurityError")
      return { data: new Uint8ClampedArray(4), width: 1, height: 1 }
    },
  }
  return ctx
}

function createMockGL(log) {
  let seq = 1
  const obj = kind => {
    log.created[kind] = (log.created[kind] ?? 0) + 1
    return { kind, id: seq++ }
  }
  const del = (kind, o) => {
    if (!o || o.deleted) return
    o.deleted = true
    log.deleted[kind] = (log.deleted[kind] ?? 0) + 1
  }
  return {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_MIN_FILTER: 0x2801,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_NEAREST: 0x2701,
    generateMipmap: () => { log.mipmaps++ },
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TRIANGLES: 0x0004,
    BLEND: 0x0be2,
    COLOR_BUFFER_BIT: 0x4000,
    createShader: () => obj("shader"),
    shaderSource: (_s, src) => log.sources.push(src),
    compileShader: () => {},
    getShaderParameter: () => !log.failCompile,
    deleteShader: s => del("shader", s),
    createProgram: () => obj("program"),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => !log.failCompile,
    deleteProgram: p => del("program", p),
    useProgram: () => {},
    createTexture: () => obj("texture"),
    bindTexture: () => {},
    activeTexture: () => {},
    pixelStorei: (k, v) => log.pixelStore.push([k, v]),
    texParameteri: () => {},
    texImage2D: (...args) => log.uploads.push(args.length === 6 ? args[5] : "empty-1x1"),
    deleteTexture: t => del("texture", t),
    viewport: (...v) => { log.viewport = v },
    disable: cap => log.disabled.push(cap),
    enable: cap => log.enabled.push(cap),
    clearColor: (...c) => { log.clearColor = c },
    clear: () => { log.clears++ },
    drawArrays: (mode, first, count) => log.draws.push({ mode, first, count }),
    getUniformLocation: (_p, name) => ({ name }),
    uniform1i: (l, v) => log.uniforms.set(l.name, v),
    uniform1f: (l, v) => log.uniforms.set(l.name, v),
    uniform2f: (l, a, b) => log.uniforms.set(l.name, [a, b]),
    uniform1fv: (l, a) => log.uniforms.set(l.name, Array.from(a)),
    uniform3fv: (l, a) => log.uniforms.set(l.name, Array.from(a)),
    uniform4fv: (l, a) => log.uniforms.set(l.name, Array.from(a)),
    getExtension: name => (name === "WEBGL_lose_context" ? { loseContext: () => { log.lost = true } } : null),
  }
}

function createGpu({ failCompile = false, webgl2 = true, taint = false } = {}) {
  const log = {
    failCompile,
    taint,
    requests: [],
    probes: 0,
    mipmaps: 0,
    canvases: [],
    sources: [],
    pixelStore: [],
    uploads: [],
    draws: [],
    uniforms: new Map(),
    created: {},
    deleted: {},
    disabled: [],
    enabled: [],
    clearColor: null,
    clears: 0,
    viewport: null,
    lost: false,
  }
  const provider = (type, canvas, attrs) => {
    log.requests.push({ type, attrs })
    if (type === "2d") return createMock2D(canvas, log)
    if (type === "webgl2" && webgl2) {
      log.glCanvas = canvas
      return createMockGL(log)
    }
    return null
  }
  return { log, provider }
}

// ---------------------------------------------------------------------------------------------
// Fixture: raw paragraphs + figure → heading, bullet, numbered, checklist, quote + figure
// ---------------------------------------------------------------------------------------------

const IMG_SRC = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"

const RAW_LINES = [
  "The team will meet Thursday to review the deck and include finance numbers before review.",
  "Verify figures ahead of the deadline and track action items in checklist.",
  "Confirm alignment before sharing.",
]

const BLOCKS = [
  { id: "b1", type: "heading", level: 2, text: "Thursday Deck Review" },
  { id: "b2", type: "bulletListItem", text: "Include finance numbers before review." },
  { id: "b3", type: "numberedListItem", text: "Verify figures ahead of the deadline." },
  { id: "b4", type: "checkListItem", checked: true, text: "Track action items in checklist." },
  { id: "b5", type: "quote", text: "Confirm alignment before sharing." },
]

function textEl(doc, tag, text, rect, typo, attrs = {}) {
  const el = doc.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  el.rect = rect
  el.charW = typo.charW
  el.computedStyle = {
    display: "block",
    "font-family": "Inter, sans-serif",
    "font-size": `${typo.size}px`,
    "font-weight": typo.weight,
    "line-height": `${rect.h}px`,
    color: typo.color,
  }
  el.textContent = text
  return el
}

function imgEl(doc, rect) {
  const img = doc.createElement("img")
  img.setAttribute("src", IMG_SRC)
  img.rect = rect
  img.computedStyle = { "border-radius": "12px" }
  img.complete = true
  img.naturalWidth = 520
  img.naturalHeight = 240
  return img
}

function createFixture({ theme = "light", split = false, hiddenRaw = false, reducedMotion = false, withImage = true, stagePosition = "static", contextProvider = null, forcedColors = false } = {}) {
  const env = createEnv({ reducedMotion, contextProvider, forcedColors })
  const { doc } = env
  const ink = theme === "dark" ? "rgb(230, 230, 230)" : "rgb(29, 29, 31)"
  const app = doc.createElement("div")
  if (theme === "dark") app.setAttribute("class", "dark")
  app.computedStyle = { "background-color": theme === "dark" ? "rgb(15, 15, 15)" : "rgb(253, 252, 252)" }
  doc.documentElement.appendChild(app)

  const canvas = doc.createElement("section")
  canvas.setAttribute("class", "one-editor")
  canvas.setAttribute("style", "border-radius: 16px;")
  canvas.rect = { x: 0, y: 0, w: 720, h: 520 }
  app.appendChild(canvas)

  const stage = doc.createElement("div")
  stage.setAttribute("class", "one-format-stage")
  stage.rect = { x: 20, y: 40, w: split ? 680 : 640, h: 420 }
  stage.computedStyle = { position: stagePosition, color: ink }
  canvas.appendChild(stage)

  const raw = doc.createElement("div")
  raw.setAttribute("class", "one-format-raw")
  raw.setAttribute("style", "padding: 4px;")
  raw.rect = split ? { x: 20, y: 40, w: 320, h: 300 } : { x: 20, y: 40, w: 640, h: 300 }
  raw.computedStyle = { display: hiddenRaw ? "none" : "block", color: ink }
  if (hiddenRaw) raw.setAttribute("hidden", "")
  const body = { size: 16, weight: "400", color: ink, charW: split ? 3.4 : 6.8 }
  RAW_LINES.forEach((line, i) => {
    raw.appendChild(textEl(doc, "p", line, { x: raw.rect.x + 4, y: raw.rect.y + 4 + i * 28, w: raw.rect.w - 8, h: 22 }, body))
  })
  if (withImage) {
    const fig = doc.createElement("figure")
    fig.rect = { x: raw.rect.x, y: raw.rect.y + 100, w: raw.rect.w, h: 130 }
    fig.appendChild(imgEl(doc, { x: raw.rect.x + 40, y: raw.rect.y + 104, w: Math.min(240, raw.rect.w - 80), h: 110 }))
    raw.appendChild(fig)
  }
  stage.appendChild(raw)

  const formatted = doc.createElement("div")
  formatted.setAttribute("class", "one-format-formatted")
  formatted.rect = split ? { x: 360, y: 40, w: 340, h: 380 } : { x: 20, y: 40, w: 640, h: 380 }
  formatted.computedStyle = { display: "block", color: ink }
  const fx = formatted.rect.x + 28
  const fw = formatted.rect.w - 40
  const cw = split ? 3.6 : 7
  const heading = { size: 22, weight: "600", color: ink, charW: split ? 5 : 10 }
  const item = { size: 16, weight: "400", color: ink, charW: cw }
  formatted.appendChild(textEl(doc, "h2", BLOCKS[0].text, { x: formatted.rect.x, y: 44, w: fw, h: 30 }, heading,
    { "data-voice-block-id": "b1", "data-voice-block-type": "heading", "data-level": "2" }))
  const ul = doc.createElement("ul")
  ul.appendChild(textEl(doc, "li", BLOCKS[1].text, { x: fx, y: 84, w: fw, h: 22 }, item,
    { "data-voice-block-id": "b2", "data-voice-block-type": "bulletListItem" }))
  formatted.appendChild(ul)
  const ol = doc.createElement("ol")
  ol.appendChild(textEl(doc, "li", BLOCKS[2].text, { x: fx, y: 114, w: fw, h: 22 }, item,
    { "data-voice-block-id": "b3", "data-voice-block-type": "numberedListItem", "data-index": "1" }))
  formatted.appendChild(ol)
  formatted.appendChild(textEl(doc, "li", BLOCKS[3].text, { x: fx, y: 144, w: fw, h: 22 }, item,
    { "data-voice-block-id": "b4", "data-voice-block-type": "checkListItem", "data-checked": "true" }))
  formatted.appendChild(textEl(doc, "blockquote", BLOCKS[4].text, { x: fx, y: 174, w: fw, h: 22 }, item,
    { "data-voice-block-id": "b5", "data-voice-block-type": "quote" }))
  if (withImage) {
    const fig = doc.createElement("figure")
    fig.setAttribute("data-voice-block-id", "b6")
    fig.rect = { x: formatted.rect.x, y: 210, w: formatted.rect.w, h: 150 }
    fig.appendChild(imgEl(doc, { x: formatted.rect.x + 60, y: 214, w: Math.min(260, formatted.rect.w - 80), h: 120 }))
    formatted.appendChild(fig)
  }
  stage.appendChild(formatted)
  return { ...env, app, canvas, stage, raw, formatted, blocks: BLOCKS, rawText: RAW_LINES.join("\n") }
}

function snapshotTree(el) {
  return {
    tag: el.tagName,
    style: el.getAttribute("style"),
    attrs: Object.fromEntries([...el.attrs].sort()),
    kids: el.children.map(snapshotTree),
  }
}

/** Host state outside our layer: canvas, stage, raw and formatted subtrees (layer excluded). */
function snapshotHost(f) {
  const strip = node => ({ ...node, kids: node.kids.filter(k => !String(k.attrs.class ?? "").includes("one-sw-layer")).map(strip) })
  return strip(snapshotTree(f.canvas))
}

const layerOf = f => f.stage.querySelector(".one-sw-layer")

function run(f, extra = {}) {
  return runSiriWaveTransform({
    stageEl: f.stage,
    canvasEl: f.canvas,
    rawEl: f.raw,
    formattedEl: f.formatted,
    rawTranscript: f.rawText,
    formattedBlocks: f.blocks,
    ...extra,
  })
}

function bannedIn(el) {
  return SIRI_WAVE_BANNED_SELECTORS.flatMap(sel => el.querySelectorAll(sel))
}

const px = (el, prop) => parseFloat(el.style.getPropertyValue(prop)) || 0
const opacityOf = el => {
  const v = el.style.getPropertyValue("opacity")
  return v === "" ? 1 : parseFloat(v)
}
const translateOf = el => {
  const t = el.style.getPropertyValue("transform")
  const m = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(t) ?? /translate3d\((-?[\d.]+)(?:px)?, (-?[\d.]+)px/.exec(t)
  return m ? { x: parseFloat(m[1]), y: parseFloat(m[2]) } : { x: 0, y: 0 }
}
const linesOf = (layer, side) => layer.querySelectorAll(".one-sw-line").filter(l => !side || l.getAttribute("data-sw-side") === side)
const boxOfSprite = el => ({ x: px(el, "left"), y: px(el, "top") + translateOf(el).y, w: px(el, "width"), h: px(el, "height") })
const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))

// ---------------------------------------------------------------------------------------------
// 1. Constants, module isolation and stylesheet
// ---------------------------------------------------------------------------------------------

test("exports calm timings (980/680/160ms), Apple Intelligence spectra, micro-fringe and the banned container list", () => {
  assert.equal(SIRI_WAVE_DURATION_MS, 980)
  assert.equal(SIRI_WAVE_REVERSE_DURATION_MS, 680)
  assert.equal(SIRI_WAVE_REDUCED_MOTION_MS, 160)
  assert.equal(SIRI_WAVE_BREATH_CYCLE_MS, 1500)
  assert.equal(SIRI_WAVE_LAYER_CLASS, "one-sw-layer")
  assert.deepEqual([...SIRI_WAVE_SPECTRUM_DARK], ["#8D9FFF", "#AA6EEE", "#BC82F3", "#F5B9EA", "#FF6778", "#FFBA71"])
  assert.equal(SIRI_WAVE_SPECTRUM_LIGHT.length, 6)
  assert.ok(SIRI_WAVE_SPECTRUM_LIGHT_OKLCH.every(s => /^oklch\(0\.5\d? /.test(s)), "light stops sit at OKLCH L 0.50–0.59")
  assert.equal(SIRI_WAVE_FRINGE.cyan, "#46A0FF")
  assert.equal(SIRI_WAVE_FRINGE.magenta, "#E85A96")
  assert.ok(SIRI_WAVE_FRINGE.offsetPx <= 1, "micro-fringe stays at or under 1px")
  assert.deepEqual([...SIRI_WAVE_PHASE_WINDOWS.prepare], [0, 0.22], "luminous sweep window")
  assert.deepEqual([...SIRI_WAVE_PHASE_WINDOWS.active], [0.16, 0.78], "refractive crest swap window")
  assert.deepEqual([...SIRI_WAVE_PHASE_WINDOWS.settle], [0.72, 1], "iridescent ink settle window")
  // Calm, readable motion budget: <= 4px vertical settle, <= 3px refraction, <= 1.6px crest blur.
  assert.ok(SIRI_WAVE_PARAMS.pushPx <= 4)
  assert.ok(SIRI_WAVE_PARAMS.refractPx <= 3)
  assert.ok(SIRI_WAVE_PARAMS.blurPx <= 1.6)
  assert.equal(SIRI_WAVE_PARAMS.richPop, 0, "rich elements never pop")
  for (const sel of [".one-siri-aura", ".one-siri-aura-edge", ".one-siri-aura-halo", ".one-siri-mist-band", ".one-waves-fallback-rim"]) {
    assert.ok(SIRI_WAVE_BANNED_SELECTORS.includes(sel))
  }
})

test("light spectrum stays paper-safe: every stop >= 4.3:1 on #fdfcfc", () => {
  const lin = c => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  const lum = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) }
  const paper = lum("#FDFCFC")
  for (const hex of SIRI_WAVE_SPECTRUM_LIGHT) {
    const ratio = (paper + 0.05) / (lum(hex) + 0.05)
    assert.ok(ratio >= 4.3, `${hex} contrast ${ratio.toFixed(2)}`)
  }
})

test("siri-wave-transition imports only ./content-transform.ts and never builds container effects", () => {
  const imports = [...tsSource.matchAll(/from\s+["']([^"']+)["']/g)].map(m => m[1])
  assert.deepEqual([...new Set(imports)], ["./content-transform.ts"])
  assert.doesNotMatch(tsSource, /@phil8-li\/open-(design-system|icon-library)/)
  for (const sel of SIRI_WAVE_BANNED_SELECTORS) {
    assert.ok(!tsSource.includes(`"${sel.slice(1)}"`), `engine never creates ${sel}`)
  }
  // The shader is content-alpha masked and has no rim, perimeter or band term.
  const frag = /const FRAG_SRC = `([\s\S]*?)`/.exec(tsSource)[1]
  assert.match(frag, /#version 300 es/)
  assert.match(frag, /float contentAlpha = max\(src\.a, dst\.a\);/)
  assert.match(frag, /outColor = vec4\(0\.0, 0\.0, 0\.0, 0\.0\);/)
  // In-place swap: the source dissolves and the formatted content emerges through a thin mist (no double exposure).
  assert.match(frag, /vec4 col = src \* dissolve \+ dst \* emerge;/)
  assert.match(frag, /float dissolve = min\(1\.0 - smoothstep\(-uCw, uEmergeLead \* uCw, x\), 1\.0 - uDone\);/)
  assert.match(frag, /float m = max\(smoothstep\(-uCw, uCw, x\), uDone\);/)
  assert.doesNotMatch(frag, /rim|perimeter|edgeSDF|lump|hairline|uFloor/i)
})

test("stylesheet is content-only, glyph-clipped, guarded, and survives Tailwind + esbuild", async () => {
  for (const sel of SIRI_WAVE_BANNED_SELECTORS) assert.ok(!cssText.includes(sel), `CSS must not style ${sel}`)
  assert.match(cssText, /background-clip:\s*text/)
  assert.match(cssText, /-webkit-text-fill-color:\s*transparent/)
  for (const hex of SIRI_WAVE_SPECTRUM_DARK) assert.ok(cssText.toLowerCase().includes(hex.toLowerCase()), `dark stop ${hex}`)
  assert.match(cssText, /oklch\(0\.52 0\.16 277\)/)
  assert.match(cssText, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(cssText, /@media\s*\(forced-colors:\s*active\)/)
  const layerRule = /\.one-sw-layer\s*\{([^}]*)\}/.exec(cssText)[1]
  assert.match(layerRule, /background:\s*none/)
  assert.match(layerRule, /box-shadow:\s*none/)
  const glRule = /\.one-sw-gl\s*\{([^}]*)\}/.exec(cssText)[1]
  assert.match(glRule, /background:\s*none/)
  assert.match(glRule, /pointer-events:\s*none/)
  assert.doesNotMatch(cssText, /\.one-sw-(word|line)\s*\{[^}]*transform-origin/, "lines and words never scale")
  const processed = (await postcss([tailwind({ base: root, optimize: false })]).process(cssText, {
    from: resolve(root, "src/siri-wave-transition.css"),
  })).css
  const bundled = (await build({
    stdin: { contents: processed, loader: "css", resolveDir: resolve(root, "src") },
    bundle: true,
    write: false,
    logLevel: "silent",
  })).outputFiles[0].text
  for (const sel of [".one-sw-layer", ".one-sw-word", ".one-sw-line", ".one-sw-irid", ".one-sw-gl"]) assert.ok(bundled.includes(sel), sel)
})

// ---------------------------------------------------------------------------------------------
// 2. Pure single-SDF wavefront math
// ---------------------------------------------------------------------------------------------

test("wavefront waits for the luminous sweep, then crosses calmly (no rushed start), and inverts exactly", () => {
  const P = SIRI_WAVE_PARAMS
  assert.equal(computeSiriWaveFront(0), P.frontStart)
  assert.equal(computeSiriWaveFront(0.1), P.frontStart, "parked during the luminous sweep")
  assert.ok(Math.abs(computeSiriWaveFront(0.78) - (P.frontStart + P.frontRange)) < 1e-9, "sweep ends at 0.78")
  assert.ok(Math.abs(computeSiriWaveFront(1) - 1.14) < 1e-9)
  let prev = -Infinity
  for (let t = 0; t <= 1.0001; t += 0.01) {
    const s = computeSiriWaveFront(t)
    assert.ok(s >= prev - 1e-12, "front is monotonic")
    prev = s
  }
  // Calm sweep: the fastest stretch is at most ~3x the slowest moving stretch (no 580ms blink).
  const step = t => computeSiriWaveFront(t + 0.031) - computeSiriWaveFront(t)
  const steps = []
  for (let t = 0.16; t < 0.749; t += 0.031) steps.push(step(t))
  assert.ok(Math.max(...steps) / Math.min(...steps) < 3.2, `speed ratio ${(Math.max(...steps) / Math.min(...steps)).toFixed(2)}`)
  // Content (0 → 1) takes over 380ms of the 980ms run at the usual press.
  const span = (siriWaveTimeAtFront(1) - siriWaveTimeAtFront(0)) * SIRI_WAVE_DURATION_MS
  assert.ok(span > 380 && span < 520, `content crossing ${span.toFixed(0)}ms`)
  for (const s of [0, 0.25, 0.5, 0.9, 1]) {
    const t = siriWaveTimeAtFront(s)
    assert.ok(Math.abs(computeSiriWaveFront(t) - s) < 1e-9, `inverse at s=${s}`)
  }
  assert.ok(Math.abs(siriWaveFrontSpeed(0) - 0.94) < 1e-9)
  assert.ok(Math.abs(siriWaveFrontSpeed(1) - 1.06) < 1e-9)
  assert.ok(siriWaveTimeAtFront(0.5, siriWaveFrontSpeed(1)) < siriWaveTimeAtFront(0.5, siriWaveFrontSpeed(0)))
  assert.ok(siriWaveCrestGain(0.5, 1) > siriWaveCrestGain(0.5, 0), "handoff makes the crest richer")
})

test("unit frame is the pure source at t=0 and the pure formatted ink by 0.95", () => {
  for (const s of [0, 0.3, 0.7, 1]) {
    const f0 = computeSiriWaveUnitFrame(s, 0, { crestWidth: 0.1 })
    assert.equal(f0.morph, 0)
    assert.equal(f0.dissolve, 1, "source fully visible")
    assert.equal(f0.emerge, 0, "formatted hidden")
    assert.equal(f0.lens, 0)
    assert.equal(f0.blurPx, 0)
    assert.equal(f0.fringe, 0)
    assert.equal(f0.wake, 0)
    assert.equal(f0.glow, 0, "frame 0 is pixel-identical to the source")
    assert.equal(f0.magnify, 1)
    for (const k of [0.94, 1.06]) {
      const late = computeSiriWaveUnitFrame(s, SIRI_WAVE_PARAMS.coolEnd, { speed: k, crestWidth: 0.14 })
      assert.equal(late.morph, 1, "swapped in place")
      assert.equal(late.emerge, 1)
      assert.equal(late.dissolve, 0)
      assert.equal(late.pushPx, 0, "settled at rest")
      assert.equal(late.wake, 0, "iridescence cooled to ink")
      assert.equal(late.glow, 0)
      assert.equal(late.fringe, 0)
      assert.equal(late.blurPx, 0)
    }
  }
})

test("crest swaps in place: morph 0.5 at d=0, blur <= 1.6px, asymmetric lens, <= 4px vertical settle only", () => {
  const cw = 0.1
  const s = 0.5
  const timing = computeSiriWaveUnitTiming(s, 1, cw)
  const at = computeSiriWaveUnitFrame(s, timing.tCrest, { crestWidth: cw })
  assert.ok(Math.abs(at.d) < 1e-9)
  assert.ok(Math.abs(at.morph - 0.5) < 1e-9, "mix(src, dst, smoothstep(-crest, crest, -d)) is half-way at the crest")
  assert.ok(at.crest > 0.99 && at.lens > 0.99)
  assert.ok(at.blurPx > 1.5 && at.blurPx <= 1.6, `blur ${at.blurPx}`)
  assert.ok(at.fringe > 0.9)
  assert.equal(at.swapped, true)
  assert.ok(Math.abs(at.emerge - at.dissolve) < 1e-9 && at.emerge < 0.4, "a soft mist crossing, never both fully visible")
  const ahead = computeSiriWaveUnitFrame(s, siriWaveTimeAtFront(s - 0.08), { crestWidth: cw })
  const behind = computeSiriWaveUnitFrame(s, siriWaveTimeAtFront(s + 0.08), { crestWidth: cw })
  assert.ok(behind.lens > ahead.lens * 1.5, `trailing ${behind.lens} vs leading ${ahead.lens}`)
  assert.equal(ahead.wake, 0, "no tint on the formatted side before it emerges")
  assert.ok(behind.wake > 0.5, "formatted glyphs emerge iridescent")
  // Vertical settle only, monotonic, never negative, never more than 4px.
  let prevPush = Infinity
  let prevMorph = -Infinity
  for (let t = 0; t <= 1.0001; t += 0.01) {
    const f = computeSiriWaveUnitFrame(s, t, { crestWidth: cw })
    assert.ok(f.pushPx >= 0 && f.pushPx <= 4)
    assert.ok(f.pushPx <= prevPush + 1e-9, "settle only rises into place")
    assert.ok(f.morph >= prevMorph - 1e-9, "the swap never reverses")
    prevPush = f.pushPx
    prevMorph = f.morph
  }
})

test("line timings run top-to-bottom: each line swaps and settles over a calm 120–560ms and lands by 0.9", () => {
  let prevCrest = -Infinity
  for (let s = 0; s <= 1.0001; s += 0.1) {
    const tm = computeSiriWaveUnitTiming(s, siriWaveFrontSpeed(0.5), 0.1)
    const ms = (tm.tSettle - tm.tLaunch) * SIRI_WAVE_DURATION_MS
    assert.ok(ms >= 120 && ms <= 560, `line swap ${ms.toFixed(0)}ms at s=${s.toFixed(1)}`)
    assert.ok(tm.tLaunch >= SIRI_WAVE_PARAMS.frontDelay - 1e-9, "the crest starts after the luminous sweep")
    assert.ok(tm.tSettle <= 0.9 + 1e-9)
    assert.ok(tm.tCrest > prevCrest, "reading order")
    prevCrest = tm.tCrest
  }
})

test("computeSiriWavePhase walks prepare -> active -> reveal -> settle -> done", () => {
  assert.equal(computeSiriWavePhase(0).phase, "prepare")
  assert.equal(computeSiriWavePhase(980 * 0.1).phase, "prepare")
  assert.equal(computeSiriWavePhase(980 * 0.2).phase, "active")
  assert.equal(computeSiriWavePhase(980 * 0.5).phase, "reveal")
  assert.equal(computeSiriWavePhase(980 * 0.8).phase, "settle")
  assert.equal(computeSiriWavePhase(980).phase, "done")
  assert.equal(computeSiriWavePhase(10, 0).phase, "done")
  assert.equal(computeSiriWavePhase(980 * 0.11).prepare, 0.5)
})

test("press calibration learns clean taps only and fuses force, radius and length monotonically", () => {
  const cal = createSiriWavePressCalibration()
  const usual = combineSiriWavePressSignal({ lengthSec: 0.11 }, cal)
  assert.ok(Math.abs(usual - 0.5) < 0.02)
  assert.ok(combineSiriWavePressSignal({ lengthSec: 0.025 }, cal) < usual)
  assert.ok(combineSiriWavePressSignal({ lengthSec: 0.45 }, cal) > usual)
  assert.ok(combineSiriWavePressSignal({ lengthSec: 0.11, force: 0.85 }, cal) > usual)
  assert.ok(combineSiriWavePressSignal({ lengthSec: 0.11, radiusPt: 42 }, cal) > usual)
  assert.equal(updateSiriWavePressCalibration(cal, 0.01).lengthCount, 0)
  assert.equal(updateSiriWavePressCalibration(cal, 1.2).lengthCount, 0)
  const learned = updateSiriWavePressCalibration(cal, 0.22, 34)
  assert.equal(learned.lengthCount, 1)
  assert.equal(learned.radiusCount, 1)
  assert.ok(learned.lengthMean > cal.lengthMean)
})

test("detectSiriWaveTheme resolves override, ancestor markers, luminance and media", () => {
  const env = createEnv({ darkMedia: true })
  const outer = env.doc.createElement("div")
  const inner = env.doc.createElement("div")
  outer.appendChild(inner)
  env.doc.documentElement.appendChild(outer)
  assert.equal(detectSiriWaveTheme(inner, "light"), "light")
  outer.setAttribute("class", "dark")
  assert.equal(detectSiriWaveTheme(inner), "dark")
  outer.removeAttribute("class")
  inner.setAttribute("data-theme", "light")
  assert.equal(detectSiriWaveTheme(inner), "light")
  inner.removeAttribute("data-theme")
  outer.computedStyle = { "background-color": "rgb(253, 252, 252)" }
  assert.equal(detectSiriWaveTheme(inner), "light")
  outer.computedStyle = { "background-color": "#0f0f0f" }
  assert.equal(detectSiriWaveTheme(inner), "dark")
  outer.computedStyle = {}
  assert.equal(detectSiriWaveTheme(inner), "dark", "falls back to prefers-color-scheme")
  env.darkColorMedia.matches = false
  assert.equal(detectSiriWaveTheme(inner), "light")
})

// ---------------------------------------------------------------------------------------------
// 3. Tier 2 (DOM): calm in-place per-line choreography
// ---------------------------------------------------------------------------------------------

test("DOM tier forward run: in-place line dissolve → materialize, glyph-clipped iridescence, zero container effects, zero residue", async () => {
  const f = createFixture({ theme: "light" })
  const before = snapshotHost(f)
  const canvasKidsBefore = f.canvas.childNodes.length
  const scheduler = createScheduler()
  const phases = []
  let completed = 0
  const handle = run(f, {
    scheduler,
    origin: { x: 600, y: 20, width: 96, height: 32 },
    onPhaseChange: p => phases.push(p),
    onComplete: () => { completed++ },
  })
  assert.equal(handle.durationMs, 980)
  assert.equal(handle.renderer, "dom")
  assert.deepEqual(phases, ["prepare"], "prepare fires on frame 0")

  const layer = layerOf(f)
  assert.ok(layer, "layer mounts inside stageEl")
  assert.equal(layer.parentNode, f.stage)
  assert.equal(layer.getAttribute("aria-hidden"), "true")
  assert.equal(layer.getAttribute("inert"), "")
  assert.equal(layer.getAttribute("data-sw-theme"), "light")
  assert.equal(layer.getAttribute("data-sw-renderer"), "dom")
  for (const prop of ["background", "background-color", "background-image", "border", "box-shadow", "filter", "backdrop-filter"]) {
    assert.equal(layer.style.getPropertyValue(prop), "", `layer paints no ${prop}`)
  }
  assert.equal(f.formatted.style.getPropertyValue("opacity"), "0", "real formatted content waits underneath")
  assert.equal(f.raw.style.getPropertyValue("opacity"), "0", "stacked raw content hands over to its in-place copies")
  assert.equal(layer.querySelectorAll("canvas").length, 0, "the DOM tier mounts no canvas")

  const source = linesOf(layer, "source")
  const target = linesOf(layer, "target")
  assert.equal(source.length, 3, "one sprite per raw line")
  assert.ok(target.length >= 5, `one sprite per formatted line (${target.length})`)
  const kinds = new Set(layer.querySelectorAll(".one-sw-marker").map(m => m.getAttribute("data-sw-kind")))
  for (const kind of ["bullet", "number", "checkbox", "quote-rail"]) assert.ok(kinds.has(kind), `marker ${kind}`)
  const rich = layer.querySelectorAll(".one-sw-rich")
  assert.deepEqual(rich.map(r => r.getAttribute("data-sw-side")).sort(), ["source", "target"], "the figure crossfades in place")

  // In place: every source word sits exactly on its raw glyphs, every formatted word on its final glyphs.
  const thursdaySrc = source[0].querySelectorAll(".one-sw-word").find(w => w.getAttribute("data-sw-text") === "Thursday")
  const rawLine = f.raw.children[0]
  assert.ok(thursdaySrc)
  assert.equal(px(source[0], "left") + px(thursdaySrc, "left"), rawLine.rect.x + "The team will meet ".length * 6.8 - f.stage.rect.x)
  assert.equal(px(source[0], "top") + px(thursdaySrc, "top"), rawLine.rect.y - f.stage.rect.y)
  const headingLine = target.find(l => l.querySelectorAll(".one-sw-word").some(w => w.getAttribute("data-sw-text") === "Review" && w.style.getPropertyValue("font-size") === "22px"))
  assert.ok(headingLine, "heading line materializes in place")
  assert.equal(headingLine.querySelectorAll(".one-sw-word")[0].style.getPropertyValue("font-weight"), "600", "formatted typography from the first frame")
  for (const l of source) assert.equal(opacityOf(l), 1)
  for (const l of target) assert.equal(opacityOf(l), 0)

  const restPos = new Map([...source, ...target, ...rich].map(el => [el, { left: el.style.getPropertyValue("left"), top: el.style.getPropertyValue("top") }]))
  const wordPos = new Map(layer.querySelectorAll(".one-sw-word").map(w => [w, `${w.style.getPropertyValue("left")}|${w.style.getPropertyValue("top")}`]))
  let sawSourceGlow = false
  let sawTargetWake = false
  let sawBlur = false
  let sawFringe = false
  let sawSheen = false
  let maxSettle = 0
  let maxCrossOpacity = 0
  for (let i = 0; i < 80 && scheduler.pendingCount() > 0; i++) {
    scheduler.advance(16)
    assert.equal(bannedIn(f.app).length, 0, "no banned container node at any frame")
    assert.equal(f.canvas.childNodes.length, canvasKidsBefore, "canvasEl gains no children")
    assert.equal(f.canvas.getAttribute("style"), "border-radius: 16px;", "canvasEl style untouched")
    for (const el of layer.descendants()) {
      const bgImage = el.style.getPropertyValue("background-image")
      if (bgImage) {
        const clipped = el.style.getPropertyValue("background-clip") === "text"
        const sheen = el.className.includes("one-sw-rich-sheen")
        assert.ok(clipped || sheen, `background-image only inside glyphs or a rich silhouette (${el.className})`)
      }
      if (el.style.getPropertyValue("background-color")) {
        assert.ok(el.className.includes("one-sw-marker"), "only markers fill their own silhouette")
      }
      const transform = el.style.getPropertyValue("transform")
      if (transform && transform !== "none") {
        assert.match(transform, /^translate3d\(0, [\d.]+px, 0\)$/, `vertical-only settle (${el.className}: ${transform})`)
        assert.ok(translateOf(el).y <= 4 + 1e-9, "settle never exceeds 4px")
        maxSettle = Math.max(maxSettle, translateOf(el).y)
      }
    }
    // Text never flies: sprites and words keep their laid-out boxes on every frame.
    for (const [el, pos] of restPos) {
      assert.equal(el.style.getPropertyValue("left"), pos.left)
      assert.equal(el.style.getPropertyValue("top"), pos.top)
    }
    for (const [w, pos] of wordPos) assert.equal(`${w.style.getPropertyValue("left")}|${w.style.getPropertyValue("top")}`, pos)
    for (const l of [...source, ...target]) {
      const m = /blur\(([\d.]+)px\)/.exec(l.style.getPropertyValue("filter"))
      if (m) {
        sawBlur = true
        assert.ok(parseFloat(m[1]) <= SIRI_WAVE_PARAMS.blurPx + SIRI_WAVE_PARAMS.dissolveBlurPx + 1e-9, `line softness ${m[1]}px`)
      }
      const iridOp = parseFloat(l.querySelector(".one-sw-irid-layer").style.getPropertyValue("opacity")) || 0
      if (iridOp > 0.05 && l.getAttribute("data-sw-side") === "source") sawSourceGlow = true
      if (iridOp > 0.05 && l.getAttribute("data-sw-side") === "target") sawTargetWake = true
      const shadow = l.style.getPropertyValue("text-shadow")
      if (shadow && shadow !== "none") {
        sawFringe = true
        assert.match(shadow, /^0 -?[\d.]+px 0 rgba\(70, 160, 255, [\d.]+\), 0 -?[\d.]+px 0 rgba\(232, 90, 150, [\d.]+\)$/, "vertical micro-fringe only")
        for (const v of shadow.match(/-?[\d.]+px/g)) assert.ok(Math.abs(parseFloat(v)) <= 1 + 1e-9, `fringe offset ${v}`)
      }
    }
    // A clean handoff: an outgoing line and the incoming line laid over it are never both solid.
    for (const s of source) {
      for (const t of target) {
        const a = boxOfSprite(s)
        const b = boxOfSprite(t)
        if (overlapArea(a, b) > 0.4 * Math.min(a.w * a.h, b.w * b.h)) maxCrossOpacity = Math.max(maxCrossOpacity, Math.min(opacityOf(s), opacityOf(t)))
      }
    }
    for (const r of rich) {
      const sheen = r.querySelector(".one-sw-rich-sheen")
      const op = parseFloat(sheen.style.getPropertyValue("opacity")) || 0
      if (op > 0.02) {
        sawSheen = true
        assert.ok(op <= SIRI_WAVE_PARAMS.sheenLight + 1e-9, "light sheen cap")
      }
      assert.ok(!/scale/.test(r.style.getPropertyValue("transform")), "rich elements never scale")
    }
    if (scheduler.time === 880) {
      // t ≈ 0.9: the formatted lines stand crisp at their exact layout, cooled to ink.
      for (const l of target) {
        assert.equal(opacityOf(l), 1)
        assert.equal(l.style.getPropertyValue("transform"), "none")
        assert.equal(l.style.getPropertyValue("filter"), "none")
        assert.equal(l.style.getPropertyValue("text-shadow"), "none")
        assert.ok((parseFloat(l.querySelector(".one-sw-irid-layer").style.getPropertyValue("opacity")) || 0) < 0.12, "nearly cooled to ink")
        for (const w of l.querySelectorAll(".one-sw-word")) assert.match(w.style.getPropertyValue("color"), /^var\(--foreground/)
      }
      for (const l of source) assert.equal(opacityOf(l), 0)
      assert.equal(f.formatted.style.getPropertyValue("opacity"), "", "formatted content is back under the fading layer")
    }
  }
  assert.ok(sawSourceGlow, "luminous sweep lit the source glyphs")
  assert.ok(sawTargetWake, "formatted glyphs emerged iridescent")
  assert.ok(sawBlur, "crest softness appeared")
  assert.ok(sawFringe, "chromatic micro-fringe appeared at the crest")
  assert.ok(sawSheen, "element-clipped sheen crossed the image")
  assert.ok(maxSettle > 1 && maxSettle <= 4, `gentle vertical settle peaked at ${maxSettle}px`)
  assert.ok(maxCrossOpacity <= 0.5, `overlapping old and new lines never both solid (${maxCrossOpacity})`)

  const targetRich = rich.find(r => r.getAttribute("data-sw-side") === "target")
  const sheen = targetRich.querySelector(".one-sw-rich-sheen")
  assert.equal(targetRich.style.getPropertyValue("overflow"), "hidden")
  assert.equal(sheen.style.getPropertyValue("border-radius"), "12px", "sheen wears the media radius")
  assert.equal(sheen.style.getPropertyValue("width"), "260px", "sheen hugs the image, not the figure whitespace")
  assert.equal(sheen.style.getPropertyValue("left"), "60px")
  assert.ok(targetRich.querySelector("img"), "rich clone mounted inside its clipped wrapper")

  assert.equal(await handle.finished, "completed")
  assert.deepEqual(phases, ["prepare", "active", "reveal", "settle", "done"])
  assert.equal(completed, 1)
  assert.equal(layerOf(f), null)
  assert.equal(scheduler.pendingCount(), 0)
  assert.deepEqual(snapshotHost(f), before, "zero residual inline styles or attributes")
  assert.equal(f.stage.listenerCount(), 0)
  assert.equal(f.doc.listenerCount(), 0)
  assert.equal(f.win.listenerCount(), 0)
})

test("lines swap strictly top-to-bottom and words on one line never touch", async () => {
  const f = createFixture({ theme: "light" })
  const s = createScheduler()
  run(f, { scheduler: s, origin: { x: 600, y: 20 } })
  const layer = layerOf(f)
  const target = linesOf(layer, "target").sort((a, b) => px(a, "top") - px(b, "top"))
  const firstVisibleAt = new Map()
  for (let i = 0; i < 70 && s.pendingCount() > 0; i++) {
    s.advance(14)
    for (const l of target) if (!firstVisibleAt.has(l) && opacityOf(l) > 0.5) firstVisibleAt.set(l, s.time)
    // Words of one line keep their spacing: none overlaps its neighbour (in-place, no flight).
    for (const l of target) {
      const words = l.querySelectorAll(".one-sw-word").map(w => ({ x: px(w, "left"), w: w.textContent.length * 7 }))
      words.sort((a, b) => a.x - b.x)
      for (let k = 1; k < words.length; k++) assert.ok(words[k].x >= words[k - 1].x + words[k - 1].w - 0.5, "no word-to-word collision")
    }
  }
  const order = target.map(l => firstVisibleAt.get(l))
  for (let k = 1; k < order.length; k++) {
    if (px(target[k], "top") > px(target[k - 1], "top") + 1) assert.ok(order[k] >= order[k - 1], `line ${k} never precedes the line above it`)
  }
  assert.ok(order[0] > SIRI_WAVE_DURATION_MS * 0.16, "the first line swaps after the luminous sweep began")
  assert.ok(order.at(-1) - order[0] >= 140, "a calm cascade, not a blink")
  s.run(1200)
})

test("forward finishes at 980ms, reverse at 680ms, and durationMs overrides both", async () => {
  for (const [direction, ms] of [["raw-to-formatted", 980], ["formatted-to-raw", 680]]) {
    const f = createFixture()
    const scheduler = createScheduler()
    const h = run(f, { scheduler, direction })
    assert.equal(h.durationMs, ms)
    scheduler.run(ms - 24)
    assert.ok(layerOf(f), `${direction} still running before ${ms}ms`)
    scheduler.run(40)
    assert.equal(await h.finished, "completed")
    assert.equal(layerOf(f), null)
  }
  const f = createFixture()
  const s = createScheduler()
  const h = run(f, { scheduler: s, durationMs: 300 })
  assert.equal(h.durationMs, 300)
  s.run(320)
  assert.equal(await h.finished, "completed")
})

test("reverse direction dissolves the formatted lines and materializes the raw lines in place", async () => {
  const f = createFixture()
  const before = snapshotHost(f)
  const s = createScheduler()
  const h = run(f, { scheduler: s, direction: "formatted-to-raw" })
  const layer = layerOf(f)
  assert.equal(layer.getAttribute("data-sw-direction"), "formatted-to-raw")
  assert.equal(f.raw.style.getPropertyValue("opacity"), "0", "raw is the hidden target")
  assert.equal(f.formatted.style.getPropertyValue("opacity"), "0", "formatted source handed to its copies")
  const review = linesOf(layer, "source").flatMap(l => l.querySelectorAll(".one-sw-word")).find(w => w.getAttribute("data-sw-text") === "Review")
  assert.ok(review, "starts from the formatted heading words")
  s.run(700)
  assert.equal(await h.finished, "completed")
  assert.deepEqual(snapshotHost(f), before)
})

test("dark mode: Apple spectrum fallbacks, vivid micro-fringe alphas and dark sheen cap", async () => {
  const f = createFixture({ theme: "dark" })
  const s = createScheduler()
  const h = run(f, { scheduler: s, origin: { x: 40, y: 40 } })
  const layer = layerOf(f)
  assert.equal(layer.getAttribute("data-sw-theme"), "dark")
  const irid = layer.querySelector(".one-sw-irid")
  assert.ok(irid.style.getPropertyValue("background-image").includes("#8D9FFF"))
  let peakCyan = 0
  let peakSheen = 0
  let sawLift = false
  for (let i = 0; i < 100 && s.pendingCount() > 0; i++) {
    s.advance(12)
    for (const l of linesOf(layer)) {
      const m = /rgba\(70, 160, 255, ([\d.]+)\)/.exec(l.style.getPropertyValue("text-shadow"))
      if (m) peakCyan = Math.max(peakCyan, parseFloat(m[1]))
      if (/brightness\(/.test(l.style.getPropertyValue("filter"))) sawLift = true
    }
    for (const sheen of layer.querySelectorAll(".one-sw-rich-sheen")) peakSheen = Math.max(peakSheen, parseFloat(sheen.style.getPropertyValue("opacity")) || 0)
  }
  assert.ok(peakCyan > 0.2 && peakCyan <= 0.4 + 1e-9, `dark cyan alpha ${peakCyan}`)
  assert.ok(peakSheen > 0.1 && peakSheen <= 0.38 + 1e-9, `dark sheen ${peakSheen}`)
  assert.ok(sawLift, "white-hot crest lift on dark glyphs")
  assert.equal(await h.finished, "completed")
})

test("light mode keeps the micro-fringe paper-safe (<= 0.26 cyan alpha) and never brightens glyphs", async () => {
  const f = createFixture({ theme: "light" })
  const s = createScheduler()
  const h = run(f, { scheduler: s })
  const layer = layerOf(f)
  let peak = 0
  while (s.pendingCount() > 0) {
    s.advance(8)
    for (const l of linesOf(layer)) {
      const m = /rgba\(70, 160, 255, ([\d.]+)\)/.exec(l.style.getPropertyValue("text-shadow"))
      if (m) peak = Math.max(peak, parseFloat(m[1]))
      assert.ok(!/brightness/.test(l.style.getPropertyValue("filter")))
    }
  }
  assert.ok(peak > 0.15 && peak <= 0.26 + 1e-9, `light cyan alpha ${peak}`)
  assert.equal(await h.finished, "completed")
})

test("split view never touches a visible raw pane and builds no source copies", async () => {
  const f = createFixture({ split: true })
  const rawBefore = snapshotTree(f.raw)
  const s = createScheduler()
  const h = run(f, { scheduler: s })
  const layer = layerOf(f)
  assert.equal(layer.getAttribute("data-sw-split"), "true")
  assert.equal(linesOf(layer, "source").length, 0)
  assert.ok(linesOf(layer, "target").length > 0)
  for (let i = 0; i < 70 && s.pendingCount() > 0; i++) {
    assert.deepEqual(snapshotTree(f.raw), rawBefore, "raw pane untouched at every frame")
    s.advance(16)
  }
  assert.equal(await h.finished, "completed")
  assert.deepEqual(snapshotTree(f.raw), rawBefore)
})

test("hidden raw source falls back to the transcript and still swaps into structure", async () => {
  const f = createFixture({ hiddenRaw: true, withImage: false })
  const before = snapshotHost(f)
  const s = createScheduler()
  const h = run(f, { scheduler: s })
  const layer = layerOf(f)
  assert.ok(linesOf(layer, "source").flatMap(l => l.querySelectorAll(".one-sw-word")).length >= 20)
  assert.equal(f.raw.style.getPropertyValue("opacity"), "", "a hidden raw element is never written")
  s.run(1000)
  assert.equal(await h.finished, "completed")
  assert.deepEqual(snapshotHost(f), before)
})

test("forced colors uses the DOM tier even when WebGL2 is available", async () => {
  const gpu = createGpu()
  const f = createFixture({ contextProvider: gpu.provider, forcedColors: true })
  const s = createScheduler()
  const h = run(f, { scheduler: s })
  assert.equal(layerOf(f).getAttribute("data-sw-renderer"), "dom")
  assert.equal(gpu.log.requests.filter(r => r.type === "webgl2").length, 0)
  s.run(1000)
  assert.equal(await h.finished, "completed")
})

// ---------------------------------------------------------------------------------------------
// 4. Tier 1 (WebGL2): transparent content canvases + content-alpha-masked refraction
// ---------------------------------------------------------------------------------------------

test("WebGL2 tier: transparent content canvases, content-only shader, canvas inside stageEl, zero residue", async () => {
  const gpu = createGpu()
  const f = createFixture({ theme: "light", contextProvider: gpu.provider })
  const before = snapshotHost(f)
  const scheduler = createScheduler()
  const phases = []
  let completed = 0
  const handle = run(f, { scheduler, origin: { x: 600, y: 20 }, onPhaseChange: p => phases.push(p), onComplete: () => { completed++ } })
  assert.equal(handle.renderer, "webgl2")
  const layer = layerOf(f)
  assert.equal(layer.getAttribute("data-sw-renderer"), "webgl2")
  assert.equal(layer.parentNode, f.stage)

  // One transparent WebGL2 canvas, inside the layer inside stageEl; nothing on canvasEl.
  const glReq = gpu.log.requests.find(r => r.type === "webgl2")
  assert.ok(glReq)
  assert.equal(glReq.attrs.alpha, true)
  assert.equal(glReq.attrs.premultipliedAlpha, true)
  assert.equal(glReq.attrs.failIfMajorPerformanceCaveat, true, "auto mode never runs on a software context")
  const canvases = layer.querySelectorAll("canvas")
  assert.equal(canvases.length, 1)
  assert.equal(canvases[0], gpu.log.glCanvas)
  assert.equal(canvases[0].className, "one-sw-gl")
  assert.equal(canvases[0].getAttribute("aria-hidden"), "true")
  assert.deepEqual(gpu.log.clearColor, [0, 0, 0, 0])
  assert.ok(gpu.log.disabled.includes(0x0be2), "no blending: the shader writes premultiplied content pixels")
  assert.equal(layer.querySelectorAll(".one-sw-line, .one-sw-word").length, 0, "no text sprites in the WebGL2 tier")
  assert.equal(f.canvas.childNodes.length, 1)
  assert.equal(f.canvas.getAttribute("style"), "border-radius: 16px;")

  // The canvas covers the content column only (plus the refraction margin), never the stage.
  const left = px(canvases[0], "left")
  const width = px(canvases[0], "width")
  assert.ok(left > -20 && left < 10, `canvas starts at the column (${left})`)
  assert.ok(width < f.stage.rect.w + 40, `canvas width ${width}`)
  assert.match(layer.style.getPropertyValue("clip-path"), /^polygon\(/, "the layer clips the refraction margin to the column")

  // Content rasters: two TRANSPARENT 2D canvases (raw + formatted) uploaded premultiplied.
  const rasters = gpu.log.canvases.filter(c => c.canvas.width > 1 && c.ops.some(o => o.op === "fillText"))
  assert.equal(rasters.length, 2, "raw and formatted content canvases")
  for (const { ops } of rasters) {
    assert.ok(ops.some(o => o.op === "clearRect"), "starts transparent")
    for (const o of ops.filter(o => o.op === "fillRect")) assert.ok(o.h <= 3, "fillRect only for thin text decorations, never a background")
  }
  const words = rasters.map(r => r.ops.filter(o => o.op === "fillText").map(o => o.text))
  assert.ok(words[0].includes("Thursday") && words[0].includes("deck"), "raw words drawn")
  assert.ok(words[1].includes("Review") && words[1].includes("1."), "formatted words and the number marker drawn")
  const fmtOps = rasters[1].ops
  assert.ok(fmtOps.some(o => o.op === "arc"), "bullet marker drawn")
  assert.ok(gpu.log.canvases.some(c => c.ops.some(o => o.op === "drawImage" && o.img?.tagName === "IMG")), "the image is drawn onto its content canvas")
  assert.ok(gpu.log.uploads.length === 2 && gpu.log.uploads.every(u => u && u.tagName === "CANVAS"), "both content canvases uploaded")
  assert.ok(gpu.log.pixelStore.some(([k, v]) => k === 0x9241 && v === true), "premultiplied upload")
  assert.equal(gpu.log.uniforms.get("uRichCount"), 2, "the image silhouette (both sides) receives the crest sheen")
  assert.equal(layer.querySelectorAll(".one-sw-rich").length, 0, "a safe image needs no DOM sprite")

  // Frames: one full-screen triangle per frame; the front sweeps; the canvas never moves.
  const restLeft = canvases[0].style.getPropertyValue("left")
  let lastFront = -Infinity
  for (let i = 0; i < 80 && scheduler.pendingCount() > 0; i++) {
    scheduler.advance(16)
    assert.equal(bannedIn(f.app).length, 0)
    assert.equal(canvases[0].style.getPropertyValue("left"), restLeft)
    const front = gpu.log.uniforms.get("uFront")
    assert.ok(front >= lastFront - 1e-9, "front only advances")
    lastFront = front
  }
  assert.ok(gpu.log.draws.length > 40 && gpu.log.draws.every(d => d.mode === 0x0004 && d.count === 3))
  assert.ok(Math.abs(lastFront - 1.14) < 1e-6)
  assert.equal(await handle.finished, "completed")
  assert.equal(completed, 1)
  assert.deepEqual(phases, ["prepare", "active", "reveal", "settle", "done"])
  assert.equal(layerOf(f), null)
  assert.equal(gpu.log.glCanvas.parentNode, null, "canvas removed")
  assert.equal(gpu.log.deleted.texture, 2)
  assert.equal(gpu.log.glCanvas.width, 1)
  assert.equal(gpu.log.glCanvas.height, 1)
  assert.equal(gpu.log.lost, false)
  assert.equal(gpu.log.deleted.program, undefined)
  disposeSiriWaveGlPool()
  assert.equal(gpu.log.deleted.program, 1)
  assert.equal(gpu.log.deleted.shader, 2)
  assert.equal(gpu.log.lost, true, "GPU memory released")
  assert.deepEqual(snapshotHost(f), before, "zero residual inline styles or attributes")
  assert.equal(f.stage.listenerCount(), 0)
})

test("WebGL2 reuses only idle programs in the same document and renderer mode", () => {
  const gpu = createGpu()
  const f = createFixture({ contextProvider: gpu.provider })
  const play = renderer => run(f, { scheduler: createScheduler(), renderer })
  const first = play("auto")
  const canvas = gpu.log.glCanvas
  const scratch = gpu.log.canvases.filter(({ canvas }) => canvas.width === 0)
  assert.equal(scratch.length, 2, "one released scratch per side")
  assert.ok(scratch.every(({ ops }) => ops.some(o => o.op === "clearRect" && o.w < canvas.width)))
  first.cancel()
  const replay = play("auto")
  assert.equal(gpu.log.glCanvas, canvas)
  assert.equal(gpu.log.created.program, 1)
  assert.equal(gpu.log.created.texture, 4)
  assert.equal(gpu.log.probes, 2, "one probe per image, not per replay")
  replay.settle()
  f.raw.querySelector("img").setAttribute("src", "https://example.org/replaced.png")
  play("webgl2").settle()
  assert.equal(gpu.log.probes, 3, "a changed currentSrc invalidates only that image's probe")
  assert.equal(gpu.log.created.program, 2, "forced mode uses its own program")
  const other = createFixture({ contextProvider: gpu.provider })
  run(other, { scheduler: createScheduler() }).settle()
  assert.equal(gpu.log.created.program, 3, "separate owner document")
  disposeSiriWaveGlPool()
  disposeSiriWaveGlPool()
  assert.equal(gpu.log.deleted.program, 3)
  assert.equal(gpu.log.deleted.texture, 8)
})

test("WebGL2 culling covers the full kernel at mobile DPR, including non-power-of-two rasters", () => {
  for (const [dpr, lod] of [[1, 4], [2, 4], [3, 5]]) {
    const gpu = createGpu()
    const f = createFixture({ contextProvider: gpu.provider })
    f.doc.defaultView.devicePixelRatio = dpr
    f.doc.defaultView.location = { href: "https://example.org/", origin: "https://example.org" }
    const h = run(f, { scheduler: createScheduler() })
    assert.equal(gpu.log.probes, 0, "known local images skip synchronous readback")
    assert.equal(gpu.log.mipmaps, 2)
    assert.equal(gpu.log.uniforms.get("uCullLod"), lod)
    assert.ok(gpu.log.uploads.some(c => (c.width & (c.width - 1)) !== 0))
    h.cancel()
    disposeSiriWaveGlPool()
  }
})

test("WebGL2 tier: compile failure falls back to the DOM tier; renderer: 'dom' skips WebGL2; split view samples no raw pixels", async () => {
  const broken = createGpu({ failCompile: true })
  const f1 = createFixture({ contextProvider: broken.provider })
  const s1 = createScheduler()
  const h1 = run(f1, { scheduler: s1 })
  assert.equal(h1.renderer, "dom")
  assert.equal(layerOf(f1).querySelectorAll("canvas").length, 0)
  assert.ok(linesOf(layerOf(f1)).length > 0)
  assert.equal(broken.log.lost, true, "the failed context is released")
  s1.run(1000)
  assert.equal(await h1.finished, "completed")

  const gpu2 = createGpu()
  const f2 = createFixture({ contextProvider: gpu2.provider })
  const s2 = createScheduler()
  const h2 = run(f2, { scheduler: s2, renderer: "dom" })
  assert.equal(h2.renderer, "dom")
  assert.equal(gpu2.log.requests.length, 0)
  s2.run(1000)
  assert.equal(await h2.finished, "completed")

  const gpu3 = createGpu()
  const f3 = createFixture({ split: true, contextProvider: gpu3.provider })
  const rawBefore = snapshotTree(f3.raw)
  const s3 = createScheduler()
  const h3 = run(f3, { scheduler: s3, renderer: "webgl2" })
  assert.equal(h3.renderer, "webgl2")
  assert.equal(gpu3.log.requests.find(r => r.type === "webgl2").attrs.failIfMajorPerformanceCaveat, false, "forced tier accepts software contexts")
  assert.deepEqual(gpu3.log.uploads.map(u => (typeof u === "string" ? u : u.tagName)), ["empty-1x1", "CANVAS"], "the live raw pane is never rasterized")
  s3.run(1000)
  assert.equal(await h3.finished, "completed")
  assert.deepEqual(snapshotTree(f3.raw), rawBefore)
})

test("WebGL2 tier: a tainted or unloaded image falls back to a DOM sprite clipped to its silhouette", async () => {
  const gpu = createGpu({ taint: true })
  const f = createFixture({ contextProvider: gpu.provider })
  const s = createScheduler()
  const h = run(f, { scheduler: s })
  const layer = layerOf(f)
  assert.equal(layer.getAttribute("data-sw-renderer"), "webgl2")
  assert.equal(gpu.log.uniforms.get("uRichCount"), 0)
  const rich = layer.querySelectorAll(".one-sw-rich")
  assert.deepEqual(rich.map(r => r.getAttribute("data-sw-side")).sort(), ["source", "target"])
  assert.ok(!gpu.log.canvases.some(c => c.canvas.width > 1 && c.ops.some(o => o.op === "drawImage" && o.img?.tagName === "IMG")), "no tainted pixels reach a content canvas")
  s.run(1000)
  assert.equal(await h.finished, "completed")
  assert.equal(layerOf(f), null)
})

// ---------------------------------------------------------------------------------------------
// 5. Reduced motion and interruption
// ---------------------------------------------------------------------------------------------

test("reduced motion (option or OS) is a 160ms opacity crossfade with zero overlay nodes", async () => {
  for (const viaOs of [false, true]) {
    const gpu = createGpu()
    const f = createFixture({ reducedMotion: viaOs, contextProvider: gpu.provider })
    const before = snapshotHost(f)
    const s = createScheduler()
    const phases = []
    let done = 0
    const h = run(f, { scheduler: s, reducedMotion: !viaOs ? true : undefined, onPhaseChange: p => phases.push(p), onComplete: () => { done++ } })
    assert.equal(h.durationMs, 160)
    assert.equal(h.renderer, "crossfade")
    assert.equal(layerOf(f), null)
    assert.equal(f.stage.children.length, 2, "no node mounted")
    assert.equal(gpu.log.requests.length, 0, "no context requested")
    s.advance(80)
    const op = parseFloat(f.formatted.style.getPropertyValue("opacity"))
    assert.ok(op > 0 && op < 1, `formatted fades in (${op})`)
    assert.equal(f.formatted.style.getPropertyValue("transform"), "")
    assert.equal(f.formatted.style.getPropertyValue("filter"), "")
    s.run(120)
    assert.equal(await h.finished, "completed")
    assert.equal(done, 1)
    assert.deepEqual(phases, ["reveal", "done"])
    assert.deepEqual(snapshotHost(f), before)
  }
})

test("reduced motion in split view never fades the visible raw pane", async () => {
  const f = createFixture({ split: true })
  const s = createScheduler()
  const h = run(f, { scheduler: s, reducedMotion: true })
  s.advance(80)
  assert.equal(f.raw.style.getPropertyValue("opacity"), "")
  s.run(120)
  assert.equal(await h.finished, "completed")
})

test("cancel() and settle() are synchronous, idempotent, and leave zero residue mid-flight (both tiers)", async () => {
  for (const tier of ["dom", "webgl2"]) {
    for (const method of ["cancel", "settle"]) {
      const gpu = createGpu()
      const f = createFixture({ contextProvider: tier === "webgl2" ? gpu.provider : null })
      const before = snapshotHost(f)
      const s = createScheduler()
      let done = 0
      const phases = []
      const h = run(f, { scheduler: s, onComplete: () => { done++ }, onPhaseChange: p => phases.push(p) })
      assert.equal(h.renderer, tier)
      s.advance(16)
      s.advance(300)
      h[method]()
      h[method]()
      assert.equal(layerOf(f), null, `${tier} ${method} removes the layer synchronously`)
      assert.deepEqual(snapshotHost(f), before, `${tier} ${method} restores every inline style`)
      assert.equal(s.pendingCount(), 0)
      assert.equal(await h.finished, method === "cancel" ? "cancelled" : "completed")
      assert.equal(done, method === "cancel" ? 0 : 1)
      if (method === "settle") assert.equal(phases.at(-1), "done")
      if (tier === "webgl2") {
        assert.equal(gpu.log.deleted.texture, 2)
        assert.equal(gpu.log.glCanvas.width, 1)
        assert.equal(gpu.log.glCanvas.height, 1)
        assert.equal(gpu.log.lost, false)
        disposeSiriWaveGlPool()
        assert.equal(gpu.log.deleted.program, 1)
        assert.equal(gpu.log.deleted.shader, 2)
        assert.equal(gpu.log.lost, true)
      }
    }
  }
})

test("pointerdown and Escape settle; settleOnPointerDown: false keeps running; a lost GPU context settles", async () => {
  const f1 = createFixture()
  const h1 = run(f1, { scheduler: createScheduler() })
  f1.stage.dispatch("pointerdown")
  assert.equal(await h1.finished, "completed")

  const f2 = createFixture()
  const h2 = run(f2, { scheduler: createScheduler() })
  f2.doc.dispatch("keydown", { key: "Enter" })
  assert.ok(layerOf(f2))
  f2.doc.dispatch("keydown", { key: "Escape" })
  assert.equal(await h2.finished, "completed")

  const f3 = createFixture()
  const h3 = run(f3, { scheduler: createScheduler(), settleOnPointerDown: false })
  f3.stage.dispatch("pointerdown")
  f3.doc.dispatch("keydown", { key: "Escape" })
  assert.ok(layerOf(f3))
  h3.cancel()
  assert.equal(await h3.finished, "cancelled")

  const gpu = createGpu()
  const f4 = createFixture({ contextProvider: gpu.provider })
  const before = snapshotHost(f4)
  const h4 = run(f4, { scheduler: createScheduler() })
  gpu.log.glCanvas.dispatch("webglcontextlost")
  assert.equal(await h4.finished, "completed")
  assert.equal(gpu.log.deleted.program, 1, "a lost context is never recycled")
  assert.deepEqual(snapshotHost(f4), before)
  const replay = run(f4, { scheduler: createScheduler() })
  assert.equal(gpu.log.created.program, 2)
  replay.cancel()
  disposeSiriWaveGlPool()
})

test("replay cancels the prior run before snapshotting; resize, detach, motion change and SSR stay clean", async () => {
  const f = createFixture()
  const before = snapshotHost(f)
  const s = createScheduler()
  const first = run(f, { scheduler: s })
  s.advance(16)
  s.advance(300)
  const second = run(f, { scheduler: s })
  assert.equal(await first.finished, "cancelled")
  assert.equal(f.stage.querySelectorAll(".one-sw-layer").length, 1)
  s.run(1020)
  assert.equal(await second.finished, "completed")
  assert.deepEqual(snapshotHost(f), before, "replay never captures transient styles as resting styles")

  const fr = createFixture()
  const hr = run(fr, { scheduler: createScheduler() })
  fr.win.dispatch("resize")
  assert.ok(layerOf(fr), "same-width resize keeps running")
  fr.stage.rect = { ...fr.stage.rect, w: 480 }
  fr.win.dispatch("resize")
  assert.equal(await hr.finished, "completed")

  const fd = createFixture()
  const sd = createScheduler()
  const hd = run(fd, { scheduler: sd })
  fd.stage.remove()
  sd.advance(16)
  assert.equal(await hd.finished, "completed")

  const fm = createFixture()
  const hm = run(fm, { scheduler: createScheduler() })
  fm.reducedMedia.matches = true
  fm.reducedMedia.fire()
  assert.equal(await hm.finished, "completed")
  assert.equal(layerOf(fm), null)

  const fz = createFixture()
  const zeroPhases = []
  let zeroDone = 0
  const hz = run(fz, { durationMs: 0, onPhaseChange: p => zeroPhases.push(p), onComplete: () => { zeroDone++ } })
  assert.equal(zeroDone, 1, "durationMs: 0 completes synchronously")
  assert.deepEqual(zeroPhases, ["done"])
  assert.equal(await hz.finished, "completed")

  const ft = createFixture()
  const beforeThrow = snapshotHost(ft)
  const st = createScheduler()
  const ht = run(ft, { scheduler: st, onPhaseChange: () => { throw new Error("host") }, onComplete: () => { throw new Error("host") } })
  st.run(1020)
  assert.equal(await ht.finished, "completed")
  assert.deepEqual(snapshotHost(ft), beforeThrow)

  const fs = createFixture()
  fs.stage.remove()
  const hs = run(fs, {})
  assert.equal(await hs.finished, "completed")
  assert.equal(layerOf(fs), null)
})

test("a static stage gets position: relative only for the run", async () => {
  const f = createFixture({ stagePosition: "static" })
  const s = createScheduler()
  const h = run(f, { scheduler: s })
  assert.equal(f.stage.style.getPropertyValue("position"), "relative")
  s.run(1000)
  assert.equal(await h.finished, "completed")
  assert.equal(f.stage.getAttribute("style"), null)
})

test("the layer clips its softness at the content column; nothing paints left of the column", async () => {
  for (const origin of [{ x: 600, y: 20 }, { x: 40, y: 40 }]) {
    const f = createFixture({ theme: "light" })
    const s = createScheduler()
    const h = run(f, { scheduler: s, origin })
    const layer = layerOf(f)
    const sprites = layer.querySelectorAll(".one-sw-line, .one-sw-rich")
    const restLeft = Math.min(...sprites.map(el => px(el, "left")))
    const clip = layer.style.getPropertyValue("clip-path")
    const edge = /^polygon\((-?[\d.]+)px/.exec(clip)
    assert.ok(edge, `layer clips to the content column (${clip})`)
    assert.ok(parseFloat(edge[1]) >= restLeft - 0.01 && parseFloat(edge[1]) <= restLeft + 1, "clip edge sits on the column's start edge")
    for (let i = 0; i < 70 && s.pendingCount() > 0; i++) {
      s.advance(16)
      for (const el of sprites) assert.ok(px(el, "left") + translateOf(el).x >= restLeft - 0.01, "nothing steps left of the column")
    }
    s.run(1000)
    assert.equal(await h.finished, "completed")
  }
})

// ---------------------------------------------------------------------------------------------
// 6. Glyph-only tap-pressure anticipation
// ---------------------------------------------------------------------------------------------

test("anticipation: glyph-only iridescent breath with zero movement, handoff on release, zero residue", () => {
  const f = createFixture()
  const before = snapshotHost(f)
  const s = createScheduler()
  const cal = createSiriWavePressCalibration()
  const ant = startSiriWaveAnticipation({
    canvasEl: f.canvas,
    stageEl: f.stage,
    targetEl: f.formatted,
    origin: { x: 600, y: 20, width: 96, height: 32 },
    pointerEvent: { pointerType: "touch", width: 58, height: 58, pressure: 0.65 },
    scheduler: s,
    calibration: cal,
  })
  const glaze = f.stage.querySelector(".one-sw-layer")
  assert.ok(glaze?.className.includes("is-anticipation"))
  assert.equal(glaze.parentNode, f.stage, "glaze mounts in stageEl")
  assert.equal(f.canvas.getAttribute("style"), "border-radius: 16px;")
  const words = glaze.querySelectorAll(".one-sw-word")
  assert.ok(words.length >= 20)
  assert.ok(words.every(w => w.className.includes("is-glaze") && w.style.getPropertyValue("color") === "transparent"))
  assert.equal(glaze.querySelectorAll(".one-sw-rich, .one-sw-marker").length, 0, "words only")

  s.advance(80)
  ant.update({ pointerType: "touch", width: 64, height: 64, pressure: 0.8 })
  s.advance(120)
  assert.ok(ant.anticipationProgress > 0.5)
  assert.ok(ant.pressure > 0.5)
  let sawBreath = false
  for (const w of words) {
    assert.equal(w.style.getPropertyValue("transform"), "none", "no word moves while held")
    if (parseFloat(w.querySelector(".one-sw-irid").style.getPropertyValue("opacity")) > 0.1) sawBreath = true
  }
  assert.ok(sawBreath, "iridescent breath inside the glyphs")
  assert.deepEqual(snapshotTree(f.formatted), before.kids[0].kids.find(k => k.attrs.class === "one-format-formatted"), "live text untouched")

  const handoff = ant.release()
  assert.strictEqual(ant.release(), handoff, "release is idempotent")
  assert.equal(handoff.holdDurationMs, 200)
  assert.ok(handoff.pressure > 0.5)
  assert.ok(handoff.anticipationProgress > 0.5)
  assert.equal(handoff.preCapturedRawCanvas, null)
  assert.equal(handoff.origin.x, 600)
  assert.equal(cal.lengthCount, 1, "clean tap learned in place")
  assert.equal(f.stage.querySelector(".one-sw-layer"), null)
  assert.equal(s.pendingCount(), 0)
  assert.deepEqual(snapshotHost(f), before)
})

test("anticipation cancel, reduced motion, canvas-only callers, block scoping and pondering", () => {
  const f = createFixture()
  const s = createScheduler()
  const cal = createSiriWavePressCalibration()
  const a = startSiriWaveAnticipation({ stageEl: f.stage, targetEl: f.formatted, scheduler: s, calibration: cal })
  s.advance(100)
  a.cancel()
  a.cancel()
  assert.equal(cal.lengthCount, 0, "cancel never learns")
  assert.equal(f.stage.querySelector(".one-sw-layer"), null)
  assert.equal(s.pendingCount(), 0)

  const fr = createFixture({ reducedMotion: true })
  const r = startSiriWaveAnticipation({ stageEl: fr.stage, scheduler: createScheduler() })
  assert.equal(fr.stage.querySelector(".one-sw-layer"), null, "reduced motion mounts nothing")
  assert.ok(r.release().pressure >= 0)

  const fc = createFixture()
  const c = startSiriWaveAnticipation({ canvasEl: fc.canvas, origin: { x: 10, y: 10 }, scheduler: createScheduler() })
  assert.equal(fc.canvas.querySelectorAll(".one-sw-layer").length, 0, "canvasEl is never a mount")
  assert.equal(fc.canvas.getAttribute("style"), "border-radius: 16px;")
  c.cancel()

  const fb = createFixture()
  const b = startSiriWaveAnticipation({ stageEl: fb.stage, targetEl: fb.formatted, blockIds: ["b1"], scheduler: createScheduler() })
  const scoped = fb.stage.querySelector(".one-sw-layer").querySelectorAll(".one-sw-word").map(w => w.getAttribute("data-sw-text"))
  assert.deepEqual(scoped, ["Thursday", "Deck", "Review"])
  b.cancel()

  const fp = createFixture()
  const sp = createScheduler()
  const p = startSiriWaveAnticipation({ stageEl: fp.stage, targetEl: fp.formatted, mode: "ponder", scheduler: sp })
  const ponderLayer = fp.stage.querySelector(".one-sw-layer")
  assert.equal(ponderLayer.getAttribute("data-sw-mode"), "ponder")
  const samples = []
  for (let i = 0; i < 12; i++) {
    sp.advance(125)
    const w = ponderLayer.querySelector(".one-sw-word")
    assert.equal(w.style.getPropertyValue("transform"), "none", "pondering never moves a word")
    samples.push(parseFloat(w.querySelector(".one-sw-irid").style.getPropertyValue("opacity")) || 0)
  }
  assert.ok(Math.max(...samples) > 0.1 && Math.min(...samples.slice(6)) < Math.max(...samples), "breathes over the 1500ms cycle")
  p.cancel()
  assert.equal(fp.stage.querySelector(".one-sw-layer"), null)
})

test("a transform over the stage ends an active anticipation first, and the handoff enriches it", async () => {
  const f = createFixture()
  const before = snapshotHost(f)
  const s = createScheduler()
  const ant = startSiriWaveAnticipation({ stageEl: f.stage, targetEl: f.formatted, scheduler: s, origin: { x: 600, y: 20 } })
  s.advance(150)
  assert.ok(f.stage.querySelector(".is-anticipation"))
  const h = run(f, { scheduler: s, handoff: { pressure: 0.9, holdDurationMs: 300, origin: { x: 600, y: 20 }, anticipationProgress: 1 } })
  assert.equal(f.stage.querySelectorAll(".is-anticipation").length, 0, "anticipation glaze removed before the run")
  assert.equal(f.stage.querySelectorAll(".one-sw-layer").length, 1)
  ant.cancel()
  s.run(1020)
  assert.equal(await h.finished, "completed")
  assert.deepEqual(snapshotHost(f), before)
})

// ---------------------------------------------------------------------------------------------
// 7. BlockNote list markers land exactly on the live ::before gutter label (no ghost at handoff)
// ---------------------------------------------------------------------------------------------

function createBlockNoteFixture(contextProvider = null) {
  const f = createFixture({ withImage: false, contextProvider })
  const ink = "rgb(29, 29, 31)"
  // Replace the formatted list with BlockNote's structure: blockOuter > [data-content-type] > text.
  for (const k of [...f.formatted.childNodes]) k.remove()
  const outer = f.doc.createElement("div")
  outer.setAttribute("data-node-type", "blockOuter")
  outer.setAttribute("data-id", "n1")
  outer.setAttribute("data-voice-block-id", "n1")
  outer.setAttribute("data-voice-block-type", "numberedListItem")
  outer.rect = { x: 40, y: 60, w: 560, h: 24 }
  const content = f.doc.createElement("div")
  content.setAttribute("class", "bn-block-content")
  content.setAttribute("data-content-type", "numberedListItem")
  content.rect = { x: 40, y: 60, w: 560, h: 24 }
  content.computedStyle = { display: "flex", color: ink }
  content.pseudoStyle = { "::before": { content: '"1."', width: "24px", "min-width": "24px", "padding-right": "4px", "justify-content": "center", color: "rgb(12, 16, 20)", "font-size": "16px", "font-weight": "400", "font-family": "Inter, sans-serif" } }
  const text = textEl(f.doc, "p", "Verify figures ahead of the deadline.", { x: 64, y: 61, w: 400, h: 22 }, { size: 16, weight: "400", color: ink, charW: 7 },
    { class: "bn-inline-content" })
  content.appendChild(text)
  outer.appendChild(content)
  f.formatted.appendChild(outer)
  f.blocks = [{ id: "n1", type: "numberedListItem", text: "Verify figures ahead of the deadline." }]
  return f
}

test("BlockNote number markers sit on the live ::before gutter label in both tiers", async () => {
  // DOM tier: the label is a glyph span centred in the 20px gutter content box (24px − 4px padding).
  const f = createBlockNoteFixture()
  const s = createScheduler()
  const h = run(f, { scheduler: s })
  const marker = layerOf(f).querySelectorAll(".one-sw-marker").find(m => m.getAttribute("data-sw-glyph") === "true")
  assert.ok(marker, "the live label is mirrored, not an approximate dot or box")
  assert.equal(marker.textContent, "1.")
  const line = marker.parentNode
  assert.equal(px(line, "left") + px(marker, "left"), 20, "label box starts at the content's start edge (stage x 20)")
  assert.equal(marker.style.getPropertyValue("width"), "20px")
  assert.equal(marker.style.getPropertyValue("text-align"), "center")
  assert.equal(marker.style.getPropertyValue("background-color"), "transparent")
  assert.equal(px(line, "top") + px(marker, "top"), 21, "label line box matches the first text line")
  s.run(1000)
  assert.equal(await h.finished, "completed")

  // WebGL2 tier: the canvas draws "1." centred at the gutter's centre on the first line's baseline.
  const gpu = createGpu()
  const g = createBlockNoteFixture(gpu.provider)
  const sg = createScheduler()
  const hg = run(g, { scheduler: sg })
  assert.equal(hg.renderer, "webgl2")
  const label = gpu.log.canvases.flatMap(c => c.ops).find(o => o.op === "fillText" && o.text === "1.")
  assert.ok(label)
  assert.equal(label.x, 30, "centre of the 20px label box (20 + 10)")
  assert.equal(label.fill, "rgb(12, 16, 20)", "the label keeps the ::before ink")
  sg.run(1000)
  assert.equal(await hg.finished, "completed")
})

test("first-jitter regression: WebGL2 hands off smoothly from live rawEl at t=0 and anticipation preserves fast-justify word-spacing", async () => {
  // 1. WebGL2 entry handoff: raw stays visible on frame 0 while layer starts at 0, fades in,
  //    then hides raw before refraction opens (gateOpen = 0.10).
  const gpu = createGpu()
  const f = createFixture({ theme: "light", contextProvider: gpu.provider })
  const before = snapshotHost(f)
  const s = createScheduler()
  const h = run(f, { scheduler: s, origin: { x: 600, y: 20 } })
  assert.equal(h.renderer, "webgl2")
  const layer = layerOf(f)
  assert.equal(layer.style.getPropertyValue("opacity"), "0", "WebGL2 layer starts transparent over crisp live rawEl at t=0")
  assert.notEqual(f.raw.style.getPropertyValue("opacity"), "0", "rawEl stays visible at t=0 (zero font-smoothing weight pop)")

  // Mid-entry (~30ms, t ≈ 0.03): layer fades in over rawEl.
  s.advance(30)
  const midOp = parseFloat(layer.style.getPropertyValue("opacity"))
  assert.ok(midOp > 0 && midOp < 1, `mid-entry layer opacity blends in (${midOp})`)
  assert.notEqual(f.raw.style.getPropertyValue("opacity"), "0", "rawEl stays underneath until layer reaches full opacity")

  // Past entryEnd (0.06 -> ~64ms, before gateOpen 0.10 -> 98ms): layer is opaque and rawEl is hidden.
  s.advance(40)
  assert.equal(layer.style.getPropertyValue("opacity"), "1")
  assert.equal(f.raw.style.getPropertyValue("opacity"), "0", "rawEl hides before refraction opens")

  // Mid-entry cancel restores host cleanly with zero residue.
  const gpu2 = createGpu()
  const f2 = createFixture({ theme: "light", contextProvider: gpu2.provider })
  const before2 = snapshotHost(f2)
  const s2 = createScheduler()
  const h2 = run(f2, { scheduler: s2 })
  s2.advance(20)
  h2.cancel()
  assert.equal(await h2.finished, "cancelled")
  assert.deepEqual(snapshotHost(f2), before2)

  s.run(1000)
  assert.equal(await h.finished, "completed")
  assert.deepEqual(snapshotHost(f), before)

  // 2. Anticipation glaze forwards word-spacing and font-variant-ligatures onto word sprites.
  const fa = createFixture({ theme: "light" })
  const rawLine = fa.raw.children[0]
  rawLine.computedStyle["word-spacing"] = "1.783px"
  rawLine.computedStyle["letter-spacing"] = "0.213px"
  rawLine.computedStyle["font-variant-ligatures"] = "none"
  const sa = createScheduler()
  const ant = startSiriWaveAnticipation({
    stageEl: fa.stage,
    targetEl: fa.raw,
    origin: { x: 400, y: 20 },
    scheduler: sa,
  })
  const antLayer = fa.stage.querySelector(".one-sw-layer")
  const glaze = antLayer?.querySelector(".one-sw-word")
  assert.ok(glaze)
  assert.equal(glaze.style.getPropertyValue("word-spacing"), "1.783px")
  assert.equal(glaze.style.getPropertyValue("letter-spacing"), "0.213px")
  assert.equal(glaze.style.getPropertyValue("font-variant-ligatures"), "none")
  ant.cancel()
})

test("the last crest resolves by 75%, including feather presses, with no doubled live ink", async () => {
  for (const speed of [0.94, 1, 1.06]) {
    for (const crestWidth of [0.06, 0.1, 0.14]) {
      for (let i = 0; i <= 100; i++) {
        const frame = computeSiriWaveUnitFrame(i / 100, 0.75, { speed, crestWidth })
        assert.equal(frame.emerge, 1)
        for (const key of ["dissolve", "blurPx", "fringe", "lens", "pushPx"]) assert.equal(frame[key], 0, key)
        assert.ok(frame.wake > 0, "the ink is still cooling after the swap")
        assert.equal(computeSiriWaveUnitFrame(i / 100, 0.92, { speed, crestWidth }).wake, 0)
      }
    }
  }
  for (const renderer of ["webgl2", "dom"]) {
    const gpu = createGpu()
    const f = createFixture({ contextProvider: gpu.provider, theme: "dark" })
    const scheduler = createScheduler()
    const handle = run(f, { scheduler, renderer })
    const layer = layerOf(f)
    if (renderer === "webgl2") {
      assert.ok(gpu.log.canvases.some(({ ops }) => ops.some(op => op.op === "stroke" && op.composite === "destination-out")))
    } else {
      assert.match(layer.querySelector('[data-sw-checked="true"]').style.getPropertyValue("clip-path"), /evenodd/)
    }
    scheduler.run(735)
    assert.equal(layer.style.getPropertyValue("mix-blend-mode"), "plus-lighter")
    assert.equal(f.stage.style.getPropertyValue("isolation"), "isolate")
    let prev = 1
    for (let ms = 735; ms < 980; ms += 5) {
      const weight = opacityOf(layer)
      assert.ok(weight <= prev)
      if (layer.style.getPropertyValue("mix-blend-mode") === "plus-lighter") {
        assert.ok(Math.abs(weight + opacityOf(f.formatted) - 1) < 0.0005)
      } else {
        assert.equal(opacityOf(f.formatted), 1)
        assert.ok(0.25 * weight * 255 <= 2, "at most two AA levels at half coverage")
      }
      if (ms === 785) assert.ok(weight > 0 && weight < 1, "smoothly cooling to live ink")
      if (ms >= 885) assert.ok(weight * 255 <= 2)
      if (ms >= 905) assert.equal(weight, 0)
      prev = weight
      scheduler.advance(5)
    }
    assert.equal(await handle.finished, "completed")
    disposeSiriWaveGlPool()
  }
})

test("slow setup or first frame skips the wave and restores live text", async () => {
  for (const slowSetup of [true, false]) {
    const f = createFixture()
    const before = snapshotHost(f)
    const scheduler = createScheduler()
    let reads = 0
    if (slowSetup) scheduler.now = () => reads++ ? 251 : 0
    const h = run(f, { scheduler })
    if (!slowSetup) scheduler.advance(251)
    assert.deepEqual(snapshotHost(f), before)
    assert.equal(scheduler.pendingCount(), 0)
    assert.equal(await h.finished, "completed")
  }
})

test("ponder tints the letters within 100 ms even before new words arrive", () => {
  const f = createFixture()
  const scheduler = createScheduler()
  const h = startSiriWaveAnticipation({ stageEl: f.stage, targetEl: f.formatted, scheduler, mode: "ponder" })
  scheduler.advance(80)
  const ink = f.stage.querySelectorAll(".one-sw-irid")
  assert.ok(ink.length > 0 && ink.every(el => opacityOf(el) >= 0.1))
  h.cancel()
})
