"""Local guitar transcription supporting Spotify Basic Pitch and a YIN/onset DSP fallback."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from .audio_io import load_audio_pcm
from .config import detect_compute_device

ProgressCallback = Callable[[int, str], None]


def transcribe_guitar(
    input_path: Path,
    *,
    onset_threshold: float = 0.55,
    frame_threshold: float = 0.35,
    min_note_duration_ms: float = 60.0,
    min_frequency_hz: float = 75.0,
    max_frequency_hz: float = 1400.0,
    melodia_trick: bool = True,
    on_progress: ProgressCallback | None = None,
) -> dict[str, Any]:
    """Transcribe an isolated guitar stem or dry-DI recording into timed notes with bends & confidence."""

    def report(pct: int, stage: str) -> None:
        if on_progress:
            on_progress(pct, stage)

    onset_threshold = float(np.clip(onset_threshold, 0.1, 0.95))
    frame_threshold = float(np.clip(frame_threshold, 0.1, 0.9))
    min_note_duration_ms = float(np.clip(min_note_duration_ms, 20.0, 300.0))
    min_frequency_hz = float(np.clip(min_frequency_hz, 40.0, 500.0))
    max_frequency_hz = float(np.clip(max_frequency_hz, max(min_frequency_hz + 50.0, 300.0), 3000.0))

    device = detect_compute_device()
    report(8, "Preparing guitar audio for local transcription")

    result = _try_basic_pitch(
        input_path,
        onset_threshold=onset_threshold,
        frame_threshold=frame_threshold,
        min_note_duration_ms=min_note_duration_ms,
        min_frequency_hz=min_frequency_hz,
        max_frequency_hz=max_frequency_hz,
        melodia_trick=melodia_trick,
        device=device,
        report=report,
    )
    if result is not None:
        report(100, "Spotify Basic Pitch transcription complete")
        return result

    report(22, "Basic Pitch package not installed — running local YIN + onset DSP transcription")
    audio, sample_rate = load_audio_pcm(input_path)
    mono = audio.mean(axis=0) if audio.ndim == 2 else audio
    result = _transcribe_dsp_fallback(
        mono.astype(np.float32),
        sample_rate,
        onset_threshold=onset_threshold,
        frame_threshold=frame_threshold,
        min_note_duration_ms=min_note_duration_ms,
        min_frequency_hz=min_frequency_hz,
        max_frequency_hz=max_frequency_hz,
        report=report,
    )
    result["device"] = device
    report(100, "Local guitar transcription ready")
    return result


def _summarize_pitch_bends(
    bends_semitones: list[float],
    duration_sec: float,
) -> tuple[list[dict[str, float]], float | None, bool]:
    if not bends_semitones:
        return [], None, False

    count = len(bends_semitones)
    safe_dur = max(0.01, duration_sec)
    contour = [
        {
            "timeOffsetSec": round((idx / max(1, count - 1)) * safe_dur, 4) if count > 1 else 0.0,
            "semitones": round(float(np.clip(st, -12.0, 12.0)), 3),
        }
        for idx, st in enumerate(bends_semitones)
    ]

    if count < 4:
        return contour, None, False

    arr = np.asarray(bends_semitones, dtype=np.float64)
    head_len = max(2, int(count * 0.2))
    base_st = float(np.median(arr[:head_len]))
    deltas = arr - base_st
    p90 = float(np.percentile(deltas, 90))
    p10 = float(np.percentile(deltas, 10))

    detected_bend: float | None = None
    if p90 >= 0.45 and safe_dur >= 0.14:
        detected_bend = float(np.clip(round(p90 * 2.0) / 2.0, 0.5, 4.0))

    has_vibrato = False
    if safe_dur >= 0.35 and count >= 12:
        body = arr[int(count * 0.15) :]
        centered = body - float(np.mean(body))
        crossings = int(np.sum((centered[:-1] <= 0) & (centered[1:] > 0)) + np.sum((centered[:-1] >= 0) & (centered[1:] < 0)))
        approx_cycles = crossings / 2.0
        rate_hz = approx_cycles / (safe_dur * 0.85)
        span = p90 - p10
        if approx_cycles >= 1.5 and 3.2 <= rate_hz <= 9.0 and 0.16 <= span <= 1.2:
            has_vibrato = True

    return contour, detected_bend, has_vibrato


def _try_basic_pitch(
    input_path: Path,
    *,
    onset_threshold: float,
    frame_threshold: float,
    min_note_duration_ms: float,
    min_frequency_hz: float,
    max_frequency_hz: float,
    melodia_trick: bool,
    device: str,
    report: ProgressCallback,
) -> dict[str, Any] | None:
    """Run Spotify Basic Pitch neural polyphonic guitar transcription if installed."""
    try:
        from basic_pitch.inference import predict  # type: ignore[import-not-found]
    except Exception:
        return None

    report(28, "Running Spotify Basic Pitch neural transcription")
    _, _, note_events = predict(
        str(input_path),
        onset_threshold=onset_threshold,
        frame_threshold=frame_threshold,
        minimum_note_length=min_note_duration_ms,
        minimum_frequency=min_frequency_hz,
        maximum_frequency=max_frequency_hz,
        melodia_trick=melodia_trick,
    )

    report(82, "Extracting timed note events, confidence scores, and pitch-bend contours")
    audio, sample_rate = load_audio_pcm(input_path)
    duration_seconds = float(audio.shape[-1]) / float(sample_rate) if sample_rate > 0 else 0.0

    notes: list[dict[str, Any]] = []
    for event in note_events:
        start_s = max(0.0, float(event[0]))
        end_s = max(start_s + 0.02, float(event[1]))
        dur_s = end_s - start_s
        pitch_midi = int(round(float(event[2])))
        amp = float(np.clip(float(event[3]), 0.0, 1.0))
        raw_bends = event[4] if len(event) > 4 and event[4] is not None else []
        # Basic Pitch contour bins are 1/3 semitone per bin
        bends_st = [round(float(b) / 3.0, 3) for b in raw_bends]
        contour, detected_bend, has_vibrato = _summarize_pitch_bends(bends_st, dur_s)

        confidence = round(float(np.clip(0.35 + amp * 0.63, 0.2, 0.99)), 3)
        note_obj: dict[str, Any] = {
            "startTimeSec": round(start_s, 4),
            "endTimeSec": round(end_s, 4),
            "durationSec": round(dur_s, 4),
            "midiPitch": pitch_midi,
            "confidence": confidence,
            "amplitude": round(amp, 3),
            "hasVibrato": has_vibrato,
        }
        if bends_st:
            note_obj["pitchBendSemitones"] = bends_st
            note_obj["pitchBendContour"] = contour
        if detected_bend is not None:
            note_obj["detectedBendSemitones"] = detected_bend
        notes.append(note_obj)

    notes.sort(key=lambda n: (n["startTimeSec"], n["midiPitch"]))
    return {
        "notes": notes,
        "sample_rate": sample_rate,
        "duration_seconds": round(duration_seconds, 4),
        "backend": "basic_pitch",
        "device": device,
        "model": "basic_pitch",
    }


def _yin_pitch_hz(
    frame: np.ndarray,
    sample_rate: int,
    min_freq: float,
    max_freq: float,
) -> tuple[float | None, float]:
    """Cumulative mean normalized difference (YIN) pitch estimator for guitar frames."""
    n = len(frame)
    max_tau = min(n // 2, int(sample_rate / max(20.0, min_freq)))
    min_tau = max(2, int(sample_rate / max(min_freq + 1.0, max_freq)))
    if max_tau <= min_tau + 2:
        return None, 0.0

    # Fast FFT-based autocorrelation for YIN difference function
    x = frame.astype(np.float64)
    x = x - np.mean(x)
    energy = float(np.dot(x, x))
    if energy < 1e-8:
        return None, 0.0

    fft_len = 1 << int(np.ceil(np.log2(2 * n)))
    spec = np.fft.rfft(x, n=fft_len)
    acf = np.fft.irfft(spec * np.conj(spec), n=fft_len)[: max_tau + 1]

    # Prefix/suffix energy for exact difference d(tau)
    sq = x * x
    csum = np.concatenate(([0.0], np.cumsum(sq)))
    taus = np.arange(0, max_tau + 1)
    # Using window of length W = n - max_tau for unbiased comparison
    w = n - max_tau
    e0 = csum[w]
    e_tau = csum[w + taus] - csum[taus]
    # Recompute exact cross-correlation on first W samples via FFT
    x_w = x[:w]
    spec_w = np.fft.rfft(x_w, n=fft_len)
    spec_full = np.fft.rfft(x, n=fft_len)
    cross = np.fft.irfft(np.conj(spec_w) * spec_full, n=fft_len)[: max_tau + 1]
    diff = np.maximum(0.0, e0 + e_tau - 2.0 * cross)

    cmnd = np.ones(max_tau + 1, dtype=np.float64)
    running = 0.0
    for tau in range(1, max_tau + 1):
        running += diff[tau]
        cmnd[tau] = (diff[tau] * tau / running) if running > 1e-12 else 1.0

    search = cmnd[min_tau : max_tau + 1]
    if len(search) == 0:
        return None, 0.0

    # Pick first local dip below 0.22 (prevents octave-down errors), else global minimum
    dip_idx = -1
    for i in range(1, len(search) - 1):
        if search[i] < 0.22 and search[i] <= search[i - 1] and search[i] <= search[i + 1]:
            dip_idx = i
            break
    if dip_idx < 0:
        dip_idx = int(np.argmin(search))

    best_tau = min_tau + dip_idx
    best_cmnd = float(cmnd[best_tau])
    confidence = float(np.clip(1.0 - best_cmnd, 0.0, 1.0))
    if confidence < 0.35:
        return None, confidence

    # Parabolic interpolation around best_tau
    refined_tau = float(best_tau)
    if 1 <= best_tau < max_tau:
        y0, y1, y2 = cmnd[best_tau - 1], cmnd[best_tau], cmnd[best_tau + 1]
        denom = y0 - 2.0 * y1 + y2
        if abs(denom) > 1e-12:
            shift = 0.5 * (y0 - y2) / denom
            if abs(shift) <= 1.0:
                refined_tau += shift

    freq_hz = sample_rate / max(1.0, refined_tau)
    if freq_hz < min_freq or freq_hz > max_freq:
        return None, 0.0
    return freq_hz, confidence


def _transcribe_dsp_fallback(
    mono: np.ndarray,
    sample_rate: int,
    *,
    onset_threshold: float,
    frame_threshold: float,
    min_note_duration_ms: float,
    min_frequency_hz: float,
    max_frequency_hz: float,
    report: ProgressCallback,
) -> dict[str, Any]:
    """Extract timed guitar notes, pitch-bend contours, and confidences via YIN + onset segmentation."""
    duration_seconds = float(len(mono)) / float(sample_rate) if sample_rate > 0 else 0.0
    if len(mono) < 512 or sample_rate <= 0:
        return {
            "notes": [],
            "sample_rate": sample_rate,
            "duration_seconds": round(duration_seconds, 4),
            "backend": "dsp-fallback",
            "model": "basic_pitch (dsp-fallback)",
        }

    # Noise gate & confidence thresholds derived from configurable sensitivity
    noise_gate_db = -58.0 + onset_threshold * 20.0
    noise_gate_rms = 10.0 ** (noise_gate_db / 20.0)
    min_frame_conf = float(np.clip(frame_threshold + 0.15, 0.25, 0.92))
    min_dur_sec = min_note_duration_ms / 1000.0

    win_size = 2048 if sample_rate >= 32000 else 1024
    hop_size = max(128, int(round(sample_rate * 0.008)))  # ~8 ms hop
    hop_sec = hop_size / float(sample_rate)
    num_frames = max(1, (len(mono) - win_size) // hop_size + 1)

    times = np.zeros(num_frames, dtype=np.float64)
    rms_arr = np.zeros(num_frames, dtype=np.float64)
    midi_arr = np.full(num_frames, np.nan, dtype=np.float64)
    conf_arr = np.zeros(num_frames, dtype=np.float64)
    flux_arr = np.zeros(num_frames, dtype=np.float64)

    hann = np.hanning(win_size).astype(np.float32)
    prev_mag: np.ndarray | None = None

    report(35, "Tracking frame-level guitar pitch contours and onset flux")
    for idx in range(num_frames):
        start = idx * hop_size
        seg = mono[start : start + win_size]
        if len(seg) < win_size:
            pad = np.zeros(win_size, dtype=np.float32)
            pad[: len(seg)] = seg
            seg = pad

        times[idx] = (start + win_size * 0.5) / float(sample_rate)
        rms = float(np.sqrt(np.mean(seg * seg)))
        rms_arr[idx] = rms

        mag = np.abs(np.fft.rfft(seg * hann))
        log_mag = np.log1p(10.0 * mag)
        if prev_mag is not None:
            flux_arr[idx] = float(np.maximum(0.0, log_mag - prev_mag).sum())
        prev_mag = log_mag

        if rms >= noise_gate_rms:
            freq, conf = _yin_pitch_hz(seg, sample_rate, min_frequency_hz, max_frequency_hz)
            if freq is not None and conf >= min_frame_conf * 0.7:
                midi_arr[idx] = 69.0 + 12.0 * np.log2(freq / 440.0)
                conf_arr[idx] = conf

    # Normalize spectral flux for onset boundary detection
    flux_max = float(np.max(flux_arr)) if len(flux_arr) > 0 else 0.0
    if flux_max > 1e-6:
        flux_norm = flux_arr / flux_max
    else:
        flux_norm = flux_arr

    report(70, "Segmenting guitar notes and extracting pitch-bend contours")
    # Segment contiguous voiced notes, splitting on strong flux peaks or >= 0.75 st discrete pitch jumps
    raw_segments: list[tuple[int, int]] = []
    in_note = False
    seg_start = 0
    anchor_midi = np.nan
    silent_run = 0
    max_silent = max(2, int(round(0.028 / hop_sec)))
    onset_flux_gate = float(np.clip(0.18 + onset_threshold * 0.45, 0.2, 0.75))

    for idx in range(num_frames):
        voiced = (rms_arr[idx] >= noise_gate_rms) and not np.isnan(midi_arr[idx])
        if voiced:
            if not in_note:
                in_note = True
                seg_start = idx
                anchor_midi = midi_arr[idx]
                silent_run = 0
            else:
                silent_run = 0
                # Check for new picked onset or discrete pitch jump (not smooth bend)
                is_flux_peak = (
                    idx > seg_start + 3
                    and flux_norm[idx] >= onset_flux_gate
                    and flux_norm[idx] >= flux_norm[idx - 1]
                    and (idx + 1 >= num_frames or flux_norm[idx] >= flux_norm[idx + 1])
                )
                prev_m = midi_arr[idx - 1] if not np.isnan(midi_arr[idx - 1]) else anchor_midi
                instant_jump = abs(midi_arr[idx] - prev_m) >= 0.85 and idx > seg_start + 3
                if is_flux_peak or instant_jump:
                    raw_segments.append((seg_start, idx))
                    seg_start = idx
                    anchor_midi = midi_arr[idx]
                elif abs(midi_arr[idx] - anchor_midi) < 0.25:
                    anchor_midi = 0.9 * anchor_midi + 0.1 * midi_arr[idx]
        elif in_note:
            silent_run += 1
            if silent_run >= max_silent:
                raw_segments.append((seg_start, idx - silent_run + 1))
                in_note = False
                silent_run = 0

    if in_note:
        raw_segments.append((seg_start, num_frames - silent_run))

    notes: list[dict[str, Any]] = []
    peak_global_rms = max(1e-5, float(np.max(rms_arr)))

    for s_idx, e_idx in raw_segments:
        if e_idx <= s_idx:
            continue
        start_t = max(0.0, float(s_idx * hop_size) / float(sample_rate))
        end_t = max(start_t + hop_sec, float(e_idx * hop_size) / float(sample_rate))
        dur_s = end_t - start_t
        if dur_s < min_dur_sec:
            continue

        m_slice = midi_arr[s_idx:e_idx]
        c_slice = conf_arr[s_idx:e_idx]
        r_slice = rms_arr[s_idx:e_idx]
        valid_mask = ~np.isnan(m_slice)
        valid_midis = m_slice[valid_mask]
        valid_confs = c_slice[valid_mask]
        if len(valid_midis) < 2:
            continue

        mean_conf = float(np.mean(valid_confs))
        if mean_conf < min_frame_conf * 0.7:
            continue

        # Base MIDI pitch: anchor to early stable pitch if bend rises significantly, else trimmed median
        head_n = max(2, min(5, len(valid_midis) // 3 or 2))
        early_midi = float(np.median(valid_midis[:head_n]))
        p90_midi = float(np.percentile(valid_midis, 90))
        base_float = early_midi if (p90_midi - early_midi) >= 0.45 else float(np.median(valid_midis))
        midi_pitch = int(round(base_float))

        # Downsample bend contour to <= 28 points
        stride = max(1, len(valid_midis) // 28)
        bends_st = [round(float(np.clip(m - midi_pitch, -6.0, 6.0)), 3) for m in valid_midis[::stride]]
        contour, detected_bend, has_vibrato = _summarize_pitch_bends(bends_st, dur_s)

        amp = float(np.clip(float(np.max(r_slice)) / peak_global_rms, 0.05, 1.0))
        note_obj: dict[str, Any] = {
            "startTimeSec": round(start_t, 4),
            "endTimeSec": round(end_t, 4),
            "durationSec": round(dur_s, 4),
            "midiPitch": midi_pitch,
            "confidence": round(float(np.clip(mean_conf, 0.15, 0.99)), 3),
            "amplitude": round(amp, 3),
            "hasVibrato": has_vibrato,
        }
        if bends_st:
            note_obj["pitchBendSemitones"] = bends_st
            note_obj["pitchBendContour"] = contour
        if detected_bend is not None:
            note_obj["detectedBendSemitones"] = detected_bend
        notes.append(note_obj)

    return {
        "notes": notes,
        "sample_rate": sample_rate,
        "duration_seconds": round(duration_seconds, 4),
        "backend": "dsp-fallback",
        "model": "basic_pitch (dsp-fallback)",
    }
