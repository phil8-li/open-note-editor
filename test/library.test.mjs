import assert from "node:assert/strict"
import test from "node:test"
import { createElement as h } from "react"
import { renderToStaticMarkup as render } from "react-dom/server"
import { Folder, FolderRow, NoteCard, folderGeometry, folderLipY, folderMotion, folderFlightFrame, flightProgress } from "@phil8-li/open-note-editor/library"

const near = (a, b) => assert.ok(Math.abs(a - b) < 0.000001, `${a} vs ${b}`)

test("paper previews cap decorative sheets at three in both fixed poses", () => {
  for (const count of [-1, 0, 1, 2, 3, 12]) {
    const markup = render(h(FolderRow, {}, h(Folder, { name: "Reading", count, state: "open", action: h("button", {}, "Details") })))
    assert.match(markup, /data-slot="folder-row"/)
    assert.match(markup, /data-state="open"/)
    assert.match(markup, /class="ods-folder-art" aria-hidden="true"/)
    assert.equal(markup.match(/<i>/g)?.length ?? 0, Math.max(0, Math.min(3, count)) * 2)
    assert.equal(markup.match(/Reading/g).length, 1)
    assert.equal(markup.match(/<button/g).length, 1)
  }
})

test("a card has a label and useful empty state, even without a note or editor", () => {
  const blank = render(h(NoteCard, { title: "  ", excerpt: "\n" }))
  assert.match(blank, /Untitled/)
  assert.match(blank, /No content/)
  assert.doesNotMatch(blank, /button|draggable="true"/)
  const content = render(h(NoteCard, { excerpt: "First line", date: "Monday", thumbnail: h("span", {}, "Sketch") }))
  for (const part of ["Untitled", "First line", "Monday", "Sketch"]) assert.ok(content.includes(part))
  assert.doesNotMatch(content, /No content/)
})

test("folder hinge, fitted approach, quick-release docking and landing follow the projected lip", () => {
  assert.deepEqual(folderMotion, { hinge: 240, lift: 240, close: 180, flight: 320, receipt: 150, reveal: 250 })
  near(flightProgress(0), 0)
  near(flightProgress(1), 1)
  // At Bezier parameter .5, x = .3425 and y = .875.
  near(flightProgress(.3425), .875)
  for (const [geometry, width, open, final] of [[folderGeometry.desktop, 144, 44.167696, 78.083848], [folderGeometry.phone, 120, 37.199278, 65.599639], [folderGeometry.phone, 88, 37.199278, 65.599639]]) {
    const scale = width / geometry.width
    near(folderLipY(geometry), open)
    const source = { x: 20, y: 300, width: 200, height: 140 }
    const target = { x: 70, y: 85, width, height: geometry.height * scale }
    const lipY = (geometry.height - geometry.pocketHeight) * scale
    const sample = progress => folderFlightFrame({ progress, source, target, lipY })
    const raised = sample(.3), at = sample(.64)
    near(raised.degrees, -3)
    near(raised.y, (source.y + at.y) / 2 - Math.min(32, .24 * target.height))
    near(at.width, geometry.sheetWidth * scale)
    near(at.height, at.width * .7)
    near(at.y + at.height, target.y + lipY)
    near(at.x + at.width / 2, target.x + width / 2)
    assert.deepEqual(at.dock, { progress: .64, lipY })
    target.y -= 40
    for (const progress of [.82, 1]) {
      const end = folderFlightFrame({ progress, source, target, lipY: open * scale, dock: at.dock })
      near(end.y, target.y + (lipY - end.height) * (progress === 1 ? 0 : .75) + final * scale * (progress === 1 ? 1 : .25))
    }
    near(sample(1).y, target.y + final * scale)
  }
})
