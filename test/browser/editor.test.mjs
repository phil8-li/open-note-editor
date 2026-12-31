// The mounted editor in a real browser: the wiring between the engine, the window, voice, formats and sync.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { after, afterEach, before, test } from "node:test"
import { openHost } from "./page.mjs"

let page
before(async () => { page = await openHost() })
after(() => page?.close())
afterEach(async () => assert.deepEqual(await page.run(() => host.errors.splice(0)), [], "the page reported an error"))

const known = { id: "a", type: "paragraph", content: "Keep me" }
const unknown = { id: "b", type: "chart", props: { series: [1, 2, 3] }, content: "Sales", dueDate: "2030-01-01" }

test("a note with a block that this build does not know opens at once and after a switch, and is saved as it was", async () => {
  await page.run(blocks => host.mount({ initialBlocks: blocks }), [known, unknown])
  for (const noteId of ["note", "other"]) {
    if (noteId === "other") await page.run((noteId, initialBlocks) => host.render({ noteId, initialBlocks }), noteId, [known, unknown])
    assert.match(await page.run(() => document.getElementById("root").innerText), /Keep me[^]*Unsupported block: chart/)
    await page.run(() => host.caret("a"))
    await page.type("!")
    const saved = await page.run(async () => { await host.pause(50); return { blocks: host.last.blocks, markdown: host.last.markdown } })
    assert.equal(saved.blocks[0].content[0].text, "Keep me!", noteId)
    assert.deepEqual(saved.blocks[1], { ...unknown, children: [] }, noteId)
    assert.match(saved.markdown, /Keep me!/)
  }
})

test("a reviewed format of a note with unknown content changes only the text that this build knows", async () => {
  const result = await page.run(async initialBlocks => {
    await host.mount({ initialBlocks, formatReviewMode: "dialog", requestFormat: host.bullets })
    await host.format.format(); await host.pause(300)
    const preview = document.querySelector("dialog[open]").innerText
    host.press("Apply format", document.querySelector("dialog")); await host.pause(700)
    return { preview, blocks: host.last.blocks }
  }, [known, unknown])
  assert.match(result.preview, /Keep me[^]*Unsupported block: chart/)
  assert.equal(result.blocks[0].type, "bulletListItem")
  assert.deepEqual(result.blocks[1], { ...unknown, children: [] })
})

test("a proposal accepted in the mounted editor is one undo step and lands once", async () => {
  const result = await page.run(async initialBlocks => {
    const { acceptNoteProposal, createNoteOperationLedger, createNoteProposal, extendNoteProposal, finishNoteProposal } = host.engine
    await host.mount({ initialBlocks, extensions: [{ key: "ledger", prosemirrorPlugins: [createNoteOperationLedger()] }] })
    const view = host.view(), texts = () => host.blocks().map(block => block.text).filter(Boolean)
    let proposal = createNoteProposal({ id: "plan", author: { kind: "agent", id: "helper" } })
    proposal = finishNoteProposal(extendNoteProposal(proposal, view.state.doc, [
      { type: "replaceText", id: "a", from: 0, to: 3, expect: "One", text: "First" },
      { type: "insert", place: { after: "b" }, blocks: [{ type: "paragraph", content: "Three." }] },
    ]))
    // The user edits another block before the review ends.
    view.dispatch(view.state.tr.insertText("!", host.at("b") + 6))
    const { transaction, conflicts } = acceptNoteProposal(view.state, proposal)
    view.dispatch(transaction)
    const accepted = texts(), again = acceptNoteProposal(view.state, proposal).transaction
    host.undo()
    return { conflicts, accepted, again, undone: texts() }
  }, [{ id: "a", type: "paragraph", content: "One." }, { id: "b", type: "paragraph", content: "Two." }])
  assert.deepEqual(result, { conflicts: [], accepted: ["First.", "Two.!", "Three."], again: null, undone: ["One.", "Two.!"] })
})

test("the switch to the raw transcript keeps a voice block that the user edited", async () => {
  const formattedBlocks = [{ id: "v1", type: "paragraph", text: "Ship on Friday." }, { id: "v2", type: "paragraph", text: "Tell the team." }]
  await page.run((formattedBlocks, record) => host.mount({
    initialBlocks: [{ id: "intro", type: "paragraph", content: "Intro" }, ...formattedBlocks.map(({ id, type, text }) => ({ id, type, content: text }))],
    initialVoiceRecords: [record],
    voice: { id: "test", label: "Test", startCapture: () => ({ stop() {}, abort() {} }), checkHealth: async () => ({ kind: "local-mlx", label: "Test" }) },
  }), formattedBlocks, {
    id: "record", createdAt: 1_700_000_000_000, rawTranscript: "um ship on friday tell the team", detectedLanguages: ["en"], isMixedLanguage: false,
    formattedBlocks, corrections: [], engine: "test", insertedBlockIds: ["v1", "v2"], formattedBlockIds: ["v1", "v2"], activeMode: "formatted",
  })
  await page.run(() => host.caret("v1"))
  await page.type(" Budget is approved.")
  const texts = () => page.run(() => host.blocks().map(block => block.text).filter(Boolean))
  const result = await page.run(async () => {
    for (let i = 0; i < 100 && !document.querySelector(".one-view-switch"); i++) await host.pause(50)
    host.press("Raw transcript"); await host.pause(300)
    host.press("Revert to raw"); await host.pause(300)
    return document.querySelector(".one-editor").innerText
  })
  assert.match(result, /You edited this text, so your version stays/)
  assert.deepEqual(await texts(), ["Intro", "Ship on Friday. Budget is approved.", "um ship on friday tell the team"])
  await page.run(() => host.undo())
  assert.deepEqual(await texts(), ["Intro", "Ship on Friday. Budget is approved.", "Tell the team."])
})

test("a reviewed format waits for the end of a composed word and keeps its plan", async () => {
  const busy = await page.run(async () => {
    await host.mount({ initialBlocks: [{ id: "a", type: "paragraph", content: "One." }], formatReviewMode: "dialog", requestFormat: host.bullets })
    await host.format.format(); await host.pause(300)
    host.view().dom.dispatchEvent(new CompositionEvent("compositionstart", { data: "n", bubbles: true }))
    const focus = document.activeElement
    host.press("Apply format", document.querySelector("dialog")); await host.pause(500)
    const dialog = document.querySelector("dialog[open]")
    return { composing: host.view().composing, kind: host.blocks()[0].type, focus: document.activeElement === focus, message: dialog?.querySelector("[role=alert]")?.textContent }
  })
  assert.deepEqual(busy, { composing: true, kind: "paragraph", focus: true, message: "Finish the current word, then format." })
  const applied = await page.run(async () => {
    host.view().dom.dispatchEvent(new CompositionEvent("compositionend", { data: "", bubbles: true })); await host.pause(100)
    host.press("Apply format", document.querySelector("dialog")); await host.pause(700)
    return { kind: host.blocks()[0].type, open: Boolean(document.querySelector("dialog[open]")), status: document.querySelector(".one-status").textContent }
  })
  assert.deepEqual(applied, { kind: "bulletListItem", open: false, status: "" })
})

test("the review dialog keeps space around its buttons on a phone", async () => {
  await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  try {
    const gap = await page.run(async () => {
      await host.mount({ initialBlocks: [{ id: "a", type: "paragraph", content: "One." }], formatReviewMode: "dialog", requestFormat: host.bullets })
      await host.format.format(); await host.pause(500)
      const box = document.querySelector("dialog[open]").getBoundingClientRect()
      const buttons = [...document.querySelectorAll("dialog button")].map(button => button.getBoundingClientRect())
      return Math.min(...buttons.flatMap(button => [button.left - box.left, box.right - button.right, box.bottom - button.bottom]))
    })
    assert.ok(gap >= 8, `the smallest space is ${gap}px`)
  } finally {
    await page.send("Emulation.clearDeviceMetricsOverride")
  }
})

test("a pending format stops when the live editor becomes read-only", async () => {
  for (const scope of ["note", "selection"]) {
    const result = await page.run(async scope => {
      let editor, answer, requested, outcomes
      const content = "First paragraph. Another sentence."
      await host.mount({
        initialBlocks: [{ id: "a", type: "paragraph", content }, { id: "b", type: "paragraph", content: "Last." }],
        editorRef: value => { editor = value },
        onFormatOutcomes: value => { outcomes = value },
        requestFormat: async (sources, signal, context) => {
          if (!requested) {
            requested = context.scope
            await new Promise(done => { answer = done })
          }
          return host.bullets(sources)
        },
      })
      const view = editor.prosemirrorView, before = view.state.doc
      let done
      if (scope === "note") done = host.format.format()
      else {
        view.focus()
        editor.setSelection("a", "b")
        const apple = /mac|iphone|ipad|ipod/i.test(navigator.platform)
        view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "f", code: "KeyF", ctrlKey: !apple, metaKey: apple, shiftKey: true, bubbles: true }))
      }
      await host.pause(100)
      editor.isEditable = false
      answer()
      await done
      await host.pause(300)
      const changed = !view.state.doc.eq(before), reported = Boolean(outcomes)
      const stage = Boolean(document.querySelector(".one-format-stage, .one-body[data-format-scope]"))
      editor.isEditable = true
      return { requested, changed, reported, stage, undo: editor.undo(), retry: await host.format.format() }
    }, scope)
    assert.deepEqual(result, { requested: scope, changed: false, reported: false, stage: false, undo: false, retry: true })
  }
})

test("an edit in one block during a whole-note format keeps that block and formats the others", async () => {
  const result = await page.run(async () => {
    let answer
    await host.mount({
      initialBlocks: [{ id: "a", type: "paragraph", content: "One." }, { id: "b", type: "paragraph", content: "Two." }],
      requestFormat: async sources => { await new Promise(done => { answer = done }); return host.bullets(sources) },
    })
    const done = host.format.format(); await host.pause(100)
    const view = host.view(); view.dispatch(view.state.tr.insertText("!", host.at("b") + 6))
    answer()
    const ok = await done; await host.pause(100)
    return { ok, blocks: host.blocks().filter(block => block.text) }
  })
  assert.deepEqual(result, { ok: true, blocks: [{ id: "a", type: "bulletListItem", text: "One." }, { id: "b", type: "paragraph", text: "Two.!" }] })
})

test("a reviewed format still applies after edits: the changed level 2 heading stays, the level 3 heading below it is applied, and the note says what it left out", async () => {
  const result = await page.run(async () => {
    let outcomes
    const heading = { a: 2, b: 3 }
    await host.mount({
      onFormatOutcomes: items => { outcomes = items.map(item => [item.blockId, item.outcome]) },
      initialBlocks: ["a", "b", "c", "d", "e"].map(id => ({ id, type: "paragraph", content: "Text " + id })), formatReviewMode: "dialog",
      requestFormat: async sources => ({ blocks: sources.map(({ id, text }) => ({ id, segments: [{ text, ...(heading[id] ? { kind: "heading", level: heading[id] } : { kind: "bulletListItem" }) }] })) }),
    })
    await host.format.format(); await host.pause(300)
    const cut = id => { const view = host.view(), at = host.at(id), node = view.state.doc.nodeAt(at); view.dispatch(view.state.tr.delete(at, at + node.nodeSize)); return node }
    const moved = cut("e")
    host.view().dispatch(host.view().state.tr.insert(1, moved))
    cut("d")
    host.view().dispatch(host.view().state.tr.insertText("!", host.at("a") + 8))
    const look = () => host.blocks().filter(block => block.text).map(block => block.id + " " + block.type)
    const before = look()
    host.press("Apply format", document.querySelector("dialog")); await host.pause(700)
    const after = look(), status = document.querySelector(".one-status").textContent
    host.undo()
    return { before, after, status, outcomes, undone: look() }
  })
  assert.deepEqual(result.outcomes, [["a", "changed"], ["b", "applied"], ["c", "applied"], ["d", "deleted"], ["e", "moved"]])
  assert.deepEqual(result.before, ["e paragraph", "a paragraph", "b paragraph", "c paragraph"])
  assert.deepEqual(result.after, ["e bulletListItem", "a paragraph", "b heading", "c bulletListItem"])
  assert.equal(result.status, "Note formatted. 1 block changed while formatting and was left as it is. 1 block was deleted before the format.")
  assert.deepEqual(result.undone, result.before)
})

test("a voice note lands after the words where it started, also when that paragraph was split meanwhile", async () => {
  const blocks = await page.run(async () => {
    let voice
    await host.mount({
      initialBlocks: [{ id: "a", type: "paragraph", content: "Alpha beta gamma." }, { id: "b", type: "paragraph", content: "Last." }],
      voice: { id: "test", label: "Test", startCapture: () => ({ stop() {}, abort() {} }), checkHealth: async () => ({ kind: "local-mlx", label: "Test" }) },
      voiceHandleRef: value => { voice = value },
    })
    host.caret("a")
    voice.loadSample("Spoken words.", { mode: "instant" })
    for (let i = 0; i < 100 && ![...document.querySelectorAll("button")].some(button => button.textContent.startsWith("Insert raw text")); i++) await host.pause(50)
    // As the Enter key does it: the new block gets its id from a plugin, in an appended transaction.
    const { state } = host.view(), { blockContainer, paragraph } = state.schema.nodes
    host.view().dispatch(state.tr.split(host.at("a") + 8, 2, [{ type: blockContainer }, { type: paragraph }]))
    host.press("Insert raw text")
    for (let i = 0; i < 100 && !host.blocks().some(block => block.text === "Spoken words."); i++) await host.pause(50)
    return host.blocks().filter(block => block.text)
  })
  assert.deepEqual(blocks.map(block => block.text), ["Alpha ", "beta gamma.", "Spoken words.", "Last."])
  assert.ok(blocks[1].id && blocks[1].id !== "a")
})

const long = (count, type = "paragraph") => Array.from({ length: count }, (_, i) => ({ id: `p${i}`, type, ...(type === "paragraph" ? { content: `Line ${i} alpha beta gamma.` } : {}) }))

test("a long note mounts only the blocks near the view and the caret, and the engine finds the hidden text", async () => {
  const look = () => {
    const outer = [...document.querySelectorAll(".one-note-live .bn-block-group > .bn-block-outer")]
    return { all: host.blocks().length, mounted: outer.filter(block => block.textContent).length, windowed: host.view().dom.dataset.oneWindowed === "true" }
  }
  await page.run(blocks => host.mount({ initialBlocks: blocks }), long(5000))
  const auto = await page.run(look)
  assert.equal(auto.all, 5000)
  assert.ok(auto.windowed && auto.mounted > 5 && auto.mounted < 400, JSON.stringify(auto))
  const hit = await page.run(() => host.engine.findNoteText(host.view().state.doc, "Line 4321 ")[0].blockId)
  assert.equal(hit, "p4321")
  await page.run(id => host.caret(id), hit)
  await page.type(" Typed far away.")
  const typed = await page.run(async () => {
    await host.pause(300)
    const box = document.querySelector('.one-note-live [data-id="p4321"]').getBoundingClientRect()
    return { text: host.blocks()[4321].text, seen: box.top > -40 && box.top < innerHeight }
  })
  assert.deepEqual(typed, { text: "Line 4321 alpha beta gamma. Typed far away.", seen: true })
  await page.run(blocks => host.mount({ initialBlocks: blocks, windowing: "off" }), long(2500))
  assert.deepEqual(await page.run(look), { all: 2500, mounted: 2500, windowed: false })
})

test("a scroll in a long note justifies each paragraph in view and does not read the boxes of hidden blocks", async () => {
  const prose = "Typography quietly determines whether a long note feels effortless or exhausting to read across ten thousand blocks. Balanced line breaking keeps the rhythm of neighbouring lines consistent for the reader."
  const result = await page.run(async prose => {
    await host.mount({ initialBlocks: Array.from({ length: 20000 }, (_, i) => ({ id: `p${i}`, type: "paragraph", content: `${prose} (#${i})` })) })
    await host.pause(500)
    const read = Element.prototype.getClientRects
    let boxes = 0
    Element.prototype.getClientRects = function () { boxes++; return read.call(this) }
    try {
      scrollTo(0, document.documentElement.scrollHeight * 0.6)
      for (let i = 0; i < 8; i++) { await host.pause(300); scrollBy(0, 500) }
      await host.pause(700)
    } finally { Element.prototype.getClientRects = read }
    const visible = [...document.querySelectorAll(".one-note-live .bn-block-outer:not([data-one-far])")].filter(block => { const box = block.getBoundingClientRect(); return box.bottom > 0 && box.top < innerHeight })
    return { boxes, visible: visible.length, plain: visible.filter(block => !block.querySelector(".one-fj-block")).map(block => block.dataset.id), justified: document.querySelectorAll(".one-fj-block").length }
  }, prose)
  assert.ok(result.visible > 5, JSON.stringify(result))
  assert.deepEqual(result.plain, [], "a visible paragraph is not justified")
  assert.ok(result.justified < 400, `${result.justified} paragraphs are justified`)
  assert.ok(result.boxes < 5000, `${result.boxes} boxes were read`)
})

test("a new line in a long note does not also move the window in the same frame", async () => {
  await page.run(blocks => host.mount({ initialBlocks: blocks }), long(5000))
  const result = await page.run(async () => {
    const frame = () => new Promise(done => requestAnimationFrame(done)), view = host.view()
    let moves = 0
    const dispatch = view.props.dispatchTransaction ?? (tr => view.updateState(view.state.apply(tr)))
    view.setProps({ dispatchTransaction(tr) { if (!tr.docChanged && tr.getMeta("one-block-window$")?.viewport) moves++; dispatch.call(view, tr) } })
    host.caret("p10"); await host.pause(300)
    let together = 0, blank = 0, start = moves
    for (let i = 0; i < 160; i++) {
      const before = moves, { schema, selection } = view.state
      view.dispatch(view.state.tr.split(selection.from, 2, [{ type: schema.nodes.blockContainer, attrs: { id: `n${i}` } }, { type: schema.nodes.paragraph }]).scrollIntoView())
      await frame()
      if (moves > before) together++
      if ([...document.querySelectorAll("[data-one-far]")].some(el => { const box = el.getBoundingClientRect(); return box.height > 0 && box.bottom > 1 && box.top < innerHeight - 1 })) blank++
      await frame(); await frame()
    }
    const mounted = [...document.querySelectorAll(".one-note-live .bn-block-group > .bn-block-outer")].filter(block => block.textContent).length
    return { moved: moves > start, together, blank, bounded: mounted < 250, blocks: host.blocks().length }
  })
  assert.deepEqual(result, { moved: true, together: 0, blank: 0, bounded: true, blocks: 5160 })
})

test("a whole-note format that starts the window plays no transition and offers one undo", async () => {
  const result = await page.run(async dividers => {
    const replay = []
    await host.mount({
      initialBlocks: [...Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, type: "paragraph", content: `Step 1 alpha ${i}. Step 2 beta ${i}. Step 3 gamma ${i}.` })), ...dividers],
      onCanReplayChange: value => replay.push(value),
      requestFormat: async sources => ({ blocks: sources.map(source => ({ id: source.id, segments: source.text.split(/(?=Step \d)/u).map(text => ({ text, kind: "bulletListItem" })) })) }),
    })
    let stage = false
    const watch = new MutationObserver(() => { stage ||= Boolean(document.querySelector(".one-format-stage")) })
    watch.observe(document.querySelector(".one-body"), { childList: true, subtree: true })
    const windowed = () => host.view().dom.dataset.oneWindowed === "true", first = windowed(), ok = await host.format.format()
    await host.pause(400); watch.disconnect()
    const second = windowed()
    document.querySelector(".one-undo-chip-action").click(); await host.pause(100)
    return { ok, windowed: [first, second], stage, replay: replay.at(-1), undone: host.blocks().length }
  }, long(1910, "divider"))
  assert.deepEqual(result, { ok: true, windowed: [false, true], stage: false, replay: false, undone: 1960 })
})

test("an editor with the sync plugin was offline: its words and those of a peer are both in the note", async () => {
  const result = await page.run(async initialBlocks => {
    const { createNoteAuthority, createNoteSync, nextNoteBatch, noteSyncPlugin } = host.sync
    const { doc } = host.engine.openNote(initialBlocks), server = createNoteAuthority({ doc })
    // The peer has no page: the same two parts drive a plain editor state.
    let peer = host.engine.createNoteSession(initialBlocks).state
    peer = peer.reconfigure({ plugins: [...peer.plugins, noteSyncPlugin({ clientId: "peer", version: 0 })] })
    await host.mount({ initialBlocks, extensions: [{ key: "noteSync", prosemirrorPlugins: [noteSyncPlugin({ clientId: "page", version: 0 })] }] })
    const sync = createNoteSync({ view: host.view(), transport: server })
    sync.setOnline(false)
    const view = host.view()
    for (const letter of " mine") view.dispatch(view.state.tr.insertText(letter, host.at("p3000") + 2 + view.state.doc.nodeAt(host.at("p3000")).firstChild.content.size))
    peer = peer.apply(peer.tr.insertText("theirs ", 3))
    const pushed = await server.push(nextNoteBatch(peer), new AbortController().signal)
    sync.setOnline(true)
    const status = await sync.flush()
    const texts = host.blocks().map(block => block.text)
    const same = JSON.stringify(server.doc) === JSON.stringify(view.state.doc)
    await sync.close()
    return { pushed: pushed.status, phase: status.phase, pending: status.pendingSteps, conflicts: sync.conflicts().length, first: texts[0], own: texts[3000], same }
  }, long(3500))
  assert.deepEqual(result, {
    pushed: "accepted", phase: "synced", pending: 0, conflicts: 0, first: "theirs Line 0 alpha beta gamma.", own: "Line 3000 alpha beta gamma. mine", same: true,
  })
})

test("sync goes on after the editor was read-only for a while", async () => {
  const result = await page.run(async initialBlocks => {
    const { createNoteAuthority, createNoteSync, noteSyncPlugin } = host.sync, server = createNoteAuthority({ doc: host.engine.openNote(initialBlocks).doc })
    await host.mount({ initialBlocks, extensions: [{ key: "noteSync", prosemirrorPlugins: [noteSyncPlugin({ clientId: "page", version: 0 })] }] })
    const first = host.view(), sync = createNoteSync({ view: first, transport: server })
    const write = word => { const view = host.view(); view.dispatch(view.state.tr.insertText(word, 3)) }
    write("before "); await sync.flush()
    host.render({ editable: false }); await host.pause(50)
    host.render({ editable: true }); await host.pause(50)
    write("after ")
    const waiting = sync.status().pendingSteps
    await server.push({ clientId: "other", seq: 1, version: server.version, steps: [{ stepType: "replace", from: 3, to: 3, slice: { content: [{ type: "text", text: "theirs " }] } }] })
    const { phase } = await sync.flush(), texts = [server.doc.textContent, host.blocks()[0].text]
    await sync.close()
    // BlockNote makes a new view for each change of `editable`. If it stops doing so, this test proves nothing.
    return { replaced: host.view() !== first, waiting, phase, texts }
  }, [{ id: "a", type: "paragraph", content: "One." }])
  assert.deepEqual(result, { replaced: true, waiting: 1, phase: "synced", texts: ["theirs after before One.", "theirs after before One."] })
})

test("a pasted or dropped file is stored by the host, and without one the person reads why nothing happened", async () => {
  const give = kind => page.run(async kind => {
    const view = host.view(), data = new DataTransfer()
    view.focus()
    data.items.add(new File(["x"], "plan.png", { type: "image/png" }))
    const { left, top } = view.dom.getBoundingClientRect()
    const event = kind === "paste" ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
      : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, clientX: left + 80, clientY: top + 20 })
    view.dom.dispatchEvent(event)
    await host.pause(300)
    const images = []
    view.state.doc.descendants(node => { if (node.type.name === "image") images.push(node.attrs.url) })
    return { images, status: document.querySelector(".one-status").textContent, stayed: event.defaultPrevented }
  }, kind)
  const initialBlocks = [{ id: "a", type: "paragraph", content: "One." }], message = "This note cannot take files. Add a link to the file instead."
  await page.run(initialBlocks => host.mount({ initialBlocks }), initialBlocks)
  for (const kind of ["paste", "drop"]) assert.deepEqual(await give(kind), { images: [], status: message, stayed: true }, kind)
  await page.run(initialBlocks => host.mount({ initialBlocks, uploadFile: async file => `data:text/plain,${file.name}` }), initialBlocks)
  assert.deepEqual((await give("paste")).images, ["data:text/plain,plan.png"])
  assert.deepEqual((await give("drop")).images, ["data:text/plain,plan.png", "data:text/plain,plan.png"])
})

test("a failed upload tells the person and leaves the block to try again", async () => {
  const result = await page.run(async initialBlocks => {
    const quiet = event => event.preventDefault()
    addEventListener("unhandledrejection", quiet)
    try {
      await host.mount({ initialBlocks, uploadFile: async () => { throw new Error("storage is full") } })
      const data = new DataTransfer(), view = host.view()
      view.focus()
      data.items.add(new File(["x"], "plan.png", { type: "image/png" }))
      view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))
      await host.pause(300)
      return { status: document.querySelector(".one-status").textContent, types: host.blocks().map(block => block.type) }
    } finally { removeEventListener("unhandledrejection", quiet) }
  }, [{ id: "a", type: "paragraph", content: "One." }])
  assert.equal(result.status, "The file was not uploaded. Try again from its block.")
  assert.ok(result.types.includes("image"))
})

test("a jump into the hidden part of a long note reads no box of a hidden block when the line breaking changes at once", async () => {
  const boxes = await page.run(async blocks => {
    await host.mount({ initialBlocks: blocks }); await host.pause(400)
    const read = Element.prototype.getClientRects
    let hidden = 0
    Element.prototype.getClientRects = function () { if (this.hasAttribute("data-one-far")) hidden++; return read.call(this) }
    try {
      scrollTo(0, document.documentElement.scrollHeight / 2)
      host.render({ textJustify: "left" }); host.render({ textJustify: "fast-justify" })
      await host.pause(300)
    } finally { Element.prototype.getClientRects = read }
    return hidden
  }, long(6000))
  assert.ok(boxes < 100, `${boxes} hidden boxes were read`)
})

test("mounted strict ledger agrees with Node SHA-256 on UTF-8 and rejects a changed retry", async () => {
  const words = ["", "abc", "水泵状态", "🧑🏽‍🔧", "a".repeat(128)]
  const result = await page.run(async words => {
    const { createNoteOperationLedger, applyNoteOperations, noteOperationLedgerRecord } = host.engine
    const strict = { documentId: "colors" }
    await host.mount({ initialBlocks: [{ id: "base", type: "paragraph" }], extensions: [
      { key: "ledger", prosemirrorPlugins: [createNoteOperationLedger({ strict })] },
    ] })
    const view = host.view()
    const insert = (operationId, content) => applyNoteOperations(view.state,
      [{ type: "insert", place: { at: "end" }, blocks: [{ type: "paragraph", content }] }], { strict, operationId })
    for (const [i, word] of words.entries()) view.dispatch(insert(String(i), word).transaction)
    return { entries: noteOperationLedgerRecord(view.state).entries, reason: insert("0", "different").reason }
  }, words)
  assert.equal(result.reason, "payload-mismatch")
  assert.deepEqual(result.entries, words.map((content, i) => {
    const json = JSON.stringify([{ blocks: [{ content, type: "paragraph" }], place: { at: "end" }, type: "insert" }])
    return [String(i), createHash("sha256").update(json).digest("hex").slice(0, 32)]
  }))
})

test("toolbar format preserves typing and immediate keyboard Undo", async () => {
  for (const key of ["x", "z"]) {
    const point = await page.run(async initialBlocks => {
      await host.mount({ initialBlocks, requestFormat: host.bullets, formatTransition: "blueprint" })
      host.caret("a")
      const rect = document.querySelector(".one-format-btn").getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }, [known])
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.send("Input.dispatchMouseEvent", { ...point, type, button: "left", clickCount: 1 })
    }
    const focused = await page.run(async () => {
      for (let i = 0; i < 60 && !document.querySelector(".one-format-stage"); i++) await host.pause(10)
      return [host.view().hasFocus(), host.blocks()[0].type, Boolean(document.querySelector(".one-format-stage"))]
    })
    assert.deepEqual(focused, [true, "bulletListItem", true])
    const modifiers = key === "z" ? (process.platform === "darwin" ? 4 : 2) : 0
    const props = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), modifiers }
    await page.send("Input.dispatchKeyEvent", { ...props, type: "keyDown", text: key === "x" ? key : "" })
    await page.send("Input.dispatchKeyEvent", { ...props, type: "keyUp" })
    const after = await page.run(() => ({ block: host.blocks()[0], settled: !document.querySelector(".one-format-stage") }))
    assert.ok(after.settled)
    assert.equal(after.block.type, key === "z" ? "paragraph" : "bulletListItem")
    assert.equal(after.block.text, key === "z" ? known.content : known.content + "x")
  }
})

test("edits, IME, inner scroll and width changes settle a format; Replay hides the Undo chip", async () => {
  const result = await page.run(async initialBlocks => {
    const mounted = () => !!document.querySelector(".one-format-stage")
    const chip = () => !!document.querySelector(".one-undo-chip-action")
    const frame = () => new Promise(done => requestAnimationFrame(done))
    await host.mount({ initialBlocks, requestFormat: host.bullets, formatTransition: "gemini" })
    const view = host.view()
    await host.format.format()
    await frame(); await frame()
    const states = [[mounted(), chip()]]
    view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
    states.push([mounted()])
    view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }))
    await host.pause(100)
    states.push([chip()])
    for (const trigger of ["scroll", "resize", "edit"]) {
      host.format.replayLastTransition()
      await frame(); await frame()
      states.push([mounted(), chip()])
      if (trigger === "scroll") view.dom.dispatchEvent(new Event("scroll"))
      if (trigger === "resize") {
        const root = document.getElementById("root")
        root.style.width = "480px"
        await frame(); await frame()
        root.style.width = ""
      }
      if (trigger === "edit") view.dispatch(view.state.tr.insertText("!", host.at("a") + 2))
      states.push([mounted()])
      await frame(); await frame()
    }
    return states
  }, [known])
  assert.deepEqual(result, [[true, false], [false], [true], [true, false], [false], [true, false], [false], [true, false], [false]])
})

test("a skipped-block notice waits until the overlay is gone, including on Replay", async () => {
  const result = await page.run(async () => {
    let release
    const response = new Promise(done => { release = done })
    await host.mount({
      initialBlocks: ["a", "b"].map(id => ({ id, type: "paragraph", content: id })),
      requestFormat: async sources => { await response; return host.bullets(sources) },
      formatTransition: "blueprint",
    })
    const view = host.view(), done = host.format.format()
    view.dispatch(view.state.tr.insertText("!", host.at("b") + 2))
    release()
    await done
    const read = async () => {
      await host.pause(80)
      const status = document.querySelector(".one-status")
      return [!!document.querySelector(".one-format-stage"), Boolean(status.textContent && status.getClientRects().length)]
    }
    const states = [await read()]
    view.dom.dispatchEvent(new Event("scroll"))
    states.push(await read())
    for (let i = 0; i < 50; i++) host.format.replayLastTransition({ style: "siri-wave" })
    states.push(await read())
    host.unmount()
    await host.pause(10)
    return states
  })
  assert.deepEqual(result, [[true, false], [false, true], [true, false]])
})
