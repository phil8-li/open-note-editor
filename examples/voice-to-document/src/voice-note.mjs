/**
 * Speech becomes text in a shared note.
 *
 * Events of the voice runtime come in, and each final sentence goes into the note once, at a place that follows the
 * edits of other people. Partial text never touches the note. After a crash, the journal of the runtime fills in what
 * was not stored. This file has no page and no network: the host gives it a view, a store, a transport and a source.
 */
import { createLongAudioSession, joinTranscript } from "@phil8-li/open-local-voice-runtime"
import { applyNoteOperations, createNoteAnchor, createNoteOperationLedger } from "@phil8-li/open-note-editor/engine"
import { nextNoteBatch, noteSyncPlugin, receiveNoteBatches, unsentNoteSteps } from "@phil8-li/open-note-editor/sync"
import { redo, redoDepth, undo, undoDepth } from "@tiptap/pm/history"
import { EditorState, Plugin, PluginKey } from "@tiptap/pm/state"
import { Step, Transform } from "@tiptap/pm/transform"
import { countCopies, finder, findWords, followPlace, isPartOf, removeSpoken, wanted, withoutWords } from "./places.mjs"

const SAMPLE_RATE = 16_000
/** A pause this long, or a paragraph this long, ends the paragraph. */
const PARAGRAPH_PAUSE = 2 * SAMPLE_RATE, PARAGRAPH_CHARS = 600
/** Sentences that can be undone, and confirmed batches that the store keeps before it writes the whole note again. */
const UNDO_LIMIT = 50, BASE_BATCHES = 200
/** A server limits a request. A batch ends at this size as JSON. */
const BATCH_BYTES = 1_000_000

/** The insertion place of each recording, and the ranges of the last sentences. They are part of the editor state, so they move with it. */
const placesKey = new PluginKey("spokenPlaces")
const placesPlugin = saved => new Plugin({
  key: placesKey,
  state: {
    init: () => saved,
    apply(transaction, value, before) {
      const change = transaction.getMeta(placesKey)
      let { places, spoken } = value
      if (transaction.docChanged) {
        const follow = (place, side, ahead) => followPlace(place, side, transaction, before.doc, ahead)
        // What this person writes at the place comes before the next sentence. What others write there comes after it, so speech stays together.
        places = Object.fromEntries(Object.entries(places).map(([id, place]) => [id, follow(place, change?.received ? -1 : 1)]))
        // A range takes in what others write at its ends. `removeSpoken` leaves their words alone. Without its line it is empty,
        // or it would take the same words that someone wrote in the line before it.
        spoken = spoken.map(entry => {
          const from = follow({ pos: entry.from }, -1, true), to = follow({ pos: entry.to }, change?.added ? -1 : 1)
          return { ...entry, from: from.pos, to: from.fresh && to.fresh ? from.pos : to.pos }
        })
      }
      if (!change) return places === value.places ? value : { places, spoken }
      if (change.place) places = { ...places, ...change.place }
      if (change.added) spoken = [...spoken, { ...change.added, number: (spoken.at(-1)?.number ?? 0) + 1 }].slice(-UNDO_LIMIT)
      if (change.spoken) spoken = change.spoken
      if (change.removed) spoken = spoken.filter(entry => !change.removed(entry))
      return { places, spoken }
    },
  },
})

/**
 * `mount(plugins)` makes the view: an `EditorView`, or any object with `state`, `dispatch` and `updateState`. It adds `history()`.
 * `store` has `read()` and `write({ base?, tail })`. A write keeps all of it or nothing.
 * `transport` has `pull` and `push`, as `createNoteSync` wants them. `loadNote()` gives `{ version, doc }` of the server.
 * `source` belongs to the runtime: `journal(id)` gives the lines it stored, `acknowledge(id, count)` and `cancel(id)`.
 */
export async function openVoiceNote({ mount, store, transport, source, loadNote, online = true, clientId = crypto.randomUUID(), onChange = () => {} }) {
  const saved = await store.read(), tail = saved?.tail
  const recordings = new Map((tail?.recordings ?? []).map(entry => [entry.id, { ...entry, session: listen(entry) }]))
  let { version, doc } = saved?.base ?? await loadNote(), baseVersion = version
  let since = tail?.since ?? [], sent = null, conflicts = tail?.conflicts ?? [], undone = tail?.undone ?? []
  /** `changes` counts what happened, `stored` is the count that the store has. */
  let changes = saved ? 0 : 1, stored = 0, storeError = null, syncError = null, open = true

  // --- Open the note as it was stored -----------------------------------------------------------------------------

  const applied = [...recordings.values()].flatMap(({ id, next }) => Array.from({ length: next }, (_, index) => `${id}/${index}`))
  const view = mount([
    // The cursor of a recording says which operation ids are used, so the store does not keep a list of them.
    createNoteOperationLedger({ applied, limit: 100_000 }),
    noteSyncPlugin({ clientId, version: version + since.length }),
    placesPlugin({ places: {}, spoken: [] }),
    new Plugin({ state: { init: () => null, apply(transaction) { if (transaction.docChanged) queueMicrotask(changed); return null } } }),
  ])
  const { schema } = view.state, replay = steps => { const { tr } = view.state; for (const step of steps) tr.step(Step.fromJSON(schema, step)); view.dispatch(tr.setMeta("addToHistory", false)) }
  doc = schema.nodeFromJSON(doc)
  for (const step of since.flat()) doc = Step.fromJSON(schema, step).apply(doc).doc
  version += since.length
  view.updateState(EditorState.create({ doc, plugins: view.state.plugins }))
  if (tail) {
    // The batch that was on its way must stay one batch, so it is replayed and closed before the edits after it.
    sent = tail.sent
    if (sent) { replay(sent.steps); nextNoteBatch(view.state) }
    replay(tail.pending)
    view.dispatch(view.state.tr.setMeta(placesKey, { place: tail.places }))
    for (const entry of tail.spoken) view.dispatch(view.state.tr.setMeta(placesKey, { added: { ...entry, depth: 0 } }))
  }
  const placed = () => placesKey.getState(view.state)
  /** An input method composes a word. A change of the note would break it. */
  const composed = async () => { while (view.composing) await new Promise(resolve => setTimeout(resolve, 50)) }

  // --- Store: the note, the cursors and the places in one write ---------------------------------------------------

  /** The way back to the note as the server has it: without the edits that were not sent. */
  function confirmed(state) {
    const back = new Transform(state.doc)
    for (const { inverted } of unsentNoteSteps(state).reverse()) back.step(inverted)
    return back
  }

  function record() {
    const steps = unsentNoteSteps(view.state), { places, spoken } = placed(), pending = steps.slice(sent ? nextNoteBatch(view.state).steps.length : 0)
    const kept = [...recordings.values()].map(({ session, end, behind, ...entry }) => entry)
    const tail = { since, sent, pending: pending.map(({ step }) => step.toJSON()), conflicts, recordings: kept, places, spoken, undone }
    if (stored && since.length < BASE_BATCHES) return { tail }
    return { base: { version, doc: confirmed(view.state).doc.toJSON() }, tail: { ...tail, since: [] } }
  }
  let writes = Promise.resolve()
  /** True when the store has everything that happened before the call. */
  function save() {
    const wanted = changes
    return writes = writes.then(async () => {
      if (stored >= wanted) return true
      const now = changes, next = record(), covered = since.length
      try {
        // A copy: the record shares its parts with the running note.
        await store.write(structuredClone(next))
        stored = now
        storeError = null
        if (next.base) { baseVersion = next.base.version; since = since.slice(covered) }
      } catch (cause) { storeError = cause }
      onChange()
      return stored >= wanted
    })
  }
  function changed() {
    if (!open) return
    changes++
    onChange()
    void save().then(ok => { if (ok && online) void sync() })
  }

  // --- Speech -----------------------------------------------------------------------------------------------------

  /** The receiver starts at the cursor, so the journal needs only the segments that the note does not have. */
  function listen({ id: recordingId, next, endSample }) { return createLongAudioSession({ recordingId, collectText: false, startIndex: next, startSample: endSample }) }

  /** The spaces that a text needs at a place of a line. */
  function spaces(line, at, text) {
    const left = line.textBetween(Math.max(0, at - 2), at, "", "\ufffc"), right = line.textBetween(at, Math.min(line.content.size, at + 2), "", "\ufffc")
    return {
      before: left && !/\s$/u.test(left) ? joinTranscript([left, text]).slice(left.length, -text.length) : "",
      after: right && !/^[\s\p{P}]/u.test(right) ? joinTranscript([text, right]).slice(text.length, -right.length) : "",
    }
  }

  /** Put text at the place of a recording: into the line, or as a new paragraph below it. */
  function put(id, spokenText, { operationId, paragraph = false } = {}) {
    const { doc } = view.state, { pos, fresh } = placed().places[id], anchor = createNoteAnchor(doc, pos), $pos = doc.resolve(pos)
    let text = spokenText, result
    if (anchor && !fresh && !paragraph && $pos.parent.isTextblock) {
      const { before, after } = spaces($pos.parent, $pos.parentOffset, text)
      text = before + text + after
      // The engine refuses a code block with other rules, a table, or a place inside an emoji. Then a new paragraph takes the text.
      try { result = applyNoteOperations(view.state, [{ type: "replaceText", id: anchor.blockId, from: anchor.offset, to: anchor.offset, expect: "", text }], { operationId }) } catch { text = spokenText }
    }
    result ??= applyNoteOperations(view.state, [{ type: "insert", place: anchor ? { after: anchor.blockId } : { at: "start" }, blocks: [{ type: "paragraph", content: text }] }], { operationId })
    if (result.status !== "applied") return
    const { transaction } = result, [blockId] = result.blockIds, own = blockId !== anchor?.blockId
    let from = pos
    if (own) transaction.doc.descendants((node, at) => { if (node.attrs.id === blockId) from = at + 2; return !node.isTextblock })
    const to = from + text.length, end = from + text.trimEnd().length
    // The undo of the editor would also remove what others write inside the sentence, so sentences have their own undo below.
    view.dispatch(transaction.setMeta("addToHistory", false).setMeta(placesKey, {
      place: { [id]: { pos: end, fresh: false } },
      added: { id, text, spokenText, from, to, depth: undoDepth(view.state) },
    }))
  }

  /** After a long pause, or in a long line, the next sentence starts a paragraph. The first one goes to the caret. */
  const startsParagraph = ({ id, sentences, pause }) => {
    const line = view.state.doc.resolve(placed().places[id].pos).parent
    return sentences > 0 && line.content.size > 0 && (pause >= PARAGRAPH_PAUSE || line.content.size >= PARAGRAPH_CHARS)
  }

  /** One commit of the runtime: a sentence, a silence or a gap. */
  function commit(entry, { segmentIndex, kind, text, reason, startSample, endSample }) {
    const spokenText = text.trim()
    if (kind === "gap") entry.gaps.push({ segmentIndex, startSample, endSample, reason })
    else if (!spokenText) entry.pause += endSample - startSample
    else {
      const operationId = `${entry.id}/${segmentIndex}`
      try { put(entry.id, spokenText, { operationId, paragraph: startsParagraph(entry) }) } catch { report(operationId, spokenText) }
      entry.sentences++
      entry.pause = 0
      undone = undone.map(entry => ({ ...entry, final: true }))
    }
    entry.next = segmentIndex + 1
    entry.endSample = endSample
    entry.problem = null
    changes++
  }

  const report = (id, text) => { conflicts = [...conflicts, { id, reason: "refused", text, content: [], blockId: null }] }

  /**
   * The receiver refuses a final with a text above its limit, or behind audio that nobody mentioned, and then every later
   * one. So the text goes to the list, the missing audio is a gap, and the recording goes on.
   */
  function refused(entry, { segmentIndex, startSample, endSample, text = "", isFinal, type }) {
    if ((!isFinal && type !== "gap") || segmentIndex < entry.next) return
    const from = entry.endSample, isNext = segmentIndex === entry.next && typeof text === "string"
    const result = isNext && entry.session.push({ type: "gap", recordingId: entry.id, segmentIndex, startSample: from, endSample, reason: "refused" })
    if (result?.status !== "accepted") { entry.behind = true; return }
    const [own, ...later] = result.commits, hole = type === "gap" ? endSample : Math.min(startSample, endSample)
    commit(entry, hole > from ? { ...own, endSample: hole, reason: "discontinuity" } : { ...own, kind: "refused" })
    entry.endSample = endSample
    if (text.trim()) report(`${entry.id}/${segmentIndex}`, text.trim())
    for (const item of later) commit(entry, item)
  }

  /** The receiver waits for the segments that an `end` counts. Without the count, the audio or the journal says that all of them are here. */
  function finish(entry, journalRead = false) {
    const { end, endSample } = entry
    if (end && (Number.isInteger(end.segments) || (end.state === "completed" ? endSample >= end.endSample : journalRead))) entry.session.push(end)
    const { state } = entry.session.state()
    if (state !== "recoverable") entry.state = state
  }

  /** One line of the runtime. Returns the recording that it changed, or null. */
  function take(line) {
    let event
    try { event = JSON.parse(line) } catch { return null }
    const entry = recordings.get(event?.recordingId)
    if (!entry || entry.state !== "recording") return null
    if (event.type === "error") {
      entry.problem = { reason: event.reason, hint: event.retryHint }
      // Its words that were not final are gone. A final can overtake the `resume`, so the receiver does not wait for it.
      entry.session.push({ type: "resume", recordingId: entry.id })
      if (event.recoverable === false) entry.end ??= { type: "end", recordingId: entry.id, state: "failed", endSample: 0 }
      else entry.behind = true
    }
    else if (event.type === "end") entry.end = event
    else {
      if (event.type === "resume") entry.problem = null
      // A transcript that overtakes its `input` line would be refused.
      if (event.endSample) entry.session.push({ type: "input", recordingId: entry.id, endSample: event.endSample })
      const result = entry.session.push(event)
      if (result.status === "accepted") for (const item of result.commits) commit(entry, item)
      else if (result.reason === "invalid") refused(entry, event)
      if (result.status === "backpressure" || entry.session.state().state === "recoverable") entry.behind = true
    }
    finish(entry)
    return entry
  }

  /** Read what the runtime stored. Sentences that the note has already change nothing. */
  async function catchUp(entry) {
    try {
      const lines = await source.journal(entry.id)
      await composed()
      entry.session.resume()
      entry.behind = false
      for (const line of lines) take(line)
      if (entry.state === "recording") finish(entry, true)
      if ((entry.end || entry.behind) && entry.state === "recording") entry.problem = { reason: "missing-text", hint: "The journal has fewer sentences than the recording. Try again." }
    } catch { entry.problem = { reason: "journal-unreachable", hint: "The recording could not be read. Try again." } }
    entry.behind = false
  }

  /** Store first, then tell the runtime. Its journal can go only after that. */
  async function settle(entry) {
    changes++
    redraw()
    const { next } = entry
    if (!await save()) return
    // A lost answer costs nothing: the next one says the same and more.
    try { await source.acknowledge(entry.id, next) } catch { /* See above. */ }
    if (online) void sync()
  }

  /** The preview is a decoration, so an empty transaction shows the new one. */
  const redraw = () => { view.dispatch(view.state.tr.setMeta(placesKey, {})); onChange() }

  let work = Promise.resolve()
  const inOrder = run => { const result = work.then(run); work = result.catch(() => {}); return result }

  // --- Sync: one request at a time --------------------------------------------------------------------------------

  let running = null, again = false
  function sync() {
    again = true
    return running ??= (async () => {
      await null
      try {
        while (again && online && open) { again = false; await exchange() }
        syncError = null
      } catch (cause) { syncError = cause }
      running = null
      onChange()
    })()
  }

  function receive(batches, own = false) {
    const old = view.state, { transaction, conflicts: found } = receiveNoteBatches(old, batches)
    view.dispatch(transaction.setMeta(placesKey, { received: true }))
    version += batches.length
    since = [...since, ...batches.map(({ steps }) => steps)]
    changes++
    // The own batch is in the note already.
    if (own || (!found.length && !undone.length && !unsentNoteSteps(old).length && placed().spoken.every(entry => wordsIn(entry).length))) return
    const copies = countCopies(old.doc, confirmed(old), view.state.doc, confirmed(view.state).doc)
    const lost = reportLost(found, copies)
    if (lost.length) conflicts = [...conflicts, ...lost]
    followSentences(old)
    followUndone(copies)
    // No sentence of a recording stands behind the place of its next one.
    for (const [id, { pos, fresh }] of Object.entries(placed().places)) {
      const last = Math.max(pos, ...placed().spoken.filter(entry => entry.id === id && sameLine(entry.to, pos)).map(entry => entry.to))
      if (last > pos) view.dispatch(view.state.tr.setMeta(placesKey, { place: { [id]: { pos: last, fresh } } }))
    }
  }

  /** The conflicts that a person must see. The sync also reports text that is still in the note, and text that an undo here took. */
  function reportLost(found, { now, gone }) {
    const left = new Map(), known = found.length ? [...undone, ...placed().spoken.filter(entry => now(entry.spokenText).length)].map(entry => entry.spokenText) : []
    return found.flatMap(conflict => {
      if (!conflict.text) return [conflict]
      let { text } = conflict
      for (const sentence of new Set(known)) {
        const copies = findWords(text, sentence).length
        if (!copies) continue
        const missing = left.get(sentence) ?? Math.max(0, gone(sentence))
        left.set(sentence, Math.max(0, missing - copies))
        text = withoutWords(text, sentence, missing)
      }
      if (!text) return []
      if (conflict.reason !== "unseen-removed") return text.split("\n").some(line => line.trim() && (gone(line) > 0 || !now(line).length)) ? [{ ...conflict, text }] : []
      // An undo here also took what someone else wrote or moved between its words. That goes back at once. When the note has
      // the same words elsewhere, a person decides.
      return !now(text).length && restore({ ...conflict, text }) ? [] : [{ ...conflict, text }]
    })
  }

  /** Ranges that have none of the sentences that an undo can take. */
  const free = ranges => ranges.filter(range => !placed().spoken.some(other => wordsIn(other).length && range.from < other.to && other.from < range.to))

  /**
   * A line that someone divided and moved can come back in an order that the range of a sentence did not follow. Then the
   * sentence is in one of the halves. Else it is gone, and an undo cannot take it.
   */
  function followSentences(old) {
    if (placed().spoken.every(entry => wordsIn(entry).length)) return
    const here = finder(view.state.doc), before = placesKey.getState(old).spoken, spoken = placed().spoken.flatMap(entry => {
      if (wordsIn(entry).length) return [entry]
      const was = before.find(({ number }) => number === entry.number), blockId = removeSpoken(old.doc, was.from, was.to, was.text).at(-1)?.id
      const range = free(here(entry.spokenText)).findLast(({ from }) => isPartOf(view.state.doc, from, { ...entry, blockId }, old.doc))
      return range ? [{ ...entry, ...range }] : []
    })
    view.dispatch(view.state.tr.setMeta(placesKey, { spoken }))
  }

  /** Someone moved a line at the same moment as an undo here. The sync then keeps the text of the line. The sentence can be undone again, and the next one goes behind it. */
  function followUndone({ more, then, written, serverThen }) {
    for (const entry of undone) {
      const all = wanted(entry.spokenText), words = all.filter(word => more(word) > 0), whole = words.length * 2 >= all.length, place = placed().places[entry.id]
      if (!words.length) continue
      const here = finder(view.state.doc)
      // Its line can also be divided since the undo. Then the speech goes on in one of the halves.
      const isOld = range => (!place.fresh && sameLine(range.from, place.pos)) || isPartOf(view.state.doc, range.from, entry, serverThen, { others: undone.map(({ spokenText }) => spokenText), isWritten: written(entry.spokenText) > 0 })
      const ranges = here(words), others = free(ranges), range = others.find(isOld) ?? others.at(-1) ?? ranges.at(-1)
      // Others write the same words too. When the note has or gets such a copy, or can have got one
      // in exchange for the old line, it is this sentence only in its old line.
      const isShared = place.fresh || words.some(word => written(word) > 0 || then(word).length > 0)
      if (range && whole ? isShared && !isOld(range) : !words.some(word => more(word) > Math.max(0, written(word)))) continue
      const spread = range ? [range] : words.flatMap(word => here(word).slice(-1))
      const from = Math.min(...spread.map(range => range.from)), to = Math.max(...spread.map(range => range.to))
      const behind = to > place.pos && (!entry.final || [from, to].some(pos => sameLine(pos, place.pos)))
      // When only a part came back, a redo brings the rest.
      undone = undone.flatMap(other => other !== entry ? [other] : whole ? [] : [{ ...entry, spokenText: joinTranscript(all.filter(word => !words.includes(word))) }])
      view.dispatch(view.state.tr.setMeta(placesKey, {
        place: behind && { [entry.id]: { pos: to, fresh: false } },
        added: whole && { ...entry, from, to, text: entry.spokenText, depth: undoDepth(view.state) },
      }))
    }
  }
  const sameLine = (left, right) => view.state.doc.resolve(left).sameParent(view.state.doc.resolve(right))

  async function exchange() {
    if (sent) {
      // Its answer was lost, or it never left. The server knows a repeat by its number, also after a restart.
      const { status } = await transport.push(sent)
      await composed()
      const batch = { ...nextNoteBatch(view.state), version }
      sent = null
      changes++
      if (status === "accepted") receive([batch], true)
    }
    const answer = await transport.pull(version), news = answer.batches.filter(batch => batch.version >= version)
    if (!news.length && answer.version > version) throw Object.assign(new Error("The server no longer has the edits that this device needs."), { code: "version-gap" })
    await composed()
    if (news.length) receive(news)
    sent = nextNoteBatch(view.state, undefined, BATCH_BYTES)
    if (sent) {
      changes++
      // A batch that a crash could forget would come back as the edit of a stranger. So it leaves only after it is stored.
      if (await save()) again = true
      else sent = null
    } else if (changes > stored) await save()
  }

  // --- What a person can do ---------------------------------------------------------------------------------------

  /** What an undo of this sentence removes. Nothing when someone else removed it. */
  const wordsIn = ({ from, to, text }) => removeSpoken(view.state.doc, from, to, text)

  function restore({ text, blockId }) {
    const blocks = text.split("\n").filter(Boolean).map(content => ({ type: "paragraph", content }))
    if (!blocks.length) return false
    const here = Object.values(placed().places).at(-1), near = blockId ?? (here && createNoteAnchor(view.state.doc, here.pos)?.blockId)
    for (const place of [near && { after: near }, { at: "end" }]) {
      try { view.dispatch(applyNoteOperations(view.state, [{ type: "insert", place, blocks }], { newId: () => `back-${crypto.randomUUID()}` }).transaction.setMeta("addToHistory", false)); return true } catch { /* That block is gone. */ }
    }
    return false
  }

  const note = {
    view,
    /** The text of this recording goes to `pos`, or to the caret. Start the runtime when it resolves: then the place is stored. Use a new id each time. */
    start(id, pos = view.state.selection.head) {
      if (!open) throw new Error("This note is closed.")
      if (recordings.has(id)) throw new Error("This recording id is in use.")
      recordings.set(id, { id, state: "recording", next: 0, endSample: 0, sentences: 0, pause: 0, gaps: [], cancelled: false, problem: null })
      recordings.get(id).session = listen(recordings.get(id))
      view.dispatch(view.state.tr.setMeta(placesKey, { place: { [id]: { pos, fresh: false } } }))
      changes++
      onChange()
      return save()
    },
    /** One line of the runtime. It resolves when the line is stored and acknowledged, or when the store refused it. */
    receive: line => open ? inOrder(async () => {
      await composed()
      const before = changes, entry = take(line)
      if (!entry) return
      if ((entry.end || entry.behind) && entry.state === "recording") await catchUp(entry)
      if (changes !== before || entry.state !== "recording") await settle(entry)
      else redraw()
    }) : Promise.resolve(),
    /** Drop the words that are not final. The runtime hears it at once, also when the store refuses: a person expects that it stops to listen. It answers with an `end`. */
    async cancel(id) {
      const entry = recordings.get(id)
      if (!open || entry?.state !== "recording") return
      entry.cancelled = true
      changed()
      redraw()
      await source.cancel(id)
    },
    /** Read the journals of the open recordings, save and sync. After a restart, and for a button "Try again". */
    retry: () => open ? inOrder(async () => {
      for (const entry of recordings.values()) {
        if (entry.state === "recording") { await catchUp(entry); if (entry.cancelled && entry.state === "recording") await source.cancel(entry.id).catch(() => {}) }
        await settle(entry)
      }
      changed()
    }) : Promise.resolve(),
    /** The last sentence, or the last typing when that is newer. Returns what it undid. */
    undo() {
      if (!open) return null
      for (let last; (last = placed().spoken.at(-1));) {
        if (undoDepth(view.state) > last.depth) break
        // A paragraph that only had this sentence stays as an empty line. To remove the block would also take what others add to it meanwhile.
        const operations = wordsIn(last), result = operations.length ? applyNoteOperations(view.state, operations) : null
        view.dispatch((result?.transaction ?? view.state.tr).setMeta("addToHistory", false).setMeta(placesKey, { removed: ({ number }) => number === last.number }))
        if (!result) continue // Someone else removed that sentence.
        undone = [...undone.slice(-UNDO_LIMIT), { id: last.id, blockId: operations.at(-1).id, spokenText: operations.map(({ expect }) => expect).reverse().join("").trim(), final: false, depth: redoDepth(view.state) }]
        changed()
        return "sentence"
      }
      return undo(view.state, view.dispatch.bind(view)) ? "typing" : null
    },
    redo() {
      if (!open) return null
      const last = undone.at(-1)
      if (!last || last.final || redoDepth(view.state) > last.depth) return redo(view.state, view.dispatch.bind(view)) ? "typing" : null
      undone = undone.slice(0, -1)
      put(last.id, last.spokenText)
      changed()
      return "sentence"
    },
    /** Put the text of a conflict back into the note, or forget it. */
    resolve(id, action) {
      const conflict = conflicts.find(entry => entry.id === id)
      if (!open || !conflict || (action === "restore" && !restore(conflict))) return false
      conflicts = conflicts.filter(entry => entry !== conflict)
      changed()
      return true
    },
    setOnline(next) { online = next; if (next) void sync(); onChange() },
    /** The server has news. */
    sync,
    /** Resolves when nothing is left to do without an event from outside. */
    async idle() { for (let seen = -1; seen !== changes || running;) { seen = changes; await work; await writes; await running; await null } },
    status: () => ({
      saved: stored >= changes, online, unsent: unsentNoteSteps(view.state).length, version, baseVersion, conflicts, storeError, syncError,
      recordings: [...recordings.values()].map(({ session, end, behind, ...entry }) => ({ ...entry, heard: Math.max(entry.endSample, session.state().inputRange.endSample) })),
      canUndo: placed().spoken.findLast(entry => wordsIn(entry).length) !== undefined || undoDepth(view.state) > 0, canRedo: undone.at(-1)?.final === false || redoDepth(view.state) > 0,
    }),
    /** Text that can still change, with the position where it will go. For a decoration, never for the note. */
    previews: (state = view.state) => [...recordings.values()].filter(entry => entry.state === "recording" && !entry.cancelled).map(entry => {
      const { partialText, stableText } = entry.session.state()
      const { pos, fresh } = placesKey.getState(state).places[entry.id], $pos = state.doc.resolve(pos), paragraph = fresh || !$pos.parent.isTextblock || startsParagraph(entry)
      return { id: entry.id, pos, paragraph, ...(!paragraph && partialText && spaces($pos.parent, $pos.parentOffset, partialText)), stable: stableText, pending: partialText.slice(stableText.length) }
    }),
    async close() { open = false; await work; await save() },
  }
  await note.retry()
  return note
}
