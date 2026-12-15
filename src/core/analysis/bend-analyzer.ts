/**
 * Offline guitar bend contour analyzer.
 * Measures start pitch, rise speed, peak plateau cents error vs target interval,
 * plateau stability, and release control from a note's continuous pitch contour.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import type { PitchContourPoint } from "./pitch-contour";

export interface BendAnalysis {
  noteId: string;
  /** Baseline starting pitch before bend rise (MIDI float). */
  startMidiFloat: number;
  /** Sustained peak / plateau pitch (MIDI float). */
  peakMidiFloat: number;
  /** Measured upward bend excursion in semitones. */
  bendSemitones: number;
  /** Nearest standard guitar bend interval (0.5, 1, 2, 3, or 4 semitones) or caller target. */
  targetSemitones: number;
  /** Signed cents error at peak vs target interval (negative = flat/under-bent, positive = sharp). */
  peakCentsError: number;
  /** Timestamp when bend rise crosses 10% of excursion (sec). */
  riseStartTimeSec: number;
  /** Timestamp when bend reaches 90% of excursion (sec). */
  peakReachTimeSec: number;
  /** Rise duration from 10% to 90% of excursion (ms). */
  riseTimeMs: number;
  /** Bend rise speed (semitones/sec). */
  riseSpeedSemitonesPerSec: number;
  /** Plateau window boundaries (sec). */
  plateauStartTimeSec: number;
  plateauEndTimeSec: number;
  /** Duration held within +/- 18 cents of peak plateau (ms). */
  plateauDurationMs: number;
  /** Pitch standard deviation during plateau hold (cents). */
  plateauStabilityCents: number;
  /** Whether the player released the bend smoothly back toward the start pitch. */
  hasRelease: boolean;
  /** Signed cents error at release landing vs start pitch (null if no release). */
  releaseReturnCentsError: number | null;
  /** Duration of release descent in ms (null if no release). */
  releaseDurationMs: number | null;
  /** 0–100 score for release pitch return control (null if no release). */
  releaseControlScore: number | null;
  /** Confidence score in [0, 1]. */
  confidence: number;
}

export interface BendAnalyzerOptions {
  /** Optional explicit target bend interval in semitones (1 = half-step, 2 = whole-step, 3 = 1.5-step). */
  expectedTargetSemitones?: number;
  /** Minimum upward pitch rise in semitones to classify as a bend. Default 0.35 (35 cents). */
  minBendSemitones?: number;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

function stdDev(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  let sumSq = 0;
  for (const v of values) {
    const d = v - mean;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / values.length);
}

export function inferTargetBendSemitones(bendSemitones: number): number {
  // Standard guitar bend targets: quarter-tone blue bend (0.5), half-step (1),
  // whole-step (2), 1.5-step (3), two-step (4).
  if (bendSemitones < 0.72) return 0.5;
  if (bendSemitones < 1.5) return 1.0;
  if (bendSemitones < 2.5) return 2.0;
  if (bendSemitones < 3.5) return 3.0;
  return 4.0;
}

/**
 * Analyzes a single note's voiced contour slice for guitar bend features.
 * Returns `null` if the note does not exhibit a genuine upward bend.
 */
export function analyzeBend(
  noteId: string,
  noteContour: readonly PitchContourPoint[],
  options: BendAnalyzerOptions = {},
): BendAnalysis | null {
  const minBend = options.minBendSemitones ?? 0.35;
  const voiced = noteContour.filter(
    (p): p is PitchContourPoint & { midiFloat: number } =>
      p.midiFloat !== null && p.confidence >= 0.55,
  );

  if (voiced.length < 10) return null;

  const firstT = voiced[0]!.t;
  const lastT = voiced[voiced.length - 1]!.t;
  if (lastT - firstT < 0.08) return null;

  // 1. Baseline start pitch: median of early voiced frames (skipping first ~10ms transient)
  const baselineCandidates = voiced.filter(
    (p) => p.t >= firstT + 0.01 && p.t <= firstT + 0.065,
  );
  const startWindow =
    baselineCandidates.length >= 3 ? baselineCandidates : voiced.slice(0, 4);
  const startMidiFloat = median(startWindow.map((p) => p.midiFloat));

  // 2. Find robust peak plateau pitch around the primary peak cluster (contiguous region)
  const sortedPitches = voiced.map((p) => p.midiFloat).sort((a, b) => a - b);
  const p92 =
    sortedPitches[
      Math.min(sortedPitches.length - 1, Math.floor(sortedPitches.length * 0.92))
    ]!;

  // Locate the peak index closest to p92 (or highest peak) and expand contiguously
  let peakCenterIdx = 0;
  let maxMidi = -Infinity;
  for (let i = 0; i < voiced.length; i += 1) {
    const m = voiced[i]!.midiFloat;
    if (m > maxMidi) {
      maxMidi = m;
      peakCenterIdx = i;
    }
  }

  const plateauThresholdLow = p92 - 0.22;
  let platLeft = peakCenterIdx;
  while (
    platLeft > 0 &&
    voiced[platLeft - 1]!.midiFloat >= plateauThresholdLow
  ) {
    platLeft -= 1;
  }
  let platRight = peakCenterIdx;
  while (
    platRight + 1 < voiced.length &&
    voiced[platRight + 1]!.midiFloat >= plateauThresholdLow
  ) {
    platRight += 1;
  }

  const plateauPoints = voiced.slice(platLeft, platRight + 1);
  if (plateauPoints.length < 3) return null;

  const peakMidiFloat = median(plateauPoints.map((p) => p.midiFloat));
  const bendSemitones = peakMidiFloat - startMidiFloat;
  if (bendSemitones < minBend) return null;

  // Reject symmetric vibrato around startMidiFloat (where pitch dips equally below start)
  const minMidi = sortedPitches[0]!;
  const downwardExcursion = Math.max(0, startMidiFloat - minMidi);
  if (bendSemitones < 0.65 && downwardExcursion > bendSemitones * 0.65) {
    return null;
  }

  // Ensure the peak occurs AFTER the initial baseline (not a pre-bent falling glitch)
  const plateauStartPoint = plateauPoints[0]!;
  const plateauEndPoint = plateauPoints[plateauPoints.length - 1]!;
  if (plateauStartPoint.t <= firstT + 0.025 && peakCenterIdx < 3) {
    return null;
  }

  // 3. Measure rise speed (10% -> 90% of bend excursion)
  const rise10 = startMidiFloat + 0.1 * bendSemitones;
  const rise90 = startMidiFloat + 0.9 * bendSemitones;

  let riseStartIdx = 0;
  let peakReachIdx = peakCenterIdx;

  // Find first crossing above rise90 leading into plateau
  for (let i = 0; i <= peakCenterIdx; i += 1) {
    if (voiced[i]!.midiFloat >= rise90) {
      peakReachIdx = i;
      break;
    }
  }
  for (let i = peakReachIdx; i >= 0; i -= 1) {
    if (voiced[i]!.midiFloat <= rise10) {
      riseStartIdx = i;
      break;
    }
  }

  const riseStartTimeSec = voiced[riseStartIdx]!.t;
  const peakReachTimeSec = voiced[peakReachIdx]!.t;
  const riseTimeSec = Math.max(0.005, peakReachTimeSec - riseStartTimeSec);
  const riseTimeMs = Number((riseTimeSec * 1000).toFixed(1));
  const riseSpeedSemitonesPerSec = Number(
    ((0.8 * bendSemitones) / riseTimeSec).toFixed(2),
  );

  // 4. Plateau duration & stability
  const plateauStartTimeSec = plateauStartPoint.t;
  const plateauEndTimeSec = plateauEndPoint.t;
  const plateauDurationMs = Number(
    (Math.max(0, plateauEndTimeSec - plateauStartTimeSec) * 1000).toFixed(1),
  );
  const plateauCentsDeviations = plateauPoints.map(
    (p) => (p.midiFloat - peakMidiFloat) * 100,
  );
  const plateauStabilityCents = Number(stdDev(plateauCentsDeviations).toFixed(1));

  // 5. Target interval & peak cents error
  const targetSemitones =
    options.expectedTargetSemitones ?? inferTargetBendSemitones(bendSemitones);
  const peakCentsError = Number(
    ((bendSemitones - targetSemitones) * 100).toFixed(1),
  );

  // 6. Release detection & return pitch control
  const postPlateau = voiced.filter((p) => p.t > plateauEndTimeSec);
  let hasRelease = false;
  let releaseReturnCentsError: number | null = null;
  let releaseDurationMs: number | null = null;
  let releaseControlScore: number | null = null;

  if (postPlateau.length >= 4) {
    const tailWindow = postPlateau.slice(-Math.min(6, postPlateau.length));
    const tailMidi = median(tailWindow.map((p) => p.midiFloat));
    const dropRatio = (peakMidiFloat - tailMidi) / Math.max(0.01, bendSemitones);

    if (dropRatio >= 0.6) {
      hasRelease = true;
      releaseReturnCentsError = Number(
        ((tailMidi - startMidiFloat) * 100).toFixed(1),
      );
      const releaseLowThreshold = startMidiFloat + 0.15 * bendSemitones;
      const landingPoint =
        postPlateau.find((p) => p.midiFloat <= releaseLowThreshold) ??
        postPlateau[postPlateau.length - 1]!;
      releaseDurationMs = Number(
        (Math.max(0, landingPoint.t - plateauEndTimeSec) * 1000).toFixed(1),
      );

      // Score combines landing accuracy vs starting pitch (0..50c -> 100..0)
      const absErr = Math.abs(releaseReturnCentsError);
      releaseControlScore = Number(
        Math.max(0, Math.min(100, 100 - absErr * 2.2)).toFixed(1),
      );
    }
  }

  const meanConf =
    voiced.reduce((acc, p) => acc + p.confidence, 0) / voiced.length;

  return {
    noteId,
    startMidiFloat: Number(startMidiFloat.toFixed(4)),
    peakMidiFloat: Number(peakMidiFloat.toFixed(4)),
    bendSemitones: Number(bendSemitones.toFixed(3)),
    targetSemitones,
    peakCentsError,
    riseStartTimeSec: Number(riseStartTimeSec.toFixed(4)),
    peakReachTimeSec: Number(peakReachTimeSec.toFixed(4)),
    riseTimeMs,
    riseSpeedSemitonesPerSec,
    plateauStartTimeSec: Number(plateauStartTimeSec.toFixed(4)),
    plateauEndTimeSec: Number(plateauEndTimeSec.toFixed(4)),
    plateauDurationMs,
    plateauStabilityCents,
    hasRelease,
    releaseReturnCentsError,
    releaseDurationMs,
    releaseControlScore,
    confidence: Number(Math.max(0, Math.min(1, meanConf)).toFixed(3)),
  };
}
