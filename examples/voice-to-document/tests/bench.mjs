/**
 * Times of the application without a page: `node tests/bench.mjs [--quick]`. It prints JSON.
 * `commit`: from the final event to the note with the sentence. `stored`: until the sentence is stored and acknowledged.
 */
import { randomBytes } from "node:crypto"
import { openNote } from "@phil8-li/open-note-editor/engine"
import { createNoteAuthority, createNoteSync, noteSyncPlugin } from "@phil8-li/open-note-editor/sync"
import { EditorState } from "@tiptap/pm/state"
import { openVoiceNote } from "../src/voice-note.mjs"
import { blocksOf, headless } from "./world.mjs"

const quick = process.argv.includes("--quick"), WORDS = "garden table water gate plant card barn seed door weather map tea".split(" ")
const memory = () => { globalThis.gc?.(); return process.memoryUsage().heapUsed / 2 ** 20 }

/** One sentence of six words with a number, a pause after it, and a longer one after each sixth. */
function* recording(id, count) {
  let at = 0
  for (let i = 0; i < count; i++) {
    const text = `${WORDS[i % 12]} ${WORDS[(i * 5 + 3) % 12]} ${WORDS[(i * 7 + 1) % 12]} number ${i} is ready.`, end = at + 56_000, rest = end + (i % 6 === 5 ? 40_000 : 24_000)
    const line = (segmentIndex, startSample, endSample, text, kind) => JSON.stringify({ type: "transcript", recordingId: id, segmentIndex, revision: 3, startSample, endSample, text, isFinal: true, kind })
    yield { text, partial: JSON.stringify({ type: "transcript", recordingId: id, segmentIndex: 2 * i, revision: 0, startSample: at, endSample: at + 30_000, text: "~", isFinal: false }), final: line(2 * i, at, end, text, "speech"), pause: line(2 * i + 1, end, rest, "", "silence") }
    at = rest
  }
}

async function device(blocks) {
  const doc = openNote(Array.from({ length: blocks }, (_, i) => ({ id: `b${i}`, type: "paragraph", content: `Line ${i} of the note, with some words in it.` }))).doc
  const server = createNoteAuthority({ doc }), disk = {}, sizes = []
  const note = await openVoiceNote({
    mount: headless, transport: server, loadNote: async () => ({ version: 0, doc: doc.toJSON() }),
    store: { read: async () => disk.tail ? disk : null, write: async record => { sizes.push(JSON.stringify(record).length); Object.assign(disk, record) } },
    source: { journal: async () => [], acknowledge: async () => {}, cancel: async () => {} },
  })
  await note.idle()
  return { note, server, sizes }
}

async function commits(blocks, count) {
  const { note } = await device(blocks), middle = blocksOf(note.view.state.doc)[blocks >> 1], commit = [], stored = []
  note.start("r", middle.pos + 2 + middle.text.length)
  let sentence = null
  const { dispatch } = note.view
  note.view.dispatch = function (transaction) { dispatch.call(this, transaction); if (sentence && transaction.docChanged) { commit.push(performance.now() - sentence); sentence = null } }
  for (const { partial, final, pause } of recording("r", count + 10)) {
    await note.receive(partial)
    sentence = performance.now()
    const began = sentence
    await note.receive(final)
    stored.push(performance.now() - began)
    await note.receive(pause)
    await note.idle()
  }
  return { blocks, commit: commit.slice(10), stored: stored.slice(10) }
}

/** Eight hours: 5,760 sentences, each fifth second one. A colleague changes the note after each twentieth. */
async function longRecording(count) {
  const { note, server, sizes } = await device(3), other = headless([noteSyncPlugin({ clientId: "colleague", version: 0 })]), began = performance.now(), before = memory()
  other.updateState(EditorState.create({ doc: server.doc, plugins: other.state.plugins }))
  const sync = createNoteSync({ view: other, transport: server }), written = [], spoken = [], commit = []
  const [, middle] = blocksOf(note.view.state.doc)
  note.start("day", middle.pos + 2 + middle.text.length)
  let i = 0
  for (const { text, final, pause } of recording("day", count)) {
    const start = performance.now()
    await note.receive(final)
    commit.push(performance.now() - start)
    await note.receive(pause)
    spoken.push(text)
    if (++i % 20) continue
    await sync.flush()
    const word = ` [${randomBytes(4).toString("hex")}]`, blocks = blocksOf(other.state.doc), block = blocks[(i * 7919) % blocks.length]
    written.push(word)
    other.dispatch(other.state.tr.insertText(word, block.pos + 2 + block.text.length))
    await sync.flush()
    await note.sync()
  }
  await note.receive(JSON.stringify({ type: "end", recordingId: "day", state: "completed", endSample: 0, segments: 2 * count, gaps: 0 }))
  await note.sync()
  await note.idle()
  await sync.flush()
  const seconds = (performance.now() - began) / 1000, all = blocksOf(server.doc).map(({ text }) => text).join(" ")
  // The words of the colleague out, then the note must be the first lines, all sentences in order, and the last lines.
  const plain = written.reduce((left, word) => left.replace(word, ""), all), expected = [...[0, 1].map(k => `Line ${k} of the note, with some words in it.`), ...spoken, "Line 2 of the note, with some words in it."].join(" ")
  const differences = Number(plain !== expected) + written.filter(word => all.split(word).length !== 2).length + Number(!note.view.state.doc.eq(server.doc)) + Number(note.status().recordings[0].next !== 2 * count)
  await sync.close()
  return { sentences: count, seconds, differences, heapMB: memory() - before, blocks: blocksOf(server.doc).length, largestWrite: Math.max(...sizes), first: commit.slice(100, 600), last: commit.slice(-500) }
}

const result = { small: await commits(10, quick ? 50 : 300), large: await commits(10_000, quick ? 30 : 300), long: await longRecording(quick ? 600 : 5_760) }
if (import.meta.main) {
  const p95 = list => [...list].sort((a, b) => a - b)[Math.ceil(list.length * 0.95) - 1].toFixed(2)
  if (process.argv.includes("--json")) console.log(JSON.stringify(result))
  else {
    for (const { blocks, commit, stored } of [result.small, result.large]) console.log(`${blocks} blocks: p95 ${p95(commit)} ms to the note, ${p95(stored)} ms to the store (${commit.length} sentences)`)
    const { sentences, seconds, differences, heapMB, first, last, largestWrite } = result.long
    console.log(`${sentences} sentences in ${seconds.toFixed(1)} s, ${differences} differences, ${heapMB.toFixed(0)} MB more heap, p95 ${p95(first)} ms at the start and ${p95(last)} ms at the end, largest write ${(largestWrite / 1e6).toFixed(2)} MB`)
  }
}
