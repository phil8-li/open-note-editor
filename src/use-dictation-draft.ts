"use client"

import { useEffect, useReducer, useRef } from "react"
import type { DictationProvider, DictationSession } from "./voice.ts"

type Phase = { kind: "idle" }
  | { kind: "listening" | "finishing" | "review"; text: string }
type Event = { type: "start" | "stop" | "reset" }
  | { type: "transcript" | "finish" | "edit"; text: string }

function transition(phase: Phase, event: Event): Phase {
  switch (event.type) {
    case "start": return phase.kind === "idle" ? { kind: "listening", text: "" } : phase
    case "stop": return phase.kind === "listening" ? { ...phase, kind: "finishing" } : phase
    case "transcript": return phase.kind === "listening" || phase.kind === "finishing" ? { ...phase, text: event.text } : phase
    case "finish": return event.text.trim() ? { kind: "review", text: event.text } : { kind: "idle" }
    case "edit": return phase.kind === "review" ? { ...phase, text: event.text } : phase
    case "reset": return { kind: "idle" }
  }
}

type ActiveCapture = { session?: DictationSession; text: string }

export function useDictationDraft({
  capture, onInsert, announce, onReview,
}: {
  capture?: DictationProvider
  onInsert: (draft: string) => void
  announce: (message: string) => void
  onReview?: (hasText: boolean) => void
}) {
  const [phase, dispatch] = useReducer(transition, { kind: "idle" })
  const active = useRef<ActiveCapture | null>(null)
  useEffect(() => () => {
    const current = active.current
    active.current = null
    current?.session?.abort()
  }, [])

  const start = () => {
    if (!capture || phase.kind !== "idle" || active.current) return
    const current: ActiveCapture = { text: "" }
    active.current = current
    dispatch({ type: "start" })
    announce("Listening")
    const end = (failed: boolean) => {
      if (active.current !== current) return
      active.current = null
      if (failed) current.session?.abort()
      dispatch({ type: "finish", text: current.text })
      const hasText = Boolean(current.text.trim())
      onReview?.(hasText)
      announce(failed ? "Dictation stopped. Check microphone access and try again."
        : hasText ? "Transcript ready to review." : "No speech detected.")
    }
    try {
      const session = capture({
        onTranscript: text => {
          if (active.current !== current) return
          current.text = text
          dispatch({ type: "transcript", text })
        },
        onEnd: () => end(false),
        onError: () => end(true),
      })
      if (active.current === current) current.session = session
      else session.abort()
    } catch { end(true) }
  }

  const stop = () => {
    const current = active.current
    if (phase.kind !== "listening" || !current?.session) return
    dispatch({ type: "stop" })
    announce("Finishing dictation")
    try { current.session.stop() } catch {
      active.current = null
      current.session.abort()
      dispatch({ type: "finish", text: current.text })
      onReview?.(Boolean(current.text.trim()))
      announce("Dictation stopped. Check the transcript.")
    }
  }

  const discard = () => {
    const current = active.current
    active.current = null
    current?.session?.abort()
    dispatch({ type: "reset" })
    announce("Transcript discarded.")
  }

  const insert = () => {
    if (phase.kind !== "review" || !phase.text.trim()) return
    onInsert(phase.text)
    dispatch({ type: "reset" })
    announce("Transcript added to the note.")
  }

  return { phase, start, stop, discard, insert, edit: (text: string) => dispatch({ type: "edit", text }) }
}
