import type { VoiceDetectedLanguage } from "./voice.ts"

export type VoiceLanguageSpan = { start: number; end: number; language: VoiceDetectedLanguage }
export type VoiceLanguageReport = {
  detectedLanguages: VoiceDetectedLanguage[]
  isMixedLanguage: boolean
  language: "en" | "zh" | "mixed"
  /** Han characters in the text. */
  zhChars: number
  /** Latin-script words in the text. */
  enWords: number
  /** Share of Chinese in word-equivalent units (about 1.6 Han characters per word), 0..1. */
  zhShare: number
  enShare: number
  /** Script runs. Spaces, digits and punctuation between runs of one language join that run. */
  spans: VoiceLanguageSpan[]
}

const RUN = /(\p{Script=Han}+)|([A-Za-z]+(?:['’][A-Za-z]+)*)/gu

/** Detailed EN / ZH / code-switching report with the ratio and the script runs. */
export function detectTranscriptLanguages(text: string): VoiceLanguageReport {
  const source = typeof text === "string" ? text : ""
  let zhChars = 0
  let enWords = 0
  const spans: VoiceLanguageSpan[] = []
  for (const match of source.matchAll(RUN)) {
    const language: VoiceDetectedLanguage = match[1] ? "zh" : "en"
    if (match[1]) zhChars += match[1].length
    else enWords++
    const end = match.index + match[0].length
    const last = spans.at(-1)
    if (last?.language === language) last.end = end
    else spans.push({ start: match.index, end, language })
  }
  const zhUnits = zhChars / 1.6
  const total = zhUnits + enWords
  const zhShare = total ? zhUnits / total : 0
  const enShare = total ? enWords / total : 0
  const hasZh = zhChars > 0 && (zhShare >= 0.12 || zhChars >= 4)
  const hasEn = enWords > 0 && (enShare >= 0.12 || enWords >= 3)
  const detectedLanguages: VoiceDetectedLanguage[] = []
  if (hasEn) detectedLanguages.push("en")
  if (hasZh) detectedLanguages.push("zh")
  if (!detectedLanguages.length && total) detectedLanguages.push(zhUnits >= enWords ? "zh" : "en")
  const isMixedLanguage = detectedLanguages.length === 2
  const language = isMixedLanguage ? "mixed" : detectedLanguages[0] ?? "en"
  return { detectedLanguages, isMixedLanguage, language, zhChars, enWords, zhShare, enShare, spans }
}

export function detectVoiceLanguages(text: string): {
  detectedLanguages: VoiceDetectedLanguage[]
  isMixedLanguage: boolean
  language: "en" | "zh" | "mixed"
} {
  const { detectedLanguages, isMixedLanguage, language } = detectTranscriptLanguages(text)
  return { detectedLanguages, isMixedLanguage, language }
}
