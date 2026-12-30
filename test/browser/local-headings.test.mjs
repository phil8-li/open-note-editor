// Real Chrome verification for offline bilingual local headings and the Siri Wave transition helper.
import assert from "node:assert/strict"
import { after, afterEach, before, test } from "node:test"
import { openHost } from "./page.mjs"

const HOST = `
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "./src/editor.css"
import "./src/siri-wave-transition.css"
import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { undoDepth } from "@tiptap/pm/history"
import { TextSelection } from "@tiptap/pm/state"
import { NoteEditor } from "./dist/index.js"
import { localHeadingPlan, noteFormatSources } from "./dist/core.js"
import {
  LOCAL_HEADING_NOTES,
  runDirectApplyPattern,
  runLocalHeadingsExample,
  runPartialAcceptPattern,
  runPreviewPattern,
} from "./examples/local-headings.mjs"
import { createLocalHeadingTransitionController } from "./examples/local-headings-transition.mjs"

let root, props, editor
const host = window.host = {
  errors: [],
  starts: [],
  localHeadingPlan,
  noteFormatSources,
  LOCAL_HEADING_NOTES,
  runPreviewPattern,
  runPartialAcceptPattern,
  runDirectApplyPattern,
  runLocalHeadingsExample,
  undoDepth: () => undoDepth(editor.prosemirrorView.state),
  pause: ms => new Promise(done => setTimeout(done, ms)),
  frame: () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))),
}
addEventListener("error", event => host.errors.push(String(event.message)))
addEventListener("unhandledrejection", event => host.errors.push(String(event.reason)))

host.view = () => editor.prosemirrorView
host.undo = () => editor.undo()
host.blocks = () => {
  const all = []
  host.view().state.doc.firstChild.forEach(node => all.push({
    id: node.attrs.id,
    type: node.firstChild.type.name,
    level: node.firstChild.attrs?.level,
    text: node.firstChild.textContent,
  }))
  return all
}
host.focusBlock = id => {
  const view = host.view()
  let pos = -1
  view.state.doc.descendants((node, p) => {
    if (pos < 0 && node.type.name === "blockContainer" && node.attrs.id === id) pos = p
    return pos < 0
  })
  view.focus()
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 2)))
}
host.render = next => {
  props = { ...props, ...next }
  flushSync(() => root.render(createElement("div", null,
    createElement("button", { id: "external-btn", type: "button" }, "Outside"),
    createElement(NoteEditor, {
      noteId: "lh-note",
      editorRef: value => { editor = value },
      ...props,
    }),
  )))
}
host.mount = async next => {
  root?.unmount()
  props = {}
  host.starts = []
  root = createRoot(document.getElementById("root"), { onUncaughtError: error => host.errors.push(error.message) })
  host.render(next)
  await host.pause(150)
}
host.unmount = () => {
  root?.unmount()
  root = null
}
host.makeController = (opts = {}) => {
  const body = document.querySelector(".one-body")
  const editorEl = document.querySelector(".one-note-live .bn-editor")
  return createLocalHeadingTransitionController({
    hostEl: body,
    editorEl,
    onStart: info => host.starts.push(info),
    ...opts,
  })
}
host.invariants = () => {
  const stages = document.querySelectorAll("[data-one-local-heading-stage]").length
  const swLayers = document.querySelectorAll(".one-sw-layer").length
  const liveOuters = [...document.querySelectorAll(".one-note-live [data-node-type='blockOuter']")]
  const hidden = liveOuters.filter(el => {
    const cs = getComputedStyle(el)
    return cs.visibility !== "visible" || cs.opacity !== "1"
  }).map(el => el.getAttribute("data-id"))
  const dataIds = liveOuters.map(el => el.getAttribute("data-id"))
  const dupDataIds = dataIds.length !== new Set(dataIds).size
  const domIds = [...document.querySelectorAll("[id]")].map(el => el.id)
  const dupDomIds = domIds.length !== new Set(domIds).size
  const emptyShells = [...document.querySelectorAll(".bn-editor")].filter(el => !el.querySelector(".bn-block-group")).length
  return {
    stages,
    swLayers,
    hidden,
    dupDataIds,
    dupDomIds,
    emptyShells,
    liveAttr: Boolean(document.querySelector("[data-one-local-heading-live]")),
  }
}
host.ready = true
`

let page
before(async () => { page = await openHost(HOST) })
after(() => page?.close())
afterEach(async () => {
  await page.send("Emulation.setEmulatedMedia", { features: [] }).catch(() => {})
  await page.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => {})
  assert.deepEqual(await page.run(() => host.errors.splice(0)), [], "the page reported an error")
})

const clean = { stages: 0, swLayers: 0, hidden: [], dupDataIds: false, dupDomIds: false, emptyShells: 0, liveAttr: false }

test("offline bilingual example runs all 3 patterns in Chrome offline mode with zero network requests", async () => {
  await page.send("Network.enable")
  const perfCount = () => page.run(() => performance.getEntriesByType("resource").length)
  const beforeCount = await perfCount()
  await page.run(() => performance.clearResourceTimings())
  await page.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })

  const result = await page.run(() => {
    const summary = host.runLocalHeadingsExample()
    return {
      summary,
      resources: performance.getEntriesByType("resource").map(entry => entry.name),
    }
  })
  assert.ok(beforeCount >= 0)
  assert.deepEqual(result.resources, [])
  assert.deepEqual(result.summary.mixed.preview, ["m-h1", "m-h2", "m-h3"])
  assert.deepEqual(result.summary.chinese.preview, ["z-h1", "z-h2", "z-h3"])
  assert.deepEqual(result.summary.english.preview, ["e-h1", "e-h2"])
  assert.deepEqual(result.summary.control.preview, [])
})

test("local heading Siri Wave commits once, keeps focus and cleans up on complete, interrupt, cancel, blur, switch, rapid, reduced-motion, fallback and unmount", async () => {
  const sampleBlocks = () => [
    { id: "title", type: "heading", props: { level: 1 }, content: "Q2 发布记录" },
    { id: "h1", type: "paragraph", content: "Overview" },
    { id: "p1", type: "paragraph", content: "本周完成核心同步与离线标题预览的联调测试，所有用例均已通过。" },
    { id: "h2", type: "paragraph", content: "核心指标：" },
    { id: "p2", type: "paragraph", content: "P95 edit latency stayed below 8 ms across ten thousand synthetic blocks." },
  ]

  // 1. Happy path + focus retention (caret inside promoted block itself) + undo depth + no-op repeat does not animate.
  const happy = await page.run(async blocks => {
    await host.mount({ initialBlocks: blocks })
    host.focusBlock("h1")
    const beforeFocus = document.activeElement
    const beforeDepth = host.undoDepth()
    const ctrl = host.makeController({ durationMs: 120, renderer: "dom" })
    const view = host.view()
    const plan = host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h1"]))
    const res = ctrl.commit({ view, plan })
    const midFocusSame = document.activeElement === beforeFocus
    const midStage = document.querySelectorAll("[data-one-local-heading-stage]").length
    const midEmptyShells = [...document.querySelectorAll(".bn-editor")].filter(el => !el.querySelector(".bn-block-group")).length
    await host.pause(260)
    const afterDepth = host.undoDepth()
    const afterFocusSame = document.activeElement === beforeFocus
    // Repeat with empty plan produces zero new starts.
    const repeatPlan = host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h1"]))
    const repeatRes = ctrl.commit({ view, plan: repeatPlan })
    const inv = host.invariants()
    const updated = host.blocks()
    ctrl.destroy()
    return { applied: res.applied, animated: res.animated, repeatApplied: repeatRes.applied, midFocusSame, afterFocusSame, midStage, midEmptyShells, beforeDepth, afterDepth, starts: host.starts.length, inv, updated }
  }, sampleBlocks())
  assert.equal(happy.applied, true)
  assert.equal(happy.animated, true)
  assert.equal(happy.repeatApplied, false)
  assert.equal(happy.starts, 1)
  assert.equal(happy.midStage, 1)
  assert.equal(happy.midEmptyShells, 0)
  assert.equal(happy.midFocusSame, true, "focus must not be lost mid-transition")
  assert.equal(happy.afterFocusSame, true, "focus must not be lost after transition")
  assert.equal(happy.afterDepth, happy.beforeDepth + 1)
  assert.equal(happy.updated[0].level, 1)
  assert.equal(happy.updated[1].type, "heading")
  assert.equal(happy.updated[1].level, 2)
  assert.deepEqual(happy.inv, clean)

  // 2. Interrupt (pointerdown), cancel, Escape, blur continues without stealing focus.
  const interactions = await page.run(async blocks => {
    await host.mount({ initialBlocks: blocks })
    const ctrl = host.makeController({ durationMs: 600, renderer: "dom" })
    const view = host.view()
    const plan = host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h1"]))
    ctrl.commit({ view, plan })
    // Blur to external button -> must continue running and never move focus back!
    const btn = document.getElementById("external-btn")
    btn.focus()
    const activeAfterBlur = ctrl.isActive
    const focusAfterBlur = document.activeElement === btn
    // Pointerdown inside editor settles synchronously.
    document.querySelector(".one-note-live .bn-editor").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
    const activeAfterPointer = ctrl.isActive
    const inv1 = host.invariants()

    // Second commit interrupted by Escape, third by explicit cancel, plus verify Escape/keydown/hidden.
    const plan2 = host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h2"]))
    ctrl.commit({ view, plan: plan2 })
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    const activeAfterEsc = ctrl.isActive
    const invEsc = host.invariants()
    const focusStillBtn = document.activeElement === btn
    const depth = host.undoDepth()
    ctrl.destroy()
    return { activeAfterBlur, focusAfterBlur, activeAfterPointer, activeAfterEsc, focusStillBtn, inv1, invEsc, depth, blocks: host.blocks() }
  }, sampleBlocks())
  assert.equal(interactions.activeAfterBlur, true)
  assert.equal(interactions.focusAfterBlur, true)
  assert.equal(interactions.activeAfterPointer, false)
  assert.equal(interactions.activeAfterEsc, false)
  assert.equal(interactions.focusStillBtn, true)
  assert.deepEqual(interactions.inv1, clean)
  assert.deepEqual(interactions.invEsc, clean)
  assert.equal(interactions.blocks[1].type, "heading")
  assert.equal(interactions.blocks[3].type, "heading")
  assert.equal(interactions.depth, 2)

  // 2b. Explicit cancel + keydown in editor + notifyDocChange (undo) + visibilitychange (hidden) + no-op/composing/readonly guards.
  const moreEvents = await page.run(async blocks => {
    await host.mount({ initialBlocks: blocks })
    const ctrl = host.makeController({ durationMs: 600, renderer: "dom" })
    const view = host.view()
    const p1 = host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h1"]))
    // Guard: read-only (both editable: false and live view.editable === false with default arg) does not apply or animate.
    const ro = ctrl.commit({ view, plan: p1, editable: false })
    const prevEditable = view.props.editable
    view.setProps({ editable: () => false })
    const viewEditableWasFalse = view.editable === false
    const roView = ctrl.commit({ view, plan: p1 })
    const roViewType = host.blocks()[1].type
    view.setProps({ editable: prevEditable })
    const roStarts = host.starts.length
    // Cancel leaves doc committed and cleans stage.
    ctrl.commit({ view, plan: p1 })
    ctrl.cancel()
    const invCancel = host.invariants()
    // Keydown in editor settles.
    const p2 = host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h2"]))
    ctrl.commit({ view, plan: p2 })
    document.querySelector(".one-note-live .bn-editor").dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))
    const activeAfterKey = ctrl.isActive
    const invKey = host.invariants()
    // Undo reverts h2 and depth returns to 1; visibilitychange (hidden) settles; far block skips animation.
    const depthBeforeUndo = host.undoDepth()
    host.undo()
    ctrl.notifyDocChange({ docChanged: true })
    const depthAfterUndo = host.undoDepth()
    const p2Again = host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h2"]))
    ctrl.commit({ view, plan: p2Again })
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
    document.dispatchEvent(new Event("visibilitychange"))
    const activeAfterHidden = ctrl.isActive
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" })
    const invHidden = host.invariants()
    ctrl.destroy()
    return { roApplied: ro.applied, roViewApplied: roView.applied, viewEditableWasFalse, roViewType, roStarts, invCancel, activeAfterKey, invKey, depthBeforeUndo, depthAfterUndo, activeAfterHidden, invHidden, types: host.blocks().map(b => b.type) }
  }, sampleBlocks())
  assert.equal(moreEvents.roApplied, false)
  assert.equal(moreEvents.viewEditableWasFalse, true)
  assert.equal(moreEvents.roViewApplied, false)
  assert.equal(moreEvents.roViewType, "paragraph")
  assert.equal(moreEvents.roStarts, 0)
  assert.deepEqual(moreEvents.invCancel, clean)
  assert.equal(moreEvents.activeAfterKey, false)
  assert.deepEqual(moreEvents.invKey, clean)
  assert.equal(moreEvents.depthBeforeUndo, 2)
  assert.equal(moreEvents.depthAfterUndo, 1)
  assert.equal(moreEvents.activeAfterHidden, false)
  assert.deepEqual(moreEvents.invHidden, clean)
  assert.deepEqual(moreEvents.types, ["heading", "heading", "paragraph", "heading", "paragraph"])

  // 3. Rapid consecutive commits + Escape + note switch.
  const rapidAndSwitch = await page.run(async blocks => {
    await host.mount({ initialBlocks: blocks })
    const ctrl = host.makeController({ durationMs: 500, renderer: "dom" })
    const view = host.view()
    ctrl.commit({ view, plan: host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h1"])) })
    ctrl.commit({ view, plan: host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h2"])) })
    const stageCount = document.querySelectorAll("[data-one-local-heading-stage]").length
    ctrl.onNoteSwitch()
    host.render({ noteId: "lh-note-2", initialBlocks: [{ id: "other", type: "paragraph", content: "Second note." }] })
    await host.pause(60)
    const inv = host.invariants()
    ctrl.destroy()
    return { stageCount, starts: host.starts.length, inv, other: host.blocks() }
  }, sampleBlocks())
  assert.equal(rapidAndSwitch.stageCount, 1)
  assert.equal(rapidAndSwitch.starts, 2)
  assert.deepEqual(rapidAndSwitch.inv, clean)
  assert.equal(rapidAndSwitch.other[0].text, "Second note.")

  // 4. Reduced motion uses crossfade renderer (zero .one-sw-layer) and completes cleanly.
  await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
  const reduced = await page.run(async blocks => {
    await host.mount({ initialBlocks: blocks })
    const ctrl = host.makeController()
    const view = host.view()
    const res = ctrl.commit({ view, plan: host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h1"])) })
    const renderer = host.starts[0]?.renderer
    const midSwLayers = document.querySelectorAll(".one-sw-layer").length
    await host.pause(280)
    const inv = host.invariants()
    ctrl.destroy()
    return { applied: res.applied, renderer, midSwLayers, inv }
  }, sampleBlocks())
  assert.equal(reduced.applied, true)
  assert.equal(reduced.renderer, "crossfade")
  assert.equal(reduced.midSwLayers, 0)
  assert.deepEqual(reduced.inv, clean)

  // 5. Degraded fallback (engine load fails / throwing) + unmount mid-flight.
  await page.send("Emulation.setEmulatedMedia", { features: [] })
  const fallbackAndUnmount = await page.run(async blocks => {
    await host.mount({ initialBlocks: blocks })
    const view = host.view()
    const failCtrl = host.makeController({ loadTransition: () => Promise.reject(new Error("offline chunk")) })
    const failRes = failCtrl.commit({ view, plan: host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h1"])) })
    const pendingOk = await failRes.pending
    const invFail = host.invariants()
    failCtrl.destroy()

    const liveCtrl = host.makeController({ durationMs: 800, renderer: "dom" })
    liveCtrl.commit({ view, plan: host.localHeadingPlan(host.noteFormatSources(view.state.doc), new Set(["h2"])) })
    liveCtrl.destroy()
    host.unmount()
    await host.pause(50)
    const remainingStages = document.querySelectorAll("[data-one-local-heading-stage], .one-sw-layer").length
    return { applied: failRes.applied, pendingOk, invFail, remainingStages }
  }, sampleBlocks())
  assert.equal(fallbackAndUnmount.applied, true)
  assert.equal(fallbackAndUnmount.pendingOk, false)
  assert.deepEqual(fallbackAndUnmount.invFail, clean)
  assert.equal(fallbackAndUnmount.remainingStages, 0)
})
