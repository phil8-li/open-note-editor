import "@phil8-li/open-design-system/compiled-tailwind.css"
import "../src/editor.css"
import "./motion-lab.css"
import { useCallback, useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import {
  FORMAT_TRANSITION_DURATIONS,
  FORMAT_TRANSITION_STYLES,
  runFormatTransition,
  type FormatTransitionBlock,
  type FormatTransitionHandle,
  type FormatTransitionScheduler,
  type FormatTransitionStyle,
} from "../src/format-transition.ts"

type LabStyle = "siri-wave" | "ink" | "blueprint" | "gemini"

type LabBlock = {
  id: string
  type: "paragraph" | "heading" | "bulletListItem" | "numberedListItem" | "checkListItem" | "quote"
  level?: 2 | 3
  checked?: boolean
  text: string
  link?: { label: string; href: string; before: string; after: string }
}

type LabNote = {
  id: string
  label: string
  group: "preset" | "sequence"
  languages: readonly ("en" | "zh")[]
  raw: readonly LabBlock[]
  formatted: readonly LabBlock[]
}

const STYLES: readonly { id: LabStyle; label: string; note: string }[] = [
  { id: "siri-wave", label: "siri-wave", note: "default · refractive wave" },
  { id: "ink", label: "ink", note: "brush · monochrome" },
  { id: "blueprint", label: "blueprint", note: "dotted drafting lines" },
  { id: "gemini", label: "gemini", note: "cool shimmer lines" },
]

function makeNote(
  id: string,
  label: string,
  group: "preset" | "sequence",
  languages: readonly ("en" | "zh")[],
  formatted: readonly LabBlock[],
  preserveTypes: ReadonlySet<string> = new Set(["checkListItem", "quote"]),
): LabNote {
  const raw = formatted.map(b => (
    preserveTypes.has(b.type)
      ? { ...b }
      : { id: b.id, type: "paragraph" as const, text: b.text, ...(b.link ? { link: b.link } : {}) }
  ))
  return { id, label, group, languages, raw, formatted }
}

const PRESET_NOTES: readonly LabNote[] = [
  makeNote("mixed", "Mixed bilingual", "preset", ["en", "zh"], [
    { id: "m-h1", type: "heading", level: 2, text: "Quarterly release notes" },
    { id: "m-p1", type: "paragraph", text: "The editor keeps every word unchanged when turning rough drafts into clean structure. This line wraps cleanly to test café accents and baseline rhythm." },
    { id: "m-b1", type: "bulletListItem", text: "Capture visible lines with a small margin" },
    { id: "m-b2", type: "bulletListItem", text: "Cancel immediately on typing or resize" },
    { id: "m-zh-h", type: "heading", level: 3, text: "中文排版与混合内容" },
    { id: "m-zh-p", type: "paragraph", text: "在自动排版时保留每一个汉字与英文词组，例如 WebGL2 shader 与 Metal 管线，不拆分词语也不丢失标点。" },
    { id: "m-n1", type: "numberedListItem", text: "Render both text states once" },
    { id: "m-n2", type: "numberedListItem", text: "Animate only the letterforms" },
    { id: "m-c1", type: "checkListItem", checked: true, text: "Reduced motion crossfade" },
    { id: "m-c2", type: "checkListItem", checked: false, text: "Selection-only pixel diff" },
    { id: "m-q", type: "quote", text: "Only the letters move. Empty space stays empty." },
    {
      id: "m-l",
      type: "paragraph",
      text: "See the motion specification for limits.",
      link: { before: "See the ", label: "motion specification", href: "https://example.com/motion", after: " for limits." },
    },
  ]),
  makeNote("en", "English", "preset", ["en"], [
    { id: "e-h1", type: "heading", level: 2, text: "Architecture review" },
    { id: "e-p1", type: "paragraph", text: "Auto format turns plain text into a structured note. Short lines become headings and runs of lines become lists without changing or dropping any word." },
    { id: "e-b1", type: "bulletListItem", text: "Fast start with a soft landing" },
    { id: "e-b2", type: "bulletListItem", text: "Every word changes where it sits" },
    { id: "e-b3", type: "bulletListItem", text: "Untouched text stays still, pixel for pixel" },
    { id: "e-q", type: "quote", text: "Rich up close, quiet from a distance." },
  ]),
  makeNote("zh", "中文", "preset", ["zh"], [
    { id: "z-h1", type: "heading", level: 2, text: "会议纪要与行动项" },
    { id: "z-p1", type: "paragraph", text: "自动排版只改变文档结构，不改写原始文字。短句会成为标题，连续条目会整理成列表，方便快速回看与分享。" },
    { id: "z-b1", type: "bulletListItem", text: "确认浅色与深色模式的文字对比度" },
    { id: "z-b2", type: "bulletListItem", text: "在输入任意按键时立即结束动画" },
    { id: "z-b3", type: "bulletListItem", text: "保持撤回操作一步完成" },
  ]),
]

const TEN_NOTES: readonly LabNote[] = [
  makeNote("n01", "1. Morning check-in", "sequence", ["en"], [
    { id: "n1-h", type: "heading", level: 2, text: "Morning check-in" },
    { id: "n1-p", type: "paragraph", text: "Keep the note calm and legible from start to finish." },
    { id: "n1-b1", type: "bulletListItem", text: "Finish the recorder" },
    { id: "n1-b2", type: "bulletListItem", text: "Inspect dark mode strips" },
  ]),
  makeNote("n02", "2. Field notes", "sequence", ["en", "zh"], [
    { id: "n2-h", type: "heading", level: 2, text: "Harbor field notes" },
    { id: "n2-p", type: "paragraph", text: "At sunrise the tide slipped beneath the cedar pier while gulls circled the outer buoy. 晨光里的木桥非常安静。" },
    { id: "n2-b1", type: "bulletListItem", text: "Measure wind drift near the rail" },
    { id: "n2-b2", type: "bulletListItem", text: "Sketch the lantern glass reflection" },
  ]),
  makeNote("n03", "3. Rollout steps", "sequence", ["en"], [
    { id: "n3-h", type: "heading", level: 2, text: "Rollout steps" },
    { id: "n3-1", type: "numberedListItem", text: "Enable the option behind a flag" },
    { id: "n3-2", type: "numberedListItem", text: "Verify keyboard undo recovery" },
    { id: "n3-3", type: "numberedListItem", text: "Open to the full beta cohort" },
  ]),
  makeNote("n04", "4. Design critique", "sequence", ["en"], [
    { id: "n4-h", type: "heading", level: 2, text: "Typography critique" },
    { id: "n4-p", type: "paragraph", text: "Reviewers noticed the first heading settled smoothly, while the last line lingered a touch too long." },
    { id: "n4-q", type: "quote", text: "The last quarter of the motion should be almost invisible." },
  ]),
  makeNote("n05", "5. 产品周会", "sequence", ["zh"], [
    { id: "n5-h", type: "heading", level: 2, text: "本周进展" },
    { id: "n5-b1", type: "bulletListItem", text: "完成离线同步压力测试" },
    { id: "n5-b2", type: "bulletListItem", text: "统一双端动效常量生成脚本" },
    { id: "n5-b3", type: "bulletListItem", text: "核对长文档窗口滚动行为" },
  ]),
  makeNote("n06", "6. Debugging log", "sequence", ["en"], [
    { id: "n6-h", type: "heading", level: 2, text: "Underline rounding bug" },
    { id: "n6-p", type: "paragraph", text: "Comparing a static stage with zero animation showed a single pixel alternating by five channel steps between frames." },
    { id: "n6-c1", type: "checkListItem", checked: true, text: "Reproduce on static control" },
    { id: "n6-c2", type: "checkListItem", checked: true, text: "Wait two compositor frames" },
  ]),
  makeNote("n07", "7. Travel packing", "sequence", ["en"], [
    { id: "n7-h", type: "heading", level: 2, text: "Packing list" },
    { id: "n7-b1", type: "bulletListItem", text: "Compact rain jacket" },
    { id: "n7-b2", type: "bulletListItem", text: "Paper notebook and fountain pen" },
    { id: "n7-b3", type: "bulletListItem", text: "Short braided charging cable" },
  ]),
  makeNote("n08", "8. Reading excerpt", "sequence", ["en"], [
    { id: "n8-h", type: "heading", level: 2, text: "Paper and ink" },
    { id: "n8-p", type: "paragraph", text: "Dry fibers catch the edge of a loaded brush and pull the wet line slightly outward before the surface sets." },
    { id: "n8-h2", type: "heading", level: 3, text: "Observation" },
    { id: "n8-p2", type: "paragraph", text: "Grain belongs to the page, never sliding with the hand." },
  ]),
  makeNote("n09", "9. 发布检查", "sequence", ["en", "zh"], [
    { id: "n9-h", type: "heading", level: 2, text: "Release checklist" },
    { id: "n9-c1", type: "checkListItem", checked: false, text: "运行同步脚本 --check" },
    { id: "n9-c2", type: "checkListItem", checked: false, text: "确认包体积在限制内" },
    { id: "n9-c3", type: "checkListItem", checked: false, text: "检查暗色模式链接颜色" },
  ]),
  makeNote("n10", "10. Weekend recipe", "sequence", ["en"], [
    { id: "n10-h", type: "heading", level: 2, text: "Roasted citrus tart" },
    { id: "n10-1", type: "numberedListItem", text: "Chill the pastry shell for twenty minutes" },
    { id: "n10-2", type: "numberedListItem", text: "Whisk eggs, honey, and fresh zest until smooth" },
    { id: "n10-3", type: "numberedListItem", text: "Bake slowly until the center barely sets" },
  ]),
]

type FrameStats = {
  frames: number
  p50: number
  p95: number
  max: number
  wallMs: number
  renderer: string
}

function isStyleRegistered(style: LabStyle): style is FormatTransitionStyle {
  return (FORMAT_TRANSITION_STYLES as readonly string[]).includes(style)
}

function renderBlocks(blocks: readonly LabBlock[], kind: "raw" | "fmt", theme: "light" | "dark") {
  let num = 0
  return (
    <div className="bn-container bn-root one-note" data-ml-kind={kind} data-color-scheme={theme}>
      <div className="bn-editor">
        <div className="bn-block-group" data-node-type="blockGroup">
          {blocks.map(b => {
            if (b.type === "numberedListItem") num++
            else num = 0
            return (
              <div key={b.id} className="bn-block-outer" data-node-type="blockOuter" data-id={b.id}
                data-voice-block-id={b.id} data-voice-block-type={b.type}
                {...(b.type === "heading" ? { "data-level": String(b.level ?? 2) } : {})}>
                <div className="bn-block" data-node-type="blockContainer" data-id={b.id}>
                  <div className="bn-block-content" data-content-type={b.type}
                    {...(b.type === "heading" ? { "data-level": String(b.level ?? 2) } : {})}
                    {...(b.type === "numberedListItem" ? { "data-index": String(num) } : {})}
                    {...(b.type === "checkListItem" ? { "data-checked": b.checked ? "true" : "false" } : {})}>
                    {b.type === "checkListItem" && (
                      <span className={`ml-check${b.checked ? " is-checked" : ""}`} aria-hidden="true" />
                    )}
                    <div className="bn-inline-content">
                      {b.link ? (
                        <>
                          {b.link.before}
                          <a href={b.link.href} onClick={e => e.preventDefault()}>{b.link.label}</a>
                          {b.link.after}
                        </>
                      ) : b.text}
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function makeScaledScheduler(speed: number, onInterval: (dt: number) => void, rootEl: HTMLElement): FormatTransitionScheduler {
  const realStart = performance.now()
  let prev: number | null = null
  const virtualNow = () => realStart + (performance.now() - realStart) * speed
  return {
    now: virtualNow,
    requestFrame: cb => requestAnimationFrame(() => {
      const now = performance.now()
      if (prev !== null) onInterval(now - prev)
      prev = now
      try {
        for (const anim of rootEl.getAnimations({ subtree: true })) {
          if (anim.playbackRate !== speed) anim.playbackRate = speed
        }
      } catch {}
      cb(virtualNow())
    }),
    cancelFrame: id => cancelAnimationFrame(id as number),
  }
}

type PaneHandle = { play: (seed: number, showRawFirst?: boolean) => Promise<void>; stop: () => void; showRaw: () => void }

function StylePane({
  style, label, noteTag, note, theme, speed, reducedMotion, nextSeed, register,
}: {
  style: LabStyle
  label: string
  noteTag: string
  note: LabNote
  theme: "light" | "dark"
  speed: 1 | 0.25
  reducedMotion: boolean
  nextSeed: () => number
  register: (id: LabStyle, handle: PaneHandle | null) => void
}) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const rawRef = useRef<HTMLDivElement | null>(null)
  const fmtRef = useRef<HTMLDivElement | null>(null)
  const activeRef = useRef<FormatTransitionHandle | null>(null)
  const [pose, setPose] = useState<"formatted" | "raw" | "animating">("formatted")
  const [stats, setStats] = useState<FrameStats | null>(null)
  const available = isStyleRegistered(style)
  const nominalMs = available ? FORMAT_TRANSITION_DURATIONS[style].forward : 0

  const stop = useCallback(() => {
    activeRef.current?.cancel()
    activeRef.current = null
    setPose("formatted")
  }, [])

  const showRaw = useCallback(() => {
    activeRef.current?.cancel()
    activeRef.current = null
    setPose("raw")
  }, [])

  const play = useCallback(async (seed: number, _showRawFirst = true) => {
    if (!available) return
    const stageEl = stageRef.current
    const rawEl = rawRef.current
    const fmtEl = fmtRef.current
    if (!stageEl || !rawEl || !fmtEl) return
    activeRef.current?.cancel()
    rawEl.style.visibility = "visible"
    rawEl.style.opacity = "1"
    fmtEl.style.visibility = "visible"
    fmtEl.style.opacity = "1"
    setPose("animating")

    const intervals: number[] = []
    const t0 = performance.now()
    const scheduler = makeScaledScheduler(speed, dt => intervals.push(dt), stageEl)
    const formattedBlocks: FormatTransitionBlock[] = note.formatted.map(b => ({
      id: b.id, type: b.type, ...(b.level ? { level: b.level } : {}), ...(typeof b.checked === "boolean" ? { checked: b.checked } : {}), text: b.text,
    }))
    const handle = runFormatTransition(style as FormatTransitionStyle, {
      stageEl,
      rawEl,
      formattedEl: fmtEl,
      rawTranscript: note.raw.map(b => b.text).join("\n"),
      formattedBlocks,
      detectedLanguages: note.languages,
      theme,
      reducedMotion,
      origin: { x: stageEl.clientWidth * 0.5, y: 8, coordinateSpace: "stage" },
      scheduler,
      seed,
    })
    activeRef.current = handle
    const outcome = await handle.finished
    if (activeRef.current !== handle) return
    activeRef.current = null
    const wallMs = performance.now() - t0
    setPose("formatted")
    if (outcome === "completed") {
      intervals.sort((a, b) => a - b)
      const pick = (p: number) => intervals.length ? intervals[Math.min(intervals.length - 1, Math.floor(intervals.length * p))] : 0
      const renderer = (handle as { renderer?: string }).renderer ?? "dom"
      setStats({
        frames: intervals.length,
        p50: pick(0.5),
        p95: pick(0.95),
        max: pick(1),
        wallMs,
        renderer,
      })
    }
  }, [available, note, reducedMotion, speed, style, theme])

  useEffect(() => {
    register(style, { play, stop, showRaw })
    return () => {
      activeRef.current?.cancel()
      register(style, null)
    }
  }, [play, register, showRaw, stop, style])

  return (
    <article className="ml-card">
      <div className="ml-card-head">
        <div className="ml-card-title">
          <span className="ml-card-name">{label}</span>
          <span className="ml-card-tag">{available ? `${noteTag} · ${reducedMotion ? 160 : nominalMs} ms` : "pending integration"}</span>
        </div>
        <button type="button" className="ml-btn" disabled={!available} onClick={() => void play(nextSeed())}>
          Play
        </button>
      </div>
      <div className="ml-stage-wrap one-editor" data-color-scheme={theme}>
        {available ? (
          <div className="ml-pane" ref={stageRef}>
            <div className="ml-pane-raw" ref={rawRef} style={{ visibility: pose === "formatted" ? "hidden" : "visible", opacity: pose === "formatted" ? 0 : 1 }}>
              {renderBlocks(note.raw, "raw", theme)}
            </div>
            <div className="ml-pane-fmt" ref={fmtRef} style={{ visibility: pose === "raw" ? "hidden" : "visible", opacity: pose === "raw" ? 0 : 1 }}>
              {renderBlocks(note.formatted, "fmt", theme)}
            </div>
          </div>
        ) : (
          <div className="ml-unavailable">
            Style <code>ink</code> becomes active automatically once registered in <code>FORMAT_TRANSITION_STYLES</code>.
          </div>
        )}
      </div>
      <div className="ml-card-metrics">
        {stats ? (
          <>
            <span>{stats.renderer}</span>
            <span>{stats.frames} frames</span>
            <span>p50 {stats.p50.toFixed(1)} ms</span>
            <span>p95 {stats.p95.toFixed(1)} ms</span>
            <span>max {stats.max.toFixed(1)} ms</span>
            <span>wall {Math.round(stats.wallMs)} ms</span>
          </>
        ) : (
          <span>Ready — press Play all to measure frame times</span>
        )}
      </div>
    </article>
  )
}

function MotionLab() {
  const [dark, setDark] = useState(false)
  const [speed, setSpeed] = useState<1 | 0.25>(1)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [fourUp, setFourUp] = useState(true)
  const [presetId, setPresetId] = useState<string>("mixed")
  const [activeNote, setActiveNote] = useState<LabNote>(PRESET_NOTES[0])
  const [seed, setSeed] = useState<number>(1234)
  const [randomizeSeed, setRandomizeSeed] = useState<boolean>(true)
  const [seqMode, setSeqMode] = useState<"idle" | "repeat20" | "tenNotes">("idle")
  const [paused, setPaused] = useState(false)
  const [statusText, setStatusText] = useState("Idle. Choose a preset or start a repeat test.")

  const panesRef = useRef<Map<LabStyle, PaneHandle>>(new Map())
  const seqAbortRef = useRef(0)
  const pausedRef = useRef(false)
  pausedRef.current = paused

  const register = useCallback((id: LabStyle, handle: PaneHandle | null) => {
    if (handle) panesRef.current.set(id, handle)
    else panesRef.current.delete(id)
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark)
    document.documentElement.setAttribute("data-color-scheme", dark ? "dark" : "light")
  }, [dark])

  const stopSequence = useCallback(() => {
    seqAbortRef.current++
    setSeqMode("idle")
    setPaused(false)
    for (const h of panesRef.current.values()) h.stop()
    setStatusText("Stopped.")
  }, [])

  const sleepCancellable = async (ms: number, token: number) => {
    const step = 100
    let remaining = ms
    while (remaining > 0) {
      if (seqAbortRef.current !== token) return false
      if (!pausedRef.current) remaining -= step
      await new Promise(r => setTimeout(r, step))
    }
    return seqAbortRef.current === token
  }

  const nextSeed = useCallback(() => {
    const useSeed = randomizeSeed ? Math.floor(Math.random() * 0xffffffff) >>> 0 : seed
    setSeed(useSeed)
    return useSeed
  }, [randomizeSeed, seed])

  const playAllOnce = useCallback(async (runSeed?: number) => {
    const useSeed = runSeed ?? nextSeed()
    if (runSeed !== undefined) setSeed(useSeed)
    for (const h of panesRef.current.values()) h.showRaw()
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    await Promise.all([...panesRef.current.values()].map(h => h.play(useSeed)))
  }, [nextSeed])

  const startRepeat20 = async () => {
    stopSequence()
    const token = ++seqAbortRef.current
    setSeqMode("repeat20")
    setPaused(false)
    const note = PRESET_NOTES.find(n => n.id === presetId) ?? PRESET_NOTES[0]
    setActiveNote(note)
    for (let i = 1; i <= 20; i++) {
      if (seqAbortRef.current !== token) return
      const runSeed = randomizeSeed ? ((1234 + i * 7919) >>> 0) : seed
      setStatusText(`Repeat test: run ${i} / 20 · "${note.label}" · seed ${runSeed} · 2 s interval`)
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      await playAllOnce(runSeed)
      if (i < 20) {
        setStatusText(`Repeat test: finished ${i} / 20 · resting 2 s before run ${i + 1}`)
        const ok = await sleepCancellable(2000, token)
        if (!ok) return
      }
    }
    if (seqAbortRef.current === token) {
      setSeqMode("idle")
      setStatusText("Repeat test complete: 20 / 20 runs finished.")
    }
  }

  const startTenNotes = async () => {
    stopSequence()
    const token = ++seqAbortRef.current
    setSeqMode("tenNotes")
    setPaused(false)
    for (let i = 0; i < TEN_NOTES.length; i++) {
      if (seqAbortRef.current !== token) return
      const note = TEN_NOTES[i]
      const runSeed = randomizeSeed ? ((9001 + i * 3571) >>> 0) : seed
      setActiveNote(note)
      setStatusText(`10-note test: ${i + 1} / 10 · ${note.label} · 1 s reading pause`)
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      await playAllOnce(runSeed)
      if (i + 1 < TEN_NOTES.length) {
        setStatusText(`10-note test: reading ${i + 1} / 10 · ${note.label} (1 s)`)
        const ok = await sleepCancellable(1000, token)
        if (!ok) return
      }
    }
    if (seqAbortRef.current === token) {
      setSeqMode("idle")
      setStatusText("10-note test complete: 10 / 10 notes finished.")
    }
  }

  const selectPreset = (id: string) => {
    stopSequence()
    setPresetId(id)
    const found = PRESET_NOTES.find(n => n.id === id)
    if (found) setActiveNote(found)
    setStatusText(`Loaded preset "${found?.label ?? id}".`)
  }

  const theme = dark ? "dark" : "light"

  return (
    <main className="ml-shell">
      <header className="ml-header">
        <div className="ml-title-group">
          <a className="ml-back" href="./index.html">← Editor</a>
          <h1 className="ml-title">Auto Format Motion Lab</h1>
          <p className="ml-subtitle">All styles side by side on the same note, plus the Section 3 repeat tests.</p>
        </div>
        <div className="ml-group">
          <button type="button" className="ml-btn" aria-pressed={fourUp} onClick={() => setFourUp(v => !v)}>
            {fourUp ? "4-up wide" : "2×2 grid"}
          </button>
          <button type="button" className="ml-btn" aria-pressed={dark} onClick={() => setDark(v => !v)}>
            {dark ? "Dark" : "Light"}
          </button>
          <button type="button" className="ml-btn" aria-pressed={reducedMotion} onClick={() => setReducedMotion(v => !v)}>
            Reduced motion
          </button>
        </div>
      </header>

      <section className="ml-controls" aria-label="Playback controls">
        <div className="ml-group">
          <span className="ml-label">Note</span>
          <div className="ml-seg" role="group" aria-label="Note preset">
            {PRESET_NOTES.map(n => (
              <button key={n.id} type="button" aria-pressed={seqMode === "idle" && presetId === n.id}
                onClick={() => selectPreset(n.id)}>
                {n.label}
              </button>
            ))}
          </div>
        </div>

        <div className="ml-group">
          <span className="ml-label">Speed</span>
          <div className="ml-seg" role="group" aria-label="Playback speed">
            <button type="button" aria-pressed={speed === 1} onClick={() => setSpeed(1)}>1×</button>
            <button type="button" aria-pressed={speed === 0.25} onClick={() => setSpeed(0.25)}>0.25×</button>
          </div>
        </div>

        <div className="ml-group">
          <span className="ml-label">Seed</span>
          <input className="ml-seed" type="number" value={seed} aria-label="Seed"
            onChange={e => { setSeed(Number(e.target.value) || 0); setRandomizeSeed(false) }} />
          <button type="button" className="ml-btn" aria-pressed={randomizeSeed} onClick={() => setRandomizeSeed(v => !v)}>
            Vary
          </button>
        </div>

        <div className="ml-group">
          <button type="button" className="ml-btn ml-btn-primary" disabled={seqMode !== "idle"} onClick={() => void playAllOnce()}>
            Play all
          </button>
          <button type="button" className="ml-btn" aria-pressed={seqMode === "repeat20"} onClick={() => void startRepeat20()}>
            20 times in a row
          </button>
          <button type="button" className="ml-btn" aria-pressed={seqMode === "tenNotes"} onClick={() => void startTenNotes()}>
            10 different notes
          </button>
          {seqMode !== "idle" && (
            <>
              <button type="button" className="ml-btn" onClick={() => setPaused(p => !p)}>
                {paused ? "Resume" : "Pause"}
              </button>
              <button type="button" className="ml-btn" onClick={stopSequence}>
                Stop
              </button>
            </>
          )}
        </div>
      </section>

      <div className="ml-status" role="status" aria-live="polite">
        <span><strong>Status:</strong> {statusText}</span>
        <span>{speed === 1 ? "Real speed" : "Quarter speed (0.25×)"} · {theme} · {reducedMotion ? "reduced motion (160 ms)" : "full motion"}</span>
      </div>

      <section className={`ml-grid${fourUp ? " is-four" : ""}`} aria-label="Transition styles">
        {STYLES.map(s => (
          <StylePane
            key={s.id}
            style={s.id}
            label={s.label}
            noteTag={s.note}
            note={activeNote}
            theme={theme}
            speed={speed}
            reducedMotion={reducedMotion}
            nextSeed={nextSeed}
            register={register}
          />
        ))}
      </section>
    </main>
  )
}

createRoot(document.getElementById("root")!).render(<MotionLab />)
