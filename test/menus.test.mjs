import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { BlockNoteEditor } from "@blocknote/core"
import { getDefaultSlashMenuItems } from "@blocknote/core/extensions"

import { moveSwatchFocus, NOTE_COLORS } from "../dist/color-menu.js"
import { NOTE_BLOCK_TYPES } from "../dist/editor-ui.js"
import { buildSlashMenuItems, CATALOG_TO_BN_KEY, ONE_MORE_BLOCKS_KEY } from "../dist/insert-menu.js"
import { findWordUnderCaret, normalizeLinkUrl } from "../dist/link-toolbar.js"

const root = fileURLToPath(new URL("../", import.meta.url))

test("the five floating menu bodies stay off the synchronous controller import graph", async () => {
  const { metafile } = await build({
    absWorkingDir: root, entryPoints: ["src/menu-controllers.tsx"], packages: "external",
    bundle: true, splitting: true, format: "esm", outdir: "menus", write: false, metafile: true,
  })
  const eager = new Set(["src/menu-controllers.tsx"])
  for (const path of eager) {
    for (const dependency of metafile.inputs[path].imports) {
      if (!dependency.external && dependency.kind !== "dynamic-import") eager.add(dependency.path)
    }
  }
  for (const menu of ["block-menu", "selection-toolbar", "insert-menu", "link-toolbar", "color-menu"]) {
    const path = `src/${menu}.tsx`
    assert.ok(metafile.inputs[path], `${menu} must be reachable`)
    assert.ok(!eager.has(path), `${menu} should load on demand`)
  }
})

test("slash item adapter preserves NOTE_BLOCK_TYPES order, maps by key, and merges rare items on query", () => {
  const editor = BlockNoteEditor.create()
  const defaultItems = getDefaultSlashMenuItems(editor)

  // Every catalog entry resolves to an actual BlockNote slash item key.
  const bnKeys = new Set(defaultItems.map(item => item.key))
  for (const entry of NOTE_BLOCK_TYPES) {
    assert.ok(bnKeys.has(CATALOG_TO_BN_KEY[entry.id]), `catalog entry ${entry.id} must map to a valid BlockNote key`)
  }

  // Empty query returns catalog items in exact catalog order, plus optional AI item last.
  const withoutAi = buildSlashMenuItems({ defaultItems, query: "", hasAi: false, isApple: false })
  assert.deepEqual(
    withoutAi.slice(0, 10).map(item => item.title),
    ["Text", "Heading 1", "Heading 2", "Heading 3", "Bulleted list", "Numbered list", "To-do", "Quote", "Code", "Toggle list"],
  )
  assert.equal(withoutAi.length, NOTE_BLOCK_TYPES.length)
  assert.equal(withoutAi.some(item => item.key === "heading_5"), false, "rare H4-H6 items stay hidden until searched")

  let aiTriggered = 0
  const withAi = buildSlashMenuItems({
    defaultItems,
    query: "",
    hasAi: true,
    onFormatNote: () => { aiTriggered++ },
    isApple: false,
  })
  assert.equal(withAi.length, NOTE_BLOCK_TYPES.length + 1)
  assert.equal(withAi.at(-1)?.title, "Format note with AI")
  withAi.at(-1)?.onItemClick()
  assert.equal(aiTriggered, 1)

  // Right-column hints: markdown trigger when present, otherwise platform shortcut, never uppercase CTRL-.
  const byTitle = new Map(withAi.map(item => [item.title, item]))
  assert.equal(byTitle.get("Heading 1")?.hint, "#")
  assert.equal(byTitle.get("Heading 2")?.hint, "##")
  assert.equal(byTitle.get("Bulleted list")?.hint, "-")
  assert.equal(byTitle.get("Numbered list")?.hint, "1.")
  assert.equal(byTitle.get("To-do")?.hint, "[]")
  assert.equal(byTitle.get("Quote")?.hint, ">")
  assert.equal(byTitle.get("Code")?.hint, "```")
  assert.equal(byTitle.get("Divider")?.hint, "---")
  assert.equal(byTitle.get("Text")?.hint, "Ctrl+Alt+0")

  for (const apple of [false, true]) {
    const h5 = buildSlashMenuItems({ defaultItems, query: "h5", hasAi: true, isApple: apple })
    assert.equal(h5[0]?.title, "Heading 5")
    for (const item of [...buildSlashMenuItems({ defaultItems, query: "", hasAi: true, isApple: apple }), ...h5]) {
      if (item.hint) assert.doesNotMatch(item.hint, /[A-Z]{3,}-/)
    }
  }

  // Search probes: /todo -> To-do, /hr -> Divider, /h5 -> Heading 5, /zzq -> empty.
  assert.equal(buildSlashMenuItems({ defaultItems, query: "todo", hasAi: true })[0]?.title, "To-do")
  assert.equal(buildSlashMenuItems({ defaultItems, query: "hr", hasAi: true })[0]?.title, "Divider")
  assert.equal(buildSlashMenuItems({ defaultItems, query: "h5", hasAi: true })[0]?.title, "Heading 5")
  assert.deepEqual(buildSlashMenuItems({ defaultItems, query: "zzq", hasAi: true }), [])

  // Adapter keys on BlockNote item.key, never on localized/renamed English titles.
  const renamed = defaultItems.map(item => ({ ...item, title: `Renamed ${item.key}` }))
  const adapted = buildSlashMenuItems({ defaultItems: renamed, query: "", hasAi: false })
  assert.equal(adapted[0]?.title, "Text")
  assert.equal(adapted[1]?.title, "Heading 1")
})

test("ColorSwatchGrid roving focus navigates 2x10 grid cleanly", () => {
  assert.equal(NOTE_COLORS.length, 10)
  assert.equal(moveSwatchFocus(0, "ArrowRight"), 1)
  assert.equal(moveSwatchFocus(9, "ArrowRight"), 0)
  assert.equal(moveSwatchFocus(0, "ArrowLeft"), 9)
  assert.equal(moveSwatchFocus(3, "ArrowDown"), 13)
  assert.equal(moveSwatchFocus(13, "ArrowUp"), 3)
  assert.equal(moveSwatchFocus(4, "ArrowUp"), 14)
  assert.equal(moveSwatchFocus(15, "Home"), 10)
  assert.equal(moveSwatchFocus(12, "End"), 19)
  assert.equal(moveSwatchFocus(0, "Enter"), null)
})

test("link toolbar helpers detect words under caret and normalize URLs safely", () => {
  assert.deepEqual(findWordUnderCaret("Hello world.", 8), { start: 6, end: 11, word: "world" })
  assert.deepEqual(findWordUnderCaret("Hello world.", 11), { start: 6, end: 11, word: "world" })
  assert.deepEqual(findWordUnderCaret("Hello world.", 6), { start: 6, end: 11, word: "world" })
  assert.deepEqual(findWordUnderCaret("Hello   world", 6), { start: 6, end: 6, word: "" })
  assert.deepEqual(findWordUnderCaret("", 0), { start: 0, end: 0, word: "" })
  assert.deepEqual(findWordUnderCaret("open-note-editor", 5), { start: 0, end: 16, word: "open-note-editor" })

  assert.equal(normalizeLinkUrl("example.com"), "https://example.com")
  assert.equal(normalizeLinkUrl("https://example.com/a"), "https://example.com/a")
  assert.equal(normalizeLinkUrl("mailto:hi@example.com"), "mailto:hi@example.com")
  assert.equal(normalizeLinkUrl("/docs/guide"), "/docs/guide")
  assert.equal(normalizeLinkUrl("#heading"), "#heading")
  assert.equal(normalizeLinkUrl("   "), "")
  assert.equal(normalizeLinkUrl("javascript:alert(1)"), "")
})

test("pkg:menus modules use zero react-icons, keep required exports, and pkg:menus CSS uses only tokens", async () => {
  for (const file of ["src/insert-menu.tsx", "src/selection-toolbar.tsx", "src/link-toolbar.tsx", "src/color-menu.tsx"]) {
    const src = await readFile(resolve(root, file), "utf8")
    assert.doesNotMatch(src, /react-icons/, `${file} must not import react-icons`)
  }
  const css = await readFile(resolve(root, "src/editor.css"), "utf8")
  const start = css.indexOf("/* === pkg:menus ===")
  const end = css.indexOf("/* === end pkg:menus === */")
  assert.ok(start > 0 && end > start)
  const menusCss = css.slice(start, end)
  assert.doesNotMatch(menusCss, /#[0-9a-fA-F]{3,8}\b/, "pkg:menus CSS must not contain hex color literals")
  assert.doesNotMatch(menusCss, /\brgba?\(/, "pkg:menus CSS must not contain rgb/rgba color literals")
})

test("ASTRA-F17: buildSlashMenuItems exposes 'More blocks...' on empty query and expands rare catalog with includeAll", () => {
  const editor = BlockNoteEditor.create()
  const defaultItems = getDefaultSlashMenuItems(editor)
  const initial = buildSlashMenuItems({ defaultItems, query: "", hasAi: true, includeMore: true })
  const moreRow = initial.find(item => item.key === ONE_MORE_BLOCKS_KEY)
  assert.ok(moreRow)
  assert.equal(moreRow.title, "More blocks…")

  const expanded = buildSlashMenuItems({ defaultItems, query: "", hasAi: true, includeAll: true })
  assert.ok(expanded.length > initial.length)
  assert.equal(expanded.some(item => item.key === ONE_MORE_BLOCKS_KEY), false)
  assert.ok(expanded.some(item => item.group === "More"))
})
