import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { BlockNoteEditor, BlockNoteSchema, defaultStyleSpecs } from "@blocknote/core"
import { getDefaultSlashMenuItems } from "@blocknote/core/extensions"
import { Schema } from "@tiptap/pm/model"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { history, undo } from "@tiptap/pm/history"
import { canTurnIntoBlocks, createBlockAlignmentTransaction } from "../dist/block-actions.js"
import { executeTurnIntoBlocks } from "../dist/turn-into.js"
import { canComment, clearSelectionFormatting, isCommentShortcut, selectedTextBlocks, selectionColorKinds } from "../dist/selection-commands.js"

import { moveSwatchFocus, NOTE_COLORS } from "../dist/color-menu.js"
import { NOTE_BLOCK_TYPES } from "../dist/editor-ui.js"
import { buildSlashMenuItems, CATALOG_TO_BN_KEY, ONE_MORE_BLOCKS_KEY } from "../dist/insert-menu.js"
import { canApplyLink, selectedLinkUrl } from "../dist/link-controller.js"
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
  for (const columns of [5, 10]) {
    assert.equal(moveSwatchFocus(10, "ArrowRight", columns, true), 10 + columns - 1)
    assert.equal(moveSwatchFocus(10, "ArrowLeft", columns, true), 11)
    assert.equal(moveSwatchFocus(10, "ArrowUp", columns, true), 10 - columns)
  }
})

test("a selection URL requires the same link on all text across styles and blocks", () => {
  const link = (content, href = "/a") => ({ type: "link", href, content })
  const editor = BlockNoteEditor.create({ initialContent: [
    { type: "paragraph", content: [link("A"), link("B", "/b"), " ", link("C")] },
    { type: "paragraph", content: [link([{ type: "text", text: "D", styles: { bold: true } }]), link("E")] },
  ] })
  const { doc } = editor.prosemirrorState
  const url = (from, to) => selectedLinkUrl({ doc, selection: TextSelection.create(doc, from, to) })
  assert.equal(url(3, 5), "")
  assert.equal(url(6, 4), "")
  assert.equal(url(5, 7), "")
  assert.equal(url(13, 6), "/a")
  assert.equal(url(3, 13), "")
  assert.ok(canApplyLink(doc, 3, 13))
  for (const middle of [
    { type: "codeBlock", content: "code" },
    { type: "paragraph", content: [{ type: "text", text: "code", styles: { code: true } }] },
  ]) {
    const { doc } = BlockNoteEditor.create({ initialContent: [
      { type: "paragraph", content: [link("A")] }, middle, { type: "paragraph", content: [link("B")] },
    ] }).prosemirrorState
    assert.equal(canApplyLink(doc, 3, doc.content.size - 3), false)
    assert.equal(canApplyLink(doc, 3, 4), true)
  }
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
  const menusCss = css.slice(start, end) + await readFile(resolve(root, "src/toolbar.css"), "utf8")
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

test("selection commands keep links, other marks and unselected text through clear and undo", () => {
  const schema = new Schema({
    nodes: { doc: { content: "text*" }, text: {} },
    marks: { bold: {}, code: {}, textColor: {}, link: {}, preservedStyles: {}, annotation: {} },
  })
  const marks = Object.values(schema.marks).map(type => type.create())
  const doc = schema.node("doc", null, schema.text("abcdef", marks))
  assert.equal(canComment(EditorState.create({ doc })), false)
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, 5, 1), plugins: [history()] })
  assert.equal(canComment(state), true)
  state = state.apply(clearSelectionFormatting(state))
  assert.equal(state.selection.anchor, 5)
  assert.equal(state.selection.head, 1)
  assert.deepEqual(state.doc.child(1).marks.map(mark => mark.type.name), ["link", "preservedStyles", "annotation"])
  assert.deepEqual(state.doc.child(0).marks, marks)
  assert.deepEqual(state.doc.child(2).marks, marks)
  assert.equal(clearSelectionFormatting(state), null)
  assert.ok(undo(state, tr => { state = state.apply(tr) }))
  assert.ok(state.doc.eq(doc))
})

test("the comment shortcut accepts Option-modified M and ignores composition and repeats", () => {
  const mac = { key: "µ", code: "KeyM", altKey: true, metaKey: true, ctrlKey: false }
  const pc = { key: "m", altKey: true, ctrlKey: true, metaKey: false }
  assert.equal(isCommentShortcut(mac, true), true)
  assert.equal(isCommentShortcut(pc, false), true)
  assert.equal(isCommentShortcut({ ...pc, key: "µ", code: "KeyM", getModifierState: key => key === "AltGraph" }, false), false)
  assert.equal(isCommentShortcut(mac, false), false)
  assert.equal(isCommentShortcut(pc, true), false)
  for (const override of [{ altKey: false }, { repeat: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    assert.equal(isCommentShortcut({ ...mac, ...override }, true), false)
  }
})

test("list conversion refuses the entire range when it crosses a table or image", () => {
  for (const middle of [
    { type: "table", content: { type: "tableContent", rows: [{ cells: ["A", "B"] }] } },
    { type: "image" },
  ]) {
    const editor = BlockNoteEditor.create({ initialContent: [
      { id: "a", type: "paragraph", content: "Before" },
      { id: "middle", ...middle },
      { id: "z", type: "paragraph", content: "After" },
    ] })
    const { doc } = editor.prosemirrorState
    for (const ends of [[4, doc.content.size - 4], [doc.content.size - 4, 4]]) {
      editor.transact(tr => tr.setSelection(TextSelection.create(doc, ...ends)))
      const blocks = selectedTextBlocks(editor.prosemirrorState)
      assert.deepEqual(blocks.map(b => b.type), ["paragraph", middle.type, "paragraph"])
      assert.equal(canTurnIntoBlocks(blocks), false)
      assert.equal(executeTurnIntoBlocks(editor, blocks.map(b => b.id), { type: "bulletListItem" }), false)
      assert.ok(editor.prosemirrorState.doc.eq(doc))
    }
  }
})

test("alignment and list conversion include selected descendants only, in either direction", () => {
  const editor = BlockNoteEditor.create({ initialContent: [
    { id: "p", type: "paragraph", content: "Parent", children: [
      { id: "c", type: "paragraph", content: "Child" },
      { id: "s", type: "paragraph", content: "Sibling" },
    ] },
  ] })
  const select = (anchor, head) => {
    editor.transact(tr => tr.setSelection(TextSelection.create(tr.doc, anchor, head)))
    return selectedTextBlocks(editor.prosemirrorState).map(b => b.id)
  }
  assert.deepEqual(select(14, 16), ["c"])
  assert.deepEqual(select(15, 4), ["p", "c"])
  const ids = select(4, 15)
  const tr = createBlockAlignmentTransaction(editor.prosemirrorState, ids, "center", "left")
  const next = editor.prosemirrorState.apply(tr)
  assert.deepEqual(selectedTextBlocks(next).map(b => [b.id, b.props.textAlignment]), [["p", "center"], ["c", "center"]])
  const aligned = []
  tr.doc.descendants(node => { if (node.isTextblock) aligned.push(node.attrs.textAlignment) })
  assert.deepEqual(aligned, ["center", "center", "left"])
  assert.ok(executeTurnIntoBlocks(editor, ids, { type: "numberedListItem" }))
  assert.deepEqual(["p", "c", "s"].map(id => editor.getBlock(id).type), ["numberedListItem", "numberedListItem", "paragraph"])
})

test("typing immediately after a conversion undoes separately from the entire conversion", () => {
  for (const ids of [["a"], ["a", "b"]]) {
    const editor = BlockNoteEditor.create({ initialContent: ids.map(id => ({ id, type: "paragraph", content: "word" })) })
    const view = editor.prosemirrorView
    view.updateState(view.state.reconfigure({ plugins: [history({ newGroupDelay: 60000 })] }))
    const original = view.state.doc
    Object.defineProperty(editor, "prosemirrorView", { configurable: true, value: { composing: true } })
    assert.equal(executeTurnIntoBlocks(editor, ids, { type: "bulletListItem" }), false)
    delete editor.prosemirrorView
    assert.ok(view.state.doc.eq(original))
    assert.ok(executeTurnIntoBlocks(editor, ids, { type: "bulletListItem" }))
    const converted = view.state.doc
    view.dispatch(view.state.tr.insertText("!", 7))
    assert.ok(undo(view.state, tr => view.dispatch(tr)))
    assert.ok(view.state.doc.eq(converted))
    assert.ok(undo(view.state, tr => view.dispatch(tr)))
    assert.ok(view.state.doc.eq(original))
  }
})

test("nested list conversion resolves all targets in one walk and makes one change", t => {
  const children = Array.from({ length: 80 }, (_, i) => ({ id: "child" + i, type: "paragraph", content: "Child" }))
  const editor = BlockNoteEditor.create({ initialContent: [{ id: "p", type: "paragraph", content: "Parent", children }] })
  const ids = ["p", ...children.map(child => child.id)]
  let changes = 0
  editor.onChange(() => changes++)
  const walk = t.mock.method(Object.getPrototypeOf(editor.prosemirrorState.doc), "descendants")
  assert.ok(executeTurnIntoBlocks(editor, ids, { type: "bulletListItem" }))
  assert.equal(walk.mock.callCount(), 1)
  assert.equal(changes, 1)
  const [parent] = editor.document
  assert.deepEqual([parent, ...parent.children].map(block => block.type), ids.map(() => "bulletListItem"))
})

test("selection colors require editable string marks, independently for each row", () => {
  for (const names of [[], ["backgroundColor"], ["textColor"], ["textColor", "backgroundColor"]]) {
    const styleSpecs = Object.fromEntries(names.map(name => [name, defaultStyleSpecs[name]]))
    const editor = BlockNoteEditor.create({ schema: BlockNoteSchema.create({ styleSpecs }) })
    assert.deepEqual(selectionColorKinds(editor), names)
    assert.deepEqual(selectionColorKinds({ schema: editor.schema, isEditable: false }), [])
  }
})
