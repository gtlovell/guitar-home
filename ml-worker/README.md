# Guitar Home Local ML Worker (`ml-worker/`)

Lightweight local Python/FastAPI sidecar service for heavy audio ML tasks in **Guitar Home**:

1. **6-Stem Separation (`POST /jobs/stems`)**: Separates any imported song or Suno track into sample-aligned stems (`guitar`, `bass`, `drums`, `vocals`, `piano`, `other`) using **HT-Demucs (`htdemucs_6s`)** or **BS-RoFormer**, with Apple Silicon **MPS** acceleration when PyTorch is installed.
2. **Offline Beat & Downbeat Tracking (`POST /jobs/beats`)**: Extracts musical beat timestamps, downbeats (bar 1), BPM estimate, and time signature into a Guitar Home `TempoMap` using **Beat This!** (or `madmom`).
3. **Async Job Status & SSE Streaming (`GET /jobs/{id}`, `GET /jobs/{id}/events`)**: Reports live progress %, stage labels, active backend/device, and downloadable WAV artifacts (`GET /jobs/{id}/artifacts/{filename}`).

When optional neural checkpoints (`demucs`, `audio-separator`, `beat-this`) are not yet installed, the worker remains fully operational using a built-in, zero-phase DSP fallback backend and labels the active backend transparently in job responses.

---

## Quick Start (Single Command)

From the repository root or inside `ml-worker/`:

```bash
cd ml-worker
./start.sh
```

`start.sh` automatically:
- Uses [`uv`](https://docs.astral.sh/uv/) if available (or falls back to `python3 -m venv .venv`).
- Installs base FastAPI/NumPy dependencies into `ml-worker/.venv`.
- Enables `PYTORCH_ENABLE_MPS_FALLBACK=1` for Apple Silicon Metal Performance Shaders (MPS) compatibility.
- Starts `uvicorn app.main:app` on `http://127.0.0.1:8765` (override with `ML_WORKER_HOST` / `ML_WORKER_PORT`).

---

## Enabling GPU / Apple Silicon Neural Models

Install the optional neural extras inside `ml-worker/.venv`:

### HT-Demucs 6-Stem (`htdemucs_6s`) + Apple Silicon MPS

```bash
cd ml-worker
uv pip install --python .venv/bin/python -e ".[stems]"
```

### BS-RoFormer (High-Isolation Separation)

```bash
cd ml-worker
uv pip install --python .venv/bin/python -e ".[roformer]"
```

### Beat This! (State-of-the-Art Beat & Downbeat Tracking)

```bash
cd ml-worker
uv pip install --python .venv/bin/python -e ".[beats]"
# Or install directly from CPJKU if needed:
# uv pip install --python .venv/bin/python https://github.com/CPJKU/beat_this/archive/main.zip
```

> **Note:** On Apple Silicon (M1/M2/M3/M4), PyTorch automatically selects the `mps` device. `start.sh` sets `PYTORCH_ENABLE_MPS_FALLBACK=1` so any unsupported MPS op falls back cleanly to CPU without crashing.

---

## HTTP API Contract

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/health` | `GET` | Worker status, compute device (`mps`/`cuda`/`cpu`), and detected ML backends |
| `/jobs/stems` | `POST` | Multipart upload (`file`, `model=htdemucs_6s\|bs-roformer`) → `202` with `job_id` |
| `/jobs/beats` | `POST` | Multipart upload (`file`) → `202` with `job_id` |
| `/jobs/{job_id}` | `GET` | Poll job status (`queued`/`running`/`completed`/`failed`), `progress` (`0..100`), `stage`, `result` |
| `/jobs/{job_id}/events` | `GET` | Server-Sent Events (`text/event-stream`) streaming real-time progress updates |
| `/jobs/{job_id}/artifacts/{filename}` | `GET` | Download sample-aligned stem WAV artifact |

---

## Running Worker Tests

```bash
cd ml-worker
uv run --with pytest --with httpx pytest
```
