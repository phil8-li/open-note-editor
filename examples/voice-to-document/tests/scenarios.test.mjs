/** Each fault on its own, with the recorded events of the runtime. The random schedules are in stress.mjs. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { applyNoteOperations, openNote } from "@phil8-li/open-note-editor/engine"
import { createNoteAuthority, createNoteSync, noteSyncPlugin } from "@phil8-li/open-note-editor/sync"
import { undoDepth } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { createRecordings } from "../src/recordings.mjs"
import { openVoiceNote } from "../src/voice-note.mjs"
import { blocksOf, headless, textOf } from "./world.mjs"

const fixture = name => readFileSync(new URL(`../fixtures/${name}.jsonl`, import.meta.url), "utf8").trim().split("\n")
const LINES = fixture("recording"), JOURNAL = fixture("journal"), ID = "garden-open-day"
const TEXT = `Plan
Let's plan the open day for the garden. We open the gate at ten and close at four. Mira brings the tables on Friday evening.
The seed swap needs two people at the door. Please write the names of the plants on the cards. So we have water near the second bed.
下午有一个给孩子的种植活动。我们需要三十个小花盆。请大家带上自己的水杯。
If it rains, we move everything into the barn. Tomas checks the weather on Thursday. That is all for today.
Next steps`
const GAP = [{ segmentIndex: 11, startSample: 372480, endSample: 423680, reason: "device-changed" }]
const START = [{ id: "plan", type: "heading", content: "Plan" }, { id: "here", type: "paragraph", content: "" }, { id: "next", type: "heading", content: "Next steps" }]

/** A server, the disk of one device, and the runtime with its journal. `open` starts the page; the old page then does nothing more. */
function world({ blocks = START, journal = JOURNAL } = {}) {
  const server = createNoteAuthority({ doc: openNote(blocks).doc }), acknowledged = [], cancelled = [], batches = []
  const state = { server, disk: null, full: false, network: true, acknowledged, cancelled, batches, journal, crash: () => false }
  let page = 0
  state.open = async (options = {}) => {
    const own = ++page, stop = point => { if (own === page && state.crash(point)) page++; if (own !== page) return new Promise(() => {}) }
    const note = await openVoiceNote({
      mount: headless, loadNote: async () => ({ version: server.version, doc: server.doc.toJSON() }),
      store: {
        read: async () => state.disk && structuredClone(state.disk),
        async write(record) { await stop("before the store"); if (state.full) throw new Error("The disk is full."); state.disk = { ...state.disk, ...record }; await stop("after the store") },
      },
      transport: {
        async pull(since) { await stop("pull"); if (!state.network) throw new Error("No network."); return server.pull(since) },
        async push(batch) { await stop("before the server has it"); if (!state.network) throw new Error("No network."); batches.push(batch); const answer = await server.push(batch); await stop("after the server has it"); return answer },
      },
      source: {
        journal: async () => state.journal, cancel: async id => { cancelled.push(id) },
        async acknowledge(id, count) { await stop("before the acknowledgement"); acknowledged.push(count); await stop("after the acknowledgement") },
      }, ...options,
    })
    await note.idle()
    return note
  }
  return state
}
const at = (view, id, offset = 0) => blocksOf(view.state.doc).find(block => block.id === id).pos + 2 + offset
const say = async (note, lines) => { for (const line of lines) await note.receive(line); await note.idle() }
const text = note => textOf(note.view.state.doc)
const final = index => LINES.findIndex(line => line.includes(`"segmentIndex":${index},`) && /"isFinal":true|"type":"gap"/.test(line)) + 1
const type = (view, id, offset, words) => view.dispatch(applyNoteOperations(view.state, [{ type: "replaceText", id, from: offset, to: offset, expect: "", text: words }]).transaction)

/** The other person, with the sync of the package as it is. */
async function colleague(server) {
  const view = headless([noteSyncPlugin({ clientId: "colleague", version: server.version })])
  view.updateState(EditorState.create({ doc: server.doc, plugins: view.state.plugins }))
  const sync = createNoteSync({ view, transport: server })
  await sync.flush()
  return { view, sync, change: async operations => { view.dispatch(applyNoteOperations(view.state, operations).transaction); await sync.flush() } }
}

test("a recording becomes paragraphs, Chinese has no spaces, and the gap is in the list", async () => {
  const w = world(), note = await w.open()
  note.start(ID, at(note.view, "here"))
  await say(note, LINES)
  assert.equal(text(note), TEXT)
  assert.equal(textOf(w.server.doc), TEXT)
  const [recording] = note.status().recordings
  assert.deepEqual([recording.state, recording.sentences, recording.gaps], ["completed", 12, GAP])
  assert.equal(w.acknowledged.at(-1), 26)
})

test("the journal file of the runtime alone gives the same note", async () => {
  const w = world(), note = await w.open()
  note.start(ID, at(note.view, "here"))
  await note.retry()
  await note.idle()
  assert.equal(text(note), TEXT)
  assert.deepEqual(note.status().recordings[0].gaps, GAP)
})

test("partial text is beside the place, and never in the note, the history, the store or the sync", async () => {
  const w = world({ journal: [] }), note = await w.open()
  note.start(ID, at(note.view, "here"))
  const before = note.view.state.doc
  let seen = 0
  for (const line of LINES.slice(0, final(1) - 1)) {
    await note.receive(line)
    const [preview] = note.previews()
    if (preview.stable + preview.pending) { seen++; assert.equal(preview.pos, at(note.view, "here")) }
  }
  assert.ok(seen > 5)
  assert.ok(note.view.state.doc.eq(before))
  assert.equal(undoDepth(note.view.state), 0)
  assert.equal(w.batches.length, 0)
  assert.doesNotMatch(JSON.stringify(w.disk), /plan the/)
  await say(note, LINES.slice(final(1) - 1, final(1)))
  assert.deepEqual(note.previews().map(({ stable, pending }) => stable + pending), [""])
})

test("events that come twice, late and in another order change nothing", async () => {
  const w = world(), note = await w.open()
  note.start(ID, at(note.view, "here"))
  // The end first, then each group of six lines backwards, and all of it again.
  const mixed = [LINES.at(-1), ...LINES.flatMap((_, i) => i % 6 ? [] : LINES.slice(i, i + 6).reverse()), ...LINES]
  w.journal = []
  await note.receive(mixed[0])
  assert.equal(note.status().recordings[0].problem.reason, "missing-text")
  await say(note, mixed)
  assert.equal(text(note), TEXT)
  assert.equal(note.status().recordings[0].state, "completed")
})

const POINTS = ["before the store", "after the store", "before the acknowledgement", "after the acknowledgement", "before the server has it", "after the server has it"]
test("a crash at each step of each sentence gives the same note", async () => {
  let crashes = 0
  for (const point of POINTS) for (const index of [1, 3, 9, 11, 14, 24]) {
    const w = world(), first = await w.open()
    let armed = false
    w.crash = here => { if (!armed || here !== point) return false; armed = false; crashes++; return true }
    first.start(ID, at(first.view, "here"))
    await say(first, LINES.slice(0, final(index) - 1))
    armed = true
    w.journal = JOURNAL.slice(0, index + 2) // A header, and the segments up to this one.
    void first.receive(LINES[final(index) - 1])
    for (let i = 0; armed && i < 1_000; i++) await null
    armed = false
    const second = await w.open()
    assert.equal(first.view.state.doc.eq(second.view.state.doc), true, `${point}, segment ${index}`)
    w.journal = JOURNAL
    await say(second, LINES)
    assert.equal(textOf(w.server.doc), TEXT, `${point}, segment ${index}`)
    assert.equal(w.acknowledged.at(-1), 26)
  }
  assert.equal(crashes, POINTS.length * 6 - POINTS.slice(4).length) // A gap changes no text, so nothing of it is sent.
})

test("a device that cannot save acknowledges and sends nothing, and says so", async () => {
  const w = world(), note = await w.open()
  note.start(ID, at(note.view, "here"))
  await say(note, LINES.slice(0, final(1)))
  const sent = w.batches.length, count = w.acknowledged.at(-1)
  w.full = true
  await say(note, LINES.slice(0, final(9)))
  assert.deepEqual([w.batches.length, w.acknowledged.at(-1), note.status().saved, note.status().storeError.message], [sent, count, false, "The disk is full."])
  assert.match(text(note), /plants on the cards/)
  // The page stops here. The journal still has what was not stored.
  w.full = false
  const again = await w.open()
  await say(again, LINES)
  assert.equal(textOf(w.server.doc), TEXT)
})

test("a cancel in the middle of a sentence keeps the final ones and drops the preview", async () => {
  const w = world({ journal: [] }), note = await w.open()
  note.start(ID, at(note.view, "here"))
  await say(note, LINES.slice(0, final(3) - 3))
  assert.notEqual(note.previews()[0].pending + note.previews()[0].stable, "")
  await note.cancel(ID)
  assert.deepEqual([note.previews(), w.cancelled], [[], [ID]])
  // This sentence was final before the runtime heard of the cancel, so it counts. The next one does not.
  await say(note, [LINES[final(3) - 1], JSON.stringify({ type: "end", recordingId: ID, state: "cancelled", endSample: 1, segments: 4, gaps: 0 }), ...LINES.slice(final(3))])
  assert.equal(text(note), "Plan\nLet's plan the open day for the garden. We open the gate at ten and close at four.\nNext steps")
  assert.equal(note.status().recordings[0].state, "cancelled")
})

test("no network for the whole recording, while a colleague writes, moves the line and deletes it", async () => {
  for (const change of ["write", "move", "delete"]) {
    const w = world({ blocks: [START[0], { id: "here", type: "paragraph", content: "Before. After." }, START[2]] }), note = await w.open(), other = await colleague(w.server)
    note.setOnline(false)
    note.start(ID, at(note.view, "here", 7))
    await say(note, LINES.slice(0, final(5)))
    if (change === "write") { await other.change([{ type: "replaceText", id: "here", from: 0, to: 0, expect: "", text: "Hello. " }]); await other.change([{ type: "insert", place: { at: "start" }, blocks: [{ type: "paragraph", content: "New." }] }]) }
    if (change === "move") await other.change([{ type: "move", ids: ["here"], place: { at: "end" } }])
    if (change === "delete") await other.change([{ type: "remove", ids: ["here"] }])
    note.setOnline(true)
    await note.idle()
    await say(note, LINES)
    await other.sync.flush()
    const spoken = TEXT.split("\n").slice(1, 5), [first, ...rest] = spoken
    const expected = {
      write: ["New.", "Plan", `Hello. Before. ${first} After.`, ...rest, "Next steps"],
      move: ["Plan", "Next steps", `Before. ${first} After.`, ...rest],
      delete: ["Plan", ...rest, "Next steps"],
    }[change]
    assert.equal(text(note), expected.join("\n"), change)
    assert.ok(other.view.state.doc.eq(note.view.state.doc))
    assert.deepEqual(note.status().conflicts.map(conflict => conflict.text), change === "delete" ? [first] : [])
    if (change !== "delete") continue
    note.resolve(note.status().conflicts[0].id, "restore")
    await note.idle()
    assert.match(textOf(w.server.doc), /Let's plan the open day/)
    assert.deepEqual(note.status().conflicts, [])
  }
})

test("two recordings go into one note at two places", async () => {
  const w = world({ journal: [] }), note = await w.open(), second = LINES.map(line => line.replaceAll(ID, "second"))
  note.start(ID, at(note.view, "here"))
  note.start("second", at(note.view, "next", 10))
  for (const [i, line] of LINES.entries()) { await note.receive(line); await note.receive(second[i]) }
  const spoken = TEXT.split("\n").slice(1, 5)
  assert.equal(text(note), ["Plan", ...spoken, `Next steps ${spoken[0]}`, ...spoken.slice(1)].join("\n"))
  assert.deepEqual(note.status().recordings.map(({ gaps }) => gaps.length), [1, 1])
})

test("an undo takes one sentence and leaves the words of a colleague, also after a move and a restart", async () => {
  const w = world({ journal: [] }), note = await w.open(), other = await colleague(w.server)
  note.start(ID, at(note.view, "here"))
  await say(note, LINES.slice(0, final(3)))
  await other.sync.flush()
  await other.change([{ type: "replaceText", id: "here", from: 43, to: 43, expect: "", text: "(at the back) " }])
  await other.change([{ type: "move", ids: ["here"], place: { at: "start" } }])
  await note.sync()
  await note.idle()
  assert.equal(text(note).split("\n")[0], "Let's plan the open day for the garden. We (at the back) open the gate at ten and close at four.")
  const again = await w.open()
  assert.equal(again.undo(), "sentence")
  assert.equal(text(again).split("\n")[0], "Let's plan the open day for the garden.  (at the back)")
  assert.equal(again.redo(), "sentence")
  assert.match(text(again), /We open the gate at ten and close at four\./)
  again.undo()
  // The undone sentence is stored too.
  await again.idle()
  const third = await w.open()
  assert.equal(third.redo(), "sentence")
  assert.match(text(third), /We open the gate at ten and close at four\./)
  again.undo()
  assert.equal(text(again).split("\n")[0].trim(), "(at the back)")
  assert.equal(again.undo(), null)
})

test("undo goes back in the order of the work, sentences and typing", async () => {
  const w = world({ journal: [] }), note = await w.open()
  type(note.view, "plan", 4, " A")
  note.start(ID, at(note.view, "here"))
  await say(note, LINES.slice(0, final(1)))
  type(note.view, "plan", 6, " B")
  assert.deepEqual([note.undo(), text(note).split("\n")[0]], ["typing", "Plan A"])
  assert.deepEqual([note.undo(), text(note).split("\n")[1]], ["sentence", ""])
  assert.deepEqual([note.undo(), text(note).split("\n")[0]], ["typing", "Plan"])
  assert.deepEqual([note.redo(), note.redo(), note.redo()], ["typing", "sentence", "typing"])
  assert.match(text(note), /^Plan A B\nLet's plan/)
})

test("the same sentence a second time is a duplicate for the note", async () => {
  const w = world({ journal: [] }), note = await w.open()
  note.start(ID, at(note.view, "here"))
  await say(note, LINES.slice(0, final(1)))
  note.undo()
  const again = await w.open(), insert = [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content: "x" }] }]
  assert.equal(applyNoteOperations(again.view.state, insert, { operationId: `${ID}/1` }).status, "duplicate")
  assert.equal(applyNoteOperations(again.view.state, insert, { operationId: `${ID}/2` }).status, "applied")
})

test("a sentence waits while an input method composes a word", async () => {
  const w = world({ journal: [] }), note = await w.open()
  note.start(ID, at(note.view, "here"))
  note.view.composing = true
  const done = say(note, LINES.slice(0, final(1)))
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(text(note), "Plan\n\nNext steps")
  note.view.composing = false
  await done
  assert.match(text(note), /Let's plan/)
})

// --- Short recordings that are written here, one second for each sentence ------------------------------------------------

const SECOND = 16_000
const line = (type, at, rest = {}) => JSON.stringify({ type, recordingId: "r", ...(type === "transcript" && { revision: 1, isFinal: true, kind: "speech" }), ...(at !== null && { segmentIndex: at, startSample: at * SECOND, endSample: (at + 1) * SECOND }), ...rest })
const sentence = (at, text, rest) => line("transcript", at, { text, ...rest })
const end = (state, seconds, rest) => line("end", null, { state, endSample: seconds * SECOND, ...rest })
const lines = (...texts) => texts.map((content, i) => ({ id: `b${i}`, type: "paragraph", content }))
const spoken = note => note.status().recordings.at(-1)

test("a sentence that is said twice is not lost when the line of the second one goes", async () => {
  // Said before in another line, said before and taken back, and said before in the line that goes.
  for (const before of ["other line", "undone", "undone in the same line"]) for (const words of ["Thank you.", "谢谢大家。", "…"]) {
    const w = world({ blocks: lines("One.", "Two.", "Three."), journal: [] }), note = await w.open(), other = await colleague(w.server)
    note.start("first", at(note.view, before === "undone in the same line" ? "b1" : "b0", 4))
    await say(note, [sentence(0, words).replace('"r"', '"first"')])
    await other.sync.flush()
    note.setOnline(false)
    if (before !== "other line") assert.equal(note.undo(), "sentence")
    note.start("second", at(note.view, "b1", 4))
    await say(note, [sentence(0, words).replace('"r"', '"second"')])
    await other.change([{ type: "remove", ids: ["b1"] }])
    note.setOnline(true)
    await note.idle()
    const name = `${before}, ${words}`, kept = text(note).split(words).length - 1
    assert.equal(kept, before === "other line" ? 1 : 0, name)
    assert.deepEqual(note.status().conflicts.map(conflict => conflict.text.trim()), [words], name)
    // An undo takes the one that is left, and there is none for the one in the list.
    assert.equal(note.undo(), kept ? "sentence" : null, name)
    assert.equal(text(note).includes(words), false, name)
  }
})

test("a colleague who writes the same words keeps them, and the place stays in its line", async () => {
  const w = world({ blocks: lines("One.", "Two."), journal: [] }), note = await w.open(), other = await colleague(w.server)
  note.start("r", at(note.view, "b0", 4))
  await say(note, [sentence(0, "Thank you.")])
  await other.sync.flush()
  note.setOnline(false)
  note.undo()
  await other.change([{ type: "replaceText", id: "b1", from: 4, to: 4, expect: "", text: " Thank you." }])
  note.setOnline(true)
  await note.idle()
  assert.equal(note.undo(), null)
  await say(note, [sentence(1, "See you.")])
  assert.equal(text(note).replaceAll(/ +/g, " "), "One. See you.\nTwo. Thank you.")
  // The same small word before and behind the place, while someone moves the line.
  const v = world({ blocks: lines("We open the gate", "End."), journal: [] }), second = await v.open(), friend = await colleague(v.server)
  second.start("r", at(second.view, "b0", 16))
  second.setOnline(false)
  await friend.change([{ type: "replaceText", id: "b0", from: 16, to: 16, expect: "", text: " and the bar" }])
  await friend.change([{ type: "move", ids: ["b0"], place: { at: "end" } }])
  second.setOnline(true)
  await second.idle()
  await say(second, [sentence(0, "at ten")])
  assert.equal(text(second), "End.\nWe open the gate at ten and the bar")
})

test("an undo leaves the words of a colleague who wrote the same and deleted the line of the speech", async () => {
  const w = world({ blocks: lines("One.", "Two."), journal: [] }), note = await w.open(), other = await colleague(w.server)
  note.start("r", at(note.view, "b1", 4))
  await say(note, [sentence(0, "Thank you.")])
  await other.sync.flush()
  await other.change([{ type: "replaceText", id: "b0", from: 4, to: 4, expect: "", text: " Thank you." }])
  await other.change([{ type: "remove", ids: ["b1"] }])
  await note.sync()
  await note.idle()
  assert.deepEqual([text(note), note.undo(), text(note)], ["One. Thank you.", null, "One. Thank you."])
})

test("the same words that a colleague writes inside a sentence are in the list when an undo takes the sentence", async () => {
  const w = world({ blocks: lines("One."), journal: [] }), note = await w.open(), other = await colleague(w.server)
  note.start("r", at(note.view, "b0", 4))
  await say(note, [sentence(0, "Thank you.")])
  await other.sync.flush()
  note.setOnline(false)
  note.undo()
  await other.change([{ type: "replaceText", id: "b0", from: 10, to: 10, expect: "", text: " Thank you." }])
  note.setOnline(true)
  await note.idle()
  // In the note, or in the list.
  assert.equal(text(note).split("Thank").length - 1 + note.status().conflicts.filter(conflict => conflict.text === "Thank you.").length, 1)
})

test("what a colleague writes at the place stays behind the next sentence", async () => {
  const w = world({ blocks: lines("One."), journal: [] }), note = await w.open(), other = await colleague(w.server)
  note.start("r", at(note.view, "b0", 4))
  await say(note, [sentence(0, "Two.")])
  await other.sync.flush()
  await other.change([{ type: "replaceText", id: "b0", from: 9, to: 9, expect: "", text: " [a question]" }])
  await note.sync()
  await say(note, [sentence(1, "Three.")])
  assert.equal(text(note), "One. Two. Three. [a question]")
})

test("a sentence without a word is found, and an undo takes it", async () => {
  // A search for no word never ended. In its own process, so that it cannot hold the tests.
  const found = execFileSync(process.execPath, ["--input-type=module", "-e", `import { findWords } from ${JSON.stringify(new URL("../src/places.mjs", import.meta.url).href)}; console.log(JSON.stringify([findWords("The value is undefined ... here.", "..."), findWords("undefined", "..."), findWords("undefined", " ")]))`], { encoding: "utf8", timeout: 20_000 })
  assert.equal(found.trim(), '[[{"from":23,"to":26}],[],[]]')
  const w = world({ blocks: lines("The value is undefined"), journal: [] }), note = await w.open()
  note.start("r", at(note.view, "b0", 22))
  await say(note, [sentence(0, "...")])
  assert.equal(text(note), "The value is undefined ...")
  assert.deepEqual([note.undo(), text(note).trim(), note.redo(), text(note)], ["sentence", "The value is undefined", "sentence", "The value is undefined ..."])
})

test("an end without a count ends the recording when the audio or the journal is complete", async () => {
  const start = async journal => { const w = world({ blocks: lines("One."), journal }), note = await w.open(); note.start("r", at(note.view, "b0", 4)); return { w, note } }
  const full = await start([])
  await say(full.note, [sentence(0, "Two."), end("completed", 1)])
  assert.deepEqual([spoken(full.note).state, spoken(full.note).problem], ["completed", null])
  // The end is early. The next sentence, or the journal, completes it.
  const early = await start([])
  await say(early.note, [end("completed", 1)])
  assert.deepEqual([spoken(early.note).state, spoken(early.note).problem.reason], ["recording", "missing-text"])
  await say(early.note, [sentence(0, "Two.")])
  assert.deepEqual([spoken(early.note).state, spoken(early.note).problem, text(early.note)], ["completed", null, "One. Two."])
  const cancelled = await start([sentence(0, "Two."), end("cancelled", 1)])
  await say(cancelled.note, [end("cancelled", 1)])
  assert.deepEqual([spoken(cancelled.note).state, text(cancelled.note)], ["cancelled", "One. Two."])
})

test("an error takes the preview away, and one that is final ends the recording", async () => {
  const w = world({ blocks: lines("One."), journal: [sentence(0, "Two.")] }), note = await w.open(), partial = line("transcript", 1, { text: "partial words", isFinal: false }), error = recoverable => line("error", null, { reason: "engine-failed", retryHint: "Start again.", recoverable })
  note.start("r", at(note.view, "b0", 4))
  await say(note, [sentence(0, "Two."), partial])
  assert.equal(note.previews()[0].pending, "partial words")
  await say(note, [error(true)])
  assert.deepEqual([note.previews()[0].pending, spoken(note).state, spoken(note).problem.hint], ["", "recording", "Start again."])
  await say(note, [line("resume", null), sentence(1, "Three."), line("transcript", 2, { text: "more", isFinal: false }), error(false)])
  assert.deepEqual([note.previews(), spoken(note).state, spoken(note).problem.hint, text(note)], [[], "failed", "Start again.", "One. Two. Three."])
})

test("a final that the receiver refuses is in the list, and the recording goes on", async () => {
  const long = "word ".repeat(8_000).trim(), hours = 10 * 3_600, late = (at, words) => sentence(at, words, { startSample: (at + hours) * SECOND, endSample: (at + 1 + hours) * SECOND })
  const w = world({ blocks: lines("One."), journal: [] }), note = await w.open()
  note.start("r", at(note.view, "b0", 4))
  await say(note, [sentence(0, "Two."), sentence(1, long), sentence(2, "Three."), late(3, "Four."), late(4, "Five."), end("completed", 5 + hours, { segments: 5 })])
  assert.deepEqual([spoken(note).state, spoken(note).next, spoken(note).problem], ["completed", 5, null])
  assert.deepEqual(note.status().conflicts.map(({ reason, text }) => [reason, text]), [["refused", long], ["refused", "Four."]])
  assert.deepEqual(spoken(note).gaps.map(({ startSample, endSample, reason }) => [startSample / SECOND, endSample / SECOND, reason]), [[3, 3 + hours, "discontinuity"]])
  for (const words of ["Two.", "Three.", "Five."]) assert.match(text(note), new RegExp(words))
  // Early: the one before it is still on its way, and the journal has both.
  const v = world({ blocks: lines("One."), journal: [sentence(0, "Two."), sentence(1, long)] }), second = await v.open()
  second.start("r", at(second.view, "b0", 4))
  await say(second, [sentence(1, long), sentence(2, "Three.")])
  assert.deepEqual([text(second), second.status().conflicts.length], ["One. Two. Three.", 1])
})

test("a long recording goes on after a restart, also when its journal has only the new lines", async () => {
  const count = 4_100, w = world({ blocks: lines("One."), journal: [] }), note = await w.open()
  note.start("r", at(note.view, "b0", 4))
  for (let i = 0; i < count; i++) void note.receive(sentence(i, i % 100 ? "" : `Sentence ${i}.`))
  await note.idle()
  assert.equal(spoken(note).next, count)
  const again = await w.open()
  await say(again, [sentence(count, "The last one."), end("completed", count + 1, { segments: count + 1 })])
  assert.deepEqual([spoken(again).state, spoken(again).problem], ["completed", null])
  assert.match(text(again), /Sentence 4000\.\n?.*The last one\./s)
  // More events than the receiver keeps, and the first one is only in the journal.
  const v = world({ blocks: lines("One."), journal: [] }), second = await v.open()
  second.start("r", at(second.view, "b0", 4))
  v.journal = Array.from({ length: count }, (_, i) => sentence(i, i % 100 ? "" : `Sentence ${i}.`))
  for (const event of v.journal.slice(1)) void second.receive(event)
  await second.idle()
  assert.equal(spoken(second).next, count)
})

test("the text of days without a network goes to a server that limits a request", async () => {
  const w = world({ blocks: lines("One."), journal: [] }), sizes = [], { push } = w.server
  w.server = { ...w.server, get doc() { return this.source.doc }, get version() { return this.source.version }, source: w.server }
  const note = await w.open({ transport: { pull: since => w.server.source.pull(since), async push(batch) { const size = JSON.stringify(batch).length; sizes.push(size); if (size > 5_000_000) throw Object.assign(new Error("The request is too large."), { code: "too-large" }); return push.call(w.server.source, batch) } } })
  note.setOnline(false)
  note.start("r", at(note.view, "b0", 4))
  for (let i = 0; i < 200; i++) await note.receive(sentence(i, `${i} ${"word ".repeat(5_760)}end.`))
  await note.idle()
  note.setOnline(true)
  await note.idle()
  assert.deepEqual([note.status().unsent, note.status().syncError], [0, null])
  assert.ok(sizes.length >= 5 && Math.max(...sizes) < 1_500_000, `${sizes}`)
  assert.equal(textOf(w.server.source.doc), text(note))
  assert.equal(text(note).split("end.").length - 1, 200)
})

test("a closed note takes nothing more", async () => {
  const w = world({ blocks: lines("One."), journal: [] }), note = await w.open()
  note.start("r", at(note.view, "b0", 4))
  await say(note, [sentence(0, "Two.")])
  // This one came before the close, so it counts.
  const last = note.receive(sentence(1, "Three."))
  await note.close()
  await last
  const { doc } = note.view.state, stored = structuredClone(w.disk)
  assert.throws(() => note.start("s", 2), /closed/)
  await note.receive(sentence(2, "Four."))
  await note.cancel("r")
  await note.retry()
  assert.deepEqual([note.undo(), note.redo(), note.resolve("x", "discard")], [null, null, false])
  assert.equal(text(note), "One. Two. Three.")
  assert.ok(note.view.state.doc.eq(doc))
  assert.deepEqual([w.disk, w.cancelled], [stored, []])
})

test("a cancel on a full disk reaches the runtime, is said, and is still a cancel after a reload", async () => {
  const w = world({ blocks: lines("One."), journal: [] }), note = await w.open()
  note.start("r", at(note.view, "b0", 4))
  await say(note, [sentence(0, "Two."), line("transcript", 1, { text: "Three", isFinal: false })])
  w.full = true
  await note.cancel("r")
  await note.idle()
  assert.deepEqual([w.cancelled, note.previews(), note.status().saved, note.status().storeError.message], [["r"], [], false, "The disk is full."])
  // The store never heard of the cancel. The runtime did, and its end is in the journal.
  w.full = false
  w.journal = [sentence(0, "Two."), end("cancelled", 1, { segments: 1 })]
  const again = await w.open()
  assert.deepEqual([spoken(again).state, again.previews(), text(again)], ["cancelled", [], "One. Two."])
})

test("a preview has the spaces that its sentence will have", async () => {
  for (const [content, offset, words] of [["Let's plan.", 0, "Hello."], ["One Two", 3, "and"], ["One.", 4, "Two."], ["开始结束", 2, "中间。"], ["One , two", 4, "more"]]) {
    const w = world({ blocks: lines(content), journal: [] }), note = await w.open()
    note.start("r", at(note.view, "b0", offset))
    await say(note, [sentence(0, words, { isFinal: false, revision: 0 })])
    const [{ before, stable, pending, after }] = note.previews(), shown = content.slice(0, offset) + before + stable + pending + after + content.slice(offset)
    await say(note, [sentence(0, words)])
    assert.equal(shown, text(note))
  }
})

test("a server that stops ends each open answer of a recording", async () => {
  const recordings = createRecordings({ fixture: new URL("../fixtures/recording.jsonl", import.meta.url), speed: 0.001 })
  recordings.start("r")
  const read = (async () => { let count = 0; for await (const _line of recordings.follow("r")) count++; return count })()
  await new Promise(resolve => setTimeout(resolve, 20))
  recordings.close()
  const count = await Promise.race([read, new Promise(resolve => setTimeout(resolve, 2_000, "it still waits"))])
  assert.equal(typeof count, "number", String(count))
})
