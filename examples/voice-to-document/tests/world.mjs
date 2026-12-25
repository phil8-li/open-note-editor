/**
 * One note, one person who speaks, one who types, and a network, a disk and a runtime that fail on command.
 * It runs the application on the real packages. Only the page, the clock and the microphone are missing.
 *
 * The world keeps its own list of every word: who wrote it, and who removed it. The checks read the finished note
 * against that list. They do not ask the application where it put something.
 */
import { applyNoteOperations, noteBlocks, openNote } from "@phil8-li/open-note-editor/engine"
import { createNoteAuthority, createNoteSync, noteSyncPlugin, unsentNoteSteps } from "@phil8-li/open-note-editor/sync"
import { closeHistory, history } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { Transform } from "@tiptap/pm/transform"
import { openVoiceNote } from "../src/voice-note.mjs"

export function random(seed) {
  let a = seed >>> 0
  const next = () => { a = a + 0x6d2b79f5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32 }
  return { next, int: max => Math.floor(next() * max), pick: list => list[Math.floor(next() * list.length)], chance: share => next() < share }
}

/** A view without a page. `history()` is the part that the editor has in a page. */
export const headless = plugins => ({
  state: EditorState.create({ schema: openNote([]).doc.type.schema, plugins: [history(), ...plugins] }),
  dispatch(transaction) { this.state = this.state.apply(transaction) },
  updateState(state) { this.state = state },
})

export const blocksOf = doc => { const found = []; doc.descendants((node, pos) => { if (node.type.name === "blockContainer") found.push({ id: node.attrs.id, pos, type: node.firstChild.type.name, text: node.firstChild.textContent }); return !node.isTextblock }); return found }
export const textOf = doc => blocksOf(doc).map(block => block.text).join("\n")
const forever = () => new Promise(() => {})
class Crash extends Error {}

// --- Words --------------------------------------------------------------------------------------------------------

const cjk = number => [...String(number)].map(digit => "〇一二三四五六七八九"[digit]).join("")
/** Every word is there once in the world, so a count of it finds a loss and a copy. */
export const wordOf = (who, chinese, i, k) => chinese ? `${{ a: "甲", b: "乙" }[who]}${cjk(i)}之${cjk(k)}。` : `${who}-${i}-${k}.`
export const WORD = /[abcs]-\d+-\d+\.|o-[a-z]+-\d+\.|[甲乙][〇一二三四五六七八九]+之[〇一二三四五六七八九]+。/gu
export const wordsOf = text => text.match(WORD) ?? []
/** Sentences that people say again and again. Only their number says if one is lost. */
const COMMON = ["r-0-0.", "r-1-0. r-1-1.", "又一次。"], COMMON_WORD = /r-\d-\d\.|又一次。/gu
const commonOf = text => { const counts = {}; for (const word of text.match(COMMON_WORD) ?? []) counts[word] = (counts[word] ?? 0) + 1; return counts }
/** `left` without `right`, word for word. */
const without = (left, right) => Object.fromEntries(Object.entries(left).map(([word, count]) => [word, count - (right[word] ?? 0)]).filter(([, count]) => count > 0))

/** What the runtime says about one recording. Every partial has a "~", so a leak into the note is easy to find. */
export function recordingOf(id, rng, count, common = null) {
  const lines = [], segments = []
  let at = 0, chinese = rng.chance(0.4)
  const say = event => lines.push({ type: event.type, recordingId: id, ...event })
  for (let index = 0; index < count; index++) {
    const kind = index === 0 ? "speech" : rng.pick(["speech", "speech", "speech", "speech", "speech", "silence", "gap"])
    const startSample = at, endSample = at += (kind === "silence" ? 4_000 + rng.int(60_000) : 16_000 + rng.int(64_000))
    if (rng.chance(0.2)) chinese = !chinese
    let words = kind === "speech" ? Array.from({ length: 1 + rng.int(3) }, (_, k) => wordOf(id, chinese, index, k)) : []
    let text = words.join(chinese ? "" : " ")
    if (kind === "speech" && common?.chance(0.4)) { words = []; text = common.pick(COMMON) }
    if (kind === "speech") for (let revision = 0, all = rng.int(3); revision < all; revision++) {
      const middle = startSample + Math.floor((endSample - startSample) * (revision + 1) / (all + 1))
      say({ type: "input", endSample: middle })
      say({ type: "transcript", segmentIndex: index, revision, startSample, endSample: middle, text: "~" + text.slice(0, 3 + revision * 3), isFinal: false, stableText: "~" })
    }
    say({ type: "input", endSample })
    say(kind === "gap" ? { type: "gap", segmentIndex: index, startSample, endSample, reason: rng.pick(["discontinuity", "device-changed"]) }
      : { type: "transcript", segmentIndex: index, revision: 9, startSample, endSample, text, isFinal: true, kind })
    segments.push({ index, kind, words, text, startSample, endSample })
  }
  say({ type: "end", state: "completed", endSample: at, segments: count, gaps: segments.filter(({ kind }) => kind === "gap").length })
  return { id, lines, segments, said: 0 }
}

// --- The world ----------------------------------------------------------------------------------------------------

export class World {
  constructor({ seed = 1, blocks = 5, crashes = true } = {}) {
    this.rng = random(seed)
    // Its own numbers, so that the other schedules stay as they are.
    const common = random(seed ^ 0x5bd1e995)
    this.common = common.chance(0.35) ? common : null
    this.dropped = {}
    this.commons = { typed: {}, removed: {}, undone: {}, restored: {} }
    this.crashes = crashes
    this.words = new Map()
    this.problems = []
    this.counts = { crashes: 0, undo: 0, redo: 0, common: 0, commons: 0, mistaken: 0, placed: 0, partials: 0, reported: 0, refused: 0, returned: 0, twice: 0, redone: 0, unfound: 0 }
    this.recordings = new Map()
    this.moved = new Set()
    this.splits = new Map()
    this.guides = new Map()
    this.armed = this.fault = null
    this.acknowledged = {}
    this.serial = this.starts = 0
    const start = Array.from({ length: blocks }, (_, i) => ({ id: `o${i}`, type: i === 0 ? "heading" : "paragraph", content: [0, 1].map(k => this.write("original", `o-${String.fromCharCode(97 + i)}-${k}.`)).join(" ") }))
    this.start = start.map(({ id }) => id)
    this.server = createNoteAuthority({ doc: openNote(start).doc })
    this.disk = null
    this.refuse = false
    // The other person uses the sync of the package as it is.
    this.other = headless([noteSyncPlugin({ clientId: "other", version: 0 })])
    this.other.updateState(EditorState.create({ doc: this.server.doc, plugins: this.other.state.plugins }))
    this.otherSync = createNoteSync({ view: this.other, transport: this.server })
    this.otherSync.setOnline(false)
  }

  write(owner, word) { this.words.set(word, { owner, removed: false, undone: false }); return word }
  count(list, words, sign = 1) { for (const [word, count] of Object.entries(words)) this.commons[list][word] = (this.commons[list][word] ?? 0) + sign * count }
  fail(kind, detail) { this.problems.push({ kind, detail }) }

  // --- The device of the person who speaks ---

  /** Open the note as the page does it. A crash can also come while it opens, so it can need more than one start. */
  async open({ online = true } = {}) {
    for (;;) {
      const device = { alive: true }, world = this
      device.crashed = new Promise(resolve => { device.crash = () => { device.alive = false; world.armed = null; world.counts.crashes++; resolve("crashed") } })
      const at = point => {
        if (world.armed !== point) return false
        // A new start reads sentences that the network still holds back, before it asks for the edits of others. The run
        // without a crash gets both in the other order, so the two notes can differ and are not compared.
        const late = [...world.recordings.keys()].some(id => world.journal(id).some(line => {
          const { segmentIndex } = JSON.parse(line)
          return segmentIndex >= (world.note.status().recordings.find(entry => entry.id === id)?.next ?? 0) && world.delivering !== `${id}/${segmentIndex}`
        }))
        if (late) world.uneven = true
        world.crashed = true
        // The run without crashes reads the journal at the same moment, as a new start does.
        if (!world.crashes) { world.armed = null; world.reads = true; return false }
        device.crash()
        return true
      }
      const opened = openVoiceNote({
        online, clientId: `speaker-${++this.starts}`,
        loadNote: async () => ({ version: world.server.version, doc: world.server.doc.toJSON() }),
        mount(plugins) {
          const view = headless(plugins), { dispatch } = view
          view.dispatch = function (transaction) {
            if (!device.alive || (device.ready && transaction.docChanged && at("before the note changes"))) throw new Crash()
            const before = this.state.doc
            const state = world.common && this.state
            dispatch.call(this, transaction)
            if (state) world.weigh(state, this.state)
            const { operationId } = transaction.getMeta("openNoteEditorOperation") ?? {}
            // While the page opens, the stored edits come back one after another. That is no change of the note. It is ready
            // when it asks for something new.
            if (device.ready || operationId) world.watch(before, this.state.doc, operationId)
            if (device.ready && transaction.docChanged && at("after the note changed")) throw new Crash()
          }
          return world.view = view
        },
        store: {
          read: async () => {
            if (!world.disk) return null
            // The guides go back to the stored note too.
            world.guides = new Map(structuredClone(world.stored))
            return structuredClone(world.disk)
          },
          write: async value => {
            if (!device.alive || at("before the store")) return forever()
            if (world.refuse) { world.counts.refused++; throw new Error("The disk is full.") }
            if (JSON.stringify(value).includes("~")) world.fail("preview", "Partial text is in the store.")
            world.disk = { ...world.disk, ...value }
            world.stored = structuredClone([...world.guides])
            if (at("after the store")) return forever()
          },
        },
        transport: {
          pull: async since => { device.ready = true; return device.alive ? world.server.pull(since) : forever() },
          push: async batch => {
            if (!device.alive || at("before the server has it")) return forever()
            const { fault } = world
            world.fault = null
            // After a new start the device can have more requests to send, so the lost one can be another.
            if (fault && world.crashed) world.uneven = true
            if (fault === "request lost") throw new Error("No network.")
            const answer = await world.server.push(batch)
            if (at("after the server has it")) return forever()
            if (fault === "answer lost") throw new Error("No network.")
            return answer
          },
        },
        source: {
          journal: async id => { device.ready = true; return device.alive ? world.journal(id) : forever() },
          acknowledge: async (id, count) => {
            if (!device.alive || at("before the acknowledgement")) return forever()
            const stored = world.disk.tail.recordings.find(entry => entry.id === id)
            if (!(stored?.next >= count)) world.fail("lost", `Segment ${count - 1} of ${id} is acknowledged and not stored.`)
            world.acknowledged[id] = Math.max(world.acknowledged[id] ?? 0, count)
            if (at("after the acknowledgement")) return forever()
          },
          cancel: async id => device.alive ? world.stopRecording(id) : forever(),
        },
      })
      const note = await Promise.race([opened, device.crashed])
      if (note === "crashed") continue
      device.ready = true
      Object.assign(this, { device, note, online })
      if (await this.settle() !== "crashed") return this
    }
  }
  get doc() { return this.note.view.state.doc }
  /** Wait for the device, or start it again after a crash. */
  async settle() {
    const end = await Promise.race([this.note.idle(), this.device.crashed])
    this.conflicted ||= this.note.status().conflicts.length > 0
    if (this.reads) { this.reads = false; await this.note.retry(); return this.settle() }
    if (end === "crashed") await this.open({ online: this.online })
    return end
  }
  /** Do something on the device. After a crash the page starts again at once. */
  async act(run) {
    let error
    try { if (await Promise.race([run(), this.device.crashed]) !== "crashed") return this.settle() } catch (cause) { error = cause }
    if (this.device.alive) throw error
    await this.open({ online: this.online })
  }

  // --- The runtime ---

  speak(id, count, pos) {
    const recording = recordingOf(id, this.rng, count, this.common)
    this.recordings.set(id, recording)
    for (const { words } of recording.segments) for (const word of words) this.write("speech", word)
    const { rng } = this
    // Lines can come twice, late, and in another order.
    recording.wire = recording.faults === false ? [] : recording.lines.flatMap((line, at) => [
      { line, at, when: at + (rng.chance(0.15) ? rng.int(7) : 0) }, ...(rng.chance(0.15) ? [{ line, at, when: at + 0.5 + rng.int(9) }] : []),
    ]).sort((left, right) => left.when - right.when)
    const place = blocksOf(this.doc).findLast(block => block.pos + 2 <= pos)
    // The word before the caret, or none at the start of the line.
    const word = wordsOf(place.text.slice(0, pos - place.pos - 2)).at(-1)
    this.guides.set(id, { block: place.id, earlier: this.earlier(this.doc, place.id), word, first: word })
    recording.place = place.id
    recording.aim = blocks => blocks.findLast(({ text }) => recording.segments.some(({ words }) => words.some(word => text.includes(word)))) ?? blocks.find(block => block.id === place.id)
    return this.act(async () => this.note.start(id, pos))
  }
  /** The runtime has stored each final that it sent, and it sent everything before the newest line that arrived. */
  journal(id) {
    const { lines, said } = this.recordings.get(id)
    return lines.slice(0, said).filter(line => line.isFinal || line.type === "gap" || line.type === "end").map(line => JSON.stringify(line))
  }
  async deliver(id) {
    const recording = this.recordings.get(id), next = recording.wire.shift()
    recording.said = Math.max(recording.said, next.at + 1)
    if (next.line.isFinal === false) this.counts.partials++
    this.delivering = `${id}/${next.line.segmentIndex}`
    await this.act(() => this.note.receive(JSON.stringify(next.line)))
    this.delivering = null
  }
  /** The person drops the rest. What the runtime confirmed before stays. */
  stopRecording(id) {
    const recording = this.recordings.get(id)
    if (recording.lines.slice(0, recording.said).some(line => line.type === "end")) return
    const said = recording.lines.slice(0, recording.said), finals = said.filter(line => line.isFinal || line.type === "gap").length
    recording.lines = [...said, { type: "end", recordingId: id, state: "cancelled", endSample: recording.segments[finals - 1]?.endSample ?? 0, segments: finals, gaps: 0 }]
    recording.wire = [...recording.wire.filter(({ at }) => at < recording.said), { line: recording.lines.at(-1), at: recording.said, when: 0 }]
    for (const { words } of recording.segments.slice(finals)) for (const word of words) this.words.delete(word)
    recording.segments = recording.segments.slice(0, finals)
    recording.cancelled = true
  }

  // --- The other person ---

  type(view, owner, { id, text, pos }, inHistory = true) {
    const isCommon = owner === "other" && this.common?.chance(0.3), word = isCommon ? this.common.pick(COMMON) : this.write(owner, `${owner === "other" ? "c" : "s"}-${++this.serial}-0.`)
    if (isCommon) this.count("typed", commonOf(word))
    // Between two words, never inside one.
    const places = [0, ...[...text.matchAll(/[.。]/gu)].map(({ index }) => index + 1)], at = this.rng.pick([...places, text.length, text.length])
    const wanted = at === 0 ? word + " " : " " + word
    if (view === this.other) this.apply([{ type: "replaceText", id, from: at, to: at, expect: "", text: wanted }])
    // A person makes a pause between two words. Without it the history takes both as one.
    else view.dispatch(closeHistory(view.state.tr.insertText(wanted, pos + 2 + at)).setMeta("addToHistory", inHistory))
    return word
  }
  apply(operations) { const result = applyNoteOperations(this.other.state, operations, { newId: () => `c${++this.serial}` }); if (result.status === "applied") this.other.dispatch(result.transaction) }
  remove(words) { for (const word of words) this.words.get(word).removed = true }
  removeBlock({ id, text }) { this.remove(wordsOf(text)); this.count("removed", commonOf(text)); this.apply([{ type: "remove", ids: [id] }]) }
  removeWord({ id, text }) {
    const word = this.rng.pick(wordsOf(text))
    if (!word) return
    this.remove([word])
    this.apply([{ type: "replaceText", id, from: text.indexOf(word), to: text.indexOf(word) + word.length, expect: word, text: "" }])
  }
  move({ id }, target) { if (id !== target.id) { this.moved.add(id); this.apply([{ type: "move", ids: [id], place: this.rng.pick([{ after: target.id }, { before: target.id }]) }]) } }
  wasMoved(id) { return this.moved.has(id) || this.moved.has(this.splits.get(id)) }
  add({ id }) { this.apply([{ type: "insert", place: { after: id }, blocks: [{ type: "paragraph", content: this.write("other", `c-${++this.serial}-0.`) }] }]) }
  /** The Enter key inside a line. */
  split({ id, text, pos }) {
    const places = [...text.matchAll(/[.。]/gu)].map(({ index }) => index + 1).filter(at => at < text.length)
    if (!places.length) return
    const { state } = this.other, { blockContainer, paragraph } = state.schema.nodes, half = `c${++this.serial}`
    this.splits.set(half, this.splits.get(id) ?? id)
    if (this.wasMoved(id)) this.moved.add(half)
    this.other.dispatch(state.tr.split(pos + 2 + this.rng.pick(places), 2, [{ type: blockContainer, attrs: { id: half } }, { type: paragraph }]))
  }
  async syncOther() {
    const count = () => [this.server.doc, this.other.state.doc].map(doc => commonOf(textOf(doc))), [served, own] = count(), base = this.otherBase ?? {}, reported = () => commonOf(this.otherSync.conflicts().map(({ text }) => text).join("\n")), old = reported()
    this.otherSync.setOnline(true)
    await this.otherSync.flush()
    this.otherSync.setOnline(false)
    this.conflicted ||= this.otherSync.conflicts().length > 0
    // The sync of the package can take one of two equal sentences for a copy and remove it. That is no loss of this application, so it has its own count.
    const now = this.otherBase = count()[1], found = reported()
    for (const word of Object.keys({ ...served, ...own })) {
      const at = counts => counts[word] ?? 0, missing = at(served) + at(own) - at(base) - at(now) - at(found) + at(old)
      if (missing > 0) { this.counts.mistaken += missing; this.count("removed", { [word]: missing }) }
    }
  }

  /** The person puts the text of a conflict back. */
  async restore({ id, text }) {
    // What a person does with a text that is still in the note, or partly: throw it away, or leave it in the list.
    const here = wordsOf(text).filter(word => textOf(this.doc).includes(word)).length
    if (here && here < wordsOf(text).length) return
    this.count(here ? "removed" : "restored", commonOf(text))
    if (here) return this.act(async () => this.note.resolve(id, "discard"))
    for (const word of wordsOf(text)) this.words.get(word).restored = true
    await this.act(async () => this.note.resolve(id, "restore"))
  }

  // --- Undo ---

  /** Run it and compare the words before and after it. The sync that follows brings the words of others. */
  async compare(run) {
    let kind, gone, back, common, before
    await this.act(async () => {
      before = wordsOf(textOf(this.doc))
      const commonBefore = commonOf(textOf(this.doc)), { canUndo, canRedo } = this.note.status()
      const spoken = this.redoing ? null : this.newest()
      kind = run()
      const now = wordsOf(textOf(this.doc)), commonNow = commonOf(textOf(this.doc))
      // The button is on, or the note has a sentence that nobody touched. Then something must happen.
      // After someone divided and moved a line and wrote in it, the application can lose the place of a sentence. A limit in the README.
      if (!kind && spoken && !canUndo && this.splits.size && this.moved.size) this.counts.unfound++
      else if (!kind && (this.redoing ? canRedo : canUndo || spoken)) this.fail("undo", `${this.redoing ? "A redo" : "An undo"} did nothing${spoken ? `, and ${spoken} is in the note` : ""}.`)
      common = { gone: without(commonBefore, commonNow), back: without(commonNow, commonBefore) }
      gone = before.filter(word => !now.includes(word))
      back = now.filter(word => !before.includes(word))
      if (kind === "sentence" && gone.length) { const { words } = this.sentenceOf(gone[0]) ?? { words: [] }; if (words.some(word => now.includes(word)) && !words.some(word => this.words.get(word).removed) && !this.splits.size) this.fail("undo", `The undo left a part of ${words}.`) }
      if (now.length !== before.length - gone.length + back.length) this.fail("undo", "A word is there twice after an undo or a redo.")
    })
    return { kind, gone, back, common, before, sentence: this.sentenceOf([...gone, ...back][0]) }
  }
  /** The words of a sentence that is in the note as it was said, and that no person or conflict touched. */
  newest() {
    const lines = blocksOf(this.doc).map(({ text }) => text)
    for (const { segments } of this.recordings.values()) for (const { words, text } of segments.slice(-20)) if (words.length && lines.some(line => line.includes(text)) && !words.some(word => { const { removed, undone, restored } = this.words.get(word); return removed || undone || restored })) return words
    return null
  }
  /** One undo of a sentence that is not the only one with its words. */
  isCommon({ gone, back, common }) {
    const changed = Object.keys({ ...common.gone, ...common.back })
    return !gone.length && !back.length && changed.length > 0 && COMMON.some(sentence => changed.every(word => sentence.includes(word) && (common.gone[word] ?? common.back[word]) === 1))
  }
  async undo() {
    this.redoing = false
    const result = await this.compare(() => this.note.undo()), { kind, gone, back, common, sentence } = result
    if (kind === "typing" && (back.length || gone.length > 1 || (gone.length && this.words.get(gone[0]).owner !== "speaker"))) this.fail("undo", `An undo of typing removed ${gone} and brought back ${back}.`)
    if (kind === "typing") for (const word of gone) this.words.get(word).undone = this.counts.undo + 1
    if (kind !== "sentence") return kind
    this.counts.undo++
    this.count("undone", common.gone)
    if (this.isCommon(result) && !Object.keys(common.back).length) { this.counts.common++; return kind }
    if (Object.keys({ ...common.gone, ...common.back }).length) this.fail("undo", `An undo of ${gone} also changed ${JSON.stringify(common)}.`)
    if (!sentence || back.length || gone.some(word => !sentence.words.includes(word))) this.fail("undo", `An undo removed ${gone} and brought back ${back}.`)
    for (const word of gone) if (this.words.has(word)) this.words.get(word).undone = this.counts.undo
    return kind
  }
  async redo() {
    this.redoing = true
    const result = await this.compare(() => this.note.redo()), { kind, gone, back, common, before, sentence } = result
    this.redoing = false
    if (kind === "typing") for (const word of back) this.words.get(word).undone = false
    if (kind !== "sentence") return kind
    this.counts.redo++
    this.count("undone", common.back, -1)
    if (this.isCommon(result) && !Object.keys(common.gone).length) { this.counts.common++; return kind }
    // All that this undo took, without what is back already. A word that the other person removed since then can be there or not.
    const number = this.words.get(back[0])?.undone, taken = sentence?.words.filter(word => this.words.get(word).undone === number && !before.includes(word) && (!this.words.get(word).removed || back.includes(word)))
    if (!sentence || gone.length || !back.length || back.some(word => !this.words.get(word).undone || !sentence.words.includes(word)) || (!this.splits.size && back.join() !== taken.join())) this.fail("undo", `A redo brought back ${back} of ${sentence?.words} and removed ${gone}.`)
    // A part was back already, so the rest stands behind it: the order is free from now on.
    if (sentence?.words.some(word => before.includes(word))) for (const word of sentence.words) this.words.get(word).restored = true
    // The other person has not seen the undo. When they move or divide that line now, their sync keeps its text, and the redo is a second copy.
    const theirs = textOf(this.other.state.doc)
    for (const word of back) Object.assign(this.words.get(word), { undone: false, unseen: theirs.includes(word) })
    return kind
  }
  sentenceOf(word) { for (const { segments } of this.recordings.values()) for (const segment of segments) if (segment.words.includes(word)) return segment }

  // --- Checks ---

  earlier(doc, id) { const all = blocksOf(doc).map(block => block.id); return all.slice(0, Math.max(0, all.indexOf(id))) }

  /** The sync of the package can take one of two equal sentences for a copy and remove it. Count what a change of the server took from the note. */
  weigh(before, after) {
    const served = state => { const back = new Transform(state.doc); for (const { inverted } of unsentNoteSteps(state).reverse()) back.step(inverted); return commonOf(textOf(back.doc)) }
    if (before.doc.eq(after.doc) || unsentNoteSteps(after).length > unsentNoteSteps(before).length) return
    const [old, now, from, to] = [commonOf(textOf(before.doc)), commonOf(textOf(after.doc)), served(before), served(after)]
    for (const word of Object.keys({ ...old, ...to })) this.dropped[word] = (this.dropped[word] ?? 0) + Math.max(0, (old[word] ?? 0) - (now[word] ?? 0) + (to[word] ?? 0) - (from[word] ?? 0))
  }

  /** After each change on the device: is new speech right behind the last sentence of its recording? */
  watch(before, after, operationId) {
    if (after === before) return
    const text = after.textContent
    if (text.includes("~")) this.fail("preview", "Partial text is in the note.")
    const old = new Set(wordsOf(textOf(before))), blocks = blocksOf(after), known = new Set(blocksOf(before).map(({ id }) => id))
    for (const [id, guide] of this.guides) {
      const { segments } = this.recordings.get(id)
      // A redo of a repeated sentence can belong to each recording that has it, so the next place is free.
      if (this.redoing && segments.some(({ words, text }) => !words.length && text) && Object.keys(without(commonOf(textOf(after)), commonOf(textOf(before)))).length) guide.free = true
      const spoken = this.redoing ? segments.filter(({ words }) => words.length) : segments.filter(({ index }) => operationId === `${id}/${index}`)
      for (const segment of spoken) {
        const block = blocks.findIndex(({ text }) => segment.words.some(word => !old.has(word) && text.includes(word)))
        if (!segment.words.length && segment.text) {
          // A sentence that others say too. Its line is the one that has it once more now. After someone divides it, nobody knows which half.
          const was = new Map(blocksOf(before).map(({ id, text }) => [id, text])), line = blocks.find(({ id, text }) => Object.keys(without(commonOf(text), commonOf(was.get(id) ?? ""))).length)
          if (line) Object.assign(guide, { block: line.id, before: null, gone: false, word: null, common: true })
        }
        if (block < 0) continue
        const target = blocks.findIndex(entry => entry.id === guide.block), alive = target >= 0 && known.has(guide.block)
        const [firstWord] = segment.words.filter(word => blocks[block].text.includes(word)), at = blocks[block].text.indexOf(firstWord)
        const last = alive && Math.max(-1, ...segments.filter(({ index }) => index < segment.index).flatMap(({ words }) => words).filter(word => !this.words.get(word).restored).map(word => blocks[target].text.indexOf(word)))
        // The words between the last sentence and this one are new ones of other people, or this is a new paragraph behind the last one.
        const flat = blocks.flatMap(({ text }, i) => wordsOf(text).map(word => ({ word, i }))), first = flat.findIndex(({ word }) => word === firstWord)
        const previous = [guide.first, ...segments.filter(({ index }) => index < segment.index).flatMap(({ words }) => words).filter(word => !this.words.get(word).restored)].findLast(word => flat.some(entry => entry.word === word))
        const from = flat.findIndex(({ word }) => word === previous), near = from >= 0 && from < first
          && (flat.slice(from + 1, first).every(({ word, i }) => !(word.startsWith("o-") || segments.some(({ index, words }) => index > segment.index && words.includes(word))) || blocks[i].id.startsWith("back-")) || (block === flat[from].i + 1 && !known.has(blocks[block].id)))
        // Without a word that is left, only the line is known. Each half of a line that someone divided is right.
        const line = at => { const id = blocks[at]?.id; return this.splits.get(id) ?? id }, home = line(target) ?? guide.block
        const divided = (from < 0 || line(flat[from].i) !== home || this.moved.size > 0 || from < first) && (line(block) === home || (line(block - 1) === home && !known.has(blocks[block].id)))
        // Its line is gone, and others moved lines since then: its own new paragraph is all that can be asked.
        const lonely = (guide.gone || this.splits.size > 0) && !known.has(blocks[block].id) && this.isInside(blocks, block, this.recordings.get(id).place)
        const beside = guide.before && !known.has(blocks[block].id) && blocks[block - 1]?.id === guide.before.findLast(entry => known.has(entry))
        // A redo after an undo that could not take all of a later sentence, because someone divided it.
        const rest = this.redoing && segments.some(({ index, words }) => index > segment.index && words.some(word => flat.some(entry => entry.word === word)))
        if (rest) for (const word of segment.words) this.words.get(word).restored = true // Its order is free from now on.
        const right = guide.free || (guide.common && this.splits.size > 0) || near || divided || beside || lonely || rest || (alive ? (block === target ? at > last : block === target + 1 && !known.has(blocks[block].id))
          : !known.has(blocks[block].id) && [blocks[block - 1]?.id, line(block - 1)].includes(guide.earlier.findLast(entry => known.has(entry))))
        this.counts.placed++
        if (!right) this.fail("misplaced", `Segment ${segment.index} of ${id} is in block ${block} (${blocks[block].id}) and not behind ${guide.block}.`)
        if (!known.has(blocks[block].id) && this.wasMoved(blocks[block - 1]?.id)) this.moved.add(blocks[block].id) // It follows a line that someone moved.
        Object.assign(guide, { block: blocks[block].id, before: null, gone: false, free: false, common: false, word: segment.words.at(-1) })
      }
      const here = guide.word && !this.words.get(guide.word)?.restored && blocks.find(({ id, text }) => text.includes(guide.word) && !id.startsWith("back-"))
      if (here) guide.block = here.id
      else if (!blocks.some(block => block.id === guide.block)) {
        const root = this.splits.get(guide.block) ?? guide.block, half = root && blocks.findLast(({ id }) => this.splits.get(id) === root)
        const next = half?.id ?? guide.earlier.findLast(entry => blocks.some(block => block.id === entry))
        // A half that is left, or the block before it: both are where the line was.
        guide.before = half ? guide.earlier : guide.before
        guide.gone = true
        guide.block = next // None: the start of the note.
      }
      guide.earlier = this.earlier(after, guide.block)
    }
  }

  /** Do the blocks of the first note that nobody moved still stand on their side? `home` is where the recording started. */
  isInside(blocks, at, home) {
    const own = this.start.indexOf(this.splits.get(home) ?? home)
    return own < 0 || this.wasMoved(home) || this.start.every((id, i) => {
      const found = blocks.findIndex(block => block.id === id)
      return found < 0 || i === own || this.wasMoved(id) || (i < own ? found < at : found > at)
    })
  }

  /** Everything arrives, both people come online, and then the note must be right. */
  async finish() {
    this.refuse = false
    this.armed = this.fault = null
    this.online = true
    for (const [id, recording] of this.recordings) while (recording.wire.length) await this.deliver(id)
    await this.act(async () => { this.note.setOnline(true); await this.note.retry() })
    for (let seen = -1; seen !== this.server.version;) {
      seen = this.server.version
      await this.syncOther()
      await this.act(() => this.note.sync())
    }
    this.check()
    await Promise.all([this.note.close(), this.otherSync.close()])
    return this
  }

  check() {
    const { doc } = this.server, blocks = blocksOf(doc), all = blocks.map(({ text }) => text).join("\n"), status = this.note.status()
    if (!this.doc.eq(doc) || !this.other.state.doc.eq(doc)) this.fail("converge", "The devices do not have the document of the server.")
    if (!status.saved) this.fail("lost", "The device says that not everything is stored.")
    if (all.includes("~") || this.note.previews().length) this.fail("preview", "A preview is left.")
    const conflicts = [...status.conflicts, ...this.otherSync.conflicts()].map(({ text }) => text).join("\n")
    for (const [word, { owner, removed, undone, unseen }] of this.words) {
      const times = all.split(word).length - 1
      // A limit of the sync: a line that two people move and change at once can keep a word that the other one put elsewhere.
      if (times > 1) { if (unseen) this.counts.redone++; else if (owner === "speech") this.fail("duplicate", `${word} is there ${times} times.`); else this.counts.twice++ }
      // Someone moved or divided that line at the same time. The sync then keeps its text, and the person can undo again.
      if (undone && times) { if (this.conflicted || this.moved.size || this.splits.size) this.counts.returned++; else this.fail("undo", `${word} came back after its undo.`) }
      if (times || removed || undone) continue
      if (conflicts.includes(word)) this.counts.reported++
      else this.fail(owner === "speech" ? "lost" : "collaborator", `${word} is gone, and nobody removed or reported it.`)
    }
    // The same sentence many times: no copy may be missing. A copy that two people removed counts twice, so this can miss one.
    const spoken = {}, there = commonOf(all), reported = commonOf(conflicts), { typed, removed, undone, restored } = this.commons
    for (const { segments } of this.recordings.values()) for (const { words, text } of segments) if (!words.length) for (const [word, count] of Object.entries(commonOf(text))) spoken[word] = (spoken[word] ?? 0) + count
    for (const word of Object.keys({ ...spoken, ...typed })) {
      const [said, times] = [(spoken[word] ?? 0) + (typed[word] ?? 0), there[word] ?? 0], known = times + (reported[word] ?? 0) + (removed[word] ?? 0) + (undone[word] ?? 0)
      // A copy that a person typed can be lost in the sync in rare rounds, and nobody hears of it. The README names it.
      const missing = Math.min(said - known, typed[word] ?? 0, this.dropped[word] ?? 0)
      if (missing > 0) this.counts.mistaken += missing
      if (known + Math.max(0, missing) < said) this.fail("lost", `${word} was written ${said} times, and ${known} of them are in the note, reported or removed.`)
      if (times > said + (restored[word] ?? 0)) { if (typed[word]) this.counts.twice++; else this.fail("duplicate", `${word} was said ${said} times and is there ${times} times.`) }
      this.counts.commons += said
      this.counts.reported += reported[word] ?? 0
    }
    const place = word => { const block = blocks.findIndex(({ text }) => text.includes(word)); return block < 0 ? null : { block, id: blocks[block].id, at: blocks[block].text.indexOf(word) } }
    for (const [id, { segments, cancelled, place: startBlock }] of this.recordings) {
      const entry = status.recordings.find(recording => recording.id === id)
      if (entry.state !== (cancelled ? "cancelled" : "completed") || entry.next !== segments.length) this.fail("lost", `${id} ended as ${entry.state} with ${entry.next} of ${segments.length} segments.`)
      const gaps = segments.filter(({ kind }) => kind === "gap")
      if (JSON.stringify(entry.gaps.map(({ startSample, endSample }) => [startSample, endSample])) !== JSON.stringify(gaps.map(({ startSample, endSample }) => [startSample, endSample]))) this.fail("gap", `The list of gaps of ${id} is wrong.`)
      if (this.acknowledged[id] !== segments.length) this.fail("lost", `${id} is not acknowledged to its end.`)
      // Text that came back from a conflict has its own paragraph, and its order is free.
      const found = segments.flatMap(({ words }) => words).filter(word => !this.words.get(word).restored).map(place).filter(found => found && !found.id.startsWith("back-"))
      for (let i = 1; i < found.length; i++) {
        const [left, right] = [found[i - 1], found[i]]
        if (left.block === right.block ? left.at > right.at : left.block > right.block && !this.wasMoved(left.id) && !this.wasMoved(right.id)) this.fail("misplaced", `Two sentences of ${id} changed their order.`)
      }
      // Without a move, each block of the first note stays on its side of the speech.
      if (this.moved.size || !this.start.includes(startBlock)) continue
      for (const [i, original] of this.start.entries()) {
        const at = blocks.findIndex(block => block.id === original), own = this.start.indexOf(startBlock)
        if (at >= 0 && i !== own && found.some(({ block }) => i < own ? block <= at : block >= at)) this.fail("misplaced", `${id} is on the wrong side of ${original}.`)
      }
    }
  }
  /** The note as people see it, for a comparison of two runs. Random ids are left out. */
  picture() { return JSON.stringify(noteBlocks(this.server.doc).map(({ type, content }) => [type, content])) }
}
