import assert from "node:assert/strict"
import test from "node:test"
import {
  INK_DURATION_MS, INK_PARTICLE_LIMIT, INK_REDUCED_MOTION_MS, INK_REVERSE_DURATION_MS,
  runInkTransform, startInkAnticipation,
} from "../dist/ink-transition.js"
import { inkLineTiming, inkMaterial, resolveInkRgb } from "../dist/ink-motion.js"
import { createClock, createMockHarness } from "./transition-harness.mjs"

function setup(theme = "light") {
  const h = createMockHarness(theme)
  const clock = createClock()
  const { stageEl, rawEl, formattedEl, rawTranscript, doc } = h
  const events = new EventTarget()
  doc.addEventListener = events.addEventListener.bind(events)
  doc.removeEventListener = events.removeEventListener.bind(events)
  const run = (options = {}) => runInkTransform({
    stageEl, rawEl, formattedEl, rawTranscript, formattedBlocks: h.blocks,
    scheduler: clock.scheduler, theme, seed: 1234, ...options,
  })
  function assertClean() {
    assert.equal(clock.pendingCount, 0)
    assert.deepEqual(stageEl.children, [rawEl, formattedEl])
    for (const el of [stageEl, rawEl, formattedEl]) assert.equal(el.hasStyle, false)
    for (const listeners of stageEl.listeners.values()) assert.equal(listeners.size, 0)
  }
  return { ...h, ...clock, run, events, assertClean }
}

test("Ink: 520/440/160 ms, no motion without a stage, no lost completion", async () => {
  assert.deepEqual([INK_DURATION_MS, INK_REVERSE_DURATION_MS, INK_REDUCED_MOTION_MS], [520, 440, 160])
  let completions = 0
  const empty = runInkTransform({ stageEl: null, onComplete() { completions++ } })
  assert.equal(await empty.finished, "completed")
  empty.settle()
  assert.equal(completions, 1)
  const h = setup()
  const run = h.run({ durationMs: 10_000 })
  assert.ok(run.durationMs <= 650)
  run.cancel()
  h.assertClean()
})

test("Ink: Gather adds weight within 100 ms to just the requested text and cancels without a trace", () => {
  const h = setup()
  const [heading, body] = h.formattedEl.children
  const press = startInkAnticipation({
    stageEl: h.stageEl, targetEl: h.formattedEl, scheduler: h.scheduler,
    blockIds: ["b-1"], origin: { x: 60, y: 78 },
  })
  h.step(50)
  const weight = parseFloat(heading.style.getPropertyValue("-webkit-text-stroke-width"))
  assert.ok(weight > 0 && weight <= .4)
  assert.equal(heading.style.getPropertyValue("transform"), "")
  assert.equal(body.hasStyle, false)
  press.cancel()
  assert.equal(heading.hasStyle, false)
  h.assertClean()
})

test("Ink: 200 seeds keep the wet edge and grain deterministic, no detached mark can be mistaken for a diacritic", () => {
  const grains = new Set()
  for (let seed = 0; seed < 200; seed++) {
    const material = inkMaterial(seed)
    assert.deepEqual(material, inkMaterial(seed))
    grains.add(material.offset.join(","))
    assert.equal(INK_PARTICLE_LIMIT, 0)
    assert.ok(material.headingReach <= 1 && material.bodyReach <= .5)
    assert.ok(material.bend < 2)
  }
  assert.equal(grains.size, 200)
})

test("Ink: front runs in writing order and local lift, swap and form stay in the reading budget", () => {
  for (const width of [6, 96, 240, 740, 1600]) {
    for (const distance of [0, .5, 1]) {
      for (const heading of [false, true]) {
        const ltr = inkLineTiming(distance, width, heading, false)
        const rtl = inkLineTiming(distance, width, heading, true)
        assert.equal(rtl.lead, -ltr.lead)
        assert.ok(ltr.lead > 0 && ltr.lead * width / ltr.span <= 46.01)
        assert.ok(ltr.span + 42 <= 120)
        assert.ok(ltr.start + ltr.span + 31 < .75 * INK_DURATION_MS)
      }
    }
  }
})

test("Ink: no GPU falls back to stationary text in both themes, including CJK and combining marks", async () => {
  for (const theme of ["light", "dark"]) {
    const h = setup(theme)
    const line = "花园手记 cafe\u0301"
    h.formattedEl.children[0].textContent = line
    const run = h.run()
    assert.equal(run.renderer, "dom")
    const layer = h.stageEl.querySelector(".one-ink-layer")
    assert.equal(layer.getAttribute("aria-hidden"), "true")
    assert.ok(layer.textContent.includes("cafe\u0301"))
    assert.equal(layer.querySelector("canvas"), null)
    h.step(50)
    for (const s of layer.querySelectorAll("span")) assert.doesNotMatch(s.style.transform ?? "", /scale|translateX/)
    h.step(340)
    assert.equal(h.formattedEl.style.getPropertyValue("opacity"), "")
    assert.equal(layer.style.opacity, "0")
    h.step(130)
    assert.equal(await run.finished, "completed")
    h.assertClean()
  }
})

test("Ink: keys, IME, pointer, touch and scroll synchronously release the finished text without consuming input", async () => {
  for (const reducedMotion of [false, true]) {
    for (const type of ["keydown", "beforeinput", "compositionstart", "click", "pointerdown", "touchstart", "scroll"]) {
      const h = setup()
      const run = h.run({ reducedMotion })
      h.step(20)
      const event = new Event(type, { cancelable: true })
      if (["click", "pointerdown", "touchstart"].includes(type)) h.stageEl.dispatchEvent(event)
      else h.events.dispatchEvent(event)
      assert.equal(event.defaultPrevented, false)
      h.assertClean()
      assert.equal(await run.finished, "completed")
    }
  }
})

test("Ink: reduced motion is an opacity-only crossfade and the OS preference wins", async () => {
  const h = setup()
  h.win.matchMedia = () => ({ matches: true })
  const run = h.run({ reducedMotion: false })
  h.step(40)
  assert.equal(run.renderer, "crossfade")
  assert.equal(h.stageEl.children.length, 2)
  assert.equal(h.formattedEl.style.getPropertyValue("transform"), "")
  assert.ok(Number(h.formattedEl.style.getPropertyValue("opacity")) > 0)
  h.step(120)
  assert.equal(await run.finished, "completed")
  h.assertClean()
})

test("Ink: a late first paint, outside edit, or width change settles in place", async () => {
  for (const reason of ["slow", "width", "edit"]) {
    const h = setup()
    let resize, edit
    h.win.ResizeObserver = class { constructor(fn) { resize = fn } observe() {} disconnect() { resize = null } }
    h.win.MutationObserver = class { constructor(fn) { edit = fn } observe() {} disconnect() { edit = null } }
    const run = h.run()
    if (reason === "slow") h.step(251)
    if (reason === "width") { h.stageEl.rect.w -= 30; resize() }
    if (reason === "edit") edit()
    h.assertClean()
    assert.equal(resize, null)
    assert.equal(edit, null)
    assert.equal(await run.finished, "completed")
  }
})

test("Ink: 50 rapid replays leave no style, layer, listener or callback; only the completed run signals Undo", async () => {
  const h = setup()
  let count = 0
  const handles = Array.from({ length: 50 }, () => {
    const run = h.run({ onComplete() { count++; h.assertClean() } })
    h.step(16)
    return run
  })
  assert.equal(count, 0)
  handles.at(-1).settle()
  assert.equal(count, 1)
  assert.deepEqual(await Promise.all(handles.map(run => run.finished)), [...Array(49).fill("cancelled"), "completed"])
  h.assertClean()
})

test("Ink: resolveInkRgb converts oklch/wide-gamut CSS colors via sRGB 2D canvas and preserves theme fallback", () => {
  // Mock browser 2D canvas resolving oklch(0.985 0 0) -> sRGB [250, 250, 250, 255]
  const mockDoc = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext() {
        let last = ""
        return {
          clearRect() {},
          set fillStyle(v) { last = v },
          get fillStyle() { return last },
          fillRect() {},
          getImageData() {
            if (last === "oklch(0.985 0 0)") return { data: new Uint8ClampedArray([250, 250, 250, 255]) }
            if (last === "color(display-p3 0.2 0.4 0.8)") return { data: new Uint8ClampedArray([51, 102, 204, 255]) }
            return { data: new Uint8ClampedArray([0, 0, 0, 0]) }
          },
        }
      },
    }),
  }
  const darkOk = resolveInkRgb(mockDoc, "oklch(0.985 0 0)", true)
  assert.ok(darkOk[0] > 0.97 && darkOk[1] > 0.97 && darkOk[2] > 0.97, `expected light ink, got ${darkOk}`)
  const p3 = resolveInkRgb(mockDoc, "color(display-p3 0.2 0.4 0.8)", false)
  assert.ok(Math.abs(p3[2] - 0.8) < 0.01)
  // Without 2D canvas (headless DOM), oklch must NOT divide 0.985 by 255 into black ink.
  const noCanvasDark = resolveInkRgb(null, "oklch(0.985 0 0)", true)
  assert.ok(noCanvasDark[0] > 0.9 && noCanvasDark[1] > 0.9 && noCanvasDark[2] > 0.9)
  const noCanvasLight = resolveInkRgb(null, "oklch(0.145 0 0)", false)
  assert.ok(noCanvasLight[0] < 0.15)
  assert.deepEqual(resolveInkRgb(null, "rgb(255, 0, 128)", true), [1, 0, 128 / 255])
})

test("Ink: matched rich clones glide vertically with inkGlide instead of jumping to final y", () => {
  const h = setup()
  const makeImg = (y) => {
    const img = h.doc.createElement("img")
    img.setAttribute("src", "data:image/svg+xml,<svg/>")
    img.setAttribute("data-content-type", "image")
    img.complete = true
    img.naturalWidth = 120
    img.naturalHeight = 40
    img.rect = { x: 10, y, w: 120, h: 40 }
    img.cloneNode = () => {
      const c = h.doc.createElement("img")
      c.setAttribute("src", img.getAttribute("src"))
      c.rect = { ...img.rect }
      return c
    }
    return img
  }
  const rawImg = makeImg(320)
  const fmtImg = makeImg(280)
  h.rawEl.appendChild(rawImg)
  h.formattedEl.appendChild(fmtImg)
  const run = h.run()
  const layer = h.stageEl.querySelector(".one-ink-layer")
  const clone = layer?.querySelector("img")
  assert.ok(clone, "expected cloned rich image inside .one-ink-layer")
  const parseTy = () => {
    const m = (clone.style.transform || "").match(/translate3d\(0,\s*([-\d.]+)px,\s*0\)/)
    return m ? Number(m[1]) : 0
  }
  const at0 = parseTy()
  assert.ok(Math.abs(at0 - 40) < 0.5, `expected dy ~40px at t=0, got ${at0}`)
  h.step(50)
  const at50 = parseTy()
  assert.ok(at50 > 0 && at50 < 40, `expected mid-glide dy between 0 and 40 at 50ms, got ${at50}`)
  h.step(170)
  assert.equal(parseTy(), 0, "expected rich clone settled at 0 offset after glide completes")
  run.cancel()
  rawImg.remove()
  fmtImg.remove()
  h.assertClean()
})
