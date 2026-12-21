import assert from "node:assert/strict"
import { readFile, readdir } from "node:fs/promises"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { buildInertEditorShell, editorShellsWithoutBlockGroup } from "../dist/inert-editor-shell.js"

const root = fileURLToPath(new URL("../", import.meta.url))

// ---------------------------------------------------------------------------------------------
// Minimal DOM double: class selectors, attributes, children, rects.
// ---------------------------------------------------------------------------------------------

class El {
  constructor(doc, tag) {
    this.ownerDocument = doc
    this.tagName = tag.toUpperCase()
    this.className = ""
    this.attrs = new Map()
    this.children = []
    this.parentNode = null
    this.rect = null
  }
  setAttribute(name, value) { this.attrs.set(name, String(value)) }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })) }
  appendChild(child) {
    child.parentNode = this
    this.children.push(child)
    return child
  }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]) }
  querySelectorAll(selector) {
    const token = /^\.([\w-]+)$/.exec(selector.trim())?.[1]
    if (!token) throw new Error(`unsupported selector ${selector}`)
    return this.descendants().filter(el => el.className.split(/\s+/).includes(token))
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
  getBoundingClientRect() {
    const r = this.rect ?? { x: 0, y: 0, w: 0, h: 0 }
    return { left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h, width: r.w, height: r.h, x: r.x, y: r.y }
  }
}

function createDocument() {
  const doc = { createElement: tag => new El(doc, tag) }
  doc.documentElement = new El(doc, "html")
  doc.body = doc.documentElement.appendChild(new El(doc, "body"))
  doc.querySelectorAll = selector => doc.documentElement.querySelectorAll(selector)
  return doc
}

/** A live BlockNote editor: `.bn-container > .bn-editor > .bn-block-group > .bn-block-outer`. */
function mountLiveEditor(doc) {
  const container = doc.body.appendChild(doc.createElement("div"))
  container.className = "bn-container bn-mantine one-note"
  container.setAttribute("data-color-scheme", "dark")
  container.setAttribute("data-mantine-color-scheme", "dark")
  container.setAttribute("aria-label", "not copied")
  const editor = container.appendChild(doc.createElement("div"))
  editor.className = "tiptap ProseMirror bn-editor bn-default-styles ProseMirror-focused"
  editor.rect = { x: 300, y: 100, w: 720, h: 900 }
  const group = editor.appendChild(doc.createElement("div"))
  group.className = "bn-block-group"
  group.setAttribute("data-node-type", "blockGroup")
  group.rect = { x: 300, y: 100, w: 720, h: 900 }
  const outer = group.appendChild(doc.createElement("div"))
  outer.className = "bn-block-outer"
  outer.setAttribute("data-node-type", "blockOuter")
  return { container, editor, group }
}

// ---------------------------------------------------------------------------------------------
// BlockNote's own side-menu lookup, read from the pinned @blocknote/core build (not a copy), so
// this test fails if the shell ever again leaves a `.bn-editor` without a `.bn-block-group`.
// ---------------------------------------------------------------------------------------------

async function loadBlockNoteFindClosestEditorElement() {
  const dist = resolve(root, "node_modules/@blocknote/core/dist")
  for (const file of await readdir(dist)) {
    if (!file.endsWith(".js")) continue
    const source = await readFile(resolve(dist, file), "utf8")
    const head = "findClosestEditorElement = (e) => {"
    const at = source.indexOf(head)
    if (at < 0) continue
    let depth = 0
    let end = -1
    for (let i = at + head.length - 1; i < source.length; i++) {
      if (source[i] === "{") depth++
      else if (source[i] === "}" && --depth === 0) {
        end = i
        break
      }
    }
    assert.ok(end > at, "BlockNote's findClosestEditorElement body is readable")
    const body = source.slice(at + head.length, end)
    assert.match(body, /querySelectorAll\("\.bn-editor"\)/, "BlockNote still walks every .bn-editor in the document")
    assert.match(body, /querySelector\("\.bn-block-group"\)\.getBoundingClientRect\(\)/, "BlockNote still measures each editor's block group")
    // eslint-disable-next-line no-new-func
    const fn = new Function("e", body)
    return (documentRoot, point) => fn.call({ pmView: { root: documentRoot } }, point)
  }
  throw new Error("findClosestEditorElement not found in @blocknote/core/dist")
}

const findClosestEditorElement = await loadBlockNoteFindClosestEditorElement()

/** Mounts one shell the way the scoped stage / landing overlay does and appends a clone into it. */
function mountShell(doc, live, kind) {
  const stage = doc.body.appendChild(doc.createElement("div"))
  stage.className = kind === "landing" ? "one-landing" : "one-format-stage"
  const shell = buildInertEditorShell(doc, live.container, live.editor, {
    root: `one-${kind}-root`,
    doc: `one-${kind}-doc`,
    group: `one-${kind}-group`,
  })
  stage.appendChild(shell.root)
  shell.doc.rect = { x: 300, y: 380, w: 720, h: 120 }
  shell.group.rect = { x: 300, y: 380, w: 720, h: 120 }
  const clone = shell.group.appendChild(doc.createElement("div"))
  clone.className = "bn-block-outer"
  return shell
}

test("an inert editor shell nests its clones in a .bn-block-group, like the live editor", () => {
  const doc = createDocument()
  const live = mountLiveEditor(doc)
  const shell = buildInertEditorShell(doc, live.container, live.editor, { root: "one-scope-root", doc: "one-scope-doc", group: "one-scope-group" })

  assert.equal(shell.root.children[0], shell.doc, "root > doc")
  assert.equal(shell.doc.children[0], shell.group, "doc > group")
  assert.deepEqual(shell.root.className.split(" "), ["bn-container", "bn-mantine", "one-note", "one-scope-root"])
  assert.equal(shell.root.getAttribute("data-color-scheme"), "dark", "container data-* attributes carry the theme")
  assert.equal(shell.root.getAttribute("aria-label"), null, "only data-* attributes are copied")
  assert.ok(shell.doc.className.split(" ").includes("bn-editor"), "the shell keeps .bn-editor, so clones keep the live typography")
  assert.ok(!shell.doc.className.includes("ProseMirror-focused"), "the copy never looks focused")
  assert.ok(!/\s{2}/.test(shell.doc.className), "no doubled spaces left where the focus class was")
  assert.deepEqual(shell.group.className.split(" "), ["bn-block-group", "one-scope-group"])
  assert.equal(shell.group.getAttribute("data-node-type"), "blockGroup")
  assert.deepEqual(editorShellsWithoutBlockGroup(shell.root), [], "every .bn-editor copy owns a .bn-block-group")

  // No live block group to copy (or no container): the shell still has one.
  const bare = doc.createElement("div")
  bare.className = "bn-editor"
  const fallback = buildInertEditorShell(doc, null, bare, { root: "r", doc: "d", group: "g" })
  assert.deepEqual(fallback.root.className.split(" "), ["bn-container", "bn-root", "r"])
  assert.deepEqual(fallback.group.className.split(" "), ["bn-block-group", "g"])
  assert.equal(fallback.group.getAttribute("data-node-type"), "blockGroup")
})

test("F1: BlockNote's document-wide mousemove lookup never throws while scoped or landing shells are mounted", () => {
  const doc = createDocument()
  const live = mountLiveEditor(doc)
  mountShell(doc, live, "scope") // raw layer
  mountShell(doc, live, "scope") // formatted layer
  mountShell(doc, live, "landing")
  assert.equal(doc.querySelectorAll(".bn-editor").length, 4, "the live editor plus three overlay shells")
  assert.deepEqual(editorShellsWithoutBlockGroup(doc.documentElement), [])

  const points = [
    { clientX: 500, clientY: 420 }, // inside the scoped band, over the live editor too
    { clientX: 40, clientY: 30 }, // far outside every editor
    { clientX: 1300, clientY: 950 },
    { clientX: 660, clientY: 150 }, // inside the live editor, above the band
  ]
  for (const point of points) {
    let result
    assert.doesNotThrow(() => { result = findClosestEditorElement(doc, point) }, `mousemove at ${point.clientX},${point.clientY}`)
    assert.ok(result?.element, "a closest editor is always found")
  }
  // A tie inside the band resolves to the live editor (first in document order), so the side
  // menu keeps tracking the real editor rather than an overlay copy.
  assert.equal(findClosestEditorElement(doc, { clientX: 500, clientY: 420 }).element, live.editor)
  assert.equal(findClosestEditorElement(doc, { clientX: 660, clientY: 150 }).element, live.editor)
})

test("F1 mutation check: the old shell (a .bn-editor copy holding clones directly) makes BlockNote throw", () => {
  const doc = createDocument()
  const live = mountLiveEditor(doc)
  const stage = doc.body.appendChild(doc.createElement("div"))
  const oldDoc = stage.appendChild(doc.createElement("div"))
  oldDoc.className = "tiptap ProseMirror bn-editor bn-default-styles one-scope-doc"
  oldDoc.appendChild(doc.createElement("div")).className = "bn-block-outer"
  assert.deepEqual(editorShellsWithoutBlockGroup(doc.documentElement), [oldDoc], "the guard finds the bad shell")
  assert.throws(
    () => findClosestEditorElement(doc, { clientX: 500, clientY: 420 }),
    { name: "TypeError", message: /getBoundingClientRect/ },
    "the round-1 pageerror reproduces against BlockNote's real lookup",
  )
  void live
})

test("F1: note-editor builds both overlay shells through buildInertEditorShell and appends clones to the group", async () => {
  const src = await readFile(resolve(root, "src/note-editor.tsx"), "utf8")
  const loader = await readFile(resolve(root, "src/transition-loader.ts"), "utf8")
  assert.match(loader, /import\("\.\/inert-editor-shell\.ts"\)/)
  assert.match(src, /import \{ buildInertEditorShell, .* \} from "\.\/transition-loader\.ts"/)
  assert.doesNotMatch(src, /editorEl\.className/, "no hand-built .bn-editor class copy is left")

  const scope = src.slice(src.indexOf("function makeScopeLayer("), src.indexOf("function startScopedFormatTransition("))
  assert.match(scope, /buildInertEditorShell\(document, container, editorEl, \{[^}]*group: "one-scope-group"/s)
  assert.match(scope, /return \{ wrap, doc: shell\.group \}/, "scoped clones are appended into the block group")

  const landing = src.slice(src.indexOf("function startLanding("), src.indexOf("function FormatReview("))
  assert.match(landing, /buildInertEditorShell\(document, container, editorEl, \{[^}]*group: "one-landing-group"/s)
  assert.match(landing, /group\.appendChild\(clone\)/, "landing clones are appended into the block group")
  assert.doesNotMatch(landing, /\bdoc\.appendChild\(clone\)/)

  const css = await readFile(resolve(root, "src/editor.css"), "utf8")
  assert.match(css, /\.one-landing-group,\s*\.one-scope-group\s*\{[^}]*position: absolute !important;[^}]*inset: 0;/s,
    "the group fills its shell, so clone coordinates are unchanged")
})
