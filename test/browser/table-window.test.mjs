// Exercise the real NoteEditor, BlockNote copy handler, native IME and ProseMirror history.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { openHost } from "./page.mjs"

async function exercise(page, windowing) {
  const on = windowing === "auto"
  const opened = await page.run(async windowing => {
    scrollTo(0, 0)
    await host.mount({ initialBlocks: host.tableNote(10000), windowing })
    const view = host.view(), table = view.dom.querySelector("table")
    host.original = view.state.doc
    host.mounted = () => Array.from(table.rows, (row, i) => row.cells.length ? i : -1).filter(i => i >= 0)
    host.widths = () => [...table.querySelectorAll("col")].map(col => col.getBoundingClientRect().width)
    host.covered = () => {
      const { left } = table.getBoundingClientRect()
      return document.elementFromPoint(left + 40, innerHeight / 2)?.closest("td")?.textContent
    }
    return { rows: view.state.doc.nodeAt(2).childCount, mounted: host.mounted().length, widths: host.widths(), visible: host.covered() }
  }, windowing)
  assert.equal(opened.rows, 10000)
  assert.ok(on ? opened.mounted >= 10 && opened.mounted < 300 : opened.mounted === 10000, JSON.stringify(opened))
  assert.deepEqual(opened.widths, [200, 180])
  assert.match(opened.visible, /^Row /)
  const scrolled = await page.run(async () => {
    const focused = host.focusCell(10)
    scrollTo(0, document.documentElement.scrollHeight / 2)
    await host.pause(350)
    return { row: host.covered(), widths: host.widths(), mounted: host.mounted().length, kept: document.activeElement === focused }
  })
  assert.match(scrolled.row, /^Row [45]\d{3}$/)
  assert.deepEqual(scrolled.widths, opened.widths)
  assert.ok(scrolled.kept, "a focused cell outside of the viewport and caret stays mounted")
  if (on) assert.ok(scrolled.mounted < 300)

  const copies = []
  for (const cells of [false, true]) {
    const selected = await page.run(cells => {
      host.tableSelection(7100, 7400, cells)
      const view = host.view(), rows = host.mounted()
      // Read the real copy event after the editor has written all clipboard flavors.
      host.copied = null
      addEventListener("copy", event => {
        host.copied = Object.fromEntries([...event.clipboardData.types].map(type => [type, event.clipboardData.getData(type)]))
      }, { once: true })
      return {
        selection: view.state.selection.toJSON(), mounted: rows.length,
        ends: rows.includes(7100) && rows.includes(7400), middle: rows.includes(7250),
        painted: [7100, 7400].every(i => view.dom.querySelector("table").rows[i].querySelector(".selectedCell")),
      }
    }, cells)
    assert.equal(selected.selection.type, cells ? "cell" : "text")
    assert.ok(selected.ends, "both ends must be mounted before dispatch returns")
    assert.equal(selected.middle, !on)
    if (on) assert.ok(selected.mounted < 300)
    if (cells) assert.ok(selected.painted)
    // Let the lazy formatting toolbar finish its entrance before switching selection types.
    else await page.run(() => host.pause(350))
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "c", modifiers: 2, windowsVirtualKeyCode: 67, commands: ["Copy"] })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "c", modifiers: 2, windowsVirtualKeyCode: 67 })
    const data = await page.run(() => host.copied)
    assert.deepEqual(Object.keys(data).sort(), ["blocknote/html", "text/html", "text/plain"])
    assert.match(data["blocknote/html"], /Row 7250/)
    // BlockNote represents a rectangular selection as a table in all three formats.
    if (cells) for (const value of Object.values(data)) {
      assert.deepEqual(value.match(/Row \d+/g), Array.from({ length: 301 }, (_, i) => `Row ${7100 + i}`))
    }
    copies.push({ selection: selected.selection, digest: createHash("sha256").update(JSON.stringify(data)).digest("hex") })
  }

  const caret = await page.run(async () => {
    host.tableSelection(9100)
    await host.pause(350)
    const view = host.view()
    host.events = []
    host.settling = false
    // A second scroll signal must not cut short the DOM read after compositionend.
    view.dom.addEventListener("compositionend", () => {
      const rows = host.mounted().join()
      dispatchEvent(new Event("scroll"))
      setTimeout(() => { host.settling = rows === host.mounted().join() }, 20)
    }, { once: true })
    for (const type of ["compositionstart", "compositionupdate", "compositionend"]) {
      view.dom.addEventListener(type, event => host.events.push([event.type, event.data]))
    }
    return { selection: view.state.selection.toJSON(), text: getSelection().anchorNode.textContent }
  })
  assert.equal(caret.text, "Row 9100")
  await page.compose("n")
  await page.compose("ni")
  const composing = await page.run(async () => {
    const rows = host.mounted().join(), anchor = getSelection().anchorNode
    scrollTo(0, document.documentElement.scrollHeight / 4)
    await host.pause(180)
    return { active: host.view().composing, frozen: rows === host.mounted().join(), kept: getSelection().anchorNode === anchor, text: anchor.textContent }
  })
  assert.deepEqual(composing, { active: true, frozen: true, kept: true, text: "niRow 9100" })
  await page.type("\u4f60")
  const history = await page.run(async () => {
    await host.pause(350)
    const view = host.view(), typed = view.state.doc
    const snapshot = () => ({ selection: view.state.selection.toJSON(), text: view.state.doc.nodeAt(2).child(9100).firstChild.textContent })
    const after = snapshot()
    // Remove the edited row from both the viewport and the caret range before undoing.
    host.tableSelection(10)
    await host.pause(350)
    const hidden = !host.mounted().includes(9100)
    host.undo()
    const undone = snapshot(), original = view.state.doc.eq(host.original)
    host.redo()
    return { hidden, events: host.events, settling: host.settling, composing: view.composing, after, undone, original, redone: snapshot(), restored: view.state.doc.eq(typed), errors: host.errors }
  })
  assert.deepEqual(history.errors, [])
  assert.equal(history.hidden, on)
  assert.ok(!history.composing && history.original && history.restored)
  assert.ok(history.settling, "the viewport must remain frozen until the composed word is read")
  assert.equal(history.events[0][0], "compositionstart")
  assert.ok(history.events.some(([type, text]) => type === "compositionupdate" && text === "ni"))
  assert.deepEqual(history.events.at(-1), ["compositionend", "\u4f60"])
  assert.equal(history.after.text, "\u4f60Row 9100")
  assert.equal(history.undone.text, "Row 9100")
  assert.equal(history.redone.text, history.after.text)
  return { copies, caret, events: history.events, after: history.after, undone: history.undone, redone: history.redone }
}

test("10,000 table rows: windowing preserves both selection types, clipboard bytes, IME and undo/redo", async () => {
  const page = await openHost(undefined, {}, 300_000)
  try {
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true })
    const windowed = await exercise(page, "auto")
    assert.deepEqual(windowed, await exercise(page, "off"))

    // A jump to the end must survive replacing estimated heights with much taller wrapped rows.
    const end = await page.run(async () => {
      const initialBlocks = host.tableNote(2200), { content } = initialBlocks[0]
      delete content.columnWidths
      for (const row of content.rows.slice(1100)) row.cells[1] = "Several lines of text. ".repeat(6)
      await host.mount({ initialBlocks })
      const table = host.view().dom.querySelector("table")
      const widths = () => Array.from(table.querySelectorAll("col"), col => col.getBoundingClientRect().width)
      const frames = async n => { while (n--) await new Promise(done => requestAnimationFrame(done)) }
      const atEnd = () => Math.abs(document.documentElement.scrollHeight - innerHeight - scrollY) < 2
      const before = widths()
      scrollTo(0, document.documentElement.scrollHeight)
      await frames(8)
      const anchored = atEnd()
      let moved = false
      const onScroll = () => { moved = true }
      addEventListener("scroll", onScroll)
      await frames(8)
      removeEventListener("scroll", onScroll)
      const last = table.rows[2199], { top, bottom } = last.getBoundingClientRect()
      return {
        row: last.cells[0]?.textContent, visible: top < innerHeight && bottom > 0, settled: anchored && !moved && atEnd(),
        before, after: widths(), errors: host.errors,
      }
    })
    assert.deepEqual(end.errors, [])
    assert.equal(end.row, "Row 2199")
    assert.ok(end.visible && end.settled)
    assert.equal(end.before.length, 2)
    assert.deepEqual(end.after, end.before)
  } finally { await page.close() }
})
