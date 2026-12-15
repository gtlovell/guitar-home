/**
 * Offline guitar vibrato contour analyzer.
 * Measures oscillation rate (Hz), peak-to-peak width (cents), cycle count, and
 * cycle evenness (0-100) on sustained passages or bend plateaus.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import type { PitchContourPoint } from "./pitch-contour";

export interface VibratoAnalysis {
  noteId: string;
  startTimeSec: number;
  endTimeSec: number;
  /** Oscillation frequency in Hz (typical guitar vibrato: 4-7 Hz). */
  rateHz: number;
  /** Peak-to-peak pitch excursion in cents. */
  widthCents: number;
  /** Number of complete vibrato cycles measured. */
  cycleCount: number;
  /** Cycle timing & width evenness score (0-100). */
  evenness: number;
  /** Coefficient of variation of cycle period durations (lower is steadier). */
  rateCv: number;
  /** Coefficient of variation of half-cycle amplitudes (lower is steadier). */
  widthCv: number;
  /** Confidence score in [0, 1]. */
  confidence: number;
}

export interface VibratoAnalyzerOptions {
  /** Minimum passage duration in seconds. Default 0.32s. */
  minDurationSec?: number;
  /** Minimum valid vibrato rate in Hz. Default 2.5 Hz. */
  minRateHz?: number;
  /** Maximum valid vibrato rate in Hz. Default 10.5 Hz. */
  maxRateHz?: number;
  /** Minimum peak-to-peak width in cents to qualify as vibrato. Default 18 cents. */
  minWidthCents?: number;
}

interface Extremum {
  t: number;
  valueCents: number;
  kind: "peak" | "trough";
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

function coefficientOfVariation(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  if (Math.abs(mean) < 1e-6) return 1;
  let sumSq = 0;
  for (const v of values) {
    const d = v - mean;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / values.length) / Math.abs(mean);
}

/**
 * Analyzes a voiced pitch contour segment for guitar vibrato.
 * Returns `null` if no consistent periodic pitch modulation is detected.
 */
export function analyzeVibrato(
  noteId: string,
  contour: readonly PitchContourPoint[],
  options: VibratoAnalyzerOptions = {},
): VibratoAnalysis | null {
  const minDurationSec = options.minDurationSec ?? 0.32;
  const minRateHz = options.minRateHz ?? 2.5;
  const maxRateHz = options.maxRateHz ?? 10.5;
  const minWidthCents = options.minWidthCents ?? 18;

  const voiced = contour.filter(
    (p): p is PitchContourPoint & { midiFloat: number } =>
      p.midiFloat !== null && p.confidence >= 0.55,
  );
  if (voiced.length < 18) return null;

  const startT = voiced[0]!.t;
  const endT = voiced[voiced.length - 1]!.t;
  if (endT - startT < minDurationSec) return null;

  // 1. Skip initial ~40 ms attack transient if present
  const body = voiced.filter((p) => p.t >= startT + 0.04);
  if (body.length < 16) return null;

  // 2. Linear detrend in cents so subtle drift doesn't mask vibrato cycles
  const n = body.length;
  let sumT = 0;
  let sumM = 0;
  for (const p of body) {
    sumT += p.t;
    sumM += p.midiFloat;
  }
  const meanT = sumT / n;
  const meanM = sumM / n;

  let cov = 0;
  let varT = 0;
  for (const p of body) {
    const dt = p.t - meanT;
    cov += dt * (p.midiFloat - meanM);
    varT += dt * dt;
  }
  const slope = varT > 1e-9 ? cov / varT : 0;

  const detrendedCents = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const p = body[i]!;
    const trend = meanM + slope * (p.t - meanT);
    detrendedCents[i] = (p.midiFloat - trend) * 100;
  }

  // 3. Light 3-point triangular smoothing (~15ms) to suppress single-hop jitter
  const smoothed = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const prev = detrendedCents[Math.max(0, i - 1)] ?? 0;
    const curr = detrendedCents[i] ?? 0;
    const next = detrendedCents[Math.min(n - 1, i + 1)] ?? 0;
    smoothed[i] = 0.25 * prev + 0.5 * curr + 0.25 * next;
  }

  // 4. Alternating peak/trough detection with hysteresis
  const minHalfCycleSec = 1 / (2 * maxRateHz * 1.15);
  const rawExtrema: Extremum[] = [];

  for (let i = 1; i < n - 1; i += 1) {
    const prev = smoothed[i - 1] ?? 0;
    const curr = smoothed[i] ?? 0;
    const next = smoothed[i + 1] ?? 0;
    const t = body[i]!.t;

    if (curr >= prev && curr > next) {
      rawExtrema.push({ t, valueCents: curr, kind: "peak" });
    } else if (curr <= prev && curr < next) {
      rawExtrema.push({ t, valueCents: curr, kind: "trough" });
    }
  }

  // Merge consecutive same-kind extrema (keep the more extreme) and enforce min prominence
  const alternating: Extremum[] = [];
  for (const ext of rawExtrema) {
    const last = alternating[alternating.length - 1];
    if (!last) {
      alternating.push(ext);
      continue;
    }

    if (last.kind === ext.kind) {
      if (
        (ext.kind === "peak" && ext.valueCents > last.valueCents) ||
        (ext.kind === "trough" && ext.valueCents < last.valueCents)
      ) {
        alternating[alternating.length - 1] = ext;
      }
      continue;
    }

    // Opposite kind: filter out tiny noise ripples
    if (
      ext.t - last.t >= minHalfCycleSec &&
      Math.abs(ext.valueCents - last.valueCents) >= minWidthCents * 0.55
    ) {
      alternating.push(ext);
    }
  }

  if (alternating.length < 4) return null;

  // 5. Measure peak-to-peak and trough-to-trough periods + peak-to-trough swings
  const periodsSec: number[] = [];
  const peaks = alternating.filter((e) => e.kind === "peak");
  const troughs = alternating.filter((e) => e.kind === "trough");

  for (let i = 1; i < peaks.length; i += 1) {
    periodsSec.push(peaks[i]!.t - peaks[i - 1]!.t);
  }
  for (let i = 1; i < troughs.length; i += 1) {
    periodsSec.push(troughs[i]!.t - troughs[i - 1]!.t);
  }

  const swingsCents: number[] = [];
  for (let i = 1; i < alternating.length; i += 1) {
    swingsCents.push(
      Math.abs(alternating[i]!.valueCents - alternating[i - 1]!.valueCents),
    );
  }

  if (periodsSec.length < 2 || swingsCents.length < 3) return null;

  const medianPeriodSec = median(periodsSec);
  if (medianPeriodSec <= 1e-4) return null;

  const rateHz = 1 / medianPeriodSec;
  const widthCents = median(swingsCents);

  if (
    rateHz < minRateHz ||
    rateHz > maxRateHz ||
    widthCents < minWidthCents ||
    widthCents > 280
  ) {
    return null;
  }

  const rateCv = coefficientOfVariation(periodsSec);
  const widthCv = coefficientOfVariation(swingsCents);
  const rawEvenness = 100 * (1 - 0.55 * rateCv - 0.45 * widthCv);
  const evenness = Math.max(0, Math.min(100, rawEvenness));

  const cycleCount = Math.floor((alternating.length - 1) / 2);
  if (cycleCount < 2) return null;

  const meanConf = body.reduce((acc, p) => acc + p.confidence, 0) / body.length;
  const cycleBonus = Math.min(1, cycleCount / 3);
  const confidence = Math.max(0, Math.min(1, meanConf * (0.65 + 0.35 * cycleBonus)));

  return {
    noteId,
    startTimeSec: Number(alternating[0]!.t.toFixed(4)),
    endTimeSec: Number(alternating[alternating.length - 1]!.t.toFixed(4)),
    rateHz: Number(rateHz.toFixed(2)),
    widthCents: Number(widthCents.toFixed(1)),
    cycleCount,
    evenness: Number(evenness.toFixed(1)),
    rateCv: Number(rateCv.toFixed(3)),
    widthCv: Number(widthCv.toFixed(3)),
    confidence: Number(confidence.toFixed(3)),
  };
}
