// src/voice-languages.ts
var RUN = /(\p{Script=Han}+)|([A-Za-z]+(?:['’][A-Za-z]+)*)/gu;
function detectTranscriptLanguages(text) {
  const source = typeof text === "string" ? text : "";
  let zhChars = 0;
  let enWords = 0;
  const spans = [];
  for (const match of source.matchAll(RUN)) {
    const language2 = match[1] ? "zh" : "en";
    if (match[1]) zhChars += match[1].length;
    else enWords++;
    const end = match.index + match[0].length;
    const last = spans.at(-1);
    if (last?.language === language2) last.end = end;
    else spans.push({ start: match.index, end, language: language2 });
  }
  const zhUnits = zhChars / 1.6;
  const total = zhUnits + enWords;
  const zhShare = total ? zhUnits / total : 0;
  const enShare = total ? enWords / total : 0;
  const hasZh = zhChars > 0 && (zhShare >= 0.12 || zhChars >= 4);
  const hasEn = enWords > 0 && (enShare >= 0.12 || enWords >= 3);
  const detectedLanguages = [];
  if (hasEn) detectedLanguages.push("en");
  if (hasZh) detectedLanguages.push("zh");
  if (!detectedLanguages.length && total) detectedLanguages.push(zhUnits >= enWords ? "zh" : "en");
  const isMixedLanguage = detectedLanguages.length === 2;
  const language = isMixedLanguage ? "mixed" : detectedLanguages[0] ?? "en";
  return { detectedLanguages, isMixedLanguage, language, zhChars, enWords, zhShare, enShare, spans };
}
function detectVoiceLanguages(text) {
  const { detectedLanguages, isMixedLanguage, language } = detectTranscriptLanguages(text);
  return { detectedLanguages, isMixedLanguage, language };
}
export {
  detectTranscriptLanguages,
  detectVoiceLanguages
};
