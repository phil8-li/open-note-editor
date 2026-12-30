import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { history, undo, redo, closeHistory } from "@tiptap/pm/history"
import {
  formatNoteDocument,
  formatNoteDocumentScoped,
  noteFormatSources,
  noteSelectionFormatSources,
  readNoteFormatPlan,
  readNoteFormatSources,
} from "../dist/auto-format.js"
import { proposeNoteFormat } from "../dist/auto-format-server.js"
import {
  createScopedNoteFormatTransaction,
  createSelectionNoteFormatTransaction,
} from "../dist/transactions.js"
import { detectExecutableSelectionFormat } from "../dist/format-detector.js"

const schema = new Schema({
  nodes: {
    doc: { content: "blockGroup" }, blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
    ...Object.fromEntries(["paragraph", "heading", "bulletListItem", "numberedListItem", "codeBlock", "table"].map(name => [name, {
      group: "body", content: "inline*", attrs: { level: { default: 2 }, textAlignment: { default: "left" }, textColor: { default: "default" }, backgroundColor: { default: "default" }, isToggleable: { default: false } },
    }])),
    image: { group: "body", atom: true, attrs: { url: { default: "" }, name: { default: "" }, caption: { default: "" } } },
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

const imageBlock = (id, url = "data:image/svg+xml,<svg/>", caption = "Diagram") =>
  schema.nodes.blockContainer.create({ id }, schema.nodes.image.create({ url, name: "diagram.svg", caption }))

const locateBlock = (document, id) => {
  let found = null
  document.descendants((node, pos) => {
    if (node.type.name === "blockContainer" && node.attrs.id === id) {
      found = {
        pos,
        node,
        contentStart: pos + 2,
        contentEnd: pos + 2 + node.firstChild.content.size,
      }
      return false
    }
  })
  return found
}

test("noteFormatSources({ blockIds }) and formatNoteDocumentScoped preserve sibling blocks, images, and empty spacers", () => {
  const empty = schema.nodes.blockContainer.create({ id: "spacer" }, schema.nodes.paragraph.create())
  const img = imageBlock("hero-img")
  const before = doc(
    block("intro", "paragraph", "Launch plan"),
    empty,
    img,
    block("steps", "paragraph", "Step 1: Prepare. Step 2: Ship."),
    block("tail", "paragraph", "Keep this sibling untouched."),
  )

  // Requesting IDs out of order still returns sources in document order.
  const scopedSources = noteFormatSources(before, { blockIds: ["tail", "steps", "hero-img"] })
  assert.deepEqual(scopedSources.map(s => s.id), ["steps", "tail"])
  assert.deepEqual(noteFormatSources(before, { blockIds: [] }), [])

  let seq = 0
  const formatted = formatNoteDocumentScoped(
    before,
    ["steps"],
    {
      blocks: [
        {
          id: "steps",
          segments: [
            { kind: "numberedListItem", text: "Step 1: Prepare. " },
            { kind: "numberedListItem", text: "Step 2: Ship." },
          ],
        },
      ],
    },
    () => `scoped-${++seq}`,
  )
  formatted.check()

  const group = formatted.firstChild
  assert.equal(group.childCount, 6)
  assert.ok(group.child(0).eq(before.firstChild.child(0)))
  assert.ok(group.child(1).eq(empty))
  assert.ok(group.child(2).eq(img))
  assert.equal(group.child(3).attrs.id, "steps")
  assert.equal(group.child(3).firstChild.type.name, "numberedListItem")
  assert.equal(group.child(3).firstChild.textContent, "Step 1: Prepare. ")
  assert.equal(group.child(4).attrs.id, "scoped-1")
  assert.equal(group.child(4).firstChild.type.name, "numberedListItem")
  assert.equal(group.child(4).firstChild.textContent, "Step 2: Ship.")
  assert.ok(group.child(5).eq(before.firstChild.child(4)))
})

test("createScopedNoteFormatTransaction formats targeted blocks across an image in one atomic Undo step", () => {
  const img = imageBlock("mid-img")
  const original = doc(
    block("h1", "paragraph", "Rollout plan"),
    img,
    block("steps", "paragraph", "First, run checks. Second, publish."),
    block("untouched", "paragraph", "Sibling stays byte-for-byte identical."),
  )
  let state = EditorState.create({ schema, doc: original, plugins: [history()] })
  const dispatch = tr => { state = state.apply(tr) }

  // Unchanged plan returns null.
  const noop = createScopedNoteFormatTransaction(state, state.doc, ["h1"], {
    blocks: [{ id: "h1", segments: [{ kind: "paragraph", text: "Rollout plan" }] }],
  })
  assert.equal(noop, null)

  // Format h1 and steps while skipping mid-img and untouched.
  let seq = 0
  const result = createScopedNoteFormatTransaction(
    state,
    state.doc,
    ["h1", "steps"],
    {
      blocks: [
        { id: "h1", segments: [{ kind: "heading", level: 2, text: "Rollout plan" }] },
        {
          id: "steps",
          segments: [
            { kind: "numberedListItem", text: "First, run checks. " },
            { kind: "numberedListItem", text: "Second, publish." },
          ],
        },
      ],
    },
    () => `tr-${++seq}`,
  )
  assert.ok(result)
  assert.deepEqual(result.sourceBlockIds, ["h1", "steps"])
  assert.deepEqual(result.resultBlockIds, ["h1", "steps", "tr-1"])

  dispatch(result.transaction)
  const formattedDoc = state.doc
  const group = formattedDoc.firstChild
  assert.equal(group.childCount, 5)
  assert.equal(group.child(0).firstChild.type.name, "heading")
  assert.ok(group.child(1).eq(img))
  assert.equal(group.child(2).firstChild.type.name, "numberedListItem")
  assert.equal(group.child(3).firstChild.type.name, "numberedListItem")
  assert.ok(group.child(4).eq(original.firstChild.child(3)))
  assert.equal(state.selection.empty, true)

  // Single-step Undo restores exact original document, and Redo restores formatted document.
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(original))
  assert.equal(redo(state, dispatch), true)
  assert.ok(state.doc.eq(formattedDoc))

  // Stale snapshot throws.
  assert.throws(() =>
    createScopedNoteFormatTransaction(state, original, ["h1"], {
      blocks: [{ id: "h1", segments: [{ kind: "heading", level: 2, text: "Rollout plan" }] }],
    }),
  )
})

test("createSelectionNoteFormatTransaction formats partial single-block selection preserving marks, concatenation, nested children, and 1-step Undo", () => {
  const bold = schema.marks.bold.create()
  const link = schema.marks.link.create({ href: "https://example.com" })
  const comment = schema.marks.comment.create({ threadId: "t-42" })
  const fullText = "Intro note. Step 1: Audit tokens. Step 2: Run tests. Step 3: Ship release. Closing note."
  const markedText = schema.text(fullText, [bold, link, comment])
  const nestedChild = block("nested-1", "paragraph", "Nested child stays attached.")
  const mixedBlock = schema.nodes.blockContainer.create(
    { id: "mix" },
    [
      schema.nodes.paragraph.create(null, markedText),
      schema.nodes.blockGroup.create(null, nestedChild),
    ],
  )
  const img = imageBlock("after-img")
  const original = doc(block("before", "paragraph", "Leading sibling."), mixedBlock, img)

  let state = EditorState.create({ schema, doc: original, plugins: [history()] })
  const dispatch = tr => { state = state.apply(tr) }

  const loc = locateBlock(state.doc, "mix")
  const selectedSlice = "Step 1: Audit tokens. Step 2: Run tests. Step 3: Ship release."
  const relStart = fullText.indexOf(selectedSlice)
  const from = loc.contentStart + relStart
  const to = from + selectedSlice.length

  const selSources = noteSelectionFormatSources(state.doc, from, to)
  assert.equal(selSources.isPartialBlock, true)
  assert.equal(selSources.blockId, "mix")
  assert.equal(selSources.sources.length, 1)
  assert.equal(selSources.sources[0].text, selectedSlice)

  // No-op plan on partial selection returns null and does NOT split the paragraph.
  const noop = createSelectionNoteFormatTransaction(state, state.doc, from, to, {
    blocks: [{ id: "mix", segments: [{ kind: "paragraph", text: selectedSlice }] }],
  })
  assert.equal(noop, null)

  let seq = 0
  const result = createSelectionNoteFormatTransaction(
    state,
    state.doc,
    from,
    to,
    {
      blocks: [
        {
          id: "mix",
          segments: [
            { kind: "numberedListItem", text: "Step 1: Audit tokens. " },
            { kind: "numberedListItem", text: "Step 2: Run tests. " },
            { kind: "numberedListItem", text: "Step 3: Ship release." },
          ],
        },
      ],
    },
    () => `part-${++seq}`,
  )
  assert.ok(result)
  assert.deepEqual(result.sourceBlockIds, ["mix"])
  assert.deepEqual(result.resultBlockIds, ["mix", "part-1", "part-2", "part-3", "part-4"])

  dispatch(result.transaction)
  const afterDoc = state.doc
  const group = afterDoc.firstChild
  // before + [prefix, step1, step2, step3, suffix] + after-img = 7 blocks
  assert.equal(group.childCount, 7)
  assert.ok(group.child(0).eq(original.firstChild.child(0)))
  assert.ok(group.child(6).eq(img))

  const slicedBlocks = [group.child(1), group.child(2), group.child(3), group.child(4), group.child(5)]
  assert.deepEqual(
    slicedBlocks.map(n => n.firstChild.type.name),
    ["paragraph", "numberedListItem", "numberedListItem", "numberedListItem", "paragraph"],
  )
  // Exact character concatenation across prefix + 3 formatted steps + suffix
  assert.equal(slicedBlocks.map(n => n.firstChild.textContent).join(""), fullText)
  // All 3 inline marks (bold, link, comment) survive on every single fragment
  for (const sliced of slicedBlocks) {
    assert.deepEqual(
      sliced.firstChild.firstChild.marks.map(m => m.type.name),
      ["bold", "link", "comment"],
    )
  }
  // Nested blockGroup stays attached to the final piece (suffix)
  assert.equal(group.child(5).childCount, 2)
  assert.ok(group.child(5).lastChild.eq(mixedBlock.lastChild))
  // Selection collapses cleanly
  assert.equal(state.selection.empty, true)

  // Single-step Undo & Redo
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(original))
  assert.equal(redo(state, dispatch), true)
  assert.ok(state.doc.eq(afterDoc))
})

test("createSelectionNoteFormatTransaction supports multi-block selection across an image and object range overload", () => {
  const img = imageBlock("between-img")
  const original = doc(
    block("top", "paragraph", "Untouched top."),
    block("sel-h", "paragraph", "Key findings"),
    img,
    block("sel-list", "paragraph", "First finding here. Second finding here."),
    block("bottom", "paragraph", "Untouched bottom."),
  )
  let state = EditorState.create({ schema, doc: original, plugins: [history()] })
  const dispatch = tr => { state = state.apply(tr) }

  const hLoc = locateBlock(state.doc, "sel-h")
  const listLoc = locateBlock(state.doc, "sel-list")
  const range = { from: hLoc.contentStart, to: listLoc.contentEnd }

  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, range.from, range.to)))
  const snapshot = state.doc

  let seq = 0
  const result = createSelectionNoteFormatTransaction(
    state,
    snapshot,
    range,
    {
      blocks: [
        { id: "sel-h", segments: [{ kind: "heading", level: 2, text: "Key findings" }] },
        {
          id: "sel-list",
          segments: [
            { kind: "bulletListItem", text: "First finding here. " },
            { kind: "bulletListItem", text: "Second finding here." },
          ],
        },
      ],
    },
    () => `multi-${++seq}`,
  )
  assert.ok(result)
  assert.deepEqual(result.sourceBlockIds, ["sel-h", "sel-list"])
  assert.deepEqual(result.resultBlockIds, ["sel-h", "sel-list", "multi-1"])

  dispatch(result.transaction)
  const group = state.doc.firstChild
  assert.equal(group.childCount, 6)
  assert.ok(group.child(0).eq(original.firstChild.child(0)))
  assert.equal(group.child(1).firstChild.type.name, "heading")
  assert.ok(group.child(2).eq(img))
  assert.equal(group.child(3).firstChild.type.name, "bulletListItem")
  assert.equal(group.child(4).firstChild.type.name, "bulletListItem")
  assert.ok(group.child(5).eq(original.firstChild.child(4)))
  assert.equal(state.selection.empty, true)

  // Single-step Undo restores exact original document
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(original))
})

test("ASTRA-F15: detectExecutableSelectionFormat rejects heading/list-only selections with reason and accepts paragraphs", () => {
  const onlyNonPara = doc(block("h1", "heading", "Section title"), block("li1", "bulletListItem", "Bullet one"))
  const nonParaState = EditorState.create({
    schema,
    doc: onlyNonPara,
    selection: TextSelection.create(onlyNonPara, 3, onlyNonPara.content.size - 3),
  })
  const nonPara = detectExecutableSelectionFormat(nonParaState)
  assert.equal(nonPara.eligible, false)
  assert.equal(typeof nonPara.reason, "string")
  assert.ok(nonPara.reason.length > 0)

  const mixed = doc(block("h1", "heading", "Title"), block("p1", "paragraph", "Unformatted prose here."))
  const mixedState = EditorState.create({
    schema,
    doc: mixed,
    selection: TextSelection.create(mixed, 3, mixed.content.size - 3),
  })
  const ok = detectExecutableSelectionFormat(mixedState)
  assert.equal(ok.eligible, true)
  assert.ok(ok.opportunity)
})

test("ASTRA-F12: multi-block partial selection preserves unselected boundary prefixes/suffixes, marks, and nested children with 1-step Undo", () => {
  const nestedChild = block("sub", "paragraph", "Child under second paragraph.")
  const b1Text = "Keep prefix. Format first."
  const b2Text = "Format second. Keep suffix."
  const b1Node = schema.nodes.blockContainer.create(
    { id: "m1" },
    [schema.nodes.paragraph.create(null, schema.text(b1Text, [schema.marks.bold.create()]))],
  )
  const b2Node = schema.nodes.blockContainer.create(
    { id: "m2" },
    [
      schema.nodes.paragraph.create(null, schema.text(b2Text, [schema.marks.link.create({ href: "https://example.com" })])),
      schema.nodes.blockGroup.create(null, [nestedChild]),
    ],
  )
  const original = doc(b1Node, b2Node)
  let state = EditorState.create({ schema, doc: original, plugins: [history()] })
  const dispatch = tr => { state = state.apply(tr) }

  // Select from "Format first." (end of b1) to "Format second." (start of b2).
  // doc -> blockGroup(+0..+1) -> blockContainer(+1..+2) -> paragraph(+2..+3) -> text starts at 3.
  const from = 3 + "Keep prefix. ".length
  const b2ContentStart = 1 + b1Node.nodeSize + 2
  const to = b2ContentStart + "Format second.".length
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)))
  const extracted = noteSelectionFormatSources(state.doc, from, to)
  assert.ok(extracted.partialBlocks)
  assert.deepEqual(extracted.sources.map(s => [s.id, s.text]), [
    ["m1", "Format first."],
    ["m2", "Format second."],
  ])

  let seq = 0
  const result = createSelectionNoteFormatTransaction(
    state,
    state.doc,
    { from, to },
    {
      blocks: [
        { id: "m1", segments: [{ kind: "bulletListItem", text: "Format first." }] },
        { id: "m2", segments: [{ kind: "bulletListItem", text: "Format second." }] },
      ],
    },
    () => `split-${++seq}`,
  )
  assert.ok(result)
  dispatch(result.transaction)
  const group = state.doc.firstChild
  assert.equal(group.childCount, 4)
  assert.deepEqual(
    [0, 1, 2, 3].map(i => [group.child(i).firstChild.type.name, group.child(i).firstChild.textContent]),
    [
      ["paragraph", "Keep prefix. "],
      ["bulletListItem", "Format first."],
      ["bulletListItem", "Format second."],
      ["paragraph", " Keep suffix."],
    ],
  )
  assert.equal(group.child(0).firstChild.firstChild.marks[0].type.name, "bold")
  assert.equal(group.child(3).firstChild.firstChild.marks[0].type.name, "link")
  assert.equal(group.child(3).childCount, 2, "nested child block stays attached cleanly")
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(original))
})

test("format preserves block color, highlight, alignment and textAlignOverride across kind pairs, partial selections, custom schemas, and undo", () => {
  const richSchema = new Schema({
    nodes: {
      doc: { content: "blockGroup" }, blockGroup: { content: "blockContainer+" },
      blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
      ...Object.fromEntries(["paragraph", "heading", "bulletListItem", "numberedListItem"].map(name => [name, {
        group: "body", content: "inline*", attrs: {
          ...(name === "heading" ? { level: { default: 2 }, isToggleable: { default: false } } : {}),
          textAlignment: { default: "left" },
          textColor: { default: "default" },
          backgroundColor: { default: "default" },
          textAlignOverride: { default: null },
        },
      }])),
      text: { group: "inline" },
    },
  })
  const style = { textAlignment: "center", textColor: "red", backgroundColor: "yellow", textAlignOverride: "left" }
  const kinds = ["paragraph", "heading", "bulletListItem", "numberedListItem"]
  const targets = [
    { kind: "paragraph" },
    { kind: "heading", level: 2 },
    { kind: "bulletListItem" },
    { kind: "numberedListItem" },
  ]
  for (const fromKind of kinds) {
    for (const target of targets) {
      if (fromKind.endsWith("ListItem") && target.kind !== fromKind) continue
      const sourceBody = richSchema.nodes[fromKind].create(
        { ...style, ...(fromKind === "heading" ? { level: 2 } : {}) },
        richSchema.text("One. Two."),
      )
      const before = richSchema.nodes.doc.create(null, richSchema.nodes.blockGroup.create(null, [
        richSchema.nodes.blockContainer.create({ id: "k" }, sourceBody),
      ]))
      const segments = fromKind.endsWith("ListItem")
        ? [{ text: "One. Two.", kind: target.kind, headingBefore: "Section" }]
        : [
            { text: "One. ", kind: target.kind, ...(target.level ? { level: target.level } : {}), headingBefore: "Section" },
            { text: "Two.", kind: target.kind, ...(target.level ? { level: target.level } : {}) },
          ]
      let seq = 0
      const formatted = formatNoteDocument(before, { blocks: [{ id: "k", segments }] }, () => `id-${++seq}`)
      formatted.check()
      const group = formatted.firstChild
      // headingBefore keeps default style attributes.
      const addedHeading = group.child(0).firstChild
      assert.equal(addedHeading.type.name, "heading")
      assert.equal(addedHeading.attrs.textColor, "default")
      assert.equal(addedHeading.attrs.backgroundColor, "default")
      assert.equal(addedHeading.attrs.textAlignment, "left")
      assert.equal(addedHeading.attrs.textAlignOverride, null)
      for (let i = 1; i < group.childCount; i++) {
        const body = group.child(i).firstChild
        assert.equal(body.attrs.textAlignment, style.textAlignment, `${fromKind}->${target.kind}`)
        assert.equal(body.attrs.textColor, style.textColor, `${fromKind}->${target.kind}`)
        assert.equal(body.attrs.backgroundColor, style.backgroundColor, `${fromKind}->${target.kind}`)
        assert.equal(body.attrs.textAlignOverride, style.textAlignOverride, `${fromKind}->${target.kind}`)
      }
    }
  }

  // Partial selection keeps style on formatted slice and supports 1-step Undo.
  const partialDoc = richSchema.nodes.doc.create(null, richSchema.nodes.blockGroup.create(null, [
    richSchema.nodes.blockContainer.create({ id: "p1" }, richSchema.nodes.paragraph.create(style, richSchema.text("Keep. Format me. Tail."))),
  ]))
  let state = EditorState.create({ schema: richSchema, doc: partialDoc, plugins: [history()] })
  const dispatch = tr => { state = state.apply(tr) }
  const start = 3 + "Keep. ".length
  const end = start + "Format me.".length
  const res = createSelectionNoteFormatTransaction(state, state.doc, start, end, {
    blocks: [{ id: "p1", segments: [{ text: "Format me.", kind: "bulletListItem", headingBefore: "Picked" }] }],
  }, () => "part-id")
  assert.ok(res)
  dispatch(res.transaction)
  const g = state.doc.firstChild
  assert.equal(g.child(1).firstChild.type.name, "heading")
  assert.equal(g.child(1).firstChild.attrs.textColor, "default")
  assert.equal(g.child(2).firstChild.attrs.textColor, "red")
  assert.equal(g.child(2).firstChild.attrs.backgroundColor, "yellow")
  assert.equal(g.child(2).firstChild.attrs.textAlignment, "center")
  assert.equal(g.child(2).firstChild.attrs.textAlignOverride, "left")
  assert.equal(undo(state, dispatch), true)
  assert.ok(state.doc.eq(partialDoc))

  // Custom host schema without color/highlight/alignment attributes formats cleanly.
  const minimalSchema = new Schema({
    nodes: {
      doc: { content: "blockGroup" }, blockGroup: { content: "blockContainer+" },
      blockContainer: { content: "body blockGroup?", attrs: { id: { default: "" } } },
      paragraph: { group: "body", content: "inline*" },
      heading: { group: "body", content: "inline*", attrs: { level: { default: 2 }, isToggleable: { default: false } } },
      bulletListItem: { group: "body", content: "inline*" },
      numberedListItem: { group: "body", content: "inline*" },
      text: { group: "inline" },
    },
  })
  const minimalDoc = minimalSchema.nodes.doc.create(null, minimalSchema.nodes.blockGroup.create(null, [
    minimalSchema.nodes.blockContainer.create({ id: "m" }, minimalSchema.nodes.paragraph.create(null, minimalSchema.text("One. Two."))),
  ]))
  const minimalFormatted = formatNoteDocument(minimalDoc, {
    blocks: [{ id: "m", segments: [{ text: "One. ", kind: "bulletListItem" }, { text: "Two.", kind: "bulletListItem" }] }],
  }, () => "min-1")
  minimalFormatted.check()
  assert.equal(minimalFormatted.firstChild.childCount, 2)
  assert.deepEqual(Object.keys(minimalFormatted.firstChild.child(0).firstChild.attrs), [])
})

test("offline heading suggestions preserve original text, scope and surrounding context", async () => {
  const { localHeadingPlan } = await import("../dist/core.js")
  const row = (id, text, kind = "paragraph") => ({ id, text, kind })
  const sources = [
    row("a", "  计划  "), row("b", "A longer paragraph."), row("c", "Item:", "bulletListItem"),
    row("d", "  目标： "), row("e", "Question?"), row("f", "x".repeat(65) + ":"),
    row("g", "Two\u2028lines:"), row("h", "a".repeat(63) + ":"), row("i", "a".repeat(64) + ":"),
  ]
  const selected = localHeadingPlan(sources, new Set(["a", "c"]))
  assert.deepEqual(selected.blocks, [{ id: "a", segments: [{ text: "  计划  ", kind: "heading", level: 2 }] }])
  assert.deepEqual(readNoteFormatPlan(selected, sources.slice(0, 1)), selected)
  const before = doc(block("a", "paragraph", sources[0].text), block("b", "paragraph", sources[1].text))
  let state = EditorState.create({ doc: before, plugins: [history()] })
  const edit = createScopedNoteFormatTransaction(state, before, ["a"], selected)
  state = state.apply(edit.transaction)
  assert.equal(state.doc.firstChild.firstChild.firstChild.type.name, "heading")
  assert.equal(state.doc.textContent, before.textContent)
  assert.ok(state.doc.firstChild.lastChild.eq(before.firstChild.lastChild))
  assert.ok(undo(state, tr => { state = state.apply(tr) }))
  assert.ok(state.doc.eq(before))
  const changed = EditorState.create({ doc: doc(block("a", "paragraph", "Changed"), before.firstChild.lastChild) })
  assert.throws(() => createScopedNoteFormatTransaction(changed, before, ["a"], selected), /note changed/i)
  assert.deepEqual(localHeadingPlan(sources).blocks.map(b => b.id), ["a", "d", "h"])
  assert.deepEqual(localHeadingPlan(sources, new Set()).blocks, [])
  assert.deepEqual(localHeadingPlan([row("x", "A:"), row("x", "B:")]).blocks, [])
  assert.deepEqual(localHeadingPlan([row("x", "a"), row("y", "bc")]).blocks, [])
  assert.deepEqual(localHeadingPlan([row("x", "a".repeat(33)), row("y", "b".repeat(70))]).blocks, [])
})
