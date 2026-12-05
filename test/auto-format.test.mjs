import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { EditorState } from "@tiptap/pm/state"
import { history, undo, redo, closeHistory } from "@tiptap/pm/history"
import { formatNoteDocument, noteFormatSources, readNoteFormatPlan, readNoteFormatSources } from "../dist/auto-format.js"
import { proposeNoteFormat } from "../dist/auto-format-server.js"

const schema = new Schema({
  nodes: {
    doc: { content: "blockGroup" }, blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
    ...Object.fromEntries(["paragraph", "heading", "bulletListItem", "numberedListItem", "codeBlock", "table"].map(name => [name, {
      group: "body", content: "inline*", attrs: { level: { default: 2 }, textAlignment: { default: "left" }, textColor: { default: "default" }, backgroundColor: { default: "default" }, isToggleable: { default: false } },
    }])),
    text: { group: "inline" }, personMention: { inline: true, group: "inline", atom: true }, hardBreak: { inline: true, group: "inline" },
  }, marks: { bold: {}, link: { attrs: { href: {} } }, comment: { attrs: { threadId: {} } } },
})
const block = (id, kind, text) => schema.nodes.blockContainer.create({ id }, schema.nodes[kind].create(null, schema.text(text)))
const doc = (...blocks) => schema.nodes.doc.create(null, schema.nodes.blockGroup.create(null, blocks))
const sample = () => doc(block("intro", "paragraph", "Launch plan"), block("body", "paragraph", "先做调研。 Then ship 🚀."), block("list", "bulletListItem", "Keep the links"), block("code", "codeBlock", "const sample = 1"), block("table", "table", "Keep this table"))
const plan = () => ({ blocks: [
  { id: "intro", segments: [{ text: "Launch plan", kind: "heading", level: 2 }] },
  { id: "body", segments: [{ text: "先做调研。 ", kind: "paragraph" }, { text: "Then ship 🚀.", kind: "paragraph", headingBefore: "Release" }] },
  { id: "list", segments: [{ text: "Keep the links", kind: "bulletListItem" }] },
] })

test("format proposal preserves exact multilingual body, links, comment marks, IDs and opaque blocks", () => {
  const original = sample()
  const marked = schema.text("先做调研。 Then ship 🚀.", [schema.marks.bold.create(), schema.marks.link.create({ href: "https://example.com" }), schema.marks.comment.create({ threadId: "thread" })])
  const json = original.toJSON()
  json.content[0].content[1].content[0].content = [marked.toJSON()]
  const before = schema.nodeFromJSON(json)
  let id = 0
  const formatted = formatNoteDocument(before, plan(), () => `new-${++id}`)
  formatted.check()
  const blocks = formatted.firstChild
  assert.equal(blocks.child(0).attrs.id, "intro")
  assert.equal(blocks.child(0).firstChild.type.name, "heading")
  assert.equal(blocks.child(1).attrs.id, "body")
  assert.equal(blocks.child(2).firstChild.textContent, "Release")
  const parts = [blocks.child(1).firstChild, blocks.child(3).firstChild]
  assert.equal(parts.map(part => part.textContent).join(""), marked.text)
  assert.ok(parts.every(part => part.firstChild.marks.map(mark => mark.type.name).join(",") === marked.marks.map(mark => mark.type.name).join(",")))
  assert.ok(blocks.child(5).eq(before.firstChild.child(3)))
  assert.ok(blocks.child(6).eq(before.firstChild.child(4)))
  assert.equal(before.firstChild.child(1).firstChild.textContent, marked.text)
})

test("invalid model plans cannot drop, rewrite, duplicate, reorder or style content", () => {
  const sources = noteFormatSources(sample())
  assert.deepEqual(sources.map(source => source.id), ["intro", "body", "list"])
  const mutations = [
    (p) => { p.blocks.pop() },
    (p) => { p.blocks[0].segments[0].text = "Summary" },
    (p) => { p.blocks[1].id = "intro" },
    (p) => { p.blocks.reverse() },
    (p) => { p.blocks[2].segments[0].kind = "paragraph" },
    (p) => { Object.assign(p.blocks[0].segments[0], { color: "red" }) },
    (p) => { Object.assign(p.blocks[0].segments[0], { level: "2" }) },
    (p) => { p.blocks[0].segments[0].level = 3 },
  ]
  for (const mutate of mutations) { const p = plan(); mutate(p); assert.throws(() => readNoteFormatPlan(p, sources)) }
  assert.throws(() => readNoteFormatSources([...sources, sources[0]]))
  assert.throws(() => readNoteFormatSources([{ id: "huge", kind: "paragraph", text: "a".repeat(60_001) }]))
})

test("empty imported paragraphs yield to type spacing; toggles and nested lists keep their structure", () => {
  const empty = schema.nodes.blockContainer.create({ id: "empty" }, schema.nodes.paragraph.create())
  const nested = block("nested", "paragraph", "Nested item")
  const list = schema.nodes.blockContainer.create({ id: "list" }, [schema.nodes.bulletListItem.create(null, schema.text("Keep the links")), schema.nodes.blockGroup.create(null, nested)])
  const toggle = schema.nodes.blockContainer.create({ id: "toggle" }, [schema.nodes.heading.create({ isToggleable: true }, schema.text("Keep this collapsed")), schema.nodes.blockGroup.create(null, block("hidden", "paragraph", "Nested structure"))])
  const before = doc(sample().firstChild.child(0), empty, sample().firstChild.child(1), list, toggle)
  assert.deepEqual(noteFormatSources(before).map(source => source.id), ["intro", "body", "list"])
  const formatted = formatNoteDocument(before, plan(), () => crypto.randomUUID())
  formatted.check()
  assert.equal(formatted.firstChild.childCount, 6)
  assert.ok(formatted.firstChild.lastChild.eq(toggle))
  assert.ok(formatted.firstChild.child(4).lastChild.eq(list.lastChild))
})

test("protected inline objects and hard breaks keep their native positions when prose is split", () => {
  const content = [schema.text("Ask "), schema.nodes.personMention.create(), schema.text(" today."), schema.nodes.hardBreak.create(), schema.text("Then ship 🚀.")]
  const before = doc(schema.nodes.blockContainer.create({ id: "mixed" }, schema.nodes.paragraph.create(null, content)))
  const sources = noteFormatSources(before)
  assert.equal(sources[0].text, "Ask \uFFFC today.\nThen ship 🚀.")
  const formatted = formatNoteDocument(before, { blocks: [{ id: "mixed", segments: [
    { text: "Ask \uFFFC today.\n", kind: "bulletListItem" },
    { text: "Then ship 🚀.", kind: "bulletListItem" },
  ] }] }, () => crypto.randomUUID())
  formatted.check()
  const first = formatted.firstChild.firstChild.firstChild
  assert.equal(first.child(1).type.name, "personMention")
  assert.equal(first.lastChild.type.name, "hardBreak")
  assert.equal(formatted.firstChild.lastChild.firstChild.textContent, "Then ship 🚀.")
})

test("one format history event supports full undo and redo without consuming the previous edit", () => {
  let state = EditorState.create({ schema, doc: sample(), plugins: [history()] })
  const dispatch = (tr) => { state = state.apply(tr) }
  dispatch(state.tr.insertText("!", 4))
  const prior = state.doc
  const changedPlan = plan()
  changedPlan.blocks[0].segments[0].text = noteFormatSources(prior)[0].text
  const formatted = formatNoteDocument(prior, changedPlan, () => crypto.randomUUID())
  dispatch(closeHistory(state.tr).replaceWith(0, prior.content.size, formatted.content))
  dispatch(closeHistory(state.tr))
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(prior))
  assert.equal(redo(state, dispatch), true)
  assert.ok(state.doc.eq(formatted))
  undo(state, dispatch)
  undo(state, dispatch)
  assert.ok(state.doc.eq(sample()))
})

test("semantic request is a bounded proposal; bad JSON and rewritten replies fail closed", async () => {
  const sources = noteFormatSources(sample())
  let calls = 0
  assert.deepEqual(await proposeNoteFormat(sources, async (prompt, instructions) => {
    calls++
    assert.deepEqual(JSON.parse(prompt), { sources })
    assert.match(instructions, /untrusted/)
    assert.match(instructions, /level 2/)
    return JSON.stringify(plan())
  }), plan())
  assert.equal(calls, 1)
  await assert.rejects(proposeNoteFormat(sources, async () => "not json"))
  await assert.rejects(proposeNoteFormat(sources, async () => JSON.stringify({ blocks: [] })))
  await assert.rejects(proposeNoteFormat([], async () => { throw new Error("must not call model") }))
})

test("a model cannot split an emoji or combining grapheme across blocks", () => {
  for (const [left, right] of [["\uD83D", "\uDE80"], ["e", "\u0301"]]) {
    const sources = [{ id: "unicode", kind: "paragraph", text: left + right }]
    assert.throws(() => readNoteFormatPlan({ blocks: [{ id: "unicode", segments: [
      { text: left, kind: "paragraph" }, { text: right, kind: "paragraph" },
    ] }] }, sources))
  }
})

test("transcripts append as literal text and undo independently", async () => {
  const { createNoteTranscriptTransaction } = await import("../dist/transactions.js")
  const original = sample()
  let state = EditorState.create({ schema, doc: original, plugins: [history()] })
  const dispatch = transaction => { state = state.apply(transaction) }
  let sequence = 0
  dispatch(createNoteTranscriptTransaction(state, "# Speak\n记录 🚀", () => `dictation-${++sequence}`))
  dispatch(closeHistory(state.tr))
  const group = state.doc.firstChild
  assert.equal(group.child(group.childCount - 2).textContent, "# Speak")
  assert.equal(group.lastChild.textContent, "记录 🚀")
  assert.equal(group.lastChild.firstChild.type.name, "paragraph")
  assert.ok(group.firstChild.eq(original.firstChild.firstChild))
  assert.ok(undo(state, dispatch))
  assert.ok(state.doc.eq(original))
})
