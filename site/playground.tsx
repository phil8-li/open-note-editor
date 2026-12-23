import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { createRoot, type Root } from "react-dom/client"
import {
  NoteEditor,
  startSiriWaveAnticipation,
  type FormatTransitionStyle,
  type NoteEditorFormatHandle,
  type NoteEditorSnapshot,
  type NoteEditorVoiceHandle,
  type SiriWaveAnticipationHandle,
  type SiriWaveHandoff,
  type TextJustifyMode,
} from "../src/index.ts"
import { proposeNoteFormat } from "../src/core.ts"
import {
  ALIGNMENT_OPTIONS,
  TRANSITION_OPTIONS,
  VOICE_SAMPLES,
  createStaticVoiceProvider,
  detectBrowserSpeechKind,
  makeRawNotes,
  originOfElement,
  requestClientFormat,
  rulesFormatter,
  type DemoNote,
} from "./demo-shared.ts"
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "../src/editor.css"
import "./playground.css"

export type MountOptions = {
  focusOnMount?: boolean
  initialLang?: "en" | "zh"
  triggerFormat?: boolean
  triggerRejection?: boolean
}

type RejectionState = {
  open: boolean
  message: string
}

function voiceSummaryText(): string {
  const kind = detectBrowserSpeechKind()
  if (kind === "browser-on-device") return "Bilingual rules · On-device browser speech available"
  if (kind === "browser-managed") return "Bilingual rules · Browser speech available (uses browser service when invoked)"
  return "Bilingual rules · Load a sample transcript (Web Speech unavailable in this browser)"
}

function extractInlineText(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  let out = ""
  for (const part of content) {
    if (typeof part === "string") out += part
    else if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
      out += (part as { text: string }).text
    }
  }
  return out
}

function collectBlockTexts(blocks: unknown, out: string[] = []): string[] {
  if (!Array.isArray(blocks)) return out
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue
    const rec = block as { content?: unknown; children?: unknown }
    const text = extractInlineText(rec.content)
    if (text) out.push(text)
    if (Array.isArray(rec.children) && rec.children.length) {
      collectBlockTexts(rec.children, out)
    }
  }
  return out
}

function countNoteStats(blocks: unknown, locale: "en" | "zh"): { words: number; graphemes: number } {
  const texts = collectBlockTexts(blocks)
  let words = 0
  let graphemes = 0
  const hasSegmenter = typeof Intl !== "undefined" && "Segmenter" in Intl
  const graphemeSeg = hasSegmenter ? new Intl.Segmenter(locale, { granularity: "grapheme" }) : null
  const wordSeg = hasSegmenter ? new Intl.Segmenter(locale, { granularity: "word" }) : null
  for (const text of texts) {
    graphemes += graphemeSeg ? [...graphemeSeg.segment(text)].length : [...text].length
    if (wordSeg) {
      for (const part of wordSeg.segment(text)) {
        if (part.isWordLike) words += 1
      }
    } else {
      words += text.trim().split(/\s+/u).filter(Boolean).length
    }
  }
  return { words, graphemes }
}

const ALIGN_SHORT_LABELS: Record<TextJustifyMode, string> = {
  left: "Left",
  "fast-justify": "Fast-justify",
  "native-justify": "Native",
}

const NOTE_SHORT_LABELS: Record<string, string> = {
  "editorial-essay": "Editorial",
  "product-review": "Product",
  "bilingual-sync": "EN + 中文",
  "voice-sync": "Voice",
}

function EmbeddedPlayground({ initialOpts }: { initialOpts: MountOptions }) {
  const [sheetTone, setSheetTone] = useState<"paper" | "dark">("paper")
  const [transition, setTransition] = useState<FormatTransitionStyle>("siri-wave")
  const [alignment, setAlignment] = useState<TextJustifyMode>("fast-justify")
  const [sampleMode, setSampleMode] = useState<"stream" | "instant">("stream")
  const [notes, setNotes] = useState<DemoNote[]>(() => makeRawNotes())
  const [activeId, setActiveId] = useState<string>(
    initialOpts.initialLang === "zh" ? "bilingual-sync" : "editorial-essay",
  )
  const [resetVersion, setResetVersion] = useState(0)
  const [canReplay, setCanReplay] = useState(false)
  const [formatting, setFormatting] = useState(false)
  const [lastEnglishId, setLastEnglishId] = useState<string>("editorial-essay")
  const [rejection, setRejection] = useState<RejectionState>({ open: false, message: "" })
  const [testingReject, setTestingReject] = useState(false)

  const voiceProvider = useMemo(() => createStaticVoiceProvider(), [])
  const voiceHandle = useRef<NoteEditorVoiceHandle | null>(null)
  const formatHandle = useRef<NoteEditorFormatHandle | null>(null)
  const formatBtnRef = useRef<HTMLButtonElement>(null)
  const replayBtnRef = useRef<HTMLButtonElement>(null)
  const editorHostRef = useRef<HTMLDivElement>(null)
  const anticipationRef = useRef<SiriWaveAnticipationHandle | null>(null)
  const anticipationCleanupRef = useRef<(() => void) | null>(null)
  const handoffRef = useRef<{ handoff: SiriWaveHandoff; timer: ReturnType<typeof setTimeout> } | null>(null)
  const handledInitialRef = useRef(false)

  const note = notes.find(entry => entry.id === activeId) ?? notes[0]
  const isVoiceTab = note.id === "voice-sync"
  const isZh = note.id === "bilingual-sync"
  const editorTheme = sheetTone === "dark" ? "dark" : "light"

  const stats = useMemo(
    () => countNoteStats(note.blocks, isZh ? "zh" : "en"),
    [note.blocks, isZh],
  )

  // Keep ODS/Radix portals (mounted on document.body) matched to the active sheet tone
  // without altering the landing page's own warm alabaster --bg/--text tokens.
  useEffect(() => {
    const root = document.documentElement
    root.classList.add("theme-switching")
    root.classList.toggle("dark", sheetTone === "dark")
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => root.classList.remove("theme-switching"))
    })
    return () => cancelAnimationFrame(id)
  }, [sheetTone])

  const clearAnticipation = () => {
    anticipationCleanupRef.current?.()
    anticipationCleanupRef.current = null
    anticipationRef.current?.cancel()
    anticipationRef.current = null
  }
  const clearHandoff = () => {
    if (handoffRef.current) {
      clearTimeout(handoffRef.current.timer)
      handoffRef.current = null
    }
  }

  useEffect(() => () => {
    clearAnticipation()
    clearHandoff()
  }, [])

  useEffect(() => {
    clearAnticipation()
    clearHandoff()
  }, [transition, activeId, resetVersion])

  const selectNote = (id: string) => {
    setActiveId(id)
    if (id !== "bilingual-sync") setLastEnglishId(id)
  }

  const switchLang = (lang: "en" | "zh") => {
    if (lang === "zh") {
      setActiveId("bilingual-sync")
    } else if (activeId === "bilingual-sync") {
      setActiveId(lastEnglishId === "bilingual-sync" ? "editorial-essay" : lastEnglishId)
    }
  }

  const saveSnapshot = (id: string, snapshot: NoteEditorSnapshot) => {
    setNotes(current => current.map(entry => (
      entry.id === id
        ? { ...entry, blocks: snapshot.blocks, records: snapshot.voiceRecords ?? entry.records }
        : entry
    )))
  }

  const resetCurrentNote = () => {
    clearAnticipation()
    clearHandoff()
    const fresh = makeRawNotes().find(entry => entry.id === note.id)
    if (!fresh) return
    setNotes(current => current.map(entry => (entry.id === note.id ? fresh : entry)))
    setResetVersion(v => v + 1)
    setCanReplay(false)
  }

  const runRejectionTest = async () => {
    if (testingReject) return
    if (rejection.open) {
      setRejection({ open: false, message: "" })
      return
    }
    setTestingReject(true)
    try {
      const probe = [{ id: "probe-1", kind: "paragraph" as const, text: "Existing list items cannot be split." }]
      await proposeNoteFormat(probe, async () => JSON.stringify({
        blocks: [
          {
            id: "probe-1",
            segments: [{ kind: "paragraph", text: "Existing list items can't be split." }],
          },
        ],
      }))
      setRejection({ open: true, message: "Unexpectedly accepted." })
    } catch (err) {
      const message = err instanceof Error ? err.message : "Exact-text check rejected the rewrite."
      setRejection({ open: true, message })
    } finally {
      setTestingReject(false)
    }
  }

  const runFormat = async () => {
    if (formatting || !formatHandle.current) return
    if (rejection.open) setRejection({ open: false, message: "" })
    setFormatting(true)
    try {
      await formatHandle.current.format({
        style: transition,
        origin: originOfElement(formatBtnRef.current),
      })
    } finally {
      setFormatting(false)
    }
  }

  // Carry over any early click recorded on the SSR-painted sheet before hydration finished.
  useEffect(() => {
    if (handledInitialRef.current) return
    handledInitialRef.current = true
    if (initialOpts.triggerRejection) {
      void runRejectionTest()
    }
    if (initialOpts.triggerFormat && !isVoiceTab) {
      setTimeout(() => { void runFormat() }, 120)
    } else if (initialOpts.focusOnMount) {
      requestAnimationFrame(() => {
        editorHostRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus({ preventScroll: true })
      })
    }
  })

  const onReplayPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (transition !== "siri-wave" || !canReplay || event.button !== 0) return
    const button = replayBtnRef.current
    const bodyEl = editorHostRef.current?.querySelector<HTMLElement>(".one-editor .one-body")
    const origin = originOfElement(button)
    if (!button || !bodyEl || !origin) return
    clearAnticipation()
    clearHandoff()
    const anticipation = startSiriWaveAnticipation({
      stageEl: bodyEl,
      targetEl: bodyEl.querySelector<HTMLElement>(".one-note-live") ?? bodyEl,
      origin,
      pointerEvent: event.nativeEvent,
      theme: editorTheme,
    })
    anticipationRef.current = anticipation
    const win = button.ownerDocument.defaultView
    if (!win) return
    const onMove = (e: PointerEvent) => anticipation.update(e)
    const onCancel = () => clearAnticipation()
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") clearAnticipation() }
    const onUp = (e: PointerEvent) => {
      anticipationCleanupRef.current?.()
      anticipationCleanupRef.current = null
      const activeAnt = anticipationRef.current
      anticipationRef.current = null
      if (!activeAnt) return
      const target = e.target as Node | null
      if (target && button.contains(target)) {
        const handoff = activeAnt.release()
        clearHandoff()
        const timer = setTimeout(() => { handoffRef.current = null }, 300)
        handoffRef.current = { handoff, timer }
      } else {
        activeAnt.cancel()
      }
    }
    win.addEventListener("pointermove", onMove)
    win.addEventListener("pointerup", onUp, true)
    win.addEventListener("pointercancel", onCancel, true)
    win.addEventListener("keydown", onKeyDown, true)
    anticipationCleanupRef.current = () => {
      win.removeEventListener("pointermove", onMove)
      win.removeEventListener("pointerup", onUp, true)
      win.removeEventListener("pointercancel", onCancel, true)
      win.removeEventListener("keydown", onKeyDown, true)
    }
  }

  const onReplayClick = () => {
    if (!canReplay) return
    let handoff: SiriWaveHandoff | undefined
    if (handoffRef.current) {
      handoff = handoffRef.current.handoff
      clearHandoff()
    } else if (anticipationRef.current) {
      anticipationCleanupRef.current?.()
      anticipationCleanupRef.current = null
      handoff = anticipationRef.current.release()
      anticipationRef.current = null
    }
    formatHandle.current?.replayLastTransition({
      style: transition,
      origin: handoff?.origin ?? originOfElement(replayBtnRef.current),
      pressure: handoff?.pressure,
      handoff,
    })
  }

  const voiceBar = (
    <div className="pg-voice-bar" role="region" aria-label="Voice mode controls">
      <div className="pg-voice-top">
        <p className="pg-voice-status">
          <span className="pg-voice-dot" aria-hidden="true" />
          <span>{voiceSummaryText()}</span>
        </p>
        <div className="pg-seg pg-seg-sm" role="group" aria-label="Sample playback mode">
          <button type="button" aria-pressed={sampleMode === "stream"} onClick={() => setSampleMode("stream")}>
            Stream
          </button>
          <button type="button" aria-pressed={sampleMode === "instant"} onClick={() => setSampleMode("instant")}>
            Instant
          </button>
        </div>
      </div>
      <div className="pg-voice-samples">
        <span className="pg-meta-label">Voice samples</span>
        {VOICE_SAMPLES.map(item => (
          <button
            key={item.id}
            type="button"
            className="pg-chip-btn"
            onClick={() => voiceHandle.current?.loadSample(item.text, { mode: sampleMode })}
          >
            {item.label}
          </button>
        ))}
        <span className="pg-voice-note">
          Audio file transcription and local Qwen3 models run locally via <code>npm run voice:server</code> on Apple Silicon.
        </span>
      </div>
    </div>
  )

  return (
    <div className="pg-workbench" data-sheet-tone={sheetTone} data-voice-tab={isVoiceTab ? "true" : undefined}>
      <div className="pg-toolbar-dock">
        <div className="pg-bar">
          <div className="pg-bar-left">
            {!isVoiceTab ? (
              <button
                ref={formatBtnRef}
                type="button"
                className="pg-format-btn"
                aria-disabled={formatting || undefined}
                onClick={() => { void runFormat() }}
              >
                <span className="pg-btn-stack">
                  <span className={formatting ? "is-hidden" : undefined}>Format note</span>
                  <span className={formatting ? undefined : "is-hidden"} aria-hidden={!formatting}>Formatting…</span>
                </span>
              </button>
            ) : (
              <span className="pg-voice-pill">Voice mode</span>
            )}

            <div className="pg-seg pg-lang-seg" role="group" aria-label="Sample language">
              <button type="button" aria-pressed={!isZh} onClick={() => switchLang("en")}>
                EN
              </button>
              <button type="button" aria-pressed={isZh} onClick={() => switchLang("zh")}>
                中文
              </button>
            </div>

            <span className="pg-measure-meta">
              62ch &middot; {stats.words.toLocaleString("en-US")} {stats.words === 1 ? "word" : "words"} &middot; {stats.graphemes.toLocaleString("en-US")} {stats.graphemes === 1 ? "grapheme" : "graphemes"}
            </span>
          </div>

          <button
            type="button"
            className="pg-verify-chip"
            data-rejected={rejection.open ? "true" : "false"}
            aria-expanded={rejection.open}
            aria-controls="pg-reject-banner"
            onClick={() => { void runRejectionTest() }}
          >
            <span className="pg-verify-dot" aria-hidden="true" />
            <span>
              {rejection.open ? "Rewrite rejected · Hide" : "0 words altered · Test rejection"}
            </span>
          </button>
        </div>

        {rejection.open ? (
          <div className="pg-reject-banner" id="pg-reject-banner" role="status" aria-live="polite">
            <p className="pg-reject-copy">
              <strong>Rejected by <code>proposeNoteFormat</code>:</strong>{" "}
              changing <del>cannot</del> to <ins>can't</ins> failed exact-text matching.{" "}
              <span className="pg-reject-err">{rejection.message}</span>
            </p>
            <button
              type="button"
              className="pg-reject-dismiss"
              onClick={() => setRejection({ open: false, message: "" })}
            >
              Dismiss
            </button>
          </div>
        ) : null}

        <div className="pg-rail">
          <div className="pg-notes-seg" role="group" aria-label="Sample notes">
            {notes.map(entry => (
              <button
                key={entry.id}
                type="button"
                title={entry.title}
                aria-pressed={entry.id === activeId}
                onClick={() => selectNote(entry.id)}
              >
                {NOTE_SHORT_LABELS[entry.id] ?? entry.title}
                {entry.records.length > 0 ? (
                  <>
                    <span className="pg-count" aria-hidden="true">{entry.records.length}</span>
                    <span className="visually-hidden">, {entry.records.length} saved voice transcripts</span>
                  </>
                ) : null}
              </button>
            ))}
          </div>

          <label className="pg-note-select-wrap">
            <span className="visually-hidden">Select sample note</span>
            <select
              className="pg-note-select"
              value={activeId}
              onChange={event => selectNote(event.target.value)}
            >
              {notes.map(entry => (
                <option key={entry.id} value={entry.id}>
                  {entry.title}{entry.records.length > 0 ? ` (${entry.records.length})` : ""}
                </option>
              ))}
            </select>
          </label>

          <div className="pg-rail-controls">
            <div className="pg-seg pg-seg-sm" role="group" aria-label="Transition style">
              {TRANSITION_OPTIONS.map(option => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={transition === option.value}
                  onClick={() => setTransition(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>

            <div className="pg-seg pg-seg-sm" role="group" aria-label="Text justification">
              {ALIGNMENT_OPTIONS.map(option => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={alignment === option.value}
                  onClick={() => setAlignment(option.value)}
                >
                  {ALIGN_SHORT_LABELS[option.value]}
                </button>
              ))}
            </div>

            <div className="pg-seg pg-seg-sm" role="group" aria-label="Sheet tone">
              <button type="button" aria-pressed={sheetTone === "paper"} onClick={() => setSheetTone("paper")}>
                Paper
              </button>
              <button type="button" aria-pressed={sheetTone === "dark"} onClick={() => setSheetTone("dark")}>
                Dark
              </button>
            </div>

            <div className="pg-sub-actions">
              <button
                ref={replayBtnRef}
                type="button"
                className="pg-text-btn"
                disabled={!canReplay}
                onPointerDown={onReplayPointerDown}
                onClick={onReplayClick}
              >
                Replay
              </button>
              {!isVoiceTab ? (
                <button type="button" className="pg-text-btn" onClick={resetCurrentNote}>
                  Reset
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      <div className="pg-sheet" data-sheet-tone={sheetTone}>
        <div className="pg-host" ref={editorHostRef}>
          <span className="pg-measure-tick" aria-hidden="true">62ch</span>
          {isVoiceTab ? voiceBar : null}
          <NoteEditor
            key={`${note.id}-${resetVersion}`}
            noteId={`pg-${note.id}-${resetVersion}`}
            label={note.title}
            initialBlocks={note.blocks?.map(block => ({ ...block }))}
            initialVoiceRecords={note.records}
            theme={editorTheme}
            formatTransition={transition}
            textJustify={alignment}
            formatReviewMode="inline"
            requestFormat={requestClientFormat}
            formatHandleRef={formatHandle}
            onCanReplayChange={setCanReplay}
            voice={voiceProvider}
            voiceHandleRef={voiceHandle}
            formatVoice={rulesFormatter}
            onChange={snapshot => saveSnapshot(note.id, snapshot)}
          />
          {!isVoiceTab ? voiceBar : null}
        </div>
      </div>
    </div>
  )
}

let mountedRoot: Root | null = null

export function mountPlayground(container: HTMLElement, options: MountOptions = {}) {
  if (mountedRoot) return
  container.innerHTML = ""
  mountedRoot = createRoot(container)
  mountedRoot.render(<EmbeddedPlayground initialOpts={options} />)
}
