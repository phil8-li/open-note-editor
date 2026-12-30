// The samples of the documentation that need a page, in a real browser, as they are printed.
import assert from "node:assert/strict"
import { after, afterEach, before, test } from "node:test"
import { sample } from "../doc-samples.mjs"
import { openHost } from "./page.mjs"

const PAGE = `
import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { openNote } from "./dist/engine/index.js"
import { createNoteProposal, extendNoteProposal, finishNoteProposal } from "./dist/engine/index.js"
import { createNoteAuthority } from "./dist/sync.js"
import { Notes } from "sample:notes.tsx"
import { ReviewedNote } from "sample:reviewed-note.tsx"
import { noteStorage } from "sample:storage.ts"
import { SyncedNote } from "sample:synced-note.tsx"

let root
const host = window.host = { errors: [], pause: ms => new Promise(done => setTimeout(done, ms)) }
addEventListener("error", event => host.errors.push(String(event.message)))
addEventListener("unhandledrejection", event => host.errors.push(String(event.reason?.message ?? event.reason)))
const show = async element => {
  root?.unmount()
  root = createRoot(document.getElementById("root"), { onUncaughtError: error => host.errors.push(error.message) })
  root.render(element)
  for (let i = 0; i < 200 && !document.querySelector(".bn-editor [data-content-type]"); i++) await host.pause(25)
  await host.pause(200)
}
host.until = async check => { for (let i = 0; i < 200 && !check(); i++) await host.pause(25); return check() }
host.text = () => [...document.querySelectorAll(".bn-editor .bn-inline-content")].map(line => line.textContent).filter(Boolean)
host.press = label => [...document.querySelectorAll("button")].find(button => button.textContent.trim() === label).click()
host.caretAtEnd = text => {
  const line = [...document.querySelectorAll(".bn-editor .bn-inline-content")].find(line => line.textContent.includes(text)), range = document.createRange()
  document.querySelector(".bn-editor").focus()
  range.selectNodeContents(line); range.collapse(false)
  getSelection().removeAllRanges(); getSelection().addRange(range)
}

host.notes = () => show(createElement(Notes))
host.review = () => {
  const { doc } = openNote([{ id: "plan", type: "paragraph", content: "We ship on Friday." }])
  const insert = [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "Tell the team." }] }]
  const proposal = finishNoteProposal(extendNoteProposal(createNoteProposal({ id: "p1", author: { kind: "agent", id: "a" } }), doc, insert))
  host.saved ??= { blocks: [{ id: "plan", type: "paragraph", content: "We ship on Friday." }], applied: [] }
  return show(createElement(ReviewedNote, { noteId: "plan", saved: host.saved, onSave: note => { host.saved = JSON.parse(JSON.stringify(note)) }, proposal }))
}

const server = createNoteAuthority({ doc: openNote([{ id: "a", type: "paragraph", content: "Milk" }, { id: "b", type: "paragraph", content: "Eggs" }]).doc })
const reach = call => (...args) => host.down ? Promise.reject(new Error("no network")) : call(...args)
const net = { storage: await noteStorage(), fetchNote: reach(async () => ({ version: server.version, doc: server.doc.toJSON() })), transport: { pull: reach(server.pull), push: reach(server.push) } }
host.synced = () => show(createElement(SyncedNote, { noteId: "list", host: net }))
host.slow = () => {
  const { get } = net.storage, storage = { ...net.storage, get: async key => { await host.pause(300); return get(key) } }
  return show(createElement(SyncedNote, { noteId: "slow", host: { ...net, storage } }))
}
host.serverText = () => server.doc.textBetween(0, server.doc.content.size, " | ")
host.status = () => document.querySelector("[role=status]").textContent.trim()
host.removeOnServer = async id => {
  let at = -1
  server.doc.descendants((node, pos) => { if (node.type.name === "blockContainer" && node.attrs.id === id) at = pos })
  await server.push({ clientId: "phone", seq: 1, version: server.version, steps: [{ stepType: "replace", from: at, to: at + server.doc.nodeAt(at).nodeSize }] })
}
window.takeBack = at => server.push({ clientId: "undo", seq: 1, version: server.version, steps: [{ stepType: "replace", from: at, to: at + 6 }] })
host.ready = true
`

let page
before(async () => {
  page = await openHost(PAGE, {
    "sample:notes.tsx": sample("README.md", "export function Notes()"),
    "sample:reviewed-note.tsx": sample("docs/ENGINE.md", "export function ReviewedNote"),
    "sample:storage.ts": sample("docs/SYNC.md", "export async function noteStorage"),
    "sample:synced-note.tsx": sample("docs/SYNC.md", "export function SyncedNote"),
  })
})
after(() => page?.close())
afterEach(async () => assert.deepEqual(await page.run(() => host.errors.splice(0)), [], "the page reported an error"))

test("the first sample of the README saves a note and opens it again", async () => {
  await page.run(() => host.notes())
  await page.run(() => host.caretAtEnd("What should"))
  await page.type(" Test the undo.")
  assert.ok(await page.run(() => host.until(() => localStorage.getItem("workshop")?.includes("Test the undo."))))
  await page.run(() => host.notes())
  assert.deepEqual(await page.run(() => host.text()), ["Questions", "What should we test next? Test the undo."])
})

test("the first sample of the README falls back when localStorage holds invalid or non-array data", async () => {
  try {
    for (const bad of ["{broken json", '{"not":"an array"}']) {
      await page.run(value => {
        localStorage.removeItem("workshop.recovery")
        localStorage.setItem("workshop", value)
        return host.notes()
      }, bad)
      assert.deepEqual(await page.run(() => host.text()), ["Questions", "What should we test next?"])
      await page.run(() => host.caretAtEnd("What should"))
      await page.type(" Recovered.")
      assert.ok(await page.run(() => host.until(() => localStorage.getItem("workshop.recovery")?.includes("Recovered."))))
      assert.equal(await page.run(() => localStorage.getItem("workshop")), bad)
      await page.run(() => host.notes())
      assert.deepEqual(await page.run(() => host.text()), ["Questions", "What should we test next? Recovered."])
    }
  } finally {
    await page.run(() => { localStorage.removeItem("workshop"); localStorage.removeItem("workshop.recovery") })
  }
})

test("the first sample of the README keeps editing when localStorage.setItem throws QuotaExceededError", async () => {
  await page.run(() => {
    localStorage.removeItem("workshop")
    return host.notes()
  })
  try {
    await page.run(() => {
      window.__origSetItem = Storage.prototype.setItem
      window.__quotaAttempts = 0
      Storage.prototype.setItem = function (key, value) {
        if (key === "workshop") {
          window.__quotaAttempts++
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError")
        }
        return window.__origSetItem.call(this, key, value)
      }
      host.caretAtEnd("What should")
    })
    await page.type(" Still here.")
    assert.ok(await page.run(() => host.until(() => window.__quotaAttempts > 0)), "expected onChange to attempt localStorage.setItem")
    assert.deepEqual(await page.run(() => host.text()), ["Questions", "What should we test next? Still here."])
    assert.ok(await page.run(() => host.until(() => document.body.textContent.includes("Changes not saved"))))
    await page.type(" Again.")
    assert.deepEqual(await page.run(() => host.text()), ["Questions", "What should we test next? Still here. Again."])
  } finally {
    await page.run(() => {
      if (window.__origSetItem) Storage.prototype.setItem = window.__origSetItem
      delete window.__origSetItem
      delete window.__quotaAttempts
      localStorage.removeItem("workshop")
    })
  }
})

test("the review sample accepts a proposal once", async () => {
  await page.run(() => host.review())
  const texts = await page.run(async () => {
    host.press("Accept the changes"); await host.pause(100)
    host.press("Accept the changes"); await host.pause(100)
    return host.text()
  })
  assert.deepEqual(texts, ["We ship on Friday.", "Tell the team."])
  // The person takes the change back and loads the page again. The saved list still knows the change.
  await page.run(async () => { host.saved.blocks = host.saved.blocks.filter(block => block.id === "plan"); await host.review(); host.press("Accept the changes"); await host.pause(100) })
  assert.deepEqual(await page.run(() => host.text()), ["We ship on Friday."])
})

test("the sync sample takes no word while the note still loads, so none is lost", async () => {
  await page.run(() => { void host.slow() })
  // A person who types at once, before and after the note is there.
  const writes = await page.run(async () => {
    for (let i = 0; i < 400 && !document.querySelector(".bn-editor"); i++) await host.pause(10)
    return document.querySelector(".bn-editor").isContentEditable
  })
  assert.equal(writes, false)
  for (const letter of "early") await page.type(letter)
  assert.ok(await page.run(() => host.until(() => document.querySelector(".bn-editor").isContentEditable && host.text().length)))
  assert.deepEqual(await page.run(() => host.text()), ["Milk", "Eggs"])
  await page.run(() => host.caretAtEnd("Milk"))
  await page.type(" today")
  assert.ok(await page.run(() => host.until(() => host.serverText().includes("Milk today"))))
  // The next test starts with the first note.
  await page.run(async () => { const at = "Milk".length + 3; await host.pause(100); await window.takeBack(at) })
})

test("the sync sample keeps offline words over a restart, and gives back the text that lost its place", async () => {
  await page.run(() => host.synced())
  assert.ok(await page.run(() => host.until(() => host.status() === "synced")))
  await page.run(() => { host.down = true; host.caretAtEnd("Eggs") })
  await page.type(" and jam")
  assert.ok(await page.run(() => host.until(() => host.status().startsWith("offline") && !host.status().includes("not saved"))))
  // The page opens again without a network, and someone else removes the block in the meantime.
  await page.run(() => host.synced())
  assert.deepEqual(await page.run(() => host.text()), ["Milk", "Eggs and jam"])
  await page.run(async () => { await host.removeOnServer("b"); host.down = false; dispatchEvent(new Event("online")) })
  assert.ok(await page.run(() => host.until(() => document.getElementById("root").textContent.includes("no place any more: and jam"))))
  await page.run(() => host.press("Put back"))
  assert.ok(await page.run(() => host.until(() => host.serverText().includes("and jam"))))
  assert.deepEqual(await page.run(() => host.text().map(text => text.trim())), ["Milk", "and jam"])
})
