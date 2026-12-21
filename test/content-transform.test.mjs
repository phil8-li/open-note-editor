import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { fileURLToPath } from "node:url"

const MODULE_SPECIFIER = process.env.CONTENT_TRANSFORM_MODULE_PATH ?? "../dist/content-transform.js"
const mod = await import(MODULE_SPECIFIER)
const {
  REDUCED_MOTION_DURATION_MS,
  DEFAULT_MAX_WORDS,
  WORD_MATCH_LOOKAHEAD,
  FUZZY_MATCH_THRESHOLD,
  SYNTHETIC_LINE_HEIGHT_RATIO,
  RICH_CONTENT_SELECTOR,
  CONTENT_SKIP_SELECTOR,
  computeWaveMetric,
  createStyleLedger,
  cssPropertyName,
  diceSimilarity,
  estimateTextWidth,
  extractContentUnits,
  flipAt,
  matchContentUnits,
  matchWordSequence,
  normalizeWaveMetrics,
  normalizeWordKey,
  resolveWaveOrigin,
  runReducedMotionCrossfade,
  sanitizeRichClone,
  tokenizeContentText,
  toContentRect,
  unionRects,
} = mod

const sourcePath = fileURLToPath(new URL("../src/content-transform.ts", import.meta.url))
const source = await readFile(sourcePath, "utf8")

// ---------------------------------------------------------------------------------------------
// Deterministic DOM double with glyph-level layout and Range.getClientRects()
// ---------------------------------------------------------------------------------------------

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF01-\uFF60]/u
const r2 = n => Math.round(n * 100) / 100
const rectOf = r => ({ left: r.x, top: r.y, width: r.w, height: r.h, right: r.x + r.w, bottom: r.y + r.h, x: r.x, y: r.y })

class MockNode {
  constructor(doc) {
    this.ownerDocument = doc
    this.parentNode = null
    this.childNodes = []
  }
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null
  }
  remove() {
    if (!this.parentNode) return
    const kids = this.parentNode.childNodes
    const idx = kids.indexOf(this)
    if (idx >= 0) kids.splice(idx, 1)
    this.parentNode = null
  }
}

class MockText extends MockNode {
  constructor(doc, data) {
    super(doc)
    this.nodeType = 3
    this.data = String(data)
    this.glyphs = null
  }
  get textContent() {
    return this.data
  }
  get nodeValue() {
    return this.data
  }
  cloneNode() {
    return new MockText(this.ownerDocument, this.data)
  }
}

/** Browser-faithful inline style: optional property aliasing (mask-image ⇄ -webkit-mask-image). */
class MockStyle {
  constructor(owner, aliases) {
    this.owner = owner
    this.aliases = aliases ?? null
    this.props = new Map()
    this.calls = []
  }
  canon(name) {
    return this.aliases?.[name] ?? name
  }
  touch() {
    this.owner.hasStyleAttr = true
    this.owner.rawStyleAttr = null
  }
  setProperty(name, value, priority = "") {
    this.calls.push([name, String(value)])
    if (value === "" || value == null) return void this.removeProperty(name)
    this.props.set(this.canon(name), { value: String(value), priority: priority === "important" ? "important" : "" })
    this.touch()
  }
  getPropertyValue(name) {
    return this.props.get(this.canon(name))?.value ?? ""
  }
  getPropertyPriority(name) {
    return this.props.get(this.canon(name))?.priority ?? ""
  }
  removeProperty(name) {
    const key = this.canon(name)
    const prev = this.props.get(key)?.value ?? ""
    if (this.props.delete(key)) this.touch()
    return prev
  }
  get cssText() {
    return [...this.props].map(([k, { value, priority }]) => `${k}: ${value}${priority ? " !important" : ""};`).join(" ")
  }
  set cssText(text) {
    this.props.clear()
    for (const part of String(text).split(";")) {
      const at = part.indexOf(":")
      if (at <= 0) continue
      let value = part.slice(at + 1).trim()
      let priority = ""
      if (/!important$/u.test(value)) {
        priority = "important"
        value = value.replace(/\s*!important$/u, "")
      }
      this.props.set(this.canon(part.slice(0, at).trim()), { value, priority })
    }
    this.touch()
  }
}

class MockElement extends MockNode {
  constructor(doc, tag) {
    super(doc)
    this.nodeType = 1
    this.tagName = tag.toUpperCase()
    this.attrs = new Map()
    this.hasStyleAttr = false
    this.rawStyleAttr = null
    this.style = new MockStyle(this, doc.styleAliases)
    this.rect = null
    this.computed = {}
    this.pseudoComputed = {}
    this.checked = false
  }
  get hidden() {
    return this.attrs.has("hidden")
  }
  setAttribute(name, value) {
    if (name === "style") {
      this.style.cssText = String(value)
      this.hasStyleAttr = true
      this.rawStyleAttr = String(value)
      return
    }
    this.attrs.set(name, String(value))
  }
  getAttribute(name) {
    if (name === "style") return this.hasStyleAttr ? (this.rawStyleAttr ?? this.style.cssText) : null
    return this.attrs.has(name) ? this.attrs.get(name) : null
  }
  hasAttribute(name) {
    return this.getAttribute(name) !== null
  }
  removeAttribute(name) {
    if (name === "style") {
      this.style.props.clear()
      this.hasStyleAttr = false
      this.rawStyleAttr = null
      return
    }
    this.attrs.delete(name)
  }
  get attributes() {
    return [...this.attrs].map(([name, value]) => ({ name, value }))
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
  removeChild(child) {
    child.remove()
    return child
  }
  replaceChild(next, prev) {
    const idx = this.childNodes.indexOf(prev)
    if (idx < 0) throw new Error("not a child")
    next.remove()
    next.parentNode = this
    this.childNodes[idx] = next
    prev.parentNode = null
    return prev
  }
  get children() {
    return this.childNodes.filter(n => n.nodeType === 1)
  }
  get textContent() {
    return this.childNodes.map(n => n.textContent).join("")
  }
  get className() {
    return this.getAttribute("class") ?? ""
  }
  descendants() {
    return this.children.flatMap(c => [c, ...c.descendants()])
  }
  cloneNode(deep = false) {
    const copy = new MockElement(this.ownerDocument, this.tagName)
    for (const [k, v] of this.attrs) copy.attrs.set(k, v)
    if (this.hasStyleAttr) copy.setAttribute("style", this.getAttribute("style"))
    copy.computed = { ...this.computed }
    copy.pseudoComputed = { ...this.pseudoComputed }
    copy.checked = this.checked
    if (deep) for (const kid of this.childNodes) copy.appendChild(kid.cloneNode(true))
    return copy
  }
  getBoundingClientRect() {
    return rectOf(this.rect ?? { x: 0, y: 0, w: 0, h: 0 })
  }
}

function textNodesIn(node) {
  const out = []
  for (const kid of node.childNodes) {
    if (kid.nodeType === 3) out.push(kid)
    else out.push(...textNodesIn(kid))
  }
  return out
}

/** Exact per-glyph range geometry; glyphs on one line merge into one client rect. */
class GlyphRange {
  constructor(doc) {
    this.doc = doc
  }
  setStart(node, offset) {
    this.sn = node
    this.so = offset
  }
  setEnd(node, offset) {
    this.en = node
    this.eo = offset
  }
  getClientRects() {
    const glyphs = []
    if (this.sn === this.en) glyphs.push(...(this.sn.glyphs ?? []).slice(this.so, this.eo))
    else {
      const all = textNodesIn(this.doc.documentElement)
      const a = all.indexOf(this.sn)
      const b = all.indexOf(this.en)
      for (let i = a; i <= b; i++) {
        const g = all[i].glyphs ?? []
        glyphs.push(...g.slice(i === a ? this.so : 0, i === b ? this.eo : g.length))
      }
    }
    const lines = []
    for (const g of glyphs) {
      if (!g || g.w <= 0) continue
      const last = lines[lines.length - 1]
      if (last && last.y === g.y) last.right = Math.max(last.right, g.x + g.w)
      else lines.push({ x: g.x, y: g.y, right: g.x + g.w, h: g.h })
    }
    return lines.map(l => rectOf({ x: l.x, y: l.y, w: l.right - l.x, h: l.h }))
  }
}

/** Coarse range (like other engines' mocks): every range returns its owner's full line boxes. */
class CoarseRange {
  setStart(node) {
    this.node = node
  }
  setEnd() {}
  getClientRects() {
    const owner = this.node?.parentElement
    return (owner?.lineRects ?? []).map(rectOf)
  }
}

/** Zero-geometry range (JSDOM): rects exist but have no area. */
class ZeroRange {
  setStart() {}
  setEnd() {}
  getClientRects() {
    return [rectOf({ x: 0, y: 0, w: 0, h: 0 })]
  }
}

function createDoc({ range = "glyph", aliases = null } = {}) {
  const counters = { createElement: 0 }
  const win = {
    getComputedStyle(el, pseudo) {
      const src = pseudo ? el.pseudoComputed?.[pseudo] ?? {} : el.computed ?? {}
      return {
        getPropertyValue(prop) {
          return (pseudo ? "" : el.style.getPropertyValue(prop)) || src[prop] || ""
        },
      }
    },
    matchMedia: () => ({ matches: false }),
  }
  const doc = {
    defaultView: win,
    styleAliases: aliases,
    counters,
    createElement(tag) {
      counters.createElement++
      return new MockElement(doc, tag)
    },
    createTextNode(text) {
      return new MockText(doc, text)
    },
  }
  if (range === "glyph") doc.createRange = () => new GlyphRange(doc)
  else if (range === "coarse") doc.createRange = () => new CoarseRange()
  else if (range === "zero") doc.createRange = () => new ZeroRange()
  doc.documentElement = new MockElement(doc, "html")
  return { doc, win }
}

function h(doc, tag, attrs = {}, ...kids) {
  const el = doc.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue
    el.setAttribute(k, v === true ? "" : String(v))
  }
  for (const kid of kids.flat()) {
    if (kid == null) continue
    el.appendChild(typeof kid === "string" ? doc.createTextNode(kid) : kid)
  }
  return el
}

/** Word-wrapping glyph layout: Latin 0.5em, CJK 1em, spaces 0.25em; glyph height 1.25em. */
function layoutText(el, { x, y, width, fontSize = 16, lineH = 24 }) {
  const glyphH = fontSize * 1.25
  const chars = []
  for (const n of textNodesIn(el)) {
    n.glyphs = new Array(n.data.length)
    for (let i = 0; i < n.data.length; i++) chars.push({ n, i, ch: n.data[i] })
  }
  const adv = ch => (/\s/u.test(ch) ? fontSize * 0.25 : CJK.test(ch) ? fontSize : fontSize * 0.5)
  const units = []
  let cur = null
  for (const c of chars) {
    if (/\s/u.test(c.ch) || CJK.test(c.ch)) {
      if (cur) units.push(cur)
      cur = null
      units.push([c])
    } else (cur ??= []).push(c)
  }
  if (cur) units.push(cur)
  let cx = x
  let line = 0
  for (const u of units) {
    const w = u.reduce((s, c) => s + adv(c.ch), 0)
    const isSpace = u.length === 1 && /\s/u.test(u[0].ch)
    if (!isSpace && cx + w > x + width + 0.001 && cx > x) {
      line++
      cx = x
    }
    for (const c of u) {
      const a = adv(c.ch)
      c.n.glyphs[c.i] = { x: cx, y: y + line * lineH + (lineH - glyphH) / 2, w: a, h: glyphH }
      cx += a
    }
  }
  el.rect = { x, y, w: width, h: (line + 1) * lineH }
  return el.rect
}

const BASE_TYPE = {
  "font-family": "Inter, sans-serif",
  "font-size": "16px",
  "font-weight": "400",
  "font-style": "normal",
  "line-height": "24px",
  "letter-spacing": "0.1px",
  color: "rgb(29, 29, 31)",
}

/** BlockNote v0.54-shaped document built from block specs, laid out top-to-bottom. */
function buildNote(doc, specs, { x = 40, y = 20, width = 560 } = {}) {
  const root = h(doc, "div", { class: "bn-container" })
  root.computed = { ...BASE_TYPE }
  const editor = h(doc, "div", { class: "bn-editor ProseMirror", contenteditable: "true" })
  const group = h(doc, "div", { class: "bn-block-group", "data-node-type": "blockGroup" })
  editor.appendChild(group)
  root.appendChild(editor)
  const refs = {}
  let cy = y
  for (const spec of specs) {
    const outer = h(doc, "div", { class: "bn-block-outer", "data-node-type": "blockOuter", "data-id": spec.id })
    const container = h(doc, "div", { class: "bn-block", "data-node-type": "blockContainer", "data-id": spec.id })
    outer.appendChild(container)
    group.appendChild(outer)
    if (spec.type === "image") {
      const content = h(doc, "div", { class: "bn-block-content", "data-content-type": "image", "data-url": spec.src })
      const wrapper = h(doc, "div", { class: "bn-file-block-content-wrapper" })
      const media = h(doc, "div", { class: "bn-visual-media-wrapper" })
      const img = h(doc, "img", { class: "bn-visual-media", src: spec.src, alt: "", id: `img-node-${spec.id}`, contenteditable: "false", draggable: "true" })
      img.computed = { "border-radius": "8px" }
      content.computed = { "border-radius": "0px" }
      media.append(img, h(doc, "div", { class: "bn-resize-handle" }), h(doc, "div", { class: "bn-resize-handle" }))
      wrapper.append(media, h(doc, "p", { class: "bn-file-caption" }, spec.caption ?? "Image caption words"), h(doc, "button", {}, "Replace"))
      content.appendChild(wrapper)
      container.appendChild(content)
      const rect = { x, y: cy, w: 320, h: 180 }
      content.rect = rect
      img.rect = rect
      outer.rect = { ...rect, w: width }
      refs[spec.id] = { outer, content, img }
      cy += rect.h + 8
      continue
    }
    const attrs = { class: "bn-block-content", "data-content-type": spec.type }
    if (spec.type === "heading") attrs["data-level"] = String(spec.level ?? 2)
    if (spec.index !== undefined) attrs["data-index"] = String(spec.index)
    if (spec.type === "checkListItem") attrs["data-checked"] = spec.checked ? "true" : "false"
    const content = h(doc, "div", attrs)
    let input = null
    if (spec.type === "checkListItem") {
      input = h(doc, "input", { type: "checkbox" })
      input.checked = Boolean(spec.checked)
      content.appendChild(h(doc, "div", {}, input))
    }
    const tag = spec.type === "heading" ? `h${spec.level ?? 2}` : spec.type === "quote" ? "blockquote" : "p"
    const inline = h(doc, tag, { class: "bn-inline-content" }, ...(Array.isArray(spec.text) ? spec.text : [spec.text]))
    const fontSize = spec.type === "heading" ? (spec.level === 3 ? 20 : 24) : 16
    const lineH = spec.type === "heading" ? 32 : 24
    if (spec.type === "heading") inline.computed = { "font-size": `${fontSize}px`, "font-weight": "600", "line-height": `${lineH}px` }
    if (spec.type === "quote") inline.computed = { "border-left-width": "2px", "border-left-color": "rgb(125, 121, 122)" }
    content.appendChild(inline)
    container.appendChild(content)
    const indent = ["bulletListItem", "numberedListItem", "checkListItem"].includes(spec.type) ? 24 : spec.type === "quote" ? 14 : 0
    const box = layoutText(inline, { x: x + indent, y: cy, width: width - indent, fontSize, lineH })
    content.rect = { x, y: cy, w: width, h: box.h }
    outer.rect = { ...content.rect }
    if (input) input.rect = { x: x + 4, y: cy + 5, w: 12, h: 14 }
    refs[spec.id] = { outer, content, inline, input }
    cy += box.h + 8
  }
  root.rect = { x, y, w: width, h: cy - y }
  editor.rect = { ...root.rect }
  group.rect = { ...root.rect }
  return { root, refs }
}

function mountStage(doc, child, rect = { x: 0, y: 0, w: 640, h: 1200 }) {
  const stage = h(doc, "div", { class: "one-format-stage", "aria-hidden": "true" })
  stage.rect = rect
  doc.documentElement.appendChild(stage)
  if (child) stage.appendChild(child)
  return stage
}

function noteExtraction(specs, options = {}, layout) {
  const { doc } = createDoc()
  const { root, refs } = buildNote(doc, specs, layout)
  const stage = mountStage(doc, root)
  const extraction = extractContentUnits(root, stage.getBoundingClientRect(), options)
  return { doc, root, refs, stage, extraction }
}

function wordRectFromGlyphs(textNode, start, end) {
  const g = textNode.glyphs.slice(start, end)
  const x0 = Math.min(...g.map(q => q.x))
  const x1 = Math.max(...g.map(q => q.x + q.w))
  return { x: r2(x0), y: r2(g[0].y), w: r2(x1 - x0), h: r2(g[0].h) }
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
      const batch = [...pending.values()]
      pending.clear()
      for (const cb of batch) cb(now)
    },
    pendingCount: () => pending.size,
  }
}

const RAW_EN =
  "Thursday deck review. The team agreed to meet on Thursday morning to review the full launch deck together. " +
  "Finance contributions will be included before the design review next week. Megan suggested moving the deadline " +
  "so everyone can verify the figures carefully. Action items will be tracked in the shared engineering checklist."

const FORMATTED_EN = [
  { id: "d-h2", type: "heading", level: 2, text: "Weekly summary" },
  { id: "d-h3", type: "heading", level: 3, text: "Thursday deck review" },
  { id: "d-p", type: "paragraph", text: "The team agreed to meet on Thursday morning to review the full launch deck together." },
  { id: "d-b", type: "bulletListItem", text: "Finance contributions will be included before the design review next week." },
  { id: "d-n", type: "numberedListItem", index: 1, text: "Megan suggested moving the deadline so everyone can verify the figures carefully." },
  { id: "d-c", type: "checkListItem", checked: false, text: "Action items will be tracked in the shared engineering checklist." },
]

const CJK_SENTENCE = "中文排版需要确认行距、标点避头尾以及深浅模式下的对比度表现。"

// ---------------------------------------------------------------------------------------------
// 1. SSR safety, purity and constants
// ---------------------------------------------------------------------------------------------

test("module is SSR-safe: imports with throwing window/document globals and runs without any DOM", async () => {
  const trap = {
    configurable: true,
    get() {
      throw new Error("content-transform touched a DOM global at import time")
    },
  }
  Object.defineProperty(globalThis, "window", trap)
  Object.defineProperty(globalThis, "document", trap)
  let fresh
  try {
    fresh = await import(`${MODULE_SPECIFIER}?ssr-import=${Date.now()}`)
  } finally {
    delete globalThis.window
    delete globalThis.document
  }
  assert.equal(typeof fresh.extractContentUnits, "function")
  assert.equal(typeof globalThis.window, "undefined")
  assert.equal(typeof globalThis.document, "undefined")

  const empty = fresh.extractContentUnits(null)
  assert.deepEqual(empty, { words: [], markers: [], rich: [], bounds: { x: 0, y: 0, w: 0, h: 0 } })

  const synthetic = fresh.extractContentUnits(null, { x: 0, y: 0, width: 400, height: 300 }, { fallbackText: "Hello world" })
  assert.deepEqual(synthetic.words.map(w => w.text), ["Hello", "world"])
  assert.ok(synthetic.words.every(w => w.rect.w > 0 && w.rect.h > 0))

  const matched = fresh.matchContentUnits(null, undefined)
  assert.equal(matched.matchRatio, 1)
  assert.equal(matched.matchedWords.length + matched.enteredWords.length + matched.exitedWords.length, 0)

  const ledger = fresh.createStyleLedger()
  ledger.setStyle(null, "opacity", "0")
  ledger.restoreAll()
  assert.equal(ledger.size, 0)

  const handle = fresh.runReducedMotionCrossfade({ durationMs: 0 })
  assert.equal(await handle.finished, "completed")
  assert.equal(fresh.prefersReducedMotion(), false)
})

test("Intl.Segmenter is read lazily; without it CJK still groups into natural tokens", async () => {
  const original = Intl.Segmenter
  let fresh
  try {
    delete Intl.Segmenter
    fresh = await import(`${MODULE_SPECIFIER}?no-segmenter=${Date.now()}`)
    const tokens = fresh.tokenizeContentText(CJK_SENTENCE)
    assert.equal(tokens.map(t => t.text).join(""), CJK_SENTENCE)
    assert.ok(tokens.length <= Math.ceil(Array.from(CJK_SENTENCE).length / 1.8), `fallback tokens: ${tokens.length}`)
    assert.ok(tokens.every(t => !/^[\p{P}\p{S}]+$/u.test(t.text)), "punctuation never stands alone")
    assert.ok(tokens.every(t => Array.from(t.text).length <= 4))
  } finally {
    Intl.Segmenter = original
  }
  assert.equal(typeof Intl.Segmenter, "function")
})

test("pure DOM/TS: zero React, design-system, icon-library or runtime imports", () => {
  assert.doesNotMatch(source, /^\s*import\s/mu, "content-transform has no runtime imports")
  assert.doesNotMatch(source, /from\s+["']react/u)
  assert.doesNotMatch(source, /@phil8-li\/open-design-system/u)
  assert.doesNotMatch(source, /@phil8-li\/open-icon-library/u)
  assert.doesNotMatch(source, /^(?:const|let|var)\s+\w+\s*=\s*(?:window|document|new Intl)/mu)
})

test("exports the contract constants and selectors", () => {
  assert.equal(REDUCED_MOTION_DURATION_MS, 140)
  assert.equal(DEFAULT_MAX_WORDS, 220)
  assert.equal(WORD_MATCH_LOOKAHEAD, 28)
  assert.equal(FUZZY_MATCH_THRESHOLD, 0.55)
  assert.equal(SYNTHETIC_LINE_HEIGHT_RATIO, 1.55)
  for (const sel of ['[data-content-type="image"]', '[data-content-type="codeBlock"]', '[data-content-type="file"]', "figure", "table", "pre", "img", "video", "audio", "iframe"]) {
    assert.ok(RICH_CONTENT_SELECTOR.includes(sel), sel)
  }
  for (const sel of [".bn-side-menu", ".bn-formatting-toolbar", ".bn-suggestion-menu", ".one-block-format-pill", ".one-format-pills", '[aria-hidden="true"]', "style", "script"]) {
    assert.ok(CONTENT_SKIP_SELECTOR.includes(sel), sel)
  }
})

// ---------------------------------------------------------------------------------------------
// 2. Bilingual tokenization & normalization
// ---------------------------------------------------------------------------------------------

test("Latin tokens split on whitespace and keep attached punctuation with exact offsets", () => {
  const text = "Hello, world — rhythm.  “Quoted” e.g. don’t"
  const tokens = tokenizeContentText(text)
  assert.deepEqual(tokens.map(t => t.text), ["Hello,", "world", "—", "rhythm.", "“Quoted”", "e.g.", "don’t"])
  for (const t of tokens) {
    assert.equal(text.slice(t.start, t.end), t.text)
    assert.equal(t.isCjk, false)
  }
})

test("CJK tokens use Intl.Segmenter, attach kinsoku punctuation and group lone characters (1–3 chars)", () => {
  const tokens = tokenizeContentText(CJK_SENTENCE)
  const texts = tokens.map(t => t.text)
  assert.equal(texts.join(""), CJK_SENTENCE)
  assert.ok(tokens.every(t => t.isCjk))
  assert.ok(texts.every(t => !/^[\p{P}\p{S}]+$/u.test(t)), `no standalone punctuation: ${texts.join("|")}`)
  assert.ok(texts.includes("行距、"), "closing 、 travels with the previous word")
  assert.ok(texts[texts.length - 1].endsWith("。"))
  assert.ok(texts.includes("避头尾"), "lone characters 避|头|尾 group into one token")
  for (const t of texts) {
    const core = Array.from(t.replace(/[\p{P}\p{S}]/gu, "")).length
    assert.ok(core >= 1 && core <= 3, `token core length 1–3: ${t}`)
  }
  assert.ok(tokens.length <= Array.from(CJK_SENTENCE).length / 2, `${tokens.length} tokens for ${CJK_SENTENCE.length} chars`)

  const opening = tokenizeContentText("使用Playwright进行测试（重要）的事").map(t => t.text)
  assert.ok(opening.includes("Playwright"))
  assert.ok(opening.includes("（重要）"), `opening punctuation attaches forward: ${opening.join("|")}`)
  assert.equal(tokenizeContentText("使用Playwright进行").find(t => t.text === "Playwright").isCjk, false)
})

test("normalizeWordKey lowercases, strips outer punctuation and folds apostrophes", () => {
  assert.equal(normalizeWordKey("Rhythm."), "rhythm")
  assert.equal(normalizeWordKey("“Hello,”"), "hello")
  assert.equal(normalizeWordKey("don’t"), "don't")
  assert.equal(normalizeWordKey("e.g."), "e.g")
  assert.equal(normalizeWordKey("—"), "—")
  assert.equal(normalizeWordKey("行距、"), "行距")
  assert.equal(normalizeWordKey("（重要）"), "重要")
  assert.equal(normalizeWordKey("checklist:"), normalizeWordKey("Checklist"))
})

test("estimateTextWidth uses the proportional synthetic advances", () => {
  assert.equal(estimateTextWidth("abcd", 20), 4 * 20 * 0.54)
  assert.equal(estimateTextWidth("中文", 20), 40)
  assert.equal(estimateTextWidth("行距。", 10), 30)
  assert.equal(r2(estimateTextWidth("a b", 10)), r2(10 * 0.54 * 2 + 10 * 0.28))
})

// ---------------------------------------------------------------------------------------------
// 3. Word extraction (measured geometry, typography, skip filter)
// ---------------------------------------------------------------------------------------------

test("extracts Latin WordUnits with exact Range-measured stage-relative rects and typography", () => {
  const { doc } = createDoc()
  const { root, refs } = buildNote(doc, [
    { id: "h", type: "heading", level: 2, text: "Weekly review" },
    { id: "p", type: "paragraph", text: "The team agreed to meet on Thursday morning to review the full launch deck." },
  ], { x: 40, y: 120, width: 300 })
  const stage = mountStage(doc, root, { x: 10, y: 100, w: 640, h: 600 })
  const out = extractContentUnits(root, stage.getBoundingClientRect(), { idPrefix: "src" })

  assert.deepEqual(out.words.map(w => w.text), [
    "Weekly", "review", "The", "team", "agreed", "to", "meet", "on", "Thursday", "morning", "to", "review", "the", "full", "launch", "deck.",
  ])
  assert.equal(out.words[0].id, "src-w0")
  assert.deepEqual(out.words.map(w => w.wordIndex), out.words.map((_w, i) => i))

  const pText = refs.p.inline.childNodes[0]
  const expectThe = wordRectFromGlyphs(pText, 0, 3)
  assert.deepEqual(out.words[2].rect, { x: expectThe.x - 10, y: expectThe.y - 100, w: expectThe.w, h: expectThe.h })
  const deckAt = pText.data.indexOf("deck.")
  const expectDeck = wordRectFromGlyphs(pText, deckAt, deckAt + 5)
  assert.deepEqual(out.words[15].rect, { x: expectDeck.x - 10, y: expectDeck.y - 100, w: expectDeck.w, h: expectDeck.h })
  assert.equal(out.words[15].norm, "deck")

  const heading = out.words[0]
  assert.equal(heading.blockId, "h")
  assert.equal(heading.blockType, "heading")
  assert.equal(heading.headingLevel, 2)
  assert.equal(heading.typography.fontSize, 24)
  assert.equal(heading.typography.fontWeight, "600")
  assert.equal(heading.typography.lineHeight, 32)
  assert.equal(heading.typography.fontFamily, "Inter, sans-serif")

  const body = out.words[2]
  assert.equal(body.blockId, "p")
  assert.equal(body.blockType, "paragraph")
  assert.equal("headingLevel" in body, false)
  assert.deepEqual(
    { ...body.typography },
    {
      font: "normal 400 16px / 24px Inter, sans-serif",
      fontFamily: "Inter, sans-serif",
      fontSize: 16,
      fontWeight: "400",
      fontStyle: "normal",
      lineHeight: 24,
      letterSpacing: "0.1px",
      color: "rgb(29, 29, 31)",
      textDecoration: "none",
    },
  )

  // 300px column wraps the paragraph: line indices increase monotonically across visual lines.
  assert.equal(out.words[0].lineIndex, 0)
  assert.equal(out.words[2].lineIndex, 1)
  const lines = [...new Set(out.words.map(w => w.lineIndex))]
  assert.ok(lines.length >= 3, `paragraph wraps onto >= 2 lines: ${lines}`)
  for (let i = 1; i < out.words.length; i++) assert.ok(out.words[i].lineIndex >= out.words[i - 1].lineIndex)
  for (const w of out.words.filter(q => q.lineIndex === out.words[2].lineIndex)) assert.equal(w.rect.y, out.words[2].rect.y)

  assert.deepEqual(out.bounds, unionRects(out.words.map(w => w.rect)))
})

test("tokens spanning inline marks become one WordUnit; marks keep their own typography", () => {
  const { doc } = createDoc()
  const strong = h(doc, "strong", {}, "er")
  strong.computed = { "font-weight": "700" }
  const struck = h(doc, "s", {}, "gone")
  struck.computed = { "text-decoration-line": "line-through" }
  const em = h(doc, "em", {}, "tilted")
  em.computed = { "font-style": "italic" }
  const { root, refs } = buildNote(doc, [{ id: "p", type: "paragraph", text: ["Bold", strong, ", next ", struck, " and ", em] }])
  const stage = mountStage(doc, root)
  const out = extractContentUnits(root, stage.getBoundingClientRect())
  assert.deepEqual(out.words.map(w => w.text), ["Bolder,", "next", "gone", "and", "tilted"])
  const first = out.words[0]
  const nodes = textNodesIn(refs.p.inline)
  const x0 = nodes[0].glyphs[0].x
  const x1 = nodes[2].glyphs[0].x + nodes[2].glyphs[0].w
  assert.equal(first.rect.x, x0)
  assert.equal(r2(first.rect.w), r2(x1 - x0))
  assert.equal(out.words[2].typography.textDecoration, "line-through")
  assert.equal(out.words[4].typography.fontStyle, "italic")
  assert.equal(out.words[1].typography.textDecoration, "none")
})

test("a viewport or block filter rejects entire blocks before measuring or cloning", () => {
  const specs = [
    { id: "a", type: "paragraph", text: "first words here" },
    { id: "b", type: "paragraph", text: "second" },
    { id: "c", type: "image", src: "photo.png" },
  ]
  const { root, refs, stage } = noteExtraction(specs)
  const box = stage.getBoundingClientRect()
  let clones = 0
  const clone = refs.c.content.cloneNode.bind(refs.c.content)
  refs.c.content.cloneNode = deep => { clones++; return clone(deep) }
  const first = extractContentUnits(root, box, { viewport: { top: 0, bottom: refs.b.outer.rect.y } })
  assert.deepEqual(first.words.map(w => w.text), ["first", "words", "here"])
  assert.equal(first.rich.length, 0)
  assert.equal(clones, 0)
  const filtered = extractContentUnits(root, box, { blockIds: new Set(["b", "c"]), cloneRich: false })
  assert.deepEqual(filtered.words.map(w => w.text), ["second"])
  assert.equal(filtered.rich[0].sourceEl, refs.c.content)
  assert.equal(clones, 0)
  assert.notEqual(filtered.rich[0].clone, refs.c.content)
  assert.equal(filtered.rich[0].clone, filtered.rich[0].clone)
  assert.equal(clones, 1)
  const none = extractContentUnits(root, box, { viewport: { top: -100, bottom: 0 }, blocks: specs })
  assert.deepEqual(none.words, [], "culled content must not be synthesized again")
  const fine = extractContentUnits(root, box, { maxWords: 100, cloneRich: false })
  assert.deepEqual(mod.coalesceContentWords(fine, 2), extractContentUnits(root, box, { maxWords: 2 }).words)
})

test("skip filter ignores floating chrome, aria-hidden, style/script and display:none (root inside an aria-hidden stage still extracts)", () => {
  const { doc } = createDoc()
  const hiddenSpan = h(doc, "span", { "aria-hidden": "true" }, "HIDDEN")
  const gone = h(doc, "span", {}, "GONE")
  gone.computed = { display: "none" }
  const hiddenAttr = h(doc, "span", { hidden: true }, "ATTRHIDDEN")
  const { root } = buildNote(doc, [{ id: "p", type: "paragraph", text: ["Visible ", hiddenSpan, gone, hiddenAttr, "words"] }])
  root.appendChild(h(doc, "div", { class: "bn-side-menu" }, "Drag handle"))
  root.appendChild(h(doc, "div", { class: "bn-formatting-toolbar" }, "Bold Italic"))
  root.appendChild(h(doc, "div", { class: "bn-suggestion-menu" }, "Heading"))
  root.appendChild(h(doc, "div", { class: "one-format-pills" }, h(doc, "button", { class: "one-block-format-pill" }, "Make list")))
  root.appendChild(h(doc, "style", {}, ".x{color:red}"))
  root.appendChild(h(doc, "script", {}, "alert(1)"))
  const stage = mountStage(doc, root)
  const out = extractContentUnits(root, stage.getBoundingClientRect())
  assert.deepEqual(out.words.map(w => w.text), ["Visible", "words"])
})

test("CJK paragraphs extract measured clause tokens instead of one sprite per character", () => {
  const text = `${CJK_SENTENCE}${CJK_SENTENCE}`
  const { extraction } = noteExtraction([{ id: "zh", type: "paragraph", text }], {}, { width: 300 })
  const words = extraction.words
  assert.ok(words.length <= Array.from(text).length / 2, `${words.length} sprites for ${text.length} chars`)
  assert.ok(words.every(w => w.isCjk && w.rect.w >= 16 && w.rect.h === 20))
  assert.equal(words.map(w => w.text).join(""), text)
  assert.ok(new Set(words.map(w => w.lineIndex)).size >= 3, "wraps across lines in a 300px column")
  const first = words[0]
  assert.equal(first.text, "中文")
  assert.equal(first.rect.w, 32)
})

test("graceful 60fps budget: huge notes coalesce into same-line phrases within maxWords", () => {
  const sentence = "Quarterly planning keeps every launch calm and predictable for the whole team. "
  const text = sentence.repeat(50).trim()
  const total = tokenizeContentText(text).length
  assert.ok(total >= 600, `${total} raw tokens`)
  const { extraction } = noteExtraction([{ id: "big", type: "paragraph", text }], {}, { width: 560, y: 0 })
  const words = extraction.words
  assert.ok(words.length <= DEFAULT_MAX_WORDS, `${words.length} sprites <= ${DEFAULT_MAX_WORDS}`)
  assert.ok(words.length >= DEFAULT_MAX_WORDS * 0.5, "budget is used, not collapsed to whole lines")
  assert.ok(words.some(w => w.text.includes(" ")), "phrases join neighbouring words")
  assert.ok(words.every(w => w.rect.h === 20), "every phrase sits on one visual line")
  assert.equal(words.map(w => w.text).join(" "), text.replace(/\s+/gu, " "))
  const small = noteExtraction([{ id: "big", type: "paragraph", text }], { maxWords: 60 }, { width: 560 }).extraction
  assert.ok(small.words.length <= 60, `${small.words.length} <= 60`)
})

// ---------------------------------------------------------------------------------------------
// 4. Synthetic geometry fallbacks (no Range, zero rects, coarse ranges, hidden roots)
// ---------------------------------------------------------------------------------------------

test("without document.createRange words get deterministic proportional geometry", () => {
  const { doc } = createDoc({ range: "none" })
  const root = h(doc, "div", { class: "one-raw" }, "Alpha beta gamma delta epsilon zeta eta theta iota kappa")
  root.computed = { ...BASE_TYPE, "font-size": "20px" }
  root.rect = { x: 20, y: 40, w: 200, h: 0.0001 }
  const stage = mountStage(doc, root)
  const out = extractContentUnits(root, stage.getBoundingClientRect())
  const fs = 20
  const lineH = fs * 1.55
  const h0 = fs * 1.25
  assert.deepEqual(out.words[0].rect, { x: 20, y: r2(40 + (lineH - h0) / 2), w: r2(5 * fs * 0.54), h: h0 })
  assert.equal(out.words[1].rect.x, r2(20 + 5 * fs * 0.54 + fs * 0.28))
  for (const w of out.words) assert.ok(w.rect.x >= 20 && w.rect.x + w.rect.w <= 220 + 0.01, `${w.text} wraps inside the 200px block`)
  assert.ok(new Set(out.words.map(w => w.rect.y)).size >= 2)
  assert.deepEqual(extractContentUnits(root, stage.getBoundingClientRect()), out, "deterministic")
})

test("JSDOM-style zero rects synthesize a stage-width flow from the top-left", () => {
  const { doc } = createDoc({ range: "zero" })
  const { root } = buildNote(doc, [
    { id: "a", type: "heading", level: 2, text: "Plan" },
    { id: "b", type: "bulletListItem", text: "Ship the editor" },
  ])
  for (const el of [root, ...root.descendants()]) el.rect = null
  for (const n of textNodesIn(root)) n.glyphs = null
  const stage = mountStage(doc, root, { x: 0, y: 0, w: 480, h: 0 })
  const out = extractContentUnits(root, { x: 0, y: 0, w: 480, h: 0 })
  assert.deepEqual(out.words.map(w => w.text), ["Plan", "Ship", "the", "editor"])
  assert.equal(out.words[0].rect.x, 0)
  assert.equal(out.words[0].typography.fontSize, 24)
  assert.equal(out.words[1].rect.x, 24, "list items indent 24px so the bullet has room")
  assert.ok(out.words[1].rect.y > out.words[0].rect.y + out.words[0].rect.h)
  assert.equal(out.markers.length, 1)
  assert.equal(out.markers[0].kind, "bullet")
  assert.deepEqual(out.markers[0].rect, { x: 8, y: r2(out.words[1].rect.y + out.words[1].rect.h / 2 - 2.5), w: 5, h: 5 })
  assert.ok(stage)
})

test("coarse ranges that return whole line boxes are distributed into distinct word rects", () => {
  const { doc } = createDoc({ range: "coarse" })
  const root = h(doc, "div", { class: "one-raw" }, "The team agreed to meet\nFinance will join later")
  root.computed = { ...BASE_TYPE }
  root.rect = { x: 20, y: 20, w: 400, h: 48 }
  root.lineRects = [
    { x: 24, y: 24, w: 300, h: 20 },
    { x: 24, y: 48, w: 280, h: 20 },
  ]
  const stage = mountStage(doc, root)
  const out = extractContentUnits(root, stage.getBoundingClientRect())
  assert.equal(out.words.length, 9)
  const xs = out.words.map(w => w.rect.x)
  assert.equal(new Set(out.words.map(w => `${w.rect.x},${w.rect.y}`)).size, 9, "no two words share a rect")
  const line1 = out.words.filter(w => w.rect.y === 24)
  const line2 = out.words.filter(w => w.rect.y === 48)
  assert.deepEqual(line1.map(w => w.text), ["The", "team", "agreed", "to", "meet"])
  assert.deepEqual(line2.map(w => w.text), ["Finance", "will", "join", "later"])
  assert.equal(line1[0].rect.x, 24)
  assert.equal(r2(line1[4].rect.x + line1[4].rect.w), 324)
  for (let i = 1; i < line1.length; i++) assert.ok(line1[i].rect.x > line1[i - 1].rect.x)
  assert.ok(xs.every(Number.isFinite))
})

test("hidden root falls back to fallbackText (then block metadata) with synthetic layout", () => {
  const { doc } = createDoc()
  const raw = h(doc, "div", { class: "one-raw", hidden: true }, "should not be read")
  raw.computed = { ...BASE_TYPE, display: "none" }
  const stage = mountStage(doc, raw, { x: 0, y: 0, w: 320, h: 400 })
  const out = extractContentUnits(raw, stage.getBoundingClientRect(), { fallbackText: "Raw transcript line one\n中文第二行" })
  assert.deepEqual(out.words.map(w => w.text), ["Raw", "transcript", "line", "one", "中文", "第二行"])
  assert.ok(out.words.every(w => w.blockId === "fallback" && w.blockType === "paragraph"))
  assert.equal(out.words[0].typography.fontSize, 16, "inherits the hidden root's computed font size")
  assert.ok(out.words[4].rect.y > out.words[3].rect.y, "hard line breaks are respected")

  const blocks = [
    { id: "b1", type: "heading", level: 3, text: "Title here" },
    { id: "b2", type: "numberedListItem", text: "First step" },
    { id: "b3", type: "checkListItem", checked: true, text: "Done item" },
  ]
  const fromBlocks = extractContentUnits(raw, stage.getBoundingClientRect(), { blocks })
  assert.deepEqual(fromBlocks.words.map(w => [w.text, w.blockId, w.blockType]), [
    ["Title", "b1", "heading"], ["here", "b1", "heading"], ["First", "b2", "numberedListItem"], ["step", "b2", "numberedListItem"], ["Done", "b3", "checkListItem"], ["item", "b3", "checkListItem"],
  ])
  assert.equal(fromBlocks.words[0].headingLevel, 3)
  assert.equal(fromBlocks.words[0].typography.fontSize, 20)
  assert.deepEqual(fromBlocks.markers.map(m => [m.kind, m.label ?? null, m.checked ?? null]), [["number", "1.", null], ["checkbox", null, true]])

  const emptyRoot = h(doc, "div", {})
  stage.appendChild(emptyRoot)
  assert.equal(extractContentUnits(emptyRoot, stage.getBoundingClientRect(), { fallbackText: "Only fallback" }).words.length, 2)
  assert.equal(extractContentUnits(emptyRoot, stage.getBoundingClientRect()).words.length, 0)
})

test("block metadata annotates id-less mock DOM blocks by order", () => {
  const { doc } = createDoc({ range: "none" })
  const root = h(doc, "div", {}, h(doc, "div", { class: "blk" }, h(doc, "p", {}, "Heading text")), h(doc, "div", {}, h(doc, "p", {}, "Body text")))
  const stage = mountStage(doc, root, { x: 0, y: 0, w: 400, h: 200 })
  const out = extractContentUnits(root, stage.getBoundingClientRect(), {
    blocks: [
      { id: "m1", type: "heading", level: 2, text: "Heading text" },
      { id: "m2", type: "paragraph", text: "Body text" },
    ],
  })
  assert.deepEqual(out.words.map(w => [w.blockId, w.blockType]), [["m1", "heading"], ["m1", "heading"], ["m2", "paragraph"], ["m2", "paragraph"]])
})

// ---------------------------------------------------------------------------------------------
// 5. Markers
// ---------------------------------------------------------------------------------------------

test("extracts bullet, numbered (data-index & continuation), checkbox and quote-rail markers", () => {
  const { extraction, refs } = noteExtraction([
    { id: "b1", type: "bulletListItem", text: "Finance contributions included." },
    { id: "n1", type: "numberedListItem", index: 3, text: "Verify figures." },
    { id: "n2", type: "numberedListItem", text: "Ship it." },
    { id: "c1", type: "checkListItem", checked: true, text: "Track action items." },
    { id: "q1", type: "quote", text: "Confirm alignment before sharing." },
    { id: "p1", type: "paragraph", text: "Plain paragraph." },
  ])
  const { words, markers } = extraction
  assert.deepEqual(markers.map(m => [m.kind, m.blockId, m.label ?? null]), [
    ["bullet", "b1", "•"],
    ["number", "n1", "3."],
    ["number", "n2", "4."],
    ["checkbox", "c1", null],
    ["quote-rail", "q1", null],
  ])
  const w0 = blockId => words.find(w => w.blockId === blockId).rect
  const b = w0("b1")
  assert.deepEqual(markers[0].rect, { x: Math.max(0, b.x - 16), y: r2(b.y + b.h * 0.5 - 2.5), w: 5, h: 5 })
  const n = w0("n1")
  assert.deepEqual(markers[1].rect, { x: Math.max(0, n.x - 22), y: n.y, w: 20, h: n.h })
  assert.deepEqual(markers[3].rect, refs.c1.input.rect, "checkbox uses the measured input rect")
  assert.equal(markers[3].checked, true)
  const q = refs.q1.inline.rect
  assert.deepEqual(markers[4].rect, { x: q.x, y: q.y + 2, w: 2.5, h: Math.max(16, q.h - 4) })
  assert.equal(markers[4].color, "rgb(125, 121, 122)", "quote rail takes the blockquote border color")
  assert.ok(markers.every(m => m.fontSize === 16 && m.color))
  assert.deepEqual(markers.map(m => m.id), ["ct-m0", "ct-m1", "ct-m2", "ct-m3", "ct-m4"])
  assert.deepEqual([...new Set(words.map(w => w.blockType))], ["bulletListItem", "numberedListItem", "checkListItem", "quote", "paragraph"])
})

test("generic HTML lists number by position and detect task lists", () => {
  const { doc } = createDoc({ range: "none" })
  const root = h(
    doc,
    "div",
    {},
    h(doc, "ol", { start: "5" }, h(doc, "li", {}, "five"), h(doc, "li", {}, "six")),
    h(doc, "ul", {}, h(doc, "li", {}, "dot")),
    h(doc, "ul", { "data-list": "check" }, h(doc, "li", { "data-checked": "true" }, "done")),
    h(doc, "blockquote", {}, "quoted"),
  )
  const stage = mountStage(doc, root, { x: 0, y: 0, w: 400, h: 400 })
  const out = extractContentUnits(root, stage.getBoundingClientRect())
  assert.deepEqual(out.markers.map(m => [m.kind, m.label ?? null, m.checked ?? null]), [
    ["number", "5.", null],
    ["number", "6.", null],
    ["bullet", "•", null],
    ["checkbox", null, true],
    ["quote-rail", null, null],
  ])
})

// ---------------------------------------------------------------------------------------------
// 6. Rich units
// ---------------------------------------------------------------------------------------------

test("extracts RichUnits for image blocks, figures, code, tables, media and embeds with sanitized inert clones", () => {
  const { doc } = createDoc()
  const { root, refs } = buildNote(doc, [
    { id: "p1", type: "paragraph", text: "Intro paragraph." },
    { id: "img-1", type: "image", src: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E", caption: "Caption should not animate" },
  ])
  const figure = h(doc, "figure", {}, h(doc, "img", { src: "https://example.test/b.png", id: "fig-img" }), h(doc, "figcaption", {}, "Figure caption"))
  figure.rect = { x: 40, y: 400, w: 200, h: 120 }
  const pre = h(doc, "pre", {}, h(doc, "code", {}, "const x = 1"))
  pre.rect = { x: 40, y: 540, w: 400, h: 60 }
  pre.computed = { "border-radius": "12px" }
  const table = h(doc, "table", {}, h(doc, "tbody", {}, h(doc, "tr", {}, h(doc, "td", {}, "cell", h(doc, "input", { type: "checkbox", tabindex: "0" })))), h(doc, "style", {}, "td{color:red}"))
  table.rect = { x: 40, y: 620, w: 400, h: 80 }
  const video = h(doc, "video", { src: "clip.mp4", autoplay: true, onplay: "evil()" })
  video.rect = { x: 40, y: 720, w: 320, h: 180 }
  const iframe = h(doc, "iframe", { src: "https://embed.test/x", width: "300", height: "150" })
  iframe.rect = { x: 40, y: 920, w: 300, h: 150 }
  const separator = h(doc, "img", { class: "ProseMirror-separator", alt: "" })
  root.append(figure, pre, table, video, iframe, h(doc, "p", {}, "Tail", separator))
  const stage = mountStage(doc, root)
  const out = extractContentUnits(root, stage.getBoundingClientRect())

  assert.deepEqual(out.rich.map(r => r.kind), ["image", "figure", "codeBlock", "table", "video", "embed"])
  assert.deepEqual(out.rich.map(r => r.matchKey), [
    "id:img-1",
    "src:https://example.test/b.png",
    "codeBlock:0",
    "table:0",
    "src:clip.mp4",
    "src:https://embed.test/x",
  ])
  assert.deepEqual(out.words.map(w => w.text), ["Intro", "paragraph.", "Tail"], "no words from inside rich subtrees")

  const image = out.rich[0]
  assert.equal(image.blockId, "img-1")
  assert.deepEqual(image.rect, refs["img-1"].content.rect)
  assert.equal(image.borderRadius, "8px", "wrapper is 0px so the inner media radius wins")
  assert.equal(out.rich[2].borderRadius, "12px")
  assert.equal(out.rich[1].blockId, "")

  const clone = image.clone
  assert.notEqual(clone, refs["img-1"].content)
  const all = [clone, ...clone.descendants()]
  assert.ok(all.every(n => n.getAttribute("id") === null && n.getAttribute("contenteditable") === null && n.getAttribute("draggable") === null))
  assert.equal(all.filter(n => n.className.includes("bn-resize-handle")).length, 0)
  assert.equal(all.filter(n => n.tagName === "BUTTON").length, 0)
  assert.equal(all.filter(n => n.tagName === "IMG").length, 1)
  assert.equal(clone.style.getPropertyValue("pointer-events"), "none")
  assert.equal(clone.style.getPropertyValue("user-select"), "none")
  assert.equal(clone.style.getPropertyValue("margin"), "0")
  assert.equal(clone.style.getPropertyValue("width"), "320px")
  assert.equal(clone.getAttribute("aria-hidden"), "true")
  assert.equal(clone.parentNode, null, "clone is detached")
  // The live source is untouched.
  assert.equal(refs["img-1"].img.getAttribute("id"), "img-node-img-1")
  assert.equal(refs["img-1"].content.descendants().filter(n => n.className.includes("bn-resize-handle")).length, 2)

  const tableClone = out.rich[3].clone
  const tableInput = tableClone.descendants().find(n => n.tagName === "INPUT")
  assert.ok(tableInput, "form controls stay visible in the clone")
  assert.equal(tableInput.getAttribute("disabled"), "")
  assert.equal(tableInput.getAttribute("tabindex"), null)
  assert.equal(tableClone.descendants().filter(n => n.tagName === "STYLE").length, 0, "document-wide <style> never leaks into the overlay")

  const videoClone = out.rich[4].clone
  assert.equal(videoClone.getAttribute("autoplay"), null)
  assert.equal(videoClone.getAttribute("onplay"), null)
  assert.equal(videoClone.getAttribute("preload"), "none")
  assert.equal(out.rich[5].clone.className, "one-ct-embed-placeholder", "iframes never reload inside the overlay")
  assert.equal(out.rich[5].clone.style.getPropertyValue("width"), "300px")
  assert.deepEqual(out.rich.map(r => r.id), ["ct-r0", "ct-r1", "ct-r2", "ct-r3", "ct-r4", "ct-r5"])
})

test("rich units without layout get deterministic synthetic rects in document flow", () => {
  const { doc } = createDoc({ range: "none" })
  const root = h(doc, "div", {}, h(doc, "p", {}, "Before"), h(doc, "img", { src: "a.png", width: "200", height: "100" }), h(doc, "audio", { src: "a.mp3" }), h(doc, "p", {}, "After"))
  const stage = mountStage(doc, root, { x: 0, y: 0, w: 400, h: 600 })
  const out = extractContentUnits(root, stage.getBoundingClientRect())
  assert.deepEqual(out.rich.map(r => [r.kind, r.rect.w, r.rect.h]), [["image", 200, 100], ["audio", 400, 54]])
  const [before, after] = out.words
  assert.ok(out.rich[0].rect.y > before.rect.y)
  assert.ok(out.rich[1].rect.y >= out.rich[0].rect.y + 100)
  assert.ok(after.rect.y >= out.rich[1].rect.y + 54)
})

test("sanitizeRichClone is safe on nodes without cloneNode", () => {
  assert.equal(sanitizeRichClone({ tagName: "IMG" }), null)
})

// ---------------------------------------------------------------------------------------------
// 7. Matching, FLIP and wave coordinates
// ---------------------------------------------------------------------------------------------

test("monotonic matching handles heading promotion, list conversion and an inserted heading (enter)", () => {
  const src = noteExtraction([{ id: "raw", type: "paragraph", text: RAW_EN }], { idPrefix: "src" })
  const dst = noteExtraction(FORMATTED_EN, { idPrefix: "dst" })
  const s = src.extraction
  const d = dst.extraction
  const result = matchContentUnits(s, d, { stageRect: src.stage.getBoundingClientRect() })

  assert.equal(result.matchedWords.length, s.words.length, "every raw word finds its formatted twin")
  assert.deepEqual(result.enteredWords.map(e => [e.kind, e.dest.text]), [["enter", "Weekly"], ["enter", "summary"]])
  assert.equal(result.exitedWords.length, 0)
  assert.ok(result.matchRatio >= 0.95, `matchRatio ${result.matchRatio}`)
  assert.equal(result.matchRatio, s.words.length / d.words.length)

  let lastS = -1
  let lastD = -1
  for (const m of result.matchedWords) {
    assert.equal(m.kind, "match")
    assert.equal(m.source.norm, m.dest.norm)
    assert.ok(m.source.wordIndex > lastS && m.dest.wordIndex > lastD, "order preserving")
    lastS = m.source.wordIndex
    lastD = m.dest.wordIndex
    assert.equal(m.dx, r2(m.source.rect.x - m.dest.rect.x))
    assert.equal(m.dy, r2(m.source.rect.y - m.dest.rect.y))
    assert.equal(m.scaleX, m.source.rect.w / m.dest.rect.w)
    assert.equal(m.scaleY, m.source.rect.h / m.dest.rect.h)
    assert.deepEqual(m.fromRect, m.source.rect)
    assert.deepEqual(m.toRect, m.dest.rect)
    assert.ok(m.waveS >= 0 && m.waveS <= 1)
  }

  const promoted = result.matchedWords.find(m => m.dest.blockId === "d-h3")
  assert.equal(promoted.source.text, "Thursday")
  assert.equal(promoted.blockTypeChanged, true)
  assert.equal(promoted.fromFontSize, 16)
  assert.equal(promoted.toFontSize, 20)
  assert.equal(promoted.scaleY, 0.8, "16px glyph box over 20px heading glyph box")
  assert.equal(result.matchedWords.find(m => m.dest.blockId === "d-p").blockTypeChanged, false)
  assert.equal(result.matchedWords.find(m => m.dest.blockId === "d-b").blockTypeChanged, true)

  // FLIP: at morph 0 the dest-sized sprite sits exactly on the source rect.
  const sample = result.matchedWords[10]
  const f0 = flipAt(sample, 0)
  assert.equal(r2(sample.toRect.x + f0.tx), sample.fromRect.x)
  assert.equal(r2(sample.toRect.y + f0.ty), sample.fromRect.y)
  assert.equal(r2(sample.toRect.w * f0.sx), sample.fromRect.w)
  assert.deepEqual(flipAt(sample, 1), { tx: 0, ty: 0, sx: 1, sy: 1 })

  assert.deepEqual(result.enteredMarkers.map(e => e.marker.kind), ["bullet", "number", "checkbox"])
  assert.equal(result.exitedMarkers.length, 0)
  assert.deepEqual(result.origin, { x: 320, y: 0 }, "default origin is the stage's top-center")
})

test("reverse direction mirrors the match: entered words exit and FLIP vectors negate", () => {
  const s = noteExtraction([{ id: "raw", type: "paragraph", text: RAW_EN }]).extraction
  const d = noteExtraction(FORMATTED_EN).extraction
  const forward = matchContentUnits(s, d)
  const reverse = matchContentUnits(d, s)
  assert.equal(reverse.matchedWords.length, forward.matchedWords.length)
  assert.deepEqual(reverse.exitedWords.map(x => [x.kind, x.source.text]), [["exit", "Weekly"], ["exit", "summary"]])
  assert.equal(reverse.enteredWords.length, 0)
  forward.matchedWords.forEach((m, i) => {
    const back = reverse.matchedWords[i]
    assert.equal(back.source, m.dest)
    assert.equal(back.dest, m.source)
    assert.equal(back.dx, -m.dx || 0)
    assert.equal(back.dy, -m.dy || 0)
  })
  assert.deepEqual(reverse.exitedMarkers.map(x => x.marker.kind), ["bullet", "number", "checkbox"])
})

test("bilingual EN + 中文 notes match >= 95% across a list conversion", () => {
  const raw = `Q4 launch checklist: finish the bilingual editor polish. ${CJK_SENTENCE} Next step: run visual diffs across light and dark surfaces.`
  const s = noteExtraction([{ id: "raw", type: "paragraph", text: raw }]).extraction
  const d = noteExtraction([
    { id: "h", type: "heading", level: 2, text: "Q4 launch checklist" },
    { id: "b1", type: "bulletListItem", text: "Finish the bilingual editor polish." },
    { id: "b2", type: "bulletListItem", text: CJK_SENTENCE },
    { id: "b3", type: "bulletListItem", text: "Next step: run visual diffs across light and dark surfaces." },
  ]).extraction
  const result = matchContentUnits(s, d)
  assert.ok(result.matchRatio >= 0.95, `bilingual matchRatio ${result.matchRatio}`)
  const cjk = result.matchedWords.filter(m => m.dest.isCjk)
  assert.ok(cjk.length >= 8, `${cjk.length} CJK tokens matched`)
  assert.ok(cjk.every(m => m.dest.blockId === "b2" && m.source.isCjk))
})

test("pass 2 recovers CJK segmentation shifts and punctuation edits inside monotonic gaps", () => {
  const pairs = matchWordSequence(["中文排版", "需要", "确认", "行距"], ["中文", "排版需要", "确认", "行距"])
  assert.deepEqual(pairs, [[0, 0], [1, 1], [2, 2], [3, 3]])
  const latin = matchWordSequence(["the", "colour", "palette", "ships"], ["the", "color", "palette", "ships"])
  assert.deepEqual(latin, [[0, 0], [1, 1], [2, 2], [3, 3]])
  assert.ok(diceSimilarity("colour", "color") >= 0.55)
  assert.equal(diceSimilarity("alpha", "omega") < 0.55, true)
  const noCross = matchWordSequence(["a", "b", "c"], ["c", "b", "a"])
  for (let i = 1; i < noCross.length; i++) assert.ok(noCross[i][0] > noCross[i - 1][0] && noCross[i][1] > noCross[i - 1][1])
})

test("parallel half-pixel contacts preserve the original 0.02 clearance grid", () => {
  const word = (norm, y, h) => ({ norm, rect: { x: 160, y, w: 30.9, h }, typography: { fontSize: 16 } })
  const source = { words: [word("extra", 348.2, 47.5), word("keep", 395.2, 50.6)] }
  const dest = { words: [word("keep", 168.2, 42.8)] }
  const { exitedWords } = matchContentUnits(source, dest)
  // At m = 0.26, floating-point FLIP arithmetic puts the overlap just above 0.5px.
  assert.deepEqual(exitedWords[0].ride, { dx: 0, dy: 227, slack: r2(4.9 / 0.24) })
})

test("pass 1 tie-break prefers the smaller destination skip; long insertions re-anchor", () => {
  // (a=1, b=0) and (a=0, b=1) tie on a+b=1; the smaller destination skip (b=0) wins.
  assert.deepEqual(matchWordSequence(["x", "a"], ["a", "x"]), [[1, 0]])
  const body = Array.from({ length: 40 }, (_v, i) => `w${i}`)
  const inserted = Array.from({ length: 35 }, (_v, i) => `new${i}`)
  const pairs = matchWordSequence(body, [...inserted, ...body])
  assert.equal(pairs.length, 40, "a 35-token insertion beyond the 28-token window still re-anchors")
  assert.deepEqual(pairs[0], [0, 35])
})

test("waveS is origin-anchored, normalized to [0, 1] and follows 0.72·radial + 0.28·reading depth", () => {
  const src = noteExtraction([{ id: "raw", type: "paragraph", text: RAW_EN }])
  const d = noteExtraction(FORMATTED_EN).extraction
  const stageRect = { x: 100, y: 50, width: 640, height: 900 }
  const viewport = matchContentUnits(src.extraction, d, { origin: { x: 100, y: 50 }, stageRect })
  assert.deepEqual(viewport.origin, { x: 0, y: 0 }, "viewport origin converts into stage space")
  const stageSpace = matchContentUnits(src.extraction, d, { origin: { x: 0, y: 0, coordinateSpace: "stage" } })
  assert.deepEqual(stageSpace.matchedWords.map(m => m.waveS), viewport.matchedWords.map(m => m.waveS))

  const units = [...viewport.matchedWords.map(m => m.toRect), ...viewport.enteredWords.map(e => e.toRect), ...viewport.enteredMarkers.map(e => e.marker.rect)]
  const metrics = units.map(r => computeWaveMetric(r.x + r.w / 2, r.y + r.h / 2, 0, 0))
  const expected = normalizeWaveMetrics(metrics).map(v => Math.round(v * 10000) / 10000)
  const actual = [...viewport.matchedWords.map(m => m.waveS), ...viewport.enteredWords.map(e => e.waveS), ...viewport.enteredMarkers.map(e => e.waveS)]
  assert.deepEqual(actual, expected)
  assert.equal(Math.min(...actual), 0)
  assert.equal(Math.max(...actual), 1)
  const firstWord = viewport.enteredWords.find(e => e.dest.text === "Weekly")
  assert.equal(firstWord.waveS, 0, "the word nearest the top-left origin is reached first")

  assert.deepEqual(resolveWaveOrigin(null, { x: 0, y: 0, w: 500, h: 10 }), { x: 250, y: 0 })
  assert.deepEqual(resolveWaveOrigin(undefined, null, 300), { x: 150, y: 0 })
  assert.deepEqual(normalizeWaveMetrics([5, 5, 5]), [0, 0, 0])
  assert.equal(computeWaveMetric(3, 4, 0, 0), 0.72 * 5 + 0.28 * 4)
})

test("rich units match by blockId, then src, then kind order; others enter or exit", () => {
  const imgSrc = "data:image/svg+xml,%3Csvg%3E%3C/svg%3E"
  const s = noteExtraction([
    { id: "p", type: "paragraph", text: "Intro text before the image." },
    { id: "img-1", type: "image", src: imgSrc },
  ]).extraction
  const d = noteExtraction([
    { id: "h", type: "heading", level: 2, text: "Overview" },
    { id: "p", type: "paragraph", text: "Intro text before" },
    { id: "p2", type: "paragraph", text: "the image." },
    { id: "img-1", type: "image", src: imgSrc },
  ]).extraction
  const byId = matchContentUnits(s, d)
  assert.equal(byId.matchedRich.length, 1)
  const m = byId.matchedRich[0]
  assert.equal(m.kind, "match")
  assert.equal(m.source.matchKey, "id:img-1")
  assert.equal(m.dx, 0)
  assert.equal(m.dy, r2(s.rich[0].rect.y - d.rich[0].rect.y))
  assert.ok(m.dy < 0, "image glides down to its new slot")
  assert.equal(m.scaleX, 1)
  assert.ok(m.waveS >= 0 && m.waveS <= 1)

  const env = createDoc()
  const mk = (tag, attrs, rect) => {
    const el = h(env.doc, tag, attrs)
    el.rect = rect
    return el
  }
  const srcRoot = h(env.doc, "div", {})
  srcRoot.append(
    mk("img", { src: "b.png" }, { x: 0, y: 0, w: 100, h: 50 }),
    mk("img", { src: "x1.png" }, { x: 0, y: 60, w: 100, h: 50 }),
    mk("pre", {}, { x: 0, y: 120, w: 300, h: 40 }),
  )
  const dstRoot = h(env.doc, "div", {})
  dstRoot.append(
    mk("img", { src: "x2.png" }, { x: 0, y: 0, w: 200, h: 100 }),
    mk("img", { src: "b.png" }, { x: 0, y: 110, w: 100, h: 50 }),
    mk("table", {}, { x: 0, y: 170, w: 300, h: 60 }),
  )
  const stage = mountStage(env.doc, null)
  stage.append(srcRoot, dstRoot)
  const sr = extractContentUnits(srcRoot, stage.getBoundingClientRect())
  const dr = extractContentUnits(dstRoot, stage.getBoundingClientRect())
  const result = matchContentUnits(sr, dr)
  assert.deepEqual(result.matchedRich.map(x => [x.source.matchKey, x.dest.matchKey]), [["src:x1.png", "src:x2.png"], ["src:b.png", "src:b.png"]])
  const glide = result.matchedRich.find(x => x.dest.matchKey === "src:x2.png")
  assert.deepEqual([glide.dx, glide.dy, glide.scaleX, glide.scaleY], [0, 60, 0.5, 0.5])
  assert.deepEqual(result.enteredRich.map(x => [x.kind, x.dest.kind]), [["enter", "table"]])
  assert.deepEqual(result.exitedRich.map(x => [x.kind, x.source.kind]), [["exit", "codeBlock"]])
})

test("markers on surviving blocks match and glide; new list markers enter", () => {
  const s = noteExtraction([
    { id: "b1", type: "bulletListItem", text: "Keep this bullet" },
    { id: "p", type: "paragraph", text: "Then a paragraph" },
  ]).extraction
  const d = noteExtraction([
    { id: "h", type: "heading", level: 2, text: "Notes" },
    { id: "b1", type: "bulletListItem", text: "Keep this bullet" },
    { id: "n9", type: "numberedListItem", index: 1, text: "Then a paragraph" },
  ]).extraction
  const result = matchContentUnits(s, d)
  assert.equal(result.matchedMarkers.length, 1)
  const mm = result.matchedMarkers[0]
  assert.equal(mm.source.blockId, "b1")
  assert.equal(mm.dy, r2(mm.source.rect.y - mm.dest.rect.y))
  assert.deepEqual(result.enteredMarkers.map(e => [e.kind, e.marker.kind, e.marker.label]), [["enter", "number", "1."]])
  assert.equal(result.exitedMarkers.length, 0)
})

// ---------------------------------------------------------------------------------------------
// 8. StyleLedger
// ---------------------------------------------------------------------------------------------

test("StyleLedger restores exact inline style strings and attributes, idempotently", () => {
  const { doc } = createDoc()
  const styled = h(doc, "div", { style: "color:red;  mask-image: url(a.svg)", "data-x": "1", class: "block" })
  const bare = h(doc, "div", { "data-y": "keep" })
  const ledger = createStyleLedger()
  const originalStyled = styled.getAttribute("style")

  ledger.setStyle(styled, "opacity", "0")
  ledger.setStyle(styled, "color", "blue", "important")
  ledger.setStyle(styled, "maskImage", "none")
  ledger.setStyles(styled, { transform: "translate3d(4px, 2px, 0)", filter: "blur(1px)", "--one-sw-c1": "#8D9FFF" })
  ledger.setAttr(styled, "data-x", "2")
  ledger.setAttr(styled, "data-new", "y")
  ledger.removeAttr(styled, "class")
  ledger.setStyle(bare, "visibility", "hidden")
  ledger.setAttr(bare, "style", "opacity: 0")
  ledger.removeAttr(bare, "data-y")
  assert.equal(styled.style.getPropertyValue("mask-image"), "none")
  assert.equal(styled.style.getPropertyValue("--one-sw-c1"), "#8D9FFF")
  assert.equal(ledger.size, 2)
  assert.ok(ledger.has(styled) && !ledger.has(doc.documentElement))

  ledger.restoreAll()
  assert.equal(styled.getAttribute("style"), originalStyled, "byte-exact style attribute")
  assert.equal(styled.getAttribute("data-x"), "1")
  assert.equal(styled.getAttribute("data-new"), null)
  assert.equal(styled.getAttribute("class"), "block")
  assert.equal(bare.getAttribute("style"), null, "elements without a style attribute end without one")
  assert.equal(bare.getAttribute("data-y"), "keep")
  assert.equal(ledger.size, 0)

  styled.setAttribute("data-x", "host-change")
  ledger.restoreAll()
  assert.equal(styled.getAttribute("data-x"), "host-change", "second restore is a no-op")
})

test("a feathered reveal moves one gradient and clears both mask aliases", () => {
  const { doc } = createDoc()
  const el = h(doc, "div", { style: "mask-position: 20% 15%;" })
  const before = el.getAttribute("style")
  for (const forward of [true, false]) {
    const ledger = createStyleLedger()
    const paint = mod.createFeatherMask(ledger, el, 400, 80, forward)
    paint(120)
    const gradient = el.style.getPropertyValue("mask-image")
    const position = el.style.getPropertyValue("mask-position")
    assert.ok(gradient.startsWith(`linear-gradient(to ${forward ? "bottom" : "top"},`))
    paint(180)
    assert.equal(el.style.getPropertyValue("mask-image"), gradient)
    assert.notEqual(el.style.getPropertyValue("mask-position"), position)
    assert.equal(el.style.getPropertyValue("mask-position"), el.style.getPropertyValue("-webkit-mask-position"))
    paint(null)
    for (const prop of ["image", "size", "repeat", "position"]) {
      assert.equal(el.style.getPropertyValue(`mask-${prop}`), "")
      assert.equal(el.style.getPropertyValue(`-webkit-mask-${prop}`), "")
    }
    ledger.restoreAll()
    assert.equal(el.getAttribute("style"), before)
  }
})

test("StyleLedger is alias-safe for mask-image / -webkit-mask-image (no residue)", () => {
  const aliases = { "-webkit-mask-image": "mask-image" }
  const { doc } = createDoc({ aliases })

  // Reproduce the bug with a naive lazy per-property ledger to prove the mock aliases like Chrome.
  const naiveEl = doc.createElement("div")
  const naive = new Map()
  const naiveSet = (prop, value) => {
    if (!naive.has(prop)) naive.set(prop, naiveEl.style.getPropertyValue(prop))
    naiveEl.style.setProperty(prop, value)
  }
  naiveSet("mask-image", "linear-gradient(black, transparent)")
  naiveSet("-webkit-mask-image", "linear-gradient(black, transparent)")
  for (const [prop, prev] of naive) prev ? naiveEl.style.setProperty(prop, prev) : naiveEl.style.removeProperty(prop)
  assert.notEqual(naiveEl.style.getPropertyValue("mask-image"), "", "naive restore leaves residue")

  const el = doc.createElement("div")
  const ledger = createStyleLedger()
  ledger.setStyle(el, "mask-image", "linear-gradient(black, transparent)")
  ledger.setStyle(el, "webkitMaskImage", "linear-gradient(black, transparent)")
  ledger.restoreAll()
  assert.equal(el.style.getPropertyValue("mask-image"), "")
  assert.equal(el.style.getPropertyValue("-webkit-mask-image"), "")
  assert.equal(el.getAttribute("style"), null)

  const masked = h(doc, "div", { style: "mask-image: url(a.svg)" })
  const ledger2 = createStyleLedger()
  ledger2.setStyle(masked, "-webkit-mask-image", "none")
  ledger2.setStyle(masked, "mask-image", "url(b.svg)")
  ledger2.restoreAll()
  assert.equal(masked.getAttribute("style"), "mask-image: url(a.svg)")
  assert.equal(masked.style.getPropertyValue("-webkit-mask-image"), "url(a.svg)")
})

test("StyleLedger skips redundant per-frame writes and normalizes camelCase names", () => {
  const { doc } = createDoc()
  const el = doc.createElement("span")
  const ledger = createStyleLedger()
  ledger.setStyle(el, "opacity", "0.5")
  ledger.setStyle(el, "opacity", "0.5")
  ledger.setStyle(el, "opacity", 0.5)
  assert.equal(el.style.calls.filter(([n]) => n === "opacity").length, 1)
  assert.equal(cssPropertyName("webkitMaskImage"), "-webkit-mask-image")
  assert.equal(cssPropertyName("WebkitMaskImage"), "-webkit-mask-image")
  assert.equal(cssPropertyName("backgroundClip"), "background-clip")
  assert.equal(cssPropertyName("--one-sw-c1"), "--one-sw-c1")
  assert.equal(cssPropertyName("opacity"), "opacity")
  ledger.restoreAll()
  assert.equal(el.getAttribute("style"), null)
})

// ---------------------------------------------------------------------------------------------
// 9. Reduced-motion crossfade
// ---------------------------------------------------------------------------------------------

function crossfadeFixture({ rawHidden = false } = {}) {
  const { doc } = createDoc()
  const stage = mountStage(doc, null, { x: 0, y: 0, w: 600, h: 300 })
  const raw = h(doc, "div", { class: "one-raw", style: "padding: 4px;" })
  if (rawHidden) raw.setAttribute("hidden", "")
  const formatted = h(doc, "div", { class: "one-formatted" })
  stage.append(raw, formatted)
  return { doc, stage, raw, formatted }
}

test("reduced-motion crossfade: 140ms opacity-only, zero overlays, phases and clean restore", async () => {
  const { doc, stage, raw, formatted } = crossfadeFixture()
  const scheduler = createScheduler()
  const phases = []
  let completes = 0
  const before = { stageKids: stage.childNodes.length, created: doc.counters.createElement, raw: raw.getAttribute("style") }
  const handle = runReducedMotionCrossfade({
    formattedEl: formatted,
    rawEl: raw,
    scheduler,
    onPhaseChange: p => phases.push(p),
    onComplete: () => completes++,
  })
  assert.equal(handle.durationMs, REDUCED_MOTION_DURATION_MS)
  assert.equal(formatted.style.getPropertyValue("opacity"), "0", "frame 0: target hidden")
  assert.equal(raw.style.getPropertyValue("opacity"), "1")
  assert.deepEqual(phases, ["reveal"])

  scheduler.advance(70)
  const mid = Number(formatted.style.getPropertyValue("opacity"))
  assert.ok(mid > 0 && mid < 1, `mid opacity ${mid}`)
  assert.equal(r2(Number(raw.style.getPropertyValue("opacity"))), r2(1 - mid))
  scheduler.advance(35)
  assert.ok(Number(formatted.style.getPropertyValue("opacity")) > mid, "monotonic fade-in")

  scheduler.advance(40)
  assert.deepEqual(phases, ["reveal", "done"])
  assert.equal(completes, 1)
  assert.equal(await handle.finished, "completed")
  assert.equal(formatted.getAttribute("style"), null, "target restored to its own styles")
  assert.equal(raw.getAttribute("style"), before.raw)
  assert.equal(scheduler.pendingCount(), 0)

  assert.equal(stage.childNodes.length, before.stageKids, "zero overlay layers mounted")
  assert.equal(doc.counters.createElement, before.created, "zero elements created")
  const written = [...formatted.style.calls, ...raw.style.calls].map(([name]) => name)
  assert.deepEqual([...new Set(written)], ["opacity"], "only opacity is ever written (no transform, no filter blur)")

  handle.settle()
  handle.cancel()
  assert.equal(completes, 1)
  assert.deepEqual(phases, ["reveal", "done"])
})

test("reduced-motion crossfade leaves a hidden raw element untouched and supports reverse direction", async () => {
  const hidden = crossfadeFixture({ rawHidden: true })
  const scheduler = createScheduler()
  const handle = runReducedMotionCrossfade({ formattedEl: hidden.formatted, rawEl: hidden.raw, scheduler })
  scheduler.advance(200)
  assert.equal(await handle.finished, "completed")
  assert.deepEqual(hidden.raw.style.calls, [], "hidden raw is never written")

  const rev = crossfadeFixture()
  const s2 = createScheduler()
  runReducedMotionCrossfade({ formattedEl: rev.formatted, rawEl: rev.raw, direction: "formatted-to-raw", scheduler: s2 })
  assert.equal(rev.raw.style.getPropertyValue("opacity"), "0", "reverse fades the raw element in")
  assert.equal(rev.formatted.style.getPropertyValue("opacity"), "1")
  s2.advance(140)
  assert.equal(rev.raw.getAttribute("style"), "padding: 4px;")
})

test("reduced-motion crossfade cancel() and settle() are synchronous and idempotent", async () => {
  const a = crossfadeFixture()
  const sa = createScheduler()
  const phasesA = []
  let completeA = 0
  const ha = runReducedMotionCrossfade({ formattedEl: a.formatted, rawEl: a.raw, scheduler: sa, onPhaseChange: p => phasesA.push(p), onComplete: () => completeA++ })
  sa.advance(50)
  ha.cancel()
  assert.equal(a.formatted.getAttribute("style"), null)
  assert.equal(a.raw.getAttribute("style"), "padding: 4px;")
  assert.equal(sa.pendingCount(), 0)
  ha.cancel()
  ha.settle()
  assert.equal(await ha.finished, "cancelled")
  assert.equal(completeA, 0)
  assert.deepEqual(phasesA, ["reveal"])

  const b = crossfadeFixture()
  const sb = createScheduler()
  const phasesB = []
  let completeB = 0
  const hb = runReducedMotionCrossfade({ formattedEl: b.formatted, rawEl: b.raw, scheduler: sb, onPhaseChange: p => phasesB.push(p), onComplete: () => completeB++ })
  sb.advance(20)
  hb.settle()
  hb.settle()
  hb.cancel()
  assert.equal(await hb.finished, "completed")
  assert.equal(completeB, 1)
  assert.deepEqual(phasesB, ["reveal", "done"])
  assert.equal(b.formatted.getAttribute("style"), null)

  const c = crossfadeFixture()
  let syncDone = false
  const hc = runReducedMotionCrossfade({ formattedEl: c.formatted, rawEl: c.raw, durationMs: 0, onComplete: () => (syncDone = true) })
  assert.equal(syncDone, true, "durationMs 0 settles synchronously")
  assert.equal(await hc.finished, "completed")
})

test("reduced-motion crossfade falls back to a timer scheduler when no frame clock is injected", async () => {
  const { formatted, raw } = crossfadeFixture()
  const started = Date.now()
  const handle = runReducedMotionCrossfade({ formattedEl: formatted, rawEl: raw })
  assert.equal(await handle.finished, "completed")
  assert.ok(Date.now() - started >= 100, "runs for roughly 140ms")
  assert.equal(formatted.getAttribute("style"), null)
})

// ---------------------------------------------------------------------------------------------
// 10. Rect helpers
// ---------------------------------------------------------------------------------------------

test("rect helpers accept DOMRect-like input and ignore empty rects in unions", () => {
  assert.deepEqual(toContentRect({ left: 1, top: 2, width: 3, height: 4 }), { x: 1, y: 2, w: 3, h: 4 })
  assert.deepEqual(toContentRect({ x: 1, y: 2, w: 3, h: 4 }), { x: 1, y: 2, w: 3, h: 4 })
  assert.deepEqual(toContentRect(null), { x: 0, y: 0, w: 0, h: 0 })
  assert.deepEqual(unionRects([{ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 0, w: 0, h: 0 }, { x: 20, y: 5, w: 5, h: 10 }]), { x: 0, y: 0, w: 25, h: 15 })
})

// ---------------------------------------------------------------------------------------------
// 11. Round-1 verification regressions: collision-free motion model (F1), media-hugging overlays
//     and monotonic block progression (F2)
// ---------------------------------------------------------------------------------------------

const {
  flightAt,
  isWrapHandoff,
  rideReveal,
  rideFade,
  WRAP_HANDOFF_MIN_DX,
  WRAP_HANDOFF_MIN_DY,
  WRAP_HANDOFF_GLIDE_PX,
} = mod

/** A morph curve with the property every engine shares: never ahead for a larger motion coordinate. */
const easeOut3 = x => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3
const defaultMorphAt = (t, s) => easeOut3((t - 0.45 * s) / 0.55)

function intersects(a, b, min = 2) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > min && h > min
}

/** Every visible unit box of a plan at normalized time `t`, posed the way the engines pose them. */
function posedUnits(plan, t, morphAt = defaultMorphAt) {
  const out = []
  for (const m of plan.matchedWords) {
    const pose = flightAt(m, morphAt(t, m.moveS), { out: morphAt(t, m.outS), in: morphAt(t, m.inS) })
    out.push({ id: m.dest.text, opacity: pose.opacity, box: { x: m.toRect.x + pose.tx, y: m.toRect.y + pose.ty, w: m.toRect.w * pose.sx, h: m.toRect.h * pose.sy } })
  }
  for (const e of plan.enteredWords) {
    const k = morphAt(t, e.moveS)
    out.push({ id: `+${e.dest.text}`, opacity: k * rideReveal(e.ride, k), box: { ...e.toRect, x: e.toRect.x + e.ride.dx * (1 - k), y: e.toRect.y + e.ride.dy * (1 - k) } })
  }
  for (const x of plan.exitedWords) {
    const k = morphAt(t, x.moveS)
    out.push({ id: `-${x.source.text}`, opacity: (1 - k) * rideFade(x.ride, k), box: { ...x.fromRect, x: x.fromRect.x - x.ride.dx * k, y: x.fromRect.y - x.ride.dy * k } })
  }
  for (const m of plan.matchedRich) {
    const f = flipAt(m, morphAt(t, m.moveS))
    out.push({ id: `rich:${m.dest.id}`, rich: true, opacity: 1, box: { x: m.toRect.x + f.tx, y: m.toRect.y + f.ty, w: m.toRect.w * f.sx, h: m.toRect.h * f.sy } })
  }
  return out
}

function collisionsOver(plan, morphAt = defaultMorphAt, step = 0.02) {
  const found = []
  for (let t = 0; t <= 1.0001; t += step) {
    const units = posedUnits(plan, t, morphAt).filter(u => u.opacity >= 0.35)
    for (let i = 0; i < units.length; i++) {
      for (let j = i + 1; j < units.length; j++) {
        if (units[i].rich && units[j].rich) continue
        if (intersects(units[i].box, units[j].box)) found.push(`${t.toFixed(2)} ${units[i].id} × ${units[j].id}`)
      }
    }
  }
  return found
}

function reflowPlan(destWidth = 420, destSpecs = FORMATTED_EN, sourceSpecs = [{ id: "raw", type: "paragraph", text: RAW_EN }]) {
  const src = noteExtraction(sourceSpecs, { idPrefix: "src" }, { x: 40, y: 20, width: 560 })
  const dst = noteExtraction(destSpecs, { idPrefix: "dst" }, { x: 40, y: 20, width: destWidth })
  return matchContentUnits(src.extraction, dst.extraction, { stageRect: src.stage.getBoundingClientRect(), origin: { x: 40, y: 0, coordinateSpace: "stage" } })
}

test("F1: every unit on one destination line shares one line-coherent moveS; waveS stays radial", () => {
  const plan = reflowPlan()
  const byRow = new Map()
  for (const u of [...plan.matchedWords, ...plan.enteredWords]) {
    assert.ok(u.row >= 0 && u.row < plan.rows.length, "every word lands on a motion row")
    assert.equal(plan.rows[u.row].space, "dest")
    const list = byRow.get(u.row) ?? []
    list.push(u)
    byRow.set(u.row, list)
  }
  let radialSpread = 0
  for (const [row, list] of byRow) {
    assert.ok(list.every(u => u.moveS === plan.rows[row].moveS), `row ${row} words share moveS`)
    const waves = list.map(u => u.waveS)
    radialSpread = Math.max(radialSpread, Math.max(...waves) - Math.min(...waves))
  }
  assert.ok(radialSpread > 0.05, `tint/shimmer keep the radial waveS (${radialSpread})`)
  for (const u of plan.matchedWords) assert.ok(u.moveS >= 0 && u.moveS <= 1)
})

test("F1: re-wrapped words hand off; a whole line moving together (a growing heading) keeps flying", () => {
  const plan = reflowPlan()
  const wraps = plan.matchedWords.filter(m => m.handoff)
  assert.ok(wraps.length > 0, "the narrower destination re-wraps some words")
  for (const m of plan.matchedWords) {
    if (isWrapHandoff(m.dx, m.dy)) {
      // A long cross-line flight only flies when its whole line travels with it.
      const mates = plan.matchedWords.filter(o => o !== m && !o.handoff && Math.abs(o.fromRect.y - m.fromRect.y) < 2)
      if (!m.handoff) assert.ok(mates.every(o => Math.abs(o.dy - m.dy) < WRAP_HANDOFF_MIN_DY), `${m.dest.text} flies with its line`)
    }
  }
  // Heading promotion: "Thursday deck review" grows into an H3 on its own line and keeps gliding.
  const heading = reflowPlan(560, [{ id: "h", type: "heading", level: 2, text: "Thursday deck review" }, { id: "p", type: "paragraph", text: RAW_EN.slice("Thursday deck review. ".length) }], [{ id: "raw", type: "paragraph", text: "Thursday deck review" }, { id: "raw2", type: "paragraph", text: RAW_EN.slice("Thursday deck review. ".length) }])
  const grown = heading.matchedWords.filter(m => m.dest.blockId === "h")
  assert.equal(grown.length, 3)
  assert.ok(grown.every(m => !m.handoff), "heading words glide with their line")
  assert.equal(new Set(grown.map(m => m.moveS)).size, 1, "and share one morph")
})

test("F1: posed through any monotone timing curve, no two visible units collide mid-flight", () => {
  for (const width of [560, 480, 420, 360]) {
    const plan = reflowPlan(width)
    const hits = collisionsOver(plan)
    assert.deepEqual(hits.slice(0, 5), [], `${width}px reflow: ${hits.length} colliding frames`)
  }
  // Reverse (formatted → raw) with a bottom-up sweep stays collision-free too.
  const src = noteExtraction(FORMATTED_EN, { idPrefix: "src" }, { x: 40, y: 20, width: 420 })
  const dst = noteExtraction([{ id: "raw", type: "paragraph", text: RAW_EN }], { idPrefix: "dst" }, { x: 40, y: 20, width: 560 })
  for (const motionOrder of ["top-down", "bottom-up"]) {
    const plan = matchContentUnits(src.extraction, dst.extraction, { stageRect: src.stage.getBoundingClientRect(), motionOrder })
    assert.deepEqual(collisionsOver(plan).slice(0, 5), [], `reverse ${motionOrder}`)
  }
})

test("F1: flightAt hands a wrapped word off with an opacity dip and a glide of at most 28px", () => {
  const match = { dx: 420, dy: -24, scaleX: 1, scaleY: 1, handoff: true, outRide: { dx: 0, dy: 0 }, inRide: { dx: 0, dy: 0 } }
  assert.equal(isWrapHandoff(420, -24), true)
  assert.equal(isWrapHandoff(WRAP_HANDOFF_MIN_DX, -24), false, "exactly 160px is not long")
  assert.equal(isWrapHandoff(400, WRAP_HANDOFF_MIN_DY - 1), false, "a same-line slide is not a wrap")
  const start = flightAt(match, 0)
  assert.deepEqual([start.tx, start.ty, start.opacity, start.phase], [420, -24, 1, "out"], "frame 0 sits on the source pose")
  const end = flightAt(match, 1)
  assert.deepEqual([end.tx, end.ty, end.opacity, end.phase], [0, 0, 1, "in"], "lands exactly on the destination")
  let sawDip = false
  for (let m = 0; m <= 1.0001; m += 0.01) {
    const p = flightAt(match, m)
    if (p.opacity === 0) sawDip = true
    const fromSource = Math.hypot(p.tx - 420, p.ty + 24)
    const fromDest = Math.hypot(p.tx, p.ty)
    assert.ok(Math.min(fromSource, fromDest) <= WRAP_HANDOFF_GLIDE_PX + 1e-9, `glide bounded at morph ${m.toFixed(2)}`)
    if (p.opacity >= 0.35) assert.ok(Math.min(fromSource, fromDest) <= 2.01, `visible only within 2px of a resting pose (morph ${m.toFixed(2)})`)
  }
  assert.ok(sawDip, "the word is fully transparent while it changes line")
  // Ordinary flights are the plain FLIP pose at full opacity.
  assert.deepEqual(flightAt({ dx: 30, dy: 10, scaleX: 2, scaleY: 2 }, 0.5), { tx: 15, ty: 5, sx: 1.5, sy: 1.5, opacity: 1, phase: "glide" })
  // Riding: the handoff moves in step with the line it leaves, then the line it joins. Its drift
  // runs across the lines only (F4): half the 24px line change, never sideways.
  const riding = { ...match, outRide: { dx: 0, dy: -24 }, inRide: { dx: -60, dy: 0 } }
  const drift = Math.min(WRAP_HANDOFF_GLIDE_PX, 24 * 0.5)
  assert.ok(Math.abs(flightAt(riding, 0.1).ty - (-24 + 24 * 0.1 + drift * (0.1 / 0.25) ** 3)) < 1e-9)
  assert.equal(flightAt(riding, 0.1).tx, 420, "fading out, it keeps its line's x")
  assert.ok(Math.abs(flightAt(riding, 0.9).tx - -60 * 0.1) < 1e-9, "emerging, it keeps its new line's x")
  assert.ok(Math.abs(flightAt(riding, 0.9).ty - -drift * 0.5 ** 3) < 1e-9, "and settles down from the source line's side")
})

test("F2: vertical progression stays monotonic: a descending image and the heading below it share one morph", () => {
  const imgSrc = "data:image/svg+xml,%3Csvg%3E%3C/svg%3E"
  const source = [
    { id: "p", type: "paragraph", text: "Sixteen customers completed the checkout prototype on desktop and mobile." },
    { id: "img", type: "image", src: imgSrc, caption: "Two-step checkout prototype" },
    { id: "k", type: "paragraph", text: "Key findings" },
    { id: "f", type: "paragraph", text: "Address autocomplete trimmed median completion time." },
  ]
  const dest = [
    { id: "h", type: "heading", level: 2, text: "Checkout redesign observations" },
    { id: "p", type: "paragraph", text: "Sixteen customers completed the checkout prototype on desktop and mobile." },
    { id: "img", type: "image", src: imgSrc, caption: "Two-step checkout prototype" },
    { id: "k", type: "heading", level: 2, text: "Key findings" },
    { id: "f", type: "bulletListItem", text: "Address autocomplete trimmed median completion time." },
  ]
  const plan = reflowPlan(560, dest, source)
  const image = plan.matchedRich[0]
  assert.ok(image.dy < -1, "the image block glides down")
  const keyRow = plan.matchedWords.find(m => m.dest.text === "Key").row
  assert.equal(plan.rows[image.row].travel, "down")
  assert.equal(plan.rows[keyRow].travel, "down")
  assert.equal(plan.matchedWords.find(m => m.dest.text === "Key").moveS, image.moveS, "the heading below never trails the descending image")
  // Rows moving down share their run's value; rows never launch before the row above.
  const dest$ = plan.rows.filter(r => r.space === "dest")
  for (let i = 1; i < dest$.length; i++) {
    assert.ok(dest$[i].rect.y >= dest$[i - 1].rect.y, "rows are listed top to bottom")
    assert.ok(dest$[i].moveS >= dest$[i - 1].moveS, `row ${i} never leads the row above`)
    if (dest$[i].travel === "down" && dest$[i - 1].travel === "down") assert.equal(dest$[i].moveS, dest$[i - 1].moveS)
  }
  assert.deepEqual(collisionsOver(plan).slice(0, 5), [], "caption never lands on the heading below")
})

test("F2: rich units carry the inner media box and radius, not the block's column whitespace", () => {
  const { doc } = createDoc()
  const { root, refs } = buildNote(doc, [
    { id: "p1", type: "paragraph", text: "Intro paragraph." },
    { id: "img-1", type: "image", src: "data:image/svg+xml,%3Csvg%3E%3C/svg%3E", caption: "Checkout prototype caption" },
  ])
  const { content, img } = refs["img-1"]
  // BlockNote's image block spans the column and its caption; the picture is narrower.
  content.rect = { x: 40, y: content.rect.y, w: 560, h: 213 }
  img.rect = { x: 40, y: content.rect.y + 3, w: 320, h: 180 }
  img.computed = { "border-radius": "12px" }
  const stage = mountStage(doc, root)
  const [image] = extractContentUnits(root, stage.getBoundingClientRect()).rich
  assert.deepEqual(image.rect, content.rect, "the clone keeps the whole block (caption included)")
  assert.deepEqual(image.mediaRect, img.rect, "overlays hug the <img>")
  assert.equal(image.mediaRadius, "12px", "with the media's own corners")
  // A block without inner media falls back to its own box.
  const { doc: doc2 } = createDoc({ range: "none" })
  const bare = h(doc2, "div", {}, h(doc2, "img", { src: "a.png", width: "200", height: "100" }))
  const stage2 = mountStage(doc2, bare, { x: 0, y: 0, w: 400, h: 600 })
  const [fallback] = extractContentUnits(bare, stage2.getBoundingClientRect()).rich
  assert.deepEqual(fallback.mediaRect, fallback.rect)
})

test("F1: a token the browser breaks across two lines becomes one unit per line", () => {
  const { doc } = createDoc()
  const { root } = buildNote(doc, [{ id: "p", type: "paragraph", text: "alpha beta gamma delta epsilon" }], { x: 40, y: 20, width: 560 })
  const stage = mountStage(doc, root)
  // Force a wrap inside "gamma": "gam" ends line 1, "ma" starts line 2.
  const text = root.descendants().flatMap(n => n.childNodes).find(n => n.nodeType === 3 && n.data.includes("gamma"))
  const at = text.data.indexOf("gamma")
  text.glyphs[at + 3] = { ...text.glyphs[at + 3], x: 40, y: text.glyphs[at].y + 24 }
  text.glyphs[at + 4] = { ...text.glyphs[at + 4], x: 48, y: text.glyphs[at].y + 24 }
  const out = extractContentUnits(root, stage.getBoundingClientRect())
  const pieces = out.words.filter(w => w.text === "gam" || w.text === "ma")
  assert.deepEqual(pieces.map(w => w.text), ["gam", "ma"])
  assert.ok(pieces[1].rect.y > pieces[0].rect.y, "the second piece sits on the next line")
  assert.ok(pieces[0].rect.w < estimateTextWidth("gamma", 16), "no unit draws past the line end")
})

// ---------------------------------------------------------------------------------------------
// 12. Round-2 verification regressions (F4): CJK zero-gap handoffs and Gemini's run-time glide
// ---------------------------------------------------------------------------------------------

const { geminiGlideAt } = await import(process.env.GEMINI_TRANSITION_MODULE_PATH ?? "../dist/gemini-transition.js")

const CJK_RAW =
  "Bilingual sync notes. 中文段落与中英文混排的单词间距需要在输入法组合输入期间保持光标稳定，" +
  "标点避头尾规则（Kinsoku）的同时确认行距与对比度表现。Fast justify keeps the right rail crisp " +
  "while 中文排版严格受控。Action items stay tracked in the shared checklist."

const CJK_FORMATTED = [
  { id: "c-h", type: "heading", level: 2, text: "Bilingual sync notes" },
  { id: "c-p", type: "paragraph", text: "中文段落与中英文混排的单词间距需要在输入法组合输入期间保持光标稳定，标点避头尾规则（Kinsoku）的同时确认行距与对比度表现。" },
  { id: "c-b", type: "bulletListItem", text: "Fast justify keeps the right rail crisp while 中文排版严格受控。" },
  { id: "c-c", type: "checkListItem", checked: false, text: "Action items stay tracked in the shared checklist." },
]

/** Gemini's FLIP curve on run time `t` (the engine's own export). */
const geminiMorphAt = (t, s) => geminiGlideAt(t, s)

test("F4: a handoff's micro-glide runs across its lines, never sideways into a same-line neighbour", () => {
  // A long wrap: 420px right, one line down. Riding lines move it 60px left on arrival.
  const match = { dx: 420, dy: -24, scaleX: 1, scaleY: 1, handoff: true, outRide: { dx: -30, dy: 0 }, inRide: { dx: -60, dy: 0 } }
  for (let m = 0; m <= 1.0001; m += 0.01) {
    const p = flightAt(match, m)
    // Horizontally the word sits exactly where its line puts it: no sideways push into a CJK
    // neighbour that has no word gap to absorb it.
    const lineX = p.phase === "out" ? match.dx - match.outRide.dx * m : match.inRide.dx * (1 - m)
    assert.ok(Math.abs(p.tx - lineX) < 1e-9, `tx follows the line at morph ${m.toFixed(2)} (${p.tx} vs ${lineX})`)
    // Vertically it drifts toward the other line, at most half the line change.
    const lineY = p.phase === "out" ? match.dy - match.outRide.dy * m : match.inRide.dy * (1 - m)
    assert.ok(Math.abs(p.ty - lineY) <= Math.min(WRAP_HANDOFF_GLIDE_PX, 12) + 1e-9)
    if (p.opacity >= 0.35) assert.ok(Math.abs(p.ty - lineY) <= 2.01, `visible within 2px of its line (morph ${m.toFixed(2)})`)
  }
  assert.ok(flightAt(match, 0.2).ty > -24, "fading out, it drifts down toward the line it joins")
  assert.ok(flightAt(match, 0.9).ty < 0, "emerging, it settles down into place from above")
})

test("F4: CJK reflows (no word gaps) stay collision-free mid-flight, through Gemini's run-time curve too", () => {
  let handoffs = 0
  for (const width of [560, 480, 420, 360]) {
    const plan = reflowPlan(width, CJK_FORMATTED, [{ id: "raw", type: "paragraph", text: CJK_RAW }])
    handoffs += plan.matchedWords.filter(m => m.handoff).length
    for (const [name, curve] of [["model", defaultMorphAt], ["gemini", geminiMorphAt]]) {
      const hits = collisionsOver(plan, curve, 0.005)
      assert.deepEqual(hits.slice(0, 5), [], `${width}px CJK reflow (${name} curve): ${hits.length} colliding frames`)
    }
  }
  assert.ok(handoffs >= 4, `the CJK fixture exercises re-wrapped handoffs (${handoffs})`)
  // The English reflows hold under Gemini's curve as well.
  for (const width of [560, 480, 420, 360]) {
    assert.deepEqual(collisionsOver(reflowPlan(width), geminiMorphAt, 0.005).slice(0, 5), [], `${width}px EN reflow (gemini curve)`)
  }
})

test("first-jitter regression: TypographySnapshot captures wordSpacing/ligatures and split wrapped tokens read each span's own typography", () => {
  const { doc } = createDoc()
  const line1 = h(doc, "span", { class: "one-fj-line" }, "micro-")
  line1.computed = { "font-size": "16px", "line-height": "24px", "letter-spacing": "0.144px", "word-spacing": "1.204px", "font-variant-ligatures": "none" }
  const line2 = h(doc, "span", { class: "one-fj-line" }, "typography, and")
  line2.computed = { "font-size": "16px", "line-height": "24px", "letter-spacing": "0.252px", "word-spacing": "2.110px", "font-variant-ligatures": "none" }
  const p = h(doc, "p", { class: "bn-inline-content" }, line1, line2)
  p.rect = { x: 40, y: 20, w: 560, h: 48 }
  const outer = h(doc, "div", { "data-node-type": "blockOuter", "data-id": "p1" }, p)
  outer.rect = { x: 40, y: 20, w: 560, h: 48 }
  const root = h(doc, "div", { class: "bn-editor" }, outer)
  root.rect = { x: 40, y: 20, w: 560, h: 48 }
  const stage = mountStage(doc, root)
  // Place line1 glyphs on y=23 and line2 glyphs on y=47 so "micro-typography," splits across two lines.
  const t1 = line1.childNodes[0]
  t1.glyphs = Array.from(t1.data).map((_, i) => ({ x: 520 + i * 7, y: 23, w: 7, h: 18 }))
  const t2 = line2.childNodes[0]
  t2.glyphs = Array.from(t2.data).map((_, i) => ({ x: 40 + i * 7, y: 47, w: 7, h: 18 }))

  const out = extractContentUnits(root, stage.getBoundingClientRect())
  const first = out.words.find(w => w.text === "micro-")
  const second = out.words.find(w => w.text === "typography,")
  assert.ok(first && second, "wrapped token splits into one piece per line")
  assert.equal(first.typography.letterSpacing, "0.144px")
  assert.equal(first.typography.wordSpacing, "1.204px")
  assert.equal(first.typography.fontVariantLigatures, "none")
  assert.equal(second.typography.letterSpacing, "0.252px", "second piece reads line 2's letter-spacing, not line 1's")
  assert.equal(second.typography.wordSpacing, "2.110px", "second piece reads line 2's word-spacing, not line 1's")
  assert.equal(second.typography.fontVariantLigatures, "none")
})
