"use client"

import { memo, useLayoutEffect, useMemo } from "react"
import { createLocalVoiceProvider } from "./local-voice-provider.ts"
import { useVoiceNote, type UseVoiceNoteController, type UseVoiceNoteOptions } from "./use-voice-note.ts"
import type { NoteEditorProps, NoteEditorVoiceOptions } from "./note-editor.tsx"
import type { VoiceEngineStatus, VoiceProvider } from "./voice.ts"

type RuntimeProps = Pick<NoteEditorProps, "voice" | "voiceCapture" | "dictation" | "formatVoice"> & {
  options: UseVoiceNoteOptions
  publish: (controller: UseVoiceNoteController) => void
}

// Only this leaf owns recording timers, health checks and transcript processing.
export default memo(function VoiceRuntimeHost({ options, publish, voice, voiceCapture, dictation, formatVoice }: RuntimeProps) {
  const voiceOptions: NoteEditorVoiceOptions = voice && typeof voice === "object" && !("startCapture" in voice) ? voice : {}
  const { serverUrl } = options
  const provider = useMemo<VoiceProvider>(() => {
    const base = voiceCapture ?? (voice && typeof voice === "object" && "startCapture" in voice ? voice : createLocalVoiceProvider({
      ...voiceOptions,
      serverUrl,
      fallbackDictation: voiceOptions.fallbackDictation ?? dictation,
    }))
    if (!formatVoice) return base
    // The provider's own formatter no longer runs, so its status must not name it.
    const strip = ({ formatterMode: _mode, formatterModel: _model, ...status }: VoiceEngineStatus): VoiceEngineStatus => status
    const checkHealth = base.checkHealth
    return {
      id: base.id, label: base.label, kind: base.kind, supportsLongAudio: base.supportsLongAudio,
      asDictationProvider: base.asDictationProvider, formatTranscript: formatVoice,
      startCapture: (callbacks, options) => base.startCapture({
        ...callbacks,
        ...(callbacks.onEngine ? { onEngine: status => callbacks.onEngine?.(strip(status)) } : {}),
      }, options),
      ...(checkHealth ? { checkHealth: async (signal?: AbortSignal) => strip(await checkHealth(signal)) } : {}),
    }
  }, [voice, voiceCapture, formatVoice, serverUrl, dictation]) // eslint-disable-line react-hooks/exhaustive-deps

  const controller = useVoiceNote({ ...options, provider })
  useLayoutEffect(() => { publish(controller) }, [controller, publish])
  return null
})
