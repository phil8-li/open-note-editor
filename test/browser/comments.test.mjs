import assert from "node:assert/strict"
import test from "node:test"
import { openHost } from "./page.mjs"

const sample = `
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "@phil8-li/open-note-editor/style.css"
import "@phil8-li/open-note-editor/comments.css"
import { createRoot } from "react-dom/client"
import { useState } from "react"
import { TextSelection } from "@tiptap/pm/state"
import { undoDepth, undo } from "@tiptap/pm/history"
import { NoteEditor } from "@phil8-li/open-note-editor"
import { NoteEditorSurface, useCreateNoteEditor } from "@phil8-li/open-note-editor/react"
import { createNoteComments, NoteComments } from "@phil8-li/open-note-editor/comments"

const controller = createNoteComments()
const host = window.host = { controller, errors: [], ready: false, reject: true }
window.addEventListener("error", e => host.errors.push(e.message))
const extensions = [controller.extension]
const initialBlocks = [{ id: "p", type: "paragraph", content: "Plan tomorrow" }]
const author = { id: "lin", name: "林雨", kind: "person" }
function Hosted() {
  const editor = useCreateNoteEditor({ extensions, initialContent: initialBlocks })
  return <NoteEditorSurface editor={editor} editable={false} />
}
function App() {
  const [threads, set] = useState([])
  const [margin, setMargin] = useState(null)
  const [hosted, change] = useState(false)
  host.change = change
  host.threads = threads
  const entry = draft => ({ ...draft, id: String(host.next++), author, createdAt: new Date().toISOString(), canDelete: !!threads.length })
  return <div style={{ paddingTop: 90 }}>
    <button id="comment" onMouseDown={e => e.preventDefault()} onClick={controller.start}>Comment</button>
    <aside ref={setMargin} style={{ float: "right", width: hosted ? 0 : 340 }}/>
    <div style={{ width: 400 }}>{hosted ? <Hosted /> :
      <NoteEditor noteId="sample" extensions={extensions} initialBlocks={initialBlocks} />}</div>
    <NoteComments controller={controller} threads={threads} margin={margin}
      mentions={[author, { id: "helper", name: "Assistant", kind: "assistant" }]}
      capabilities={{ comment: true, resolve: true, delete: !hosted }} delete={entry => { host.deleted = entry.id }}
      create={(range, draft) => {
        if (host.reject) { host.reject = false; return Promise.reject(new Error("Offline")) }
        const id = String(host.next++)
        set([...threads, { id, range, resolved: false, comments: [entry(draft)] }])
        return id
      }}
      reply={(id, draft) => set(threads.map(t => t.id === id ? { ...t, comments: [...t.comments, entry(draft)] } : t))}
      resolve={id => set(threads.map(t => t.id === id ? { ...t, resolved: true } : t))} />
  </div>
}
host.next = 1
host.select = (edit = false, from = 3, to = 7) => {
  const view = controller.view
  if (!view.editable) { view.dom.tabIndex = 0; view.dom.focus() }
  view.focus()
  if (edit) view.dispatch(view.state.tr.insertText("!", 16))
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)))
  host.doc = view.state.doc
  host.depth = undoDepth(view.state)
}
host.check = () => {
  const view = controller.view
  const before = { same: view.state.doc === host.doc, depth: undoDepth(view.state), original: host.depth }
  undo(view.state, tr => view.dispatch(tr))
  return { ...before, undone: view.state.doc.textContent }
}
createRoot(document.getElementById("root")).render(<App />)
controller.subscribe(() => { if (controller.view) host.ready = true })
`

test("select, comment, retry, mention, reply and resolve leave document and undo intact in both hosts", async t => {
  const page = await openHost('import "sample:comments.tsx"', { "sample:comments.tsx": sample })
  t.after(page.close)
  const tick = () => page.run(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
  const key = async (key, modifiers = 0) => {
    const windowsVirtualKeyCode = { m: 77, ArrowDown: 40, Enter: 13, Tab: 9, Escape: 27 }[key]
    const event = { key, code: key === "m" ? "KeyM" : key, modifiers, windowsVirtualKeyCode }
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...(key === "Enter" && { text: "\r" }) })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event })
    await tick()
  }
  await tick()
  await page.run(() => { host.select(true); document.getElementById("comment").click() })
  await tick()
  assert.deepEqual(await page.run(() => [document.activeElement.placeholder,
    document.querySelector(".one-comment-highlight.is-active")?.textContent]), ["Comment", "Plan"])
  await page.run(() => { host.select(false, 8, 16); host.controller.start() })
  await tick()
  assert.equal(await page.run(() => host.controller.getSnapshot().draft.range.quote), "tomorrow")
  await page.type("unfinished")
  await page.run(() => { host.select(); host.controller.start() })
  await tick()
  assert.deepEqual(await page.run(() => [document.activeElement.value, host.controller.getSnapshot().draft.range.quote]),
    ["unfinished", "tomorrow"])
  await key("Escape")
  await page.run(() => { host.select(); host.controller.start() })
  await tick()
  await page.type("明天")
  await page.run(() => {
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...init }))
    }
  })
  assert.equal(await page.run(() => host.reject), true)
  await key("Enter")
  assert.equal(await page.run(() => document.querySelector(".one-comment-card textarea").value), "明天")
  await page.run(() => document.querySelector('[role="alert"] button').click())
  await tick()
  assert.equal(await page.run(() => document.activeElement.placeholder), "Reply to 林雨")
  await page.run(() => document.querySelector('[aria-label="More actions"]').click())
  await tick()
  assert.equal(await page.run(() => document.querySelector(".one-comment-delete") === null), true)
  await key("Escape")
  await page.run(() => document.querySelector(".one-comment-field textarea").focus())
  await page.type("@ass")
  await key("Tab")
  assert.match(await page.run(() => document.querySelector(".one-comment-composer").innerText), /answer here/)
  await page.type("Review")
  await key("Enter")
  assert.deepEqual(await page.run(() => [host.threads[0].range.quote, host.threads[0].comments.length,
    document.querySelector(".one-comment-mention").textContent]), ["Plan", 2, "@Assistant"])
  assert.ok(await page.run(() => Math.abs(document.querySelector(".one-comment-card").getBoundingClientRect().top -
    host.controller.view.coordsAtPos(3).top) < 1))
  // From Reply, reverse tab through the two entry menus to Resolve.
  for (let i = 0; i < 3; i++) await key("Tab", 8)
  assert.equal(await page.run(() => document.activeElement.getAttribute("aria-label")), "Resolve")
  await key("Enter")
  await tick()
  assert.equal(await page.run(() => host.threads[0].resolved), true)
  assert.deepEqual(await page.run(() => host.check()), { same: true, depth: 1, original: 1, undone: "Plan tomorrow" })

  await page.run(() => host.change(true))
  await tick()
  await page.run(() => host.select())
  await key("m", 3)
  assert.equal(await page.run(() => document.activeElement.placeholder), "Comment")
  await page.type("@林")
  await key("ArrowDown")
  await key("Enter")
  assert.equal(await page.run(() => document.activeElement.value), "@林雨 ")
  await key("Enter")
  assert.equal(await page.run(() => document.querySelector(".one-comment-layer").dataset.layout), "popover")
  await key("Escape")
  assert.deepEqual(await page.run(() => {
    const { selection, doc } = host.controller.view.state
    return [doc.textBetween(selection.from, selection.to), host.threads.length, host.errors]
  }), ["Plan", 2, []])
  await page.run(() => host.select(false, 5, 5))
  await key("m", 3)
  assert.equal(await page.run(() => document.activeElement.placeholder), "Reply to 林雨")
  await page.run(() => document.querySelector('[data-open] [aria-label="More actions"]').click())
  await tick()
  await page.run(() => document.querySelector(".one-comment-delete").click())
  await tick()
  assert.equal(await page.run(() => host.deleted === host.threads[1].comments[0].id), true)
  await key("Escape")
  const point = await page.run(() => {
    const rect = document.querySelector(".one-comment-highlight").getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })
  for (const type of ["mousePressed", "mouseReleased"]) {
    await page.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 })
  }
  await tick()
  assert.equal(await page.run(() => document.activeElement.placeholder), "Reply to 林雨")
  await page.run(() => {
    for (const [key, value] of Object.entries({ width: 260, height: 150, offsetLeft: 42, offsetTop: 68 })) {
      Object.defineProperty(visualViewport, key, { configurable: true, value })
    }
    visualViewport.dispatchEvent(new Event("resize"))
  })
  await tick()
  assert.ok(await page.run(() => {
    const card = document.querySelector("[data-open] .one-comment-card")
    const box = card.getBoundingClientRect()
    return box.left >= 50 && box.right <= 294 && box.top >= 76 && box.bottom <= 210 &&
      getComputedStyle(card).overflowY === "auto"
  }))
})

test("demo retains mapped ranges across notes, refuses stale Replace and undoes one suggestion", async t => {
  const page = await openHost('import "sample:demo-comments.tsx"', { "sample:demo-comments.tsx": `
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "@phil8-li/open-note-editor/style.css"
import { createRoot } from "react-dom/client"
import { useState } from "react"
import { undo } from "@tiptap/pm/history"
import { NoteEditor } from "@phil8-li/open-note-editor"
import { createNoteComments } from "@phil8-li/open-note-editor/comments"
import { noteBlocks } from "@phil8-li/open-note-editor/engine"
import { DemoComments } from "./examples/demo-comments.tsx"
import "./examples/demo.css"

const controller = createNoteComments()
const extensions = [controller.extension]
const initialBlocks = [
  { id: "ed-p1", type: "paragraph", content: "“The eye tracks horizontal rhythm before decoding." },
  { id: "ed-h3", type: "paragraph", content: "Open questions" },
]
const host = window.host = { controller, ready: false, undo: () => {
  const view = controller.view
  undo(view.state, tr => view.dispatch(tr))
} }
function App() {
  const [note, setNote] = useState("editorial-essay")
  host.switch = id => {
    if (note === "editorial-essay") host.saved = noteBlocks(controller.view.state.doc)
    setNote(id)
  }
  return <>
    <NoteEditor noteId={note} extensions={extensions}
      initialBlocks={note === "other" ? [{ id: "other", type: "paragraph", content: "Other note" }] : host.saved ?? initialBlocks} />
    <DemoComments controller={controller} noteId={note} />
  </>
}
controller.subscribe(() => { if (controller.getSnapshot()?.anchors.size) host.ready = true })
createRoot(document.getElementById("root")).render(<App />)
` })
  t.after(page.close)
  const tick = () => page.run(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
  await tick()
  await page.run(() => host.controller.activate("questions"))
  await tick()
  assert.match(await page.run(() => document.querySelector("[data-open]").innerText), /Try again/)
  // Add an identical quote at the old offset. Reopening from the seed would select the wrong one.
  await page.run(() => {
    const view = host.controller.view
    view.dispatch(view.state.tr.insertText("horizontal rhythm or ", 19))
    host.switch("other")
  })
  await tick()
  assert.equal(await page.run(() => host.controller.view.state.doc.textContent), "Other note")
  await page.run(() => host.switch("editorial-essay"))
  await tick()
  assert.equal(await page.run(() => host.controller.getSnapshot().anchors.get("rhythm").from), 40)
  await page.run(() => host.controller.activate("rhythm"))
  await tick()
  const before = await page.run(() => {
    const view = host.controller.view
    const text = view.state.doc.textContent
    document.querySelector("[data-open] .one-comment-tools button").click()
    return text
  })
  await tick()
  assert.equal(await page.run(() => host.controller.view.state.doc.textContent),
    before.replace("or horizontal rhythm", "or the spacing between words"))
  await page.run(() => host.undo())
  await tick()
  assert.equal(await page.run(() => host.controller.view.state.doc.textContent), before)
  await page.run(() => {
    const view = host.controller.view
    view.dispatch(view.state.tr.insertText("!", 42))
  })
  await tick()
  assert.equal(await page.run(() => document.querySelector("[data-open] .one-comment-tools button").disabled), true)
})
