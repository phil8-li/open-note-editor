// The place of a voice note while the paragraph around it is split, moved, edited or deleted.
import assert from "node:assert/strict"
import test from "node:test"
import { BlockNoteEditor } from "@blocknote/core"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { getNoteBlockSchema } from "../dist/block-actions.js"
import {
  captureVoiceInsertionAnchor, createVoiceInsertAtAnchorTransaction, mapVoiceInsertionAnchor, resolveVoiceInsertionAnchor, VoiceAnchorStaleError,
} from "../dist/transactions.js"

const { pmSchema: schema } = BlockNoteEditor.create({ schema: getNoteBlockSchema() })
const { doc, blockGroup, blockContainer, paragraph } = schema.nodes
const para = (id, text, ...children) => blockContainer.create({ id }, [
  paragraph.create(null, text ? schema.text(text) : null), ...(children.length ? [blockGroup.create(null, children)] : []),
])
const find = (root, id) => { let at = -1; root.descendants((node, pos) => { if (at < 0 && node.attrs.id === id) at = pos; return at < 0 }); return at }

/** A note with the caret before `word` in the block `id`, and the anchor captured there. */
function open(blocks, id, word) {
  let state = EditorState.create({ doc: doc.create(null, blockGroup.create(null, blocks)) })
  const at = find(state.doc, id)
  const caret = at + 2 + (word ? state.doc.nodeAt(at).firstChild.textContent.indexOf(word) : 0)
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, caret)))
  let anchor = captureVoiceInsertionAnchor(state)
  assert.equal(anchor.blockId, id)
  return {
    get state() { return state },
    get anchor() { return anchor },
    /** Applies one transaction, as an editor does. */
    edit(change) {
      const tr = state.tr
      change(tr)
      tr.doc.check()
      anchor = mapVoiceInsertionAnchor(anchor, tr)
      state = state.apply(tr)
      return this
    },
    /** The block and the text around the place. */
    place() {
      const found = resolveVoiceInsertionAnchor(state.doc, anchor)
      if (found.status !== "resolved") return found.status
      const $pos = state.doc.resolve(found.pos), { textContent } = $pos.parent
      return [found.blockId, textContent.slice(0, $pos.parentOffset), textContent.slice($pos.parentOffset)]
    },
  }
}
const note = () => [para("a", "First."), para("b", "Alpha beta gamma."), para("c", "Last.")]
const remove = (tr, id) => { const at = find(tr.doc, id); tr.delete(at, at + tr.doc.nodeAt(at).nodeSize) }
const splitAt = (tr, id, offset, attrs) => tr.split(find(tr.doc, id) + 2 + offset, 2, [{ type: blockContainer, attrs }, { type: paragraph }])

test("a split before the place takes it into the new paragraph", () => {
  const session = open(note(), "b", "gamma").edit(tr => splitAt(tr, "b", 6, { id: "b2" }))
  assert.deepEqual(session.place(), ["b2", "beta ", "gamma."])
  // The voice blocks land after the paragraph that has the words around the place now.
  const { transaction } = createVoiceInsertAtAnchorTransaction(session.state, [{ id: "", type: "paragraph", text: "Spoken." }], session.anchor, () => "voice")
  assert.deepEqual(transaction.doc.firstChild.children.map(block => block.attrs.id), ["a", "b", "b2", "voice", "c"])
})

test("a split after the place leaves it in the first paragraph", () => {
  assert.deepEqual(open(note(), "b", "beta").edit(tr => splitAt(tr, "b", 11, { id: "b2" })).place(), ["b", "Alpha ", "beta "])
})

test("a split whose new block gets its id in a second transaction keeps the place", () => {
  // The Enter key does this: BlockNote splits without an id, and a plugin adds the id after that.
  const session = open(note(), "b", "gamma").edit(tr => splitAt(tr, "b", 6, {}))
  let at = -1
  session.state.doc.descendants((node, pos) => { if (node.type === blockContainer && !node.attrs.id) at = pos })
  assert.notEqual(at, -1)
  session.edit(tr => tr.setNodeAttribute(at, "id", "fresh"))
  assert.deepEqual(session.place(), ["fresh", "beta ", "gamma."])
  assert.equal(session.anchor.blockId, "fresh")
})

test("two splits and typing before the place still give the same words around it", () => {
  const session = open(note(), "b", "gamma")
    .edit(tr => splitAt(tr, "b", 6, { id: "b2" }))
    .edit(tr => tr.insertText("New ", find(tr.doc, "b2") + 2))
    .edit(tr => splitAt(tr, "b2", 4, { id: "b3" }))
    .edit(tr => tr.insert(1, para("top", "Above.")))
  assert.deepEqual(session.place(), ["b3", "beta ", "gamma."])
})

test("a join with the paragraph before keeps the place between the same words", () => {
  const session = open(note(), "b", "beta").edit(tr => tr.join(find(tr.doc, "b"), 2))
  assert.deepEqual(session.place(), ["a", "First.Alpha ", "beta gamma."])
})

test("text that is deleted around the place leaves the anchor in its paragraph", () => {
  const session = open(note(), "b", "beta").edit(tr => { const start = find(tr.doc, "b") + 2; tr.delete(start + 3, start + 11) })
  assert.deepEqual(session.place(), ["b", "Alp", "gamma."])
})

for (const [name, target] of [["to the end", tr => tr.doc.firstChild.nodeSize - 1], ["to the start", () => 1], ["into another block", null]]) {
  test(`a block that moves ${name} takes the place with it`, () => {
    const session = open(note(), "b", "gamma").edit(tr => {
      const block = tr.doc.nodeAt(find(tr.doc, "b"))
      remove(tr, "b")
      if (target) tr.insert(target(tr), block)
      else tr.insert(find(tr.doc, "c") + tr.doc.nodeAt(find(tr.doc, "c")).nodeSize - 1, blockGroup.create(null, block))
    })
    assert.deepEqual(session.place(), ["b", "Alpha beta ", "gamma."])
  })
}

test("a move that inserts before it deletes takes the place with it", () => {
  const session = open(note(), "b", "gamma").edit(tr => {
    const at = find(tr.doc, "b"), block = tr.doc.nodeAt(at)
    tr.insert(1, block)
    tr.delete(tr.mapping.map(at), tr.mapping.map(at + block.nodeSize, -1))
  })
  assert.deepEqual(session.place(), ["b", "Alpha beta ", "gamma."])
})

test("a parent that moves takes the place in its nested block with it", () => {
  const session = open([para("a", "First."), para("p", "Parent.", para("b", "Alpha beta gamma."))], "b", "gamma").edit(tr => {
    const block = tr.doc.nodeAt(find(tr.doc, "p"))
    remove(tr, "p")
    tr.insert(1, block)
  })
  assert.deepEqual(session.place(), ["b", "Alpha beta ", "gamma."])
})

const other = () => para("b", "Another paragraph with a used id.")
const reuse = {
  "in the same place": tr => { const at = find(tr.doc, "b"); remove(tr, "b"); tr.insert(at, other()) },
  "in another place": tr => { remove(tr, "b"); tr.insert(1, other()) },
  "in one step": tr => { const at = find(tr.doc, "b"); tr.replaceWith(at, at + tr.doc.nodeAt(at).nodeSize, other()) },
  "before the delete": tr => { tr.insert(1, other()); const at = find(tr.doc, "c") - tr.doc.child(0).child(2).nodeSize; tr.delete(at, at + tr.doc.nodeAt(at).nodeSize) },
}
for (const [name, change] of Object.entries(reuse)) {
  test(`a delete and a new block with the same id ${name}, in one transaction, end the anchor for ever`, () => {
    const session = open(note(), "b", "gamma").edit(change)
    assert.ok(find(session.state.doc, "b") >= 0)
    assert.equal(session.anchor.valid, false)
    assert.equal(session.place(), "stale")
    assert.throws(() => createVoiceInsertAtAnchorTransaction(session.state, [{ id: "", type: "paragraph", text: "Spoken." }], session.anchor), VoiceAnchorStaleError)
    // Not even the old paragraph itself brings it back.
    session.edit(tr => { remove(tr, "b"); tr.insert(1, para("b", "Alpha beta gamma.")) })
    assert.equal(session.place(), "stale")
  })
}

test("a deleted block ends the anchor, also when a later transaction puts the same block back", () => {
  const session = open(note(), "b", "gamma").edit(tr => remove(tr, "b"))
  assert.equal(session.place(), "stale")
  assert.equal(session.edit(tr => tr.insert(1, para("b", "Alpha beta gamma."))).place(), "stale")
})

test("a binding that writes the whole note again keeps the place, and follows an edit in its paragraph", () => {
  const rewrite = blocks => tr => tr.replaceWith(0, tr.doc.content.size, blockGroup.create(null, blocks))
  const session = open(note(), "b", "gamma").edit(rewrite([para("new", "Above."), ...note()]))
  assert.deepEqual(session.place(), ["b", "Alpha beta ", "gamma."])
  session.edit(rewrite([para("a", "First."), para("b", "Hello Alpha beta gamma."), para("c", "Last.")]))
  assert.deepEqual(session.place(), ["b", "Hello Alpha beta ", "gamma."])
  assert.equal(session.edit(rewrite([para("a", "First."), other()])).place(), "stale")

  // An empty paragraph stays valid when still empty, but ends if replaced with unrelated text under the same id.
  const empty = open([para("a", "First."), para("b", "")], "b")
  assert.deepEqual(empty.edit(rewrite([para("new", "Above."), para("a", "First."), para("b", "")])).place(), ["b", "", ""])
  assert.equal(empty.edit(rewrite([para("a", "First."), other()])).place(), "stale")
})

test("random splits, joins, moves, inserts and deletes (1,000 rounds): the place stays before its letter, and ends only with its block", () => {
  let seed = 11
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 0x100000000 * n) }
  let ended = 0
  for (let round = 0; round < 1_000; round++) {
    // The place is before the only `|` of the note, so the text itself says where it must be.
    const session = open([para("a", "First text."), para("b", "Some words |and more."), para("c", "Last text.", para("d", "Nested."))], "b", "|")
    for (let i = 0; i < 8; i++) {
      const log = `round ${round} edit ${i}`
      session.edit(tr => {
        const blocks = []
        tr.doc.descendants((node, pos) => { if (node.type === blockContainer) blocks.push({ node, pos }) })
        const { node, pos } = blocks[random(blocks.length)], size = node.firstChild.content.size, other = blocks[random(blocks.length)]
        const kind = random(6), free = blocks.length > 1 && tr.doc.resolve(pos).parent.childCount > 1
        if (kind === 0) tr.split(pos + 2 + random(size + 1), 2, [{ type: blockContainer, attrs: { id: `s${round}-${i}` } }, { type: paragraph }])
        else if (kind === 1) tr.insertText("new ", pos + 2 + random(size + 1))
        else if (kind === 2) tr.insert(pos, para(`n${round}-${i}`, "Between."))
        else if (kind === 3 && free && (other.pos < pos || other.pos >= pos + node.nodeSize)) { tr.delete(pos, pos + node.nodeSize); tr.insert(tr.mapping.map(other.pos), node) }
        else if (kind === 4 && tr.doc.resolve(pos).nodeBefore?.childCount === 1) tr.join(pos, 2)
        else if (kind === 5 && free && random(3) === 0) tr.delete(pos, pos + node.nodeSize)
      })
      const place = session.place()
      if (!session.state.doc.textContent.includes("|")) { assert.equal(place, "stale", log); ended++; break }
      assert.equal(place[2]?.[0], "|", `${log}: ${JSON.stringify(place)}`)
    }
  }
  assert.ok(ended > 50, `${ended} rounds deleted the block`)
})
