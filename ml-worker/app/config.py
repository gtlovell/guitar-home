"""Runtime configuration and hardware/model capability detection."""

from __future__ import annotations

import importlib.util
import os
from pathlib import Path
from typing import Literal

WORKER_VERSION = "0.5.0"
STEM_KINDS: tuple[str, ...] = ("guitar", "bass", "drums", "vocals", "piano", "other")

ARTIFACTS_DIR = Path(
    os.environ.get(
        "ML_WORKER_ARTIFACTS_DIR",
        str(Path(__file__).resolve().parent.parent / "artifacts"),
    )
)
ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)


def detect_compute_device() -> Literal["mps", "cuda", "cpu"]:
    """Detect best available PyTorch compute device (prefers Apple Silicon MPS on macOS)."""
    override = os.environ.get("ML_WORKER_DEVICE", "").strip().lower()
    if override in ("mps", "cuda", "cpu"):
        return override  # type: ignore[return-value]

    try:
        import torch  # type: ignore[import-not-found]

        if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "cpu"


def _has_module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


def detect_capabilities() -> dict[str, object]:
    """Report available compute device and installed neural separation / beat-tracking backends."""
    has_torch = _has_module("torch")
    has_demucs = has_torch and _has_module("demucs")
    has_roformer = _has_module("audio_separator")
    has_beat_this = has_torch and _has_module("beat_this")
    has_madmom = _has_module("madmom")
    has_basic_pitch = _has_module("basic_pitch")
    has_magenta_rt = _has_module("magenta_rt")
    has_mediapipe = _has_module("mediapipe") and _has_module("cv2")

    return {
        "status": "ok",
        "version": WORKER_VERSION,
        "device": detect_compute_device(),
        "backends": {
            "stems": {
                "htdemucs_6s": has_demucs,
                "bs-roformer": has_roformer,
                "dsp-fallback": True,
            },
            "beats": {
                "beat_this": has_beat_this,
                "madmom": has_madmom,
                "dsp-fallback": True,
            },
            "transcribe": {
                "basic_pitch": has_basic_pitch,
                "dsp-fallback": True,
            },
            "accompaniment": {
                "magenta_rt": has_magenta_rt,
                "numpy-fallback": True,
            },
            "video_track": {
                "mediapipe_hands": has_mediapipe,
                "browser-cv-fallback": True,
            },
        },
    }
