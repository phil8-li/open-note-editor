# Sync

`@phil8-li/open-note-editor/sync` is optional. It keeps one note the same on several devices and people. A person can edit without a network, close the page, and come back. It is about 19 kB of code after gzip, and imports only ProseMirror.

**How it works.** A server puts all edits in one order. Each device has a queue of its own edits that the server does not have. When edits of others arrive, the device rebases its queue on them. An edit that has no place any more comes back to you as a conflict, with its text.

**What it is not.** It is no CRDT, and it cannot work without a server. The package has a server for tests, not one for production. It has no shared cursors, no list of who is online, no accounts and no encryption. It does not coordinate two tabs that use the same storage key.

## A complete run

A server with three routes and two devices, in one file. `createNoteAuthority` is the server for tests: it keeps everything in memory.

```js
import http from "node:http"
import { history } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { applyNoteOperations, noteBlocks, noteToMarkdown, openNote } from "@phil8-li/open-note-editor/engine"
import { createNoteAuthority, createNoteSync, noteSyncPlugin } from "@phil8-li/open-note-editor/sync"

// The server.
const note = createNoteAuthority({ doc: openNote([{ id: "list", type: "paragraph", content: "Milk" }]).doc })
const server = http.createServer(async (request, response) => {
  const answer = (code, value) => response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(value))
  try {
    // Check here that the caller may read or write this note.
    if (request.url === "/note") return answer(200, { version: note.version, doc: note.doc.toJSON() })
    if (request.method === "GET") return answer(200, await note.pull(Number(request.url.split("since=")[1])))
    let body = ""
    for await (const part of request) body += part
    answer(200, await note.push(JSON.parse(body)))
  } catch ({ code, message }) { answer(409, { code, message }) }
})
await new Promise(done => server.listen(0, "127.0.0.1", done))
const url = `http://127.0.0.1:${server.address().port}`

// The transport of a device: two calls, each with a time limit.
async function ask(path, signal, options) {
  const response = await fetch(url + path, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) })
  const body = await response.json()
  if (!response.ok) throw Object.assign(new Error(body.message), { code: body.code })
  return body
}
const transport = {
  pull: (since, signal) => ask(`/batches?since=${since}`, signal),
  push: (batch, signal) => ask("/batches", signal, { method: "POST", body: JSON.stringify(batch) }),
}

// A device. In a page, `view` is the view of the open editor.
async function open(clientId) {
  const { version, doc } = await (await fetch(`${url}/note`)).json()
  const view = {
    state: EditorState.create({ doc: note.doc.type.schema.nodeFromJSON(doc), plugins: [history(), noteSyncPlugin({ clientId, version })] }),
    dispatch(transaction) { this.state = this.state.apply(transaction) },
  }
  return { view, sync: createNoteSync({ view, transport }) }
}
const text = ({ view }) => noteToMarkdown(noteBlocks(view.state.doc))
const write = ({ view }, at, word) => view.dispatch(applyNoteOperations(view.state, [{ type: "replaceText", id: "list", from: at, to: at, expect: "", text: word }]).transaction)

const laptop = await open("laptop"), phone = await open("phone")
laptop.sync.setOnline(false)
write(laptop, 4, ", bread")
write(phone, 0, "Oat ")
await phone.sync.flush()
console.log(`laptop, offline: ${text(laptop)} (${laptop.sync.status().pendingSteps} edit waits)`)

laptop.sync.setOnline(true)
await laptop.sync.flush()
await phone.sync.flush()
console.log(`laptop, ${laptop.sync.status().phase}: ${text(laptop)}`)
console.log(`phone, ${phone.sync.status().phase}: ${text(phone)}`)

await Promise.all([laptop.sync.close(), phone.sync.close()])
server.close()
```

```text
laptop, offline: Milk, bread (1 edit waits)
laptop, synced: Oat Milk, bread
phone, synced: Oat Milk, bread
```

`node examples/offline-note.mjs` adds a storage, a restart and a conflict.

## In the editor

Two files. The first keeps the note on the device:

```ts
import type { NoteSyncStorage } from "@phil8-li/open-note-editor/sync"

/** IndexedDB as the storage of `createNoteSync`. Each call resolves after its transaction is complete. */
export async function noteStorage(): Promise<NoteSyncStorage> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("notes", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("values")
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const run = <T,>(mode: IDBTransactionMode, call: (store: IDBObjectStore) => IDBRequest<T>) => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction("values", mode)
    const request = call(transaction.objectStore("values"))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onabort = () => reject(transaction.error)
  })
  return {
    get: async key => await run("readonly", store => store.get(key)) ?? null,
    set: async (key, value) => { await run("readwrite", store => store.put(value, key)) },
    delete: async key => { await run("readwrite", store => store.delete(key)) },
  }
}
```

The second opens the note from the device or from the server, starts the sync after the editor is mounted, and closes it when the note goes away:

```tsx
"use client"

import { useEffect, useRef, useState } from "react"
import { createExtension, type BlockNoteEditor } from "@blocknote/core"
import { EditorState } from "@tiptap/pm/state"
import { NoteEditor } from "@phil8-li/open-note-editor"
import { openNote } from "@phil8-li/open-note-editor/engine"
import {
  createNoteSync, loadNoteSync, noteSyncPlugin,
  type NoteSync, type NoteSyncStatus, type NoteSyncStorage, type NoteSyncTransport,
} from "@phil8-li/open-note-editor/sync"

/** Create it once, outside the component. `fetchNote` gives the document of the server as JSON, and its version. */
export type NoteHost = {
  storage: NoteSyncStorage
  transport: NoteSyncTransport
  fetchNote: () => Promise<{ version: number; doc: unknown }>
}
type Start = { clientId: string; version: number; doc: unknown; appliedOperations?: string[] }

export function SyncedNote({ noteId, host }: { noteId: string; host: NoteHost }) {
  const [start, setStart] = useState<Start>()
  const [error, setError] = useState("")
  useEffect(() => {
    let current = true
    const load = async (): Promise<Start> => {
      // The copy on this device comes first. It has the edits that the server does not have.
      const saved = await loadNoteSync(host.storage, noteId, openNote([]).doc.type.schema)
      return saved ? { ...saved, doc: null } : { clientId: crypto.randomUUID(), ...await host.fetchNote() }
    }
    load().then(value => current && setStart(value), cause => current && setError(String(cause.message)))
    return () => { current = false; setStart(undefined); setError("") }
  }, [noteId, host])
  if (error) return <p role="alert">{error}</p>
  return start ? <OpenNote key={noteId} noteId={noteId} host={host} start={start} /> : <p>Loading…</p>
}

function OpenNote({ noteId, host, start }: { noteId: string; host: NoteHost; start: Start }) {
  const editor = useRef<BlockNoteEditor<any, any, any>>(null)
  const sync = useRef<NoteSync>(null)
  const [status, setStatus] = useState<NoteSyncStatus>()
  const [extensions] = useState(() => [createExtension({ key: "noteSync", prosemirrorPlugins: [noteSyncPlugin(start)] })])

  useEffect(() => {
    const page = new AbortController()
    const view = editor.current!.prosemirrorView
    const open = async () => {
      // The nodes must belong to the schema of this editor, so read the saved copy again with it.
      const saved = await loadNoteSync(host.storage, noteId, view.state.schema)
      if (page.signal.aborted) return
      const doc = saved?.doc ?? view.state.schema.nodeFromJSON(start.doc)
      view.updateState(EditorState.create({ doc, plugins: view.state.plugins }))
      if (saved?.pending.length) {
        const { tr } = view.state
        for (const step of saved.pending) tr.step(step)
        view.dispatch(tr)
      }
      const own = sync.current = createNoteSync({ view, transport: host.transport, storage: host.storage, key: noteId, onStatus: setStatus })
      const followNetwork = () => own.setOnline(navigator.onLine)
      followNetwork()
      window.addEventListener("online", followNetwork, { signal: page.signal })
      window.addEventListener("offline", followNetwork, { signal: page.signal })
    }
    void open()
    return () => { page.abort(); void sync.current?.close() }
  }, [])

  return (
    <>
      <p role="status">
        {status?.phase} {status?.error?.message} {status && !status.durable && "New edits are not saved yet."}
      </p>
      {sync.current?.conflicts().map(({ id, text }) => (
        <p key={id}>
          This text has no place any more: {text || "(a change without text)"}{" "}
          <button type="button" onClick={() => sync.current!.resolve(id, "restore")}>Put back</button>{" "}
          <button type="button" onClick={() => sync.current!.resolve(id, "discard")}>Discard</button>
        </p>
      ))}
      <NoteEditor noteId={noteId} editorRef={editor} extensions={extensions} editable={Boolean(status)} />
    </>
  )
}
```

Five rules are in this code. Keep them if you write your own:

1. **One editor for one note.** Another note needs another `key`. A switch inside one editor stops the sync with `version-gap`.
2. **The saved copy comes first,** and its `pending` steps go into the editor before `createNoteSync`. Otherwise the sync stops with `storage-failed`, so that it cannot overwrite them.
3. **A new `clientId` for each page load,** unless `loadNoteSync` returned one. Two devices must never share one.
4. **Nobody writes before the note is there.** The editor is not editable until the sync has reported its first status. Words in the empty editor would be replaced by the note.
5. **Close it.** `close()` saves, and stops the timers.

If your app switches `editable` while the sync runs, the editor makes a new view, and the sync goes on in it.

**When programs write to the note too,** add the operation ledger to the same `extensions`: `createNoteOperationLedger({ applied: start.appliedOperations })`. The sync saves its ids with the note, so a commit that arrives again after a reload is still a duplicate.

**Strict ledgers:** sync storage saves only the ids, not the digests or eviction filter. With only `loadNoteSync`, a strict retry of a saved id returns `unknown / legacy-id-only`. To retain the proof, your app must save `noteOperationLedgerRecord(state)` with the corresponding note and restore it with `createNoteOperationLedger({ strict, applied: start.appliedOperations, record })`. Other devices do not receive this proof. [Limits](LIMITS.md#known-limits)

Use sync in place of saving `blocks` from `onChange`, not beside it. The server has the note.

`notify()` asks the server at once: call it when your own channel (WebSocket, server-sent events, a push message) says that something changed. The package does not poll by itself. A device that never calls `notify` gets the edits of others with its next own edit.

## Your server

Store three things for each note, and change them in one database transaction: the document with its version, the list of batches, and the last `seq` of each client.

| Call | Your server |
| --- | --- |
| `pull(since)` | Checks the right to read. Returns `{ version, batches }` with all batches from `since` on, in order. |
| `push(batch)` | Checks the right to write. Then, in one transaction: |
| | The same `clientId` and `seq` with the same steps: answer `accepted`, change nothing. The first answer was lost. |
| | The same `seq` with other steps: fail with the code `invalid-batch`. |
| | `batch.version` is not the current version: answer `behind`. |
| | Else apply the steps, check the document, store the batch, add 1 to the version, answer `accepted`. A document that the schema refuses, or that has one block id twice, fails with `invalid-batch`. Check the ids of the whole document: a step can bring an id with a new block, or set it as an attribute of a block that is there. |

- A version counts batches. An answer always has the current version.
- Apply steps with `Step.fromJSON(schema, json)` from `@tiptap/pm/transform` and the schema of `openNote([]).doc.type.schema`. `createNoteAuthority` in `src/sync.ts` is 50 lines and shows each check.
- Keep the batches that a device can still need. When they are gone, answer `pull` with the newer version and no batches: the device then reports `version-gap`.
- An error with the code `invalid-batch` or `version-gap` stops the sync. Every other error is tried again, first after about a second, later after up to 30 seconds. So send these codes through your transport.
- Limit the size of a request. A batch has up to 500 steps, and up to `limits.pendingBytes` characters. A run of typing is cut into steps of about 256,000 characters. One pasted text is one step and cannot be cut, so allow the size of your largest paste.

## Show the state

| `status().phase` | Meaning |
| --- | --- |
| `synced` | The server has everything, and this device knows its newest answer |
| `syncing` | A request runs, or edits wait |
| `offline` | `setOnline(false)`, or the server does not answer. It tries again. |
| `blocked` | It needs you. Read `error`: [what to do for each code](LIMITS.md#sync-errors) |
| `closed` | `close()` was called |

`durable` is false while an edit is neither on the server nor in the storage. Only then a crash can lose it. Without a `storage`, that is true for each edit that waits. Show it.

## Conflicts

| `reason` | What happened |
| --- | --- |
| `target-removed` | Someone removed the place where this person wrote. `text` is what they wrote. |
| `step-failed` | The edit does not fit the document any more. |
| `unseen-removed` | This person removed or replaced a range offline, and it also held text of another person that they had never seen. `text` is that text. |

`resolve(id, "restore")` puts the content back as new blocks near its old place, as one undo step. `resolve(id, "discard")` drops it. A lost format, or a lost delete, has an empty `text` and nothing to restore: do it again by hand. Conflicts are saved with the note until you decide.

## What the storage holds

Three keys for each note: `<key>/head`, `<key>/base/<n>`, `<key>/pending/<n>`. A write must replace a value completely or not at all, as IndexedDB does. A save happens 200 ms after an edit. If the page stops between two writes, the older record is still complete. Delete the keys when the person signs out: they contain the note.

## The parts

| Function | Use |
| --- | --- |
| `noteSyncPlugin({ clientId, version })` | The queue. It belongs to one `EditorState`. |
| `createNoteSync({ view, transport, storage?, key?, onStatus?, onConflict?, limits? })` | The loop: pull, rebase, push, save. Returns `status`, `conflicts`, `resolve`, `setOnline`, `flush`, `notify`, `close`. |
| `loadNoteSync(storage, key, schema)` | The saved note, or null: `clientId`, `version`, `doc`, `pending`, and `appliedOperations` for the operation ledger |
| `createNoteAuthority({ doc, version? })` | The server for tests and demos. Its memory grows with each edit. |
| `receiveNoteBatches(state, batches)`, `nextNoteBatch(state, limit?, maxBytes?)` | One step in, one step out, for your own loop: `examples/collab-three-peers.mjs` |
| `unsentNoteSteps(state)` | The edits that wait |
| `NoteSyncError` | An error with a `code` |

An input method is never interrupted: edits of others wait until the word is finished.

**Undo takes back only the own edits.** Words that another person wrote inside the own text stay, and an undo works in a line that someone moved. When an undo has no place any more, or cannot keep the words of others, it changes nothing, and the step is used up.
