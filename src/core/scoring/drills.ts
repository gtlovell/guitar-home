/**
 * Pure-TS definitions, plans, evaluators, and deterministic DI fixture generators
 * for the 4 MVP Technique Drills:
 *  - Bend Intonation (LOV-269)
 *  - Vibrato Control (LOV-269)
 *  - Legato Evenness (LOV-270)
 *  - Funk Timing & Groove (LOV-270)
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { analyzeBend, type BendAnalysis } from "../analysis/bend-analyzer";
import type { NoteArticulation } from "../analysis/legato-analyzer";
import type { TakeAnalysisResult } from "../analysis/take-analyzer";
import { analyzeVibrato, type VibratoAnalysis } from "../analysis/vibrato-analyzer";
import { isBarGapMuted } from "../audio/metronome-scheduler";
import { synthesizeGuitarDiClip } from "../dsp/guitar-synth";
import {
  STANDARD_GUITAR_TUNING,
  midiToNoteName,
  stringFretToMidi,
} from "../music/constants";
import type { LeftFinger } from "../schema/lesson";
import { resolveScoringConfig, type ScoringConfig } from "./config";
import {
  alignAndScoreTake,
  buildTimingHistogram,
  classifyTimingBias,
  scoreBendPeakError,
  scoreVibratoPassage,
} from "./engine";
import type {
  AttemptScoringSummary,
  ExpectedNote,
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
  return values.reduce((a, b) => a + b, 0) / values.length;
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

export type FretZoneId = "low" | "mid" | "high";

export const FRET_ZONES: Record<
  FretZoneId,
  { label: string; minFret: number; maxFret: number; defaultFret: number }
> = {
  low: { label: "Low (Frets 5–9)", minFret: 5, maxFret: 9, defaultFret: 7 },
  mid: { label: "Mid (Frets 9–14)", minFret: 9, maxFret: 14, defaultFret: 12 },
  high: { label: "High (Frets 14–19)", minFret: 14, maxFret: 19, defaultFret: 15 },
};

// ============================================================================
// 1. BEND INTONATION DRILL (LOV-269)
// ============================================================================

export type BendIntervalSemitones = 1 | 2 | 3;

export interface BendDrillConfig {
  targetSemitones: BendIntervalSemitones; // 1 = half-step, 2 = whole-step, 3 = 1.5-step
  fretZone: FretZoneId;
  string: 1 | 2 | 3;
  fret: number;
  requireRelease: boolean;
  playReferenceBeforeTake: boolean;
}

export const DEFAULT_BEND_DRILL_CONFIG: BendDrillConfig = {
  targetSemitones: 2,
  fretZone: "mid",
  string: 3, // G string
  fret: 12, // G4 (or fret 7 = D4)
  requireRelease: true,
  playReferenceBeforeTake: true,
};

export interface BendDrillPlan {
  drillId: string;
  config: BendDrillConfig;
  startMidi: number;
  targetMidi: number;
  startNoteName: string;
  targetNoteName: string;
  intervalLabel: string;
  expectedNotes: ExpectedNote[];
}

export interface BendDrillEvaluation {
  plan: BendDrillPlan;
  detectedBend: BendAnalysis | null;
  peakCentsError: number | null;
  withinTargetCents: boolean;
  riseTimeMs: number | null;
  riseSpeedSemitonesPerSec: number | null;
  plateauDurationMs: number | null;
  plateauStabilityCents: number | null;
  /** Number of voiced frames excluded during bend travel so slow bends aren't penalized. */
  travelFramesExcluded: number;
  plateauFramesCount: number;
  hasRelease: boolean;
  releaseReturnCentsError: number | null;
  releaseControlScore: number | null;
  contourPoints: Array<{
    t: number;
    centsFromStart: number;
    inPlateau: boolean;
  }>;
  scoring: AttemptScoringSummary;
}

export function formatBendIntervalLabel(semi: BendIntervalSemitones): string {
  if (semi === 1) return "½ Step (+100¢)";
  if (semi === 2) return "Whole Step (+200¢)";
  return "1½ Steps (+300¢)";
}

export function buildBendDrillPlan(config: BendDrillConfig): BendDrillPlan {
  const safeFret = clamp(Math.round(config.fret), 3, 21);
  const startMidi = stringFretToMidi(config.string, safeFret, STANDARD_GUITAR_TUNING, 0);
  const targetMidi = startMidi + config.targetSemitones;
  const drillId = `drill-bend-s${config.string}-f${safeFret}-${config.targetSemitones}st`;

  const expectedNotes: ExpectedNote[] = [
    {
      id: `${drillId}-note-1`,
      expectedTimeSec: 0.12,
      durationSec: 1.65,
      midiPitch: startMidi,
      string: config.string,
      fret: safeFret,
      techniques: ["bend"],
      bendSemitones: config.targetSemitones,
      expectRelease: config.requireRelease,
      expectedArticulation: "picked",
      bar: 1,
      beat: 1,
    },
  ];

  return {
    drillId,
    config: { ...config, fret: safeFret },
    startMidi,
    targetMidi,
    startNoteName: midiToNoteName(startMidi),
    targetNoteName: midiToNoteName(targetMidi),
    intervalLabel: formatBendIntervalLabel(config.targetSemitones),
    expectedNotes,
  };
}

export function evaluateBendDrill(
  attemptId: string,
  config: BendDrillConfig,
  analysis: TakeAnalysisResult,
  options: {
    deviceInputLatencyMs?: number;
    scoringConfig?: Partial<ScoringConfig> | null;
  } = {},
): BendDrillEvaluation {
  const plan = buildBendDrillPlan(config);
  const scoringCfg = resolveScoringConfig(options.scoringConfig);

  // Locate primary bend note and explicitly analyze against the configured target semitones
  const candidateNote =
    analysis.notes.find((n) => n.bend !== null) ??
    analysis.notes.find((n) => !n.lowConfidence) ??
    analysis.notes[0] ??
    null;

  let detectedBend: BendAnalysis | null = null;
  let travelFramesExcluded = 0;
  let plateauFramesCount = 0;
  const contourPoints: BendDrillEvaluation["contourPoints"] = [];

  if (candidateNote) {
    const slice = analysis.contour.slice(
      candidateNote.contourStartIndex,
      candidateNote.contourEndIndex,
    );
    detectedBend =
      analyzeBend(candidateNote.id, slice, {
        expectedTargetSemitones: plan.config.targetSemitones,
      }) ?? candidateNote.bend;

    const baseMidi = detectedBend?.startMidiFloat ?? plan.startMidi;
    for (const pt of slice) {
      if (pt.midiFloat === null || pt.confidence < 0.5) continue;
      const inPlateau =
        detectedBend !== null &&
        pt.t >= detectedBend.plateauStartTimeSec &&
        pt.t <= detectedBend.plateauEndTimeSec;
      if (inPlateau) {
        plateauFramesCount += 1;
      } else if (
        detectedBend !== null &&
        pt.t >= detectedBend.riseStartTimeSec &&
        pt.t < detectedBend.plateauStartTimeSec
      ) {
        travelFramesExcluded += 1;
      }
      contourPoints.push({
        t: Number(pt.t.toFixed(4)),
        centsFromStart: round1((pt.midiFloat - baseMidi) * 100),
        inPlateau,
      });
    }
  }

  // Compute target-hold peak cents error STRICTLY from plateau frames (excluding travel frames!)
  let peakCentsError: number | null = null;
  let explicitBendAccuracy: number | null = null;

  if (detectedBend) {
    // Evaluate relative bend excursion accuracy vs configured interval (plus absolute peak)
    peakCentsError = round1(
      (detectedBend.bendSemitones - plan.config.targetSemitones) * 100,
    );
    const peakScore = scoreBendPeakError(
      Math.abs(peakCentsError),
      scoringCfg.bendPeakToleranceCents,
    );
    const releaseBonus =
      plan.config.requireRelease && detectedBend.releaseControlScore !== null
        ? 0.8 * peakScore + 0.2 * detectedBend.releaseControlScore
        : peakScore;
    explicitBendAccuracy = round1(clamp(releaseBonus, 0, 100));
  }

  const scoring = alignAndScoreTake({
    attemptId,
    expectedNotes: plan.expectedNotes,
    analysis,
    deviceInputLatencyMs: options.deviceInputLatencyMs,
    config: scoringCfg,
    explicitBendAccuracy,
  });

  const withinTargetCents =
    peakCentsError !== null &&
    Math.abs(peakCentsError) <= scoringCfg.bendPeakToleranceCents;

  return {
    plan,
    detectedBend,
    peakCentsError,
    withinTargetCents,
    riseTimeMs: detectedBend?.riseTimeMs ?? null,
    riseSpeedSemitonesPerSec: detectedBend?.riseSpeedSemitonesPerSec ?? null,
    plateauDurationMs: detectedBend?.plateauDurationMs ?? null,
    plateauStabilityCents: detectedBend?.plateauStabilityCents ?? null,
    travelFramesExcluded,
    plateauFramesCount,
    hasRelease: detectedBend?.hasRelease ?? false,
    releaseReturnCentsError: detectedBend?.releaseReturnCentsError ?? null,
    releaseControlScore: detectedBend?.releaseControlScore ?? null,
    contourPoints,
    scoring,
  };
}

export function synthesizeBendDrillTake(
  config: BendDrillConfig,
  variant: "clean" | "flat" | "sharp" | "slow_expressive" = "clean",
  sampleRate = 44100,
): Float32Array {
  const plan = buildBendDrillPlan(config);
  const centsShift = variant === "flat" ? -24 : variant === "sharp" ? 22 : 0;
  const actualSemi = config.targetSemitones + centsShift / 100;
  const riseDurationSec = variant === "slow_expressive" ? 0.58 : 0.28;

  return synthesizeGuitarDiClip(
    { sampleRate, durationSec: 2.1, noiseFloorAmplitude: 0.0003, seed: 610 + config.fret },
    [
      {
        startSec: 0.12,
        durationSec: 1.82,
        midi: plan.startMidi,
        gain: 0.5,
        picked: true,
        bend: {
          semitones: actualSemi,
          riseStartOffsetSec: 0.2,
          riseDurationSec,
          holdDurationSec: 0.58,
          releaseDurationSec: config.requireRelease ? 0.26 : undefined,
        },
      },
    ],
  );
}

// ============================================================================
// 2. VIBRATO CONTROL DRILL (LOV-269)
// ============================================================================

export interface VibratoDrillConfig {
  string: 1 | 2 | 3 | 4;
  fret: number;
  targetRateMinHz: number; // default 4.0
  targetRateMaxHz: number; // default 7.0
  targetWidthMinCents: number; // default 35
  targetWidthMaxCents: number; // default 95
  holdSeconds: number;
  playReferenceBeforeTake: boolean;
}

export const DEFAULT_VIBRATO_DRILL_CONFIG: VibratoDrillConfig = {
  string: 2, // B string
  fret: 10, // A4 (MIDI 69)
  targetRateMinHz: 4.0,
  targetRateMaxHz: 7.0,
  targetWidthMinCents: 35,
  targetWidthMaxCents: 95,
  holdSeconds: 1.8,
  playReferenceBeforeTake: true,
};

export interface VibratoDrillPlan {
  drillId: string;
  config: VibratoDrillConfig;
  targetMidi: number;
  targetNoteName: string;
  expectedNotes: ExpectedNote[];
}

export interface VibratoDrillEvaluation {
  plan: VibratoDrillPlan;
  detectedVibrato: VibratoAnalysis | null;
  rateHz: number | null;
  inRateZone: boolean;
  widthCents: number | null;
  inWidthZone: boolean;
  cycleCount: number;
  evenness: number | null;
  vibratoQualityScore: number | null;
  pitchCenterCentsError: number | null;
  ribbonPoints: Array<{ t: number; centsFromTarget: number }>;
  scoring: AttemptScoringSummary;
}

export function buildVibratoDrillPlan(
  config: VibratoDrillConfig,
): VibratoDrillPlan {
  const safeFret = clamp(Math.round(config.fret), 1, 22);
  const targetMidi = stringFretToMidi(
    config.string,
    safeFret,
    STANDARD_GUITAR_TUNING,
    0,
  );
  const drillId = `drill-vibrato-s${config.string}-f${safeFret}`;

  const expectedNotes: ExpectedNote[] = [
    {
      id: `${drillId}-note-1`,
      expectedTimeSec: 0.1,
      durationSec: config.holdSeconds,
      midiPitch: targetMidi,
      string: config.string,
      fret: safeFret,
      techniques: ["vibrato"],
      expectedArticulation: "picked",
      bar: 1,
      beat: 1,
    },
  ];

  return {
    drillId,
    config: { ...config, fret: safeFret },
    targetMidi,
    targetNoteName: midiToNoteName(targetMidi),
    expectedNotes,
  };
}

export function evaluateVibratoDrill(
  attemptId: string,
  config: VibratoDrillConfig,
  analysis: TakeAnalysisResult,
  options: {
    deviceInputLatencyMs?: number;
    scoringConfig?: Partial<ScoringConfig> | null;
  } = {},
): VibratoDrillEvaluation {
  const plan = buildVibratoDrillPlan(config);
  const scoringCfg = resolveScoringConfig({
    ...options.scoringConfig,
    vibratoMinRateHz: config.targetRateMinHz,
    vibratoMaxRateHz: config.targetRateMaxHz,
    vibratoMinWidthCents: config.targetWidthMinCents,
    vibratoMaxWidthCents: config.targetWidthMaxCents,
  });

  const candidateNote =
    analysis.notes.find((n) => n.vibrato !== null) ??
    analysis.notes.find((n) => !n.lowConfidence) ??
    analysis.notes[0] ??
    null;

  let detectedVibrato: VibratoAnalysis | null =
    analysis.vibratoPassages[0] ?? candidateNote?.vibrato ?? null;

  const ribbonPoints: Array<{ t: number; centsFromTarget: number }> = [];
  let pitchCenterCentsError: number | null = null;

  if (candidateNote) {
    const slice = analysis.contour.slice(
      candidateNote.contourStartIndex,
      candidateNote.contourEndIndex,
    );
    if (!detectedVibrato) {
      detectedVibrato = analyzeVibrato(candidateNote.id, slice);
    }
    const voiced = slice.filter(
      (p): p is typeof p & { midiFloat: number } =>
        p.midiFloat !== null && p.confidence >= 0.5,
    );
    if (voiced.length > 0) {
      const avgMidi = mean(voiced.map((p) => p.midiFloat));
      pitchCenterCentsError = round1((avgMidi - plan.targetMidi) * 100);
      for (const p of voiced) {
        ribbonPoints.push({
          t: Number(p.t.toFixed(4)),
          centsFromTarget: round1((p.midiFloat - avgMidi) * 100),
        });
      }
    }
  }

  const vibratoQualityScore = detectedVibrato
    ? scoreVibratoPassage(detectedVibrato, scoringCfg)
    : null;

  const inRateZone =
    detectedVibrato !== null &&
    detectedVibrato.rateHz >= config.targetRateMinHz &&
    detectedVibrato.rateHz <= config.targetRateMaxHz;
  const inWidthZone =
    detectedVibrato !== null &&
    detectedVibrato.widthCents >= config.targetWidthMinCents &&
    detectedVibrato.widthCents <= config.targetWidthMaxCents;

  const scoring = alignAndScoreTake({
    attemptId,
    expectedNotes: plan.expectedNotes,
    analysis,
    deviceInputLatencyMs: options.deviceInputLatencyMs,
    config: scoringCfg,
    explicitVibratoScore: vibratoQualityScore,
  });

  return {
    plan,
    detectedVibrato,
    rateHz: detectedVibrato?.rateHz ?? null,
    inRateZone,
    widthCents: detectedVibrato?.widthCents ?? null,
    inWidthZone,
    cycleCount: detectedVibrato?.cycleCount ?? 0,
    evenness: detectedVibrato?.evenness ?? null,
    vibratoQualityScore,
    pitchCenterCentsError,
    ribbonPoints,
    scoring,
  };
}

export function synthesizeVibratoDrillTake(
  config: VibratoDrillConfig,
  variant: "clean" | "too_fast" | "narrow" = "clean",
  sampleRate = 44100,
): Float32Array {
  const plan = buildVibratoDrillPlan(config);
  const rateHz = variant === "too_fast" ? 8.6 : variant === "narrow" ? 4.8 : 5.4;
  const widthCents = variant === "narrow" ? 24 : variant === "too_fast" ? 45 : 68;

  return synthesizeGuitarDiClip(
    { sampleRate, durationSec: 2.0, noiseFloorAmplitude: 0.0003, seed: 620 + config.fret },
    [
      {
        startSec: 0.1,
        durationSec: 1.75,
        midi: plan.targetMidi,
        gain: 0.48,
        picked: true,
        vibrato: {
          startOffsetSec: 0.16,
          rateHz,
          widthCents,
        },
      },
    ],
  );
}

// ============================================================================
// 3. LEGATO EVENNESS DRILL (LOV-270)
// ============================================================================

export type LegatoPatternId = "dorian_3nps" | "hammer_triad" | "pull_cascade";
export type LegatoSubdivision = "eighth" | "sixteenth" | "triplet";

export interface LegatoDrillConfig {
  pattern: LegatoPatternId;
  bpm: number;
  subdivision: LegatoSubdivision;
  fretZone: FretZoneId;
}

export const DEFAULT_LEGATO_DRILL_CONFIG: LegatoDrillConfig = {
  pattern: "dorian_3nps",
  bpm: 100,
  subdivision: "sixteenth",
  fretZone: "low",
};

export interface LegatoPatternStep {
  string: number;
  fret: number;
  leftFinger: LeftFinger;
  articulation: NoteArticulation;
}

export interface LegatoDrillPlan {
  drillId: string;
  config: LegatoDrillConfig;
  label: string;
  expectedIoiMs: number;
  steps: LegatoPatternStep[];
  expectedNotes: ExpectedNote[];
}

export interface LegatoPerNoteDiagnostic {
  index: number;
  noteId: string;
  noteName: string;
  articulation: NoteArticulation;
  startTimeSec: number;
  ioiMs: number | null;
  ioiErrorMs: number | null;
  rmsDb: number;
  amplitudeDeltaFromPickedDb: number | null;
  confidence: number;
  lowConfidence: boolean;
}

export interface LegatoDrillEvaluation {
  plan: LegatoDrillPlan;
  pickedCount: number;
  hammerOnCount: number;
  pullOffCount: number;
  meanIoiMs: number | null;
  expectedIoiMs: number;
  ioiStdDevMs: number | null;
  ioiCv: number | null;
  timingEvenness: number | null;
  pickedMeanDb: number | null;
  legatoMeanDb: number | null;
  /** Signed dB difference: legatoMeanDb - pickedMeanDb (closer to 0 dB = balanced volume). */
  pickedVsLegatoBalanceDb: number | null;
  amplitudeStdDevDb: number | null;
  amplitudeEvenness: number | null;
  overallEvenness: number | null;
  perNoteDiagnostics: LegatoPerNoteDiagnostic[];
  scoring: AttemptScoringSummary;
}

function getSubdivisionStepSec(bpm: number, sub: LegatoSubdivision): number {
  const beatSec = 60 / clamp(bpm, 40, 220);
  if (sub === "eighth") return beatSec / 2;
  if (sub === "triplet") return beatSec / 3;
  return beatSec / 4;
}

export function buildLegatoDrillPlan(
  config: LegatoDrillConfig,
): LegatoDrillPlan {
  const baseFret =
    config.fretZone === "low" ? 7 : config.fretZone === "mid" ? 10 : 14;
  const stepSec = getSubdivisionStepSec(config.bpm, config.subdivision);
  const expectedIoiMs = round1(stepSec * 1000);

  let label: string;
  let steps: LegatoPatternStep[];

  if (config.pattern === "dorian_3nps") {
    label = "3-NPS D Dorian Ascend/Descend";
    // Classic 7-note Sfogli/Howe single-string legato figure: P -> HO -> HO -> HO -> PO -> PO -> PO
    steps = [
      { string: 3, fret: baseFret, leftFinger: 1, articulation: "picked" },
      { string: 3, fret: baseFret + 2, leftFinger: 2, articulation: "hammer_on" },
      { string: 3, fret: baseFret + 4, leftFinger: 4, articulation: "hammer_on" },
      { string: 3, fret: baseFret + 5, leftFinger: 4, articulation: "hammer_on" },
      { string: 3, fret: baseFret + 4, leftFinger: 3, articulation: "pull_off" },
      { string: 3, fret: baseFret + 2, leftFinger: 2, articulation: "pull_off" },
      { string: 3, fret: baseFret, leftFinger: 1, articulation: "pull_off" },
    ];
  } else if (config.pattern === "hammer_triad") {
    label = "Ascending Hammer-On Roll";
    steps = [
      { string: 3, fret: baseFret, leftFinger: 1, articulation: "picked" },
      { string: 3, fret: baseFret + 2, leftFinger: 2, articulation: "hammer_on" },
      { string: 3, fret: baseFret + 4, leftFinger: 4, articulation: "hammer_on" },
      { string: 3, fret: baseFret + 2, leftFinger: 2, articulation: "pull_off" },
      { string: 3, fret: baseFret + 4, leftFinger: 4, articulation: "hammer_on" },
      { string: 3, fret: baseFret + 5, leftFinger: 4, articulation: "hammer_on" },
    ];
  } else {
    label = "Descending Pull-Off Cascade";
    steps = [
      { string: 2, fret: baseFret + 5, leftFinger: 4, articulation: "picked" },
      { string: 2, fret: baseFret + 3, leftFinger: 3, articulation: "pull_off" },
      { string: 2, fret: baseFret + 1, leftFinger: 1, articulation: "pull_off" },
      { string: 2, fret: baseFret + 3, leftFinger: 3, articulation: "hammer_on" },
      { string: 2, fret: baseFret + 1, leftFinger: 1, articulation: "pull_off" },
      { string: 2, fret: baseFret, leftFinger: 1, articulation: "pull_off" },
    ];
  }

  const drillId = `drill-legato-${config.pattern}-${config.subdivision}-${config.bpm}bpm`;
  const leadInSec = 0.1;

  const expectedNotes: ExpectedNote[] = steps.map((st, idx) => {
    const midi = stringFretToMidi(st.string, st.fret, STANDARD_GUITAR_TUNING, 0);
    return {
      id: `${drillId}-n-${idx + 1}`,
      expectedTimeSec: Number((leadInSec + idx * stepSec).toFixed(4)),
      durationSec: Number(
        (idx === steps.length - 1 ? stepSec * 1.4 : stepSec).toFixed(4),
      ),
      midiPitch: midi,
      string: st.string,
      fret: st.fret,
      techniques:
        st.articulation === "hammer_on"
          ? ["hammer_on"]
          : st.articulation === "pull_off"
            ? ["pull_off"]
            : [],
      expectedArticulation: st.articulation,
      bar: 1,
      beat: Number((1 + (idx * stepSec) / (60 / config.bpm)).toFixed(2)),
    };
  });

  return {
    drillId,
    config,
    label,
    expectedIoiMs,
    steps,
    expectedNotes,
  };
}

export function evaluateLegatoDrill(
  attemptId: string,
  config: LegatoDrillConfig,
  analysis: TakeAnalysisResult,
  options: {
    deviceInputLatencyMs?: number;
    scoringConfig?: Partial<ScoringConfig> | null;
  } = {},
): LegatoDrillEvaluation {
  const plan = buildLegatoDrillPlan(config);
  const scoringCfg = resolveScoringConfig(options.scoringConfig);

  const notes = analysis.notes;
  const pickedNotes = notes.filter((n) => n.articulation === "picked");
  const legatoNotes = notes.filter((n) => n.articulation !== "picked");

  const pickedMeanDb =
    pickedNotes.length > 0
      ? round2(mean(pickedNotes.map((n) => n.rmsDb)))
      : null;
  const legatoMeanDb =
    legatoNotes.length > 0
      ? round2(mean(legatoNotes.map((n) => n.rmsDb)))
      : null;
  const pickedVsLegatoBalanceDb =
    pickedMeanDb !== null && legatoMeanDb !== null
      ? round2(legatoMeanDb - pickedMeanDb)
      : null;

  // Compute IOI and amplitude metrics across the take (preferring legato runs when present)
  const ioisMs: number[] = [];
  const perNoteDiagnostics: LegatoPerNoteDiagnostic[] = [];

  for (let i = 0; i < notes.length; i += 1) {
    const n = notes[i]!;
    const prev = i > 0 ? notes[i - 1]! : null;
    const ioiMs = prev
      ? round1((n.startTimeSec - prev.startTimeSec) * 1000)
      : null;
    if (ioiMs !== null && ioiMs > 0) {
      ioisMs.push(ioiMs);
    }
    perNoteDiagnostics.push({
      index: i + 1,
      noteId: n.id,
      noteName: n.noteName ?? "Low Conf",
      articulation: n.articulation,
      startTimeSec: n.startTimeSec,
      ioiMs,
      ioiErrorMs: ioiMs !== null ? round1(ioiMs - plan.expectedIoiMs) : null,
      rmsDb: n.rmsDb,
      amplitudeDeltaFromPickedDb:
        pickedMeanDb !== null ? round2(n.rmsDb - pickedMeanDb) : null,
      confidence: n.confidence,
      lowConfidence: n.lowConfidence,
    });
  }

  const meanIoiMs =
    analysis.legato.meanIoiMs ??
    (ioisMs.length > 0 ? round1(mean(ioisMs)) : null);
  const ioiStdDevMs =
    analysis.legato.ioiStdDevMs ??
    (ioisMs.length > 1 ? round1(stdDev(ioisMs)) : null);
  const ioiCv =
    meanIoiMs !== null && meanIoiMs > 1 && ioiStdDevMs !== null
      ? Number((ioiStdDevMs / meanIoiMs).toFixed(3))
      : null;
  const ampSdDb =
    analysis.legato.amplitudeStdDevDb ??
    (notes.length > 1 ? round2(stdDev(notes.map((n) => n.rmsDb))) : null);

  const timingEvenness =
    ioiCv !== null
      ? round1(clamp(100 * (1 - ioiCv / scoringCfg.legatoMaxIoiCv), 0, 100))
      : analysis.legato.timingEvenness;

  // Factor both overall amplitude SD and picked-vs-legato volume drop!
  let amplitudeEvenness: number | null = analysis.legato.amplitudeEvenness;
  if (ampSdDb !== null) {
    const sdComponent = clamp(
      100 * (1 - ampSdDb / scoringCfg.legatoMaxAmpSdDb),
      0,
      100,
    );
    const balancePenalty =
      pickedVsLegatoBalanceDb !== null
        ? clamp(Math.abs(pickedVsLegatoBalanceDb) * 6, 0, 45)
        : 0;
    amplitudeEvenness = round1(clamp(sdComponent - balancePenalty * 0.35, 0, 100));
  }

  const overallEvenness =
    timingEvenness !== null && amplitudeEvenness !== null
      ? round1(0.6 * timingEvenness + 0.4 * amplitudeEvenness)
      : analysis.legato.overallEvenness;

  const scoring = alignAndScoreTake({
    attemptId,
    expectedNotes: plan.expectedNotes,
    analysis,
    deviceInputLatencyMs: options.deviceInputLatencyMs,
    config: scoringCfg,
    explicitLegatoEvenness: overallEvenness,
  });

  return {
    plan,
    pickedCount: analysis.legato.pickedCount,
    hammerOnCount: analysis.legato.hammerOnCount,
    pullOffCount: analysis.legato.pullOffCount,
    meanIoiMs,
    expectedIoiMs: plan.expectedIoiMs,
    ioiStdDevMs,
    ioiCv,
    timingEvenness,
    pickedMeanDb,
    legatoMeanDb,
    pickedVsLegatoBalanceDb,
    amplitudeStdDevDb: ampSdDb,
    amplitudeEvenness,
    overallEvenness,
    perNoteDiagnostics,
    scoring,
  };
}

export function synthesizeLegatoDrillTake(
  config: LegatoDrillConfig,
  variant: "clean" | "uneven" = "clean",
  sampleRate = 44100,
): Float32Array {
  const plan = buildLegatoDrillPlan(config);
  const baseDur = plan.expectedIoiMs / 1000;
  const midiNotes = plan.expectedNotes.map((n) => n.midiPitch);

  const durations = midiNotes.map((_, idx) => {
    const isLast = idx === midiNotes.length - 1;
    if (variant === "uneven") {
      // Alternating rushed/dragged legato intervals
      const jitter = idx % 2 === 0 ? 0.72 : 1.32;
      return isLast ? baseDur * 1.4 : baseDur * jitter;
    }
    return isLast ? baseDur * 1.45 : baseDur;
  });

  const gains = midiNotes.map((_, idx) => {
    if (variant === "uneven") {
      // Loud picked note, weak hammer-ons/pull-offs
      return idx === 0 ? 0.62 : 0.22 - idx * 0.01;
    }
    return Math.max(0.36, 0.46 - idx * 0.012);
  });

  const totalDur = 0.25 + durations.reduce((a, b) => a + b, 0);

  return synthesizeGuitarDiClip(
    {
      sampleRate,
      durationSec: Number(totalDur.toFixed(2)),
      noiseFloorAmplitude: 0.0003,
      seed: 630 + config.bpm,
    },
    [],
    [
      {
        startSec: 0.1,
        midiNotes,
        noteDurationsSec: durations,
        noteGains: gains,
      },
    ],
  );
}

// ============================================================================
// 4. FUNK TIMING & GROOVE DRILL (LOV-270)
// ============================================================================

export type TimingGrooveId = "eighth" | "sixteenth" | "triplet" | "shuffle";

export interface TimingDrillConfig {
  groove: TimingGrooveId;
  bpm: number;
  bars: number; // 1..4
  gapClickEnabled: boolean;
  gapPlayBars: number;
  gapMuteBars: number;
}

export const DEFAULT_TIMING_DRILL_CONFIG: TimingDrillConfig = {
  groove: "sixteenth",
  bpm: 108,
  bars: 2,
  gapClickEnabled: false,
  gapPlayBars: 1,
  gapMuteBars: 1,
};

export interface TimingDrillPlan {
  drillId: string;
  config: TimingDrillConfig;
  label: string;
  leadInSec: number;
  durationSec: number;
  expectedNotes: ExpectedNote[];
}

export interface TimingOnsetDiagnostic {
  index: number;
  expectedNoteId: string;
  bar: number;
  beat: number;
  isGapMuted: boolean;
  expectedTimeSec: number;
  detectedTimeSec: number | null;
  offsetMs: number | null; // signed: negative = early (rushing), positive = late (dragging)
  status: "in_pocket" | "early" | "late" | "missed";
}

export interface TimingDrillEvaluation {
  plan: TimingDrillPlan;
  /** Signed mean onset offset bias in ms (negative = rushing, positive = dragging). */
  signedMeanOffsetMs: number | null;
  biasLabel: TimingBiasClassification;
  withinPocketTarget: boolean;
  /** Standard deviation of onset offsets in ms — reported strictly separately from bias! */
  timingSdMs: number | null;
  minOffsetMs: number | null;
  maxOffsetMs: number | null;
  hitCount: number;
  missedCount: number;
  appliedLatencyMs: number;
  histogram: TimingHistogramBucket[];
  perOnsetDiagnostics: TimingOnsetDiagnostic[];
  clickOnMeanMs: number | null;
  clickOnSdMs: number | null;
  gapMutedMeanMs: number | null;
  gapMutedSdMs: number | null;
  scoring: AttemptScoringSummary;
}

/**
 * Beat offsets within a 4/4 bar for each groove style.
 */
function getBarGrooveBeatOffsets(groove: TimingGrooveId): {
  label: string;
  beatOffsets: readonly number[];
  midiCycle: readonly number[];
  frets: readonly { string: number; fret: number }[];
} {
  switch (groove) {
    case "eighth":
      return {
        label: "Tight 8th-Note Pocket",
        beatOffsets: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
        midiCycle: [50, 50, 53, 55, 57, 55, 53, 50],
        frets: [
          { string: 5, fret: 5 },
          { string: 5, fret: 5 },
          { string: 5, fret: 8 },
          { string: 4, fret: 5 },
          { string: 4, fret: 7 },
          { string: 4, fret: 5 },
          { string: 5, fret: 8 },
          { string: 5, fret: 5 },
        ],
      };
    case "sixteenth":
      // Syncopated Huff-style funk 16th pattern (matching funk-16th-rhythm fixture when 1 bar @ 108 BPM!)
      return {
        label: "16th-Note Funk Pocket",
        beatOffsets: [0, 0.25, 0.5, 1, 1.5, 1.75, 2, 2.5, 3, 3.5],
        midiCycle: [50, 50, 53, 55, 57, 55, 50, 53, 55, 57],
        frets: [
          { string: 5, fret: 5 },
          { string: 5, fret: 5 },
          { string: 5, fret: 8 },
          { string: 4, fret: 5 },
          { string: 4, fret: 7 },
          { string: 4, fret: 5 },
          { string: 5, fret: 5 },
          { string: 5, fret: 8 },
          { string: 4, fret: 5 },
          { string: 4, fret: 7 },
        ],
      };
    case "triplet":
      return {
        label: "8th-Note Triplet Flow",
        beatOffsets: [
          0,
          1 / 3,
          2 / 3,
          1,
          4 / 3,
          5 / 3,
          2,
          7 / 3,
          8 / 3,
          3,
          10 / 3,
          11 / 3,
        ],
        midiCycle: [50, 53, 55, 57, 55, 53],
        frets: [
          { string: 5, fret: 5 },
          { string: 5, fret: 8 },
          { string: 4, fret: 5 },
          { string: 4, fret: 7 },
          { string: 4, fret: 5 },
          { string: 5, fret: 8 },
        ],
      };
    case "shuffle":
      // Triplet-feel shuffle (0 and 2/3 of each beat — matching shuffle-rhythm fixture!)
      return {
        label: "Blues-Funk Shuffle (2:1 Swing)",
        beatOffsets: [0, 2 / 3, 1, 5 / 3, 2, 8 / 3, 3, 11 / 3],
        midiCycle: [50, 53, 55, 57, 55, 53, 50, 53],
        frets: [
          { string: 5, fret: 5 },
          { string: 5, fret: 8 },
          { string: 4, fret: 5 },
          { string: 4, fret: 7 },
          { string: 4, fret: 5 },
          { string: 5, fret: 8 },
          { string: 5, fret: 5 },
          { string: 5, fret: 8 },
        ],
      };
  }
}

export function buildTimingDrillPlan(
  config: TimingDrillConfig,
): TimingDrillPlan {
  const bpm = clamp(Math.round(config.bpm), 40, 220);
  const bars = clamp(Math.round(config.bars), 1, 4);
  const beatSec = 60 / bpm;
  const leadInSec = 0.1;
  const grooveSpec = getBarGrooveBeatOffsets(config.groove);

  const drillId = `drill-timing-${config.groove}-${bpm}bpm-${bars}bar${
    config.gapClickEnabled ? "-gap" : ""
  }`;

  const expectedNotes: ExpectedNote[] = [];
  let noteIndex = 0;

  for (let bar = 1; bar <= bars; bar += 1) {
    const gapMuted = isBarGapMuted(
      bar,
      config.gapClickEnabled,
      config.gapPlayBars,
      config.gapMuteBars,
    );
    const barStartBeat = (bar - 1) * 4;
    for (let i = 0; i < grooveSpec.beatOffsets.length; i += 1) {
      const beatInBar = grooveSpec.beatOffsets[i]!;
      const nextBeat =
        grooveSpec.beatOffsets[i + 1] ?? 4;
      const absBeat = barStartBeat + beatInBar;
      const expectedTimeSec = Number((leadInSec + absBeat * beatSec).toFixed(4));
      const durationSec = Number(
        Math.max(0.06, (nextBeat - beatInBar) * beatSec * 0.78).toFixed(4),
      );
      const pos = grooveSpec.frets[i % grooveSpec.frets.length]!;
      const midi = grooveSpec.midiCycle[i % grooveSpec.midiCycle.length]!;

      noteIndex += 1;
      expectedNotes.push({
        id: `${drillId}-n-${noteIndex}`,
        expectedTimeSec,
        durationSec,
        midiPitch: midi,
        string: pos.string,
        fret: pos.fret,
        expectedArticulation: "picked",
        bar,
        beat: Number((beatInBar + 1).toFixed(2)),
        isGapMuted: gapMuted,
      });
    }
  }

  const durationSec = Number((leadInSec + bars * 4 * beatSec + 0.35).toFixed(2));

  return {
    drillId,
    config: { ...config, bpm, bars },
    label: grooveSpec.label,
    leadInSec,
    durationSec,
    expectedNotes,
  };
}

export function evaluateTimingDrill(
  attemptId: string,
  config: TimingDrillConfig,
  analysis: TakeAnalysisResult,
  options: {
    /** Calibrated DeviceProfile input latency in ms — applied to every onset before grid error calculation! */
    deviceInputLatencyMs?: number;
    scoringConfig?: Partial<ScoringConfig> | null;
  } = {},
): TimingDrillEvaluation {
  const plan = buildTimingDrillPlan(config);
  const scoringCfg = resolveScoringConfig(options.scoringConfig);

  const targetLatencyMs = Math.max(
    0,
    options.deviceInputLatencyMs ?? analysis.latencyCompensatedMs,
  );
  const deltaLatencySec = (targetLatencyMs - analysis.latencyCompensatedMs) / 1000;

  // Use raw pick onsets (most accurate for funk timing diagnostics) with latency compensation applied!
  const onsetTimesSec =
    analysis.onsets.length > 0
      ? analysis.onsets.map((o) => Math.max(0, o.timeSec - deltaLatencySec))
      : analysis.notes.map((n) => Math.max(0, n.startTimeSec - deltaLatencySec));

  const maxWindowSec = scoringCfg.alignmentWindowMs / 1000;
  const usedOnsets = new Set<number>();

  const perOnsetDiagnostics: TimingOnsetDiagnostic[] = [];
  const signedOffsets: number[] = [];
  const clickOnOffsets: number[] = [];
  const gapMutedOffsets: number[] = [];
  let hitCount = 0;
  let missedCount = 0;

  for (let i = 0; i < plan.expectedNotes.length; i += 1) {
    const exp = plan.expectedNotes[i]!;
    let bestIdx = -1;
    let bestAbsDiff = Infinity;

    for (let j = 0; j < onsetTimesSec.length; j += 1) {
      if (usedOnsets.has(j)) continue;
      const diff = Math.abs(onsetTimesSec[j]! - exp.expectedTimeSec);
      if (diff <= maxWindowSec && diff < bestAbsDiff) {
        bestAbsDiff = diff;
        bestIdx = j;
      }
    }

    if (bestIdx === -1) {
      missedCount += 1;
      perOnsetDiagnostics.push({
        index: i + 1,
        expectedNoteId: exp.id,
        bar: exp.bar ?? 1,
        beat: exp.beat ?? 1,
        isGapMuted: Boolean(exp.isGapMuted),
        expectedTimeSec: exp.expectedTimeSec,
        detectedTimeSec: null,
        offsetMs: null,
        status: "missed",
      });
      continue;
    }

    usedOnsets.add(bestIdx);
    const detT = onsetTimesSec[bestIdx]!;
    const offsetMs = round1((detT - exp.expectedTimeSec) * 1000);
    signedOffsets.push(offsetMs);
    if (exp.isGapMuted) {
      gapMutedOffsets.push(offsetMs);
    } else {
      clickOnOffsets.push(offsetMs);
    }

    const inPocket = Math.abs(offsetMs) <= scoringCfg.timingToleranceMs;
    if (inPocket) hitCount += 1;

    perOnsetDiagnostics.push({
      index: i + 1,
      expectedNoteId: exp.id,
      bar: exp.bar ?? 1,
      beat: exp.beat ?? 1,
      isGapMuted: Boolean(exp.isGapMuted),
      expectedTimeSec: exp.expectedTimeSec,
      detectedTimeSec: Number(detT.toFixed(4)),
      offsetMs,
      status: inPocket ? "in_pocket" : offsetMs < 0 ? "early" : "late",
    });
  }

  const signedMeanOffsetMs =
    signedOffsets.length > 0 ? round1(mean(signedOffsets)) : null;
  const timingSdMs =
    signedOffsets.length > 0 ? round1(stdDev(signedOffsets)) : null;
  const minOffsetMs =
    signedOffsets.length > 0 ? round1(Math.min(...signedOffsets)) : null;
  const maxOffsetMs =
    signedOffsets.length > 0 ? round1(Math.max(...signedOffsets)) : null;

  const biasLabel = classifyTimingBias(
    signedMeanOffsetMs ?? 0,
    scoringCfg.timingToleranceMs,
  );
  const withinPocketTarget =
    signedMeanOffsetMs !== null &&
    Math.abs(signedMeanOffsetMs) <= scoringCfg.timingToleranceMs;

  const histogram = buildTimingHistogram(
    signedOffsets,
    scoringCfg.timingToleranceMs,
  );

  // Also run core scoring engine with timing-focused hit evaluation and calibrated latency
  const scoring = alignAndScoreTake({
    attemptId,
    expectedNotes: plan.expectedNotes,
    analysis,
    deviceInputLatencyMs: targetLatencyMs,
    config: scoringCfg,
    ignorePitchForHit: true,
  });

  // Ensure AttemptScore timing_offset_ms & timing_sd_ms reflect exact onset-detector values
  if (signedMeanOffsetMs !== null && timingSdMs !== null) {
    scoring.score.timing_offset_ms = signedMeanOffsetMs;
    scoring.score.timing_sd_ms = timingSdMs;
    scoring.stats.timingBiasLabel = biasLabel;
    scoring.stats.timingWithinTarget = withinPocketTarget;
  }

  return {
    plan,
    signedMeanOffsetMs,
    biasLabel,
    withinPocketTarget,
    timingSdMs,
    minOffsetMs,
    maxOffsetMs,
    hitCount,
    missedCount,
    appliedLatencyMs: targetLatencyMs,
    histogram,
    perOnsetDiagnostics,
    clickOnMeanMs:
      clickOnOffsets.length > 0 ? round1(mean(clickOnOffsets)) : null,
    clickOnSdMs:
      clickOnOffsets.length > 0 ? round1(stdDev(clickOnOffsets)) : null,
    gapMutedMeanMs:
      gapMutedOffsets.length > 0 ? round1(mean(gapMutedOffsets)) : null,
    gapMutedSdMs:
      gapMutedOffsets.length > 0 ? round1(stdDev(gapMutedOffsets)) : null,
    scoring,
  };
}

export function synthesizeTimingDrillTake(
  config: TimingDrillConfig,
  variant: "pocket" | "rushing" | "dragging" | "inconsistent" = "pocket",
  options: { sampleRate?: number; simulatedInterfaceLatencyMs?: number } = {},
): Float32Array {
  const sampleRate = options.sampleRate ?? 44100;
  const simLatencySec = (options.simulatedInterfaceLatencyMs ?? 0) / 1000;
  const plan = buildTimingDrillPlan(config);

  const notes = plan.expectedNotes.map((exp, idx) => {
    let shiftMs = 0;
    if (variant === "pocket") {
      // Subtle human micro-variation within ±4 ms
      shiftMs = ((idx % 5) - 2) * 1.8;
    } else if (variant === "rushing") {
      // Consistent -22 ms rushing feel (low SD, negative bias!)
      shiftMs = -22 + ((idx % 3) - 1) * 2.5;
    } else if (variant === "dragging") {
      // Consistent +24 ms dragging feel (low SD, positive bias!)
      shiftMs = 24 + ((idx % 3) - 1) * 2.5;
    } else {
      // Zero mean bias, high SD inconsistency (+/- 28 ms alternating)
      shiftMs = idx % 2 === 0 ? -28 : 28;
    }

    const actualStart = Math.max(
      0.015,
      exp.expectedTimeSec + shiftMs / 1000 + simLatencySec,
    );

    return {
      startSec: actualStart,
      durationSec: Math.min(exp.durationSec, 0.16),
      midi: exp.midiPitch,
      gain: 0.48,
      picked: true,
    };
  });

  return synthesizeGuitarDiClip(
    {
      sampleRate,
      durationSec: Number((plan.durationSec + simLatencySec + 0.15).toFixed(2)),
      noiseFloorAmplitude: 0.0003,
      seed: 640 + config.bpm,
    },
    notes,
  );
}
