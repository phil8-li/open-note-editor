import { useState } from "react"
import { createRoot } from "react-dom/client"
import { Button } from "@phil8-li/open-design-system/react"
import { NoteEditor } from "../src/index.ts"
import { browserDictation } from "../src/browser-speech.ts"
import { proposeNoteFormat, type NoteFormatPlan, type NoteFormatSource } from "../src/core.ts"
import type { DictationProvider } from "../src/voice.ts"
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "../src/editor.css"
import "./demo.css"

const seed = [
  { id: "research", type: "paragraph", content: "Research notes" },
  { id: "observations", type: "paragraph", content: "People could find saved notes easily. The layout made longer notes hard to scan." },
  { id: "follow-up", type: "paragraph", content: "Next steps" },
  { id: "actions", type: "paragraph", content: "Test a shorter introduction. Run a second session on mobile." },
] as const

const localDraft: DictationProvider = ({ onTranscript, onEnd }) => {
  const timer = setTimeout(() => onTranscript("Add a follow-up interview with one new participant."), 120)
  return { stop: () => { clearTimeout(timer); onEnd() }, abort: () => clearTimeout(timer) }
}
const speech = browserDictation({ processing: "on-device" })

function draftStructure(sources: NoteFormatSource[]): NoteFormatPlan {
  return { blocks: sources.map(source => ({
    id: source.id,
    segments: source.kind.endsWith("ListItem") ? [{
      kind: source.kind === "numberedListItem" ? "numberedListItem" : "bulletListItem",
      text: source.text,
    }] : /^[^\r\n.!?。！？]{1,32}$/u.test(source.text)
      ? [{ kind: "heading", level: 2, text: source.text }]
      : [{ kind: "paragraph", text: source.text }],
  })) }
}

async function requestFormat(sources: NoteFormatSource[], signal: AbortSignal) {
  return proposeNoteFormat(sources, async prompt => {
    signal.throwIfAborted()
    const input: { sources: NoteFormatSource[] } = JSON.parse(prompt)
    return JSON.stringify(draftStructure(input.sources))
  })
}

function Demo() {
  const [dark, setDark] = useState(document.documentElement.classList.contains("dark"))
  const [sample, setSample] = useState(true)
  return <main className="demo">
    <header className="demo-header">
      <span>Open Note Editor</span>
      <Button type="button" variant="ghost" aria-pressed={dark} onClick={() => {
        setDark(!dark)
        document.documentElement.classList.toggle("dark", !dark)
      }}>Dark appearance</Button>
    </header>
    <article className="demo-note">
      <h1>Design review</h1>
      <div className="demo-settings">
        <p>Local preview with a sample formatter.</p>
        {speech && <label><input type="checkbox" checked={sample} onChange={event => setSample(event.target.checked)} /> Sample transcript</label>}
      </div>
      <NoteEditor noteId={"design-review"} label="Design review"
        initialBlocks={seed.map(block => ({ ...block }))}
        theme={dark ? "dark" : "light"} requestFormat={requestFormat}
        dictation={sample ? localDraft : speech} />
    </article>
  </main>
}

createRoot(document.getElementById("app")!).render(<Demo />)
