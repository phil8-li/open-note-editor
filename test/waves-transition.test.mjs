import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"
import {
  WAVES_DURATION_MS,
  WAVES_HANDOVER_MS,
  WAVES_PALETTES,
  WAVES_REDUCED_MOTION_MS,
  WAVES_REVERSE_DURATION_MS,
  WAVES_SPECTRUM_WEIGHTS,
  combinePressSignal,
  computeWaveFront,
  computeWaveScale,
  createPressCalibration,
  detectWavesLightMode,
  evaluateWaveField,
  oklabToSrgb,
  rasterizeSurfaceToCanvas,
  resolveWaveStyle,
  runWavesTransform,
  scaleStyleByPressure,
  srgbToOklab,
  startWavesAnticipation,
  updatePressCalibration,
} from "../dist/waves-transition.js"
import { disposeSiriWaveGlPool, SIRI_WAVE_BANNED_SELECTORS } from "../dist/siri-wave-transition.js"

const root = fileURLToPath(new URL("../", import.meta.url))
const cssText = await readFile(resolve(root, "src/waves-transition.css"), "utf8")
const tsSource = await readFile(resolve(root, "src/waves-transition.ts"), "utf8")

// ---------------------------------------------------------------------------------------------
// Minimal DOM, Canvas2D, WebGL2 & Scheduler test doubles
// ---------------------------------------------------------------------------------------------

class MockScheduler {
  constructor(start = 0) {
    this.time = start
    this.nextId = 1
    this.queue = new Map()
  }
  now() {
    return this.time
  }
  requestFrame(cb) {
    const id = this.nextId++
    this.queue.set(id, cb)
    return id
  }
  cancelFrame(id) {
    this.queue.delete(id)
  }
  step(dtMs = 16) {
    this.time += dtMs
    const pending = [...this.queue.entries()]
    this.queue.clear()
    for (const [, cb] of pending) cb(this.time)
  }
  runUntilEmpty(stepMs = 50, maxSteps = 200) {
    let steps = 0
    while (this.queue.size > 0 && steps++ < maxSteps) this.step(stepMs)
  }
}

class MockStyle {
  constructor(owner) {
    this.owner = owner
    this.props = new Map()
  }
  setProperty(name, value, priority = "") {
    if (value === "" || value == null) {
      this.removeProperty(name)
      return
    }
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
      const idx = part.indexOf(":")
      if (idx > 0) this.setProperty(part.slice(0, idx).trim(), part.slice(idx + 1).trim())
    }
  }
}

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

function createMock2DContext(ops) {
  const ctx = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    textBaseline: "alphabetic",
    textAlign: "left",
    globalAlpha: 1,
    save: () => ops.push({ op: "save" }),
    restore: () => ops.push({ op: "restore" }),
    scale: (x, y) => ops.push({ op: "scale", x, y }),
    translate: (x, y) => ops.push({ op: "translate", x, y }),
    rotate: a => ops.push({ op: "rotate", a }),
    clip: () => ops.push({ op: "clip" }),
    clearRect: (x, y, w, h) => ops.push({ op: "clearRect", x, y, w, h }),
    fillRect: (x, y, w, h) => ops.push({ op: "fillRect", x, y, w, h, fill: ctx.fillStyle }),
    fill: () => ops.push({ op: "fill", fill: ctx.fillStyle }),
    stroke: () => ops.push({ op: "stroke", stroke: ctx.strokeStyle, lw: ctx.lineWidth }),
    beginPath: () => ops.push({ op: "beginPath" }),
    closePath: () => ops.push({ op: "closePath" }),
    moveTo: (x, y) => ops.push({ op: "moveTo", x, y }),
    lineTo: (x, y) => ops.push({ op: "lineTo", x, y }),
    quadraticCurveTo: () => ops.push({ op: "quadraticCurveTo" }),
    arc: (x, y, r) => ops.push({ op: "arc", x, y, r }),
    ellipse: (x, y, rx, ry) => ops.push({ op: "ellipse", x, y, rx, ry }),
    fillText: (text, x, y) => ops.push({ op: "fillText", text, x, y, fill: ctx.fillStyle, font: ctx.font }),
    drawImage: (img, x, y, w, h) => ops.push({ op: "drawImage", img, x, y, w, h }),
    measureText: text => ({
      width: String(text).length * 7.5,
      fontBoundingBoxAscent: 12,
      fontBoundingBoxDescent: 3,
    }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    getImageData: () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 }),
  }
  return ctx
}

function createMockWebGL2Context(tracker) {
  let idSeq = 1
  const makeObj = kind => {
    const obj = { kind, id: idSeq++, deleted: false }
    tracker.created[kind] = (tracker.created[kind] ?? 0) + 1
    return obj
  }
  const delObj = (kind, obj) => {
    if (!obj || obj.deleted) return
    obj.deleted = true
    tracker.deleted[kind] = (tracker.deleted[kind] ?? 0) + 1
  }
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE2: 0x84c2,
    TEXTURE3: 0x84c3,
    TEXTURE4: 0x84c4,
    TEXTURE5: 0x84c5,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_MIN_FILTER: 0x2801,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    TRIANGLES: 0x0004,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    TRIANGLE_STRIP: 0x0005,
    POINTS: 0x0000,
    BLEND: 0x0be2,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    COLOR_BUFFER_BIT: 0x4000,
    NO_ERROR: 0,
    createShader: () => makeObj("shader"),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: sh => delObj("shader", sh),
    createProgram: () => makeObj("program"),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: p => delObj("program", p),
    useProgram: p => { tracker.lastProgram = p },
    createVertexArray: () => makeObj("vao"),
    bindVertexArray: () => {},
    deleteVertexArray: v => delObj("vao", v),
    createBuffer: () => makeObj("buffer"),
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    deleteBuffer: b => delObj("buffer", b),
    getAttribLocation: () => 0,
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => makeObj("texture"),
    bindTexture: () => {},
    activeTexture: () => {},
    pixelStorei: () => {},
    texParameteri: () => {},
    texImage2D: (...args) => { tracker.texUploads.push(args[args.length - 1]) },
    generateMipmap: () => {},
    deleteTexture: t => delObj("texture", t),
    createFramebuffer: () => makeObj("fbo"),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    deleteFramebuffer: f => delObj("fbo", f),
    viewport: () => {},
    disable: () => {},
    enable: () => {},
    blendFunc: () => {},
    clearColor: () => {},
    clear: () => {},
    drawArrays: (mode, first, count) => { tracker.draws.push({ mode, first, count }) },
    getError: () => 0,
    getUniformLocation: (_prog, name) => ({ name }),
    uniform1i: (loc, v) => { if (loc) tracker.uniforms.set(loc.name, v) },
    uniform1f: (loc, v) => { if (loc) tracker.uniforms.set(loc.name, v) },
    uniform2f: (loc, a, b) => { if (loc) tracker.uniforms.set(loc.name, [a, b]) },
    uniform3f: (loc, a, b, c) => { if (loc) tracker.uniforms.set(loc.name, [a, b, c]) },
    uniform1fv: (loc, arr) => { if (loc) tracker.uniforms.set(loc.name, Array.from(arr)) },
    uniform3fv: (loc, arr) => { if (loc) tracker.uniforms.set(loc.name, Array.from(arr)) },
    uniform4fv: (loc, arr) => { if (loc) tracker.uniforms.set(loc.name, Array.from(arr)) },
    clearColor: (...c) => { tracker.clearColor = c },
    getExtension: name => {
      if (name === "WEBGL_lose_context") {
        return {
          loseContext: () => {
            tracker.lostContext = true
          },
        }
      }
      return null
    },
  }
  return gl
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
    this.rect = { x: 0, y: 0, w: 640, h: 480 }
    this.computedStyle = {}
    this.width = 0
    this.height = 0
    this.value = ""
    this.checked = false
    this.type = ""
  }
  get clientWidth() {
    return this.rect.w
  }
  get clientHeight() {
    return this.rect.h
  }
  get children() {
    return this.childNodes.filter(n => n.nodeType === 1)
  }
  get previousElementSibling() {
    const kids = this.parentNode?.children
    if (!kids) return null
    const idx = kids.indexOf(this)
    return idx > 0 ? kids[idx - 1] : null
  }
  get textContent() {
    return this.childNodes.map(n => n.textContent).join("")
  }
  set textContent(v) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    if (v) this.appendChild(new MockText(this.ownerDocument, String(v)))
  }
  get className() {
    return this.getAttribute("class") ?? ""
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
  getBoundingClientRect() {
    const { x, y, w, h } = this.rect
    return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y }
  }
  getClientRects() {
    if (this.hasAttribute("hidden") || this.computedStyle.display === "none") return []
    return [this.getBoundingClientRect()]
  }
  matches(selector) {
    return selector.split(",").some(raw => {
      const s = raw.trim()
      if (s.startsWith(".")) return this.className.split(/\s+/).includes(s.slice(1))
      if (s.startsWith("[") && s.endsWith("]")) return this.hasAttribute(s.slice(1, -1))
      return this.tagName === s.toUpperCase()
    })
  }
  querySelector(selector) {
    const walk = node => {
      for (const child of node.children) {
        if (child.matches(selector)) return child
        const hit = walk(child)
        if (hit) return hit
      }
      return null
    }
    return walk(this)
  }
  querySelectorAll(selector) {
    const out = []
    const walk = node => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child)
        walk(child)
      }
    }
    walk(this)
    return out
  }
  addEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`
    if (!this.listeners.has(key)) this.listeners.set(key, new Set())
    this.listeners.get(key).add(fn)
  }
  removeEventListener(type, fn, capture = false) {
    const key = `${type}:${Boolean(capture)}`
    this.listeners.get(key)?.delete(fn)
  }
  dispatch(type, event = {}, capture = true) {
    const key = `${type}:${Boolean(capture)}`
    for (const fn of [...(this.listeners.get(key) ?? [])]) fn(event)
  }
  getContext(type) {
    if (this.tagName !== "CANVAS") return null
    return this.ownerDocument.contextProvider?.(type, this) ?? null
  }
}

function createMockEnv({ reducedMotion = false, prefersDark = false, contextProvider = null, dpr = 1 } = {}) {
  const doc = {
    documentElement: null,
    contextProvider,
    createElement(tag) {
      return new MockElement(doc, tag)
    },
    createRange() {
      let startNode = null
      let startOffset = 0
      let endOffset = 0
      return {
        setStart(node, offset) {
          startNode = node
          startOffset = offset
        },
        setEnd(_node, offset) {
          endOffset = offset
        },
        getClientRects() {
          const parent = startNode?.parentElement
          if (!parent) return []
          if (parent.mockLineRects && endOffset - startOffset === startNode.data.length) {
            return parent.mockLineRects
          }
          if (parent.mockLineRects && parent.mockLineBreaks) {
            const lineIdx = parent.mockLineBreaks.findIndex(endIdx => startOffset < endIdx)
            const idx = lineIdx >= 0 ? lineIdx : parent.mockLineRects.length - 1
            return [parent.mockLineRects[idx]]
          }
          return [parent.getBoundingClientRect()]
        },
        getBoundingClientRect() {
          const rs = this.getClientRects()
          return rs[0] ?? { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }
        },
      }
    },
  }
  const win = {
    devicePixelRatio: dpr,
    listeners: new Map(),
    getComputedStyle(el) {
      const bag = { ...(el?.computedStyle ?? {}) }
      if (el?.style) {
        for (const [k, v] of el.style.props) bag[k] = v.value
      }
      return {
        getPropertyValue(prop) {
          if (prop in bag) return String(bag[prop])
          const camel = prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
          return camel in bag ? String(bag[camel]) : ""
        },
      }
    },
    matchMedia(query) {
      const matches = query.includes("prefers-reduced-motion")
        ? reducedMotion
        : query.includes("prefers-color-scheme: dark")
          ? prefersDark
          : false
      return { matches, addEventListener() {}, removeEventListener() {} }
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn)
    },
  }
  doc.defaultView = win
  doc.documentElement = new MockElement(doc, "html")
  const body = new MockElement(doc, "body")
  doc.documentElement.appendChild(body)

  const canvasEl = new MockElement(doc, "div")
  canvasEl.rect = { x: 20, y: 20, w: 640, h: 480 }
  canvasEl.computedStyle = { backgroundColor: "rgb(255, 255, 255)", borderTopLeftRadius: "12px" }
  body.appendChild(canvasEl)

  const stageEl = new MockElement(doc, "div")
  stageEl.rect = { x: 20, y: 68, w: 640, h: 420 }
  canvasEl.appendChild(stageEl)

  const rawEl = new MockElement(doc, "div")
  rawEl.rect = { x: 44, y: 84, w: 592, h: 120 }
  rawEl.textContent = "Raw unstructured prose transcript for distortion wave transition."
  stageEl.appendChild(rawEl)

  const formattedEl = new MockElement(doc, "div")
  formattedEl.rect = { x: 44, y: 84, w: 592, h: 160 }
  const h2 = new MockElement(doc, "h2")
  h2.setAttribute("data-voice-block-id", "b1")
  h2.rect = { x: 44, y: 84, w: 300, h: 32 }
  h2.computedStyle = { fontSize: "22px", fontWeight: "600", color: "rgb(29, 29, 31)" }
  h2.textContent = "Structured Summary"
  formattedEl.appendChild(h2)
  const p = new MockElement(doc, "p")
  p.setAttribute("data-voice-block-id", "b2")
  p.rect = { x: 44, y: 124, w: 560, h: 44 }
  p.computedStyle = { fontSize: "15px", fontWeight: "400", color: "rgb(29, 29, 31)" }
  p.textContent = "Clean structured note block rendered behind the wave crest."
  formattedEl.appendChild(p)
  stageEl.appendChild(formattedEl)

  const blocks = [
    { id: "b1", type: "heading", level: 2, text: "Structured Summary" },
    { id: "b2", type: "paragraph", text: "Clean structured note block rendered behind the wave crest." },
  ]

  return { doc, win, canvasEl, stageEl, rawEl, formattedEl, blocks }
}

// ---------------------------------------------------------------------------------------------
// 1. Module Isolation, CSS Packaging & Constants
// ---------------------------------------------------------------------------------------------

test("source imports only the content-only engine, has no React/ODS/icons, and no container renderer", () => {
  assert.doesNotMatch(tsSource, /from\s+["']react["']/)
  assert.doesNotMatch(tsSource, /@phil8-li\/open-design-system/)
  assert.doesNotMatch(tsSource, /@phil8-li\/open-icon-library/)
  const relative = [...tsSource.matchAll(/from\s+["'](\.\.?\/[^"']+)["']/g)].map(m => m[1])
  assert.deepEqual(relative, ["./siri-wave-transition.ts"])
  assert.doesNotMatch(tsSource, /<foreignObject/i)
  // The full-surface WebGL2 / Canvas2D renderer, rim, band and container canvas are gone.
  for (const token of ["getContext(\"webgl2\"", "#version 300 es", "one-waves-fallback-rim", "one-waves-fallback-band", "one-waves-canvas", "data-waves-active"]) {
    assert.ok(!tsSource.includes(token), `waves source must not contain ${token}`)
  }
})

test("stylesheet keeps the .one-waves-layer alias, drops every container rule, and builds cleanly with Tailwind + esbuild", async () => {
  const rules = cssText.replace(/\/\*[\s\S]*?\*\//g, "")
  for (const sel of SIRI_WAVE_BANNED_SELECTORS) assert.ok(!rules.includes(sel), `CSS must not style ${sel}`)
  assert.doesNotMatch(rules, /box-shadow|radial-gradient|data-waves-active/)
  assert.doesNotMatch(rules, /\.one-waves-layer\s*\{[^}]*(display:\s*none|overflow:\s*hidden)/)
  assert.match(cssText, /\.one-waves-layer/)
  assert.match(cssText, /--one-waves-/)
  assert.match(cssText, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(cssText, /@media\s*\(forced-colors:\s*active\)/)
  assert.match(cssText, /:where\(\.dark,\s*\[data-theme="dark"\],\s*\[data-color-scheme="dark"\]\)/)

  const processed = (await postcss([tailwind({ base: root, optimize: false })]).process(cssText, {
    from: resolve(root, "src/waves-transition.css"),
  })).css
  const bundled = (await build({
    stdin: { contents: processed, loader: "css", resolveDir: resolve(root, "src") },
    bundle: true,
    write: false,
    logLevel: "silent",
  })).outputFiles[0].text
  assert.ok(bundled.includes(".one-waves-layer"))
  assert.ok(!bundled.includes(".one-waves-canvas"))
  assert.ok(!bundled.includes(".one-waves-fallback-rim"))
})

test("exported constants and 5-tap white-preserving spectral kernel match exact spec", () => {
  // runWavesTransform delegates to Siri Wave, so the constants report its calm timings.
  assert.equal(WAVES_DURATION_MS, 980)
  assert.equal(WAVES_REVERSE_DURATION_MS, 680)
  assert.equal(WAVES_REDUCED_MOTION_MS, 160)
  assert.equal(WAVES_HANDOVER_MS, 120)

  assert.equal(WAVES_SPECTRUM_WEIGHTS.length, 5)
  const sums = [0, 0, 0]
  for (const [r, g, b] of WAVES_SPECTRUM_WEIGHTS) {
    sums[0] += r
    sums[1] += g
    sums[2] += b
  }
  assert.ok(Math.abs(sums[0] - 1) < 1e-9, `R sum ${sums[0]} !== 1`)
  assert.ok(Math.abs(sums[1] - 1) < 1e-9, `G sum ${sums[1]} !== 1`)
  assert.ok(Math.abs(sums[2] - 1) < 1e-9, `B sum ${sums[2]} !== 1`)
})

// ---------------------------------------------------------------------------------------------
// 2. OKLab Color Space & 6-Part Light Mode Optimization
// ---------------------------------------------------------------------------------------------

test("srgbToOklab and oklabToSrgb round-trip primaries, neutrals, and all 4 built-in palettes accurately", () => {
  const samples = [
    [0, 0, 0],
    [1, 1, 1],
    [0.5, 0.5, 0.5],
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [0.19, 0.53, 1.0],
  ]
  for (const palette of Object.values(WAVES_PALETTES)) {
    for (const mode of [palette.dark, palette.light]) {
      for (const [r, g, b] of [...mode.colors, mode.ahead, mode.behind]) {
        samples.push([r / 255, g / 255, b / 255])
      }
    }
  }
  for (const [r, g, b] of samples) {
    const [L, a, labB] = srgbToOklab(r, g, b)
    const [r2, g2, b2] = oklabToSrgb(L, a, labB)
    assert.ok(Math.abs(r - r2) < 1e-4, `R mismatch for (${r},${g},${b}): got ${r2}`)
    assert.ok(Math.abs(g - g2) < 1e-4, `G mismatch for (${r},${g},${b}): got ${g2}`)
    assert.ok(Math.abs(b - b2) < 1e-4, `B mismatch for (${r},${g},${b}): got ${b2}`)
  }
  // 0..255 inputs normalize gracefully into valid OKLab lightness [0, 1].
  const [L255] = srgbToOklab(255, 201, 21)
  assert.ok(L255 > 0.7 && L255 <= 1.0)
})

test("6-part Light Mode optimization applies exact multipliers and disables mono hairline", () => {
  const darkColor = resolveWaveStyle({ waveType: "vertical", light: false, palette: "colorful", pressure: 0.5 })
  const lightColor = resolveWaveStyle({ waveType: "vertical", light: true, palette: "colorful", pressure: 0.5 })
  const lightMono = resolveWaveStyle({ waveType: "vertical", light: true, palette: "mono", pressure: 0.5 })

  assert.ok(Math.abs(lightColor.strength / darkColor.strength - 0.6) < 1e-9)
  assert.ok(Math.abs(lightColor.rimStrength / darkColor.rimStrength - 0.6) < 1e-9)
  assert.ok(Math.abs(lightColor.gatherGlow / darkColor.gatherGlow - 0.6) < 1e-9)
  assert.ok(Math.abs(lightColor.hairlineOpacity / darkColor.hairlineOpacity - 0.6) < 1e-9)
  assert.ok(Math.abs(lightColor.blur / darkColor.blur - 0.35) < 1e-9)
  assert.ok(Math.abs(lightColor.blurBehind / darkColor.blurBehind - 0.5) < 1e-9)
  assert.ok(Math.abs(lightColor.aberration / darkColor.aberration - 0.45) < 1e-9)
  assert.equal(lightMono.hairlineOpacity, 0)
})

test("detectWavesLightMode resolves explicit overrides, luminance Y > 0.30, dark markers, and media fallback", () => {
  const { canvasEl, doc } = createMockEnv({ prefersDark: false })
  assert.equal(detectWavesLightMode(canvasEl, "light"), true)
  assert.equal(detectWavesLightMode(canvasEl, "dark"), false)
  assert.equal(detectWavesLightMode(canvasEl), true)

  canvasEl.computedStyle = { backgroundColor: "rgb(22, 22, 22)" }
  assert.equal(detectWavesLightMode(canvasEl), false)

  canvasEl.computedStyle = { backgroundColor: "rgba(0, 0, 0, 0)" }
  doc.documentElement.setAttribute("data-theme", "dark")
  assert.equal(detectWavesLightMode(canvasEl), false)

  doc.documentElement.removeAttribute("data-theme")
  doc.documentElement.setAttribute("class", "dark")
  assert.equal(detectWavesLightMode(canvasEl), false)

  const darkMediaEnv = createMockEnv({ prefersDark: true })
  darkMediaEnv.canvasEl.computedStyle = { backgroundColor: "transparent" }
  assert.equal(detectWavesLightMode(darkMediaEnv.canvasEl), false)
})

// ---------------------------------------------------------------------------------------------
// 3. Single-SDF Wave Scale, Front Kinematics & Field Evaluation
// ---------------------------------------------------------------------------------------------

test("computeWaveScale calibrates to 393x852 and clamps [0.6, 2.2]", () => {
  const ref = computeWaveScale(393, 852)
  assert.ok(Math.abs(ref.k - 1) < 1e-9)
  assert.ok(Math.abs(ref.vw - 393) < 1e-9)
  assert.ok(Math.abs(ref.vh - 852) < 1e-9)

  const tiny = computeWaveScale(100, 100)
  assert.equal(tiny.k, 0.6)

  const huge = computeWaveScale(3840, 2160)
  assert.equal(huge.k, 2.2)
})

test("computeWaveFront maintains exact anticipation-to-launch single-SDF invariants for arc and center ring", () => {
  const arc0 = computeWaveFront(0.0, { vw: 420, vh: 640, waveType: "vertical" })
  const arcPre = computeWaveFront(0.08, { vw: 420, vh: 640, waveType: "vertical" })
  const arcMid = computeWaveFront(0.35, { vw: 420, vh: 640, waveType: "vertical" })
  const arcLate = computeWaveFront(0.75, { vw: 420, vh: 640, waveType: "vertical" })
  const arcEnd = computeWaveFront(1.0, { vw: 420, vh: 640, waveType: "vertical" })

  // Anticipation contracts inward with positive gravity and zero launch energy.
  assert.equal(arc0.launched, 0)
  assert.equal(arcPre.launched, 0)
  assert.equal(arcPre.energy, 0)
  assert.ok(arcPre.gravity > 0)
  assert.ok(arcPre.radius < arc0.radius, "Anticipation should pull radius inward")

  // Post-launch expands monotonically with bowed ARC_SQUASH = 1.4 and clears all 4 corners.
  assert.equal(arcMid.launched, 1)
  assert.ok(arcMid.energy > 0)
  assert.ok(arcMid.radius > arcPre.radius)
  assert.ok(arcLate.radius > arcMid.radius)
  assert.ok(arcEnd.radius >= arcLate.radius)
  assert.ok(Math.abs(arcEnd.squash - 1.4) < 1e-6)
  assert.equal(arcEnd.hasCleared, true)

  // Every viewport corner is strictly behind the -60pt cover zone once hasCleared.
  for (const [cx, cy] of [[0, 0], [420, 0], [420, 640], [0, 640]]) {
    const sample = evaluateWaveField(cx, cy, arcEnd)
    assert.ok(sample.d < -60, `Corner (${cx},${cy}) expected d < -60, got ${sample.d}`)
  }

  // Center ring keeps squash = 1.0, ring = 1, and non-zero center hold mask.
  const ringMid = computeWaveFront(0.35, { vw: 420, vh: 640, waveType: "center" })
  assert.equal(ringMid.ring, 1)
  assert.equal(ringMid.squash, 1)
  assert.ok(ringMid.hold > 0)

  const atOrigin = evaluateWaveField(ringMid.ox, ringMid.oy, ringMid)
  assert.ok(Number.isFinite(atOrigin.d) && atOrigin.d < 0)
  assert.ok(Math.abs(Math.hypot(atOrigin.nx, atOrigin.ny) - 1) < 1e-6)
  assert.equal(atOrigin.held, 0)

  const far = evaluateWaveField(ringMid.ox + ringMid.hold * 3, ringMid.oy, ringMid)
  assert.equal(far.held, 1)
})

// ---------------------------------------------------------------------------------------------
// 4. Self-Calibrating Tap-Pressure EWMA & Style Scaling
// ---------------------------------------------------------------------------------------------

test("PressCalibration EWMA, combinePressSignal, and scaleStyleByPressure behave monotonically and accurately", () => {
  const cal = createPressCalibration()
  const usual = combinePressSignal({ lengthSec: 0.11 }, cal)
  const feather = combinePressSignal({ lengthSec: 0.025 }, cal)
  const firm = combinePressSignal({ lengthSec: 0.45 }, cal)
  const withForce = combinePressSignal({ lengthSec: 0.11, force: 0.85 }, cal)
  const withTouch = combinePressSignal({ lengthSec: 0.11, radiusPt: 42 }, cal)

  assert.ok(Math.abs(usual - 0.5) < 0.02)
  assert.ok(feather < usual && usual < firm)
  assert.ok(withForce > usual)
  assert.ok(withTouch > usual)

  // Clean taps update EWMA; bounces (<=0.02s) and drags (>=0.80s) are ignored.
  const ignoredShort = updatePressCalibration(cal, 0.01)
  assert.equal(ignoredShort.lengthCount, 0)
  const ignoredLong = updatePressCalibration(cal, 1.2)
  assert.equal(ignoredLong.lengthCount, 0)
  const learned = updatePressCalibration(cal, 0.22, 34)
  assert.equal(learned.lengthCount, 1)
  assert.equal(learned.radiusCount, 1)
  assert.ok(learned.lengthMean > cal.lengthMean)
  assert.ok(learned.radiusMean > cal.radiusMean)
  assert.ok(learned.lengthSpread >= 0.3 && learned.lengthSpread <= 0.8)
  assert.ok(learned.radiusSpread >= 0.16 && learned.radiusSpread <= 0.45)

  // Exact pressure power laws: pace = 1.8^-x, depth = 1.6^x, power = 1.5^x.
  const pMid = scaleStyleByPressure(0.5)
  assert.deepEqual(pMid, { pace: 1, depth: 1, power: 1 })
  const pLow = scaleStyleByPressure(0.0)
  assert.ok(Math.abs(pLow.pace - 1.8) < 1e-9)
  assert.ok(Math.abs(pLow.depth - 1 / 1.6) < 1e-9)
  assert.ok(Math.abs(pLow.power - 1 / 1.5) < 1e-9)
  const pHigh = scaleStyleByPressure(1.0)
  assert.ok(Math.abs(pHigh.pace - 1 / 1.8) < 1e-9)
  assert.ok(Math.abs(pHigh.depth - 1.6) < 1e-9)
  assert.ok(Math.abs(pHigh.power - 1.5) < 1e-9)

  // Effective style amplitude, lensWidth, aberration, and pull scale cleanly with pressure.
  const sLow = resolveWaveStyle({ pressure: 0.1 })
  const sMid = resolveWaveStyle({ pressure: 0.5 })
  const sHigh = resolveWaveStyle({ pressure: 0.9 })
  assert.ok(sLow.amplitude < sMid.amplitude && sMid.amplitude < sHigh.amplitude)
  assert.ok(sLow.lensWidth < sMid.lensWidth && sMid.lensWidth < sHigh.lensWidth)
  assert.ok(sLow.aberration < sMid.aberration && sMid.aberration < sHigh.aberration)
  assert.ok(sLow.pull < sMid.pull && sMid.pull < sHigh.pull)
})

// ---------------------------------------------------------------------------------------------
// 5. 100% Taint-Free Canvas2D Rasterizer
// ---------------------------------------------------------------------------------------------

test("rasterizeSurfaceToCanvas draws surface bg, borders, SVG primitives, wrapped text, and fallbackText while skipping [data-wave-skip]", () => {
  const ops = []
  const env = createMockEnv({
    contextProvider: type => (type === "2d" ? createMock2DContext(ops) : null),
  })

  // Toolbar with bottom border hairline + skipped Format button + inline SVG icon.
  const toolbar = env.doc.createElement("div")
  toolbar.rect = { x: 20, y: 20, w: 640, h: 44 }
  toolbar.computedStyle = {
    backgroundColor: "rgb(248, 248, 249)",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: "rgb(220, 220, 224)",
  }
  const svgIcon = env.doc.createElement("svg")
  svgIcon.setAttribute("viewBox", "0 0 24 24")
  svgIcon.rect = { x: 32, y: 32, w: 20, h: 20 }
  const circle = env.doc.createElement("circle")
  circle.setAttribute("cx", "12")
  circle.setAttribute("cy", "12")
  circle.setAttribute("r", "8")
  circle.setAttribute("fill", "currentColor")
  svgIcon.appendChild(circle)
  toolbar.appendChild(svgIcon)

  const skipBtn = env.doc.createElement("button")
  skipBtn.setAttribute("data-wave-skip", "")
  skipBtn.rect = { x: 520, y: 26, w: 120, h: 32 }
  skipBtn.textContent = "SHOULD_SKIP_BUTTON"
  toolbar.appendChild(skipBtn)
  env.canvasEl.appendChild(toolbar)

  // Multi-line wrapped paragraph via Range.getClientRects mock.
  const wrappedP = env.formattedEl.children[1]
  wrappedP.mockLineRects = [
    { left: 44, top: 124, width: 320, height: 20, right: 364, bottom: 144 },
    { left: 44, top: 146, width: 240, height: 20, right: 284, bottom: 166 },
  ]
  wrappedP.mockLineBreaks = [28, wrappedP.textContent.length]

  const canvas = rasterizeSurfaceToCanvas(env.canvasEl, {
    hideElements: [env.rawEl],
    fallbackText: {
      text: "Fallback bilingual 中文 transcript line",
      rect: { x: 24, y: 200, w: 300, h: 80 },
      sourceEl: wrappedP,
    },
  })

  assert.ok(canvas)
  assert.ok(canvas.width > 0 && canvas.height > 0)
  const drawnTexts = ops.filter(o => o.op === "fillText").map(o => o.text)
  assert.ok(drawnTexts.some(t => t.includes("Structured Summary")))
  assert.ok(drawnTexts.some(t => t.includes("Clean structured note block")))
  assert.ok(drawnTexts.some(t => t.includes("中文")))
  assert.ok(!drawnTexts.some(t => t.includes("SHOULD_SKIP_BUTTON")), "Skipped button must not rasterize")
  assert.ok(!drawnTexts.some(t => t.includes("Raw unstructured")), "Hidden element must not rasterize")
  assert.ok(ops.some(o => o.op === "arc"), "Inline SVG circle must paint via Canvas2D")
  assert.ok(ops.some(o => o.op === "stroke" && o.stroke === "rgb(220, 220, 224)"), "Toolbar hairline border must paint")
})

// ---------------------------------------------------------------------------------------------
// 6. startWavesAnticipation delegates to the word-only Siri Wave anticipation
// ---------------------------------------------------------------------------------------------

const bannedIn = el => SIRI_WAVE_BANNED_SELECTORS.flatMap(sel => el.querySelectorAll(sel))

function trackingContexts() {
  const requested = []
  return { requested, provider: type => { requested.push(type); return null } }
}

function gpuContexts() {
  const tracker = { created: {}, deleted: {}, texUploads: [], draws: [], uniforms: new Map(), requests: [], ops2d: [], clearColor: null }
  return {
    tracker,
    provider: (type, canvas) => {
      tracker.requests.push(type)
      if (type === "webgl2") {
        tracker.glCanvas = canvas
        return createMockWebGL2Context(tracker)
      }
      if (type === "2d") return createMock2DContext(tracker.ops2d)
      return null
    },
  }
}

function runOn(env, extra = {}) {
  return runWavesTransform({
    stageEl: env.stageEl,
    canvasEl: env.canvasEl,
    rawEl: env.rawEl,
    formattedEl: env.formattedEl,
    rawTranscript: env.rawEl.textContent,
    formattedBlocks: env.blocks,
    ...extra,
  })
}

test("startWavesAnticipation: word-only glaze in stageEl, causal pressure clock, WavesHandoff on release, zero residue", () => {
  const env = createMockEnv()
  const scheduler = new MockScheduler(1000)
  const cal = createPressCalibration()
  env.canvasEl.style.setProperty("border-color", "blue")

  const anticipation = startWavesAnticipation({
    canvasEl: env.canvasEl,
    stageEl: env.stageEl,
    origin: { x: 540, y: 40, width: 110, height: 32 },
    pointerEvent: { pointerType: "touch", width: 58, height: 58, pressure: 0.65 },
    scheduler,
    calibration: cal,
  })

  const glaze = env.stageEl.querySelector(".one-sw-layer")
  assert.ok(glaze, "glaze mounts inside stageEl")
  assert.equal(glaze.parentNode, env.stageEl)
  assert.ok(glaze.querySelectorAll(".one-sw-word").length > 0, "words only")
  assert.equal(env.canvasEl.getAttribute("data-waves-active"), null, "canvasEl is never flagged")
  assert.equal(env.canvasEl.style.getPropertyValue("transform"), "")
  assert.equal(env.canvasEl.style.getPropertyValue("filter"), "")
  assert.equal(bannedIn(env.doc.documentElement).length, 0)

  scheduler.step(80)
  anticipation.update({ pointerType: "touch", width: 64, height: 64, pressure: 0.8 })
  scheduler.step(120)
  assert.ok(anticipation.anticipationProgress > 0)
  assert.ok(anticipation.pressure > 0.5)
  assert.equal(env.canvasEl.style.getPropertyValue("border-color"), "blue")

  const handoff = anticipation.release()
  assert.strictEqual(anticipation.release(), handoff, "release() must be idempotent")
  assert.ok(handoff.holdDurationMs >= 200)
  assert.ok(handoff.pressure > 0.5)
  assert.ok(handoff.anticipationProgress > 0)
  assert.equal(handoff.preCapturedRawCanvas, null, "no surface rasterization")
  assert.equal(cal.lengthCount, 1, "Clean release updates press calibration")
  assert.equal(env.stageEl.querySelectorAll(".one-sw-layer").length, 0)
  assert.equal(env.canvasEl.style.getPropertyValue("transform"), "")
  assert.equal(env.canvasEl.style.getPropertyValue("border-color"), "blue")
})

test("startWavesAnticipation cancel() tears down synchronously without updating calibration; canvas-only callers mount nothing", () => {
  const env = createMockEnv()
  const scheduler = new MockScheduler(500)
  const cal = createPressCalibration()
  const anticipation = startWavesAnticipation({
    canvasEl: env.canvasEl,
    origin: { x: 300, y: 40 },
    scheduler,
    calibration: cal,
  })
  assert.equal(env.canvasEl.querySelectorAll(".one-sw-layer").length, 0, "canvasEl is never a mount")
  scheduler.step(100)
  anticipation.cancel()
  anticipation.cancel()
  assert.equal(cal.lengthCount, 0)
  assert.equal(env.canvasEl.getAttribute("data-waves-active"), null)
  assert.equal(env.canvasEl.style.getPropertyValue("transform"), "")
})

// ---------------------------------------------------------------------------------------------
// 7. runWavesTransform delegates to the content-only Siri Wave transform
// ---------------------------------------------------------------------------------------------

test("runWavesTransform plays content-only Siri Wave: without WebGL2 it falls back to in-place DOM lines; no rim or band, canvasEl untouched", async () => {
  const ctx = trackingContexts()
  const env = createMockEnv({ contextProvider: ctx.provider })
  env.formattedEl.style.setProperty("letter-spacing", "0.2px")
  const canvasStyle = env.canvasEl.getAttribute("style")
  const canvasKids = env.canvasEl.childNodes.length
  const scheduler = new MockScheduler(0)
  const phases = []
  let completed = 0
  const handle = runOn(env, {
    scheduler,
    palette: "ocean",
    waveType: "center",
    preCapturedRawCanvas: env.doc.createElement("canvas"),
    preCapturedFormattedCanvas: env.doc.createElement("canvas"),
    onPhaseChange: p => phases.push(p),
    onComplete: () => { completed++ },
  })
  const layer = env.stageEl.querySelector(".one-waves-layer")
  assert.ok(layer, "content layer keeps the .one-waves-layer alias hook")
  assert.ok(layer.className.includes("one-sw-layer"))
  assert.equal(layer.parentNode, env.stageEl)
  assert.equal(layer.getAttribute("aria-hidden"), "true")
  assert.ok(layer.querySelectorAll(".one-sw-word").length > 0)
  assert.equal(layer.getAttribute("data-sw-renderer"), "dom")
  assert.equal(layer.querySelectorAll("canvas").length, 0, "no canvas element without a GPU context")

  while (scheduler.queue.size > 0) {
    scheduler.step(16)
    assert.equal(bannedIn(env.doc.documentElement).length, 0)
    assert.equal(env.canvasEl.getAttribute("style"), canvasStyle)
    assert.equal(env.canvasEl.childNodes.length, canvasKids)
    assert.equal(env.canvasEl.getAttribute("data-waves-active"), null)
  }
  assert.deepEqual(ctx.requested, ["webgl2"], "asks once for a WebGL2 content canvas, never for a surface raster")
  assert.ok(scheduler.now() <= WAVES_DURATION_MS + 16)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(phases, ["prepare", "active", "reveal", "settle", "done"])
  assert.equal(completed, 1)
  assert.equal(env.stageEl.querySelector(".one-waves-layer"), null)
  assert.equal(env.formattedEl.style.getPropertyValue("letter-spacing"), "0.2px")
  assert.equal(env.formattedEl.style.getPropertyValue("opacity"), "")
})

test("runWavesTransform with a GPU: one transparent content-masked WebGL2 canvas inside stageEl, canvasEl untouched, zero residue", async () => {
  const gpu = gpuContexts()
  const env = createMockEnv({ contextProvider: gpu.provider })
  const canvasStyle = env.canvasEl.getAttribute("style")
  const canvasKids = env.canvasEl.childNodes.length
  const scheduler = new MockScheduler(0)
  let completed = 0
  const handle = runOn(env, { scheduler, palette: "ocean", waveType: "center", onComplete: () => { completed++ } })
  const layer = env.stageEl.querySelector(".one-waves-layer")
  assert.equal(layer.getAttribute("data-sw-renderer"), "webgl2")
  const canvases = layer.querySelectorAll("canvas")
  assert.equal(canvases.length, 1)
  assert.equal(canvases[0], gpu.tracker.glCanvas)
  assert.equal(canvases[0].getAttribute("class"), "one-sw-gl", "never the banned full-surface .one-waves-canvas")
  assert.deepEqual(gpu.tracker.clearColor, [0, 0, 0, 0])
  assert.equal(gpu.tracker.texUploads.length, 2, "raw and formatted content canvases")
  assert.ok(gpu.tracker.ops2d.some(o => o.op === "fillText" && o.text === "Structured"), "formatted words rasterized")
  assert.ok(!gpu.tracker.ops2d.some(o => o.op === "fillRect" && o.h > 3), "content canvases never get a background fill")
  while (scheduler.queue.size > 0) {
    scheduler.step(16)
    assert.equal(bannedIn(env.doc.documentElement).length, 0)
    assert.equal(env.canvasEl.getAttribute("style"), canvasStyle)
    assert.equal(env.canvasEl.childNodes.length, canvasKids)
  }
  assert.ok(gpu.tracker.draws.length > 30)
  assert.equal(await handle.finished, "completed")
  assert.equal(completed, 1)
  assert.equal(env.stageEl.querySelector(".one-waves-layer"), null)
  assert.equal(gpu.tracker.glCanvas.parentNode, null)
  assert.equal(gpu.tracker.deleted.texture, 2)
  assert.equal(gpu.tracker.glCanvas.width, 1)
  assert.equal(gpu.tracker.glCanvas.height, 1)
  disposeSiriWaveGlPool()
  assert.equal(gpu.tracker.lostContext, true)
})

test("split view keeps rawEl untouched; reverse direction runs 680ms", async () => {
  const env = createMockEnv()
  env.rawEl.rect = { x: 20, y: 80, w: 300, h: 200 }
  env.formattedEl.rect = { x: 340, y: 80, w: 300, h: 200 }
  const scheduler = new MockScheduler(0)
  const phases = []
  const handle = runOn(env, { direction: "formatted-to-raw", scheduler, onPhaseChange: p => phases.push(p) })
  assert.equal(env.stageEl.querySelector(".one-waves-layer").getAttribute("data-sw-split"), "true")
  while (scheduler.queue.size > 0) {
    assert.equal(env.rawEl.getAttribute("style"), null, "visible raw pane never written")
    scheduler.step(16)
  }
  assert.ok(scheduler.now() <= WAVES_REVERSE_DURATION_MS + 16)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(phases, ["prepare", "active", "reveal", "settle", "done"])
})

// ---------------------------------------------------------------------------------------------
// 8. Reduced Motion, Sync Fast Path, Interruption (`cancel`, `settle`, `pointerdown`) & SSR
// ---------------------------------------------------------------------------------------------

test("reducedMotion runs a 160ms opacity crossfade with zero layers or contexts", async () => {
  const ctx = trackingContexts()
  const env = createMockEnv({ reducedMotion: true, contextProvider: ctx.provider })
  const scheduler = new MockScheduler(0)
  let completed = 0
  const handle = runOn(env, { scheduler, onComplete: () => { completed++ } })
  assert.equal(env.stageEl.querySelectorAll(".one-sw-layer").length, 0)
  scheduler.step(70)
  const mid = parseFloat(env.formattedEl.style.getPropertyValue("opacity"))
  assert.ok(mid > 0 && mid < 1)
  assert.equal(env.formattedEl.style.getPropertyValue("filter"), "")
  scheduler.runUntilEmpty(20, 20)
  assert.ok(scheduler.now() <= WAVES_REDUCED_MOTION_MS + 20)
  assert.equal(await handle.finished, "completed")
  assert.equal(completed, 1)
  assert.deepEqual(ctx.requested, [])
  assert.equal(env.formattedEl.getAttribute("style"), null)
})

test("mid-flight cancel() and settle() are synchronous, idempotent, and restore pre-existing inline styles verbatim", async () => {
  for (const method of ["cancel", "settle"]) {
    const env = createMockEnv()
    env.rawEl.style.setProperty("color", "rgb(1, 2, 3)")
    env.formattedEl.style.setProperty("opacity", "0.9")
    const rawStyle = env.rawEl.getAttribute("style")
    const fmtStyle = env.formattedEl.getAttribute("style")
    const scheduler = new MockScheduler(0)
    let completed = 0
    const handle = runOn(env, { scheduler, onComplete: () => { completed++ } })
    scheduler.step(16)
    scheduler.step(180)
    handle[method]()
    handle[method]()
    assert.equal(env.stageEl.querySelectorAll(".one-sw-layer").length, 0)
    assert.equal(scheduler.queue.size, 0)
    assert.equal(env.rawEl.getAttribute("style"), rawStyle)
    assert.equal(env.formattedEl.getAttribute("style"), fmtStyle)
    assert.equal(await handle.finished, method === "cancel" ? "cancelled" : "completed")
    assert.equal(completed, method === "cancel" ? 0 : 1)
  }
})

test("pointerdown settles by default, overlapping run cancels previous run, and durationMs: 0 + detached SSR settle cleanly", async () => {
  const env = createMockEnv()
  const scheduler = new MockScheduler(0)
  const hPtr = runOn(env, { scheduler })
  env.stageEl.dispatch("pointerdown", {}, true)
  assert.equal(await hPtr.finished, "completed")
  assert.equal(env.stageEl.querySelectorAll(".one-sw-layer").length, 0)

  const hA = runOn(env, { scheduler })
  scheduler.step(16)
  const hB = runOn(env, { scheduler })
  assert.equal(await hA.finished, "cancelled")
  assert.equal(env.stageEl.querySelectorAll(".one-sw-layer").length, 1, "layers never stack")
  hB.cancel()
  assert.equal(await hB.finished, "cancelled")

  let instant = 0
  const hZero = runOn(env, { durationMs: 0, onComplete: () => { instant++ } })
  assert.equal(instant, 1)
  assert.equal(await hZero.finished, "completed")

  const detached = createMockEnv()
  detached.stageEl.remove()
  const hSsr = runOn(detached, {})
  assert.equal(await hSsr.finished, "completed")
})

test("anticipation handoff, hidden rawEl fallbackText, and settleOnPointerDown: false work end to end", async () => {
  const env = createMockEnv()
  env.rawEl.setAttribute("hidden", "")
  const scheduler = new MockScheduler(0)
  const anticipation = startWavesAnticipation({ canvasEl: env.canvasEl, stageEl: env.stageEl, origin: { x: 540, y: 40 }, scheduler })
  scheduler.step(120)
  const handoff = anticipation.release()
  const handle = runOn(env, {
    scheduler,
    handoff,
    settleOnPointerDown: false,
    rawTranscript: "Raw unstructured prose transcript for distortion wave transition.",
  })
  const layer = env.stageEl.querySelector(".one-waves-layer")
  assert.ok(layer.querySelectorAll(".one-sw-word").length > 0, "hidden raw falls back to the transcript")
  assert.equal(layer.querySelectorAll(".one-sw-line").filter(l => l.getAttribute("data-sw-side") === "source").length > 0, true, "the transcript dissolves in place")
  env.stageEl.dispatch("pointerdown", {}, true)
  assert.ok(env.stageEl.querySelector(".one-waves-layer"), "keeps running")
  scheduler.runUntilEmpty(16, 80)
  assert.equal(await handle.finished, "completed")
  assert.equal(env.rawEl.getAttribute("style"), null)
})

// ---------------------------------------------------------------------------------------------
// Regressions: F4 (Replay raw canvas), F5 (BlockNote list markers), F6 (WebGL2 edge/tier/split), F1 (mask alias)
// ---------------------------------------------------------------------------------------------

test("F5: rasterizeSurfaceToCanvas paints BlockNote numbered (1. 2. 3.) and bullet (•) markers inside ::before gutter instead of off-canvas -12px", () => {
  const ops = []
  const env = createMockEnv({
    contextProvider: type => (type === "2d" ? createMock2DContext(ops) : null),
  })
  const { doc, win } = env

  // Support getComputedStyle(el, "::before") returning pseudo-element gutter styles like BlockNote 0.54.
  const baseGetComputedStyle = win.getComputedStyle.bind(win)
  win.getComputedStyle = (el, pseudo) => {
    if (pseudo === "::before" && el?.beforeComputedStyle) {
      const bag = el.beforeComputedStyle
      return {
        getPropertyValue(prop) {
          if (prop in bag) return String(bag[prop])
          const camel = prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
          return camel in bag ? String(bag[camel]) : ""
        },
      }
    }
    return baseGetComputedStyle(el)
  }

  const rootEl = doc.createElement("div")
  rootEl.rect = { x: 100, y: 50, w: 600, h: 240 }
  rootEl.computedStyle = { backgroundColor: "#ffffff", color: "#0c1014" }
  doc.documentElement.appendChild(rootEl)

  const addBlockNoteListItem = (type, index, text, yOffset) => {
    const outer = doc.createElement("div")
    outer.setAttribute("class", "bn-block-outer")
    outer.setAttribute("data-node-type", "blockOuter")
    outer.setAttribute("data-voice-block-type", type)
    outer.rect = { x: 100, y: 50 + yOffset, w: 600, h: 30 }

    const innerBlock = doc.createElement("div")
    innerBlock.setAttribute("class", "bn-block")
    innerBlock.rect = { x: 100, y: 50 + yOffset, w: 600, h: 30 }

    const content = doc.createElement("div")
    content.setAttribute("class", "bn-block-content")
    content.setAttribute("data-content-type", type)
    if (index != null) content.setAttribute("data-index", String(index))
    content.rect = { x: 100, y: 50 + yOffset, w: 600, h: 30 }
    content.computedStyle = {
      display: "flex",
      paddingLeft: "0px",
      paddingTop: "3px",
      fontSize: "16px",
      lineHeight: "24px",
      color: "rgb(12, 16, 20)",
    }
    content.beforeComputedStyle = {
      content: type === "numberedListItem" ? `"${index}."` : '"•"',
      width: "24px",
      "min-width": "24px",
      "padding-right": "4px",
      "justify-content": "center",
      color: "rgb(12, 16, 20)",
    }

    const inline = doc.createElement("p")
    inline.setAttribute("class", "bn-inline-content")
    inline.rect = { x: 124, y: 53 + yOffset, w: 576, h: 24 }
    inline.computedStyle = { fontSize: "16px", lineHeight: "24px", color: "rgb(12, 16, 20)" }
    inline.textContent = text

    content.appendChild(inline)
    innerBlock.appendChild(content)
    outer.appendChild(innerBlock)
    rootEl.appendChild(outer)
  }

  addBlockNoteListItem("numberedListItem", 1, "First step", 0)
  addBlockNoteListItem("numberedListItem", 2, "Second step", 34)
  addBlockNoteListItem("numberedListItem", 3, "Third step", 68)
  addBlockNoteListItem("bulletListItem", null, "Bullet item", 104)

  const canvas = rasterizeSurfaceToCanvas(rootEl, { theme: "light" })
  assert.ok(canvas)

  const markerDraws = ops.filter(o => o.op === "fillText" && ["1.", "2.", "3.", "•"].includes(o.text))
  assert.deepEqual(
    markerDraws.map(m => m.text),
    ["1.", "2.", "3.", "•"],
    "must paint 1., 2., 3., and • once each (never duplicating outer wrappers or repeating 1.)",
  )
  for (const m of markerDraws) {
    assert.ok(m.x >= 0 && m.x <= 18, `marker ${m.text} painted inside [0, 18] gutter, got x=${m.x}`)
  }
})

