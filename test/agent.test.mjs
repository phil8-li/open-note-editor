import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "@tiptap/pm/model"
import { EditorState } from "@tiptap/pm/state"
import { createNoteFormatTransaction, noteFormatSources } from "@phil8-li/open-note-editor/core"
import { formatNoteWithOpenAI } from "../examples/format-handler.mjs"

test("a stale revision rejects even a valid plan and never mutates the note", () => {
  const schema = new Schema({ nodes: {
    doc: { content: "blockGroup" },
    blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "body", attrs: { id: { default: "" } } },
    paragraph: { group: "body", content: "text*" },
    heading: { group: "body", content: "text*", attrs: { level: { default: 2 } } },
    text: {},
  } })
  const body = schema.node("paragraph", {}, schema.text("Next steps"))
  const doc = schema.node("doc", {}, schema.node("blockGroup", {}, schema.node("blockContainer", { id: "first" }, body)))
  const state = EditorState.create({ doc })
  const plan = { blocks: noteFormatSources(doc).map(source => ({
    id: source.id, segments: [{ text: source.text, kind: "heading", level: 2 }],
  })) }
  assert.equal(createNoteFormatTransaction(state, doc, plan).doc.firstChild.firstChild.firstChild.type.name, "heading")
  const updated = state.apply(state.tr.insertText("New ", 3))
  assert.throws(() => createNoteFormatTransaction(updated, doc, plan), /changed/)
  assert.equal(updated.doc.textContent, "New Next steps")
})

test("the model adapter sends bounded prose and validates its response", async () => {
  const sources = [{ id: "first", text: "Next steps", kind: "paragraph" }]
  const plan = { blocks: [{ id: "first", segments: [{ text: "Next steps", kind: "heading", level: 2 }] }] }
  let calls = 0
  const options = { apiKey: "fixture", model: "test-model", signal: new AbortController().signal,
    fetcher: async (url, request) => {
      calls++
      assert.equal(new URL(url).hostname, "api.openai.com")
      const { messages, model } = JSON.parse(request.body)
      assert.equal(model, "test-model")
      assert.equal(messages[0].role, "system")
      assert.deepEqual(JSON.parse(messages[1].content), { sources })
      return Response.json({ choices: [{ message: { content: JSON.stringify(plan) } }] })
    },
  }
  assert.deepEqual(await formatNoteWithOpenAI(sources, options), plan)
  await assert.rejects(formatNoteWithOpenAI([], options))
  assert.equal(calls, 1)
})
