#!/usr/bin/env node
/**
 * 10,000-block long-document benchmark for Open Note Editor.
 *
 * Constructs a synthetic 10,000-block BlockNote/ProseMirror document mixing
 * large tables (100), long code blocks (500), voice blocks (1,000),
 * comment quotes with nested replies (500), and dense prose paragraphs (7,900).
 *
 * Usage:
 *   node scripts/bench-long-doc.mjs           # Node hotspot suite
 *   node scripts/bench-long-doc.mjs --chrome  # Node + real headless Chrome INP benchmark
 */
import http from "node:http"
import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { performance } from "node:perf_hooks"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { BlockNoteEditor } from "@blocknote/core"
import { history } from "@tiptap/pm/history"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import {
  detectFormatOpportunities,
  formatOpportunityExcerpt,
  updateFormatOpportunities,
} from "../dist/format-detector.js"
import { createFastJustifyPlugin } from "../dist/fast-justify.js"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const RUN_CHROME = process.argv.includes("--chrome")
const CHROME_BIN = process.env.CHROME_BIN || "/usr/bin/google-chrome"

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const n = sorted.length
  const pct = p => {
    if (!n) return 0
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))
    return Number(sorted[idx].toFixed(3))
  }
  const mean = n ? Number((sorted.reduce((a, b) => a + b, 0) / n).toFixed(3)) : 0
  const out = { n, min: pct(0), p50: pct(50), max: pct(100), mean }
  if (n >= 20) out.p95 = pct(95)
  if (n >= 100) out.p99 = pct(99)
  return out
}

function buildSynthetic10kDoc(schema) {
  const longProseEN =
    "Typography quietly determines whether a long note feels effortless or exhausting to read across ten thousand blocks. Global dynamic programming line breaking balances inter-word elasticity with micro-tracking so neighboring lines share consistent editorial rhythm without ragged rivers."
  const longProseZH =
    "今天我们重点讨论一下开放笔记编辑器的排版引擎设计与实现方案，核心目标是在不破坏实时编辑体验、光标定位、输入法组合状态与撤销历史的前提下，让长段落拥有出版物级别的行间均衡节奏与标点悬挂美感。"
  const ordinalProse =
    "Rollout plan: Step 1 validate the schema invariants across all block types. Step 2 verify undo boundaries preserve peer edits. Step 3 measure input to paint latency."
  const codeSample = Array.from(
    { length: 18 },
    (_, i) => `export function step_${i}(input: number): number { return input * ${i + 1} + ${i}; }`,
  ).join("\n")

  const mkContainer = (id, body, nested) =>
    schema.nodes.blockContainer.create({ id }, nested ? [body, schema.nodes.blockGroup.create(null, nested)] : [body])

  const mkTable = id => {
    const rows = []
    for (let r = 0; r < 6; r++) {
      const cells = []
      for (let c = 0; c < 5; c++) {
        const cellType = r === 0 && schema.nodes.tableHeader ? schema.nodes.tableHeader : schema.nodes.tableCell
        const para = schema.nodes.tableParagraph
          ? schema.nodes.tableParagraph.create(null, schema.text(`R${r}C${c} val`))
          : schema.nodes.paragraph.create(null, schema.text(`R${r}C${c} val`))
        cells.push(cellType.create(null, para))
      }
      rows.push(schema.nodes.tableRow.create(null, cells))
    }
    return mkContainer(id, schema.nodes.table.create(null, rows))
  }

  const topBlocks = []
  let tables = 0, codeBlocks = 0, voiceBlocks = 0, commentQuotes = 0, paragraphs = 0
  for (let i = 0; i < 10_000; i++) {
    const id = `blk-${i}`
    if (i % 100 === 0) {
      topBlocks.push(mkTable(id))
      tables++
    } else if (i % 20 === 1) {
      topBlocks.push(mkContainer(id, schema.nodes.codeBlock.create({ language: "typescript" }, schema.text(codeSample))))
      codeBlocks++
    } else if (i % 10 === 2) {
      const kind = i % 30 === 2 ? "heading" : i % 30 === 12 ? "checkListItem" : "numberedListItem"
      const attrs = kind === "heading" ? { level: 2, isToggleable: false } : kind === "checkListItem" ? { checked: i % 2 === 0 } : null
      topBlocks.push(
        mkContainer(id, schema.nodes[kind].create(attrs, schema.text(`[Voice ${i}] Confirmed transcript block with bilingual EN/中文 terms.`))),
      )
      voiceBlocks++
    } else if (i % 20 === 3) {
      const reply = mkContainer(`${id}-reply`, schema.nodes.paragraph.create(null, schema.text(`Reply to comment ${i}: verified with peer.`)))
      topBlocks.push(
        mkContainer(id, schema.nodes.quote.create(null, schema.text(`[Comment ${i}] Review note on section ${Math.floor(i / 100)}.`)), [reply]),
      )
      commentQuotes++
    } else {
      const text = i % 15 === 0 ? ordinalProse : i % 3 === 0 ? longProseZH : longProseEN
      topBlocks.push(mkContainer(id, schema.nodes.paragraph.create(null, schema.text(`${text} (#${i})`))))
      paragraphs++
    }
  }

  return {
    doc: schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, topBlocks)),
    counts: { total: 10_000, tables, codeBlocks, voiceBlocks, commentQuotes, paragraphs },
    mkContainer,
  }
}

async function runNodeBenchmark() {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const { doc, counts, mkContainer } = buildSynthetic10kDoc(schema)

  // Hotspot 1 (AFTER): O(K) hinted replayability check (mirrors src/note-editor.tsx)
  const snapshot = {
    formattedBlocks: [
      { id: "blk-4", type: "paragraph" },
      { id: "blk-5004", type: "paragraph" },
      { id: "blk-9994", type: "paragraph" },
    ],
    hints: new Map([["blk-4", 4], ["blk-5004", 5004], ["blk-9994", 9994]]),
    cache: new WeakMap(),
  }
  function checkReplayableHinted(snap, d) {
    const hit = snap.cache.get(d)
    if (hit !== undefined) return hit
    const group = d.firstChild
    for (const expected of snap.formattedBlocks) {
      const idx = snap.hints.get(expected.id)
      const child = idx !== undefined && idx < group.childCount ? group.child(idx) : null
      if (!child || child.attrs.id !== expected.id || child.firstChild?.type.name !== expected.type || child.firstChild.content.size === 0) {
        snap.cache.set(d, false)
        return false
      }
    }
    snap.cache.set(d, true)
    return true
  }

  // Initial full detectFormatOpportunities to warm WeakMap + baseline list
  const tFullDetect0 = performance.now()
  let opps = detectFormatOpportunities(doc)
  const initialDetectMs = Number((performance.now() - tFullDetect0).toFixed(3))

  // Measure Node hotspots across 5 warmup + 100 measured edits (inline + structural)
  let state = EditorState.create({ schema, doc, plugins: [history()] })
  let editPos = -1
  state.doc.descendants((node, pos) => {
    if (editPos < 0 && node.type.name === "blockContainer" && node.attrs.id === "blk-5004") {
      editPos = pos + 2 + 10
      return false
    }
  })
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, editPos)))

  const replaySamples = []
  const incDetectInlineSamples = []
  const incDetectSplitSamples = []
  const lazyExcerptSamples = []
  const warmFullDetectSamples = []

  for (let i = 0; i < 110; i++) {
    const prevDoc = state.doc
    const tr = state.tr.insertText("a", state.selection.from)
    state = state.apply(tr)

    let t0 = performance.now()
    checkReplayableHinted(snapshot, state.doc)
    const dtReplay = performance.now() - t0

    t0 = performance.now()
    opps = updateFormatOpportunities(prevDoc, opps, tr)
    const dtInc = performance.now() - t0

    t0 = performance.now()
    formatOpportunityExcerpt(state.doc, "blk-15", state.selection.from)
    const dtEx = performance.now() - t0

    if (i >= 10) {
      replaySamples.push(dtReplay)
      incDetectInlineSamples.push(dtInc)
      lazyExcerptSamples.push(dtEx)
    }
  }

  // Warm WeakMap full detectFormatOpportunities (N=25)
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now()
    detectFormatOpportunities(state.doc)
    const dt = performance.now() - t0
    if (i >= 5) warmFullDetectSamples.push(dt)
  }

  // Incremental detect on Enter/split (5 warmup + 30 measured)
  for (let i = 0; i < 35; i++) {
    let splitAfterPos = -1
    state.doc.firstChild.forEach((child, offset) => {
      if (splitAfterPos < 0 && child.attrs.id === "blk-5004") splitAfterPos = 1 + offset + child.nodeSize
    })
    const prevDoc = state.doc
    const tr = state.tr.insert(
      splitAfterPos,
      mkContainer(`split-fd-${i}`, schema.nodes.paragraph.create(null, schema.text("Step 1 check alpha. Step 2 check beta."))),
    )
    state = state.apply(tr)
    const t0 = performance.now()
    opps = updateFormatOpportunities(prevDoc, opps, tr)
    const dt = performance.now() - t0
    if (i >= 5) incDetectSplitSamples.push(dt)
  }

  // Hotspot 3 (AFTER): createFastJustifyPlugin with incremental dirty-range + large-doc windowing
  let domReads = 0
  const fakeWin = {
    innerHeight: 900,
    getComputedStyle: () => {
      domReads++
      return {
        fontFamily: "Georgia",
        fontSize: "16px",
        fontWeight: "400",
        fontStyle: "normal",
        paddingLeft: "0px",
        paddingRight: "0px",
        borderLeftWidth: "0px",
        borderRightWidth: "0px",
      }
    },
    addEventListener() {},
    removeEventListener() {},
  }
  const fakeDom = {
    nodeType: 1,
    isConnected: true,
    clientWidth: 640,
    ownerDocument: { defaultView: fakeWin },
    getBoundingClientRect: () => { domReads++; return { width: 640, height: 900, top: 0, left: 0, right: 640, bottom: 900 } },
  }
  const fjPlugin = createFastJustifyPlugin({ initialMode: "fast-justify", activeDebounceMs: 300 })
  let pmState = EditorState.create({ schema, doc, plugins: [history(), fjPlugin] })
  let targetPos = -1
  pmState.doc.descendants((node, pos) => {
    if (targetPos < 0 && node.type.name === "blockContainer" && node.attrs.id === "blk-5004") {
      targetPos = pos + 2 + 10
      return false
    }
  })
  pmState = pmState.apply(pmState.tr.setSelection(TextSelection.create(pmState.doc, targetPos)))
  let pluginView = null
  const fakeView = {
    get state() { return pmState },
    dom: fakeDom,
    composing: false,
    nodeDOM: () => fakeDom,
    dispatch(tr) {
      const prev = pmState
      pmState = pmState.apply(tr)
      pluginView?.update(fakeView, prev)
    },
  }
  const tInit0 = performance.now()
  pluginView = fjPlugin.spec.view(fakeView)
  const fastJustifyInitialMs = Number((performance.now() - tInit0).toFixed(3))
  const fastJustifyInitialDomReads = domReads

  const inlineKeystrokeMs = []
  for (let i = 0; i < 110; i++) {
    const pos = fakeView.state.selection.from
    const t0 = performance.now()
    fakeView.dispatch(fakeView.state.tr.insertText("a", pos))
    const dt = performance.now() - t0
    if (i >= 10) inlineKeystrokeMs.push(dt)
  }

  const splitEnterMs = []
  const splitDomReads = []
  for (let i = 0; i < 35; i++) {
    domReads = 0
    let splitAfterPos = -1
    fakeView.state.doc.firstChild.forEach((child, offset) => {
      if (splitAfterPos < 0 && child.attrs.id === "blk-5004") splitAfterPos = 1 + offset + child.nodeSize
    })
    const newBlock = mkContainer(`split-fj-${i}`, schema.nodes.paragraph.create(null, schema.text("Split paragraph after Enter keystroke in 10k document.")))
    const t0 = performance.now()
    fakeView.dispatch(fakeView.state.tr.insert(splitAfterPos, newBlock))
    const dt = performance.now() - t0
    if (i >= 5) {
      splitEnterMs.push(dt)
      splitDomReads.push(domReads)
    }
  }
  pluginView.destroy()

  return {
    blocks: counts,
    opportunityCount: opps.length,
    hotspotsNodeMs: {
      isSnapshotReplayableHinted: summarize(replaySamples),
      detectFormatOpportunitiesColdMs: initialDetectMs,
      detectFormatOpportunitiesWarmCache: summarize(warmFullDetectSamples),
      updateFormatOpportunitiesInline: summarize(incDetectInlineSamples),
      updateFormatOpportunitiesEnterSplit: summarize(incDetectSplitSamples),
      formatOpportunityExcerptLazy: summarize(lazyExcerptSamples),
      fastJustifyInitialMs,
      fastJustifyInitialDomReads,
      fastJustifyInlineKeystroke: summarize(inlineKeystrokeMs),
      fastJustifyEnterSplit: summarize(splitEnterMs),
      fastJustifyEnterSplitDomReadsAvg: Number((splitDomReads.reduce((a, b) => a + b, 0) / splitDomReads.length).toFixed(1)),
    },
  }
}

async function runChromeBenchmark() {
  if (!existsSync(CHROME_BIN)) {
    throw new Error(`Chrome binary not found at ${CHROME_BIN}`)
  }
  const harnessSrc = `
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { EditorView } from "@tiptap/pm/view"
import { history } from "@tiptap/pm/history"
import { BlockNoteEditor, createExtension } from "@blocknote/core"
import { getNoteBlockSchema } from "${ROOT}/dist/block-actions.js"
import { detectFormatOpportunities, updateFormatOpportunities, formatOpportunityExcerpt, hasStructuralBlockChange } from "${ROOT}/dist/format-detector.js"
import { createFastJustifyPlugin } from "${ROOT}/dist/fast-justify.js"

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const n = sorted.length
  const pct = p => {
    if (!n) return 0
    const idx = Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))
    return Number(sorted[idx].toFixed(3))
  }
  const out = { n, min: pct(0), p50: pct(50), max: pct(100), mean: Number((sorted.reduce((a, b) => a + b, 0) / n).toFixed(3)) }
  if (n >= 20) out.p95 = pct(95)
  if (n >= 100) out.p99 = pct(99)
  return out
}

function nextFrameCommit() {
  return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
}

function nextPaintDoubleRaf() {
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

function buildMixed10kDoc(schema) {
  const longProseEN = "Typography quietly determines whether a long note feels effortless or exhausting to read across ten thousand blocks. Global dynamic programming line breaking balances inter-word elasticity with micro-tracking so neighboring lines share consistent editorial rhythm."
  const longProseZH = "今天我们重点讨论一下开放笔记编辑器的排版引擎设计与实现方案，核心目标是在不破坏实时编辑体验、光标定位、输入法组合状态与撤销历史的前提下，让长段落拥有出版物级别的行间均衡节奏。"
  const ordinalProse = "Rollout plan: Step 1 validate schema invariants. Step 2 verify undo boundaries preserve peer edits. Step 3 measure input to paint latency."
  const codeSample = Array.from({ length: 16 }, (_, i) => "export const line_" + i + " = " + i + ";").join("\\n")

  const mkContainer = (id, body, nested) =>
    schema.nodes.blockContainer.create({ id }, nested ? [body, schema.nodes.blockGroup.create(null, nested)] : [body])
  const mkTable = id => {
    const rows = []
    for (let r = 0; r < 6; r++) {
      const cells = []
      for (let c = 0; c < 5; c++) {
        const cellType = r === 0 && schema.nodes.tableHeader ? schema.nodes.tableHeader : schema.nodes.tableCell
        const para = schema.nodes.tableParagraph
          ? schema.nodes.tableParagraph.create(null, schema.text("R" + r + "C" + c))
          : schema.nodes.paragraph.create(null, schema.text("R" + r + "C" + c))
        cells.push(cellType.create(null, para))
      }
      rows.push(schema.nodes.tableRow.create(null, cells))
    }
    return mkContainer(id, schema.nodes.table.create(null, rows))
  }

  const topBlocks = []
  for (let i = 0; i < 10_000; i++) {
    const id = "blk-" + i
    if (i % 100 === 0) topBlocks.push(mkTable(id))
    else if (i % 20 === 1) topBlocks.push(mkContainer(id, schema.nodes.codeBlock.create({ language: "typescript" }, schema.text(codeSample))))
    else if (i % 10 === 2) {
      const kind = i % 30 === 2 ? "heading" : i % 30 === 12 ? "checkListItem" : "numberedListItem"
      const attrs = kind === "heading" ? { level: 2, isToggleable: false } : kind === "checkListItem" ? { checked: i % 2 === 0 } : null
      topBlocks.push(mkContainer(id, schema.nodes[kind].create(attrs, schema.text("[Voice " + i + "] Confirmed transcript block."))))
    } else if (i % 20 === 3) {
      const reply = mkContainer(id + "-r", schema.nodes.paragraph.create(null, schema.text("Reply " + i)))
      topBlocks.push(mkContainer(id, schema.nodes.quote.create(null, schema.text("[Comment " + i + "] Peer review note.")), [reply]))
    } else {
      const text = i % 15 === 0 ? ordinalProse : i % 3 === 0 ? longProseZH : longProseEN
      topBlocks.push(mkContainer(id, schema.nodes.paragraph.create(null, schema.text(text + " (#" + i + ")"))))
    }
  }
  return { doc: schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, topBlocks)), mkContainer }
}

// 1. Programmatic ProseMirror dispatch proxy (insertText / tr.insert prebuilt block -> next frame commit)
window.__runDispatchProxy = async () => {
  const root = document.getElementById("root")
  root.innerHTML = ""
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const { doc, mkContainer } = buildMixed10kDoc(schema)

  const tMount0 = performance.now()
  const fjPlugin = createFastJustifyPlugin({ initialMode: "fast-justify", activeDebounceMs: 300 })
  const state = EditorState.create({ schema, doc, plugins: [history(), fjPlugin] })

  const snapHints = new Map([["blk-4", 4], ["blk-5004", 5004]])
  const snapCache = new WeakMap()
  function checkReplay(d) {
    const hit = snapCache.get(d)
    if (hit !== undefined) return hit
    const group = d.firstChild
    for (const [id, idx] of snapHints) {
      const c = idx < group.childCount ? group.child(idx) : null
      if (!c || c.attrs.id !== id || c.firstChild?.type.name !== "paragraph") { snapCache.set(d, false); return false }
    }
    snapCache.set(d, true)
    return true
  }

  let opps = detectFormatOpportunities(doc)
  let detectedDoc = doc

  const view = new EditorView(root, {
    state,
    dispatchTransaction(tr) {
      const next = this.state.apply(tr)
      this.updateState(next)
      if (tr.docChanged) {
        checkReplay(next.doc)
        if (detectedDoc === tr.before) {
          opps = updateFormatOpportunities(detectedDoc, opps, tr)
          detectedDoc = next.doc
        } else {
          opps = detectFormatOpportunities(next.doc)
          detectedDoc = next.doc
        }
        formatOpportunityExcerpt(next.doc, "blk-15", next.selection.from)
      }
    },
  })
  await nextPaintDoubleRaf()
  const mountMs = Number((performance.now() - tMount0).toFixed(2))

  let pPos = -1
  view.state.doc.descendants((node, pos) => {
    if (pPos < 0 && node.type.name === "blockContainer" && node.attrs.id === "blk-4") {
      pPos = pos + 2 + 10
      return false
    }
  })
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pPos)))
  await nextPaintDoubleRaf()

  const typingDispatchProxy = []
  const typingDoubleRaf = []
  for (let i = 0; i < 110; i++) {
    const pos = view.state.selection.from
    const t0 = performance.now()
    view.dispatch(view.state.tr.insertText("x", pos))
    await nextFrameCommit()
    const dtFrame = performance.now() - t0
    await new Promise(r => requestAnimationFrame(r))
    const dtDouble = performance.now() - t0
    if (i >= 10) {
      typingDispatchProxy.push(dtFrame)
      typingDoubleRaf.push(dtDouble)
    }
  }

  const insertBlockDispatchProxy = []
  const insertBlockDoubleRaf = []
  for (let i = 0; i < 30; i++) {
    let splitAfterPos = -1
    view.state.doc.firstChild.forEach((child, offset) => {
      if (splitAfterPos < 0 && child.attrs.id === "blk-4") splitAfterPos = 1 + offset + child.nodeSize
    })
    const newBlock = mkContainer("enter-" + i, schema.nodes.paragraph.create(null, schema.text("New paragraph created by programmatic tr.insert in 10k block note.")))
    const t0 = performance.now()
    view.dispatch(view.state.tr.insert(splitAfterPos, newBlock))
    await nextFrameCommit()
    const dtFrame = performance.now() - t0
    await new Promise(r => requestAnimationFrame(r))
    const dtDouble = performance.now() - t0
    if (i >= 5) {
      insertBlockDispatchProxy.push(dtFrame)
      insertBlockDoubleRaf.push(dtDouble)
    }
  }

  view.destroy()
  root.innerHTML = ""
  return {
    kind: "programmatic-prosemirror-dispatch-proxy",
    mountMs,
    insertTextDispatchToNextPaintMs: summarize(typingDispatchProxy),
    insertTextDoubleRafMs: summarize(typingDoubleRaf),
    insertBlockDispatchToNextPaintMs: summarize(insertBlockDispatchProxy),
    insertBlockDoubleRafMs: summarize(insertBlockDoubleRaf),
  }
}

// 2. Real mounted BlockNoteEditor + real CDP Input.dispatchKeyEvent + browser PerformanceEventTiming (INP)
window.__eventTimings = []
if (typeof PerformanceObserver === "function") {
  const po = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (entry.name === "keydown" || entry.name === "keypress" || entry.name === "input") {
        window.__eventTimings.push({
          name: entry.name,
          interactionId: entry.interactionId ?? 0,
          duration: entry.duration,
        })
      }
    }
  })
  po.observe({ type: "event", buffered: true, durationThreshold: 0 })
}

window.__setupRealBlockNote = async () => {
  const root = document.getElementById("root")
  root.innerHTML = ""
  const fastJustifyExt = createExtension({
    key: "one-fast-justify",
    prosemirrorPlugins: [createFastJustifyPlugin({ initialMode: "fast-justify", activeDebounceMs: 300, options: { hangPunctuation: 0 } })],
  })
  const editor = BlockNoteEditor.create({
    schema: getNoteBlockSchema(),
    extensions: [fastJustifyExt],
  })
  const { doc } = buildMixed10kDoc(editor.pmSchema)

  const tMount0 = performance.now()
  editor.mount(root)
  const view = editor.prosemirrorView
  view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content))

  let opps = detectFormatOpportunities(view.state.doc)
  let detectedDoc = view.state.doc
  const snapHints = new Map([["blk-4", 4], ["blk-5004", 5004]])
  const snapCache = new WeakMap()
  function checkReplay(d) {
    const hit = snapCache.get(d)
    if (hit !== undefined) return hit
    const group = d.firstChild
    for (const [id, idx] of snapHints) {
      const c = idx < group.childCount ? group.child(idx) : null
      if (!c || c.attrs.id !== id || c.firstChild?.type.name !== "paragraph") { snapCache.set(d, false); return false }
    }
    snapCache.set(d, true)
    return true
  }

  editor._tiptapEditor.on("transaction", ({ transaction }) => {
    if (!transaction.docChanged) return
    checkReplay(transaction.doc)
    const immediate = hasStructuralBlockChange(transaction) || Boolean(transaction.getMeta("history$"))
    if (immediate) {
      if (detectedDoc === transaction.before) {
        opps = updateFormatOpportunities(detectedDoc, opps, transaction)
        detectedDoc = transaction.doc
      } else {
        opps = detectFormatOpportunities(transaction.doc)
        detectedDoc = transaction.doc
      }
    }
  })

  await nextPaintDoubleRaf()
  const mountMs = Number((performance.now() - tMount0).toFixed(2))
  window.__realEditor = editor
  window.__realView = view

  window.__focusBlock = (blockId, offset = 20) => {
    let pos = -1
    view.state.doc.firstChild.forEach((child, off) => {
      if (pos < 0 && child.attrs.id === blockId) {
        const body = child.firstChild
        const maxOff = body ? Math.max(0, body.content.size - 1) : 0
        pos = 1 + off + 2 + Math.min(offset, maxOff)
      }
    })
    view.focus()
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
    return pos
  }
  window.__armNextKey = () => {
    window.__keyPromise = new Promise(resolve => {
      view.dom.addEventListener("keydown", ev => {
        const start = ev.timeStamp
        requestAnimationFrame(() => {
          setTimeout(() => {
            resolve({
              key: ev.key,
              keydownToNextPaintMs: performance.now() - start,
              blockCount: view.state.doc.firstChild.childCount,
            })
          }, 0)
        })
      }, { once: true, capture: true })
    })
  }
  window.__awaitKey = () => window.__keyPromise
  window.__takeTimings = () => {
    const out = window.__eventTimings.slice()
    window.__eventTimings.length = 0
    return out
  }
  window.__realBlockCount = () => view.state.doc.firstChild.childCount
  window.__realUnmount = () => { editor.unmount?.(); root.innerHTML = "" }

  window.__focusBlock("blk-4", 20)
  await nextPaintDoubleRaf()
  return { mountMs, blockCount: view.state.doc.firstChild.childCount, largeDocAttr: view.dom.getAttribute("data-one-large-doc") }
}
`

  const bundle = await build({
    stdin: { contents: harnessSrc, resolveDir: ROOT, loader: "js" },
    bundle: true,
    format: "esm",
    write: false,
    platform: "browser",
    target: "es2022",
    define: { "process.env.NODE_ENV": '"production"' },
  })
  const jsCode = bundle.outputFiles[0].text
  const shippedCss = readFileSync(resolve(ROOT, "src/fast-justify.css"), "utf8")
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font:16px/1.5 Georgia,serif;}#root{width:680px;margin:0 auto;}\n${shippedCss}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`

  const server = http.createServer((req, res) => {
    if (req.url === "/app.js") {
      res.writeHead(200, { "content-type": "application/javascript" })
      res.end(jsCode)
      return
    }
    res.writeHead(200, { "content-type": "text/html" })
    res.end(html)
  })
  await new Promise(r => server.listen(0, "127.0.0.1", r))
  const port = server.address().port

  const chrome = spawn(CHROME_BIN, [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--remote-debugging-port=0",
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] })

  const wsUrl = await new Promise((resolveUrl, reject) => {
    let stderr = ""
    const timer = setTimeout(() => reject(new Error("Chrome startup timeout: " + stderr)), 15000)
    chrome.stderr.on("data", chunk => {
      stderr += chunk.toString()
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (m) { clearTimeout(timer); resolveUrl(m[1]) }
    })
    chrome.on("exit", code => { clearTimeout(timer); reject(new Error("Chrome exited " + code + ": " + stderr)) })
  })

  try {
    const pages = await (await fetch(wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json()
    const targetWs = pages.find(p => p.type === "page")?.webSocketDebuggerUrl
    if (!targetWs) throw new Error("No page target")
    const ws = new WebSocket(targetWs)
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let nextId = 1
    const pending = new Map()
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data)
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) rej(new Error(msg.error.message))
        else res(msg.result)
      }
    }
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = nextId++
      pending.set(id, { res, rej })
      ws.send(JSON.stringify({ id, method, params }))
    })
    const evalVal = async expression => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error("Browser exception: " + JSON.stringify(r.exceptionDetails))
      return r.result.value
    }

    await send("Page.enable")
    await send("Runtime.enable")
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/` })
    for (let i = 0; i < 60; i++) {
      if (await evalVal("typeof window.__runDispatchProxy === 'function'")) break
      await new Promise(r => setTimeout(r, 100))
    }

    const programmaticDispatchProxy = await evalVal("window.__runDispatchProxy()")

    // Real mounted BlockNoteEditor + real CDP Input.dispatchKeyEvent + browser PerformanceEventTiming (INP)
    const realSetup = await evalVal("window.__setupRealBlockNote()")
    await evalVal("window.__takeTimings()")

    const realTypingPaint = []
    const realTypingEventTiming = []
    for (let i = 0; i < 110; i++) {
      await evalVal("window.__armNextKey()")
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", text: "a", unmodifiedText: "a", windowsVirtualKeyCode: 65 })
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65 })
      const res = await evalVal("window.__awaitKey()")
      await evalVal("new Promise(r => requestAnimationFrame(r))")
      const timings = await evalVal("window.__takeTimings()")
      const kd = timings.filter(t => t.name === "keydown")
      if (i >= 10) {
        realTypingPaint.push(res.keydownToNextPaintMs)
        if (kd.length) realTypingEventTiming.push(Math.max(...kd.map(x => x.duration)))
      }
    }

    const blocksBeforeEnter = await evalVal("window.__realBlockCount()")
    const realEnterPaint = []
    const realEnterEventTiming = []
    for (let i = 0; i < 30; i++) {
      await evalVal("window.__focusBlock('blk-4', 20)")
      await evalVal("new Promise(r => requestAnimationFrame(r))")
      await evalVal("window.__takeTimings()")
      await evalVal("window.__armNextKey()")
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", unmodifiedText: "\r", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
      const res = await evalVal("window.__awaitKey()")
      await evalVal("new Promise(r => requestAnimationFrame(r))")
      const timings = await evalVal("window.__takeTimings()")
      const kd = timings.filter(t => t.name === "keydown")
      if (i >= 5) {
        realEnterPaint.push(res.keydownToNextPaintMs)
        if (kd.length) realEnterEventTiming.push(Math.max(...kd.map(x => x.duration)))
      }
    }
    const blocksAfterEnter = await evalVal("window.__realBlockCount()")
    await evalVal("window.__realUnmount()")

    ws.close()
    return {
      programmaticDispatchProxy,
      realBlockNoteCdp: {
        kind: "mounted-blocknote-real-cdp-keyboard-and-event-timing-inp",
        mountMs: realSetup.mountMs,
        largeDocAttr: realSetup.largeDocAttr,
        blocksBeforeEnter,
        blocksAfterEnter,
        realSplitsCreated: blocksAfterEnter - blocksBeforeEnter,
        typingKeydownToNextPaintMs: summarize(realTypingPaint),
        typingEventTimingInpMs: summarize(realTypingEventTiming),
        enterSplitKeydownToNextPaintMs: summarize(realEnterPaint),
        enterSplitEventTimingInpMs: summarize(realEnterEventTiming),
      },
    }
  } finally {
    chrome.kill("SIGKILL")
    server.close()
  }
}

const node = await runNodeBenchmark()
const chrome = RUN_CHROME ? await runChromeBenchmark() : null
console.log(JSON.stringify({ phase: "AFTER_OPTIMIZED", node, ...(chrome ? { chrome } : {}) }, null, 2))
