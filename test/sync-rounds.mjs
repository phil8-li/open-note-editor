// Random concurrent editing for the sync tests: one seed gives one round, and every round has an exact oracle.
import { BlockNoteEditor } from "@blocknote/core"
import { closeHistory, history, redo, undo } from "@tiptap/pm/history"
import { EditorState } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import { createNoteAuthority, createNoteSync, loadNoteSync, nextNoteBatch, noteSyncPlugin, receiveNoteBatches } from "../dist/sync.js"

export const schema = BlockNoteEditor.create({ schema: getNoteBlockSchema() }).pmSchema
export const block = (id, text, type = "paragraph", children) => schema.nodes.blockContainer.create({ id }, [
  schema.nodes[type].create(null, text ? schema.text(text) : undefined), ...(children ? [schema.nodes.blockGroup.create(null, children)] : []),
])
export const noteOf = blocks => schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))
export const baseNote = (count = 8) => noteOf(Array.from({ length: count }, (_, i) => block(`b${i}`, `base${i}_`, "paragraph", i === 3 ? [block("n0", "nest0_"), block("n1", "nest1_")] : undefined)))
const row = texts => schema.nodes.tableRow.create(null, texts.map(text => schema.nodes.tableCell.create(null, schema.nodes.tableParagraph.create(null, schema.text(text)))))
export const table = (id, rows) => schema.nodes.blockContainer.create({ id }, schema.nodes.table.create(null, rows.map(row)))
export const image = (id, url) => schema.nodes.blockContainer.create({ id }, schema.nodes.image.create({ url }))
/** A note with a table, code and an image, for edits that cross their borders. */
export const mixedNote = () => noteOf([
  block("b0", "base0_"), block("c0", "base1_", "codeBlock"), table("t0", [["base2_", "base3_"], ["base4_", "base5_"]]), image("i0", "base6_"), block("b1", "base7_"), block("b2", "base8_"),
])

export function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
export const wordsOf = text => text.match(/(?:w[0-9]+[a-z]|base|nest)[0-9]+_/g) ?? []
/** The address of an image counts as a word, so a lost image is a lost word. */
export const docWords = doc => wordsOf(doc.textBetween(0, doc.content.size, " ", node => ` ${node.attrs.url ?? ""} `))
export const blocksOf = doc => {
  const blocks = []
  doc.descendants((node, pos) => { if (node.type.name === "blockContainer") blocks.push({ id: node.attrs.id, node, pos }); return !node.isTextblock })
  return blocks
}

/** The pieces of text between two signs that are gone. A letter typed beside a piece changes it, and removes nothing. */
const removedParts = (before, after) => {
  const [was, now] = [before, after].map(doc => doc.textBetween(0, doc.content.size, "\n", "\n")), left = new Set(now.match(/[a-z0-9]+_?/g))
  return [...new Set(was.match(/[a-z0-9]+_?/g))].filter(part => !left.has(part) && was.split(part).length > now.split(part).length)
}

/**
 * A view without a DOM. `seen` collects each word that a local edit removed: its author had it on the screen. An undo or
 * a redo may remove only the words that this person wrote, so another word that it removes is not in `seen`.
 * An undo can also leave a word twice, and then two people can each remove one of them, one of them also with a redo.
 * `once` has the words with one copy less, and a second time in this map means that nobody has it any more.
 * `parts` has the parts of divided words that a local edit removed.
 */
export function headlessView(state, seen = new Set(), once = new Map()) {
  return {
    state, composing: false, seen, once, own: new Set(), back: new Set(), parts: new Set(),
    dispatch(tr) {
      const received = tr.getMeta("addToHistory") === false, before = received ? null : docWords(this.state.doc), old = this.state.doc
      this.state = this.state.apply(tr)
      const isUndo = Boolean(tr.getMeta("history$")), isRedo = Boolean(tr.getMeta("history$")?.redo)
      if (before && !isUndo) for (const part of removedParts(old, this.state.doc)) this.parts.add(part)
      if (before && (!isUndo || isRedo)) for (const word of new Set(before)) if (before.filter(one => one === word).length > docWords(this.state.doc).filter(one => one === word).length) once.set(word, (once.get(word) ?? 0) + 1)
      if (!before) return
      const after = new Set(docWords(this.state.doc)), had = new Set(before)
      for (const word of had) if (!after.has(word) && (!isUndo || this.own.has(word) || this.back.has(word))) seen.add(word)
      // An undo brought it back, so its author wants it again. Only a redo may take it away once more.
      if (isUndo) for (const word of after) if (!had.has(word) && seen.delete(word)) this.back.add(word)
    },
  }
}
export const syncedState = (doc, clientId, version = 0) => EditorState.create({ doc, plugins: [history({ newGroupDelay: 0 }), noteSyncPlugin({ clientId, version })] })

export const EDITS = ["type", "type", "type", "remove", "split", "join", "mark", "move", "nest", "kind", "cut"]
export const MIXED_EDITS = ["type", "cell", "cell", "remove", "join", "kind", "nest", "move", "move", "move", "split-type", "split-color", "color", "image", "cut-across"]
/** With blocks that a program replaces in place, as `replace` of the engine does. */
export const REWRITE_EDITS = [...EDITS, "rewrite", "rewrite", "rewrite", "move"]
/**
 * Longer texts of one person, so that others write inside them, and undo steps between the batches. `reword` replaces a
 * block with its own text and a new word. `rewrite` also copies the text of the blocks below it: that is a known limit.
 */
export const UNDO_EDITS = [...EDITS, "reword", "reword", "reword", "move", "phrase", "phrase", "phrase", "phrase", "undo", "undo", "undo", "redo"]

/** One random edit in a view. Returns the words it typed, if any. */
export function randomEdit(view, next, kinds, word) {
  const { state } = view, { tr, doc } = state, pick = list => list[Math.floor(next() * list.length)]
  const all = blocksOf(doc), texts = []
  doc.descendants((node, pos) => { if (node.isTextblock) texts.push({ node, from: pos + 1, to: pos + 1 + node.content.size }) })
  const kind = pick(kinds), target = pick(all), cells = texts.filter(({ node }) => node.type.name === "tableParagraph"), text = pick(kind === "cell" && cells.length ? cells : texts)
  const gap = ({ node, from }) => from + pick([0, ...[...node.textContent.matchAll(/_/g)].map(match => match.index + 1)])
  // Someone removed all text, and only images are left.
  if (!text && !["image", "color", "remove", "move", "nest", "undo", "redo"].includes(kind)) return
  closeHistory(tr)
  view.own.add(word)
  if (kind === "type" || kind === "cell") {
    const at = gap(text)
    // Most people type letter by letter, so half of the words arrive as several transactions.
    if (next() < 0.5) { view.dispatch(tr.insertText(word, at)); return word }
    for (let i = 0; i < word.length; i++) view.dispatch((i ? view.state.tr : tr).insertText(word[i], at + i))
    return word
  }
  if (kind === "phrase") {
    const more = [2, 3].map(first => `base${first}${word.match(/[0-9]+(?=_)/)[0]}_`)
    for (const part of more) view.own.add(part)
    view.dispatch(tr.insertText(word + more.join(""), gap(text)))
    return [word, ...more]
  }
  if (kind === "image") { view.dispatch(tr.insert(target.pos, image(`i${word}`, word))); return word }
  if (kind === "color") tr.setNodeAttribute(target.pos + 1, target.node.firstChild.type.name === "codeBlock" ? "language" : "textColor", pick(["red", "yellow", "blue"]))
  if (kind.startsWith("split-") && target.node.firstChild.type.name === "paragraph") {
    // The second edit is inside the block that the split made, so it joins the split while both are unsent.
    const at = target.pos + 2 + Math.floor(target.node.firstChild.content.size / 2)
    view.dispatch(tr.split(at, 2, [{ type: schema.nodes.blockContainer, attrs: { id: `s${word}` } }, { type: schema.nodes.paragraph }]))
    if (kind === "split-type") { view.dispatch(view.state.tr.insertText(word, at + 4)); return word }
    view.dispatch(view.state.tr.setNodeAttribute(at + 3, "textColor", "blue"))
    return
  }
  if ((kind === "rewrite" || kind === "reword") && target.node.firstChild.isTextblock) {
    // The new word looks like the old ones, so letters of two people could join to a third word.
    const other = `base1${word.match(/[0-9]+(?=_)/)[0]}_`
    view.own.add(other)
    view.dispatch(tr.replaceWith(target.pos, target.pos + target.node.nodeSize, block(target.id, next() < 0.5 ? other : `${other}${(kind === "reword" ? target.node.firstChild : target.node).textContent}`)))
    return other
  }
  if (kind === "undo") { undo(state, view.dispatch.bind(view)); return }
  if (kind === "redo") { redo(state, view.dispatch.bind(view)); return }
  if (all.length < 4) return
  const $target = doc.resolve(target.pos), alone = $target.parent.childCount === 1, removable = $target.depth > 1 || !alone
  // The last child takes its group with it, as the schema requires.
  const range = alone ? [target.pos - 1, target.pos + target.node.nodeSize + 1] : [target.pos, target.pos + target.node.nodeSize]
  if (kind === "remove" && removable) tr.delete(...range)
  const inBlock = text && text.node.type.name !== "tableParagraph" && text.node.type.name !== "codeBlock"
  if (kind === "split" && inBlock) tr.split(gap(text), 2, [{ type: schema.nodes.blockContainer, attrs: { id: `s${word}` } }, { type: schema.nodes.paragraph }])
  if (kind === "mark" && text.node.content.size) tr.addMark(text.from, text.to, schema.marks.bold.create())
  if (kind === "kind" && target.node.firstChild.isTextblock) tr.setNodeMarkup(target.pos + 1, schema.nodes[pick(["paragraph", "heading", "bulletListItem", "quote"])])
  if (kind === "cut" && text.node.content.size) { const [from, to] = [gap(text), gap(text)].sort((a, b) => a - b); tr.delete(from, to) }
  if (kind === "cut-across") {
    const after = all.find(({ pos }) => pos === target.pos + target.node.nodeSize)
    if (after && [target, after].every(({ node }) => node.childCount === 1 && node.firstChild.isTextblock)) tr.delete(target.pos + 2, after.pos + 2 + after.node.firstChild.content.size)
  }
  if (kind === "join") {
    const index = $target.index(), previous = index > 0 ? $target.parent.child(index - 1) : null
    if (previous && previous.childCount === 1 && [previous, target.node].every(node => node.firstChild.isTextblock)) tr.delete(target.pos - 2, target.pos + 2)
  }
  if ((kind === "move" || kind === "nest") && removable) {
    const inside = id => { let found = false; target.node.descendants(node => { found ||= node.attrs.id === id }); return found || id === target.id }
    const place = pick(all.filter(({ id }) => !inside(id)))
    if (!place) return
    tr.delete(...range)
    const at = tr.mapping.map(place.pos), node = tr.doc.nodeAt(at)
    if (!node || node.type.name !== "blockContainer") return
    if (kind === "move") tr.insert(at, target.node)
    else if (node.childCount > 1) tr.insert(at + node.nodeSize - 2, target.node)
    else tr.insert(at + node.nodeSize - 1, schema.nodes.blockGroup.create(null, target.node))
  }
  if (tr.docChanged) { tr.doc.check(); view.dispatch(tr) }
}

/**
 * Every difference that no user and no conflict explains. An empty list is a correct round. `copies` allows a repeated
 * text, which an undo can make. `whole` is false when the edits cut words, so that a part of a word is no surprise.
 */
export function unexplained({ authority, views, typed, conflicts, copies = false, whole = true, base = baseNote() }) {
  const issues = [], words = docWords(authority.doc), present = new Set(words), reported = new Set(conflicts.flatMap(conflict => [...wordsOf(conflict.text), ...JSON.stringify(conflict.content).match(/(?<="url":")[^"]+/g) ?? []]))
  const seen = new Set(views.flatMap(view => [...view.seen]))
  if (copies) for (const word of new Set(views.flatMap(view => [...view.once.keys()]))) if (views.reduce((sum, view) => sum + (view.once.get(word) ?? 0), 0) > 1) seen.add(word)
  // A split cuts a word, also more than once. Each part must be there or in a report.
  const all = whole ? "" : [authority.doc.textBetween(0, authority.doc.content.size, "\n", "\n"), ...conflicts.map(({ text }) => text)].join("\n")
  const removed = new Set(views.flatMap(view => [...view.parts]))
  const isThere = part => removed.has(part) || new RegExp(`(^|[^a-z0-9])${part}${part.endsWith("_") ? "" : "([^a-z0-9]|$)"}`).test(all)
  const isDivided = word => !whole && (isThere(word) || Array.from(word).some((_letter, i) => i > 0 && isThere(word.slice(0, i)) && isDivided(word.slice(i))))
  views.forEach((view, i) => { if (!view.state.doc.eq(authority.doc)) issues.push(`peer ${i} differs from the server`) })
  try { authority.doc.check() } catch { issues.push("invalid document") }
  for (const word of new Set([...typed, ...docWords(base)])) if (!present.has(word) && !reported.has(word) && !seen.has(word) && !isDivided(word)) issues.push(`lost ${word}`)
  if (!copies && present.size !== words.length) issues.push(`duplicate text: ${words.filter((word, i) => words.indexOf(word) !== i)}`)
  const ids = blocksOf(authority.doc).map(({ id }) => id), known = new Set([...typed, ...docWords(base)])
  if (new Set(ids).size !== ids.length) issues.push(`duplicate block ids: ${ids.filter((id, i) => ids.indexOf(id) !== i)}`)
  if (whole) authority.doc.descendants(node => {
    if (node.isTextblock && (node.textContent.replace(/[a-z0-9]+?_/g, "") || wordsOf(node.textContent).some(word => !known.has(word)))) issues.push(`nobody wrote ${node.textContent}`)
  })
  return issues
}

/** Three peers, five offline and four online edits (more for a mixed note), through the parts below `createNoteSync`. */
export async function partsRound(seed, kinds, base = baseNote()) {
  const next = random(seed), authority = createNoteAuthority({ doc: base }), typed = [], conflicts = []
  const peers = ["a", "b", "c"].map(id => ({ view: headlessView(syncedState(base, id)), version: 0 })), views = peers.map(peer => peer.view)
  let serial = 0
  const edit = (i, some = kinds) => { const word = randomEdit(views[i], next, some, `w${seed}x${serial++}_`); if (word) typed.push(...[word].flat()) }
  const sync = async peer => {
    for (;;) {
      const { batches, version } = await authority.pull(peer.version), received = receiveNoteBatches(peer.view.state, batches), batch = (peer.view.dispatch(received.transaction), nextNoteBatch(peer.view.state))
      conflicts.push(...received.conflicts)
      peer.version = version
      if (!batch) return
      await authority.push(batch)
    }
  }
  const more = kinds.includes("cell") ? 3 : 0
  for (let i = 0; i < 5 + more; i++) edit(2)
  for (let i = 0; i < 4 + more; i++) { edit(i % 2); if (next() < 0.7) await sync(peers[i % 2]) }
  // Everybody is online, writes inside the text of others, and takes own edits back.
  if (kinds.includes("phrase")) for (let i = 0; i < 16; i++) {
    const peer = Math.floor(next() * 3)
    edit(peer, ["phrase", "phrase", "type", "type", "move", "undo", "undo", "undo", "redo", ...kinds])
    if (next() < 0.8) for (const one of [peers[peer], ...peers]) await sync(one)
  }
  for (const peer of [...peers, ...peers]) await sync(peer)
  return { issues: unexplained({ authority, views, typed, conflicts, base, copies: kinds.includes("undo"), whole: !kinds.some(kind => kind.startsWith("split-")) }), conflicts: conflicts.length }
}

const turn = () => new Promise(resolve => setImmediate(resolve))

/** Loses 20% of the push answers, repeats 10% of the calls or answers, fails 10%, and delays all of them. */
export function faultyTransport(authority, next, life) {
  let previous = null, late = null
  const wait = async signal => { for (let i = Math.floor(next() * 4); i > 0; i--) await turn(); if (life?.dead) throw new Error("dead"); signal.throwIfAborted(); if (next() < 0.1) throw new Error("no network") }
  return {
    async pull(since, signal) {
      await wait(signal)
      if (previous && next() < 0.1) return previous
      previous = structuredClone(await authority.pull(since, signal))
      await wait(signal)
      return previous
    },
    async push(batch, signal) {
      await wait(signal)
      const sent = structuredClone(batch), chance = next()
      if (late) { await authority.push(late, signal).catch(() => {}); late = null }
      const answer = await authority.push(sent, signal)
      if (chance < 0.1) await authority.push(sent, signal)
      if (chance > 0.9) late = sent
      if (next() < 0.2) throw new Error("answer lost")
      return answer
    },
  }
}

export const mapStorage = (map = new Map(), life) => ({
  map,
  async get(key) { return map.get(key) ?? null },
  async set(key, value) { if (life?.dead) throw new Error("dead"); map.set(key, value) },
  async delete(key) { if (life?.dead) throw new Error("dead"); map.delete(key) },
})

/** Open a note from the storage the way a host does, or start it from `doc`. */
export async function openClient({ map, clientId, doc, transportFor, seen, ...options }) {
  const life = { dead: false }, storage = options.storage ?? mapStorage(map, life), saved = await loadNoteSync(storage, "note", doc.type.schema)
  let state = saved ? syncedState(saved.doc, saved.clientId, saved.version) : syncedState(doc, clientId)
  if (saved?.pending.length) { const { tr } = state; for (const step of saved.pending) tr.step(step); state = state.apply(tr) }
  const view = headlessView(state, seen), conflicts = []
  const sync = createNoteSync({ onConflict: conflict => conflicts.push(conflict), ...options, view, transport: transportFor(life), storage, key: "note" })
  return { view, sync, map, life, conflicts, crash() { life.dead = true; void sync.close() } }
}

/** Three complete clients with storage. `restart` closes the page of the offline client between its edits. */
export async function clientRound(seed, { kinds = EDITS, faults = false, restart = false, base = baseNote() } = {}) {
  const next = random(seed), authority = createNoteAuthority({ doc: base }), typed = [], conflicts = []
  const transportFor = life => faults ? faultyTransport(authority, next, life) : authority
  const clients = []
  for (const id of ["a", "b", "c"]) clients.push(await openClient({ map: new Map(), clientId: `${id}${seed}`, doc: base, transportFor }))
  let serial = 0
  const edit = i => { const word = randomEdit(clients[i].view, next, kinds, `w${seed}x${serial++}_`); if (word) typed.push(...[word].flat()) }
  clients[2].sync.setOnline(false)
  const crashAt = restart ? Math.floor(next() * 5) : -1
  for (let i = 0; i < 5; i++) {
    edit(2)
    if (i === crashAt) {
      const { sync, map, view, crash, conflicts: found } = clients[2]
      await sync.flush()
      crash()
      conflicts.push(...found)
      clients[2] = await openClient({ map, clientId: "unused", doc: base, transportFor, seen: view.seen })
      clients[2].sync.setOnline(false)
    }
  }
  for (let i = 0; i < 4; i++) { edit(i % 2); for (let n = Math.floor(next() * 6); n > 0; n--) await turn() }
  clients[2].sync.setOnline(true)
  const settled = () => clients.every(({ sync }) => sync.status().phase === "synced" && sync.status().version === authority.version)
  let tries = 0
  while (!settled() && tries++ < 200) for (const { sync } of clients) await sync.flush()
  const issues = settled() ? [] : [`not settled: ${clients.map(({ sync }) => JSON.stringify([sync.status().phase, sync.status().error?.message]))}`]
  for (const client of clients) conflicts.push(...client.conflicts)
  issues.push(...unexplained({ authority, views: clients.map(client => client.view), typed, conflicts, base, whole: !kinds.some(kind => kind.startsWith("split-")) }))
  await Promise.all(clients.map(({ sync }) => sync.close()))
  // What is on the disk must be the note as well.
  for (const { map } of clients) {
    const saved = await loadNoteSync(mapStorage(map), "note", schema)
    if (!saved?.doc.eq(authority.doc) || saved.pending.length || map.size !== 3) issues.push("the saved note differs")
  }
  return { issues, conflicts: conflicts.length }
}
