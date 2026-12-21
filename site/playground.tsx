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

function voiceSummaryText(): string {
  const kind = detectBrowserSpeechKind()
  if (kind === "browser-on-device") return "Bilingual rules · On-device browser speech available"
  if (kind === "browser-managed") return "Bilingual rules · Browser speech available (uses browser service when invoked)"
  return "Bilingual rules · Load a sample transcript (Web Speech unavailable in this browser)"
}

function EmbeddedPlayground() {
  const [sheetTone, setSheetTone] = useState<"dark" | "paper">("dark")
  const [transition, setTransition] = useState<FormatTransitionStyle>("siri-wave")
  const [alignment, setAlignment] = useState<TextJustifyMode>("fast-justify")
  const [sampleMode, setSampleMode] = useState<"stream" | "instant">("stream")
  const [notes, setNotes] = useState<DemoNote[]>(() => makeRawNotes())
  const [activeId, setActiveId] = useState<string>("editorial-essay")
  const [resetVersion, setResetVersion] = useState(0)
  const [canReplay, setCanReplay] = useState(false)
  const [formatting, setFormatting] = useState(false)

  const voiceProvider = useMemo(() => createStaticVoiceProvider(), [])
  const voiceHandle = useRef<NoteEditorVoiceHandle | null>(null)
  const formatHandle = useRef<NoteEditorFormatHandle | null>(null)
  const formatBtnRef = useRef<HTMLButtonElement>(null)
  const replayBtnRef = useRef<HTMLButtonElement>(null)
  const editorHostRef = useRef<HTMLDivElement>(null)
  const anticipationRef = useRef<SiriWaveAnticipationHandle | null>(null)
  const anticipationCleanupRef = useRef<(() => void) | null>(null)
  const handoffRef = useRef<{ handoff: SiriWaveHandoff; timer: ReturnType<typeof setTimeout> } | null>(null)

  const note = notes.find(entry => entry.id === activeId) ?? notes[0]
  const isVoiceTab = note.id === "voice-sync"
  const editorTheme = sheetTone === "dark" ? "dark" : "light"

  // Keep ODS/Radix portals (mounted on document.body) matched to the active sheet tone
  // without altering the landing page's own dark --bg/--text tokens.
  useEffect(() => {
    const root = document.documentElement
    root.classList.add("theme-switching")
    root.classList.toggle("dark", sheetTone === "dark")
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => root.classList.remove("theme-switching"))
    })
    return () => cancelAnimationFrame(id)
  }, [sheetTone])

  // Listen to optional sync events from the footer inspector or capability section.
  useEffect(() => {
    const onTone = (event: Event) => {
      const next = (event as CustomEvent<"dark" | "paper">).detail
      if (next === "dark" || next === "paper") setSheetTone(next)
    }
    const onTransition = (event: Event) => {
      const next = (event as CustomEvent<FormatTransitionStyle>).detail
      if (next === "siri-wave" || next === "gemini" || next === "blueprint") setTransition(next)
    }
    const onAlign = (event: Event) => {
      const next = (event as CustomEvent<TextJustifyMode>).detail
      if (next === "left" || next === "fast-justify" || next === "native-justify") setAlignment(next)
    }
    window.addEventListener("one:sheet-tone", onTone)
    window.addEventListener("one:transition", onTransition)
    window.addEventListener("one:alignment", onAlign)
    return () => {
      window.removeEventListener("one:sheet-tone", onTone)
      window.removeEventListener("one:transition", onTransition)
      window.removeEventListener("one:alignment", onAlign)
    }
  }, [])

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

  const runFormat = async () => {
    if (formatting || !formatHandle.current) return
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
    <div className="pg-workbench" data-sheet-tone={sheetTone}>
      <div className="pg-toolbar-top">
        <div className="pg-notes-seg" role="group" aria-label="Sample notes">
          {notes.map(entry => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={entry.id === activeId}
              onClick={() => setActiveId(entry.id)}
            >
              {entry.title}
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
            onChange={event => setActiveId(event.target.value)}
          >
            {notes.map(entry => (
              <option key={entry.id} value={entry.id}>
                {entry.title}{entry.records.length > 0 ? ` (${entry.records.length})` : ""}
              </option>
            ))}
          </select>
        </label>

        <div className="pg-top-actions">
          <div className="pg-seg" role="group" aria-label="Sheet tone">
            <button type="button" aria-pressed={sheetTone === "dark"} onClick={() => setSheetTone("dark")}>
              Dark
            </button>
            <button type="button" aria-pressed={sheetTone === "paper"} onClick={() => setSheetTone("paper")}>
              Paper
            </button>
          </div>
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
          ) : null}
          <a className="pg-fullscreen-link" href="./demo/">
            Open full screen
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6 3h7v7M13 3 6.5 9.5M10 13H3V6" />
            </svg>
          </a>
        </div>
      </div>

      <div className="pg-toolbar-sub">
        <div className="pg-control-group">
          <span className="pg-meta-label" id="pg-transition-label">Transition</span>
          <div className="pg-seg pg-seg-sm" role="group" aria-labelledby="pg-transition-label">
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
        </div>

        <div className="pg-control-group">
          <span className="pg-meta-label" id="pg-align-label">Justify</span>
          <div className="pg-seg pg-seg-sm" role="group" aria-labelledby="pg-align-label">
            {ALIGNMENT_OPTIONS.map(option => (
              <button
                key={option.value}
                type="button"
                aria-pressed={alignment === option.value}
                onClick={() => setAlignment(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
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

      <div className="pg-sheet" data-sheet-tone={sheetTone}>
        <div className="pg-host" ref={editorHostRef}>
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

export function mountPlayground(container: HTMLElement) {
  if (mountedRoot) return
  container.innerHTML = ""
  mountedRoot = createRoot(container)
  mountedRoot.render(<EmbeddedPlayground />)
}
