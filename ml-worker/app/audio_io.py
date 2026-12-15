"""Audio I/O helpers for reading/writing sample-aligned WAV audio."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np


def load_audio_pcm(path: Path) -> tuple[np.ndarray, int]:
    """Load an audio file into float32 array of shape (channels, samples) in [-1, 1].

    Uses stdlib `wave` for PCM WAV files, `soundfile`/`torchaudio` if available,
    or `ffmpeg` transcoding to temporary WAV for MP3/FLAC/M4A inputs.
    """
    suffix = path.suffix.lower()
    if suffix == ".wav":
        try:
            return _read_wav_stdlib(path)
        except Exception:
            pass

    # Try soundfile if installed (handles WAV float32, FLAC, OGG, etc.)
    try:
        import soundfile as sf  # type: ignore[import-not-found]

        data, sr = sf.read(str(path), dtype="float32", always_2d=True)
        return np.ascontiguousarray(data.T, dtype=np.float32), int(sr)
    except Exception:
        pass

    # Try torchaudio if installed
    try:
        import torchaudio  # type: ignore[import-not-found]

        waveform, sr = torchaudio.load(str(path))
        return np.ascontiguousarray(waveform.numpy(), dtype=np.float32), int(sr)
    except Exception:
        pass

    # Fallback: ffmpeg to temporary 16-bit WAV
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        with tempfile.TemporaryDirectory() as tmp_dir:
            wav_path = Path(tmp_dir) / "decoded.wav"
            subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-v",
                    "error",
                    "-i",
                    str(path),
                    "-acodec",
                    "pcm_s16le",
                    str(wav_path),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
            )
            return _read_wav_stdlib(wav_path)

    raise RuntimeError(
        f"Unable to decode audio file '{path.name}'. Install soundfile or ffmpeg for non-WAV formats."
    )


def _read_wav_stdlib(path: Path) -> tuple[np.ndarray, int]:
    with wave.open(str(path), "rb") as wf:
        num_channels = wf.getnchannels()
        sample_width = wf.getsampwidth()
        sample_rate = wf.getframerate()
        num_frames = wf.getnframes()
        raw = wf.readframes(num_frames)

    if sample_width == 2:
        pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif sample_width == 1:
        pcm = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif sample_width == 3:
        raw_u8 = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
        signed = (
            raw_u8[:, 0].astype(np.int32)
            | (raw_u8[:, 1].astype(np.int32) << 8)
            | (raw_u8[:, 2].astype(np.int32) << 16)
        )
        signed = np.where(signed & 0x800000, signed | ~0xFFFFFF, signed)
        pcm = signed.astype(np.float32) / 8388608.0
    elif sample_width == 4:
        pcm = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sample_width}")

    interleaved = pcm.reshape(-1, num_channels)
    return np.ascontiguousarray(interleaved.T, dtype=np.float32), int(sample_rate)


def write_wav_pcm16(path: Path, audio: np.ndarray, sample_rate: int) -> None:
    """Write float32 array of shape (channels, samples) to a PCM16 WAV file."""
    if audio.ndim == 1:
        audio = audio[np.newaxis, :]
    channels, _frames = audio.shape
    clipped = np.clip(audio, -1.0, 1.0)
    int16 = np.round(clipped * 32767.0).astype("<i2")
    interleaved = np.ascontiguousarray(int16.T)

    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(interleaved.tobytes())


def enforce_exact_frame_length(audio: np.ndarray, target_frames: int) -> np.ndarray:
    """Pad with zeros or trim so every separated stem has the exact source sample length."""
    if audio.ndim == 1:
        audio = audio[np.newaxis, :]
    channels, frames = audio.shape
    if frames == target_frames:
        return np.ascontiguousarray(audio, dtype=np.float32)
    out = np.zeros((channels, target_frames), dtype=np.float32)
    copy_len = min(frames, target_frames)
    out[:, :copy_len] = audio[:, :copy_len]
    return out
