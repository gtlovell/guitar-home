import { createHannWindow, Radix2Fft } from "../dsp/fft";
import type { TempoBeat } from "../schema/lesson";

export interface BeatGridDetectionResult {
  beats: TempoBeat[];
  bpmEstimate: number;
  timeSignature: string;
  backend: string;
}

export type BeatEditRippleMode = "none" | "shift_following" | "interpolate_bar";

export interface TempoMapBeatEdit {
  action: "nudge" | "set_time" | "insert" | "delete";
  beatIndex?: number;
  deltaSeconds?: number;
  timeSeconds?: number;
  ripple?: BeatEditRippleMode;
}

export interface TempoMapOverrideInput {
  bpmOverride?: number;
  timeSignature?: string;
  downbeatOffsetSeconds?: number;
  beatPhaseShift?: number;
  halfDoubleFactor?: 0.5 | 1 | 2;
  beatEdit?: TempoMapBeatEdit;
  editedBeats?: TempoBeat[];
  durationSeconds: number;
}

export interface TempoDriftBeatPoint {
  index: number;
  bar: number;
  beat: number;
  time: number;
  intervalSec: number;
  localBpm: number;
  deltaFromMeanBpm: number;
}

export interface TempoDriftSummary {
  minBpm: number;
  maxBpm: number;
  meanBpm: number;
  medianBpm: number;
  driftRangeBpm: number;
  maxStepBpm: number;
  hasTempoDrift: boolean;
  points: TempoDriftBeatPoint[];
}

export interface BeatPositionSnapshot {
  bar: number;
  beat: number;
  beatFraction: number;
  currentBeatTime: number;
  nextBeatTime: number;
  localBpm: number;
}

export interface BeatAccuracyMetrics {
  matchedCount: number;
  totalExpected: number;
  medianOffsetMs: number;
  meanOffsetMs: number;
  maxOffsetMs: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function parseTimeSignature(sig: string): [number, number] {
  const parts = sig.trim().split("/");
  const num = Number(parts[0]);
  const den = Number(parts[1]);
  const safeNum = Number.isInteger(num) && num >= 1 && num <= 16 ? num : 4;
  const safeDen =
    Number.isInteger(den) && [2, 4, 8, 16].includes(den) ? den : 4;
  return [safeNum, safeDen];
}

export function formatTimeSignature(
  numerator: number,
  denominator: number,
): string {
  const safeNum = Math.max(1, Math.min(16, Math.round(numerator)));
  const safeDen = [2, 4, 8, 16].includes(denominator) ? denominator : 4;
  return `${safeNum}/${safeDen}`;
}

/**
 * Generates an evenly spaced bar/beat TempoBeat grid for manual BPM / tap-tempo overrides.
 */
export function generateRegularBeats(options: {
  bpm: number;
  timeSignature: string;
  durationSeconds: number;
  downbeatOffsetSeconds?: number;
}): TempoBeat[] {
  const bpm = clamp(options.bpm, 20, 360);
  const [beatsPerBar] = parseTimeSignature(options.timeSignature);
  const duration = Math.max(0.1, options.durationSeconds);
  const beatInterval = 60 / bpm;

  // Normalize downbeat offset into [0, beatInterval * beatsPerBar) or allow explicit start >= 0
  let offset = options.downbeatOffsetSeconds ?? 0;
  if (!Number.isFinite(offset)) offset = 0;
  while (offset < 0) offset += beatInterval;

  const beats: TempoBeat[] = [];
  let idx = 0;
  while (true) {
    const t = offset + idx * beatInterval;
    if (t > duration + 0.001) break;
    const bar = Math.floor(idx / beatsPerBar) + 1;
    const beat = (idx % beatsPerBar) + 1;
    beats.push({
      time: Number(t.toFixed(4)),
      bar,
      beat,
    });
    idx += 1;
  }

  if (beats.length === 0) {
    beats.push({ time: 0, bar: 1, beat: 1 });
  }
  return beats;
}

/**
 * Computes BPM from an array of tap timestamps in milliseconds (uses the latest up to 8 taps).
 */
export function computeTapTempoBpm(
  tapTimestampsMs: readonly number[],
): number | null {
  if (tapTimestampsMs.length < 2) return null;
  const recent = tapTimestampsMs.slice(-8);
  const intervals: number[] = [];
  for (let i = 1; i < recent.length; i += 1) {
    const dt = (recent[i] ?? 0) - (recent[i - 1] ?? 0);
    if (dt >= 180 && dt <= 2500) {
      intervals.push(dt);
    }
  }
  if (intervals.length === 0) return null;
  const meanMs =
    intervals.reduce((acc, v) => acc + v, 0) / intervals.length;
  return Number(clamp(60000 / meanMs, 30, 300).toFixed(1));
}

/**
 * Computes median BPM from consecutive beat intervals, preserving non-uniform drift.
 */
export function estimateMedianBpmFromBeats(
  beats: readonly TempoBeat[],
  fallbackBpm = 120,
): number {
  if (beats.length < 2) {
    return Number(clamp(fallbackBpm, 20, 360).toFixed(2));
  }
  const diffs: number[] = [];
  for (let i = 1; i < beats.length; i += 1) {
    const dt = (beats[i]?.time ?? 0) - (beats[i - 1]?.time ?? 0);
    if (dt >= 0.16 && dt <= 3.0) {
      diffs.push(dt);
    }
  }
  if (diffs.length === 0) {
    return Number(clamp(fallbackBpm, 20, 360).toFixed(2));
  }
  diffs.sort((a, b) => a - b);
  const med = diffs[Math.floor(diffs.length / 2)] ?? 0.5;
  return Number(clamp(60 / med, 20, 360).toFixed(2));
}

/**
 * Analyzes instantaneous local BPM and tempo drift across `TempoMap.beats`.
 */
export function analyzeTempoDrift(
  beats: readonly TempoBeat[],
  fallbackBpm = 120,
): TempoDriftSummary {
  const safeFallback = Number(clamp(fallbackBpm, 20, 360).toFixed(2));
  if (beats.length < 2) {
    const first = beats[0];
    return {
      minBpm: safeFallback,
      maxBpm: safeFallback,
      meanBpm: safeFallback,
      medianBpm: safeFallback,
      driftRangeBpm: 0,
      maxStepBpm: 0,
      hasTempoDrift: false,
      points: first
        ? [
            {
              index: 0,
              bar: first.bar,
              beat: first.beat,
              time: first.time,
              intervalSec: Number((60 / safeFallback).toFixed(4)),
              localBpm: safeFallback,
              deltaFromMeanBpm: 0,
            },
          ]
        : [],
    };
  }

  const rawPoints: Array<{
    index: number;
    bar: number;
    beat: number;
    time: number;
    intervalSec: number;
    localBpm: number;
  }> = [];

  for (let i = 0; i < beats.length; i += 1) {
    const cur = beats[i]!;
    const next = beats[i + 1];
    const prev = i > 0 ? beats[i - 1] : null;
    const rawDt = next
      ? next.time - cur.time
      : prev
        ? cur.time - prev.time
        : 60 / safeFallback;
    const intervalSec = clamp(rawDt, 0.16, 3.0);
    const localBpm = Number(clamp(60 / intervalSec, 20, 360).toFixed(2));
    rawPoints.push({
      index: i,
      bar: cur.bar,
      beat: cur.beat,
      time: cur.time,
      intervalSec: Number(intervalSec.toFixed(4)),
      localBpm,
    });
  }

  const bpms = rawPoints.map((p) => p.localBpm);
  const sortedBpms = [...bpms].sort((a, b) => a - b);
  const minBpm = sortedBpms[0] ?? safeFallback;
  const maxBpm = sortedBpms[sortedBpms.length - 1] ?? safeFallback;
  const meanBpm = Number(
    (bpms.reduce((acc, v) => acc + v, 0) / Math.max(1, bpms.length)).toFixed(2),
  );
  const medianBpm = sortedBpms[Math.floor(sortedBpms.length / 2)] ?? safeFallback;
  const driftRangeBpm = Number((maxBpm - minBpm).toFixed(2));

  let maxStepBpm = 0;
  for (let i = 1; i < bpms.length; i += 1) {
    const step = Math.abs((bpms[i] ?? 0) - (bpms[i - 1] ?? 0));
    if (step > maxStepBpm) maxStepBpm = step;
  }

  return {
    minBpm,
    maxBpm,
    meanBpm,
    medianBpm,
    driftRangeBpm,
    maxStepBpm: Number(maxStepBpm.toFixed(2)),
    hasTempoDrift: driftRangeBpm >= 0.8,
    points: rawPoints.map((p) => ({
      ...p,
      deltaFromMeanBpm: Number((p.localBpm - meanBpm).toFixed(2)),
    })),
  };
}

function renumberBeatsChronologically(
  times: readonly number[],
  timeSignature: string,
  firstBeatPhase = 0,
): TempoBeat[] {
  const [beatsPerBar] = parseTimeSignature(timeSignature);
  const sorted = [...times]
    .filter((t) => Number.isFinite(t) && t >= 0)
    .sort((a, b) => a - b);

  if (sorted.length === 0) {
    return [{ time: 0, bar: 1, beat: 1 }];
  }

  const normalizedPhase =
    ((Math.trunc(firstBeatPhase) % beatsPerBar) + beatsPerBar) % beatsPerBar;
  const beats: TempoBeat[] = [];
  let bar = 1;
  for (let i = 0; i < sorted.length; i += 1) {
    const beatNum = ((i + normalizedPhase) % beatsPerBar) + 1;
    if (i > 0 && beatNum === 1) {
      bar += 1;
    }
    beats.push({
      time: Number((sorted[i] ?? 0).toFixed(4)),
      bar,
      beat: beatNum,
    });
  }
  return beats;
}

const MIN_BEAT_GAP_SECONDS = 0.12;

/**
 * Directly edits a single beat marker's timestamp on `TempoMap.beats` while preserving
 * strict chronological monotonicity. Optionally ripples following beats or interpolates
 * within the surrounding bar.
 */
export function setBeatMarkerTime(
  beats: readonly TempoBeat[],
  beatIndex: number,
  newTimeSeconds: number,
  options: {
    ripple?: BeatEditRippleMode;
    durationSeconds?: number;
  } = {},
): TempoBeat[] {
  if (beats.length === 0 || beatIndex < 0 || beatIndex >= beats.length) {
    return [...beats];
  }

  const ripple = options.ripple ?? "none";
  const maxDur =
    options.durationSeconds !== undefined && options.durationSeconds > 0
      ? options.durationSeconds
      : Infinity;
  const next = beats.map((b) => ({ ...b }));
  const target = next[beatIndex]!;
  const prev = beatIndex > 0 ? next[beatIndex - 1] : null;
  const after = beatIndex + 1 < next.length ? next[beatIndex + 1] : null;

  const minAllowed = prev ? prev.time + MIN_BEAT_GAP_SECONDS : 0;

  if (ripple === "shift_following") {
    const clampedTarget = clamp(newTimeSeconds, minAllowed, maxDur);
    const actualDelta = clampedTarget - target.time;
    for (let i = beatIndex; i < next.length; i += 1) {
      const shifted = Math.max(0, (next[i]?.time ?? 0) + actualDelta);
      next[i]!.time = Number(Math.min(maxDur, shifted).toFixed(4));
    }
    // Enforce monotonicity if clamped against maxDur
    for (let i = Math.max(1, beatIndex); i < next.length; i += 1) {
      if (next[i]!.time <= next[i - 1]!.time + 0.01) {
        next[i]!.time = Number((next[i - 1]!.time + MIN_BEAT_GAP_SECONDS).toFixed(4));
      }
    }
    return next;
  }

  if (ripple === "interpolate_bar") {
    // Interpolate beats between previous downbeat (or start) and next downbeat (or end)
    const anchorPrevIdx = Math.max(0, beatIndex - 1);
    const nextDownbeatIdx = next.findIndex(
      (b, idx) => idx > beatIndex && b.beat === 1,
    );
    const rightAnchorIdx =
      nextDownbeatIdx >= 0 ? nextDownbeatIdx : next.length - 1;
    const maxAllowed =
      rightAnchorIdx > beatIndex
        ? next[rightAnchorIdx]!.time -
          MIN_BEAT_GAP_SECONDS * (rightAnchorIdx - beatIndex)
        : maxDur;
    const clampedTarget = clamp(
      newTimeSeconds,
      minAllowed,
      Math.max(minAllowed, maxAllowed),
    );
    next[beatIndex]!.time = Number(clampedTarget.toFixed(4));

    // Re-space interior beats between beatIndex and rightAnchorIdx evenly
    const spanSteps = rightAnchorIdx - beatIndex;
    if (spanSteps >= 2) {
      const spanDur = next[rightAnchorIdx]!.time - clampedTarget;
      for (let k = 1; k < spanSteps; k += 1) {
        next[beatIndex + k]!.time = Number(
          (clampedTarget + (spanDur * k) / spanSteps).toFixed(4),
        );
      }
    }
    // Keep anchorPrevIdx referenced cleanly (already validated via minAllowed)
    void anchorPrevIdx;
    return next;
  }

  // Default: single-beat edit bounded tightly by immediate neighbors
  const maxAllowed = after
    ? Math.min(maxDur, after.time - MIN_BEAT_GAP_SECONDS)
    : maxDur;
  const clampedTarget = clamp(
    newTimeSeconds,
    minAllowed,
    Math.max(minAllowed, maxAllowed),
  );
  next[beatIndex]!.time = Number(clampedTarget.toFixed(4));
  return next;
}

/**
 * Nudges an individual beat marker by `deltaSeconds` (e.g., -0.010 or +0.025).
 */
export function nudgeBeatMarker(
  beats: readonly TempoBeat[],
  beatIndex: number,
  deltaSeconds: number,
  options: {
    ripple?: BeatEditRippleMode;
    durationSeconds?: number;
  } = {},
): TempoBeat[] {
  const cur = beats[beatIndex];
  if (!cur) return [...beats];
  return setBeatMarkerTime(beats, beatIndex, cur.time + deltaSeconds, options);
}

/**
 * Inserts a new beat marker at `timeSeconds` and cleanly renumbers bars/beats.
 */
export function insertBeatMarker(
  beats: readonly TempoBeat[],
  timeSeconds: number,
  timeSignature: string,
  durationSeconds?: number,
): TempoBeat[] {
  const safeTime = clamp(
    timeSeconds,
    0,
    durationSeconds !== undefined && durationSeconds > 0
      ? durationSeconds
      : Infinity,
  );
  // Avoid duplicate beat within 80 ms
  if (beats.some((b) => Math.abs(b.time - safeTime) < 0.08)) {
    return [...beats];
  }
  const firstPhase = beats[0] ? beats[0].beat - 1 : 0;
  const times = [...beats.map((b) => b.time), safeTime];
  return renumberBeatsChronologically(times, timeSignature, firstPhase);
}

/**
 * Removes an individual beat marker and renumbers bars/beats while keeping >= 1 beat.
 */
export function deleteBeatMarker(
  beats: readonly TempoBeat[],
  beatIndex: number,
  timeSignature: string,
): TempoBeat[] {
  if (beats.length <= 1 || beatIndex < 0 || beatIndex >= beats.length) {
    return [...beats];
  }
  const firstPhase = beats[0] ? beats[0].beat - 1 : 0;
  const remainingTimes = beats
    .filter((_, idx) => idx !== beatIndex)
    .map((b) => b.time);
  return renumberBeatsChronologically(remainingTimes, timeSignature, firstPhase);
}

/**
 * Applies manual overrides (BPM override, half-time/double-time, downbeat offset nudge,
 * bar-1 phase shift, time signature change, or direct individual beat-marker edits)
 * to an existing TempoMap beat array.
 */
export function applyTempoMapOverride(
  existingBeats: readonly TempoBeat[],
  currentBpm: number,
  currentTimeSignature: string,
  override: TempoMapOverrideInput,
): {
  beats: TempoBeat[];
  bpmEstimate: number;
  timeSignature: string;
} {
  const nextTimeSignature = override.timeSignature ?? currentTimeSignature;
  const [beatsPerBar] = parseTimeSignature(nextTimeSignature);
  const factor = override.halfDoubleFactor ?? 1;

  // Case 0a: Direct replacement with explicitly edited TempoMap.beats
  if (override.editedBeats && override.editedBeats.length > 0) {
    const cleaned = [...override.editedBeats]
      .filter((b) => Number.isFinite(b.time) && b.time >= 0)
      .sort((a, b) => a.time - b.time)
      .map((b) => ({
        time: Number(b.time.toFixed(4)),
        bar: Math.max(1, Math.round(b.bar)),
        beat: Math.max(1, Math.min(beatsPerBar, Math.round(b.beat))),
      }));
    return {
      beats: cleaned.length > 0 ? cleaned : [{ time: 0, bar: 1, beat: 1 }],
      bpmEstimate: estimateMedianBpmFromBeats(cleaned, currentBpm),
      timeSignature: nextTimeSignature,
    };
  }

  // Case 0b: Direct individual beat-marker edit (nudge, set_time, insert, delete)
  if (override.beatEdit) {
    const edit = override.beatEdit;
    let updatedBeats: TempoBeat[] = [...existingBeats];
    if (edit.action === "nudge" && edit.beatIndex !== undefined && edit.deltaSeconds !== undefined) {
      updatedBeats = nudgeBeatMarker(updatedBeats, edit.beatIndex, edit.deltaSeconds, {
        ripple: edit.ripple,
        durationSeconds: override.durationSeconds,
      });
    } else if (edit.action === "set_time" && edit.beatIndex !== undefined && edit.timeSeconds !== undefined) {
      updatedBeats = setBeatMarkerTime(updatedBeats, edit.beatIndex, edit.timeSeconds, {
        ripple: edit.ripple,
        durationSeconds: override.durationSeconds,
      });
    } else if (edit.action === "insert" && edit.timeSeconds !== undefined) {
      updatedBeats = insertBeatMarker(
        updatedBeats,
        edit.timeSeconds,
        nextTimeSignature,
        override.durationSeconds,
      );
    } else if (edit.action === "delete" && edit.beatIndex !== undefined) {
      updatedBeats = deleteBeatMarker(updatedBeats, edit.beatIndex, nextTimeSignature);
    }

    return {
      beats: updatedBeats.length > 0 ? updatedBeats : [{ time: 0, bar: 1, beat: 1 }],
      bpmEstimate: estimateMedianBpmFromBeats(updatedBeats, currentBpm),
      timeSignature: nextTimeSignature,
    };
  }

  // Case 1: Explicit BPM override or half/double factor -> regenerate clean grid anchored at downbeat
  if (override.bpmOverride !== undefined || factor !== 1) {
    const baseBpm = override.bpmOverride ?? currentBpm;
    const targetBpm = clamp(baseBpm * factor, 30, 300);
    const existingDownbeat =
      existingBeats.find((b) => b.beat === 1)?.time ??
      existingBeats[0]?.time ??
      0;
    const offset =
      override.downbeatOffsetSeconds !== undefined
        ? Math.max(0, override.downbeatOffsetSeconds)
        : existingDownbeat;

    const regenerated = generateRegularBeats({
      bpm: targetBpm,
      timeSignature: nextTimeSignature,
      durationSeconds: override.durationSeconds,
      downbeatOffsetSeconds: offset,
    });
    return {
      beats: regenerated,
      bpmEstimate: Number(targetBpm.toFixed(2)),
      timeSignature: nextTimeSignature,
    };
  }

  // Case 2: Preserve tracked beat timestamps while applying offset nudge, phase shift, or meter change
  if (existingBeats.length === 0) {
    const regenerated = generateRegularBeats({
      bpm: currentBpm,
      timeSignature: nextTimeSignature,
      durationSeconds: override.durationSeconds,
      downbeatOffsetSeconds: Math.max(0, override.downbeatOffsetSeconds ?? 0),
    });
    return {
      beats: regenerated,
      bpmEstimate: Number(clamp(currentBpm, 30, 300).toFixed(2)),
      timeSignature: nextTimeSignature,
    };
  }

  const firstDownbeatIdx = existingBeats.findIndex((b) => b.beat === 1);
  const baseDownbeatIdx = firstDownbeatIdx >= 0 ? firstDownbeatIdx : 0;
  const shift = Math.trunc(override.beatPhaseShift ?? 0);
  const newDownbeatIdx =
    (((baseDownbeatIdx + shift) % beatsPerBar) + beatsPerBar) % beatsPerBar;

  const currentFirstDownbeatTime = existingBeats[baseDownbeatIdx]?.time ?? 0;
  const deltaSeconds =
    override.downbeatOffsetSeconds !== undefined
      ? override.downbeatOffsetSeconds - currentFirstDownbeatTime
      : 0;

  const updated: TempoBeat[] = [];
  let bar = 1;
  for (let i = 0; i < existingBeats.length; i += 1) {
    const src = existingBeats[i];
    if (!src) continue;
    const shiftedTime = Math.max(0, src.time + deltaSeconds);
    if (shiftedTime > override.durationSeconds + 0.05) continue;
    const rel = (((i - newDownbeatIdx) % beatsPerBar) + beatsPerBar) % beatsPerBar;
    const beatNum = rel + 1;
    if (updated.length > 0 && beatNum === 1) {
      bar += 1;
    }
    updated.push({
      time: Number(shiftedTime.toFixed(4)),
      bar,
      beat: beatNum,
    });
  }

  return {
    beats: updated.length > 0 ? updated : [{ time: 0, bar: 1, beat: 1 }],
    bpmEstimate: Number(clamp(currentBpm, 30, 300).toFixed(2)),
    timeSignature: nextTimeSignature,
  };
}

/**
 * Returns all downbeat (bar 1) entries in chronological order.
 */
export function getDownbeats(beats: readonly TempoBeat[]): TempoBeat[] {
  return beats.filter((b) => b.beat === 1);
}

/**
 * Snaps an arbitrary timestamp to the nearest beat timestamp in `beats`.
 */
export function snapTimeToNearestBeat(
  timeSeconds: number,
  beats: readonly TempoBeat[],
): number {
  if (beats.length === 0) return Math.max(0, timeSeconds);
  let best = beats[0]?.time ?? 0;
  let bestDist = Math.abs(timeSeconds - best);
  for (let i = 1; i < beats.length; i += 1) {
    const t = beats[i]?.time ?? 0;
    const dist = Math.abs(timeSeconds - t);
    if (dist < bestDist) {
      bestDist = dist;
      best = t;
    }
  }
  return best;
}

/**
 * Snaps an arbitrary timestamp to the nearest bar downbeat (`beat === 1`).
 */
export function snapTimeToNearestBar(
  timeSeconds: number,
  beats: readonly TempoBeat[],
  durationSeconds?: number,
): number {
  const downbeats = getDownbeats(beats);
  if (downbeats.length === 0) {
    return snapTimeToNearestBeat(timeSeconds, beats);
  }

  const candidates = downbeats.map((b) => b.time);
  if (durationSeconds !== undefined && durationSeconds > (candidates[candidates.length - 1] ?? 0)) {
    // Allow snapping to implied closing barline at song end if close
    const lastBarDur =
      candidates.length >= 2
        ? (candidates[candidates.length - 1] ?? 0) -
          (candidates[candidates.length - 2] ?? 0)
        : 2;
    const impliedEnd = Math.min(
      durationSeconds,
      (candidates[candidates.length - 1] ?? 0) + lastBarDur,
    );
    candidates.push(impliedEnd);
  }

  let best = candidates[0] ?? 0;
  let bestDist = Math.abs(timeSeconds - best);
  for (let i = 1; i < candidates.length; i += 1) {
    const t = candidates[i] ?? 0;
    const dist = Math.abs(timeSeconds - t);
    if (dist < bestDist) {
      bestDist = dist;
      best = t;
    }
  }
  return Number(best.toFixed(4));
}

/**
 * Snaps a user-selected [startSeconds, endSeconds] loop range cleanly to exact bar lines.
 * Guarantees the resulting loop covers at least one complete bar.
 */
export function snapLoopRangeToBars(
  startSeconds: number,
  endSeconds: number,
  beats: readonly TempoBeat[],
  durationSeconds: number,
): {
  startSeconds: number;
  endSeconds: number;
  startBar: number;
  endBar: number;
} {
  const rawStart = Math.max(0, Math.min(startSeconds, endSeconds));
  const rawEnd = Math.min(durationSeconds, Math.max(startSeconds, endSeconds));
  const downbeats = getDownbeats(beats);

  if (downbeats.length === 0) {
    return {
      startSeconds: Number(rawStart.toFixed(3)),
      endSeconds: Number(Math.max(rawStart + 0.25, rawEnd).toFixed(3)),
      startBar: 1,
      endBar: 1,
    };
  }

  // Estimate average bar duration for final closing barline
  let barDuration = 2.0;
  if (downbeats.length >= 2) {
    const spans: number[] = [];
    for (let i = 1; i < downbeats.length; i += 1) {
      const dt = (downbeats[i]?.time ?? 0) - (downbeats[i - 1]?.time ?? 0);
      if (dt > 0.2) spans.push(dt);
    }
    if (spans.length > 0) {
      spans.sort((a, b) => a - b);
      barDuration = spans[Math.floor(spans.length / 2)] ?? 2.0;
    }
  }

  // Build barline array including closing bar boundary
  const barLines: Array<{ time: number; bar: number }> = downbeats.map((b) => ({
    time: b.time,
    bar: b.bar,
  }));
  const lastDb = barLines[barLines.length - 1];
  if (lastDb) {
    const closingTime = Math.min(durationSeconds, lastDb.time + barDuration);
    if (closingTime > lastDb.time + 0.2) {
      barLines.push({ time: Number(closingTime.toFixed(4)), bar: lastDb.bar + 1 });
    }
  }

  // Pick nearest barline for start and end
  let startIdx = 0;
  let bestStartDist = Infinity;
  for (let i = 0; i < barLines.length - 1; i += 1) {
    const dist = Math.abs((barLines[i]?.time ?? 0) - rawStart);
    if (dist < bestStartDist) {
      bestStartDist = dist;
      startIdx = i;
    }
  }

  let endIdx = Math.min(barLines.length - 1, startIdx + 1);
  let bestEndDist = Infinity;
  for (let i = startIdx + 1; i < barLines.length; i += 1) {
    const dist = Math.abs((barLines[i]?.time ?? 0) - rawEnd);
    if (dist < bestEndDist) {
      bestEndDist = dist;
      endIdx = i;
    }
  }

  const startBarLine = barLines[startIdx] ?? { time: rawStart, bar: 1 };
  const endBarLine = barLines[endIdx] ?? {
    time: Math.min(durationSeconds, startBarLine.time + barDuration),
    bar: startBarLine.bar + 1,
  };

  return {
    startSeconds: Number(startBarLine.time.toFixed(4)),
    endSeconds: Number(Math.max(startBarLine.time + 0.25, endBarLine.time).toFixed(4)),
    startBar: startBarLine.bar,
    endBar: Math.max(startBarLine.bar, endBarLine.bar - 1),
  };
}

/**
 * Resolves the musical bar/beat position at any song timestamp from a TempoMap.
 */
export function getBeatPositionAtTime(
  timeSeconds: number,
  beats: readonly TempoBeat[],
  fallbackBpm = 120,
  timeSignature = "4/4",
): BeatPositionSnapshot {
  const [beatsPerBar] = parseTimeSignature(timeSignature);
  const safeTime = Math.max(0, timeSeconds);

  if (beats.length === 0) {
    const beatDur = 60 / clamp(fallbackBpm, 20, 360);
    const totalBeats = safeTime / beatDur;
    const whole = Math.floor(totalBeats);
    return {
      bar: Math.floor(whole / beatsPerBar) + 1,
      beat: (whole % beatsPerBar) + 1,
      beatFraction: totalBeats - whole,
      currentBeatTime: whole * beatDur,
      nextBeatTime: (whole + 1) * beatDur,
      localBpm: fallbackBpm,
    };
  }

  // Binary search for latest beat <= safeTime
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if ((beats[mid]?.time ?? 0) <= safeTime) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const first = beats[0]!;
  if (safeTime < first.time) {
    const secondTime = beats[1]?.time ?? first.time + 60 / fallbackBpm;
    const beatDur = Math.max(0.15, secondTime - first.time);
    return {
      bar: 1,
      beat: 1,
      beatFraction: 0,
      currentBeatTime: first.time,
      nextBeatTime: secondTime,
      localBpm: Number((60 / beatDur).toFixed(2)),
    };
  }

  const cur = beats[lo]!;
  const next = beats[lo + 1];
  const prev = lo > 0 ? beats[lo - 1] : null;
  const beatDur = next
    ? Math.max(0.15, next.time - cur.time)
    : prev
      ? Math.max(0.15, cur.time - prev.time)
      : 60 / fallbackBpm;

  const fraction = clamp((safeTime - cur.time) / beatDur, 0, 0.9999);
  return {
    bar: cur.bar,
    beat: cur.beat,
    beatFraction: fraction,
    currentBeatTime: cur.time,
    nextBeatTime: next ? next.time : cur.time + beatDur,
    localBpm: Number(clamp(60 / beatDur, 20, 360).toFixed(2)),
  };
}

/**
 * Pure TypeScript offline beat & downbeat tracker (fallback when local Python ML worker is offline).
 * Uses centered STFT spectral-flux onset envelope, autocorrelation BPM prior,
 * Ellis dynamic-programming beat tracking, and short-window attack refinement.
 */
export function detectTempoMapFromPcm(
  mono: Float32Array,
  sampleRate: number,
): BeatGridDetectionResult {
  const duration = mono.length / sampleRate;
  if (duration < 0.5 || sampleRate <= 0) {
    return {
      beats: [{ time: 0, bar: 1, beat: 1 }],
      bpmEstimate: 120,
      timeSignature: "4/4",
      backend: "local-dsp",
    };
  }

  const frameSize = 512;
  const hopSize = 128;
  const halfFrame = frameSize >> 1;
  const fps = sampleRate / hopSize;
  const fft = new Radix2Fft(frameSize);
  const window = createHannWindow(frameSize);
  const binCount = (frameSize >> 1) + 1;
  const binHz = sampleRate / frameSize;
  const lowMaxBin = Math.min(binCount - 1, Math.ceil(250 / binHz));

  const numFrames = Math.max(1, Math.ceil(mono.length / hopSize));
  const onsetEnv = new Float32Array(numFrames);
  const lowBandEnv = new Float32Array(numFrames);

  const frameBuf = new Float32Array(frameSize);
  const scratchReal = new Float32Array(frameSize);
  const scratchImag = new Float32Array(frameSize);
  const mag = new Float32Array(binCount);
  const prevLogMag = new Float32Array(binCount);
  let hasPrev = false;

  for (let i = 0; i < numFrames; i += 1) {
    const center = i * hopSize;
    const start = center - halfFrame;
    for (let s = 0; s < frameSize; s += 1) {
      const idx = start + s;
      frameBuf[s] = idx >= 0 && idx < mono.length ? (mono[idx] ?? 0) : 0;
    }
    fft.computeMagnitudeSpectrum(
      frameBuf,
      window,
      scratchReal,
      scratchImag,
      mag,
    );

    let totalFlux = 0;
    let lowFlux = 0;
    for (let k = 0; k < binCount; k += 1) {
      const logM = Math.log1p(10 * (mag[k] ?? 0));
      if (hasPrev) {
        const diff = logM - (prevLogMag[k] ?? 0);
        if (diff > 0) {
          totalFlux += diff;
          if (k <= lowMaxBin) lowFlux += diff;
        }
      }
      prevLogMag[k] = logM;
    }
    onsetEnv[i] = totalFlux;
    lowBandEnv[i] = lowFlux;
    hasPrev = true;
  }

  // Adaptive local mean subtraction & normalization
  const winHalf = Math.max(3, Math.round(0.25 * fps));
  const prefix = new Float64Array(numFrames + 1);
  for (let i = 0; i < numFrames; i += 1) {
    prefix[i + 1] = (prefix[i] ?? 0) + (onsetEnv[i] ?? 0);
  }

  let maxEnv = 0;
  for (let i = 0; i < numFrames; i += 1) {
    const lo = Math.max(0, i - winHalf);
    const hi = Math.min(numFrames, i + winHalf + 1);
    const localMean = ((prefix[hi] ?? 0) - (prefix[lo] ?? 0)) / Math.max(1, hi - lo);
    const val = Math.max(0, (onsetEnv[i] ?? 0) - localMean);
    onsetEnv[i] = val;
    if (val > maxEnv) maxEnv = val;
  }

  if (maxEnv > 1e-6) {
    for (let i = 0; i < numFrames; i += 1) {
      onsetEnv[i] = (onsetEnv[i] ?? 0) / maxEnv;
    }
  }

  // Autocorrelation tempo estimation with musical tempo prior (55..195 BPM)
  let meanEnv = 0;
  for (let i = 0; i < numFrames; i += 1) meanEnv += onsetEnv[i] ?? 0;
  meanEnv /= numFrames;

  const minLag = Math.max(4, Math.round((fps * 60) / 195));
  const maxLag = Math.min(numFrames - 1, Math.round((fps * 60) / 55));

  let bestLag = Math.round((fps * 60) / 120);
  let bestScore = -Infinity;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let sum = 0;
    const count = numFrames - lag;
    for (let i = 0; i < count; i += 1) {
      sum += ((onsetEnv[i] ?? 0) - meanEnv) * ((onsetEnv[i + lag] ?? 0) - meanEnv);
    }
    const corr = sum / Math.max(1, count);
    const bpmCand = (60 * fps) / lag;
    const logRatio = Math.log2(bpmCand / 115) / 0.75;
    const prior = Math.exp(-0.5 * logRatio * logRatio);
    const score = corr * prior;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const periodFrames = bestLag;
  const rawBpm = (60 * fps) / periodFrames;

  // Drift-adaptive Dynamic Programming beat tracker (Ellis 2007 with relaxed tightness
  // so organic ±8–15 BPM live rubato and tempo drift remain tightly tracked)
  const tightness = 24;
  const cumScore = new Float64Array(numFrames);
  const backlink = new Int32Array(numFrames).fill(-1);
  const localPeriodAtFrame = new Float32Array(numFrames).fill(periodFrames);
  const searchMin = Math.max(1, Math.round(periodFrames * 0.62));
  const searchMax = Math.max(searchMin + 1, Math.round(periodFrames * 1.48));

  for (let i = 0; i < numFrames; i += 1) {
    const local = onsetEnv[i] ?? 0;
    let bestVal = local;
    let bestPrev = -1;
    let bestLagUsed = periodFrames;
    const lo = Math.max(0, i - searchMax);
    const hi = i - searchMin;
    for (let prev = lo; prev <= hi; prev += 1) {
      const lag = i - prev;
      // Track against blended local + global period so smooth tempo ramps aren't pulled back
      const expectedPeriod = 0.72 * (localPeriodAtFrame[prev] ?? periodFrames) + 0.28 * periodFrames;
      const logDev = Math.log(lag / Math.max(1, expectedPeriod));
      const cand = (cumScore[prev] ?? 0) - tightness * logDev * logDev + local;
      if (cand > bestVal) {
        bestVal = cand;
        bestPrev = prev;
        bestLagUsed = lag;
      }
    }
    cumScore[i] = bestVal;
    backlink[i] = bestPrev;
    if (bestPrev >= 0) {
      const prevPeriod = localPeriodAtFrame[bestPrev] ?? periodFrames;
      localPeriodAtFrame[i] = clamp(
        0.55 * prevPeriod + 0.45 * bestLagUsed,
        periodFrames * 0.7,
        periodFrames * 1.4,
      );
    }
  }

  // Backtrack from strongest beat near track end
  const tailStart = Math.max(0, numFrames - Math.round(periodFrames * 1.5));
  let bestEnd = tailStart;
  for (let i = tailStart + 1; i < numFrames; i += 1) {
    if ((cumScore[i] ?? 0) > (cumScore[bestEnd] ?? 0)) {
      bestEnd = i;
    }
  }

  const beatFrames: number[] = [];
  let cursor = bestEnd;
  while (cursor >= 0) {
    beatFrames.push(cursor);
    cursor = backlink[cursor] ?? -1;
  }
  beatFrames.reverse();

  // Refine each beat to the sharpest local onset + short-window attack slope
  const searchRad = Math.max(2, Math.round(0.025 * fps));
  const attackWin = Math.max(16, Math.round(0.004 * sampleRate));
  const preSearch = Math.round(0.01 * sampleRate);
  const postSearch = Math.round(0.022 * sampleRate);

  const refinedTimes: number[] = [];
  for (const bf of beatFrames) {
    const lo = Math.max(0, bf - searchRad);
    const hi = Math.min(numFrames - 1, bf + searchRad);
    let bestF = lo;
    for (let f = lo + 1; f <= hi; f += 1) {
      if ((onsetEnv[f] ?? 0) > (onsetEnv[bestF] ?? 0)) bestF = f;
    }
    const centerSample = bestF * hopSize;
    const sLo = Math.max(0, centerSample - preSearch);
    const sHi = Math.min(mono.length - attackWin - 1, centerSample + postSearch);

    let exactSample = centerSample;
    if (sHi > sLo + attackWin) {
      const segLen = sHi - sLo + attackWin;
      const csum = new Float64Array(segLen + 1);
      for (let k = 0; k < segLen; k += 1) {
        const v = mono[sLo + k] ?? 0;
        csum[k + 1] = (csum[k] ?? 0) + v * v;
      }
      const eLen = sHi - sLo;
      const eDiff = new Float64Array(Math.max(1, eLen - 1));
      let peakDiff = 0;
      let peakIdx = 0;
      for (let k = 0; k < eLen - 1; k += 1) {
        const e0 = ((csum[k + attackWin] ?? 0) - (csum[k] ?? 0)) / attackWin;
        const e1 = ((csum[k + 1 + attackWin] ?? 0) - (csum[k + 1] ?? 0)) / attackWin;
        const d = e1 - e0;
        eDiff[k] = d;
        if (d > peakDiff) {
          peakDiff = d;
          peakIdx = k;
        }
      }
      if (peakDiff > 1e-6) {
        const thresh = 0.2 * peakDiff;
        let onsetRel = peakIdx;
        while (onsetRel > 0 && (eDiff[onsetRel - 1] ?? 0) > thresh) {
          onsetRel -= 1;
        }
        exactSample = sLo + onsetRel;
      }
    }
    refinedTimes.push(Number(Math.max(0, exactSample / sampleRate).toFixed(4)));
  }

  // Deduplicate close beats
  const cleanTimes: number[] = [];
  const minGap = (60 / Math.max(rawBpm, 40)) * 0.45;
  for (const t of refinedTimes) {
    const prev = cleanTimes[cleanTimes.length - 1];
    if (prev === undefined || t - prev >= minGap) {
      cleanTimes.push(t);
    }
  }

  // Align bar 1 downbeat phase using onset + low-band accent energy
  const meter = 4;
  let bestPhase = 0;
  let bestPhaseScore = -1;
  if (cleanTimes.length >= meter) {
    for (let phase = 0; phase < meter; phase += 1) {
      let sum = 0;
      let count = 0;
      for (let i = phase; i < cleanTimes.length; i += meter) {
        const f = clamp(
          Math.round(((cleanTimes[i] ?? 0) * sampleRate) / hopSize),
          0,
          numFrames - 1,
        );
        sum += (onsetEnv[f] ?? 0) + 0.5 * (lowBandEnv[f] ?? 0);
        count += 1;
      }
      const avg = count > 0 ? sum / count : 0;
      if (avg > bestPhaseScore) {
        bestPhaseScore = avg;
        bestPhase = phase;
      }
    }
  }

  const beats: TempoBeat[] = [];
  let bar = 1;
  for (let i = 0; i < cleanTimes.length; i += 1) {
    const rel = (((i - bestPhase) % meter) + meter) % meter;
    const beatNum = rel + 1;
    if (i > 0 && beatNum === 1) bar += 1;
    beats.push({
      time: cleanTimes[i] ?? 0,
      bar,
      beat: beatNum,
    });
  }

  // Median inter-beat interval -> BPM estimate
  let bpmEstimate = rawBpm;
  if (cleanTimes.length >= 2) {
    const diffs: number[] = [];
    for (let i = 1; i < cleanTimes.length; i += 1) {
      const dt = (cleanTimes[i] ?? 0) - (cleanTimes[i - 1] ?? 0);
      if (dt >= 0.2 && dt <= 2.0) diffs.push(dt);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      const med = diffs[Math.floor(diffs.length / 2)] ?? 0.5;
      bpmEstimate = clamp(60 / med, 30, 300);
    }
  }

  return {
    beats: beats.length > 0 ? beats : [{ time: 0, bar: 1, beat: 1 }],
    bpmEstimate: Number(bpmEstimate.toFixed(2)),
    timeSignature: `${meter}/4`,
    backend: "local-dsp",
  };
}

/**
 * Evaluates beat alignment error (ms) between detected beat timestamps and ground-truth beat timestamps.
 */
export function evaluateBeatGridAccuracy(
  detectedTimes: readonly number[],
  expectedTimes: readonly number[],
  toleranceMs = 50,
): BeatAccuracyMetrics {
  const offsets: number[] = [];
  for (const exp of expectedTimes) {
    let bestMs = Infinity;
    for (const det of detectedTimes) {
      const errMs = Math.abs(det - exp) * 1000;
      if (errMs < bestMs) bestMs = errMs;
    }
    if (bestMs <= toleranceMs) {
      offsets.push(bestMs);
    }
  }

  if (offsets.length === 0) {
    return {
      matchedCount: 0,
      totalExpected: expectedTimes.length,
      medianOffsetMs: Infinity,
      meanOffsetMs: Infinity,
      maxOffsetMs: Infinity,
    };
  }

  offsets.sort((a, b) => a - b);
  const median = offsets[Math.floor(offsets.length / 2)] ?? 0;
  const mean = offsets.reduce((acc, v) => acc + v, 0) / offsets.length;
  const max = offsets[offsets.length - 1] ?? 0;

  return {
    matchedCount: offsets.length,
    totalExpected: expectedTimes.length,
    medianOffsetMs: Number(median.toFixed(3)),
    meanOffsetMs: Number(mean.toFixed(3)),
    maxOffsetMs: Number(max.toFixed(3)),
  };
}
