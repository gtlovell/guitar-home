"""6-stem separation engine supporting HT-Demucs (htdemucs_6s), BS-RoFormer, and zero-phase DSP fallback."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from .audio_io import enforce_exact_frame_length, load_audio_pcm, write_wav_pcm16
from .config import STEM_KINDS, detect_compute_device

ProgressCallback = Callable[[int, str], None]


def separate_stems(
    input_path: Path,
    output_dir: Path,
    model: str = "htdemucs_6s",
    on_progress: ProgressCallback | None = None,
) -> dict[str, Any]:
    """Separate input audio into 6 sample-aligned WAV stems."""

    def report(pct: int, stage: str) -> None:
        if on_progress:
            on_progress(pct, stage)

    device = detect_compute_device()
    report(8, "Decoding source audio")
    audio, sample_rate = load_audio_pcm(input_path)
    num_channels, num_frames = audio.shape

    stems: dict[str, np.ndarray] | None = None
    backend = "dsp-fallback"

    if model == "htdemucs_6s":
        stems = _try_htdemucs_6s(audio, sample_rate, device, report)
        if stems is not None:
            backend = "htdemucs_6s"
    elif model == "bs-roformer":
        stems = _try_bs_roformer(input_path, output_dir, audio, sample_rate, report)
        if stems is not None:
            backend = "bs-roformer"

    if stems is None:
        report(25, f"Running zero-phase 6-stem DSP separator ({model} weights not installed)")
        stems = _separate_stems_zero_phase_dsp(audio, sample_rate, report)
        backend = "dsp-fallback"

    report(86, "Writing sample-aligned stem WAV artifacts")
    output_dir.mkdir(parents=True, exist_ok=True)
    stem_artifacts: list[dict[str, Any]] = []

    for idx, kind in enumerate(STEM_KINDS):
        stem_audio = stems.get(kind)
        if stem_audio is None:
            stem_audio = np.zeros((num_channels, num_frames), dtype=np.float32)
        aligned = enforce_exact_frame_length(stem_audio, num_frames)
        filename = f"{kind}.wav"
        write_wav_pcm16(output_dir / filename, aligned, sample_rate)
        stem_artifacts.append(
            {
                "kind": kind,
                "filename": filename,
                "sample_rate": sample_rate,
                "channels": int(aligned.shape[0]),
                "frames": int(aligned.shape[1]),
                "duration_seconds": round(aligned.shape[1] / float(sample_rate), 6),
            }
        )
        report(86 + int(((idx + 1) / len(STEM_KINDS)) * 12), f"Saved {kind} stem")

    report(100, "Stem separation complete")
    return {
        "model": model,
        "backend": backend,
        "device": device,
        "sample_rate": sample_rate,
        "total_frames": num_frames,
        "duration_seconds": round(num_frames / float(sample_rate), 6),
        "stems": stem_artifacts,
    }


def _try_htdemucs_6s(
    audio: np.ndarray,
    sample_rate: int,
    device: str,
    report: ProgressCallback,
) -> dict[str, np.ndarray] | None:
    """Run HT-Demucs 6-stem model (htdemucs_6s) with MPS/CUDA/CPU acceleration."""
    try:
        import torch  # type: ignore[import-not-found]
        import torchaudio  # type: ignore[import-not-found]
        from demucs.apply import apply_model  # type: ignore[import-not-found]
        from demucs.pretrained import get_model  # type: ignore[import-not-found]
    except Exception:
        return None

    report(18, f"Loading HT-Demucs htdemucs_6s on {device.upper()}")
    model = get_model("htdemucs_6s")
    model.to(device)
    model.eval()

    # Demucs expects stereo at model.samplerate (44100 Hz)
    wav = torch.from_numpy(audio)
    if wav.shape[0] == 1:
        wav = wav.repeat(2, 1)
    elif wav.shape[0] > 2:
        wav = wav[:2, :]

    model_sr = int(model.samplerate)
    if sample_rate != model_sr:
        report(28, f"Resampling audio {sample_rate} Hz -> {model_sr} Hz for HT-Demucs")
        wav = torchaudio.functional.resample(wav, sample_rate, model_sr)

    ref = wav.mean(0)
    wav_norm = (wav - ref.mean()) / (ref.std() + 1e-8)

    report(42, f"Separating 6 stems with HT-Demucs ({device.upper()})")
    with torch.no_grad():
        sources = apply_model(
            model,
            wav_norm.unsqueeze(0).to(device),
            device=device,
            shifts=1,
            split=True,
            overlap=0.25,
            progress=False,
        )[0].cpu()

    sources = sources * (ref.std() + 1e-8) + ref.mean()

    report(76, "Aligning separated stems to source sample grid")
    result: dict[str, np.ndarray] = {}
    for idx, name in enumerate(model.sources):
        src_tensor = sources[idx]
        if sample_rate != model_sr:
            src_tensor = torchaudio.functional.resample(src_tensor, model_sr, sample_rate)
        arr = src_tensor.numpy().astype(np.float32)
        if audio.shape[0] == 1:
            arr = arr.mean(axis=0, keepdims=True)
        result[str(name)] = enforce_exact_frame_length(arr, audio.shape[1])

    return result


def _try_bs_roformer(
    input_path: Path,
    output_dir: Path,
    audio: np.ndarray,
    sample_rate: int,
    report: ProgressCallback,
) -> dict[str, np.ndarray] | None:
    """Run BS-RoFormer via audio-separator if installed, producing 6 aligned stems."""
    try:
        from audio_separator.separator import Separator  # type: ignore[import-not-found]
    except Exception:
        return None

    report(20, "Loading BS-RoFormer separator")
    tmp_out = output_dir / "_roformer_tmp"
    tmp_out.mkdir(parents=True, exist_ok=True)
    separator = Separator(output_dir=str(tmp_out), output_format="WAV")
    separator.load_model()
    report(48, "Running BS-RoFormer isolation pass")
    output_files = separator.separate(str(input_path))

    vocals: np.ndarray | None = None
    instrumental: np.ndarray | None = None
    for f in output_files:
        p = tmp_out / f if not Path(f).is_absolute() else Path(f)
        lower = p.name.lower()
        data, _sr = load_audio_pcm(p)
        aligned = enforce_exact_frame_length(data, audio.shape[1])
        if "vocal" in lower and "no_vocal" not in lower:
            vocals = aligned
        else:
            instrumental = aligned

    if instrumental is None:
        return None

    # Decompose instrumental into remaining 5 stems via zero-phase spectral bands
    report(72, "Splitting BS-RoFormer instrumental into band stems")
    band_stems = _separate_stems_zero_phase_dsp(instrumental, sample_rate, None)
    if vocals is not None:
        band_stems["vocals"] = vocals
    return band_stems


def _separate_stems_zero_phase_dsp(
    audio: np.ndarray,
    sample_rate: int,
    report: ProgressCallback | None,
) -> dict[str, np.ndarray]:
    """Zero-phase FFT 6-stem spectral partition with exact sample alignment.

    Every frequency bin's weights across (bass, drums, guitar, vocals, piano, other)
    sum strictly to 1.0, ensuring zero phase distortion and exact mix reconstruction.
    """
    num_channels, num_frames = audio.shape
    fft_len = 1
    while fft_len < num_frames:
        fft_len <<= 1
    # Cap per-chunk FFT size for long tracks using overlap-add STFT if > 262144 samples (~6s)
    if num_frames <= 262_144:
        return _split_chunk_fft(audio, sample_rate, report)

    win_size = 4096
    hop_size = 1024
    window = np.hanning(win_size).astype(np.float32)
    freqs = np.fft.rfftfreq(win_size, d=1.0 / sample_rate)
    masks = _build_six_stem_masks(freqs)

    stems = {kind: np.zeros((num_channels, num_frames), dtype=np.float32) for kind in STEM_KINDS}
    norm = np.zeros(num_frames, dtype=np.float32)

    total_hops = max(1, (num_frames + hop_size - 1) // hop_size)
    for hop_idx, start in enumerate(range(0, num_frames, hop_size)):
        end = min(start + win_size, num_frames)
        seg_len = end - start
        frame = np.zeros((num_channels, win_size), dtype=np.float32)
        frame[:, :seg_len] = audio[:, start:end]
        frame *= window[np.newaxis, :]
        spec = np.fft.rfft(frame, axis=1)

        for kind, mask in masks.items():
            part = np.fft.irfft(spec * mask[np.newaxis, :], n=win_size, axis=1).astype(np.float32)
            part *= window[np.newaxis, :]
            stems[kind][:, start:end] += part[:, :seg_len]
        norm[start:end] += (window[:seg_len] ** 2)

        if report and hop_idx % max(1, total_hops // 8) == 0:
            pct = 30 + int((hop_idx / total_hops) * 52)
            report(pct, "Separating 6 spectral stems (zero-phase STFT)")

    safe_norm = np.where(norm > 1e-6, norm, 1.0)
    for kind in STEM_KINDS:
        stems[kind] /= safe_norm[np.newaxis, :]
    return stems


def _split_chunk_fft(
    audio: np.ndarray,
    sample_rate: int,
    report: ProgressCallback | None,
) -> dict[str, np.ndarray]:
    num_channels, num_frames = audio.shape
    freqs = np.fft.rfftfreq(num_frames, d=1.0 / sample_rate)
    masks = _build_six_stem_masks(freqs)
    spec = np.fft.rfft(audio, axis=1)

    stems: dict[str, np.ndarray] = {}
    for idx, kind in enumerate(STEM_KINDS):
        part = np.fft.irfft(spec * masks[kind][np.newaxis, :], n=num_frames, axis=1)
        stems[kind] = np.ascontiguousarray(part.astype(np.float32))
        if report:
            report(35 + int(((idx + 1) / len(STEM_KINDS)) * 45), f"Extracting {kind} band")
    return stems


def _gauss_band(freqs: np.ndarray, center: float, width: float) -> np.ndarray:
    return np.exp(-0.5 * ((freqs - center) / max(width, 1.0)) ** 2).astype(np.float32)


def _build_six_stem_masks(freqs: np.ndarray) -> dict[str, np.ndarray]:
    """Smooth real-valued zero-phase frequency masks that sum to 1.0 at every bin."""
    # Bass: sub-low fundamentals (30..210 Hz)
    w_bass = 1.0 / (1.0 + np.exp((freqs - 185.0) / 35.0))
    # Drums: sub kick + crisp hi-hat/snare air (> 6200 Hz) + snare snap
    w_drums = (
        0.55 * _gauss_band(freqs, 85.0, 45.0)
        + 0.35 * _gauss_band(freqs, 240.0, 90.0)
        + 1.0 / (1.0 + np.exp(-(freqs - 6200.0) / 700.0))
    )
    # Guitar: electric guitar core body + presence (180..3600 Hz)
    w_guitar = 1.15 * _gauss_band(freqs, 720.0, 620.0) + 0.65 * _gauss_band(freqs, 2100.0, 850.0)
    # Vocals: upper-mid formant band (950..3800 Hz)
    w_vocals = 0.75 * _gauss_band(freqs, 1850.0, 900.0) + 0.35 * _gauss_band(freqs, 3400.0, 800.0)
    # Piano / Keys: warm low-mid to mid-high body (260..1400 Hz)
    w_piano = 0.55 * _gauss_band(freqs, 460.0, 320.0) + 0.45 * _gauss_band(freqs, 1250.0, 520.0)
    # Other: ambient sparkle & residual shimmer
    w_other = 0.25 * _gauss_band(freqs, 4600.0, 1400.0) + 0.08

    raw = {
        "guitar": np.maximum(w_guitar, 1e-4).astype(np.float32),
        "bass": np.maximum(w_bass, 1e-4).astype(np.float32),
        "drums": np.maximum(w_drums, 1e-4).astype(np.float32),
        "vocals": np.maximum(w_vocals, 1e-4).astype(np.float32),
        "piano": np.maximum(w_piano, 1e-4).astype(np.float32),
        "other": np.maximum(w_other, 1e-4).astype(np.float32),
    }

    total = np.zeros_like(freqs, dtype=np.float32)
    for arr in raw.values():
        total += arr
    return {k: (arr / total).astype(np.float32) for k, arr in raw.items()}
