"""Offline beat and downbeat tracking supporting Beat This!, madmom, and DSP DP fallback."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from .audio_io import load_audio_pcm
from .config import detect_compute_device

ProgressCallback = Callable[[int, str], None]


def track_beats(
    input_path: Path,
    on_progress: ProgressCallback | None = None,
) -> dict[str, Any]:
    """Detect beat timestamps, downbeats (bar 1), BPM estimate, and time signature."""

    def report(pct: int, stage: str) -> None:
        if on_progress:
            on_progress(pct, stage)

    device = detect_compute_device()
    report(10, "Preparing audio for beat & downbeat tracking")

    result = _try_beat_this(input_path, device, report)
    if result is not None:
        report(100, "Beat This! tracking complete")
        return result

    result = _try_madmom(input_path, report)
    if result is not None:
        report(100, "madmom tracking complete")
        return result

    report(25, "Decoding audio for onset-flux DP beat tracker")
    audio, sample_rate = load_audio_pcm(input_path)
    mono = audio.mean(axis=0) if audio.ndim == 2 else audio
    result = _track_beats_dsp_dp(mono, sample_rate, report)
    result["device"] = device
    report(100, "Beat grid & TempoMap ready")
    return result


def _try_beat_this(
    input_path: Path,
    device: str,
    report: ProgressCallback,
) -> dict[str, Any] | None:
    """Run Beat This! (CPJKU) neural beat & downbeat tracker if installed."""
    try:
        from beat_this.inference import File2Beats  # type: ignore[import-not-found]
    except Exception:
        return None

    report(28, f"Running Beat This! neural beat/downbeat model on {device.upper()}")
    file2beats = File2Beats(checkpoint_path="final0", device=device, dbn=False)
    beats_arr, downbeats_arr = file2beats(str(input_path))
    beats_list = [float(t) for t in beats_arr]
    downbeats_list = [float(t) for t in downbeats_arr]

    report(82, "Building bar-indexed TempoMap from Beat This! predictions")
    tempo_map = _assemble_tempo_map(beats_list, downbeats_list)
    tempo_map["backend"] = "beat_this"
    tempo_map["device"] = device
    return tempo_map


def _try_madmom(
    input_path: Path,
    report: ProgressCallback,
) -> dict[str, Any] | None:
    """Run madmom RNN + DBN downbeat tracker if installed."""
    try:
        from madmom.features.downbeats import (  # type: ignore[import-not-found]
            DBNDownBeatTrackingProcessor,
            RNNDownBeatProcessor,
        )
    except Exception:
        return None

    report(30, "Running madmom RNN + DBN downbeat tracker")
    proc = DBNDownBeatTrackingProcessor(beats_per_bar=[3, 4], fps=100)
    act = RNNDownBeatProcessor()(str(input_path))
    preds = proc(act)

    beats: list[dict[str, Any]] = []
    bar = 0
    beats_per_bar_counts: list[int] = []
    for row in preds:
        time_sec = round(float(row[0]), 4)
        beat_in_bar = int(round(float(row[1])))
        if beat_in_bar == 1 or bar == 0:
            bar += 1
        beats.append({"time": time_sec, "bar": bar, "beat": max(1, beat_in_bar)})
        beats_per_bar_counts.append(max(1, beat_in_bar))

    bpm = _estimate_bpm_from_beats([b["time"] for b in beats])
    meter_num = max(beats_per_bar_counts) if beats_per_bar_counts else 4
    return {
        "beats": beats,
        "bpm_estimate": round(bpm, 2),
        "time_signature": f"{meter_num}/4",
        "backend": "madmom",
        "device": "cpu",
    }


def _track_beats_dsp_dp(
    mono: np.ndarray,
    sample_rate: int,
    report: ProgressCallback,
) -> dict[str, Any]:
    """Onset-strength spectral flux + autocorrelation BPM + Ellis DP beat/downbeat tracker."""
    duration = len(mono) / float(sample_rate)
    if duration < 0.5:
        return {
            "beats": [{"time": 0.0, "bar": 1, "beat": 1}],
            "bpm_estimate": 120.0,
            "time_signature": "4/4",
            "backend": "dsp-fallback",
        }

    frame_size = 512
    hop_size = 128  # ~2.9 ms at 44.1 kHz, ~5.8 ms at 22.05 kHz
    fps = sample_rate / float(hop_size)
    window = np.hanning(frame_size).astype(np.float32)

    # Center-pad by half a frame so frame `i` is centered exactly at sample `i * hop_size`
    half_frame = frame_size // 2
    padded_mono = np.pad(mono, (half_frame, half_frame), mode="constant")
    num_frames = max(1, (len(mono) + hop_size - 1) // hop_size)
    onset_env = np.zeros(num_frames, dtype=np.float32)
    low_band_env = np.zeros(num_frames, dtype=np.float32)
    prev_mag: np.ndarray | None = None

    freqs = np.fft.rfftfreq(frame_size, d=1.0 / sample_rate)
    low_mask = freqs <= 250.0

    report(42, "Computing spectral-flux onset envelope")
    for i in range(num_frames):
        start = i * hop_size
        seg = padded_mono[start : start + frame_size]
        if len(seg) < frame_size:
            tmp = np.zeros(frame_size, dtype=np.float32)
            tmp[: len(seg)] = seg
            seg = tmp
        mag = np.abs(np.fft.rfft(seg * window))
        log_mag = np.log1p(10.0 * mag)
        if prev_mag is not None:
            diff = np.maximum(0.0, log_mag - prev_mag)
            onset_env[i] = float(diff.sum())
            low_band_env[i] = float(diff[low_mask].sum())
        prev_mag = log_mag

    # Local mean subtraction & normalization
    win_half = max(3, int(round(0.25 * fps)))
    kernel = np.ones(2 * win_half + 1, dtype=np.float32) / float(2 * win_half + 1)
    local_mean = np.convolve(onset_env, kernel, mode="same")
    onset_env = np.maximum(0.0, onset_env - local_mean)
    max_val = float(onset_env.max())
    if max_val > 1e-6:
        onset_env /= max_val

    report(60, "Estimating tempo via autocorrelation prior (60-180 BPM)")
    min_bpm, max_bpm = 55.0, 195.0
    min_lag = max(4, int(round(fps * 60.0 / max_bpm)))
    max_lag = min(num_frames - 1, int(round(fps * 60.0 / min_bpm)))

    best_lag = int(round(fps * 60.0 / 120.0))
    best_score = -1.0
    centered = onset_env - onset_env.mean()
    for lag in range(min_lag, max_lag + 1):
        corr = float(np.dot(centered[:-lag], centered[lag:])) / max(1, num_frames - lag)
        bpm_cand = 60.0 * fps / float(lag)
        # Musical tempo prior centered around 115 BPM
        prior = float(np.exp(-0.5 * ((np.log2(bpm_cand / 115.0)) / 0.75) ** 2))
        score = corr * prior
        if score > best_score:
            best_score = score
            best_lag = lag

    period_frames = float(best_lag)
    bpm_estimate = 60.0 * fps / period_frames

    report(76, "Tracking beat grid via dynamic programming")
    # Dynamic programming beat tracker (Ellis 2007)
    tightness = 100.0
    cum_score = np.zeros(num_frames, dtype=np.float64)
    backlink = np.full(num_frames, -1, dtype=np.int32)
    search_min = max(1, int(round(period_frames * 0.5)))
    search_max = max(search_min + 1, int(round(period_frames * 1.5)))

    for i in range(num_frames):
        local = float(onset_env[i])
        best_prev = -1
        best_val = local
        lo = max(0, i - search_max)
        hi = i - search_min
        if hi >= lo:
            lags = np.arange(i - hi, i - lo + 1, dtype=np.float64)
            # Reverse order matches indices hi..lo
            prev_indices = i - lags.astype(np.int32)
            penalties = -tightness * (np.log(lags / period_frames) ** 2)
            candidates = cum_score[prev_indices] + penalties
            best_rel = int(np.argmax(candidates))
            if candidates[best_rel] + local > best_val:
                best_val = float(candidates[best_rel] + local)
                best_prev = int(prev_indices[best_rel])
        cum_score[i] = best_val
        backlink[i] = best_prev

    # Backtrack from strongest beat near the end
    tail_start = max(0, num_frames - int(round(period_frames * 1.5)))
    idx = tail_start + int(np.argmax(cum_score[tail_start:]))
    beat_frames: list[int] = []
    while idx >= 0:
        beat_frames.append(idx)
        idx = int(backlink[idx])
    beat_frames.reverse()

    # Refine each beat frame to the sharpest local onset peak, then snap to exact short-window attack
    refined_times: list[float] = []
    search_rad = max(2, int(round(0.025 * fps)))
    attack_win = max(16, int(round(0.004 * sample_rate)))  # 4 ms short-time energy window
    attack_search = int(round(0.022 * sample_rate))
    for bf in beat_frames:
        lo = max(0, bf - search_rad)
        hi = min(num_frames - 1, bf + search_rad)
        best_f = lo + int(np.argmax(onset_env[lo : hi + 1]))
        center_sample = best_f * hop_size
        # Find sharp positive energy rise within [-10ms, +22ms] around spectral-flux peak
        s_lo = max(0, center_sample - int(round(0.010 * sample_rate)))
        s_hi = min(len(mono) - attack_win - 1, center_sample + attack_search)
        if s_hi > s_lo + attack_win:
            seg_sq = mono[s_lo : s_hi + attack_win] ** 2
            csum = np.concatenate(([0.0], np.cumsum(seg_sq, dtype=np.float64)))
            local_e = (csum[attack_win:] - csum[:-attack_win]) / float(attack_win)
            e_diff = np.diff(local_e)
            if len(e_diff) > 0 and float(e_diff.max()) > 1e-6:
                peak_idx = int(np.argmax(e_diff))
                # Walk back to first point reaching 20% of the attack slope peak
                thresh = 0.2 * float(e_diff[peak_idx])
                onset_rel = peak_idx
                while onset_rel > 0 and e_diff[onset_rel - 1] > thresh:
                    onset_rel -= 1
                exact_sample = s_lo + onset_rel
                refined_times.append(round(exact_sample / float(sample_rate), 4))
                continue
        refined_times.append(round(max(0.0, center_sample / float(sample_rate)), 4))

    # Deduplicate any too-close beats
    clean_times: list[float] = []
    min_gap = (60.0 / max(bpm_estimate, 40.0)) * 0.45
    for t in refined_times:
        if not clean_times or (t - clean_times[-1]) >= min_gap:
            clean_times.append(t)

    # Determine downbeat phase (bar 1) using combined onset + low-band energy
    report(90, "Aligning bar 1 downbeat accents")
    meter = 4
    best_phase = 0
    best_phase_score = -1.0
    if len(clean_times) >= meter:
        for phase in range(meter):
            phase_indices = [
                min(num_frames - 1, max(0, int(round(t * sample_rate / hop_size))))
                for t in clean_times[phase::meter]
            ]
            score = float(
                np.mean(onset_env[phase_indices]) + 0.5 * np.mean(low_band_env[phase_indices])
            )
            if score > best_phase_score:
                best_phase_score = score
                best_phase = phase

    beats: list[dict[str, Any]] = []
    bar = 1
    for i, t in enumerate(clean_times):
        rel = (i - best_phase) % meter
        beat_num = rel + 1
        if i > 0 and beat_num == 1:
            bar += 1
        beats.append({"time": t, "bar": bar, "beat": beat_num})

    refined_bpm = _estimate_bpm_from_beats(clean_times) or bpm_estimate
    return {
        "beats": beats,
        "bpm_estimate": round(refined_bpm, 2),
        "time_signature": f"{meter}/4",
        "backend": "dsp-fallback",
    }


def _assemble_tempo_map(beats_sec: list[float], downbeats_sec: list[float]) -> dict[str, Any]:
    """Pair Beat This! beat & downbeat timestamps into bar-indexed TempoMap records."""
    if not beats_sec:
        return {
            "beats": [{"time": 0.0, "bar": 1, "beat": 1}],
            "bpm_estimate": 120.0,
            "time_signature": "4/4",
        }

    downbeat_set = sorted(downbeats_sec)

    def is_downbeat(t: float) -> bool:
        return any(abs(t - db) <= 0.065 for db in downbeat_set)

    # Infer beats per bar from median beat count between consecutive downbeats
    bar_lengths: list[int] = []
    current_count = 0
    seen_first_db = False
    for t in beats_sec:
        if is_downbeat(t):
            if seen_first_db and current_count > 0:
                bar_lengths.append(current_count)
            seen_first_db = True
            current_count = 1
        elif seen_first_db:
            current_count += 1
    meter = int(round(float(np.median(bar_lengths)))) if bar_lengths else 4
    meter = max(2, min(12, meter))

    beats: list[dict[str, Any]] = []
    bar = 1
    beat_in_bar = 1
    for idx, t in enumerate(beats_sec):
        if idx > 0:
            if is_downbeat(t):
                bar += 1
                beat_in_bar = 1
            else:
                beat_in_bar += 1
                if beat_in_bar > meter:
                    bar += 1
                    beat_in_bar = 1
        beats.append({"time": round(t, 4), "bar": bar, "beat": beat_in_bar})

    bpm = _estimate_bpm_from_beats(beats_sec)
    return {
        "beats": beats,
        "bpm_estimate": round(bpm, 2),
        "time_signature": f"{meter}/4",
    }


def _estimate_bpm_from_beats(beat_times: list[float]) -> float:
    if len(beat_times) < 2:
        return 120.0
    diffs = np.diff(np.array(beat_times, dtype=np.float64))
    valid = diffs[(diffs >= 0.2) & (diffs <= 2.0)]
    if len(valid) == 0:
        return 120.0
    median_ibi = float(np.median(valid))
    return float(np.clip(60.0 / median_ibi, 30.0, 300.0))
