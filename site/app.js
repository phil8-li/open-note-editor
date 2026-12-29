// Only the shared drafting rules and headless validator enter this bundle.
import { proposeNoteFormat } from "../src/auto-format-server.ts"
import { draftStructure } from "./demo-shared.ts"
import { initFamily } from "./family-motion.js"

const $ = selector => document.querySelector(selector)
const exact = "0 words altered"

// A line break separates source blocks. Keep blank lines attached to their
// neighbors so the final comparison includes every character the visitor typed.
async function format(text, rewrite = false) {
  const lines = text.split(/\n(?=[ \t]*\S)/)
  if (!lines[0].trim() && lines.length > 1) lines.splice(0, 2, lines.slice(0, 2).join("\n"))
  const sources = lines.map((text, i) => ({ id: String(i), text, kind: "paragraph" }))
  const plan = await proposeNoteFormat(sources, async prompt => {
    const draft = draftStructure(JSON.parse(prompt).sources)
    if (rewrite) {
      const sentence = draft.blocks[0].segments[0]
      sentence.text = sentence.text.replace("cannot", "can't")
    }
    return JSON.stringify(draft)
  })
  const restored = plan.blocks.map(({ segments }) => segments.map(s => s.text).join("")).join("\n")
  if (restored !== text) throw new Error("The formatted text differs from the original.")
  return plan.blocks.flatMap(block => block.segments)
}

function initHero() {
  const sample = $("#sample")
  const run = $("#hero-run")
  const undo = $("#undo")
  const status = $("#hero-status")
  const original = sample.textContent
  const lines = [...sample.children]
  run.addEventListener("click", async () => {
    try {
      const segments = await format(original)
      // The line breaks are visual. The spaces at each split still belong to the note.
      if (segments.length !== lines.length || segments.some((s, i) => s.text !== lines[i].textContent)) {
        throw new Error("Unexpected sample layout")
      }
      sample.setAttribute("role", "list")
      lines.forEach((line, i) => {
        line.dataset.kind = segments[i].kind
        line.setAttribute("role", "listitem")
      })
      status.textContent = exact
      undo.hidden = false
      run.disabled = true
      undo.focus({ preventScroll: true })
    } catch {
      status.textContent = "Format refused. The note has not changed."
    }
  })
  undo.addEventListener("click", () => {
    sample.removeAttribute("role")
    for (const line of lines) {
      delete line.dataset.kind
      line.removeAttribute("role")
    }
    status.textContent = ""
    undo.hidden = true
    run.disabled = false
    run.focus({ preventScroll: true })
  })
  undo.disabled = run.disabled = false
}

async function initDemo() {
  const draft = $("#draft")
  const source = $("#source")
  const output = $("#output")
  const status = $("#demo-status")
  const examples = {
    meeting: source.textContent,
    mixed: "Next steps\nSend the slides to the team. 周五前确认下一次会议的时间。",
    changed: "We cannot ship until Friday.",
  }
  let selected = "own"
  async function preview() {
    const own = selected === "own"
    const text = own ? draft.value : examples[selected]
    $("#reset").hidden = !own
    draft.hidden = !own
    source.hidden = own
    if (!own) source.textContent = text
    $("#source-label").textContent = own ? "Type or paste a note" : "Original"
    $("#result-label").textContent = "Formatted"
    output.replaceChildren()
    if (!text.trim()) {
      status.textContent = "Add some text to check it."
      return
    }
    try {
      const segments = await format(text, selected === "changed")
      for (const segment of segments) {
        const p = document.createElement("p")
        p.dataset.kind = segment.kind
        p.textContent = segment.text
        output.append(p)
      }
      status.textContent = exact
    } catch {
      if (selected === "changed") {
        $("#result-label").textContent = "Rejected proposal"
        const change = document.createElement("del")
        change.textContent = "can't"
        output.append("We ", change, " ship until Friday.")
        status.textContent = "Rejected: “cannot” changed to “can't”."
      } else {
        status.textContent = "Format refused. Try a shorter note."
      }
    }
  }
  $("[data-tabs]").addEventListener("tabs:change", ({ detail }) => {
    selected = detail.value
    preview()
  })
  draft.addEventListener("input", preview)
  $("#reset").addEventListener("click", () => {
    draft.value = draft.defaultValue
    draft.focus()
    preview()
  })
  await preview()
  for (const control of document.querySelectorAll("#demo :disabled")) control.disabled = false
}

initFamily()
for (const button of document.querySelectorAll(".contrib [data-copy], .beat-nav button")) button.disabled = false
initHero()
initDemo().catch(() => {
  $("#demo-status").textContent = "The demo did not load. This is a sample."
})

// Keep GoatCounter “ignore query strings” off. No note data enters tracking.
const loadTrack = () => import("./track.js").then(m => m.initTracking()).catch(() => {})
if (document.readyState === "complete") loadTrack()
else addEventListener("load", loadTrack, { once: true })
