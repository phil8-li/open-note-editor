// Run npm run demo, then open /library.html. No editor or storage adapter needed.
import { useState } from "react"
import { createRoot } from "react-dom/client"
import "@phil8-li/open-design-system/css/palette.css"
import "@phil8-li/open-design-system/css/tokens.css"
import "@phil8-li/open-note-editor/library.css"
import { Folder, FolderRow, NoteCard, NoteLibrary } from "@phil8-li/open-note-editor/library"
import "./library-demo.css"

const folders = ["Reading", "Travel", "Weather", "Release notes", "Books to borrow this summer"]
const notes = [
  { title: "Coastal walk", excerpt: "Take the early train. Follow the path above the cliffs to the old lighthouse.", date: "Today" },
  { title: "Next chapter", excerpt: "The last two pages change how the story begins. Look for the first mention of the map.", date: "Yesterday" },
  { title: "April showers", excerpt: "Light rain until noon. Clear skies by the time the trail reopened.", date: "Apr 23" },
  { title: "Release checklist", excerpt: "Read the migration guide.\nTry a fresh install.\nPublish the notes.", date: "Apr 22" },
  { title: "Ferry times", excerpt: "There are two sailings on Sundays. Reserve a spot for the bicycles.", date: "Apr 21" },
  { title: "Library hours", date: "Apr 18" },
  { excerpt: "Find a short novel for the train ride home.", date: "Apr 17" },
  { date: "Apr 16" },
  { title: "Winter reading", date: "Apr 14" },
  { title: "Poetry", date: "Apr 9" },
  { title: "Book club", date: "Apr 3" },
  { title: "Rail passes", date: "Mar 19" },
  { title: "Weekend bag", date: "Mar 12" },
  { title: "Spring forecast", date: "Mar 2" },
]

function Library() {
  const [locations, setLocations] = useState<Record<string, string>>({
    8: "Reading", 9: "Reading", 10: "Reading", 11: "Travel", 12: "Travel", 13: "Weather",
  })
  const [current, select] = useState("")
  return <main>
    <header>
      <h1>Notes</h1>
      <button onClick={() => document.documentElement.classList.toggle("dark")}>Switch theme</button>
    </header>
    <p>Drag a note into a folder, or use its menu. Press M on a focused card to move it.</p>
    <NoteLibrary onMoveNote={(id, folder) => setLocations(previous => ({ ...previous, [id]: folder }))}>
      <FolderRow>{folders.map(name => (
        <Folder key={name} name={name} folderId={name} count={Object.values(locations).filter(f => f === name).length}
          state={name === current ? "open" : "closed"} onOpen={() => select(name === current ? "" : name)} />
      ))}</FolderRow>
      <header>
        <h2 aria-live="polite">{current || "Unfiled"}</h2>
        {current && <button onClick={() => select("")}>Show unfiled</button>}
      </header>
      <section>{notes.map((note, i) => (locations[i] || "") === current && (
        <NoteCard key={i} noteId={String(i)} {...note} thumbnail={i === 0 ? <svg aria-label="Coastal hills" viewBox="0 0 200 60">
          <rect width="200" height="60" fill="var(--secondary)" />
          <circle cx="154" cy="19" r="11" fill="var(--canvas)" />
          <path d="M0 5Q40 12 78 38T200 27V60H0Z" fill="var(--ring)" opacity=".25" />
          <path d="M0 39Q35 28 66 42T140 48T200 44V60H0Z" fill="var(--ring)" opacity=".55" />
        </svg> : undefined} />
      ))}</section>
    </NoteLibrary>
  </main>
}

createRoot(document.getElementById("root")!).render(<Library />)
