import assert from "node:assert/strict"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import {
  acceptNoteProposal,
  appendNoteProposalText,
  createNoteProposal,
  createNoteSession,
  extendNoteProposal,
  findNoteText,
  finishNoteProposal,
  NOTE_FORMAT,
  previewNoteProposal,
} from "../dist/engine/index.js"

export function runHeadlessEngineExample() {
  // 1. Open a note containing a custom future block and custom properties without any DOM or React.
  const session = createNoteSession({
    format: NOTE_FORMAT,
    schemaVersion: 1,
    blocks: [
      { id: "title", type: "heading", props: { level: 1 }, content: "Project Plan" },
      { id: "intro", type: "paragraph", props: { owner: "ops" }, content: "Launch checklist for Friday." },
      { id: "metric-1", type: "chart", series: [12, 18, 24], label: "Latency" },
    ],
  })

  // 2. Apply an idempotent typed operation as an agent.
  const insertOp = [
    {
      type: "insert",
      place: { after: "intro" },
      blocks: [{ type: "checkListItem", props: { checked: false }, content: "Run release check" }],
    },
  ]
  const first = session.apply(insertOp, {
    operationId: "agent-init-1",
    author: { kind: "agent", id: "planner", name: "Planner" },
  })
  const retry = session.apply(insertOp, { operationId: "agent-init-1" })
  assert.equal(first.status, "applied")
  assert.equal(retry.status, "duplicate")

  // 3. Stream an AI proposal with two hunks, preview it, edit an unrelated block concurrently, and accept.
  let proposal = createNoteProposal({
    id: "prop-1",
    author: { kind: "agent", id: "writer", name: "Writer" },
    sources: [{ id: "src-1", title: "Release Runbook", blockId: "intro" }],
  })
  proposal = extendNoteProposal(
    proposal,
    session.state.doc,
    [{ type: "replaceText", id: "intro", from: 21, to: 27, expect: "Friday", text: "" }],
    { open: true },
  )
  proposal = appendNoteProposalText(proposal, "h1", "Monday")
  proposal = finishNoteProposal(proposal, "ready")

  const preview = previewNoteProposal(session.state, proposal)
  assert.equal(preview.conflicts.length, 0)

  // Concurrent edit in an unrelated block does not invalidate the proposal on `intro`.
  session.apply([{ type: "replaceText", id: "title", from: 0, to: 7, expect: "Project", text: "Q4 Project" }])

  // Serialize and restore proposal as plain JSON before accepting.
  const restored = JSON.parse(JSON.stringify(proposal))
  const accepted = acceptNoteProposal(session.state, restored)
  assert.equal(accepted.conflicts.length, 0)
  assert.ok(accepted.transaction)
  session.dispatch(accepted.transaction)

  // 4. Search text, export Markdown without a DOM, and verify unknown content survived intact.
  const hits = findNoteText(session.state.doc, "Monday")
  assert.equal(hits.length, 1)
  assert.equal(hits[0].blockId, "intro")

  const file = session.toFile()
  assert.equal(file.blocks[1].props.owner, "ops")
  assert.equal(file.blocks[3].type, "chart")
  assert.deepEqual(file.blocks[3].series, [12, 18, 24])

  const markdown = session.toMarkdown()
  assert.ok(markdown.includes("# Q4 Project Plan"))
  assert.ok(markdown.includes("Monday"))
  assert.ok(markdown.includes("<!-- unsupported block: chart -->"))

  // 5. Undo reverts the accepted proposal in one step.
  assert.equal(session.undo(), true)
  assert.equal(findNoteText(session.state.doc, "Friday").length, 1)
  assert.equal(session.redo(), true)

  return { file, markdown, hits }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { file, markdown } = runHeadlessEngineExample()
  console.log(`Headless engine OK (${file.blocks.length} blocks):\n\n${markdown}`)
}
