import assert from "node:assert/strict"
import { after, afterEach, before, test } from "node:test"
import { openHost } from "./page.mjs"

const fixture = `
import { useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { BlockNoteSchema, defaultStyleSpecs } from "@blocknote/core"
import { TextSelection } from "@tiptap/pm/state"
import { CellSelection } from "@tiptap/pm/tables"
import { NoteEditorSurface, useCreateNoteEditor } from "@phil8-li/open-note-editor/react"
import { NoteFormattingToolbarController } from "@phil8-li/open-note-editor/toolbar"

const host = window.host = { errors: [], ready: true }
addEventListener("error", event => host.errors.push(event.message))
const root = createRoot(document.querySelector("#root"), { onUncaughtError: err => host.errors.push(err.message) })
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
host.wait = async query => {
  for (let i = 0; i < 150; i++) {
    const result = query()
    if (result) return result
    if (host.errors.length) throw Error(host.errors.join(", "))
    await pause(20)
  }
  throw Error("Timed out waiting for " + query)
}
function Surface({ blocks, controls, theme, colors }) {
  const editor = useCreateNoteEditor({
    initialContent: blocks,
    ...(colors && { schema: BlockNoteSchema.create({ styleSpecs: Object.fromEntries(colors.map(k => [k, defaultStyleSpecs[k]])) }) }),
  })
  useLayoutEffect(() => { host.editor = editor }, [editor])
  return <div className={host.standalone ? undefined : "one-editor"}>
    <NoteEditorSurface editor={editor} portalElements={host.standalone ? { default: document.body } : undefined} formattingToolbar={false} theme={theme}>
      <NoteFormattingToolbarController {...controls} />
    </NoteEditorSurface>
  </div>
}
// BlockNote's menus use Mantine's size middleware, which caps an open menu inside
// Floating UI's own resize callback. If an editor goes or its pane changes while a
// menu is open, the browser reports a resize loop. So close the editor on its own.
host.close = async () => {
  flushSync(() => root.render(null))
  await new Promise(resolve => requestAnimationFrame(resolve))
}
host.restore = async (pane, style) => {
  await host.close()
  pane.style.cssText = style
}
let id = 0
host.mount = async ({ theme = "light", type = "numberedListItem", surface = false, boundary, extra = true, styles = {}, colors, href, compose, initialBlocks, text = "Keep this sentence." } = {}) => {
  await host.close()
  document.documentElement.classList.toggle("dark", theme === "dark")
  host.editor = null
  host.comments = []
  host.pins = []
  const controls = extra ? {
    onComment: () => {
      host.comments.push(host.editor.getSelectedText())
      compose?.()
    },
    toolbarItems: <button type="button" aria-label="Pin" className="one-tb-btn"
      onClick={() => host.pins.push(host.editor.getSelectedText())}>Pin</button>
  } : {}
  const blocks = initialBlocks ?? [{ id: "a", type, content: [href ? { type: "link", href, content: text } : { type: "text", text, styles }] }]
  root.render(surface ? <Surface key={++id} colors={colors} blocks={blocks} controls={{ ...controls, boundary }} theme={theme} />
    : <host.NoteEditor key={++id} noteId="sample" initialBlocks={blocks} theme={theme}
        editorRef={value => { host.editor = value }} {...controls} requestFormat={extra ? async () => ({ blocks: [] }) : undefined} />)
  await host.wait(() => host.editor?.domElement?.isConnected)
  await pause(60)
  host.select(href ? 7 : 12, href ? 4 : 3)
  await host.wait(() => document.querySelector(".one-selection-bar"))
  await pause(200)
}
host.select = (to = 12, from = 3) => {
  const view = host.editor.prosemirrorView
  view.focus()
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)))
}
host.button = name => [...document.querySelectorAll(".one-selection-bar button")].find(el =>
  el.getAttribute("aria-label") === name || el.dataset.test === name)
host.menu = async (name, item) => {
  host.button(name).click()
  const row = await host.wait(() => [...document.querySelectorAll(".bn-menu-item")].find(el => el.textContent.startsWith(item)))
  row.click()
}
host.selectCells = () => {
  const editor = host.editor
  editor.updateBlock("a", { type: "table", content: { type: "tableContent", rows: [{ cells: ["One", "Two"] }] } })
  editor.transact(tr => tr.setSelection(CellSelection.create(tr.doc, 4, 11)))
}
host.commentKey = target => target.dispatchEvent(new KeyboardEvent("keydown", {
  key: "m", code: "KeyM", altKey: true, [/Mac/.test(navigator.platform) ? "metaKey" : "ctrlKey"]: true,
  bubbles: true, cancelable: true
}))
`

let page
const resize = width => page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: false })
before(async () => {
  page = await openHost(`
    import "@phil8-li/open-design-system/compiled-tailwind.css"
    import "./src/editor.css"
    import { NoteEditor } from "./dist/index.js"
    import "sample:toolbar.tsx"
    window.host.NoteEditor = NoteEditor
  `, { "sample:toolbar.tsx": fixture })
})
after(() => page?.close())
afterEach(async () => assert.deepEqual(await page.run(() => host.errors.splice(0)), []))

test("one row in both themes, with the current style, pressed list and a single host slot", async () => {
  for (const theme of ["light", "dark"]) {
    await resize(1024)
    await page.run(theme => host.mount({ theme }), theme)
    for (const width of [1024, 700]) {
      await resize(width)
      const row = await page.run(async wide => {
        await host.wait(() => !!host.button("Align") === wide)
        const bars = document.querySelectorAll(".bn-formatting-toolbar")
        const buttons = [...bars[0].querySelectorAll("button")].filter(b => b.offsetWidth)
        const rects = buttons.map(b => b.getBoundingClientRect())
        const list = getComputedStyle(host.button("List"))
        return {
          highlighted: list.backgroundColor !== getComputedStyle(host.button("Bold")).backgroundColor && list.boxShadow !== "none",
          chevrons: ["List", ...(wide ? ["Align"] : [])].every(name => !!host.button(name).querySelector(".one-tb-chevron")),
          paired: host.button("More").offsetWidth < host.button("Underline").offsetWidth && ["Underline", "More"].every(name => host.button(name).offsetHeight === 36),
          count: bars.length, names: buttons.map(b => b.getAttribute("aria-label")),
          single: rects.every(r => Math.abs(r.top - rects[0].top) < 1 && r.left >= 0 && r.right <= innerWidth),
          pressed: host.button("List").getAttribute("aria-pressed"), style: buttons[0].textContent,
          hint: bars[0].innerText.includes("F10"), scheme: bars[0].closest("[data-mantine-color-scheme]").dataset.mantineColorScheme,
        }
      }, width === 1024)
      assert.deepEqual(row, {
        highlighted: true, chevrons: true, paired: true,
        count: 1, single: true, pressed: "true", style: "Numbered list", hint: false, scheme: theme,
        names: ["Turn into · Numbered list", "Bold", "Italic", "Underline", "More", "Colors", "List",
          ...(width === 1024 ? ["Align"] : []), "Create link", "Format selection", ...(width === 1024 ? ["Pin"] : []), "Comment"],
      })
      if (width === 700) await page.run(async () => {
        host.button("More").click()
        await host.wait(() => host.button("Pin") && document.querySelector(".bn-menu-dropdown").innerText.includes("Center"))
      })
      assert.deepEqual(await page.run(() => { host.button("Pin").click(); return host.pins.splice(0) }), ["Keep this"])
    }
  }
})

test("a 640px column uses the wide toolbar and shifts within its 1100px boundary", async () => {
  await resize(1280)
  assert.deepEqual(await page.run(async () => {
    const pane = document.querySelector("#root")
    const original = pane.style.cssText
    try {
      Object.assign(pane.style, { boxSizing: "border-box", maxWidth: "1100px", height: "500px", padding: "100px 40px 0 420px", marginLeft: "60px", textIndent: "380px" })
      // Text this far right pushes the bar past the column edge with any font.
      await host.mount({ surface: true, boundary: pane, type: "paragraph", text: "Keep this" })
      const column = document.querySelector(".one-editor")
      const widths = [column.offsetWidth, pane.offsetWidth]
      // The position is rounded to whole pixels, the width of text is not.
      const fits = () => {
        const bar = document.querySelector(".one-selection-bar")?.getBoundingClientRect()
        const bounds = pane.getBoundingClientRect(), text = column.getBoundingClientRect()
        return bar && bar.right > text.right && bar.right <= bounds.right + 1 &&
          bar.left >= bounds.left && bar.top >= bounds.top && bar.bottom <= bounds.bottom
      }
      await host.wait(fits)
      column.style.width = "640px"
      pane.style.maxWidth = "1080px"
      await host.wait(fits)
      return [...widths, document.querySelector(".one-selection-bar-wrap").dataset.layout,
        !!host.button("Align"), !!host.button("Pin")]
    } finally { await host.restore(pane, original) }
  }), [640, 1100, "wide", true, true])
})

test("a 320px split pane keeps desktop actions inside and moves host buttons into arrow navigation", async t => {
  await resize(1280)
  // Scrollbars that take room, as on Linux and Windows, change the pane while the bar moves.
  await page.send("Emulation.setScrollbarsHidden", { hidden: false })
  await page.run(() => {
    const style = document.createElement("style")
    style.id = "classic-scrollbars"
    style.textContent = "*{scrollbar-width:auto!important;scrollbar-color:auto!important}::-webkit-scrollbar{width:15px;height:15px}"
    document.head.append(style)
  })
  t.after(() => page.run(() => document.querySelector("#classic-scrollbars").remove()))
  for (const surface of [false, true]) {
    assert.deepEqual(await page.run(async surface => {
      const pane = document.querySelector("#root")
      const original = pane.style.cssText
      try {
        Object.assign(pane.style, { width: "320px", overflow: "auto", height: "500px", paddingTop: "100px" })
        await host.mount({ surface })
        const wrap = document.querySelector(".one-selection-bar-wrap")
        const bar = wrap.querySelector(".one-selection-bar")
        const inside = el => {
          const r = el.getBoundingClientRect(), bounds = pane.getBoundingClientRect()
          return r.width > 0 && r.left >= bounds.left && r.right <= bounds.right
        }
        const check = () => inside(bar) && [...bar.querySelectorAll("button")].every(button =>
          inside(button) && Math.abs(button.getBoundingClientRect().top - host.button("Bold").getBoundingClientRect().top) < 1)
        await host.wait(check)
        const names = [...bar.querySelectorAll("button")].map(b => b.getAttribute("aria-label"))
        const layouts = []
        const observer = new MutationObserver(() => layouts.push(wrap.dataset.layout))
        observer.observe(wrap, { attributes: true, attributeFilter: ["data-layout"] })
        pane.style.width = "760px"
        await host.wait(() => host.button("Align") && check())
        pane.style.width = "320px"
        await host.wait(() => !host.button("Align") && check())
        host.button("More").click()
        const pin = await host.wait(() => host.button("Pin"))
        if (pin.getAttribute("role") !== "menuitem" || pin.tabIndex !== -1) throw Error("Host button outside menu focus order")
        const menu = pin.closest('[role="menu"]')
        for (const name of ["Strikethrough", "Code", "Clear formatting", "Center"]) {
          if (!menu.innerText.includes(name)) throw Error("Missing " + name)
        }
        const last = [...menu.querySelectorAll(".bn-menu-item")].at(-1)
        last.focus()
        const press = key => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
        press("ArrowDown")
        if (document.activeElement !== pin) throw Error("Host button skipped")
        press("ArrowUp")
        if (document.activeElement !== last) throw Error("Could not return to alignment")
        pin.click()
        observer.disconnect()
        return [names, host.pins, layouts.length]
      } finally { await host.restore(pane, original) }
    }, surface), [["Turn into · Numbered list", "Bold", "Italic", "Underline", "More", "Colors", "List",
      "Create link", ...(surface ? [] : ["Format selection"]), "Comment"], ["Keep this"], 2])
  }
})

test("mixed selections keep unavailable conversion controls focusable and nested selections remain editable", async () => {
  await resize(1280)
  await page.run(async () => {
    const first = { id: "a", type: "paragraph", content: "Keep this sentence." }
    const last = { id: "z", type: "paragraph", content: "After" }
    const selectThrough = id => {
      host.editor.prosemirrorState.doc.descendants((node, pos) => {
        if (node.attrs.id === id) host.select(pos + 4)
      })
    }
    for (const middle of [{ type: "image" }, { type: "table", content: { type: "tableContent", rows: [{ cells: ["A", "B"] }] } }]) {
      await host.mount({ initialBlocks: [first, { id: "m", ...middle }, last] })
      selectThrough("z")
      for (const name of ["turnInto", "List"]) {
        const button = await host.wait(() => host.button(name)?.hasAttribute("data-disabled") && host.button(name))
        button.focus()
        button.click()
        if (document.activeElement !== button || button.getAttribute("aria-disabled") !== "true") throw Error("Missing disabled state")
        if (document.querySelector(".one-turn-into-menu") || button.getAttribute("aria-expanded") === "true") throw Error("Unavailable menu opened")
        button.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }))
        const tip = await host.wait(() => document.getElementById(button.getAttribute("aria-describedby")))
        const label = name === "turnInto" ? "Turn into" : "List"
        if (tip.textContent !== label + " unavailable for selected blocks") throw Error("Missing unavailable tooltip")
      }
    }
    await host.mount({ initialBlocks: [{ ...first, children: [last, { id: "s", type: "paragraph", content: "Other" }] }] })
    selectThrough("z")
    await new Promise(resolve => requestAnimationFrame(resolve))
    await host.menu("List", "Numbered list")
    await host.wait(() => host.editor.getBlock("z").type === "numberedListItem")
    selectThrough("z")
    await new Promise(resolve => requestAnimationFrame(resolve))
    await host.menu("Align", "Center")
    await host.wait(() => ["a", "z"].every(id => {
      const block = host.editor.getBlock(id)
      return block.type === "numberedListItem" && block.props.textAlignment === "center"
    }))
    const sibling = host.editor.getBlock("s")
    if (sibling.type !== "paragraph" || sibling.props.textAlignment !== "left") throw Error("Unselected sibling changed")
  })
})

test("IME keys leave the bar, open menus, color grid and link draft alone, and RTL arrows follow visual order", async () => {
  await resize(1280)
  await page.run(async () => {
    await host.mount({ surface: true })
    const view = host.editor.prosemirrorView
    const press = (target, key, flags) => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...flags }))
    const check = async target => {
      target.focus()
      for (const flags of [{ isComposing: true }, { keyCode: 229 }, null]) {
        if (!flags) Object.defineProperty(view, "composing", { configurable: true, value: true })
        try {
          for (const key of ["ArrowRight", "ArrowDown", "Enter", "Escape"]) {
            if (!press(target, key, flags)) throw Error("Consumed IME " + key)
          }
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          if (document.activeElement !== target || !target.isConnected) throw Error("Lost focus during composition")
        } finally { if (!flags) delete view.composing }
      }
    }
    const bold = host.button("Bold")
    await check(bold)
    bold.closest(".one-selection-bar").dir = "rtl"
    press(bold, "ArrowLeft")
    if (document.activeElement !== host.button("Italic")) throw Error("RTL left")
    press(document.activeElement, "ArrowRight")
    if (document.activeElement !== bold) throw Error("RTL right")
    for (const [name, selector] of [["More", ".bn-menu-item"], ["Colors", ".one-swatch"], ["createLink", ".one-link-input"]]) {
      host.button(name).click()
      const target = await host.wait(() => document.querySelector(selector))
      if (name === "More") await host.wait(() => target.closest('[role="menu"]').contains(document.activeElement))
      else await host.wait(() => document.activeElement === target)
      await check(target)
      if (name === "Colors") {
        target.closest(".one-swatches").dir = "rtl"
        press(target, "ArrowLeft")
        if (document.activeElement !== target.nextElementSibling) throw Error("RTL swatch left")
        press(document.activeElement, "ArrowRight")
        if (document.activeElement !== target) throw Error("RTL swatch right")
      }
      press(target, "Escape")
      await host.wait(() => !document.querySelector(selector))
    }
  })
})

test("one bar turns every formatting control off when the note becomes read-only, and late text is refused", async () => {
  for (const width of [1024, 700]) {
    await resize(width)
    const result = await page.run(async () => {
      await host.mount({ surface: true, styles: { bold: true } })
      const { editor } = host, view = editor.prosemirrorView, doc = view.state.doc
      const count = document.querySelectorAll(".bn-formatting-toolbar").length
      host.button("More").click()
      const items = () => [...document.querySelectorAll(".bn-menu-dropdown .bn-menu-item")]
      await host.wait(() => items().length)
      const before = items().map(item => item.getAttribute("aria-disabled"))
      editor.isEditable = false
      host.select(11)
      await host.wait(() => items().length && items().every(item => item.getAttribute("aria-disabled") === "true"))
      const clear = items().find(item => item.textContent === "Clear formatting")
      let calls = 0
      const original = editor.focus
      editor.focus = () => { calls++ }
      clear.click()
      editor.focus = original
      return [count, before.every(value => value === null), items().some(item => item.textContent === "Left") === (innerWidth < 720),
        calls, view.state.doc.eq(doc), host.comments]
    })
    assert.deepEqual(result, [1, true, true, 0, true, []])
  }
  await page.run(() => host.mount({ surface: true }).then(() => host.select(12, 12)))
  await page.compose("ni")
  const text = await page.run(async () => {
    await host.wait(() => host.editor.prosemirrorView.composing && host.editor.prosemirrorState.doc.textContent.includes("ni"))
    host.editor.isEditable = false
    return host.editor.prosemirrorState.doc.textContent
  })
  await page.type("你")
  await page.compose("hao")
  assert.deepEqual(await page.run(async () => {
    await new Promise(done => setTimeout(done, 100))
    return [host.editor.prosemirrorState.doc.textContent, host.editor.domElement.textContent]
  }), [text, text])
})

test("the selection bar fits above the first line and flips below all selected lines when scrolled", async () => {
  await resize(1024)
  for (const surface of [false, true]) {
    await page.run(async surface => {
      const port = document.querySelector("#root")
      const original = port.style.cssText
      try {
        Object.assign(port.style, { marginTop: "90px", paddingTop: "100px", height: "400px", overflow: "auto" })
        port.scrollTop = 0
        await host.mount({ surface, text: "Keep this sentence. ".repeat(100) })
        const view = host.editor.prosemirrorView
        const first = () => view.coordsAtPos(3)
        const last = () => view.coordsAtPos(163, -1)
        const bar = () => document.querySelector(".one-selection-bar").getBoundingClientRect()
        const bounds = port.getBoundingClientRect()
        const inBounds = () => bar().left >= bounds.left && bar().right <= bounds.right
        const header = port.querySelector(".one-toolbar")
        if (header) {
          await host.wait(() => bar().top >= header.getBoundingClientRect().bottom)
          // Make space to exercise the preferred placement as well.
          host.editor.domElement.closest(".one-body").style.paddingTop = "80px"
        }
        await host.wait(() => inBounds() && bar().top >= (header?.getBoundingClientRect().bottom ?? bounds.top) && bar().bottom <= first().top)
        host.select(163)
        await host.wait(() => last().top > first().bottom && inBounds() && bar().bottom <= first().top)
        port.scrollTop += first().top - bounds.top - 40
        await host.wait(() => inBounds() && bar().top >= last().bottom && bar().bottom <= bounds.bottom)
      } finally {
        port.scrollTop = 0
        await host.restore(port, original)
      }
    }, surface)
  }
})

test("F10, roving focus, scoped Escape, delayed tooltip and comment preserve the text selection on both surfaces", async () => {
  await resize(1024)
  for (const surface of [false, true]) {
    await page.run(surface => host.mount({ surface }), surface)
    const point = await page.run(() => {
      const r = host.button("Comment").getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    })
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
    assert.equal(await page.run(() => host.button("Comment").hasAttribute("aria-describedby")), false)
    const tooltip = await page.run(async () => {
      const button = host.button("Comment")
      const tip = await host.wait(() => document.getElementById(button.getAttribute("aria-describedby")))
      return [tip.textContent, button.getAttribute("aria-keyshortcuts"), /Mac/.test(navigator.platform)]
    })
    assert.deepEqual(tooltip.slice(0, 2), tooltip[2] ? ["Comment⌥⌘M", "Meta+Alt+M"] : ["CommentCtrl+Alt+M", "Control+Alt+M"])
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 })
    }
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 })
    assert.equal(await page.run(() => host.editor.isFocused()), true)
    assert.equal(await page.run(() => host.commentKey(host.editor.domElement)), false)
    const keyTo = async (key, label) => {
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key })
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key })
      await page.run(async label => {
        const focused = () => document.activeElement.getAttribute("aria-label") === label
        await host.wait(focused)
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        if (!focused()) throw Error("Focus moved after the key was handled")
      }, label).catch(async error => {
        const actual = await page.run(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.tagName)
        throw new Error(`${surface ? "Surface" : "NoteEditor"}: ${key} expected ${label}, got ${actual}`, { cause: error })
      })
    }
    await keyTo("F10", "Turn into · Numbered list")
    await keyTo("ArrowRight", "Bold")
    await keyTo("End", "Comment")
    assert.equal(await page.run(() => host.commentKey(document.activeElement)), false)
    await keyTo("Home", "Turn into · Numbered list")
    await page.run(async () => {
      host.button("More").click()
      await host.wait(() => document.querySelector(".bn-menu-dropdown")?.innerText.includes("Clear formatting"))
    })
    await keyTo("Escape", "More")
    assert.deepEqual(await page.run(() => host.comments), Array(3).fill("Keep this"))
    assert.deepEqual(await page.run(() => { host.button("Pin").click(); return host.pins }), ["Keep this"])
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" })
    await page.run(() => host.wait(() => !document.querySelector(".one-selection-bar") && host.editor.isFocused()))
  }
})

test("each formatting command changes the selection and undoes in one step", async () => {
  await resize(1024)
  for (const [trigger, item, expected] of [
    ["Bold", null, "bold"], ["Italic", null, "italic"], ["Underline", null, "underline"],
    ["More", "Strikethrough", "strike"], ["More", "Code", "code"], ["More", "Clear formatting", "plain"],
    ["turnInto", "Heading 1", "heading"], ["List", "Bulleted list", "bulletListItem"],
    ["List", "Numbered list", "numberedListItem"], ["List", "To-do", "checkListItem"], ["List", "Toggle list", "toggleListItem"],
    ["Align", "Center", "center"], ["Align", "Right", "right"], ["Align", "Left", "left"],
    ["Colors", null, "textColor"], ["Create link", null, "link"],
  ]) {
    await page.run(async (trigger, item, clear) => {
      await host.mount({ type: "paragraph", styles: clear ? { italic: true, bold: true } : {} })
      host.original = host.editor.prosemirrorState.doc
      if (host.button("List").getAttribute("aria-pressed") !== "false") throw Error("Paragraph shown as a list")
      if (item) await host.menu(trigger, item)
      else host.button(trigger).click()
      if (trigger === "Colors") (await host.wait(() => document.querySelector('[aria-label="Text: Blue"]'))).click()
      if (trigger === "Create link") await host.wait(() => document.activeElement.getAttribute("aria-label") === "URL")
    }, trigger, item, expected === "plain")
    if (trigger === "Create link") {
      await page.type("https://example.org/")
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" })
    }
    const change = await page.run(async () => {
      await host.wait(() => !host.original.eq(host.editor.prosemirrorState.doc))
      const block = host.editor.prosemirrorState.doc.firstChild.firstChild.firstChild
      const result = block.type.name !== "paragraph" ? block.type.name
        : block.attrs.textAlignOverride || block.attrs.textAlignment !== "left" ? block.attrs.textAlignment
        : block.firstChild.marks[0]?.type.name ?? "plain"
      host.editor.undo()
      return [result, host.original.eq(host.editor.prosemirrorState.doc)]
    })
    assert.deepEqual(change, [expected, true], item || trigger)
  }
})

test("link form and input fit inside a 320px editor on a wide screen", async () => {
  await resize(1280)
  for (const surface of [false, true]) {
    await page.run(async surface => {
      const pane = document.querySelector("#root")
      const original = pane.style.cssText
      try {
        Object.assign(pane.style, { width: "320px", overflow: "auto", height: "500px" })
        await host.mount({ surface })
        host.button("createLink").click()
        const input = await host.wait(() => document.querySelector(".one-link-input"))
        await host.wait(() => document.activeElement === input)
        const bounds = pane.getBoundingClientRect()
        await host.wait(() => [input, input.closest(".one-link-popover")].every(el => {
          const r = el.getBoundingClientRect()
          return r.width > 0 && r.left >= bounds.left && r.right <= bounds.right
        }))
      } finally { await host.restore(pane, original) }
    }, surface)
  }
})

test("mixed links require an explicit replacement or removal, even across blocks", async () => {
  await resize(1024)
  for (const action of ["unchanged", "replace", "remove"]) {
    await page.run(async action => {
      const a = { type: "link", href: "/a", content: "Alpha" }
      const b = { type: "link", href: "/b", content: "Bravo" }
      const across = action === "replace"
      const blocks = across ? [{ type: "paragraph", content: [a, " and "] }, { type: "paragraph", content: [b] }]
        : [{ type: "paragraph", content: action === "remove" ? ["Start ", a, b] : [a, " and ", b] }]
      await host.mount({ surface: true, initialBlocks: blocks })
      const doc = host.original = host.editor.prosemirrorState.doc
      let end
      doc.descendants((node, pos) => { if (node.isText) end = pos + node.nodeSize })
      host.select(3, end)
      await new Promise(resolve => requestAnimationFrame(resolve))
      host.button("createLink").click()
      const input = await host.wait(() => document.querySelector(".one-link-input"))
      await host.wait(() => document.activeElement === input)
      if (input.value !== "") throw Error("Prefilled a mixed selection")
      if (action === "remove") input.closest(".one-link-form").querySelector('[aria-label="Remove link"]').click()
    }, action)
    if (action === "replace") await page.type("/new")
    if (action !== "remove") await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" })
    await page.run(async action => {
      await host.wait(() => !document.querySelector(".one-link-input") && host.editor.isFocused())
      const { doc, selection } = host.editor.prosemirrorState
      if (selection.anchor <= selection.head) throw Error("Lost backward selection")
      if (action === "unchanged" && !doc.eq(host.original)) throw Error("Enter edited links")
      if (action !== "unchanged") {
        doc.descendants(node => {
          if (!node.isText) return
          const href = node.marks.find(mark => mark.type.name === "link")?.attrs.href
          if (href !== (action === "replace" ? "/new" : undefined)) throw Error("Wrong link")
        })
        host.editor.undo()
        if (!host.editor.prosemirrorState.doc.eq(host.original)) throw Error("Link undo failed")
      }
    }, action)
  }
})

test("editing a partial link in a custom surface preserves both unselected ends", async () => {
  await resize(1024)
  await page.run(async () => {
    await host.mount({ surface: true, type: "paragraph", text: "abcdef", href: "https://before.example/" })
    host.button("createLink").click()
    const input = await host.wait(() => document.querySelector(".bn-form-popover input"))
    await host.wait(() => document.activeElement === input)
    input.select()
  })
  await page.type("https://after.example/")
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" })
  assert.deepEqual(await page.run(async () => {
    await host.wait(() => !document.querySelector(".bn-form-popover input"))
    return host.editor.getBlock("a").content.map(link => [link.content[0].text, link.href])
  }), [["a", "https://before.example/"], ["bcd", "https://after.example/"], ["ef", "https://before.example/"]])
})

test("selecting a whole link shows its URL and clearing it unlinks the selected text", async () => {
  await resize(1024)
  assert.deepEqual(await page.run(async () => {
    await host.mount({ surface: true, type: "paragraph", text: "abcdef", href: "https://before.example/" })
    host.select(9, 3)
    await new Promise(resolve => requestAnimationFrame(resolve))
    const button = host.button("createLink")
    const pressed = button.getAttribute("aria-pressed")
    button.click()
    const input = await host.wait(() => document.querySelector(".one-link-input[name=url]"))
    await host.wait(() => document.activeElement === input)
    input.select()
    return [pressed, input.value]
  }), ["true", "https://before.example/"])
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 })
  await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" })
  assert.deepEqual(await page.run(async () => {
    await host.wait(() => !document.querySelector(".one-link-input"))
    return host.editor.getBlock("a").content.map(item => [item.type, item.text])
  }), [["text", "abcdef"]])
})

test("Mod+K leaves a multi-cell selection alone when the link button is disabled", async () => {
  await resize(1024)
  for (const surface of [true, false]) {
    assert.deepEqual(await page.run(async surface => {
      await host.mount({ surface })
      host.selectCells()
      await host.wait(() => host.button("createLink")?.getAttribute("aria-disabled") === "true")
      const handled = !host.editor.domElement.dispatchEvent(new KeyboardEvent("keydown", {
        key: "k", code: "KeyK", [/Mac/.test(navigator.platform) ? "metaKey" : "ctrlKey"]: true,
        bubbles: true, cancelable: true,
      }))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return [handled, !!document.querySelector(".one-link-input"), host.editor.isFocused()]
    }, surface), [false, false, true])
  }
})

test("outside focus hides the bar without painting a draft and refocusing restores it", async () => {
  await resize(1024)
  for (const surface of [true, false]) {
    for (const shortcut of [true, false]) {
      assert.deepEqual(await page.run(async (surface, shortcut) => {
        const field = document.body.appendChild(document.createElement("textarea"))
        try {
          await host.mount({ surface, compose: () => shortcut ? field.focus() : requestAnimationFrame(() => field.focus()) })
          if (shortcut) host.commentKey(host.editor.domElement)
          else host.button("Comment").click()
          await host.wait(() => document.activeElement === field && !host.button("Comment"))
          if (host.editor.domElement.querySelector("[data-show-selection]")) throw Error("Toolbar painted a draft")
          host.editor.focus()
          await host.wait(() => host.button("Comment"))
          const selected = host.editor.getSelectedText()
          field.focus()
          await host.wait(() => !host.button("Comment"))
          host.editor.setTextCursorPosition("a")
          host.editor.focus()
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
          return [host.comments, selected, !!host.button("Comment")]
        } finally { field.remove() }
      }, surface, shortcut), [["Keep this"], "Keep this", false])
    }
  }
})

test("custom surfaces offer only supported selection colors", async () => {
  await resize(1024)
  for (const colors of [[], ["textColor"], ["backgroundColor"]]) {
    assert.deepEqual(await page.run(async colors => {
      await host.mount({ surface: true, colors })
      const button = host.button("Colors")
      if (!button) return []
      button.click()
      await host.wait(() => document.activeElement.matches(".one-swatch"))
      const rows = [...document.querySelectorAll(".one-swatch-group")].map(row => row.getAttribute("aria-label"))
      document.querySelector('.one-swatch[aria-label$=": Blue"]').click()
      return rows
    }, colors), colors.map(k => k === "textColor" ? "Text colour" : "Highlight colour"))
  }
})

test("optional controls stay absent without a host and compact widths keep the inline buttons", async () => {
  await resize(1024)
  await page.run(() => host.mount({ extra: false }))
  assert.deepEqual(await page.run(() => [!!host.button("Comment"), !!host.button("Format selection"), host.commentKey(host.editor.domElement)]), [false, false, true])
  const compact = () => page.run(() => host.wait(() => host.button("strike") && host.button("code") && !host.button("More")))
  await resize(420)
  await compact()
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true })
  await resize(1024)
  await page.run(() => host.mount())
  await compact()
  assert.equal(await page.run(() => !!host.button("Comment")), false)
})

test("toolbar.css alone styles a hosted selection and its body portal without touching other menus", async () => {
  // Use a fresh bundle and browser so no editor stylesheet or touch emulation can leak in.
  await page.close()
  page = await openHost(`
    import "@phil8-li/open-note-editor/toolbar.css"
    import "sample:toolbar.tsx"
    window.host.standalone = true
    document.documentElement.style.cssText = "--popover: rgb(31, 35, 42); --popover-foreground: white; --radius-3xl: 21px"
  `, { "sample:toolbar.tsx": fixture })
  await resize(1100)
  await page.run(() => host.mount({ surface: true, theme: "dark" }))
  const key = async key => {
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code: key })
  }
  const background = "rgb(31, 35, 42)"
  assert.deepEqual(await page.run(() => {
    const bar = document.querySelector(".one-selection-bar")
    const style = getComputedStyle(bar)
    const bold = getComputedStyle(host.button("Bold"))
    const other = document.body.appendChild(document.createElement("div"))
    other.className = "bn-menu-dropdown"
    const otherRadius = getComputedStyle(other).borderRadius
    other.remove()
    return [!!document.querySelector(".one-editor"), !!bar.closest("#root"), style.backgroundColor,
      style.height, style.borderRadius, bold.width, bold.height, bold.borderRadius, otherRadius]
  }), [false, false, background, "46px", "21px", "36px", "36px", "16px", "0px"])
  await key("F10")
  await page.run(() => host.wait(() => document.activeElement === host.button("turnInto")))
  assert.deepEqual(await page.run(async () => {
    const tip = await host.wait(() => document.querySelector(".one-tooltip"))
    const style = getComputedStyle(tip)
    return [style.backgroundColor, style.position, style.borderRadius]
  }), [background, "fixed", "21px"])
  for (const name of ["turnInto", "More", "List", "Align", "Colors"]) {
    const menu = await page.run(async name => {
      host.button(name).click()
      const item = await host.wait(() => document.querySelector(".one-turn-into-menu .bn-menu-item, .one-color-popover .one-swatch"))
      const style = getComputedStyle(item.closest(".bn-menu-dropdown"))
      return [style.backgroundColor, style.borderRadius, style.position, getComputedStyle(item).height]
    }, name)
    assert.deepEqual(menu, [background, "21px", "absolute", name === "Colors" ? "20px" : "32px"], name)
    await key("Escape")
    await page.run(name => host.wait(() => !document.querySelector(".bn-menu-dropdown") && document.activeElement === host.button(name)), name)
  }
  assert.deepEqual(await page.run(() => {
    host.select(7)
    host.button("Comment").click()
    return host.comments
  }), ["Keep"])
  await key("F10")
  await page.run(() => host.wait(() => document.activeElement === host.button("turnInto")))
  await key("Escape")
  await page.run(() => host.wait(() => !document.querySelector(".one-selection-bar") && host.editor.isFocused()))
  assert.deepEqual(await page.run(async () => {
    host.select()
    await host.wait(() => host.button("createLink"))
    host.button("createLink").click()
    const input = await host.wait(() => document.querySelector(".bn-form-popover input"))
    return [getComputedStyle(input.closest(".bn-form-popover")).backgroundColor, getComputedStyle(input).borderRadius]
  }), [background, "16px"])
  await page.run(async () => {
    document.documentElement.removeAttribute("style")
    await host.mount({ surface: true, theme: "light" })
  })
  assert.deepEqual(await page.run(() => {
    const bar = getComputedStyle(document.querySelector(".one-selection-bar"))
    return [bar.borderRadius, getComputedStyle(host.button("Bold")).borderRadius, bar.backgroundColor !== bar.color]
  }), ["22px", "17px", true])
})
