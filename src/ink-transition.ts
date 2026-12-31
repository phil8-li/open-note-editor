import { createStyleLedger, extractContentUnits, prefersReducedMotion, resolveWaveOrigin, runReducedMotionCrossfade, transitionViewport, unionRects, type ContentRect } from "./content-transform.ts"
import { capture, pairLines, type Pair } from "./ink-capture.ts"
import { inkGl } from "./ink-gl.ts"
import type { FormatTransitionOptions, FormatTransitionHandle } from "./format-transition.ts"
import { startSiriWaveAnticipation, type SiriWaveAnticipationOptions } from "./siri-wave-transition.ts"

import { inkGlide, inkLineTiming, resolveInkRgb } from "./ink-motion.ts"
import * as spec from "./motion-spec.ts"
export { INK_DURATION_MS, INK_REDUCED_MOTION_MS, INK_REVERSE_DURATION_MS, INK_PARTICLE_LIMIT } from "./motion-spec.ts"

export type InkOptions = FormatTransitionOptions & {
  seed?: number
  renderer?: "webgl2" | "dom" | "auto"
}
export type InkHandle = FormatTransitionHandle & { durationMs: number, renderer: "webgl2" | "dom" | "none" | "crossfade" }
const active = new WeakMap<HTMLElement, InkHandle>()
const clamp = (v: number) => Math.min(1, Math.max(0, v))
function smooth(a: number, b: number, v: number) { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }


function fallback(layer: HTMLElement, rows: Pair[]) {
  const painters: ((ms: number) => void)[] = []
  for (const row of rows) for (const line of [row.from, row.to]) {
    if (!line) continue
    const incoming = line === row.to
    const { a, b } = row
    const group = layer.ownerDocument.createElement("div")
    Object.assign(group.style, { position: "absolute", top: `${line.box.y}px`, left: `${line.box.x}px`, direction: row.rtl ? "rtl" : "ltr", whiteSpace: "pre" })
    const spans: { el: HTMLElement, start: number }[] = []
    for (const word of line.words) {
      const el = layer.ownerDocument.createElement("span")
      const { typography: t, rect: r } = word
      el.textContent = word.text
      Object.assign(el.style, { position: "absolute", left: `${r.x - line.box.x}px`, top: `${r.y - line.box.y}px`, fontFamily: t.fontFamily, fontWeight: t.fontWeight, fontStyle: t.fontStyle, fontSize: `${t.fontSize}px`, lineHeight: `${r.h}px`, letterSpacing: t.letterSpacing, textDecoration: t.textDecoration })
      group.appendChild(el)
      const u = clamp((r.x + .5 * r.w - b.x) / Math.max(1, b.w))
      const start = row.start + row.span * (row.rtl ? 1 - u : u)
      spans.push({ el, start })
    }
    if (line.marker) {
      const m = line.marker, el = layer.ownerDocument.createElement("span")
      el.textContent = m.label || (m.kind === "checkbox" ? m.checked ? "☑" : "☐" : "│")
      Object.assign(el.style, { position: "absolute", left: `${m.rect.x - line.box.x}px`, top: `${m.rect.y - line.box.y}px`, lineHeight: `${m.rect.h}px`, fontSize: `${m.fontSize}px` })
      group.appendChild(el)
      spans.push({ el, start: spans[0].start })
    }
    layer.appendChild(group)
    painters.push((ms: number) => {
      const center = a.y + a.h / 2 + (b.y + b.h / 2 - a.y - a.h / 2) * inkGlide(ms)
      group.style.top = `${center - line.box.h / 2}px`
      for (const { el, start } of spans) {
        const age = ms - start, hold = spec.INK_HOLD_CHANGED_MS
        const wet = smooth(-8, 28, age) * (1 - smooth(35, 172, age)) * row.strength
        el.style.opacity = String(row.same ? +incoming : incoming ? smooth(-hold, spec.INK_CROSS_EDGE_MS, age) : 1 - smooth(-spec.INK_CROSS_EDGE_MS, hold, age))
        if (incoming) { el.style.webkitTextStrokeWidth = `${wet * .82}px`; el.style.transform = `translateY(${-wet * .72}px)` }
      }
    })
  }
  return { dispose() { }, paint(ms: number) { for (const painter of painters) painter(ms) } }
}

/** Anticipate a press without changing layout or painting on the paper. */
export function startInkAnticipation(options: SiriWaveAnticipationOptions) {
  // Use the same learned pressure signal. Omitting stageEl requests signal only.
  const signal = startSiriWaveAnticipation({ ...options, stageEl: undefined, targetEl: undefined })
  const root = options.targetEl ?? options.stageEl
  const view = root?.ownerDocument.defaultView
  if (!root || !view || options.reducedMotion || prefersReducedMotion(root)) return signal
  const ledger = createStyleLedger()
  const ids = options.blockIds && new Set(options.blockIds)
  const area = root.getBoundingClientRect()
  const origin = resolveWaveOrigin(options.origin, area)
  const blocks = Array.from(root.querySelectorAll<HTMLElement>('[data-voice-block-id], [data-node-type="blockOuter"], p'))
  const affected = blocks.filter(block => !ids || ids.has(block.getAttribute("data-id") || block.getAttribute("data-voice-block-id") || "")).slice(0, 120).map(el => {
    const rect = el.getBoundingClientRect()
    const d = Math.hypot(Math.max(0, Math.abs(rect.left + rect.width / 2 - area.left - origin.x) - rect.width / 2), rect.top + rect.height / 2 - area.top - origin.y)
    return { el, gain: Math.max(0, 1 - d / spec.INK_PRESS_RADIUS) }
  }).filter(({ gain }) => gain > 0)
  const clock = options.scheduler ?? { now: () => view.performance.now(), requestFrame: (fn: FrameRequestCallback) => view.requestAnimationFrame(fn), cancelFrame: (id: unknown) => view.cancelAnimationFrame(Number(id)) }
  const start = clock.now()
  let frame: unknown
  let stopped = false
  function tick() {
    if (stopped) return
    frame = undefined
    const t = clamp((clock.now() - start) / spec.INK_PRESS_MS)
    for (const { el, gain } of affected) ledger.setStyle(el, "-webkit-text-stroke-width", `${spec.INK_STROKE * gain * (1 - (1 - t) ** 3)}px`)
    if (t < 1 && !stopped) frame = clock.requestFrame(tick)
  }
  tick()
  function stop() {
    stopped = true
    if (frame != null) { clock.cancelFrame(frame); frame = undefined }
    ledger.restoreAll()
  }
  return { update: signal.update, release() { stop(); return signal.release() }, cancel() { stop(); signal.cancel() }, get pressure() { return signal.pressure }, get anticipationProgress() { return signal.anticipationProgress } }
}

function watch(options: InkOptions, settle: () => void) {
  const { stageEl: stage } = options
  const target = options.direction === "formatted-to-raw" ? options.rawEl : options.formattedEl
  const doc = stage.ownerDocument, view = doc.defaultView!
  const cleanups: (() => void)[] = []
  const listen = (el: EventTarget, name: string) => {
    el.addEventListener?.(name, settle, { capture: true })
    cleanups.push(() => el.removeEventListener?.(name, settle, { capture: true }))
  }
  for (const event of ["keydown", "beforeinput", "compositionstart", "scroll"]) listen(doc, event)
  if (options.settleOnPointerDown !== false) {
    for (const event of ["pointerdown", "touchstart", "click"]) listen(stage, event)
  }
  listen(view, "resize")
  const motion = view.matchMedia?.("(prefers-reduced-motion: reduce)")
  if (motion) listen(motion, "change")
  if (view.MutationObserver && target) {
    const observer = new view.MutationObserver(settle)
    observer.observe(target, { childList: true, characterData: true, subtree: true })
    cleanups.push(() => observer.disconnect())
  }
  if (view.ResizeObserver) {
    const width = stage.getBoundingClientRect().width
    const observer = new view.ResizeObserver(() => {
      if (Math.abs(stage.getBoundingClientRect().width - width) > .5) settle()
    })
    observer.observe(stage)
    cleanups.push(() => observer.disconnect())
  }
  return () => { for (const off of cleanups.splice(0)) off() }
}

export function runInkTransform(options: InkOptions): InkHandle {
  const { stageEl: stage, rawEl, formattedEl } = options
  active.get(stage)?.cancel()
  const reverse = options.direction === "formatted-to-raw"
  const durationMs = Math.min(spec.INK_MAX_MS, Math.max(0, options.durationMs ?? (reverse ? spec.INK_REVERSE_DURATION_MS : spec.INK_DURATION_MS)))
  const doc = stage?.ownerDocument, view = doc?.defaultView
  const skip = (): InkHandle => {
    options.onPhaseChange?.("done"); options.onComplete?.()
    return { durationMs, renderer: "none", settle() { }, cancel() { }, finished: Promise.resolve("completed") }
  }
  if (!view || !stage.isConnected || !durationMs) return skip()
  const clock = options.scheduler ?? { now: () => view.performance.now(), requestFrame: (fn: FrameRequestCallback) => view.requestAnimationFrame(fn), cancelFrame: (id: unknown) => view.cancelAnimationFrame(Number(id)) }
  const start = clock.now()
  if (options.reducedMotion || prefersReducedMotion(stage)) {
    const fade = runReducedMotionCrossfade({ ...options, durationMs: Math.min(durationMs, spec.INK_REDUCED_MOTION_MS) })
    const settle = () => { off(); fade.settle() }
    const off = watch(options, settle)
    const handle: InkHandle = { ...fade, renderer: "crossfade", settle, cancel() { off(); fade.cancel() } }
    active.set(stage, handle)
    void fade.finished.then(() => {
      off()
      if (active.get(stage) === handle) active.delete(stage)
    })
    return handle
  }
  const source = reverse ? formattedEl : rawEl, target = reverse ? rawEl : formattedEl
  const area = stage.getBoundingClientRect()
  const viewport = transitionViewport(view)
  const extract = (el: HTMLElement) => extractContentUnits(el, area, { viewport, maxWords: 2000, cloneRich: true, ...(el === rawEl ? { fallbackText: options.rawTranscript } : { blocks: options.formattedBlocks }) })
  const old = extract(source), next = extract(target)
  const rows = pairLines(old, next)
  if (!next.words.length || rows.length > 220) return skip()
  const bounds = unionRects(rows.flatMap(r => [r.a, r.b]))
  const origin = options.origin ? resolveWaveOrigin(options.origin, area) : { x: bounds.x + bounds.w / 2, y: bounds.y - 24 }
  const radius = (x: number, y: number) => Math.hypot(spec.INK_RADIAL_SCALE * (x - origin.x), y - origin.y)
  const min = Math.min(...rows.map(({ b }) => radius(Math.max(b.x, Math.min(b.x + b.w, origin.x)), b.y + b.h / 2)))
  const max = Math.max(...rows.flatMap(({ b }) => [radius(b.x, b.y + b.h / 2), radius(b.x + b.w, b.y + b.h / 2)]))
  const style = view.getComputedStyle(target)
  const direction = new Map<string, boolean>()
  for (const el of Array.from(target.querySelectorAll?.('[data-voice-block-id], [data-node-type="blockOuter"]') ?? [])) {
    const id = el.getAttribute("data-voice-block-id") || el.getAttribute("data-id")
    if (id) direction.set(id, view.getComputedStyle(el).direction === "rtl")
  }
  let atlasHeight = 0
  for (const row of rows) {
    const { a, b } = row
    const d = clamp((radius(b.x + .5 * b.w, b.y + .5 * b.h) - min) / Math.max(1, max - min))
    row.rtl = direction.get(row.id) ?? (style.direction === "rtl")
    Object.assign(row, inkLineTiming(d, b.w, row.newHeading, row.rtl))
    // Reserve a wrapped line only after the next paragraph has moved away.
    if (!row.from) row.start = Math.max(row.start, spec.INK_NEW_ROW_MS)
    if (!row.to) { row.start = spec.INK_EXIT_MS; row.span = spec.INK_EXIT_SPAN_MS }
    const half = Math.ceil(Math.max(a.h, b.h) / 2) + 10
    row.center = atlasHeight + half
    atlasHeight += 2 * half
  }
  const dpr = Math.min(view.devicePixelRatio || 1, 3, 4096 / Math.max(atlasHeight, bounds.h + 24, bounds.w + 48))
  if (dpr < .7) return skip()
  const frame: ContentRect = { x: Math.floor(bounds.x) - 36, y: Math.floor(bounds.y) - 12, w: Math.ceil(bounds.w) + 48, h: Math.ceil(bounds.h) + 24 }
  const dark = options.theme
    ? options.theme === "dark"
    : stage.closest?.('[data-theme="dark"],[data-color-scheme="dark"],.dark') != null
      || (stage.closest?.('[data-theme="light"],[data-color-scheme="light"]') == null && Boolean(view.matchMedia?.("(prefers-color-scheme: dark)").matches))
  const color = style.color || (dark ? "rgb(240,240,240)" : "rgb(25,25,25)")
  const rgb = resolveInkRgb(doc, color, dark)
  const gain = spec.INK_PRESSURE_MIN + spec.INK_PRESSURE_GAIN * clamp(options.pressure ?? .5)
  const seed = options.seed ?? Math.floor(Math.random() * 4294967296)
  const layer = doc.createElement("div")
  layer.setAttribute("class", "one-ink-layer")
  layer.setAttribute("aria-hidden", "true"); layer.setAttribute("inert", "")
  Object.assign(layer.style, { position: "absolute", top: `${(stage.scrollTop || 0) - (stage.clientTop || 0)}px`, left: `${(stage.scrollLeft || 0) - (stage.clientLeft || 0)}px`, pointerEvents: "none", overflow: "visible", zIndex: "3", color })
  const ledger = createStyleLedger()
  let gl
  if (options.renderer !== "dom" && !view.matchMedia?.("(forced-colors: active)").matches) {
    try {
      const before = capture(doc, rows, dpr, frame, atlasHeight, "from"), after = capture(doc, rows, dpr, frame, atlasHeight, "to")
      gl = inkGl(layer, frame, dpr, rows, atlasHeight, [before.canvas, after.canvas], rgb, dark, gain, seed, options.renderer === "webgl2", () => finish("completed"))
      before.canvas.width = after.canvas.width = 0
    } catch { gl?.dispose(); gl = undefined }
  }
  const renderer = gl ?? fallback(layer, rows)
  const oldRichByKey = new Map(old.rich.map(u => [u.matchKey, u.rect.y]))
  const richClones: { clone: HTMLElement; dy: number }[] = []
  for (let i = 0; i < next.rich.length; i++) {
    const unit = next.rich[i]
    const { x, y, w, h } = unit.rect
    const fromY = oldRichByKey.get(unit.matchKey) ?? (old.rich[i]?.kind === unit.kind ? old.rich[i].rect.y : y)
    const dy = fromY - y
    Object.assign(unit.clone.style, { position: "absolute", top: `${y}px`, left: `${x}px`, width: `${w}px`, height: `${h}px` })
    if (dy) unit.clone.style.transform = `translate3d(0,${dy.toFixed(2)}px,0)`
    layer.appendChild(unit.clone)
    if (dy) richClones.push({ clone: unit.clone, dy })
  }
  const kind = gl ? "webgl2" : "dom"
  layer.setAttribute("data-ink-renderer", kind)
  if (clock.now() - start >= spec.INK_FIRST_FRAME_MS) { renderer.dispose(); return skip() }
  if (view.getComputedStyle(stage).position === "static") ledger.setStyle(stage, "position", "relative")
  const wasVisible = !source.hidden && view.getComputedStyle(source).visibility !== "hidden" && view.getComputedStyle(source).opacity !== "0"
  const destinationOpacity = target.style.getPropertyValue("opacity")
  const isolation = stage.style.getPropertyValue("isolation")
  const clear = view.getComputedStyle(stage).backgroundColor === "rgba(0, 0, 0, 0)"
  if (clear) { ledger.setStyle(stage, "isolation", "isolate"); layer.style.mixBlendMode = "plus-lighter" }
  stage.appendChild(layer)
  let frameId: unknown, done = false
  let resolve!: (outcome: "completed" | "cancelled") => void
  const finished = new Promise<"completed" | "cancelled">(r => resolve = r)
  const cleanups: (() => void)[] = []
  function finish(outcome: "completed" | "cancelled") {
    if (done) return
    done = true
    if (frameId != null) clock.cancelFrame(frameId)
    for (const clean of cleanups) clean()
    layer.remove(); renderer.dispose(); ledger.restoreAll()
    active.delete(stage)
    resolve(outcome)
    if (outcome === "completed") { options.onPhaseChange?.("done"); options.onComplete?.() }
  }
  const handle: InkHandle = { renderer: kind, durationMs, settle: () => finish("completed"), cancel: () => finish("cancelled"), finished }
  active.set(stage, handle)
  cleanups.push(watch(options, handle.settle))
  const phases = ["prepare", "active", "reveal", "settle"] as const
  let phase = -1
  let first = true, handedOff = false
  function tick() {
    if (done) return
    if (frameId != null && first) {
      first = false
      if (clock.now() - start >= spec.INK_FIRST_FRAME_MS) return handle.settle()
    }
    const t = clamp((clock.now() - start) / durationMs)
    if (t >= 1 || !stage.isConnected) return handle.settle()
    const ms = t * spec.INK_DURATION_MS
    const at = t < .08 ? 0 : t < .34 ? 1 : t < .68 ? 2 : 3
    while (phase < at && !done) {
      phase++
      options.onPhaseChange?.(phases[phase])
    }
    if (done) return
    try {
      const enter = wasVisible && ms <= spec.INK_ENTRY_MS ? 0 : 1
      // Hand the weight over first. Let the final narrow edge dry on its own,
      // over the native raster, instead of moving the whole editor to a layer.
      const tail = 1 - smooth(spec.INK_HANDOFF_START, spec.INK_HANDOFF_END, ms)
      const leave = 1 - (.99 * tail ** spec.INK_HANDOFF_POWER + .01 * tail)
      if (handedOff) { frameId = clock.requestFrame(tick); return }
      if (leave < 1) {
        renderer.paint(ms)
        if (richClones.length) {
          const rem = 1 - inkGlide(ms)
          for (const item of richClones) {
            item.clone.style.transform = rem > 0.0005 ? `translate3d(0,${(item.dy * rem).toFixed(2)}px,0)` : ""
          }
        }
      }
      // Below two alpha steps keep the live typography on its own paint path.
      // In particular, a composited underline can round differently even at .999 opacity.
      const native = 1 - leave < 2 / 255
      if (native && clear) {
        layer.style.mixBlendMode = "normal"
        ledger.setStyle(stage, "isolation", isolation || null)
      }
      layer.style.opacity = String(enter * (1 - leave))
      if (wasVisible) ledger.setStyle(source, "opacity", String(1 - enter))
      ledger.setStyle(target, "opacity", native ? destinationOpacity || null : String(leave))
      if (leave === 1) {
        handedOff = true
        layer.remove()
      }
      frameId = clock.requestFrame(tick)
    } catch { handle.settle() }
  }
  tick()
  return handle
}
