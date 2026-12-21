// src/voice-format.ts
import { DEFAULT_LOCAL_VOICE_SERVER_URL } from "./voice-health.js";
import { detectVoiceLanguages } from "./voice-languages.js";
import { detectTranscriptLanguages, detectVoiceLanguages as detectVoiceLanguages2 } from "./voice-languages.js";
var VOICE_BLOCK_TYPES = Object.freeze([
  "heading",
  "paragraph",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote"
]);
var HEURISTIC_MODEL = "bilingual-heuristic-v1";
var CORRECTION_KINDS = ["filler", "punctuation", "spelling", "spacing", "structure"];
var blockTypes = new Set(VOICE_BLOCK_TYPES);
function defaultNewId() {
  const random = globalThis.crypto;
  if (random && typeof random.randomUUID === "function") return random.randomUUID();
  return `vb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
var now = () => typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
function summarizeVoiceCorrections(corrections) {
  const breakdown = { filler: 0, punctuation: 0, spelling: 0, spacing: 0, structure: 0, total: 0 };
  for (const correction of corrections ?? []) {
    if (!correction || !CORRECTION_KINDS.includes(correction.kind)) continue;
    breakdown[correction.kind]++;
    breakdown.total++;
  }
  return breakdown;
}
var HAN = String.raw`\p{Script=Han}`;
var isHan = (char) => Boolean(char) && /\p{Script=Han}/u.test(char);
var isLatin = (char) => Boolean(char) && /[A-Za-z]/.test(char);
var isSpace = (char) => Boolean(char) && /\s/u.test(char);
var WORD = /[A-Za-z0-9]+(?:['’][A-Za-z]+)*/g;
var words = (text) => text.match(WORD) ?? [];
var hanCount = (text) => (text.match(/\p{Script=Han}/gu) ?? []).length;
var LEAD_JUNK = new RegExp(String.raw`^(?:[\s,，、.。:：;；!！?？…\-–—]+|(?:um+|uh+|uhm+|erm+|er|hmm+|mm+|mhm|ah+|okay|ok|alright|so|and|also|then|well|plus|but)(?![A-Za-z'’-])|嗯+|呃+|唔+|欸+|那个|就是说|然后呢|然后|所以|另外|还有|而且|同时|那么|啊|哦|噢|额|那)+`, "iu");
var leadLength = (text) => LEAD_JUNK.exec(text)?.[0].length ?? 0;
var isJunkOnly = (text) => leadLength(text) === text.length;
var EN_ORD = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  first: 1,
  firstly: 1,
  second: 2,
  secondly: 2,
  third: 3,
  thirdly: 3,
  fourth: 4,
  fourthly: 4,
  fifth: 5,
  fifthly: 5,
  finally: 99,
  lastly: 99,
  last: 99,
  another: 2,
  other: 2
};
var ZH_DIGIT = { \u4E00: 1, \u4E8C: 2, \u4E24: 2, \u4E09: 3, \u56DB: 4, \u4E94: 5, \u516D: 6, \u4E03: 7, \u516B: 8, \u4E5D: 9, \u5341: 10 };
function ordinalValue(token) {
  const key = token.toLowerCase().replace(/\s+of\s+all$/, "").trim();
  if (/^\d+$/.test(key)) return Number(key);
  if (key in EN_ORD) return EN_ORD[key];
  if (/^[一二两三四五六七八九十]+$/u.test(key)) {
    if (key === "\u5341") return 10;
    if (key.startsWith("\u5341")) return 10 + (ZH_DIGIT[key[1]] ?? 0);
    if (key.includes("\u5341")) return (ZH_DIGIT[key[0]] ?? 1) * 10 + (ZH_DIGIT[key[2]] ?? 0);
    return ZH_DIGIT[key] ?? 0;
  }
  const zh = { \u9996\u5148: 1, \u5176\u6B21: 2, \u518D\u6B21: 3, \u518D\u8005: 3, \u6700\u540E: 99, \u4E00\u4E2A\u662F: 1, \u4E00\u662F: 1, \u4E8C\u662F: 2, \u4E09\u662F: 3, \u56DB\u662F: 4, \u53E6\u4E00\u4E2A\u662F: 2, \u53E6\u5916\u4E00\u4E2A\u662F: 2, \u8FD8\u6709\u4E00\u4E2A\u662F: 3 };
  return zh[key] ?? 0;
}
var ORD_NOUNS = /* @__PURE__ */ new Set(["time", "times", "half", "quarter", "place", "one", "ones", "thing", "things", "day", "week", "month", "year", "version", "draft", "impression", "glance", "hand", "class", "name", "person", "round", "pass", "look", "step", "steps", "and", "or", "of", "person's", "few"]);
var ORDINALS = [
  {
    family: "en-step",
    kind: "numbered",
    start: /^step\s+(?<n>one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})(?![A-Za-z])(?:\s*[:,.\-–])?\s*/diu,
    scan: /(?<![A-Za-z'’-])step\s+(?<n>one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})(?![A-Za-z])/giu
  },
  {
    family: "en-ord",
    kind: "numbered",
    start: /^(?<n>first(?:ly)?(?:\s+of\s+all)?|second(?:ly)?|third(?:ly)?|fourth(?:ly)?|fifth(?:ly)?|finally|lastly)(?![A-Za-z'’-])(?:\s*[:,\-–])?\s*/diu,
    scan: /(?<![A-Za-z'’-])(?<n>first(?:ly)?(?:\s+of\s+all)?|second(?:ly)?|third(?:ly)?|fourth(?:ly)?|fifth(?:ly)?|finally|lastly)(?![A-Za-z'’-])/giu
  },
  {
    family: "en-num",
    kind: "numbered",
    start: /^number\s+(?<n>one|two|three|four|five|six|\d)(?![A-Za-z])(?:\s*[:,.\-–])?\s*/diu,
    scan: /(?<![A-Za-z'’-])number\s+(?<n>one|two|three|four|five|six|\d)(?![A-Za-z])/giu
  },
  {
    family: "en-point",
    kind: "bullet",
    start: /^(?:the\s+)?(?<n>first|second|third|fourth|other|last|another)\s+(?:one|point|thing|issue|problem|concern|item)\s+(?:is|was)(?![A-Za-z])(?:\s*[:,\-–])?\s*/diu,
    scan: /(?<![A-Za-z'’-])(?:the\s+)?(?<n>first|second|third|fourth|other|last|another)\s+(?:one|point|thing|issue|problem|concern|item)\s+(?:is|was)(?![A-Za-z])/giu
  },
  {
    family: "zh-point",
    kind: "bullet",
    start: /^第(?<n>[一二两三四五六七八九十]{1,3}|\d{1,2})(?:点|个(?:就)?是|个)[：:，,、\s]*/du,
    scan: /第(?<n>[一二两三四五六七八九十]{1,3}|\d{1,2})(?:点|个(?:就)?是)/gu
  },
  {
    family: "zh-ord",
    kind: "numbered",
    start: /^第(?<n>[一二三四五六七八九十]{1,3}|\d{1,2})(?:步|条)?(?![次天年季周名页章版期轮批层届位代件点个部节])[：:，,、\s]*/du,
    scan: /第(?<n>[一二三四五六七八九十]{1,3}|\d{1,2})(?:步|条)?(?![次天年季周名页章版期轮批层届位代件点个部节])/gu
  },
  {
    family: "zh-seq",
    kind: "numbered",
    start: /^(?<n>首先|其次|再次|再者|最后)(?:是|呢|的话)?(?![一的还就才也])[：:，,、\s]*/du,
    scan: /(?<n>首先|其次|再次|再者|最后)(?![一的还就才也])/gu
  },
  {
    family: "zh-pair",
    kind: "bullet",
    start: /^(?<n>一个是|另一个是|另外一个是|一是|二是|三是|四是)[：:，,\s]*/du,
    scan: /(?<n>一个是|另一个是|另外一个是)/gu
  }
];
var SECTION_EN_STRONG = /^(?<cue>next steps?|action items|to-?dos|to do list|follow[- ]?ups|key takeaways|takeaways|open questions|rollout plan|launch plan|release plan|status update|summary|agenda|background|key decisions|decisions made|main points|key points|known issues|main issues)(?![A-Za-z'’-])/iu;
var SECTION_EN_WEAK = /^(?<cue>recap|overview|context|notes|updates?|decisions?|risks?|blockers?|timeline|goals?|priorities|scope|feedback|highlights?|results|findings|conclusions?|questions|issues|problems|learnings|wins|plan|requirements|deliverables|owners|budget|metrics)(?![A-Za-z'’-])/iu;
var SECTION_ZH_STRONG = /^(?<cue>下一步(?:计划|安排|行动)?|后续(?:计划|步骤|安排|行动)|待办事项|行动项|核心结论|主要结论|主要问题|关键问题|遗留问题|开放问题|会议总结|总结一下|小结一下|背景介绍|风险点)/u;
var SECTION_ZH_WEAK = /^(?<cue>总结|小结|背景|结论|问题|议程|决定|决策|风险|时间线|时间表|计划|概述|要点|重点|亮点|进展|目标|需求|反馈|复盘|后续|备注|现状)/u;
var SECTION_MID_EN = /(?<![A-Za-z'’-])(?:next steps|action items|to-dos|follow[- ]ups|key takeaways|open questions|rollout plan|launch plan|release plan|status update)(?![A-Za-z'’-])/giu;
var SECTION_MID_ZH = /(?:下一步(?:计划|安排|行动)?|后续(?:计划|步骤|安排|行动)|待办事项|行动项|核心结论|主要结论|主要问题|关键问题|遗留问题|开放问题|总结一下|小结一下)/gu;
var TODO_SECTION = /^(?:next steps?|action items|to-?dos|to do list|follow[- ]?ups|下一步.*|后续(?:计划|步骤|安排|行动)|待办事项|行动项)$/iu;
var LIST_SECTION = /^(?:key takeaways|takeaways|open questions|main points|key points|known issues|main issues|highlights?|risks?|blockers?|decisions?|key decisions|要点|重点|亮点|主要问题|关键问题|遗留问题|开放问题|风险点|风险|问题|核心结论|主要结论)$/iu;
var ALWAYS_SPLIT_SECTION = /^(?:action items|to-?dos|待办事项|行动项)$/iu;
var DET_PREP = /* @__PURE__ */ new Set(["the", "a", "an", "our", "my", "your", "their", "his", "her", "its", "these", "those", "this", "that", "of", "for", "about", "on", "in", "to", "with", "some", "any", "no", "discuss", "discussed", "review", "reviewed", "cover", "covered", "into", "from", "is", "are", "was", "were"]);
var ZH_PREV_BLOCK = /[的了个些这那和与及在对把就]$/u;
var TITLE_EN = [
  /^(?:(?:quick|some|a few|meeting|my|our|brief)\s+)*(?:notes?|recap|summary|debrief|minutes|thoughts|takeaways)\s+(?:from|on|of|for|about)\s+(?<t>.+)$/iu,
  /^(?:let'?s|let me|i(?:'m| am) going to|we(?:'re| are) going to|i want to|today (?:we(?:'re| are)|i(?:'m| am)|let'?s))\s+(?:quickly\s+)?(?:go over|going over|talk about|talking about|walk through|walking through|review|reviewing|discuss|discussing|cover|covering|recap|recapping)\s+(?<t>.+)$/iu
];
var TITLE_ZH = [
  /^(?:今天|这次|本次|我们|我)?(?:来|先|简单)?(?:记录一下|记一下|过一下|聊一下|讨论一下|说一下|同步一下|回顾一下|梳理一下|整理一下|复盘一下)(?<t>.+)$/u,
  /^(?<t>.{2,30}?(?:纪要|会议记录|周会|例会|复盘|笔记))$/u
];
var TOPIC_EN = /^(?:moving on to|next topic(?: is)?|next up(?: is)?|let'?s talk about|switching (?:over )?to|turning to|regarding|as for|on the topic of)\s+(?<t>.+)$/iu;
var TOPIC_ZH = /^(?:首先|其次|然后|接下来|再就是|最后|第[一二三四五六七八九十]+)?(?:是|说一下|讲一下|看一下|聊一下|来看)?(?:关于)?(?<t>[^，。！？,.!?\s]{1,12}?)(?<suffix>方面|部分|这块|这一块|这一部分)$/u;
var TOPIC_ZH_ABOUT = /^关于(?<t>[^，。！？,.!?]{1,14})$/u;
var TOPIC_MID_EN = /(?<![A-Za-z'’-])(?:moving on to|next topic(?: is)?|let'?s talk about|switching (?:over )?to)(?![A-Za-z'’-])/giu;
var TOPIC_MID_ZH = /(?:首先|其次|接下来|然后|最后|再就是)是?(?:关于)?[\p{Script=Han}A-Za-z]{1,10}?(?:方面|这块|这一块|部分)/gu;
var PRONOUN_ZH = /^(?:我|你|他|她|它|大家|咱)/u;
var TODO_RULES = [
  { re: /^(?:to-?dos?|action item)(?![A-Za-z'’-])(?:\s*[:,\-–]\s*|\s+|$)(?<b>.*)$/diu },
  { re: /^to do(?:\s*[:,\-–]\s*(?<b>.*)|$)/diu },
  { re: /^(?:remember to|don'?t forget to|do not forget to|make sure to)\s+(?<b>.+)$/diu },
  { re: /^(?<b>(?:make sure|follow up|double[- ]check|circle back)\s+.+)$/diu, keep: true },
  { re: /^(?:(?:we|i|you|someone|somebody|they)\s+(?:really\s+)?(?:need|needs|have|has|must|gotta|got)\s+to|we\s+must|need\s+to|have\s+to)\s+(?<b>.+)$/diu, maxWords: 18 },
  { re: /^(?:done|completed|finished)\s*[:,\-–]\s*(?<b>.+)$/diu, checked: true },
  { re: /^(?:待办(?!事项)|todo|TODO|行动项|要记得|记得要|记得|别忘了|不要忘了)(?:是|一下)?[：:，,\s]*(?<b>.*)$/du },
  { re: /^需要(?<b>(?:确认|跟进|检查|验证|补充|修复|更新|处理|安排|联系|准备|整理|评估|测试|对齐|同步).*)$/du, keep: true },
  { re: /^(?:已完成|完成了)[：:，,\s]*(?<b>.+)$/du, checked: true }
];
var TODO_MID = /(?<![A-Za-z'’-])(?:to-?do|action item)(?![A-Za-z'’-])|(?:待办(?!事项)|别忘了|不要忘了|要记得|记得要)/giu;
var CALLOUT_EN = /^(?<l>note that|please note(?: that)?|importantly|important|keep in mind(?: that)?|heads up|remember that|the key point is|key point|key insight|fyi|caveat)(?![A-Za-z'’-])(?:\s*[:,\-–]\s*|\s+)(?<b>.+)$/diu;
var CALLOUT_ZH = /^(?<l>请注意|需要注意的是|值得注意的是|注意|关键点是?|关键是|重点是|重要的是|划重点|提醒一下|备注)(?:一下)?[：:，,\s]*(?<b>.+)$/du;
var CALLOUT_MID = /(?<=(?:^|\s)(?:and|but|also|so|please)\s)(?:note that|keep in mind)(?![A-Za-z'’-])|(?:需要注意的是|值得注意的是|划重点)/giu;
var CALLOUT_SENTENCE_LABEL = /^(?:note that|please note(?: that)?|keep in mind(?: that)?|remember that|the key point is)$/iu;
var CALLOUT_ZH_COLON = /^(?:请注意|注意|关键点|划重点|提醒一下|备注)$/u;
var SPEECH_DIRECT = /(?<![A-Za-z'’-])(?:said|says|told (?:us|me|them|everyone))(?:\s*[:,])?\s+(?=(?:i|i'm|i’m|i've|i’ve|i'd|i’d|i'll|i’ll|my|me)(?![A-Za-z'’-]))/giu;
var SPEECH_QUOTED = /(?<![A-Za-z'’-])(?:said|says|wrote|asked|put it)\s*[:,]?\s*(?=["“])/giu;
var SPEECH_EXPLICIT = /(?<![A-Za-z'’-])(?:and i quote|quote unquote|in (?:his|her|their|our) (?:own )?words|(?:his|her|their|the) exact words were|word for word)\s*[:,]?\s*/giu;
var SPEECH_ZH = /(?:原话(?:是|说的是|就是|说)?|说了一句(?:话)?|引用(?:一下)?|(?:他|她|他们|大家)说(?=[：:]))[：:，,]?/gu;
var INTRO_END_ZH = /(?:原话(?:是|说的是|就是|说)?|说了一句(?:话)?|引用(?:一下)?|(?:他|她|他们|大家)说)[：:，,]?$/u;
var INTRO_END_EN = /(?<![A-Za-z'’-])(?:said|says|told (?:us|me|them|everyone))\s*[:,]?$/iu;
var INTRO_END_EXPLICIT = /(?:and i quote|quote unquote|in (?:his|her|their|our) (?:own )?words|exact words were|word for word)\s*[:,]?$/iu;
var QUOTE_START_EN = /^(?:["“]|(?:i|i'm|i’m|i've|i’ve|i'd|i’d|i'll|i’ll|my|me)(?![A-Za-z'’-]))/iu;
var SPEAKER_DET = /* @__PURE__ */ new Set(["one", "a", "an", "the", "our", "my", "another", "some", "someone", "somebody", "he", "she", "they", "everyone", "everybody", "this", "that", "his", "her", "their"]);
var TIME_SPLIT = /(?<![A-Za-z'’-])(?:today|yesterday|tonight|tomorrow|this morning|this afternoon|this week|last week|last night|right now|already|as well|anyway)(?=\s+(?:i|we|they|people|he|she|you|it|everyone|everybody|nobody|someone|our|users?|customers?|the team)(?![A-Za-z'’-]))/giu;
var TIME_SPLIT_BLOCK = /* @__PURE__ */ new Set(["think", "thought", "guess", "hope", "believe", "said", "know", "so", "and", "but", "that", "maybe", "probably", "if", "because", "when", "until", "before", "after"]);
var ZH_SOFT_MID = /(?<=\p{Script=Han}|[A-Za-z0-9]\s?)(?:然后(?!呢)|所以|同时(?!也)|而且|主要是|目的是|是为了|(?<!的)原话)/gu;
var ZH_HARD_MID = /(?<=\p{Script=Han}|[A-Za-z0-9]\s?)(?:但是|不过(?!是)|另外(?![一的些外])|接下来|此外)/gu;
var ZH_HARD_START = /^(?:另外|接下来|此外|但是|不过|总之|首先|其次|最后|还有就是)/u;
var ENUM_LEAD = /(?:有[一二两三四五六七八九十几\d]+(?:点|件事|个(?:问题|方面|部分|事情)?|条|步)|如下|以下几点|包括|the following|as follows|(?:a few|a couple of|two|three|four|five|several) (?:things|points|items|steps|issues|questions|ideas))[：:]?$/iu;
var MARKDOWN = [
  { re: /^(?<h>#{1,6})\s+(?<b>.+)$/du, type: "heading", level: (m) => m.groups.h.length >= 3 ? 3 : 2 },
  { re: /^[-*•]\s+\[(?<c>[ xX])\]\s+(?<b>.*)$/du, type: "checkListItem", checked: (m) => m.groups.c !== " " },
  { re: /^\[(?<c>[ xX])\]\s+(?<b>.*)$/du, type: "checkListItem", checked: (m) => m.groups.c !== " " },
  { re: /^[-*•]\s+(?<b>.+)$/du, type: "bulletListItem" },
  { re: /^\d{1,3}[.)、]\s*(?<b>.+)$/du, type: "numberedListItem" },
  { re: /^>\s?(?<b>.*)$/du, type: "quote" }
];
var DEFAULT_TERMS = [
  "Node.js",
  "Next.js",
  "Web Speech",
  "VS Code",
  "Hugging Face",
  "App Store",
  "TestFlight",
  "WebAssembly",
  "WebGPU",
  "PostgreSQL",
  "JavaScript",
  "TypeScript",
  "BlockNote",
  "ProseMirror",
  "GitHub",
  "GitLab",
  "OpenAI",
  "GraphQL",
  "SwiftUI",
  "Xcode",
  "OAuth",
  "iPadOS",
  "macOS",
  "iOS",
  "iPhone",
  "iPad",
  "Android",
  "Linux",
  "Safari",
  "Firefox",
  "Figma",
  "Python",
  "Docker",
  "Kubernetes",
  "Gemini",
  "Qwen",
  "Jira",
  "Postgres",
  "Redis",
  "SaaS",
  "WCAG",
  "ARIA",
  "WebM",
  "MLX",
  "ONNX",
  "APIs",
  "API",
  "URLs",
  "URL",
  "LLMs",
  "LLM",
  "ASR",
  "TTS",
  "JSON",
  "CSS",
  "HTML",
  "SQL",
  "SDK",
  "CLI",
  "GPU",
  "CPU",
  "SSO",
  "MVP",
  "ETA",
  "FAQ",
  "SVG",
  "PRs",
  "PR",
  "OKRs",
  "OKR",
  "KPIs",
  "KPI",
  "CJK",
  "PDF",
  "ADK",
  "MCP",
  "AWS",
  "GCP",
  "GPT",
  "UI",
  "UX",
  "AI",
  "CI",
  "QA",
  "OK",
  "Q1",
  "Q2",
  "Q3",
  "Q4",
  "B2B"
];
var escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function termPattern(term) {
  const parts2 = term.split(/(\s+|\.)/).filter(Boolean);
  return parts2.map((part) => {
    if (/^\s+$/.test(part) || part === ".") return String.raw`[\s.]?`;
    return part.split(/(?<=[a-z]{2})(?=[A-Z][a-z]{1,})|(?<=[a-z]{2})(?=[A-Z]{2,}$)/).map(escapeRe).join(String.raw`\s?`);
  }).join("");
}
var termRegex = (pattern) => new RegExp(String.raw`(?<![A-Za-z0-9])(?:${pattern})(?![A-Za-z0-9])`, "giu");
var termKey = (term) => term.toLowerCase().replace(/[\s.]/gu, "").replace(/ſ/g, "s");
var DEFAULT_TERM_RE = termRegex(DEFAULT_TERMS.map(termPattern).join("|"));
var TERM_ORDER = new Map(DEFAULT_TERMS.map((term, index) => [termKey(term), index]));
var lastVocabulary;
function customRules(vocabulary) {
  if (!vocabulary.length) return [];
  const key = JSON.stringify(vocabulary);
  if (lastVocabulary?.key === key) return lastVocabulary.rules;
  const rules = vocabulary.map((term) => term.trim()).filter((term) => term && term.length <= 60).map((to) => ({ re: termRegex(termPattern(to)), to }));
  lastVocabulary = { key, rules };
  return rules;
}
var WHISPER = /(?<=(?:MLX|OpenAI|ONNX|faster)\s)whisper(?![A-Za-z])|(?<![A-Za-z])whisper(?=\s+(?:large|turbo|model|v3|tiny|base|small|medium)(?![A-Za-z]))/gu;
var KEEP_REPEAT = /* @__PURE__ */ new Set(["had", "that", "very", "really", "so", "no", "bye", "ha", "haha", "ok", "okay", "yes", "yeah", "tsk", "is"]);
var KEEP_LOWER_START = /* @__PURE__ */ new Set(["npm", "pnpm", "iOS", "iPadOS", "macOS", "iPhone", "iPad", "eBay"]);
function add(ctx, kind, from, to) {
  if (!ctx.record || from === to || ctx.corrections.length >= 2e3) return;
  ctx.corrections.push({ from, to, kind });
}
var FILLER_BEFORE_HAN = new RegExp(`\u90A3\u4E2A(?=\\s+${HAN})`, "gu");
var HAN_SPACE_HAN = new RegExp(`(${HAN}) (?=${HAN})`, "gu");
var HAN_WORD = new RegExp(`(${HAN})([A-Za-z0-9][A-Za-z0-9.+#_\\-]*)`, "gu");
var WORD_HAN = new RegExp(`([A-Za-z0-9%][A-Za-z0-9.+#_%\\-]*)(${HAN})?`, "gu");
var HAN_COMMA = new RegExp(`(${HAN})\\s*,\\s*`, "gu");
var COMMA_HAN = new RegExp(`\\s*,\\s*(?=${HAN})`, "gu");
var HAN_MARK = new RegExp(`(${HAN})\\s*([?!:;])`, "gu");
var HAN_PERIOD = new RegExp(`(${HAN})\\.(?=\\s|$)`, "gu");
var HAN_FINAL = new RegExp(`(${HAN})([.!?])(["\u201D\u2019\u300D\u300F)\uFF09]*)$`, "u");
function removeFillers(ctx, input) {
  let text = input;
  const drop = (kind, joiner) => (match, pre, post) => {
    add(ctx, kind, match.replace(/^[\s,，]+|[\s,，]+$/gu, ""), "");
    return joiner(pre, post);
  };
  for (let pass = 0; pass < 4; pass++) {
    const before = text;
    text = text.replace(/^\s*(?:那个|就是说|然后呢|额|啊|哦|噢|呃)(?:\s*[，,])?\s*(?=\S|$)/u, (match) => {
      add(ctx, "filler", match.trim().replace(/[，,]$/u, ""), "");
      return "";
    });
    text = text.replace(/^\s*(?:okay|ok|alright|all right|well)\s*,?\s+(?:so\s+)?(?=\S)/iu, (match) => {
      add(ctx, "filler", match.trim().replace(/,$/, ""), "");
      return "";
    });
    text = text.replace(/^\s*(?:you know|i mean|basically)\s*,?\s+(?=\S)/iu, (match) => {
      add(ctx, "filler", match.trim().replace(/,$/, ""), "");
      return "";
    });
    text = text.replace(/^\s*(?:u+m+|u+h+m*|e+r+m+|hm+|嗯+|呃+)(?![A-Za-z0-9'’-])[\s,，]*(?=\S)/iu, (match) => {
      add(ctx, "filler", match.replace(/[\s,，]+$/u, ""), "");
      return "";
    });
    text = text.replace(/^\s*(?!like (?:we|i|you) (?:said|discussed|mentioned))like\s*,?\s+(?=(?:the|a|an|this|that|these|those|we|i|you|they|it|there|um|uh|really|super|totally|so|just)(?![A-Za-z]))/iu, (match) => {
      add(ctx, "filler", "like", "");
      return "";
    });
    if (text === before) break;
  }
  text = text.replace(
    /([,，]\s*)?(?<![A-Za-z0-9'’-])(?:u+m+|u+h+m*|e+r+m+|e+r+|h+m{2,}|hm+|m{2,}|mhm|a+h+)(?![A-Za-z0-9'’-])(\s*[,，])?/giu,
    drop("filler", (pre, post) => pre && post ? " " : "")
  );
  text = text.replace(/([，,]\s*)?(?:嗯+|呃+|唔+|欸+)(\s*[，,])?/gu, drop("filler", (pre, post) => pre && post ? "\uFF0C" : ""));
  text = text.replace(/,\s*(?:you know|i mean|basically|like)\s*,/giu, (match) => {
    add(ctx, "filler", match.replace(/[,\s]+/g, " ").trim(), "");
    return " ";
  });
  text = text.replace(
    /(?<=(?:^|\s)(?:and|but|so|or))\s+like\s*,?\s+(?=(?:the|a|an|this|that|these|those|we|i|you|they|it|there|really|super|totally|just)(?![A-Za-z]))/giu,
    () => {
      add(ctx, "filler", "like", "");
      return " ";
    }
  );
  text = text.replace(/(?<=(?:^|\s)(?:and|but|so|or))\s+like\s*$/iu, () => {
    add(ctx, "filler", "like", "");
    return "";
  });
  text = text.replace(/(?<!\s)\s*(?:,\s*)?you know\s*$/iu, (match) => {
    add(ctx, "filler", match.replace(/,/g, "").trim(), "");
    return "";
  });
  text = text.replace(/(那个)(?:\s*那个)+/gu, (match) => {
    add(ctx, "filler", match, "\u90A3\u4E2A");
    return "\u90A3\u4E2A";
  });
  text = text.replace(FILLER_BEFORE_HAN, () => {
    add(ctx, "filler", "\u90A3\u4E2A", "");
    return "";
  });
  text = text.replace(/([，,]\s*)(就是说|然后呢)/gu, (_match, pre, filler) => {
    add(ctx, "filler", filler, "");
    return pre;
  });
  text = text.replace(/(?<=这个|那个|我们|你们|他们|这边|那边|我|你)的话(?=\s|[，,]|$)/gu, () => {
    add(ctx, "filler", "\u7684\u8BDD", "");
    return "";
  });
  return text;
}
function removeRepeats(ctx, input) {
  let text = input.replace(/(?<![A-Za-z'’])([A-Za-z'’]+)(?:\s+\1)+(?![A-Za-z'’])/giu, (match, word) => {
    if (KEEP_REPEAT.has(word.toLowerCase())) return match;
    add(ctx, "filler", match, word);
    return word;
  });
  text = text.replace(/(我们|你们|他们|这个|就是|然后|所以|但是|因为|我|你|他|她)(?:\s*\1)+/gu, (match, word) => {
    add(ctx, "filler", match, word);
    return word;
  });
  return text;
}
function fixSpacing(ctx, input) {
  let text = input.replace(/\s+/gu, " ");
  text = text.replace(HAN_SPACE_HAN, "$1");
  text = text.replace(/ +([,.!?;:%)\]}])/g, "$1");
  text = text.replace(/ *([，。！？；：、）」』]) */gu, "$1");
  text = text.replace(/([（「『]) +/gu, "$1");
  if (!/\p{Script=Han}/u.test(text)) return text;
  text = text.replace(HAN_WORD, (_match, han, word) => {
    add(ctx, "spacing", han + word, `${han} ${word}`);
    return `${han} ${word}`;
  });
  text = text.replace(WORD_HAN, (_match, word, han) => {
    if (!han) return word;
    add(ctx, "spacing", word + han, `${word} ${han}`);
    return `${word} ${han}`;
  });
  return text;
}
function fixTerms(ctx, input) {
  let text = input;
  for (const rule of ctx.terms) {
    rule.re.lastIndex = 0;
    text = text.replace(rule.re, (match) => {
      if (match !== rule.to) add(ctx, "spelling", match, rule.to);
      return rule.to;
    });
  }
  const changes = /* @__PURE__ */ new Map();
  text = text.replace(DEFAULT_TERM_RE, (match) => {
    const order = TERM_ORDER.get(termKey(match));
    const to = DEFAULT_TERMS[order];
    if (ctx.record && match !== to) {
      const previous = changes.get(order);
      if (previous) previous.push(match);
      else changes.set(order, [match]);
    }
    return to;
  });
  for (const order of [...changes.keys()].sort((a, b) => a - b)) {
    for (const match of changes.get(order)) add(ctx, "spelling", match, DEFAULT_TERMS[order]);
  }
  text = text.replace(WHISPER, () => {
    add(ctx, "spelling", "whisper", "Whisper");
    return "Whisper";
  });
  text = text.replace(/(?<![A-Za-z'’])i(?!\.e\.)(?=(?:['’](?:m|ll|ve|d))?(?![A-Za-z'’]))/gu, () => {
    add(ctx, "spelling", "i", "I");
    return "I";
  });
  return text;
}
var FULL = { "?": "\uFF1F", "!": "\uFF01", ":": "\uFF1A", ";": "\uFF1B" };
function fixPunctuation(ctx, input) {
  let text = input.replace(HAN_COMMA, (match, han) => {
    add(ctx, "punctuation", match.trim(), `${han}\uFF0C`);
    return `${han}\uFF0C`;
  });
  text = text.replace(COMMA_HAN, (match) => {
    add(ctx, "punctuation", match.trim(), "\uFF0C");
    return "\uFF0C";
  });
  text = text.replace(HAN_MARK, (match, han, mark) => {
    add(ctx, "punctuation", match, han + FULL[mark]);
    return han + FULL[mark];
  });
  text = text.replace(HAN_PERIOD, (match, han) => {
    add(ctx, "punctuation", match, `${han}\u3002`);
    return `${han}\u3002`;
  });
  return text;
}
function clean(ctx, input, record = true) {
  const previous = ctx.record;
  ctx.record = previous && record;
  try {
    let text = removeFillers(ctx, input);
    text = removeRepeats(ctx, text);
    text = fixSpacing(ctx, text);
    text = fixTerms(ctx, text);
    text = fixPunctuation(ctx, text);
    return text.replace(/^[\s,，、.。:：;；]+/u, "").replace(/[\s,，、]+$/u, "").trim();
  } finally {
    ctx.record = previous;
  }
}
function cleanClause(ctx, input, emit) {
  let clause = ctx.clauses.get(input);
  if (!clause) {
    const corrections = [];
    clause = { text: clean({ ...ctx, corrections }, input), corrections };
    ctx.clauses.set(input, clause);
  }
  if (emit) {
    for (const { kind, from, to } of clause.corrections) add(ctx, kind, from, to);
  }
  return clause.text;
}
var latinCount = (text) => (text.match(/[A-Za-z]+/g) ?? []).length;
function styleOf(han, latin) {
  return han > 0 && han / 1.6 >= latin * 0.5 ? "zh" : "en";
}
function isQuestion(text, style) {
  if (style === "zh") return /(?:[吗么]|对不对|是不是|好不好|行不行)$/u.test(text) || /^(?:为什么|怎么办|是否|如何)/u.test(text);
  return /^(?:what|why|how|when|where|who|which|whose)\s+(?:is|are|was|were|do|does|did|can|could|should|would|will|has|have)(?![A-Za-z])/iu.test(text) || /^(?:is|are|was|were|do|does|did|can|could|should|would|will|has|have|shall)\s+(?:we|you|i|it|they|he|she|this|that|there|anyone|everyone)(?![A-Za-z])/iu.test(text);
}
function capitalize(ctx, input) {
  return input.replace(/^([\s"“'‘(（「『]*)([a-z][A-Za-z'’-]*)/u, (match, lead, word) => {
    if (KEEP_LOWER_START.has(word) || /[A-Z]/.test(word.slice(1))) return match;
    const next = word[0].toUpperCase() + word.slice(1);
    add(ctx, "punctuation", word, next);
    return lead + next;
  });
}
var tail = (text) => text.slice(-12);
function finalize(ctx, input, mode) {
  let text = capitalize(ctx, input.trim());
  const style = styleOf(hanCount(text), latinCount(text));
  text = text.replace(/[\s,，、;；:：\-–—]+$/u, "");
  if (!text) return text;
  if (mode === "heading") return text.replace(/[.。!！…]+$/u, "");
  if (mode === "item") {
    return /[.。]$/u.test(text) && !/[.。]/u.test(text.slice(0, -1)) ? text.slice(0, -1) : text;
  }
  if (mode === "intro") {
    text = text.replace(/[.。!！…]+$/u, "");
    const colon = style === "zh" || isHan(text.at(-1)) ? "\uFF1A" : ":";
    add(ctx, "punctuation", tail(text), tail(text) + colon);
    return text + colon;
  }
  if (/[.!?。！？…]["”’」』)）]*$/u.test(text)) {
    return text.replace(HAN_FINAL, (match, han, mark2, close) => {
      const full = mark2 === "." ? "\u3002" : mark2 === "?" ? "\uFF1F" : "\uFF01";
      add(ctx, "punctuation", match, han + full + close);
      return han + full + close;
    });
  }
  const question = isQuestion(text, style);
  const mark = style === "zh" ? question ? "\uFF1F" : "\u3002" : question ? "?" : ".";
  add(ctx, "punctuation", tail(text), tail(text) + mark);
  return text + mark;
}
function joinSentences(sentences) {
  const chunks = [];
  for (const sentence of sentences) {
    if (chunks.length && !/[。！？；：，、」』）]$/u.test(chunks.at(-1))) chunks.push(" ");
    if (sentence) chunks.push(sentence);
  }
  return chunks.join("");
}
var RANK = { start: 4, line: 3, hard: 2, cue: 1, soft: 0 };
var stronger = (a, b) => RANK[a] >= RANK[b] ? a : b;
var TERMINALS = /* @__PURE__ */ new Set([".", "!", "?", "\u3002", "\uFF01", "\uFF1F", "\u2026"]);
var CLOSERS = /* @__PURE__ */ new Set(['"', "\u201D", "\u2019", "'", "\u300D", "\u300F", ")", "\uFF09"]);
var SOFT_SEPARATORS = /* @__PURE__ */ new Set([",", "\uFF0C", ";", "\uFF1B"]);
var ABBREVIATIONS = /* @__PURE__ */ new Set(["e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "st", "jr", "sr", "inc", "ltd", "approx", "no", "fig", "u.s"]);
function isSentenceEnd(raw, index) {
  const char = raw[index];
  if (char !== ".") return true;
  const next = raw[index + 1];
  if (next !== void 0 && !isSpace(next) && !isHan(next) && !CLOSERS.has(next) && !TERMINALS.has(next)) return false;
  const word = /[A-Za-z.]+$/.exec(raw.slice(Math.max(0, index - 7), index))?.[0];
  if (word && ABBREVIATIONS.has(word.toLowerCase())) return false;
  let i = index;
  while (i > 0 && index - i < 3 && /\d/.test(raw[i - 1])) i--;
  if (i === index) return true;
  while (i > 0 && (raw[i - 1] === " " || raw[i - 1] === "	")) i--;
  return i !== 0 && raw[i - 1] !== "\n";
}
function latinWordsBack(raw, index) {
  let start = index;
  while (start > 0 && !isHan(raw[start - 1]) && !/[.,!?。，！？;；\n]/u.test(raw[start - 1])) start--;
  return words(raw.slice(start, index)).length;
}
function latinWordsForward(raw, index) {
  let end = index;
  while (end < raw.length && !isHan(raw[end]) && !/[.,!?。，！？;；\n]/u.test(raw[end])) end++;
  return words(raw.slice(index, end)).length;
}
function isPause(raw, from, to) {
  const previous = raw[from - 1];
  const next = raw[to];
  if (isHan(previous) && isHan(next)) return true;
  if (/[A-Za-z0-9]/.test(previous ?? "") && isHan(next) && (latinWordsBack(raw, from) >= 4 || ZH_HARD_START.test(raw.slice(to, to + 4)) || raw.startsWith("\u7136\u540E", to) || raw.startsWith("\u6240\u4EE5", to))) return true;
  if (isHan(previous) && isLatin(next) && latinWordsForward(raw, to) >= 4) return true;
  return false;
}
function segment(raw) {
  const pieces = [];
  let start = 0;
  let pending = "start";
  const flush = (end, next) => {
    let from = start;
    let to = end;
    while (from < to && isSpace(raw[from])) from++;
    while (to > from && isSpace(raw[to - 1])) to--;
    if (to > from) {
      pieces.push({ start: from, end: to, boundary: pending });
      pending = next;
    } else pending = stronger(pending, next);
  };
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    if (char === "\n" || char === "\r") {
      flush(index, "line");
      start = index + 1;
      continue;
    }
    if (TERMINALS.has(char) && isSentenceEnd(raw, index)) {
      let end = index + 1;
      while (end < raw.length && (TERMINALS.has(raw[end]) || CLOSERS.has(raw[end]))) end++;
      flush(end, "hard");
      start = end;
      index = end - 1;
      continue;
    }
    if (SOFT_SEPARATORS.has(char) && !(char === "," && /\d/.test(raw[index - 1] ?? "") && /\d/.test(raw[index + 1] ?? ""))) {
      flush(index, "soft");
      start = index + 1;
      continue;
    }
    if (isSpace(char)) {
      let end = index;
      while (end < raw.length && /[^\S\r\n]/u.test(raw[end])) end++;
      if (end < raw.length && raw[end] !== "\n" && raw[end] !== "\r" && index > start && isPause(raw, index, end)) {
        flush(index, "soft");
        start = end;
      }
      index = end - 1;
    }
  }
  flush(raw.length, "start");
  return pieces;
}
var WORD_CHAR = /[A-Za-z'’-]/u;
function wordStart(raw, min, end) {
  while (end > min && WORD_CHAR.test(raw[end - 1])) end--;
  return end;
}
function wordBefore(raw, min, index) {
  while (index > min && isSpace(raw[index - 1])) index--;
  return raw.slice(wordStart(raw, min, index), index).toLowerCase();
}
var NEXT_WORD = /\s*([A-Za-z'’-]+)/uy;
function wordAfter(raw, index) {
  NEXT_WORD.lastIndex = index;
  return NEXT_WORD.exec(raw)?.[1]?.toLowerCase();
}
var BACKOFF_EN = /^(?:and|so|then|also|okay|ok|plus|but|now|um+|uh+)$/iu;
var BACKOFF_ZH = /(?:所以|然后|还有|另外|而且|同时|那么|那个|嗯|呃|那)$/u;
function backoff(raw, min, index) {
  let position = index;
  for (let pass = 0; pass < 4; pass++) {
    let end = position;
    while (end > min && /[\s,]/u.test(raw[end - 1])) end--;
    const start = wordStart(raw, min, end);
    if ((start === min || isSpace(raw[start - 1])) && BACKOFF_EN.test(raw.slice(start, end))) {
      position = start;
      continue;
    }
    while (end > min && /[\s，,]/u.test(raw[end - 1])) end--;
    const match = BACKOFF_ZH.exec(raw.slice(Math.max(min, end - 2), end));
    if (!match) break;
    position = end - match[0].length;
  }
  return position;
}
function speakerStart(raw, min, cue) {
  let start = cue;
  for (let i = 0; i < 4 && start > min; i++) {
    while (start > min && !WORD_CHAR.test(raw[start - 1])) start--;
    const end = start;
    start = wordStart(raw, min, end);
    const word = raw.slice(start, end).toLowerCase();
    if (word === "i") return void 0;
    if (SPEAKER_DET.has(word)) return start;
  }
  return void 0;
}
function enabledFamilies(raw) {
  const enabled = /* @__PURE__ */ new Set();
  for (const rule of ORDINALS) {
    const values = /* @__PURE__ */ new Set();
    for (const match of raw.matchAll(rule.scan)) {
      values.add(ordinalValue(match.groups?.n ?? match[0]) || values.size + 1);
      if (values.size >= 2) {
        enabled.add(rule.family);
        break;
      }
    }
  }
  return enabled;
}
var TODO_NOUN = /\s*(?:lists?|apps?|items?)(?![A-Za-z])/iuy;
function refine(raw, base, families) {
  const refined = [];
  for (const piece of base) {
    const splits = /* @__PURE__ */ new Map();
    const text = raw.slice(piece.start, piece.end);
    const put = (position, split) => {
      if (position <= piece.start || position >= piece.end) return;
      const existing = splits.get(position);
      splits.set(position, existing ? { boundary: stronger(existing.boundary, split.boundary), quote: existing.quote || split.quote } : split);
    };
    const scan = (re, visit) => {
      re.lastIndex = 0;
      for (const match of text.matchAll(re)) visit(piece.start + match.index, piece.start + match.index + match[0].length, match);
    };
    scan(SECTION_MID_EN, (start) => {
      if (DET_PREP.has(wordBefore(raw, piece.start, start) ?? "")) return;
      put(backoff(raw, piece.start, start), { boundary: "cue" });
    });
    scan(SECTION_MID_ZH, (start, end) => {
      if (start > piece.start && ZH_PREV_BLOCK.test(raw[start - 1]) || raw[end] === "\u7684") return;
      put(backoff(raw, piece.start, start), { boundary: "cue" });
    });
    for (const rule of ORDINALS) {
      if (!families.has(rule.family)) continue;
      scan(rule.scan, (start, end) => {
        if (rule.family.startsWith("en")) {
          const previous = wordBefore(raw, piece.start, start);
          if (previous && DET_PREP.has(previous) && rule.family !== "en-point") return;
          if (rule.family === "en-ord" && ORD_NOUNS.has(wordAfter(raw, end) ?? "")) return;
        } else if (rule.family !== "zh-seq" && start > piece.start && /[的个]/u.test(raw[start - 1])) return;
        put(backoff(raw, piece.start, start), { boundary: "cue" });
      });
    }
    scan(TODO_MID, (start, end) => {
      const previous = wordBefore(raw, piece.start, start);
      if (previous && DET_PREP.has(previous) || start > piece.start && raw[start - 1] === "\u7684") return;
      TODO_NOUN.lastIndex = end;
      if (TODO_NOUN.test(raw)) return;
      put(backoff(raw, piece.start, start), { boundary: "cue" });
    });
    scan(CALLOUT_MID, (start) => put(backoff(raw, piece.start, start), { boundary: "cue" }));
    scan(TOPIC_MID_EN, (start) => put(backoff(raw, piece.start, start), { boundary: "cue" }));
    scan(TOPIC_MID_ZH, (start, end) => {
      const topic = raw.slice(start, end).replace(/^(?:首先|其次|接下来|然后|最后|再就是)是?(?:关于)?/u, "");
      if (PRONOUN_ZH.test(topic)) return;
      put(backoff(raw, piece.start, start), { boundary: "cue" });
      put(end, { boundary: "hard" });
    });
    scan(SPEECH_DIRECT, (start, end) => {
      if (wordBefore(raw, piece.start, start) === "i") return;
      put(end, { boundary: "cue", quote: true });
      const speaker = speakerStart(raw, piece.start, start);
      if (speaker !== void 0) put(speaker, { boundary: "hard" });
    });
    scan(SPEECH_QUOTED, (_start, end) => put(end, { boundary: "cue", quote: true }));
    scan(SPEECH_EXPLICIT, (_start, end) => put(end, { boundary: "cue", quote: true }));
    scan(SPEECH_ZH, (_start, end) => put(end, { boundary: "cue", quote: true }));
    let thirdWord;
    scan(TIME_SPLIT, (start, end) => {
      if (thirdWord === void 0) {
        const tokens = text.matchAll(WORD);
        tokens.next();
        tokens.next();
        thirdWord = piece.start + (tokens.next().value?.index ?? Infinity);
      }
      if (start <= thirdWord) return;
      if (TIME_SPLIT_BLOCK.has(wordBefore(raw, piece.start, start) ?? "")) return;
      put(end, { boundary: "hard" });
    });
    if (hanCount(text) >= 16) {
      scan(ZH_SOFT_MID, (start) => put(start, { boundary: "soft" }));
      scan(ZH_HARD_MID, (start) => put(start, { boundary: "hard" }));
    }
    const cuts = [...splits.keys()].sort((a, b) => a - b);
    let from = piece.start;
    let boundary = piece.boundary;
    let quote = false;
    const parts2 = [];
    for (const cut of [...cuts, piece.end]) {
      let start = from;
      let end = cut;
      while (start < end && isSpace(raw[start])) start++;
      while (end > start && isSpace(raw[end - 1])) end--;
      if (end > start) parts2.push({ start, end, boundary, ...quote ? { tag: "quote" } : {} });
      const split = splits.get(cut);
      if (split) {
        boundary = end > start ? split.boundary : stronger(boundary, split.boundary);
        quote = split.quote ?? false;
      }
      from = cut;
    }
    for (let index = 0; index < parts2.length; index++) {
      const part = parts2[index];
      const next = parts2[index + 1];
      if (next && next.tag !== "quote" && isJunkOnly(raw.slice(part.start, part.end))) {
        next.start = part.start;
        next.boundary = stronger(part.boundary, next.boundary);
      } else refined.push(part);
    }
  }
  const result = [];
  for (const piece of refined) {
    const text = raw.slice(piece.start, piece.end);
    const lead = leadLength(text);
    const core = text.slice(lead);
    const strong = SECTION_EN_STRONG.exec(core) ?? SECTION_ZH_STRONG.exec(core);
    const weak = strong ? null : SECTION_EN_WEAK.exec(core) ?? SECTION_ZH_WEAK.exec(core);
    const match = strong ?? weak;
    if (match && piece.tag !== "quote") {
      const after = core.slice(match[0].length);
      const colon = /^\s*[:：]/u.test(after);
      const rest = after.replace(/^[\s:：,，\-–—]+/u, "");
      const cut = piece.start + lead + match[0].length + (after.length - rest.length);
      if (rest && (colon || strong && splitAfterLabel(match.groups.cue, rest))) {
        result.push({ ...piece, end: piece.start + lead + match[0].length });
        result.push({ start: cut, end: piece.end, boundary: "hard" });
        continue;
      }
    }
    result.push(piece);
  }
  for (const piece of result) {
    if (piece.boundary === "soft" && ZH_HARD_START.test(raw.slice(piece.start, piece.end))) piece.boundary = "hard";
  }
  return result;
}
function splitAfterLabel(cue, rest) {
  if (ALWAYS_SPLIT_SECTION.test(cue)) return true;
  if (/^(?:is|are|was|were|include|includes|will|would|look|looks|seem|seems)(?![A-Za-z])/iu.test(rest)) return false;
  if (/^(?:是|就是|包括|有)/u.test(rest)) return false;
  if (TODO_SECTION.test(cue) && !/^(?:for|on|from|of|in|about|with|to|regarding)(?![A-Za-z])/iu.test(rest) && !/^(?:的|关于|针对)/u.test(rest)) return true;
  if (/^(?:we|i|you|they|he|she|it|our|so|everyone|the team)(?![A-Za-z])/iu.test(rest)) return true;
  if (/^(?:我们|我|大家|你们|他们)/u.test(rest)) return true;
  return words(rest).length > 4 || hanCount(rest) > 8;
}
function shortHeadingRest(rest) {
  if (!rest) return true;
  if (/^(?:is|are|was|were|include|includes|will)(?![A-Za-z])/iu.test(rest) || /^(?:是|就是|包括)/u.test(rest)) return false;
  return words(rest).length <= 4 && hanCount(rest) <= 8 && rest.length <= 40;
}
function sectionKind(heading) {
  const label = heading.trim().replace(/[\s:：,，.。!！?？…]+$/u, "");
  if (TODO_SECTION.test(label)) return "todo";
  if (LIST_SECTION.test(label)) return "list";
  return "plain";
}
function titleText(candidate) {
  let title = candidate.trim().replace(/[\s,，.。:：!！…]+$/u, "").replace(/^(?:the|a|an|our|my|this week's|today's)\s+/iu, "").replace(/^(?:一下|的)/u, "").replace(/\s+(?:today|yesterday|this morning|this afternoon|this week|tonight|just now)$/iu, "").replace(/[\s,，.。:：]+$/u, "").trim();
  if (/^(?:这个|那个|this|that|it)(?![A-Za-z])/iu.test(title)) return "";
  if (words(title).length > 10 || hanCount(title) > 24 || title.length > 60) return "";
  if (hanCount(title) < 2 && words(title).join("").length < 3) return "";
  title = title.replace(/^(?:um+|uh+)\s+/iu, "");
  return title;
}
function classify(ctx, pieces, families) {
  const { raw } = ctx;
  const items = [];
  const quoteNext = /* @__PURE__ */ new Set();
  let seenContent = false;
  pieces.forEach((piece, index) => {
    const text = raw.slice(piece.start, piece.end);
    const lead = leadLength(text);
    const core = text.slice(lead);
    const at = piece.start + lead;
    const base = { role: "prose", pieces: [piece], body: piece.start, cue: "" };
    const push = (item) => {
      if (item.role && item.role !== "prose" && item.role !== "quote" && item.role !== "intro" && lead) clean(ctx, text.slice(0, lead));
      items.push({ ...base, ...item });
      seenContent = true;
    };
    const next = pieces[index + 1];
    const nextText = next ? raw.slice(next.start, next.end) : "";
    if (piece.boundary === "line" || piece.boundary === "start") {
      const trimmed = text.trimStart();
      const offset = piece.start + (text.length - trimmed.length);
      for (const rule of MARKDOWN) {
        const match = rule.re.exec(trimmed);
        if (!match) continue;
        const bodyAt = offset + match.indices.groups.b[0];
        push({
          role: "markdown",
          markdown: rule.type,
          body: bodyAt,
          cue: trimmed.slice(0, match.indices.groups.b[0]).trim(),
          explicit: true,
          ...rule.level ? { level: rule.level(match), heading: trimmed.slice(match.indices.groups.b[0]) } : {},
          ...rule.checked ? { checked: rule.checked(match) } : {}
        });
        return;
      }
    }
    if (piece.tag === "quote" || quoteNext.has(index)) {
      push({ role: "quote" });
      return;
    }
    if (next && (piece.tag === "intro" || next.tag === "quote" || INTRO_END_ZH.test(text) || INTRO_END_EXPLICIT.test(text) || INTRO_END_EN.test(text) && QUOTE_START_EN.test(nextText) && wordBefore(text, 0, text.search(INTRO_END_EN)) !== "i")) {
      if (!next.tag) quoteNext.add(index + 1);
      push({ role: "intro" });
      return;
    }
    if (!core.trim()) {
      items.push(base);
      return;
    }
    if (!seenContent && pieces.length > 1) {
      for (const re of [...TITLE_EN, ...TITLE_ZH]) {
        const match = re.exec(core);
        const title = match?.groups?.t ? titleText(match.groups.t) : "";
        if (title) {
          push({ role: "title", heading: title, cue: core });
          return;
        }
      }
    }
    const strong = SECTION_EN_STRONG.exec(core) ?? SECTION_ZH_STRONG.exec(core);
    if (strong) {
      const rest = core.slice(strong[0].length).replace(/^[\s:：,，\-–—]+/u, "");
      if (shortHeadingRest(rest)) {
        const heading = core.replace(/[\s:：,，.。!！…]+$/u, "");
        push({ role: "section", heading, cue: strong.groups.cue, section: sectionKind(rest ? heading : strong.groups.cue) });
        return;
      }
    }
    const weak = SECTION_EN_WEAK.exec(core) ?? SECTION_ZH_WEAK.exec(core);
    if (weak && !core.slice(weak[0].length).replace(/^[\s:：]+/u, "").trim()) {
      push({ role: "section", heading: weak.groups.cue, cue: weak.groups.cue, section: sectionKind(weak.groups.cue) });
      return;
    }
    const topicEn = TOPIC_EN.exec(core);
    if (topicEn && words(topicEn.groups.t).length <= 7) {
      push({ role: "topic", heading: topicEn.groups.t.replace(/^(?:the|a|an)\s+/iu, ""), cue: core });
      return;
    }
    const topicZh = TOPIC_ZH.exec(core) ?? TOPIC_ZH_ABOUT.exec(core);
    if (topicZh && !PRONOUN_ZH.test(topicZh.groups.t)) {
      const suffix = topicZh.groups.suffix ?? "";
      push({ role: "topic", heading: topicZh.groups.t + (/^(?:方面|部分)$/u.test(suffix) ? suffix : ""), cue: core });
      return;
    }
    for (const rule of TODO_RULES) {
      const match = rule.re.exec(core);
      if (!match) continue;
      if (rule.maxWords && words(core).length > rule.maxWords) continue;
      if (rule.maxWords && /^(?:i|we)\s+(?:think|guess|feel)/iu.test(core)) continue;
      const group = match.indices?.groups?.b;
      const bodyAt = group ? at + group[0] : piece.end;
      push({ role: "todo", body: bodyAt, cue: raw.slice(at, bodyAt).trim(), checked: Boolean(rule.checked) });
      return;
    }
    const callout = CALLOUT_EN.exec(core) ?? CALLOUT_ZH.exec(core);
    if (callout && !/^注意一下(?:大家|你们)/u.test(core)) {
      push({ role: "callout", body: at + callout.indices.groups.b[0], label: callout.groups.l, cue: callout.groups.l });
      return;
    }
    for (const rule of ORDINALS) {
      if (!families.has(rule.family)) continue;
      const match = rule.start.exec(core);
      if (!match) continue;
      if (rule.family === "en-ord" && ORD_NOUNS.has(wordAfter(core, match[0].length) ?? "") && !/[:,]/.test(match[0])) continue;
      push({ role: rule.kind, family: rule.family, body: at + match[0].length, cue: match[0].trim() });
      return;
    }
    push({ role: "prose" });
  });
  return items;
}
var LISTISH = /* @__PURE__ */ new Set(["numbered", "bullet", "todo", "callout", "quote", "markdown"]);
function hasBody(ctx, item) {
  return item.pieces.some((piece) => {
    const start = Math.max(piece.start, item.body);
    return start < piece.end && cleanClause(ctx, ctx.raw.slice(start, piece.end), false) !== "";
  });
}
function adjust(ctx, input) {
  const clauses = input.filter((item) => item.role !== "prose" || item.pieces.some((piece) => cleanClause(ctx, ctx.raw.slice(piece.start, piece.end), false)));
  const grouped = [];
  let pending = [];
  for (let index = 0; index < clauses.length; index++) {
    const item = clauses[index];
    if (["numbered", "bullet", "todo", "callout"].includes(item.role) && !hasBody(ctx, item)) {
      const next = clauses[index + 1];
      if (next?.role === "prose") {
        item.pieces.push(...next.pieces);
        index++;
      } else if (next && ["numbered", "bullet", "todo", "callout", "quote"].includes(next.role)) {
        pending.push(...item.pieces);
        continue;
      } else {
        item.role = "prose";
        item.body = pending[0]?.start ?? item.pieces[0].start;
      }
    }
    if (pending.length) {
      item.pieces = pending.concat(item.pieces);
      pending = [];
    }
    const previous = grouped.at(-1);
    if (previous && item.role === "prose" && item.pieces[0].boundary === "soft" && LISTISH.has(previous.role) && !(previous.role === "markdown" && previous.markdown === "heading")) {
      for (const piece of item.pieces) previous.pieces.push(piece);
    } else grouped.push(item);
  }
  const items = [];
  for (let index = 0; index < grouped.length; index++) {
    const item = grouped[index];
    const previous = items.at(-1);
    if (item.role === "prose" && item.pieces[0].boundary !== "line" && previous && (previous.role === "numbered" || previous.role === "bullet") && previous.role === grouped[index + 1]?.role) {
      for (const piece of item.pieces) previous.pieces.push(piece);
    } else items.push(item);
  }
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (item.role !== "numbered" && item.role !== "bullet") continue;
    let end = index;
    while (items[end + 1]?.role === item.role) end++;
    if (end === index) {
      item.role = "prose";
      item.body = item.pieces[0].start;
    }
    index = end;
  }
  let section = "plain";
  for (const item of items) {
    if (item.role === "section" || item.role === "title" || item.role === "topic" || item.role === "markdown" && item.markdown === "heading") {
      section = item.role === "section" ? item.section ?? "plain" : "plain";
      continue;
    }
    if (item.role !== "prose" || section === "plain") continue;
    const text = item.pieces.map((piece) => ctx.raw.slice(piece.start, piece.end)).join(" ");
    if (words(text).length > 20 || hanCount(text) > 48) continue;
    item.role = section === "todo" ? "todo" : "bullet";
    item.explicit = true;
    item.checked = false;
  }
  const punctuated = /[.!?。！？，,]/u.test(ctx.raw);
  const lineText = (item) => ctx.raw.slice(item.pieces[0].start, item.pieces.at(-1).end);
  const shortLine = (item) => {
    if (!item || item.role !== "prose" || item.pieces.length !== 1 || !["line", "start"].includes(item.pieces[0].boundary)) return false;
    const text = lineText(item);
    return !/[.!?。！？:：]$/u.test(text) && words(text).length <= 12 && hanCount(text) <= 24;
  };
  for (let index = 0; index < items.length; index++) {
    let end = index;
    while (shortLine(items[end]) && (end === index || items[end].pieces[0].boundary === "line")) end++;
    if (end - index >= 3) for (let cursor = index; cursor < end; cursor++) Object.assign(items[cursor], { role: "bullet", explicit: true });
    else if (end - index === 1 && punctuated && items[index + 1]?.pieces[0].boundary === "line") {
      const text = lineText(items[index]);
      if (!/[,，;；:：]$/u.test(text) && words(text).length <= 6 && hanCount(text) <= 14 && text.length <= 40 && !/^(?:i|we|you|they|he|she|it)(?![A-Za-z])/iu.test(text) && !PRONOUN_ZH.test(text)) {
        Object.assign(items[index], { role: "section", heading: text, cue: text, section: sectionKind(text) });
      }
    }
    index = Math.max(index, end - 1);
  }
  for (let index = 0; index < items.length - 1; index++) {
    const item = items[index];
    if (item.role !== "prose" || !["numbered", "bullet", "todo"].includes(items[index + 1].role)) continue;
    const last = item.pieces.at(-1);
    const lastText = ctx.raw.slice(last.start, last.end);
    if (/[:：]\s*$/u.test(lastText) || ENUM_LEAD.test(lastText.replace(/[\s.。]+$/u, ""))) item.enumLead = true;
  }
  return items;
}
function renderSentences(ctx, parts2) {
  const sentences = [];
  const chunks = [];
  const carry = [];
  let previousEnd = -1;
  let suffix = "";
  let han = 0;
  let latin = 0;
  for (const { piece, from } of parts2) {
    const start = Math.max(piece.start, from);
    const end = previousEnd;
    previousEnd = piece.end;
    if (start >= piece.end) continue;
    let text = cleanClause(ctx, ctx.raw.slice(start, piece.end), true);
    if (!text) continue;
    if (CONJUNCTION_ONLY.test(text)) {
      carry.push(text);
      continue;
    }
    if (carry.length) {
      const space = isHan(carry.at(-1)?.at(-1)) && isHan(text[0]) ? "" : " ";
      text = carry.join(" ") + space + text;
      carry.length = 0;
    }
    if (chunks.length && piece.boundary !== "soft") {
      sentences.push(chunks.join(""));
      chunks.length = 0;
      suffix = "";
      han = latin = 0;
    }
    han += hanCount(text);
    latin += latinCount(text);
    let joiner = "";
    if (chunks.length) {
      const merged = isLatin(suffix.at(-1)) && isLatin(text[0]);
      const zh = styleOf(han, latin - Number(merged)) === "zh";
      if (/[,，、;；:：]$/u.test(suffix)) joiner = zh || isHan(text[0]) ? "" : " ";
      else {
        const comma = zh ? "\uFF0C" : ",";
        joiner = zh ? "\uFF0C" : ", ";
        if (!ctx.raw.slice(end, piece.start).includes(comma)) {
          add(ctx, "punctuation", `${suffix} ${text.slice(0, 8)}`, `${suffix}${joiner}${text.slice(0, 8)}`);
        }
      }
    }
    chunks.push(joiner, text);
    suffix = tail(suffix + joiner + tail(text));
  }
  if (carry.length) chunks.push(chunks.length ? " " : "", carry.join(" "));
  if (chunks.length) sentences.push(chunks.join(""));
  return sentences;
}
var CONJUNCTION_ONLY = /^(?:and|but|so|or|then|然后|所以|但是|而且)$/iu;
function parts(items) {
  return items.flatMap((item) => item.pieces.map((piece) => ({ piece, from: item.body })));
}
function spanOf(raw, items) {
  if (!items.length) return void 0;
  const start = items[0].pieces[0].start;
  const end = items.at(-1).pieces.at(-1).end;
  return { start, end, rawText: raw.slice(start, end) };
}
function itemText(ctx, item) {
  const sentences = renderSentences(ctx, parts([item]));
  if (sentences.length === 1) return finalize(ctx, sentences[0], "item");
  return joinSentences(sentences.map((sentence) => finalize(ctx, sentence, "sentence")));
}
function quoteText(ctx, item, label) {
  let body = joinSentences(renderSentences(ctx, parts([item])));
  body = body.replace(/^["“「『‘']+/u, "").replace(/["”」』’']+(?=[.!?。！？]?$)/u, "").replace(/["”」』’']+$/u, "");
  if (label) {
    const cleanLabel = clean(ctx, label, false);
    if (CALLOUT_SENTENCE_LABEL.test(label)) body = `${cleanLabel} ${body}`;
    else if (/\p{Script=Han}/u.test(label)) body = CALLOUT_ZH_COLON.test(label) ? `${cleanLabel}\uFF1A${body}` : cleanLabel + body;
    else body = `${cleanLabel}: ${body}`;
  }
  const sentences = body.split(/(?<=[.!?。！？])\s*/u).filter(Boolean);
  return joinSentences(sentences.map((sentence) => finalize(ctx, sentence, "sentence")));
}
function build(ctx, items, newId) {
  const drafts = [];
  let paragraph = [];
  let sentenceCount = 0;
  let length = 0;
  const structure = (block, cue) => {
    const marker = voiceFormattedBlocksToMarkdown([{ ...block, level: block.level ?? 2 }]).slice(0, 80);
    add(ctx, "structure", cue.trim() || block.text.slice(0, 40), marker);
  };
  const flush = () => {
    if (!paragraph.length) return;
    const sentences = renderSentences(ctx, parts(paragraph));
    const last = paragraph.at(-1);
    const lastMode = last.role === "intro" || last.enumLead ? "intro" : "sentence";
    const text = joinSentences(sentences.map((sentence, index) => finalize(ctx, sentence, index === sentences.length - 1 ? lastMode : "sentence")));
    if (text) drafts.push({ id: newId(), type: "paragraph", text, sourceSpan: spanOf(ctx.raw, paragraph) });
    paragraph = [];
    sentenceCount = length = 0;
  };
  for (const item of items) {
    if (item.role === "prose" || item.role === "intro") {
      if (paragraph.length) {
        if (item.pieces[0].boundary === "line" || item.pieces[0].boundary !== "soft" && (sentenceCount >= 4 || length >= 320)) flush();
      }
      paragraph.push(item);
      for (const piece of item.pieces) {
        if (piece.boundary !== "soft") sentenceCount++;
        length += piece.end - piece.start;
      }
      if (item.role === "intro" || item.enumLead) flush();
      continue;
    }
    flush();
    const sourceSpan = spanOf(ctx.raw, [item]);
    if (item.role === "title" || item.role === "section" || item.role === "topic" || item.role === "markdown" && item.markdown === "heading") {
      const text2 = finalize(ctx, clean(ctx, item.heading ?? ""), "heading");
      if (!text2) continue;
      const draft2 = { id: newId(), type: "heading", text: text2, sourceSpan, kind: item.role === "markdown" ? "markdown" : item.role, ...item.level ? { mdLevel: item.level } : {} };
      drafts.push(draft2);
      if (item.role !== "markdown") structure(draft2, item.cue);
      continue;
    }
    if (item.role === "quote" || item.role === "callout" || item.role === "markdown" && item.markdown === "quote") {
      const text2 = quoteText(ctx, item, item.role === "callout" ? item.label : void 0);
      if (!text2) continue;
      const draft2 = { id: newId(), type: "quote", text: text2, sourceSpan };
      drafts.push(draft2);
      if (item.role === "callout") structure(draft2, item.cue);
      continue;
    }
    const type = item.role === "markdown" ? item.markdown : item.role === "todo" ? "checkListItem" : item.role === "numbered" ? "numberedListItem" : "bulletListItem";
    const text = itemText(ctx, item);
    if (!text) continue;
    const draft = { id: newId(), type, text, sourceSpan, ...type === "checkListItem" ? { checked: Boolean(item.checked) } : {} };
    drafts.push(draft);
    if (item.role !== "markdown") structure(draft, item.cue || "");
  }
  flush();
  const titled = drafts[0]?.kind === "title";
  let seenH2 = false;
  for (const draft of drafts) {
    if (draft.type !== "heading") continue;
    let level;
    if (draft.kind === "title") level = 2;
    else if (titled) level = 3;
    else if (draft.kind === "section") level = 2;
    else if (draft.kind === "topic") level = seenH2 ? 3 : 2;
    else level = draft.mdLevel === 3 && seenH2 ? 3 : 2;
    if (level === 2) seenH2 = true;
    draft.level = level;
  }
  return drafts.map(({ kind: _kind, mdLevel: _mdLevel, ...block }) => block);
}
function restrictBlockTypes(result, allowed) {
  if (!allowed?.length) return result;
  const permitted = new Set(allowed.filter((type) => blockTypes.has(type)));
  if (!permitted.size || VOICE_BLOCK_TYPES.every((type) => permitted.has(type))) return result;
  const fallback = {
    heading: ["paragraph"],
    paragraph: ["paragraph"],
    quote: ["paragraph"],
    bulletListItem: ["paragraph"],
    numberedListItem: ["bulletListItem", "paragraph"],
    checkListItem: ["bulletListItem", "paragraph"]
  };
  const formattedBlocks = result.formattedBlocks.map((block) => {
    if (permitted.has(block.type)) return block;
    const type = fallback[block.type].find((candidate) => permitted.has(candidate)) ?? "paragraph";
    const { level: _level, checked: _checked, ...rest } = block;
    return { ...rest, type };
  });
  return { ...result, formattedBlocks };
}
function runHeuristic(request, newId, vocabulary = []) {
  const started = now();
  const raw = typeof request?.rawTranscript === "string" ? request.rawTranscript : "";
  const languages = detectVoiceLanguages(raw);
  const detectedLanguages = languages.detectedLanguages.length || !request?.language || request.language === "auto" ? languages.detectedLanguages : [request.language];
  if (!raw.trim()) return { formattedBlocks: [], corrections: [], detectedLanguages, mode: "heuristic", inferenceMs: 0, model: HEURISTIC_MODEL };
  const corrections = [];
  const terms = customRules(vocabulary);
  const ctx = { raw, corrections, terms, clauses: /* @__PURE__ */ new Map(), record: true };
  const pieces = [];
  let carried;
  const families = enabledFamilies(raw);
  for (const piece of refine(raw, segment(raw), families)) {
    if (isJunkOnly(raw.slice(piece.start, piece.end)) && piece.tag !== "quote") {
      clean(ctx, raw.slice(piece.start, piece.end));
      carried = carried ? stronger(carried, piece.boundary) : piece.boundary;
      continue;
    }
    pieces.push(carried ? { ...piece, boundary: stronger(carried, piece.boundary) } : piece);
    carried = void 0;
  }
  const items = adjust(ctx, classify(ctx, pieces, families));
  const formattedBlocks = build(ctx, items, newId);
  const firstHeading = formattedBlocks.find((block) => block.type === "heading");
  const result = {
    formattedBlocks,
    corrections,
    ...firstHeading ? { summaryTitle: firstHeading.text } : {},
    detectedLanguages,
    mode: "heuristic",
    inferenceMs: Math.max(0, Math.round(now() - started)),
    model: HEURISTIC_MODEL
  };
  return restrictBlockTypes(result, request?.availableBlockTypes);
}
function formatVoiceTranscriptHeuristic(request, newId = defaultNewId) {
  return runHeuristic(request, newId);
}
function formatVoiceTranscriptDeterministic(rawTranscript, options = {}) {
  return runHeuristic({ rawTranscript, language: options.language, availableBlockTypes: options.availableBlockTypes }, options.newId ?? defaultNewId, options.vocabulary);
}
var invalid = (reason) => new Error(`The voice format could not be checked: ${reason}.`);
function parseModelJson(input) {
  if (typeof input !== "string") return input;
  const json = input.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/u, "$1");
  try {
    return JSON.parse(json);
  } catch {
    throw invalid("the reply is not JSON");
  }
}
function readStrict(input, raw, newId) {
  const value = parseModelJson(input);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("expected an object");
  const record = value;
  if (!Array.isArray(record.formattedBlocks)) throw invalid("formattedBlocks must be an array");
  if (record.formattedBlocks.length > 500) throw invalid("too many blocks");
  const ids = /* @__PURE__ */ new Set();
  let seenH2 = false;
  let total = 0;
  const formattedBlocks = [];
  for (const entry of record.formattedBlocks) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw invalid("each block must be an object");
    const block = entry;
    if (typeof block.type !== "string" || !blockTypes.has(block.type)) throw invalid(`unknown block type ${String(block.type)}`);
    if (typeof block.text !== "string") throw invalid("block text must be a string");
    if (block.text.length > 2e4) throw invalid("a block is too long");
    const text = block.text.replace(/\s+$/u, "").replace(/^\s+/u, "");
    if (!text) continue;
    total += text.length;
    const type = block.type;
    let id = typeof block.id === "string" && block.id.trim() && block.id.length <= 200 ? block.id : "";
    if (!id || ids.has(id)) id = newId();
    ids.add(id);
    const next = { id, type, text };
    if (type === "heading") {
      const requested = typeof block.level === "number" && Number.isFinite(block.level) ? block.level : 2;
      let level = requested >= 3 ? 3 : 2;
      if (level === 3 && !seenH2) level = 2;
      if (level === 2) seenH2 = true;
      next.level = level;
    }
    if (type === "checkListItem") next.checked = block.checked === true;
    const span = block.sourceSpan;
    if (span && typeof span === "object" && Number.isInteger(span.start) && Number.isInteger(span.end)) {
      const start = span.start;
      const end = span.end;
      if (start >= 0 && end >= start) {
        if (typeof raw === "string") {
          if (end <= raw.length) next.sourceSpan = { start, end, rawText: raw.slice(start, end) };
        } else if (typeof span.rawText === "string" && span.rawText.length === end - start) {
          next.sourceSpan = { start, end, rawText: span.rawText };
        }
      }
    }
    formattedBlocks.push(next);
  }
  if (typeof raw === "string" && raw.trim()) {
    if (!formattedBlocks.length) throw invalid("no blocks for a non-empty transcript");
    if (total > raw.length * 3 + 400) throw invalid("the reply is much longer than the transcript");
  }
  const corrections = Array.isArray(record.corrections) ? record.corrections.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const correction = entry;
    if (typeof correction.from !== "string" || typeof correction.to !== "string" || !CORRECTION_KINDS.includes(correction.kind)) return [];
    return [{ from: correction.from, to: correction.to, kind: correction.kind }];
  }).slice(0, 2e3) : [];
  const claimed = Array.isArray(record.detectedLanguages) ? record.detectedLanguages : [];
  let detectedLanguages = ["en", "zh"].filter((language) => claimed.includes(language));
  if (!detectedLanguages.length) detectedLanguages = detectVoiceLanguages(raw ?? formattedBlocks.map((block) => block.text).join("\n")).detectedLanguages;
  const summaryTitle = typeof record.summaryTitle === "string" && record.summaryTitle.trim() ? record.summaryTitle.trim().slice(0, 200) : void 0;
  return {
    formattedBlocks,
    corrections,
    ...summaryTitle ? { summaryTitle } : {},
    detectedLanguages: [...detectedLanguages],
    mode: record.mode === "heuristic" ? "heuristic" : "local-llm",
    inferenceMs: typeof record.inferenceMs === "number" && Number.isFinite(record.inferenceMs) && record.inferenceMs >= 0 ? Math.round(record.inferenceMs) : 0,
    model: typeof record.model === "string" && record.model.trim() ? record.model.trim() : "unknown"
  };
}
function readVoiceFormatResult(input, fallbackRawTranscript, newId = defaultNewId) {
  try {
    return readStrict(input, fallbackRawTranscript, newId);
  } catch (error) {
    if (typeof fallbackRawTranscript === "string" && fallbackRawTranscript.trim()) {
      return formatVoiceTranscriptHeuristic({ rawTranscript: fallbackRawTranscript }, newId);
    }
    throw error;
  }
}
function validateVoiceFormatResult(input, rawTranscript) {
  return readVoiceFormatResult(input, rawTranscript);
}
function abortReason(signal) {
  return signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}
async function formatVoiceTranscript(request, options = {}) {
  const raw = typeof request?.rawTranscript === "string" ? request.rawTranscript : "";
  const newId = options.newId ?? defaultNewId;
  const local = () => formatVoiceTranscriptHeuristic({ ...request, rawTranscript: raw }, newId);
  if (options.signal?.aborted) throw abortReason(options.signal);
  if (!raw.trim()) return local();
  const fetcher = options.fetcher ?? (typeof fetch === "function" ? fetch.bind(globalThis) : void 0);
  if (options.preferHeuristic || !fetcher) return local();
  const controller = new AbortController();
  const relay = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", relay, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 2e4);
  try {
    const response = await fetcher(`${(options.serverUrl ?? DEFAULT_LOCAL_VOICE_SERVER_URL).replace(/\/+$/u, "")}/format-voice`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        rawTranscript: raw,
        language: request.language ?? "auto",
        ...request.existingNoteContext ? { existingNoteContext: request.existingNoteContext.slice(-4e3) } : {},
        ...request.availableBlockTypes?.length ? { availableBlockTypes: [...request.availableBlockTypes] } : {}
      }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`format-voice answered ${response.status}`);
    const reply = await response.json();
    if (options.signal?.aborted) throw abortReason(options.signal);
    return restrictBlockTypes(readVoiceFormatResult(reply, raw, newId), request.availableBlockTypes);
  } catch (error) {
    if (options.signal?.aborted) throw abortReason(options.signal);
    return local();
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", relay);
  }
}
function voiceFormattedBlocksToMarkdown(blocks) {
  const lines = [];
  let previous;
  let number = 0;
  for (const block of blocks ?? []) {
    const text = (block?.text ?? "").trim();
    if (!text) continue;
    const listy = block.type === "bulletListItem" || block.type === "numberedListItem" || block.type === "checkListItem";
    number = block.type === "numberedListItem" ? previous === "numberedListItem" ? number + 1 : 1 : 0;
    let line;
    switch (block.type) {
      case "heading":
        line = `${block.level === 3 ? "###" : "##"} ${text.replace(/\s*\n\s*/gu, " ")}`;
        break;
      case "bulletListItem":
        line = `- ${text}`;
        break;
      case "numberedListItem":
        line = `${number}. ${text}`;
        break;
      case "checkListItem":
        line = `- [${block.checked ? "x" : " "}] ${text}`;
        break;
      case "quote":
        line = text.split(/\r?\n/u).map((part) => `> ${part}`.trimEnd()).join("\n");
        break;
      default:
        line = /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>)/u.test(text) ? `\\${text}` : text;
    }
    if (lines.length) lines.push(listy && previous === block.type ? "\n" : "\n\n");
    lines.push(line);
    previous = block.type;
  }
  return lines.join("");
}
function voiceBlocksToPartialBlocks(blocks, options = {}) {
  return (blocks ?? []).filter((block) => block && blockTypes.has(block.type)).map((block) => {
    const id = options.keepIds ? { id: block.id } : {};
    if (block.type === "heading") return { ...id, type: "heading", props: { level: block.level === 3 ? 3 : 2 }, content: block.text };
    if (block.type === "checkListItem") return { ...id, type: "checkListItem", props: { checked: Boolean(block.checked) }, content: block.text };
    return { ...id, type: block.type, content: block.text };
  });
}
function resolveVoiceRecordLiveState(record, hasBlock) {
  const lastMode = record.activeMode === "raw" ? "raw" : "formatted";
  const sets = {
    formatted: record.formattedBlockIds ?? (lastMode === "formatted" ? record.insertedBlockIds : void 0) ?? [],
    raw: record.rawBlockIds ?? (lastMode === "raw" ? record.insertedBlockIds : void 0) ?? []
  };
  const present = (ids) => ids.filter((id) => {
    try {
      return hasBlock(id);
    } catch {
      return false;
    }
  });
  for (const mode of [lastMode, lastMode === "raw" ? "formatted" : "raw"]) {
    const live = present(sets[mode]);
    if (live.length) return { mode, blockIds: live };
  }
  return { mode: null, blockIds: [] };
}
export {
  VOICE_BLOCK_TYPES,
  detectTranscriptLanguages,
  detectVoiceLanguages2 as detectVoiceLanguages,
  formatVoiceTranscript,
  formatVoiceTranscriptDeterministic,
  formatVoiceTranscriptHeuristic,
  readVoiceFormatResult,
  resolveVoiceRecordLiveState,
  summarizeVoiceCorrections,
  validateVoiceFormatResult,
  voiceBlocksToPartialBlocks,
  voiceFormattedBlocksToMarkdown
};
