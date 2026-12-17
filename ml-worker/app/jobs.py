"""Async job registry with real-time progress broadcasting for SSE & polling."""

from __future__ import annotations

import asyncio
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Literal

JobKind = Literal["stems", "beats", "transcribe", "accompaniment", "video_track"]
JobStatus = Literal["queued", "running", "completed", "failed"]


@dataclass
class JobRecord:
    job_id: str
    kind: JobKind
    status: JobStatus = "queued"
    progress: int = 0
    stage: str = "Queued"
    model: str = ""
    backend: str | None = None
    device: str | None = None
    error: str | None = None
    result: dict[str, Any] | None = None
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)

    def to_dict(self) -> dict[str, Any]:
        return {
            "job_id": self.job_id,
            "kind": self.kind,
            "status": self.status,
            "progress": self.progress,
            "stage": self.stage,
            "model": self.model,
            "backend": self.backend,
            "device": self.device,
            "error": self.error,
            "result": self.result,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


class JobManager:
    """Thread-safe job store supporting FastAPI background worker threads and SSE consumers."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, JobRecord] = {}
        self._subscribers: dict[str, list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]]] = {}

    def create(self, kind: JobKind, model: str = "") -> JobRecord:
        job_id = f"job-{kind}-{uuid.uuid4().hex[:12]}"
        record = JobRecord(job_id=job_id, kind=kind, model=model)
        with self._lock:
            self._jobs[job_id] = record
            self._subscribers[job_id] = []
        return record

    def get(self, job_id: str) -> JobRecord | None:
        with self._lock:
            return self._jobs.get(job_id)

    def update(
        self,
        job_id: str,
        *,
        status: JobStatus | None = None,
        progress: int | None = None,
        stage: str | None = None,
        backend: str | None = None,
        device: str | None = None,
        error: str | None = None,
        result: dict[str, Any] | None = None,
    ) -> JobRecord | None:
        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                return None
            if status is not None:
                record.status = status
            if progress is not None:
                record.progress = max(0, min(100, int(progress)))
            if stage is not None:
                record.stage = stage
            if backend is not None:
                record.backend = backend
            if device is not None:
                record.device = device
            if error is not None:
                record.error = error
            if result is not None:
                record.result = result
            record.updated_at = time.time()
            snapshot = record.to_dict()
            listeners = list(self._subscribers.get(job_id, []))

        for loop, queue in listeners:
            if not loop.is_closed():
                loop.call_soon_threadsafe(queue.put_nowait, snapshot)
        return record

    def subscribe(self, job_id: str) -> tuple[asyncio.Queue[dict[str, Any]], dict[str, Any] | None]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        with self._lock:
            record = self._jobs.get(job_id)
            if record is None:
                return queue, None
            snapshot = record.to_dict()
            self._subscribers.setdefault(job_id, []).append((loop, queue))
            return queue, snapshot

    def unsubscribe(self, job_id: str, queue: asyncio.Queue[dict[str, Any]]) -> None:
        with self._lock:
            entries = self._subscribers.get(job_id, [])
            self._subscribers[job_id] = [item for item in entries if item[1] is not queue]


job_manager = JobManager()
