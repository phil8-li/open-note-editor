/**
 * Public, self-contained 3-peer collaborative editing example with:
 * - One server that orders ProseMirror steps, and peers that rebase their unsent edits (`dist/sync.js`)
 * - Stable block-ID VoiceInsertionAnchor tracking (zero drift under peer inserts)
 * - Stale deleted anchor preservation & explicit re-anchoring (zero silent end-of-doc dump)
 * - Single-confirm, single-undo removing ONLY Peer A's voice insertion while preserving Peer B & C edits
 * - Unknown / opaque block preservation (tables & code blocks untouched)
 *
 * Run: `node examples/collab-three-peers.mjs`
 */
import assert from "node:assert/strict"
import { realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { BlockNoteEditor } from "@blocknote/core"
import { history, undo } from "@tiptap/pm/history"
import { Step } from "@tiptap/pm/transform"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import {
  VoiceAnchorStaleError,
  captureVoiceInsertionAnchor,
  createVoiceInsertAtAnchorTransaction,
  mapVoiceInsertionAnchor,
} from "../dist/transactions.js"
import { nextNoteBatch, noteSyncPlugin, receiveNoteBatches, unsentNoteSteps } from "../dist/sync.js"

/**
 * A server and its peers in one process, on the parts of `dist/sync.js`. A real host uses `createNoteSync` with
 * its own transport instead (see `offline-note.mjs`). A peer keeps each edit it could not place in `conflicts`.
 * `version` counts steps, on the hub and on a peer. The sync entry counts batches, so the peer has both numbers.
 */
export function createCollabAuthority(schema, initialDoc) {
  let doc = initialDoc
  let version = 0
  const log = [] // One batch for each version of the sync entry.
  const peers = new Map()

  const receive = peer => {
    const { transaction, conflicts } = receiveNoteBatches(peer.state, log.slice(peer.batches))
    peer.batches = log.length
    peer.version = version
    peer.conflicts.push(...conflicts)
    peer.apply(transaction)
  }

  const flushPeer = peer => {
    receive(peer)
    for (let batch; (batch = nextNoteBatch(peer.state));) {
      let next = doc
      for (const step of batch.steps) {
        const result = Step.fromJSON(schema, step).apply(next)
        if (result.failed) throw new Error(`The server refused a step of ${peer.clientId}: ${result.failed}`)
        next = result.doc
      }
      doc = next
      version += batch.steps.length
      log.push(batch)
      for (const other of peers.values()) if (other === peer || other.online) receive(other)
    }
  }

  return {
    get doc() { return doc },
    get version() { return version },
    addPeer(clientId) {
      let unconfirmed = null
      const peer = {
        clientId,
        online: true,
        version,
        batches: log.length,
        conflicts: [],
        // Only for this peer. To show it to others, a host can send a `NoteAnchor` from `./engine` next to the batches.
        voiceAnchor: null,
        state: EditorState.create({ schema, doc, plugins: [history(), noteSyncPlugin({ clientId, version: log.length })] }),
        /** A list to read: the edits of this peer that the hub does not have. The plugin keeps the real queue, so a change of this list sends nothing. */
        get unconfirmed() { return unconfirmed ??= unsentNoteSteps(peer.state).map(({ inverted, ...edit }) => ({ ...edit, invert: inverted })) },
        set unconfirmed(list) { unconfirmed = list },
        apply(tr) {
          unconfirmed = null
          if (peer.voiceAnchor && tr.docChanged) peer.voiceAnchor = mapVoiceInsertionAnchor(peer.voiceAnchor, tr)
          peer.state = peer.state.apply(tr)
        },
        dispatch(tr) {
          peer.apply(tr)
          if (tr.docChanged && peer.online) flushPeer(peer)
        },
        setOnline(nextOnline) {
          peer.online = nextOnline
          if (nextOnline) flushPeer(peer)
        },
      }
      peers.set(clientId, peer)
      return peer
    },
    syncAll() {
      for (const peer of peers.values()) if (peer.online) flushPeer(peer)
    },
  }
}

export function runThreePeerScenario() {
  const editor = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
  const schema = editor.pmSchema
  const para = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined))
  const code = (id, text) =>
    schema.nodes.blockContainer.create({ id }, schema.nodes.codeBlock.create({ language: "ts" }, schema.text(text)))

  const initialDoc = schema.nodes.doc.create(
    null,
    schema.nodes.blockGroup.create(null, [
      para("b1", "Meeting intro."),
      para("b2", "Anchor paragraph."),
      code("opaque-code", "export const opaque = true;"),
      para("b3", "Closing notes."),
    ]),
  )

  const hub = createCollabAuthority(schema, initialDoc)
  const peerA = hub.addPeer("peer-a")
  const peerB = hub.addPeer("peer-b")
  const peerC = hub.addPeer("peer-c")

  // Peer A puts cursor in b2 and starts voice capture (captures stable block-ID anchor).
  let b2Pos = -1
  peerA.state.doc.descendants((node, pos) => {
    if (b2Pos < 0 && node.type.name === "blockContainer" && node.attrs.id === "b2") { b2Pos = pos + 2 + 4; return false }
  })
  peerA.dispatch(peerA.state.tr.setSelection(TextSelection.create(peerA.state.doc, b2Pos)))
  peerA.voiceAnchor = captureVoiceInsertionAnchor(peerA.state)

  // Peer C goes offline and edits b3 concurrently.
  peerC.setOnline(false)
  let cB3End = -1
  peerC.state.doc.descendants((node, pos) => {
    if (node.type.name === "blockContainer" && node.attrs.id === "b3") { cB3End = pos + 2 + node.firstChild.content.size; return false }
  })
  peerC.dispatch(peerC.state.tr.insertText(" [Peer C offline edit]", cB3End))

  // Peer B inserts two blocks BEFORE b1 (shifting offsets before b2 by >80 chars!).
  peerB.dispatch(peerB.state.tr.insert(1, [
    para("peer-b-1", "Peer B inserted header block 1."),
    para("peer-b-2", "Peer B inserted header block 2."),
  ]))

  // Interim voice transcripts stay strictly outside the doc (zero mutations before confirm).
  assert.ok(peerA.state.doc.eq(peerB.state.doc))
  const blockIdsBeforeConfirm = []
  peerA.state.doc.firstChild.forEach(c => blockIdsBeforeConfirm.push(c.attrs.id))
  assert.deepEqual(blockIdsBeforeConfirm, ["peer-b-1", "peer-b-2", "b1", "b2", "opaque-code", "b3"])

  // Peer A confirms voice draft ONCE -> lands right after b2 despite Peer B's shifted offsets!
  const insertRes = createVoiceInsertAtAnchorTransaction(
    peerA.state,
    [
      { id: "v1", type: "heading", level: 2, text: "Voice action items" },
      { id: "v2", type: "checkListItem", checked: false, text: "Ship release checklist" },
    ],
    peerA.voiceAnchor,
    (() => { let n = 0; return () => `voice-${++n}` })(),
  )
  assert.ok(insertRes)
  peerA.dispatch(insertRes.transaction)

  // Peer C reconnects and rebases its offline edit cleanly!
  peerC.setOnline(true)
  hub.syncAll()

  assert.ok(peerA.state.doc.eq(peerB.state.doc), "Peer A and Peer B converged")
  assert.ok(peerB.state.doc.eq(peerC.state.doc), "Peer B and Peer C converged")

  const idsAfterConfirm = []
  peerA.state.doc.firstChild.forEach(c => idsAfterConfirm.push(c.attrs.id))
  assert.deepEqual(idsAfterConfirm, ["peer-b-1", "peer-b-2", "b1", "b2", "voice-1", "voice-2", "opaque-code", "b3"])

  // Peer A executes ONE Undo -> removes ONLY Peer A's voice blocks while preserving Peer B & Peer C edits + opaque code!
  assert.equal(undo(peerA.state, tr => peerA.dispatch(tr)), true)
  hub.syncAll()

  assert.ok(peerA.state.doc.eq(peerB.state.doc), "Peer A and Peer B converged after Undo")
  assert.ok(peerB.state.doc.eq(peerC.state.doc), "Peer B and Peer C converged after Undo")

  const idsAfterUndo = []
  peerA.state.doc.firstChild.forEach(c => idsAfterUndo.push(c.attrs.id))
  assert.deepEqual(idsAfterUndo, ["peer-b-1", "peer-b-2", "b1", "b2", "opaque-code", "b3"])
  assert.ok(peerA.state.doc.textContent.includes("[Peer C offline edit]"), "Peer C offline edit survived Peer A undo")
  assert.ok(peerA.state.doc.textContent.includes("Peer B inserted header block 1."), "Peer B insert survived Peer A undo")
  assert.ok(peerA.state.doc.textContent.includes("export const opaque = true;"), "Opaque code block survived intact")

  // Stale anchor scenario: Peer A anchors on b2, Peer B deletes b2 -> throws VoiceAnchorStaleError (never dumps silently).
  peerA.voiceAnchor = captureVoiceInsertionAnchor(
    peerA.state.apply(peerA.state.tr.setSelection(TextSelection.create(peerA.state.doc, peerA.voiceAnchor.pos))),
  )
  let b2From = -1, b2To = -1
  peerB.state.doc.firstChild.forEach((child, offset) => {
    if (child.attrs.id === "b2") { b2From = 1 + offset; b2To = b2From + child.nodeSize }
  })
  peerB.dispatch(peerB.state.tr.delete(b2From, b2To))
  hub.syncAll()
  assert.equal(peerA.voiceAnchor.valid, false)
  assert.throws(
    () => createVoiceInsertAtAnchorTransaction(peerA.state, [{ id: "x", type: "paragraph", text: "Draft kept" }], peerA.voiceAnchor),
    err => err instanceof VoiceAnchorStaleError && err.code === "anchor-stale" && err.blockId === "b2",
  )

  return { convergedVersion: hub.version, finalBlockIds: idsAfterUndo }
}

if (import.meta.main || (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)) {
  const result = runThreePeerScenario()
  console.log("3-peer collaboration scenario passed:", JSON.stringify(result))
}
