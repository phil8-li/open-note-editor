import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { createRoot } from "react-dom/client"
import { Button } from "@phil8-li/open-design-system/react"
import { Play, RotateCcw } from "@phil8-li/open-icon-library/react"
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
} from "../../src/index.ts"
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
} from "../demo-shared.ts"
import "@phil8-li/open-design-system/compiled-tailwind.css"
import "../../src/editor.css"
import "./demo-app.css"

function statusSummary() {
  const kind = detectBrowserSpeechKind()
  if (kind === "browser-on-device") return "Client-only · Bilingual rules · On-device browser speech available"
  if (kind === "browser-managed") return "Client-only · Bilingual rules · Browser speech uses your browser's service when invoked"
  return "Client-only · Bilingual rules · Load a sample transcript below"
}

function FullscreenDemo() {
  const [dark, setDark] = useState(() => {
    if (typeof document === "undefined") return true
    return document.documentElement.classList.contains("dark")
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [mode, setMode] = useState<"stream" | "instant">("stream")
  const [transition, setTransition] = useState<FormatTransitionStyle>("siri-wave")
  const [alignment, setAlignment] = useState<TextJustifyMode>("fast-justify")
  const [notes, setNotes] = useState<DemoNote[]>(() => makeRawNotes())
  const [active, setActive] = useState<string>("editorial-essay")
  const [resetVersion, setResetVersion] = useState(0)
  const [canReplay, setCanReplay] = useState(false)

  const voiceProvider = useMemo(() => createStaticVoiceProvider(), [])
  const voiceHandle = useRef<NoteEditorVoiceHandle | null>(null)
  const formatHandle = useRef<NoteEditorFormatHandle | null>(null)
  const editorHostRef = useRef<HTMLDivElement>(null)
  const replayButtonRef = useRef<HTMLButtonElement>(null)
  const anticipationRef = useRef<SiriWaveAnticipationHandle | null>(null)
  const anticipationCleanupRef = useRef<(() => void) | null>(null)
  const handoffRef = useRef<{ handoff: SiriWaveHandoff; timer: ReturnType<typeof setTimeout> } | null>(null)

  const note = notes.find(entry => entry.id === active) ?? notes[0]
  const isVoiceTab = note.id === "voice-sync"
  const theme = dark ? "dark" : "light"

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark)
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute("content", dark ? "#0a0a0a" : "#ffffff")
  }, [dark])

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
  }, [transition, active, resetVersion])

  const save = (id: string, snapshot: NoteEditorSnapshot) => {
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
    setResetVersion(version => version + 1)
    setCanReplay(false)
  }

  const onReplayPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (transition !== "siri-wave" || !canReplay || event.button !== 0) return
    const button = replayButtonRef.current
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
      theme,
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
      origin: handoff?.origin ?? originOfElement(replayButtonRef.current),
      pressure: handoff?.pressure,
      handoff,
    })
  }

  const voiceBar = (
    <section className="demo-voice-bar" aria-label="Voice mode demo">
      <div className="demo-health-row">
        <p className="demo-health">
          <span className="demo-health-dot" aria-hidden="true" />
          <span>{statusSummary()}</span>
        </p>
        <div className="demo-segmented" role="group" aria-label="Sample playback">
          <button type="button" aria-pressed={mode === "stream"} onClick={() => setMode("stream")}>Stream</button>
          <button type="button" aria-pressed={mode === "instant"} onClick={() => setMode("instant")}>Instant</button>
        </div>
      </div>
      <div className="demo-voice-actions">
        <span className="demo-label">Samples</span>
        {VOICE_SAMPLES.map(item => (
          <Button key={item.id} type="button" variant="secondary"
            onClick={() => voiceHandle.current?.loadSample(item.text, { mode })}>
            {item.label}
          </Button>
        ))}
      </div>
      <p className="demo-static-note">
        Audio file upload and local Qwen3-ASR / Qwen3-4B models run locally via <code>npm run demo:voice</code> on Apple Silicon.
      </p>
    </section>
  )

  return (
    <main className="demo" id="main" tabIndex={-1}>
      <header className="demo-header">
        <div className="demo-header-row">
          <div className="demo-brand-group">
            <a className="demo-back" href="../">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 3.5 5.5 8 10 12.5" />
              </svg>
              Overview
            </a>
            <span className="demo-sep" aria-hidden="true">/</span>
            <span className="demo-brand">Open Note Editor</span>
          </div>
          <div className="demo-header-actions">
            <Button type="button" variant="ghost" className="demo-settings-toggle"
              aria-expanded={settingsOpen} aria-controls="demo-settings-panel"
              onClick={() => setSettingsOpen(open => !open)}>
              Demo settings
              <svg className="demo-chevron" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"
                fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </Button>
            <div className="demo-segmented" role="group" aria-label="Appearance">
              <button type="button" aria-pressed={dark} onClick={() => setDark(true)}>Dark</button>
              <button type="button" aria-pressed={!dark} onClick={() => setDark(false)}>Paper</button>
            </div>
          </div>
        </div>
        <div id="demo-settings-panel" className="demo-settings-collapse" data-state={settingsOpen ? "open" : "closed"}
          aria-hidden={!settingsOpen || undefined} inert={!settingsOpen || undefined}>
          <div className="demo-settings-collapse-inner">
            <section className="demo-options-bar" aria-label="Demo settings">
              <div className="demo-options-row">
                <div className="demo-option-group">
                  <span className="demo-label" id="demo-transition-label">Transition</span>
                  <div className="demo-segmented" role="group" aria-labelledby="demo-transition-label">
                    {TRANSITION_OPTIONS.map(option => (
                      <button key={option.value} type="button" aria-pressed={transition === option.value}
                        onClick={() => setTransition(option.value)}>{option.label}</button>
                    ))}
                  </div>
                </div>
                <div className="demo-option-actions">
                  <Button type="button" ref={replayButtonRef} variant="ghost" disabled={!canReplay}
                    onPointerDown={onReplayPointerDown} onClick={onReplayClick}>
                    <Play size={16} />Replay transition
                  </Button>
                  {!isVoiceTab ? (
                    <Button type="button" variant="ghost" onClick={resetCurrentNote}>
                      <RotateCcw size={16} />Reset to raw
                    </Button>
                  ) : null}
                </div>
              </div>
              <div className="demo-options-row">
                <div className="demo-option-group">
                  <span className="demo-label" id="demo-alignment-label">Alignment</span>
                  <div className="demo-segmented" role="group" aria-labelledby="demo-alignment-label">
                    {ALIGNMENT_OPTIONS.map(option => (
                      <button key={option.value} type="button" aria-pressed={alignment === option.value}
                        onClick={() => setAlignment(option.value)}>{option.label}</button>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </header>

      <article className="demo-note">
        <p className="demo-static-banner">
          Static client-side demo: Format note runs the deterministic <code>draftStructure</code> rule engine validated by <code>proposeNoteFormat</code>, with no live LLM call.
        </p>
        <div className="demo-title-row">
          <h1 className="demo-title">{note.title}</h1>
          <div className="demo-notes" role="group" aria-label="Sample notes">
            {notes.map(entry => (
              <button key={entry.id} type="button" aria-pressed={entry.id === active}
                onClick={() => setActive(entry.id)}>
                {entry.title}
                {entry.records.length > 0 ? (
                  <>
                    <span className="demo-count" aria-hidden="true">{entry.records.length}</span>
                    <span className="visually-hidden">, {entry.records.length} saved voice transcripts</span>
                  </>
                ) : null}
              </button>
            ))}
          </div>
          <select
            className="demo-note-select"
            aria-label="Select sample note"
            value={active}
            onChange={event => setActive(event.target.value)}
          >
            {notes.map(entry => (
              <option key={entry.id} value={entry.id}>
                {entry.title}{entry.records.length > 0 ? ` (${entry.records.length})` : ""}
              </option>
            ))}
          </select>
        </div>

        {isVoiceTab ? voiceBar : null}
        <div ref={editorHostRef}>
          <NoteEditor
            key={`${note.id}-${resetVersion}`}
            noteId={`full-${note.id}-${resetVersion}`}
            label={note.title}
            initialBlocks={note.blocks?.map(block => ({ ...block }))}
            initialVoiceRecords={note.records}
            theme={theme}
            formatTransition={transition}
            textJustify={alignment}
            formatReviewMode="inline"
            requestFormat={requestClientFormat}
            formatHandleRef={formatHandle}
            onCanReplayChange={setCanReplay}
            voice={voiceProvider}
            voiceHandleRef={voiceHandle}
            formatVoice={rulesFormatter}
            onChange={snapshot => save(note.id, snapshot)}
          />
        </div>
        {!isVoiceTab ? voiceBar : null}
      </article>
    </main>
  )
}

const mountNode = typeof document !== "undefined" ? document.getElementById("app") : null
if (mountNode) createRoot(mountNode).render(<FullscreenDemo />)
