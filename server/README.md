# Open Note voice server

Local speech-to-text and note formatting for `@phil8-li/open-note-editor`. English, 中文, and
Chinese-English code-switching. Runs on Apple Silicon with MLX: no cloud, no API key, no PyTorch.

```bash
node scripts/voice-server.mjs            # from the package root; serves http://127.0.0.1:8765
node scripts/voice-server.mjs --check    # verify uv, Python 3.12 and the server imports
node scripts/voice-server.mjs --help     # all flags (--fast, --heuristic-only, --with-demo, ...)
```

The launcher runs `uv sync` when `server/.venv` is missing or stale, then
`uv run --project server --python 3.12 uvicorn app:app`. The first start downloads the models
(about 4.4 GB) into `~/.cache/huggingface`.

## Models

| Role | Default | Fallback |
| --- | --- | --- |
| Speech to text | `mlx-community/Qwen3-ASR-1.7B-8bit` | `Qwen3-ASR-0.6B-8bit`, then `whisper-large-v3-turbo-asr-fp16`, tried in order when a model fails to load |
| Formatter | `mlx-community/Qwen3-4B-Instruct-2507-4bit` | Built-in bilingual heuristic formatter (`formatter.py`), used while the LLM loads, when it is off, or when its output fails validation |

## Endpoints

- `GET /health` answers at once, also while models load.
- `POST /transcribe` takes multipart (`audio` or `file`, `language`, `interim`, `hotwords`) or a raw
  audio body. WebM/Opus, MP4, OGG, WAV, FLAC, MP3, or raw 16 kHz int16 PCM. Returns 503 while the
  ASR model loads and 429 when an interim upload waits more than 2.5 s for the GPU.
- `POST /format-voice` takes `{rawTranscript, language?, existingNoteContext?, availableBlockTypes?}`
  and returns `VoiceFormatResult` (`formattedBlocks`, `corrections`, `detectedLanguages`, `mode`, ...).
  `?engine=heuristic` forces the heuristic formatter.

CORS allows `http://localhost:*` and `http://127.0.0.1:*` only.

## Settings

| Variable | Default | Effect |
| --- | --- | --- |
| `VOICE_SERVER_HOST`, `VOICE_SERVER_PORT` | `127.0.0.1`, `8765` | Bind address |
| `VOICE_ASR_MODEL` | `mlx-community/Qwen3-ASR-1.7B-8bit` | Speech model |
| `VOICE_ASR_FALLBACK_MODELS` | 0.6B, Whisper turbo | Comma-separated fallback chain |
| `VOICE_LLM_MODEL` | `mlx-community/Qwen3-4B-Instruct-2507-4bit` | Formatter model |
| `VOICE_FORMATTER_MODE` | `auto` | `heuristic` skips the LLM |
| `VOICE_PRELOAD` | `1` | `0` loads models on the first request |
| `VOICE_HOTWORDS` | empty | Default vocabulary for every transcription |

## Tests

```bash
cd server && uv run pytest test_server.py -q    # no model download or GPU needed
```

## Lock file

`uv.lock` names the public Python index only, so every machine can install from it. If your machine uses a package
mirror, uv rewrites the file with the mirror's address: do not commit that. To change a dependency, run
`uv lock --default-index https://pypi.org/simple`. `npm test` checks the file.
