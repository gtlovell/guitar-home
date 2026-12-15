/**
 * Pure-TypeScript Attempt Scoring Engine.
 * Aligns detected dry-DI notes (`TakeAnalysisResult`) against expected drill/lesson notes
 * and produces `NoteResult`, `AttemptScore`, `EvaluatedNoteResult`, and `SkillSnapshot` values.
 *
 * Principles enforced:
 *  - Separate accuracy from feel: signed mean timing bias (`timing_offset_ms`) is computed
 *    and reported independently from timing consistency SD (`timing_sd_ms`).
 *  - Exclude bend travel frames when computing target-hold cents accuracy.
 *  - Mark low-confidence detections neutrally instead of penalizing the player.
 *  - Latency-aware: applies calibrated `DeviceProfile` input latency without double-subtracting.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { analyzeBend } from "../analysis/bend-analyzer";
import type { AnalyzedNote, TakeAnalysisResult } from "../analysis/take-analyzer";
import type { VibratoAnalysis } from "../analysis/vibrato-analyzer";
import { midiToNoteName } from "../music/constants";
import { AttemptScoreSchema, NoteResultSchema, type AttemptScore, type NoteResult } from "../schema/entities";
import type { LessonDocument } from "../schema/lesson";
import { beatToTimeSeconds } from "../tab/tempo-sync";
import { resolveScoringConfig, type ScoringConfig } from "./config";
import type {
  AttemptScoringSummary,
  EvaluatedNoteResult,
  ExpectedNote,
  NoteEvaluationStatus,
  SkillSnapshotPoint,
  TimingBiasClassification,
  TimingHistogramBucket,
} from "./types";

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Number(v.toFixed(1));
}

function round2(v: number): number {
  return Number(v.toFixed(2));
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function stdDev(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const avg = mean(values);
  let sumSq = 0;
  for (const v of values) {
    const d = v - avg;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / values.length);
}

/**
 * Classifies signed timing bias into rushing (< -tolerance), in-pocket, or dragging (> +tolerance).
 */
export function classifyTimingBias(
  meanOffsetMs: number,
  toleranceMs = 15,
): TimingBiasClassification {
  if (meanOffsetMs < -toleranceMs) return "rushing";
  if (meanOffsetMs > toleranceMs) return "dragging";
  return "in_pocket";
}

/**
 * Builds a 7-bin symmetric early/late ms offset histogram centered on 0 ms.
 */
export function buildTimingHistogram(
  offsetsMs: readonly number[],
  toleranceMs = 15,
): TimingHistogramBucket[] {
  const inner = Math.max(4, Math.round(toleranceMs / 3));
  const mid = Math.max(inner + 4, Math.round(toleranceMs));
  const outer = Math.max(mid + 10, Math.round(toleranceMs * 2));

  const bins: TimingHistogramBucket[] = [
    { id: "far-early", label: `< -${outer}`, minMs: -Infinity, maxMs: -outer, count: 0, isPocket: false },
    { id: "early", label: `-${outer}..-${mid}`, minMs: -outer, maxMs: -mid, count: 0, isPocket: false },
    { id: "slight-early", label: `-${mid}..-${inner}`, minMs: -mid, maxMs: -inner, count: 0, isPocket: true },
    { id: "dead-center", label: `±${inner}`, minMs: -inner, maxMs: inner, count: 0, isPocket: true },
    { id: "slight-late", label: `+${inner}..+${mid}`, minMs: inner, maxMs: mid, count: 0, isPocket: true },
    { id: "late", label: `+${mid}..+${outer}`, minMs: mid, maxMs: outer, count: 0, isPocket: false },
    { id: "far-late", label: `> +${outer}`, minMs: outer, maxMs: Infinity, count: 0, isPocket: false },
  ];

  for (const offset of offsetsMs) {
    for (let i = 0; i < bins.length; i += 1) {
      const bin = bins[i]!;
      const inLower = i === 0 ? offset < bin.maxMs : offset >= bin.minMs;
      const inUpper = i === bins.length - 1 ? offset >= bin.minMs : offset < bin.maxMs;
      if (inLower && inUpper) {
        bin.count += 1;
        break;
      }
    }
  }

  return bins;
}

/**
 * Converts a `LessonDocument` (or a time-bounded loop slice of it) into expected timed notes
 * scaled by playback speed ratio (0.25..1.0).
 */
export function lessonToExpectedNotes(
  lesson: LessonDocument,
  options: {
    startTimeSec?: number;
    endTimeSec?: number;
    speedRatio?: number;
  } = {},
): ExpectedNote[] {
  const speed = clamp(options.speedRatio ?? 1.0, 0.25, 1.0);
  const beatsPerBar = Math.max(1, lesson.tempoMap.timeSignature[0] || 4);
  const sliceStart = options.startTimeSec ?? 0;
  const sliceEnd = options.endTimeSec ?? Infinity;

  const sorted = [...lesson.notes].sort(
    (a, b) => a.startBeat - b.startBeat || a.string - b.string,
  );

  const expected: ExpectedNote[] = [];
  for (const note of sorted) {
    const rawTimeSec =
      note.startTime ?? beatToTimeSeconds(note.startBeat, lesson.tempoMap);
    if (rawTimeSec < sliceStart - 0.01 || rawTimeSec > sliceEnd + 0.01) {
      continue;
    }
    const rawEndSec = beatToTimeSeconds(
      note.startBeat + note.durationBeats,
      lesson.tempoMap,
    );
    const durationSec = Math.max(0.05, (rawEndSec - rawTimeSec) / speed);
    const bar = Math.floor(note.startBeat / beatsPerBar) + 1;
    const beat = (note.startBeat % beatsPerBar) + 1;
    const isStrongBeat = Math.abs(beat - 1) < 0.05 || Math.abs(beat - 3) < 0.05;

    const expectedArticulation = note.techniques.includes("hammer_on")
      ? "hammer_on"
      : note.techniques.includes("pull_off")
        ? "pull_off"
        : "picked";

    expected.push({
      id: note.id,
      expectedTimeSec: Number(((rawTimeSec - sliceStart) / speed).toFixed(4)),
      durationSec: Number(durationSec.toFixed(4)),
      midiPitch: note.midiPitch,
      string: note.string,
      fret: note.fret,
      techniques: note.techniques,
      bendSemitones: note.techniques.includes("bend")
        ? (note.bendSemitones ?? 2)
        : undefined,
      expectedArticulation,
      isStrongBeat,
      bar,
      beat: Number(beat.toFixed(2)),
    });
  }

  return expected;
}

/**
 * Computes a 0-100 score for a single bend's peak cents error against `bendPeakToleranceCents`.
 */
export function scoreBendPeakError(
  absPeakCentsError: number,
  toleranceCents: number,
): number {
  if (absPeakCentsError <= toleranceCents) {
    // 0c -> 100, tolerance (10c) -> 90
    return round1(100 - (absPeakCentsError / Math.max(1, toleranceCents)) * 10);
  }
  // Linearly decay from 90 at tolerance down to 0 at tolerance + 45c
  const excess = absPeakCentsError - toleranceCents;
  return round1(clamp(90 * (1 - excess / 45), 0, 90));
}

/**
 * Computes a 0-100 vibrato quality score combining rate zone (4-7 Hz), width stability, and evenness.
 */
export function scoreVibratoPassage(
  vibrato: VibratoAnalysis,
  config: ScoringConfig,
): number {
  // Rate score: 100 inside [minRateHz, maxRateHz], smooth linear falloff outside
  let rateScore = 100;
  if (vibrato.rateHz < config.vibratoMinRateHz) {
    rateScore = clamp(
      100 - (config.vibratoMinRateHz - vibrato.rateHz) * 35,
      0,
      100,
    );
  } else if (vibrato.rateHz > config.vibratoMaxRateHz) {
    rateScore = clamp(
      100 - (vibrato.rateHz - config.vibratoMaxRateHz) * 30,
      0,
      100,
    );
  }

  // Width score: 100 inside [minWidthCents, maxWidthCents], smooth falloff outside
  let widthScore = 100;
  if (vibrato.widthCents < config.vibratoMinWidthCents) {
    widthScore = clamp(
      100 - ((config.vibratoMinWidthCents - vibrato.widthCents) / 25) * 60,
      0,
      100,
    );
  } else if (vibrato.widthCents > config.vibratoMaxWidthCents) {
    widthScore = clamp(
      100 - ((vibrato.widthCents - config.vibratoMaxWidthCents) / 80) * 65,
      0,
      100,
    );
  }

  return round1(
    clamp(0.55 * vibrato.evenness + 0.25 * rateScore + 0.2 * widthScore, 0, 100),
  );
}

/**
 * Computes a 0-100 timing score component from mean offset bias & consistency SD.
 * Note: `AttemptScore` stores signed `timing_offset_ms` and `timing_sd_ms` separately;
 * this helper is used only for the composite `overall` score.
 */
export function scoreTimingComponent(
  meanOffsetMs: number,
  sdMs: number,
  config: ScoringConfig,
): number {
  const absBias = Math.abs(meanOffsetMs);
  const biasScore =
    absBias <= config.timingToleranceMs
      ? 100 - (absBias / Math.max(1, config.timingToleranceMs)) * 12
      : clamp(88 - ((absBias - config.timingToleranceMs) / 45) * 88, 0, 88);

  const sdScore =
    sdMs <= config.timingTargetSdMs
      ? 100 - (sdMs / Math.max(1, config.timingTargetSdMs)) * 10
      : clamp(
          90 *
            (1 -
              (sdMs - config.timingTargetSdMs) /
                Math.max(1, config.timingMaxPenaltySdMs - config.timingTargetSdMs)),
          0,
          90,
        );

  return round1(clamp(0.45 * biasScore + 0.55 * sdScore, 0, 100));
}

/**
 * Converts an `AttemptScore` into persisted `SkillSnapshot` data points.
 */
export function buildSkillSnapshots(score: AttemptScore): SkillSnapshotPoint[] {
  const points: SkillSnapshotPoint[] = [];
  if (score.pitch_accuracy !== null) {
    points.push({ skill: "pitch_accuracy", value: score.pitch_accuracy });
  }
  if (score.bend_accuracy !== null) {
    points.push({ skill: "bend_accuracy", value: score.bend_accuracy });
  }
  if (score.vibrato_score !== null) {
    points.push({ skill: "vibrato_score", value: score.vibrato_score });
  }
  if (score.timing_offset_ms !== null) {
    points.push({ skill: "timing_offset_ms", value: score.timing_offset_ms });
  }
  if (score.timing_sd_ms !== null) {
    points.push({ skill: "timing_sd_ms", value: score.timing_sd_ms });
  }
  if (score.legato_evenness !== null) {
    points.push({ skill: "legato_evenness", value: score.legato_evenness });
  }
  if (score.chord_tone_targeting !== null) {
    points.push({
      skill: "chord_tone_targeting",
      value: score.chord_tone_targeting,
    });
  }
  points.push({ skill: "overall", value: score.overall });
  return points;
}

interface ShiftedDetectedNote {
  note: AnalyzedNote;
  adjustedStartSec: number;
}

/**
 * Order-preserving DP alignment between expected notes and latency-compensated detected notes.
 * Returns a map from expected index `i` -> matched detected index `j` (or `-1` if missed).
 */
function alignExpectedToDetected(
  expected: readonly ExpectedNote[],
  detected: readonly ShiftedDetectedNote[],
  config: ScoringConfig,
): number[] {
  const E = expected.length;
  const D = detected.length;
  const matches = new Array<number>(E).fill(-1);
  if (E === 0 || D === 0) return matches;

  const maxWindowSec = config.alignmentWindowMs / 1000;
  const skipExpectedCost = 1.0;
  const skipDetectedCost = 0.28;

  // dp[i][j] = min cost aligning expected[0..i-1] with detected[0..j-1]
  const cols = D + 1;
  const dp = new Float64Array((E + 1) * cols);
  const back = new Uint8Array((E + 1) * cols); // 1 = match, 2 = skip expected, 3 = skip detected

  for (let i = 1; i <= E; i += 1) {
    dp[i * cols] = i * skipExpectedCost;
    back[i * cols] = 2;
  }
  for (let j = 1; j <= D; j += 1) {
    dp[j] = j * skipDetectedCost;
    back[j] = 3;
  }

  for (let i = 1; i <= E; i += 1) {
    const exp = expected[i - 1]!;
    const isBend =
      exp.bendSemitones !== undefined || Boolean(exp.techniques?.includes("bend"));
    const targetPitch = isBend
      ? exp.midiPitch + (exp.bendSemitones ?? 2)
      : exp.midiPitch;

    for (let j = 1; j <= D; j += 1) {
      const det = detected[j - 1]!;
      const idx = i * cols + j;

      let bestCost = dp[(i - 1) * cols + j]! + skipExpectedCost;
      let bestMove = 2;

      const skipDet = dp[i * cols + (j - 1)]! + skipDetectedCost;
      if (skipDet < bestCost) {
        bestCost = skipDet;
        bestMove = 3;
      }

      const dt = Math.abs(det.adjustedStartSec - exp.expectedTimeSec);
      // Allow wider window for bend notes or single-note drills when count is small
      const effectiveWindow =
        E === 1 ? Math.max(maxWindowSec, 0.75) : isBend ? maxWindowSec * 1.6 : maxWindowSec;

      if (dt <= effectiveWindow) {
        const timeCost = (dt / Math.max(0.02, effectiveWindow)) * 0.65;
        let pitchCost = 0.08; // neutral small cost for low-confidence detections
        if (!det.note.lowConfidence && det.note.medianMidiFloat !== null) {
          const measuredPitch =
            isBend && det.note.bend
              ? det.note.bend.peakMidiFloat
              : det.note.medianMidiFloat;
          const semitoneDiff = Math.min(
            Math.abs(measuredPitch - exp.midiPitch),
            Math.abs(measuredPitch - targetPitch),
          );
          pitchCost = Math.min(0.85, semitoneDiff * 0.25);
        }
        const matchCost = dp[(i - 1) * cols + (j - 1)]! + timeCost + pitchCost;
        if (matchCost < bestCost) {
          bestCost = matchCost;
          bestMove = 1;
        }
      }

      dp[idx] = bestCost;
      back[idx] = bestMove;
    }
  }

  // Backtrack optimal alignment
  let i = E;
  let j = D;
  while (i > 0 && j > 0) {
    const move = back[i * cols + j]!;
    if (move === 1) {
      matches[i - 1] = j - 1;
      i -= 1;
      j -= 1;
    } else if (move === 2) {
      i -= 1;
    } else {
      j -= 1;
    }
  }

  return matches;
}

export interface AlignAndScoreOptions {
  attemptId: string;
  expectedNotes: readonly ExpectedNote[];
  analysis: TakeAnalysisResult;
  /**
   * Calibrated `DeviceProfile` input latency in ms.
   * Automatically reconciles with `analysis.latencyCompensatedMs` so latency is never double-subtracted.
   */
  deviceInputLatencyMs?: number;
  /** Optional configurable scoring thresholds. */
  config?: Partial<ScoringConfig> | null;
  /** Optional timing-only focus (e.g., Funk Timing/Groove drill where pitch is free). */
  ignorePitchForHit?: boolean;
  /** Optional explicit bend accuracy override from a dedicated bend evaluator. */
  explicitBendAccuracy?: number | null;
  /** Optional explicit vibrato score override from a dedicated vibrato evaluator. */
  explicitVibratoScore?: number | null;
  /** Optional explicit legato evenness override from a dedicated legato evaluator. */
  explicitLegatoEvenness?: number | null;
}

/**
 * Aligns detected dry-DI notes to expected notes and computes `NoteResult[]`,
 * `AttemptScore`, and `SkillSnapshot` records.
 */
export function alignAndScoreTake(
  options: AlignAndScoreOptions,
): AttemptScoringSummary {
  const config = resolveScoringConfig(options.config);
  const { attemptId, expectedNotes, analysis } = options;

  const targetLatencyMs = Math.max(
    0,
    options.deviceInputLatencyMs ?? analysis.latencyCompensatedMs,
  );
  // Shift timestamps only by the delta not already applied during offline take analysis
  const deltaLatencySec = (targetLatencyMs - analysis.latencyCompensatedMs) / 1000;

  const shiftedDetected: ShiftedDetectedNote[] = analysis.notes.map((note) => ({
    note,
    adjustedStartSec: Math.max(0, note.startTimeSec - deltaLatencySec),
  }));

  const alignment = alignExpectedToDetected(expectedNotes, shiftedDetected, config);

  const noteResults: NoteResult[] = [];
  const evaluatedNotes: EvaluatedNoteResult[] = [];

  let detectedCount = 0;
  let hitCount = 0;
  let missedCount = 0;
  let lowConfidenceCount = 0;

  let pitchScoredTotal = 0;
  let pitchWithinToleranceCount = 0;
  const bendPeakScores: number[] = [];
  const timingOffsetsMs: number[] = [];

  let strongBeatTotal = 0;
  let strongBeatChordToneHits = 0;

  for (let i = 0; i < expectedNotes.length; i += 1) {
    const exp = expectedNotes[i]!;
    const detIdx = alignment[i] ?? -1;
    const isBendNote =
      exp.bendSemitones !== undefined || Boolean(exp.techniques?.includes("bend"));
    const expectedNoteName = midiToNoteName(exp.midiPitch);

    if (exp.isStrongBeat) {
      strongBeatTotal += 1;
    }

    if (detIdx < 0) {
      missedCount += 1;
      // Missed expected notes count against pitch accuracy (unless timing-only drill)
      if (!options.ignorePitchForHit && !isBendNote) {
        pitchScoredTotal += 1;
      }

      const nr = NoteResultSchema.parse({
        id: `${attemptId}-nr-${i + 1}`,
        attempt_id: attemptId,
        expected_note_id: exp.id,
        detected_pitch: null,
        cents_error: null,
        onset_offset_ms: null,
        detected: false,
        confidence: 0,
      });
      noteResults.push(nr);
      evaluatedNotes.push({
        noteResult: nr,
        status: "missed",
        string: exp.string,
        fret: exp.fret,
        expectedMidi: exp.midiPitch,
        expectedNoteName,
        detectedNoteName: null,
        expectedTimeSec: exp.expectedTimeSec,
        detectedTimeSec: null,
        articulation: null,
        rmsDb: null,
        isLowConfidence: false,
        isBendNote,
        bendPeakCentsError: null,
        bar: exp.bar,
        beat: exp.beat,
        isGapMuted: exp.isGapMuted,
      });
      continue;
    }

    const matched = shiftedDetected[detIdx]!;
    const det = matched.note;
    detectedCount += 1;

    const isLowConf =
      det.lowConfidence || det.confidence < config.minConfidenceThreshold;
    const rawOffsetMs = round1((matched.adjustedStartSec - exp.expectedTimeSec) * 1000);

    // PRD Principle #4: Mark low-confidence detections neutrally instead of penalizing
    if (isLowConf) {
      lowConfidenceCount += 1;
      const nr = NoteResultSchema.parse({
        id: `${attemptId}-nr-${i + 1}`,
        attempt_id: attemptId,
        expected_note_id: exp.id,
        detected_pitch: det.medianMidiFloat,
        cents_error: null,
        onset_offset_ms: rawOffsetMs,
        detected: true,
        confidence: Number(clamp(det.confidence, 0, 1).toFixed(3)),
      });
      noteResults.push(nr);
      evaluatedNotes.push({
        noteResult: nr,
        status: "low_confidence",
        string: exp.string,
        fret: exp.fret,
        expectedMidi: exp.midiPitch,
        expectedNoteName,
        detectedNoteName: det.noteName,
        expectedTimeSec: exp.expectedTimeSec,
        detectedTimeSec: Number(matched.adjustedStartSec.toFixed(4)),
        articulation: det.articulation,
        rmsDb: det.rmsDb,
        isLowConfidence: true,
        isBendNote,
        bendPeakCentsError: null,
        bar: exp.bar,
        beat: exp.beat,
        isGapMuted: exp.isGapMuted,
      });
      continue;
    }

    // High-confidence detection!
    timingOffsetsMs.push(rawOffsetMs);

    let centsError: number | null = null;
    let detectedPitch: number | null = det.medianMidiFloat;
    let bendPeakCentsError: number | null = null;
    let pitchPass = true;

    if (isBendNote) {
      // Exclude bend travel frames: evaluate strictly against bend peak plateau!
      const targetSemi = exp.bendSemitones ?? det.bend?.targetSemitones ?? 2;
      const contourSlice = analysis.contour.slice(
        det.contourStartIndex,
        det.contourEndIndex,
      );
      const bendEval =
        (det.bend && Math.abs(det.bend.targetSemitones - targetSemi) < 0.01
          ? det.bend
          : analyzeBend(det.id, contourSlice, {
              expectedTargetSemitones: targetSemi,
            })) ?? det.bend;

      if (bendEval) {
        // Compute error relative to expected target MIDI (exp.midiPitch + targetSemi)
        // or relative to start pitch excursion when player bends from expected fret
        const targetPeakMidi = exp.midiPitch + targetSemi;
        const absMidiErr = round1((bendEval.peakMidiFloat - targetPeakMidi) * 100);
        const relExcursionErr = round1(
          (bendEval.bendSemitones - targetSemi) * 100,
        );
        // Use whichever is closer if base fret was tuned slightly off, otherwise exact target peak
        bendPeakCentsError =
          Math.abs((bendEval.startMidiFloat - exp.midiPitch) * 100) <= 35
            ? absMidiErr
            : relExcursionErr;
        centsError = bendPeakCentsError;
        detectedPitch = bendEval.peakMidiFloat;
        const bendScore = scoreBendPeakError(
          Math.abs(bendPeakCentsError),
          config.bendPeakToleranceCents,
        );
        bendPeakScores.push(bendScore);
        pitchPass = Math.abs(bendPeakCentsError) <= config.bendPeakToleranceCents;
      } else if (det.medianMidiFloat !== null) {
        const targetPeakMidi = exp.midiPitch + targetSemi;
        centsError = round1((det.medianMidiFloat - targetPeakMidi) * 100);
        bendPeakCentsError = centsError;
        bendPeakScores.push(
          scoreBendPeakError(Math.abs(centsError), config.bendPeakToleranceCents),
        );
        pitchPass = Math.abs(centsError) <= config.bendPeakToleranceCents;
      }
    } else if (!options.ignorePitchForHit && det.medianMidiFloat !== null) {
      centsError = round1((det.medianMidiFloat - exp.midiPitch) * 100);
      pitchScoredTotal += 1;
      pitchPass = Math.abs(centsError) <= config.pitchToleranceCents;
      if (pitchPass) {
        pitchWithinToleranceCount += 1;
      }
    } else if (det.medianMidiFloat !== null) {
      centsError = round1((det.medianMidiFloat - exp.midiPitch) * 100);
    }

    const timingPass = Math.abs(rawOffsetMs) <= config.timingToleranceMs;

    let status: NoteEvaluationStatus = "hit";
    if (!options.ignorePitchForHit && !pitchPass && centsError !== null) {
      status = centsError > 0 ? "sharp" : "flat";
    } else if (!timingPass) {
      status = rawOffsetMs < 0 ? "early" : "late";
    } else {
      status = "hit";
    }

    if (status === "hit") {
      hitCount += 1;
    }

    if (exp.isStrongBeat && exp.isChordTone && pitchPass) {
      strongBeatChordToneHits += 1;
    }

    const nr = NoteResultSchema.parse({
      id: `${attemptId}-nr-${i + 1}`,
      attempt_id: attemptId,
      expected_note_id: exp.id,
      detected_pitch: detectedPitch !== null ? round2(detectedPitch) : null,
      cents_error: centsError,
      onset_offset_ms: rawOffsetMs,
      detected: true,
      confidence: Number(clamp(det.confidence, 0, 1).toFixed(3)),
    });

    noteResults.push(nr);
    evaluatedNotes.push({
      noteResult: nr,
      status,
      string: exp.string,
      fret: exp.fret,
      expectedMidi: exp.midiPitch,
      expectedNoteName,
      detectedNoteName: det.noteName,
      expectedTimeSec: exp.expectedTimeSec,
      detectedTimeSec: Number(matched.adjustedStartSec.toFixed(4)),
      articulation: det.articulation,
      rmsDb: det.rmsDb,
      isLowConfidence: false,
      isBendNote,
      bendPeakCentsError,
      bar: exp.bar,
      beat: exp.beat,
      isGapMuted: exp.isGapMuted,
    });
  }

  // Aggregate AttemptScore metrics
  const pitchAccuracy =
    pitchScoredTotal > 0
      ? round1((pitchWithinToleranceCount / pitchScoredTotal) * 100)
      : null;

  const bendAccuracy =
    options.explicitBendAccuracy !== undefined
      ? options.explicitBendAccuracy
      : bendPeakScores.length > 0
        ? round1(mean(bendPeakScores))
        : analysis.bends.length > 0
          ? round1(
              mean(
                analysis.bends.map((b) =>
                  scoreBendPeakError(
                    Math.abs(b.peakCentsError),
                    config.bendPeakToleranceCents,
                  ),
                ),
              ),
            )
          : null;

  const vibratoScore =
    options.explicitVibratoScore !== undefined
      ? options.explicitVibratoScore
      : analysis.vibratoPassages.length > 0
        ? round1(
            mean(
              analysis.vibratoPassages.map((v) =>
                scoreVibratoPassage(v, config),
              ),
            ),
          )
        : null;

  const timingOffsetMs =
    timingOffsetsMs.length > 0 ? round1(mean(timingOffsetsMs)) : null;
  const timingSdMs =
    timingOffsetsMs.length > 0 ? round1(stdDev(timingOffsetsMs)) : null;

  const legatoEvenness =
    options.explicitLegatoEvenness !== undefined
      ? options.explicitLegatoEvenness
      : analysis.legato.overallEvenness;

  const chordToneTargeting =
    strongBeatTotal > 0 && expectedNotes.some((n) => n.isChordTone !== undefined)
      ? round1((strongBeatChordToneHits / strongBeatTotal) * 100)
      : null;

  // Composite overall score combines only available (non-null) metrics
  const weightedComponents: Array<{ value: number; weight: number }> = [];
  if (pitchAccuracy !== null) {
    weightedComponents.push({ value: pitchAccuracy, weight: 0.3 });
  }
  if (bendAccuracy !== null) {
    weightedComponents.push({ value: bendAccuracy, weight: 0.25 });
  }
  if (vibratoScore !== null) {
    weightedComponents.push({ value: vibratoScore, weight: 0.2 });
  }
  if (timingOffsetMs !== null && timingSdMs !== null) {
    weightedComponents.push({
      value: scoreTimingComponent(timingOffsetMs, timingSdMs, config),
      weight: 0.25,
    });
  }
  if (legatoEvenness !== null) {
    weightedComponents.push({ value: legatoEvenness, weight: 0.25 });
  }
  if (chordToneTargeting !== null) {
    weightedComponents.push({ value: chordToneTargeting, weight: 0.15 });
  }

  let overall = 0;
  if (weightedComponents.length > 0) {
    const totalWeight = weightedComponents.reduce((a, c) => a + c.weight, 0);
    const weightedSum = weightedComponents.reduce(
      (a, c) => a + c.value * c.weight,
      0,
    );
    // Also factor detection completion rate softly if many expected notes were missed
    const validExpected = Math.max(1, expectedNotes.length - lowConfidenceCount);
    const completionRatio =
      expectedNotes.length > 0
        ? clamp((detectedCount - lowConfidenceCount) / validExpected, 0, 1)
        : 1;
    const rawOverall = weightedSum / totalWeight;
    overall = round1(
      clamp(
        expectedNotes.length > 1 && missedCount > 0 && pitchAccuracy === null
          ? rawOverall * (0.5 + 0.5 * completionRatio)
          : rawOverall,
        0,
        100,
      ),
    );
  } else if (expectedNotes.length > 0 && lowConfidenceCount === expectedNotes.length) {
    // All detections were low-confidence: report neutral 0 without crashing
    overall = 0;
  }

  const score = AttemptScoreSchema.parse({
    attempt_id: attemptId,
    pitch_accuracy: pitchAccuracy,
    bend_accuracy: bendAccuracy,
    vibrato_score: vibratoScore,
    timing_offset_ms: timingOffsetMs,
    timing_sd_ms: timingSdMs,
    legato_evenness: legatoEvenness,
    chord_tone_targeting: chordToneTargeting,
    overall,
  });

  const biasLabel = classifyTimingBias(
    timingOffsetMs ?? 0,
    config.timingToleranceMs,
  );
  const timingWithinTarget =
    timingOffsetMs !== null
      ? Math.abs(timingOffsetMs) <= config.timingToleranceMs
      : true;

  return {
    attemptId,
    score,
    noteResults,
    evaluatedNotes,
    skillSnapshots: buildSkillSnapshots(score),
    stats: {
      totalExpected: expectedNotes.length,
      detectedCount,
      hitCount,
      missedCount,
      lowConfidenceCount,
      pitchScoredCount: pitchScoredTotal,
      timingScoredCount: timingOffsetsMs.length,
      timingBiasLabel: biasLabel,
      timingWithinTarget,
      appliedLatencyMs: targetLatencyMs,
    },
    configUsed: config,
  };
}
