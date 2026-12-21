import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { NOTE_DROP_CURSOR } from "../dist/block-controls.js"
import {
  computeSideMenuOffset,
  createFirstLineMiddleware,
  measureFirstLine,
  ownBlockContent,
  readCssPx,
} from "../dist/first-line.js"

class MockElement {
  constructor({
    classes = [],
    attrs = {},
    rect = { left: 0, top: 0, width: 100, height: 24 },
    style = {},
    children = [],
    clientRects = [],
    doc = null,
  } = {}) {
    this.classList = {
      _set: new Set(classes),
      contains: cls => this.classList._set.has(cls),
    }
    this._attrs = { ...attrs }
    this._rect = { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }
    this._style = { ...style }
    this.children = children
    this._clientRects = clientRects
    this.ownerDocument = doc
    this.closestSelectorMap = new Map()
  }

  getAttribute(name) {
    return Object.hasOwn(this._attrs, name) ? this._attrs[name] : null
  }

  hasAttribute(name) {
    return Object.hasOwn(this._attrs, name)
  }

  getBoundingClientRect() {
    return this._rect
  }

  closest(selector) {
    if (this.closestSelectorMap.has(selector)) return this.closestSelectorMap.get(selector)
    if (selector === ".one-editor" && this.classList.contains("one-editor")) return this
    return null
  }

  querySelector(selector) {
    const parts = selector.split(",").map(s => s.trim())
    const walk = node => {
      for (const child of node.children ?? []) {
        if (parts.some(sel => matchesSimpleSelector(child, sel))) return child
        const nested = walk(child)
        if (nested) return nested
      }
      return null
    }
    return walk(this)
  }
}

function matchesSimpleSelector(el, selector) {
  if (selector.startsWith(".")) return el.classList.contains(selector.slice(1))
  if (selector === "pre" || selector === "code" || selector === "tr" || selector === "td" || selector === "th" || selector === "hr") {
    return el.tagName === selector
  }
  return false
}

function createMockDoc(editorTokens = {}) {
  const editorRoot = new MockElement({
    classes: ["one-editor"],
    style: editorTokens,
  })
  const doc = {
    defaultView: {
      getComputedStyle(el) {
        return {
          ...el._style,
          getPropertyValue: name => el._style[name] ?? "",
        }
      },
    },
    createRange() {
      let target = null
      return {
        selectNodeContents(el) {
          target = el
        },
        getClientRects() {
          return target?._clientRects ?? []
        },
      }
    },
  }
  editorRoot.ownerDocument = doc
  return { doc, editorRoot }
}

function withMockDom(fn) {
  const prevElement = globalThis.Element
  globalThis.Element = MockElement
  try {
    return fn()
  } finally {
    if (prevElement === undefined) delete globalThis.Element
    else globalThis.Element = prevElement
  }
}

test("NOTE_DROP_CURSOR uses 2px width and lets CSS supply the accent color", () => {
  assert.deepEqual(NOTE_DROP_CURSOR, { width: 2, color: false })
})

test("ownBlockContent selects this block's direct .bn-block-content and skips nested children", () => {
  withMockDom(() => {
    const { doc } = createMockDoc()
    const nestedContent = new MockElement({ classes: ["bn-block-content"], attrs: { "data-content-type": "paragraph" }, doc })
    const group = new MockElement({ classes: ["bn-block-group"], children: [nestedContent], doc })
    const ownContent = new MockElement({ classes: ["bn-block-content"], attrs: { "data-content-type": "bulletListItem" }, doc })
    const wrapper = new MockElement({ children: [ownContent], doc })
    const outer = new MockElement({ classes: ["bn-block"], children: [group, wrapper], doc })
    assert.equal(ownBlockContent(outer), ownContent)
  })
})

test("measureFirstLine measures text, headings, code blocks, tables, media, and dividers from DOM boxes", () => {
  withMockDom(() => {
    const { doc, editorRoot } = createMockDoc()

    // Heading 1 with top spacing before H1 (padding-top on content) and line-height 36px
    const h1Inline = new MockElement({
      classes: ["bn-inline-content"],
      rect: { left: 100, top: 132, width: 300, height: 36 },
      style: { lineHeight: "36px", fontSize: "30px" },
      doc,
    })
    const h1Content = new MockElement({
      classes: ["bn-block-content"],
      attrs: { "data-content-type": "heading" },
      rect: { left: 100, top: 100, width: 300, height: 68 },
      children: [h1Inline],
      doc,
    })
    const h1Block = new MockElement({
      classes: ["bn-block"],
      rect: { left: 100, top: 100, width: 300, height: 68 },
      children: [h1Content],
      doc,
    })
    h1Block.closestSelectorMap.set(".one-editor", editorRoot)
    assert.deepEqual(measureFirstLine(h1Block), { top: 132, height: 36 })
    assert.deepEqual(computeSideMenuOffset({ blockEl: h1Block, menuHeight: 24 }), {
      mainAxis: 6,
      crossAxis: 132 + 18 - 100 - 12,
    })

    // Code block uses <pre> borderTop + paddingTop + computed lineHeight
    const pre = new MockElement({
      rect: { left: 100, top: 200, width: 500, height: 80 },
      style: { borderTopWidth: "1px", paddingTop: "12px", lineHeight: "22px" },
      doc,
    })
    pre.tagName = "pre"
    const codeContent = new MockElement({
      classes: ["bn-block-content"],
      attrs: { "data-content-type": "codeBlock" },
      children: [pre],
      doc,
    })
    const codeBlock = new MockElement({
      classes: ["bn-block"],
      rect: { left: 100, top: 200, width: 500, height: 80 },
      children: [codeContent],
      doc,
    })
    assert.deepEqual(measureFirstLine(codeBlock), { top: 213, height: 22 })
    assert.equal(computeSideMenuOffset({ blockEl: codeBlock, menuHeight: 24 }).crossAxis, 12)

    // Table uses first <tr> and shifts side menu 24px further left (total 30px)
    const firstRow = new MockElement({ rect: { left: 100, top: 300, width: 400, height: 36 }, doc })
    firstRow.tagName = "tr"
    const tableContent = new MockElement({
      classes: ["bn-block-content"],
      attrs: { "data-content-type": "table" },
      children: [firstRow],
      doc,
    })
    const tableBlock = new MockElement({
      classes: ["bn-block"],
      rect: { left: 100, top: 300, width: 400, height: 100 },
      children: [tableContent],
      doc,
    })
    assert.deepEqual(measureFirstLine(tableBlock), { top: 300, height: 36 })
    assert.deepEqual(computeSideMenuOffset({ blockEl: tableBlock, menuHeight: 24 }), {
      mainAxis: 30,
      crossAxis: 6,
    })

    // Media without caption/file row anchors at top + 12px
    const wrapper = new MockElement({
      classes: ["bn-file-block-content-wrapper"],
      rect: { left: 100, top: 400, width: 320, height: 200 },
      doc,
    })
    const imageContent = new MockElement({
      classes: ["bn-block-content"],
      attrs: { "data-content-type": "image", "data-file-block": "" },
      children: [wrapper],
      doc,
    })
    const imageBlock = new MockElement({
      classes: ["bn-block"],
      rect: { left: 100, top: 400, width: 320, height: 200 },
      children: [imageContent],
      doc,
    })
    assert.deepEqual(measureFirstLine(imageBlock), { top: 412, height: 0 })

    // Media with caption aligns on the caption row
    const caption = new MockElement({
      classes: ["bn-file-caption"],
      rect: { left: 100, top: 610, width: 200, height: 20 },
      doc,
    })
    const fileContent = new MockElement({
      classes: ["bn-block-content"],
      attrs: { "data-content-type": "file" },
      children: [caption],
      doc,
    })
    assert.deepEqual(measureFirstLine(fileContent), { top: 610, height: 20 })
  })
})

test("first-line positioning reuses the anchor and only measures glyphs for a missing line box", () => {
  withMockDom(() => {
    const { doc, editorRoot } = createMockDoc({ "--one-side-offset": "7px" })
    let ranges = 0
    let rootStyleReads = 0
    const { createRange } = doc
    doc.createRange = () => { ranges++; return createRange() }
    const { getComputedStyle } = doc.defaultView
    doc.defaultView.innerWidth = 1200
    doc.defaultView.getComputedStyle = element => {
      if (element === editorRoot) rootStyleReads++
      return getComputedStyle(element)
    }
    const inline = new MockElement({
      doc, classes: ["bn-inline-content"], style: { lineHeight: "28px" },
      rect: { top: 100, left: 180, width: 300, height: 56 },
      clientRects: [{ top: 104, width: 200, height: 17 }],
    })
    const block = new MockElement({
      doc, classes: ["bn-block-content"], children: [inline],
      rect: { top: 100, left: 180, width: 300, height: 56 },
    })
    block.closestSelectorMap.set(".one-editor", editorRoot)
    const fixedRect = block.getBoundingClientRect()
    block.getBoundingClientRect = () => assert.fail("anchor was already measured")
    const pos = createFirstLineMiddleware().fn({
      x: 138, y: 100, placement: "left-start", fixedRect,
      elements: { reference: block, floating: new MockElement({ doc }) },
      rects: { reference: fixedRect, floating: { width: 42, height: 24 } },
    })
    assert.deepEqual(pos, { x: 131, y: 102 })
    assert.equal(rootStyleReads, 1)
    assert.equal(ranges, 0)
    inline._style.lineHeight = "normal"
    assert.deepEqual(measureFirstLine(block), { top: 100, height: 17 })
    assert.equal(ranges, 1)
    inline._style.lineHeight = "28px"
    inline._rect.height = 0
    assert.deepEqual(measureFirstLine(block), { top: 104, height: 28 })
    assert.equal(ranges, 2)
  })
})

test("readCssPx and createFirstLineMiddleware adjust x and y cleanly in LTR and RTL", () => {
  withMockDom(() => {
    const { doc, editorRoot } = createMockDoc({
      "--one-side-offset": "8px",
      "--one-side-table-offset": "24px",
    })
    assert.equal(readCssPx(editorRoot, "--one-side-offset", 6), 8)
    assert.equal(readCssPx(editorRoot, "--missing", 12), 12)

    const ic = new MockElement({
      classes: ["bn-inline-content"],
      rect: { left: 200, top: 120, width: 300, height: 26 },
      style: { lineHeight: "26px" },
      doc,
    })
    const blockContent = new MockElement({
      classes: ["bn-block-content"],
      attrs: { "data-content-type": "paragraph" },
      children: [ic],
      doc,
    })
    const block = new MockElement({
      classes: ["bn-block"],
      rect: { left: 200, top: 100, width: 300, height: 46 },
      children: [blockContent],
      doc,
    })
    block.closestSelectorMap.set(".one-editor", editorRoot)

    const mw = createFirstLineMiddleware()
    assert.equal(mw.name, "oneFirstLine")

    const ltr = mw.fn({
      x: 158,
      y: 100,
      placement: "left-start",
      elements: { reference: block, floating: new MockElement({ rect: { left: 0, top: 0, width: 42, height: 24 }, doc }) },
      rects: { reference: { x: 200, y: 100, width: 300, height: 46 }, floating: { width: 42, height: 24 } },
    })
    assert.deepEqual(ltr, { x: 150, y: 121 })

    const rtl = mw.fn({
      x: 500,
      y: 100,
      placement: "right-start",
      elements: {
        reference: { getBoundingClientRect: () => block.getBoundingClientRect(), contextElement: block },
        floating: new MockElement({ rect: { left: 0, top: 0, width: 42, height: 24 }, doc }),
      },
      rects: { reference: { x: 200, y: 100, width: 300, height: 46 }, floating: { width: 42, height: 24 } },
    })
    assert.deepEqual(rtl, { x: 508, y: 121 })

    // When positioned inside a centered container (`offsetParent`), Floating UI supplies
    // container-relative coordinates (`rects.reference.x = 0`, negative `x`). Clamping must use
    // viewport coordinates so the side menu stays in the left gutter instead of jumping to `+4px`.
    const nestedLtr = mw.fn({
      x: -42,
      y: 100,
      placement: "left-start",
      elements: { reference: block, floating: new MockElement({ rect: { left: 0, top: 0, width: 42, height: 24 }, doc }) },
      rects: { reference: { x: 0, y: 100, width: 300, height: 46 }, floating: { width: 42, height: 24 } },
    })
    assert.deepEqual(nestedLtr, { x: -50, y: 121 })
  })
})

test("block-controls source and pkg:block-handles CSS section uphold all accessibility and motion contracts", async () => {
  const src = await readFile(new URL("../src/block-controls.tsx", import.meta.url), "utf8")
  const css = await readFile(new URL("../src/editor.css", import.meta.url), "utf8")

  // Zero deprecated/disallowed imports
  assert.doesNotMatch(src, /from\s+["']react-icons/)
  assert.doesNotMatch(src, /from\s+["']@floating-ui/)
  assert.match(src, /from\s+["']@phil8-li\/open-icon-library\/react["']/)
  assert.match(src, /GripVerticalIcon/)
  assert.match(src, /TOOLTIP_DELAY_MS\s*=\s*500/)
  assert.match(src, /POINTER_REVEAL_DISTANCE_PX\s*=\s*4/)
  assert.match(src, /aria-label="Add block below"/)
  assert.match(src, /aria-label="Block actions"/)
  assert.match(src, /BLOCK_MENU_PLACEMENT\s*=\s*"bottom-start"/)

  const pkgBlock = css.match(/\/\* === pkg:block-handles ===[\s\S]*?\/\* === end pkg:block-handles === \*\//)?.[0]
  assert.ok(pkgBlock, "pkg:block-handles section must exist in src/editor.css")
  assert.doesNotMatch(pkgBlock, /transition(-property)?\s*:\s*[^;]*\ball\b/)
  assert.match(pkgBlock, /@media\s*\(pointer:\s*coarse\)/)
  assert.match(pkgBlock, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(pkgBlock, /@media\s*\(forced-colors:\s*active\)/)
  assert.match(pkgBlock, /--one-side-table-offset:\s*24px/)
  assert.match(pkgBlock, /--one-disabled-opacity/)
})
