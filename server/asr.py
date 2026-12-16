"""Local speech recognition on Apple Silicon with mlx-audio.

Primary model: ``mlx-community/Qwen3-ASR-1.7B-8bit`` (English, Chinese, and
Chinese-English code-switching in one pass). If it cannot load, the engine falls back
to ``Qwen3-ASR-0.6B-8bit`` and then ``whisper-large-v3-turbo``.

Audio arrives as browser MediaRecorder WebM/Opus or MP4, WAV, OGG, FLAC, MP3, or raw
16 kHz mono int16 PCM, and is decoded to 16 kHz mono float32.
"""

from __future__ import annotations

import io
import os
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass
from math import gcd
from typing import Any, Optional, Sequence

import numpy as np

from formatter import detect_languages

SAMPLE_RATE = 16_000
MIN_DURATION_S = 0.15
SILENCE_PEAK = 0.0015

DEFAULT_ASR_MODEL = "mlx-community/Qwen3-ASR-1.7B-8bit"
FAST_ASR_MODEL = "mlx-community/Qwen3-ASR-0.6B-8bit"
WHISPER_ASR_MODEL = "mlx-community/whisper-large-v3-turbo-asr-fp16"
DEFAULT_FALLBACKS = (FAST_ASR_MODEL, WHISPER_ASR_MODEL)

_PCM_TYPES = (
    "audio/pcm",
    "audio/l16",
    "audio/raw",
    "audio/x-raw",
    "application/octet-stream",
)
_EXT_BY_KIND = {
    "webm": ".webm",
    "mp4": ".m4a",
    "ogg": ".ogg",
    "wav": ".wav",
    "mp3": ".mp3",
    "flac": ".flac",
}


class AudioDecodeError(ValueError):
    """The upload is not audio we can decode."""


# --------------------------------------------------------------------------------------
# Decoding
# --------------------------------------------------------------------------------------


def find_ffmpeg() -> Optional[str]:
    env = os.environ.get("VOICE_FFMPEG")
    if env and os.path.exists(env):
        return env
    found = shutil.which("ffmpeg")
    if found:
        return found
    for candidate in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"):
        if os.path.exists(candidate):
            return candidate
    return None


def sniff_container(data: bytes) -> str:
    head = data[:16]
    if head[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "wav"
    if head[:4] == b"OggS":
        return "ogg"
    if head[:4] == b"\x1a\x45\xdf\xa3":
        return "webm"
    if data[4:8] == b"ftyp":
        return "mp4"
    if head[:4] == b"fLaC":
        return "flac"
    if head[:3] == b"ID3" or (
        len(head) > 1 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0
    ):
        return "mp3"
    return "unknown"


def _content_type_rate(content_type: Optional[str]) -> Optional[int]:
    if not content_type:
        return None
    for part in content_type.split(";")[1:]:
        key, _, value = part.strip().partition("=")
        if key.lower() == "rate" and value.isdigit():
            return int(value)
    return None


def resample(
    audio: np.ndarray, orig_sr: int, target_sr: int = SAMPLE_RATE
) -> np.ndarray:
    if orig_sr == target_sr or audio.size == 0:
        return audio.astype(np.float32, copy=False)
    from scipy.signal import resample_poly

    g = gcd(orig_sr, target_sr)
    return resample_poly(audio, target_sr // g, orig_sr // g).astype(np.float32)


def _decode_pcm(data: bytes, sample_rate: int) -> np.ndarray:
    usable = len(data) - (len(data) % 2)
    pcm = np.frombuffer(data[:usable], dtype="<i2").astype(np.float32) / 32768.0
    return resample(pcm, sample_rate)


def _decode_soundfile(data: bytes) -> np.ndarray:
    import soundfile as sf

    audio, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    return resample(audio.mean(axis=1), int(sr))


def _decode_ffmpeg(data: bytes, kind: str, filename: Optional[str]) -> np.ndarray:
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise AudioDecodeError(
            "ffmpeg is not installed. Install it with `brew install ffmpeg` to decode WebM, MP4 and OGG audio."
        )
    ext = _EXT_BY_KIND.get(kind) or (os.path.splitext(filename or "")[1] or ".bin")
    with tempfile.TemporaryDirectory(prefix="open-note-voice-") as tmp:
        src = os.path.join(tmp, f"input{ext}")
        try:
            with open(src, "wb") as f:
                f.write(data)
            proc = subprocess.run(
                [
                    ffmpeg,
                    "-nostdin",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-i",
                    src,
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    str(SAMPLE_RATE),
                    "-f",
                    "f32le",
                    "-acodec",
                    "pcm_f32le",
                    "pipe:1",
                ],
                capture_output=True,
                timeout=120,
                check=False,
            )
        finally:
            # TemporaryDirectory removes the folder; this keeps the audio bytes off disk
            # even if the interpreter dies before the context manager exits.
            try:
                os.remove(src)
            except OSError:
                pass
    out = proc.stdout[: len(proc.stdout) - (len(proc.stdout) % 4)]
    if proc.returncode != 0 and not out:
        message = proc.stderr.decode("utf-8", "replace").strip().splitlines()[-1:] or [
            "unknown error"
        ]
        raise AudioDecodeError(f"ffmpeg could not decode the audio: {message[0][:300]}")
    # A MediaRecorder upload taken mid-recording can end in a partial cluster; keep what decoded.
    return np.frombuffer(out, dtype="<f4").astype(np.float32)


def decode_audio(
    data: bytes,
    *,
    content_type: Optional[str] = None,
    filename: Optional[str] = None,
    sample_rate: int = SAMPLE_RATE,
) -> np.ndarray:
    """Decode an upload to 16 kHz mono float32 in [-1, 1]."""

    if not data:
        return np.zeros(0, dtype=np.float32)
    kind = sniff_container(data)
    ctype = (content_type or "").split(";")[0].strip().lower()
    if kind == "unknown":
        name = (filename or "").lower()
        if ctype in _PCM_TYPES or name.endswith((".pcm", ".raw")) or not ctype:
            rate = _content_type_rate(content_type) or sample_rate
            return _decode_pcm(data, rate)
        return _decode_ffmpeg(data, kind, filename)
    if kind in ("wav", "flac", "ogg", "mp3"):
        try:
            return _decode_soundfile(data)
        except Exception:  # noqa: BLE001 - fall through to ffmpeg for exotic codecs
            if not find_ffmpeg():
                raise AudioDecodeError(f"could not decode {kind} audio") from None
    return _decode_ffmpeg(data, kind, filename)


def is_silent(audio: np.ndarray) -> bool:
    return audio.size == 0 or float(np.max(np.abs(audio))) < SILENCE_PEAK


# --------------------------------------------------------------------------------------
# Engine
# --------------------------------------------------------------------------------------

_QWEN_LANGUAGE = {"en": "English", "zh": "Chinese"}


def parse_hotwords(value: Any) -> list[str]:
    """Accept a JSON array or a comma-separated string (ASCII or Chinese commas)."""

    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        items = [str(v) for v in value]
    else:
        text = str(value).strip()
        if not text:
            return []
        if text.startswith("["):
            import json

            try:
                parsed = json.loads(text)
                items = [str(v) for v in parsed] if isinstance(parsed, list) else [text]
            except json.JSONDecodeError:
                items = [text]
        else:
            import re

            items = re.split(r"[,，、\n]", text)
    seen: list[str] = []
    for item in items:
        word = item.strip()
        if word and word not in seen:
            seen.append(word[:64])
    return seen[:100]


@dataclass
class AsrAttempt:
    model: str
    error: Optional[str] = None
    load_ms: Optional[int] = None


class AsrEngine:
    """Owns one mlx-audio STT model. All methods that touch MLX run on one thread."""

    def __init__(
        self,
        model_id: str = DEFAULT_ASR_MODEL,
        fallbacks: Sequence[str] = DEFAULT_FALLBACKS,
    ):
        self.candidates: list[str] = [model_id] + [
            m for m in fallbacks if m and m != model_id
        ]
        self.model_id = model_id
        self.model: Any = None
        self.ready = False
        self.loading = False
        self.error: Optional[str] = None
        self.attempts: list[AsrAttempt] = []
        self.load_ms: Optional[int] = None
        self.warmup_ms: Optional[int] = None

    @property
    def engine(self) -> str:
        return "mlx-audio"

    @property
    def is_whisper(self) -> bool:
        return "whisper" in self.model_id.lower()

    def download(self, model_id: str) -> None:
        from huggingface_hub import snapshot_download

        snapshot_download(model_id)

    def load_candidate(self, model_id: str) -> None:
        """Load and warm one model. Raises on failure; the caller moves to the next one."""

        from mlx_audio.stt.utils import load_model

        t0 = time.perf_counter()
        self.model_id = model_id
        model = load_model(model_id)
        load_ms = int((time.perf_counter() - t0) * 1000)
        self.model = model
        t1 = time.perf_counter()
        rng = np.random.default_rng(0)
        warm = (rng.standard_normal(SAMPLE_RATE) * 0.01).astype(np.float32)
        self._generate(warm, None, [], max_tokens=8)
        self.warmup_ms = int((time.perf_counter() - t1) * 1000)
        self.load_ms = load_ms
        self.ready = True
        self.error = None

    def _generate(
        self,
        audio: np.ndarray,
        language: Optional[str],
        hotwords: list[str],
        max_tokens: int,
    ) -> Any:
        if self.is_whisper:
            kwargs: dict[str, Any] = {"language": language, "verbose": False}
            if hotwords:
                kwargs["initial_prompt"] = ", ".join(hotwords)
            return self.model.generate(audio, **kwargs)
        qwen_language = _QWEN_LANGUAGE.get(language) if language else None
        return self.model.generate(
            audio,
            language=qwen_language,
            hotwords=hotwords or None,
            max_tokens=max_tokens,
            temperature=0.0,
        )

    def transcribe(
        self,
        audio: np.ndarray,
        language_mode: str = "auto",
        hotwords: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        """Transcribe 16 kHz mono audio. ``language_mode`` is auto, en, zh or zh-en."""

        if not self.ready or self.model is None:
            raise RuntimeError("ASR model is not loaded")
        duration_s = audio.size / SAMPLE_RATE
        language = (
            None if language_mode in ("auto", "zh-en", "", None) else language_mode
        )
        max_tokens = int(min(8192, max(96, duration_s * 16 + 48)))
        t0 = time.perf_counter()
        out = self._generate(audio, language, hotwords or [], max_tokens)
        inference_s = time.perf_counter() - t0

        raw_text = (getattr(out, "text", "") or "").strip()
        text = " ".join(raw_text.split())
        model_langs = getattr(out, "language", None)
        if isinstance(model_langs, str):
            model_langs = [model_langs]
        segments: list[dict[str, Any]] = []
        for seg in getattr(out, "segments", None) or []:
            seg_text = " ".join(str(seg.get("text", "")).split())
            if not seg_text:
                continue
            seg_lang = detect_languages(seg_text)["language"]
            segments.append(
                {
                    "start": round(float(seg.get("start", 0.0)), 3),
                    "end": round(float(seg.get("end", duration_s)), 3),
                    "text": seg_text,
                    "language": seg_lang,
                }
            )
        if text and not segments:
            segments.append(
                {
                    "start": 0.0,
                    "end": round(duration_s, 3),
                    "text": text,
                    "language": detect_languages(text)["language"],
                }
            )

        detected = detect_languages(text)
        langs = list(detected["detectedLanguages"])
        overall = detected["language"]
        if text and not langs:
            # Digits only: trust the model's language tag.
            tag = next((str(t) for t in (model_langs or []) if t), "")
            if tag.lower().startswith(("chinese", "cantonese", "zh")):
                langs, overall = ["zh"], "zh"
            elif tag:
                langs, overall = ["en"], "en"
        return {
            "text": text,
            "rawText": raw_text,
            "segments": segments,
            "language": overall,
            "detectedLanguages": langs,
            "durationMs": int(round(duration_s * 1000)),
            "inferenceMs": int(round(inference_s * 1000)),
            "rtf": round(inference_s / duration_s, 4) if duration_s > 0 else 0.0,
            "model": self.model_id,
            "_modelLanguages": [str(t) for t in (model_langs or []) if t],
            "_generationTokens": int(getattr(out, "generation_tokens", 0) or 0),
        }


def empty_result(duration_s: float, model: str) -> dict[str, Any]:
    return {
        "text": "",
        "rawText": "",
        "segments": [],
        "language": "en",
        "detectedLanguages": [],
        "durationMs": int(round(duration_s * 1000)),
        "inferenceMs": 0,
        "rtf": 0.0,
        "model": model,
    }
