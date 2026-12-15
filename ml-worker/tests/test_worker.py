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
    assert data["backends"]["transcribe"]["dsp-fallback"] is True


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


def _make_guitar_riff_wav(sample_rate: int = 22050) -> bytes:
    """Synthesize a clean 3-note guitar passage with a whole-step bend on the 3rd note."""
    duration_s = 2.6
    total_frames = int(duration_s * sample_rate)
    mono = np.zeros(total_frames, dtype=np.float32)

    # Note 1: A3 (MIDI 57, 220 Hz) 0.15s..0.65s
    # Note 2: C4 (MIDI 60, 261.63 Hz) 0.75s..1.25s
    # Note 3: D4 (MIDI 62, 293.66 Hz) -> bends up +2 semitones to E4 (329.63 Hz), 1.35s..2.35s
    notes = [
        (0.15, 0.65, 57.0, 0.0),
        (0.75, 1.25, 60.0, 0.0),
        (1.35, 2.35, 62.0, 2.0),
    ]
    for start_s, end_s, base_midi, bend_st in notes:
        s_idx = int(start_s * sample_rate)
        e_idx = min(total_frames, int(end_s * sample_rate))
        length = e_idx - s_idx
        t = np.arange(length, dtype=np.float64) / float(sample_rate)
        if bend_st > 0.0:
            # Flat start for 0.18s, smooth ramp 0.18s..0.45s, plateau 0.45s..1.0s
            ramp = np.clip((t - 0.18) / 0.27, 0.0, 1.0)
            midi_t = base_midi + bend_st * ramp
        else:
            midi_t = np.full(length, base_midi, dtype=np.float64)
        freq_t = 440.0 * (2.0 ** ((midi_t - 69.0) / 12.0))
        phase = 2.0 * np.pi * np.cumsum(freq_t) / float(sample_rate)
        env = np.minimum(1.0, t / 0.015) * np.exp(-t * 0.8)
        sig = (
            0.55 * np.sin(phase)
            + 0.25 * np.sin(2.0 * phase)
            + 0.12 * np.sin(3.0 * phase)
        ) * env
        mono[s_idx:e_idx] += sig.astype(np.float32)

    mono = np.clip(mono, -0.95, 0.95)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(np.round(mono * 32767.0).astype("<i2").tobytes())
    return buf.getvalue()


def test_transcribe_guitar_extracts_notes_confidence_and_bend_contour() -> None:
    client = TestClient(app)
    wav_bytes = _make_guitar_riff_wav(sample_rate=22050)

    resp = client.post(
        "/jobs/transcribe",
        files={"file": ("guitar-riff.wav", wav_bytes, "audio/wav")},
        data={
            "onset_threshold": "0.55",
            "frame_threshold": "0.35",
            "min_note_duration_ms": "60",
            "min_frequency_hz": "75",
            "max_frequency_hz": "1400",
            "melodia_trick": "true",
        },
    )
    assert resp.status_code == 202
    job_id = resp.json()["job_id"]

    done = _poll_until_done(client, job_id)
    assert done["status"] == "completed", done
    result = done["result"]
    notes = result["notes"]
    assert len(notes) >= 3

    pitches = [n["midiPitch"] for n in notes]
    assert 57 in pitches
    assert 60 in pitches
    assert 62 in pitches

    # Verify confidence scores and bend contour on the bent D4 note
    for n in notes:
        assert 0.0 < n["confidence"] <= 1.0
        assert n["durationSec"] >= 0.06
        assert "pitchBendContour" in n and len(n["pitchBendContour"]) > 0

    d4_note = next(n for n in notes if n["midiPitch"] == 62)
    assert d4_note.get("detectedBendSemitones", 0) >= 1.5
