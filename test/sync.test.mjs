import assert from "node:assert/strict"
import test from "node:test"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { closeHistory, history, redo, undo } from "@tiptap/pm/history"
import { EditorState, Plugin, TextSelection } from "@tiptap/pm/state"
import { createCollabAuthority } from "../examples/collab-three-peers.mjs"
import { applyNoteOperations, createNoteOperationLedger } from "../dist/engine/index.js"
import { NoteSyncError, createNoteAuthority, createNoteSync, loadNoteSync, nextNoteBatch, noteSyncPlugin, receiveNoteBatches, unsentNoteSteps } from "../dist/sync.js"
import {
  EDITS, MIXED_EDITS, REWRITE_EDITS, UNDO_EDITS, baseNote, block, blocksOf, clientRound, docWords, faultyTransport, headlessView, mapStorage, mixedNote, noteOf, openClient, partsRound, random, randomEdit, schema, syncedState, table,
} from "./sync-rounds.mjs"

const ROUNDS = Number(process.env.NOTE_TEST_ROUNDS ?? 1000)
const textOf = doc => doc.textBetween(0, doc.content.size, "|")
const placeOf = (doc, id) => blocksOf(doc).find(entry => entry.id === id)
const endOf = (doc, id) => { const { pos, node } = placeOf(doc, id); return pos + 2 + node.firstChild.content.size }
const typeIn = (view, id, text) => view.dispatch(closeHistory(view.state.tr).insertText(text, endOf(view.state.doc, id)))
const removeBlock = (view, id) => { const { pos, node } = placeOf(view.state.doc, id); view.dispatch(closeHistory(view.state.tr).delete(pos, pos + node.nodeSize)) }
const moveBlock = (view, id, to) => {
  const { pos, node } = placeOf(view.state.doc, id), tr = closeHistory(view.state.tr).delete(pos, pos + node.nodeSize)
  view.dispatch(tr.insert(to === undefined ? tr.doc.content.size - 1 : placeOf(tr.doc, to).pos, node))
}
const until = async (check, message = "the expected state") => {
  for (const start = Date.now(); !check();) {
    if (Date.now() - start > 20_000) throw new Error(`Waited too long for ${message}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
const short = () => noteOf([block("a", "Alpha"), block("b", "Beta"), block("c", "Gamma")])
/** One client without a storage, and a second editor that talks to the server directly. */
function pair({ doc = short(), ...options } = {}) {
  const authority = createNoteAuthority({ doc }), view = headlessView(syncedState(doc, "local")), found = [], statuses = []
  const sync = createNoteSync({ view, transport: authority, onConflict: conflict => found.push(conflict), onStatus: status => statuses.push(status), ...options })
  const other = headlessView(syncedState(doc, "other"))
  let version = 0
  const push = async () => {
    for (let batch; ;) {
      const answer = await authority.pull(version)
      other.dispatch(receiveNoteBatches(other.state, answer.batches).transaction)
      version = answer.version
      if (!(batch = nextNoteBatch(other.state))) return
      await authority.push(batch)
    }
  }
  return { authority, view, sync, other, push, found, statuses }
}
async function rounds(play) {
  let conflicts = 0
  for (let seed = 1; seed <= ROUNDS; seed++) {
    const result = await play(seed)
    assert.deepEqual(result.issues, [], `seed ${seed}`)
    conflicts += result.conflicts
  }
  return conflicts
}

test("typing by three peers with an offline period loses no word", async () => {
  assert.equal(await rounds(seed => partsRound(seed, ["type"])), 0, "typing never makes a conflict")
})

test("deletes, splits, joins, marks, moves and type changes leave no unexplained difference", async t => {
  t.diagnostic(`${await rounds(seed => partsRound(seed, EDITS))} conflicts in ${ROUNDS} rounds`)
})

test("edits in tables, code and images, and moves of them, leave no unexplained difference", async t => {
  t.diagnostic(`${await rounds(seed => partsRound(seed, MIXED_EDITS, mixedNote()))} conflicts in ${ROUNDS} rounds`)
  await rounds(seed => partsRound(seed, [...MIXED_EDITS, "undo", "undo", "redo"], mixedNote()))
})

test("blocks that a program replaces while others edit, move and undo never mix two texts or two ids", async t => {
  t.diagnostic(`${await rounds(seed => partsRound(seed, REWRITE_EDITS))} conflicts in ${ROUNDS} rounds`)
  await rounds(seed => partsRound(seed, [...REWRITE_EDITS, "undo", "undo", "redo"]))
})

test("an undo takes back only the own text, also when others wrote inside it or moved it", async t => {
  t.diagnostic(`${await rounds(seed => partsRound(seed, UNDO_EDITS))} conflicts in ${ROUNDS} rounds`)
  await rounds(seed => partsRound(seed, [...MIXED_EDITS, "phrase", "phrase", "phrase", "undo", "undo", "undo", "redo"], mixedNote()))
})

test("rounds that lost or repeated a block before stay correct", async () => {
  // Found in runs of 80,000 rounds of each kind, so a normal run does not reach most of them.
  const undo = ["undo", "undo", "redo"], moves = ["type", "type", "move", "nest", "split", "join"]
  for (const [kinds, seeds, base] of [
    [EDITS, [259, 526, 1020, 1065, 1281, 5779, 12602]], [[...EDITS, ...undo], [88604]],
    [moves, [305, 437, 617, 887, 922, 1929, 1979, 2178, 2360, 3254, 3494, 4731, 4956, 5679, 5809, 11739, 14342, 15474, 19923, 20435, 27580, 32265, 45283, 48123, 69805, 74596, 74841]],
    [UNDO_EDITS, [7, 46, 210, 372, 417, 405, 943, 1004, 1164, 1254, 10762, 15712, 18179, 20712, 30647, 32491, 136518]], [REWRITE_EDITS, [2, 62, 223, 2546, 6797, 18824, 20717, 32147, 34407, 55965, 71006]], [[...REWRITE_EDITS, ...undo], [62, 233, 251, 362, 1633, 1875]],
    [MIXED_EDITS, [397, 1690, 2698, 2798, 4055, 8109, 8250, 13841, 14025, 58377], mixedNote()], [[...MIXED_EDITS, ...undo], [580, 644, 1085, 59158], mixedNote()], [[...MIXED_EDITS, "phrase", "phrase", "phrase", "undo", ...undo], [1041, 1130, 1866, 17178, 30113, 39368, 109141, 112802], mixedNote()],
  ]) for (const seed of seeds) assert.deepEqual((await partsRound(seed, kinds, base)).issues, [], `${kinds.length} kinds, seed ${seed}`)
})

test("a moved block that got the edits of others one after another, and was joined by someone else, is there once", async () => {
  for (const seed of [1123, 9831]) assert.deepEqual((await clientRound(seed, { faults: true })).issues, [], `seed ${seed}`)
  for (const seed of [17523, 19477, 34657]) assert.deepEqual((await clientRound(seed, { faults: true, restart: true })).issues, [], `restart, seed ${seed}`)
})

test("a table cell that two people edited and moved, over a restart, has each word once", async () => {
  // The second one also joined two blocks that another person split and moved.
  for (const seed of [649, 23526]) assert.deepEqual((await clientRound(seed, { faults: true, restart: true, kinds: MIXED_EDITS, base: mixedNote() })).issues, [], `seed ${seed}`)
})

test("the random edits really move, remove and format blocks", () => {
  // A generator that skips an edit in silence would make every round above pass.
  for (const kind of new Set([...REWRITE_EDITS, ...MIXED_EDITS])) {
    const next = random(5)
    let changed = 0
    for (let i = 0; i < 60; i++) {
      const view = headlessView(syncedState(i % 2 ? mixedNote() : baseNote(), "one")), { doc } = view.state
      randomEdit(view, next, [kind], "w1x1_")
      if (!view.state.doc.eq(doc)) changed++
    }
    assert.ok(changed >= 15, `${kind} changed the note in ${changed} of 60 tries`)
  }
})

test("undo and redo between batches keep every peer equal to the server", async () => {
  await rounds(seed => partsRound(seed, [...EDITS, "undo", "undo", "redo"]))
})

test("lost answers, repeated calls, delays and failures lose and repeat nothing", async t => {
  t.diagnostic(`${await rounds(seed => clientRound(seed, { faults: true }))} conflicts in ${ROUNDS} rounds`)
})

test("a restart between offline edits loses and repeats nothing", async () => {
  await rounds(seed => clientRound(seed, { faults: true, restart: true }))
})

for (const crash of [true, false]) test(`${crash ? "a crash" : "one storage error"} at any write loses no saved word and repeats none`, async () => {
  let writes = Infinity, checked = 0
  for (let at = 0; at < writes; at++) {
    const doc = short(), authority = createNoteAuthority({ doc }), map = new Map()
    let count = 0, dead = false, saved = []
    const write = run => {
      if (dead || count++ === at) { dead ||= crash; throw new Error("disk error") }
      return run()
    }
    const inner = mapStorage(map), storage = { get: key => inner.get(key), set: async (key, value) => write(() => map.set(key, value)), delete: async key => write(() => map.delete(key)) }
    const transport = {
      async pull(...args) { if (dead) throw new Error("dead"); return authority.pull(...args) },
      async push(...args) { if (dead) throw new Error("dead"); const answer = await authority.push(...args); if (dead) throw new Error("dead"); return answer },
    }
    const client = await openClient({ storage, clientId: "one", doc, transportFor: () => transport })
    const other = await openClient({ map: new Map(), clientId: "two", doc, transportFor: () => authority })
    const note = () => { if (!dead && client.sync.status().durable) saved = docWords(client.view.state.doc) }
    let serial = 0
    const word = () => `w${at}x${serial++}_`
    client.sync.setOnline(false)
    for (const id of ["a", "b"]) { typeIn(client.view, id, word()); await client.sync.flush(); note() }
    typeIn(other.view, "a", "w0y0_")
    await other.sync.flush()
    client.sync.setOnline(true)
    await client.sync.flush(); note()
    for (const id of ["c", "a"]) { typeIn(client.view, id, word()); await client.sync.flush(); note() }
    typeIn(other.view, "c", "w0y1_")
    await other.sync.flush()
    await client.sync.flush(); note()
    if (count <= at) writes = at
    const last = crash ? await openClient({ map, clientId: "three", doc, transportFor: () => authority }) : client
    for (let i = 0; i < 20 && (last.sync.status().phase !== "synced" || !last.sync.status().durable); i++) await last.sync.flush()
    for (const { sync } of [last, other]) await sync.flush()
    assert.ok(last.view.state.doc.eq(authority.doc) && other.view.state.doc.eq(authority.doc), `write ${at}: ${last.sync.status().phase}`)
    const words = docWords(authority.doc)
    assert.equal(new Set(words).size, words.length, `write ${at} repeated a word: ${words}`)
    for (const expected of crash ? [...saved, "w0y0_", "w0y1_"] : ["w0y0_", "w0y1_", ...Array.from({ length: serial }, (_, i) => `w${at}x${i}_`)]) {
      assert.ok(words.includes(expected), `write ${at} lost ${expected}`)
    }
    await Promise.all([client, other, last].map(({ sync }) => sync.close()))
    checked++
  }
  assert.ok(checked > 20, `${checked} writes checked`)
})

test("undo after a rebase removes only the own edit, and redo restores it", async () => {
  const { authority, view, sync, other, push } = pair(), dispatch = view.dispatch.bind(view)
  sync.setOnline(false)
  typeIn(view, "b", " mine")
  typeIn(other, "a", " theirs")
  typeIn(other, "b", " too")
  await push()
  sync.setOnline(true)
  await sync.flush()
  const merged = textOf(view.state.doc)
  assert.match(merged, /^Alpha theirs\|/)
  assert.ok(merged.includes(" mine") && merged.includes(" too"))
  assert.equal(undo(view.state, dispatch), true)
  assert.equal(textOf(view.state.doc), merged.replace(" mine", ""))
  assert.equal(redo(view.state, dispatch), true)
  assert.equal(textOf(view.state.doc), merged)
  await sync.flush()
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

test("1,000 random edits, undos and redos in one session never undo the word of another peer", async () => {
  const next = random(7), doc = baseNote(), authority = createNoteAuthority({ doc }), kinds = ["type", "type", "mark", "split", "undo", "undo", "redo"]
  const peers = ["a", "b", "c"].map(id => ({ view: headlessView(syncedState(doc, id)), version: 0, words: new Set() }))
  const sync = async peer => {
    for (let batch; ;) {
      const { batches, version } = await authority.pull(peer.version)
      peer.view.dispatch(receiveNoteBatches(peer.view.state, batches).transaction)
      peer.version = version
      if (!(batch = nextNoteBatch(peer.view.state))) return
      await authority.push(batch)
    }
  }
  for (let i = 0; i < 1000; i++) {
    const peer = peers[Math.floor(next() * 3)], before = docWords(peer.view.state.doc), word = randomEdit(peer.view, next, kinds, `w7x${i}_`)
    if (word) peer.words.add(word)
    const after = new Set(docWords(peer.view.state.doc))
    for (const gone of before) assert.ok(after.has(gone) || peer.words.has(gone), `operation ${i} removed ${gone}`)
    if (next() < 0.3) await sync(peer)
  }
  for (const peer of [...peers, ...peers]) await sync(peer)
  for (const peer of peers) assert.ok(peer.view.state.doc.eq(authority.doc))
})

test("a composition is not interrupted: remote edits wait and the composed text stays", async () => {
  const { authority, view, sync, other, push } = pair()
  await sync.flush()
  view.composing = true
  typeIn(view, "b", "に")
  typeIn(other, "a", " remote")
  await push()
  sync.notify()
  for (const text of ["ほ", "ん"]) { typeIn(view, "b", text); await new Promise(resolve => setTimeout(resolve, 10)) }
  assert.equal(textOf(view.state.doc), "Alpha|Betaにほん|Gamma")
  view.composing = false
  sync.notify()
  await until(() => sync.status().phase === "synced", "the held edits")
  assert.equal(textOf(view.state.doc), "Alpha remote|Betaにほん|Gamma")
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

test("a lost edit becomes one conflict with its text, and restore brings it back in one undo step", async () => {
  const { authority, view, sync, other, push, found } = pair()
  sync.setOnline(false)
  typeIn(view, "b", " one")
  typeIn(view, "b", " two")
  removeBlock(other, "b")
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.equal(textOf(view.state.doc), "Alpha|Gamma")
  assert.equal(found.length, 1)
  assert.deepEqual([found[0].reason, found[0].text, found[0].blockId], ["target-removed", "one two", "b"])
  assert.deepEqual(sync.conflicts().map(conflict => conflict.id), [found[0].id])
  assert.equal(sync.resolve("no such id", "discard"), false)
  assert.equal(sync.resolve(found[0].id, "restore"), true)
  assert.equal(textOf(view.state.doc), "Alpha| one two|Gamma", "it returns after the nearest block that still exists")
  assert.equal(sync.conflicts().length, 0)
  undo(view.state, view.dispatch.bind(view))
  assert.equal(textOf(view.state.doc), "Alpha|Gamma")
  redo(view.state, view.dispatch.bind(view))
  await sync.flush()
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

test("text that the user removed again is no conflict when its place disappears", async () => {
  const { view, sync, other, push, found } = pair()
  sync.setOnline(false)
  const at = endOf(view.state.doc, "b")
  view.dispatch(view.state.tr.insertText("typo", at))
  view.dispatch(view.state.tr.delete(at, at + 4))
  removeBlock(other, "b")
  await push()
  sync.setOnline(true)
  assert.equal((await sync.flush()).phase, "synced")
  assert.deepEqual(found, [])
  await sync.close()
})

test("a delete that also removes unseen text of another person reports that text", async () => {
  const { view, sync, other, push, found } = pair()
  sync.setOnline(false)
  removeBlock(view, "b")
  typeIn(other, "b", " unseen words")
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.equal(textOf(view.state.doc), "Alpha|Gamma")
  assert.deepEqual(found.map(({ reason, text }) => [reason, text]), [["unseen-removed", "unseen words"]])
  await sync.close()
})

test("a delete that also removes unseen text reports it when it has the same words as the removed text", async () => {
  for (const words of ["Thank you.", "Bo."]) for (const elsewhere of [true, false]) {
    const { authority, view, sync, other, push, found } = pair({ doc: noteOf([block("a", `One. ${words}`), block("b", "End.")]) })
    sync.setOnline(false)
    operate(view, { type: "replaceText", id: "a", from: 4, to: 5 + words.length, expect: ` ${words}`, text: "" })
    operate(other, { type: "replaceText", id: "a", from: 6, to: 6, expect: "", text: ` ${words}` })
    if (elsewhere) typeIn(other, "b", ` ${words}`)
    await push()
    sync.setOnline(true)
    await sync.flush()
    assert.equal(textOf(authority.doc), `One.|End.${elsewhere ? ` ${words}` : ""}`)
    assert.deepEqual(found.map(({ reason, text }) => [reason, text]), [["unseen-removed", words]])
    await sync.close()
  }
})

test("two people who type in one word make no conflict, also when both changed other blocks", async () => {
  const { view, sync, other, push, found } = pair({ doc: noteOf([block("a", "cat"), block("b", "Beta")]) })
  sync.setOnline(false)
  typeIn(view, "a", "s")
  view.dispatch(view.state.tr.insert(1, block("n", "New")))
  const at = placeOf(other.state.doc, "a").pos + 2
  other.dispatch(other.state.tr.insertText("b", at, at + 1))
  other.dispatch(other.state.tr.insert(other.state.doc.content.size - 1, block("z", "More")))
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.equal(textOf(view.state.doc), "New|bats|Beta|More")
  assert.deepEqual(found, [])
  await sync.close()
})

test("a delete that also removes an unseen image reports the image", async () => {
  const { view, sync, other, push } = pair(), { pos, node } = placeOf(other.state.doc, "b"), { nodes } = schema
  sync.setOnline(false)
  removeBlock(view, "b")
  const image = nodes.blockContainer.create({ id: "photo" }, nodes.image.create({ url: "photo.png" }))
  other.dispatch(other.state.tr.insert(pos + node.nodeSize - 1, nodes.blockGroup.create(null, image)))
  await push()
  sync.setOnline(true)
  await sync.flush()
  const [conflict, ...rest] = sync.conflicts()
  assert.deepEqual([conflict.reason, conflict.text, conflict.content[0].content[0].type, rest.length], ["unseen-removed", "", "image", 0])
  assert.equal(sync.resolve(conflict.id, "restore"), true)
  assert.equal(placeOf(view.state.doc, "photo").node.firstChild.attrs.url, "photo.png")
  await sync.close()
})

test("a delete whose two ends drift apart does not remove text that nobody selected", async () => {
  // The local user splits the first block and moves its first half. The other person moves the whole block.
  const { authority, view, sync, other, push } = pair(), { nodes } = schema
  sync.setOnline(false)
  const split = [{ type: nodes.blockContainer, attrs: { id: "half" } }, { type: nodes.paragraph }], move = (editor, id) => {
    const { pos, node } = placeOf(editor.state.doc, id), tr = editor.state.tr.delete(pos, pos + node.nodeSize)
    editor.dispatch(tr.insert(tr.doc.content.size - 1, node))
  }
  view.dispatch(view.state.tr.split(endOf(view.state.doc, "a"), 2, split))
  move(view, "a")
  const { pos, node } = placeOf(other.state.doc, "a"), tr = other.state.tr.delete(pos, pos + node.nodeSize)
  other.dispatch(tr.insert(tr.mapping.map(placeOf(short(), "c").pos), node))
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.ok(authority.doc.eq(view.state.doc))
  for (const text of ["Alpha", "Beta", "Gamma"]) assert.ok(`${textOf(authority.doc)}|${sync.conflicts().map(conflict => conflict.text)}`.includes(text), `${text} is lost`)
  await sync.close()
})

test("a moved block keeps the edits that others made in it meanwhile", async () => {
  const { authority, view, sync, other, push, found } = pair()
  sync.setOnline(false)
  const { pos, node } = placeOf(view.state.doc, "a"), tr = view.state.tr.delete(pos, pos + node.nodeSize)
  view.dispatch(tr.insert(tr.doc.content.size - 1, node))
  typeIn(other, "a", " edited")
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.equal(textOf(authority.doc), "Beta|Gamma|Alpha edited")
  assert.equal(found.length, 0)
  await sync.close()
})

test("the edits of others in a moved block stay when another plugin changes that block first", async () => {
  const { authority, view, sync, other, push } = pair()
  // It marks a line while the edits of others arrive, as a plugin for links or checks can do.
  const eager = new Plugin({ appendTransaction: (transactions, before, state) => {
    if (!transactions.some(tr => tr.docChanged && tr.getMeta("addToHistory") === false) || textOf(state.doc).includes("*")) return null
    return state.tr.insertText("*", placeOf(state.doc, "a").pos + 2)
  } })
  view.state = view.state.reconfigure({ plugins: [eager, ...view.state.plugins] })
  moveBlock(view, "a")
  typeIn(other, "a", " from-another-person")
  await push()
  await sync.flush()
  assert.match(textOf(authority.doc), /from-another-person/)
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

test("a moved table keeps its cells when two of them were edited meanwhile", async () => {
  const { authority, view, sync, other, push, found } = pair({ doc: noteOf([block("a", "Alpha"), table("t", [["A1", "B1"], ["C1", "D1"]]), block("c", "Gamma")]) })
  sync.setOnline(false)
  moveBlock(view, "t", "a")
  const cells = []
  other.state.doc.descendants((node, pos) => { if (node.type.name === "tableParagraph") cells.push(pos + 1) })
  other.dispatch(other.state.tr.insertText("second ", cells[3]).insertText("first ", cells[0]))
  await push()
  sync.setOnline(true)
  await sync.flush()
  const rows = placeOf(authority.doc, "t").node.firstChild.children.map(row => row.children.map(cell => cell.textContent))
  assert.deepEqual(rows, [["first A1", "B1"], ["C1", "second D1"]])
  assert.deepEqual(found, [])
  await sync.close()
})

test("a block that the user moved and then edited gets the edits of others too", async () => {
  const { authority, view, sync, other, push, found } = pair()
  sync.setOnline(false)
  moveBlock(view, "a")
  typeIn(view, "a", " local")
  other.dispatch(other.state.tr.insertText("remote ", 3))
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.equal(textOf(authority.doc), "Beta|Gamma|remote Alpha local")
  assert.deepEqual(found, [], "nothing is lost, so nothing is reported")
  await sync.close()
})

const operate = (view, ...operations) => view.dispatch(applyNoteOperations(view.state, operations).transaction)
const put = (id, content) => ({ type: "replace", id, blocks: [{ type: "paragraph", content }] })
for (const [name, before, theirs, mine, note, reported] of [
  ["one digit each", "Budget is $1000.", [11, 12, "1", "2"], "Budget is $1500.", "Budget is $1500.", "Budget is $2000."],
  ["a word in front", "TOK_B_0", [0, 0, "", "TOK_B_8 "], "TOK_C_10", "TOK_C_10", "TOK_B_8 TOK_B_0"],
]) test(`a replaced block and an edit of another person never become a text that nobody wrote: ${name}`, async () => {
  const { authority, view, sync, other, push, found } = pair({ doc: noteOf([block("a", before)]) }), [from, to, expect, text] = theirs
  sync.setOnline(false)
  operate(other, { type: "replaceText", id: "a", from, to, expect, text })
  operate(view, put("a", mine))
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.equal(textOf(authority.doc), note)
  assert.ok(authority.doc.eq(view.state.doc))
  assert.deepEqual(found.map(({ reason, text }) => [reason, text]), [["unseen-removed", reported]], "the other text is reported as a whole")
  await sync.close()
})

test("a moved block merges the edits of two people in different words, and never inside one word", async () => {
  for (const [theirs, mine, note, reported] of [
    [["1000", "2000"], ["Budget", "Cost"], "Beta|Cost is 2000", []],
    [["1000", "2000"], ["1000", "1500"], "Beta|Budget is 1500", ["Budget is 2000"]],
  ]) {
    const { authority, view, sync, other, push, found } = pair({ doc: noteOf([block("a", "Budget is 1000"), block("b", "Beta")]) })
    const change = (editor, [expect, text]) => { const from = "Budget is 1000".indexOf(expect); operate(editor, { type: "replaceText", id: "a", from, to: from + expect.length, expect, text }) }
    sync.setOnline(false)
    change(other, theirs)
    moveBlock(view, "a")
    change(view, mine)
    await push()
    sync.setOnline(true)
    await sync.flush()
    assert.equal(textOf(authority.doc), note)
    assert.deepEqual(found.map(({ text }) => text), reported)
    await sync.close()
  }
})

test("an undo that brings back a block which another person moved gives it a new id", async () => {
  const { authority, view, sync, other, push } = pair()
  operate(view, put("a", "Rewritten"))
  operate(other, { type: "move", ids: ["a"], place: { after: "b" } })
  await sync.flush()
  await push()
  await sync.flush()
  assert.equal(textOf(view.state.doc), "Beta|Rewritten|Gamma")
  undo(view.state, view.dispatch.bind(view))
  assert.equal((await sync.flush()).phase, "synced")
  await push()
  for (const doc of [view.state.doc, authority.doc, other.state.doc]) assert.deepEqual(blocksOf(doc).map(({ id, node }) => [id, node.textContent]), [["b", "Beta"], ["a", "Alpha"], ["c", "Gamma"]], "the undo follows the block")
  redo(view.state, view.dispatch.bind(view))
  assert.equal(textOf(view.state.doc), "Beta|Rewritten|Gamma")
  await sync.flush()
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

test("an undo that cannot follow a block does not put its id into the note twice", async () => {
  const { authority, view, sync, other, push } = pair()
  operate(view, put("a", "Rewritten"))
  // Two blocks in one move: the history has no link for these.
  operate(other, { type: "move", ids: ["a", "b"], place: { at: "end" } })
  await sync.flush()
  await push()
  await sync.flush()
  undo(view.state, view.dispatch.bind(view))
  assert.equal((await sync.flush()).phase, "synced")
  const ids = blocksOf(authority.doc).map(({ id }) => id)
  assert.equal(new Set(ids).size, ids.length, ids.join())
  assert.ok(/Alpha|Rewritten/.test(textOf(authority.doc)) && authority.doc.eq(view.state.doc))
  await sync.close()
})

test("a block that got the id of another one and was removed is not left with that id when only the removal is lost", async () => {
  // A redo after an undo that gave a copy a new id has these two steps: the old id, then the removal.
  const { authority, view, sync, other, push } = pair({ doc: noteOf([block("b", "Beta"), block("copy", "Copy"), block("c", "Gamma"), block("a", "Alpha")]) })
  sync.setOnline(false)
  const { pos, node } = placeOf(view.state.doc, "copy")
  view.dispatch(view.state.tr.setNodeAttribute(pos, "id", "a").delete(pos, pos + node.nodeSize))
  other.dispatch(other.state.tr.delete(placeOf(other.state.doc, "copy").pos + 2, endOf(other.state.doc, "c")))
  await push()
  sync.setOnline(true)
  const status = await sync.flush()
  assert.equal(status.phase, "synced", status.error?.message)
  await push()
  for (const { doc } of [authority, view.state, other.state]) {
    const ids = blocksOf(doc).map(({ id }) => id)
    assert.equal(new Set(ids).size, ids.length, ids.join())
    assert.equal(placeOf(doc, "a").node.textContent, "Alpha")
  }
  await sync.close()
})

test("an undo of a new block still removes it after the user made many others, and an undo of a later move keeps it", async () => {
  const { view, sync } = pair(), dispatch = view.dispatch.bind(view), before = view.state.doc
  sync.setOnline(false)
  const add = blocks => view.dispatch(closeHistory(view.state.tr).insert(1, blocks))
  add([block("new", "New")])
  add(Array.from({ length: 9_000 }, (_, i) => block(`many${i}`, "")))
  add(Array.from({ length: 900 }, (_, i) => block(`more${i}`, "")))
  moveBlock(view, "new")
  undo(view.state, dispatch)
  assert.ok(placeOf(view.state.doc, "new"))
  for (let i = 0; i < 3; i++) undo(view.state, dispatch)
  assert.ok(view.state.doc.eq(before))
  await sync.close()
})

test("an undo keeps the words that another person wrote inside the own text, and a redo and an undo after it too", async () => {
  const { authority, view, sync, other, push, found } = pair({ doc: noteOf([block("a", "Plan: ")]) }), dispatch = view.dispatch.bind(view)
  typeIn(view, "a", "one two three")
  await sync.flush()
  await push()
  operate(other, { type: "replaceText", id: "a", from: 10, to: 10, expect: "", text: "URGENT " })
  await push()
  await sync.flush()
  assert.equal(textOf(view.state.doc), "Plan: one URGENT two three")
  for (const [run, text] of [[undo, "Plan: URGENT "], [redo, "Plan: one URGENT two three"], [undo, "Plan: URGENT "]]) {
    run(view.state, dispatch)
    assert.equal(textOf(view.state.doc), text)
    await sync.flush()
    await push()
    assert.ok(authority.doc.eq(view.state.doc) && other.state.doc.eq(authority.doc))
  }
  assert.deepEqual(found, [])
  await sync.close()
})

test("an undo of a new block keeps what another person wrote or put into it", async () => {
  const { authority, view, sync, other, push } = pair()
  operate(view, { type: "insert", place: { at: "end" }, blocks: [{ id: "n", type: "paragraph", content: "Mine" }] })
  await sync.flush()
  await push()
  typeIn(other, "n", " theirs")
  operate(other, { type: "move", ids: ["b"], place: { inside: "n" } })
  await push()
  await sync.flush()
  undo(view.state, view.dispatch.bind(view))
  await sync.flush()
  const text = textOf(authority.doc)
  for (const word of ["theirs", "Beta", "Alpha", "Gamma"]) assert.equal(text.split(word).length, 2, `${word} in ${text}`)
  assert.ok(!text.includes("Mine") && placeOf(authority.doc, "b"), "the moved block keeps its id")
  await sync.close()
})

test("an undo of a move takes the edits of others along", async () => {
  const { authority, view, sync, other, push } = pair()
  moveBlock(view, "a")
  await sync.flush()
  await push()
  typeIn(other, "a", " edited")
  await push()
  await sync.flush()
  undo(view.state, view.dispatch.bind(view))
  await sync.flush()
  assert.equal(textOf(authority.doc), "Alpha edited|Beta|Gamma")
  await sync.close()
})

test("an undo works in a line that someone moved, and the next rebase still finds every edit", async () => {
  const { authority, view, sync, other, push } = pair()
  typeIn(view, "a", " one two")
  await sync.flush()
  await push()
  operate(other, { type: "move", ids: ["a"], place: { at: "end" } })
  typeIn(other, "a", " theirs")
  await push()
  await sync.flush()
  sync.setOnline(false)
  assert.equal(undo(view.state, view.dispatch.bind(view)), true)
  assert.equal(textOf(view.state.doc), "Beta|Gamma|Alpha theirs")
  typeIn(view, "b", " more")
  typeIn(other, "c", " late")
  await push()
  sync.setOnline(true)
  await sync.flush()
  undo(view.state, view.dispatch.bind(view))
  assert.equal(textOf(view.state.doc), "Beta|Gamma late|Alpha theirs")
  await sync.flush()
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

test("the operation ids of a ledger are saved with the note and come back with it", async () => {
  const doc = short(), authority = createNoteAuthority({ doc }), map = new Map(), storage = mapStorage(map)
  const open = (doc, start) => headlessView(EditorState.create({ doc, plugins: [history(), createNoteOperationLedger({ applied: start.appliedOperations }), noteSyncPlugin(start)] }))
  const insert = view => applyNoteOperations(view.state, [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "Spoken" }] }], { operationId: "recording/1" })
  const first = open(doc, { clientId: "a", version: 0 }), sync = createNoteSync({ view: first, transport: authority, storage, key: "note" })
  first.dispatch(insert(first).transaction)
  undo(first.state, first.dispatch.bind(first))
  assert.equal((await sync.flush()).durable, true)
  await sync.close()
  const saved = await loadNoteSync(storage, "note", schema)
  assert.deepEqual(saved.appliedOperations, ["recording/1"])
  assert.equal(insert(open(saved.doc, saved)).status, "duplicate")
  // A record of an app without the plugin, or from before this field, has none. A wrong value is damage.
  const head = JSON.parse(map.get("note/head")), change = applied => new Map(map).set("note/head", JSON.stringify({ ...head, applied }))
  assert.deepEqual((await loadNoteSync(mapStorage(change(undefined)), "note", schema)).appliedOperations, [])
  for (const wrong of ["text", [7], [""], {}]) await assert.rejects(loadNoteSync(mapStorage(change(wrong)), "note", schema), { code: "storage-failed" })
})

test("own text that the user removed again is no conflict when someone moved its line", async () => {
  for (const wasSent of [false, true]) {
    const { view, sync, other, push, found } = pair()
    sync.setOnline(false)
    operate(view, { type: "replaceText", id: "a", from: 0, to: 0, expect: "", text: "mine " })
    if (wasSent) { sync.setOnline(true); await sync.flush(); await push(); sync.setOnline(false) }
    typeIn(view, "c", "!")
    operate(view, { type: "replaceText", id: "a", from: 0, to: 5, expect: "mine ", text: "" })
    operate(other, { type: "move", ids: ["a"], place: { at: "end" } })
    await push()
    sync.setOnline(true)
    await sync.flush()
    assert.deepEqual(found.filter(({ text }) => text.includes("mine")), [], `sent before: ${wasSent}`)
    await sync.close()
  }
})

test("a long run of typing is cut into several steps, so that a server with a limit takes each batch", async () => {
  const { authority, view, sync } = pair(), sentence = "A sentence that somebody dictates without a network. ".repeat(400)
  sync.setOnline(false)
  const at = endOf(view.state.doc, "b")
  for (let i = 0; i < 40; i++) view.dispatch(view.state.tr.insertText(sentence, at + i * sentence.length))
  for (;;) {
    const batch = nextNoteBatch(view.state, 500, 300_000)
    if (!batch) break
    assert.ok(JSON.stringify(batch).length < 300_000, `${JSON.stringify(batch).length} characters`)
    await authority.push(batch)
    view.dispatch(receiveNoteBatches(view.state, [batch]).transaction)
  }
  assert.ok(authority.doc.eq(view.state.doc) && authority.version > 2)
  await sync.close()
})

test("the server refuses a batch that puts one id into the note twice, and a batch never ends inside a move", async () => {
  const doc = short(), authority = createNoteAuthority({ doc }), copy = block("a", "Copy").toJSON()
  await assert.rejects(authority.push({ clientId: "x", seq: 1, version: 0, steps: [{ stepType: "replace", from: 1, to: 1, slice: { content: [copy] } }] }), { code: "invalid-batch" })
  // An id can also arrive as an attribute of a block that is there.
  const { blockContainer } = schema.nodes, start = EditorState.create({ doc })
  for (const { steps } of [start.tr.setNodeAttribute(1, "id", "b"), start.tr.setNodeMarkup(1, blockContainer, { id: "b" })]) {
    await assert.rejects(authority.push({ clientId: "x", seq: 1, version: 0, steps: steps.map(step => step.toJSON()) }), { code: "invalid-batch" })
  }
  assert.equal(authority.version, 0)
  assert.equal((await createNoteAuthority({ doc }).push({ clientId: "x", seq: 1, version: 0, steps: [{ stepType: "attr", pos: 1, attr: "id", value: "new" }] })).status, "accepted")
  // This move inserts the block first and deletes it afterwards.
  const view = headlessView(syncedState(doc, "one")), { pos, node } = placeOf(doc, "a")
  view.dispatch(view.state.tr.insertText("!", endOf(doc, "c")).insert(placeOf(doc, "c").pos, node).delete(pos, pos + node.nodeSize))
  const batch = nextNoteBatch(view.state, 2)
  assert.equal(batch.steps.length, 1)
  assert.equal((await authority.push(batch)).status, "accepted")
  view.dispatch(receiveNoteBatches(view.state, [batch]).transaction)
  assert.equal((await authority.push(nextNoteBatch(view.state, 2))).status, "accepted")
  assert.equal(textOf(authority.doc), "Beta|Alpha|Gamma!")
})

test("a move and the edits of others that it takes along reach the server in one batch, also after a try that was too late", async () => {
  const { authority, other, push } = pair(), view = headlessView(syncedState(short(), "mover"))
  moveBlock(view, "a")
  const early = nextNoteBatch(view.state)
  typeIn(other, "a", " from-another-person")
  await push()
  assert.equal((await authority.push(early)).status, "behind")
  view.dispatch(receiveNoteBatches(view.state, (await authority.pull(0)).batches).transaction)
  assert.match(textOf(view.state.doc), /from-another-person/)
  await authority.push(nextNoteBatch(view.state))
  // Without the second half, everybody else would see the note without that text for a moment, and keep it so.
  assert.ok(authority.doc.eq(view.state.doc), textOf(authority.doc))
})

test("a batch ends where a change ends", () => {
  const sizes = [1, 2, 3].map(limit => {
    const one = headlessView(syncedState(baseNote(), "one"))
    typeIn(one, "b0", "x"); moveBlock(one, "b1"); typeIn(one, "b2", "y")
    return nextNoteBatch(one.state, limit).steps.length
  })
  assert.deepEqual(sizes, [1, 1, 3])
})

test("a new block between two blocks that drifted apart replaces nothing", async () => {
  const { authority, view, sync, other, push } = pair(), { nodes } = schema
  sync.setOnline(false)
  view.dispatch(view.state.tr.split(endOf(view.state.doc, "c") - 2, 2, [{ type: nodes.blockContainer, attrs: { id: "half" } }, { type: nodes.paragraph }]))
  moveBlock(view, "c", "b")
  view.dispatch(closeHistory(view.state.tr).insert(placeOf(view.state.doc, "half").pos, block("new", "New")))
  moveBlock(other, "c", "a")
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.ok(authority.doc.eq(view.state.doc))
  const note = textOf(authority.doc)
  for (const text of ["Alpha", "Beta", "Gam", "ma", "New"]) assert.equal(note.split("|").filter(part => part === text).length, 1, `${text} in ${note}`)
  await sync.close()
})

test("a removed block below a moved one still reports the text that the user had not seen", async () => {
  const { view, sync, other, push, found } = pair({ doc: noteOf([block("a", "Alpha", "paragraph", [block("x", "One"), block("y", "Two")]), block("b", "Beta")]) })
  sync.setOnline(false)
  removeBlock(view, "y")
  moveBlock(view, "a")
  typeIn(other, "y", " unseen")
  typeIn(other, "x", " kept")
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.equal(textOf(view.state.doc), "Beta|Alpha|One kept")
  assert.deepEqual(found.map(({ reason, text }) => [reason, text]), [["unseen-removed", "unseen"]])
  await sync.close()
})

test("text typed in a block that someone removed is reported when the user moved that block later", async () => {
  const { view, sync, other, push } = pair()
  sync.setOnline(false)
  // The join does not work for the server, so the typed text has no place. The move carries it.
  const { pos } = placeOf(view.state.doc, "c")
  view.dispatch(view.state.tr.delete(pos - 2, pos + 2))
  typeIn(view, "b", " typed")
  moveBlock(view, "b", "a")
  moveBlock(other, "c", "a")
  removeBlock(other, "c")
  await push()
  sync.setOnline(true)
  await sync.flush()
  assert.ok(`${textOf(view.state.doc)}|${sync.conflicts().map(({ text }) => text)}`.includes("typed"))
  await sync.close()
})

test("each part of a pasted text is reported when its place is gone, also a part that the user moved", async () => {
  const { view, sync, other, push } = pair({ doc: noteOf([block("a", "Alpha", "paragraph", [block("x", "One")]), block("b", "Beta")]) })
  sync.setOnline(false)
  view.dispatch(view.state.tr.insert(placeOf(view.state.doc, "x").pos, [block("p", "First"), block("q", "Second")]))
  // The batch is closed, so the move is an edit of its own.
  nextNoteBatch(view.state)
  moveBlock(view, "q", "x")
  removeBlock(other, "a")
  await push()
  sync.setOnline(true)
  await sync.flush()
  const text = `${textOf(view.state.doc)}|${sync.conflicts().map(conflict => conflict.text).join("|")}`
  for (const word of ["First", "Second"]) assert.ok(text.includes(word), `${word} in ${text}`)
  await sync.close()
})

test("a large rebase indexes untouched blocks once and keeps every intermediate document", () => {
  // Count visits to a block outside every edit instead of timing a shared test machine.
  let reads = 0
  const start = block("first", "First"), blocks = Array.from({ length: 4099 }, (_, i) => block(`b${i}`, `Line ${i}`))
  blocks[0] = Object.create(start, { nodeSize: { get() { reads++; return start.nodeSize } } })
  const doc = noteOf(blocks), remote = syncedState(doc, "remote")
  let local = syncedState(doc, "local")
  const indexes = [4098, 4096, 4095, 2048, 2047, 1024, 768, 513, 512, 511, 257, 256, 255]
  for (const i of indexes) local = local.apply(closeHistory(local.tr).insertText("!", endOf(local.doc, `b${i}`)))
  const batch = nextNoteBatch(remote.apply(remote.tr.insertText("More ", placeOf(doc, "b400").pos + 2)))
  reads = 0
  const { transaction: tr, conflicts } = receiveNoteBatches(local, [batch])
  assert.ok(reads < indexes.length, `${reads} visits to the first block`)
  assert.deepEqual(conflicts, [])
  assert.equal(tr.before, local.doc)
  assert.equal(tr.doc.firstChild.content.constructor, doc.firstChild.content.constructor)
  assert.equal(tr.steps.length, 2 * indexes.length + 1)
  // Resolve offsets before and after each boundary, replay every step and verify each inverse.
  let check = local.doc
  tr.steps.forEach((step, i) => {
    const snapshot = tr.docs[i], after = step.apply(check).doc
    assert.ok(snapshot.eq(check))
    for (const at of [0, 1, step.from, step.to, check.content.size - 1, check.content.size]) {
      assert.equal(snapshot.resolve(at).toString(), check.resolve(at).toString())
      const expected = check.nodeAt(at)
      assert.ok(expected ? expected.eq(snapshot.nodeAt(at)) : !snapshot.nodeAt(at))
    }
    assert.ok(step.invert(snapshot).apply(after).doc.eq(check))
    check = after
  })
  assert.ok(check.eq(tr.doc))
  local = local.apply(tr)
  assert.ok(undo(local, tr => { local = local.apply(tr) }))
  assert.equal(local.doc.firstChild.child(255).textContent, "Line 255")
  assert.equal(local.doc.firstChild.child(400).textContent, "More Line 400")
  assert.ok(redo(local, tr => { local = local.apply(tr) }))
  assert.ok(local.doc.eq(check))
})

test("a rebase that joins a very long run keeps every position inside the run", () => {
  const blocks = 10_000, state = syncedState(noteOf(Array.from({ length: blocks }, (_, i) => block(`b${i}`, `Line ${i}`))), "one"), at = endOf(state.doc, "b5000")
  let local = state, remote = syncedState(state.doc, "two")
  // Letters times blocks is above the budget, so the run becomes one undo step.
  for (let i = 0; i < 550; i++) local = local.apply(local.tr.insertText("a", at + i))
  remote = remote.apply(remote.tr.insertText("Remote ", 3))
  const { transaction } = receiveNoteBatches(local, [nextNoteBatch(remote)])
  for (const inside of [0, 1, 250, 549, 550]) assert.equal(transaction.mapping.map(at + inside, 1), at + inside + 7)
  local = local.apply(transaction)
  undo(local, tr => { local = local.apply(tr) })
  assert.equal(placeOf(local.doc, "b5000").node.textContent, "Line 5000")
  assert.equal(placeOf(local.doc, "b0").node.textContent, "Remote Line 0")
})

test("the caret stays where the user types when remote text arrives before it or at it", async () => {
  const { view, sync, other, push } = pair()
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, endOf(view.state.doc, "b"))))
  typeIn(other, "a", "123")
  typeIn(other, "b", "456")
  await push()
  await sync.flush()
  assert.equal(view.state.selection.head, endOf(view.state.doc, "b") - 3)
  await sync.close()
})

test("10,000 letters offline stay a few steps", async () => {
  const { authority, view, sync } = pair()
  sync.setOnline(false)
  let at = endOf(view.state.doc, "b")
  for (let i = 0; i < 10_000; i++) view.dispatch(view.state.tr.insertText("abcdefghi "[i % 10], at++))
  await sync.flush()
  assert.ok(sync.status().pendingSteps <= 5, `${sync.status().pendingSteps} steps`)
  sync.setOnline(true)
  await sync.flush()
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

for (const [name, limits] of [["step", { pendingSteps: 5 }], ["byte", { pendingBytes: 500 }]]) test(`a full outbox warns at the ${name} limit, keeps the editor usable, and empties by itself`, async () => {
  const doc = baseNote(), authority = createNoteAuthority({ doc }), map = new Map()
  const { view, sync } = await openClient({ map, clientId: "one", doc, transportFor: () => authority, limits })
  sync.setOnline(false)
  for (let i = 0; i < 8; i++) typeIn(view, `b${i}`, `w1x${i}_`)
  const { phase, durable, error, pendingSteps } = await sync.flush()
  assert.deepEqual([phase, durable, error.code, pendingSteps], ["blocked", false, "outbox-full", 8])
  const saved = await loadNoteSync(mapStorage(map), "note", schema)
  assert.ok(saved.pending.length > 0 && saved.pending.length <= 5, "the oldest edits are saved")
  sync.setOnline(true)
  await until(() => sync.status().phase === "synced")
  assert.equal(sync.status().durable, true)
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

test("a batch larger than the outbox limit still survives a crash after a lost answer", async () => {
  const doc = short(), authority = createNoteAuthority({ doc }), map = new Map(), options = { map, clientId: "one", doc, limits: { pendingBytes: 100 } }
  const first = await openClient({ ...options, transportFor: () => ({ pull: authority.pull, async push(batch) { await authority.push(batch); throw new Error("answer lost") } }) })
  first.sync.setOnline(false)
  for (const id of ["a", "b", "c"]) typeIn(first.view, id, ` ${"long ".repeat(30)}`)
  first.sync.setOnline(true)
  await until(() => authority.version === 1)
  first.crash()
  const second = await openClient({ ...options, transportFor: () => authority })
  assert.equal((await second.sync.flush()).phase, "synced")
  assert.equal(authority.version, 1, "it recognized its batch")
  assert.ok(second.view.state.doc.eq(authority.doc))
  await second.sync.close()
})

test("a long format on short unsent text counts for the byte limit", async () => {
  const { view, sync } = pair({ storage: mapStorage(), limits: { pendingBytes: 2_000 } })
  sync.setOnline(false)
  view.dispatch(view.state.tr.insertText("x", 3))
  assert.equal((await sync.flush()).error, null)
  view.dispatch(view.state.tr.addMark(3, 4, schema.marks.link.create({ href: `https://example.com/${"a".repeat(50_000)}` })))
  assert.equal((await sync.flush()).error.code, "outbox-full")
  await sync.close()
})

test("going online does not write more than the byte limit allows", async () => {
  const doc = short(), authority = createNoteAuthority({ doc }), storage = mapStorage(), sizes = []
  const { view, sync } = pair({ doc, storage: { ...storage, async set(key, value) { if (key.includes("/pending/")) sizes.push(value.length); return storage.set(key, value) } }, transport: authority, limits: { pendingBytes: 2_000 } })
  sync.setOnline(false)
  for (let i = 0; i < 20; i++) typeIn(view, i % 2 ? "a" : "c", "A".repeat(1_000))
  sync.setOnline(true)
  await until(() => sync.status().phase === "synced")
  assert.ok(authority.doc.eq(view.state.doc))
  assert.ok(Math.max(...sizes) < 6_000, `${Math.max(...sizes)} characters in one record`)
  await sync.close()
})

test("a listener that restores the same conflict again during the restore adds nothing", async () => {
  const { view, sync, other, push, found } = pair()
  sync.setOnline(false)
  typeIn(view, "b", " secret")
  removeBlock(other, "b")
  await push()
  sync.setOnline(true)
  await sync.flush()
  const { dispatch } = view, again = []
  view.dispatch = function (tr) { dispatch.call(this, tr); if (again.length < 2) again.push(sync.resolve(found[0].id, "restore"), sync.conflicts().length) }
  assert.equal(sync.resolve(found[0].id, "restore"), true)
  assert.deepEqual(again, [false, 0])
  assert.equal(textOf(view.state.doc).split("secret").length, 2)
  view.dispatch = dispatch
  undo(view.state, view.dispatch.bind(view))
  await sync.close()
})

test("a restore that the editor refuses or that throws keeps the conflict", async () => {
  const { view, sync, other, push, found } = pair()
  sync.setOnline(false)
  typeIn(view, "b", " secret")
  removeBlock(other, "b")
  await push()
  sync.setOnline(true)
  await sync.flush()
  const { dispatch } = view, [{ id }] = found
  view.dispatch = () => {}
  assert.equal(sync.resolve(id, "restore"), false)
  view.dispatch = () => { throw new Error("refused by the host") }
  assert.throws(() => sync.resolve(id, "restore"), /refused by the host/)
  assert.deepEqual(sync.conflicts().map(conflict => conflict.id), [id])
  view.dispatch = dispatch
  assert.equal(sync.resolve(id, "restore"), true)
  await sync.close()
})

test("an endless limit and a limit of zero keep the default", async () => {
  const names = ["pendingSteps", "pendingBytes", "batchSteps", "conflicts"], all = value => Object.fromEntries(names.map(name => [name, value]))
  const empty = pair({ limits: all(0) })
  assert.deepEqual([(await empty.sync.flush()).phase, empty.sync.status().error], ["synced", null])
  await empty.sync.close()
  const { view, sync } = pair({ limits: all(Infinity) })
  sync.setOnline(false)
  view.dispatch(view.state.tr.insertText("x".repeat(8_000_000), 3))
  assert.deepEqual([sync.status().phase, sync.status().error?.code], ["blocked", "outbox-full"])
  await sync.close()
})

test("a limit that is not a number keeps its default", async () => {
  const { authority, view, sync } = pair({ limits: { batchSteps: NaN, pendingSteps: undefined, pendingBytes: null, conflicts: -1 } })
  typeIn(view, "a", " kept")
  assert.equal((await sync.flush()).phase, "synced")
  assert.equal(textOf(authority.doc), "Alpha kept|Beta|Gamma")
  await sync.close()
  const state = syncedState(short(), "one")
  assert.equal(nextNoteBatch(state.apply(state.tr.insertText("x", 3)), NaN).steps.length, 1)
  assert.ok(Number.isSafeInteger(nextNoteBatch(state.apply(state.tr.insertText("x", 3)), NaN).seq))
})

test("the conflict limit stops the pull and drops no conflict", async () => {
  const { view, sync, other, push, authority } = pair({ limits: { conflicts: 1 } })
  sync.setOnline(false)
  typeIn(view, "a", " kept")
  removeBlock(other, "a")
  await push()
  sync.setOnline(true)
  assert.deepEqual([(await sync.flush()).phase, sync.status().error.code, sync.conflicts().length], ["blocked", "outbox-full", 1])
  typeIn(other, "c", " later")
  await push()
  const { version } = await sync.flush()
  assert.ok(version < authority.version, "it stopped pulling")
  sync.resolve(sync.conflicts()[0].id, "discard")
  await until(() => sync.status().phase === "synced")
  assert.ok(authority.doc.eq(view.state.doc))
  await sync.close()
})

test("status is reported once for each change", async () => {
  const { view, sync, statuses } = pair()
  typeIn(view, "a", "x")
  await sync.flush()
  await sync.flush()
  await sync.close()
  const seen = statuses.map(({ error, ...status }) => JSON.stringify([status, error?.code]))
  assert.ok(seen.every((status, i) => status !== seen[i - 1]))
  assert.deepEqual([statuses.at(-2).phase, statuses.at(-1).phase, statuses.at(-1).version], ["synced", "closed", 1])
})

test("a failed request waits, tries again by itself, and says so meanwhile", async () => {
  const { authority } = pair()
  let calls = 0
  const { view, sync } = pair({ transport: { pull: (...args) => calls++ ? authority.pull(...args) : Promise.reject(new Error("no network")), push: authority.push } })
  typeIn(view, "a", " kept")
  await until(() => sync.status().error)
  assert.deepEqual([sync.status().phase, sync.status().error.code, sync.status().error.cause.message], ["offline", "transport-failed", "no network"])
  await until(() => sync.status().phase === "synced")
  assert.equal(textOf(authority.doc), "Alpha kept|Beta|Gamma")
  await sync.close()
})

test("close during any wait stops the work, leaves no timer, and rejects nothing", async () => {
  const never = () => new Promise(() => {}), slow = signal => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))
  const failures = [], fail = error => failures.push(error)
  process.on("unhandledRejection", fail)
  const timers = () => process.getActiveResourcesInfo().filter(name => name === "Timeout").length
  try {
    const before = timers()
    for (const transport of [
      { pull: never, push: never }, { pull: (_since, signal) => slow(signal), push: never }, { pull: async () => { throw new Error("down") }, push: never },
      { pull: async () => ({ version: 0, batches: [] }), push: never }, { pull: async () => ({ version: 0, batches: [] }), push: (_batch, signal) => slow(signal) },
      { pull: async () => ({ version: 0, batches: [] }), push: async () => { throw new Error("down") } }, { pull: async () => ({}), push: never },
    ]) for (let turns = 0; turns < 6; turns++) {
      const { view, sync } = pair({ transport, storage: mapStorage() })
      typeIn(view, "a", "x")
      for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve))
      await Promise.all([sync.close(), sync.close()])
      assert.deepEqual([sync.status().phase, sync.status().durable], ["closed", true])
      typeIn(view, "a", "y")
      assert.equal(sync.resolve("any", "discard"), false)
    }
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(timers(), before)
    assert.deepEqual(failures, [])
  } finally { process.off("unhandledRejection", fail) }
})

test("a batch that the server repeats in one answer hides no conflict", async () => {
  const { authority } = pair()
  const { view, sync, other, found } = pair({ transport: { push: authority.push, async pull(since, signal) { const { version, batches } = await authority.pull(since, signal); return { version, batches: batches.flatMap(batch => [batch, batch]) } } } })
  sync.setOnline(false)
  typeIn(view, "b", " important")
  removeBlock(other, "b")
  await authority.push(nextNoteBatch(other.state))
  sync.setOnline(true)
  assert.equal((await sync.flush()).phase, "synced")
  assert.deepEqual([found.length, sync.conflicts()[0]?.text], [1, "important"])
  await sync.close()
})

test("news from the server does not start a sync over unsent edits that nobody loaded", async () => {
  const doc = short(), authority = createNoteAuthority({ doc }), map = new Map(), first = await openClient({ map, clientId: "one", doc, transportFor: () => authority })
  first.sync.setOnline(false)
  typeIn(first.view, "a", " unsent")
  await first.sync.close()
  const { sync: remote, view: remoteView } = await openClient({ map: new Map(), clientId: "two", doc, transportFor: () => authority })
  typeIn(remoteView, "c", " remote")
  await remote.flush()
  let pulls = 0
  const view = headlessView(syncedState(doc, "three")), sync = createNoteSync({ view, transport: { push: authority.push, pull: (...args) => { pulls++; return authority.pull(...args) } }, storage: mapStorage(map), key: "note" })
  const blocked = ({ phase, error }) => assert.deepEqual([phase, error?.code], ["blocked", "storage-failed"])
  blocked(await sync.flush())
  sync.notify()
  await new Promise(resolve => setTimeout(resolve, 20))
  blocked(sync.status())
  // A call of the host tries again, and finds the same edits.
  blocked(await sync.flush())
  sync.setOnline(false)
  sync.setOnline(true)
  blocked(await sync.flush())
  assert.equal(pulls, 0)
  assert.ok(view.state.doc.eq(doc))
  // The host decided to give up the edits.
  map.clear()
  assert.equal((await sync.flush()).phase, "synced")
  await Promise.all([sync.close(), remote.close()])
})

test("an editor that throws stops the sync with that error and nothing else", async () => {
  const failures = [], fail = error => failures.push(error), { authority, other } = pair()
  typeIn(other, "a", " remote")
  await authority.push(nextNoteBatch(other.state))
  const { view, sync } = pair({ transport: authority })
  process.on("uncaughtException", fail)
  try {
    view.dispatch = () => { throw new Error("refused by the host") }
    const { phase, error } = await sync.flush()
    assert.deepEqual([phase, error.code, error.cause.message], ["blocked", "invalid-batch", "refused by the host"])
    await sync.close()
    await new Promise(resolve => setTimeout(resolve, 5))
    assert.deepEqual(failures, [])
  } finally { process.off("uncaughtException", fail) }
})

test("going offline during a composition ends a flush, and the composition ends without a timer after close", async () => {
  const { authority, view, sync, other, push } = pair()
  await sync.flush()
  typeIn(other, "a", " remote")
  await push()
  view.composing = true
  const flushed = sync.flush()
  await new Promise(resolve => setTimeout(resolve, 10))
  sync.setOnline(false)
  assert.equal((await flushed).phase, "offline")
  assert.equal(textOf(view.state.doc), "Alpha|Beta|Gamma")
  view.composing = false
  sync.setOnline(true)
  await sync.flush()
  assert.ok(authority.doc.eq(view.state.doc))
  const timers = () => process.getActiveResourcesInfo().filter(name => name === "Timeout").length, before = timers()
  view.state.plugins.find(plugin => plugin.props.handleDOMEvents?.compositionend).props.handleDOMEvents.compositionend()
  await sync.close()
  assert.equal(timers(), before)
})

test("a host that changes a reported conflict does not change the stored one", async () => {
  const { view, sync, other, push, found } = pair()
  sync.setOnline(false)
  typeIn(view, "b", " kept")
  removeBlock(other, "b")
  await push()
  sync.setOnline(true)
  await sync.flush()
  const [listed] = sync.conflicts()
  assert.deepEqual(Object.keys(listed).sort(), ["blockId", "content", "id", "reason", "text"])
  for (const conflict of [listed, found[0]]) { conflict.content[0].content[0].attrs.textColor = "changed"; conflict.content.length = 0 }
  assert.equal(sync.resolve(listed.id, "restore"), true)
  assert.equal(textOf(view.state.doc), "Alpha| kept|Gamma")
  assert.ok(!JSON.stringify(view.state.doc).includes("changed"))
  await sync.close()
})

test("a version gap keeps the unsent edits in the storage", async () => {
  const doc = short(), authority = createNoteAuthority({ doc, version: 5 }), map = new Map()
  const { view, sync } = await openClient({ map, clientId: "one", doc, transportFor: () => authority })
  typeIn(view, "a", " kept")
  const { phase, error } = await sync.flush()
  assert.deepEqual([phase, error.code], ["blocked", "version-gap"])
  await sync.close()
  assert.equal((await loadNoteSync(mapStorage(map), "note", schema)).pending.length, 1)
})

test("a damaged record is an error and nothing is deleted", async () => {
  const doc = short(), map = new Map()
  assert.equal(await loadNoteSync(mapStorage(map), "note", schema), null)
  const { view, sync } = await openClient({ map, clientId: "one", doc, transportFor: () => createNoteAuthority({ doc }) })
  sync.setOnline(false)
  typeIn(view, "a", " kept")
  await sync.close()
  for (const name of map.keys()) for (const value of ["{", "null", undefined]) {
    const copy = new Map(map)
    if (value === undefined) copy.delete(name)
    else copy.set(name, value)
    if (name === "note/head" && value === undefined) continue
    const size = copy.size
    await assert.rejects(loadNoteSync(mapStorage(copy), "note", schema), error => error instanceof NoteSyncError && error.code === "storage-failed" && !/kept|Alpha/.test(error.message))
    assert.equal(copy.size, size)
  }
  const { phase, error } = await (await sameKey(map, doc)).flush()
  assert.deepEqual([phase, error.code], ["blocked", "storage-failed"], "a new session does not overwrite unsent edits")
  assert.equal((await loadNoteSync(mapStorage(map), "note", schema)).pending.length, 1)
})

test("a head with a wrong value is damaged, and its list of old values cannot delete another note", async () => {
  const doc = short(), map = new Map([["other/head", "another note"]]), options = { map, clientId: "one", doc, transportFor: () => createNoteAuthority({ doc }) }
  const { view, sync } = await openClient(options)
  sync.setOnline(false)
  typeIn(view, "a", " kept")
  await sync.close()
  const head = JSON.parse(map.get("note/head")), record = JSON.parse(map.get(`note/pending/${head.pending}`)), isDamaged = error => error instanceof NoteSyncError && error.code === "storage-failed"
  for (const change of [{ clientId: "" }, { session: "" }, { session: 7 }, { seq: "bad" }, { unsent: 9 }, { conflicts: [null] }, { conflicts: [{ id: "x", text: "" }] }]) {
    await assert.rejects(loadNoteSync(mapStorage(new Map(map).set("note/head", JSON.stringify({ ...head, ...change }))), "note", schema), isDamaged, JSON.stringify(change))
  }
  record.pending[0][0] = "bad"
  await assert.rejects(loadNoteSync(mapStorage(new Map(map).set(`note/pending/${head.pending}`, JSON.stringify(record))), "note", schema), isDamaged)
  // The names of the next record and of the record in use are in the list as well.
  map.set("note/head", JSON.stringify({ ...head, trash: ["other/head", "note/head", "note/../other/head", 7, `note/base/${head.base}`, ...[0, 1, 2, 3].map(i => `note/pending/${head.pending + i}`)] }))
  const again = await openClient(options)
  again.sync.setOnline(false)
  typeIn(again.view, "b", " more")
  await again.sync.close()
  assert.equal(map.get("other/head"), "another note")
  assert.equal((await loadNoteSync(mapStorage(map), "note", schema)).pending.length, 2)
})

async function sameKey(map, doc) {
  const sync = createNoteSync({ view: headlessView(syncedState(doc, "fresh")), transport: createNoteAuthority({ doc }), storage: mapStorage(map), key: "note" })
  await sync.close()
  return createNoteSync({ view: headlessView(syncedState(doc, "fresh")), transport: createNoteAuthority({ doc }), storage: mapStorage(map), key: "note" })
}

test("another note in the same editor is refused instead of mixed", async () => {
  const { authority, view, sync, other, push } = pair({ storage: mapStorage() })
  await sync.flush()
  view.state = syncedState(noteOf([block("z", "Another note")]), "local")
  typeIn(other, "a", " remote")
  await push()
  assert.equal((await sync.flush()).error.code, "version-gap")
  assert.equal(textOf(view.state.doc), "Another note")
  assert.equal(authority.version, 1)
  await sync.close()
})

test("the server accepts a batch once, and refuses a wrong one completely", async () => {
  const doc = short(), authority = createNoteAuthority({ doc }), view = headlessView(syncedState(doc, "one"))
  typeIn(view, "a", " one")
  const batch = nextNoteBatch(view.state)
  assert.deepEqual(nextNoteBatch(view.state), batch, "the batch stays the same until it is confirmed")
  typeIn(view, "a", " two")
  assert.deepEqual(nextNoteBatch(view.state), batch, "a batch in flight does not grow")
  assert.deepEqual(await authority.push({ ...batch, version: 3 }), { status: "behind", version: 0 })
  assert.deepEqual(await authority.push(batch), { status: "accepted", version: 1 })
  assert.deepEqual(await authority.push(batch), { status: "accepted", version: 1 })
  assert.equal(textOf(authority.doc), "Alpha one|Beta|Gamma")
  assert.deepEqual(await authority.push({ ...batch, clientId: "two" }), { status: "behind", version: 1 })
  const good = { clientId: "two", seq: 1, version: 1, steps: [batch.steps[0]] }, before = authority.doc
  for (const change of [
    { seq: batch.seq, clientId: "one", steps: [{ stepType: "replace", from: 3, to: 4 }] },
    { steps: [] }, { steps: Array(501).fill(batch.steps[0]) }, { steps: "text" }, { steps: [null] }, { steps: [{ stepType: "unknown" }] },
    { steps: [batch.steps[0], { stepType: "replace", from: 900, to: 901 }] }, { version: -1 }, { version: 1.5 }, { seq: "1" }, { clientId: "" },
    { steps: [{ stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "blockContainer", attrs: { id: "x" }, content: [{ type: "text", text: "loose" }] }] } }] },
    { steps: [{ stepType: "replace", from: 1, to: doc.content.size - 1 }] },
  ]) await assert.rejects(authority.push({ ...good, ...change }), error => error instanceof NoteSyncError && error.code === "invalid-batch", JSON.stringify(change).slice(0, 200))
  await assert.rejects(authority.push(null), { code: "invalid-batch" })
  assert.equal(authority.doc, before)
  assert.equal(authority.version, 1)
  assert.equal((await authority.pull(0)).batches.length, 1)
  assert.throws(() => receiveNoteBatches(view.state, [{ ...batch, version: 4 }]), { code: "version-gap" })
  assert.throws(() => receiveNoteBatches(view.state, [{ clientId: "x", seq: 1, version: 0, steps: [{ stepType: "unknown" }] }]), { code: "invalid-batch" })
})

test("the server stops for an aborted call, refuses what is not JSON, and keeps its log to itself", async () => {
  const doc = short(), authority = createNoteAuthority({ doc }), view = headlessView(syncedState(doc, "one")), signal = AbortSignal.abort(new Error("cancelled")), circular = {}
  typeIn(view, "a", " one")
  const batch = nextNoteBatch(view.state)
  await assert.rejects(authority.pull(0, signal), /cancelled/)
  await assert.rejects(authority.push(batch, signal), /cancelled/)
  assert.equal(authority.version, 0)
  circular.self = circular
  for (const step of [circular, { from: 1n }]) await assert.rejects(authority.push({ ...batch, steps: [step] }), { code: "invalid-batch" })
  await authority.push(batch)
  const { batches } = await authority.pull(0)
  batches[0].version = 9
  batches[0].steps.push({})
  assert.deepEqual((await authority.pull(0)).batches, [batch])
})

test("the collaboration example keeps its peers and its hub as a reader knows them", () => {
  const hub = createCollabAuthority(schema, short()), [one, two] = ["one", "two"].map(id => hub.addPeer(id))
  one.dispatch(one.state.tr.insertText("1", 3).insertText("2", short().content.size - 2))
  assert.deepEqual([hub.version, one.version, two.version], [2, 2, 2], "versions count steps")
  two.setOnline(false)
  two.dispatch(two.state.tr.insertText("offline", 3).setMeta("addToHistory", false))
  const [edit] = two.unconfirmed
  assert.deepEqual([edit.step.apply(one.state.doc).doc.eq(two.state.doc), edit.invert.apply(two.state.doc).doc.eq(one.state.doc), edit.addToHistory], [true, true, false])
  for (let i = 0; i < 510; i++) two.dispatch(two.state.tr.insertText("x", i % 2 ? 3 : endOf(two.state.doc, "c")))
  assert.equal(two.unconfirmed.length, 511, "reading the list does not close the batch")
  two.unconfirmed = []
  two.setOnline(true)
  assert.deepEqual([two.unconfirmed, hub.doc.eq(two.state.doc), hub.doc.eq(one.state.doc)], [[], true, true], "the list is only a view of the queue")
  assert.equal(unsentNoteSteps(two.state).length, 0)
})

test("the entry imports only @tiptap/pm", async () => {
  const { build } = await import("esbuild")
  const { metafile } = await build({ entryPoints: [new URL("../dist/sync.js", import.meta.url).pathname.replaceAll("%20", " ")], bundle: true, packages: "external", metafile: true, write: false })
  const imports = Object.values(metafile.outputs)[0].imports.map(({ path }) => path)
  assert.ok(imports.length && imports.every(path => path.startsWith("@tiptap/pm/")), imports.join())
  assert.equal(typeof noteSyncPlugin, "function")
})

const SOAK = Number(process.env.NOTE_SOAK_MINUTES ?? 0)
test("a long session keeps its memory", { skip: !SOAK && "set NOTE_SOAK_MINUTES to run it", timeout: (SOAK + 10) * 60_000 }, async t => {
  setFlagsFromString("--expose_gc")
  const gc = runInNewContext("gc"), next = random(99), start = performance.now(), minutes = () => (performance.now() - start) / 60_000
  let authority = createNoteAuthority({ doc: baseNote() }), edits = 0, played = 0, sampled = 0
  const server = { pull: (...args) => authority.pull(...args), push: (...args) => authority.push(...args) }, clients = []
  for (const id of ["a", "b"]) clients.push(await openClient({ map: new Map(), clientId: id, doc: authority.doc, transportFor: life => faultyTransport(server, next, life) }))
  const samples = []
  while (minutes() < SOAK) {
    // Two editors stay open for the whole run. Their note stays small, so growth can only be a leak.
    for (const { view, conflicts, sync } of clients) {
      const words = docWords(view.state.doc)
      if (words.length > 200) { const { from, to } = { from: 1, to: view.state.doc.content.size - 1 }; view.dispatch(view.state.tr.replaceWith(from, to, block(`r${edits}`, "reset"))) }
      randomEdit(view, next, [...EDITS, "undo", "redo"], `w${edits++}x0_`)
      // What the test view remembers of each word would look like a leak.
      for (const words of [view.seen, view.once, view.own, view.back, view.parts]) words.clear()
      conflicts.length = 0
      for (const { id } of sync.conflicts()) sync.resolve(id, "discard")
    }
    if (edits % 200 === 0) {
      while (!clients.every(({ sync }) => sync.status().phase === "synced" && sync.status().version === authority.version)) for (const { sync } of clients) await sync.flush()
      for (const { view } of clients) assert.ok(view.state.doc.eq(authority.doc))
      // The reference server never shortens its log, so the test starts a new one at the same version.
      authority = createNoteAuthority({ doc: authority.doc, version: authority.version })
      const { issues } = await clientRound(1_000_000 + played++, { faults: true, restart: true })
      assert.deepEqual(issues, [], `seed ${1_000_000 + played - 1}`)
      if (minutes() >= Math.min(1, SOAK / 4) && minutes() >= sampled) {
        sampled = minutes() + SOAK / 60
        gc(); gc()
        samples.push([minutes(), process.memoryUsage().heapUsed / 2 ** 20])
      }
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  for (const { sync } of clients) await sync.close()
  const mean = i => samples.reduce((sum, sample) => sum + sample[i], 0) / samples.length, [x, y] = [mean(0), mean(1)]
  const slope = 60 * samples.reduce((sum, [a, b]) => sum + (a - x) * (b - y), 0) / samples.reduce((sum, [a]) => sum + (a - x) ** 2, 0)
  t.diagnostic(`${minutes().toFixed(1)} real minutes, ${edits} edits, ${played} rounds, heap ${samples[0][1].toFixed(1)} to ${samples.at(-1)[1].toFixed(1)} MB, ${slope.toFixed(2)} MB per hour`)
  // One megabyte of noise is allowed, so a short run does not report a false slope.
  assert.ok(slope * minutes() / 60 <= Math.max(1, 5 * minutes() / 60), `${slope.toFixed(2)} MB per hour`)
})
