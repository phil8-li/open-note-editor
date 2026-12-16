"""Pydantic v2 models for the local voice server HTTP contract.

The shapes mirror the TypeScript types in ``src/voice.ts`` (VoiceTranscriptionResult,
VoiceFormatRequest, VoiceFormatResult, VoiceServerHealth). Optional fields that are
``None`` are dropped from responses so ``level`` only appears on headings and
``checked`` only on check list items.
"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

BlockType = Literal[
    "heading",
    "paragraph",
    "bulletListItem",
    "numberedListItem",
    "checkListItem",
    "quote",
]
BLOCK_TYPES: tuple[str, ...] = (
    "heading",
    "paragraph",
    "bulletListItem",
    "numberedListItem",
    "checkListItem",
    "quote",
)
DetectedLanguage = Literal["en", "zh"]
TranscriptLanguage = Literal["en", "zh", "mixed"]
LanguageMode = Literal["auto", "en", "zh", "zh-en"]
CorrectionKind = Literal["filler", "punctuation", "spelling", "spacing", "structure"]
FormatterMode = Literal["local-llm", "heuristic"]


class _Model(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")


class SourceSpan(_Model):
    start: int = Field(ge=0)
    end: int = Field(ge=0)
    rawText: str


class FormattedBlock(_Model):
    id: str
    type: BlockType
    level: Optional[Literal[2, 3]] = None
    checked: Optional[bool] = None
    text: str
    sourceSpan: Optional[SourceSpan] = None


class Correction(_Model):
    from_: str = Field(alias="from")
    to: str
    kind: CorrectionKind


class FormatRequest(_Model):
    rawTranscript: str = Field(max_length=200_000)
    language: LanguageMode = "auto"
    existingNoteContext: Optional[str] = None
    availableBlockTypes: Optional[list[BlockType]] = None

    @field_validator("language", mode="before")
    @classmethod
    def _lower_language(cls, value: object) -> object:
        if value is None or value == "":
            return "auto"
        return str(value).strip().lower()


class FormatResponse(_Model):
    formattedBlocks: list[FormattedBlock]
    corrections: list[Correction]
    summaryTitle: Optional[str] = None
    detectedLanguages: list[DetectedLanguage]
    mode: FormatterMode
    inferenceMs: int
    model: str


class TranscriptSegment(_Model):
    start: float
    end: float
    text: str
    language: TranscriptLanguage


class TranscribeResponse(_Model):
    text: str
    rawText: str
    segments: list[TranscriptSegment]
    language: TranscriptLanguage
    detectedLanguages: list[DetectedLanguage]
    durationMs: int
    inferenceMs: int
    rtf: float
    model: str


class AsrHealth(_Model):
    ready: bool
    model: str
    engine: str
    loading: bool
    error: Optional[str] = None


class FormatterHealth(_Model):
    ready: bool
    model: str
    engine: Literal["mlx-lm", "heuristic"]
    mode: FormatterMode
    loading: bool = False
    error: Optional[str] = None


class HealthResponse(_Model):
    ok: bool
    asr: AsrHealth
    formatter: FormatterHealth
    languages: list[str]


def dump(model: BaseModel) -> dict:
    """Serialize with aliases (``from``) and without ``None`` optionals."""

    return model.model_dump(by_alias=True, exclude_none=True)
