"use client"

export {
  NoteEditor, type NoteEditorFormatHandle, type NoteEditorFormatHandoff, type NoteEditorProps, type NoteEditorSnapshot,
  type NoteEditorVoiceHandle, type NoteEditorVoiceOptions, type NoteFormatRequestContext,
} from "./note-editor.tsx"
export {
  formatVoiceClock, formatVoiceLanguages, MicrophoneIcon, NoteViewSwitch, shortVoiceModel, VoiceFormattedPreview, VoiceMode,
  VoiceTranscriptView, VoiceUndoToast,
  type MicrophoneIconProps, type VoiceModeNotice, type VoiceModeProps, type VoiceSample, type VoiceTranscriptViewProps,
} from "./voice-mode.tsx"
export {
  useVoiceNote,
  type UseVoiceNoteController, type UseVoiceNoteOptions, type VoicePhase, type VoiceReviewTab, type VoiceSampleOptions,
} from "./use-voice-note.ts"
export {
  checkLocalVoiceServerHealth, createLocalVoiceFormatter, createLocalVoiceProvider, DEFAULT_LOCAL_VOICE_SERVER_URL,
  LocalVoiceServerError, transcribeAudioBlob, type LocalVoiceProviderOptions,
} from "./local-voice-provider.ts"
export {
  createExternalVoiceProvider,
  type ExternalVoiceConnection, type ExternalVoiceProviderOptions, type ExternalVoiceSessionDriver,
} from "./external-voice-provider.ts"
export {
  detectVoiceLanguages, formatVoiceTranscript, formatVoiceTranscriptHeuristic, resolveVoiceRecordLiveState, summarizeVoiceCorrections,
  voiceFormattedBlocksToMarkdown,
} from "./voice-format.ts"
export {
  blueprintRawTag, blueprintTagForBlock, runBlueprintTransform,
  type BlueprintTransitionHandle, type BlueprintTransitionOptions, type BlueprintTransformOptions,
} from "./blueprint-transition.ts"
export {
  DEFAULT_FORMAT_TRANSITION_STYLE, FORMAT_TRANSITION_DURATIONS, FORMAT_TRANSITION_STYLES, isSiriWaveStyle, LEGACY_FORMAT_TRANSITION_STYLES,
  normalizeFormatTransitionStyle, PRIMARY_FORMAT_TRANSITION_STYLES, rasterizeSurfaceToCanvas, runFormatTransition, startSiriPondering,
  startSiriWaveAnticipation, startWavesAnticipation,
  type FormatTransitionBlock, type FormatTransitionBlockType, type FormatTransitionDirection, type FormatTransitionHandle,
  type FormatTransitionOptions, type FormatTransitionOrigin, type FormatTransitionPhase, type FormatTransitionRunOptions,
  type FormatTransitionScheduler, type FormatTransitionStyle, type FormatTransitionStyleInput, type LegacyFormatTransitionStyle,
  type PrimaryFormatTransitionStyle, type RasterizeSurfaceOptions, type SiriPonderingHandle, type SiriPonderingOptions,
  type SiriWaveAnticipationHandle, type SiriWaveAnticipationOptions, type SiriWaveHandoff, type WavesAnticipationHandle,
  type WavesAnticipationOptions, type WavesHandoff, type WavesPaletteName, type WavesType,
} from "./format-transition.ts"
export * from "./ink-transition.ts"
export {
  combineSiriWavePressSignal, computeSiriWaveFront, computeSiriWavePhase, computeSiriWaveUnitFrame, computeSiriWaveUnitTiming,
  disposeSiriWaveGlPool,
  createSiriWavePressCalibration, detectSiriWaveTheme, runSiriWaveTransform, siriWaveCrestGain, siriWaveFrontSpeed, siriWaveTimeAtFront,
  updateSiriWavePressCalibration,
  SIRI_WAVE_BANNED_SELECTORS, SIRI_WAVE_BREATH_CYCLE_MS, SIRI_WAVE_DURATION_MS, SIRI_WAVE_FRINGE, SIRI_WAVE_LAYER_CLASS, SIRI_WAVE_PARAMS,
  SIRI_WAVE_PHASE_WINDOWS, SIRI_WAVE_REDUCED_MOTION_MS, SIRI_WAVE_REVERSE_DURATION_MS, SIRI_WAVE_SPECTRUM_DARK, SIRI_WAVE_SPECTRUM_LIGHT,
  SIRI_WAVE_SPECTRUM_LIGHT_OKLCH,
  type SiriWaveBlock, type SiriWaveBlockType, type SiriWaveDirection, type SiriWaveHandle, type SiriWaveOrigin, type SiriWavePhase,
  type SiriWavePhaseProgress, type SiriWavePointerSample, type SiriWavePressCalibration, type SiriWavePressSignal, type SiriWaveScheduler,
  type SiriWaveTransitionOptions, type SiriWaveUnitFrame, type SiriWaveUnitTiming,
} from "./siri-wave-transition.ts"
export {
  createStyleLedger, extractContentUnits, flipAt, matchContentUnits, prefersReducedMotion, runReducedMotionCrossfade,
  CONTENT_SKIP_SELECTOR, REDUCED_MOTION_DURATION_MS, RICH_CONTENT_SELECTOR,
  type ContentBlockType, type ContentExtraction, type ContentMatchResult, type ContentRect, type ExtractContentOptions, type MarkerUnit,
  type MatchContentOptions, type MatchedRich, type MatchedWord, type ReducedMotionCrossfadeHandle, type ReducedMotionCrossfadeOptions,
  type RichUnit, type StyleLedger, type TypographySnapshot, type WordUnit,
} from "./content-transform.ts"
export {
  detectFormatOpportunities, detectSelectionFormatOpportunity,
  type FormatOpportunity, type FormatOpportunityReason, type SelectionFormatOpportunity,
} from "./format-detector.ts"
export {
  computeSiriLineSchedule, computeSiriPhase, detectSiriTheme, runSiriTransform,
  SIRI_DURATION_MS, SIRI_PERIMETER_SPECTRUM, SIRI_PHASE_WINDOWS, SIRI_PONDER_CYCLE_MS, SIRI_REDUCED_MOTION_MS, SIRI_REVERSE_DURATION_MS,
  type SiriTransitionHandle, type SiriTransitionOptions,
} from "./siri-transition.ts"
export {
  computeGeminiPhase, detectGeminiTheme, geminiSparklePath, planGeminiSkeletonBars, runGeminiTransform,
  GEMINI_DURATION_MS, GEMINI_ORBIT_PERIOD_MS, GEMINI_PHASE_WINDOWS, GEMINI_REDUCED_MOTION_MS, GEMINI_REVERSE_DURATION_MS,
  GEMINI_SHIMMER_PERIOD_MS, GEMINI_SPARKLE_PERIOD_MS,
  type GeminiSkeletonBar, type GeminiTransitionHandle, type GeminiTransitionOptions,
} from "./gemini-transition.ts"
export {
  combinePressSignal, computeWaveFront, computeWaveScale, createPressCalibration, detectWavesLightMode, evaluateWaveField,
  oklabToSrgb, runWavesTransform, scaleStyleByPressure, srgbToOklab, updatePressCalibration,
  WAVES_DURATION_MS, WAVES_HANDOVER_MS, WAVES_PALETTES, WAVES_REDUCED_MOTION_MS, WAVES_REVERSE_DURATION_MS, WAVES_SPECTRUM_WEIGHTS,
  type PressCalibration, type WaveFrontState, type WavesTransitionOptions,
} from "./waves-transition.ts"
export {
  applyFastJustify, applyFastJustifyToElement, breakLines, classifyParagraphScript, countLetterSpaceableGraphemes,
  createDomTextMeasurer, createFastJustifyPlugin, FAST_JUSTIFY_DEFAULTS, FAST_JUSTIFY_PLUGIN_KEY, hyphenateEnglishWord,
  prepareParagraph, refreshFastJustify, setFastJustifyMode,
  type ApplyFastJustifyOptions, type DomTextMeasurer, type FastJustifyController, type FastJustifyPluginOptions,
  type FastJustifyPluginState, type JustifiedLayout, type JustifiedLine, type JustifyOptions, type JustifyRun,
  type JustifyScriptTier, type PreparedParagraph, type TextJustifyMode, type TextMeasurer,
} from "./fast-justify.ts"
export type * from "./voice.ts"
