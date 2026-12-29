import assert from "node:assert/strict"
import { after, afterEach, before, test } from "node:test"
import { openHost } from "./page.mjs"

const fixture = `
import { useLayoutEffect } from "react"
import { createRoot } from "react-dom/client"
import { BlockNoteSchema, defaultStyleSpecs } from "@blocknote/core"
import { TextSelection } from "@tiptap/pm/state"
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
let id = 0
host.mount = async ({ theme = "light", type = "numberedListItem", surface = false, extra = true, styles = {}, colors, href, compose, text = "Keep this sentence." } = {}) => {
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
  const blocks = [{ id: "a", type, content: [href ? { type: "link", href, content: text } : { type: "text", text, styles }] }]
  root.render(surface ? <Surface key={++id} colors={colors} blocks={blocks} controls={controls} theme={theme} />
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
          ...(width === 1024 ? ["Align"] : []), "Create link", "Format selection", "Comment", ...(width === 1024 ? ["Pin"] : [])],
      })
      if (width === 700) await page.run(async () => {
        host.button("More").click()
        await host.wait(() => host.button("Pin") && document.querySelector(".bn-menu-dropdown").innerText.includes("Center"))
      })
      assert.deepEqual(await page.run(() => { host.button("Pin").click(); return host.pins.splice(0) }), ["Keep this"])
    }
  }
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
        port.style.cssText = original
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
    await keyTo("End", "Pin")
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

test("Comment hides the bar and highlights the selection until focus returns", async () => {
  await resize(1024)
  for (const surface of [true, false]) {
    for (const shortcut of [true, false]) {
      assert.deepEqual(await page.run(async (surface, shortcut) => {
        const field = document.body.appendChild(document.createElement("textarea"))
        try {
          await host.mount({ surface, compose: () => shortcut ? field.focus() : requestAnimationFrame(() => field.focus()) })
          if (shortcut) host.commentKey(host.editor.domElement)
          else host.button("Comment").click()
          const highlight = () => host.editor.domElement.querySelector("[data-show-selection]")
          await host.wait(() => document.activeElement === field && highlight() && !host.button("Comment"))
          const selected = highlight().textContent
          host.editor.focus()
          await host.wait(() => !highlight())
          return [host.comments, selected]
        } finally { field.remove() }
      }, surface, shortcut), [["Keep this"], "Keep this"])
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
