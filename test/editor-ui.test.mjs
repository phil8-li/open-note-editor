import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import {
  ariaKeyshortcuts, blockTypeOf, floatingTransition, formatShortcut, matchesBlockType, MOTION, NOTE_BLOCK_TYPES, NOTE_SHORTCUTS,
} from "../dist/editor-ui.js"

test("formatShortcut renders one label format per platform", () => {
  assert.equal(formatShortcut(NOTE_SHORTCUTS.comment, true), "⌥⌘M")
  assert.equal(formatShortcut(NOTE_SHORTCUTS.comment, false), "Ctrl+Alt+M")
  assert.equal(formatShortcut("Mod-Alt-1", true), "⌥⌘1")
  assert.equal(formatShortcut("Mod-Alt-1", false), "Ctrl+Alt+1")
  assert.equal(formatShortcut("Mod-Shift-f", true), "⇧⌘F")
  assert.equal(formatShortcut("Mod-Shift-f", false), "Ctrl+Shift+F")
  assert.equal(formatShortcut("Mod-Shift-ArrowUp", true), "⇧⌘↑")
  assert.equal(formatShortcut("Mod-Shift-Enter", false), "Ctrl+Shift+Enter")
  assert.equal(formatShortcut("Mod-/", false), "Ctrl+/")
  assert.equal(formatShortcut("Mod-b", true), "⌘B")
})

test("ariaKeyshortcuts matches the label", () => {
  assert.equal(ariaKeyshortcuts(NOTE_SHORTCUTS.comment, true), "Meta+Alt+M")
  assert.equal(ariaKeyshortcuts(NOTE_SHORTCUTS.comment, false), "Control+Alt+M")
  assert.equal(ariaKeyshortcuts("Mod-Shift-f", true), "Meta+Shift+F")
  assert.equal(ariaKeyshortcuts("Mod-Shift-f", false), "Control+Shift+F")
  assert.equal(ariaKeyshortcuts("Mod-Alt-1", false), "Control+Alt+1")
})

test("the block catalog has unique ids, a featured order and heading-aware lookup", () => {
  const ids = NOTE_BLOCK_TYPES.map(entry => entry.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(ids.slice(0, 10), [
    "paragraph", "heading1", "heading2", "heading3", "bulletListItem", "numberedListItem", "checkListItem", "quote", "codeBlock",
    "toggleListItem",
  ])
  assert.equal(blockTypeOf({ type: "heading", props: { level: 2 } })?.id, "heading2")
  assert.equal(blockTypeOf({ type: "checkListItem", props: {} })?.title, "To-do")
  const todo = NOTE_BLOCK_TYPES.find(entry => entry.id === "checkListItem")
  assert.ok(matchesBlockType(todo, "todo") && matchesBlockType(todo, "task") && !matchesBlockType(todo, "quote"))
})

test("floating transitions never let a closing clone take the pointer and honor menu exit timing", () => {
  for (const kind of ["affordance", "toolbar", "menu"]) {
    const props = floatingTransition(kind)
    assert.equal(props.close.pointerEvents, "none")
    assert.equal(props.duration.close, kind === "menu" ? MOTION.exit : MOTION.out)
  }
  assert.equal(floatingTransition("menu").duration.open, 0)
  assert.equal(floatingTransition("toolbar", true).initial.scale, undefined)
  assert.equal(floatingTransition("toolbar", false).initial.scale, "0.98")
})

test("editor.css exposes the design tokens, mirrors MOTION and marks every package section", async () => {
  const css = await readFile(new URL("../src/editor.css", import.meta.url), "utf8")
  assert.match(css, /\/\* === Design tokens ===/)
  for (const pkg of ["content", "block-handles", "block-menu", "menus", "chrome"]) {
    assert.ok(css.includes(`/* === pkg:${pkg} ===`), pkg)
    assert.ok(css.includes(`/* === end pkg:${pkg} === */`), pkg)
  }
  for (const [token, ms] of [["in", MOTION.in], ["out", MOTION.out], ["hover", MOTION.hover], ["exit", MOTION.exit], ["reveal", MOTION.reveal]]) {
    assert.ok(css.includes(`--one-dur-${token}: ${ms}ms;`), token)
  }
})
