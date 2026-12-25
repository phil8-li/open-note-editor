/** Where spoken text goes in a note that other people change, and which words of a line are the spoken ones. */
import { createNoteAnchor, mapNoteAnchor, resolveNoteAnchor } from "@phil8-li/open-note-editor/engine"

const isBlock = node => node.type.name === "blockContainer"
const textIn = line => line.textBetween(0, line.content.size, "", "\ufffc")
// A script without spaces between its words, a letter of another script, and the signs behind a word.
const CJK = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]`, LETTERS = String.raw`(?:(?!${CJK})[\p{L}\p{M}\p{N}'’-])+`, SIGNS = String.raw`[^\p{L}\p{M}\p{N}\s]*`
/** One word, or a part of a Chinese or Japanese sentence up to its next sign. */
const PHRASE = new RegExp(`((?:${CJK}+|${LETTERS})${SIGNS})`, "u")
/** One word or one Chinese or Japanese character. */
const PIECE = new RegExp(`((?:${CJK}|${LETTERS})${SIGNS})`, "u")
const phrases = text => text.split(PHRASE).filter(isWord)
/** What to look for in a text. A sentence without a word, for example "…", is looked for as it is. */
export const wanted = sentence => { const words = phrases(sentence); return words.length || !sentence.trim() ? words : [sentence.trim()] }
const isWord = piece => /[\p{L}\p{N}]/u.test(piece)

// --- A place that moves with the note -----------------------------------------------------------------------------

/**
 * Follow a place through any transaction. `pos` is a position in the text of a block. `fresh` says that the block of
 * the place is gone: `pos` is then in the block before it, and new text needs its own paragraph.
 *
 * The mapping of the transaction follows text, also when someone splits or joins a block. It loses a block that
 * someone moved, because a move is a delete and an insert. The anchor of the note follows the block by its id. Its
 * offset is only near the right one when the block changed on the way, so the words beside the place decide: first
 * those before it, or with `ahead` those after it.
 */
export function followPlace({ pos, fresh }, side, transaction, before, ahead = false) {
  const mapped = transaction.mapping.mapResult(pos, side)
  if (!mapped.deletedAcross) return { pos: mapped.pos, fresh }
  // Side 1: the own edits that a sync repeats in the moved block stay in front of the place.
  const anchor = createNoteAnchor(before, pos, 1), moved = anchor && resolveNoteAnchor(transaction.doc, mapNoteAnchor(anchor, transaction))
  if (!moved) {
    // The end of the line before it, wherever the words of that end are now. 0 is the start of the note.
    const end = endOfLineBefore(before, pos, transaction.doc)
    return end ? { ...followPlace({ pos: end }, side, transaction, before), fresh: true } : { pos: 0, fresh: true }
  }
  const $old = before.resolve(pos), $new = transaction.doc.resolve(moved)
  if (!$old.parent.isTextblock || !$new.parent.isTextblock) return { pos: moved, fresh }
  // Someone can also have divided the line, so the words can be in a new block and a longer piece anywhere. A new
  // block that others wrote can have such a word too: when the old line still has words, it counts only with mostly old words.
  const known = new Set(), old = textIn($old.parent), lines = [{ text: textIn($new.parent), start: $new.start(), near: true }]
  const share = text => { const words = phrases(text); return words.filter(word => old.includes(word)).length / words.length }, isEmptied = !share(lines[0].text)
  before.descendants(node => { if (isBlock(node)) known.add(node.attrs.id); return !node.isTextblock })
  transaction.doc.descendants((node, at) => {
    const text = isBlock(node) && node.firstChild.isTextblock ? textIn(node.firstChild) : null
    if (text !== null) lines.push({ text, start: at + 2, near: !known.has(node.attrs.id) && (isEmptied || share(text) > 0.5) })
    return !node.isTextblock
  })
  return { pos: besideWords(lines, moved, old, $old.parentOffset, ahead), fresh }
}

/**
 * Is this place in the line where a sentence was, or in a half of it that someone divided? A half is a new block, and a
 * third of its other words are of the old line, or of `others`: sentences that were in it. Without such words it stands beside the old line, and
 * when someone wrote the sentence too, that says nothing.
 */
export function isPartOf(doc, pos, { blockId, spokenText }, before, { others = [], isWritten = false } = {}) {
  const $pos = doc.resolve(pos), depth = $pos.depth - 1, { id } = $pos.node(depth).attrs, group = $pos.node(depth - 1), index = $pos.index(depth - 1), lines = new Map()
  if (id === blockId) return true
  before.descendants(node => { if (isBlock(node) && node.firstChild.isTextblock) lines.set(node.attrs.id, textIn(node.firstChild)); return !node.isTextblock })
  if (lines.has(id)) return false
  const old = [lines.get(blockId) ?? "", ...others].join(" "), words = phrases(textIn($pos.parent)).filter(word => !spokenText.includes(word))
  return words.length ? words.filter(word => old.includes(word)).length * 3 >= words.length : !isWritten && [index - 1, index + 1].some(at => group.maybeChild(at)?.attrs.id === blockId)
}

/** Where the nearest earlier block that is still in the note ended, or 0. */
function endOfLineBefore(before, pos, now) {
  const earlier = [], ids = new Set()
  before.descendants((node, at) => { if (isBlock(node) && at + node.firstChild.nodeSize < pos) earlier.push({ id: node.attrs.id, end: at + node.firstChild.nodeSize }); return at < pos && !node.isTextblock })
  now.descendants(node => { if (isBlock(node)) ids.add(node.attrs.id); return !node.isTextblock })
  return earlier.findLast(({ id }) => ids.has(id))?.end ?? 0
}

/** The position in one of the lines with the same words beside it as `at` has in `then`. `near` decides between equal words. */
function besideWords(lines, near, then, at, ahead) {
  const before = { text: then.slice(0, at), after: true }, behind = { text: then.slice(at), after: false }
  // A long piece of the line first. Then word for word, from the place to the end of the line.
  const tries = (ahead ? [behind, before] : [before, behind]).flatMap(({ text, after }) => {
    const words = phrases(text)
    return [after ? text.slice(-32) : text.slice(0, 32), ...(after ? words.reverse() : words).slice(0, 20)].map(words => ({ words, after }))
  })
  for (const { words, after } of tries) for (const { text, start, near: close } of words.trim() ? lines : []) {
    if (!close && words.length < 16) continue
    const found = []
    for (let i = text.indexOf(words); i >= 0; i = text.indexOf(words, i + 1)) found.push(start + (after ? i + words.length : i))
    if (!found.length) continue
    const best = found.reduce((best, pos) => Math.abs(pos - near) < Math.abs(best - near) ? pos : best)
    // What stood before the place still stands before it, also when the line came back in another order. A word that is there
    // twice says nothing: the second one can belong to someone else.
    return ahead ? best : Math.max(best, ...phrases(before.text).filter(word => !behind.text.includes(word) && text.split(word).length === 2).map(word => start + text.indexOf(word) + word.length))
  }
  // Other words now. Never cut one in two.
  return near + lines[0].text.slice(near - lines[0].start).search(/\s|$/u)
}

// --- Is a sentence in a text? -------------------------------------------------------------------------------------

/** So much text of others inside a sentence, at two places at most, and it is still the same sentence. */
const FOREIGN_CHARS = 200, FOREIGN_PLACES = 2

/** Each range of `all` with the words of a sentence, or with these words, in their order. */
export function findWords(all, sentence) {
  const words = Array.isArray(sentence) ? sentence : wanted(sentence), found = []
  if (!words.length) return found
  for (let from = all.indexOf(words[0]); from >= 0; from = all.indexOf(words[0], from + 1)) {
    let to = from, others = 0
    for (const word of words) {
      const at = to < 0 ? -1 : all.indexOf(word, to)
      if (at > to && all.slice(to, at).trim()) others++
      to = at < 0 || at - to > FOREIGN_CHARS || others > FOREIGN_PLACES ? -1 : at + word.length
    }
    if (to > 0) { found.push({ from, to }); from = to - 1 }
  }
  return found
}

/** The same for a note. A sentence that someone divided into two lines is still one. */
export function finder(doc) {
  let all = ""
  const starts = []
  doc.descendants((node, pos) => { if (node.isTextblock) { starts.push({ at: all.length, pos: pos + 1 }); all += textIn(node) } return !node.isTextblock })
  const place = at => { const line = starts.findLast(start => start.at <= at); return line.pos + at - line.at }
  return sentence => findWords(all, sentence).map(({ from, to }) => ({ from: place(from), to: place(to - 1) + 1 }))
}

/** A text without the words of a sentence. The first `keep` places with the whole sentence stay. */
export function withoutWords(text, sentence, keep = 0) {
  for (const { from, to } of findWords(text, sentence).slice(keep).reverse()) {
    let inside = text.slice(from, to)
    for (const word of wanted(sentence)) inside = inside.replace(word, "")
    text = text.slice(0, from) + inside + text.slice(to)
  }
  return text.trim()
}

/** How many copies of a text came to a note. Only the blocks that changed are read, and those beside them: a sentence can be in two lines. */
function difference(before, after) {
  const blocksOf = doc => { const blocks = []; doc.firstChild.forEach(block => { blocks.push(block) }); return blocks }
  const textOf = block => { let all = ""; block.descendants(node => { if (node.isTextblock) all += textIn(node); return !node.isTextblock }); return all }
  const old = blocksOf(before), now = blocksOf(after), inOld = new Set(old), inNow = new Set(now), read = new Set()
  for (const [blocks, others] of [[old, inNow], [now, inOld]]) blocks.forEach((block, at) => { if (!others.has(block)) for (const near of [at - 1, at, at + 1]) read.add(blocks[near]) })
  const [left, right] = [old, now].map(blocks => blocks.filter(block => read.has(block)).map(textOf).join(""))
  return text => findWords(right, text).length - findWords(left, text).length
}

/**
 * What a sync did to the copies of a text. People say the same sentence twice, so it is not enough that the note has it.
 * `back` leads from the note before the sync to the note that the server had then, without the edits that were not sent.
 */
export function countCopies(before, back, after, server) {
  const [now, then, onServerThen] = [after, before, back.doc].map(doc => { let find; return text => (find ??= finder(doc))(text) }) // Most syncs need none of them.
  const more = difference(before, after), written = difference(back.doc, server)
  const goneOf = text => {
    const old = then(text), kept = old.filter(({ from, to }) => back.mapping.map(from, 1) < back.mapping.map(to, -1)).length, own = onServerThen(text).length - kept
    return Math.max(written(text), Math.min(0, written(text) + own)) - more(text)
  }
  return {
    now, then, serverThen: back.doc,
    /** Copies that came to the note, and those that other people wrote. Below 0: that went away. */
    more, written,
    /**
     * Copies that are gone and that nobody removed. A copy that others removed can be one that was removed here too, and
     * then it explains nothing. A sentence that someone wrote inside the same sentence shows only in the count of its words.
     */
    gone: text => Math.max(goneOf(text), Math.min(...wanted(text).map(goneOf))),
  }
}

// --- Undo ---------------------------------------------------------------------------------------------------------

/**
 * The parts of a range that are the words of a sentence, last first, as operations that remove them. Words that another
 * person wrote between them stay. A word that this person changed is no longer the spoken one, so it stays too.
 *
 * When a part of the sentence is gone, a single word can belong to someone else, because common words are everywhere.
 * Then more than half of its phrases must be there. It is better to leave a word than to take one.
 */
export function removeSpoken(doc, from, to, sentence) {
  const lines = [], operations = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true
    const start = Math.max(from - pos - 1, 0), end = Math.max(start, Math.min(to - pos - 1, node.content.size))
    lines.push({ blockId: createNoteAnchor(doc, pos + 1).blockId, start, text: textIn(node).slice(start, end) })
    return false
  })
  if (!isWord(sentence)) {
    const text = sentence.trim(), line = text && lines.find(line => line.text.includes(text)), at = line && line.start + line.text.indexOf(text)
    return line ? [{ type: "replaceText", id: line.blockId, from: at, to: at + text.length, expect: text, text: "" }] : []
  }
  const match = split => {
    const found = lines.flatMap(({ blockId, start, text }) => { let at = start; return text.split(split).map(part => { at += part.length; return { blockId, text: part, at: at - part.length } }) })
    const spoken = sentence.split(split), own = commonPieces(found, spoken)
    return { own, share: own.filter(({ text }) => isWord(text)).length / spoken.filter(isWord).length }
  }
  // Phrase for phrase first: single characters can fit in more than one way when others wrote similar text.
  const parts = match(PHRASE), words = parts.share < 1 ? match(PIECE) : parts, own = words.share === 1 ? words.own : parts.share > 0.5 ? parts.own : []
  for (const { blockId, text, at } of own.reverse()) {
    const last = operations.at(-1)
    if (last?.id === blockId && last.from === at + text.length) { last.from = at; last.expect = text + last.expect }
    else if (text) operations.push({ type: "replaceText", id: blockId, from: at, to: at + text.length, expect: text, text: "" })
  }
  return operations
}

/** The longest list of pieces that is in both lists in the same order. Most ranges are equal, so both ends go first. */
function commonPieces(found, sentence) {
  let start = 0, end = 0
  const same = (i, j) => found[i].text === sentence[j], weight = i => isWord(found[i].text) ? 10_000 : 1 // A space is not worth a word.
  while (start < found.length && start < sentence.length && same(start, start)) start++
  while (end < found.length - start && end < sentence.length - start && same(found.length - 1 - end, sentence.length - 1 - end)) end++
  const rows = found.length - end, columns = sentence.length - end, common = found.slice(0, start)
  const best = Array.from({ length: rows - start + 1 }, () => new Uint32Array(columns - start + 1)), at = (i, j) => best[i - start][j - start]
  for (let i = rows - 1; i >= start; i--) for (let j = columns - 1; j >= start; j--) best[i - start][j - start] = Math.max(at(i + 1, j), at(i, j + 1), same(i, j) ? at(i + 1, j + 1) + weight(i) : 0)
  for (let i = start, j = start; i < rows && j < columns;) {
    if (same(i, j) && at(i, j) === at(i + 1, j + 1) + weight(i)) { common.push(found[i]); i++; j++ }
    else if (at(i + 1, j) >= at(i, j + 1)) i++
    else j++
  }
  return [...common, ...found.slice(found.length - end)]
}
