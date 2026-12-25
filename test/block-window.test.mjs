import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { closeHistory, history, redo, undo } from "@tiptap/pm/history"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import { BLOCK_WINDOW_KEY, compositionSettled, createBlockWindowPlugin, mountedRanges } from "../dist/block-window.js"
import { windowedNoteSchema } from "../dist/window-schema.js"

const base = getNoteBlockSchema()
const { pmSchema: schema } = BlockNoteEditor.create({ schema: base })
const { nodes } = schema

/** A repeatable random number between 0 and 1. */
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const block = (id, text = `Text ${id}`) => nodes.blockContainer.create({ id }, nodes.paragraph.create(null, text ? schema.text(text) : undefined))
const note = blocks => nodes.doc.create(null, nodes.blockGroup.create(null, blocks))
const many = (count, prefix = "b") => Array.from({ length: count }, (_, i) => block(`${prefix}${i}`))
const start = (count, options, plugins = []) => EditorState.create({ schema, doc: note(many(count)), plugins: [createBlockWindowPlugin(options), ...plugins] })
const windowOf = state => BLOCK_WINDOW_KEY.getState(state)
const group = state => state.doc.firstChild
const indexOf = (state, id) => { let at = -1; group(state).forEach((node, _, i) => { if (node.attrs.id === id) at = i }); return at }
const positionOf = (state, id) => { let at = -1; group(state).forEach((node, offset) => { if (node.attrs.id === id) at = 1 + offset }); return at }
const select = (state, anchor, head = anchor) => state.apply(state.tr.setSelection(TextSelection.create(state.doc, positionOf(state, anchor) + 3, positionOf(state, head) + 3)))
const view = (state, from, to) => state.apply(state.tr.setMeta(BLOCK_WINDOW_KEY, { viewport: [from, to] }).setMeta("addToHistory", false))
const spans = state => mountedRanges(state).map(({ firstIndex, lastIndex }) => [firstIndex, lastIndex])
const isMounted = (state, id) => { const at = indexOf(state, id); return spans(state).some(([from, to]) => at >= from && at <= to) }

/** Every range must name real blocks, in order, with a gap between two ranges. */
function checkRanges(state) {
  const ranges = mountedRanges(state)
  assert.ok(ranges.length >= 1 && ranges.length <= 4, `${ranges.length} ranges`)
  let previous = -2
  for (const { from, to, firstIndex, lastIndex } of ranges) {
    assert.ok(firstIndex > previous + 1 && lastIndex >= firstIndex && lastIndex < group(state).childCount)
    assert.equal(state.doc.resolve(from).index(1), firstIndex)
    assert.equal(state.doc.resolve(to).index(1), lastIndex + 1)
    previous = lastIndex
  }
  const mounted = index => ranges.some(range => index >= range.firstIndex && index <= range.lastIndex)
  for (const $pos of [state.selection.$anchor, state.selection.$head]) assert.ok(mounted($pos.index(1)), "a selection end is not mounted")
}

test("the window starts above the threshold and ends below 90% of it", () => {
  let state = start(100, { threshold: 100 })
  assert.equal(windowOf(state).on, false)
  assert.deepEqual(spans(state), [[0, 99]], "one range over the whole note when off")
  state = state.apply(state.tr.insert(1, block("new")))
  assert.equal(windowOf(state).on, true)
  checkRanges(state)
  const drop = count => { state = state.apply(state.tr.delete(1, 1 + Array.from({ length: count }, (_, i) => group(state).child(i).nodeSize).reduce((a, b) => a + b, 0))) }
  drop(11)
  assert.equal(group(state).childCount, 90)
  assert.equal(windowOf(state).on, true, "90 blocks keep the window")
  drop(1)
  assert.equal(windowOf(state).on, false)
  assert.deepEqual(spans(state), [[0, 88]])
})

test("every block that changes between hidden and mounted gets different decorations", () => {
  // ProseMirror redraws a block only when its node or its decorations change. A block without a difference
  // would stay hidden after the window ends, or stay mounted after it starts.
  const inner = (state, index) => {
    const pos = Array.from({ length: index }, (_, i) => group(state).child(i).nodeSize).reduce((a, b) => a + b, 0)
    return windowOf(state).decorations.forChild(0, group(state)).forChild(pos, group(state).child(index))
  }
  const off = start(100, { threshold: 100 })
  const on = off.apply(off.tr.insert(off.doc.content.size - 1, block("new")))
  const ended = on.apply(on.tr.delete(positionOf(on, "b80"), positionOf(on, "new")))
  assert.deepEqual([windowOf(off).on, windowOf(on).on, windowOf(ended).on], [false, true, false])
  let hidden = 0
  for (let index = 0; index < 80; index++) {
    const mounted = isMounted(on, `b${index}`)
    assert.equal(inner(off, index).eq(inner(on, index)), mounted, `start, block ${index}`)
    assert.equal(inner(on, index).eq(inner(ended, index)), mounted, `end, block ${index}`)
    if (!mounted) hidden++
  }
  assert.ok(hidden > 20, `${hidden} hidden blocks`)
})

test("mountedRanges covers the whole note without the plugin", () => {
  const state = EditorState.create({ schema, doc: note(many(5)) })
  assert.deepEqual(mountedRanges(state), [{ from: 1, to: state.doc.content.size - 1, firstIndex: 0, lastIndex: 4 }])
})

test("both selection ends stay mounted while the viewport is far away", () => {
  let state = select(start(1000, { threshold: 100 }), "b200", "b700")
  state = view(state, 400, 440)
  assert.deepEqual(spans(state), [[192, 208], [400, 440], [692, 708]])
  checkRanges(state)
  state = state.apply(state.tr.setMeta(BLOCK_WINDOW_KEY, { focus: positionOf(state, "b900") }))
  assert.deepEqual(spans(state), [[192, 208], [400, 440], [692, 708], [900, 900]], "the block with the focused element is the fourth range")
})

test("ranges that touch or overlap become one", () => {
  let state = select(start(1000, { threshold: 100 }), "b448")
  state = view(state, 400, 439)
  assert.deepEqual(spans(state), [[400, 456]])
  state = view(state, 430, 470)
  assert.deepEqual(spans(state), [[430, 470]])
})

test("a caret move inside the window keeps the same ranges and decorations", () => {
  const state = view(select(start(1000, { threshold: 100 }), "b420"), 400, 440)
  const next = select(state, "b421")
  assert.equal(windowOf(next).ranges, windowOf(state).ranges)
  assert.equal(windowOf(next).decorations, windowOf(state).decorations)
  assert.equal(windowOf(next.apply(next.tr.setMeta("other", 1))), windowOf(next), "an unrelated transaction changes nothing")
})

test("edits of another person above and below keep the viewport on the same blocks", () => {
  let state = view(select(start(1000, { threshold: 100 }), "b10"), 400, 440)
  state = state.apply(state.tr.insert(positionOf(state, "b50"), many(7, "r")).setMeta("addToHistory", false))
  assert.deepEqual(windowOf(state).viewport, [407, 447])
  assert.ok(isMounted(state, "b400") && isMounted(state, "b440"))
  state = state.apply(state.tr.insert(positionOf(state, "b900"), many(5, "s")))
  assert.deepEqual(windowOf(state).viewport, [407, 447])
  state = state.apply(state.tr.delete(positionOf(state, "r0"), positionOf(state, "b50")))
  assert.deepEqual(windowOf(state).viewport, [400, 440])
  checkRanges(state)
})

test("new lines inside the viewport hide none of its blocks, and a large paste does not mount every block", () => {
  let state = view(select(start(1000, { threshold: 100 }), "b425"), 400, 440)
  for (let i = 0; i < 30; i++) {
    state = state.apply(state.tr.split(state.selection.from, 2, [{ type: nodes.blockContainer, attrs: { id: `n${i}` } }, { type: nodes.paragraph }]))
    assert.equal(spans(state).length, 1, `a gap after ${i + 1} new lines: ${JSON.stringify(spans(state))}`)
    assert.ok(isMounted(state, "b400") && isMounted(state, "b440"))
  }
  assert.deepEqual(windowOf(state).viewport, [400, 470])
  checkRanges(state)
  state = state.apply(state.tr.insert(positionOf(state, "b430"), many(500, "p")))
  assert.deepEqual(windowOf(state).viewport, [400, 510])
  checkRanges(state)
})

test("deleting the caret block keeps the new caret mounted, and undo brings both back", () => {
  let state = view(select(start(1000, { threshold: 100 }, [history()]), "b700"), 10, 50)
  const before = state.doc
  const at = positionOf(state, "b700")
  state = state.apply(state.tr.delete(at, at + group(state).child(700).nodeSize))
  checkRanges(state)
  assert.ok(undo(state, tr => { state = state.apply(tr) }))
  assert.ok(state.doc.eq(before))
  checkRanges(state)
  assert.ok(isMounted(state, "b700"))
})

test("options and viewport ranges that make no sense still mount the caret and name real blocks", () => {
  for (const caretMargin of [-5, NaN, 2.5, Infinity]) checkRanges(view(start(200, { threshold: 100, caretMargin }), 100, 120))
  for (const threshold of [-10, 0, NaN]) checkRanges(start(50, { threshold }))
  assert.equal(windowOf(start(2001, { threshold: NaN })).on, true, "not a number gives the default")
  assert.equal(windowOf(start(2000, { threshold: NaN })).on, false)
  const state = view(start(200, { threshold: 100 }), 60, 90)
  assert.deepEqual(windowOf(view(state, 150, 50)).viewport, [50, 150], "a reversed range")
  assert.deepEqual(windowOf(view(state, NaN, NaN)).viewport, [60, 90], "an unusable range keeps the old one")
  assert.deepEqual(windowOf(view(state, 10.7, Infinity)).viewport, [10, 199])
  for (const range of [[150, 50], [NaN, 3], [-9, 999], [10.7, 20.2]]) checkRanges(view(state, ...range))
})

test("a deletion over the start of the viewport leaves the viewport at the seam", () => {
  const state = view(select(start(1000, { threshold: 100 }), "b900"), 400, 440)
  const deleted = state.apply(state.tr.delete(positionOf(state, "b390"), positionOf(state, "b415")))
  assert.deepEqual(windowOf(deleted).viewport, [390, 430])
  assert.equal(group(deleted).child(390).attrs.id, "b415")
  checkRanges(deleted)
  // A replacement of the whole note has no seam. The viewport stays at the same place in the new blocks.
  const replaced = state.apply(state.tr.replaceWith(1, 1 + group(state).content.size, many(800, "n")))
  assert.deepEqual(windowOf(replaced).viewport, [400, 440])
  const short = state.apply(state.tr.replaceWith(1, 1 + group(state).content.size, many(300, "n")))
  assert.deepEqual(windowOf(short).viewport, [299, 299])
  checkRanges(short)
})

test("a wait for the current word ends without a compositionend event, on abort and at its limit", async () => {
  const { signal } = new AbortController()
  const time = async run => { const from = performance.now(); await run(); return performance.now() - from }
  const first = await Promise.race([compositionSettled({ composing: false }, signal).then(() => "ready"), new Promise(done => setTimeout(done, 0, "late"))])
  assert.equal(first, "ready", "no wait without a composition")

  // ProseMirror clears `composing` on a key outside the composition. No event tells about it.
  const word = { composing: true }
  setTimeout(() => { word.composing = false }, 60)
  assert.ok(await time(() => compositionSettled(word, signal)) >= 80, "the text needs 20 ms after the end")

  // A second word that starts right after the first one also counts.
  const words = { composing: true }
  let second = false
  setTimeout(() => { words.composing = false }, 60)
  setTimeout(() => { words.composing = true }, 85)
  setTimeout(() => { words.composing = false; second = true }, 200)
  await compositionSettled(words, signal)
  assert.ok(second)

  const cancelled = new AbortController()
  setTimeout(() => cancelled.abort(), 30)
  await assert.rejects(compositionSettled({ composing: true }, cancelled.signal), { name: "AbortError" })
  await assert.rejects(compositionSettled({ composing: true }, signal, 60), /not finished in time/)
})

test("2,000 random transactions give the same documents and undo results with and without the window", () => {
  const next = random(11), int = count => Math.floor(next() * count)
  const doc = note(many(300))
  let on = EditorState.create({ schema, doc, plugins: [createBlockWindowPlugin({ threshold: 280 }), history()] })
  let off = EditorState.create({ schema, doc, plugins: [history()] })
  let serial = 0, windowed = 0, plain = 0
  const both = make => {
    on = on.apply(make(on))
    off = off.apply(make(off))
  }
  for (let i = 0; i < 2000; i++) {
    // The note shrinks for 250 steps and grows for 250, so it crosses the threshold in both directions.
    const count = group(on).childCount, at = int(count), wanted = int(9)
    const shrink = Math.floor(i / 250) % 2 === 0, kind = wanted <= 1 || wanted === 6 ? (shrink ? 1 : wanted === 1 ? 0 : wanted) : wanted
    const pos = 1 + Array.from({ length: at }, (_, k) => group(on).child(k).nodeSize).reduce((a, b) => a + b, 0)
    const size = group(on).child(at).nodeSize
    const id = `n${serial++}`
    if (kind === 0) both(state => closeHistory(state.tr).insert(pos, block(id)))
    else if (kind === 1) both(state => closeHistory(state.tr).delete(pos, pos + size))
    else if (kind === 2) both(state => state.tr.insertText("x", pos + 2).setMeta("addToHistory", false))
    else if (kind === 3) both(state => state.tr.setSelection(TextSelection.near(state.doc.resolve(pos + 2))))
    else if (kind === 4) both(state => state.tr.insertText(id))
    else if (kind === 5) on = view(on, at, at + 40)
    else if (kind === 6) both(state => closeHistory(state.tr).split(pos + 2, 2))
    else for (const run of [undo, ...(kind === 8 ? [redo] : [])]) {
      const results = [run(on, tr => { on = on.apply(tr) }), run(off, tr => { off = off.apply(tr) })]
      assert.equal(results[0], results[1])
    }
    assert.ok(on.doc.eq(off.doc), `documents differ after step ${i}, kind ${kind}`)
    assert.ok(on.selection.eq(off.selection), `selections differ after step ${i}, kind ${kind}`)
    if (windowOf(on).on) { windowed++; checkRanges(on) } else { plain++; assert.equal(spans(on).length, 1) }
  }
  assert.ok(windowed > 200 && plain > 200, `both modes ran: ${windowed} and ${plain}`)
})

// --- Numbered lists ---------------------------------------------------------------------------

/** The numbering plugin of a schema. An editor installs the plugins of these extensions when it mounts. */
function numberingOf(noteSchema) {
  const plugins = noteSchema.blockSpecs.numberedListItem.extensions
    .map(extension => typeof extension === "function" ? extension({}) : extension)
    .flatMap(extension => extension.prosemirrorPlugins ?? [])
  assert.equal(plugins.length, 1)
  return plugins[0]
}
const numbersOf = (plugin, state) => plugin.props.decorations.call(plugin, state).find()
  .map(({ from, to, spec, type }) => ({ from, to, attrs: type.attrs, index: spec.index, isFirst: spec.isFirst, hasStart: spec.hasStart }))
  .sort((a, b) => a.from - b.from)

function randomList(next, depth = 0) {
  return Array.from({ length: 1 + Math.floor(next() * (depth ? 4 : 14)) }, () => {
    const numbered = next() < 0.75
    const body = numbered
      ? nodes.numberedListItem.create(next() < 0.2 ? { start: 1 + Math.floor(next() * 40) } : null, schema.text("item"))
      : nodes.paragraph.create(null, schema.text("text"))
    const children = depth < 3 && next() < 0.25 ? [nodes.blockGroup.create(null, randomList(next, depth + 1))] : []
    return nodes.blockContainer.create({ id: `l${Math.floor(next() * 1e9)}` }, [body, ...children])
  })
}

test("list numbers equal those of BlockNote on 200 random nested lists, also after edits", () => {
  const next = random(5), theirs = numberingOf(base), ours = numberingOf(windowedNoteSchema(base))
  assert.notEqual(theirs, ours)
  let compared = 0
  for (let round = 0; round < 200; round++) {
    let state = EditorState.create({ schema, doc: note(randomList(next)), plugins: [theirs, ours] })
    for (let edit = 0; edit < 4; edit++) {
      const expected = numbersOf(theirs, state)
      assert.deepEqual(numbersOf(ours, state), expected, `round ${round}, edit ${edit}`)
      compared += expected.length
      const at = Math.floor(next() * group(state).childCount)
      const pos = 1 + Array.from({ length: at }, (_, i) => group(state).child(i).nodeSize).reduce((a, b) => a + b, 0)
      state = next() < 0.5 && group(state).childCount > 1
        ? state.apply(state.tr.delete(pos, pos + group(state).child(at).nodeSize))
        : state.apply(state.tr.insert(pos, randomList(next, 2)))
    }
  }
  assert.ok(compared > 2000, `${compared} items`)
})

test("a window numbers only its items and still counts the ones before it", () => {
  const items = Array.from({ length: 1000 }, (_, i) =>
    nodes.blockContainer.create({ id: `b${i}` }, nodes.numberedListItem.create(i ? null : { start: 5 }, schema.text(`Item ${i}`))))
  const ours = numberingOf(windowedNoteSchema(base))
  // The numbering comes first in the list, so the ranges must be read late.
  let state = EditorState.create({ schema, doc: note(items), plugins: [ours, createBlockWindowPlugin({ threshold: 100 })] })
  state = view(state, 500, 540)
  const numbers = numbersOf(ours, state)
  assert.deepEqual(numbers.map(item => item.index), [...Array.from({ length: 9 }, (_, i) => 5 + i), ...Array.from({ length: 41 }, (_, i) => 505 + i)])
  state = state.apply(state.tr.insert(1, items[0].type.create({ id: "x" }, nodes.numberedListItem.create(null, schema.text("New")))))
  // The new first item has no start value, so the list counts from 1 again. BlockNote gives the same number.
  const oracle = numberingOf(base)
  const all = new Map(numbersOf(oracle, EditorState.create({ schema, doc: state.doc, plugins: [oracle] })).map(item => [item.from, item]))
  const shown = numbersOf(ours, state)
  assert.equal(shown.at(-1).index, 542)
  for (const item of shown) assert.deepEqual(item, all.get(item.from))
})

test("the windowed schema leaves the shared schema and its other blocks as they are", () => {
  const windowed = windowedNoteSchema(base)
  assert.notEqual(windowed, base)
  assert.equal(getNoteBlockSchema(), base)
  assert.deepEqual(Object.keys(windowed.blockSchema), Object.keys(base.blockSchema))
  assert.deepEqual(windowed.blockSchema, base.blockSchema)
  assert.deepEqual(windowed.inlineContentSchema, base.inlineContentSchema)
  assert.deepEqual(windowed.styleSchema, base.styleSchema)
})
