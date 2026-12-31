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

export function createMockHarness(theme = "light") {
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

export function createClock() {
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
