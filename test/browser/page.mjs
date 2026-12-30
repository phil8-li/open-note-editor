// Bundles the built package with a small host page and opens it in a real headless Chrome through the DevTools protocol.
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { demoDependencies } from "../../scripts/demo-dependencies.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const places = [
  process.env.CHROME_BIN, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
]

const HOST = `
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "./src/editor.css"
import { createElement } from "react"
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import { TextSelection } from "@tiptap/pm/state"
import { CellSelection, TableMap } from "@tiptap/pm/tables"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { NoteEditor } from "./dist/index.js"
import * as engine from "./dist/engine/index.js"
import * as sync from "./dist/sync.js"

let root, props, editor
const host = window.host = { engine, sync, errors: [], changes: 0, last: null, format: null, pause: ms => new Promise(done => setTimeout(done, ms)) }
addEventListener("error", event => host.errors.push(String(event.message)))
host.view = () => editor.prosemirrorView
host.undo = () => editor.undo()
host.redo = () => editor.redo()
host.tableNote = count => [{
  id: "grid", type: "table", content: {
    type: "tableContent", columnWidths: [200, 180],
    rows: Array.from({ length: count }, (_, i) => ({ cells: ["Row " + i, "Item " + i] })),
  },
}, { id: "end", type: "paragraph", content: "End" }]
host.focusCell = row => {
  const view = host.view(), { doc } = view.state, map = TableMap.get(doc.nodeAt(2))
  const from = 3 + map.map[row * map.width], to = from + doc.nodeAt(from).nodeSize
  const focusable = DecorationSet.create(doc, [Decoration.node(from, to, { tabindex: "-1" })])
  view.setProps({ decorations: state => state.doc === doc ? focusable : null })
  const cell = view.nodeDOM(from)
  cell.focus({ preventScroll: true })
  return cell
}
host.tableSelection = (first, last = first, cells = false) => {
  const view = host.view(), { doc } = view.state, table = doc.firstChild.firstChild.firstChild
  const map = TableMap.get(table), start = 3 // doc > blockGroup > blockContainer > table
  const at = (row, column) => start + map.map[row * map.width + column]
  const selection = cells ? CellSelection.create(doc, at(first, 0), at(last, 1))
    : TextSelection.create(doc, at(first, 0) + 2, at(last, 0) + (first === last ? 2 : 5))
  view.focus()
  const tr = view.state.tr.setSelection(selection)
  view.dispatch(first === last ? tr.scrollIntoView() : tr)
}
host.render = next => {
  props = { ...props, ...next }
  flushSync(() => root.render(createElement(NoteEditor, {
    noteId: "note", editorRef: value => { editor = value }, formatHandleRef: value => { host.format = value },
    onChange: snapshot => { host.changes++; host.last = snapshot }, ...props,
  })))
}
host.unmount = () => { root?.unmount(); root = null }
host.mount = async next => {
  root?.unmount()
  props = {}
  root = createRoot(document.getElementById("root"), { onUncaughtError: error => host.errors.push(error.message) })
  host.render(next)
  await host.pause(100)
}
host.blocks = () => { const all = []; host.view().state.doc.firstChild.forEach(node => all.push({ id: node.attrs.id, type: node.firstChild.type.name, text: node.firstChild.textContent })); return all }
host.at = id => { let at = -1; host.view().state.doc.descendants((node, pos) => { if (at < 0 && node.type.name === "blockContainer" && node.attrs.id === id) at = pos; return at < 0 }); return at }
host.caret = id => {
  const view = host.view(), pos = host.at(id)
  view.focus()
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 2 + view.state.doc.nodeAt(pos).firstChild.content.size)).scrollIntoView())
}
host.press = (label, scope = document) => {
  const button = [...scope.querySelectorAll("button")].find(item => item.textContent.trim().startsWith(label))
  if (!button) throw new Error("No button " + label)
  button.click()
}
host.bullets = async sources => ({ blocks: sources.map(source => ({ id: source.id, segments: [{ text: source.text, kind: "bulletListItem" }] })) })
host.ready = true
`

/** Opens a page with `source` as its script. `modules` are more files that it can import, for example `{ "sample:note.tsx": text }`. */
export async function openHost(source = HOST, modules = {}, limit = 180_000) {
  const chromePath = places.find(path => path && existsSync(path))
  if (!chromePath) throw new Error("These tests need Google Chrome or Chromium. Install one, or set CHROME_BIN to its path.")
  const { outputFiles } = await build({
    stdin: { contents: source, resolveDir: root, loader: "js" }, jsx: "automatic",
    outdir: "/bundle", bundle: true, write: false, splitting: true, format: "esm", target: "es2022", conditions: ["style"],
    define: { "process.env.NODE_ENV": '"production"' }, plugins: [demoDependencies, {
      name: "given-modules",
      setup(build) {
        build.onResolve({ filter: /^sample:/ }, ({ path }) => ({ path, namespace: "given" }))
        build.onLoad({ filter: /.*/, namespace: "given" }, ({ path }) => ({ contents: modules[path], resolveDir: root, loader: "tsx" }))
      },
    }], logLevel: "error",
    loader: { ".woff": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl" },
  })
  const files = new Map(outputFiles.map(file => [file.path.replaceAll("\\", "/").replace(/^.*\/bundle/, ""), file.contents]))
  const server = http.createServer((request, response) => {
    const body = files.get(request.url)
    if (body) response.writeHead(200, { "content-type": request.url.endsWith(".css") ? "text/css" : "text/javascript" }).end(body)
    else if (request.url !== "/") response.writeHead(404).end()
    else response.writeHead(200, { "content-type": "text/html" }).end(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/stdin.css"><div id="root" style="max-width:760px;margin:0 auto"></div><script type="module" src="/stdin.js"></script>')
  })
  await new Promise((done, reject) => server.once("error", reject).listen(0, "127.0.0.1", done))

  const profile = mkdtempSync(join(tmpdir(), "note-editor-test-"))
  const chrome = spawn(chromePath, [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run",
    `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--window-size=1280,900", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] })
  const exited = new Promise(done => { chrome.once("exit", done); chrome.once("error", done) })
  // A test process that ends early, for example by an error outside of a test, must not leave Chrome behind.
  const kill = () => chrome.kill("SIGKILL")
  process.once("exit", kill)
  const close = async () => {
    process.off("exit", kill)
    server.closeAllConnections()
    server.close()
    chrome.kill("SIGKILL")
    await exited
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  }
  try {
    const browserUrl = await new Promise((resolve, reject) => {
      let log = ""
      chrome.stderr.on("data", chunk => {
        log += chunk
        const url = log.match(/DevTools listening on (ws:\/\/\S+)/)?.[1]
        if (url) resolve(url)
      })
      chrome.once("error", reject)
      chrome.once("exit", code => reject(new Error(`Chrome ended with code ${code}: ${log.slice(-500)}`)))
    })
    const pages = await (await fetch(`http://${new URL(browserUrl).host}/json/list`)).json()
    const socket = new WebSocket(pages.find(page => page.type === "page").webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
    const waiting = new Map()
    let last = 0
    socket.onmessage = ({ data }) => {
      const { id, error, result } = JSON.parse(data)
      const call = waiting.get(id)
      if (error) call?.reject(new Error(error.message))
      else call?.resolve(result)
    }
    // A page that does not answer, or a Chrome that is gone, is a failed test and not a test that never ends.
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++last, timer = setTimeout(() => settle(reject)(new Error(`The page did not answer ${method} in ${limit / 1000} s.`)), limit)
      const settle = done => value => { clearTimeout(timer); waiting.delete(id); done(value) }
      waiting.set(id, { resolve: settle(resolve), reject: settle(reject) })
      socket.send(JSON.stringify({ id, method, params }))
    })
    socket.onclose = () => { for (const { reject } of [...waiting.values()]) reject(new Error("Chrome closed the connection.")) }
    /** Runs a function in the page. Its arguments and its result are JSON. */
    const run = async (callback, ...args) => {
      const { result, exceptionDetails } = await send("Runtime.evaluate", {
        expression: `(${callback})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true,
      })
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    }
    // Find tests that only pass on a fast computer: NOTE_TEST_CPU_SLOWDOWN=8 node --test test/browser/*.test.mjs
    const rate = Number(process.env.NOTE_TEST_CPU_SLOWDOWN)
    if (rate > 1) await send("Emulation.setCPUThrottlingRate", { rate })
    await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/` })
    for (const end = Date.now() + 60_000; !await run(() => Boolean(window.host?.ready)).catch(() => false);) {
      if (Date.now() > end) throw new Error("The host page did not start.")
      await new Promise(done => setTimeout(done, 100))
    }
    return {
      run, send, close,
      type: text => send("Input.insertText", { text }),
      compose: text => send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length }),
    }
  } catch (error) {
    await close()
    throw error
  }
}
