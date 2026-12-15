"""Unit & integration tests for the Guitar Home Local ML Worker."""

from __future__ import annotations

import io
import time
import wave
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient

from app.main import app


def _make_click_track_wav(bpm: float = 120.0, duration_s: float = 6.0, sample_rate: int = 22050) -> bytes:
    """Synthesize a crisp 4/4 click track with stronger bar-1 downbeat kicks."""
    total_frames = int(duration_s * sample_rate)
    mono = np.zeros(total_frames, dtype=np.float32)
    beat_interval = 60.0 / bpm
    beat_idx = 0
    while True:
        t = beat_idx * beat_interval
        start = int(round(t * sample_rate))
        if start >= total_frames:
            break
        click_len = min(int(0.03 * sample_rate), total_frames - start)
        n = np.arange(click_len, dtype=np.float32) / float(sample_rate)
        env = np.exp(-n * 110.0)
        if beat_idx % 4 == 0:
            # Bar 1 downbeat: strong low kick + high accent
            sig = 0.7 * np.sin(2.0 * np.pi * 95.0 * n) + 0.55 * np.sin(2.0 * np.pi * 1600.0 * n)
        else:
            sig = 0.45 * np.sin(2.0 * np.pi * 950.0 * n)
        mono[start : start + click_len] += (sig * env).astype(np.float32)
        beat_idx += 1

    # Add a sustained guitar-range harmonic layer so all 6 spectral stems have content
    t_axis = np.arange(total_frames, dtype=np.float32) / float(sample_rate)
    mono += 0.12 * np.sin(2.0 * np.pi * 440.0 * t_axis)
    mono = np.clip(mono, -0.98, 0.98)

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(np.round(mono * 32767.0).astype("<i2").tobytes())
    return buf.getvalue()


def _poll_until_done(client: TestClient, job_id: str, timeout_s: float = 15.0) -> dict:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        resp = client.get(f"/jobs/{job_id}")
        assert resp.status_code == 200
        payload = resp.json()
        if payload["status"] in ("completed", "failed"):
            return payload
        time.sleep(0.05)
    raise AssertionError(f"Job {job_id} timed out")


def test_health_endpoint() -> None:
    client = TestClient(app)
    resp = client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["device"] in ("mps", "cuda", "cpu")
    assert data["backends"]["stems"]["dsp-fallback"] is True
    assert data["backends"]["beats"]["dsp-fallback"] is True


def test_six_stem_separation_preserves_exact_sample_alignment() -> None:
    client = TestClient(app)
    wav_bytes = _make_click_track_wav(bpm=120.0, duration_s=2.0, sample_rate=22050)
    expected_frames = 2 * 22050

    resp = client.post(
        "/jobs/stems",
        files={"file": ("test-riff.wav", wav_bytes, "audio/wav")},
        data={"model": "htdemucs_6s"},
    )
    assert resp.status_code == 202
    job_id = resp.json()["job_id"]

    done = _poll_until_done(client, job_id)
    assert done["status"] == "completed", done
    result = done["result"]
    assert result["total_frames"] == expected_frames
    assert len(result["stems"]) == 6
    kinds = {s["kind"] for s in result["stems"]}
    assert kinds == {"guitar", "bass", "drums", "vocals", "piano", "other"}

    # Verify every downloadable stem WAV has exact source sample count
    for stem in result["stems"]:
        art = client.get(stem["artifact_url"])
        assert art.status_code == 200
        with wave.open(io.BytesIO(art.content), "rb") as wf:
            assert wf.getnframes() == expected_frames
            assert wf.getframerate() == 22050


def test_beat_tracking_detects_120_bpm_click_grid() -> None:
    client = TestClient(app)
    wav_bytes = _make_click_track_wav(bpm=120.0, duration_s=6.0, sample_rate=22050)

    resp = client.post(
        "/jobs/beats",
        files={"file": ("click-120.wav", wav_bytes, "audio/wav")},
    )
    assert resp.status_code == 202
    job_id = resp.json()["job_id"]

    done = _poll_until_done(client, job_id)
    assert done["status"] == "completed", done
    result = done["result"]
    assert abs(result["bpm_estimate"] - 120.0) <= 3.0
    assert result["time_signature"] == "4/4"
    assert len(result["beats"]) >= 8

    # Check median offset of detected beats against true 0.5s grid is < 10 ms
    offsets_ms = []
    for b in result["beats"]:
        nearest = round(b["time"] * 2.0) / 2.0
        offsets_ms.append(abs(b["time"] - nearest) * 1000.0)
    assert float(np.median(offsets_ms)) < 10.0
