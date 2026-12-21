"""Structure for unpunctuated spoken transcripts (English, 中文 and code-switching).

Raw ASR output often has no punctuation at all: "um 那个今天过一下 X 首先是架构方面 ...".
The punctuation-driven rules in ``formatter._structure`` see one sentence there and
return one paragraph. This module mirrors ``formatVoiceTranscriptHeuristic`` in
``src/voice-format.ts`` (segment -> refine -> classify -> adjust -> build), so the
server and the browser give the same blocks for the same unpunctuated transcript:
pauses between Chinese clauses, spoken ordinals (第一/首先/step one/first), section
labels (下一步/action items/rollout plan), topics (架构方面), quotes (原话是/said I ...),
to-dos (待办/todo) and spoken titles (今天过一下 X / quick notes from X).

Keep it in step with ``src/voice-format.ts``. Python ``re`` needs fixed-width
lookbehinds, so the few variable-width ones in the TypeScript are written as
alternatives here.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from itertools import islice
from typing import Any, Callable, Optional

HAN = "\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3005\u3007"
H = f"[{HAN}]"
_HAN_ONE = re.compile(H)
# The TS lookbehind (?<=\p{Script=Han}|[A-Za-z0-9]\s?) as fixed-width alternatives.
_LB_HAN_OR_WORD = rf"(?:(?<=[{HAN}])|(?<=[A-Za-z0-9])|(?<=[A-Za-z0-9]\s))"

Correction = dict[str, str]


def is_han(ch: Optional[str]) -> bool:
    return bool(ch) and bool(_HAN_ONE.match(ch))  # type: ignore[arg-type]


def is_latin(ch: Optional[str]) -> bool:
    return bool(ch and ch.isascii() and ch.isalpha())


def is_space(ch: Optional[str]) -> bool:
    return bool(ch) and ch.isspace()  # type: ignore[union-attr]


_WORD = re.compile(r"[A-Za-z0-9]+(?:['’][A-Za-z]+)*")


def words(text: str) -> list[str]:
    return _WORD.findall(text)


def han_count(text: str) -> int:
    return len(_HAN_ONE.findall(text))


def char_at(text: str, i: int) -> Optional[str]:
    return text[i] if 0 <= i < len(text) else None


# --- Lexicon ----------------------------------------------------------------------------

LEAD_JUNK = re.compile(
    r"^(?:[\s,，、.。:：;；!！?？…\-–—]+|(?:um+|uh+|uhm+|erm+|er|hmm+|mm+|mhm|ah+|okay|ok|alright|so|and|also|then|well|plus|but)"
    r"(?![A-Za-z'’-])|嗯+|呃+|唔+|欸+|那个|就是说|然后呢|然后|所以|另外|还有|而且|同时|那么|啊|哦|噢|额|那)+",
    re.I,
)


def lead_length(text: str) -> int:
    m = LEAD_JUNK.match(text)
    return m.end() if m else 0


def is_junk_only(text: str) -> bool:
    return lead_length(text) == len(text)


EN_ORD = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
    "first": 1,
    "firstly": 1,
    "second": 2,
    "secondly": 2,
    "third": 3,
    "thirdly": 3,
    "fourth": 4,
    "fourthly": 4,
    "fifth": 5,
    "fifthly": 5,
    "finally": 99,
    "lastly": 99,
    "last": 99,
    "another": 2,
    "other": 2,
}
ZH_DIGIT = {
    "一": 1,
    "二": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
    "十": 10,
}
ZH_SEQ = {
    "首先": 1,
    "其次": 2,
    "再次": 3,
    "再者": 3,
    "最后": 99,
    "一个是": 1,
    "一是": 1,
    "二是": 2,
    "三是": 3,
    "四是": 4,
    "另一个是": 2,
    "另外一个是": 2,
    "还有一个是": 3,
}


def ordinal_value(token: str) -> int:
    key = re.sub(r"\s+of\s+all$", "", token.lower()).strip()
    if re.fullmatch(r"\d+", key):
        return int(key)
    if key in EN_ORD:
        return EN_ORD[key]
    if re.fullmatch(r"[一二两三四五六七八九十]+", key):
        if key == "十":
            return 10
        if key.startswith("十"):
            return 10 + ZH_DIGIT.get(key[1:2], 0)
        if "十" in key:
            return ZH_DIGIT.get(key[0], 1) * 10 + ZH_DIGIT.get(key[2:3], 0)
        return ZH_DIGIT.get(key, 0)
    return ZH_SEQ.get(key, 0)


@dataclass(frozen=True)
class OrdinalRule:
    family: str
    kind: str  # "numbered" | "bullet"
    start: re.Pattern[str]
    scan: re.Pattern[str]


_EN_N10 = r"one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2}"
_EN_ORDW = r"first(?:ly)?(?:\s+of\s+all)?|second(?:ly)?|third(?:ly)?|fourth(?:ly)?|fifth(?:ly)?|finally|lastly"
_NB = r"(?<![A-Za-z'’-])"
ORD_NOUNS = {
    "time",
    "times",
    "half",
    "quarter",
    "place",
    "one",
    "ones",
    "thing",
    "things",
    "day",
    "week",
    "month",
    "year",
    "version",
    "draft",
    "impression",
    "glance",
    "hand",
    "class",
    "name",
    "person",
    "round",
    "pass",
    "look",
    "step",
    "steps",
    "and",
    "or",
    "of",
    "person's",
    "few",
}
ORDINALS: list[OrdinalRule] = [
    OrdinalRule(
        "en-step",
        "numbered",
        re.compile(rf"^step\s+(?P<n>{_EN_N10})(?![A-Za-z])(?:\s*[:,.\-–])?\s*", re.I),
        re.compile(rf"{_NB}step\s+(?P<n>{_EN_N10})(?![A-Za-z])", re.I),
    ),
    OrdinalRule(
        "en-ord",
        "numbered",
        re.compile(rf"^(?P<n>{_EN_ORDW})(?![A-Za-z'’-])(?:\s*[:,\-–])?\s*", re.I),
        re.compile(rf"{_NB}(?P<n>{_EN_ORDW})(?![A-Za-z'’-])", re.I),
    ),
    OrdinalRule(
        "en-num",
        "numbered",
        re.compile(
            r"^number\s+(?P<n>one|two|three|four|five|six|\d)(?![A-Za-z])(?:\s*[:,.\-–])?\s*",
            re.I,
        ),
        re.compile(
            rf"{_NB}number\s+(?P<n>one|two|three|four|five|six|\d)(?![A-Za-z])", re.I
        ),
    ),
    OrdinalRule(
        "en-point",
        "bullet",
        re.compile(
            r"^(?:the\s+)?(?P<n>first|second|third|fourth|other|last|another)\s+(?:one|point|thing|issue|problem|concern|item)\s+(?:is|was)(?![A-Za-z])(?:\s*[:,\-–])?\s*",
            re.I,
        ),
        re.compile(
            rf"{_NB}(?:the\s+)?(?P<n>first|second|third|fourth|other|last|another)\s+(?:one|point|thing|issue|problem|concern|item)\s+(?:is|was)(?![A-Za-z])",
            re.I,
        ),
    ),
    OrdinalRule(
        "zh-point",
        "bullet",
        re.compile(
            r"^第(?P<n>[一二两三四五六七八九十]{1,3}|\d{1,2})(?:点|个(?:就)?是|个)[：:，,、\s]*"
        ),
        re.compile(r"第(?P<n>[一二两三四五六七八九十]{1,3}|\d{1,2})(?:点|个(?:就)?是)"),
    ),
    OrdinalRule(
        "zh-ord",
        "numbered",
        re.compile(
            r"^第(?P<n>[一二三四五六七八九十]{1,3}|\d{1,2})(?:步|条)?(?![次天年季周名页章版期轮批层届位代件点个部节])[：:，,、\s]*"
        ),
        re.compile(
            r"第(?P<n>[一二三四五六七八九十]{1,3}|\d{1,2})(?:步|条)?(?![次天年季周名页章版期轮批层届位代件点个部节])"
        ),
    ),
    OrdinalRule(
        "zh-seq",
        "numbered",
        re.compile(
            r"^(?P<n>首先|其次|再次|再者|最后)(?:是|呢|的话)?(?![一的还就才也])[：:，,、\s]*"
        ),
        re.compile(r"(?P<n>首先|其次|再次|再者|最后)(?![一的还就才也])"),
    ),
    OrdinalRule(
        "zh-pair",
        "bullet",
        re.compile(
            r"^(?P<n>一个是|另一个是|另外一个是|一是|二是|三是|四是)[：:，,\s]*"
        ),
        re.compile(r"(?P<n>一个是|另一个是|另外一个是)"),
    ),
]

_NA = r"(?![A-Za-z'’-])"
SECTION_EN_STRONG = re.compile(
    r"^(?P<cue>next steps?|action items|to-?dos|to do list|follow[- ]?ups|key takeaways|takeaways|open questions|rollout plan|"
    r"launch plan|release plan|status update|summary|agenda|background|key decisions|decisions made|main points|key points|"
    r"known issues|main issues)" + _NA,
    re.I,
)
SECTION_EN_WEAK = re.compile(
    r"^(?P<cue>recap|overview|context|notes|updates?|decisions?|risks?|blockers?|timeline|goals?|priorities|scope|feedback|"
    r"highlights?|results|findings|conclusions?|questions|issues|problems|learnings|wins|plan|requirements|deliverables|owners|"
    r"budget|metrics)" + _NA,
    re.I,
)
SECTION_ZH_STRONG = re.compile(
    r"^(?P<cue>下一步(?:计划|安排|行动)?|后续(?:计划|步骤|安排|行动)|待办事项|行动项|核心结论|主要结论|主要问题|关键问题|遗留问题|"
    r"开放问题|会议总结|总结一下|小结一下|背景介绍|风险点)"
)
SECTION_ZH_WEAK = re.compile(
    r"^(?P<cue>总结|小结|背景|结论|问题|议程|决定|决策|风险|时间线|时间表|计划|概述|要点|重点|亮点|进展|目标|需求|反馈|复盘|后续|备注|现状)"
)
SECTION_MID_EN = re.compile(
    _NB
    + r"(?:next steps|action items|to-dos|follow[- ]ups|key takeaways|open questions|rollout plan|launch plan|release plan|"
    r"status update)" + _NA,
    re.I,
)
SECTION_MID_ZH = re.compile(
    r"(?:下一步(?:计划|安排|行动)?|后续(?:计划|步骤|安排|行动)|待办事项|行动项|核心结论|主要结论|主要问题|关键问题|遗留问题|开放问题|总结一下|小结一下)"
)
TODO_SECTION = re.compile(
    r"^(?:next steps?|action items|to-?dos|to do list|follow[- ]?ups|下一步.*|后续(?:计划|步骤|安排|行动)|待办事项|行动项)$",
    re.I,
)
LIST_SECTION = re.compile(
    r"^(?:key takeaways|takeaways|open questions|main points|key points|known issues|main issues|highlights?|risks?|blockers?|"
    r"decisions?|key decisions|要点|重点|亮点|主要问题|关键问题|遗留问题|开放问题|风险点|风险|问题|核心结论|主要结论)$",
    re.I,
)
ALWAYS_SPLIT_SECTION = re.compile(r"^(?:action items|to-?dos|待办事项|行动项)$", re.I)

DET_PREP = {
    "the",
    "a",
    "an",
    "our",
    "my",
    "your",
    "their",
    "his",
    "her",
    "its",
    "these",
    "those",
    "this",
    "that",
    "of",
    "for",
    "about",
    "on",
    "in",
    "to",
    "with",
    "some",
    "any",
    "no",
    "discuss",
    "discussed",
    "review",
    "reviewed",
    "cover",
    "covered",
    "into",
    "from",
    "is",
    "are",
    "was",
    "were",
}
ZH_PREV_BLOCK = re.compile(r"[的了个些这那和与及在对把就]$")

TITLE_EN = [
    re.compile(
        r"^(?:(?:quick|some|a few|meeting|my|our|brief)\s+)*(?:notes?|recap|summary|debrief|minutes|thoughts|takeaways)\s+(?:from|on|of|for|about)\s+(?P<t>.+)$",
        re.I,
    ),
    re.compile(
        r"^(?:let'?s|let me|i(?:'m| am) going to|we(?:'re| are) going to|i want to|today (?:we(?:'re| are)|i(?:'m| am)|let'?s))\s+(?:quickly\s+)?(?:go over|going over|talk about|talking about|walk through|walking through|review|reviewing|discuss|discussing|cover|covering|recap|recapping)\s+(?P<t>.+)$",
        re.I,
    ),
]
TITLE_ZH = [
    re.compile(
        r"^(?:今天|这次|本次|我们|我)?(?:来|先|简单)?(?:记录一下|记一下|过一下|聊一下|讨论一下|说一下|同步一下|回顾一下|梳理一下|整理一下|复盘一下)(?P<t>.+)$"
    ),
    re.compile(r"^(?P<t>.{2,30}?(?:纪要|会议记录|周会|例会|复盘|笔记))$"),
]
TOPIC_EN = re.compile(
    r"^(?:moving on to|next topic(?: is)?|next up(?: is)?|let'?s talk about|switching (?:over )?to|turning to|regarding|as for|on the topic of)\s+(?P<t>.+)$",
    re.I,
)
TOPIC_ZH = re.compile(
    r"^(?:首先|其次|然后|接下来|再就是|最后|第[一二三四五六七八九十]+)?(?:是|说一下|讲一下|看一下|聊一下|来看)?(?:关于)?(?P<t>[^，。！？,.!?\s]{1,12}?)(?P<suffix>方面|部分|这块|这一块|这一部分)$"
)
TOPIC_ZH_ABOUT = re.compile(r"^关于(?P<t>[^，。！？,.!?]{1,14})$")
TOPIC_MID_EN = re.compile(
    _NB
    + r"(?:moving on to|next topic(?: is)?|let'?s talk about|switching (?:over )?to)"
    + _NA,
    re.I,
)
TOPIC_MID_ZH = re.compile(
    rf"(?:首先|其次|接下来|然后|最后|再就是)是?(?:关于)?[{HAN}A-Za-z]{{1,10}}?(?:方面|这块|这一块|部分)"
)
PRONOUN_ZH = re.compile(r"^(?:我|你|他|她|它|大家|咱)")


@dataclass(frozen=True)
class CueRule:
    re: re.Pattern[str]
    checked: bool = False
    keep: bool = False
    max_words: int = 0


TODO_RULES: list[CueRule] = [
    CueRule(
        re.compile(
            r"^(?:to-?dos?|action item)(?![A-Za-z'’-])(?:\s*[:,\-–]\s*|\s+|$)(?P<b>.*)$",
            re.I,
        )
    ),
    CueRule(re.compile(r"^to do(?:\s*[:,\-–]\s*(?P<b>.*)|$)", re.I)),
    CueRule(
        re.compile(
            r"^(?:remember to|don'?t forget to|do not forget to|make sure to)\s+(?P<b>.+)$",
            re.I,
        )
    ),
    CueRule(
        re.compile(
            r"^(?P<b>(?:make sure|follow up|double[- ]check|circle back)\s+.+)$", re.I
        ),
        keep=True,
    ),
    CueRule(
        re.compile(
            r"^(?:(?:we|i|you|someone|somebody|they)\s+(?:really\s+)?(?:need|needs|have|has|must|gotta|got)\s+to|we\s+must|need\s+to|have\s+to)\s+(?P<b>.+)$",
            re.I,
        ),
        max_words=18,
    ),
    CueRule(
        re.compile(r"^(?:done|completed|finished)\s*[:,\-–]\s*(?P<b>.+)$", re.I),
        checked=True,
    ),
    CueRule(
        re.compile(
            r"^(?:待办(?!事项)|todo|TODO|行动项|要记得|记得要|记得|别忘了|不要忘了)(?:是|一下)?[：:，,\s]*(?P<b>.*)$"
        )
    ),
    CueRule(
        re.compile(
            r"^需要(?P<b>(?:确认|跟进|检查|验证|补充|修复|更新|处理|安排|联系|准备|整理|评估|测试|对齐|同步).*)$"
        ),
        keep=True,
    ),
    CueRule(re.compile(r"^(?:已完成|完成了)[：:，,\s]*(?P<b>.+)$"), checked=True),
]
TODO_MID = re.compile(
    _NB
    + r"(?:to-?do|action item)"
    + _NA
    + r"|(?:待办(?!事项)|别忘了|不要忘了|要记得|记得要)",
    re.I,
)

CALLOUT_EN = re.compile(
    r"^(?P<l>note that|please note(?: that)?|importantly|important|keep in mind(?: that)?|heads up|remember that|the key point is|key point|key insight|fyi|caveat)(?![A-Za-z'’-])(?:\s*[:,\-–]\s*|\s+)(?P<b>.+)$",
    re.I,
)
CALLOUT_ZH = re.compile(
    r"^(?P<l>请注意|需要注意的是|值得注意的是|注意|关键点是?|关键是|重点是|重要的是|划重点|提醒一下|备注)(?:一下)?[：:，,\s]*(?P<b>.+)$"
)
# TS: (?<=(?:^|\s)(?:and|but|also|so|please)\s)(?:note that|keep in mind)
_CALLOUT_LB = (
    "(?:"
    + "|".join(rf"(?<=(?<!\S){w}\s)" for w in ("and", "but", "also", "so", "please"))
    + ")"
)
CALLOUT_MID = re.compile(
    _CALLOUT_LB
    + r"(?:note that|keep in mind)(?![A-Za-z'’-])|(?:需要注意的是|值得注意的是|划重点)",
    re.I,
)
CALLOUT_SENTENCE_LABEL = re.compile(
    r"^(?:note that|please note(?: that)?|keep in mind(?: that)?|remember that|the key point is)$",
    re.I,
)
CALLOUT_ZH_COLON = re.compile(r"^(?:请注意|注意|关键点|划重点|提醒一下|备注)$")

_FIRST_PERSON = r"(?:i|i'm|i’m|i've|i’ve|i'd|i’d|i'll|i’ll|my|me)(?![A-Za-z'’-])"
SPEECH_DIRECT = re.compile(
    _NB
    + r"(?:said|says|told (?:us|me|them|everyone))(?:\s*[:,])?\s+(?="
    + _FIRST_PERSON
    + ")",
    re.I,
)
SPEECH_QUOTED = re.compile(
    _NB + r"(?:said|says|wrote|asked|put it)\s*[:,]?\s*(?=[\"“])", re.I
)
SPEECH_EXPLICIT = re.compile(
    _NB
    + r"(?:and i quote|quote unquote|in (?:his|her|their|our) (?:own )?words|(?:his|her|their|the) exact words were|word for word)\s*[:,]?\s*",
    re.I,
)
SPEECH_ZH = re.compile(
    r"(?:原话(?:是|说的是|就是|说)?|说了一句(?:话)?|引用(?:一下)?|(?:他|她|他们|大家)说(?=[：:]))[：:，,]?"
)
INTRO_END_ZH = re.compile(
    r"(?:原话(?:是|说的是|就是|说)?|说了一句(?:话)?|引用(?:一下)?|(?:他|她|他们|大家)说)[：:，,]?$"
)
INTRO_END_EN = re.compile(
    _NB + r"(?:said|says|told (?:us|me|them|everyone))\s*[:,]?$", re.I
)
INTRO_END_EXPLICIT = re.compile(
    r"(?:and i quote|quote unquote|in (?:his|her|their|our) (?:own )?words|exact words were|word for word)\s*[:,]?$",
    re.I,
)
QUOTE_START_EN = re.compile(r"^(?:[\"“]|" + _FIRST_PERSON + ")", re.I)
SPEAKER_DET = {
    "one",
    "a",
    "an",
    "the",
    "our",
    "my",
    "another",
    "some",
    "someone",
    "somebody",
    "he",
    "she",
    "they",
    "everyone",
    "everybody",
    "this",
    "that",
    "his",
    "her",
    "their",
}

TIME_SPLIT = re.compile(
    _NB
    + r"(?:today|yesterday|tonight|tomorrow|this morning|this afternoon|this week|last week|last night|right now|already|as well|anyway)"
    r"(?=\s+(?:i|we|they|people|he|she|you|it|everyone|everybody|nobody|someone|our|users?|customers?|the team)(?![A-Za-z'’-]))",
    re.I,
)
TIME_SPLIT_BLOCK = {
    "think",
    "thought",
    "guess",
    "hope",
    "believe",
    "said",
    "know",
    "so",
    "and",
    "but",
    "that",
    "maybe",
    "probably",
    "if",
    "because",
    "when",
    "until",
    "before",
    "after",
}
ZH_SOFT_MID = re.compile(
    _LB_HAN_OR_WORD
    + r"(?:然后(?!呢)|所以|同时(?!也)|而且|主要是|目的是|是为了|(?<!的)原话)"
)
ZH_HARD_MID = re.compile(
    _LB_HAN_OR_WORD + r"(?:但是|不过(?!是)|另外(?![一的些外])|接下来|此外)"
)
ZH_HARD_START = re.compile(
    r"^(?:另外|接下来|此外|但是|不过|总之|首先|其次|最后|还有就是)"
)
ENUM_LEAD = re.compile(
    r"(?:有[一二两三四五六七八九十几\d]+(?:点|件事|个(?:问题|方面|部分|事情)?|条|步)|如下|以下几点|包括|the following|as follows|"
    r"(?:a few|a couple of|two|three|four|five|several) (?:things|points|items|steps|issues|questions|ideas))[：:]?$",
    re.I,
)

MARKDOWN: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"^(?P<h>#{1,6})\s+(?P<b>.+)$"), "heading"),
    (re.compile(r"^[-*•]\s+\[(?P<c>[ xX])\]\s+(?P<b>.*)$"), "checkListItem"),
    (re.compile(r"^\[(?P<c>[ xX])\]\s+(?P<b>.*)$"), "checkListItem"),
    (re.compile(r"^[-*•]\s+(?P<b>.+)$"), "bulletListItem"),
    (re.compile(r"^\d{1,3}[.)、]\s*(?P<b>.+)$"), "numberedListItem"),
    (re.compile(r"^>\s?(?P<b>.*)$"), "quote"),
]

# --- Cleanup ----------------------------------------------------------------------------

DEFAULT_TERMS = [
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
    "B2B",
]


def term_pattern(clean_term: str) -> str:
    parts = [p for p in re.split(r"(\s+|\.)", clean_term) if p]
    pattern = ""
    for part in parts:
        if re.fullmatch(r"\s+", part) or part == ".":
            pattern += r"[\s.]?"
            continue
        # "block note" for BlockNote: an optional space at a lower-to-upper case change.
        pieces = re.split(
            r"(?<=[a-z]{2})(?=[A-Z][a-z]{1,})|(?<=[a-z]{2})(?=[A-Z]{2,}$)", part
        )
        pattern += r"\s?".join(re.escape(p) for p in pieces)
    return pattern


_TERM_SEPARATORS = re.compile(r"[\s.]")


def term_key(term: str) -> str:
    # re.I also accepts dotless/dotted i, long s, and the Kelvin sign.
    return _TERM_SEPARATORS.sub("", term.replace("İ", "i").replace("ı", "i").casefold())


_TERM_ORDER = {term_key(term): i for i, term in enumerate(DEFAULT_TERMS)}
_DEFAULT_TERM = re.compile(
    r"(?<![A-Za-z0-9])(?:"
    + "|".join(map(term_pattern, DEFAULT_TERMS))
    + r")(?![A-Za-z0-9])",
    re.I,
)
WHISPER = re.compile(
    r"(?:(?<=MLX\s)|(?<=OpenAI\s)|(?<=ONNX\s)|(?<=faster\s))whisper(?![A-Za-z])"
    r"|(?<![A-Za-z])whisper(?=\s+(?:large|turbo|model|v3|tiny|base|small|medium)(?![A-Za-z]))"
)
KEEP_REPEAT = {
    "had",
    "that",
    "very",
    "really",
    "so",
    "no",
    "bye",
    "ha",
    "haha",
    "ok",
    "okay",
    "yes",
    "yeah",
    "tsk",
    "is",
}
KEEP_LOWER_START = {"npm", "pnpm", "iOS", "iPadOS", "macOS", "iPhone", "iPad", "eBay"}


@dataclass
class Ctx:
    raw: str
    corrections: list[Correction]
    record: bool = True
    clauses: dict[str, tuple[str, list[Correction]]] = field(default_factory=dict)


def add(ctx: Ctx, kind: str, src: str, dst: str) -> None:
    if not ctx.record or src == dst or len(ctx.corrections) >= 2000:
        return
    ctx.corrections.append({"from": src, "to": dst, "kind": kind})


def _sub1(rx: re.Pattern[str], text: str, fn: Callable[[re.Match[str]], str]) -> str:
    return rx.sub(fn, text, count=1)


_FILLER_HEAD = [
    re.compile(r"^\s*(?:那个|就是说|然后呢|额|啊|哦|噢|呃)(?:\s*[，,])?\s*(?=\S|$)"),
    re.compile(r"^\s*(?:okay|ok|alright|all right|well)\s*,?\s+(?:so\s+)?(?=\S)", re.I),
    re.compile(r"^\s*(?:you know|i mean|basically)\s*,?\s+(?=\S)", re.I),
]
_FILLER_HEAD_SOUND = re.compile(
    r"^\s*(?:u+m+|u+h+m*|e+r+m+|hm+|嗯+|呃+)(?![A-Za-z0-9'’-])[\s,，]*(?=\S)", re.I
)
_LIKE_NEXT = r"(?:the|a|an|this|that|these|those|we|i|you|they|it|there|really|super|totally|just)(?![A-Za-z])"
_FILLER_HEAD_LIKE = re.compile(
    r"^\s*(?!like (?:we|i|you) (?:said|discussed|mentioned))like\s*,?\s+"
    r"(?=(?:the|a|an|this|that|these|those|we|i|you|they|it|there|um|uh|really|super|totally|so|just)(?![A-Za-z]))",
    re.I,
)
_EN_SOUND_ANY = re.compile(
    r"([,，]\s*)?(?<![A-Za-z0-9'’-])(?:u+m+|u+h+m*|e+r+m+|e+r+|h+m{2,}|hm+|m{2,}|mhm|a+h+)(?![A-Za-z0-9'’-])(\s*[,，])?",
    re.I,
)
_ZH_SOUND_ANY = re.compile(r"([，,]\s*)?(?:嗯+|呃+|唔+|欸+)(\s*[，,])?")
_COMMA_DISCOURSE = re.compile(r",\s*(?:you know|i mean|basically|like)\s*,", re.I)
_AND_LIKE = re.compile(
    r"(?P<pre>(?<!\S)(?:and|but|so|or))\s+like\s*,?\s+(?=" + _LIKE_NEXT + ")", re.I
)
_AND_LIKE_END = re.compile(r"(?P<pre>(?<!\S)(?:and|but|so|or))\s+like\s*$", re.I)
_YOU_KNOW_END = re.compile(r"(?<!\s)\s*(?:,\s*)?you know\s*$", re.I)
_NAGE_REPEAT = re.compile(r"(那个)(?:\s*那个)+")
_NAGE_BEFORE_HAN = re.compile(rf"那个(?=\s+[{HAN}])")
_ZH_CLAUSE_FILLER = re.compile(r"([，,]\s*)(就是说|然后呢)")
_DEHUA = re.compile(
    r"(?:(?<=这个|那个|我们|你们|他们|这边|那边)|(?<=[我你]))的话(?=\s|[，,]|$)"
)


def remove_fillers(ctx: Ctx, text: str) -> str:
    def head(kind_strip: Callable[[str], str]) -> Callable[[re.Match[str]], str]:
        def fn(m: re.Match[str]) -> str:
            add(ctx, "filler", kind_strip(m.group(0)), "")
            return ""

        return fn

    for _ in range(4):
        before = text
        text = _sub1(
            _FILLER_HEAD[0], text, head(lambda s: re.sub(r"[，,]$", "", s.strip()))
        )
        text = _sub1(
            _FILLER_HEAD[1], text, head(lambda s: re.sub(r",$", "", s.strip()))
        )
        text = _sub1(
            _FILLER_HEAD[2], text, head(lambda s: re.sub(r",$", "", s.strip()))
        )
        text = _sub1(
            _FILLER_HEAD_SOUND, text, head(lambda s: re.sub(r"[\s,，]+$", "", s))
        )
        text = _sub1(_FILLER_HEAD_LIKE, text, head(lambda s: "like"))
        if text == before:
            break

    def drop(sep: str) -> Callable[[re.Match[str]], str]:
        def fn(m: re.Match[str]) -> str:
            add(ctx, "filler", re.sub(r"^[\s,，]+|[\s,，]+$", "", m.group(0)), "")
            return sep if (m.group(1) and m.group(2)) else ""

        return fn

    text = _EN_SOUND_ANY.sub(drop(" "), text)
    text = _ZH_SOUND_ANY.sub(drop("，"), text)

    def comma_discourse(m: re.Match[str]) -> str:
        add(ctx, "filler", re.sub(r"[,\s]+", " ", m.group(0)).strip(), "")
        return " "

    text = _COMMA_DISCOURSE.sub(comma_discourse, text)

    def and_like(m: re.Match[str]) -> str:
        add(ctx, "filler", "like", "")
        return m.group("pre") + " "

    text = _AND_LIKE.sub(and_like, text)

    def and_like_end(m: re.Match[str]) -> str:
        add(ctx, "filler", "like", "")
        return m.group("pre")

    text = _sub1(_AND_LIKE_END, text, and_like_end)

    def you_know_end(m: re.Match[str]) -> str:
        add(ctx, "filler", m.group(0).replace(",", "").strip(), "")
        return ""

    text = _sub1(_YOU_KNOW_END, text, you_know_end)

    def nage_repeat(m: re.Match[str]) -> str:
        add(ctx, "filler", m.group(0), "那个")
        return "那个"

    text = _NAGE_REPEAT.sub(nage_repeat, text)

    def nage(m: re.Match[str]) -> str:
        add(ctx, "filler", "那个", "")
        return ""

    text = _NAGE_BEFORE_HAN.sub(nage, text)

    def clause_filler(m: re.Match[str]) -> str:
        add(ctx, "filler", m.group(2), "")
        return m.group(1)

    text = _ZH_CLAUSE_FILLER.sub(clause_filler, text)

    def dehua(m: re.Match[str]) -> str:
        add(ctx, "filler", "的话", "")
        return ""

    return _DEHUA.sub(dehua, text)


_EN_REPEAT = re.compile(r"(?<![A-Za-z'’])([A-Za-z'’]+)(?:\s+\1)+(?![A-Za-z'’])", re.I)
_ZH_REPEAT = re.compile(
    r"(我们|你们|他们|这个|就是|然后|所以|但是|因为|我|你|他|她)(?:\s*\1)+"
)


def remove_repeats(ctx: Ctx, text: str) -> str:
    def en(m: re.Match[str]) -> str:
        word = m.group(1)
        if word.lower() in KEEP_REPEAT:
            return m.group(0)
        add(ctx, "filler", m.group(0), word)
        return word

    def zh(m: re.Match[str]) -> str:
        add(ctx, "filler", m.group(0), m.group(1))
        return m.group(1)

    return _ZH_REPEAT.sub(zh, _EN_REPEAT.sub(en, text))


_WHITESPACE = re.compile(r"\s+")
_ASCII_SPACE = re.compile(r" +([,.!?;:%)\]}])")
_ZH_SPACE = re.compile(r" *([，。！？；：、）」』]) *")
_ZH_OPEN = re.compile(r"([（「『]) +")
_HAN_COMMA = re.compile(rf"([{HAN}])\s*,\s*")
_COMMA_HAN = re.compile(rf"\s*,\s*(?=[{HAN}])")
_HAN_MARK = re.compile(rf"([{HAN}])\s*([?!:;])")
_HAN_PERIOD = re.compile(rf"([{HAN}])\.(?=\s|$)")
_LEADING_MARKS = re.compile(r"^[\s,，、.。:：;；]+")
_TRAILING_MARKS = re.compile(r"[\s,，、]+$")
_HAN_FINAL = re.compile(rf"([{HAN}])([.!?])([\"”’」』)）]*)$")
_SP_HAN_HAN = re.compile(rf"([{HAN}]) (?=[{HAN}])")
_SP_HAN_WORD = re.compile(rf"([{HAN}])([A-Za-z0-9][A-Za-z0-9.+#_\-]*)")
# Consume the full token even without Han, rather than retrying at every letter.
_SP_WORD_HAN = re.compile(rf"([A-Za-z0-9%][A-Za-z0-9.+#_%\-]*)([{HAN}])?")


def fix_spacing(ctx: Ctx, text: str) -> str:
    text = _WHITESPACE.sub(" ", text)
    if text.isascii():
        return _ASCII_SPACE.sub(r"\1", text)
    text = _SP_HAN_HAN.sub(r"\1", text)
    text = _ASCII_SPACE.sub(r"\1", text)
    text = _ZH_SPACE.sub(r"\1", text)
    text = _ZH_OPEN.sub(r"\1", text)

    def han_word(m: re.Match[str]) -> str:
        add(ctx, "spacing", m.group(1) + m.group(2), f"{m.group(1)} {m.group(2)}")
        return f"{m.group(1)} {m.group(2)}"

    def word_han(m: re.Match[str]) -> str:
        if not m.group(2):
            return m.group(1)
        add(ctx, "spacing", m.group(1) + m.group(2), f"{m.group(1)} {m.group(2)}")
        return f"{m.group(1)} {m.group(2)}"

    text = _SP_HAN_WORD.sub(han_word, text)
    return _SP_WORD_HAN.sub(word_han, text)


_LOWER_I = re.compile(
    r"(?<![A-Za-z'’])i(?!\.e\.)(?=(?:['’](?:m|ll|ve|d))?(?![A-Za-z'’]))"
)


def fix_terms(ctx: Ctx, text: str) -> str:
    # Group by dictionary priority so the correction log keeps its original order.
    changes: dict[int, list[str]] = {}

    def term(m: re.Match[str]) -> str:
        match = m.group(0)
        order = _TERM_ORDER[term_key(match)]
        to = DEFAULT_TERMS[order]
        if ctx.record and match != to:
            changes.setdefault(order, []).append(match)
        return to

    text = _DEFAULT_TERM.sub(term, text)
    for order in sorted(changes):
        for match in changes[order]:
            add(ctx, "spelling", match, DEFAULT_TERMS[order])

    def whisper(m: re.Match[str]) -> str:
        add(ctx, "spelling", "whisper", "Whisper")
        return "Whisper"

    def lower_i(m: re.Match[str]) -> str:
        add(ctx, "spelling", "i", "I")
        return "I"

    return _LOWER_I.sub(lower_i, WHISPER.sub(whisper, text))


FULL = {"?": "？", "!": "！", ":": "：", ";": "；"}


def fix_punctuation(ctx: Ctx, text: str) -> str:
    def han_comma(m: re.Match[str]) -> str:
        add(ctx, "punctuation", m.group(0).strip(), f"{m.group(1)}，")
        return f"{m.group(1)}，"

    def comma_han(m: re.Match[str]) -> str:
        add(ctx, "punctuation", m.group(0).strip(), "，")
        return "，"

    def han_mark(m: re.Match[str]) -> str:
        add(ctx, "punctuation", m.group(0), m.group(1) + FULL[m.group(2)])
        return m.group(1) + FULL[m.group(2)]

    def han_period(m: re.Match[str]) -> str:
        add(ctx, "punctuation", m.group(0), f"{m.group(1)}。")
        return f"{m.group(1)}。"

    text = _HAN_COMMA.sub(han_comma, text)
    text = _COMMA_HAN.sub(comma_han, text)
    text = _HAN_MARK.sub(han_mark, text)
    return _HAN_PERIOD.sub(han_period, text)


def clean(ctx: Ctx, text: str, record: bool = True) -> str:
    previous = ctx.record
    ctx.record = previous and record
    try:
        text = remove_fillers(ctx, text)
        text = remove_repeats(ctx, text)
        text = fix_spacing(ctx, text)
        text = fix_terms(ctx, text)
        if not text.isascii():
            text = fix_punctuation(ctx, text)
        text = _LEADING_MARKS.sub("", text)
        return _TRAILING_MARKS.sub("", text).strip()
    finally:
        ctx.record = previous


def clean_clause(ctx: Ctx, text: str, emit: bool) -> str:
    # Structural checks need the same cleanup as rendering. Only emit corrections
    # when the corresponding clause is rendered, in final document order.
    if text not in ctx.clauses:
        corrections: list[Correction] = []
        ctx.clauses[text] = (clean(Ctx(ctx.raw, corrections), text), corrections)
    cleaned, changes = ctx.clauses[text]
    if emit:
        for change in changes:
            add(ctx, change["kind"], change["from"], change["to"])
    return cleaned


_LATIN_RUN = re.compile(r"[A-Za-z]+")


def style_of(han: int, latin: int) -> str:
    return "zh" if han > 0 and han / 1.6 >= latin * 0.5 else "en"


def is_question(text: str, style: str) -> bool:
    if style == "zh":
        return bool(
            re.search(r"(?:[吗么]|对不对|是不是|好不好|行不行)$", text)
            or re.match(r"^(?:为什么|怎么办|是否|如何)", text)
        )
    return bool(
        re.match(
            r"^(?:what|why|how|when|where|who|which|whose)\s+(?:is|are|was|were|do|does|did|can|could|should|would|will|has|have)(?![A-Za-z])",
            text,
            re.I,
        )
        or re.match(
            r"^(?:is|are|was|were|do|does|did|can|could|should|would|will|has|have|shall)\s+(?:we|you|i|it|they|he|she|this|that|there|anyone|everyone)(?![A-Za-z])",
            text,
            re.I,
        )
    )


def capitalize(ctx: Ctx, text: str) -> str:
    def fn(m: re.Match[str]) -> str:
        lead, word = m.group(1), m.group(2)
        if word in KEEP_LOWER_START or re.search(r"[A-Z]", word[1:]):
            return m.group(0)
        nxt = word[0].upper() + word[1:]
        add(ctx, "punctuation", word, nxt)
        return lead + nxt

    return re.sub(r"^([\s\"“'‘(（「『]*)([a-z][A-Za-z'’-]*)", fn, text, count=1)


def tail(text: str) -> str:
    return text[-12:]


def finalize(ctx: Ctx, text: str, mode: str) -> str:
    text = capitalize(ctx, text.strip())
    style = style_of(han_count(text), len(_LATIN_RUN.findall(text)))
    text = re.sub(r"[\s,，、;；:：\-–—]+$", "", text)
    if not text:
        return text
    if mode == "heading":
        return re.sub(r"[.。!！…]+$", "", text)
    if mode == "item":
        if text[-1] in ".。" and not re.search(r"[.。]", text[:-1]):
            return text[:-1]
        return text
    if mode == "intro":
        text = re.sub(r"[.。!！…]+$", "", text)
        colon = "：" if style == "zh" or is_han(text[-1:]) else ":"
        add(ctx, "punctuation", tail(text), tail(text) + colon)
        return text + colon
    if re.search(r"[.!?。！？…][\"”’」』)）]*$", text):

        def full(m: re.Match[str]) -> str:
            mark = {".": "。", "?": "？"}.get(m.group(2), "！")
            add(ctx, "punctuation", m.group(0), m.group(1) + mark + m.group(3))
            return m.group(1) + mark + m.group(3)

        return _HAN_FINAL.sub(full, text, count=1)
    question = is_question(text, style)
    mark = ("？" if question else "。") if style == "zh" else ("?" if question else ".")
    add(ctx, "punctuation", tail(text), tail(text) + mark)
    return text + mark


def join_sentences(sentences: list[str]) -> str:
    chunks: list[str] = []
    for sentence in sentences:
        if chunks and chunks[-1][-1] not in "。！？；：，、」』）":
            chunks.append(" ")
        if sentence:
            chunks.append(sentence)
    return "".join(chunks)


# --- Segmentation -----------------------------------------------------------------------

RANK = {"start": 4, "line": 3, "hard": 2, "cue": 1, "soft": 0}


def stronger(a: str, b: str) -> str:
    return a if RANK[a] >= RANK[b] else b


TERMINALS = set(".!?。！？…")
CLOSERS = set("\"”’'」』)）")
SOFT_SEPARATORS = set(",，;；")
ABBREVIATIONS = {
    "e.g",
    "i.e",
    "etc",
    "vs",
    "mr",
    "mrs",
    "ms",
    "dr",
    "st",
    "jr",
    "sr",
    "inc",
    "ltd",
    "approx",
    "no",
    "fig",
    "u.s",
}


@dataclass
class Piece:
    start: int
    end: int
    boundary: str
    tag: Optional[str] = None  # "intro" | "quote"


_ABBREVIATION = re.compile(r"[A-Za-z.]+$")


def is_sentence_end(raw: str, index: int) -> bool:
    if raw[index] != ".":
        return True
    nxt = char_at(raw, index + 1)
    if (
        nxt is not None
        and not is_space(nxt)
        and not is_han(nxt)
        and nxt not in CLOSERS
        and nxt not in TERMINALS
    ):
        return False
    # Longest abbreviation plus one character to rule out matching a suffix.
    m = _ABBREVIATION.search(raw, max(0, index - 7), index)
    if m and m.group(0).lower() in ABBREVIATIONS:
        return False
    i = index
    while i > 0 and index - i < 3 and raw[i - 1].isdecimal():
        i -= 1
    if i == index:
        return True
    while i > 0 and raw[i - 1] in " \t":
        i -= 1
    return i != 0 and raw[i - 1] != "\n"


_STOP_CHARS = set(".,!?。，！？;；\n")


def latin_words_back(raw: str, index: int) -> int:
    start = index
    while (
        start > 0 and not is_han(raw[start - 1]) and raw[start - 1] not in _STOP_CHARS
    ):
        start -= 1
    return len(words(raw[start:index]))


def latin_words_forward(raw: str, index: int) -> int:
    end = index
    while end < len(raw) and not is_han(raw[end]) and raw[end] not in _STOP_CHARS:
        end += 1
    return len(words(raw[index:end]))


def is_pause(raw: str, frm: int, to: int) -> bool:
    previous = char_at(raw, frm - 1)
    nxt = char_at(raw, to)
    if is_han(previous) and is_han(nxt):
        return True
    if (
        previous
        and previous.isascii()
        and previous.isalnum()
        and is_han(nxt)
        and (
            latin_words_back(raw, frm) >= 4
            or ZH_HARD_START.match(raw[to : to + 4])
            or raw.startswith(("然后", "所以"), to)
        )
    ):
        return True
    if is_han(previous) and is_latin(nxt) and latin_words_forward(raw, to) >= 4:
        return True
    return False


def segment(raw: str) -> list[Piece]:
    pieces: list[Piece] = []
    state = {"start": 0, "pending": "start"}

    def flush(end: int, nxt: str) -> None:
        frm, to = state["start"], end
        while frm < to and is_space(raw[frm]):
            frm += 1
        while to > frm and is_space(raw[to - 1]):
            to -= 1
        if to > frm:
            pieces.append(Piece(frm, to, state["pending"]))
            state["pending"] = nxt
        else:
            state["pending"] = stronger(state["pending"], nxt)

    index = 0
    n = len(raw)
    # Spaces only create pauses adjacent to a Han character.
    ascii_only = raw.isascii()
    while index < n:
        ch = raw[index]
        if ch in "\n\r":
            flush(index, "line")
            state["start"] = index + 1
        elif ch in TERMINALS and is_sentence_end(raw, index):
            end = index + 1
            while end < n and (raw[end] in TERMINALS or raw[end] in CLOSERS):
                end += 1
            flush(end, "hard")
            state["start"] = end
            index = end - 1
        elif ch in SOFT_SEPARATORS and not (
            ch == ","
            and re.match(r"\d", char_at(raw, index - 1) or "")
            and re.match(r"\d", char_at(raw, index + 1) or "")
        ):
            flush(index, "soft")
            state["start"] = index + 1
        elif not ascii_only and ch.isspace():
            end = index
            while end < n and raw[end].isspace() and raw[end] not in "\r\n":
                end += 1
            if (
                end < n
                and raw[end] not in "\n\r"
                and index > state["start"]
                and is_pause(raw, index, end)
            ):
                flush(index, "soft")
                state["start"] = end
            index = end - 1
        index += 1
    flush(n, "start")
    return pieces


_WORD_CHAR = re.compile(r"[A-Za-z'’-]")
_NEXT_WORD = re.compile(r"\s*([A-Za-z'’-]+)")
_TODO_NOUN = re.compile(r"\s*(?:lists?|apps?|items?)(?![A-Za-z])", re.I)


def word_start(raw: str, lo: int, end: int) -> int:
    while end > lo and _WORD_CHAR.match(raw[end - 1]):
        end -= 1
    return end


def word_before(raw: str, lo: int, index: int) -> str:
    while index > lo and raw[index - 1].isspace():
        index -= 1
    return raw[word_start(raw, lo, index) : index].lower()


def word_after(raw: str, index: int) -> Optional[str]:
    m = _NEXT_WORD.match(raw, index)
    return m.group(1).lower() if m else None


BACKOFF_EN = re.compile(r"and|so|then|also|okay|ok|plus|but|now|um+|uh+", re.I)
BACKOFF_ZH = re.compile(r"(?:所以|然后|还有|另外|而且|同时|那么|那个|嗯|呃|那)$")


def backoff(raw: str, lo: int, index: int) -> int:
    position = index
    for _ in range(4):
        end = position
        while end > lo and (raw[end - 1].isspace() or raw[end - 1] == ","):
            end -= 1
        start = word_start(raw, lo, end)
        if (start == lo or raw[start - 1].isspace()) and BACKOFF_EN.fullmatch(
            raw, start, end
        ):
            position = start
            continue
        while end > lo and (raw[end - 1].isspace() or raw[end - 1] in "，,"):
            end -= 1
        m = BACKOFF_ZH.search(raw, max(lo, end - 2), end)
        if not m:
            break
        position = m.start()
    return position


def speaker_start(raw: str, lo: int, cue: int) -> Optional[int]:
    start = cue
    for _ in range(4):
        while start > lo and not _WORD_CHAR.match(raw[start - 1]):
            start -= 1
        end = start
        start = word_start(raw, lo, end)
        word = raw[start:end].lower()
        if word == "i":
            return None
        if word in SPEAKER_DET:
            return start
    return None


def enabled_families(raw: str) -> set[str]:
    enabled: set[str] = set()
    for rule in ORDINALS:
        values: set[int] = set()
        for m in rule.scan.finditer(raw):
            values.add(ordinal_value(m.group("n")) or len(values) + 1)
            if len(values) >= 2:
                enabled.add(rule.family)
                break
    return enabled


@dataclass
class Split:
    boundary: str
    quote: bool = False


def refine(raw: str, base: list[Piece], families: set[str]) -> list[Piece]:
    refined: list[Piece] = []
    for piece in base:
        splits: dict[int, Split] = {}
        text = raw[piece.start : piece.end]

        def put(
            position: int,
            split: Split,
            piece: Piece = piece,
            splits: dict[int, Split] = splits,
        ) -> None:
            if position <= piece.start or position >= piece.end:
                return
            existing = splits.get(position)
            splits[position] = (
                Split(
                    stronger(existing.boundary, split.boundary),
                    existing.quote or split.quote,
                )
                if existing
                else split
            )

        def scan(
            rx: re.Pattern[str],
            visit: Callable[[int, int, re.Match[str]], None],
            piece: Piece = piece,
            text: str = text,
        ) -> None:
            for m in rx.finditer(text):
                visit(piece.start + m.start(), piece.start + m.end(), m)

        ps = piece.start

        def v_section_en(s: int, e: int, m: re.Match[str]) -> None:
            if (word_before(raw, ps, s) or "") in DET_PREP:
                return
            put(backoff(raw, ps, s), Split("cue"))

        def v_section_zh(s: int, e: int, m: re.Match[str]) -> None:
            if (s > ps and ZH_PREV_BLOCK.match(raw[s - 1])) or char_at(raw, e) == "的":
                return
            put(backoff(raw, ps, s), Split("cue"))

        scan(SECTION_MID_EN, v_section_en)
        if not text.isascii():
            scan(SECTION_MID_ZH, v_section_zh)
        for rule in ORDINALS:
            if rule.family not in families:
                continue

            def v_ord(
                s: int, e: int, m: re.Match[str], rule: OrdinalRule = rule
            ) -> None:
                if rule.family.startswith("en"):
                    previous = word_before(raw, ps, s)
                    if previous and previous in DET_PREP and rule.family != "en-point":
                        return
                    if (
                        rule.family == "en-ord"
                        and (word_after(raw, e) or "") in ORD_NOUNS
                    ):
                        return
                elif rule.family != "zh-seq" and s > ps and raw[s - 1] in "的个":
                    return
                put(backoff(raw, ps, s), Split("cue"))

            scan(rule.scan, v_ord)

        def v_todo(s: int, e: int, m: re.Match[str]) -> None:
            previous = word_before(raw, ps, s)
            if (previous and previous in DET_PREP) or (s > ps and raw[s - 1] == "的"):
                return
            if _TODO_NOUN.match(raw, e):
                return
            put(backoff(raw, ps, s), Split("cue"))

        scan(TODO_MID, v_todo)
        scan(CALLOUT_MID, lambda s, e, m: put(backoff(raw, ps, s), Split("cue")))
        scan(TOPIC_MID_EN, lambda s, e, m: put(backoff(raw, ps, s), Split("cue")))

        def v_topic_zh(s: int, e: int, m: re.Match[str]) -> None:
            topic = re.sub(
                r"^(?:首先|其次|接下来|然后|最后|再就是)是?(?:关于)?", "", raw[s:e]
            )
            if PRONOUN_ZH.match(topic):
                return
            put(backoff(raw, ps, s), Split("cue"))
            put(e, Split("hard"))

        if not text.isascii():
            scan(TOPIC_MID_ZH, v_topic_zh)

        def v_speech_direct(s: int, e: int, m: re.Match[str]) -> None:
            if word_before(raw, ps, s) == "i":
                return
            put(e, Split("cue", True))
            speaker = speaker_start(raw, ps, s)
            if speaker is not None:
                put(speaker, Split("hard"))

        scan(SPEECH_DIRECT, v_speech_direct)
        scan(SPEECH_QUOTED, lambda s, e, m: put(e, Split("cue", True)))
        scan(SPEECH_EXPLICIT, lambda s, e, m: put(e, Split("cue", True)))
        if not text.isascii():
            scan(SPEECH_ZH, lambda s, e, m: put(e, Split("cue", True)))

        third_word: Optional[int] = None

        def v_time(s: int, e: int, m: re.Match[str]) -> None:
            nonlocal third_word
            if third_word is None:
                third = next(islice(_WORD.finditer(text), 2, 3), None)
                third_word = ps + third.start() if third else piece.end
            if s <= third_word:
                return
            if (word_before(raw, ps, s) or "") in TIME_SPLIT_BLOCK:
                return
            put(e, Split("hard"))

        scan(TIME_SPLIT, v_time)
        if not text.isascii() and han_count(text) >= 16:
            scan(ZH_SOFT_MID, lambda s, e, m: put(s, Split("soft")))
            scan(ZH_HARD_MID, lambda s, e, m: put(s, Split("hard")))

        cuts = sorted(splits)
        frm = piece.start
        boundary = piece.boundary
        quote = False
        parts: list[Piece] = []
        for cut in cuts + [piece.end]:
            start, end = frm, cut
            while start < end and is_space(raw[start]):
                start += 1
            while end > start and is_space(raw[end - 1]):
                end -= 1
            if end > start:
                parts.append(Piece(start, end, boundary, "quote" if quote else None))
            split = splits.get(cut)
            if split:
                boundary = (
                    split.boundary
                    if end > start
                    else stronger(boundary, split.boundary)
                )
                quote = split.quote
            frm = cut
        # A cue split can leave a lead of pure fillers ("um", "所以"): fold it into the next part.
        for index, part in enumerate(parts):
            nxt = parts[index + 1] if index + 1 < len(parts) else None
            if nxt and nxt.tag != "quote" and is_junk_only(raw[part.start : part.end]):
                nxt.start = part.start
                nxt.boundary = stronger(part.boundary, nxt.boundary)
            else:
                refined.append(part)

    # A heading label followed by its content in one clause: split after the label.
    result: list[Piece] = []
    for piece in refined:
        text = raw[piece.start : piece.end]
        lead = lead_length(text)
        core = text[lead:]
        strong = SECTION_EN_STRONG.match(core) or SECTION_ZH_STRONG.match(core)
        weak = (
            None
            if strong
            else (SECTION_EN_WEAK.match(core) or SECTION_ZH_WEAK.match(core))
        )
        match = strong or weak
        if match and piece.tag != "quote":
            after = core[match.end() :]
            colon = bool(re.match(r"^\s*[:：]", after))
            rest = re.sub(r"^[\s:：,，\-–—]+", "", after)
            cut = piece.start + lead + match.end() + (len(after) - len(rest))
            if rest and (
                colon or (strong and split_after_label(match.group("cue"), rest))
            ):
                result.append(
                    Piece(
                        piece.start,
                        piece.start + lead + match.end(),
                        piece.boundary,
                        piece.tag,
                    )
                )
                result.append(Piece(cut, piece.end, "hard"))
                continue
        result.append(piece)
    for piece in result:
        if piece.boundary == "soft" and ZH_HARD_START.match(
            raw[piece.start : piece.end]
        ):
            piece.boundary = "hard"
    return result


def split_after_label(cue: str, rest: str) -> bool:
    if ALWAYS_SPLIT_SECTION.match(cue):
        return True
    if re.match(
        r"^(?:is|are|was|were|include|includes|will|would|look|looks|seem|seems)(?![A-Za-z])",
        rest,
        re.I,
    ):
        return False
    if re.match(r"^(?:是|就是|包括|有)", rest):
        return False
    if (
        TODO_SECTION.match(cue)
        and not re.match(
            r"^(?:for|on|from|of|in|about|with|to|regarding)(?![A-Za-z])", rest, re.I
        )
        and not re.match(r"^(?:的|关于|针对)", rest)
    ):
        return True
    if re.match(
        r"^(?:we|i|you|they|he|she|it|our|so|everyone|the team)(?![A-Za-z])", rest, re.I
    ):
        return True
    if re.match(r"^(?:我们|我|大家|你们|他们)", rest):
        return True
    return len(words(rest)) > 4 or han_count(rest) > 8


# --- Classification ---------------------------------------------------------------------


@dataclass
class Item:
    role: str
    pieces: list[Piece]
    body: int
    cue: str = ""
    heading: Optional[str] = None
    markdown: Optional[str] = None
    level: Optional[int] = None
    family: Optional[str] = None
    checked: Optional[bool] = None
    label: Optional[str] = None
    section: Optional[str] = None
    explicit: bool = False
    enum_lead: bool = False


def short_heading_rest(rest: str) -> bool:
    if not rest:
        return True
    if re.match(
        r"^(?:is|are|was|were|include|includes|will)(?![A-Za-z])", rest, re.I
    ) or re.match(r"^(?:是|就是|包括)", rest):
        return False
    return len(words(rest)) <= 4 and han_count(rest) <= 8 and len(rest) <= 40


def section_kind(heading: str) -> str:
    label = re.sub(r"[\s:：,，.。!！?？…]+$", "", heading.strip())
    if TODO_SECTION.match(label):
        return "todo"
    if LIST_SECTION.match(label):
        return "list"
    return "plain"


def title_text(candidate: str) -> str:
    title = candidate.strip()
    title = re.sub(r"[\s,，.。:：!！…]+$", "", title)
    title = re.sub(
        r"^(?:the|a|an|our|my|this week's|today's)\s+", "", title, flags=re.I
    )
    title = re.sub(r"^(?:一下|的)", "", title)
    title = re.sub(
        r"\s+(?:today|yesterday|this morning|this afternoon|this week|tonight|just now)$",
        "",
        title,
        flags=re.I,
    )
    title = re.sub(r"[\s,，.。:：]+$", "", title).strip()
    if re.match(r"^(?:这个|那个|this|that|it)(?![A-Za-z])", title, re.I):
        return ""
    if len(words(title)) > 10 or han_count(title) > 24 or len(title) > 60:
        return ""
    if han_count(title) < 2 and len("".join(words(title))) < 3:
        return ""
    return re.sub(r"^(?:um+|uh+)\s+", "", title, flags=re.I)


def classify(ctx: Ctx, pieces: list[Piece], families: set[str]) -> list[Item]:
    raw = ctx.raw
    items: list[Item] = []
    quote_next: set[int] = set()
    seen = {"content": False}
    for index, piece in enumerate(pieces):
        text = raw[piece.start : piece.end]
        lead = lead_length(text)
        core = text[lead:]
        at = piece.start + lead

        def push(
            text: str = text, lead: int = lead, piece: Piece = piece, **fields: Any
        ) -> None:
            role = fields.get("role", "prose")
            if role not in ("prose", "quote", "intro") and lead:
                clean(ctx, text[:lead])
            fields.setdefault("body", piece.start)
            items.append(Item(pieces=[piece], **fields))
            seen["content"] = True

        nxt = pieces[index + 1] if index + 1 < len(pieces) else None
        next_text = raw[nxt.start : nxt.end] if nxt else ""

        if piece.boundary in ("line", "start"):
            trimmed = text.lstrip()
            offset = piece.start + (len(text) - len(trimmed))
            done = False
            for rx, btype in MARKDOWN:
                m = rx.match(trimmed)
                if not m:
                    continue
                b0 = m.start("b")
                extra: dict[str, Any] = {}
                if btype == "heading":
                    extra = {
                        "level": 3 if len(m.group("h")) >= 3 else 2,
                        "heading": trimmed[b0:],
                    }
                if btype == "checkListItem":
                    extra["checked"] = m.group("c") != " "
                push(
                    role="markdown",
                    markdown=btype,
                    body=offset + b0,
                    cue=trimmed[:b0].strip(),
                    explicit=True,
                    **extra,
                )
                done = True
                break
            if done:
                continue
        if piece.tag == "quote" or index in quote_next:
            push(role="quote")
            continue
        intro_en = INTRO_END_EN.search(text)
        if nxt and (
            piece.tag == "intro"
            or nxt.tag == "quote"
            or INTRO_END_ZH.search(text)
            or INTRO_END_EXPLICIT.search(text)
            or (
                intro_en
                and QUOTE_START_EN.match(next_text)
                and word_before(text, 0, intro_en.start()) != "i"
            )
        ):
            if not nxt.tag:
                quote_next.add(index + 1)
            push(role="intro")
            continue
        if not core.strip():
            items.append(Item("prose", [piece], piece.start))
            continue

        if not seen["content"] and len(pieces) > 1:
            titled = False
            for rx in TITLE_EN + TITLE_ZH:
                m = rx.match(core)
                title = title_text(m.group("t")) if m and m.group("t") else ""
                if title:
                    push(role="title", heading=title, cue=core)
                    titled = True
                    break
            if titled:
                continue

        strong = SECTION_EN_STRONG.match(core) or SECTION_ZH_STRONG.match(core)
        if strong:
            rest = re.sub(r"^[\s:：,，\-–—]+", "", core[strong.end() :])
            if short_heading_rest(rest):
                heading = re.sub(r"[\s:：,，.。!！…]+$", "", core)
                push(
                    role="section",
                    heading=heading,
                    cue=strong.group("cue"),
                    section=section_kind(heading if rest else strong.group("cue")),
                )
                continue
        weak = SECTION_EN_WEAK.match(core) or SECTION_ZH_WEAK.match(core)
        if weak and not re.sub(r"^[\s:：]+", "", core[weak.end() :]).strip():
            push(
                role="section",
                heading=weak.group("cue"),
                cue=weak.group("cue"),
                section=section_kind(weak.group("cue")),
            )
            continue

        topic_en = TOPIC_EN.match(core)
        if topic_en and len(words(topic_en.group("t"))) <= 7:
            push(
                role="topic",
                heading=re.sub(
                    r"^(?:the|a|an)\s+", "", topic_en.group("t"), flags=re.I
                ),
                cue=core,
            )
            continue
        topic_zh = TOPIC_ZH.match(core) or TOPIC_ZH_ABOUT.match(core)
        if topic_zh and not PRONOUN_ZH.match(topic_zh.group("t")):
            suffix = topic_zh.groupdict().get("suffix") or ""
            push(
                role="topic",
                heading=topic_zh.group("t")
                + (suffix if suffix in ("方面", "部分") else ""),
                cue=core,
            )
            continue

        todo_done = False
        for rule in TODO_RULES:
            m = rule.re.match(core)
            if not m:
                continue
            if rule.max_words and len(words(core)) > rule.max_words:
                continue
            if rule.max_words and re.match(
                r"^(?:i|we)\s+(?:think|guess|feel)", core, re.I
            ):
                continue
            b0 = m.start("b") if "b" in rule.re.groupindex else -1
            body_at = at + b0 if b0 >= 0 else piece.end
            push(
                role="todo",
                body=body_at,
                cue=raw[at:body_at].strip(),
                checked=rule.checked,
            )
            todo_done = True
            break
        if todo_done:
            continue

        callout = CALLOUT_EN.match(core) or CALLOUT_ZH.match(core)
        if callout and not re.match(r"^注意一下(?:大家|你们)", core):
            push(
                role="callout",
                body=at + callout.start("b"),
                label=callout.group("l"),
                cue=callout.group("l"),
            )
            continue

        ordinal_done = False
        for rule in ORDINALS:
            if rule.family not in families:
                continue
            m = rule.start.match(core)
            if not m:
                continue
            if (
                rule.family == "en-ord"
                and (word_after(core, m.end()) or "") in ORD_NOUNS
                and not re.search(r"[:,]", m.group(0))
            ):
                continue
            push(
                role=rule.kind,
                family=rule.family,
                body=at + m.end(),
                cue=m.group(0).strip(),
            )
            ordinal_done = True
            break
        if ordinal_done:
            continue
        push(role="prose")
    return items


# --- Structure adjustments --------------------------------------------------------------

LISTISH = {"numbered", "bullet", "todo", "callout", "quote", "markdown"}


def has_body(ctx: Ctx, item: Item) -> bool:
    for piece in item.pieces:
        start = max(piece.start, item.body)
        if start < piece.end and clean_clause(ctx, ctx.raw[start : piece.end], False) != "":
            return True
    return False


def adjust(ctx: Ctx, items_in: list[Item]) -> list[Item]:
    raw = ctx.raw
    clauses = [
        item
        for item in items_in
        if item.role != "prose"
        or any(clean_clause(ctx, raw[p.start : p.end], False) for p in item.pieces)
    ]
    # 1. Carry empty cues forward without repeatedly shifting the rest of the list.
    grouped: list[Item] = []
    pending: list[Piece] = []
    index = 0
    while index < len(clauses):
        item = clauses[index]
        index += 1
        if item.role in ("numbered", "bullet", "todo", "callout") and not has_body(
            ctx, item
        ):
            nxt = clauses[index] if index < len(clauses) else None
            if nxt and nxt.role == "prose":
                item.pieces.extend(nxt.pieces)
                index += 1
            elif nxt and nxt.role in ("numbered", "bullet", "todo", "callout", "quote"):
                pending.extend(item.pieces)
                continue
            else:
                item.role = "prose"
                item.body = (pending or item.pieces)[0].start
        if pending:
            item.pieces = pending + item.pieces
            pending = []
        # 2. A soft pause continues the previous list item, quote or callout.
        previous = grouped[-1] if grouped else None
        if (
            previous
            and item.role == "prose"
            and item.pieces[0].boundary == "soft"
            and previous.role in LISTISH
            and not (previous.role == "markdown" and previous.markdown == "heading")
        ):
            previous.pieces.extend(item.pieces)
        else:
            grouped.append(item)
    # 3. Prose between two items of one list belongs to the first.
    items: list[Item] = []
    for index, item in enumerate(grouped):
        previous = items[-1] if items else None
        if (
            item.role == "prose"
            and item.pieces[0].boundary != "line"
            and previous
            and previous.role in ("numbered", "bullet")
            and index + 1 < len(grouped)
            and previous.role == grouped[index + 1].role
        ):
            previous.pieces.extend(item.pieces)
        else:
            items.append(item)
    # 4. One spoken ordinal is not a list: keep the sentence as prose.
    index = 0
    while index < len(items):
        item = items[index]
        if item.role not in ("numbered", "bullet"):
            index += 1
            continue
        end = index
        while end + 1 < len(items) and items[end + 1].role == item.role:
            end += 1
        if end == index:
            item.role = "prose"
            item.body = item.pieces[0].start
        index = end + 1
    # 5. Under "Action items" / "待办事项" short clauses are tasks; under "Key takeaways" they are bullets.
    section = "plain"
    for item in items:
        if item.role in ("section", "title", "topic") or (
            item.role == "markdown" and item.markdown == "heading"
        ):
            section = (item.section or "plain") if item.role == "section" else "plain"
            continue
        if item.role != "prose" or section == "plain":
            continue
        text = " ".join(raw[p.start : p.end] for p in item.pieces)
        if len(words(text)) > 20 or han_count(text) > 48:
            continue
        item.role = "todo" if section == "todo" else "bullet"
        item.explicit = True
        item.checked = False
    # 6. Three or more short unpunctuated lines are a bullet list; one short line before a longer one is a heading.
    punctuated = bool(re.search(r"[.!?。！？，,]", raw))

    def line_text(item: Item) -> str:
        return raw[item.pieces[0].start : item.pieces[-1].end]

    def short_line(item: Optional[Item]) -> bool:
        if (
            item is None
            or item.role != "prose"
            or len(item.pieces) != 1
            or item.pieces[0].boundary not in ("line", "start")
        ):
            return False
        text = line_text(item)
        return (
            not re.search(r"[.!?。！？:：]$", text)
            and len(words(text)) <= 12
            and han_count(text) <= 24
        )

    index = 0
    while index < len(items):
        end = index
        while (
            end < len(items)
            and short_line(items[end])
            and (end == index or items[end].pieces[0].boundary == "line")
        ):
            end += 1
        if end - index >= 3:
            for cursor in range(index, end):
                items[cursor].role = "bullet"
                items[cursor].explicit = True
        elif (
            end - index == 1
            and punctuated
            and index + 1 < len(items)
            and items[index + 1].pieces[0].boundary == "line"
        ):
            text = line_text(items[index])
            if (
                not re.search(r"[,，;；:：]$", text)
                and len(words(text)) <= 6
                and han_count(text) <= 14
                and len(text) <= 40
                and not re.match(
                    r"^(?:i|we|you|they|he|she|it)(?![A-Za-z])", text, re.I
                )
                and not PRONOUN_ZH.match(text)
            ):
                items[index].role = "section"
                items[index].heading = text
                items[index].cue = text
                items[index].section = section_kind(text)
        index = max(index, end - 1) + 1
    # 7. A sentence that announces a list ("有两点", "a few things") ends with a colon.
    for index in range(len(items) - 1):
        item = items[index]
        if item.role != "prose" or items[index + 1].role not in (
            "numbered",
            "bullet",
            "todo",
        ):
            continue
        last = item.pieces[-1]
        last_text = raw[last.start : last.end]
        if re.search(r"[:：]\s*$", last_text) or ENUM_LEAD.search(
            re.sub(r"[\s.。]+$", "", last_text)
        ):
            item.enum_lead = True
    return items


# --- Rendering --------------------------------------------------------------------------

CONJUNCTION_ONLY = re.compile(r"^(?:and|but|so|or|then|然后|所以|但是|而且)$", re.I)


def render_sentences(ctx: Ctx, parts: list[tuple[Piece, int]]) -> list[str]:
    sentences: list[str] = []
    chunks: list[str] = []
    carry: list[str] = []
    previous_end = -1
    suffix = ""
    han = latin = 0
    for piece, frm in parts:
        start = max(piece.start, frm)
        end = previous_end
        previous_end = piece.end
        if start >= piece.end:
            continue
        text = clean_clause(ctx, ctx.raw[start : piece.end], True)
        if not text:
            continue
        if CONJUNCTION_ONLY.match(text):
            carry.append(text)
            continue
        if carry:
            space = "" if is_han(carry[-1][-1]) and is_han(text[0]) else " "
            text = " ".join(carry) + space + text
            carry.clear()
        if chunks and piece.boundary != "soft":
            sentences.append("".join(chunks))
            chunks.clear()
            suffix = ""
            han = latin = 0
        han += han_count(text)
        latin += len(_LATIN_RUN.findall(text))
        joiner = ""
        if chunks:
            # Adjacent Latin runs count as one word until the comma is inserted.
            merged = is_latin(suffix[-1]) and is_latin(text[0])
            zh = style_of(han, latin - merged) == "zh"
            if suffix[-1] in ",，、;；:：":
                joiner = "" if zh or is_han(text[0]) else " "
            else:
                comma = "，" if zh else ","
                joiner = "，" if zh else ", "
                if comma not in ctx.raw[end : piece.start]:
                    add(
                        ctx,
                        "punctuation",
                        f"{suffix} {text[:8]}",
                        f"{suffix}{joiner}{text[:8]}",
                    )
        chunks.extend((joiner, text))
        suffix = tail(suffix + joiner + tail(text))
    if carry:
        chunks.extend((" " if chunks else "", " ".join(carry)))
    if chunks:
        sentences.append("".join(chunks))
    return sentences


def _parts(items: list[Item]) -> list[tuple[Piece, int]]:
    return [(piece, item.body) for item in items for piece in item.pieces]


def span_of(raw: str, items: list[Item]) -> Optional[dict[str, Any]]:
    if not items:
        return None
    start = items[0].pieces[0].start
    end = items[-1].pieces[-1].end
    return {"start": start, "end": end, "rawText": raw[start:end]}


def item_text(ctx: Ctx, item: Item) -> str:
    sentences = render_sentences(ctx, _parts([item]))
    if len(sentences) == 1:
        return finalize(ctx, sentences[0], "item")
    return join_sentences([finalize(ctx, s, "sentence") for s in sentences])


def quote_text(ctx: Ctx, item: Item, label: Optional[str] = None) -> str:
    body = join_sentences(render_sentences(ctx, _parts([item])))
    body = re.sub(r"^[\"“「『‘']+", "", body)
    body = re.sub(r"[\"”」』’']+(?=[.!?。！？]?$)", "", body, count=1)
    body = re.sub(r"[\"”」』’']+$", "", body)
    if label:
        clean_label = clean(ctx, label, False)
        if CALLOUT_SENTENCE_LABEL.match(label):
            body = f"{clean_label} {body}"
        elif _HAN_ONE.search(label):
            body = (
                f"{clean_label}：{body}"
                if CALLOUT_ZH_COLON.match(label)
                else clean_label + body
            )
        else:
            body = f"{clean_label}: {body}"
    sentences = [s for s in re.split(r"(?<=[.!?。！？])\s*", body) if s]
    return join_sentences([finalize(ctx, s, "sentence") for s in sentences])


def markdown_line(block: dict[str, Any]) -> str:
    text = block["text"]
    t = block["type"]
    if t == "heading":
        return f"{'###' if block.get('level') == 3 else '##'} {text}"
    if t == "bulletListItem":
        return f"- {text}"
    if t == "numberedListItem":
        return f"1. {text}"
    if t == "checkListItem":
        return f"- [{'x' if block.get('checked') else ' '}] {text}"
    if t == "quote":
        return f"> {text}"
    return text


def build(
    ctx: Ctx, items: list[Item], new_id: Callable[[], str]
) -> list[dict[str, Any]]:
    raw = ctx.raw
    drafts: list[dict[str, Any]] = []
    paragraph: list[Item] = []
    sentence_count = length = 0

    def structure(block: dict[str, Any], cue: str) -> None:
        add(
            ctx,
            "structure",
            cue.strip() or block["text"][:40],
            markdown_line(block)[:80],
        )

    def flush() -> None:
        nonlocal sentence_count, length
        if not paragraph:
            return
        sentences = render_sentences(ctx, _parts(paragraph))
        last = paragraph[-1]
        last_mode = "intro" if last.role == "intro" or last.enum_lead else "sentence"
        text = join_sentences(
            [
                finalize(ctx, s, last_mode if i == len(sentences) - 1 else "sentence")
                for i, s in enumerate(sentences)
            ]
        )
        if text:
            drafts.append(
                {
                    "id": new_id(),
                    "type": "paragraph",
                    "text": text,
                    "sourceSpan": span_of(raw, paragraph),
                }
            )
        paragraph.clear()
        sentence_count = length = 0

    for item in items:
        if item.role in ("prose", "intro"):
            if paragraph:
                first = item.pieces[0].boundary
                if first == "line" or (
                    first != "soft" and (sentence_count >= 4 or length >= 320)
                ):
                    flush()
            paragraph.append(item)
            for piece in item.pieces:
                if piece.boundary != "soft":
                    sentence_count += 1
                length += piece.end - piece.start
            if item.role == "intro" or item.enum_lead:
                flush()
            continue
        flush()
        source_span = span_of(raw, [item])
        if item.role in ("title", "section", "topic") or (
            item.role == "markdown" and item.markdown == "heading"
        ):
            text = finalize(ctx, clean(ctx, item.heading or ""), "heading")
            if not text:
                continue
            draft = {
                "id": new_id(),
                "type": "heading",
                "text": text,
                "sourceSpan": source_span,
                "_kind": "markdown" if item.role == "markdown" else item.role,
                "_md_level": item.level,
            }
            drafts.append(draft)
            if item.role != "markdown":
                structure(draft, item.cue)
            continue
        if item.role in ("quote", "callout") or (
            item.role == "markdown" and item.markdown == "quote"
        ):
            text = quote_text(ctx, item, item.label if item.role == "callout" else None)
            if not text:
                continue
            draft = {
                "id": new_id(),
                "type": "quote",
                "text": text,
                "sourceSpan": source_span,
            }
            drafts.append(draft)
            if item.role == "callout":
                structure(draft, item.cue)
            continue
        btype = (
            item.markdown
            if item.role == "markdown"
            else "checkListItem"
            if item.role == "todo"
            else "numberedListItem"
            if item.role == "numbered"
            else "bulletListItem"
        )
        text = item_text(ctx, item)
        if not text:
            continue
        draft = {"id": new_id(), "type": btype, "text": text, "sourceSpan": source_span}
        if btype == "checkListItem":
            draft["checked"] = bool(item.checked)
        drafts.append(draft)
        if item.role != "markdown":
            structure(draft, item.cue or "")
    flush()
    # A spoken title is the level 2 heading; every later heading nests as level 3.
    titled = bool(drafts) and drafts[0].get("_kind") == "title"
    seen_h2 = False
    for draft in drafts:
        if draft["type"] != "heading":
            continue
        kind = draft.get("_kind")
        if kind == "title":
            level = 2
        elif titled:
            level = 3
        elif kind == "section":
            level = 2
        elif kind == "topic":
            level = 3 if seen_h2 else 2
        else:
            level = 3 if draft.get("_md_level") == 3 and seen_h2 else 2
        if level == 2:
            seen_h2 = True
        draft["level"] = level
    for draft in drafts:
        draft.pop("_kind", None)
        draft.pop("_md_level", None)
    return drafts


def structure_spoken(
    raw: str, new_id: Callable[[], str]
) -> tuple[list[dict[str, Any]], list[Correction]]:
    """Blocks and corrections for a transcript, as ``formatVoiceTranscriptHeuristic`` gives them."""

    if not raw.strip():
        return [], []
    ctx = Ctx(raw, [])
    pieces: list[Piece] = []
    carried: Optional[str] = None
    families = enabled_families(raw)
    for piece in refine(raw, segment(raw), families):
        if is_junk_only(raw[piece.start : piece.end]) and piece.tag != "quote":
            clean(ctx, raw[piece.start : piece.end])
            carried = stronger(carried, piece.boundary) if carried else piece.boundary
            continue
        if carried:
            piece = Piece(
                piece.start, piece.end, stronger(carried, piece.boundary), piece.tag
            )
        pieces.append(piece)
        carried = None
    items = adjust(ctx, classify(ctx, pieces, families))
    return build(ctx, items, new_id), ctx.corrections


_SENTENCE_MARKS = re.compile(r"[.!?。！？,，;；:：、\n]")
_UNIT = re.compile(rf"[A-Za-z]+(?:['’][A-Za-z]+)*|\d+|[{HAN}]")


def is_unpunctuated(raw: str) -> bool:
    """Raw ASR text with (almost) no punctuation: fewer than one mark per 25 words or Han characters."""

    units = len(_UNIT.findall(raw or ""))
    if units < 8:
        return False
    return len(_SENTENCE_MARKS.findall(raw)) * 25 < units
