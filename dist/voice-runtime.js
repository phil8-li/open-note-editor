"use client";

// src/voice-runtime.tsx
import { memo, useLayoutEffect, useMemo } from "react";
import { createLocalVoiceProvider } from "./local-voice-provider.js";
import { useVoiceNote } from "./use-voice-note.js";
var voice_runtime_default = memo(function VoiceRuntimeHost({ options, publish, voice, voiceCapture, dictation, formatVoice }) {
  const voiceOptions = voice && typeof voice === "object" && !("startCapture" in voice) ? voice : {};
  const { serverUrl } = options;
  const provider = useMemo(() => {
    const base = voiceCapture ?? (voice && typeof voice === "object" && "startCapture" in voice ? voice : createLocalVoiceProvider({
      ...voiceOptions,
      serverUrl,
      fallbackDictation: voiceOptions.fallbackDictation ?? dictation
    }));
    if (!formatVoice) return base;
    const strip = ({ formatterMode: _mode, formatterModel: _model, ...status }) => status;
    const checkHealth = base.checkHealth;
    return {
      id: base.id,
      label: base.label,
      kind: base.kind,
      supportsLongAudio: base.supportsLongAudio,
      asDictationProvider: base.asDictationProvider,
      formatTranscript: formatVoice,
      startCapture: (callbacks, options2) => base.startCapture({
        ...callbacks,
        ...callbacks.onEngine ? { onEngine: (status) => callbacks.onEngine?.(strip(status)) } : {}
      }, options2),
      ...checkHealth ? { checkHealth: async (signal) => strip(await checkHealth(signal)) } : {}
    };
  }, [voice, voiceCapture, formatVoice, serverUrl, dictation]);
  const controller = useVoiceNote({ ...options, provider });
  useLayoutEffect(() => {
    publish(controller);
  }, [controller, publish]);
  return null;
});
export {
  voice_runtime_default as default
};
