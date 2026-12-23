import type { DictationProvider, VoiceCaptureError, VoiceCorrection, VoiceCorrectionBreakdown, VoiceDetectedLanguage, VoiceEngineStatus, VoiceFormattedBlock, VoiceLanguageMode, VoiceLongAudioProgress, VoiceNoteRecord, VoiceProvider, VoiceRecordLiveState, VoiceTranscriptMeta } from "./voice.ts";
export type VoicePhase = "idle" | "connecting" | "recording" | "finishing" | "transforming" | "review" | "error";
export type VoiceReviewTab = "formatted" | "raw" | "split";
export type VoiceNoteError = {
    code: VoiceCaptureError["code"] | "format-failed" | "anchor-stale" | "insert-failed";
    message: string;
    recoverable?: boolean;
    retry?: "capture" | "upload";
    retryHint?: string;
    retryFromSample?: number;
    /** Retained final audio blob when upload fails, so the host can retry or save it. */
    audio?: Blob;
};
export type VoiceLevelListener = (level: number, bands?: readonly number[]) => void;
export type VoiceSampleOptions = {
    /** "stream" plays the text word by word with a voice-like meter; "instant" fills it at once. Default "stream". */
    mode?: "stream" | "instant";
    /** Playback length in stream mode. Default scales with the text, 2.4 to 6 s. */
    durationMs?: number;
    /** Engine label shown while the sample plays. Default "Sample audio". */
    label?: string;
    meta?: VoiceTranscriptMeta;
};
export type VoiceRecordToggleResult = "replaced" | "inserted-copy" | "unavailable";
export type UseVoiceNoteOptions = {
    noteId: string;
    /** When false, voice capture, timers, and opening actions are disabled and any active session aborts immediately. */
    enabled?: boolean;
    provider?: VoiceProvider;
    fallbackDictation?: DictationProvider;
    serverUrl?: string;
    initialRecords?: readonly VoiceNoteRecord[];
    defaultLanguage?: VoiceLanguageMode;
    defaultAutoFormat?: boolean;
    hotwords?: readonly string[];
    existingNoteContext?: () => string;
    onBeforeCaptureStart?: () => void;
    /** Optional host callback invoked when the user explicitly re-anchors after a stale-anchor error. */
    onReanchor?: () => void;
    /** Insert formatted blocks into the note in one undoable step. Return the new block IDs. */
    onInsertFormatted: (blocks: VoiceFormattedBlock[], record: VoiceNoteRecord) => string[];
    /** Insert the raw transcript as literal paragraphs. Return the new block IDs. */
    onInsertRaw: (rawText: string, record: VoiceNoteRecord) => string[];
    /** Replace inserted blocks in one undoable step. Return the new IDs (or `{ blockIds, keptBlockIds }`), or null when none remain. */
    onReplaceBlocks?: (blockIds: string[], next: VoiceFormattedBlock[] | string, context?: {
        expected: VoiceFormattedBlock[] | string;
    }) => string[] | {
        blockIds: string[];
        keptBlockIds: string[];
    } | null;
    /**
     * Whether a block ID is in the note now. With it, records follow note Undo and Redo:
     * `getRecordLiveState` and `toggleRecordMode` read which block set is live instead of
     * trusting the last saved `activeMode`.
     */
    hasBlock?: (blockId: string) => boolean;
    onRecordsChange?: (records: VoiceNoteRecord[]) => void;
    onAnnounce?: (message: string, priority?: "polite" | "assertive") => void;
};
export type UseVoiceNoteController = {
    isOpen: boolean;
    phase: VoicePhase;
    reviewTab: VoiceReviewTab;
    languageMode: VoiceLanguageMode;
    autoFormat: boolean;
    /** Length of the current take, updated about four times a second while recording. */
    elapsedMs: number;
    /** Last input level (0..1) at render time. Subscribe for per-frame values. */
    audioLevel: number;
    /** Per-frame input level without React re-renders. Returns an unsubscribe function. */
    subscribeAudioLevel: (listener: VoiceLevelListener) => () => void;
    engineStatus: VoiceEngineStatus | null;
    /** Verbatim recognizer output. Never overwritten by formatting or edits; Record more appends a take. */
    rawOriginal: string;
    /** The raw text the user may edit before transforming or inserting. */
    rawEdited: string;
    /** Live words of the take being recorded. */
    interimText: string;
    /** `rawOriginal` plus the live take, for display while recording. */
    liveTranscript: string;
    isConnectionSlow: boolean;
    isRawDirty: boolean;
    /** True when formatted blocks exist but were made from a different raw text than `rawEdited`. */
    isFormatStale: boolean;
    formattedBlocks: VoiceFormattedBlock[];
    corrections: VoiceCorrection[];
    correctionBreakdown: VoiceCorrectionBreakdown;
    detectedLanguages: VoiceDetectedLanguage[];
    isMixedLanguage: boolean;
    formatMode: "local-llm" | "heuristic" | null;
    formatModel: string | null;
    inferenceMs: number | null;
    error: VoiceNoteError | null;
    /** Live long-audio session progress when backed by a long-audio / external voice provider. */
    longAudioProgress: VoiceLongAudioProgress | null;
    /** True when the last insert failed because the original insertion anchor was deleted. */
    needsReanchor: boolean;
    /** Increments whenever a new formatted result should play the Blueprint transformation. */
    blueprintRunId: number;
    records: VoiceNoteRecord[];
    canUndoDiscard: boolean;
    checkOverrides: Readonly<Record<string, boolean>>;
    setCheckOverride: (blockId: string, checked: boolean) => void;
    open: () => void;
    close: () => void;
    startRecording: () => void;
    stopRecording: () => void;
    /** Resume a paused long-audio capture session or retry a failed final upload. */
    resumeRecording: () => void;
    /** Drop a waiting upload retry and move any kept draft or live words into review. */
    reviewKeptText?: () => void;
    /** Clear a stale-anchor error and re-capture a fresh insertion target from the host. */
    reanchor: () => void;
    discardDraft: () => void;
    undoDiscard: () => void;
    setLanguageMode: (mode: VoiceLanguageMode) => void;
    setAutoFormat: (on: boolean) => void;
    setReviewTab: (tab: VoiceReviewTab) => void;
    editRaw: (text: string) => void;
    resetRaw: () => void;
    transformNow: () => void;
    replayBlueprint: () => void;
    loadSampleTranscript: (text: string, options?: VoiceSampleOptions) => void;
    commitFormatted: () => string[] | null;
    commitRaw: () => string[] | null;
    reopenRecord: (id: string) => void;
    toggleRecordMode: (id: string) => VoiceRecordToggleResult;
    /** Which version of a record is in the note now. Needs `hasBlock`; without it, the saved `activeMode` and IDs. */
    getRecordLiveState: (id: string) => VoiceRecordLiveState;
    deleteRecord: (id: string) => void;
    restoreRecord: (id: string) => void;
    refreshHealth: () => Promise<VoiceEngineStatus | null>;
    rawTranscript: string;
    viewMode: VoiceReviewTab;
    history: VoiceNoteRecord[];
    start: () => void;
    stop: () => void;
    cancel: () => void;
    submitSampleOrText: (rawText: string, meta?: VoiceTranscriptMeta) => void;
    editRawTranscript: (text: string) => void;
    retransform: () => void;
    setViewMode: (mode: VoiceReviewTab) => void;
    applyToNote: (mode: "formatted" | "raw") => string[] | null;
};
/** Append a new take to a transcript. Each take stays verbatim on its own line. */
export declare function joinVoiceTranscripts(before: string, take: string): string;
/** Tokens for streamed sample playback. Joined, they equal the input exactly. */
export declare function splitSampleTranscript(text: string): string[];
/** Deterministic speech-like level (0..1) for sample playback: syllable pulses under a phrase envelope. */
export declare function syntheticVoiceLevel(timeMs: number): number;
/** Band energies matching a level, shaped like a speech spectrum (most energy in the low middle). */
export declare function syntheticVoiceBands(level: number, timeMs: number, count?: number): number[];
/**
 * Voice Mode state for one note: capture (local MLX server, browser fallback or
 * a streamed sample), live meter, verbatim raw transcript, local formatting,
 * Formatted / Raw / Split review, commit into the note and the saved records
 * that keep every raw transcript inspectable after insertion and Undo.
 *
 * Everything is keyed to `noteId`: a new note or unmount aborts capture, requests,
 * timers, and any retained retry audio (hosts that want to persist failed audio
 * across note switches can read `error.audio`), and starts with that note's
 * `initialRecords`.
 */
export declare function useVoiceNote(options: UseVoiceNoteOptions): UseVoiceNoteController;
