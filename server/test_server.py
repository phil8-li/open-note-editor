"""Tests for the local voice server. No model download or GPU needed.

Run: ``uv run --project server pytest server/test_server.py -q``
"""

from __future__ import annotations

import io
import json
import re
import os
import wave

import numpy as np
import pytest

os.environ.setdefault("VOICE_PRELOAD", "0")
os.environ.setdefault("VOICE_FORMATTER_MODE", "heuristic")

import asr  # noqa: E402
import formatter as fmt  # noqa: E402
from schemas import FormatResponse, TranscribeResponse  # noqa: E402

BLOCK_TYPES = {
    "heading",
    "paragraph",
    "bulletListItem",
    "numberedListItem",
    "checkListItem",
    "quote",
}


def ids():
    n = iter(range(1, 10_000))
    return lambda: f"vb-{next(n)}"


def assert_valid(result: dict, raw: str) -> None:
    FormatResponse.model_validate(result)
    for b in result["formattedBlocks"]:
        assert b["type"] in BLOCK_TYPES
        assert b["text"].strip()
        if b["type"] == "heading":
            assert b["level"] in (2, 3)
        else:
            assert "level" not in b
        if b["type"] == "checkListItem":
            assert isinstance(b["checked"], bool)
        else:
            assert "checked" not in b
        span = b.get("sourceSpan")
        if span:
            assert raw[span["start"] : span["end"]] == span["rawText"]
            assert span["rawText"] == span["rawText"].strip()


# --------------------------------------------------------------------------------------
# Language detection
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "language", "langs"),
    [
        ("We shipped the new recording bar yesterday.", "en", ["en"]),
        ("我们今天讨论三件事，首先是延迟。", "zh", ["zh"]),
        (
            "我们下周要 ship 这个 voice mode，重点是 latency 和 accuracy。",
            "mixed",
            ["zh", "en"],
        ),
        (
            "Please review the 设计稿 and the API docs before Friday.",
            "mixed",
            ["en", "zh"],
        ),
        ("A方案和B方案都可以。", "zh", ["zh"]),
        ("", "en", []),
        ("12345", "en", []),
    ],
)
def test_detect_languages(text, language, langs):
    result = fmt.detect_languages(text)
    assert result["language"] == language
    assert result["detectedLanguages"] == langs
    assert result["isMixedLanguage"] == (language == "mixed")


# --------------------------------------------------------------------------------------
# Heuristic formatter
# --------------------------------------------------------------------------------------

EN_RAW = (
    "Um, so this is the weekly sync for the voice mode project. We shipped the new recording bar, uh, yesterday. "
    "Action items: Phil updates the api docs, Mei fixes the login bug, and Sam reviews the PR. "
    "Quote, less is more, end quote. First, we need to cut latency. Second, we need better accuracy. Finally, ship it."
)
ZH_RAW = "嗯，关于 voice mode 的周会纪要。我们今天讨论三件事，首先是延迟，其次是准确率，最后是成本。待办：周五之前完成 beta 版本。那个那个，我们下周再讨论。"
MIXED_RAW = "我们下周要ship这个open-note-editor的voice mode,重点是latency和accuracy.小标题 风险。github上的issue还没关."


def test_heuristic_english_structure_and_corrections():
    r = fmt.format_heuristic(EN_RAW, new_id=ids())
    assert_valid(r, EN_RAW)
    types = [b["type"] for b in r["formattedBlocks"]]
    assert types == [
        "heading",
        "paragraph",
        "heading",
        "checkListItem",
        "checkListItem",
        "checkListItem",
        "quote",
        "numberedListItem",
        "numberedListItem",
        "numberedListItem",
    ]
    blocks = r["formattedBlocks"]
    assert (blocks[0]["text"], blocks[0]["level"]) == ("Weekly sync for the voice mode project", 2)
    assert blocks[0]["sourceSpan"]["rawText"] == "Um, so this is the weekly sync for the voice mode project."
    assert blocks[1]["text"] == "We shipped the new recording bar yesterday."
    assert (blocks[2]["text"], blocks[2]["level"]) == ("Action items", 3)
    assert blocks[3]["text"] == "Phil updates the API docs"
    assert blocks[6]["text"] == "Less is more."
    assert blocks[9]["text"] == "Ship it"
    assert r["summaryTitle"] == "Weekly sync for the voice mode project"
    kinds = {c["kind"] for c in r["corrections"]}
    assert {"filler", "spelling", "punctuation", "structure"} <= kinds
    assert {"from": "api", "to": "API", "kind": "spelling"} in r["corrections"]
    assert r["mode"] == "heuristic" and r["model"] == fmt.HEURISTIC_MODEL
    assert r["detectedLanguages"] == ["en"]


def test_heuristic_chinese_enumeration_and_todo():
    r = fmt.format_heuristic(ZH_RAW, new_id=ids())
    assert_valid(r, ZH_RAW)
    blocks = r["formattedBlocks"]
    assert blocks[0] == {
        "id": "vb-1",
        "type": "heading",
        "level": 2,
        "text": "关于 voice mode 的周会纪要",
        "sourceSpan": {
            "start": 0,
            "end": len("嗯，关于 voice mode 的周会纪要。"),
            "rawText": "嗯，关于 voice mode 的周会纪要。",
        },
    }
    assert blocks[1]["text"] == "我们今天讨论三件事："
    assert [b["text"] for b in blocks if b["type"] == "numberedListItem"] == [
        "延迟",
        "准确率",
        "成本",
    ]
    todo = next(b for b in blocks if b["type"] == "checkListItem")
    assert todo["text"] == "周五之前完成 beta 版本" and todo["checked"] is False
    assert (
        blocks[-1]["type"] == "paragraph" and blocks[-1]["text"] == "我们下周再讨论。"
    )
    assert any(
        c["kind"] == "filler" and c["from"].startswith("嗯") for c in r["corrections"]
    )
    assert r["summaryTitle"] == "关于 voice mode 的周会纪要"
    assert r["detectedLanguages"] == ["zh", "en"]


def test_heuristic_code_switching_spacing_and_punctuation():
    r = fmt.format_heuristic(MIXED_RAW, new_id=ids())
    assert_valid(r, MIXED_RAW)
    blocks = r["formattedBlocks"]
    assert (
        blocks[0]["text"]
        == "我们下周要 ship 这个 open-note-editor 的 voice mode，重点是 latency 和 accuracy。"
    )
    assert blocks[1] == {
        "id": "vb-2",
        "type": "heading",
        "level": 2,
        "text": "风险",
        "sourceSpan": {
            "start": MIXED_RAW.index("小标题"),
            "end": MIXED_RAW.index("小标题") + 7,
            "rawText": "小标题 风险。",
        },
    }, "an H3 before any H2 becomes an H2"
    assert blocks[2]["text"] == "GitHub 上的 issue 还没关。"
    spacing = [c for c in r["corrections"] if c["kind"] == "spacing"]
    assert {"from": "要ship这", "to": "要 ship 这", "kind": "spacing"} in spacing
    assert r["detectedLanguages"] == ["zh", "en"]


def test_heuristic_all_six_block_types_and_checked():
    raw = "Heading: Launch plan. Subheading: Risks. Bullet point the demo is not ready. Todo: email the design team. Done: book the room. Quote ship it end quote. First, test. Second, ship. Notes for later."
    r = fmt.format_heuristic(raw, new_id=ids())
    assert_valid(r, raw)
    by_type = {b["type"] for b in r["formattedBlocks"]}
    assert by_type == BLOCK_TYPES
    headings = [
        (b["text"], b["level"]) for b in r["formattedBlocks"] if b["type"] == "heading"
    ]
    assert headings == [("Launch plan", 2), ("Risks", 3)]
    checks = [
        (b["text"], b["checked"])
        for b in r["formattedBlocks"]
        if b["type"] == "checkListItem"
    ]
    assert checks == [("Email the design team", False), ("Book the room", True)]


def test_heuristic_respects_available_block_types():
    raw = "Todo: email the design team. Quote ship it end quote."
    r = fmt.format_heuristic(
        raw, available_block_types=["paragraph", "bulletListItem"], new_id=ids()
    )
    assert_valid(r, raw)
    assert [b["type"] for b in r["formattedBlocks"]] == ["bulletListItem", "paragraph"]


def test_heuristic_handles_empty_and_filler_only_input():
    for raw in ["", "   ", "Um. Uh.", "嗯。"]:
        r = fmt.format_heuristic(raw, new_id=ids())
        assert_valid(r, raw)
        assert r["formattedBlocks"] == []


def test_heuristic_is_fast_on_long_transcripts():
    raw = " ".join([EN_RAW, ZH_RAW, MIXED_RAW] * 20)
    r = fmt.format_heuristic(raw, new_id=ids())
    assert_valid(r, raw)
    assert r["inferenceMs"] < 500


def test_heading_normalization():
    blocks = [
        {"type": "heading", "level": 3, "text": "a"},
        {"type": "heading", "level": 2, "text": "b"},
        {"type": "heading", "level": 3, "text": "c"},
    ]
    assert [b["level"] for b in fmt.normalize_heading_levels(blocks)] == [2, 2, 3]


# --------------------------------------------------------------------------------------
# LLM output handling (no model needed)
# --------------------------------------------------------------------------------------


def test_parse_llm_output_variants():
    title, blocks = fmt.parse_llm_output(
        '```json\n{"title":"T","blocks":[["h2","T"],["todo","x"],["done","y"],["ol","z"]]}\n```'
    )
    assert title == "T"
    assert blocks == [
        ("heading", 2, None, "T"),
        ("checkListItem", None, False, "x"),
        ("checkListItem", None, True, "y"),
        ("numberedListItem", None, None, "z"),
    ]
    _, blocks = fmt.parse_llm_output(
        '{"blocks":[{"type":"heading","level":3,"text":"Sub"},{"type":"paragraph","text":"P"}]}'
    )
    assert blocks == [("heading", 3, None, "Sub"), ("paragraph", None, None, "P")]
    for bad in [
        "",
        "no json",
        '{"blocks": []}',
        '{"blocks": [["table", "x"]]}',
        '{"blocks": [["p"]]}',
    ]:
        with pytest.raises(fmt.LlmOutputError):
            fmt.parse_llm_output(bad)


def test_fidelity_rejects_translation():
    raw = "我们下周要 ship 这个 voice mode，重点是 latency 和 accuracy。"
    precision, recall = fmt.check_fidelity(
        raw,
        ["We will ship the voice mode next week, focusing on latency and accuracy."],
    )
    assert precision < 0.8 and recall < 0.75
    precision, recall = fmt.check_fidelity(
        raw, ["我们下周要 ship 这个 voice mode，重点是 latency 和 accuracy。"]
    )
    assert precision == 1.0 and recall == 1.0


def test_align_spans_and_repair():
    raw = "我们下周要 ship 这个 Open Note Editor 的 voice mode，重点是 latency 和 accuracy。今天讨论，首先是延迟，其次是成本。"
    blocks = [
        {
            "id": "a",
            "type": "heading",
            "level": 2,
            "text": "下周要 ship Open Note Editor 的 voice mode",
        },
        {"id": "b", "type": "paragraph", "text": "重点是 latency 和 accuracy。"},
        {"id": "c", "type": "paragraph", "text": "今天讨论，首先是延迟，其次是成本。"},
    ]
    for b, span in zip(blocks, fmt.align_spans(raw, [b["text"] for b in blocks])):
        assert span is not None and raw[span["start"] : span["end"]] == span["rawText"]
        b["sourceSpan"] = span
    repaired = fmt.repair_llm_structure(raw, blocks, ids())
    assert repaired[0]["type"] == "paragraph"
    assert (
        repaired[0]["text"]
        == "我们下周要 ship 这个 Open Note Editor 的 voice mode，重点是 latency 和 accuracy。"
    )
    assert [b["text"] for b in repaired if b["type"] == "numberedListItem"] == [
        "延迟",
        "成本",
    ]


def test_spoken_title_heading_is_kept():
    raw = "So this is the weekly sync for the voice mode project. We shipped it."
    block = {
        "id": "a",
        "type": "heading",
        "level": 2,
        "text": "Weekly sync for the voice mode project",
    }
    block["sourceSpan"] = fmt.align_spans(raw, [block["text"]])[0]
    assert fmt.repair_llm_structure(raw, [block], ids())[0]["type"] == "heading"


def test_diff_corrections_kinds():
    raw = "um we we need the get hub api, 我们要ship"
    out = ["We need the GitHub API, 我们要 ship。"]
    kinds = {c["kind"] for c in fmt.diff_corrections(raw, out)}
    assert {"filler", "spelling", "spacing", "punctuation"} <= kinds


# --------------------------------------------------------------------------------------
# Audio decoding
# --------------------------------------------------------------------------------------


def wav_bytes(samples: np.ndarray, rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return buf.getvalue()


def tone(seconds: float, rate: int = 16000) -> np.ndarray:
    t = np.arange(int(seconds * rate)) / rate
    return (0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)


def test_sniff_container():
    assert asr.sniff_container(wav_bytes(tone(0.1))) == "wav"
    assert asr.sniff_container(b"OggS" + b"\0" * 20) == "ogg"
    assert asr.sniff_container(b"\x1a\x45\xdf\xa3" + b"\0" * 20) == "webm"
    assert asr.sniff_container(b"\0\0\0\x20ftypM4A " + b"\0" * 8) == "mp4"
    assert asr.sniff_container(b"\x01\x02\x03\x04") == "unknown"


def test_decode_wav_resamples_to_16k():
    audio = asr.decode_audio(wav_bytes(tone(1.0, 48000), 48000))
    assert audio.dtype == np.float32 and abs(audio.size - 16000) <= 2
    assert 0.25 < float(np.max(np.abs(audio))) < 0.35


def test_decode_raw_pcm():
    pcm = (tone(0.5) * 32767).astype("<i2").tobytes()
    audio = asr.decode_audio(pcm, content_type="application/octet-stream")
    assert audio.size == 8000
    audio48 = asr.decode_audio(
        (tone(0.5, 48000) * 32767).astype("<i2").tobytes(),
        content_type="audio/pcm;rate=48000",
    )
    assert abs(audio48.size - 8000) <= 2


@pytest.mark.skipif(asr.find_ffmpeg() is None, reason="ffmpeg not installed")
def test_decode_webm_with_ffmpeg(tmp_path):
    import subprocess

    ff = asr.find_ffmpeg()
    assert ff is not None
    src = tmp_path / "t.wav"
    dst = tmp_path / "t.webm"
    src.write_bytes(wav_bytes(tone(1.0)))
    subprocess.run(
        [
            ff,
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(src),
            "-c:a",
            "libopus",
            str(dst),
        ],
        check=True,
    )
    audio = asr.decode_audio(dst.read_bytes(), content_type="audio/webm;codecs=opus")
    assert abs(audio.size - 16000) < 800


def test_decode_garbage_raises():
    with pytest.raises(asr.AudioDecodeError):
        asr.decode_audio(
            b"\x1a\x45\xdf\xa3 definitely not a webm file", content_type="audio/webm"
        )


def test_parse_hotwords():
    assert asr.parse_hotwords('["Open Note", "BlockNote"]') == [
        "Open Note",
        "BlockNote",
    ]
    assert asr.parse_hotwords("MLX, Qwen，语音") == ["MLX", "Qwen", "语音"]
    assert asr.parse_hotwords(None) == []


# --------------------------------------------------------------------------------------
# HTTP app (heuristic formatter, no ASR model loaded)
# --------------------------------------------------------------------------------------


@pytest.fixture()
def client(monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("VOICE_PRELOAD", "0")
    monkeypatch.setenv("VOICE_FORMATTER_MODE", "heuristic")
    monkeypatch.setenv("VOICE_ASR_WAIT_SECONDS", "0")
    import app as app_module

    with TestClient(app_module.create_app()) as c:
        yield c


def test_health_shape(client):
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    assert body["asr"] == {
        "ready": False,
        "model": asr.DEFAULT_ASR_MODEL,
        "engine": "mlx-audio",
        "loading": False,
        "error": None,
    }
    assert (
        body["formatter"]["mode"] == "heuristic"
        and body["formatter"]["engine"] == "heuristic"
    )
    assert (
        body["formatter"]["model"] == fmt.HEURISTIC_MODEL
        and body["formatter"]["ready"] is True
    )
    assert body["languages"] == ["auto", "en", "zh", "zh-en"]


def test_cors_allows_localhost_only(client):
    for origin in (
        "http://localhost:5173",
        "http://127.0.0.1:8094",
        "http://localhost",
    ):
        r = client.options(
            "/format-voice",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        assert (
            r.status_code == 200 and r.headers["access-control-allow-origin"] == origin
        )
        r = client.get("/health", headers={"Origin": origin})
        assert r.headers["access-control-allow-origin"] == origin
    r = client.options(
        "/transcribe",
        headers={
            "Origin": "https://evil.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert "access-control-allow-origin" not in r.headers


def test_format_voice_endpoint(client):
    r = client.post("/format-voice", json={"rawTranscript": ZH_RAW, "language": "auto"})
    assert r.status_code == 200
    body = r.json()
    assert_valid(body, ZH_RAW)
    assert body["mode"] == "heuristic"
    assert any(c["kind"] == "filler" for c in body["corrections"])
    assert all("from" in c for c in body["corrections"])


def test_format_voice_validation(client):
    assert (
        client.post(
            "/format-voice",
            json={"rawTranscript": "hi", "availableBlockTypes": ["table"]},
        ).status_code
        == 422
    )
    assert client.post("/format-voice", json={"language": "en"}).status_code == 422
    assert (
        client.post(
            "/format-voice",
            content=b"not json",
            headers={"content-type": "application/json"},
        ).status_code
        == 400
    )
    r = client.post("/format-voice", json={"rawTranscript": ""})
    assert r.status_code == 200 and r.json()["formattedBlocks"] == []


def test_transcribe_short_audio_returns_empty_without_model(client):
    r = client.post(
        "/transcribe",
        files={"audio": ("a.wav", wav_bytes(tone(0.1)), "audio/wav")},
        data={"language": "auto"},
    )
    assert r.status_code == 200
    body = r.json()
    TranscribeResponse.model_validate(body)
    assert (
        body["text"] == ""
        and body["segments"] == []
        and body["detectedLanguages"] == []
        and body["durationMs"] == 100
    )
    r = client.post(
        "/transcribe?language=zh",
        content=b"",
        headers={"content-type": "application/octet-stream"},
    )
    assert r.status_code == 200 and r.json()["text"] == ""
    silent = np.zeros(16000, dtype="<i2").tobytes()
    r = client.post(
        "/transcribe",
        content=silent,
        headers={"content-type": "application/octet-stream"},
    )
    assert (
        r.status_code == 200
        and r.json()["durationMs"] == 1000
        and r.json()["text"] == ""
    )


def test_transcribe_errors(client):
    assert (
        client.post(
            "/transcribe", files={"other": ("a.wav", b"x", "audio/wav")}
        ).status_code
        == 400
    )
    r = client.post(
        "/transcribe",
        files={"file": ("a.wav", wav_bytes(tone(0.1)), "audio/wav")},
        data={"language": "fr"},
    )
    assert r.status_code == 422
    r = client.post(
        "/transcribe",
        content=b"\x1a\x45\xdf\xa3 broken",
        headers={"content-type": "audio/webm"},
    )
    assert r.status_code == 422
    # Real speech-length audio while no model is loaded: 503, not a hang.
    r = client.post(
        "/transcribe", files={"audio": ("a.wav", wav_bytes(tone(1.0)), "audio/wav")}
    )
    assert r.status_code == 503 and "detail" in r.json()


def test_root_lists_endpoints(client):
    assert client.get("/").json()["endpoints"] == [
        "GET /health",
        "POST /transcribe",
        "POST /format-voice",
    ]


def test_json_contract_round_trip():
    r = fmt.format_heuristic(EN_RAW, new_id=ids())
    text = json.dumps(r, ensure_ascii=False)
    assert '"from"' in text and "null" not in text
    FormatResponse.model_validate(json.loads(text))


# --- Local LLM output quality: fillers, ordinals, dropped words, headings, quotes ---------

MIXED_DEMO = (
    "um 那个今天过一下 open note editor 的voice mode设计 主要是解决在BlockNote里边说边记的问题 首先是架构方面 "
    "我们默认跑本地的 qwen3 asr 模型 formatter也用本地的 llm 零云端费用 如果本地服务没开就自动fallback到web speech "
    "另外那个 design lead 昨天说的一句话我觉得很关键 原话是 people should never lose what they actually said even after formatting "
    "所以下一步有三件事 第一 加上 formatted raw 和 split 三个视图切换 第二 把blueprint transition的grid和glyph trace做好 "
    "第三 下周三之前rollout给design team 待办 补齐light和dark双主题对比度测试 还有待办 验证keyboard和reduced motion"
)
SHORT_CLIP = "so we cut the voice mode latency to under one second today and we will demo it to the design team next wednesday"


def _fake_llm(reply: str) -> fmt.LocalLlmFormatter:
    llm = fmt.LocalLlmFormatter()
    llm.ready = True
    llm._generate = lambda *args, **kwargs: reply  # type: ignore[method-assign]
    return llm


def _blocks(result):
    return [(b["type"], b.get("level"), b["text"]) for b in result["formattedBlocks"]]


def test_llm_cleanup_removes_fillers_and_spoken_ordinals():
    assert fmt.clean_llm_block_text("那个今天过一下 open note editor 的 voice mode 设计。", "paragraph") == "今天过一下 open note editor 的 voice mode 设计。"
    assert "那个" not in fmt.clean_llm_block_text("另外那个 design lead 昨天说的一句话我觉得很关键。", "paragraph")
    assert fmt.clean_llm_block_text("嗯，就是说我们先 ship。", "paragraph") == "我们先 ship。"
    assert fmt.clean_llm_block_text("um, uh we ship it.", "paragraph") == "we ship it."
    for spoken, item in [
        ("第一，加上 formatted raw 和 split 三个视图切换", "加上 formatted raw 和 split 三个视图切换"),
        ("第二 把 blueprint transition 做好", "把 blueprint transition 做好"),
        ("第三点是补齐测试", "补齐测试"),
        ("首先是本地模型识别很快", "本地模型识别很快"),
        ("First, update the docs", "update the docs"),
        ("Second, ship it", "ship it"),
        ("Step two confirm undo", "confirm undo"),
    ]:
        assert fmt.clean_llm_block_text(spoken, "numberedListItem") == item
    # Only numbered items lose the ordinal; content words such as 设计 always stay.
    assert fmt.clean_llm_block_text("第一，加上视图", "paragraph") == "第一，加上视图"
    assert fmt.clean_llm_block_text("voice mode 设计", "numberedListItem") == "voice mode 设计"


def test_invented_headings_are_dropped_and_spoken_ones_kept():
    blocks = [("heading", 2, None, "Voice mode latency update"), ("paragraph", None, None, "We cut the voice mode latency.")]
    assert [b[3] for b in fmt.drop_invented_headings(SHORT_CLIP, blocks)] == ["We cut the voice mode latency."]
    mixed = [("heading", 3, None, "架构方面"), ("heading", 3, None, "设计方面"), ("heading", 3, None, "下一步有三件事"),
             ("heading", 2, None, "Open note editor 的 voice mode 设计")]
    assert [b[3] for b in fmt.drop_invented_headings(MIXED_DEMO, mixed)] == ["架构方面", "下一步有三件事", "Open note editor 的 voice mode 设计"]


def test_packed_quote_block_is_split():
    _, blocks = fmt.parse_llm_output('{"title":"","blocks":[["p","原话是：","people should never lose what they said"]]}')
    assert [(b[0], b[3]) for b in blocks] == [("paragraph", "原话是："), ("quote", "people should never lose what they said")]
    _, blocks = fmt.parse_llm_output('{"title":"","blocks":[["p","One reviewer said:","quote","I trust auto format.","end quote"]]}')
    assert [(b[0], b[3]) for b in blocks] == [("paragraph", "One reviewer said:"), ("quote", "I trust auto format.")]


def test_spoken_step_markers_are_not_restored_as_paragraphs():
    raw = "rollout plan step one ship the local server step two run a beta 第一个 加上进度"
    blocks = [
        {"id": "h", "type": "heading", "level": 3, "text": "Rollout plan"},
        {"id": "a", "type": "numberedListItem", "text": "Ship the local server"},
        {"id": "b", "type": "numberedListItem", "text": "Run a beta"},
        {"id": "c", "type": "numberedListItem", "text": "加上进度"},
    ]
    for b, span in zip(blocks, fmt.align_spans(raw, [b["text"] for b in blocks])):
        b["sourceSpan"] = span
    assert [b["text"] for b in fmt.restore_dropped_content(raw, blocks, ids())] == ["Rollout plan", "Ship the local server", "Run a beta", "加上进度"]


def test_restore_dropped_content_keeps_every_content_word():
    raw = "那个今天过一下 open note editor 的voice mode设计 所以下一步有三件事 第一 加上视图切换 还有待办 验证keyboard"
    blocks = [
        {"id": "h", "type": "heading", "level": 2, "text": "Open note editor 的 voice mode"},
        {"id": "o", "type": "numberedListItem", "text": "加上视图切换"},
        {"id": "t", "type": "checkListItem", "checked": False, "text": "验证 keyboard"},
    ]
    for b, span in zip(blocks, fmt.align_spans(raw, [b["text"] for b in blocks])):
        b["sourceSpan"] = span
    out = fmt.restore_dropped_content(raw, blocks, ids())
    assert [(b["type"], b["text"]) for b in out] == [
        ("heading", "Open note editor 的 voice mode 设计"),  # 设计 put back from the transcript
        ("paragraph", "所以下一步有三件事："),  # dropped lead-in restored before the list
        ("numberedListItem", "加上视图切换"),
        ("checkListItem", "验证 keyboard"),  # "还有待办" is a connective plus a command, not content
    ]


def test_llm_pipeline_fixes_the_observed_en_zh_output():
    # The reply Qwen3-4B gave before the fix: kept 那个 and 第一，, dropped 设计 and the
    # list lead-in, packed the quote into the paragraph, and invented "设计方面".
    reply = json.dumps({"title": "x", "blocks": [
        ["p", "那个今天过一下 open note editor 的 voice mode，主要是解决在BlockNote里边说边记的问题。"],
        ["h3", "架构方面"],
        ["p", "我们默认跑本地的 qwen3 asr 模型，formatter也用本地的 llm，零云端费用。如果本地服务没开就自动fallback到web speech。"],
        ["h3", "设计方面"],
        ["p", "另外那个 design lead 昨天说的一句话我觉得很关键，原话是：", "people should never lose what they actually said even after formatting"],
        ["ol", "第一，加上 formatted raw 和 split 三个视图切换"],
        ["ol", "第二，把blueprint transition的grid和glyph trace做好"],
        ["ol", "第三，下周三之前rollout给design team"],
        ["todo", "补齐light和dark双主题对比度测试"],
        ["todo", "验证keyboard和reduced motion"],
    ]}, ensure_ascii=False)
    result = _fake_llm(reply).format(MIXED_DEMO, new_id=ids())
    blocks = _blocks(result)
    texts = "\n".join(t for _, _, t in blocks)
    assert result["mode"] == "local-llm"
    assert "设计" in texts and "设计方面" not in texts
    assert "那个" not in texts and "um" not in texts.split()
    assert [t for k, _, t in blocks if k == "numberedListItem"] == [
        "加上 formatted raw 和 split 三个视图切换", "把 blueprint transition 的 grid 和 glyph trace 做好", "下周三之前 rollout 给 design team",
    ]
    assert ("paragraph", None, "今天过一下 open note editor 的 voice mode 设计，主要是解决在 BlockNote 里边说边记的问题。") in blocks
    assert any(k == "heading" and t == "架构方面" for k, _, t in blocks)
    assert ("quote", None, "People should never lose what they actually said even after formatting.") in blocks
    assert any(k == "paragraph" and t.endswith("原话是：") for k, _, t in blocks)
    assert ("paragraph", None, "所以下一步有三件事：") in blocks
    # Every transcript word is kept except fillers, spoken ordinals and spoken commands.
    from collections import Counter
    kept = Counter(u for _, _, t in blocks for u, _, _ in fmt._units(t))
    dropped = Counter(u for u, _, _ in fmt._units(MIXED_DEMO) if u not in fmt._FILLER_UNITS) - kept
    assert set(dropped) <= set("那个第一二三首先是待办还有"), dropped


def test_llm_pipeline_never_keeps_an_unspoken_title_on_a_short_clip():
    reply = '{"title":"Voice mode latency update","blocks":[["h2","Voice mode latency update"],["p","We cut the voice mode latency to under one second today."],["p","We will demo it to the design team next Wednesday."]]}'
    result = _fake_llm(reply).format(SHORT_CLIP, new_id=ids())
    assert result["mode"] == "local-llm"
    assert [k for k, _, _ in _blocks(result)] == ["paragraph", "paragraph"]
    assert "summaryTitle" not in result
    zh = "我们今天把 voice mode 的延迟压到了一秒以内。下周三之前给 design team 做一次 demo。"
    reply = '{"title":"Voice mode 进展","blocks":[["h2","Voice mode 进展"],["p","我们今天把 voice mode 的延迟压到了一秒以内。"],["p","下周三之前给 design team 做一次 demo。"]]}'
    result = _fake_llm(reply).format(zh, new_id=ids())
    assert result["mode"] == "local-llm" and [k for k, _, _ in _blocks(result)] == ["paragraph", "paragraph"]


def test_prompt_teaches_headings_quotes_ordinals_and_no_invented_title():
    messages = fmt.build_messages("x", allowed=fmt._available(None))
    system = messages[0]["content"]
    assert "Never invent a heading" in system and "spoken ordinal" in system and "原话是" in system
    replies = [json.loads(m["content"]) for m in messages if m["role"] == "assistant"]
    assert any(r["title"] == "" and all(b[0] == "p" for b in r["blocks"]) for r in replies)
    assert any({"h3", "quote", "ol"} <= {b[0] for b in r["blocks"]} for r in replies)
    for r in replies:
        assert not any(b[0] == "ol" and re.match(r"(第[一二三]|首先|first|second)", b[1], re.I) for b in r["blocks"])


def test_translated_word_is_rebuilt_from_the_transcript():
    raw = "如果本地服务没开就自动fallback到web speech 另外那个 design lead 昨天说的一句话我觉得很关键 原话是 people should never lose what they said"
    blocks = [
        {"id": "a", "type": "paragraph", "text": "如果本地服务没开就自动 fallback 到 web speech。"},
        {"id": "b", "type": "paragraph", "text": "设计 lead 昨天说的一句话我觉得很关键，原话是："},
        {"id": "c", "type": "quote", "text": "People should never lose what they said."},
    ]
    for b, span in zip(blocks, fmt.align_spans(raw, [b["text"] for b in blocks])):
        b["sourceSpan"] = span
    assert [b["text"] for b in fmt.restore_dropped_content(raw, blocks, ids())] == [
        "如果本地服务没开就自动 fallback 到 web speech。",
        "另外 design lead 昨天说的一句话我觉得很关键，原话是：",
        "People should never lose what they said.",
    ]


# --------------------------------------------------------------------------------------
# Verification findings F1-F3 (second take in a non-empty note, unpunctuated heuristic,
# correction kinds). The demo transcripts are the three samples in examples/demo.tsx.
# --------------------------------------------------------------------------------------

EN_DEMO = (
    "uh quick notes from the voice mode product review today people loved that the draft stays visible above the note "
    "and like the transcript showed up in under a second on the M5 the main issue is that the formatter sometimes turned "
    "a whole sentence into a heading one reviewer said i trust auto format way more when i can still see my exact words "
    "rollout plan step one ship the local server behind a flag step two run a two week beta with the research team "
    "action items todo fix the iOS 16 pixel textarea zoom todo add a keyboard shortcut for replay transform"
)
ZH_DEMO = (
    "嗯 记录一下语音笔记项目的复盘 做得好的地方有两点 第一个是本地模型识别很快 十几秒的录音不到一秒就出结果 "
    "第二个是中英文混说的时候标点和空格基本都对 然后呢 问题方面 首次加载模型要等五秒左右 而且没有进度提示 "
    "产品经理的原话是 用户必须随时能看到自己原本说的话 下一步有三件事 第一 加上模型加载进度 第二 优化长段落的自动分段 "
    "第三 补充键盘和读屏的回归测试 待办事项 周五之前更新使用文档 待办 和设计确认蓝图动画的时长"
)
# The note after inserting the mixed sample, as NoteEditor sends it (blocksToMarkdownLossy).
NOTE_AFTER_MIXED = (
    "Research notes\n\nPeople could find saved notes easily. The layout made longer notes hard to scan.\n\n"
    "## Open note editor 的 voice mode 设计\n\n主要是解决在 BlockNote 里边说边记的问题。\n\n### 架构方面\n\n"
    "我们默认跑本地的 qwen3 ASR 模型，formatter 也用本地的 LLM，零云端费用。如果本地服务没开就自动 fallback 到 web speech。\n\n"
    "另外 design lead 昨天说的一句话我觉得很关键，原话是：\n\n> People should never lose what they actually said even after formatting.\n\n"
    "### 下一步有三件事\n\n1. 加上 formatted raw 和 split 三个视图切换\n\n1. 把 blueprint transition 的 grid 和 glyph trace 做好\n\n"
    "1. 下周三之前 rollout 给 design team\n\n- [ ] 补齐 light 和 dark 双主题对比度测试\n\n- [ ] 验证 keyboard 和 reduced motion"
)
# What Qwen3-4B-Instruct-2507-4bit replied to EN_DEMO when the full note was in the prompt:
# the whole existing note first, then the new take (F1).
ECHO_REPLY = (
    '{"title":"voice mode 设计","blocks":[["h2","voice mode 设计"],["p","主要是解决在 BlockNote 里边说边记的问题。"],["h3","架构方面"],'
    '["p","我们默认跑本地的 qwen3 ASR 模型，formatter 也用本地的 LLM，零云端费用。如果本地服务没开就自动 fallback 到 web speech。","p",'
    '"另外 design lead 昨天说的一句话我觉得很关键，原话是：","quote","People should never lose what they actually said even after formatting。"],'
    '["h3","下一步有三件事"],["ol","加上 formatted raw 和 split 三个视图切换"],["ol","把 blueprint transition 的 grid 和 glyph trace 做好"],'
    '["ol","下周三之前 rollout 给 design team","ul","- [ ] 补齐 light 和 dark 双主题对比度测试","ul","- [ ] 验证 keyboard 和 reduced motion"],'
    '["p","Main issue is that the formatter sometimes turned a whole sentence into a heading. One reviewer said: i trust auto format way more when i can still see my exact words.","p",'
    '"Rollout plan:","p","Step one: ship the local server behind a flag","p","Step two: run a two week beta with the research team","p","Action items:",'
    '"todo","Fix the iOS 16 pixel textarea zoom","todo","Add a keyboard shortcut for replay transform"]]}'
)
# What the model replies to EN_DEMO after the fix (terms-only reference after the transcript).
CLEAN_EN_REPLY = (
    '{"title":"Voice mode product review","blocks":[["h2","Voice mode product review"],["p","People loved that the draft stays visible '
    'above the note and like the transcript showed up in under a second on the M5."],["p","The main issue is that the formatter sometimes '
    'turned a whole sentence into a heading."],["p","One reviewer said: i trust auto format way more when i can still see my exact words."],'
    '["h3","Rollout plan"],["ol","Step one: ship the local server behind a flag"],["ol","Step two: run a two week beta with the research team"],'
    '["h3","Action items"],["todo","Fix the iOS 16 pixel textarea zoom"],["todo","Add a keyboard shortcut for replay transform"]]}'
)
MIXED_REPLY = (
    '{"title":"open note editor 的voice mode设计","blocks":[["h2","open note editor 的voice mode设计"],["p","主要是解决在BlockNote里边说边记的问题。"],'
    '["h3","架构方面"],["p","我们默认跑本地的 qwen3 asr 模型，formatter也用本地的 llm，零云端费用。如果本地服务没开就自动fallback到web speech。"],'
    '["p","另外那个 design lead 昨天说的一句话我觉得很关键，原话是："],["quote","People should never lose what they actually said even after formatting。"],'
    '["h3","下一步有三件事"],["ol","第一，加上 formatted raw 和 split 三个视图切换"],["ol","第二，把 blueprint transition 的 grid 和 glyph trace 做好"],'
    '["ol","第三，下周三之前 rollout 给 design team。"],["todo","补齐 light 和 dark 双主题对比度测试"],["todo","验证 keyboard 和 reduced motion"]]}'
)
SPOKEN_FILLERS = {"um", "uh", "like", "you know", "那个", "嗯", "呃", "就是说", "然后呢"}


def _fake_llm_seq(*replies: str):
    llm = fmt.LocalLlmFormatter()
    llm.ready = True
    calls: list[list[dict]] = []
    queue = iter(replies)

    def generate(messages, max_tokens, prefix_messages=None):
        calls.append(messages)
        return next(queue)

    llm._generate = generate  # type: ignore[method-assign]
    return llm, calls


def _types(result):
    return [b["type"] + (str(b["level"]) if b["type"] == "heading" else "") for b in result["formattedBlocks"]]


# F1 -----------------------------------------------------------------------------------


def test_f1_note_context_is_reduced_to_terms_without_sentences_or_headings():
    reference = fmt.compact_note_context(NOTE_AFTER_MIXED)
    assert reference == "Terms used in the note: BlockNote, qwen3, ASR, LLM"
    assert len(reference) <= fmt.CONTEXT_MAX_CHARS
    for copied in ("里边说边记", "架构方面", "下一步有三件事", "People should never", "Research notes"):
        assert copied not in reference
    assert fmt.compact_note_context("") == "" and fmt.compact_note_context("plain words only.") == ""
    long_note = " ".join(f"Term{i}X" for i in range(200))
    assert len(fmt.compact_note_context(long_note)) <= fmt.CONTEXT_MAX_CHARS


def test_f1_prompt_keeps_the_transcript_first_and_the_reference_read_only():
    allowed = fmt._available(None)
    plain = fmt.build_messages(EN_DEMO, allowed=allowed)
    with_note = fmt.build_messages(EN_DEMO, allowed=allowed, existing_note_context=NOTE_AFTER_MIXED)
    # Same cached prefix with or without a note; only the last user turn differs.
    assert plain[:-1] == with_note[:-1]
    last = with_note[-1]["content"]
    assert last.startswith(f"Transcript:\n<<<\n{EN_DEMO}\n>>>\n\n")
    assert "Never copy or repeat it" in last and "BlockNote" in last
    assert "里边说边记" not in json.dumps(with_note, ensure_ascii=False).split(EN_DEMO)[-1]
    system = with_note[0]["content"]
    assert "Never copy or repeat anything from it" in system
    # The fixed example shows a reference that changes nothing in the blocks.
    shot = with_note[-3]["content"]
    assert "Terms used in the note:" in shot and json.loads(with_note[-2]["content"])["blocks"][0] == ["h2", "Pricing sync"]


def test_f1_echoed_note_blocks_are_stripped():
    _, blocks = fmt.parse_llm_output(ECHO_REPLY)
    kept, dropped = fmt.strip_context_echo(EN_DEMO, blocks, NOTE_AFTER_MIXED)
    assert dropped >= 8
    texts = " ".join(b[3] for b in kept)
    for copied in ("里边说边记", "架构方面", "三个视图切换", "People should never"):
        assert copied not in texts
    assert "Fix the iOS 16 pixel textarea zoom" in texts and "Rollout plan:" in texts
    # A genuine second take of the same words is never mistaken for an echo.
    _, same = fmt.parse_llm_output(MIXED_REPLY)
    assert fmt.strip_context_echo(MIXED_DEMO, same, NOTE_AFTER_MIXED)[1] == 0


def test_f1_second_take_retries_without_context_and_keeps_rich_structure():
    llm, calls = _fake_llm_seq(ECHO_REPLY, CLEAN_EN_REPLY)
    result = llm.format(EN_DEMO, existing_note_context=NOTE_AFTER_MIXED, new_id=ids())
    assert_valid(result, EN_DEMO)
    assert result["mode"] == "local-llm"
    assert llm.last_stats.attempts == 2 and llm.last_stats.extra["retriedWithoutContext"] is True
    assert "Reference" in calls[0][-1]["content"] and "Reference" not in calls[1][-1]["content"]
    assert _types(result) == [
        "heading2", "paragraph", "paragraph", "paragraph", "quote", "heading3",
        "numberedListItem", "numberedListItem", "heading3", "checkListItem", "checkListItem",
    ]
    texts = "\n".join(b["text"] for b in result["formattedBlocks"])
    assert "里边说边记" not in texts and "架构方面" not in texts
    blocks = result["formattedBlocks"]
    assert ("paragraph", "One reviewer said:") in [(b["type"], b["text"]) for b in blocks]
    assert ("quote", "I trust auto format way more when I can still see my exact words.") in [(b["type"], b["text"]) for b in blocks]
    assert "and like the" not in texts and "and the transcript showed up" in texts


def test_f1_second_take_with_context_needs_no_retry_when_the_model_behaves():
    llm, calls = _fake_llm_seq(CLEAN_EN_REPLY)
    result = llm.format(EN_DEMO, existing_note_context=NOTE_AFTER_MIXED, new_id=ids())
    assert result["mode"] == "local-llm" and llm.last_stats.attempts == 1 and len(calls) == 1
    assert "retriedWithoutContext" not in llm.last_stats.extra
    assert {"heading", "paragraph", "quote", "numberedListItem", "checkListItem"} <= {b["type"] for b in result["formattedBlocks"]}


def test_f1_echo_only_reply_is_rejected_then_formatted_alone():
    echo_only = json.dumps({"title": "", "blocks": [["h3", "架构方面"], ["p", "主要是解决在 BlockNote 里边说边记的问题。"]]}, ensure_ascii=False)
    llm, calls = _fake_llm_seq(echo_only, MIXED_REPLY)
    result = llm.format(MIXED_DEMO, existing_note_context="## 架构方面\n\n主要是解决在 BlockNote 里边说边记的问题。\n\nPlain words.", new_id=ids())
    # The mixed take repeats the note's words, so its blocks count as transcript, not echo.
    assert result["mode"] == "local-llm" and len(calls) >= 1
    llm, calls = _fake_llm_seq(echo_only, CLEAN_EN_REPLY)
    result = llm.format(EN_DEMO, existing_note_context=NOTE_AFTER_MIXED, new_id=ids())
    assert len(calls) == 2 and result["mode"] == "local-llm"
    assert "里边说边记" not in "".join(b["text"] for b in result["formattedBlocks"])


# F2 -----------------------------------------------------------------------------------

DEMO_EXPECTED = {
    "mixed": (
        "Open note editor 的 voice mode 设计",
        ["heading2", "paragraph", "heading3", "paragraph", "quote", "heading3", "numberedListItem", "numberedListItem",
         "numberedListItem", "checkListItem", "checkListItem"],
    ),
    "english": (
        "Voice mode product review",
        ["heading2", "paragraph", "quote", "heading3", "numberedListItem", "numberedListItem", "heading3",
         "checkListItem", "checkListItem"],
    ),
    "chinese": (
        "语音笔记项目的复盘",
        ["heading2", "paragraph", "bulletListItem", "bulletListItem", "heading3", "paragraph", "quote", "heading3",
         "numberedListItem", "numberedListItem", "numberedListItem", "heading3", "checkListItem", "checkListItem"],
    ),
}


@pytest.mark.parametrize(("name", "raw"), [("mixed", MIXED_DEMO), ("english", EN_DEMO), ("chinese", ZH_DEMO)])
def test_f2_heuristic_structures_unpunctuated_demo_transcripts(name, raw):
    assert fmt.is_unpunctuated(raw)
    result = fmt.format_heuristic(raw, new_id=ids())
    assert_valid(result, raw)
    title, types = DEMO_EXPECTED[name]
    assert _types(result) == types
    assert result["summaryTitle"] == title and result["mode"] == "heuristic"
    assert all(b.get("sourceSpan") for b in result["formattedBlocks"])
    assert result["inferenceMs"] < 200


def test_f2_heuristic_block_texts_match_the_browser_formatter():
    by_text = lambda raw: [(b["type"], b["text"]) for b in fmt.format_heuristic(raw, new_id=ids())["formattedBlocks"]]  # noqa: E731
    mixed = by_text(MIXED_DEMO)
    assert ("quote", "People should never lose what they actually said even after formatting.") in mixed
    assert [t for k, t in mixed if k == "numberedListItem"] == [
        "加上 formatted raw 和 split 三个视图切换", "把 blueprint transition 的 grid 和 glyph trace 做好", "下周三之前 rollout 给 design team",
    ]
    assert [t for k, t in mixed if k == "checkListItem"] == ["补齐 light 和 dark 双主题对比度测试", "验证 keyboard 和 reduced motion"]
    english = by_text(EN_DEMO)
    assert ("quote", "I trust auto format way more when I can still see my exact words.") in english
    assert [t for k, t in english if k == "numberedListItem"] == ["Ship the local server behind a flag", "Run a two week beta with the research team"]
    assert [t for k, t in english if k == "checkListItem"] == ["Fix the iOS 16 pixel textarea zoom", "Add a keyboard shortcut for replay transform"]
    chinese = by_text(ZH_DEMO)
    assert ("paragraph", "做得好的地方有两点：") in chinese and ("quote", "用户必须随时能看到自己原本说的话。") in chinese
    assert [t for k, t in chinese if k == "checkListItem"] == ["周五之前更新使用文档", "和设计确认蓝图动画的时长"]


def test_f2_unpunctuated_detection_keeps_punctuated_text_on_the_spoken_command_rules():
    for punctuated in (EN_RAW, ZH_RAW, MIXED_RAW, "Heading: Launch plan. Todo: email the design team."):
        assert not fmt.is_unpunctuated(punctuated)
    assert not fmt.is_unpunctuated("so we ship it")  # too short to judge
    assert fmt.is_unpunctuated(SHORT_CLIP)
    short = fmt.format_heuristic(SHORT_CLIP, new_id=ids())
    assert _types(short) == ["paragraph", "paragraph"] or _types(short) == ["paragraph"]


def test_f2_format_voice_heuristic_endpoint_on_an_unpunctuated_transcript(client):
    response = client.post("/format-voice?engine=heuristic", json={"rawTranscript": MIXED_DEMO})
    assert response.status_code == 200
    body = response.json()
    assert body["mode"] == "heuristic" and len(body["formattedBlocks"]) == 11
    assert {"heading", "paragraph", "quote", "numberedListItem", "checkListItem"} <= {b["type"] for b in body["formattedBlocks"]}


# F3 -----------------------------------------------------------------------------------


def _assert_honest_kinds(corrections):
    for c in corrections:
        if c["kind"] == "filler":
            assert c["from"].lower() in SPOKEN_FILLERS or c["to"], c  # a stutter keeps one copy ("we we" -> "we")
        if c["kind"] == "spelling":
            assert c["to"], c  # a deleted cue is never a recognition fix
            assert not re.search(r"首先|其次|第[一二三]|step (one|two)|action items|所以", c["from"], re.I), c


def test_f3_diff_corrections_separate_fillers_from_cues_and_title_lead_ins():
    raw = "um 那个今天过一下 voice mode设计 首先是架构方面 所以下一步有三件事"
    out = fmt.diff_corrections(raw, ["Voice mode 设计", "架构方面", "下一步有三件事："])
    _assert_honest_kinds(out)
    fillers = [c["from"] for c in out if c["kind"] == "filler"]
    assert fillers == ["um", "那个"]
    structure = [c["from"] for c in out if c["kind"] == "structure"]
    assert "今天过一下" in structure and "所以" in structure
    assert not any("首先" in c["from"] for c in out if c["kind"] != "structure")


def test_f3_llm_corrections_on_the_demo_samples_are_honest():
    for raw, reply in ((MIXED_DEMO, MIXED_REPLY), (EN_DEMO, CLEAN_EN_REPLY)):
        result = _fake_llm(reply).format(raw, new_id=ids())
        corrections = result["corrections"]
        _assert_honest_kinds(corrections)
        fillers = {c["from"].lower() for c in corrections if c["kind"] == "filler"}
        assert fillers <= SPOKEN_FILLERS, fillers
    en = _fake_llm(CLEAN_EN_REPLY).format(EN_DEMO, new_id=ids())["corrections"]
    assert {c["from"] for c in en if c["kind"] == "filler"} == {"uh", "like"}
    assert not any(c["from"] in ("today", "quick notes from the") and c["kind"] == "filler" for c in en)
    mixed = _fake_llm(MIXED_REPLY).format(MIXED_DEMO, new_id=ids())["corrections"]
    assert {"um", "那个"} <= {c["from"] for c in mixed if c["kind"] == "filler"}
    assert any(c["kind"] == "structure" and "今天过一下" in c["from"] for c in mixed)


@pytest.mark.parametrize("raw", [MIXED_DEMO, EN_DEMO, ZH_DEMO])
def test_f3_heuristic_corrections_on_the_demo_samples_are_honest(raw):
    corrections = fmt.format_heuristic(raw, new_id=ids())["corrections"]
    _assert_honest_kinds(corrections)
    assert {c["from"].lower() for c in corrections if c["kind"] == "filler"} <= SPOKEN_FILLERS
    cues = " ".join(c["from"] for c in corrections if c["kind"] == "structure")
    for cue in {"mixed": ("首先是架构方面", "第一", "待办"), "english": ("step one", "todo", "rollout plan"),
                "chinese": ("第一个是", "第一", "待办事项")}["mixed" if raw is MIXED_DEMO else "english" if raw is EN_DEMO else "chinese"]:
        assert cue in cues, (cue, cues)


def test_f1_one_leaked_note_block_never_reaches_the_note():
    # A good reply plus one block copied from the note passes the word check on its own,
    # so only the echo guard keeps the note's sentence out of the new blocks.
    data = json.loads(CLEAN_EN_REPLY)
    data["blocks"].insert(2, ["p", "主要是解决在 BlockNote 里边说边记的问题。"])
    leaky = json.dumps(data, ensure_ascii=False)
    llm, calls = _fake_llm_seq(leaky, "not json")
    result = llm.format(EN_DEMO, existing_note_context=NOTE_AFTER_MIXED, new_id=ids())
    texts = "\n".join(b["text"] for b in result["formattedBlocks"])
    assert "里边说边记" not in texts
    assert result["mode"] == "local-llm" and llm.last_stats.extra["contextEchoBlocks"] == 1
    # The clean retry failed, so the stripped first reply is used.
    assert len(calls) == 2 and _types(result)[0] == "heading2"
