/** The page: two editors, the dictation, and switches for the failures. The rules of the note are in voice-note.mjs. */
import { BlockNoteEditor, createExtension } from "@blocknote/core"
import { getNoteBlockSchema } from "@phil8-li/open-note-editor/engine"
import { createNoteSync, noteSyncPlugin } from "@phil8-li/open-note-editor/sync"
import { EditorState, Plugin } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { openVoiceNote } from "./voice-note.mjs"

const $ = id => document.getElementById(id)
const faults = { offline: false, full: false, mixed: false }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

// --- The server ---------------------------------------------------------------------------------------------------

async function ask(path, body) {
  const response = await fetch(path, { signal: AbortSignal.timeout(15_000), ...(body && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) })
  const value = await response.json()
  if (!response.ok) throw Object.assign(new Error(value.message), { code: value.code })
  return value
}
const transport = { pull: since => ask(`/batches?since=${since}`), push: batch => ask("/batches", batch) }
const recording = (action, id, body) => ask(`/recordings${action}?id=${encodeURIComponent(id)}`, body)
const source = { journal: id => recording("/journal", id), acknowledge: (id, count) => recording("/acknowledge", id, { count }), cancel: id => recording("/cancel", id, {}) }

/** Lines of an open answer, until the server ends it. */
async function* linesOf(path) {
  const response = await fetch(path)
  if (!response.ok) throw new Error("The server does not have this.")
  let rest = ""
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) { const lines = (rest + text).split("\n"); rest = lines.pop(); yield* lines }
}

// --- The store: one record, one transaction -----------------------------------------------------------------------

async function openStore(name) {
  const done = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
  // The server starts with a new note each time. Notes of earlier starts are of no use.
  for (const old of await indexedDB.databases()) if (old.name.startsWith("voice-note-") && old.name !== name) indexedDB.deleteDatabase(old.name)
  const request = indexedDB.open(name, 1)
  request.onupgradeneeded = () => request.result.createObjectStore("parts")
  const db = await done(request)
  return {
    async read() { const parts = db.transaction("parts").objectStore("parts"), [base, tail] = await Promise.all([done(parts.get("base")), done(parts.get("tail"))]); return tail ? { base, tail } : null },
    write: record => new Promise((resolve, reject) => {
      if (faults.full) return reject(new Error("The disk is full."))
      const transaction = db.transaction("parts", "readwrite")
      for (const [key, value] of Object.entries(record)) transaction.objectStore("parts").put(value, key)
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error)
    }),
  }
}

// --- The editors --------------------------------------------------------------------------------------------------

function mount(element, label, plugins) {
  const editor = BlockNoteEditor.create({
    schema: getNoteBlockSchema(), trailingBlock: false, extensions: [createExtension({ key: "voiceNote", prosemirrorPlugins: plugins })],
    domAttributes: { editor: { "aria-label": label, spellcheck: "false" } },
  })
  editor.mount(element)
  return editor.prosemirrorView
}

let note = null
const preview = new Plugin({
  props: {
    decorations: state => note && DecorationSet.create(state.doc, note.previews(state).map(({ id, pos, paragraph, before = "", stable, pending, after = "" }) =>
      Decoration.widget(pos, () => {
        const part = (className, textContent = "") => Object.assign(document.createElement("span"), { className, textContent }), span = part("preview")
        span.contentEditable = "false"
        span.dataset.paragraph = String(paragraph)
        span.append(before, part("dot"), stable, part("pending", pending), after)
        return span
      }, { side: 1, key: [id, paragraph, before, stable, pending, after].join("|") }))),
  },
})

async function openOther(start) {
  const view = mount($("other"), "The note on the screen of a colleague", [noteSyncPlugin({ clientId: crypto.randomUUID(), version: start.version })])
  view.updateState(EditorState.create({ doc: view.state.schema.nodeFromJSON(start.doc), plugins: view.state.plugins }))
  return createNoteSync({ view, transport })
}

// --- What the page shows ------------------------------------------------------------------------------------------

const clock = samples => { const seconds = Math.floor(samples / 16_000); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}` }
const count = (number, one, many = `${one}s`) => `${number} ${number === 1 ? one : many}`
const REASONS = { "device-changed": "The microphone changed.", discontinuity: "The device lost this part.", overrun: "The speech was faster than the engine." }
const setText = (element, text) => { if (element.textContent !== text) element.textContent = text }

function fill(section, items) {
  section.hidden = !items.length
  const key = JSON.stringify(items.map(({ text }) => text))
  if (section.dataset.key === key) return // The focus stays on a button of the list.
  section.dataset.key = key
  section.querySelector("ul").replaceChildren(...items.map(({ text, actions = [] }) => {
    const item = document.createElement("li"), buttons = Object.assign(document.createElement("div"), { className: "row" })
    item.append(Object.assign(document.createElement("span"), { textContent: text }))
    for (const [label, run] of actions) buttons.append(Object.assign(document.createElement("button"), { type: "button", textContent: label, onclick: run }))
    if (actions.length) item.append(buttons)
    return item
  }))
}

function show() {
  if (!note) return
  const { recordings, saved, storeError, syncError, online, unsent, conflicts, canUndo, canRedo } = note.status()
  const last = recordings.at(-1), live = last?.state === "recording" && !last.cancelled
  $("record").textContent = live ? "Cancel dictation" : "Start dictation"
  $("undo").ariaDisabled = String(!canUndo)
  $("redo").ariaDisabled = String(!canRedo)
  $("listening").dataset.live = String(live)
  setText($("listening"), !last ? "Put the caret where the text goes, then start." : last.problem ? last.problem.hint
    : live ? `Listening, ${clock(last.heard)}` : last.state === "cancelled" || last.cancelled ? `Dictation cancelled. ${count(last.sentences, "sentence")} stayed.`
      : last.state === "failed" ? `The dictation stopped with an error. ${count(last.sentences, "sentence")} arrived.` : `Dictation finished. ${count(last.sentences, "sentence")}.`)
  fill($("missing"), recordings.flatMap(({ gaps }) => gaps).map(gap => ({ text: `${clock(gap.startSample)} to ${clock(gap.endSample)}. ${REASONS[gap.reason] ?? "This part has no text."}` })))
  fill($("conflicts"), conflicts.map(({ id, text }) => text
    ? { text, actions: [["Put back", () => note.resolve(id, "restore")], ["Discard", () => note.resolve(id, "discard")]] }
    : { text: "A colleague changed a line at the same time, so an undo or a format of yours had no effect.", actions: [["Dismiss", () => note.resolve(id, "discard")]] }))
  const waits = `${count(unsent, "change")} ${unsent === 1 ? "waits" : "wait"} on this device.`
  setText($("state"), storeError ? "This device cannot save your last changes. Free some space, then try again." : syncError?.code === "too-large" ? "Your changes are too large for the server. They stay on this device." : !online ? `No network. ${unsent ? waits : "Everything is sent."}`
    : ["invalid-batch", "version-gap"].includes(syncError?.code) ? "The server refuses your changes. Copy your text before you reload." : syncError ? `The server does not answer. ${unsent ? waits : ""}` : saved && !unsent ? "Saved, and sent to your colleague." : "Saving.")
  $("state").dataset.tone = storeError ? "alert" : ""
  $("retry").hidden = !storeError && !syncError && !(last?.problem && last.state === "recording")
}

// --- Dictation ----------------------------------------------------------------------------------------------------

/** Read the lines of a recording until it ends. A lost connection starts again at the first line: a repeat changes nothing. */
async function follow(id) {
  const open = () => note.status().recordings.find(entry => entry.id === id)?.state === "recording"
  let held = []
  while (open()) {
    try {
      for await (const line of linesOf(`/recordings/lines?id=${encodeURIComponent(id)}`)) {
        held.push(line)
        if (faults.mixed && Math.random() < 0.2) held.push(line)
        while (held.length > (faults.mixed ? 5 : 0)) void note.receive(held.splice(faults.mixed ? Math.floor(Math.random() * held.length) : 0, 1)[0])
      }
      for (const line of held.splice(0)) await note.receive(line)
    } catch { /* Try again below. */ }
    if (open()) await wait(1_000)
  }
}

async function main() {
  const start = await ask("/note"), store = await openStore(`voice-note-${start.noteId}`)
  note = await openVoiceNote({ mount: plugins => mount($("mine"), "Your note", [...plugins, preview]), store, transport, source, loadNote: () => start, onChange: () => queueMicrotask(show) })
  const other = await openOther(start)

  $("record").onclick = async () => {
    const last = note.status().recordings.at(-1)
    if (last?.state === "recording" && !last.cancelled) return note.cancel(last.id).catch(() => note.retry())
    const id = crypto.randomUUID()
    // Without a caret, the first empty line is the place.
    let { head } = note.view.state.selection
    if (!touched) note.view.state.doc.descendants((node, pos) => { if (!touched && node.isTextblock && !node.content.size) { head = pos + 1; touched = true } })
    await note.start(id, head)
    await recording("", id, {}).catch(() => {})
    void follow(id)
  }
  let touched = note.status().recordings.length > 0
  $("mine").addEventListener("focusin", () => { touched = true })
  $("undo").onclick = () => { note.undo() }
  $("redo").onclick = () => { note.redo() }
  $("mine").addEventListener("keydown", event => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z" || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    if (event.shiftKey) note.redo()
    else note.undo()
  }, true)
  for (const box of document.querySelectorAll(".faults input")) box.checked = false // A browser can keep them over a reload.
  $("retry").onclick = () => { void note.retry() }
  $("offline").onchange = ({ target }) => { faults.offline = target.checked; note.setOnline(!target.checked) }
  $("full").onchange = ({ target }) => { faults.full = target.checked }
  $("mixed").onchange = ({ target }) => { faults.mixed = target.checked }
  $("crash").onclick = () => location.reload()

  for (const { id, state } of note.status().recordings) if (state === "recording") void follow(id)
  show()
  document.body.dataset.ready = "true"
  // News of the server, for both editors. After a lost connection both ask again.
  for (;;) {
    try { for await (const _version of linesOf("/news")) { if (!faults.offline) void note.sync(); other.notify() } } catch { /* Try again below. */ }
    await wait(1_000)
    if (!faults.offline) void note.sync()
  }
}

main().catch(error => { $("state").textContent = `The note did not open. ${error.message}` })
