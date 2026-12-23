/**
 * One note that survives a lost network and a closed page. It types offline, restarts from the storage,
 * reconnects, and then shows the one edit that sync could not place and puts it back.
 *
 * In a browser, `view` is the `EditorView` of the mounted editor, the storage is IndexedDB, and the transport
 * calls your server. Send a cursor next to the batches if you want one: a host can send a `NoteAnchor` from `./engine`.
 *
 * Run: `node examples/offline-note.mjs`
 */
import assert from "node:assert/strict"
import { realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { BlockNoteEditor } from "@blocknote/core"
import { history } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import { createNoteAuthority, createNoteSync, loadNoteSync, noteSyncPlugin } from "../dist/sync.js"

const textOf = doc => doc.textBetween(0, doc.content.size, " | ")

/** Open the note: from the storage when it is there, else from the document of the server. */
async function openNote({ storage, server, clientId, schema }) {
  const saved = await loadNoteSync(storage, "my-note", schema) ?? { clientId, version: server.version, doc: server.doc, pending: [] }
  const view = {
    state: EditorState.create({ doc: saved.doc, plugins: [history(), noteSyncPlugin(saved)] }),
    dispatch(tr) { this.state = this.state.apply(tr) },
  }
  const { tr } = view.state
  for (const step of saved.pending) tr.step(step)
  view.dispatch(tr)
  return { view, sync: createNoteSync({ view, transport: server, storage, key: "my-note" }) }
}

const mapStorage = map => ({ get: async key => map.get(key) ?? null, set: async (key, value) => { map.set(key, value) }, delete: async key => { map.delete(key) } })

function findBlock(doc, id) {
  let found = null
  doc.descendants((node, pos) => { if (node.type.name === "blockContainer" && node.attrs.id === id) found = { node, pos } })
  return found
}
function type(view, id, text) {
  const { node, pos } = findBlock(view.state.doc, id)
  view.dispatch(view.state.tr.insertText(text, pos + 2 + node.firstChild.content.size))
}

export async function runOfflineScenario(log = () => {}) {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema(), initialContent: [
    { id: "plan", type: "paragraph", content: "Plan" }, { id: "list", type: "paragraph", content: "Milk" },
  ] })
  const { doc } = editor.prosemirrorState, { schema } = doc.type
  const server = createNoteAuthority({ doc }), device = new Map()

  let mine = await openNote({ storage: mapStorage(device), server, clientId: "laptop", schema })
  mine.sync.setOnline(false)
  type(mine.view, "plan", " for Monday")
  type(mine.view, "list", ", bread")
  const offline = await mine.sync.flush()
  log(`1. Offline: ${textOf(mine.view.state.doc)}  (${offline.pendingSteps} edits wait, saved on the device: ${offline.durable})`)
  await mine.sync.close()

  mine = await openNote({ storage: mapStorage(device), server, clientId: "laptop", schema })
  mine.sync.setOnline(false)
  log(`2. After a restart: ${textOf(mine.view.state.doc)}`)
  assert.equal(textOf(mine.view.state.doc), "Plan for Monday | Milk, bread")

  const phone = await openNote({ storage: mapStorage(new Map()), server, clientId: "phone", schema })
  const { pos, node } = findBlock(phone.view.state.doc, "list")
  phone.view.dispatch(phone.view.state.tr.delete(pos, pos + node.nodeSize))
  await phone.sync.flush()
  log(`3. Meanwhile the phone deletes the list: ${textOf(server.doc)}`)

  mine.sync.setOnline(true)
  await mine.sync.flush()
  const [conflict] = mine.sync.conflicts()
  log(`4. Online again: ${textOf(mine.view.state.doc)}  (not placed: "${conflict.text}", because of ${conflict.reason})`)

  assert.equal(mine.sync.resolve(conflict.id, "restore"), true)
  await mine.sync.flush()
  await phone.sync.flush()
  log(`5. Restored on both devices: ${textOf(phone.view.state.doc)}`)
  assert.ok(phone.view.state.doc.eq(server.doc) && mine.view.state.doc.eq(server.doc))
  await Promise.all([mine.sync.close(), phone.sync.close()])
  return textOf(server.doc)
}

if (import.meta.main || (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)) await runOfflineScenario(console.log)
