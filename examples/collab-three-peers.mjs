/**
 * Public, self-contained 3-peer collaborative editing example with:
 * - Central ProseMirror Step + Mapping OT authority (concurrent inserts, deletes, offline reconnect)
 * - Stable block-ID VoiceInsertionAnchor tracking (zero drift under peer inserts)
 * - Stale deleted anchor preservation & explicit re-anchoring (zero silent end-of-doc dump)
 * - Single-confirm, single-undo removing ONLY Peer A's voice insertion while preserving Peer B & C edits
 * - Unknown / opaque block preservation (tables & code blocks untouched)
 *
 * Run: `node examples/collab-three-peers.mjs`
 */
import assert from "node:assert/strict"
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

/**
 * Minimal authoritative ProseMirror OT hub (same step/version rebasing model as `prosemirror-collab`).
 * Remote steps arrive with `addToHistory: false` so ProseMirror `history()` maps each peer's
 * local undo stack cleanly across concurrent remote edits.
 */
export function createCollabAuthority(schema, initialDoc) {
  let doc = initialDoc
  let version = 0
  const log = [] // { version, clientId, stepJson }
  const peers = new Map()

  const applyRemoteToPeer = (peer, entries) => {
    const unconfirmed = [...peer.unconfirmed]
    // Roll back unconfirmed local steps, apply authoritative remote steps, then rebase local steps.
    let state = peer.state
    if (unconfirmed.length) {
      const tr = state.tr.setMeta("addToHistory", false)
      for (let i = unconfirmed.length - 1; i >= 0; i--) {
        tr.step(unconfirmed[i].invert)
      }
      if (peer.voiceAnchor) peer.voiceAnchor = mapVoiceInsertionAnchor(peer.voiceAnchor, tr)
      state = state.apply(tr)
    }

    const remoteTr = state.tr.setMeta("addToHistory", false).setMeta("collabRemote", true)
    for (const entry of entries) {
      remoteTr.step(Step.fromJSON(schema, entry.stepJson))
    }
    if (peer.voiceAnchor) peer.voiceAnchor = mapVoiceInsertionAnchor(peer.voiceAnchor, remoteTr)
    state = state.apply(remoteTr)

    const rebasedUnconfirmed = []
    if (unconfirmed.length) {
      let mapping = remoteTr.mapping
      for (const local of unconfirmed) {
        const mapped = local.step.map(mapping)
        if (!mapped) continue
        const reTr = state.tr
        const res = reTr.maybeStep(mapped)
        if (!res.failed) {
          reTr.setMeta("addToHistory", local.addToHistory)
          if (peer.voiceAnchor) peer.voiceAnchor = mapVoiceInsertionAnchor(peer.voiceAnchor, reTr)
          const inv = mapped.invert(state.doc)
          state = state.apply(reTr)
          rebasedUnconfirmed.push({ step: mapped, invert: inv, addToHistory: local.addToHistory })
          mapping = reTr.mapping
        }
      }
    }
    peer.state = state
    peer.version = version
    peer.unconfirmed = rebasedUnconfirmed
  }

  return {
    get doc() { return doc },
    get version() { return version },
    addPeer(clientId) {
      const peer = {
        clientId,
        online: true,
        version,
        unconfirmed: [],
        voiceAnchor: null,
        state: EditorState.create({ schema, doc, plugins: [history()] }),
        dispatch(tr) {
          const prevDoc = peer.state.doc
          const addToHistory = tr.getMeta("addToHistory") !== false
          if (peer.voiceAnchor && tr.docChanged) {
            peer.voiceAnchor = mapVoiceInsertionAnchor(peer.voiceAnchor, tr)
          }
          peer.state = peer.state.apply(tr)
          if (!tr.docChanged) return
          for (let i = 0; i < tr.steps.length; i++) {
            const step = tr.steps[i]
            const before = i === 0 ? prevDoc : tr.docs[i]
            peer.unconfirmed.push({ step, invert: step.invert(before), addToHistory })
          }
          if (peer.online) flushPeer(peer)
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
      for (const peer of peers.values()) {
        if (peer.online) flushPeer(peer)
      }
    },
  }

  function flushPeer(peer) {
    // 1. Pull missed authoritative entries if peer is behind.
    if (peer.version < version) {
      const missed = log.slice(peer.version)
      applyRemoteToPeer(peer, missed)
    }
    if (!peer.unconfirmed.length) return

    // 2. Commit peer's (now rebased) local steps to authoritative log.
    const committed = []
    for (const item of peer.unconfirmed) {
      const applied = item.step.apply(doc)
      if (applied.failed) throw new Error(`Authoritative apply failed for ${peer.clientId}: ${applied.failed}`)
      doc = applied.doc
      version++
      const entry = { version, clientId: peer.clientId, stepJson: item.step.toJSON() }
      log.push(entry)
      committed.push(entry)
    }
    peer.unconfirmed = []
    peer.version = version

    // 3. Broadcast to all OTHER online peers.
    for (const other of peers.values()) {
      if (other !== peer && other.online) {
        applyRemoteToPeer(other, committed)
      }
    }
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runThreePeerScenario()
  console.log("3-peer collaboration scenario passed:", JSON.stringify(result))
}
