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
import { commentRange, createNoteComments, NoteComments } from "@phil8-li/open-note-editor/comments"

const controller = createNoteComments()
const host = window.host = { controller, commentRange, errors: [], ready: false, reject: true, calls: 0 }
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
  host.replaceThreads = set
  host.threads = threads
  const entry = draft => ({ ...draft, id: String(host.next++), author, createdAt: new Date().toISOString(), canDelete: !!threads.length })
  return <div style={{ paddingTop: 90 }}>
    <button id="outside">Outside</button>
    <aside ref={setMargin} style={{ float: "right", width: hosted ? 0 : 340 }}/>
    <div style={{ width: 400 }}>{hosted ? <Hosted /> :
      <NoteEditor noteId="sample" extensions={extensions} initialBlocks={initialBlocks}
        onComment={() => { host.calls++; controller.start() }} />}</div>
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
host.wait = async query => {
  for (let i = 0; i < 150; i++) {
    const value = query()
    if (value) return value
    await new Promise(done => setTimeout(done, 20))
  }
  throw Error("Timed out waiting for " + query)
}
host.imeKeys = () => {
  const target = document.activeElement
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["ArrowDown", "ArrowUp", "Enter", "Escape"]) {
      if (!target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }))) return false
    }
  }
  return document.activeElement === target
}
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
  const modAlt = await page.run(() => /Mac/.test(navigator.platform) ? 5 : 3)
  await page.run(async () => {
    host.select(true)
    const button = await host.wait(() => document.querySelector('.one-selection-bar [aria-label="Comment"]'))
    button.click()
  })
  await tick()
  assert.deepEqual(await page.run(() => {
    const mark = document.querySelector(".one-comment-highlight.is-active")
    const style = getComputedStyle(mark)
    return [document.activeElement.placeholder, mark.textContent, host.calls, host.controller.getSnapshot().draft.id,
      style.color === getComputedStyle(host.controller.view.dom).color, style.backgroundColor !== "rgba(0, 0, 0, 0)"]
  }), ["Comment", "Plan", 1, 1, true, true])
  await page.run(() => host.select(false, 8, 16))
  await key("m", modAlt)
  assert.deepEqual(await page.run(() => [host.calls, host.controller.getSnapshot().draft.id,
    host.controller.getSnapshot().draft.range.quote]), [2, 2, "tomorrow"])
  await page.type("unfinished")
  await page.run(() => host.select())
  await key("m", modAlt)
  assert.deepEqual(await page.run(() => {
    const { selection, doc } = host.controller.view.state
    return [document.activeElement.value, host.calls, doc.textBetween(selection.from, selection.to),
      document.querySelector(".one-comment-highlight.is-active").textContent]
  }), ["unfinished", 3, "tomorrow", "tomorrow"])
  await key("Escape")
  assert.deepEqual(await page.run(() => {
    const { draft, parked } = host.controller.getSnapshot()
    return [host.controller.view.hasFocus(), draft, parked.range.quote, document.querySelectorAll(".one-comment-highlight").length,
      document.querySelector(".one-comment-preview .one-comment-status").textContent,
      document.querySelector(".one-comment-preview .one-comment-body").textContent]
  }), [true, null, "tomorrow", 0, "Draft", "unfinished"])
  await page.run(() => { host.select(); host.controller.start() })
  await tick()
  assert.equal(await page.run(() => document.activeElement.value), "unfinished")
  await page.run(() => document.querySelector('.one-comment-field [aria-label="Close"]').click())
  await tick()
  await page.run(() => document.querySelector(".one-comment-preview").click())
  await tick()
  assert.equal(await page.run(() => document.activeElement.value), "unfinished")
  await page.run(() => document.querySelector('[aria-label="Discard"]').click())
  await tick()
  assert.deepEqual(await page.run(() => [host.controller.view.hasFocus(), host.controller.getSnapshot().parked,
    document.querySelector(".one-comment-card")]), [true, null, null])
  await page.run(() => { host.select(); host.controller.start() })
  await tick()
  await key("Escape")
  assert.equal(await page.run(() => host.controller.getSnapshot().parked), null)
  await page.run(() => { host.select(); host.controller.start() })
  await tick()
  await page.type("明天")
  assert.ok(await page.run(() => host.imeKeys()))
  assert.equal(await page.run(() => host.reject), true)
  await key("Enter")
  assert.equal(await page.run(() => document.querySelector(".one-comment-card textarea").value), "明天")
  await page.run(() => document.querySelector('[role="alert"] button').click())
  await tick()
  assert.equal(await page.run(() => document.activeElement.placeholder), "Reply to 林雨")
  await page.run(() => document.querySelector('[aria-label="More actions"]').click())
  await tick()
  assert.ok(await page.run(() => host.imeKeys()))
  assert.equal(await page.run(() => document.querySelector(".one-comment-delete") === null), true)
  await key("Escape")
  await page.run(() => document.querySelector(".one-comment-field textarea").focus())
  await page.type("@ass")
  assert.ok(await page.run(() => host.imeKeys()))
  await key("Tab")
  assert.match(await page.run(() => document.querySelector(".one-comment-composer").innerText), /answer here/)
  await page.type("Review")
  await key("Escape")
  assert.match(await page.run(() => document.querySelector(".one-comment-preview").innerText), /Draft/)
  await page.run(() => document.querySelector(".one-comment-preview").click())
  await tick()
  assert.equal(await page.run(() => document.activeElement.value), "@Assistant Review")
  await key("Enter")
  assert.deepEqual(await page.run(() => [host.threads[0].range.quote, host.threads[0].comments.length,
    document.querySelector(".one-comment-mention").textContent]), ["Plan", 2, "@Assistant"])
  assert.ok(await page.run(() => Math.abs(document.querySelector(".one-comment-card").getBoundingClientRect().top -
    host.controller.view.coordsAtPos(3).top) < 1))
  for (const [width, layout] of [[339, "popover"], [340, "margin"], [339, "popover"], [341, "margin"]]) {
    await page.run(async (width, layout) => {
      document.querySelector("aside").style.width = width + "px"
      await host.wait(() => document.querySelector(".one-comment-layer").dataset.layout === layout)
    }, width, layout)
    assert.equal(await page.run(() => [...document.querySelectorAll('[data-open] .one-comment-head [aria-label="Close"]')]
      .filter(button => button.offsetWidth > 0).length), layout === "popover" ? 1 : 0)
  }
  await page.run(() => {
    Object.defineProperty(visualViewport, "width", { configurable: true, value: 260 })
    visualViewport.dispatchEvent(new Event("resize"))
  })
  await tick()
  assert.deepEqual(await page.run(() => [document.querySelector(".one-comment-layer").dataset.layout,
    document.querySelector(".one-comment-card").offsetWidth]), ["margin", 320])
  await page.run(() => { delete visualViewport.width; visualViewport.dispatchEvent(new Event("resize")) })
  // From Reply, reverse tab through the two entry menus to Resolve.
  for (let i = 0; i < 3; i++) await key("Tab", 8)
  assert.equal(await page.run(() => document.activeElement.getAttribute("aria-label")), "Resolve")
  await key("Enter")
  await tick()
  assert.equal(await page.run(() => host.threads[0].resolved), true)
  assert.deepEqual(await page.run(() => host.check()), { same: true, depth: 1, original: 1, undone: "Plan tomorrow" })

  await page.run(() => host.change(true))
  await tick()
  await page.run(() => host.controller.activate(host.threads[0].id))
  await tick()
  assert.deepEqual(await page.run(() => {
    const card = document.querySelector("[data-open]")
    const close = card.querySelector('.one-comment-head [aria-label="Close"]')
    close.click()
    return [!!card.querySelector("textarea"), host.controller.getSnapshot().active]
  }), [false, null])
  await page.run(() => host.select())
  await key("m", modAlt)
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
  await key("m", modAlt)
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
  const threads = await page.run(() => host.threads)
  const bookmark = await page.run(() => {
    const view = host.controller.view
    const saved = host.controller.getSnapshot().bookmark.resolve(view.state.doc).toJSON()
    host.replaceThreads([])
    return saved
  })
  await tick()
  assert.deepEqual(await page.run(() => {
    const view = host.controller.view
    return [view.dom.contains(document.activeElement), view.state.selection.toJSON()]
  }), [true, bookmark])
  await page.run(threads => host.replaceThreads(threads), threads)
  await tick()
  await page.run(() => host.controller.activate(host.threads[1].id))
  await tick()
  await page.run(() => { document.querySelector("#outside").focus(); host.replaceThreads([]) })
  await tick()
  assert.equal(await page.run(() => document.activeElement.id), "outside")
})

test("choosing a person during composition can still send, and closing or losing permission never sends", async t => {
  const source = sample.replace("host.replaceThreads = set", "host.replaceThreads = set\n  const [allowed, allow] = useState(true)\n  host.allow = allow")
    .replace("capabilities={{ comment: true,", "capabilities={{ comment: allowed,")
  const page = await openHost('import "sample:comments.tsx"', { "sample:comments.tsx": source })
  t.after(page.close)
  const tick = () => page.run(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
  const click = async selector => {
    const point = await page.run(selector => {
      const rect = document.querySelector(selector).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }, selector)
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 })
    }
    await tick()
  }
  const enter = async () => {
    const event = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...event, text: "\r" })
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event })
    await tick()
  }
  const bodies = () => page.run(() => host.threads.map(t => t.comments.map(c => c.body)))
  const open = async () => { await page.run(() => { host.select(); host.controller.start() }); await tick() }
  await page.run(() => { host.reject = false })
  await open()
  await page.compose("ni")
  await tick()
  await page.run(() => document.querySelector(".one-comment-send").click())
  await tick()
  assert.deepEqual(await bodies(), [], "Send waits for the input method")
  await click('.one-comment-field [aria-label="Close"]')
  // The browser ends the composition as focus leaves, so the words stay in the unsent draft.
  assert.deepEqual(await page.run(() => [host.controller.drafts.get("new").body, host.threads.length,
    host.controller.view.state.doc.textContent]), ["ni", 0, "Plan tomorrow"])
  await page.run(() => host.controller.resumeDraft())
  await tick()
  await page.compose("hao")
  await tick()
  await page.run(() => host.allow(false))
  await tick()
  await page.type("好")
  await enter()
  assert.deepEqual(await page.run(() => [document.querySelector("textarea"), host.threads.length,
    host.controller.view.state.doc.textContent]), [null, 0, "Plan tomorrow"])
  await page.run(() => host.allow(true))
  await tick()
  await page.run(() => document.querySelector('[aria-label="Discard"]').click())
  await tick()

  await open()
  await page.type("First")
  await enter()
  for (const send of ["key", "button"]) {
    await page.compose("@ass")
    await tick()
    await click('[role="option"]')
    await page.type(send)
    if (send === "key") await enter()
    else await click(".one-comment-send")
  }
  assert.deepEqual(await bodies(), [["First", "@Assistant key", "@Assistant button"]])
  assert.deepEqual(await page.run(() => host.check()), { same: true, depth: 0, original: 0, undone: "Plan tomorrow" })
  assert.deepEqual(await page.run(() => host.errors), [])
})

test("comments keep working when the note becomes read-only during composition", async t => {
  const source = sample.replace("host.replaceThreads = set", "host.replaceThreads = set\n  const [locked, lock] = useState(false)\n  host.lock = lock")
    .replace('<NoteEditor noteId="sample"', '<NoteEditor noteId="sample" editable={!locked} editorRef={editor => { host.editor = editor }}')
  const page = await openHost('import "sample:comments.tsx"', { "sample:comments.tsx": source })
  t.after(page.close)
  for (const way of ["prop", "editor"]) {
    await page.run(() => host.select(false, 7, 7))
    await page.compose("ni")
    const text = await page.run(async way => {
      const { controller, editor, wait } = host, view = controller.view
      await wait(() => view.composing && view.state.doc.textContent.includes("ni"))
      if (way === "prop") host.lock(true)
      else editor.isEditable = false
      // The prop mounts a new view. The setter locks this one.
      await wait(() => controller.view && !controller.view.editable)
      return controller.view.state.doc.textContent
    }, way)
    await page.type("你")
    assert.deepEqual(await page.run(async () => {
      const { controller, commentRange, editor, wait } = host, view = controller.view
      const range = commentRange(view.state.doc, 3, 7)
      host.replaceThreads([{ id: "late", range, resolved: false, comments: [] }])
      await wait(() => controller.getSnapshot().anchors.has("late"))
      const opened = controller.activate("late")
      controller.close()
      host.select(false, 3, 7)
      const result = [view.state.doc.textContent, view.dom.textContent, opened, controller.start(), host.errors]
      controller.close()
      host.replaceThreads([])
      host.lock(false)
      editor.isEditable = true
      await wait(() => controller.view?.editable && !controller.getSnapshot().anchors.size)
      return result
    }), [text, text, true, true, []], way)
  }
})

test("a long thread keeps its field above a soft keyboard and the menu of a scrolled entry in reach", async t => {
  const page = await openHost('import "sample:comments.tsx"', { "sample:comments.tsx": sample })
  t.after(page.close)
  const settle = () => page.run(() => new Promise(done => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => done(true))), 40)))
  await page.run(async () => {
    const range = host.commentRange(host.controller.view.state.doc, 3, 7)
    host.replaceThreads([{ id: "long", range, resolved: false, comments: Array.from({ length: 30 }, (_, i) => ({
      id: "e" + i, body: "Entry " + i, author: { id: "lin", name: "林雨", kind: "person" }, createdAt: "", canDelete: true,
    })) }])
    await host.wait(() => host.controller.getSnapshot().anchors.has("long"))
    host.controller.activate("long")
  })
  await settle()
  const menus = () => page.run(async () => {
    const card = document.querySelector("[data-open] .one-comment-card"), box = card.getBoundingClientRect(), all = []
    const { offsetTop, height } = visualViewport, popover = document.querySelector(".one-comment-layer").dataset.layout === "popover"
    for (const at of [0, 15, 29]) {
      const button = card.querySelectorAll('[aria-label="More actions"]')[at], list = card.querySelector(".one-comment-entries")
      list.scrollTop += button.getBoundingClientRect().top - list.getBoundingClientRect().top - (at === 29 ? list.clientHeight : 8)
      button.click()
      await new Promise(done => requestAnimationFrame(done))
      const near = button.getBoundingClientRect(), menu = card.querySelector('[role="menu"]').getBoundingClientRect()
      all.push([...card.querySelectorAll('[role="menuitem"]')].every(item => {
        const r = item.getBoundingClientRect()
        return item.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      }) && Math.min(Math.abs(menu.top - near.bottom), Math.abs(near.top - menu.bottom)) <= (height < 200 ? height : 8)
        && (!popover || menu.top >= box.top && menu.bottom <= Math.min(box.bottom, offsetTop + height)))
      button.click()
      await new Promise(done => requestAnimationFrame(done))
    }
    return all
  })
  assert.deepEqual(await menus(), [true, true, true], "margin")
  await page.run(() => { document.querySelector("aside").style.width = "339px" })
  await settle()
  assert.deepEqual(await menus(), [true, true, true], "popover")
  for (const [height, offsetTop] of [[420, 0], [300, 120], [220, 200], [150, 68]]) {
    await page.run((height, offsetTop) => {
      for (const [key, value] of Object.entries({ width: 360, height, offsetTop })) {
        Object.defineProperty(visualViewport, key, { configurable: true, value })
      }
      visualViewport.dispatchEvent(new Event("resize"))
    }, height, offsetTop)
    await settle()
    assert.ok(await page.run((height, offsetTop) => {
      const card = document.querySelector("[data-open] .one-comment-card").getBoundingClientRect()
      const field = document.querySelector("[data-open] .one-comment-field").getBoundingClientRect()
      return card.top >= offsetTop && card.bottom <= offsetTop + height && card.right <= 360 &&
        field.top >= card.top && field.bottom <= card.bottom
    }, height, offsetTop), `the card and its field fit ${height}px`)
    assert.deepEqual(await menus(), [true, true, true], `${height}px`)
  }
  assert.deepEqual(await page.run(() => host.errors), [])
})

test("the highlight follows the live cat, rejects stale ranges and stays gone after id reuse", async t => {
  const page = await openHost('import "sample:comments.tsx"', { "sample:comments.tsx": sample })
  t.after(page.close)
  assert.deepEqual(await page.run(async () => {
    const { controller, commentRange, wait } = host, view = controller.view
    view.dispatch(view.state.tr.insertText("cat / cat", 3, 16))
    const range = commentRange(view.state.doc, 9, 12)
    const thread = { id: "live", range, resolved: false, comments: [] }
    const anchors = () => controller.getSnapshot().anchors
    host.replaceThreads([thread])
    await wait(() => anchors().has("live"))
    view.dispatch(view.state.tr.insertText("cat / dog / ", 3))
    host.replaceThreads([thread, { ...thread, id: "late" }])
    await wait(() => anchors().has("late"))
    const marks = () => [...view.dom.querySelectorAll(".one-comment-highlight")]
    const [saved] = controller.savedRanges(view.state.doc)
    const result = [marks().map(mark => view.posAtDOM(mark, 0)), anchors().get("late").status, saved.range.start.offset]
    host.replaceThreads([{ ...thread, ...saved }])
    await wait(() => !anchors().has("late"))
    const block = view.state.doc.nodeAt(1)
    view.dispatch(view.state.tr.delete(1, 1 + block.nodeSize))
    view.dispatch(view.state.tr.insert(1, block))
    return [...result, anchors().get("live").status, marks().length, controller.savedRanges(view.state.doc)[0].range.detached]
  }), [[21], "changed", 18, "detached", 0, true])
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
import { useDemoComments } from "./examples/demo-comments.tsx"
import { INITIAL_NOTES } from "./examples/demo.tsx"
import "./examples/demo.css"

const controller = createNoteComments()
const extensions = [controller.extension]
const initialBlocks = INITIAL_NOTES[0].blocks.filter(b => ["ed-p1", "ed-h3"].includes(b.id))
const host = window.host = { controller, ready: false, undo: () => {
  const view = controller.view
  undo(view.state, tr => view.dispatch(tr))
} }
function App() {
  const [note, setNote] = useState("editorial-essay")
  const { layer, saveRanges } = useDemoComments(controller, note)
  host.switch = id => {
    saveRanges()
    if (note === "editorial-essay") host.saved = noteBlocks(controller.view.state.doc)
    setNote(id)
  }
  return <>
    <NoteEditor noteId={note} extensions={extensions}
      initialBlocks={note === "other" ? [{ id: "other", type: "paragraph", content: "Other note" }] : host.saved ?? initialBlocks} />
    {layer}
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
  await page.type("Reply later")
  await page.run(() => host.controller.activate("rhythm"))
  await tick()
  assert.match(await page.run(() => document.querySelector('[data-thread="questions"]').textContent), /Draft/)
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
  await page.run(() => host.controller.activate("questions"))
  await tick()
  assert.equal(await page.run(() => document.activeElement.value), "Reply later")
  await page.run(() => document.querySelector('[data-open] [aria-label="Discard"]').click())
  await tick()
  await page.run(() => host.controller.activate("rhythm"))
  await tick()
  assert.doesNotMatch(await page.run(() => document.querySelector('[data-thread="questions"]').textContent), /Draft/)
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

test("standalone comment styles pair highlight colors and IME keys leave the card alone", async t => {
  const page = await openHost('import "sample:card.tsx"', { "sample:card.tsx": `
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "@phil8-li/open-note-editor/comments.css"
import { NoteCommentCard } from "@phil8-li/open-note-editor/comments"
import { createRoot } from "react-dom/client"
const author = { id: "a", name: "A", kind: "assistant" }
const thread = { id: "t", comments: [
  { author, body: "Review", id: "e", createdAt: "", suggestion: { text: "Check" } },
  { author, body: "", id: "job", state: "working", createdAt: "" },
] }
const drafts = new Map()
window.host = { get ready() { return !!document.querySelector("textarea") }, closed: false, drafts }
const root = createRoot(document.querySelector("#root"))
host.render = (active = true, key = 1) => root.render(<>
  <span style={{ color: "var(--foreground)" }}>Ink</span>
  <div style={{ color: "HighlightText" }}>
    <span className="one-comment-highlight is-active">Quote</span>
  </div>
  <NoteCommentCard key={key} active={active} thread={thread} status="attached" drafts={drafts}
    capabilities={{ comment: true, applySuggestion: true }} labels={{ draft: "Unsent", discard: "Remove draft" }}
    mentions={[author]} onClose={() => host.closed = true} stop={entry => { host.stopped = entry.id }}
    applySuggestion={() => host.reject ? Promise.reject(new Error("Unavailable")) : false}
    reply={(_, draft) => { host.reply = draft; return new Promise(done => host.finish = done) }} />
</>)
host.render()
` })
  t.after(page.close)
  for (const dark of [false, true]) {
    assert.ok(await page.run(dark => {
      document.documentElement.classList.toggle("dark", dark)
      const mark = getComputedStyle(document.querySelector(".one-comment-highlight"))
      const card = document.querySelector(".one-comment-card")
      card.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape", isComposing: true }))
      return !host.closed && getComputedStyle(card).display === "flex" &&
        mark.color === getComputedStyle(document.querySelector("#root > span")).color &&
        mark.backgroundColor !== "rgba(0, 0, 0, 0)"
    }, dark))
  }
  await page.type("@")
  await page.run(() => document.querySelector('[role="option"]').click())
  await page.run(() => document.querySelector("textarea").setSelectionRange(2, 3))
  await page.type("A")
  await page.run(() => document.querySelector("textarea").setSelectionRange(2, 2))
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 })
  await page.run(() => document.querySelector(".one-comment-send").click())
  assert.deepEqual(await page.run(() => host.reply), { body: "@A" })
  const tick = () => page.run(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
  await tick()
  assert.deepEqual(await page.run(() => {
    document.querySelector(".one-comment-entry .one-comment-status button").click()
    return [host.stopped, document.querySelector(".one-comment-send").disabled]
  }), ["job", true])
  await page.run(() => host.render(false))
  await tick()
  assert.match(await page.run(() => document.querySelector(".one-comment-preview").innerText), /Unsent/)
  await page.run(() => host.finish())
  await tick()
  assert.deepEqual(await page.run(() => [host.drafts.get("t") ?? null,
    document.querySelector(".one-comment-preview").innerText.includes("Unsent")]), [null, false])
  await page.run(() => host.render())
  await tick()
  for (const reject of [false, true]) {
    await page.run(reject => { host.reject = reject; document.querySelector(".one-comment-tools button").click() }, reject)
    await tick()
    assert.match(await page.run(() => document.querySelector('[role="alert"]').innerText), /didn’t work/)
  }
  await page.type("Later")
  await page.run(() => document.querySelector(".one-comment-send").click())
  await page.run(() => host.render(true, 2))
  await tick()
  await page.run(() => document.querySelector("textarea").select())
  await page.type("Newer")
  await page.run(() => host.finish())
  await tick()
  assert.equal(await page.run(() => host.drafts.get("t").body), "Newer")
  await page.run(() => document.querySelector('[aria-label="Remove draft"]').click())
  await tick()
  assert.deepEqual(await page.run(() => [document.querySelector("textarea").value, host.drafts.get("t") ?? null]), ["", null])
})

test("the demo keeps edits to a thread when crossing the phone breakpoint", async t => {
  const page = await openHost('import "sample:setup"; await import("./examples/demo.tsx")', { "sample:setup": `
document.querySelector("#root").id = "app"
window.fetch = async () => new Response(null, { status: 503 })
// The demo normally loads its phone chrome from a separate build entry.
const map = document.createElement("script")
map.type = "importmap"
map.textContent = JSON.stringify({ imports: { "/mobile-shell.js": "data:text/javascript,export function MobileChrome(){return null}" } })
document.head.append(map)
window.host = { get ready() { return !!document.querySelector('[data-thread="rhythm"] button') } }
` })
  t.after(page.close)
  assert.equal(await page.run(() => document.querySelector(".demo-comment-margin").offsetWidth), 0)
  await page.run(() => { document.querySelector("#app").style.maxWidth = "none" })
  assert.equal(await page.run(() => document.querySelector(".demo-comment-margin").offsetWidth), 340)
  await page.run(() => document.querySelector('[data-thread="rhythm"] button').click())
  await page.type("Keep my reply")
  await page.run(() => document.querySelector(".one-comment-send").click())
  for (const width of [700, 1280]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 850, deviceScaleFactor: 1, mobile: false })
    assert.ok(await page.run(async mobile => {
      for (let i = 0; i < 100; i++) {
        if (!!document.querySelector(".demo-header") !== mobile) return true
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      return false
    }, width < 768))
  }
  assert.ok(await page.run(() => {
    document.querySelector('[data-thread="rhythm"] .one-comment-preview')?.click()
    return new Promise(resolve => requestAnimationFrame(() =>
      resolve(document.querySelector('[data-thread="rhythm"]').textContent.includes("Keep my reply"))))
  }))
})
