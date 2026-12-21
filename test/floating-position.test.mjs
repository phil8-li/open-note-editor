import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { getEditorSurfaceStore, isSurfaceBlockingAiForEditor, resolveSafeSelectionBookmark } from "../dist/editor-surface-state.js"
import { clampMenuViewportPosition, getEditorSafeBoundaryRect } from "../dist/floating-position.js"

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
