/**
 * Optional Siri Wave transition helper for applying a sparse `localHeadingPlan` beside the editor.
 *
 * Reuses `./siri-wave` (`runSiriWaveTransform`) and expects `./siri-wave.css` (or `./style.css`)
 * in the page. Never adds a package export, never writes inline styles onto ProseMirror nodes,
 * and starts the animation at most once per commit — only after `dispatchWithCollabIsolation`
 * reports `applied: true` and the document actually changed.
 *
 * Live blocks are hidden strictly by a `<style>` element inside the inert overlay stage, so
 * removing the stage (on completion, settle, cancel, note switch, throw, or unmount) always
 * restores visibility in one step. Cancellation never reverts the committed document.
 */
import { createScopedNoteFormatTransaction, dispatchWithCollabIsolation } from "../dist/core.js"
import { runSiriWaveTransform } from "../dist/siri-wave-transition.js"

const STAGE_ATTR = "data-one-local-heading-stage"
const LIVE_ATTR = "data-one-local-heading-live"

let nextScopeId = 1

function escapeAttr(value) {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value)
  return String(value).replace(/["\\]/g, "\\$&")
}

function findBlockOuter(editorEl, id) {
  if (!editorEl || typeof editorEl.querySelectorAll !== "function") return null
  const selector = `[data-node-type="blockOuter"][data-id="${escapeAttr(id)}"]`
  if (typeof editorEl.querySelector === "function") {
    const found = editorEl.querySelector(selector)
    if (found) return found.hasAttribute?.("data-one-far") ? null : found
  }
  return null
}

function boxRelativeTo(el, hostBox) {
  const rect = el.getBoundingClientRect?.()
  if (!rect) return null
  return {
    left: rect.left - hostBox.left,
    top: rect.top - hostBox.top,
    width: rect.width,
    height: rect.height,
  }
}

function sanitizeClone(source) {
  const clone = source.cloneNode(true)
  const nodes = [clone, ...(typeof clone.querySelectorAll === "function" ? Array.from(clone.querySelectorAll("[id],[data-id],[contenteditable]")) : [])]
  for (const node of nodes) {
    node.removeAttribute?.("id")
    node.removeAttribute?.("data-id")
    node.removeAttribute?.("contenteditable")
  }
  return clone
}

function captureVisibleBlocks(editorEl, ids, hostBox) {
  const captured = []
  for (const id of ids) {
    const el = findBlockOuter(editorEl, id)
    if (!el) return null
    const box = boxRelativeTo(el, hostBox)
    if (!box || box.width <= 0 || box.height <= 0) return null
    captured.push({ id, el, box, clone: sanitizeClone(el) })
  }
  return captured
}

function makeLayerShell(doc, editorEl, kind) {
  const wrap = doc.createElement("div")
  wrap.className = `one-lh-wrap one-lh-${kind}`
  wrap.setAttribute("style", "position:absolute;inset:0;pointer-events:none;")
  // Nest inside `.bn-block-group` when cloning `.bn-editor` classes so BlockNote's global
  // pointer handlers never encounter a `.bn-editor` without a `.bn-block-group`.
  const container = editorEl.closest?.(".bn-container")
  const root = doc.createElement("div")
  root.className = `${container?.className || "bn-container bn-root"} one-lh-root`.trim()
  const editorCopy = doc.createElement("div")
  editorCopy.className = `${String(editorEl.className || "bn-editor").replace(/\bProseMirror-focused\b/g, "")} one-lh-doc`.trim()
  const group = doc.createElement("div")
  group.className = "bn-block-group one-lh-group"
  group.setAttribute("data-node-type", "blockGroup")
  editorCopy.appendChild(group)
  root.appendChild(editorCopy)
  wrap.appendChild(root)
  return { wrap, group }
}

function placeClone(clone, box, stageTop) {
  clone.style.setProperty("position", "absolute")
  clone.style.setProperty("left", `${box.left}px`)
  clone.style.setProperty("top", `${box.top - stageTop}px`)
  clone.style.setProperty("width", `${box.width}px`)
  clone.style.setProperty("margin", "0")
}

function buildNoTransitionCss(scopeId) {
  return `[${LIVE_ATTR}="${scopeId}"] .bn-block-outer,[${LIVE_ATTR}="${scopeId}"] .bn-block-content,`
    + `[${STAGE_ATTR}="${scopeId}"] .bn-block-outer,[${STAGE_ATTR}="${scopeId}"] .bn-block-content{transition:none!important}`
}

function buildHideCss(scopeId, ids) {
  const targets = ids
    .map(id => `[${LIVE_ATTR}="${scopeId}"] [data-node-type="blockOuter"][data-id="${escapeAttr(id)}"]`)
    .join(",")
  if (!targets) return ""
  // Hide via `opacity: 0` (keeping `visibility: visible` so focus and selection remain intact)
  // and keep the `<style>` inside the stage so removing the stage restores everything at once.
  return `${targets}{opacity:0!important}${buildNoTransitionCss(scopeId)}`
}

/**
 * Creates a lifecycle-scoped controller that commits sparse local-heading plans and runs
 * Siri Wave strictly over the visibly updated target blocks.
 */
export function createLocalHeadingTransitionController(options = {}) {
  const {
    hostEl = null,
    editorEl = null,
    collab,
    loadTransition,
    runTransition = runSiriWaveTransform,
    scheduler,
    reducedMotion,
    durationMs,
    theme,
    renderer,
    origin,
    onStart,
  } = options

  let active = null
  let generation = 0
  let destroyed = false
  let pendingLoadDoc = null
  let pendingLoadView = null
  let startCount = 0

  const finishActive = mode => {
    const run = active
    if (!run) return
    active = null
    if (mode === "cancel") run.cancel()
    else run.settle()
  }

  const settle = () => {
    generation += 1
    pendingLoadDoc = null
    pendingLoadView = null
    finishActive("settle")
  }

  const cancel = () => {
    generation += 1
    pendingLoadDoc = null
    pendingLoadView = null
    finishActive("cancel")
  }

  const notifyDocChange = tr => {
    if (tr && tr.docChanged === false) return
    if (active || pendingLoadDoc) settle()
  }

  const onNoteSwitch = () => {
    cancel()
  }

  const destroy = () => {
    if (destroyed) return
    destroyed = true
    cancel()
  }

  const mountAndRun = ({
    view,
    committedDoc,
    myGen,
    rawCaptured,
    resultBlockIds,
    plan,
    runner,
  }) => {
    if (destroyed || myGen !== generation || view.state.doc !== committedDoc) return false
    if (!hostEl || !editorEl || hostEl.isConnected === false || editorEl.isConnected === false) return false
    const doc = hostEl.ownerDocument
    if (!doc || typeof doc.createElement !== "function") return false

    const hostBox = hostEl.getBoundingClientRect?.()
    if (!hostBox) return false
    const formattedCaptured = captureVisibleBlocks(editorEl, resultBlockIds, hostBox)
    if (!formattedCaptured || !formattedCaptured.length) return false

    const scopeId = String(nextScopeId++)
    const pad = 8
    const tops = [...rawCaptured.map(b => b.box.top), ...formattedCaptured.map(b => b.box.top)]
    const bottoms = [...rawCaptured.map(b => b.box.top + b.box.height), ...formattedCaptured.map(b => b.box.top + b.box.height)]
    const top = Math.min(...tops) - pad
    const bottom = Math.max(...bottoms) + pad

    const stage = doc.createElement("div")
    stage.className = "one-lh-stage"
    stage.setAttribute(STAGE_ATTR, scopeId)
    stage.setAttribute("aria-hidden", "true")
    stage.setAttribute("inert", "")
    stage.inert = true
    stage.setAttribute(
      "style",
      `position:absolute;left:0;right:0;top:${top}px;height:${Math.max(1, bottom - top)}px;pointer-events:none;overflow:visible;z-index:3;`,
    )

    const rawLayer = makeLayerShell(doc, editorEl, "raw")
    for (const item of rawCaptured) {
      placeClone(item.clone, item.box, top)
      rawLayer.group.appendChild(item.clone)
    }

    const formattedLayer = makeLayerShell(doc, editorEl, "formatted")
    formattedCaptured.forEach((item, index) => {
      item.clone.setAttribute("data-voice-block-id", item.id)
      item.clone.setAttribute("data-voice-block-type", "heading")
      item.clone.setAttribute("data-level", "2")
      placeClone(item.clone, item.box, top)
      formattedLayer.group.appendChild(item.clone)
    })

    const hideStyle = doc.createElement("style")
    hideStyle.textContent = buildHideCss(scopeId, resultBlockIds)
    stage.append(hideStyle, rawLayer.wrap, formattedLayer.wrap)

    const liveRoot = editorEl.closest?.(".one-note-live") ?? editorEl
    const prevLiveAttr = liveRoot.getAttribute?.(LIVE_ATTR) ?? null
    const win = doc.defaultView
    const computedPos = win?.getComputedStyle?.(hostEl)?.getPropertyValue?.("position") ?? hostEl.style?.getPropertyValue?.("position") ?? ""
    const prevHostPos = hostEl.style?.getPropertyValue?.("position") ?? ""
    const prevHostHasStyle = hostEl.hasAttribute?.("style") ?? false
    const setHostPos = !computedPos || computedPos === "static"
    if (setHostPos) hostEl.style.setProperty("position", "relative")
    liveRoot.setAttribute?.(LIVE_ATTR, scopeId)
    hostEl.appendChild(stage)

    const listeners = []
    const listen = (target, type, fn, capture = false) => {
      if (!target || typeof target.addEventListener !== "function") return
      target.addEventListener(type, fn, capture)
      listeners.push(() => target.removeEventListener(type, fn, capture))
    }

    let tornDown = false
    const teardown = () => {
      if (tornDown) return
      tornDown = true
      for (const off of listeners.splice(0)) off()
      // Drop the opacity hide rule while `transition: none` is still active and flush style so
      // BlockNote's own opacity transition cannot fade the live block back in over 120 ms.
      if (stage.parentNode && liveRoot.getAttribute?.(LIVE_ATTR) === scopeId) {
        hideStyle.textContent = buildNoTransitionCss(scopeId)
        void liveRoot.offsetHeight
      }
      stage.remove?.()
      if (liveRoot.getAttribute?.(LIVE_ATTR) === scopeId) {
        if (prevLiveAttr === null) liveRoot.removeAttribute?.(LIVE_ATTR)
        else liveRoot.setAttribute?.(LIVE_ATTR, prevLiveAttr)
      }
      if (setHostPos) {
        if (prevHostPos) hostEl.style.setProperty("position", prevHostPos)
        else hostEl.style.removeProperty("position")
        if (!prevHostHasStyle && !hostEl.style.cssText) hostEl.removeAttribute?.("style")
      }
    }

    const formattedBlocks = plan.blocks.map(block => ({
      id: block.id,
      type: "heading",
      level: 2,
      text: block.segments.map(segment => segment.text).join(""),
    }))
    const rawTranscript = formattedBlocks.map(block => block.text).join("\n")

    let handle
    try {
      handle = runner({
        stageEl: stage,
        rawEl: rawLayer.wrap,
        formattedEl: formattedLayer.wrap,
        rawTranscript,
        formattedBlocks,
        scheduler,
        reducedMotion,
        durationMs,
        theme,
        renderer,
        origin,
        // Stage is inert, so editor pointer/key events settle via listeners below.
        settleOnPointerDown: false,
      })
    } catch {
      teardown()
      return false
    }

    if (handle?.renderer === "none") {
      teardown()
      return false
    }

    const runRecord = {
      handle,
      stage,
      cancel: () => {
        if (active === runRecord) active = null
        try { handle.cancel() } finally { teardown() }
      },
      settle: () => {
        if (active === runRecord) active = null
        try { handle.settle() } finally { teardown() }
      },
    }
    active = runRecord

    // Settle on direct editing/pointer/key/Escape/page-hidden.
    // Intentionally do NOT settle on blur and never move focus.
    listen(editorEl, "pointerdown", () => runRecord.settle(), true)
    listen(editorEl, "keydown", () => runRecord.settle(), true)
    listen(doc, "keydown", event => {
      if (event?.key === "Escape") runRecord.settle()
    }, true)
    listen(doc, "visibilitychange", () => {
      if (doc.visibilityState === "hidden") runRecord.settle()
    })

    Promise.resolve(handle?.finished).then(
      () => {
        if (active === runRecord) active = null
        teardown()
      },
      () => {
        if (active === runRecord) active = null
        teardown()
      },
    )

    startCount += 1
    try {
      onStart?.({ count: startCount, blockIds: [...resultBlockIds], renderer: handle?.renderer })
    } catch {
      runRecord.cancel()
      return false
    }
    if (destroyed || active !== runRecord) return false
    return true
  }

  /**
   * Commits `plan` (a sparse `localHeadingPlan` or approved subset) against `snapshot` and
   * plays Siri Wave once over the changed blocks if and only if the commit changed the document.
   */
  const commit = ({ view, snapshot = view?.state?.doc, plan, editable = true }) => {
    if (destroyed || !view || !editable || view.editable === false || view.composing) {
      return { applied: false, animated: false, startCount }
    }
    const blockIds = plan?.blocks?.map(block => block.id).filter(Boolean) ?? []
    if (!blockIds.length) {
      return { applied: false, animated: false, startCount }
    }

    const scoped = createScopedNoteFormatTransaction(view.state, snapshot, blockIds, plan)
    if (!scoped) {
      return { applied: false, animated: false, startCount }
    }

    // Settle any previous run before reading raw block geometry so clones are clean and visible.
    settle()
    const myGen = ++generation

    const hostBox = hostEl?.isConnected !== false ? hostEl?.getBoundingClientRect?.() : null
    const rawCaptured = hostEl && editorEl && hostBox && editorEl.isConnected !== false
      ? captureVisibleBlocks(editorEl, scoped.sourceBlockIds, hostBox)
      : null

    const docBefore = view.state.doc
    const dispatchResult = dispatchWithCollabIsolation(view, scoped.transaction, collab)
    if (!dispatchResult.applied || view.state.doc.eq(docBefore)) {
      return { applied: false, animated: false, startCount }
    }

    const committedDoc = view.state.doc
    if (!rawCaptured || !rawCaptured.length) {
      return { applied: true, animated: false, result: scoped, startCount }
    }

    if (typeof loadTransition === "function") {
      pendingLoadDoc = committedDoc
      pendingLoadView = view
      const ready = Promise.resolve()
        .then(() => loadTransition())
        .then(loaded => {
          if (pendingLoadDoc === committedDoc && pendingLoadView === view) {
            pendingLoadDoc = null
            pendingLoadView = null
          }
          const runner = typeof loaded === "function" ? loaded : loaded?.runSiriWaveTransform
          if (typeof runner !== "function") return false
          return mountAndRun({
            view,
            committedDoc,
            myGen,
            rawCaptured,
            resultBlockIds: scoped.resultBlockIds,
            plan,
            runner,
          })
        })
        .catch(() => {
          if (pendingLoadDoc === committedDoc && pendingLoadView === view) {
            pendingLoadDoc = null
            pendingLoadView = null
          }
          return false
        })
      return { applied: true, animated: false, pending: ready, result: scoped, startCount }
    }

    const animated = mountAndRun({
      view,
      committedDoc,
      myGen,
      rawCaptured,
      resultBlockIds: scoped.resultBlockIds,
      plan,
      runner: runTransition,
    })
    return { applied: true, animated, result: scoped, startCount }
  }

  return {
    commit,
    settle,
    cancel,
    notifyDocChange,
    onNoteSwitch,
    destroy,
    get isActive() { return active !== null },
    get startCount() { return startCount },
    get activeRenderer() { return active?.handle?.renderer },
    get finished() { return active ? Promise.resolve(active.handle.finished) : Promise.resolve("none") },
  }
}
