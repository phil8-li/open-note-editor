import assert from "node:assert/strict"
import dns from "node:dns"
import { readFileSync } from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import { resolve } from "node:path"
import test from "node:test"
import tls from "node:tls"
import { fileURLToPath } from "node:url"
import { history, undo, undoDepth } from "@tiptap/pm/history"
import { Schema } from "@tiptap/pm/model"
import { EditorState } from "@tiptap/pm/state"
import {
  createScopedNoteFormatTransaction,
  localHeadingPlan,
  noteFormatSources,
  noteSelectionFormatSources,
  readNoteFormatPlan,
} from "../dist/core.js"
import { createNoteSession } from "../dist/engine/index.js"
import {
  LOCAL_HEADING_NOTES,
  runDirectApplyPattern,
  runLocalHeadingsExample,
  runPartialAcceptPattern,
  runPreviewPattern,
} from "../examples/local-headings.mjs"
import { createLocalHeadingTransitionController } from "../examples/local-headings-transition.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const fixture = JSON.parse(readFileSync(resolve(root, "test/fixtures/local-headings.json"), "utf8"))

test("localHeadingPlan matches every case in the shared cross-language fixture", () => {
  assert.equal(fixture.version, 1)
  assert.ok(fixture.cases.length >= 25)
  for (const item of fixture.cases) {
    const selected = item.selected === null ? null : new Set(item.selected)
    const plan = localHeadingPlan(item.sources, selected)
    assert.deepEqual(
      plan.blocks.map(block => block.id),
      item.expected,
      `${item.name}: ids`,
    )
    for (const block of plan.blocks) {
      const source = item.sources.find(entry => entry.id === block.id)
      assert.ok(source, `${item.name}: missing source ${block.id}`)
      assert.deepEqual(block.segments, [{ text: source.text, kind: "heading", level: 2 }], `${item.name}: segment`)
    }
  }
})

test("local headings preserve marks, comments, H1, next paragraph context, selection rules, undo and idempotency", () => {
  const schema = new Schema({
    nodes: {
      doc: { content: "blockGroup" },
      blockGroup: { content: "blockContainer+" },
      blockContainer: {
        attrs: { id: { default: "" }, backgroundColor: { default: "default" }, textColor: { default: "default" } },
        content: "(paragraph | heading | bulletListItem | numberedListItem) blockGroup?",
      },
      paragraph: { attrs: { textAlignment: { default: "left" } }, content: "inline*" },
      heading: { attrs: { level: { default: 1 }, isToggleable: { default: false }, textAlignment: { default: "left" } }, content: "inline*" },
      bulletListItem: { attrs: { textAlignment: { default: "left" } }, content: "inline*" },
      numberedListItem: { attrs: { textAlignment: { default: "left" } }, content: "inline*" },
      text: { group: "inline" },
      hardBreak: { group: "inline", inline: true, atom: true },
      mention: { group: "inline", inline: true, atom: true, attrs: { label: { default: "@sam" } } },
    },
    marks: {
      bold: {},
      link: { attrs: { href: {} } },
      comment: { attrs: { threadId: {} } },
    },
  })
  const bc = (id, body, attrs = {}) => schema.nodes.blockContainer.create({ id, ...attrs }, body)
  const doc = schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, [
    bc("t1", schema.nodes.heading.create({ level: 1 }, schema.text("Q2 记录"))),
    bc("h1", schema.nodes.paragraph.create({ textAlignment: "center" }, [
      schema.text("  "),
      schema.text("Plan", [schema.marks.bold.create(), schema.marks.comment.create({ threadId: "c1" })]),
      schema.text(" "),
      schema.text("A", [schema.marks.link.create({ href: "https://example.com" })]),
      schema.text("  "),
    ]), { textColor: "blue" }),
    bc("p1", schema.nodes.paragraph.create(null, [
      schema.text("A longer context paragraph ", [schema.marks.comment.create({ threadId: "c2" })]),
      schema.nodes.mention.create({ label: "@sam" }),
      schema.text(" that must stay untouched."),
    ])),
  ]))

  const allSources = noteFormatSources(doc)
  // Collapsed cursor passes null -> whole note.
  const whole = localHeadingPlan(allSources, null)
  assert.deepEqual(whole.blocks.map(b => b.id), ["h1"])
  assert.equal(whole.blocks[0].segments[0].text, "  Plan A  ")

  // Single-word selection inside h1 still passes ALL sources and selects only h1 -> proposes whole h1.
  const h1Start = 1 + doc.firstChild.child(0).nodeSize + 2
  const singleWord = noteSelectionFormatSources(doc, h1Start + 2, h1Start + 6)
  assert.equal(singleWord.isPartialBlock, true)
  const fromWord = localHeadingPlan(allSources, new Set(singleWord.sources.map(s => s.id)))
  assert.deepEqual(fromWord, whole)

  // Real selection covering only whitespace -> empty set -> nothing.
  const emptySel = localHeadingPlan(allSources, new Set())
  assert.deepEqual(emptySel.blocks, [])

  // Validated strictly against its matching source slice (not padded with level-1 heading).
  assert.deepEqual(readNoteFormatPlan(fromWord, allSources.filter(s => s.id === "h1")), fromWord)
  assert.throws(() => readNoteFormatPlan(
    { blocks: [{ id: "t1", segments: [{ text: "Q2 记录", kind: "heading", level: 1 }] }] },
    allSources.filter(s => s.id === "t1"),
  ))

  let state = EditorState.create({ doc, plugins: [history()] })
  const before = state.doc
  const edit = createScopedNoteFormatTransaction(state, before, ["h1"], fromWord)
  assert.ok(edit)
  state = state.apply(edit.transaction)
  assert.equal(undoDepth(state), 1)
  assert.equal(state.doc.textContent, before.textContent)
  assert.ok(state.doc.firstChild.child(0).eq(before.firstChild.child(0)), "level-1 heading unchanged")
  const updated = state.doc.firstChild.child(1)
  assert.equal(updated.attrs.id, "h1")
  assert.equal(updated.attrs.textColor, "blue")
  assert.equal(updated.firstChild.type.name, "heading")
  assert.equal(updated.firstChild.attrs.level, 2)
  assert.equal(updated.firstChild.attrs.textAlignment, "center")
  assert.ok(updated.firstChild.content.eq(before.firstChild.child(1).firstChild.content), "inline marks & comment marks kept")
  assert.ok(state.doc.firstChild.child(2).eq(before.firstChild.child(2)), "next paragraph strictly untouched")

  // Idempotent on repeated execution.
  assert.deepEqual(localHeadingPlan(noteFormatSources(state.doc)).blocks, [])

  // Single undo restores the full document cleanly.
  assert.equal(undo(state, tr => { state = state.apply(tr) }), true)
  assert.ok(state.doc.eq(before))
  assert.equal(undoDepth(state), 0)
})

test("offline bilingual example runs all 4 notes and 3 independent patterns with zero network requests", () => {
  assert.equal(LOCAL_HEADING_NOTES.mixed.expectedIds.length, 3)
  assert.equal(LOCAL_HEADING_NOTES.chinese.expectedIds.length, 3)
  assert.equal(LOCAL_HEADING_NOTES.english.expectedIds.length, 2)
  assert.equal(LOCAL_HEADING_NOTES.control.expectedIds.length, 0)

  const calls = []
  const block = name => () => {
    calls.push(name)
    throw new Error(`Unexpected network call: ${name}`)
  }
  const orig = {
    fetch: globalThis.fetch,
    WebSocket: globalThis.WebSocket,
    httpRequest: http.request,
    httpsRequest: https.request,
    netConnect: net.connect,
    netCreate: net.createConnection,
    tlsConnect: tls.connect,
    dnsLookup: dns.lookup,
  }
  globalThis.fetch = block("fetch")
  globalThis.WebSocket = block("WebSocket")
  http.request = block("http.request")
  https.request = block("https.request")
  net.connect = block("net.connect")
  net.createConnection = block("net.createConnection")
  tls.connect = block("tls.connect")
  dns.lookup = block("dns.lookup")
  try {
    const summary = runLocalHeadingsExample()
    assert.deepEqual(summary.mixed.preview, ["m-h1", "m-h2", "m-h3"])
    assert.deepEqual(summary.mixed.partial, ["m-h1", "m-h2"])
    assert.deepEqual(summary.mixed.direct, ["m-h1", "m-h2", "m-h3"])
    assert.deepEqual(summary.chinese.preview, ["z-h1", "z-h2", "z-h3"])
    assert.deepEqual(summary.english.preview, ["e-h1", "e-h2"])
    assert.deepEqual(summary.control.preview, [])
    // Confirm each pattern runs independently from fresh state.
    const p1 = runPreviewPattern(LOCAL_HEADING_NOTES.english.blocks)
    const p2 = runPartialAcceptPattern(LOCAL_HEADING_NOTES.english.blocks, ["e-h1"])
    const p3 = runDirectApplyPattern(LOCAL_HEADING_NOTES.english.blocks)
    assert.equal(p1.candidateIds.length, 2)
    assert.deepEqual(p2.appliedIds, ["e-h1"])
    assert.deepEqual(p3.appliedIds, ["e-h1", "e-h2"])
    assert.deepEqual(calls, [])
  } finally {
    globalThis.fetch = orig.fetch
    globalThis.WebSocket = orig.WebSocket
    http.request = orig.httpRequest
    https.request = orig.httpsRequest
    net.connect = orig.netConnect
    net.createConnection = orig.netCreate
    tls.connect = orig.tlsConnect
    dns.lookup = orig.dnsLookup
  }
})

// Minimal DOM double for unit-testing the transition controller lifecycle without Chrome.
function createMockDom(blockIds, { farIds = [] } = {}) {
  const far = new Set(farIds)
  class Style {
    constructor(owner) { this.owner = owner; this.map = new Map() }
    setProperty(k, v) { if (!v) this.map.delete(k); else { this.map.set(k, String(v)); this.owner._hasStyle = true } }
    getPropertyValue(k) { return this.map.get(k) ?? "" }
    removeProperty(k) { this.map.delete(k) }
    get cssText() { return [...this.map].map(([k, v]) => `${k}:${v};`).join("") }
    set cssText(t) {
      this.map.clear()
      for (const part of String(t).split(";")) {
        const i = part.indexOf(":")
        if (i > 0) this.setProperty(part.slice(0, i).trim(), part.slice(i + 1).trim())
      }
    }
  }
  class El {
    constructor(doc, tag) {
      this.ownerDocument = doc; this.tagName = tag.toUpperCase()
      this.attrs = new Map(); this.children = []; this.parentNode = null
      this.style = new Style(this); this._hasStyle = false
      this.listeners = new Map(); this.textContent = ""
      this.rect = { left: 0, top: 0, width: 400, height: 28, right: 400, bottom: 28 }
    }
    get isConnected() { return this === this.ownerDocument.root || Boolean(this.parentNode?.isConnected) }
    get className() { return this.attrs.get("class") ?? "" }
    set className(v) { this.attrs.set("class", String(v)) }
    setAttribute(k, v) { if (k === "style") { this.style.cssText = v; this._hasStyle = true } else this.attrs.set(k, String(v)) }
    getAttribute(k) { return k === "style" ? (this._hasStyle ? this.style.cssText : null) : (this.attrs.get(k) ?? null) }
    hasAttribute(k) { return k === "style" ? this._hasStyle : this.attrs.has(k) }
    removeAttribute(k) { if (k === "style") { this.style.map.clear(); this._hasStyle = false } else this.attrs.delete(k) }
    appendChild(c) { c.remove(); c.parentNode = this; this.children.push(c); return c }
    append(...cs) { for (const c of cs) this.appendChild(c) }
    remove() { if (!this.parentNode) return; this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null }
    closest(sel) {
      const cls = sel.startsWith(".") ? sel.slice(1) : null
      for (let n = this; n; n = n.parentNode) if (cls && n.className.split(/\s+/).includes(cls)) return n
      return null
    }
    cloneNode(deep) {
      const copy = new El(this.ownerDocument, this.tagName)
      for (const [k, v] of this.attrs) copy.attrs.set(k, v)
      if (this._hasStyle) copy.setAttribute("style", this.style.cssText)
      copy.textContent = this.textContent
      copy.rect = { ...this.rect }
      if (deep) for (const c of this.children) copy.appendChild(c.cloneNode(true))
      return copy
    }
    descendants() { return this.children.flatMap(c => [c, ...c.descendants()]) }
    querySelectorAll(sel) {
      const all = this.descendants()
      if (sel === "[id],[data-id],[contenteditable]") return all.filter(e => e.hasAttribute("id") || e.hasAttribute("data-id") || e.hasAttribute("contenteditable"))
      const m = /^\[data-node-type="blockOuter"\]\[data-id="([^"]+)"\]$/.exec(sel)
      if (m) return all.filter(e => e.getAttribute("data-node-type") === "blockOuter" && e.getAttribute("data-id") === m[1])
      if (sel === "[data-one-local-heading-stage]") return all.filter(e => e.hasAttribute("data-one-local-heading-stage"))
      return []
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null }
    getBoundingClientRect() { return this.rect }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, new Set()); this.listeners.get(t).add(fn) }
    removeEventListener(t, fn) { this.listeners.get(t)?.delete(fn) }
    dispatch(t, ev = {}) { for (const fn of [...(this.listeners.get(t) ?? [])]) fn({ type: t, ...ev }) }
    listenerCount() { return [...this.listeners.values()].reduce((n, s) => n + s.size, 0) }
  }
  const docListeners = new Map()
  const doc = {
    visibilityState: "visible",
    defaultView: { getComputedStyle: el => ({ getPropertyValue: k => el.style.getPropertyValue(k) }) },
    createElement: tag => new El(doc, tag),
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn) },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn) },
    dispatch(t, ev = {}) { for (const fn of [...(docListeners.get(t) ?? [])]) fn({ type: t, ...ev }) },
    listenerCount: () => [...docListeners.values()].reduce((n, s) => n + s.size, 0),
  }
  doc.root = new El(doc, "div")
  const hostEl = doc.createElement("div")
  hostEl.className = "one-body"
  hostEl.rect = { left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400 }
  const liveEl = doc.createElement("div")
  liveEl.className = "one-note-live"
  const editorEl = doc.createElement("div")
  editorEl.className = "bn-editor ProseMirror-focused"
  blockIds.forEach((id, i) => {
    const outer = doc.createElement("div")
    outer.setAttribute("data-node-type", "blockOuter")
    outer.setAttribute("data-id", id)
    outer.setAttribute("id", `dom-${id}`)
    outer.setAttribute("contenteditable", "true")
    if (far.has(id)) outer.setAttribute("data-one-far", "true")
    outer.rect = { left: 10, top: 20 + i * 36, width: 500, height: 28, right: 510, bottom: 48 + i * 36 }
    editorEl.appendChild(outer)
  })
  liveEl.appendChild(editorEl)
  hostEl.appendChild(liveEl)
  doc.root.appendChild(hostEl)
  return { doc, hostEl, liveEl, editorEl }
}

function makeFakeRunner() {
  const runs = []
  const runner = opts => {
    let resolve
    let state = "running"
    const finished = new Promise(r => { resolve = r })
    const handle = {
      renderer: opts.reducedMotion ? "crossfade" : "dom",
      finished,
      cancel() { if (state === "running") { state = "cancelled"; resolve("cancelled") } },
      settle() { if (state === "running") { state = "completed"; resolve("completed") } },
    }
    runs.push({ opts, handle, get state() { return state } })
    return handle
  }
  return { runs, runner }
}

function makeView(blocks, { filter = true } = {}) {
  const session = createNoteSession(blocks)
  const view = {
    composing: false,
    get state() { return session.state },
    dispatch(tr) {
      if (!filter) return
      session.dispatch(tr)
    },
  }
  return { session, view }
}

test("transition controller lifecycle: guards, events, blur continues, switch/unmount cancel, fallbacks", async () => {
  const blocks = [
    { id: "h1", type: "paragraph", content: "One:" },
    { id: "p1", type: "paragraph", content: "Body one." },
    { id: "h2", type: "paragraph", content: "Two:" },
    { id: "p2", type: "paragraph", content: "Body two." },
  ]
  const planFor = (state, ids) => localHeadingPlan(noteFormatSources(state.doc), new Set(ids))
  const assertClean = (dom, ctrl) => {
    assert.equal(ctrl.isActive, false)
    assert.equal(dom.hostEl.querySelectorAll("[data-one-local-heading-stage]").length, 0)
    assert.equal(dom.liveEl.hasAttribute("data-one-local-heading-live"), false)
    assert.equal(dom.hostEl.style.getPropertyValue("position"), "")
    assert.equal(dom.editorEl.listenerCount(), 0)
    assert.equal(dom.doc.listenerCount(), 0)
  }

  // Guards: read-only (flag and view.editable === false), composing, empty plan, filtered dispatch -> never starts.
  {
    const dom = createMockDom(["h1", "p1", "h2", "p2"])
    const fake = makeFakeRunner()
    const ctrl = createLocalHeadingTransitionController({ hostEl: dom.hostEl, editorEl: dom.editorEl, runTransition: fake.runner })
    const { session, view } = makeView(blocks)
    const beforeDoc = session.state.doc
    const p = planFor(view.state, ["h1"])
    assert.equal(ctrl.commit({ view, plan: p, editable: false }).applied, false)
    view.editable = false
    assert.equal(ctrl.commit({ view, plan: p }).applied, false)
    assert.ok(session.state.doc.eq(beforeDoc), "read-only view must not be modified even when editable arg is omitted")
    view.editable = true
    view.composing = true
    assert.equal(ctrl.commit({ view, plan: p }).applied, false)
    view.composing = false
    assert.equal(ctrl.commit({ view, plan: { blocks: [] } }).applied, false)
    const filtered = makeView(blocks, { filter: false })
    assert.equal(ctrl.commit({ view: filtered.view, plan: p }).applied, false)
    assert.equal(fake.runs.length, 0)
    assert.equal(ctrl.startCount, 0)
    assertClean(dom, ctrl)
  }

  // Clones strip id/data-id/contenteditable; blur continues; pointerdown settles; Escape settles; docChange settles; visibilitychange settles.
  for (const trigger of ["pointerdown", "keydown", "escape", "hidden", "docChange", "cancel", "noteSwitch", "destroy"]) {
    const dom = createMockDom(["h1", "p1", "h2", "p2"])
    const fake = makeFakeRunner()
    const ctrl = createLocalHeadingTransitionController({ hostEl: dom.hostEl, editorEl: dom.editorEl, runTransition: fake.runner })
    const { session, view } = makeView(blocks)
    const res = ctrl.commit({ view, plan: planFor(view.state, ["h1"]) })
    assert.equal(res.applied, true, trigger)
    assert.equal(res.animated, true, trigger)
    assert.equal(fake.runs.length, 1, trigger)
    assert.equal(undoDepth(session.state), 1, trigger)
    // Clones must not duplicate id/data-id or carry contenteditable.
    assert.equal(fake.runs[0].opts.rawEl.querySelectorAll("[id],[data-id],[contenteditable]").length, 0, trigger)
    assert.equal(fake.runs[0].opts.formattedEl.querySelectorAll("[id],[data-id],[contenteditable]").length, 0, trigger)
    // Blur must NOT settle or cancel.
    dom.editorEl.dispatch("blur")
    assert.equal(ctrl.isActive, true, `${trigger}: blur keeps running`)

    if (trigger === "pointerdown") dom.editorEl.dispatch("pointerdown")
    else if (trigger === "keydown") dom.editorEl.dispatch("keydown", { key: "a" })
    else if (trigger === "escape") dom.doc.dispatch("keydown", { key: "Escape" })
    else if (trigger === "hidden") { dom.doc.visibilityState = "hidden"; dom.doc.dispatch("visibilitychange") }
    else if (trigger === "docChange") ctrl.notifyDocChange({ docChanged: true })
    else if (trigger === "cancel") ctrl.cancel()
    else if (trigger === "noteSwitch") ctrl.onNoteSwitch()
    else if (trigger === "destroy") ctrl.destroy()

    await Promise.resolve()
    const expectedState = ["cancel", "noteSwitch", "destroy"].includes(trigger) ? "cancelled" : "completed"
    assert.equal(fake.runs[0].state, expectedState, trigger)
    assertClean(dom, ctrl)
    // Committed heading is never reverted by cancel/settle.
    assert.equal(session.toFile().blocks[0].type, "heading", trigger)
    assert.equal(undoDepth(session.state), 1, trigger)
  }

  // Rapid consecutive commits settle the first run and start the second.
  {
    const dom = createMockDom(["h1", "p1", "h2", "p2"])
    const fake = makeFakeRunner()
    const ctrl = createLocalHeadingTransitionController({ hostEl: dom.hostEl, editorEl: dom.editorEl, runTransition: fake.runner })
    const { session, view } = makeView(blocks)
    ctrl.commit({ view, plan: planFor(view.state, ["h1"]) })
    ctrl.commit({ view, plan: planFor(view.state, ["h2"]) })
    assert.equal(fake.runs.length, 2)
    assert.equal(fake.runs[0].state, "completed")
    assert.equal(fake.runs[1].state, "running")
    fake.runs[1].handle.settle()
    await Promise.resolve()
    assertClean(dom, ctrl)
    assert.equal(session.toFile().blocks[0].type, "heading")
    assert.equal(session.toFile().blocks[2].type, "heading")
  }

  // Degraded fallbacks: throwing runner, rejected async loader, and windowed-out block keep committed doc cleanly.
  {
    const dom = createMockDom(["h1", "p1", "h2", "p2"])
    const throwing = createLocalHeadingTransitionController({
      hostEl: dom.hostEl, editorEl: dom.editorEl,
      runTransition: () => { throw new Error("boom") },
    })
    const { session, view } = makeView(blocks)
    const r = throwing.commit({ view, plan: planFor(view.state, ["h1"]) })
    assert.equal(r.applied, true)
    assert.equal(r.animated, false)
    assert.equal(session.toFile().blocks[0].type, "heading")
    assertClean(dom, throwing)

    const failingLoad = createLocalHeadingTransitionController({
      hostEl: dom.hostEl, editorEl: dom.editorEl,
      loadTransition: () => Promise.reject(new Error("chunk missing")),
    })
    const r2 = failingLoad.commit({ view, plan: planFor(view.state, ["h2"]) })
    assert.equal(r2.applied, true)
    assert.equal(await r2.pending, false)
    assert.equal(session.toFile().blocks[2].type, "heading")
    assertClean(dom, failingLoad)

    const farDom = createMockDom(["h1", "p1"], { farIds: ["h1"] })
    const fake = makeFakeRunner()
    const farCtrl = createLocalHeadingTransitionController({ hostEl: farDom.hostEl, editorEl: farDom.editorEl, runTransition: fake.runner })
    const farView = makeView(blocks.slice(0, 2))
    const r3 = farCtrl.commit({ view: farView.view, plan: planFor(farView.view.state, ["h1"]) })
    assert.equal(r3.applied, true)
    assert.equal(r3.animated, false)
    assert.equal(fake.runs.length, 0)
    assert.equal(farView.session.toFile().blocks[0].type, "heading")
  }

  // onStart failures and reentrant cancel/destroy tear down cleanly without losing applied=true.
  for (const mode of ["throw", "cancel", "destroy"]) {
    const dom = createMockDom(["h1", "p1"])
    const fake = makeFakeRunner()
    let ctrl
    ctrl = createLocalHeadingTransitionController({
      hostEl: dom.hostEl,
      editorEl: dom.editorEl,
      runTransition: fake.runner,
      onStart: () => {
        if (mode === "throw") throw new Error("onStart boom")
        if (mode === "cancel") ctrl.cancel()
        if (mode === "destroy") ctrl.destroy()
      },
    })
    const { session, view } = makeView(blocks.slice(0, 2))
    const r = ctrl.commit({ view, plan: planFor(view.state, ["h1"]) })
    assert.equal(r.applied, true, mode)
    assert.equal(r.animated, false, mode)
    assert.equal(fake.runs.length, 1, mode)
    assert.equal(fake.runs[0].state, "cancelled", mode)
    assert.equal(session.toFile().blocks[0].type, "heading", mode)
    await Promise.resolve()
    assertClean(dom, ctrl)
  }
})
