"""Makes recording.jsonl and journal.jsonl with the real voice runtime and an engine that reads from a script.

    pip install "open-local-voice-runtime @ git+https://github.com/phil8-li/open-local-voice-runtime"
    python fixtures/make_recording.py

It takes as long as the recording, about 70 seconds: the runtime sends partial text only at the speed of speech. The
audio is a tone, and all text is invented. No microphone, no model, no network.
"""
from array import array
import json
import math
from pathlib import Path
import shutil
import sys
import tempfile
import time

from local_voice_runtime import (
    SAMPLE_RATE, Commit, EnergyVad, EngineInfo, Journal, LiveSession, Partial, Recognition, to_wire,
)

RECORDING = "garden-open-day"
HERE = Path(__file__).parent
CHUNK = SAMPLE_RATE // 50
# Sentence and pause after it in seconds. None is audio that the device lost.
SCRIPT = (
    ("Let's plan the open day for the garden.", 0.9),
    ("We open the gate at ten and close at four.", 0.8),
    ("Mira brings the tables on Friday evening.", 2.7),
    ("The seed swap needs two people at the door.", 0.8),
    ("Please write the names of the plants on the cards.", 0.9),
    (None, 3.2),
    ("So we have water near the second bed.", 2.6),
    ("下午有一个给孩子的种植活动。", 0.9),
    ("我们需要三十个小花盆。", 0.8),
    ("请大家带上自己的水杯。", 2.5),
    ("If it rains, we move everything into the barn.", 0.8),
    ("Tomas checks the weather on Thursday.", 0.9),
    ("That is all for today.", 0.9),
)
MISHEARD = {"ten": "then", "four": "for", "seed": "seat", "barn": "bar"}  # Only while it is the last word of a partial.


def is_chinese(text):
    return any("\u4e00" <= char <= "\u9fff" for char in text)


def seconds_of(text):
    return len(text) * 0.24 if is_chinese(text) else 0.5 + len(text.split()) * 0.32


class ScriptedEngine:
    """Knows what is said at each position, and says as much of it as the clip is long."""

    info = EngineInfo("scripted", languages=("en", "zh"))

    def __init__(self, sentences):
        self.sentences = sentences  # (start sample, text)

    def run(self, request):
        end = request.start_sample + len(request.pcm) // 2
        said = [entry for entry in self.sentences if request.start_sample < entry[0] + SAMPLE_RATE // 4 and entry[0] < end]
        if not said or not any(request.pcm):
            return Recognition("")
        start, text = said[0]
        language = "zh" if is_chinese(text) else "en"
        if request.final:
            return Recognition(text, language=language)
        words = list(text) if language == "zh" else text.split()
        heard = words[:max(1, round(len(words) * (end - start) / SAMPLE_RATE / seconds_of(text)))]
        if len(heard) < len(words):
            heard[-1] = MISHEARD.get(heard[-1], heard[-1])
        return Recognition(("" if language == "zh" else " ").join(heard), language=language)

    def close(self):
        pass


def audio():
    """The script as chunks of PCM. A chunk without audio is a number of lost samples."""
    position, sentences, chunks = round(0.6 * SAMPLE_RATE), [], [bytes(round(0.6 * SAMPLE_RATE) * 2)]
    for text, pause in SCRIPT:
        if text is None:
            chunks.append(round(pause * SAMPLE_RATE))
            position += chunks[-1]
            continue
        length = round(seconds_of(text) * SAMPLE_RATE)
        sentences.append((position, text))
        tone = array("h", (round(9000 * math.sin(2 * math.pi * 220 * n / SAMPLE_RATE)) for n in range(length)))
        if sys.byteorder == "big":
            tone.byteswap()
        chunks += [tone.tobytes(), bytes(round(pause * SAMPLE_RATE) * 2)]
        position += length + round(pause * SAMPLE_RATE)
    return sentences, chunks


def main():
    sentences, chunks = audio()
    lines, received = [], 0

    def write(event):
        """The lines that `local-voice-live stream` writes: the length of the input comes before the text of it."""
        nonlocal received
        if isinstance(event, (Partial, Commit)) and event.end_sample > received:
            received = event.end_sample
            lines.append({"type": "input", "recordingId": RECORDING, "endSample": received})
        lines.append(to_wire(event, RECORDING))

    with tempfile.TemporaryDirectory(dir=HERE) as folder:
        with Journal.open(folder, RECORDING) as journal:
            began, fed = time.monotonic(), 0
            with LiveSession(lambda: ScriptedEngine(sentences), vad=EnergyVad(), recording_id=RECORDING, on_event=write, store=journal) as session:
                for chunk in chunks:
                    if isinstance(chunk, int):
                        session.skip(chunk, "device-changed")
                        fed += chunk
                        continue
                    for at in range(0, len(chunk), 2 * CHUNK):
                        part = chunk[at:at + 2 * CHUNK]
                        session.feed(part, timeout=None)
                        fed += len(part) // 2
                        time.sleep(max(0, began + fed / SAMPLE_RATE - time.monotonic()))
                report = session.finish()
            shutil.copyfile(journal.path, HERE / "journal.jsonl")
    (HERE / "recording.jsonl").write_text("".join(json.dumps(line, ensure_ascii=False, separators=(",", ":")) + "\n" for line in lines), encoding="utf-8")
    print(f"{report.state}: {len(lines)} lines, {report.commits} segments, {report.gaps} gaps, {report.end_sample / SAMPLE_RATE:.1f} s")


if __name__ == "__main__":
    main()
