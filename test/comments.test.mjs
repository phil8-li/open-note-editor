import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { createNoteAuthority, nextNoteBatch, noteSyncPlugin, receiveNoteBatches } from "../dist/sync.js"
import { EditorState, TextSelection } from "@tiptap/pm/state"
import { closeHistory, history, redo, undo, undoDepth } from "@tiptap/pm/history"
import { random } from "./sync-rounds.mjs"
import { openNote, noteBlocks, applyNoteOperations } from "../dist/engine/index.js"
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
  assert.ok(undo(state, apply))
  assert.deepEqual(anchor, original)
  apply(state.tr.delete(3, 8))
  apply(state.tr.insertText("X", 3))
  apply(state.tr.delete(3, 4))
  apply(state.tr.insertText("abcde", 3))
  assert.equal(anchor.status, "changed")

  // A later copy can land at the exact old offsets as a result of deletion.
  state = note("abcdefgcde")
  anchor = locateComment(state.doc, commentRange(state.doc, 5, 8))
  apply(state.tr.delete(3, 8))
  assert.equal(anchor.status, "changed")
  apply(state.tr.insertText("!", 8).setMeta("addToHistory", false))
  assert.equal(anchor.status, "changed")
  assert.ok(undo(state, apply))
  assert.equal(anchor.status, "changed", "undo did not restore the whole block or mapped quote")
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
  const saved = JSON.parse(JSON.stringify(comments.getSnapshot().anchors.get("a").range))
  const reopened = locateComment(view.state.doc, saved)
  assert.equal(reopened.status, "changed")
  const { createElement } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { NoteCommentCard } = await import("@phil8-li/open-note-editor/comments")
  assert.match(renderToStaticMarkup(createElement(NoteCommentCard, {
    thread: { id: "a", range: saved, comments: [{ id: "1", createdAt: "", body: "", suggestion: { text: "dog" } }] },
    status: reopened.status, capabilities: { applySuggestion: true }, applySuggestion() {},
  })), /<button[^>]*disabled[^>]*>Replace/)
  assert.ok(undo(view.state, tr => view.dispatch(tr)))
  check("attached")
  mounted.destroy()
})

test("undo restores a thread and draft when deletion crosses either edge of the quote", async () => {
  const { createElement } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { NoteCommentCard } = await import("@phil8-li/open-note-editor/comments")
  for (const [left, right] of [[5, 8], [9, 12]]) {
    const { comments, view, doc, mounted } = await mount(note("one two three").doc)
    const range = commentRange(doc, 7, 10)
    const thread = { id: "a", range, resolved: false, comments: [
      { id: "1", author: null, createdAt: "", body: "", suggestion: { text: "second" } },
    ] }
    comments.connect([thread], true)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 7, 10)))
    assert.ok(comments.start())
    function check(status) {
      const { draft, anchors, decorations } = comments.getSnapshot()
      const anchor = anchors.get("a")
      for (const item of [anchor, draft]) {
        assert.equal(item.status, status)
        assert.deepEqual(item.range, range)
      }
      assert.deepEqual(decorations.find().map(d => [d.from, d.to]), status === "attached" ? [[7, 10], [7, 10]] : [])
      const html = renderToStaticMarkup(createElement(NoteCommentCard, {
        thread, status: anchor.status, capabilities: { applySuggestion: true }, applySuggestion() {},
      }))
      assert.equal(/<button[^>]*disabled[^>]*>Replace/.test(html), status === "changed")
    }
    view.dispatch(view.state.tr.delete(left, right))
    check("changed")
    assert.ok(undo(view.state, tr => view.dispatch(tr)))
    check("attached")
    mounted.destroy()
  }
})

test("a fully deleted quote retains both endpoints through undo", () => {
  for (const [from, to, left, right] of [[9, 13, 9, 13], [5, 8, 5, 8], [5, 8, 3, 13]]) {
    let state = note("alpha beta")
    const range = commentRange(state.doc, from, to)
    let anchor = locateComment(state.doc, range)
    const apply = tr => { anchor = mapComment(anchor, tr); state = state.apply(tr) }
    apply(state.tr.delete(left, right))
    assert.equal(anchor.status, "changed")
    assert.deepEqual(anchor.range, range)
    assert.equal(locateComment(state.doc, anchor.range).status, "changed")
    assert.ok(undo(state, apply))
    assert.deepEqual(anchor, { status: "attached", range, from, to })
  }
})

test("load requires exact offsets, endpoint text, unique ids and the complete quote", () => {
  const { doc } = note("猫 abc 猫", "狗")
  const range = commentRange(note("猫 ab 猫").doc, 8, 9)
  assert.equal(locateComment(doc, range).status, "changed")
  const precise = commentRange(note("猫 abc 猫").doc, 9, 10)
  assert.equal(locateComment(doc, precise).from, 9)
  assert.equal(locateComment(note("前猫 abc 猫").doc, precise).status, "changed")
  assert.equal(locateComment(note("猫 abc 猫 猫 abc 猫").doc, precise).status, "changed")
  assert.equal(locateComment(doc, { ...precise, quote: "狗" }).status, "changed")
  assert.equal(locateComment(doc, { ...precise, start: point(-1) }).status, "changed")
  assert.equal(locateComment(doc, { ...range, start: point(0, "gone") }).status, "detached")
  assert.equal(locateComment(doc, null).status, "detached")
  assert.equal(commentRange(doc, 3, 3), null)
  assert.equal(locateComment(doc, { ...range, end: point(0, "gone") }).status, "detached")
  const spanning = commentRange(doc, 9, 15)
  assert.equal(spanning.quote, "猫\n狗")
  assert.equal(locateComment(doc, spanning).status, "attached")
})

test("live anchors follow Chinese text, surrogate pairs, typing at boundaries, split, join, delete and undo", () => {
  let state = note("开🙂计划结尾", "计划")
  let anchor = locateComment(state.doc, commentRange(state.doc, 6, 8))
  const apply = tr => { anchor = mapComment(anchor, tr); state = state.apply(tr) }
  apply(state.tr.insertText("新", 6))
  apply(state.tr.insertText("字", anchor.to))
  assert.deepEqual(commentRange(state.doc, anchor.from, anchor.to).start, point(4))
  const { blockContainer, paragraph } = state.schema.nodes
  apply(state.tr.split(anchor.from, 2, [{ type: blockContainer, attrs: { id: "new" } }, { type: paragraph }]))
  assert.equal(commentRange(state.doc, anchor.from, anchor.to).start.blockId, "new")
  assert.equal(anchor.status, "attached")
  apply(state.tr.join(anchor.from - 2, 2))
  assert.deepEqual(commentRange(state.doc, anchor.from, anchor.to).start, point(4))
  apply(closeHistory(state.tr).split(anchor.from + 1, 2, [{ type: blockContainer, attrs: { id: "inside" } }, { type: paragraph }]))
  assert.equal(anchor.status, "changed")
  assert.ok(undo(state, apply))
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

async function mount(doc = note("alpha beta").doc, plugins = []) {
  const { createNoteComments } = await import("@phil8-li/open-note-editor/comments")
  const comments = createNoteComments()
  const [plugin] = comments.extension({}).prosemirrorPlugins
  const view = {
    editable: true, composing: false, focus() {},
    state: EditorState.create({ doc, selection: TextSelection.create(doc, Math.min(8, 3 + doc.firstChild.firstChild.firstChild.content.size), 3), plugins: [history(), plugin, ...plugins] }),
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
    range: commentRange(doc, 3 + 9 * i, 8 + 9 * i),
  }))
  function count(doc, apply, limit = 100) {
    let visits = 0
    const walk = doc.descendants
    doc.descendants = callback => walk.call(doc, (node, ...args) => {
      if (node.type.name === "blockContainer") visits++
      return callback(node, ...args)
    })
    try { apply() } finally { delete doc.descendants }
    assert.ok(visits <= limit, visits + " block visits")
  }
  count(doc, () => comments.connect(threads, true))
  const other = openNote(threads.map(t => ({ id: "new" + t.id, type: "paragraph", content: "new" }))).doc
  const prepend = view.state.tr.insert(1, other.firstChild.firstChild)
  count(prepend.doc, () => view.dispatch(prepend), 0)
  const remove = view.state.tr.replaceWith(0, view.state.doc.content.size, other.content)
  count(remove.doc, () => view.dispatch(remove))
  const insert = view.state.tr.insertText("x", 3)
  count(insert.doc, () => view.dispatch(insert), 0)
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
  assert.equal(comments.draftRange().start.offset, 2)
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
  const thread = { id: "t", range: commentRange(note("旧文").doc, 3, 5), resolved: false, comments: [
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
  const close = { onClose: noop, labels: { close: "Dismiss" } }
  for (const capabilities of [{}, { comment: true }]) {
    const card = render({ ...close, capabilities })
    assert.equal(card.match(/aria-label="Dismiss"/g)?.length, 1)
    assert.match(card, /class="one-comment-head".*?aria-label="Dismiss".*?one-comment-body/s)
  }
  assert.doesNotMatch(render({ ...close, active: false }), /aria-label="Dismiss"/)
  assert.match(render({ active: false, status: "detached" }), /Detached.*Show more/s)
  const drafts = new Map([["t", { body: "Come back" }]])
  assert.match(render({ active: false, drafts, labels: { draft: "Brouillon" } }), /Brouillon.*Come back/s)
  assert.match(render({ drafts, labels: { discard: "Supprimer" } }), /Come back.*aria-label="Supprimer"/s)
})

test("the standalone composer renders a controlled draft, assistant hint and pending state", async () => {
  const { createElement } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { NoteCommentComposer } = await import("@phil8-li/open-note-editor/comments")
  const person = { id: "a", kind: "assistant", name: "Lee" }
  const html = renderToStaticMarkup(createElement(NoteCommentComposer, {
    draft: insertCommentMention({ body: "" }, 0, 0, person), mentions: [person],
    change() {}, send() {}, pending: true, labels: { comment: "Add a note" },
  }))
  assert.match(html, /<textarea[^>]*placeholder="Add a note"[^>]*readOnly[^>]*>@Lee /)
  assert.match(html, /aria-label="Send"[^>]*disabled/)
  assert.match(html, /The assistant will answer here/)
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

test("typing in 10,000 blocks with 500 highlights stays close to the editor alone", async t => {
  const doc = note(...Array(10000).fill("alpha beta")).doc
  const threads = Array.from({ length: 500 }, (_, i) => {
    const from = 3 + i * 20 * 14
    return { id: String(i), range: commentRange(doc, from, from + 5), resolved: false, comments: [] }
  })
  async function measure(withComments) {
    const { comments, view, mounted } = await mount(doc)
    if (withComments) comments.connect(threads, true)
    else view.state = EditorState.create({ doc, plugins: [history()] })
    const times = []
    const ui = comments.getSnapshot()?.ui
    for (let i = 0; i < 70; i++) {
      const start = performance.now()
      view.dispatch(view.state.tr.insertText("x", 70010))
      if (i >= 10) times.push(performance.now() - start)
    }
    if (withComments) {
      assert.equal(comments.getSnapshot().ui, ui)
      assert.equal(comments.getSnapshot().decorations.find().length, 500)
      assert.equal(comments.getSnapshot().anchors.get("499").from, 3 + 499 * 280 + 70)
    }
    mounted.destroy()
    return times.sort((a, b) => a - b)[56]
  }
  const plain = await measure(false), tracked = await measure(true)
  t.diagnostic(`typing p95: plain ${plain.toFixed(2)} ms, comments ${tracked.toFixed(2)} ms`)
  assert.ok(tracked < plain + 12)
})

test("version 1 fingerprints UTF-8 inline text of just the endpoints", t => {
  const digest = text => createHash("sha256").update(text).digest("hex").slice(0, 32)
  const quote = "文".repeat(3000), text = "🙂" + quote
  const { doc } = note(text)
  const reads = t.mock.method(doc.nodeAt(2), "textBetween")
  assert.deepEqual(commentRange(doc, 5, 5 + quote.length), {
    version: 1, start: point(2), end: point(3002), quote, fingerprint: digest(text),
  })
  assert.equal(locateComment(doc, commentRange(doc, 5, 6)).from, 5)
  assert.equal(reads.mock.callCount(), 1, "one fingerprint per immutable block")
  assert.equal(locateComment(doc, { version: 2 }).status, "changed")
  const rich = note(["A\nB", { type: "synthetic" }]).doc
  const inline = commentRange(rich, 3, 7)
  assert.equal(inline.quote, "A\nB\ufffc")
  assert.equal(inline.fingerprint, digest(inline.quote))
  const multi = commentRange(note("a", "b", "c").doc, 3, 14)
  assert.equal(multi.fingerprint, digest("a\nc"))
  assert.equal(locateComment(note("a", "z", "c").doc, multi).status, "changed")
  assert.equal(locateComment(note("a", "b", "cd").doc, multi).status, "changed")
})

test("late comments never pick an earlier cat, and saving keeps the live occurrence", async () => {
  const { doc, view, comments, mounted } = await mount(note("cat / cat").doc)
  const range = commentRange(doc, 9, 12)
  const thread = { id: "live", range, comments: [], resolved: true }
  comments.connect([thread], true)
  view.dispatch(view.state.tr.insertText("cat / dog / ", 3))
  const late = { ...thread, id: "late" }
  comments.connect([thread, late], true)
  const anchors = () => comments.getSnapshot().anchors
  assert.equal(anchors().get("late").status, "changed")
  assert.equal(anchors().get("live").from, 21)
  assert.equal(locateComment(view.state.doc, range).status, "changed")
  const [saved] = comments.savedRanges(view.state.doc)
  assert.equal(saved.range.start.offset, 18)
  assert.equal(locateComment(view.state.doc, saved.range).from, 21)
  assert.deepEqual(comments.savedRanges(doc), [])
  for (const incoming of [saved.range, range, commentRange(view.state.doc, 9, 12)]) {
    comments.connect([{ ...thread, range: incoming }], true)
    assert.equal(anchors().get("live").from, 21)
    assert.equal(comments.savedRanges(view.state.doc).length, incoming === saved.range ? 0 : 1)
  }
  for (let i = 0; i < 20; i++) {
    view.dispatch(view.state.tr.insertText("x", 3))
    view.dispatch(view.state.tr.insertText("!", anchors().get("live").to))
  }
  const snapshot = openNote(noteBlocks(view.state.doc)).doc
  const [latest] = comments.savedRanges(view.state.doc)
  mounted.destroy()
  const fresh = await mount(snapshot)
  fresh.comments.connect([{ ...thread, ...latest }, late], true)
  assert.equal(fresh.comments.getSnapshot().anchors.get("live").from, 41)
  assert.equal(fresh.comments.getSnapshot().anchors.get("late").status, "changed")
  fresh.mounted.destroy()
})

test("a deleted block stays detached across id reuse, save and reload, unless undone", async () => {
  for (const text of ["cat NEW", "cat"]) {
    const { doc, view, comments, mounted } = await mount(note("cat", "tail").doc)
    const range = commentRange(doc, 3, 6), thread = { id: "a", range, resolved: false, comments: [] }
    comments.connect([thread], true)
    comments.start()
    comments.drafts.set("new", { body: "review", range })
    const dispatch = tr => view.dispatch(tr)
    const status = () => comments.getSnapshot().anchors.get("a").status
    dispatch(view.state.tr.delete(1, 8))
    assert.equal(status(), "detached")
    assert.ok(undo(view.state, dispatch))
    assert.equal(status(), "attached")
    assert.deepEqual(comments.savedRanges(view.state.doc), [])
    assert.ok(redo(view.state, dispatch))
    const [saved] = comments.savedRanges(view.state.doc)
    assert.deepEqual(saved, { id: "a", range: { ...range, detached: true } })
    comments.connect([{ ...thread, ...saved }], true)
    assert.ok(undo(view.state, dispatch))
    assert.equal(status(), "attached")
    assert.deepEqual(comments.savedRanges(view.state.doc), [{ id: "a", range }])
    comments.connect([thread], true)
    assert.ok(redo(view.state, dispatch))
    dispatch(closeHistory(view.state.tr).insert(1, note(text).doc.firstChild.firstChild))
    dispatch(closeHistory(view.state.tr).insertText("!", 6))
    assert.ok(undo(view.state, dispatch))
    assert.equal(status(), "detached", "undoing typing on a reused id cannot restore a deleted block")
    dispatch(closeHistory(view.state.tr).delete(1, 1 + view.state.doc.firstChild.firstChild.nodeSize))
    assert.ok(undo(view.state, dispatch))
    assert.equal(status(), "detached", "undoing a second deletion restores only the replacement")
    assert.ok(undo(view.state, dispatch))
    assert.equal(status(), "detached")
    assert.ok(undo(view.state, dispatch))
    assert.equal(status(), "attached")
    assert.ok(redo(view.state, dispatch))
    assert.ok(redo(view.state, dispatch))
    assert.equal(status(), "detached")
    assert.deepEqual(comments.savedRanges(view.state.doc), [saved])
    assert.equal(locateComment(view.state.doc, saved.range).status, "detached")
    assert.equal(locateComment(view.state.doc, comments.drafts.get("new").range).status, "detached")
    comments.disconnect()
    comments.connect([{ ...thread, ...saved }], true)
    assert.equal(status(), "detached")
    assert.equal(comments.getSnapshot().parked.status, "detached")
    assert.deepEqual(comments.savedRanges(view.state.doc), [])
    mounted.destroy()
  }
})

test("a move with a prefix, reused ids and duplicate ids never redirect a comment", async () => {
  const { doc, view, comments, mounted } = await mount(note("cat / cat", "tail").doc)
  const range = commentRange(doc, 9, 12)
  const first = doc.firstChild.firstChild
  const original = locateComment(doc, range)
  assert.equal(mapComment(original, view.state.tr.delete(9, 12).insertText("cat", 9)).status, "attached")
  assert.equal(mapComment(original, view.state.tr.insertText("cat / cat", 3, 12)).status, "attached")
  const move = view.state.tr.insertText("cat / ", 3)
  const block = move.doc.firstChild.firstChild
  move.delete(1, 1 + block.nodeSize)
  move.insert(move.doc.content.size - 1, block)
  assert.equal(mapComment(original, move).status, "changed")
  for (const rename of [view.state.tr.setNodeAttribute(1, "id", "new"), view.state.tr.setNodeMarkup(1, null, { id: "new" })]) {
    assert.equal(mapComment(original, rename).status, "detached")
  }
  const duplicate = view.state.tr.setNodeAttribute(1 + first.nodeSize, "id", "0")
  assert.equal(mapComment(original, duplicate).status, "changed")
  const unchanged = view.state.tr.delete(1, 1 + first.nodeSize)
  unchanged.insert(unchanged.doc.content.size - 1, first)
  assert.equal(mapComment(original, unchanged).status, "attached")
  assert.equal(mapComment(original, view.state.tr.replaceWith(1, 1 + first.nodeSize, first)).from, 9)
  comments.connect([{ id: "a", range, resolved: false, comments: [] }], true)
  const status = () => comments.getSnapshot().anchors.get("a").status
  view.dispatch(duplicate)
  assert.equal(status(), "changed")
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 9, 12)))
  assert.ok(comments.start())
  assert.equal(comments.getSnapshot().draft.status, "changed")
  assert.ok(undo(view.state, tr => view.dispatch(tr)))
  assert.equal(status(), "attached")
  mounted.destroy()
})

test("an unfinished comment maps while closed, switches threads and survives a note remount", async () => {
  const { comments, view, mounted, doc } = await mount()
  const store = new Map()
  const thread = { id: "other", range: commentRange(doc, 9, 13), resolved: false, comments: [] }
  comments.connect([thread], true, undefined, undefined, store)
  comments.start()
  store.set("new", { body: "keep", range: comments.draftRange() })
  comments.activate("other")
  assert.equal(comments.getSnapshot().active, "other")
  assert.equal(comments.getSnapshot().parked.range.quote, "alpha")
  view.dispatch(view.state.tr.insertText("pre ", 3))
  comments.disconnect()
  assert.equal(store.get("new").range.start.offset, 4)
  comments.connect([], true, undefined, undefined, new Map())
  assert.equal(comments.getSnapshot().parked, null)
  comments.disconnect()
  comments.connect([thread], true, undefined, undefined, store)
  assert.ok(comments.resumeDraft())
  assert.equal(comments.getSnapshot().draft.from, 7)
  assert.equal(store.get("new").body, "keep")
  store.delete("new")
  comments.discard(comments.getSnapshot().draft.id)
  assert.equal(comments.getSnapshot().parked, null)
  mounted.destroy()
})

test("ranges and a replacement document can arrive in either order", async () => {
  for (const first of [true, false]) {
    const { doc, comments, view, mounted } = await mount(note("cat / cat").doc)
    const other = note("cat / dog / cat / cat").doc
    const old = { id: "a", range: commentRange(doc, 9, 12), resolved: false, comments: [] }
    const next = { ...old, range: commentRange(other, 21, 24) }
    comments.connect([old], true, undefined, "a")
    const refresh = () => comments.connect([next, { ...next, id: "b" }], true, undefined, "b")
    if (first) refresh()
    view.dispatch(view.state.tr.replaceWith(0, doc.content.size, other.content))
    if (!first) refresh()
    assert.deepEqual([...comments.getSnapshot().anchors.values()].map(a => a.from), [21, 21])
    assert.deepEqual(comments.savedRanges(view.state.doc), [])
    mounted.destroy()
  }
})

test("a revision retries an unlocated range but cannot restore retyped words", async () => {
  const { comments, view, mounted } = await mount(note("dog / cat").doc)
  const range = commentRange(note("cat / cat").doc, 9, 12)
  const threads = [{ id: "a", range, resolved: false, comments: [] }]
  const refresh = revision => comments.connect(threads, true, undefined, revision)
  const status = () => comments.getSnapshot().anchors.get("a").status
  refresh("first")
  view.dispatch(view.state.tr.insertText("cat", 3, 6))
  refresh("first")
  assert.equal(status(), "changed")
  refresh("second")
  assert.equal(status(), "attached")
  view.dispatch(view.state.tr.insertText("dog", 9, 12))
  view.dispatch(view.state.tr.insertText("cat", 9, 12))
  refresh("third")
  assert.equal(status(), "changed")
  assert.deepEqual(comments.savedRanges(view.state.doc), [])
  mounted.destroy()
})

test("only history can recover local edits, including collaboration and sync undo", () => {
  const { doc } = note("cat / cat", "tail")
  const range = commentRange(doc, 9, 12)
  for (const block of [false, true]) {
    let state = EditorState.create({ doc, plugins: [history(), noteSyncPlugin({ clientId: "test", version: 0 })] })
    let anchor = locateComment(doc, range)
    const apply = tr => { anchor = mapComment(anchor, tr); state = state.apply(tr) }
    apply(block ? state.tr.delete(1, 14) : state.tr.insertText("dog", 9, 12))
    const status = block ? "detached" : "changed"
    assert.equal(anchor.status, status)
    for (const isUndoRedoOperation of [false, true]) {
      const tr = state.tr.replaceWith(0, state.doc.content.size, doc.content)
        .setMeta("y-sync$", { isChangeOrigin: true, isUndoRedoOperation })
      assert.equal(mapComment(anchor, tr).status, isUndoRedoOperation ? "attached" : status)
    }
    if (block) {
      const copy = note("cat / cat", "tail").doc
      const restore = state.tr.replaceWith(0, state.doc.content.size, copy.content)
        .setMeta("y-sync$", { isChangeOrigin: true, isUndoRedoOperation: true })
      assert.equal(mapComment(anchor, restore).status, "attached")
      const reused = state.apply(state.tr.replaceWith(0, state.doc.content.size, copy.content))
      const unrelated = reused.tr.replaceWith(0, reused.doc.content.size, doc.content)
        .setMeta("y-sync$", { isChangeOrigin: true, isUndoRedoOperation: true })
      assert.equal(mapComment(anchor, unrelated).status, "detached")
    }
    assert.ok(undo(state, apply))
    assert.equal(anchor.from, 9)
    assert.ok(redo(state, apply))
    assert.equal(anchor.status, status)
  }
})

test("turning commented paragraphs into headings keeps every comment and its whole highlight", async () => {
  const { localHeadingPlan, noteFormatSources, createNoteFormatTransaction, createScopedNoteFormatTransaction } = await import("../dist/core.js")
  const source = note("One:", "Two:", "Body text is longer.").doc
  const sources = noteFormatSources(source), plan = localHeadingPlan(sources)
  assert.deepEqual(plan.blocks.map(block => block.id), ["0", "1"])
  const whole = { blocks: sources.map(({ id, text, kind }) => plan.blocks.find(block => block.id === id) ?? { id, segments: [{ text, kind }] }) }
  const heading = (content, id = "0") => openNote([{ id, type: "heading", props: { level: 2 }, content }]).doc.firstChild.firstChild
  const at = []
  source.descendants((node, pos) => { if (node.isText) at.push(pos) })
  const ranges = [[at[0], at[0] + 3], [at[0], at[0] + 4], [at[0], at[1] + 4], [at[1], at[2] + 4], [at[0] + 1, at[2] + 4]]
  for (const build of [
    state => createScopedNoteFormatTransaction(state, source, ["0", "1"], plan).transaction,
    state => createNoteFormatTransaction(state, source, whole),
    state => applyNoteOperations(state, [{ type: "replace", id: "0", blocks: [{ id: "0", type: "heading", props: { level: 2 }, content: "One:" }] }]).transaction,
  ]) for (const [from, to] of ranges) {
    const { view, comments, mounted } = await mount(source)
    comments.connect([{ id: "a", range: commentRange(source, from, to), resolved: false, comments: [] }], true)
    const check = () => {
      const { anchors, decorations } = comments.getSnapshot(), { status, from: a, to: b } = anchors.get("a")
      assert.deepEqual([status, a, b, decorations.find().map(d => [d.from, d.to])], ["attached", from, to, [[from, to]]])
    }
    check()
    view.dispatch(build(view.state))
    assert.equal(view.state.doc.firstChild.firstChild.firstChild.type.name, "heading")
    check()
    assert.equal(undoDepth(view.state), 1)
    assert.ok(undo(view.state, tr => view.dispatch(tr)))
    assert.ok(view.state.doc.eq(source))
    check()
    assert.ok(redo(view.state, tr => view.dispatch(tr)))
    check()
    mounted.destroy()
  }
  // The words, their marks and the id must be the same, and an earlier deletion is not forgotten.
  const state = EditorState.create({ doc: source }), size = source.firstChild.firstChild.nodeSize
  const located = locateComment(source, commentRange(source, at[0], at[0] + 3))
  const replaced = node => mapComment(located, state.tr.replaceWith(1, 1 + size, node)).status
  assert.equal(replaced(heading("One!")), "changed")
  assert.equal(replaced(heading([{ type: "text", text: "One:", styles: { bold: true } }])), "changed")
  assert.equal(replaced(heading("One:", "new")), "detached")
  const remove = state.tr.delete(1, 1 + size), gone = mapComment(located, remove)
  assert.equal(mapComment(gone, state.apply(remove).tr.insert(1, heading("One:"))).status, "detached")
})

test("saved ranges follow a split, join, move, list conversion and both ends of a quote", async () => {
  const { doc, comments, view, mounted } = await mount(note("one cat", "two tail", "last").doc)
  const threads = [10, 17].map((to, i) => ({ id: String(i), range: commentRange(doc, 7, to), resolved: false, comments: [] }))
  comments.connect(threads, true)
  function edit(tr, start, count) {
    view.dispatch(tr)
    const changes = comments.savedRanges(view.state.doc)
    assert.equal(changes.length, count)
    for (const { id, range } of changes) threads[id] = { ...threads[id], range }
    const fresh = openNote(noteBlocks(view.state.doc)).doc
    for (const { id, range } of threads) {
      const a = locateComment(fresh, range)
      assert.equal(a.status, "attached")
      assert.deepEqual(range.start, start)
      assert.equal(a.from, comments.getSnapshot().anchors.get(id).from)
    }
    comments.connect(threads, true)
    assert.deepEqual(comments.savedRanges(view.state.doc), [])
  }
  const { blockContainer, paragraph, numberedListItem } = view.state.schema.nodes
  edit(view.state.tr.split(7, 2, [{ type: blockContainer, attrs: { id: "new" } }, { type: paragraph }]), point(0, "new"), 2)
  edit(view.state.tr.join(9, 2), point(4), 2)
  edit(view.state.tr.setNodeMarkup(2, numberedListItem), point(4), 0)
  edit(view.state.tr.insertText("!", 20), point(4), 1)
  const tr = view.state.tr, last = tr.doc.firstChild.lastChild
  edit(tr.delete(tr.doc.content.size - last.nodeSize - 1, tr.doc.content.size - 1).insert(1, last), point(4), 0)
  mounted.destroy()
})

test("random saves and fresh editors keep the selected character identities among repeated words", async () => {
  const next = random(1234)
  const chars = text => [...text].map(letter => ({ letter }))
  let followed = 0, changed = 0
  for (let round = 0; round < 24; round++) {
    const model = chars("cat / cat / cat"), target = model.slice(6, 9)
    let editor = await mount(note("cat / cat / cat").doc)
    let thread = { id: "a", range: commentRange(editor.doc, 9, 12), resolved: false, comments: [] }
    editor.comments.connect([thread], true)
    for (let i = 0; i < 15; i++) {
      const { comments, view, mounted } = editor
      const at = Math.floor(next() * (model.length + 1))
      const remove = next() < 0.4 ? Math.min(model.length - at, 1 + Math.floor(next() * 5)) : 0
      const insert = remove ? "" : next() < 0.5 ? "cat / " : "dog"
      model.splice(at, remove, ...chars(insert))
      view.dispatch(view.state.tr.insertText(insert, 3 + at, 3 + at + remove))
      const snapshot = noteBlocks(view.state.doc)
      const [update] = comments.savedRanges(view.state.doc)
      const offset = model.indexOf(target[0])
      const intact = target.every((c, j) => model[offset + j] === c)
      if (intact) {
        assert.equal(locateComment(view.state.doc, thread.range).status, "changed")
        assert.equal(update.range.start.offset, offset)
        thread = { ...thread, ...update }
        followed++
      } else {
        assert.equal(update, undefined)
        changed++
      }
      mounted.destroy()
      editor = await mount(openNote(snapshot).doc)
      editor.comments.connect([structuredClone(thread)], true)
      const anchor = editor.comments.getSnapshot().anchors.get("a")
      assert.equal(anchor.status, intact ? "attached" : "changed")
      if (!intact) break
      assert.equal(anchor.from, offset + 3)
    }
    editor.mounted.destroy()
  }
  assert.ok(followed > 100 && changed > 0)
})

test("a late save acknowledgement cannot undo a subsequent deletion or lose its undo history", async () => {
  const { doc, view, comments, mounted } = await mount(note("cat", "tail").doc)
  const thread = { id: "a", range: commentRange(doc, 3, 6), resolved: false, comments: [] }
  comments.connect([thread], true)
  const dispatch = tr => view.dispatch(tr)
  dispatch(view.state.tr.insertText("!", 6))
  const [pending] = comments.savedRanges(view.state.doc)
  const block = view.state.doc.firstChild.firstChild
  dispatch(closeHistory(view.state.tr).delete(1, 1 + block.nodeSize))
  dispatch(closeHistory(view.state.tr).insert(1, block))
  comments.connect([{ ...thread, ...structuredClone(pending) }], true)
  const anchor = () => comments.getSnapshot().anchors.get("a")
  assert.equal(anchor().status, "detached")
  assert.deepEqual(comments.savedRanges(view.state.doc), [{ id: "a", range: { ...pending.range, detached: true } }])
  assert.ok(undo(view.state, dispatch))
  assert.equal(anchor().status, "detached")
  assert.ok(undo(view.state, dispatch))
  assert.equal(anchor().status, "attached")
  assert.deepEqual(comments.savedRanges(view.state.doc), [])
  mounted.destroy()
})

test("undo of unrelated typing cannot restore a manually retyped quote", () => {
  let state = note("cat tail")
  let anchor = locateComment(state.doc, commentRange(state.doc, 3, 6))
  const apply = tr => { anchor = mapComment(anchor, tr); state = state.apply(tr) }
  apply(state.tr.insertText("dog", 3, 6))
  apply(closeHistory(state.tr).insertText("cat", 3, 6))
  apply(closeHistory(state.tr).insertText("!", 11))
  assert.ok(undo(state, apply))
  assert.equal(anchor.status, "changed")
})

// One reader of one comment. `apply` maps the range the way the editor does.
function follow(doc, from, to, plugins = [history()]) {
  const reader = {
    range: commentRange(doc, from, to), state: EditorState.create({ doc, plugins }), version: 0,
    apply(tr) { reader.anchor = mapComment(reader.anchor, tr); reader.state = reader.state.apply(tr) },
    saved: () => commentRange(reader.state.doc, reader.anchor.from, reader.anchor.to),
  }
  reader.anchor = locateComment(doc, reader.range)
  return reader
}
const reopen = doc => openNote(JSON.parse(JSON.stringify(noteBlocks(doc)))).doc
function find(doc, match, nth = 0) {
  const at = []
  doc.descendants((node, pos) => {
    if (typeof match === "function") { if (match(node)) at.push(pos) }
    else if (node.isText) for (let i = -1; (i = node.text.indexOf(match, i + 1)) >= 0;) at.push(pos + i)
  })
  return at[nth]
}
const cut = (state, pos) => closeHistory(state.tr).delete(pos, pos + state.doc.nodeAt(pos).nodeSize)
const blockAt = id => node => node.attrs.id === id

test("comments in table cells and nested blocks move, reopen and recover like any other", () => {
  const cat = id => ({ id, type: "paragraph", content: "cat / cat" })
  const { doc } = openNote([
    { ...cat("a"), children: [{ ...cat("b"), children: [cat("c")] }] },
    { id: "t", type: "table", content: { type: "tableContent", rows: [{ cells: ["cat", "cat"] }, { cells: ["dog", "cat"] }] } },
    cat("z"),
  ])
  for (const [nth, blockId, part] of [[3, "b", "blockContainer"], [7, "t", "tableRow"]]) {
    const at = find(doc, "cat", nth), reader = follow(doc, at, at + 3), { apply } = reader
    assert.equal(reader.range.start.blockId, blockId)
    assert.equal(reader.anchor.from, at)
    apply(reader.state.tr.insertText("Added first ", at))
    assert.equal(reader.saved().start.offset, reader.range.start.offset + 12)
    apply(reader.state.tr.insertText("up ", find(reader.state.doc, "cat")))
    const saved = reader.saved(), { from } = reader.anchor
    assert.deepEqual(locateComment(reopen(reader.state.doc), saved), { status: "attached", range: saved, from, to: from + 3 })
    const $at = reader.state.doc.resolve(from)
    let depth = $at.depth
    while ($at.node(depth).type.name !== part) depth--
    const node = $at.node(depth), pos = $at.before(depth)
    apply(cut(reader.state, pos))
    const lost = part === "tableRow" ? "changed" : "detached"
    assert.equal(reader.anchor.status, lost)
    apply(closeHistory(reader.state.tr).insert(pos, node))
    assert.equal(reader.anchor.status, lost, "the same content again is another copy")
    assert.ok(undo(reader.state, apply))
    assert.equal(reader.anchor.status, lost)
    assert.ok(undo(reader.state, apply))
    assert.deepEqual(reader.saved(), saved)
  }
  const across = follow(doc, find(doc, "cat", 7), find(doc, "cat", 8) + 2)
  assert.equal(across.range.quote, "cat\ndog\nca")
  assert.equal(across.anchor.status, "attached")
})

test("a comment across paragraphs needs its own undo after either end or the middle goes", () => {
  const { doc } = note("one cat", "middle", "cat two", "tail")
  for (const id of ["0", "1", "2"]) {
    const reader = follow(doc, find(doc, "cat"), find(doc, "cat", 1) + 3), { apply } = reader
    assert.equal(reader.range.quote, "cat\nmiddle\ncat")
    const pos = find(doc, blockAt(id)), block = doc.nodeAt(pos)
    apply(cut(reader.state, pos))
    apply(closeHistory(reader.state.tr).insert(pos, block))
    apply(closeHistory(reader.state.tr).insertText("!", find(reader.state.doc, "tail")))
    const status = id === "1" ? "changed" : "detached"
    for (let i = 0; i < 2; i++) {
      assert.equal(reader.anchor.status, status)
      assert.ok(undo(reader.state, apply))
    }
    assert.equal(reader.anchor.status, status)
    assert.ok(undo(reader.state, apply))
    assert.deepEqual(reader.saved(), reader.range)
  }
})

test("two peers keep one comment on emoji, combining marks and breaks, and never on a recreated block", async () => {
  const pull = async (peer, authority) => {
    const { batches, version } = await authority.pull(peer.version)
    peer.apply(receiveNoteBatches(peer.state, batches).transaction)
    peer.version = version
  }
  const sync = async (peer, authority) => {
    await pull(peer, authority)
    for (let batch; batch = nextNoteBatch(peer.state);) { await authority.push(batch); await pull(peer, authority) }
  }
  for (const quote of ["cat", "👩‍👩‍👧", "🏳️‍🌈", "e\u0301", "A\nB"]) {
    const text = `${quote} / ${quote} end`, { doc } = note(text, text, "tail"), from = 3 + text.lastIndexOf(quote)
    const authority = createNoteAuthority({ doc })
    const peers = ["a", "b"].map(clientId => follow(doc, from, from + quote.length, [history(), noteSyncPlugin({ clientId, version: 0 })]))
    const [a, b] = peers
    b.apply(b.state.tr.insertText("0123456789, ", 3))
    await sync(b, authority)
    await sync(a, authority)
    assert.equal(a.saved().start.offset, a.range.start.offset + 12)
    assert.equal(undoDepth(a.state), 0)
    for (let i = 0; i < 6; i++) {
      // Both type before they sync, so the second one rebases an unsent edit in the same block.
      const [first, second] = i % 2 ? [a, b] : [b, a]
      first.apply(closeHistory(first.state.tr).insertText(quote + " ", 3))
      second.apply(closeHistory(second.state.tr).insertText("+", second.anchor.to))
      for (const peer of [first, second, first]) await sync(peer, authority)
      assert.deepEqual(a.saved(), b.saved())
      assert.equal(a.saved().quote, quote)
      assert.equal(a.saved().start.offset, a.range.start.offset + 12 + (i + 1) * (quote.length + 1))
    }
    const fresh = reopen(a.state.doc), saved = JSON.parse(JSON.stringify(a.saved()))
    assert.equal(locateComment(fresh, saved).from, a.anchor.from)
    assert.equal(locateComment(fresh, a.range).status, "changed", "a stale range does not look for its words")
    const other = { ...saved, start: { ...saved.start, blockId: "1" }, end: { ...saved.end, blockId: "1" } }
    assert.equal(locateComment(fresh, other).status, "changed", "the same words in another block are not the quote")

    const block = b.state.doc.nodeAt(1)
    b.apply(cut(b.state, 1))
    await sync(b, authority)
    await sync(a, authority)
    b.apply(closeHistory(b.state.tr).insert(1, block))
    a.apply(closeHistory(a.state.tr).insertText("!", a.state.doc.content.size - 3))
    for (const peer of [b, a, b]) await sync(peer, authority)
    assert.ok(a.state.doc.eq(b.state.doc))
    assert.ok(undo(a.state, a.apply))
    await sync(a, authority)
    await sync(b, authority)
    assert.deepEqual(peers.map(peer => peer.anchor.status), ["detached", "detached"])
    assert.ok(undo(b.state, b.apply))
    assert.equal(b.anchor.status, "detached")
    assert.ok(undo(b.state, b.apply))
    assert.deepEqual(b.saved(), saved)
  }
})

test("a deletion and the same block again in one pull look like a move, but other text or another id does not", async () => {
  const { doc } = note("cat / cat", "tail"), range = commentRange(doc, 9, 12)
  const thread = { id: "a", range, resolved: false, comments: [] }
  const same = doc.nodeAt(1)
  const kinds = [
    [same, "attached"], [note("cat / dog").doc.nodeAt(1), "changed"],
    [same.type.create({ ...same.attrs, id: "new" }, same.content), "detached"],
  ]
  for (const [block, together] of kinds) for (const separate of [false, true]) {
    const authority = createNoteAuthority({ doc })
    const writer = EditorState.create({ doc, plugins: [noteSyncPlugin({ clientId: "b", version: 0 })] })
    let state = writer.apply(cut(writer, 1))
    await authority.push(nextNoteBatch(state))
    state = state.apply(receiveNoteBatches(state, (await authority.pull(0)).batches).transaction)
    state = state.apply(state.tr.insert(1, block))
    await authority.push(nextNoteBatch(state))
    const { view, comments, mounted } = await mount(doc, [noteSyncPlugin({ clientId: "a", version: 0 })])
    comments.connect([thread], true)
    const { batches } = await authority.pull(0)
    assert.equal(batches.length, 2)
    for (const pulled of separate ? batches.map(batch => [batch]) : [batches]) {
      view.dispatch(receiveNoteBatches(view.state, pulled).transaction)
    }
    const status = () => comments.getSnapshot().anchors.get("a").status
    assert.equal(status(), separate ? "detached" : together)
    // The writer saved the detachment. A reader that took the pull for a move saves the range again.
    comments.connect([{ ...thread, range: { ...range, detached: true } }], true)
    const move = !separate && together === "attached"
    assert.equal(status(), move ? "attached" : "detached")
    assert.deepEqual(comments.savedRanges(view.state.doc), move ? [{ id: "a", range }] : [])
    mounted.destroy()
  }
})
