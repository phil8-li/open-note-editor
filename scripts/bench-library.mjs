// Run after npm run build. Measure a continuous, full-page scroll through real folders and cards.
import { execFileSync } from "node:child_process"
import { cpus, platform, arch } from "node:os"
import { openHost } from "../test/browser/page.mjs"

const sample = `
import { createRoot } from "react-dom/client"
import { flushSync } from "react-dom"
import "@phil8-li/open-design-system/css/palette.css"
import "@phil8-li/open-design-system/css/tokens.css"
import "@phil8-li/open-note-editor/library.css"
import { Folder, FolderRow, NoteCard, NoteLibrary } from "@phil8-li/open-note-editor/library"
const element = document.querySelector("#root")
element.style.maxWidth = "1080px"
const root = createRoot(element)
flushSync(() => root.render(<NoteLibrary onMoveNote={() => true}>
  <FolderRow>{Array.from({length: 100}, (_, i) => <Folder key={i} folderId={String(i)} name={"Reading " + i} count={i % 4} onOpen={() => {}} />)}</FolderRow>
  <section style={{display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 16}}>
    {Array.from({length: 500}, (_, i) => <NoteCard key={i} noteId={String(i)} title={"Travel " + i} date="Monday"
      excerpt="A short walk along the shore. The path turns inland after the bridge." onOpen={() => {}} />)}
  </section>
</NoteLibrary>))
window.host = { ready: true }
`
const page = await openHost('import "sample:library.tsx"', { "sample:library.tsx": sample })
try {
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, mobile: false, deviceScaleFactor: 1 })
  const stats = await page.run(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    if (document.querySelectorAll('[data-slot="folder"]').length !== 100 || document.querySelectorAll('[data-slot="note-card"]').length !== 500) throw Error("Incomplete sample")
    const distance = document.documentElement.scrollHeight - innerHeight
    if (distance < innerHeight) throw Error("No scroll range")
    const times = []
    for (let i = 0; i < 20; i++) await frame()
    let previous = await frame()
    for (let i = 1; i <= 480; i++) {
      scrollTo(0, distance * (1 - Math.abs(i - 240) / 240))
      const now = await frame()
      times.push(now - previous)
      previous = now
      if (i === 240 && Math.abs(scrollY - distance) > 1) throw Error("Did not reach final note")
    }
    times.sort((a, b) => a - b)
    return { browser: navigator.userAgent.match(/HeadlessChrome\/\S+/)?.[0], distance, frames: times.length,
      median: times[239].toFixed(2), p95: times[455].toFixed(2) }
  })
  const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim()
  console.log(`${commit} · ${platform()} ${arch()} · ${cpus()[0].model} · Node ${process.version} · ${stats.browser}`)
  console.log(`100 folders + 500 cards · 1280×900 · ${stats.distance} px down and back · n=${stats.frames} median ${stats.median} ms p95 ${stats.p95} ms`)
  if (Number(stats.p95) > 20) process.exitCode = 1
} finally { await page.close() }
