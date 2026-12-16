"""Open Note local voice server.

FastAPI app on 127.0.0.1:8765 with three routes:

- ``GET /health``        readiness of the ASR model and the formatter (answers at once)
- ``POST /transcribe``   audio -> verbatim transcript with en / zh / mixed detection
- ``POST /format-voice`` transcript -> structured note blocks (local LLM, else heuristic)

All MLX work (model loading and inference) runs on one dedicated thread behind one
``asyncio.Lock``, so ASR and the LLM never compete for the Metal GPU.

Run: ``uv run uvicorn app:app --host 127.0.0.1 --port 8765`` (or ``node ../scripts/voice-server.mjs``).
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from typing import Any, Callable, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import ValidationError

import asr as asr_mod
from formatter import (
    DEFAULT_LLM_MODEL,
    HEURISTIC_MODEL,
    LocalLlmFormatter,
    format_heuristic,
)
from schemas import (
    FormatRequest,
    FormatResponse,
    HealthResponse,
    TranscribeResponse,
    dump,
)

log = logging.getLogger("open-note-voice")
if not log.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("[voice] %(message)s"))
    log.addHandler(_handler)
    log.setLevel(logging.INFO)
    log.propagate = False

LANGUAGE_MODES = ("auto", "en", "zh", "zh-en")
CORS_ORIGIN_REGEX = r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$"
MAX_UPLOAD_BYTES = 200 * 1024 * 1024


def _env_flag(name: str, default: bool) -> bool:
    value = os.environ.get(name)
    if value is None or value.strip() == "":
        return default
    return value.strip().lower() not in ("0", "false", "no", "off")


class Settings:
    def __init__(self) -> None:
        self.asr_model = (
            os.environ.get("VOICE_ASR_MODEL", asr_mod.DEFAULT_ASR_MODEL).strip()
            or asr_mod.DEFAULT_ASR_MODEL
        )
        fallbacks = os.environ.get("VOICE_ASR_FALLBACK_MODELS")
        self.asr_fallbacks = (
            [m.strip() for m in fallbacks.split(",") if m.strip()]
            if fallbacks is not None
            else list(asr_mod.DEFAULT_FALLBACKS)
        )
        self.llm_model = (
            os.environ.get("VOICE_LLM_MODEL", DEFAULT_LLM_MODEL).strip()
            or DEFAULT_LLM_MODEL
        )
        mode = os.environ.get("VOICE_FORMATTER_MODE", "auto").strip().lower()
        self.formatter_mode = (
            mode if mode in ("auto", "heuristic", "local-llm") else "auto"
        )
        self.preload = _env_flag("VOICE_PRELOAD", True)
        self.asr_wait_s = float(os.environ.get("VOICE_ASR_WAIT_SECONDS", "2"))
        self.interim_wait_s = float(os.environ.get("VOICE_INTERIM_WAIT_SECONDS", "2.5"))
        self.default_hotwords = asr_mod.parse_hotwords(os.environ.get("VOICE_HOTWORDS"))


class ServerState:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.asr = asr_mod.AsrEngine(settings.asr_model, settings.asr_fallbacks)
        self.llm: Optional[LocalLlmFormatter] = (
            None
            if settings.formatter_mode == "heuristic"
            else LocalLlmFormatter(settings.llm_model)
        )
        self.gpu_lock = asyncio.Lock()
        self.mlx = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx")
        self.warmup_task: Optional[asyncio.Task[None]] = None
        self.started = time.time()

    async def run_mlx(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self.mlx, lambda: fn(*args, **kwargs))

    def start_warmup(self) -> None:
        if self.warmup_task is None:
            self.warmup_task = asyncio.create_task(self._warmup())

    async def _warmup(self) -> None:
        await self._load_asr()
        if self.llm is not None:
            await self._load_llm()

    async def _load_asr(self) -> None:
        engine = self.asr
        engine.loading = True
        try:
            for candidate in engine.candidates:
                t0 = time.perf_counter()
                attempt = asr_mod.AsrAttempt(candidate)
                engine.attempts.append(attempt)
                engine.model_id = candidate
                try:
                    log.info("ASR: fetching %s", candidate)
                    await asyncio.to_thread(engine.download, candidate)
                    async with self.gpu_lock:
                        await self.run_mlx(engine.load_candidate, candidate)
                    attempt.load_ms = int((time.perf_counter() - t0) * 1000)
                    log.info(
                        "ASR ready: %s (load %s ms, warm-up %s ms)",
                        candidate,
                        engine.load_ms,
                        engine.warmup_ms,
                    )
                    return
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001 - try the next model
                    attempt.error = f"{type(exc).__name__}: {exc}"[:400]
                    engine.error = f"{candidate}: {attempt.error}"
                    engine.model = None
                    engine.ready = False
                    log.warning("ASR: %s failed to load: %s", candidate, attempt.error)
            engine.model_id = engine.candidates[0]
            engine.error = (
                "; ".join(f"{a.model}: {a.error}" for a in engine.attempts if a.error)[
                    :800
                ]
                or "no ASR model loaded"
            )
        finally:
            engine.loading = False

    async def _load_llm(self) -> None:
        llm = self.llm
        if llm is None:
            return
        llm.loading = True
        try:
            log.info("Formatter: fetching %s", llm.model_id)
            await asyncio.to_thread(llm.download)
            async with self.gpu_lock:
                await self.run_mlx(llm.load)
            log.info(
                "Formatter ready: %s (load + warm-up %s ms)", llm.model_id, llm.load_ms
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - heuristic formatter keeps serving
            llm.error = llm.error or f"{type(exc).__name__}: {exc}"[:400]
            log.warning(
                "Formatter: %s unavailable, serving the heuristic formatter: %s",
                llm.model_id,
                llm.error,
            )
        finally:
            llm.loading = False

    def health(self) -> dict[str, Any]:
        engine = self.asr
        llm = self.llm
        llm_ready = bool(llm and llm.ready)
        formatter = {
            "ready": True,
            "model": llm.model_id if llm_ready and llm else HEURISTIC_MODEL,
            "engine": "mlx-lm" if llm_ready else "heuristic",
            "mode": "local-llm" if llm_ready else "heuristic",
            "loading": bool(llm and llm.loading),
            "error": llm.error if llm else None,
        }
        loading = engine.loading or (
            not engine.ready
            and engine.error is None
            and self.warmup_task is not None
            and not self.warmup_task.done()
        )
        body = {
            "ok": True,
            "asr": {
                "ready": engine.ready,
                "model": engine.model_id,
                "engine": engine.engine,
                "loading": loading,
                "error": None if engine.ready else engine.error,
            },
            "formatter": formatter,
            "languages": list(LANGUAGE_MODES),
        }
        return HealthResponse.model_validate(body).model_dump()


def _bool(value: Any) -> bool:
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def create_app() -> FastAPI:
    settings = Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        state = ServerState(settings)
        app.state.voice = state
        log.info(
            "Open Note voice server: ASR %s, formatter %s (%s), preload %s",
            settings.asr_model,
            settings.llm_model if state.llm else HEURISTIC_MODEL,
            settings.formatter_mode,
            settings.preload,
        )
        if settings.preload:
            state.start_warmup()
        try:
            yield
        finally:
            if state.warmup_task and not state.warmup_task.done():
                state.warmup_task.cancel()
                try:
                    await state.warmup_task
                except BaseException:  # noqa: BLE001
                    pass
            state.mlx.shutdown(wait=False, cancel_futures=True)

    app = FastAPI(title="Open Note voice server", version="0.1.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=CORS_ORIGIN_REGEX,
        allow_methods=["*"],
        allow_headers=["*"],
        allow_credentials=False,
        max_age=600,
    )

    def state_of(request: Request) -> ServerState:
        return request.app.state.voice

    @app.get("/")
    async def root() -> dict[str, Any]:
        return {
            "name": "open-note-voice-server",
            "endpoints": ["GET /health", "POST /transcribe", "POST /format-voice"],
        }

    @app.get("/health")
    async def health(request: Request) -> JSONResponse:
        return JSONResponse(state_of(request).health())

    @app.post("/transcribe")
    async def transcribe(request: Request) -> JSONResponse:
        state = state_of(request)
        query = request.query_params
        ctype = request.headers.get("content-type", "")
        language: Any = query.get("language", "auto")
        interim: Any = query.get("interim", "false")
        hotwords_raw: Any = query.get("hotwords")
        sample_rate: Any = query.get("sample_rate", str(asr_mod.SAMPLE_RATE))
        filename: Optional[str] = None
        audio_type: Optional[str] = ctype

        if ctype.lower().startswith("multipart/form-data"):
            form = await request.form()
            upload = form.get("audio") or form.get("file")
            if upload is None or isinstance(upload, str):
                raise HTTPException(
                    status_code=400,
                    detail="Send the recording as the multipart field 'audio' (or 'file').",
                )
            data = await upload.read()
            filename = upload.filename
            audio_type = upload.content_type
            language = form.get("language") or language
            interim = form.get("interim") or interim
            hotwords_raw = form.get("hotwords") or hotwords_raw
            sample_rate = form.get("sample_rate") or sample_rate
        else:
            data = await request.body()

        language = str(language or "auto").strip().lower()
        if language not in LANGUAGE_MODES:
            raise HTTPException(
                status_code=422,
                detail=f"language must be one of {', '.join(LANGUAGE_MODES)}.",
            )
        try:
            rate = int(str(sample_rate))
            if not 4000 <= rate <= 192000:
                raise ValueError
        except ValueError:
            raise HTTPException(
                status_code=422,
                detail="sample_rate must be an integer between 4000 and 192000.",
            ) from None
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(
                status_code=413, detail="Audio upload is larger than 200 MB."
            )
        is_interim = _bool(interim)
        hotwords = asr_mod.parse_hotwords(hotwords_raw) or list(
            state.settings.default_hotwords
        )

        try:
            audio = await asyncio.to_thread(
                asr_mod.decode_audio,
                data,
                content_type=audio_type,
                filename=filename,
                sample_rate=rate,
            )
        except asr_mod.AudioDecodeError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

        duration_s = audio.size / asr_mod.SAMPLE_RATE
        engine = state.asr
        if duration_s < asr_mod.MIN_DURATION_S or asr_mod.is_silent(audio):
            return JSONResponse(asr_mod.empty_result(duration_s, engine.model_id))

        if not engine.ready:
            state.start_warmup()
            deadline = time.monotonic() + state.settings.asr_wait_s
            while (
                not engine.ready
                and time.monotonic() < deadline
                and not (engine.error and not engine.loading)
            ):
                await asyncio.sleep(0.05)
        if not engine.ready:
            if engine.error and not engine.loading:
                return JSONResponse(
                    status_code=503,
                    content={
                        "detail": f"No ASR model could load. {engine.error}",
                        "loading": False,
                    },
                )
            return JSONResponse(
                status_code=503,
                content={"detail": "ASR model is still loading.", "loading": True},
            )

        if is_interim:
            try:
                await asyncio.wait_for(
                    state.gpu_lock.acquire(), timeout=state.settings.interim_wait_s
                )
            except asyncio.TimeoutError:
                return JSONResponse(
                    status_code=429,
                    content={
                        "detail": "Busy with another request; interim skipped.",
                        "busy": True,
                    },
                )
        else:
            await state.gpu_lock.acquire()
        try:
            result = await state.run_mlx(engine.transcribe, audio, language, hotwords)
        except Exception as exc:  # noqa: BLE001
            log.exception("transcription failed")
            raise HTTPException(
                status_code=500,
                detail=f"Transcription failed: {type(exc).__name__}: {exc}"[:500],
            ) from None
        finally:
            state.gpu_lock.release()
        log.info(
            "transcribe%s %.2fs audio -> %d ms (RTF %.3f) %s %s",
            " (interim)" if is_interim else "",
            duration_s,
            result["inferenceMs"],
            result["rtf"],
            result["language"],
            result.get("_modelLanguages"),
        )
        public = {k: v for k, v in result.items() if not k.startswith("_")}
        return JSONResponse(TranscribeResponse.model_validate(public).model_dump())

    @app.post("/format-voice")
    async def format_voice(request: Request) -> JSONResponse:
        state = state_of(request)
        try:
            payload = await request.json()
        except Exception:  # noqa: BLE001
            raise HTTPException(
                status_code=400, detail='Send JSON: {"rawTranscript": "..."}.'
            ) from None
        try:
            body = FormatRequest.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(
                status_code=422,
                detail=exc.errors(include_url=False, include_context=False),
            ) from None

        kwargs = {
            "language": body.language,
            "available_block_types": body.availableBlockTypes,
            "existing_note_context": body.existingNoteContext,
        }
        llm = state.llm
        prefer = request.query_params.get("engine", "").strip().lower()
        use_llm = bool(
            llm and llm.ready and body.rawTranscript.strip() and prefer != "heuristic"
        )
        result: Optional[dict[str, Any]] = None
        if use_llm and llm is not None:
            async with state.gpu_lock:
                try:
                    candidate = await state.run_mlx(
                        llm.format, body.rawTranscript, **kwargs
                    )
                    result = dump(FormatResponse.model_validate(candidate))
                    stats = llm.last_stats
                    log.info(
                        "format-voice local-llm %d chars -> %d blocks in %d ms (%d tokens, %.0f tok/s, %d attempt(s), %s)",
                        len(body.rawTranscript),
                        len(result["formattedBlocks"]),
                        result["inferenceMs"],
                        stats.generation_tokens,
                        stats.generation_tps,
                        stats.attempts,
                        stats.extra,
                    )
                except Exception as exc:  # noqa: BLE001 - never lose the transcript
                    log.warning(
                        "format-voice: local LLM output rejected, using the heuristic formatter: %s",
                        exc,
                    )
                    result = None
        if result is None:
            t0 = time.perf_counter()
            heuristic = format_heuristic(body.rawTranscript, **kwargs)
            heuristic["inferenceMs"] = int(round((time.perf_counter() - t0) * 1000))
            result = dump(FormatResponse.model_validate(heuristic))
            log.info(
                "format-voice heuristic %d chars -> %d blocks in %d ms",
                len(body.rawTranscript),
                len(result["formattedBlocks"]),
                result["inferenceMs"],
            )
        return JSONResponse(result)

    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.environ.get("VOICE_SERVER_HOST", "127.0.0.1"),
        port=int(os.environ.get("VOICE_SERVER_PORT", "8765")),
        log_level="info",
    )
