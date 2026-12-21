import type { VoiceDetectedLanguage } from "./voice.ts";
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
