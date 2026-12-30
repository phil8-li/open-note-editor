import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { getEditorSurfaceStore, isSurfaceBlockingAiForEditor, resolveSafeSelectionBookmark } from "../dist/editor-surface-state.js"
import { clampMenuViewportPosition, getEditorSafeBoundaryRect, noteToolbarMiddleware } from "../dist/floating-position.js"

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*" },
    text: {},
  },
})

test("ASTRA-F9: floating surface visibility stays strictly scoped per editor instance", () => {
  const editorA = { id: "a" }
  const editorB = { id: "b" }
  const storeA = getEditorSurfaceStore(editorA)
  const storeB = getEditorSurfaceStore(editorB)

  storeB.openBlockMenu({ blockId: "b1", source: "keyboard" })
  assert.equal(isSurfaceBlockingAiForEditor(storeB.getState()), true)
  assert.equal(isSurfaceBlockingAiForEditor(storeA.getState()), false)

  storeA.setSurfaceOpen("slashOpen", true)
  assert.equal(isSurfaceBlockingAiForEditor(storeA.getState()), true)
  storeB.closeBlockMenu()
  assert.equal(isSurfaceBlockingAiForEditor(storeB.getState()), false)
  assert.equal(isSurfaceBlockingAiForEditor(storeA.getState()), true)
  storeA.setSurfaceOpen("slashOpen", false)
})

test("ASTRA-F5: resolveSafeSelectionBookmark restores mapped text and safely rejects mismatched bookmarks", () => {
  const doc1 = schema.nodes.doc.create(null, [schema.nodes.paragraph.create(null, schema.text("Hello link world"))])
  const state1 = EditorState.create({ schema, doc: doc1, selection: TextSelection.create(doc1, 7, 11) })
  const bookmark = state1.selection.getBookmark()

  const resolved = resolveSafeSelectionBookmark(doc1, bookmark)
  assert.ok(resolved)
  assert.equal(resolved.from, 7)
  assert.equal(resolved.to, 11)

  const shortDoc = schema.nodes.doc.create(null, [schema.nodes.paragraph.create()])
  const clampedOrNull = resolveSafeSelectionBookmark(shortDoc, {
    resolve() {
      throw new Error("out of bounds")
    },
  } instanceof Object ? ({ resolve() { throw new Error("stale") } }) : null)
  assert.equal(clampedOrNull, null)
  assert.equal(resolveSafeSelectionBookmark(doc1, null), null)
})

test("HOLIS-DM-2 & ASTRA-F11: clampMenuViewportPosition flips above anchor without overlapping sticky toolbar top or leaving gap", () => {
  const safe = { x: 100, y: 170, left: 100, top: 170, right: 900, bottom: 720, width: 800, height: 550 }
  const anchorRect = { left: 200, top: 640, bottom: 660, right: 220 }
  const pos = clampMenuViewportPosition({
    anchorRect,
    menuWidth: 240,
    menuHeight: 340,
    safe,
    placement: "bottom-start",
    gap: 6,
  })
  assert.equal(pos.placement, "top-start")
  assert.ok(pos.top >= safe.top, `menu top ${pos.top} must remain below sticky toolbar bottom ${safe.top}`)
  const renderedHeight = Math.min(340, pos.maxHeight)
  assert.equal(pos.top + renderedHeight, anchorRect.top - 6, "top-flipped menu sits flush gap=6px above reference")
})

test("safe boundaries measure clipping ancestors but skip visible ones and reuse the body box", () => {
  const doc = { defaultView: { getComputedStyle: node => node.style } }
  let bodyReads = 0
  const body = {
    ownerDocument: doc,
    style: { overflowX: "auto", overflowY: "visible" },
    getBoundingClientRect() {
      bodyReads++
      return { top: 0, left: 20, right: 800, bottom: 600 }
    },
    parentElement: {
      style: { overflowX: "visible", overflowY: "visible" },
      getBoundingClientRect: () => assert.fail("visible ancestor cannot clip the menu"),
      parentElement: {
        style: { overflowX: "visible", overflowY: "hidden" },
        getBoundingClientRect: () => ({ top: 10, bottom: 500 }),
      },
    },
  }
  const editor = { domElement: { closest: selector => selector === ".one-body" ? body : null } }
  const safe = getEditorSafeBoundaryRect(editor, 8)
  assert.equal(bodyReads, 1)
  assert.deepEqual([safe.left, safe.right, safe.top, safe.bottom], [28, 792, 18, 492])
})

test("selection bar flips before clamping when neither side fits the scrollport", async () => {
  const scrollport = { top: 50, left: 40, right: 900, bottom: 800 }
  const body = {
    ownerDocument: { defaultView: { getComputedStyle: node => node.style } },
    style: { overflowX: "visible", overflowY: "visible" },
    getBoundingClientRect: () => ({ top: 184, left: 100, right: 820, bottom: 600 }),
    parentElement: { style: { overflowX: "auto", overflowY: "auto" }, getBoundingClientRect: () => scrollport },
  }
  const editor = { domElement: { ownerDocument: body.ownerDocument, parentElement: body, getBoundingClientRect: () => scrollport, closest: selector => selector === ".one-body" ? body : null } }
  const [offset, flip, shift] = noteToolbarMiddleware(editor, 8, 8, { selection: true })
  const selection = { top: 200, bottom: 320, left: 610, right: 680 }
  const state = {
    placement: "top-start", x: selection.left, y: selection.top - 46,
    elements: { reference: { getBoundingClientRect: () => selection } },
    rects: { floating: { width: 400, height: 46 } },
    platform: { detectOverflow: ({ x, y }, { boundary }) => ({
      left: boundary.left - x, right: x + 400 - boundary.right, top: boundary.top - y, bottom: y + 46 - boundary.bottom,
    }) },
  }
  assert.equal((await flip.fn(state)).reset, undefined)
  assert.deepEqual(await shift.fn({ ...state, ...offset.fn(state) }), { x: 492, y: 146 })
  scrollport.top = 165
  assert.equal((await flip.fn(state)).reset.placement, "bottom-start")
  state.placement = "bottom-start"
  state.y = selection.bottom
  scrollport.bottom = 357
  assert.deepEqual(await shift.fn({ ...state, ...offset.fn(state) }), { x: 492, y: 303 })
  selection.top = 40
  selection.bottom = 850
  assert.deepEqual(await shift.fn({ ...state, y: 858 }), { x: 492, y: 303 })
  assert.deepEqual(await shift.fn({ ...state, placement: "top-start", y: -14 }), { x: 492, y: 173 })
})

test("the selection bar excludes the sticky toolbar even when the body does not clip", async () => {
  const toolbar = { getBoundingClientRect: () => ({ bottom: 60, height: 40 }) }
  const root = { getBoundingClientRect: () => ({ left: 0, right: 1000 }), querySelector: selector => selector === ".one-toolbar" ? toolbar : null }
  const domElement = { ownerDocument: {}, closest: selector => selector === ".one-editor" ? root : null }
  const [, flip] = noteToolbarMiddleware({ domElement }, 8, 8, { selection: true })
  const result = await flip.fn({
    placement: "top", elements: { reference: { getBoundingClientRect: () => ({ top: 116, bottom: 138 }) } },
    rects: { floating: { height: 46 } },
  })
  assert.equal(result.reset?.placement, "bottom")
})

test("selection clipping scales client dimensions, borders and scrollbar gutters into viewport coordinates", async () => {
  const domElement = {
    ownerDocument: { defaultView: { getComputedStyle: () => ({ overflowX: "auto", overflowY: "auto" }) } },
    closest: () => null,
    offsetWidth: 500, offsetHeight: 400, clientLeft: 4, clientTop: 2, clientWidth: 480, clientHeight: 380,
    getBoundingClientRect: () => ({ left: 20, top: 40, width: 750, height: 600, right: 770, bottom: 640 }),
  }
  const [, , shift] = noteToolbarMiddleware({ domElement }, 8, 8, { selection: true })
  await shift.fn({ x: 50, y: 100, platform: { detectOverflow: (_, { boundary }) => {
    assert.deepEqual([boundary.left, boundary.top, boundary.right, boundary.bottom], [34, 51, 738, 605])
    return {}
  } } })
})

test("a custom selection boundary uses only the visible pane for width and shift", async () => {
  const ownerDocument = { defaultView: { getComputedStyle: node => node.style } }
  const clip = { left: 120, right: 1000, top: 20, bottom: 750 }
  const boundary = {
    ownerDocument, style: {}, getBoundingClientRect: () => ({ left: 80, right: 1180, top: 90, bottom: 600 }),
    parentElement: { style: { overflowX: "hidden" }, getBoundingClientRect: () => clip },
  }
  const domElement = {
    ownerDocument, style: { overflowX: "auto" }, parentElement: boundary, closest: () => null,
    getBoundingClientRect: () => ({ left: 240, right: 880, top: 150, bottom: 260 }),
  }
  const [, flip, shift] = noteToolbarMiddleware({ domElement }, 8, 8, { selection: true, boundary })
  const style = new Map()
  await flip.fn({ placement: "top", elements: { floating: { style: { setProperty: (k, v) => style.set(k, v) } } } })
  assert.equal(style.get("--one-selection-width"), "864px")
  const state = { x: 70, y: 50, platform: { detectOverflow: ({ x, y }, { boundary: rect }) => ({
    left: rect.left - x, right: x + 400 - rect.right, top: rect.top - y, bottom: y + 46 - rect.bottom,
  }) } }
  assert.deepEqual(await shift.fn(state), { x: 128, y: 90 })
  clip.right = 800
  assert.deepEqual(await shift.fn({ ...state, x: 650, y: 580 }), { x: 392, y: 554 })
})

test("the selection boundary follows a resized editor and its narrower clipping ancestor", async () => {
  const pane = { left: 160, right: 480, top: 0, bottom: 800 }
  const port = { left: 100, right: 1000, top: 0, bottom: 800 }
  const domElement = {
    ownerDocument: { defaultView: { getComputedStyle: node => node.style } },
    style: { overflowX: "visible", overflowY: "visible" },
    closest: () => null, getBoundingClientRect: () => pane,
    parentElement: { style: { overflowX: "auto", overflowY: "auto" }, getBoundingClientRect: () => port },
  }
  const [, flip, shift] = noteToolbarMiddleware({ domElement }, 8, 8, { selection: true })
  const style = new Map()
  const floating = { style: { setProperty: (name, value) => style.set(name, value) } }
  const bounds = async () => {
    await flip.fn({ placement: "bottom", elements: { floating } })
    let rect
    await shift.fn({ x: 200, y: 100, platform: { detectOverflow: (_, { boundary }) => {
      rect = boundary
      return {}
    } } })
    assert.equal(style.get("--one-selection-width"), rect.width + "px")
    return [rect.left, rect.right, rect.width]
  }
  assert.deepEqual(await bounds(), [160, 480, 320])
  pane.right = 920
  assert.deepEqual(await bounds(), [160, 920, 760])
  port.right = 450
  assert.deepEqual(await bounds(), [160, 442, 282])
})
