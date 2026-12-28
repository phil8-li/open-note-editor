// Only the shared drafting rules and headless validator enter this bundle.
import { proposeNoteFormat } from "../src/auto-format-server.ts"
import { draftStructure } from "./demo-shared.ts"
import { initFamily } from "./family-motion.js"

const $ = selector => document.querySelector(selector)
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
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

async function initHero() {
  const sheets = $(".sheets")
  const original = [...sheets.querySelectorAll(".original p")]
  const lines = [...sheets.querySelectorAll(".result p")]
  const run = $("#hero-run")
  const status = $("#hero-status")
  const [title, ...body] = original.map(p => p.textContent)
  const sample = `${title}\n${body.join("")}`

  function render(segments, raw, animate) {
    const move = animate && !reducedMotion.matches
    const from = move && (raw ? lines : original).map(el => el.getBoundingClientRect())
    sheets.toggleAttribute("data-raw", raw)
    lines.forEach((line, i) => {
      line.textContent = segments[i].text
      line.dataset.kind = segments[i].kind
      line.getAnimations().forEach(animation => animation.cancel())
    })
    if (move) {
      lines.forEach((line, i) => {
        const to = line.getBoundingClientRect()
        const x = from[i].left - to.left, y = from[i].top - to.top
        line.animate([
          { transform: `translate(${x}px,${y}px) scale(.9)`, opacity: 0 },
          { transform: "none", opacity: 1 },
        ], { duration: 420, easing: "cubic-bezier(.16,1,.3,1)" })
      })
    }
    if (!raw) $(".result .check").textContent = exact
    run.textContent = raw ? "Format note" : "Show original"
    status.textContent = raw ? "Original text" : animate ? exact : ""
  }

  render(await format(sample), false, false)
  run.addEventListener("click", async () => {
    if (!sheets.hasAttribute("data-raw")) {
      render(original.map(el => ({ text: el.textContent, kind: "paragraph" })), true, true)
      return
    }
    try {
      render(await format(sample), false, true)
    } catch {
      status.textContent = "Format refused. Your note has not changed."
    }
  })
  lines.forEach((line, i) => {
    line.tabIndex = 0
    line.addEventListener("focus", () => { sheets.dataset.line = i })
  })
  sheets.addEventListener("pointermove", event => {
    const rows = event.target.closest(".original") ? original : lines
    const index = rows.findIndex(row => row.getBoundingClientRect().bottom >= event.clientY)
    sheets.dataset.line = index === -1 ? rows.length - 1 : index
  }, { passive: true })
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
  let selected = "meeting"
  async function preview() {
    const own = selected === "own"
    const text = own ? draft.value : examples[selected]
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
  $(".demo-index").addEventListener("index:change", ({ detail }) => {
    selected = detail.value
    preview()
  })
  draft.addEventListener("input", preview)
  await preview()
}

initFamily()
Promise.all([initHero(), initDemo()]).then(() => {
  document.documentElement.classList.add("notes-ready")
}).catch(() => {
  $("#hero-status").textContent = "The demo did not load. This is a sample."
})

// Keep GoatCounter “ignore query strings” off. No note data enters tracking.
const loadTrack = () => import("./track.js").then(m => m.initTracking()).catch(() => {})
if (document.readyState === "complete") loadTrack()
else addEventListener("load", loadTrack, { once: true })
