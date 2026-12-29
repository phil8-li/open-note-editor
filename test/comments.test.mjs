import assert from "node:assert/strict"
import test from "node:test"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { history, undo, undoDepth } from "@tiptap/pm/history"
import { openNote, applyNoteOperations } from "../dist/engine/index.js"
import {
  commentParts, editCommentDraft, insertCommentMention, layoutCommentCards,
  commentRange, locateComment, mapComment, innermostComment, commentPopover,
} from "../dist/comment-model.js"

const note = (...lines) => EditorState.create({
  doc: openNote(lines.map((content, i) => ({ id: String(i), type: "paragraph", content }))).doc,
  plugins: [history()],
})
const point = (offset, blockId = "0") => ({ blockId, offset })

test("100 cards keep the active line and a 12px gap, including ties and growth", () => {
  const cards = Array.from({ length: 100 }, (_, i) => ({ id: String(i), top: Math.floor(i / 2) * 30, height: i + 50 }))
  for (const active of [null, "0", "43", "99"]) {
    const tops = layoutCommentCards(cards, active)
    if (active) assert.equal(tops.get(active), cards[Number(active)].top)
    const order = cards.slice().sort((a, b) => tops.get(a.id) - tops.get(b.id))
    for (let i = 1; i < order.length; i++) {
      const prior = order[i - 1]
      assert.ok(tops.get(order[i].id) >= tops.get(prior.id) + prior.height + 12)
    }
  }
  assert.deepEqual(commentPopover({ left: 390, top: 500, bottom: 520 }, 320, 200, 400, 600), { left: 72, top: 292 })
  assert.deepEqual(commentPopover({ left: -20, top: -20, bottom: 0 }, 300, 160, 320, 400), { left: 8, top: 8 })
})

test("mention spans survive unrelated edits, lose identity on edits inside and stay literal on malformed data", () => {
  const person = { id: "2", kind: "assistant", name: "小林" }
  const draft = insertCommentMention({ body: "🙂 @小!" }, 3, 5, person)
  assert.deepEqual(draft, { body: "🙂 @小林 !", mentions: [{ start: 3, end: 6, id: "2" }] })
  assert.deepEqual(insertCommentMention(draft, 3, 6, { ...person, id: "3" }).mentions,
    [{ start: 3, end: 6, id: "3" }])
  const shifted = editCommentDraft(draft, "前" + draft.body)
  assert.deepEqual(commentParts(shifted), [{ text: "前🙂 " }, { id: "2", text: "@小林" }, { text: " !" }])
  assert.deepEqual(commentParts(editCommentDraft(shifted, "前🙂 @大林 !")), [{ text: "前🙂 @大林 !" }])
  assert.deepEqual(commentParts({ body: "<b>", mentions: [{ start: 0, end: 99, id: "x" }] }), [{ text: "<b>" }])
})

test("deleting one of two identical names uses the pre-input selection", () => {
  const draft = { body: "@A @A", mentions: [{ start: 0, end: 2, id: "linked" }] }
  assert.deepEqual(editCommentDraft(draft, "@A", [0, 3]), { body: "@A" })
  assert.deepEqual(editCommentDraft(draft, "@A", [2, 5]).mentions, draft.mentions)
  assert.deepEqual(editCommentDraft(draft, draft.body, [0, 2]), { body: draft.body })
  assert.deepEqual(editCommentDraft(draft, "@A @A @A", [0, 0]).mentions, [{ start: 3, end: 5, id: "linked" }])
})

test("Backspace and Delete at a mention boundary remove different identical letters", () => {
  const draft = { body: "@AA", mentions: [{ start: 0, end: 2, id: "assistant" }] }
  assert.deepEqual(editCommentDraft(draft, "@A", [2, 2], "deleteContentBackward"), { body: "@A" })
  assert.deepEqual(editCommentDraft(draft, "@A", [2, 2], "deleteContentForward").mentions, draft.mentions)
  assert.deepEqual(editCommentDraft(draft, "@A", [2, 3], "deleteContentBackward").mentions, draft.mentions)
})

test("undo restores the original endpoints even if the mapped span does not grow", () => {
  let state = note("abcdefghi")
  const original = locateComment(state.doc, commentRange(state.doc, 5, 8))
  let anchor = original
  const apply = tr => { anchor = mapComment(anchor, tr); state = state.apply(tr) }
  apply(state.tr.delete(3, 8))
  assert.equal(anchor.status, "changed")
  anchor = locateComment(state.doc, anchor.range)
  assert.ok(undo(state, apply))
  assert.deepEqual(anchor, original)
  apply(state.tr.delete(3, 8))
  apply(state.tr.insertText("X", 3))
  apply(state.tr.delete(3, 4))
  apply(state.tr.insertText("abcde", 3))
  assert.deepEqual(anchor, original)

  // A later copy can land at the exact old offsets as a result of deletion.
  state = note("abcdefgcde")
  anchor = original
  apply(state.tr.delete(3, 8))
  assert.equal(anchor.status, "changed")
  apply(state.tr.insertText("!", 8).setMeta("addToHistory", false))
  assert.equal(anchor.status, "changed")
  assert.ok(undo(state, apply))
  assert.deepEqual(anchor, original)
})

test("live deletion cannot move a draft or suggestion to an identical sibling quote", async () => {
  const { comments, view, doc, mounted } = await mount(note("cat / cat").doc)
  const range = commentRange(doc, 9, 12)
  comments.connect([{ id: "a", range, resolved: false, comments: [] }], true)
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 9, 12)))
  comments.start()
  const check = status => {
    const { draft, anchors, decorations } = comments.getSnapshot()
    for (const anchor of [draft, anchors.get("a")]) {
      assert.equal(anchor.status, status)
      assert.deepEqual(anchor.range, range)
    }
    assert.deepEqual(decorations.find().map(d => d.from), status === "changed" ? [] : [9, 9])
  }
  view.dispatch(view.state.tr.delete(6, 12))
  check("changed")
  assert.equal(locateComment(view.state.doc, range).from, 3, "only load can relocate")
  assert.ok(undo(view.state, tr => view.dispatch(tr)))
  check("attached")
  mounted.destroy()
})

test("a fully deleted quote retains both endpoints through reload and undo", () => {
  for (const [from, to, left, right] of [[9, 13, 9, 13], [5, 8, 5, 8], [5, 8, 3, 13]]) {
    let state = note("alpha beta")
    const range = commentRange(state.doc, from, to)
    let anchor = locateComment(state.doc, range)
    const apply = tr => { anchor = mapComment(anchor, tr); state = state.apply(tr) }
    apply(state.tr.delete(left, right))
    assert.equal(anchor.status, "changed")
    assert.deepEqual(anchor.range, range)
    anchor = locateComment(state.doc, anchor.range)
    assert.ok(undo(state, apply))
    assert.deepEqual(anchor, { status: "attached", range, from, to })
  }
})

test("load checks offsets, finds the nearest exact quote in the same block and never crosses to a lookalike", () => {
  const { doc } = note("猫 abc 猫", "狗")
  const range = { start: point(5), end: point(6), quote: "猫" }
  assert.equal(locateComment(doc, range).from, 9)
  assert.equal(locateComment(doc, { ...range, quote: "狗" }).status, "changed")
  assert.equal(locateComment(doc, { ...range, start: point(0, "gone") }).status, "detached")
  assert.equal(locateComment(doc, null).status, "detached")
  assert.equal(commentRange(doc, 3, 3), null)
  assert.equal(locateComment(doc, { ...range, end: point(0, "gone") }).status, "detached")
  const spanning = commentRange(doc, 9, 15)
  assert.equal(spanning.quote, "猫\n狗")
  assert.deepEqual(locateComment(doc, spanning).range, spanning)
})

test("live anchors follow Chinese text, surrogate pairs, typing at boundaries, split, join, delete and undo", () => {
  let state = note("开🙂计划结尾", "计划")
  let anchor = locateComment(state.doc, commentRange(state.doc, 6, 8))
  const apply = tr => { anchor = mapComment(anchor, tr); state = state.apply(tr) }
  apply(state.tr.insertText("新", 6))
  apply(state.tr.insertText("字", anchor.to))
  assert.deepEqual(anchor.range, { start: point(4), end: point(6), quote: "计划" })
  const { blockContainer, paragraph } = state.schema.nodes
  apply(state.tr.split(anchor.from, 2, [{ type: blockContainer, attrs: { id: "new" } }, { type: paragraph }]))
  assert.equal(anchor.range.start.blockId, "new")
  assert.equal(anchor.status, "attached")
  apply(state.tr.join(anchor.from - 2, 2))
  assert.deepEqual(anchor.range.start, point(4))
  apply(state.tr.split(anchor.from + 1, 2, [{ type: blockContainer, attrs: { id: "inside" } }, { type: paragraph }]))
  assert.equal(anchor.status, "changed")
  assert.equal(anchor.range.end.blockId, "inside")
  apply(state.tr.join(anchor.from + 3, 2))
  assert.equal(anchor.status, "attached")
  apply(state.tr.delete(anchor.from, anchor.to))
  assert.equal(anchor.status, "changed")
  assert.ok(undoDepth(state))
  undo(state, apply)
  assert.equal(anchor.status, "attached")
  apply(applyNoteOperations(state, [{ type: "remove", ids: ["0"] }]).transaction)
  assert.equal(anchor.status, "detached")
  undo(state, apply)
  assert.equal(anchor.status, "attached")
})

test("overlapping decorations choose the shortest containing range and exclude the end", () => {
  const spans = new Map([["wide", { from: 5, to: 12 }], ["inner", { from: 7, to: 10 }]])
  assert.equal(innermostComment(spans, 8), "inner")
  assert.equal(innermostComment(spans, 10), "wide")
  assert.equal(innermostComment(spans, 12), null)
})

async function mount(doc = note("alpha beta").doc) {
  const { createNoteComments } = await import("@phil8-li/open-note-editor/comments")
  const comments = createNoteComments()
  const [plugin] = comments.extension({}).prosemirrorPlugins
  const view = {
    editable: true, composing: false, focus() {},
    state: EditorState.create({ doc, selection: TextSelection.create(doc, 8, 3), plugins: [history(), plugin] }),
    dispatch(tr) {
      const old = this.state
      this.state = old.apply(tr)
      mounted.update(this, old)
    },
  }
  const mounted = plugin.spec.view(view)
  return { comments, plugin, view, mounted, doc }
}

test("missing endpoints share one document walk on load, deletion and subsequent edits", async () => {
  const { comments, view, doc, mounted } = await mount(note(...Array(100).fill("alpha")).doc)
  const threads = Array.from({ length: 100 }, (_, i) => ({
    id: String(i), resolved: false, comments: [],
    range: { start: point(0, String(i)), end: point(5, String(i)), quote: "alpha" },
  }))
  function count(doc, apply) {
    let visits = 0
    const walk = doc.descendants
    doc.descendants = callback => walk.call(doc, (node, ...args) => {
      if (node.type.name === "blockContainer") visits++
      return callback(node, ...args)
    })
    try { apply() } finally { delete doc.descendants }
    assert.ok(visits <= 100, visits + " block visits")
  }
  count(doc, () => comments.connect(threads, true))
  const other = openNote(threads.map(t => ({ id: "new" + t.id, type: "paragraph", content: "new" }))).doc
  const remove = view.state.tr.replaceWith(0, doc.content.size, other.content)
  count(remove.doc, () => view.dispatch(remove))
  const insert = view.state.tr.insertText("x", 3)
  count(insert.doc, () => view.dispatch(insert))
  assert.equal([...comments.getSnapshot().anchors.values()].filter(a => a.status === "detached").length, 100)
  mounted.destroy()
})

test("starting again distinguishes creations and a caret opens only a visible thread, even for readers", async () => {
  const { comments, view, mounted, doc } = await mount()
  const thread = { id: "a", range: commentRange(doc, 3, 8), resolved: false, comments: [] }
  let busy = true
  comments.connect([thread], true, () => busy)
  comments.start()
  const first = comments.getSnapshot().draft
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 9, 13)))
  assert.ok(comments.start())
  assert.equal(comments.getSnapshot().draft, first)
  assert.deepEqual([view.state.selection.anchor, view.state.selection.head], [8, 3])
  busy = false
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 9, 13)))
  assert.ok(comments.start())
  assert.notEqual(comments.getSnapshot().draft.id, first.id)
  assert.equal(comments.getSnapshot().draft.range.quote, "beta")
  comments.close()
  comments.connect([thread], false)
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 4)))
  assert.ok(comments.start())
  assert.equal(comments.getSnapshot().active, "a")
  comments.close()
  comments.connect([{ ...thread, resolved: true }], false)
  assert.equal(comments.start(), false)
  mounted.destroy()
})

test("public activation preserves an unfinished draft and restores its mapped backward selection", async () => {
  const { comments, view, mounted, doc } = await mount()
  const thread = { id: "other", range: commentRange(doc, 9, 13), resolved: false, comments: [] }
  comments.connect([thread], true, () => true)
  comments.start()
  view.dispatch(view.state.tr.insertText("!", 3))
  view.dispatch(view.state.tr.insertText("?", 9))
  const draft = comments.getSnapshot().draft
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 10, 14)))
  comments.activate("other")
  assert.equal(comments.getSnapshot().draft, draft)
  assert.equal(comments.getSnapshot().active, null)
  assert.deepEqual([view.state.selection.anchor, view.state.selection.head], [9, 4])
  mounted.destroy()
})

test("fallback comment keys reject repeats, AltGraph, other platforms and IME events", async () => {
  const { comments, view, mounted, plugin } = await mount()
  comments.connect([], true)
  const apple = /mac|iphone|ipad|ipod/i.test(navigator.platform)
  const shortcut = { code: "KeyM", key: "m", altKey: true, metaKey: apple, ctrlKey: !apple, preventDefault() {} }
  const press = overrides => plugin.props.handleDOMEvents.keydown(view, { ...shortcut, ...overrides })
  for (const overrides of [{ repeat: true }, { getModifierState: key => key === "AltGraph" },
    { metaKey: !apple, ctrlKey: apple }, { ctrlKey: true, metaKey: true }, { defaultPrevented: true },
    { isComposing: true }, { keyCode: 229 }]) assert.equal(press(overrides), false)
  assert.equal(press({}), true)
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    assert.equal(plugin.props.handleKeyDown(view, { key: "Escape", ...ime }), false)
  }
  assert.ok(comments.getSnapshot().draft)
  mounted.destroy()
})

test("disconnect during composition clears drafts and old highlights before reconnecting", async () => {
  const { comments, view, mounted, doc } = await mount()
  const thread = { id: "a", range: commentRange(doc, 3, 8), resolved: false, comments: [] }
  view.dom = new EventTarget()
  for (const reconnect of [false, true]) {
    comments.connect([thread], true)
    comments.start()
    const previous = view.state
    view.composing = true
    comments.disconnect()
    if (reconnect) comments.connect([{ ...thread, id: "b" }], false)
    assert.equal(view.state, previous)
    view.composing = false
    view.dom.dispatchEvent(new Event("compositionend"))
    await new Promise(done => setTimeout(done, 100))
    assert.equal(comments.getSnapshot().draft, null)
    assert.deepEqual([...comments.getSnapshot().anchors.keys()], reconnect ? ["b"] : [])
    assert.equal(comments.getSnapshot().decorations.find().length, reconnect ? 1 : 0)
  }
  mounted.destroy()
})

test("the extension keeps live anchors across host refreshes, restores a mapped selection and leaves undo alone", async () => {
  const { comments, view, mounted, doc } = await mount()
  const thread = { id: "a", range: commentRange(doc, 3, 8), resolved: false, comments: [] }
  comments.connect([thread], false)
  assert.equal(comments.start(), false)
  assert.equal(comments.activate("a"), true)
  comments.close()
  comments.connect([thread], true)
  view.composing = true
  assert.equal(comments.start(), false)
  view.composing = false
  assert.equal(comments.start(), true)
  assert.equal(undoDepth(view.state), 0)
  assert.equal(view.state.doc, doc)
  assert.equal(comments.getSnapshot().decorations.find().length, 2)
  view.dispatch(view.state.tr.insertText("🙂", 3))
  comments.connect([structuredClone(thread)], true)
  assert.equal(comments.getSnapshot().anchors.get("a").from, 5)
  assert.equal(comments.getSnapshot().draft.range.start.offset, 2)
  comments.close()
  assert.equal(view.state.selection.anchor, 10)
  assert.equal(undoDepth(view.state), 1)
  undo(view.state, tr => view.dispatch(tr))
  assert.ok(view.state.doc.eq(doc))
  assert.equal(comments.getSnapshot().anchors.get("a").from, 3)
  comments.connect([{ ...thread, resolved: true }], true)
  assert.equal(comments.getSnapshot().decorations.find().length, 0)
  comments.disconnect()
  assert.equal(comments.getSnapshot().anchors.size, 0)
  mounted.destroy()
  assert.equal(comments.start(), false)
})

test("a host sheet renders long plain text, mentions, assistant states and safe suggestion controls without a DOM", async () => {
  const { createElement } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { NoteCommentCard } = await import("@phil8-li/open-note-editor/comments")
  const author = { id: "helper", name: "林".repeat(120), kind: "assistant" }
  const entry = { author, createdAt: "2026-02-05T18:00:00Z", body: "" }
  const long = "文".repeat(4000)
  const thread = { id: "t", range: { start: point(0), end: point(2), quote: "旧文" }, resolved: false, comments: [
    { ...entry, id: "1", state: "working" },
    { ...entry, id: "2", state: "failed" },
    { ...entry, id: "3", body: "@林 <b>" + long, mentions: [{ start: 0, end: 2, id: "helper" }], suggestion: { text: "修改" } },
  ] }
  const noop = () => {}
  const render = props => renderToStaticMarkup(createElement(NoteCommentCard, {
    thread, status: "changed", mentions: [], create: noop, reply: noop, stop: noop, retry: noop, applySuggestion: noop,
    capabilities: { comment: true, applySuggestion: true }, labels: { reply: "Respond" }, ...props,
  }))
  const html = render()
  for (const text of [long, "旧文", "修改", "&lt;b&gt;", "Stop", "Try again", "The original text changed",
    'class="one-comment-mention">@林', 'aria-live="polite"', 'placeholder="Respond"']) assert.ok(html.includes(text))
  assert.match(html, /<button[^>]*disabled[^>]*>Replace/)
  assert.doesNotMatch(render({ capabilities: {} }), /textarea|>Stop|>Replace|>Try again/)
  assert.match(render({ active: false, status: "detached" }), /Detached.*Show more/s)
})

test("null authors, reply placeholders, assistant states and failure reasons are translatable", async () => {
  const { createElement } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { NoteCommentCard } = await import("@phil8-li/open-note-editor/comments")
  const comments = ["sending", "working", "failed", "stopped", "idle"].map(state => ({
    id: state, state, createdAt: "", author: null, body: "", reason: state === "failed" ? "Hors ligne" : undefined,
  }))
  const html = renderToStaticMarkup(createElement(NoteCommentCard, {
    thread: { id: "t", comments, resolved: false }, status: "attached", mentions: [], retry() {},
    capabilities: { comment: true }, labels: {
      deletedAccount: "Compte supprimé", reply: "Répondre à {name}", stopped: "Arrêté", askAgain: "Redemander",
    },
  }))
  for (const text of ["Sending…", "Working…", "Hors ligne", "Arrêté", "Redemander", 'placeholder="Répondre à Compte supprimé"'])
    assert.ok(html.includes(text), text)
  assert.equal(html.match(/>Redemander</g)?.length, 2)
})

test("the card has one focus-visible selector and highlights pair foreground with background", async () => {
  const { readFile } = await import("node:fs/promises")
  const css = await readFile(new URL("../src/comments.css", import.meta.url), "utf8")
  assert.equal(css.match(/\.one-comment-card:focus-visible/g)?.length, 1)
  const highlights = css.match(/\.one-comment-highlight[^{}]*\{[^{}]*background-color:[^{}]*\}/g)
  assert.ok(highlights.length)
  for (const rule of highlights) assert.match(rule, /\scolor:\s*var\(--one-ink,/)
})

test("neither editor entry bundles comments", async () => {
  const { build } = await import("esbuild")
  for (const entry of ["index", "react"]) {
    const { metafile } = await build({ entryPoints: ["dist/" + entry + ".js"], packages: "external",
      bundle: true, format: "esm", write: false, metafile: true })
    assert.deepEqual(Object.keys(metafile.inputs).filter(name => /dist\/comment/.test(name)), [])
  }
})
