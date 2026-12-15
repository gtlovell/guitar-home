/**
 * Configurable scoring thresholds for Guitar Home drills and lesson takes.
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { z } from "zod";

export const ScoringConfigSchema = z.object({
  /** Acceptable steady-note pitch window in cents (default ±20 cents). */
  pitchToleranceCents: z.number().finite().min(2).max(100),
  /** Target bend peak plateau accuracy in cents (default ≤10 cents). */
  bendPeakToleranceCents: z.number().finite().min(2).max(50),
  /** Minimum vibrato rate for target singing zone in Hz (default 4.0 Hz). */
  vibratoMinRateHz: z.number().finite().min(2).max(10),
  /** Maximum vibrato rate for target singing zone in Hz (default 7.0 Hz). */
  vibratoMaxRateHz: z.number().finite().min(3).max(12),
  /** Ideal minimum vibrato peak-to-peak width in cents (default 30 cents). */
  vibratoMinWidthCents: z.number().finite().min(10).max(150),
  /** Ideal maximum vibrato peak-to-peak width in cents (default 110 cents). */
  vibratoMaxWidthCents: z.number().finite().min(30).max(250),
  /** Acceptable mean signed timing offset bias in ms (default ±15 ms). */
  timingToleranceMs: z.number().finite().min(3).max(80),
  /** Consistency SD threshold considered locked-in pocket (default 12 ms). */
  timingTargetSdMs: z.number().finite().min(2).max(60),
  /** Consistency SD at which timing consistency score reaches 0 (default 55 ms). */
  timingMaxPenaltySdMs: z.number().finite().min(20).max(150),
  /** Legato IOI coefficient-of-variation ceiling where timing evenness hits 0 (default 0.35). */
  legatoMaxIoiCv: z.number().finite().min(0.1).max(1.0),
  /** Legato amplitude SD in dB where amplitude evenness hits 0 (default 8.0 dB). */
  legatoMaxAmpSdDb: z.number().finite().min(2).max(24),
  /** Detections below this confidence are marked neutral instead of penalizing (default 0.68). */
  minConfidenceThreshold: z.number().finite().min(0.2).max(0.95),
  /** Maximum temporal window (ms) for aligning a detected note to an expected note (default 180 ms). */
  alignmentWindowMs: z.number().finite().min(40).max(500),
});

export type ScoringConfig = z.infer<typeof ScoringConfigSchema>;

export const DEFAULT_SCORING_CONFIG: Readonly<ScoringConfig> = Object.freeze({
  pitchToleranceCents: 20,
  bendPeakToleranceCents: 10,
  vibratoMinRateHz: 4.0,
  vibratoMaxRateHz: 7.0,
  vibratoMinWidthCents: 30,
  vibratoMaxWidthCents: 110,
  timingToleranceMs: 15,
  timingTargetSdMs: 12,
  timingMaxPenaltySdMs: 55,
  legatoMaxIoiCv: 0.35,
  legatoMaxAmpSdDb: 8.0,
  minConfidenceThreshold: 0.68,
  alignmentWindowMs: 180,
});

export function resolveScoringConfig(
  overrides?: Partial<ScoringConfig> | null,
): ScoringConfig {
  if (!overrides) return { ...DEFAULT_SCORING_CONFIG };
  const merged = {
    ...DEFAULT_SCORING_CONFIG,
    ...overrides,
  };
  if (merged.vibratoMaxRateHz <= merged.vibratoMinRateHz) {
    merged.vibratoMaxRateHz = merged.vibratoMinRateHz + 1;
  }
  if (merged.vibratoMaxWidthCents <= merged.vibratoMinWidthCents) {
    merged.vibratoMaxWidthCents = merged.vibratoMinWidthCents + 20;
  }
  if (merged.timingMaxPenaltySdMs <= merged.timingTargetSdMs) {
    merged.timingMaxPenaltySdMs = merged.timingTargetSdMs + 20;
  }
  return ScoringConfigSchema.parse(merged);
}
