import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { Schema } from "@tiptap/pm/model"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { history, undo } from "@tiptap/pm/history"

import { readFile } from "node:fs/promises"
import { noteSelectionFormatSources } from "../dist/auto-format.js"
import {
  columnLetters,
  dispatchEditableTransaction,
  executeTableMenuAction,
  getNoteBlockSchema,
  getTableMenuContext,
  resolveTableTargetContext,
} from "../dist/block-actions.js"
import { executeTurnIntoBlocks } from "../dist/turn-into.js"
import { createLocalVoiceProvider } from "../dist/local-voice-provider.js"
import { browserDictation } from "../dist/browser-speech.js"
import { createNoteKeyboardExtension, hasBlockingOverlayOpen } from "../dist/keyboard.js"
import { moveSwatchFocus } from "../dist/color-menu.js"
import { getEditorSurfaceStore, hasEditorOverlayOpen } from "../dist/editor-surface-state.js"
import { floatingTransition, getAiCommandState, MOTION } from "../dist/editor-ui.js"
import { clampMenuViewportPosition } from "../dist/floating-position.js"
import { createFirstLineMiddleware } from "../dist/first-line.js"
import { detectExecutableSelectionFormat } from "../dist/format-detector.js"
import { validateLinkUrl } from "../dist/link-toolbar.js"
import { createSelectionNoteFormatTransaction, createVoiceInsertAtAnchorTransaction } from "../dist/transactions.js"
import { formatVoiceTranscriptHeuristic } from "../dist/voice-format.js"

const partialSchema = new Schema({
  nodes: {
    doc: { content: "blockGroup" },
    blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
    paragraph: {
      group: "body",
      content: "inline*",
      attrs: {
        level: { default: 2 },
        textAlignment: { default: "left" },
        textColor: { default: "default" },
        backgroundColor: { default: "default" },
        isToggleable: { default: false },
      },
    },
    heading: {
      group: "body",
      content: "inline*",
      attrs: {
        level: { default: 2 },
        textAlignment: { default: "left" },
        textColor: { default: "default" },
        backgroundColor: { default: "default" },
        isToggleable: { default: false },
      },
    },
    text: { group: "inline" },
    mentionAtom: { inline: true, group: "inline", atom: true },
    hardBreak: { inline: true, group: "inline" },
  },
  marks: {
    bold: {},
  },
})

async function renderVoiceHook(initialProps) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.window ??= globalThis
  globalThis.HTMLIFrameElement ??= class {}
  const { createElement, act } = await import("react")
  const { createRoot } = await import("react-dom/client")
  const { useVoiceNote } = await import("../dist/use-voice-note.js")
  const container = {
    nodeType: 1,
    nodeName: "DIV",
    tagName: "DIV",
    addEventListener() {},
    removeEventListener() {},
    ownerDocument: { nodeType: 9, addEventListener() {}, removeEventListener() {} },
  }
  let controller
  function Probe(props) {
    controller = useVoiceNote(props)
    return null
  }
  const root = createRoot(container)
  await act(async () => root.render(createElement(Probe, initialProps)))
  return {
    get current() { return controller },
    run: async (callback) => { let value; await act(async () => { value = await callback(controller) }); return value },
    wait: (ms) => act(() => new Promise(resolve => setTimeout(resolve, ms))),
    rerender: (props) => act(async () => root.render(createElement(Probe, props))),
    unmount: () => act(async () => root.unmount()),
  }
}

function fakeVoiceProvider(options = {}) {
  const sessions = []
  let formatReject
  return {
    sessions,
    resolveFormat: () => formatReject?.(),
    provider: {
      id: "fake",
      label: "Fake",
      startCapture: (callbacks) => {
        const session = { callbacks, stopped: 0, aborted: 0 }
        sessions.push(session)
        return { stop: () => { session.stopped++ }, abort: () => { session.aborted++ } }
      },
      formatTranscript: options.slowFormat
        ? (_req, signal) => new Promise((_resolve, reject) => {
            formatReject = reject
            signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")))
          })
        : async (request) => formatVoiceTranscriptHeuristic(request, (() => { let n = 0; return () => `vb${++n}` })()),
      checkHealth: async () => ({ kind: "local-mlx", label: "Local · Fake" }),
    },
  }
}

test("ASTRA-F1 & ASTRA-F3: two-table target resolution isolates commands to target table and enforces editability", () => {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  editor.replaceBlocks(editor.document, [
    { id: "p0", type: "paragraph", content: [{ type: "text", text: "Intro paragraph", styles: {} }] },
    {
      id: "tA",
      type: "table",
      content: {
        type: "tableContent",
        rows: [
          { cells: [["A1"], ["A2"]] },
          { cells: [["A3"], ["A4"]] },
        ],
      },
    },
    {
      id: "tB",
      type: "table",
      content: {
        type: "tableContent",
        rows: [
          { cells: [["B1"], ["B2"]] },
          { cells: [["B3"], ["B4"]] },
        ],
      },
    },
  ])

  const tableRowsCount = (id) => editor.getBlock(id)?.content?.rows?.length ?? -1
  const tableColsCount = (id) => editor.getBlock(id)?.content?.rows?.[0]?.cells?.length ?? -1

  // Place caret inside Table A (row 0, col 0), inspect context for Table B -> only boundary adds, destructive disabled.
  let tACellPos = -1
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (tACellPos < 0 && node.isText && node.text === "A1") tACellPos = pos
  })
  assert.ok(tACellPos > 0)
  editor.transact(tr => tr.setSelection(TextSelection.create(tr.doc, tACellPos)))

  const ctxA = resolveTableTargetContext(editor.prosemirrorState, "tA")
  assert.equal(ctxA?.hasActiveCell, true)
  assert.equal(ctxA?.rowIndex, 0)
  assert.equal(ctxA?.colIndex, 0)
  assert.equal(ctxA?.canDeleteRow, true)

  const ctxB = getTableMenuContext(editor.prosemirrorState, "tB")
  assert.equal(ctxB?.tableBlockId, "tB")
  assert.equal(ctxB?.hasActiveCell, false)
  assert.equal(ctxB?.canAddRowBelow, true)
  assert.equal(ctxB?.canAddColRight, true)
  assert.equal(ctxB?.canDeleteRow, false)
  assert.equal(ctxB?.canDeleteCol, false)
  assert.equal(ctxB?.canMergeCells, false)
  assert.equal(ctxB?.canSplitCell, false)

  // Executing Delete row with target Table B refuses without touching Table A or Table B.
  assert.equal(executeTableMenuAction(editor, "delete-row", { tableBlockId: "tB", expectedCellPos: ctxB.activeCellPos }), false)
  assert.equal(tableRowsCount("tA"), 2)
  assert.equal(tableRowsCount("tB"), 2)

  // Executing boundary add on Table B while caret sits in Table A modifies ONLY Table B!
  assert.equal(executeTableMenuAction(editor, "add-row-below", { tableBlockId: "tB", expectedCellPos: ctxB.activeCellPos }), true)
  assert.equal(tableRowsCount("tA"), 2, "Table A rows remain untouched")
  assert.equal(tableRowsCount("tB"), 3, "Table B gains a new bottom row")
  assert.equal(executeTableMenuAction(editor, "add-col-right", { tableBlockId: "tB", expectedCellPos: ctxB.activeCellPos }), true)
  assert.equal(tableColsCount("tA"), 2)
  assert.equal(tableColsCount("tB"), 3)

  // Stale expectedCellPos or mismatched active table ID refuses execution.
  assert.equal(executeTableMenuAction(editor, "delete-row", { tableBlockId: "tA", expectedCellPos: ctxA.activeCellPos + 10 }), false)
  assert.equal(tableRowsCount("tA"), 2)

  // Caret inside paragraph (outside both tables): boundary add on tB affects only tB; delete rejected.
  let p0Pos = -1
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (p0Pos < 0 && node.isText && node.text === "Intro paragraph") p0Pos = pos
  })
  editor.transact(tr => tr.setSelection(TextSelection.create(tr.doc, p0Pos)))
  const ctxBFromPara = resolveTableTargetContext(editor.prosemirrorState, "tB")
  assert.equal(ctxBFromPara?.hasActiveCell, false)
  assert.equal(executeTableMenuAction(editor, "delete-col", { tableBlockId: "tB", expectedCellPos: null }), false)
  assert.equal(executeTableMenuAction(editor, "add-row-above", { tableBlockId: "tB", expectedCellPos: null }), true)
  assert.equal(tableRowsCount("tB"), 4)

  // ASTRA-F3: Read-only guard rejects mutations across common boundaries when isEditable becomes false.
  editor.isEditable = false
  assert.equal(executeTableMenuAction(editor, "add-row-below", { tableBlockId: "tB", expectedCellPos: null }), false)
  assert.equal(executeTurnIntoBlocks(editor, ["p0"], { type: "heading", props: { level: 2 } }), false)
  assert.equal(dispatchEditableTransaction(editor, editor.prosemirrorState.tr), false)
  assert.equal(tableRowsCount("tB"), 4)
  assert.equal(editor.getBlock("p0")?.type, "paragraph")
})

test("ASTRA-F2, ASTRA-F13 & ASTRA-F23: revoking enabled aborts capture, close hides finishing without abort, stale format blocked & raw preserves checks", async () => {
  const { provider, sessions } = fakeVoiceProvider()
  const insertedRaw = []
  const hook = await renderVoiceHook({
    noteId: "note-sec",
    enabled: true,
    provider,
    defaultAutoFormat: true,
    onInsertFormatted: blocks => blocks.map(b => b.id || "x"),
    onInsertRaw: (_raw, rec) => {
      insertedRaw.push(rec)
      return ["raw1"]
    },
  })

  try {
    // 1. Connecting -> disabled revokes capture and ignores late callbacks.
    await hook.run(v => v.startRecording())
    const s1 = sessions.at(-1)
    assert.equal(hook.current.phase, "connecting")
    await hook.rerender({
      noteId: "note-sec",
      enabled: false,
      provider,
      defaultAutoFormat: true,
      onInsertFormatted: blocks => blocks.map(b => b.id || "x"),
      onInsertRaw: (_raw, rec) => { insertedRaw.push(rec); return ["raw1"] },
    })
    assert.equal(s1.aborted, 1)
    assert.equal(hook.current.isOpen, false)
    assert.equal(hook.current.phase, "idle")
    await hook.run(() => {
      s1.callbacks.onStarted?.()
      s1.callbacks.onFinal({ text: "late secret", rawText: "late secret" })
    })
    assert.equal(hook.current.rawOriginal, "", "late callbacks after permission loss cannot write draft")

    // Imperative calls while disabled no-op.
    await hook.run(v => {
      v.open()
      v.startRecording()
      v.loadSampleTranscript("ignored sample", { mode: "instant" })
    })
    assert.equal(hook.current.isOpen, false)
    assert.equal(sessions.length, 1)

    // 2. Hide ("close") while finishing keeps final upload alive cleanly.
    await hook.rerender({
      noteId: "note-sec",
      enabled: true,
      provider,
      defaultAutoFormat: false,
      onInsertFormatted: blocks => blocks.map(b => b.id || "x"),
      onInsertRaw: (_raw, rec) => { insertedRaw.push(rec); return ["raw1"] },
    })
    await hook.run(v => v.startRecording())
    const s2 = sessions.at(-1)
    await hook.run(() => s2.callbacks.onStarted?.())
    assert.equal(hook.current.phase, "recording")
    await hook.run(v => v.stopRecording())
    assert.equal(hook.current.phase, "finishing")
    await hook.run(v => v.close())
    assert.equal(s2.aborted, 0, "hiding during finishing must not abort final upload")
    assert.equal(hook.current.isOpen, false)
    await hook.run(() => s2.callbacks.onFinal({ text: "Action items. Todo: verify final upload.", rawText: "Action items. Todo: verify final upload." }))
    assert.equal(hook.current.rawOriginal, "Action items. Todo: verify final upload.")
    assert.equal(hook.current.phase, "review")

    // 3. Stale formatted output cannot be inserted after raw edit; raw commit preserves checklist overrides.
    await hook.run(v => v.transformNow())
    await hook.wait(10)
    const todo = hook.current.formattedBlocks.find(b => b.type === "checkListItem")
    assert.ok(todo)
    await hook.run(v => v.setCheckOverride(todo.id, true))
    assert.deepEqual(await hook.run(v => v.commitRaw()), ["raw1"])
    const savedTodo = insertedRaw[0].formattedBlocks.find(b => b.type === "checkListItem")
    assert.equal(savedTodo?.checked, true, "commitRaw persists live checklist overrides on formattedBlocks")

    // Reopen, edit raw text -> isFormatStale = true -> commitFormatted() rejects with null.
    await hook.run(v => v.reopenRecord(hook.current.records[0].id))
    await hook.run(v => v.editRaw("Completely edited raw words."))
    assert.equal(hook.current.isFormatStale, true)
    assert.equal(await hook.run(v => v.commitFormatted()), null, "stale formatted output cannot be inserted")
  } finally {
    await hook.unmount()
  }
})

test("ASTRA-F8, ASTRA-F9, ASTRA-F15, ASTRA-F20, ASTRA-F22 & HOLIS-HOLIS2-2: shared helpers uphold contracts", () => {
  // ASTRA-F8: AI command availability
  assert.deepEqual(getAiCommandState({ actions: null, eligible: true }), { visible: false, enabled: false, busy: false })
  assert.deepEqual(getAiCommandState({ actions: { ai: false, editable: true, busy: false }, eligible: true }), { visible: false, enabled: false, busy: false })
  assert.deepEqual(getAiCommandState({ actions: { ai: true, editable: false, busy: false }, eligible: true }), { visible: false, enabled: false, busy: false })
  assert.deepEqual(getAiCommandState({ actions: { ai: true, editable: true, busy: true }, eligible: true }), { visible: true, enabled: false, busy: true })
  assert.deepEqual(getAiCommandState({ actions: { ai: true, editable: true, busy: false }, eligible: true }), { visible: true, enabled: true, busy: false })

  // ASTRA-F9: empty vs invalid vs valid link URL validation
  assert.deepEqual(validateLinkUrl("   "), { kind: "empty" })
  assert.equal(validateLinkUrl("javascript:alert(1)").kind, "invalid")
  assert.equal(validateLinkUrl("http://exa mple.com").kind, "invalid")
  assert.equal(validateLinkUrl("custom+bad:payload").kind, "invalid")
  assert.deepEqual(validateLinkUrl("example.com"), { kind: "valid", url: "https://example.com" })

  // ASTRA-F15: single contextual surface owner + token-gated stale release
  const ed = { id: "single-owner" }
  const store = getEditorSurfaceStore(ed)
  const linkToken = store.acquireSurface("linkOpen")
  assert.equal(store.getState().activeOwner.kind, "linkOpen")
  const draftToken = store.acquireSurface("linkDraftOpen")
  assert.equal(store.getState().linkOpen, false)
  assert.equal(store.getState().linkDraftOpen, true)
  store.releaseSurface("linkOpen", linkToken)
  assert.equal(store.getState().linkDraftOpen, true, "stale release from previous owner must not close newer owner")
  store.releaseSurface("linkDraftOpen", draftToken)
  assert.equal(hasEditorOverlayOpen(store.getState()), false)

  // ASTRA-F20: 5-column coarse swatch keyboard navigation wraps visual rows without skipping
  assert.equal(moveSwatchFocus(0, "ArrowDown", 5), 5)
  assert.equal(moveSwatchFocus(5, "ArrowDown", 5), 10)
  assert.equal(moveSwatchFocus(2, "ArrowUp", 5), 17)
  assert.equal(moveSwatchFocus(4, "ArrowRight", 5), 0)
  assert.equal(moveSwatchFocus(6, "End", 5), 9)

  // ASTRA-F22: reduced motion exit fade <= 120ms
  assert.ok(floatingTransition("menu", true).duration.close <= 120)
  assert.equal(floatingTransition("menu", false).duration.close, MOTION.exit)

  // HOLIS-HOLIS2-2: clampMenuViewportPosition flips upward even when spaceBelow is 335 (< 416) and spaceAbove is 509
  const flip = clampMenuViewportPosition({
    anchorRect: { left: 100, top: 559, bottom: 583, right: 120 },
    menuWidth: 240,
    menuHeight: 416,
    safe: { x: 8, y: 50, left: 8, top: 50, right: 900, bottom: 924, width: 892, height: 874 },
    placement: "bottom-start",
    gap: 6,
  })
  assert.equal(flip.placement, "top-start")
  assert.equal(flip.maxHeight, 503)
})

test("ASTRA-F10 & ASTRA-F11: partial selection preserves leading/trailing atoms, hardBreaks, whitespace, and keeps partial single-block", () => {
  const s = partialSchema
  const makePara = (id, inlines) => s.nodes.blockContainer.create({ id }, s.nodes.paragraph.create(null, inlines))
  const doc = s.nodes.doc.create(null, s.nodes.blockGroup.create(null, [
    makePara("p1", [
      s.nodes.mentionAtom.create(),
      s.nodes.hardBreak.create(),
      s.text("  ", [s.marks.bold.create()]),
      s.text("First item. Second item.", []),
      s.nodes.mentionAtom.create(),
    ]),
    makePara("p2", [
      s.text("Prefix ", []),
      s.text("Tail first. Tail second.", []),
    ]),
  ]))

  // Single block: select only "First item. Second item." leaving atom + hardBreak + bold spaces before, and atom after.
  const start = 1 + 1 + 1 + 1 + 1 + 2 // doc + group + blockContainer(1) + para(1) + mention(1) + hardBreak(1) + 2 spaces = 7? Let's locate text node directly!
  let textFrom = -1
  doc.descendants((node, pos) => {
    if (textFrom < 0 && node.isText && node.text === "First item. Second item.") textFrom = pos
  })
  assert.ok(textFrom > 0)
  const textTo = textFrom + "First item. Second item.".length

  const selInfo = noteSelectionFormatSources(doc, textFrom, textTo)
  assert.equal(selInfo.isPartialBlock, true)
  assert.equal(selInfo.sources[0].text, "First item. Second item.")

  let nextId = 0
  const state = EditorState.create({ schema: s, doc, plugins: [history()], selection: TextSelection.create(doc, textFrom, textTo) })
  const formattedRes = createSelectionNoteFormatTransaction(
    state,
    doc,
    textFrom,
    textTo,
    { blocks: [{ id: "p1", segments: [{ kind: "heading", level: 2, text: "First item. Second item." }] }] },
    () => `id${++nextId}`,
  )
  assert.ok(formattedRes)
  const nextDoc = state.apply(formattedRes.transaction).doc
  const p1BeforeBody = nextDoc.firstChild.child(0).firstChild
  assert.equal(p1BeforeBody.child(0).type.name, "mentionAtom", "unselected leading inline atom survives")
  assert.equal(p1BeforeBody.child(1).type.name, "hardBreak", "unselected leading hardBreak survives")
  assert.equal(p1BeforeBody.child(2).text, "  ", "unselected bold whitespace survives")
  assert.equal(nextDoc.firstChild.child(1).firstChild.type.name, "heading")
  assert.equal(nextDoc.firstChild.child(2).firstChild.firstChild.type.name, "mentionAtom", "unselected trailing inline atom survives")

  // Undo restores exact original document in 1 step.
  const undone = (() => {
    let st = state.apply(formattedRes.transaction)
    undo(st, tr => { st = st.apply(tr) })
    return st
  })()
  assert.ok(undone.doc.eq(doc))

  // ASTRA-F11: Multi-block partial selection keeps isPartialBlock=false and exposes partialBlocks metadata for partialBlockIds.
  let tailFrom = -1
  doc.descendants((node, pos) => {
    if (tailFrom < 0 && node.isText && node.text?.includes("Tail first. Tail second.")) {
      tailFrom = pos + node.text.indexOf("Tail first. Tail second.")
    }
  })
  assert.ok(tailFrom > textTo)
  const multiEnd = tailFrom + "Tail first.".length
  const multiSel = noteSelectionFormatSources(doc, textFrom, multiEnd)
  assert.equal(multiSel.isPartialBlock, false)
  assert.ok(multiSel.partialBlocks?.p1)
  assert.ok(multiSel.partialBlocks?.p2)
  const opp = detectExecutableSelectionFormat(EditorState.create({ schema: s, doc, selection: TextSelection.create(doc, textFrom, multiEnd) }))
  assert.equal(opp.eligible, true)
  assert.equal(opp.opportunity?.isPartialBlock, false)
})

test("ASTRA-F24: createVoiceInsertAtAnchorTransaction inserts at caret/empty paragraph, escapes tables, and falls back to append", () => {
  const richEditor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  richEditor.replaceBlocks(richEditor.document, [
    { id: "v1", type: "paragraph", content: [{ type: "text", text: "First block", styles: {} }] },
    { id: "v2", type: "paragraph", content: [] },
    { id: "v3", type: "paragraph", content: [{ type: "text", text: "Last block", styles: {} }] },
  ])
  const blocks = [{ id: "vb1", type: "paragraph", text: "Inserted from voice" }]

  let emptyPos = -1
  richEditor.prosemirrorState.doc.descendants((node, pos) => {
    if (emptyPos < 0 && node.type.name === "blockContainer" && node.attrs.id === "v2") emptyPos = pos + 2
  })
  const res = createVoiceInsertAtAnchorTransaction(richEditor.prosemirrorState, blocks, emptyPos, () => "voice-id-1")
  assert.ok(res)
  const applied = richEditor.prosemirrorState.apply(res.transaction)
  assert.deepEqual(
    applied.doc.firstChild.content.content.map(n => n.firstChild.textContent),
    ["First block", "Inserted from voice", "Last block"],
  )

  // Null / invalid anchor falls back to append at end.
  const appendRes = createVoiceInsertAtAnchorTransaction(richEditor.prosemirrorState, blocks, null, () => "voice-id-2")
  const appended = richEditor.prosemirrorState.apply(appendRes.transaction)
  assert.equal(appended.doc.firstChild.lastChild.firstChild.textContent, "Inserted from voice")
})

test("ASTRA-F4 & ASTRA-F5: grip drag preserves native mousedown and Mod+Shift+ArrowUp/Down handles normal-edit carets & selections", async () => {
  const controlsSrc = await readFile(new URL("../src/block-controls.tsx", import.meta.url), "utf8")
  const gripMatch = controlsSrc.match(/onMouseDown=\{[\s\S]{0,240}\}/)
  assert.ok(gripMatch)
  assert.doesNotMatch(gripMatch[0], /preventDefault/, "grip mousedown must not cancel native HTML5 dragstart")

  const kbdSrc = await readFile(new URL("../src/keyboard.ts", import.meta.url), "utf8")
  const handleStart = kbdSrc.indexOf("handleKeyDown:")
  const selectedGate = kbdSrc.indexOf("if (!selectedId) return false", handleStart)
  const moveCheck = kbdSrc.indexOf('event.key === "ArrowUp" || event.key === "ArrowDown"', handleStart)
  assert.ok(handleStart > 0 && selectedGate > handleStart && moveCheck > handleStart)
  assert.ok(moveCheck < selectedGate, "Mod+Shift+ArrowUp/Down runs before !selectedId gate for normal-edit carets")
  assert.match(kbdSrc, /"Mod-Shift-ArrowUp":\s*\(\)\s*=>/)
  assert.match(kbdSrc, /"Mod-Shift-ArrowDown":\s*\(\)\s*=>/)
})

test("HOLIS-HOLIS2-3: createFirstLineMiddleware toggles data-compact on .bn-side-menu when left gutter is narrow", () => {
  const prevElement = globalThis.Element
  class LocalEl {
    constructor(opts = {}) {
      this.classes = new Set(opts.classes ?? [])
      this.classList = { contains: c => this.classes.has(c) }
      this.attrs = new Map()
      this.rect = opts.rect ?? { left: 32, top: 100, width: 300, height: 24, right: 332, bottom: 124 }
      this.ownerDocument = { defaultView: { innerWidth: 640, getComputedStyle: () => ({ position: "fixed", lineHeight: "24px" }) } }
      this.children = opts.children ?? []
    }
    matches(sel) {
      return sel.split(",").some(s => this.classes.has(s.trim().replace(/^\./, "")))
    }
    getBoundingClientRect() {
      const compact = this.attrs.get("data-compact") === "true"
      return compact ? { ...this.rect, width: 20 } : this.rect
    }
    closest() { return null }
    querySelector(sel) { return this.children.find(c => c.matches?.(sel)) ?? null }
    getAttribute(k) { return this.attrs.get(k) ?? null }
    hasAttribute(k) { return this.attrs.has(k) }
    setAttribute(k, v) { this.attrs.set(k, v) }
    removeAttribute(k) { this.attrs.delete(k) }
  }
  globalThis.Element = LocalEl
  try {
    const ic = new LocalEl({ classes: ["bn-inline-content"], rect: { left: 32, top: 100, width: 300, height: 24 } })
    const content = new LocalEl({ classes: ["bn-block-content"], children: [ic] })
    const block = new LocalEl({ classes: ["bn-block"], rect: { left: 32, top: 100, width: 300, height: 24 }, children: [content] })
    const floating = new LocalEl({ classes: ["bn-side-menu"], rect: { left: 0, top: 0, width: 42, height: 24 } })
    const mw = createFirstLineMiddleware()
    const pos = mw.fn({
      x: -10,
      y: 100,
      placement: "left-start",
      elements: { reference: block, floating },
      rects: { reference: { x: 32, y: 100, width: 300, height: 24 }, floating: { width: 42, height: 24 } },
    })
    assert.equal(floating.getAttribute("data-compact"), "true")
    // Compact width 20px + 6px offset => left edge = 32 - 6 - 20 = 6 (>= 4, <= content.left - 6 = 26)
    assert.equal(pos.x, 6)
  } finally {
    globalThis.Element = prevElement
  }
})

test("selection-toolbar: Components.FormattingToolbar.Root passes only allowed Toolbar props (no assertEmpty throw)", async () => {
  const src = await readFile(new URL("../src/selection-toolbar.tsx", import.meta.url), "utf8")
  const rootMatch = src.match(/<Components\.FormattingToolbar\.Root([\s\S]*?)>/)
  assert.ok(rootMatch, "FormattingToolbar.Root usage should exist")
  assert.doesNotMatch(rootMatch[1], /aria-keyshortcuts/, "aria-keyshortcuts must sit on .one-selection-bar-wrap, not FormattingToolbar.Root")
  const wrapMatch = src.match(/<div\s+ref=\{barRef\}([\s\S]*?)>/)
  assert.ok(wrapMatch)
  assert.match(wrapMatch[1], /aria-keyshortcuts="F10 Alt\+F10"/)
  assert.match(src, /<span>\{AI_LABELS\.selection\}<\/span>[\s\S]{0,160}<span>\{AI_LABELS\.selection\}<\/span>/, "busy state keeps Format label width stable")
})

test("ASTRA-FINAL P0-1: MediaRecorder startup failures stop stream tracks, skip meter, and never promote to recording", async () => {
  const saved = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    MediaRecorder: Object.getOwnPropertyDescriptor(globalThis, "MediaRecorder"),
    AudioContext: Object.getOwnPropertyDescriptor(globalThis, "AudioContext"),
  }
  const health = { ok: true, asr: { ready: true, loading: false, model: "Qwen3-ASR-1.7B" }, formatter: { mode: "local-llm", model: "Qwen3-4B" } }
  try {
    for (const mode of ["fallback-ctor-throws", "start-throws"]) {
      let stoppedTracks = 0
      let audioCreated = 0
      let events = []
      const stream = { getTracks: () => [{ stop: () => { stoppedTracks++ } }] }
      Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: { mediaDevices: { getUserMedia: async () => stream } } })
      Object.defineProperty(globalThis, "AudioContext", { configurable: true, writable: true, value: class { constructor() { audioCreated++ } } })
      Object.defineProperty(globalThis, "MediaRecorder", {
        configurable: true,
        writable: true,
        value: class {
          constructor() {
            if (mode === "fallback-ctor-throws") throw new Error("ctor failed")
            this.state = "inactive"
          }
          start() {
            if (mode === "start-throws") throw new Error("start failed")
          }
        },
      })
      const provider = createLocalVoiceProvider({ fetcher: async () => Response.json(health) })
      await new Promise(resolve => {
        provider.startCapture({
          onStarted: () => events.push("started"),
          onLevel: () => events.push("level"),
          onFinal: () => events.push("final"),
          onError: err => events.push(`error:${err.code}`),
          onEnd: () => { events.push("end"); resolve() },
        })
      })
      assert.equal(stoppedTracks, 1, `${mode}: must stop acquired tracks`)
      assert.equal(audioCreated, 0, `${mode}: meter must not start before recorder succeeds`)
      assert.deepEqual(events, ["error:unsupported", "end"])
    }
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d)
      else delete globalThis[k]
    }
  }
})

test("ASTRA-FINAL P1-2: browser speech fallback waits for recognition.onstart before calling onStarted", async () => {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
  let instance = null
  class FakeSpeechRecognition {
    constructor() {
      instance = this
      this.onstart = null
      this.onresult = null
      this.onend = null
      this.onerror = null
    }
    start() {}
    stop() { this.onend?.() }
    abort() {}
  }
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { SpeechRecognition: FakeSpeechRecognition },
  })
  try {
    const dictation = browserDictation({ processing: "browser-managed" })
    assert.ok(dictation)
    const provider = createLocalVoiceProvider({
      fetcher: async () => { throw new TypeError("offline") },
      fallbackDictation: dictation,
      fallbackKind: "browser-managed",
    })
    const events = []
    const session = provider.startCapture({
      onStarted: () => events.push("started"),
      onInterim: t => events.push(`interim:${t}`),
      onFinal: () => events.push("final"),
      onError: e => events.push(`error:${e.code}`),
      onEnd: () => events.push("end"),
    })
    await new Promise(r => setTimeout(r, 25))
    assert.ok(instance, "SpeechRecognition started")
    assert.deepEqual(events, [], "must not mark recording before recognition.onstart fires")
    instance.onstart?.()
    assert.deepEqual(events, ["started"])
    session.stop()
    await new Promise(r => setTimeout(r, 10))
    assert.deepEqual(events, ["started", "final", "end"])
  } finally {
    if (savedWindow) Object.defineProperty(globalThis, "window", savedWindow)
    else delete globalThis.window
  }
})

test("ASTRA-FINAL P1-1 & P1-4: spreadsheet columnLetters, multi-cell selection counts, live table header guard, and passive selection toolbar move", async () => {
  assert.equal(columnLetters(0), "A")
  assert.equal(columnLetters(25), "Z")
  assert.equal(columnLetters(26), "AA")
  assert.equal(columnLetters(27), "AB")

  const blockMenuSrc = await readFile(new URL("../src/block-menu.tsx", import.meta.url), "utf8")
  assert.match(blockMenuSrc, /toggleLiveTableHeader[\s\S]{0,260}editor\.getBlock\(anchorBlock\.id\)/, "table header toggles must read live block state")
  assert.match(blockMenuSrc, /columnLetters\(tableContext\.colIndex\)/, "table column delete label uses columnLetters")

  const editor = BlockNoteEditor.create({
    schema: getNoteBlockSchema(),
    extensions: [createNoteKeyboardExtension()],
  })
  editor.replaceBlocks(editor.document, [
    { id: "p1", type: "paragraph", content: [{ type: "text", text: "First block", styles: {} }] },
    { id: "p2", type: "paragraph", content: [{ type: "text", text: "Second block", styles: {} }] },
    { id: "p3", type: "paragraph", content: [{ type: "text", text: "Third block", styles: {} }] },
  ])
  // Select across p1 and p2 and mark passive selectionOpen in the surface store; Mod+Shift+ArrowDown must still move them.
  let fromPos = -1
  let toPos = -1
  editor.prosemirrorState.doc.descendants((node, pos) => {
    if (node.isText && node.text === "First block") fromPos = pos + 1
    if (node.isText && node.text === "Second block") toPos = pos + 4
  })
  assert.ok(fromPos > 0 && toPos > fromPos)
  editor.transact(tr => tr.setSelection(TextSelection.create(tr.doc, fromPos, toPos)))
  const store = getEditorSurfaceStore(editor)
  const tok = store.acquireSurface("selectionOpen")
  assert.equal(hasBlockingOverlayOpen(editor, null, { allowPassiveSelectionBar: false }), true)
  assert.equal(hasBlockingOverlayOpen(editor, null, { allowPassiveSelectionBar: true }), false, "passive selection toolbar must not block multi-block move")
  editor.moveBlocksDown()
  assert.deepEqual(editor.document.map(b => b.id), ["p3", "p1", "p2"])
  const slashTok = store.acquireSurface("slashOpen")
  assert.equal(hasBlockingOverlayOpen(editor, null, { allowPassiveSelectionBar: true }), true, "slash menu blocks move")
  store.releaseSurface("slashOpen", slashTok)
  store.releaseSurface("selectionOpen", tok)
})



