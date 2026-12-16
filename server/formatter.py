"""Voice transcript formatting: a local MLX LLM formatter plus a deterministic
bilingual (English / 中文 / code-switching) heuristic formatter.

Both paths return the same ``VoiceFormatResult`` dict:
``{formattedBlocks, corrections, summaryTitle?, detectedLanguages, mode, inferenceMs, model}``.

The heuristic formatter has no model dependency and runs in about a millisecond, so
``/format-voice`` always answers, even while the LLM downloads or warms up.
"""

from __future__ import annotations

import json
import re
import secrets
import time
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import Any, Callable, Iterable, Optional, Sequence

from schemas import BLOCK_TYPES
from spoken_structure import is_unpunctuated, structure_spoken

HEURISTIC_MODEL = "bilingual-heuristic-v1"
DEFAULT_LLM_MODEL = "mlx-community/Qwen3-4B-Instruct-2507-4bit"

HAN = "\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"
_HAN_RE = re.compile(f"[{HAN}]")
_LATIN_WORD_RE = re.compile(r"[A-Za-z]+(?:['’][A-Za-z]+)*")

IdFactory = Callable[[], str]


def default_id() -> str:
    return f"vb-{secrets.token_hex(4)}"


# --------------------------------------------------------------------------------------
# Language detection (script / token level)
# --------------------------------------------------------------------------------------


def detect_languages(text: str) -> dict[str, Any]:
    """Detect English, Chinese, or mixed text from the characters themselves.

    Han characters count as Chinese; Latin words of two or more letters count as
    English (single letters such as "A方案" do not make a Chinese sentence mixed).
    The dominant language comes first in ``detectedLanguages``.
    """

    text = text or ""
    han = len(_HAN_RE.findall(text))
    words = _LATIN_WORD_RE.findall(text)
    en_words = sum(1 for w in words if len(w) >= 2)
    if han == 0 and en_words == 0 and words:
        en_words = len(words)
    if han and en_words:
        # Code-switched speech usually has a Chinese frame with English words in it:
        # Chinese leads when Han characters are at least as many as English words.
        order = ["zh", "en"] if han >= en_words else ["en", "zh"]
        return {
            "detectedLanguages": order,
            "isMixedLanguage": True,
            "language": "mixed",
        }
    if han:
        return {"detectedLanguages": ["zh"], "isMixedLanguage": False, "language": "zh"}
    if en_words:
        return {"detectedLanguages": ["en"], "isMixedLanguage": False, "language": "en"}
    return {"detectedLanguages": [], "isMixedLanguage": False, "language": "en"}


def _dominant(text: str) -> str:
    langs = detect_languages(text)["detectedLanguages"]
    return langs[0] if langs else "en"


# --------------------------------------------------------------------------------------
# Text polish (fillers, stutters, term casing, spacing, punctuation)
# --------------------------------------------------------------------------------------

Correction = dict[str, str]


def _record(corrections: list[Correction], src: str, dst: str, kind: str) -> None:
    src_s, dst_s = src.strip(), dst.strip()
    if src_s == dst_s and src == dst:
        return
    corrections.append({"from": src_s if src_s else src, "to": dst_s, "kind": kind})


def _sub(
    pattern: re.Pattern[str],
    text: str,
    repl: Callable[[re.Match[str]], Optional[str]],
    corrections: list[Correction],
    kind: str,
    show: Optional[Callable[[re.Match[str], str], tuple[str, str]]] = None,
) -> str:
    out: list[str] = []
    last = 0
    for m in pattern.finditer(text):
        new = repl(m)
        if new is None or new == m.group(0):
            continue
        out.append(text[last : m.start()])
        out.append(new)
        last = m.end()
        if show:
            src, dst = show(m, new)
        else:
            src, dst = m.group(0), new
        _record(corrections, src, dst, kind)
    if not out:
        return text
    out.append(text[last:])
    return "".join(out)


_EN_FILLER_RE = re.compile(
    r"(?P<pre>[,，][ \t]*)?(?<![A-Za-z0-9'’\-])(?<!\d )(?:u+h+m*|u+m+|e+r+m+|e+r+|a+h+|h+m+|m+h+m+|m{2,})"
    r"(?![A-Za-z0-9'’\-])[ \t]*(?P<post>[,，…]*)[ \t]*",
    re.I,
)
_EN_DISCOURSE_RES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r",[ \t]*you know[ \t]*(?=,)", re.I), ""),
    (re.compile(r"(^|(?<=[.!?。！？])[ \t]*)you know[ \t]*,[ \t]*", re.I), r"\1"),
    (re.compile(r",[ \t]*you know(?=[ \t]*[.!?。！？]|[ \t]*$)", re.I), ""),
    (re.compile(r"(^|(?<=[.!?。！？])[ \t]*)I mean[ \t]*,[ \t]*", re.I), r"\1"),
    (re.compile(r",[ \t]*like[ \t]*(?=,)", re.I), ""),
    (
        re.compile(
            r"(^|(?<=[.!?。！？])[ \t]*)(?:(?:okay|ok|so|well|alright|all right|right|yeah)[ \t]*[,，][ \t]*)+",
            re.I,
        ),
        r"\1",
    ),
    (
        re.compile(
            r"(^|(?<=[.!?。！？])[ \t]*)(?:(?:okay|ok|alright)[ \t]+)?so[ \t]+(?=[a-z])",
            re.I,
        ),
        r"\1",
    ),
]
_EN_STUTTER_RE = re.compile(
    r"(?<![A-Za-z'’])(the|a|an|i|we|you|to|and|is|it|that|this|so|of|in|for|but|they|he|she|my|our)"
    r"(?:[ \t,]+\1)+(?![A-Za-z'’])",
    re.I,
)
_ZH_FILLER_ANY_RE = re.compile(r"[嗯呃]+[ \t]*[,，、…]*[ \t]*")
_ZH_FILLER_CLAUSE_RE = re.compile(
    r"(^|(?<=[,，.。!！?？;；:：]))[ \t]*(?:额|啊|哦|噢|呀|那个|这个|就是说|然后呢|就是)[ \t]*[,，][ \t]*"
)
_ZH_REPEAT_RE = re.compile(
    r"(那个|这个|就是|然后|我们|你们|他们|所以|但是|因为)(?:[ \t，,]*\1)+"
)

_PHRASE_FIXES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"(?<![A-Za-z])(?:get|git)[ \t]+hub(?![A-Za-z])", re.I), "GitHub"),
    (re.compile(r"(?<![A-Za-z])java[ \t]+script(?![A-Za-z])", re.I), "JavaScript"),
    (re.compile(r"(?<![A-Za-z])type[ \t]+script(?![A-Za-z])", re.I), "TypeScript"),
    (re.compile(r"(?<![A-Za-z])chat[ \t]*gpt(?![A-Za-z])", re.I), "ChatGPT"),
    (re.compile(r"(?<![A-Za-z])mac[ \t]+os(?![A-Za-z])", re.I), "macOS"),
    (re.compile(r"(?<![A-Za-z])wi[ \t-]?fi(?![A-Za-z])", re.I), "Wi-Fi"),
    (re.compile(r"(?<![A-Za-z])web[ \t]+socket(s?)(?![A-Za-z])", re.I), "WebSocket"),
    (re.compile(r"(?<![A-Za-z])block[ \t]+note(?![A-Za-z])", re.I), "BlockNote"),
]
_TERM_CASE = {
    "api": "API",
    "apis": "APIs",
    "ui": "UI",
    "ux": "UX",
    "json": "JSON",
    "html": "HTML",
    "css": "CSS",
    "http": "HTTP",
    "https": "HTTPS",
    "url": "URL",
    "urls": "URLs",
    "sdk": "SDK",
    "cli": "CLI",
    "llm": "LLM",
    "llms": "LLMs",
    "asr": "ASR",
    "ai": "AI",
    "gpu": "GPU",
    "cpu": "CPU",
    "ios": "iOS",
    "macos": "macOS",
    "github": "GitHub",
    "gitlab": "GitLab",
    "javascript": "JavaScript",
    "typescript": "TypeScript",
    "python": "Python",
    "pdf": "PDF",
    "csv": "CSV",
    "sql": "SQL",
    "mlx": "MLX",
    "qa": "QA",
    "pr": "PR",
    "prs": "PRs",
    "kpi": "KPI",
    "kpis": "KPIs",
    "okr": "OKR",
    "okrs": "OKRs",
    "q1": "Q1",
    "q2": "Q2",
    "q3": "Q3",
    "q4": "Q4",
    "ok": "OK",
    "wifi": "Wi-Fi",
    "iphone": "iPhone",
    "ipad": "iPad",
    "saas": "SaaS",
    "b2b": "B2B",
    "eta": "ETA",
    "faq": "FAQ",
    "roi": "ROI",
    "ceo": "CEO",
    "cto": "CTO",
    "figma": "Figma",
    "google": "Google",
    "chatgpt": "ChatGPT",
    "i": "I",
    "blocknote": "BlockNote",
    "webm": "WebM",
    "mvp": "MVP",
    "sla": "SLA",
}
_TERM_RE = re.compile(
    r"(?<![A-Za-z0-9_\-./@#])([a-z][a-z0-9]*)(?![A-Za-z0-9_\-@#]|\.[A-Za-z0-9])"
)
_LATIN_RUN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_+#&@'’\-]*(?:\.[A-Za-z0-9]+)*")
_HALF_TO_FULL = {",": "，", ";": "；", ":": "：", "!": "！", "?": "？"}
_FULL_TO_HALF = {"，": ",", "；": ";", "：": ":", "！": "!", "？": "?", "。": "."}
_TERMINATORS = ".!?。！？…"
_CLOSERS = "\"'”’)）]】」』"


def _is_han(ch: str) -> bool:
    return bool(ch) and bool(_HAN_RE.match(ch))


def _fix_latin_spacing(text: str, corrections: list[Correction]) -> str:
    out: list[str] = []
    last = 0
    for m in _LATIN_RUN_RE.finditer(text):
        run = m.group(0)
        if not re.search(r"[A-Za-z]", run):
            continue
        s, e = m.start(), m.end()
        before = text[s - 1] if s > 0 else ""
        after = text[e] if e < len(text) else ""
        need_before = _is_han(before)
        need_after = _is_han(after)
        if not (need_before or need_after):
            continue
        out.append(text[last:s])
        new = (" " if need_before else "") + run + (" " if need_after else "")
        out.append(new)
        last = e
        _record(
            corrections, f"{before}{run}{after}", f"{before}{new}{after}", "spacing"
        )
    if not out:
        return text
    out.append(text[last:])
    return "".join(out)


def _convert_punct(
    text: str, zh_dominant: bool, has_han: bool, corrections: list[Correction]
) -> str:
    chars = list(text)
    n = len(chars)

    def prev_ns(i: int) -> str:
        j = i - 1
        while j >= 0 and chars[j] in " \t":
            j -= 1
        return chars[j] if j >= 0 else ""

    def next_ns(i: int) -> str:
        j = i + 1
        while j < n and chars[j] in " \t":
            j += 1
        return chars[j] if j < n else ""

    if has_han:
        for i, ch in enumerate(chars):
            if ch not in _HALF_TO_FULL and ch != ".":
                continue
            p, nx = prev_ns(i), next_ns(i)
            raw_next = chars[i + 1] if i + 1 < n else ""
            if ch in ",:" and p.isdigit() and raw_next.isdigit():
                continue  # 3,000 / 3:30
            if ch == ":" and text[i : i + 3] == "://":
                continue
            if ch == "." and (
                raw_next not in ("", " ", "\t") and not _is_han(raw_next)
            ):
                continue  # v1.2, e.g, file.ts
            if ch == "." and re.search(
                r"(?:^|[^A-Za-z])[A-Za-z]\.[A-Za-z]$", text[max(0, i - 4) : i]
            ):
                continue  # e.g.
            near_han = _is_han(p) or _is_han(nx)
            if not (zh_dominant or near_han):
                continue
            full = "。" if ch == "." else _HALF_TO_FULL[ch]
            _record(corrections, ch, full, "punctuation")
            chars[i] = full
        text = "".join(chars)
        text = re.sub(r"[ \t]+(?=[，。；：！？、）】」』”])", "", text)
        text = re.sub(r"(?<=[，。；：！？、（【「『“])[ \t]+", "", text)
        return text

    for i, ch in enumerate(chars):
        if ch in _FULL_TO_HALF:
            _record(corrections, ch, _FULL_TO_HALF[ch], "punctuation")
            chars[i] = _FULL_TO_HALF[ch]
    text = "".join(chars)
    text = _sub(
        re.compile(r"([,;!?])(?=[A-Za-z])"),
        text,
        lambda m: m.group(1) + " ",
        corrections,
        "spacing",
        show=lambda m, new: (
            m.group(0) + text[m.end() : m.end() + 1],
            new + text[m.end() : m.end() + 1],
        ),
    )
    text = re.sub(r"(?<=[A-Za-z])\.(?=[A-Z][a-z])", ". ", text)
    return text


def polish_text(
    raw: str,
    role: str,
    corrections: list[Correction],
    *,
    terminal: Optional[str] = None,
) -> str:
    """Clean one block of spoken text.

    ``role`` is ``heading``, ``item``, ``paragraph`` or ``quote``. Every edit is
    appended to ``corrections`` with its kind.
    """

    text = raw.replace("\r", " ").replace("\n", " ")

    # 1. Fillers and stutters (English and Chinese).
    text = _sub(
        _EN_FILLER_RE,
        text,
        lambda m: (
            " " if (m.group("pre") and m.group("post")) else (m.group("pre") or "")
        ),
        corrections,
        "filler",
    )
    for rx, repl in _EN_DISCOURSE_RES:
        text = _sub(rx, text, lambda m, r=repl: m.expand(r), corrections, "filler")
    text = _sub(_EN_STUTTER_RE, text, lambda m: m.group(1), corrections, "filler")
    text = _sub(_ZH_FILLER_ANY_RE, text, lambda m: "", corrections, "filler")
    text = _sub(_ZH_REPEAT_RE, text, lambda m: m.group(1), corrections, "filler")
    text = _sub(_ZH_FILLER_CLAUSE_RE, text, lambda m: m.group(1), corrections, "filler")

    # 2. Speech-recognition slips and technical term casing.
    for rx, fixed in _PHRASE_FIXES:
        text = _sub(
            rx,
            text,
            lambda m, f=fixed: f + (m.group(1) if m.groups() and m.group(1) else ""),
            corrections,
            "spelling",
        )
    text = _sub(
        _TERM_RE, text, lambda m: _TERM_CASE.get(m.group(1)), corrections, "spelling"
    )

    # 3. Spacing.
    text = re.sub(r"[ \t\u3000]{2,}", " ", text)
    text = _sub(
        re.compile(rf"(?<=[{HAN}])[ \t\u3000]+(?=[{HAN}])"),
        text,
        lambda m: "",
        corrections,
        "spacing",
        show=lambda m, new: (
            text[m.start() - 1 : m.end() + 1],
            text[m.start() - 1] + text[m.end()],
        ),
    )
    text = re.sub(r"[ \t]+(?=[,.;:!?，。；：！？、)）\]】」』”])", "", text)
    text = _fix_latin_spacing(text, corrections)

    # 4. Punctuation width by script.
    has_han = bool(_HAN_RE.search(text))
    zh_dominant = has_han and (
        _dominant(text) == "zh" or bool(re.search(r"[，。；：！？、]", text))
    )
    text = _convert_punct(text, zh_dominant, has_han, corrections)

    # 5. Trim leading punctuation left behind by removed cues and fillers.
    text = re.sub(r"^[\s,，.。;；:：、\-–—…]+", "", text).strip()
    if role == "quote":
        stripped = re.sub(r"^[\"“「『']+|[\"”」』']+$", "", text).strip()
        if stripped and stripped != text:
            text = stripped

    if not text:
        return ""

    # 6. Capitalize the first Latin letter of each sentence.
    def _cap(m: re.Match[str]) -> Optional[str]:
        word = re.match(r"[A-Za-z][A-Za-z0-9]*", text[m.end(1) :])
        token = word.group(0) if word else ""
        if token in _TERM_CASE.values() or token.lower() in (
            "iphone",
            "ipad",
            "ios",
            "macos",
            "npm",
            "pnpm",
            "uv",
            "git",
        ):
            return None
        return m.group(1) + m.group(2).upper()

    def _cap_show(m: re.Match[str], new: str) -> tuple[str, str]:
        word = re.match(r"[A-Za-z][A-Za-z0-9'’]*", text[m.start(2) :])
        w = word.group(0) if word else m.group(2)
        return w, w[:1].upper() + w[1:]

    text = _sub(
        re.compile(r"(^[\"“(（\[]*)([a-z])"),
        text,
        _cap,
        corrections,
        "spelling",
        show=_cap_show,
    )
    text = _sub(
        re.compile(r"((?<=[.!?])[ \t]+)([a-z])"),
        text,
        _cap,
        corrections,
        "spelling",
        show=_cap_show,
    )

    # 7. Terminal punctuation by role.
    if role in ("heading", "item"):
        trimmed = re.sub(r"[\s.。,，;；:：、]+$", "", text)
        if trimmed != text and trimmed:
            _record(corrections, text[len(trimmed) :], "", "punctuation")
            text = trimmed
    else:
        body = re.sub(r"[\s,，;；:：、]+$", "", text)
        tail = text[len(body) :]
        last = body[-1:] if body else ""
        ends_ok = bool(last) and (
            last in _TERMINATORS
            or (last in _CLOSERS and len(body) > 1 and body[-2] in _TERMINATORS)
        )
        if terminal is not None:
            end = terminal
            body = re.sub(r"[.。]$", "", body)
            if body and not body.endswith(end):
                _record(
                    corrections,
                    tail or (last if last in ".。" else ""),
                    end,
                    "punctuation",
                )
                text = body + end
        elif not ends_ok and body:
            end = (
                "。"
                if (_is_han(last) or zh_dominant or (has_han and last in _CLOSERS))
                else "."
            )
            _record(corrections, tail, end, "punctuation")
            text = body + end
        else:
            text = body if body else text
    return text.strip()


# --------------------------------------------------------------------------------------
# Heuristic structuring
# --------------------------------------------------------------------------------------

_EB = r"(?![A-Za-z])"
_EN_NUM = r"(?:one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})"
_ZH_NUM = r"[一二三四五六七八九十\d]{1,3}"

# (kind, pattern, boundary requirement)
_CUE_SPECS: list[tuple[str, str, str]] = [
    (
        "parabreak",
        r"(?:new|next)\s+(?:paragraph|line)" + _EB + r"\s*[.,:;!。，：]?\s*",
        "clause",
    ),
    (
        "parabreak",
        r"(?:另起一段|新的一段|新段落|下一段|换行|换一行)\s*[。.，,：:]?\s*",
        "clause",
    ),
    (
        "heading3",
        r"(?:sub-?heading|sub-?title|sub-?section|small\s+heading|heading\s+(?:three|3|level\s+three))"
        + _EB
        + r"\s*(?:is\s+)?[:：,，\-–—]?\s*",
        "sentence",
    ),
    (
        "heading3",
        r"(?:小标题|副标题|二级标题|子标题|三级标题)\s*(?:是|为)?\s*[:：,，]?\s*",
        "sentence",
    ),
    (
        "heading2",
        r"(?:new\s+)?(?:heading|headline)(?:\s+(?:one|two|1|2|level\s+(?:one|two)))?"
        + _EB
        + r"\s*(?:is\s+)?[:：,，\-–—]?\s*",
        "sentence",
    ),
    ("heading2", r"title" + _EB + r"\s*(?:is\s+|[:：,，\-–—]\s*)", "sentence"),
    (
        "heading2",
        r"(?:大标题|主标题|一级标题|标题)\s*(?:是|为)?\s*[:：,，]?\s*",
        "sentence",
    ),
    (
        "listheader_check",
        r"(?P<head>(?:action\s+items?|to-?dos|todo\s+list|next\s+steps|follow-?ups)"
        + _EB
        + r"[^:：.。!?！？\n]{0,48}?)\s*(?:[:：]|\s+(?:are|include)"
        + _EB
        + r"\s*[:：]?)\s*",
        "sentence",
    ),
    (
        "listheader_check",
        r"(?P<head>(?:待办事项|待办|行动项|下一步(?:计划|行动|工作)?|后续(?:步骤|行动|工作)|to-?do)"
        r"[^:：。！？\n]{0,16}?)\s*(?:有|包括|如下|是)?\s*[:：]\s*",
        "sentence",
    ),
    (
        "listheader_bullet",
        r"(?P<head>(?:key\s+points|key\s+takeaways|takeaways|highlights|agenda|decisions|risks|blockers|open\s+questions)"
        + _EB
        + r"[^:：.。!?！？\n]{0,48}?)\s*[:：]\s*",
        "sentence",
    ),
    (
        "listheader_bullet",
        r"(?P<head>(?:要点|重点|议程|关键点|决定|风险|结论|亮点)[^:：。！？\n]{0,16}?)\s*(?:有|包括|如下|是)?\s*[:：]\s*",
        "sentence",
    ),
    (
        "quote",
        r"(?:begin\s+quote|open\s+quote|quote)" + _EB + r"\s*[:：,，]?\s*",
        "sentence",
    ),
    ("quote", r"(?:引用|引述)\s*[:：,，]?\s*", "sentence"),
    (
        "bullet",
        r"(?:next\s+|new\s+)?bullet(?:\s+point)?" + _EB + r"\s*[:：,，\-]?\s*",
        "clause",
    ),
    ("bullet", r"(?:列表项|项目符号|下一项)\s*[:：,，]?\s*", "clause"),
    ("done", r"(?:done|completed|finished)\s*[:：]\s*", "clause"),
    ("done", r"(?:已完成|已经完成)\s*[:：,，]?\s*", "clause"),
    ("todo", r"(?:to-?do|action\s+item)" + _EB + r"\s*[:：,，\-]?\s*", "clause"),
    ("todo", r"(?:task|reminder)\s*[:：]\s*", "clause"),
    ("todo", r"(?:待办事项|待办|行动项|代办(?=\s*[:：,，]))\s*[:：,，]?\s*", "clause"),
    ("todo", r"(?:任务|提醒)\s*[:：]\s*", "clause"),
    (
        "ord_strong",
        r"(?:and\s+)?(?:first(?:ly)?|second(?:ly)?|third(?:ly)?|fourth(?:ly)?|fifth(?:ly)?|sixth|seventh|eighth|ninth|tenth|"
        r"number\s+"
        + _EN_NUM
        + r"|step\s+"
        + _EN_NUM
        + r")(?:\s+of\s+all)?"
        + _EB
        + r"\s*[,，:：]?\s*",
        "clause",
    ),
    (
        "ord_weak",
        r"(?:and\s+)?(?:finally|lastly|last\s+but\s+not\s+least)"
        + _EB
        + r"\s*[,，:：]?\s*",
        "clause",
    ),
    (
        "ord_strong",
        r"(?:第\s*"
        + _ZH_NUM
        + r"\s*(?:点|条|步|项)(?:是|就是)?|第\s*"
        + _ZH_NUM
        + r"(?=[，,、:：])|首先(?:是|就是)?|其次(?:是|就是)?|"
        r"[一二三四五六七八九十]是)\s*[，,、:：]?\s*",
        "clause",
    ),
    ("ord_weak", r"(?:然后|最后|再次)(?:是|就是)?\s*[，,、:：]?\s*", "clause"),
]
_CUES = [(kind, re.compile(pat, re.I), req) for kind, pat, req in _CUE_SPECS]
_ZH_ORD_ANYWHERE = re.compile(
    r"第\s*" + _ZH_NUM + r"\s*(?:点|条|步|项)(?:是|就是)?\s*[，,、:：]?\s*"
)
_ENDQUOTE_RE = re.compile(
    r"(?:end\s+(?:of\s+)?quote|unquote|close\s+quote)"
    + _EB
    + r"\s*[.,。，]?|(?:引用结束|结束引用|引号结束)\s*[。.，,]?",
    re.I,
)
_LEAD_FILLER_RE = re.compile(
    r"(?:(?:u+h+m*|u+m+|e+r+m*|a+h+|h+m+|okay|ok|so|well|alright|right|and)"
    + _EB
    + r"\s*[,，]?\s*|[嗯呃额啊]+\s*[,，]?\s*|(?:那个|然后|好的?|对)\s*[,，]\s*)*",
    re.I,
)
_BOUNDARY_RE = re.compile(r"[.!?。！？;；\n]+|[,，:：、]")
_SENT_END_RE = re.compile(r"(?:[!?。！？\n]|\.(?=\s|$|[" + HAN + r"]))+[\"'”’)）」』]*")

_FAMILY = {
    "bullet": "bullet",
    "todo": "check",
    "done": "check",
    "ord_strong": "ord",
    "ord_weak": "ord",
}
_MARKER = {
    ("heading", 2): "## ",
    ("heading", 3): "### ",
    "bulletListItem": "- ",
    "numberedListItem": "1. ",
    "checkListItem": "- [ ] ",
    "checked": "- [x] ",
    "quote": "> ",
}


@dataclass
class _Cue:
    kind: str
    start: int
    end: int
    head: Optional[tuple[int, int]] = None
    boundary: str = "sentence"
    run: int = -1


@dataclass
class _Piece:
    start: int
    end: int
    cue: Optional[_Cue] = None
    quote: Optional[tuple[int, int]] = None  # content span for quote pieces


@dataclass
class _Draft:
    type: str
    content: tuple[int, int]
    span: tuple[int, int]
    level: Optional[int] = None
    checked: Optional[bool] = None
    family: Optional[str] = None
    run: int = -1
    cue_text: str = ""
    sentences: int = 1
    terminal: Optional[str] = None


def _boundaries(raw: str) -> Iterable[tuple[int, str]]:
    yield 0, "sentence"
    for m in _BOUNDARY_RE.finditer(raw):
        g = m.group(0)
        if (
            g == "."
            and m.end() < len(raw)
            and not raw[m.end()].isspace()
            and not _is_han(raw[m.end()])
        ):
            continue
        yield m.end(), ("sentence" if g[0] in ".!?。！？;；\n" else "clause")


def _find_cues(raw: str) -> list[_Cue]:
    hits: list[_Cue] = []
    for pos, btype in _boundaries(raw):
        p = pos
        while p < len(raw) and raw[p].isspace():
            p += 1
        if p >= len(raw):
            continue
        fm = _LEAD_FILLER_RE.match(raw, p)
        q = fm.end() if fm else p
        for kind, rx, req in _CUES:
            if req == "sentence" and btype != "sentence":
                continue
            m = rx.match(raw, q)
            if m and m.end() > q:
                head = m.span("head") if "head" in rx.groupindex else None
                hits.append(_Cue(kind, p, m.end(), head=head, boundary=btype))
                break
    for m in _ZH_ORD_ANYWHERE.finditer(raw):
        if not any(h.start <= m.start() < h.end for h in hits):
            hits.append(_Cue("ord_strong", m.start(), m.end(), boundary="clause"))
    hits.sort(key=lambda h: h.start)
    deduped: list[_Cue] = []
    for h in hits:
        if deduped and h.start < deduped[-1].end:
            continue
        deduped.append(h)
    return deduped


def _count_sentences(text: str) -> int:
    return len(_SENT_END_RE.findall(text))


def _validate_ordinals(raw: str, hits: list[_Cue]) -> list[_Cue]:
    out: list[_Cue] = []
    run: list[_Cue] = []
    run_id = [0]

    def flush() -> None:
        if len(run) >= 2 and run[0].kind == "ord_strong":
            for h in run:
                h.run = run_id[0]
            run_id[0] += 1
            out.extend(run)
        run.clear()

    for h in hits:
        if h.kind in ("ord_strong", "ord_weak"):
            if run and _count_sentences(raw[run[-1].end : h.start]) > 2:
                flush()
            if not run and h.kind == "ord_weak":
                continue
            run.append(h)
        else:
            flush()
            out.append(h)
    flush()
    out.sort(key=lambda h: h.start)
    return out


def _trim(raw: str, s: int, e: int) -> tuple[int, int]:
    while s < e and raw[s].isspace():
        s += 1
    while e > s and raw[e - 1].isspace():
        e -= 1
    return s, e


def _meaningful(raw: str, s: int, e: int) -> bool:
    return bool(re.search(rf"[A-Za-z0-9{HAN}]", raw[s:e]))


def _build_pieces(raw: str, cues: list[_Cue]) -> list[_Piece]:
    # Quote regions first: their inner text never splits.
    quotes: list[
        tuple[int, int, int, int, _Cue]
    ] = []  # region start, region end, content start, content end
    for c in cues:
        if c.kind != "quote" or any(q[0] <= c.start < q[1] for q in quotes):
            continue
        em = _ENDQUOTE_RE.search(raw, c.end, min(len(raw), c.end + 1200))
        if em:
            quotes.append((c.start, em.end(), c.end, em.start(), c))
        else:
            se = _SENT_END_RE.search(raw, c.end)
            end = se.end() if se else len(raw)
            quotes.append((c.start, end, c.end, end, c))
    cues = [
        c
        for c in cues
        if c.kind != "quote" and not any(q[0] <= c.start < q[1] for q in quotes)
    ]

    points = {0, len(raw)}
    for m in _SENT_END_RE.finditer(raw):
        points.add(m.end())
    for c in cues:
        points.add(c.start)
    for q in quotes:
        points.add(q[0])
        points.add(q[1])
    points = {p for p in points if not any(q[0] < p < q[1] for q in quotes)}
    ordered = sorted(points)
    cue_at = {c.start: c for c in cues}
    quote_at = {q[0]: q for q in quotes}
    pieces: list[_Piece] = []
    for a, b in zip(ordered, ordered[1:]):
        if a in quote_at:
            q = quote_at[a]
            pieces.append(_Piece(q[0], q[1], cue=q[4], quote=(q[2], q[3])))
            continue
        s, e = _trim(raw, a, b)
        if s >= e:
            continue
        cue = cue_at.get(a)
        if cue is None and not _meaningful(raw, s, e):
            # Attach stray punctuation to the previous piece.
            if pieces:
                pieces[-1].end = e
            continue
        pieces.append(_Piece(s, e, cue=cue))
    return pieces


_TITLE_EN_RE = re.compile(
    r"\b(?:notes|meeting|sync|standup|stand-up|retro|retrospective|review|plan|planning|agenda|summary|debrief|"
    r"update|kickoff|kick-off|recap|brainstorm|roadmap|minutes|one-on-one|1:1|journal|ideas|checklist)\b",
    re.I,
)
_TITLE_EN_BAD_START = re.compile(
    r"^(?:i|we|you|he|she|they|it|let's|let|there|please|this|that|our|my)\b", re.I
)
_TITLE_EN_VERB = re.compile(
    r"\b(?:is|are|was|were|went|need|needs|will|should|have|has|had|did|do|does|can|could|would|want|wants|think|go|going)\b",
    re.I,
)
_TITLE_ZH_RE = re.compile(
    r"(?:纪要|会议|笔记|周会|例会|总结|计划|复盘|记录|议程|规划|日报|周报|方案|同步会?|想法|清单)\s*[。.！!]?$"
)
_TITLE_ZH_BAD_START = re.compile(r"^(?:我|你|他|她|大家|请|咱)")


def _looks_like_title(text: str) -> bool:
    text = _LEAD_FILLER_RE.sub("", text, count=1).strip()
    text = re.sub(r"[.。!！]+$", "", text).strip()
    if not text or text.endswith(("?", "？")):
        return False
    han = len(_HAN_RE.findall(text))
    words = _LATIN_WORD_RE.findall(text)
    if han >= len(words):
        return (
            han <= 24
            and bool(_TITLE_ZH_RE.search(text))
            and not _TITLE_ZH_BAD_START.match(text)
            and "，" not in text
        )
    return (
        len(words) <= 9
        and bool(_TITLE_EN_RE.search(text))
        and not _TITLE_EN_BAD_START.match(text)
        and not _TITLE_EN_VERB.search(text)
        and "," not in text
    )


_PRESENTATIONAL_RE = re.compile(
    r"(?:(?:this|that)\s+is|here\s+(?:is|are)|these\s+are|it'?s|today\s+is)\s+(?:the\s+|our\s+|a\s+|my\s+)?(?=[A-Za-z0-9])"
    r"|(?:这是|这次是|今天是|以下是)",
    re.I,
)


def _title_span(raw: str, s: int, e: int) -> Optional[tuple[int, int, Optional[int]]]:
    """Find a spoken note title at the start of the first sentence.

    Returns (title start, title end, remainder start or None). Leading fillers and
    "this is the ..." / "这是" are left out of the title.
    """

    fm = _LEAD_FILLER_RE.match(raw, s)
    s1 = fm.end() if fm else s
    pm = _PRESENTATIONAL_RE.match(raw, s1)
    s2 = pm.end() if pm else s1
    if s2 >= e:
        return None
    if _looks_like_title(raw[s2:e]):
        return s2, e, None
    comma = re.search(r"[,，]", raw[s2:e])
    if comma:
        k = s2 + comma.start()
        if _looks_like_title(raw[s2:k]) and _meaningful(raw, k + 1, e):
            return s2, k, k + 1
    return None


def _split_items(raw: str, s: int, e: int) -> list[tuple[int, int]]:
    seg = raw[s:e]

    def split_by(rx: re.Pattern[str], base: int, text: str) -> list[tuple[int, int]]:
        out, last = [], 0
        for m in rx.finditer(text):
            out.append((base + last, base + m.start()))
            last = m.end()
        out.append((base + last, base + len(text)))
        return out

    parts = split_by(re.compile(r"[;；]"), s, seg)
    if len(parts) == 1:
        parts = split_by(re.compile(r"[,，、]"), s, seg)
    if len(parts) >= 2:
        ls, le = parts[-1]
        tail = raw[ls:le]
        m = re.search(
            r"\s+and\s+(?=\S)|(?<=[" + HAN + r"A-Za-z0-9])(?:以及|还有|和)(?=\S)", tail
        )
        lead = re.match(r"^\s*(?:and|or|以及|还有|和)\s*", tail)
        if m and not (lead and lead.start() == 0 and m.start() <= lead.end()):
            parts = parts[:-1] + [(ls, ls + m.start()), (ls + m.end(), le)]
    out = []
    for ps, pe in parts:
        lead = re.match(r"^\s*(?:and|or)\s+|^\s*(?:以及|还有|和)", raw[ps:pe], re.I)
        if lead:
            ps += lead.end()
        ps, pe = _trim(raw, ps, pe)
        # Drop a trailing sentence terminator from the span edge only when it is the whole tail.
        if ps < pe and _meaningful(raw, ps, pe):
            out.append((ps, pe))
    return out


_BARE_HEADER_RE = re.compile(
    r"(?:待办事项|待办|行动项|to-?dos?|todo\s+list|action\s+items?|要点|重点)", re.I
)


def _structure(raw: str) -> list[_Draft]:
    cues = _validate_ordinals(raw, _find_cues(raw))
    pieces = _build_pieces(raw, cues)
    drafts: list[_Draft] = []
    para: Optional[_Draft] = None
    list_mode: Optional[tuple[str, Optional[bool], str]] = None
    list_budget = 0

    def close_para() -> None:
        nonlocal para
        if para is not None:
            drafts.append(para)
            para = None

    def next_cue(idx: int) -> Optional[_Cue]:
        for j in range(idx + 1, min(idx + 3, len(pieces))):
            if pieces[j].cue is not None:
                return pieces[j].cue
        return None

    for idx, pc in enumerate(pieces):
        cue = pc.cue
        if pc.quote is not None:
            close_para()
            list_mode = None
            cs, ce = _trim(raw, *pc.quote)
            drafts.append(
                _Draft(
                    "quote",
                    (cs, ce),
                    _trim(raw, pc.start, pc.end),
                    cue_text=raw[pc.start : cue.end] if cue else "",
                )
            )
            continue
        if cue is None or cue.kind == "parabreak":
            content = _trim(raw, cue.end if cue else pc.start, pc.end)
            if cue is not None:
                close_para()
                list_mode = None
            if content[0] >= content[1] or not _meaningful(raw, *content):
                continue
            span = _trim(raw, pc.start, pc.end)
            sentence_len = content[1] - content[0]
            if list_mode and list_budget > 0 and para is None and sentence_len <= 140:
                ltype, checked, fam = list_mode
                drafts.append(_Draft(ltype, content, span, checked=checked, family=fam))
                list_budget -= 1
                continue
            list_mode = None
            last = drafts[-1] if drafts else None
            nxt = next_cue(idx)
            if (
                para is None
                and cue is None
                and last is not None
                and last.family
                and nxt is not None
                and _FAMILY.get(nxt.kind) == last.family
                and (last.family != "ord" or nxt.run == last.run)
                and last.sentences < 3
            ):
                last.content = (last.content[0], content[1])
                last.span = (last.span[0], span[1])
                last.sentences += 1
                continue
            if not drafts and para is None:
                title = _title_span(raw, content[0], content[1])
                if title is not None:
                    ts, te, rest = title
                    head_end = rest if rest is not None else span[1]
                    drafts.append(
                        _Draft(
                            "heading",
                            (ts, te),
                            _trim(raw, span[0], head_end),
                            level=2,
                            cue_text=raw[span[0] : ts],
                        )
                    )
                    if rest is None:
                        continue
                    content = _trim(raw, rest, content[1])
                    span = content
                    if content[0] >= content[1] or not _meaningful(raw, *content):
                        continue
            if para is not None and (
                para.sentences >= 3 or (para.content[1] - para.content[0]) > 320
            ):
                close_para()
            if para is None:
                para = _Draft("paragraph", content, span)
            else:
                para.content = (para.content[0], content[1])
                para.span = (para.span[0], span[1])
                para.sentences += 1
            continue

        close_para()
        list_mode = None
        kind = cue.kind
        content = _trim(raw, cue.end, pc.end)
        span = _trim(raw, pc.start, pc.end)
        cue_text = raw[pc.start : cue.end]
        if kind in ("heading2", "heading3"):
            if _meaningful(raw, *content):
                drafts.append(
                    _Draft(
                        "heading",
                        content,
                        span,
                        level=2 if kind == "heading2" else 3,
                        cue_text=cue_text,
                    )
                )
        elif kind in ("listheader_check", "listheader_bullet"):
            hs, he = _trim(raw, *(cue.head or (cue.start, cue.end)))
            ltype = "checkListItem" if kind == "listheader_check" else "bulletListItem"
            checked = False if ltype == "checkListItem" else None
            fam = "check" if ltype == "checkListItem" else "bullet"
            items = _split_items(raw, cue.end, pc.end)
            bare = bool(_BARE_HEADER_RE.fullmatch(raw[hs:he]))
            if bare and len(items) == 1:
                # "待办：X" / "todo: X" is one item, not a section.
                s0, e0 = items[0]
                drafts.append(
                    _Draft(
                        ltype,
                        (s0, e0),
                        span,
                        checked=checked,
                        family=fam,
                        cue_text=cue_text,
                    )
                )
                continue
            drafts.append(
                _Draft(
                    "heading",
                    (hs, he),
                    _trim(raw, pc.start, cue.end),
                    level=3,
                    cue_text="",
                )
            )
            for s, e in items:
                drafts.append(
                    _Draft(ltype, (s, e), (s, e), checked=checked, family=fam)
                )
            if not items:
                # "Action items:" alone: the next short sentences are the items.
                list_mode = (ltype, checked, fam)
                list_budget = 8
        elif kind == "bullet":
            if _meaningful(raw, *content):
                drafts.append(
                    _Draft(
                        "bulletListItem",
                        content,
                        span,
                        family="bullet",
                        cue_text=cue_text,
                    )
                )
        elif kind in ("todo", "done"):
            if _meaningful(raw, *content):
                drafts.append(
                    _Draft(
                        "checkListItem",
                        content,
                        span,
                        checked=(kind == "done"),
                        family="check",
                        cue_text=cue_text,
                    )
                )
        elif kind in ("ord_strong", "ord_weak"):
            if _meaningful(raw, *content):
                drafts.append(
                    _Draft(
                        "numberedListItem",
                        content,
                        span,
                        family="ord",
                        run=cue.run,
                        cue_text=cue_text,
                    )
                )
    close_para()

    # A paragraph that introduces a list ends with a colon instead of a comma.
    for i, d in enumerate(drafts[:-1]):
        nxt = drafts[i + 1]
        if d.type == "paragraph" and nxt.type in (
            "bulletListItem",
            "numberedListItem",
            "checkListItem",
        ):
            tail = raw[d.content[0] : d.content[1]].rstrip()
            if tail.endswith((",", "，", ":", "：")):
                d.terminal = (
                    "："
                    if _dominant(raw[d.content[0] : d.content[1]]) == "zh"
                    or tail.endswith(("，", "："))
                    else ":"
                )
    return drafts


def _available(types: Optional[Sequence[str]]) -> set[str]:
    allowed = set(types) if types else set(BLOCK_TYPES)
    allowed.add("paragraph")
    return allowed


def _fit_type(block: dict[str, Any], allowed: set[str]) -> dict[str, Any]:
    t = block["type"]
    chain = {
        "heading": ["paragraph"],
        "checkListItem": ["bulletListItem", "paragraph"],
        "numberedListItem": ["bulletListItem", "paragraph"],
        "bulletListItem": ["paragraph"],
        "quote": ["paragraph"],
    }
    if t in allowed:
        return block
    for alt in chain.get(t, ["paragraph"]):
        if alt in allowed:
            block = {**block, "type": alt}
            break
    else:
        block = {**block, "type": "paragraph"}
    return normalize_block_fields(block)


def normalize_block_fields(block: dict[str, Any]) -> dict[str, Any]:
    out = {k: v for k, v in block.items() if v is not None}
    if out["type"] != "heading":
        out.pop("level", None)
    elif out.get("level") not in (2, 3):
        out["level"] = 2
    if out["type"] != "checkListItem":
        out.pop("checked", None)
    else:
        out["checked"] = bool(out.get("checked", False))
    return out


def normalize_heading_levels(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Headings are H2 or H3, and an H3 before the first H2 becomes an H2."""

    seen_h2 = False
    for b in blocks:
        if b["type"] != "heading":
            continue
        if b.get("level") not in (2, 3):
            b["level"] = 2
        if b["level"] == 3 and not seen_h2:
            b["level"] = 2
        if b["level"] == 2:
            seen_h2 = True
    return blocks


def _marker(block: dict[str, Any]) -> str:
    if block["type"] == "heading":
        return _MARKER[("heading", block.get("level", 2))]
    if block["type"] == "checkListItem" and block.get("checked"):
        return _MARKER["checked"]
    return _MARKER.get(block["type"], "")


def _span(raw: str, s: int, e: int) -> dict[str, Any]:
    s, e = _trim(raw, s, e)
    return {"start": s, "end": e, "rawText": raw[s:e]}


def format_heuristic(
    raw_transcript: str,
    *,
    language: str = "auto",
    available_block_types: Optional[Sequence[str]] = None,
    existing_note_context: Optional[str] = None,
    new_id: IdFactory = default_id,
) -> dict[str, Any]:
    """Format a transcript with deterministic bilingual rules. Never raises on text input."""

    t0 = time.perf_counter()
    raw = raw_transcript or ""
    allowed = _available(available_block_types)
    corrections: list[Correction] = []
    blocks: list[dict[str, Any]] = []
    if is_unpunctuated(raw):
        # Raw ASR text without punctuation: the rules below would see one sentence and
        # give one paragraph. Use the pause- and cue-driven port of the TS heuristic.
        spoken_blocks, corrections = structure_spoken(raw, new_id)
        blocks = [normalize_block_fields(b) for b in spoken_blocks]
    for d in [] if blocks else _structure(raw):
        role = {"heading": "heading", "paragraph": "paragraph", "quote": "quote"}.get(
            d.type, "item"
        )
        local: list[Correction] = []
        text = polish_text(
            raw[d.content[0] : d.content[1]], role, local, terminal=d.terminal
        )
        if not text:
            continue
        block = normalize_block_fields(
            {
                "id": new_id(),
                "type": d.type,
                "level": d.level,
                "checked": d.checked,
                "text": text,
                "sourceSpan": _span(raw, *d.span),
            }
        )
        corrections.extend(local)
        cue = d.cue_text
        fm = _LEAD_FILLER_RE.match(cue) if cue else None
        if fm and fm.group(0).strip(" ,，"):
            corrections.append(
                {"from": fm.group(0).strip(), "to": "", "kind": "filler"}
            )
            cue = cue[fm.end() :]
        if d.type != "paragraph":
            src = cue.strip() or block["sourceSpan"]["rawText"][:32]
            corrections.append({"from": src, "to": _marker(block), "kind": "structure"})
        blocks.append(block)
    blocks = normalize_heading_levels([_fit_type(b, allowed) for b in blocks])
    title = blocks[0]["text"] if blocks and blocks[0]["type"] == "heading" else None
    result: dict[str, Any] = {
        "formattedBlocks": blocks,
        "corrections": corrections,
        "detectedLanguages": detect_languages(raw)["detectedLanguages"],
        "mode": "heuristic",
        "inferenceMs": int(round((time.perf_counter() - t0) * 1000)),
        "model": HEURISTIC_MODEL,
    }
    if title:
        result["summaryTitle"] = title
    return result


# --------------------------------------------------------------------------------------
# Local LLM formatter (mlx-lm)
# --------------------------------------------------------------------------------------

_KIND_MAP: dict[str, tuple[str, Optional[int], Optional[bool]]] = {
    "h2": ("heading", 2, None),
    "h3": ("heading", 3, None),
    "h1": ("heading", 2, None),
    "heading": ("heading", 2, None),
    "p": ("paragraph", None, None),
    "paragraph": ("paragraph", None, None),
    "ul": ("bulletListItem", None, None),
    "bullet": ("bulletListItem", None, None),
    "bulletlistitem": ("bulletListItem", None, None),
    "ol": ("numberedListItem", None, None),
    "numbered": ("numberedListItem", None, None),
    "numberedlistitem": ("numberedListItem", None, None),
    "todo": ("checkListItem", None, False),
    "checklistitem": ("checkListItem", None, False),
    "done": ("checkListItem", None, True),
    "quote": ("quote", None, None),
}
_KIND_CODES = {
    "heading": ("h2", "h3"),
    "paragraph": ("p",),
    "bulletListItem": ("ul",),
    "numberedListItem": ("ol",),
    "checkListItem": ("todo", "done"),
    "quote": ("quote",),
}

SYSTEM_PROMPT = """You turn a raw speech transcript into a clean, structured note. The transcript can be English, Chinese (中文), or both mixed inside one sentence (code-switching).

Rules:
1. Keep every word that carries meaning: facts, names, numbers, subjects (我们, we), nouns at the end of a phrase ("voice mode设计" keeps 设计), and claims. Never add information, never summarize, never answer questions in the transcript.
2. Keep each phrase in the language it was spoken. Never translate Chinese into English or English into Chinese. English words inside Chinese sentences stay English, in place ("design lead" never becomes "设计 lead").
3. Delete only spoken fillers, false starts and stutters: um, uh, er, you know, 嗯, 呃, 额, 就是说, and 那个 when it is a filler (那个今天…, 另外那个 design lead → 另外 design lead). Delete spoken commands. Nothing else.
4. Fix punctuation and capitalization. Chinese sentences use full-width punctuation (，。？！：); English sentences use half-width. Put one space between Chinese characters and English words.
5. Fix obvious speech-recognition slips (get hub -> GitHub, 代办 -> 待办) only when certain.
6. Use only these block kinds: {kinds}.
   h2 = the note's topic, h3 = a section inside it. Short phrase, no final period.
   p = paragraph of one or more full sentences.
   ul = one bullet item. ol = one numbered item: when the speaker enumerates (first/second/finally, 第一/第二, 首先/其次/最后), give each enumerated part its own ol block, even inside one sentence. The list numbers the items, so an ol text never starts with the spoken ordinal (第一，/第二，/首先/First,/Second,/Step one).
   todo = one action item or task. "Action items: A, B, and C" gives three todo blocks. done = a task the speaker says is finished.
   quote = words the speaker attributes to someone (原话是 …, X said …, quote … end quote) or calls the key takeaway. The lead-in (原话是：, he said:) ends the paragraph before the quote.
   Headings come only from the speaker:
   - The speaker names the topic of the note ("今天过一下 X", "关于 X 的周会纪要", "notes on X", "this is the X review", "title X"): X is the h2.
   - The speaker announces a section ("首先是 X 方面", "接下来有三件事", "next topic is X", "key takeaways", "下一步"): that phrase is an h3, and the words after it go in the following blocks.
   - A sentence with its own subject and verb that states a fact is never a heading.
   - Never invent a heading. When the speaker names no topic or section (a short clip of plain sentences), use no heading at all and "title":"".
   Spoken commands such as "new paragraph", "bullet point", "action item", "quote ... end quote", "换行", "待办" are instructions: apply them and drop the command words.
7. After the transcript there can be a read-only Reference from the note the transcript goes into (terms only). Use it only for term spelling. Never copy or repeat anything from it: every block comes from the transcript alone, structured as if the note were empty.
8. Reply with compact JSON only, no markdown fences, no comments:
{{"title":"<short title the speaker said, or empty>","blocks":[["<kind>","<text>"],...]}}"""

_FEW_SHOT: list[tuple[str, str]] = [
    (
        "嗯，关于 voice mode 的周会纪要。我们今天聊两件事，首先是 latency，我们要压到一秒以内，其次是 accuracy，那个那个中英混合要准。我们下周要 demo 给 design team。代办，Phil 周五之前 ship beta。",
        '{"title":"关于 voice mode 的周会纪要","blocks":[["h2","关于 voice mode 的周会纪要"],["p","我们今天聊两件事："],["ol","latency，我们要压到一秒以内"],["ol","accuracy，中英混合要准"],["p","我们下周要 demo 给 design team。"],["todo","Phil 周五之前 ship beta"]]}',
    ),
    (
        "um so design review for the onboarding flow. we agreed the empty state is too busy. bullet point remove the second illustration. bullet point shorten the headline. action items, sarah updates the figma file by monday and joe books the user tests. quote less is more end quote.",
        '{"title":"Design review for the onboarding flow","blocks":[["h2","Design review for the onboarding flow"],["p","We agreed the empty state is too busy."],["ul","Remove the second illustration"],["ul","Shorten the headline"],["todo","Sarah updates the Figma file by Monday"],["todo","Joe books the user tests"],["quote","Less is more."]]}',
    ),
    (
        "呃 今天过一下 agent console 的首页改版 主要是让新用户三分钟内建好第一个 agent 首先是性能方面 冷启动要压到两秒以内 然后那个 PM 上周说了一句话我很认同 原话是 every extra step loses a user 所以接下来有两件事 第一 把 template gallery 放到首页 第二 就是说简化 API key 的配置 待办 周五前出 Figma 稿",
        '{"title":"Agent console 的首页改版","blocks":[["h2","Agent console 的首页改版"],["p","主要是让新用户三分钟内建好第一个 agent。"],["h3","性能方面"],["p","冷启动要压到两秒以内。然后 PM 上周说了一句话我很认同，原话是："],["quote","Every extra step loses a user."],["h3","接下来有两件事"],["ol","把 template gallery 放到首页"],["ol","简化 API key 的配置"],["todo","周五前出 Figma 稿"]]}',
    ),
    (
        "uh we moved the launch to march because the legal review is not done yet sarah will update the timeline today",
        '{"title":"","blocks":[["p","We moved the launch to March because the legal review is not done yet."],["p","Sarah will update the timeline today."]]}',
    ),
    (
        "我们把发布推到了三月 因为法务审核还没做完 Sarah 今天会更新时间线",
        '{"title":"","blocks":[["p","我们把发布推到了三月，因为法务审核还没做完。"],["p","Sarah 今天会更新时间线。"]]}',
    ),
]


class LlmOutputError(ValueError):
    pass


def build_messages(
    raw: str, *, allowed: set[str], existing_note_context: Optional[str] = None
) -> list[dict[str, str]]:
    kinds = ", ".join(
        code for t in BLOCK_TYPES if t in allowed for code in _KIND_CODES[t]
    )
    messages = [{"role": "system", "content": SYSTEM_PROMPT.format(kinds=kinds)}]
    for user, assistant in _FEW_SHOT:
        messages.append({"role": "user", "content": f"Transcript:\n<<<\n{user}\n>>>"})
        messages.append({"role": "assistant", "content": assistant})
    # One fixed example teaches the reference format, so it stays in the cached prefix.
    messages.append({"role": "user", "content": user_message(_REFERENCE_SHOT[0], _REFERENCE_SHOT[1])})
    messages.append({"role": "assistant", "content": _REFERENCE_SHOT[2]})
    messages.append({"role": "user", "content": user_message(raw, compact_note_context(existing_note_context))})
    return messages


REFERENCE_PREAMBLE = (
    "Reference (read-only, from the note this transcript goes into): use it only to spell these terms the same way. "
    "It is not part of the transcript. Never copy or repeat it, and format the whole transcript as if the note were empty."
)
# A second take in a non-empty note: the reference never changes the blocks.
_REFERENCE_SHOT = (
    "ok so notes from the pricing sync we agreed the free tier stays first we raise the team plan to twelve dollars "
    "second we add annual billing action items todo update the pricing page",
    "Terms used in the note: SSO, API, Q3",
    '{"title":"Pricing sync","blocks":[["h2","Pricing sync"],["p","We agreed the free tier stays."],'
    '["ol","We raise the team plan to twelve dollars"],["ol","We add annual billing"],["h3","Action items"],'
    '["todo","Update the pricing page"]]}',
)


def user_message(raw: str, reference: str = "") -> str:
    """The transcript first, exactly as in the examples; the optional reference after it."""

    text = f"Transcript:\n<<<\n{raw}\n>>>"
    return f"{text}\n\n{REFERENCE_PREAMBLE}\n{reference}" if reference else text


_CONTEXT_TERM_RE = re.compile(
    r"(?<![A-Za-z0-9])[A-Za-z][A-Za-z0-9+#.\-]*[A-Za-z0-9+#]|(?<![A-Za-z0-9])[A-Z]{2,}(?![A-Za-z0-9])"
)
CONTEXT_MAX_CHARS = 320


def compact_note_context(
    note: Optional[str], *, max_chars: int = CONTEXT_MAX_CHARS
) -> str:
    """Reduce the existing note to its distinctive terms (BlockNote, ASR, qwen3).

    A small model given the note's sentences copies them into its reply (the second take
    in a non-empty note came back as the whole note plus the new take). Terms carry the
    note's spelling without any sentence or heading the model could repeat or skip.
    """

    if not note or not note.strip():
        return ""
    terms: list[str] = []
    seen: set[str] = set()
    for m in _CONTEXT_TERM_RE.finditer(note):
        term = m.group(0).rstrip(".-")
        # Distinctive spellings only: inner capitals (BlockNote), all caps (ASR) or letters with digits (qwen3).
        if len(term) < 2 or not (
            re.search(r"[A-Z]", term[1:]) or re.search(r"\d", term) or term.isupper()
        ):
            continue
        if term.lower() in seen:
            continue
        seen.add(term.lower())
        terms.append(term)
    # Headings are not passed: given the note's headings, the model skips a new take's
    # title and sections as already written.
    text = ("Terms used in the note: " + ", ".join(terms[:16])) if terms else ""
    if len(text) > max_chars:
        text = text[:max_chars].rsplit(" ", 1)[0].rstrip(",|: ")
    return text


def _bigrams(text: str) -> set[tuple[str, str]]:
    units = [u for u, _, _ in _units(text) if u not in _FILLER_UNITS]
    if len(units) == 1:
        return {(units[0], "")}
    return set(zip(units, units[1:]))


def strip_context_echo(
    raw: str,
    blocks: list[tuple[str, Optional[int], Optional[bool], str]],
    context: Optional[str],
) -> tuple[list[tuple[str, Optional[int], Optional[bool], str]], int]:
    """Drop model blocks copied from ``existingNoteContext`` instead of the transcript.

    A block is an echo when most of its word pairs occur in the note but not in the
    transcript. Returns the kept blocks and how many were dropped.
    """

    if not context or not context.strip():
        return blocks, 0
    raw_pairs, ctx_pairs = _bigrams(raw), _bigrams(context)
    kept: list[tuple[str, Optional[int], Optional[bool], str]] = []
    dropped = 0
    for block in blocks:
        pairs = _bigrams(block[3])
        if pairs:
            from_raw = len(pairs & raw_pairs) / len(pairs)
            from_ctx = len((pairs & ctx_pairs) - raw_pairs) / len(pairs)
            if from_raw < 0.5 and from_ctx >= 0.5:
                dropped += 1
                continue
        kept.append(block)
    return kept, dropped


_PACKED_END_RE = re.compile(
    r"(?:end\s*quote|unquote|close\s*quote|引用结束|结束引用)[.。]?", re.I
)


def parse_llm_output(
    text: str,
) -> tuple[str, list[tuple[str, Optional[int], Optional[bool], str]]]:
    """Parse the model's compact JSON. Raises ``LlmOutputError`` when it is unusable."""

    s = (text or "").strip()
    s = re.sub(r"^```(?:json)?\s*|\s*```$", "", s, flags=re.I).strip()
    start, end = s.find("{"), s.rfind("}")
    if start < 0 or end <= start:
        raise LlmOutputError("no JSON object in the reply")
    try:
        data = json.loads(s[start : end + 1])
    except json.JSONDecodeError as exc:
        raise LlmOutputError(f"invalid JSON: {exc.msg} at char {exc.pos}") from exc
    if not isinstance(data, dict):
        raise LlmOutputError("reply is not a JSON object")
    raw_blocks = data.get("blocks", data.get("formattedBlocks"))
    if not isinstance(raw_blocks, list) or not raw_blocks:
        raise LlmOutputError("blocks must be a non-empty list")
    blocks: list[tuple[str, Optional[int], Optional[bool], str]] = []
    for item in raw_blocks:
        if (
            isinstance(item, (list, tuple))
            and len(item) >= 3
            and all(isinstance(x, str) for x in item)
        ):
            # A small model sometimes packs several texts in one block:
            # ["p", "…原话是：", "<quote>"] or ["p", "One reviewer said:", "quote", "<words>", "end quote"].
            kind_now = item[0].strip().lower()
            if kind_now not in _KIND_MAP:
                raise LlmOutputError(f"unknown block kind {item[0]!r}")
            for part in item[1:]:
                piece = part.strip()
                if not piece or _PACKED_END_RE.fullmatch(piece):
                    continue
                if piece.lower() in _KIND_MAP and len(piece) <= 16:
                    kind_now = piece.lower()
                    continue
                mapped = _KIND_MAP[kind_now]
                blocks.append((mapped[0], mapped[1], mapped[2], piece))
                # Text after a paragraph lead-in ("原话是：") is the quote.
                if (
                    mapped[0] == "paragraph"
                    and re.search(r"[:：]$", piece)
                    and "quote" in _KIND_MAP
                ):
                    kind_now = "quote"
            continue
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            kind, txt = item[0], item[1]
        elif isinstance(item, dict):
            kind = item.get("kind") or item.get("type") or item.get("t")
            txt = item.get("text") or item.get("x")
            if kind == "heading" and item.get("level") == 3:
                kind = "h3"
            if kind in ("checkListItem", "todo") and item.get("checked"):
                kind = "done"
        else:
            raise LlmOutputError(f"block is not [kind, text]: {item!r}"[:200])
        if not isinstance(kind, str) or not isinstance(txt, str):
            raise LlmOutputError("block kind and text must be strings")
        mapped = _KIND_MAP.get(kind.strip().lower())
        if mapped is None:
            raise LlmOutputError(f"unknown block kind {kind!r}")
        if txt.strip():
            blocks.append((mapped[0], mapped[1], mapped[2], txt.strip()))
    if not blocks:
        raise LlmOutputError("all blocks are empty")
    raw_title = data.get("title")
    title = raw_title.strip() if isinstance(raw_title, str) else ""
    return title, blocks


_UNIT_RE = re.compile(rf"[A-Za-z]+(?:['’][A-Za-z]+)*|\d+(?:[.,:]\d+)*|[{HAN}]")
_FILLER_UNITS = {
    "um",
    "umm",
    "uh",
    "uhh",
    "uhm",
    "er",
    "erm",
    "ah",
    "hmm",
    "mm",
    "嗯",
    "呃",
}


def _units(text: str) -> list[tuple[str, int, int]]:
    return [(m.group(0).lower(), m.start(), m.end()) for m in _UNIT_RE.finditer(text)]


def check_fidelity(raw: str, texts: Sequence[str]) -> tuple[float, float]:
    """Return (precision, recall) of output content units against the transcript.

    Low precision means the model added or translated content; low recall means it
    dropped content. Compared as lowercase Latin words, numbers and Han characters.
    """

    from collections import Counter

    raw_c = Counter(u for u, _, _ in _units(raw) if u not in _FILLER_UNITS)
    out_c = Counter(u for t in texts for u, _, _ in _units(t))
    if not out_c or not raw_c:
        return (1.0 if not out_c else 0.0), (1.0 if not raw_c else 0.0)
    common = sum((raw_c & out_c).values())
    return common / sum(out_c.values()), common / sum(raw_c.values())


def align_spans(raw: str, texts: Sequence[str]) -> list[Optional[dict[str, Any]]]:
    """Map each output block back to the transcript range it came from."""

    raw_u = _units(raw)
    out_u: list[tuple[str, int]] = []
    for bi, t in enumerate(texts):
        out_u.extend((u, bi) for u, _, _ in _units(t))
    lo: list[Optional[int]] = [None] * len(texts)
    hi: list[Optional[int]] = [None] * len(texts)
    sm = SequenceMatcher(
        None, [u for u, _, _ in raw_u], [u for u, _ in out_u], autojunk=False
    )
    for a, b, size in sm.get_matching_blocks():
        for k in range(size):
            _, rs, re_ = raw_u[a + k]
            bi = out_u[b + k][1]
            cur_lo, cur_hi = lo[bi], hi[bi]
            lo[bi] = rs if cur_lo is None else min(cur_lo, rs)
            hi[bi] = re_ if cur_hi is None else max(cur_hi, re_)
    spans: list[Optional[dict[str, Any]]] = []
    for s, e in zip(lo, hi):
        if s is None or e is None:
            spans.append(None)
            continue
        while e < len(raw) and raw[e] in _TERMINATORS + _CLOSERS + "，,；;：:":
            e += 1
        spans.append(_span(raw, s, e))
    return spans


_DIFF_RE = re.compile(
    rf"[A-Za-z0-9]+(?:['’.\-][A-Za-z0-9]+)*|[{HAN}]|[^\sA-Za-z0-9{HAN}]"
)
# Spoken fillers only. Content words ("today", 今天过一下) and cues (首先是) are never fillers.
_FILLER_PHRASES = {
    "um",
    "umm",
    "uh",
    "uhh",
    "uhm",
    "er",
    "erm",
    "ah",
    "hmm",
    "mm",
    "you know",
    "i mean",
    "like",
    "okay",
    "ok",
    "so",
    "well",
    "嗯",
    "呃",
    "额",
    "啊",
    "那个",
    "就是说",
    "然后呢",
}
_FILLER_MAX_TOKENS = 3


_SPOKEN_COMMAND_RE = re.compile(
    r"(?:(?:new|next)\s+(?:paragraph|line)|(?:next\s+)?bullet(?:\s+point)?|action\s+items?|to\s*-?\s*do|"
    r"(?:sub)?heading(?:\s+(?:one|two|three))?|title|quote|end\s+quote|unquote|first(?:ly)?|second(?:ly)?|"
    r"third(?:ly)?|finally|lastly|done|step\s+(?:one|two|three|four|five|\d+)|[待代]办(?:事项)?|行动项|小标题|标题|换行|"
    r"另起一段|引用(?:结束)?|首先(?:是)?|其次(?:是)?|最后(?:是)?|然后(?:是)?|"
    r"第[一二三四五六七八九十\d]+(?:个|点|条|步)?(?:是)?)",
    re.I,
)


def _filler_at(tokens: Sequence[str], k: int, end: int) -> int:
    """Length in tokens of the spoken filler starting at ``tokens[k]`` (0 when there is none)."""

    for size in range(min(_FILLER_MAX_TOKENS, end - k), 0, -1):
        part = tokens[k : k + size]
        if any(not re.match(rf"[A-Za-z0-9{HAN}]", t) for t in part):
            continue
        phrase = (
            "".join(part) if all(_HAN_RE.match(t) for t in part) else " ".join(part)
        )
        if phrase.lower() in _FILLER_PHRASES:
            return size
    return 0


def diff_corrections(raw: str, texts: Sequence[str]) -> list[Correction]:
    """Describe the edits between the transcript and the formatted text.

    Kinds: ``filler`` only for spoken fillers and stutters (um, uh, like, you know, 那个,
    嗯, 呃, 就是说, 然后呢); ``structure`` for removed cue words and title lead-ins
    (首先是, step one, 今天过一下, quick notes from the); ``punctuation`` for marks;
    ``spelling`` only when the note writes a different word in place of a spoken one.
    """

    a = _DIFF_RE.findall(raw)
    b = _DIFF_RE.findall("\n".join(texts))
    is_punct = lambda toks: all(not re.match(rf"[A-Za-z0-9{HAN}]", t) for t in toks)  # noqa: E731
    out: list[Correction] = []

    def join(toks: Sequence[str]) -> str:
        s = ""
        for t in toks:
            if s and re.match(r"[A-Za-z0-9]", t) and re.search(r"[A-Za-z0-9]$", s):
                s += " "
            s += t
        return s

    def removed(i1: int, i2: int) -> tuple[list[list[str]], list[Correction]]:
        """Fillers and stutters in ``a[i1:i2]`` as corrections, and the other words in runs."""

        fillers: list[Correction] = []
        runs: list[list[str]] = []
        run: list[str] = []
        k = i1
        while k < i2:
            tok = a[k]
            if is_punct([tok]):
                k += 1
                continue
            size = _filler_at(a, k, i2)
            low = tok.lower()
            stutter = re.match(r"[A-Za-z]", tok) and (
                (k + 1 < len(a) and a[k + 1].lower() == low)
                or (k > 0 and a[k - 1].lower() == low)
            )
            if size or stutter:
                if run:
                    runs.append(run)
                    run = []
                size = size or 1
                fillers.append(
                    {"from": join(a[k : k + size]), "to": "", "kind": "filler"}
                )
                k += size
                continue
            run.append(tok)
            k += 1
        if run:
            runs.append(run)
        return runs, fillers

    def structure(runs: list[list[str]]) -> None:
        for run in runs:
            phrase = join(run)
            # A spoken command alone is counted once per block as that block's structure edit.
            if not _SPOKEN_COMMAND_RE.fullmatch(phrase.lower()):
                out.append({"from": phrase, "to": "", "kind": "structure"})

    sm = SequenceMatcher(
        None, [t.lower() for t in a], [t.lower() for t in b], autojunk=False
    )
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                if a[i1 + k] != b[j1 + k]:
                    out.append({"from": a[i1 + k], "to": b[j1 + k], "kind": "spelling"})
            continue
        src, dst = a[i1:i2], b[j1:j2]
        if tag == "insert":
            out.append(
                {
                    "from": "",
                    "to": join(dst),
                    "kind": "punctuation" if is_punct(dst) else "spelling",
                }
            )
            continue
        if is_punct(src):
            if tag == "delete" or is_punct(dst):
                out.append(
                    {
                        "from": join(src),
                        "to": join(dst) if tag == "replace" else "",
                        "kind": "punctuation",
                    }
                )
            else:
                out.append({"from": join(src), "to": join(dst), "kind": "spelling"})
            continue
        runs, fillers = removed(i1, i2)
        out.extend(fillers)
        src_marks = join([t for t in src if is_punct([t])])
        dst_marks = join([t for t in dst if is_punct([t])])
        dst_words = [t for t in dst if not is_punct([t])]
        if tag == "delete" or not dst_words:
            # "首先是 → 。", "所以 → .": the cue went away and maybe a mark took its place.
            structure(runs)
            if tag == "replace" and dst_marks != src_marks:
                out.append({"from": src_marks, "to": dst_marks, "kind": "punctuation"})
            continue
        if not runs:
            # Only fillers went away; the words in their place are new.
            out.append({"from": "", "to": join(dst_words), "kind": "spelling"})
            continue
        out.append(
            {
                "from": join([t for r in runs for t in r]),
                "to": join(dst_words),
                "kind": "spelling",
            }
        )
    # CJK-Latin spacing added by the formatter.
    joined_out = "\n".join(texts)
    for m in re.finditer(
        rf"(?<=[{HAN}]) (?=[A-Za-z])|(?<=[A-Za-z0-9]) (?=[{HAN}])", joined_out
    ):
        left = joined_out[max(0, m.start() - 1)]
        right = joined_out[m.end()] if m.end() < len(joined_out) else ""
        if (left + right) in raw:
            out.append(
                {"from": left + right, "to": f"{left} {right}", "kind": "spacing"}
            )
    return out[:400]


_PRESENTATIONAL_UNITS = {
    "so",
    "this",
    "is",
    "the",
    "it",
    "s",
    "here",
    "these",
    "are",
    "okay",
    "ok",
    "um",
    "uh",
    "a",
    "an",
    "today",
    "today's",
    "it's",
    "here's",
    "this's",
    "our",
    "well",
    "and",
    "这",
    "是",
    "次",
    "今",
    "天",
    "以",
    "下",
    "面",
    "嗯",
    "呃",
    "那",
    "个",
    # Topic and section announcements: "今天过一下 X", "首先是 X", "所以接下来…", "let's go over X".
    "过",
    "一",
    "聊",
    "讲",
    "说",
    "看",
    "首",
    "先",
    "其",
    "所",
    "关",
    "于",
    "接",
    "来",
    "let",
    "let's",
    "lets",
    "go",
    "over",
    "talk",
    "about",
    "first",
    "next",
    "now",
    "quick",
    "notes",
    "from",
    "on",
}
_SENTENCE_STOP = ".!?。！？\n;；"


def _is_contiguous_title(sentence: str, heading: str) -> bool:
    sent = [u for u, _, _ in _units(sentence)]
    head = [u for u, _, _ in _units(heading)]
    if not head or len(head) > len(sent):
        return False
    for i in range(len(sent) - len(head) + 1):
        if sent[i : i + len(head)] == head:
            prefix, suffix = sent[:i], sent[i + len(head) :]
            return all(u in _PRESENTATIONAL_UNITS for u in prefix) and not suffix
    return False


def _heading_is_supported(
    raw: str, block: dict[str, Any], floor: int = 0
) -> tuple[bool, int]:
    """A model heading must be a title the speaker said, not a rewritten sentence.

    ``floor`` is where the previous block's source ends: unpunctuated speech has no
    sentence stops, so the heading's own sentence starts there at the earliest.
    """

    span = block.get("sourceSpan")
    if not span:
        return True, 0
    k = span["start"]
    while k > floor and raw[k - 1] not in _SENTENCE_STOP:
        k -= 1
    sentence = raw[k : span["end"]]
    if any(
        c.kind.startswith(("heading", "listheader"))
        for c in _find_cues(sentence.strip())
    ):
        return True, k
    if _looks_like_title(sentence) or _is_contiguous_title(sentence, block["text"]):
        return True, k
    return False, k


_LLM_LEAD_FILLER_RE = re.compile(
    r"^(?:(?:那个|嗯+|呃+|额|就是说|然后呢|u+h+m*|u+m+|e+r+m*|h+m+)(?![A-Za-z])[\s,，、…]*)+",
    re.I,
)
# 那个 as a clause-initial filler: after punctuation or a connective (另外那个 design lead).
_LLM_CLAUSE_NAGE_RE = re.compile(
    r"(?:(?<=[，,。.！!？?；;：:])|(?<=另外|然后|还有|所以|但是|而且))[ \t]*那个[ \t]*[,，]?[ \t]*(?=\S)"
)
_LLM_JIUSHISHUO_RE = re.compile(r"[ \t]*就是说[ \t]*[,，]?[ \t]*")
_SPOKEN_ORDINAL_RE = re.compile(
    r"^\s*(?:(?:and\s+)?(?:first(?:ly)?|second(?:ly)?|third(?:ly)?|fourth(?:ly)?|fifth(?:ly)?|sixth|seventh|eighth|ninth|tenth|"
    r"finally|lastly|step\s+" + _EN_NUM + r"|number\s+" + _EN_NUM + r")(?![A-Za-z])"
    r"|第\s*"
    + _ZH_NUM
    + r"\s*(?:点|条|步|项|个|件)?(?:是|就是)?|首先(?:是|就是)?|其次(?:是|就是)?|再次|最后(?:是|就是)?"
    r"|[一二三四五六七八九十]是|\(?\d{1,2}[.)、](?!\d))\s*[,，、:：.]?\s*",
    re.I,
)
_QUOTE_LEAD_RE = re.compile(
    r"^(?P<lead>.*?(?:原话是|原话|原文是|他说的是|她说的是|quote)\s*[:：,，]?)\s*(?P<quote>[^:：]+?)\s*$",
    re.I | re.S,
)
# "One reviewer said: I trust …" — reported speech in the first person, as in the TS heuristic.
_QUOTE_LEAD_EN_RE = re.compile(
    r"^(?P<lead>(?:[^.!?]*[.!?]\s+)?(?P<speaker>[^.!?:]*?)\b(?:said|says|told (?:us|me|them|everyone))\s*[:,]?)\s+"
    r"(?P<quote>[\"“]?(?:i|i'm|i’m|i've|i’ve|i'd|i’d|i'll|i’ll|my|me)(?![A-Za-z'’-]).+?)\s*$",
    re.I | re.S,
)
# "and like the transcript": the filler "like" after a conjunction (TS removeFillers).
_LLM_LIKE_RE = re.compile(
    r"(?P<conj>\b(?:and|but|or))\s+like\s*,?\s+(?=(?:the|a|an|this|that|these|those|we|i|you|they|it|there|really|super|totally|just)(?![A-Za-z]))",
    re.I,
)


def clean_llm_block_text(text: str, block_type: str) -> str:
    """Remove spoken fillers the model kept, and the spoken ordinal of a numbered item.

    Runs before ``polish_text``, which then fixes spacing, punctuation and casing.
    """

    out = _LLM_LEAD_FILLER_RE.sub("", text.strip())
    out = _LLM_CLAUSE_NAGE_RE.sub(" ", out)
    out = _LLM_JIUSHISHUO_RE.sub("", out)
    out = _LLM_LIKE_RE.sub(lambda m: m.group("conj") + " ", out)
    out = _LLM_LEAD_FILLER_RE.sub("", out.strip())
    if block_type == "numberedListItem":
        stripped = _SPOKEN_ORDINAL_RE.sub("", out, count=1).strip()
        if _units(stripped):
            out = stripped
    return out.strip() or text.strip()


def _split_spoken_quote(text: str) -> Optional[tuple[str, str]]:
    """Split "…原话是：<words>" in one paragraph into the lead-in and a quote block."""

    m = _QUOTE_LEAD_RE.match(text)
    if not m:
        m = _QUOTE_LEAD_EN_RE.match(text)
        # "I said I would …" is the speaker's own sentence, not a quote.
        if not m or re.search(r"(?:^|\s)i\s*$", m.group("speaker"), re.I):
            return None
    quote = re.sub(r"^[\"“「『']+|[\"”」』']+$", "", m.group("quote").strip()).strip()
    if len(_units(quote)) < 4:
        return None
    lead = re.sub(r"[\s,，:：]+$", "", m.group("lead")).strip()
    if not _units(lead):
        return None
    lead_zh = bool(_HAN_RE.search(lead[-1:])) or lead.endswith(
        ("原话是", "原话", "原文是")
    )
    lead_text = lead + ("：" if lead_zh else ":")
    quote_text = polish_text(quote, "quote", [])
    return (lead_text, quote_text) if quote_text else None


_GAP_FILLER_RE = re.compile(
    r"那个|这个|就是说|然后呢|就是|嗯+|呃+|额|啊|(?<![A-Za-z])(?:u+h+m*|u+m+|e+r+m*|h+m+|you know|i mean|like|so|okay|ok|well)(?![A-Za-z])",
    re.I,
)
_GAP_ORDINAL_RE = re.compile(
    r"(?<![A-Za-z])(?:step|number|item|point)\s+"
    + _EN_NUM
    + r"(?![A-Za-z])|第\s*"
    + _ZH_NUM
    + r"\s*(?:个|件|项|点|条|步)?(?:是|就是)?",
    re.I,
)
_GAP_CONNECTIVE_RE = re.compile(
    r"还有|另外|然后|所以|以及|并且|而且|(?<![A-Za-z])(?:and|also|then|plus|next)(?![A-Za-z])",
    re.I,
)
_GAP_PRESENTATIONAL_RE = re.compile(
    r"今天|我们|咱们|来|先|过一下|聊一下|讲一下|说一下|看一下|记录一下|讨论一下|(?<![A-Za-z])(?:today|let'?s|we(?:'ll)?|go\s+over|talk\s+about|quick\s+notes\s+(?:from|on)|this\s+is(?:\s+the)?)(?![A-Za-z])",
    re.I,
)


def _content_units(text: str, *, before_heading: bool = False) -> list[str]:
    """Units that carry meaning: fillers, spoken commands and connectives removed."""

    t = _SPOKEN_COMMAND_RE.sub(
        " ", _GAP_ORDINAL_RE.sub(" ", _GAP_FILLER_RE.sub(" ", text))
    )
    t = _GAP_CONNECTIVE_RE.sub(" ", t)
    if before_heading:
        t = _GAP_PRESENTATIONAL_RE.sub(" ", t)
    return [u for u, _, _ in _units(t) if u not in _FILLER_UNITS]


def _repolish(source: str, block_type: str, *, terminal: Optional[str] = None) -> str:
    """Polish a transcript slice for a block. A pause between Chinese phrases becomes a comma."""

    role = {"heading": "heading", "paragraph": "paragraph", "quote": "quote"}.get(
        block_type, "item"
    )
    text = clean_llm_block_text(source, block_type)
    if role != "heading":
        text = re.sub(rf"(?<=[{HAN}])[ \t]+(?=[{HAN}])", "，", text.strip())
    return polish_text(text, role, [], terminal=terminal)


def restore_dropped_content(
    raw: str, blocks: list[dict[str, Any]], new_id: IdFactory
) -> list[dict[str, Any]]:
    """Put back transcript words the model dropped.

    1. A block that lost content words from its own source range (``voice mode设计`` ->
       ``voice mode``) is re-polished from the transcript.
    2. Transcript content between two blocks that no block kept becomes a paragraph
       in place. Fillers, spoken commands, connectives and the "today we go over" lead-in
       of a heading are not content.
    """

    from collections import Counter

    def colon_of(text: str) -> Optional[str]:
        return (
            ("：" if _HAN_RE.search(text) else ":")
            if re.search(r"[:：]$", text)
            else None
        )

    spans = [b.get("sourceSpan") for b in blocks]
    out: list[dict[str, Any]] = []
    for index, b in enumerate(blocks):
        b = dict(b)
        span = spans[index]
        if span:
            own = raw[span["start"] : span["end"]]
            have = Counter(u for u, _, _ in _units(b["text"]))
            missing = Counter(_content_units(own)) - have
            prev_end = next((sp["end"] for sp in reversed(spans[:index]) if sp), 0)
            next_start = next(
                (sp["start"] for sp in spans[index + 1 :] if sp), len(raw)
            )
            lo, hi = min(prev_end, span["start"]), max(next_start, span["end"])
            region = raw[lo:hi]
            invented = have - Counter(u for u, _, _ in _units(region))
            if invented and lo <= span["start"] and hi >= span["end"]:
                # A word the speaker never said here (a translation such as design -> 设计):
                # rebuild the block from everything the speaker said between its neighbours.
                def strip_commands(piece: str) -> str:
                    return _SPOKEN_COMMAND_RE.sub(" ", _GAP_ORDINAL_RE.sub(" ", piece))

                source = f"{strip_commands(raw[lo : span['start']])} {own} {strip_commands(raw[span['end'] : hi])}"
                text = _repolish(
                    re.sub(r"\s+", " ", source).strip(" ,，、"),
                    b["type"],
                    terminal=colon_of(b["text"]),
                )
                if text:
                    b["text"] = text
                    b["sourceSpan"] = _span(raw, lo, hi)
            elif sum(missing.values()) >= 2:
                # Content words dropped inside the block's own range ("voice mode设计" -> "voice mode").
                text = _repolish(own, b["type"], terminal=colon_of(b["text"]))
                if text:
                    b["text"] = text
        out.append(b)

    def gap_block(
        s: int, e: int, nxt: Optional[dict[str, Any]]
    ) -> Optional[dict[str, Any]]:
        if e <= s:
            return None
        piece = raw[s:e]
        if (
            len(
                _content_units(
                    piece, before_heading=bool(nxt and nxt["type"] == "heading")
                )
            )
            < 2
        ):
            return None
        lead = _SPOKEN_COMMAND_RE.sub(" ", _GAP_ORDINAL_RE.sub(" ", piece))
        lead = re.sub(r"\s+", " ", lead).strip(" ,，、")
        list_next = bool(
            nxt
            and nxt["type"] in ("numberedListItem", "bulletListItem", "checkListItem")
        )
        terminal = ("：" if _HAN_RE.search(lead) else ":") if list_next else None
        text = _repolish(lead, "paragraph", terminal=terminal)
        return {"id": new_id(), "type": "paragraph", "text": text} if text else None

    def attach_tail(prev: Optional[dict[str, Any]], s: int, e: int) -> int:
        """Words glued to the end of the previous block's source ("voice mode设计") belong to it."""

        span = prev.get("sourceSpan") if prev else None
        if not prev or not span or span["end"] != s or s >= e:
            return s
        m = re.match(r"[^\s,，。.!！?？;；:：、]+", raw[s:e])
        if not m or not _content_units(m.group(0)):
            return s
        end = s + m.end()
        text = _repolish(raw[span["start"] : end], prev["type"])
        if text:
            prev["text"] = text
            prev["sourceSpan"] = _span(raw, span["start"], end)
        return end

    result: list[dict[str, Any]] = []
    cursor = 0
    for b in out:
        span = b.get("sourceSpan")
        if span and span["start"] >= cursor:
            prev = next((r for r in reversed(result) if r.get("sourceSpan")), None)
            cursor = attach_tail(prev, cursor, span["start"])
            filled = gap_block(cursor, span["start"], b)
            if filled:
                result.append(filled)
            cursor = span["end"]
        elif span:
            cursor = max(cursor, span["end"])
        result.append(b)
    prev = next((r for r in reversed(result) if r.get("sourceSpan")), None)
    cursor = attach_tail(prev, cursor, len(raw))
    tail = gap_block(cursor, len(raw), None)
    if tail:
        result.append(tail)
    return result


def drop_invented_headings(
    raw: str, blocks: list[tuple[str, Optional[int], Optional[bool], str]]
) -> list[tuple[str, Optional[int], Optional[bool], str]]:
    """Remove model headings that use words the speaker never said (an invented title)."""

    seq = [
        u for u, _, _ in _units(_GAP_FILLER_RE.sub(" ", raw)) if u not in _FILLER_UNITS
    ]

    def spoken(text: str) -> bool:
        head = [
            u
            for u, _, _ in _units(_GAP_FILLER_RE.sub(" ", text))
            if u not in _FILLER_UNITS
        ]
        if not head:
            return False
        # The speaker said these words, in this order, together.
        return any(
            seq[i : i + len(head)] == head for i in range(len(seq) - len(head) + 1)
        )

    kept = [b for b in blocks if b[0] != "heading" or spoken(b[3])]
    return kept or blocks


def repair_llm_structure(
    raw: str, blocks: list[dict[str, Any]], new_id: IdFactory
) -> list[dict[str, Any]]:
    """Deterministic guardrails on model output.

    1. A heading the speaker never said as a title goes back to a paragraph with the
       full sentence (merged with the rest of that sentence when the model split it).
    2. A paragraph that holds a spoken enumeration (首先/其次/最后, first/second) is split
       into numbered items, as the heuristic formatter does.
    """

    out: list[dict[str, Any]] = []
    i = 0
    while i < len(blocks):
        b = blocks[i]
        if b["type"] == "heading":
            floor = 0
            for prev in reversed(out):
                if prev.get("sourceSpan"):
                    floor = prev["sourceSpan"]["end"]
                    break
            ok, start = _heading_is_supported(raw, b, floor)
            if not ok:
                end = b["sourceSpan"]["end"]
                nxt = blocks[i + 1] if i + 1 < len(blocks) else None
                if (
                    nxt is not None
                    and nxt["type"] == "paragraph"
                    and nxt.get("sourceSpan")
                    and raw[end - 1 : end] in (",", "，", "、", ":", "：")
                    and not raw[end : nxt["sourceSpan"]["start"]].strip()
                ):
                    end = nxt["sourceSpan"]["end"]
                    i += 1
                text = polish_text(raw[start:end], "paragraph", [])
                if text:
                    out.append(
                        {
                            "id": b["id"],
                            "type": "paragraph",
                            "text": text,
                            "sourceSpan": _span(raw, start, end),
                        }
                    )
                i += 1
                continue
        if b["type"] == "paragraph":
            split = _split_spoken_quote(b["text"])
            if split is not None:
                lead, quote = split
                out.append({"id": b["id"], "type": "paragraph", "text": lead})
                # Keep the paragraph's source on the quote until spans are aligned again, so
                # a heading right after it measures its own sentence from the right place.
                quote_block: dict[str, Any] = {
                    "id": new_id(),
                    "type": "quote",
                    "text": quote,
                }
                if b.get("sourceSpan"):
                    quote_block["sourceSpan"] = b["sourceSpan"]
                out.append(quote_block)
                i += 1
                continue
            drafts = _structure(b["text"])
            if sum(1 for d in drafts if d.type == "numberedListItem") >= 2:
                for d in drafts:
                    role = {
                        "heading": "heading",
                        "paragraph": "paragraph",
                        "quote": "quote",
                    }.get(d.type, "item")
                    text = polish_text(
                        b["text"][d.content[0] : d.content[1]],
                        role,
                        [],
                        terminal=d.terminal,
                    )
                    if text:
                        out.append(
                            normalize_block_fields(
                                {
                                    "id": new_id(),
                                    "type": d.type,
                                    "level": d.level,
                                    "checked": d.checked,
                                    "text": text,
                                }
                            )
                        )
                i += 1
                continue
        out.append(b)
        i += 1
    return out


@dataclass
class LlmStats:
    prompt_tokens: int = 0
    generation_tokens: int = 0
    generation_tps: float = 0.0
    attempts: int = 0
    extra: dict[str, Any] = field(default_factory=dict)


class LocalLlmFormatter:
    """Qwen3 instruct model through mlx-lm. Call ``load`` and ``format`` on one thread."""

    def __init__(self, model_id: str = DEFAULT_LLM_MODEL):
        self.model_id = model_id
        self.model: Any = None
        self.tokenizer: Any = None
        self._prefix_key: Optional[str] = None
        self._prefix_cache: Any = None
        self._prefix_tokens: list[int] = []
        self.ready = False
        self.loading = False
        self.error: Optional[str] = None
        self.load_ms: Optional[int] = None
        self.last_stats = LlmStats()

    def download(self) -> None:
        from huggingface_hub import snapshot_download

        snapshot_download(self.model_id)

    def load(self) -> None:
        from mlx_lm import load

        self.loading = True
        t0 = time.perf_counter()
        try:
            loaded = load(self.model_id)
            self.model, self.tokenizer = loaded[0], loaded[1]
            self._generate([{"role": "user", "content": "Reply with {}"}], max_tokens=4)
            # Prefill the system prompt and examples so the first note skips them.
            self._prefill_prefix(build_messages("", allowed=_available(None))[:-1])
            self.ready = True
            self.error = None
        except Exception as exc:  # noqa: BLE001 - surfaced through /health
            self.ready = False
            self.error = f"{type(exc).__name__}: {exc}"[:500]
            raise
        finally:
            self.loading = False
            self.load_ms = int((time.perf_counter() - t0) * 1000)

    def _prefill_prefix(self, prefix_messages: list[dict[str, str]]) -> None:
        """Prefill the KV cache for the fixed system prompt and examples once."""

        import mlx.core as mx
        from mlx_lm.models.cache import can_trim_prompt_cache, make_prompt_cache

        key = json.dumps(prefix_messages, ensure_ascii=False)
        if key == self._prefix_key:
            return
        self._prefix_key, self._prefix_cache, self._prefix_tokens = None, None, []
        # Render the prefix exactly as it appears inside a real prompt: chat templates
        # treat the final assistant turn differently, so cut a probe at the last user turn.
        probe = self.tokenizer.apply_chat_template(
            prefix_messages + [{"role": "user", "content": "x"}],
            add_generation_prompt=True,
            tokenize=False,
        )
        cut = probe.rfind("<|im_start|>user")
        if cut <= 0:
            return
        tokens = list(self.tokenizer.encode(probe[:cut], add_special_tokens=False))
        cache = make_prompt_cache(self.model)
        if not tokens or not can_trim_prompt_cache(cache):
            return
        arr = mx.array(tokens)
        for start in range(0, len(tokens), 512):
            self.model(arr[start : start + 512][None], cache=cache)
            mx.eval([c.state for c in cache])
        self._prefix_key, self._prefix_cache, self._prefix_tokens = key, cache, tokens

    def _generate(
        self,
        messages: list[dict[str, str]],
        max_tokens: int,
        prefix_messages: Optional[list[dict[str, str]]] = None,
    ) -> str:
        from mlx_lm import stream_generate
        from mlx_lm.models.cache import trim_prompt_cache
        from mlx_lm.sample_utils import make_sampler

        prompt_text = self.tokenizer.apply_chat_template(
            messages, add_generation_prompt=True, tokenize=False
        )
        prompt: Any = prompt_text
        cache = None
        if prefix_messages:
            try:
                self._prefill_prefix(prefix_messages)
            except Exception:  # noqa: BLE001 - run without the cache
                self._prefix_key, self._prefix_cache, self._prefix_tokens = (
                    None,
                    None,
                    [],
                )
            full = list(self.tokenizer.encode(prompt_text, add_special_tokens=False))
            n = len(self._prefix_tokens)
            if (
                self._prefix_cache is not None
                and n
                and len(full) > n
                and full[:n] == self._prefix_tokens
            ):
                cache = self._prefix_cache
                prompt = full[n:]
        sampler = make_sampler(temp=0.1, top_p=0.95)
        text = ""
        last = None
        try:
            for resp in stream_generate(
                self.model,
                self.tokenizer,
                prompt,
                max_tokens=max_tokens,
                sampler=sampler,
                prompt_cache=cache,
            ):
                text += resp.text
                last = resp
        finally:
            if cache is not None:
                extra = cache[0].offset - len(self._prefix_tokens)
                if extra > 0:
                    trim_prompt_cache(cache, extra)
        if last is not None:
            self.last_stats.prompt_tokens = getattr(last, "prompt_tokens", 0)
            self.last_stats.generation_tokens += getattr(last, "generation_tokens", 0)
            self.last_stats.generation_tps = round(
                float(getattr(last, "generation_tps", 0.0)), 1
            )
            self.last_stats.extra["cachedPrefixTokens"] = (
                len(self._prefix_tokens) if cache is not None else 0
            )
        return text

    def format(
        self,
        raw_transcript: str,
        *,
        language: str = "auto",
        available_block_types: Optional[Sequence[str]] = None,
        existing_note_context: Optional[str] = None,
        new_id: IdFactory = default_id,
    ) -> dict[str, Any]:
        if not self.ready:
            raise RuntimeError("local LLM is not loaded")
        t0 = time.perf_counter()
        self.last_stats = LlmStats()
        raw = raw_transcript
        allowed = _available(available_block_types)
        # The note is a read-only reference (its terms only). When the model still
        # repeats the note, the echoed blocks are dropped and the transcript is formatted
        # again without any reference, so a second take never falls back to one paragraph.
        context = (
            existing_note_context
            if compact_note_context(existing_note_context)
            else None
        )
        use_context = context is not None
        messages = build_messages(raw, allowed=allowed, existing_note_context=context)
        prefix = messages[:-1]
        max_tokens = max(256, min(4096, int(len(raw) * 1.6) + 160))
        parsed = None
        stripped_fallback = None
        last_error = ""
        for attempt in range(2):
            self.last_stats.attempts = attempt + 1
            reply = self._generate(messages, max_tokens, prefix_messages=prefix)
            try:
                title, candidate = parse_llm_output(reply)
                echoed = 0
                if use_context:
                    candidate, echoed = strip_context_echo(raw, candidate, context)
                    if echoed:
                        self.last_stats.extra["contextEchoBlocks"] = echoed
                    if not candidate:
                        raise LlmOutputError(
                            "the reply repeated the existing note instead of the transcript"
                        )
                candidate = drop_invented_headings(raw, candidate)
                precision, recall = check_fidelity(raw, [b[3] for b in candidate])
                self.last_stats.extra.update(
                    {"precision": round(precision, 3), "recall": round(recall, 3)}
                )
                if len(_units(raw)) >= 6 and (precision < 0.8 or recall < 0.75):
                    raise LlmOutputError(
                        f"the note must keep the transcript's words in their original language "
                        f"(kept {recall:.0%} of the transcript, {1 - precision:.0%} new words)"
                    )
                if echoed and attempt == 0:
                    # Usable once the echo is gone, but the model was confused: try once without it.
                    stripped_fallback = (title, candidate)
                    raise LlmOutputError("the reply repeated the existing note")
                parsed = (title, candidate)
                break
            except LlmOutputError as exc:
                last_error = str(exc)
                if use_context:
                    use_context = False
                    self.last_stats.extra["retriedWithoutContext"] = True
                    messages = build_messages(raw, allowed=allowed)
                    prefix = messages[:-1]
                    continue
                messages = messages + [
                    {"role": "assistant", "content": reply},
                    {
                        "role": "user",
                        "content": f"That reply was rejected: {last_error}. Reply again with the JSON only.",
                    },
                ]
        if parsed is None and stripped_fallback is not None:
            parsed = stripped_fallback
        if parsed is None:
            raise LlmOutputError(last_error or "no valid reply")
        title, parsed_blocks = parsed
        blocks: list[dict[str, Any]] = []
        texts: list[str] = []
        for btype, level, checked, txt in parsed_blocks:
            role = {
                "heading": "heading",
                "paragraph": "paragraph",
                "quote": "quote",
            }.get(btype, "item")
            cleaned = clean_llm_block_text(txt, btype)
            # A lead-in ("原话是：", "The plan:") keeps its colon before a quote or list.
            colon = None
            if role == "paragraph" and re.search(r"[:：]\s*$", cleaned):
                colon = "：" if _HAN_RE.search(cleaned) else ":"
            polished = polish_text(cleaned, role, [], terminal=colon)
            if not polished:
                continue
            texts.append(polished)
            blocks.append(
                normalize_block_fields(
                    {
                        "id": new_id(),
                        "type": btype,
                        "level": level,
                        "checked": checked,
                        "text": polished,
                    }
                )
            )
        if not blocks:
            raise LlmOutputError("all blocks were empty after cleanup")
        for block, span in zip(blocks, align_spans(raw, texts)):
            if span is not None:
                block["sourceSpan"] = span
        blocks = repair_llm_structure(raw, blocks, new_id)
        for _ in range(2):
            for block, span in zip(
                blocks, align_spans(raw, [b["text"] for b in blocks])
            ):
                block.pop("sourceSpan", None)
                if span is not None:
                    block["sourceSpan"] = span
            if _ == 0:
                blocks = restore_dropped_content(raw, blocks, new_id)
        blocks = normalize_heading_levels([_fit_type(b, allowed) for b in blocks])
        corrections = diff_corrections(raw, [b["text"] for b in blocks])
        for b in blocks:
            if b["type"] != "paragraph":
                src = b.get("sourceSpan", {}).get("rawText", b["text"])[:32]
                corrections.append({"from": src, "to": _marker(b), "kind": "structure"})
        heading = blocks[0]["text"] if blocks[0]["type"] == "heading" else None
        result: dict[str, Any] = {
            "formattedBlocks": blocks,
            "corrections": corrections,
            "detectedLanguages": detect_languages(raw)["detectedLanguages"],
            "mode": "local-llm",
            "inferenceMs": int(round((time.perf_counter() - t0) * 1000)),
            "model": self.model_id,
        }
        # The model's own "title" is a condensation; only a heading the note keeps is a title.
        if heading:
            result["summaryTitle"] = heading
        return result
