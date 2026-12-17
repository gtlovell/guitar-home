"""FastAPI entrypoint for the Guitar Home Local ML Worker."""

from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel

from .accompaniment import generate_accompaniment
from .beats import track_beats
from .config import ARTIFACTS_DIR, WORKER_VERSION, detect_capabilities
from .jobs import job_manager
from .stems import separate_stems
from .transcribe import transcribe_guitar
from .video_tracking import analyze_practice_video

app = FastAPI(
    title="Guitar Home Local ML Worker",
    version=WORKER_VERSION,
    description="Local FastAPI worker for 6-stem separation (HT-Demucs / BS-RoFormer), beat/downbeat tracking (Beat This!), and guitar transcription (Spotify Basic Pitch).",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict[str, object]:
    return detect_capabilities()


@app.post("/jobs/stems", status_code=202)
async def create_stems_job(
    file: UploadFile = File(...),
    model: Literal["htdemucs_6s", "bs-roformer"] = Form("htdemucs_6s"),
) -> dict[str, object]:
    record = job_manager.create(kind="stems", model=model)
    job_dir = ARTIFACTS_DIR / record.job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    safe_name = Path(file.filename or "input.wav").name
    input_path = job_dir / f"source_{safe_name}"
    raw_bytes = await file.read()
    input_path.write_bytes(raw_bytes)

    stems_out_dir = job_dir / "stems"

    def worker() -> None:
        try:
            job_manager.update(record.job_id, status="running", progress=4, stage="Starting stem separation")
            result = separate_stems(
                input_path=input_path,
                output_dir=stems_out_dir,
                model=model,
                on_progress=lambda pct, stage: job_manager.update(
                    record.job_id,
                    status="running",
                    progress=pct,
                    stage=stage,
                ),
            )
            # Attach relative artifact download URLs
            for stem in result["stems"]:
                stem["artifact_url"] = f"/jobs/{record.job_id}/artifacts/{stem['filename']}"
            job_manager.update(
                record.job_id,
                status="completed",
                progress=100,
                stage="Completed",
                backend=str(result.get("backend", "dsp-fallback")),
                device=str(result.get("device", "cpu")),
                result=result,
            )
        except Exception as exc:  # pragma: no cover
            job_manager.update(
                record.job_id,
                status="failed",
                stage="Failed",
                error=str(exc),
            )

    threading.Thread(target=worker, daemon=True).start()
    return record.to_dict()


@app.post("/jobs/beats", status_code=202)
async def create_beats_job(
    file: UploadFile = File(...),
) -> dict[str, object]:
    record = job_manager.create(kind="beats", model="beat_this")
    job_dir = ARTIFACTS_DIR / record.job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    safe_name = Path(file.filename or "input.wav").name
    input_path = job_dir / f"source_{safe_name}"
    raw_bytes = await file.read()
    input_path.write_bytes(raw_bytes)

    def worker() -> None:
        try:
            job_manager.update(record.job_id, status="running", progress=5, stage="Starting beat tracking")
            result = track_beats(
                input_path=input_path,
                on_progress=lambda pct, stage: job_manager.update(
                    record.job_id,
                    status="running",
                    progress=pct,
                    stage=stage,
                ),
            )
            job_manager.update(
                record.job_id,
                status="completed",
                progress=100,
                stage="Completed",
                backend=str(result.get("backend", "dsp-fallback")),
                device=str(result.get("device", "cpu")),
                result=result,
            )
        except Exception as exc:  # pragma: no cover
            job_manager.update(
                record.job_id,
                status="failed",
                stage="Failed",
                error=str(exc),
            )

    threading.Thread(target=worker, daemon=True).start()
    return record.to_dict()


@app.post("/jobs/transcribe", status_code=202)
async def create_transcribe_job(
    file: UploadFile = File(...),
    onset_threshold: float = Form(0.55),
    frame_threshold: float = Form(0.35),
    min_note_duration_ms: float = Form(60.0),
    min_frequency_hz: float = Form(75.0),
    max_frequency_hz: float = Form(1400.0),
    melodia_trick: bool = Form(True),
) -> dict[str, object]:
    record = job_manager.create(kind="transcribe", model="basic_pitch")
    job_dir = ARTIFACTS_DIR / record.job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    safe_name = Path(file.filename or "guitar.wav").name
    input_path = job_dir / f"source_{safe_name}"
    raw_bytes = await file.read()
    input_path.write_bytes(raw_bytes)

    def worker() -> None:
        try:
            job_manager.update(
                record.job_id,
                status="running",
                progress=5,
                stage="Starting local guitar transcription (Basic Pitch)",
            )
            result = transcribe_guitar(
                input_path=input_path,
                onset_threshold=onset_threshold,
                frame_threshold=frame_threshold,
                min_note_duration_ms=min_note_duration_ms,
                min_frequency_hz=min_frequency_hz,
                max_frequency_hz=max_frequency_hz,
                melodia_trick=melodia_trick,
                on_progress=lambda pct, stage: job_manager.update(
                    record.job_id,
                    status="running",
                    progress=pct,
                    stage=stage,
                ),
            )
            job_manager.update(
                record.job_id,
                status="completed",
                progress=100,
                stage="Completed",
                backend=str(result.get("backend", "dsp-fallback")),
                device=str(result.get("device", "cpu")),
                result=result,
            )
        except Exception as exc:  # pragma: no cover
            job_manager.update(
                record.job_id,
                status="failed",
                stage="Failed",
                error=str(exc),
            )

    threading.Thread(target=worker, daemon=True).start()
    return record.to_dict()


class AccompanimentChordInput(BaseModel):
    bar: int = 1
    symbol: str = "Am"
    root_pc: int = 9
    quality: str = "minor"


class AccompanimentJobRequest(BaseModel):
    bpm: float = 110.0
    key: str = "A minor"
    time_signature: str = "4/4"
    bars: int = 4
    style_preset: str = "tight_funk"
    style_prompt: str = "tight funk pocket"
    include_keys: bool = True
    chords: list[AccompanimentChordInput] = []


@app.post("/jobs/accompaniment", status_code=202)
async def create_accompaniment_job(
    payload: AccompanimentJobRequest,
) -> dict[str, object]:
    record = job_manager.create(kind="accompaniment", model="local-accompaniment")
    job_dir = ARTIFACTS_DIR / record.job_id / "accompaniment"
    job_dir.mkdir(parents=True, exist_ok=True)
    output_path = job_dir / "backing.wav"

    def worker() -> None:
        try:
            job_manager.update(
                record.job_id,
                status="running",
                progress=5,
                stage="Starting local accompaniment generation",
            )
            result = generate_accompaniment(
                output_path=output_path,
                bpm=payload.bpm,
                key=payload.key,
                time_signature=payload.time_signature,
                bars=payload.bars,
                style_preset=payload.style_preset,
                style_prompt=payload.style_prompt,
                include_keys=payload.include_keys,
                chords=[c.model_dump() for c in payload.chords],
                on_progress=lambda pct, stage: job_manager.update(
                    record.job_id,
                    status="running",
                    progress=pct,
                    stage=stage,
                ),
            )
            result["artifact_url"] = f"/jobs/{record.job_id}/artifacts/{result['filename']}"
            job_manager.update(
                record.job_id,
                status="completed",
                progress=100,
                stage="Completed",
                backend=str(result.get("backend", "numpy-accompaniment-fallback")),
                device=str(result.get("device", "cpu")),
                result=result,
            )
        except Exception as exc:  # pragma: no cover
            job_manager.update(
                record.job_id,
                status="failed",
                stage="Failed",
                error=str(exc),
            )

    threading.Thread(target=worker, daemon=True).start()
    return record.to_dict()


@app.post("/jobs/video-track", status_code=202)
async def create_video_track_job(
    file: UploadFile = File(...),
    target_fps: float = Form(12.0),
) -> dict[str, object]:
    record = job_manager.create(kind="video_track", model="mediapipe_hands")
    job_dir = ARTIFACTS_DIR / record.job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    safe_name = Path(file.filename or "take.webm").name
    input_path = job_dir / f"source_{safe_name}"
    raw_bytes = await file.read()
    input_path.write_bytes(raw_bytes)

    def worker() -> None:
        try:
            job_manager.update(
                record.job_id,
                status="running",
                progress=5,
                stage="Starting offline MediaPipe Hands + fretboard tracking",
            )
            result = analyze_practice_video(
                input_path=input_path,
                target_fps=target_fps,
                on_progress=lambda pct, stage: job_manager.update(
                    record.job_id,
                    status="running",
                    progress=pct,
                    stage=stage,
                ),
            )
            job_manager.update(
                record.job_id,
                status="completed",
                progress=100,
                stage="Completed",
                backend=str(result.get("backend", "browser-cv-fallback")),
                device=str(result.get("device", "cpu")),
                result=result,
            )
        except Exception as exc:  # pragma: no cover
            job_manager.update(
                record.job_id,
                status="failed",
                stage="Failed",
                error=str(exc),
            )

    threading.Thread(target=worker, daemon=True).start()
    return record.to_dict()


@app.get("/jobs/{job_id}")
def get_job(job_id: str) -> dict[str, object]:
    record = job_manager.get(job_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return record.to_dict()


@app.get("/jobs/{job_id}/events")
async def stream_job_events(job_id: str) -> StreamingResponse:
    queue, initial = job_manager.subscribe(job_id)
    if initial is None:
        raise HTTPException(status_code=404, detail="Job not found")

    async def event_generator():
        try:
            yield f"data: {json.dumps(initial)}\n\n"
            if initial["status"] in ("completed", "failed"):
                return
            while True:
                try:
                    update = await asyncio.wait_for(queue.get(), timeout=15.0)
                    yield f"data: {json.dumps(update)}\n\n"
                    if update["status"] in ("completed", "failed"):
                        return
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            job_manager.unsubscribe(job_id, queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
        },
    )


@app.get("/jobs/{job_id}/artifacts/{filename}")
def get_job_artifact(job_id: str, filename: str) -> FileResponse:
    if "/" in filename or "\\" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="Invalid artifact filename")
    for subdir in ("stems", "accompaniment"):
        allowed_root = (ARTIFACTS_DIR / job_id / subdir).resolve()
        artifact_path = (allowed_root / filename).resolve()
        if str(artifact_path).startswith(str(allowed_root)) and artifact_path.is_file():
            return FileResponse(
                path=str(artifact_path),
                media_type="audio/wav",
                filename=filename,
            )
    raise HTTPException(status_code=404, detail="Artifact not found")
