"use client"

import { useId, useRef } from "react"
import { Button } from "@phil8-li/open-design-system/react/button"
import { useDictationDraft } from "./use-dictation-draft.ts"
import type { DictationProvider } from "./voice.ts"

export function VoiceDraft({
  capture, onInsert, announce,
}: {
  capture?: DictationProvider
  onInsert: (draft: string) => void
  announce: (message: string) => void
}) {
  const draftLabel = useId()
  const transcriptInput = useRef<HTMLTextAreaElement>(null)
  const startButton = useRef<HTMLButtonElement>(null)
  const { phase, start, stop, discard, insert, edit } = useDictationDraft({
    capture, onInsert, announce,
    onReview: hasText => requestAnimationFrame(() =>
      (hasText ? transcriptInput.current : startButton.current)?.focus()),
  })

  return <div className="one-voice" data-voice-phase={phase.kind}>
    <div className="one-actions">
      <Button type="button" ref={startButton} variant="ghost" disabled={!capture || phase.kind !== "idle"} onClick={start}>
        Start dictation
      </Button>
      {phase.kind === "listening" && <Button type="button" variant="secondary" onClick={stop}>Stop</Button>}
    </div>
    {phase.kind !== "idle" && <section className="one-draft" aria-labelledby={draftLabel}>
      <label id={draftLabel} htmlFor={draftLabel + "-text"}>Transcript</label>
      <textarea ref={transcriptInput} id={draftLabel + "-text"} value={phase.text} readOnly={phase.kind !== "review"}
        onChange={event => edit(event.currentTarget.value)} rows={4} />
      <div className="one-actions">
        <Button type="button" variant="ghost" onClick={() => {
          discard()
          requestAnimationFrame(() => startButton.current?.focus())
        }}>Discard</Button>
        {phase.kind === "review" && <Button type="button" disabled={!phase.text.trim()} onClick={insert}>Add to note</Button>}
      </div>
    </section>}
  </div>
}
