/**
 * Audio resampling, pitch-bend contour feature extraction, and TempoMap quantization/alignment
 * that preserves unquantized timing offsets (M5: LOV-267).
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { generateRegularBeats, parseTimeSignature } from "../audio/tempo-map";
import type { TempoMap } from "../schema/entities";
import type { LessonTempoMap } from "../schema/lesson";
import { beatToTimeSeconds, timeSecondsToBeat } from "../tab/tempo-sync";
import {
  DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS,
  type AlignedTranscribedNote,
  type PitchBendPoint,
  type QuantizeSubdivision,
  type RawTranscribedNote,
} from "./types";

/**
 * Resample mono Float32 PCM audio to `targetSampleRate` (e.g. 22,050 Hz for Basic Pitch)
 * using anti-aliased box averaging when downsampling and linear interpolation.
 */
export function resampleMonoPcm(
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate: number,
): Float32Array {
  if (samples.length === 0) return new Float32Array(0);
  if (
    sourceSampleRate <= 0 ||
    targetSampleRate <= 0 ||
    Math.abs(sourceSampleRate - targetSampleRate) < 1
  ) {
    return new Float32Array(samples);
  }

  const ratio = sourceSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outputLength);

  if (ratio > 1) {
    // Downsampling: light anti-aliasing average across each input bin
    const halfSpan = Math.max(0.5, ratio * 0.5);
    for (let i = 0; i < outputLength; i += 1) {
      const center = i * ratio;
      const start = Math.max(0, Math.floor(center - halfSpan));
      const end = Math.min(samples.length - 1, Math.ceil(center + halfSpan));
      let sum = 0;
      let count = 0;
      for (let j = start; j <= end; j += 1) {
        sum += samples[j] ?? 0;
        count += 1;
      }
      out[i] = count > 0 ? sum / count : 0;
    }
  } else {
    // Upsampling: linear interpolation
    for (let i = 0; i < outputLength; i += 1) {
      const srcIdx = i * ratio;
      const lo = Math.floor(srcIdx);
      const hi = Math.min(samples.length - 1, lo + 1);
      const frac = srcIdx - lo;
      const a = samples[lo] ?? 0;
      const b = samples[hi] ?? a;
      out[i] = a + (b - a) * frac;
    }
  }

  return out;
}

export interface PitchBendContourSummary {
  pitchBendContour: PitchBendPoint[];
  detectedBendSemitones?: number;
  hasVibrato: boolean;
}

/**
 * Inspects a per-note pitch-bend contour (in semitones relative to base MIDI pitch)
 * to extract structured contour points, sustained bend magnitude, and vibrato presence.
 */
export function analyzePitchBendContour(
  pitchBendSemitones: readonly number[] | undefined,
  durationSec: number,
): PitchBendContourSummary {
  if (!pitchBendSemitones || pitchBendSemitones.length === 0) {
    return { pitchBendContour: [], hasVibrato: false };
  }

  const safeDur = Math.max(0.01, durationSec);
  const count = pitchBendSemitones.length;
  const pitchBendContour: PitchBendPoint[] = pitchBendSemitones.map((st, idx) => ({
    timeOffsetSec: Number(
      ((count > 1 ? idx / (count - 1) : 0) * safeDur).toFixed(4),
    ),
    semitones: Number(Math.max(-12, Math.min(12, st)).toFixed(3)),
  }));

  if (count < 4) {
    return { pitchBendContour, hasVibrato: false };
  }

  // Baseline = median of first ~20% of frames (initial attack pitch)
  const headLen = Math.max(2, Math.floor(count * 0.2));
  const head = pitchBendSemitones.slice(0, headLen).sort((a, b) => a - b);
  const baseSt = head[head.length >> 1] ?? 0;

  const deltas = pitchBendSemitones.map((st) => st - baseSt);
  const sortedAsc = [...deltas].sort((a, b) => a - b);
  // Use 90th percentile to avoid single-frame pitch glitches masquerading as bends
  const p90 = sortedAsc[Math.min(sortedAsc.length - 1, Math.floor(sortedAsc.length * 0.9))] ?? 0;
  const p10 = sortedAsc[Math.floor(sortedAsc.length * 0.1)] ?? 0;

  // Sustained upward bend: at least 0.45 semitones above initial pitch
  let detectedBendSemitones: number | undefined;
  if (p90 >= 0.45 && safeDur >= 0.14) {
    // Snap to musical 0.5-semitone increments (0.5, 1, 1.5, 2, 2.5, 3, 4)
    const snapped = Math.min(4, Math.max(0.5, Math.round(p90 * 2) / 2));
    detectedBendSemitones = snapped;
  }

  // Vibrato: periodic oscillation (3.5..8.5 Hz) around mean with peak-to-peak >= 0.16 semitones
  let hasVibrato = false;
  if (safeDur >= 0.35 && count >= 12) {
    const bodyStart = Math.floor(count * 0.15);
    const body = pitchBendSemitones.slice(bodyStart);
    const mean = body.reduce((acc, v) => acc + v, 0) / body.length;
    const centered = body.map((v) => v - mean);
    const span = p90 - p10;

    let zeroCrossings = 0;
    for (let i = 1; i < centered.length; i += 1) {
      const prev = centered[i - 1] ?? 0;
      const curr = centered[i] ?? 0;
      if ((prev <= 0 && curr > 0) || (prev >= 0 && curr < 0)) {
        zeroCrossings += 1;
      }
    }

    const bodyDur = safeDur * (1 - 0.15);
    const approxCycles = zeroCrossings / 2;
    const approxRateHz = bodyDur > 0 ? approxCycles / bodyDur : 0;
    if (
      approxCycles >= 1.5 &&
      approxRateHz >= 3.2 &&
      approxRateHz <= 9.0 &&
      span >= 0.16 &&
      span <= 1.2
    ) {
      hasVibrato = true;
    }
  }

  return {
    pitchBendContour,
    detectedBendSemitones,
    hasVibrato,
  };
}

/**
 * Estimates a fallback BPM from raw note inter-onset intervals when no TempoMap exists.
 */
function estimateBpmFromRawNotes(rawNotes: readonly RawTranscribedNote[]): number {
  if (rawNotes.length < 4) return 110;
  const sorted = [...rawNotes].sort((a, b) => a.startTimeSec - b.startTimeSec);
  const iois: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const dt = (sorted[i]!.startTimeSec ?? 0) - (sorted[i - 1]!.startTimeSec ?? 0);
    if (dt >= 0.12 && dt <= 1.5) {
      iois.push(dt);
    }
  }
  if (iois.length < 3) return 110;
  iois.sort((a, b) => a - b);
  const medianIoi = iois[iois.length >> 1] ?? 0.5;
  // Fold into a comfortable musical beat tempo range [72..152 BPM]
  let bpm = 60 / medianIoi;
  while (bpm > 155) bpm /= 2;
  while (bpm < 70) bpm *= 2;
  return Math.round(Math.max(60, Math.min(180, bpm)));
}

/**
 * Builds a clean LessonTempoMap from a persisted Song TempoMap (or synthesizes a regular grid
 * if the song does not have a detected TempoMap yet).
 */
export function buildLessonTempoMapForTranscription(
  songTempoMap: TempoMap | LessonTempoMap | null | undefined,
  durationSeconds: number,
  rawNotes: readonly RawTranscribedNote[] = [],
): LessonTempoMap {
  if (songTempoMap) {
    // Already a LessonTempoMap
    if ("bpmEstimate" in songTempoMap && "timeSignature" in songTempoMap) {
      if (songTempoMap.beats.length > 0) {
        return songTempoMap;
      }
      const bpm = Math.max(20, Math.min(360, songTempoMap.bpmEstimate || 110));
      const tsStr = `${songTempoMap.timeSignature[0]}/${songTempoMap.timeSignature[1]}`;
      return {
        bpmEstimate: bpm,
        timeSignature: songTempoMap.timeSignature,
        beats: generateRegularBeats({
          bpm,
          timeSignature: tsStr,
          durationSeconds: Math.max(4, durationSeconds),
        }),
      };
    }

    // Persisted SQLite TempoMap entity
    const [num, den] = parseTimeSignature(songTempoMap.time_signature);
    const validDen = (
      [1, 2, 4, 8, 16].includes(den) ? den : 4
    ) as 1 | 2 | 4 | 8 | 16;
    const beats =
      songTempoMap.beats_json.length > 0
        ? songTempoMap.beats_json
        : generateRegularBeats({
            bpm: songTempoMap.bpm_estimate,
            timeSignature: songTempoMap.time_signature,
            durationSeconds: Math.max(4, durationSeconds),
          });
    return {
      bpmEstimate: Math.max(20, Math.min(360, songTempoMap.bpm_estimate)),
      timeSignature: [num, validDen],
      beats,
    };
  }

  const maxNoteEnd = rawNotes.reduce(
    (max, n) => Math.max(max, n.endTimeSec),
    0,
  );
  const safeDuration = Math.max(4, durationSeconds, maxNoteEnd + 1);
  const bpm = estimateBpmFromRawNotes(rawNotes);
  return {
    bpmEstimate: bpm,
    timeSignature: [4, 4],
    beats: generateRegularBeats({
      bpm,
      timeSignature: "4/4",
      durationSeconds: safeDuration,
    }),
  };
}

export interface TempoAlignmentOptions {
  quantizeSubdivision?: QuantizeSubdivision;
  quantizeStrength?: number;
}

/**
 * Quantizes and aligns raw transcribed note events against a `LessonTempoMap`,
 * preserving exact unquantized beats (`unquantizedStartBeat`) and signed millisecond
 * offsets (`timingOffsetMs`) for micro-timing accuracy.
 */
export function alignTranscribedNotesToTempoMap(
  rawNotes: readonly RawTranscribedNote[],
  tempoMap: LessonTempoMap,
  options: TempoAlignmentOptions = {},
): AlignedTranscribedNote[] {
  const subdivision =
    options.quantizeSubdivision ??
    DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.quantizeSubdivision;
  const strength = Math.max(
    0,
    Math.min(
      1,
      options.quantizeStrength ??
        DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS.quantizeStrength,
    ),
  );

  const sorted = [...rawNotes].sort((a, b) => {
    if (Math.abs(a.startTimeSec - b.startTimeSec) > 1e-4) {
      return a.startTimeSec - b.startTimeSec;
    }
    return a.midiPitch - b.midiPitch;
  });

  return sorted.map((note) => {
    const rawStartTimeSec = Math.max(0, note.startTimeSec);
    const rawEndTimeSec = Math.max(rawStartTimeSec + 0.02, note.endTimeSec);
    const rawDurationSec = rawEndTimeSec - rawStartTimeSec;

    const unquantizedStartBeat = timeSecondsToBeat(rawStartTimeSec, tempoMap);
    const unquantizedEndBeat = timeSecondsToBeat(rawEndTimeSec, tempoMap);
    const rawDurationBeats = Math.max(0.0625, unquantizedEndBeat - unquantizedStartBeat);

    const snappedStartBeat =
      Math.round(unquantizedStartBeat / subdivision) * subdivision;
    const blendedStartBeat =
      unquantizedStartBeat + (snappedStartBeat - unquantizedStartBeat) * strength;
    const startBeat = Number(Math.max(0, blendedStartBeat).toFixed(4));

    const snappedDurBeats = Math.max(
      subdivision,
      Math.round(rawDurationBeats / subdivision) * subdivision,
    );
    const durationBeats = Number(
      Math.max(0.125, Math.min(8, snappedDurBeats)).toFixed(4),
    );

    const quantizedStartTimeSec = beatToTimeSeconds(startBeat, tempoMap);
    const timingOffsetMs = Number(
      ((rawStartTimeSec - quantizedStartTimeSec) * 1000).toFixed(2),
    );

    const contourSummary =
      note.pitchBendContour && note.pitchBendContour.length > 0
        ? {
            pitchBendContour: note.pitchBendContour,
            detectedBendSemitones: note.detectedBendSemitones,
            hasVibrato: Boolean(note.hasVibrato),
          }
        : analyzePitchBendContour(note.pitchBendSemitones, rawDurationSec);

    return {
      ...note,
      startTimeSec: Number(rawStartTimeSec.toFixed(4)),
      endTimeSec: Number(rawEndTimeSec.toFixed(4)),
      durationSec: Number(rawDurationSec.toFixed(4)),
      pitchBendContour:
        contourSummary.pitchBendContour.length > 0
          ? contourSummary.pitchBendContour
          : note.pitchBendContour,
      detectedBendSemitones:
        note.detectedBendSemitones ?? contourSummary.detectedBendSemitones,
      hasVibrato: note.hasVibrato ?? contourSummary.hasVibrato,
      startBeat,
      durationBeats,
      unquantizedStartBeat: Number(unquantizedStartBeat.toFixed(4)),
      timingOffsetMs,
      rawStartTimeSec: Number(rawStartTimeSec.toFixed(4)),
      rawEndTimeSec: Number(rawEndTimeSec.toFixed(4)),
      quantizedStartTimeSec,
    };
  });
}
