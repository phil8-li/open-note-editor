import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { history, redo, undo, undoDepth } from "@tiptap/pm/history"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { CellSelection, TableMap } from "@tiptap/pm/tables"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import { createTableWindowPlugin, TABLE_WINDOW_KEY } from "../dist/table-window.js"
import { blockToNodeLossless, noteBlocks } from "../dist/engine/document.js"
import { directBlocks, freshNoteState } from "../dist/note-state.js"

const { pmSchema: schema } = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
const { nodes } = schema
const cell = (text, rowspan = 1) => nodes.tableCell.create({ rowspan }, nodes.tableParagraph.create(null, schema.text(text)))
const row = i => nodes.tableRow.create(null, [cell(`Row ${i}`), cell(`Item ${i}`)])
const table = (count, make = row) => nodes.table.create(null, Array.from({ length: count }, (_, i) => make(i)))
const note = (...tables) => nodes.doc.create(null, nodes.blockGroup.create(null,
  tables.map((body, i) => nodes.blockContainer.create({ id: `t${i}` }, body))))
const start = (doc, windowed = true) => EditorState.create({ doc, plugins: windowed ? [history(), createTableWindowPlugin()] : [history()] })
const windows = state => TABLE_WINDOW_KEY.getState(state).tables
const mounted = (state, row, index = 0) => windows(state)[index].ranges.some(([first, last]) => first <= row && last >= row)
const scroll = (state, viewport, pos = 2) => state.apply(state.tr.setMeta(TABLE_WINDOW_KEY, { pos, viewport }).setMeta("addToHistory", false))
const at = (doc, row, col = 0) => {
  const map = TableMap.get(doc.nodeAt(2))
  return 3 + map.map[row * map.width + col]
}

test("10,000 rows: scrolling, text and cell selections, copying, editing and history match the full table", () => {
  const doc = note(table(10000))
  let on = start(doc), off = start(doc, false)
  const compare = () => {
    assert.ok(on.doc.eq(off.doc))
    assert.ok(on.selection.eq(off.selection))
    assert.ok(on.selection.content().eq(off.selection.content()))
    assert.equal(undoDepth(on), undoDepth(off))
    const { ranges } = windows(on)[0]
    assert.ok(ranges.reduce((sum, [a, b]) => sum + b - a + 1, 0) < 200)
  }
  const change = make => { on = on.apply(make(on)); off = off.apply(make(off)); compare() }
  on = scroll(on, [4200, 4250]); compare()
  assert.ok(mounted(on, 0) && mounted(on, 4200) && mounted(on, 4250) && !mounted(on, 4000))
  change(({ doc, tr }) => tr.setSelection(TextSelection.create(doc, at(doc, 9999) + 2, at(doc, 9000) + 3)))
  assert.ok(mounted(on, 9000) && mounted(on, 9999) && !mounted(on, 9500))
  change(({ doc, tr }) => tr.setSelection(CellSelection.create(doc, at(doc, 1100), at(doc, 1400, 1))))
  assert.ok(mounted(on, 1100) && mounted(on, 1400) && !mounted(on, 1250))
  const copied = on.selection.content().content
  assert.equal(copied.childCount, 301)
  assert.equal(copied.child(150).textContent, "Row 1250Item 1250")
  assert.equal(undoDepth(on), 0)
  change(({ doc, tr }) => tr.setSelection(TextSelection.create(doc, at(doc, 8000) + 2)))
  change(({ tr }) => tr.insertText("Added "))
  const edited = on.doc
  change(({ doc, tr }) => tr.setSelection(TextSelection.create(doc, at(doc, 0) + 2)))
  on = scroll(on, [2000, 2040]); compare()
  assert.ok(!mounted(on, 8000))
  for (const command of [undo, redo]) {
    assert.ok(command(on, tr => { on = on.apply(tr) }))
    assert.ok(command(off, tr => { off = off.apply(tr) }))
    compare()
    assert.ok(on.doc.eq(command === undo ? doc : edited))
  }
})

test("overlapping rowspans form one indivisible window group, including when entered from below", () => {
  // The first column spans 1300–1339 and the second 1320–1359. The last column is never merged.
  const grid = table(2200, i => {
    const cells = []
    for (const first of [1300, 1320]) if (i <= first || i >= first + 40) cells.push(cell(`Group ${first}`, i === first ? 40 : 1))
    return nodes.tableRow.create(null, [...cells, cell(`Row ${i}`)])
  })
  assert.equal(TableMap.get(grid).problems, null)
  let state = start(note(grid))
  for (const viewport of [[1290, 1301], [1358, 1380], [1325, 1330], [2000, 2020]]) {
    state = scroll(state, viewport)
    for (let i = 1300; i < 1360; i++) assert.equal(mounted(state, i), viewport[0] !== 2000, `row ${i}`)
  }
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at(state.doc, 1348, 2) + 2)))
  assert.ok(mounted(state, 1300) && mounted(state, 1359))
})

test("opening a nested table in row groups preserves headers, spans, widths, marks and unknown fields", () => {
  const rows = Array.from({ length: 151 }, (_, i) => ({ cells: [`Row ${i}`, "Description", "Price"] }))
  rows[11].cells = [{ type: "tableCell", props: { rowspan: 2 }, content: "Tools" }, "Hammer", "5"]
  rows[12].cells = ["Saw", "8"]
  rows[75].cells = [{ type: "tableCell", props: { colspan: 2 }, content: "Total" }, "13"]
  rows[150].cells[2] = [{ type: "text", text: "Final", styles: { bold: true, custom: 42 } }]
  const grid = {
    id: "grid", type: "table", props: { textColor: "green", category: "items" },
    content: { type: "tableContent", columnWidths: [100, 180, 120], headerRows: 2, headerCols: 1, rows },
  }
  const parent = { id: "parent", type: "paragraph", content: "Order", children: [grid] }
  assert.equal(directBlocks([parent]), undefined)
  const { doc } = freshNoteState(EditorState.create({ schema }), [parent])
  assert.ok(doc.firstChild.firstChild.eq(blockToNodeLossless(parent, schema)))
  const saved = noteBlocks(doc)[0].children[0]
  assert.equal(saved.type, "table")
  assert.equal(saved.props.category, "items")
  assert.equal(saved.content.rows[150].cells[2].content[0].styles.custom, 42)
})

test("each large table has its own viewport; short tables need none", () => {
  const first = table(2500), small = table(3), second = table(3000)
  let state = start(note(first, small, second))
  const pos = 2 + first.nodeSize + small.nodeSize + 4
  assert.deepEqual(windows(state).map(t => t.pos), [2, pos])
  state = scroll(scroll(state, [1000, 1050]), [2400, 2450], pos)
  assert.ok(mounted(state, 1000) && !mounted(state, 2400))
  assert.ok(mounted(state, 2400, 1) && !mounted(state, 1000, 1))
  state = state.apply(state.tr.replaceWith(2, 2 + first.nodeSize, small))
  assert.equal(windows(state).length, 1)
  assert.equal(state.doc.nodeAt(windows(state)[0].pos), second)
})

test("note edge shortcuts outside a windowed table keep the default behavior", () => {
  for (const rows of [2, 2100]) {
    const state = start(note(nodes.paragraph.create(null, schema.text("Outside")), table(rows)))
    const plugin = TABLE_WINDOW_KEY.get(state)
    for (const key of ["Home", "End", "ArrowUp", "ArrowDown"]) {
      assert.equal(plugin.props.handleKeyDown({ state, dispatch() {} }, { key, ctrlKey: false, metaKey: true }), false)
    }
  }
})
