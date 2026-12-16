import type { PartialBlock } from "@blocknote/core";
import type { VoiceBlockType, VoiceCorrection, VoiceCorrectionBreakdown, VoiceDetectedLanguage, VoiceFormatRequest, VoiceFormatResult, VoiceFormattedBlock, VoiceLanguageMode, VoiceNoteRecord, VoiceRecordLiveState } from "./voice.ts";
/**
 * Headless bilingual (English, Chinese and EN + ZH code-switching) voice
 * transcript polish and structuring. Pure TypeScript: no DOM, no React, no
 * network unless `formatVoiceTranscript` is asked to reach the local server.
 *
 * The raw transcript is never modified. Every block keeps a `sourceSpan` that
 * points at the exact raw slice it came from, so the UI can show, copy and
 * restore the speaker's words and animate raw lines into structured blocks.
 */
export declare const VOICE_BLOCK_TYPES: readonly VoiceBlockType[];
export type VoiceLanguageSpan = {
    start: number;
    end: number;
    language: VoiceDetectedLanguage;
};
export type VoiceLanguageReport = {
    detectedLanguages: VoiceDetectedLanguage[];
    isMixedLanguage: boolean;
    language: "en" | "zh" | "mixed";
    /** Han characters in the text. */
    zhChars: number;
    /** Latin-script words in the text. */
    enWords: number;
    /** Share of Chinese in word-equivalent units (about 1.6 Han characters per word), 0..1. */
    zhShare: number;
    enShare: number;
    /** Script runs. Spaces, digits and punctuation between runs of one language join that run. */
    spans: VoiceLanguageSpan[];
};
/** Detailed EN / ZH / code-switching report with the ratio and the script runs. */
export declare function detectTranscriptLanguages(text: string): VoiceLanguageReport;
export declare function detectVoiceLanguages(text: string): {
    detectedLanguages: VoiceDetectedLanguage[];
    isMixedLanguage: boolean;
    language: "en" | "zh" | "mixed";
};
export declare function summarizeVoiceCorrections(corrections: readonly VoiceCorrection[]): VoiceCorrectionBreakdown;
/**
 * Instant, offline bilingual cleanup and structuring: EN / ZH filler removal,
 * repeated-word cleanup, CJK-Latin spacing, technical term casing, punctuation
 * restoration and six-type block structure, each block with an exact sourceSpan.
 */
export declare function formatVoiceTranscriptHeuristic(request: VoiceFormatRequest, newId?: () => string): VoiceFormatResult;
export type VoiceDeterministicOptions = {
    language?: VoiceLanguageMode;
    availableBlockTypes?: readonly VoiceBlockType[];
    /** Extra terms in their canonical spelling, such as product names ("BlockNote", "Qwen3-ASR"). */
    vocabulary?: readonly string[];
    newId?: () => string;
};
/** `formatVoiceTranscriptHeuristic` with a raw string and an optional custom vocabulary. */
export declare function formatVoiceTranscriptDeterministic(rawTranscript: string, options?: VoiceDeterministicOptions): VoiceFormatResult;
/**
 * Strictly check a formatter reply (an object, or the model's JSON text).
 * Normalizes headings (only 2 or 3; a level 3 before any level 2 becomes 2),
 * drops `level` from non-headings and `checked` from non-check items, repairs
 * missing or duplicate IDs and recomputes each `sourceSpan.rawText` from the raw
 * transcript. If the reply is invalid and `fallbackRawTranscript` has text, the
 * local heuristic result is returned instead, so bad model output never reaches
 * the editor. Without a fallback an invalid reply throws.
 */
export declare function readVoiceFormatResult(input: unknown, fallbackRawTranscript?: string, newId?: () => string): VoiceFormatResult;
/** `readVoiceFormatResult` with the raw transcript as the safe fallback. Never throws for a non-empty transcript. */
export declare function validateVoiceFormatResult(input: unknown, rawTranscript: string): VoiceFormatResult;
export type VoiceFormatOptions = {
    serverUrl?: string;
    fetcher?: typeof fetch;
    signal?: AbortSignal;
    preferHeuristic?: boolean;
    newId?: () => string;
    /** Server reply deadline before the local formatter takes over. Default 20000 ms. */
    timeoutMs?: number;
};
/**
 * POST the transcript to `serverUrl/format-voice` (default the local voice
 * server) and check the reply. Any failure (offline, timeout, HTTP error,
 * malformed JSON) falls back to `formatVoiceTranscriptHeuristic`. Only an
 * abort of `options.signal` rejects.
 */
export declare function formatVoiceTranscript(request: VoiceFormatRequest, options?: VoiceFormatOptions): Promise<VoiceFormatResult>;
/** Portable Markdown: headings, lists, task items and quotes; consecutive list items stay tight. */
export declare function voiceFormattedBlocksToMarkdown(blocks: readonly VoiceFormattedBlock[]): string;
/**
 * BlockNote `PartialBlock`s for `editor.insertBlocks` / `replaceBlocks`. IDs are
 * left to the editor unless `keepIds` is set, so one draft can be inserted twice.
 */
export declare function voiceBlocksToPartialBlocks(blocks: readonly VoiceFormattedBlock[], options?: {
    keepIds?: boolean;
}): PartialBlock[];
/**
 * Which version of a saved voice record is in the note now, read from the live document
 * through `hasBlock`. A note Undo or Redo of Revert to raw / Restore formatted brings the
 * other block set back without telling the record, so presence decides, not `activeMode`.
 * When both sets are present, the record's `activeMode` wins.
 */
export declare function resolveVoiceRecordLiveState(record: VoiceNoteRecord, hasBlock: (id: string) => boolean): VoiceRecordLiveState;
