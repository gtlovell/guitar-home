/**
 * Pure-TS definitions, plans, evaluators, and clean-DI synthesizers for the two
 * Milestone 12 Drills (LOV-289):
 *  - Funk Rhythm-Guitar Drill (16th-note chops, palm mutes, ghost chucks)
 *  - Fusion Chord-Vocabulary Drill (maj7#11, m9, 13, sus, and slash chords across neck positions)
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import {
  classifyNoteTransient,
  type DetailedArticulationClass,
} from "../analysis/articulation-classifier";
import {
  detectPolyphonicChordWindow,
  type PolyphonicChordDetection,
} from "../analysis/polyphonic-chord-detector";
import { analyzeDiTake } from "../analysis/take-analyzer";
import {
  synthesizePolyphonicGuitarDiClip,
  type SynthPolyphonicStrumEvent,
} from "../dsp/guitar-synth";
import {
  STANDARD_GUITAR_TUNING,
  midiToNoteName,
  stringFretToMidi,
} from "../music/constants";
import {
  AttemptScoreSchema,
  NoteResultSchema,
  type NoteResult,
} from "../schema/entities";
import type { LeftFinger } from "../schema/lesson";
import { mod12, parseChordSymbol } from "../theory/chords";
import { resolveScoringConfig, type ScoringConfig } from "./config";
import {
  buildSkillSnapshots,
  buildTimingHistogram,
  classifyTimingBias,
  scoreTimingComponent,
} from "./engine";
import type {
  AttemptScoringSummary,
  EvaluatedNoteResult,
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

// ============================================================================
// 1. FUNK RHYTHM-GUITAR DRILL (LOV-289)
// ============================================================================

export type FunkRhythmPatternId =
  | "james_brown_16ths"
  | "nile_rodgers_chops"
  | "palm_mute_pocket";

export type FunkSlotKind = "chop" | "palm_mute" | "ghost" | "rest";

export interface FunkRhythmDrillConfig {
  pattern: FunkRhythmPatternId;
  bpm: number;
  bars: number; // 1..4
  /** Chord voicing center fret (default 7 = E9/D9 funk triad zone). */
  fretPosition: number;
}

export const DEFAULT_FUNK_RHYTHM_DRILL_CONFIG: FunkRhythmDrillConfig = {
  pattern: "james_brown_16ths",
  bpm: 100,
  bars: 1,
  fretPosition: 7,
};

export interface FunkRhythmSlot {
  id: string;
  slotIndex: number; // 0-based 16th-note index
  bar: number;
  beat: number;
  subLabel: "1" | "e" | "&" | "a";
  kind: Exclude<FunkSlotKind, "rest">;
  expectedTimeSec: number;
  durationSec: number;
  midiNotes: number[];
  targetString: number;
  targetFret: number;
}

export interface FunkRhythmDrillPlan {
  drillId: string;
  config: FunkRhythmDrillConfig;
  label: string;
  chordSymbol: string;
  sixteenthSec: number;
  totalDurationSec: number;
  slots: FunkRhythmSlot[];
}

export interface FunkChopResult {
  slotId: string;
  slotIndex: number;
  bar: number;
  beat: number;
  subLabel: "1" | "e" | "&" | "a";
  expectedKind: Exclude<FunkSlotKind, "rest">;
  detectedKind: DetailedArticulationClass | "missed";
  onsetOffsetMs: number | null;
  rmsDb: number | null;
  decayTimeMs: number | null;
  mutingCorrect: boolean;
  timingPass: boolean;
  status: "hit" | "early" | "late" | "wrong_muting" | "missed";
}

export interface FunkRhythmDrillEvaluation {
  plan: FunkRhythmDrillPlan;
  chopResults: FunkChopResult[];
  meanOffsetMs: number | null;
  timingSdMs: number | null;
  biasLabel: TimingBiasClassification;
  mutedNoteConsistency: number; // 0-100
  accentVsGhostSeparationDb: number | null;
  chopHitRate: number; // 0-100
  histogram: TimingHistogramBucket[];
  scoring: AttemptScoringSummary;
}

const SUB_LABELS: readonly ("1" | "e" | "&" | "a")[] = ["1", "e", "&", "a"];

const FUNK_BAR_PATTERNS: Record<
  FunkRhythmPatternId,
  { label: string; chordSymbol: string; grid: readonly FunkSlotKind[] }
> = {
  james_brown_16ths: {
    label: "James Brown 16th Chops & Ghost Chucks",
    chordSymbol: "E9",
    // 16 sixteenth-note slots per bar
    grid: [
      "chop", "ghost", "ghost", "chop",
      "ghost", "ghost", "chop", "ghost",
      "palm_mute", "ghost", "chop", "ghost",
      "chop", "ghost", "palm_mute", "ghost",
    ],
  },
  nile_rodgers_chops: {
    label: "Session Syncopated Chops & Muted Scratch",
    chordSymbol: "Dm9",
    grid: [
      "chop", "ghost", "chop", "ghost",
      "ghost", "chop", "ghost", "palm_mute",
      "ghost", "ghost", "chop", "ghost",
      "palm_mute", "chop", "ghost", "ghost",
    ],
  },
  palm_mute_pocket: {
    label: "Tight Palm-Mute 16th Pocket",
    chordSymbol: "G13",
    grid: [
      "palm_mute", "palm_mute", "chop", "ghost",
      "palm_mute", "ghost", "palm_mute", "chop",
      "palm_mute", "palm_mute", "ghost", "chop",
      "palm_mute", "ghost", "chop", "ghost",
    ],
  },
};

export function buildFunkRhythmDrillPlan(
  config: FunkRhythmDrillConfig,
): FunkRhythmDrillPlan {
  const bpm = clamp(Math.round(config.bpm), 60, 150);
  const bars = clamp(Math.round(config.bars), 1, 4);
  const fretPos = clamp(Math.round(config.fretPosition), 5, 14);
  const spec = FUNK_BAR_PATTERNS[config.pattern];
  const sixteenthSec = 60 / bpm / 4;
  const leadInSec = 0.12;

  // Crisp top-3-string funk triad/9th chop voicing at fretPosition
  const chopMidis = [
    stringFretToMidi(4, fretPos, STANDARD_GUITAR_TUNING, 0),
    stringFretToMidi(3, fretPos, STANDARD_GUITAR_TUNING, 0),
    stringFretToMidi(2, fretPos + 1, STANDARD_GUITAR_TUNING, 0),
    stringFretToMidi(1, fretPos, STANDARD_GUITAR_TUNING, 0),
  ];
  const palmMuteMidis = [
    stringFretToMidi(5, fretPos, STANDARD_GUITAR_TUNING, 0),
    stringFretToMidi(4, fretPos, STANDARD_GUITAR_TUNING, 0),
  ];

  const drillId = `drill-rhythm-${config.pattern}-${bpm}bpm-${bars}b`;
  const slots: FunkRhythmSlot[] = [];

  for (let barIdx = 0; barIdx < bars; barIdx += 1) {
    for (let step = 0; step < 16; step += 1) {
      const kind = spec.grid[step] ?? "rest";
      if (kind === "rest") continue;
      const globalSlot = barIdx * 16 + step;
      const expectedTimeSec = Number((leadInSec + globalSlot * sixteenthSec).toFixed(4));
      slots.push({
        id: `${drillId}-s${globalSlot + 1}`,
        slotIndex: globalSlot,
        bar: barIdx + 1,
        beat: Math.floor(step / 4) + 1,
        subLabel: SUB_LABELS[step % 4]!,
        kind,
        expectedTimeSec,
        durationSec: Number((sixteenthSec * 0.85).toFixed(4)),
        midiNotes:
          kind === "chop"
            ? chopMidis
            : kind === "palm_mute"
              ? palmMuteMidis
              : [],
        targetString: kind === "palm_mute" ? 5 : 2,
        targetFret: fretPos,
      });
    }
  }

  const totalDurationSec = Number(
    (leadInSec + bars * 16 * sixteenthSec + 0.3).toFixed(3),
  );

  return {
    drillId,
    config: { ...config, bpm, bars, fretPosition: fretPos },
    label: spec.label,
    chordSymbol: spec.chordSymbol,
    sixteenthSec,
    totalDurationSec,
    slots,
  };
}

/**
 * Synthesizes a deterministic dry-DI Funk Rhythm-Guitar take (clean, rushing, or unmuted/sloppy).
 */
export function synthesizeFunkRhythmDrillTake(
  config: FunkRhythmDrillConfig,
  variant: "clean" | "rushing" | "unmuted_ghosts" = "clean",
  sampleRate = 44100,
): Float32Array {
  const plan = buildFunkRhythmDrillPlan(config);
  const strums: SynthPolyphonicStrumEvent[] = plan.slots.map((slot, idx) => {
    const jitterMs =
      variant === "rushing"
        ? -24 + ((idx % 3) - 1) * 5
        : ((idx % 5) - 2) * 2.2;
    const startSec = Math.max(0.02, slot.expectedTimeSec + jitterMs / 1000);

    // "unmuted_ghosts" simulates failing to mute ghost chucks (ringing open notes instead!)
    const style =
      slot.kind === "chop"
        ? "funk_chop"
        : slot.kind === "palm_mute"
          ? variant === "unmuted_ghosts"
            ? "open_chord"
            : "palm_mute"
          : variant === "unmuted_ghosts"
            ? "open_chord"
            : "ghost_chuck";

    const gain =
      slot.kind === "chop"
        ? 0.56
        : slot.kind === "palm_mute"
          ? 0.42
          : variant === "unmuted_ghosts"
            ? 0.5
            : 0.28;

    return {
      startSec,
      durationSec:
        style === "open_chord" ? plan.sixteenthSec * 1.45 : slot.durationSec,
      midiNotes:
        style === "ghost_chuck"
          ? []
          : slot.midiNotes.length > 0
            ? slot.midiNotes
            : [64, 67, 71],
      style,
      gain,
      strumStaggerMs: style === "funk_chop" ? 5 : 4,
    };
  });

  return synthesizePolyphonicGuitarDiClip(
    {
      sampleRate,
      durationSec: plan.totalDurationSec,
      noiseFloorAmplitude: 0.00025,
      seed: 1201 + config.bpm,
    },
    strums,
  );
}

/**
 * Evaluates a dry-DI Funk Rhythm-Guitar take directly from raw PCM samples:
 * measures strum/chop timing offset, timing SD, muted-note consistency, and
 * accent-vs-ghost dynamic separation, producing standard `AttemptScore` & `NoteResult[]`.
 */
export function evaluateFunkRhythmDrill(
  attemptId: string,
  config: FunkRhythmDrillConfig,
  samples: Float32Array,
  sampleRate: number,
  options: {
    noiseGateDb?: number;
    deviceInputLatencyMs?: number;
    scoringConfig?: Partial<ScoringConfig> | null;
  } = {},
): FunkRhythmDrillEvaluation {
  const plan = buildFunkRhythmDrillPlan(config);
  const scoringCfg = resolveScoringConfig(options.scoringConfig);
  const latencyMs = Math.max(0, options.deviceInputLatencyMs ?? 0);
  const latencySec = latencyMs / 1000;

  const analysis = analyzeDiTake(samples, {
    sampleRate,
    noiseGateDb: options.noiseGateDb ?? -52,
    latencyCompensationMs: latencyMs,
    minNoteDurationSec: 0.02,
  });

  // Combine detected onsets + segmented notes to ensure ultra-short ghost chucks are never dropped
  const candidateEvents: Array<{
    timeSec: number;
    endTimeSec: number;
    rmsDb: number;
    pitchConfidence: number;
    articulationClass: DetailedArticulationClass;
    decayTimeMs: number;
  }> = [];

  for (const onset of analysis.onsets) {
    const matchedNote = analysis.notes.find(
      (n) => Math.abs(n.startTimeSec - onset.timeSec) <= 0.03,
    );
    const estEnd = matchedNote
      ? matchedNote.endTimeSec
      : Math.min(plan.totalDurationSec, onset.timeSec + plan.sixteenthSec * 0.9);
    const rawStart = onset.timeSec + latencySec;
    const rawEnd = estEnd + latencySec;
    const pitchConf = matchedNote ? matchedNote.confidence : 0.15;

    const classified = classifyNoteTransient(samples, sampleRate, {
      startTimeSec: rawStart,
      endTimeSec: rawEnd,
      contourArticulation: matchedNote?.articulation ?? "picked",
      pitchConfidence: pitchConf,
    });

    // Compute local RMS in dB over [0..35ms] around onset
    const sLo = Math.max(0, Math.round(rawStart * sampleRate));
    const sHi = Math.min(
      samples.length,
      sLo + Math.max(128, Math.round(0.035 * sampleRate)),
    );
    let sumSq = 0;
    for (let k = sLo; k < sHi; k += 1) {
      const v = samples[k] ?? 0;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, sHi - sLo));
    const rmsDb = rms > 1e-6 ? 20 * Math.log10(rms) : -96;

    candidateEvents.push({
      timeSec: onset.timeSec,
      endTimeSec: estEnd,
      rmsDb: round2(rmsDb),
      pitchConfidence: pitchConf,
      articulationClass: classified.articulationClass,
      decayTimeMs: classified.features.decayTimeMs,
    });
  }

  // Greedy nearest-neighbor matching inside ±45% of a 16th-note slot
  const maxMatchWindowSec = Math.max(0.045, plan.sixteenthSec * 0.46);
  const usedEventIndices = new Set<number>();

  const chopResults: FunkChopResult[] = [];
  const timingOffsetsMs: number[] = [];
  const accentDbs: number[] = [];
  const mutedDbs: number[] = [];

  let mutedExpectedCount = 0;
  let mutedConsistentCount = 0;
  let hitCount = 0;
  let missedCount = 0;

  const noteResults: NoteResult[] = [];
  const evaluatedNotes: EvaluatedNoteResult[] = [];

  for (let i = 0; i < plan.slots.length; i += 1) {
    const slot = plan.slots[i]!;
    if (slot.kind === "ghost" || slot.kind === "palm_mute") {
      mutedExpectedCount += 1;
    }

    let bestIdx = -1;
    let bestDist = Infinity;
    for (let j = 0; j < candidateEvents.length; j += 1) {
      if (usedEventIndices.has(j)) continue;
      const dt = Math.abs(candidateEvents[j]!.timeSec - slot.expectedTimeSec);
      if (dt <= maxMatchWindowSec && dt < bestDist) {
        bestDist = dt;
        bestIdx = j;
      }
    }

    const expectedMidi = slot.midiNotes[0] ?? 64;
    const expectedNoteName =
      slot.kind === "ghost"
        ? "X (Ghost)"
        : slot.kind === "palm_mute"
          ? `PM ${midiToNoteName(expectedMidi)}`
          : `${plan.chordSymbol} Chop`;

    if (bestIdx < 0) {
      missedCount += 1;
      chopResults.push({
        slotId: slot.id,
        slotIndex: slot.slotIndex,
        bar: slot.bar,
        beat: slot.beat,
        subLabel: slot.subLabel,
        expectedKind: slot.kind,
        detectedKind: "missed",
        onsetOffsetMs: null,
        rmsDb: null,
        decayTimeMs: null,
        mutingCorrect: false,
        timingPass: false,
        status: "missed",
      });

      const nr = NoteResultSchema.parse({
        id: `${attemptId}-nr-${i + 1}`,
        attempt_id: attemptId,
        expected_note_id: slot.id,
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
        string: slot.targetString,
        fret: slot.targetFret,
        expectedMidi,
        expectedNoteName,
        detectedNoteName: null,
        expectedTimeSec: slot.expectedTimeSec,
        detectedTimeSec: null,
        articulation: null,
        rmsDb: null,
        isLowConfidence: false,
        isBendNote: false,
        bendPeakCentsError: null,
        bar: slot.bar,
        beat: slot.beat,
      });
      continue;
    }

    usedEventIndices.add(bestIdx);
    const ev = candidateEvents[bestIdx]!;
    const offsetMs = round1((ev.timeSec - slot.expectedTimeSec) * 1000);
    timingOffsetsMs.push(offsetMs);

    if (slot.kind === "chop") {
      accentDbs.push(ev.rmsDb);
    } else {
      mutedDbs.push(ev.rmsDb);
    }

    const timingPass = Math.abs(offsetMs) <= scoringCfg.timingToleranceMs;

    let mutingCorrect = true;
    if (slot.kind === "ghost") {
      mutingCorrect =
        ev.articulationClass === "ghost_chuck" ||
        (ev.decayTimeMs <= 95 && ev.pitchConfidence < 0.6);
    } else if (slot.kind === "palm_mute") {
      mutingCorrect =
        ev.articulationClass === "palm_mute" ||
        ev.articulationClass === "ghost_chuck" ||
        ev.decayTimeMs <= 145;
    } else {
      // Accented chop should not be an accidentally dead chuck
      mutingCorrect = ev.articulationClass !== "ghost_chuck";
    }

    if ((slot.kind === "ghost" || slot.kind === "palm_mute") && mutingCorrect) {
      mutedConsistentCount += 1;
    }

    let status: FunkChopResult["status"] = "hit";
    if (!mutingCorrect) {
      status = "wrong_muting";
    } else if (!timingPass) {
      status = offsetMs < 0 ? "early" : "late";
    } else {
      hitCount += 1;
    }

    chopResults.push({
      slotId: slot.id,
      slotIndex: slot.slotIndex,
      bar: slot.bar,
      beat: slot.beat,
      subLabel: slot.subLabel,
      expectedKind: slot.kind,
      detectedKind: ev.articulationClass,
      onsetOffsetMs: offsetMs,
      rmsDb: ev.rmsDb,
      decayTimeMs: ev.decayTimeMs,
      mutingCorrect,
      timingPass,
      status,
    });

    const nr = NoteResultSchema.parse({
      id: `${attemptId}-nr-${i + 1}`,
      attempt_id: attemptId,
      expected_note_id: slot.id,
      detected_pitch: expectedMidi,
      cents_error: null,
      onset_offset_ms: offsetMs,
      detected: true,
      confidence: Number(clamp(mutingCorrect ? 0.92 : 0.72, 0, 1).toFixed(3)),
    });
    noteResults.push(nr);
    evaluatedNotes.push({
      noteResult: nr,
      status:
        status === "hit"
          ? "hit"
          : status === "early"
            ? "early"
            : status === "late"
              ? "late"
              : "flat",
      string: slot.targetString,
      fret: slot.targetFret,
      expectedMidi,
      expectedNoteName,
      detectedNoteName: ev.articulationClass.replace("_", " "),
      expectedTimeSec: slot.expectedTimeSec,
      detectedTimeSec: Number(ev.timeSec.toFixed(4)),
      articulation: "picked",
      rmsDb: ev.rmsDb,
      isLowConfidence: false,
      isBendNote: false,
      bendPeakCentsError: null,
      bar: slot.bar,
      beat: slot.beat,
    });
  }

  const meanOffsetMs =
    timingOffsetsMs.length > 0 ? round1(mean(timingOffsetsMs)) : null;
  const timingSdMs =
    timingOffsetsMs.length > 0 ? round1(stdDev(timingOffsetsMs)) : null;
  const biasLabel = classifyTimingBias(
    meanOffsetMs ?? 0,
    scoringCfg.timingToleranceMs,
  );

  const mutedNoteConsistency =
    mutedExpectedCount > 0
      ? round1((mutedConsistentCount / mutedExpectedCount) * 100)
      : 100;

  const accentVsGhostSeparationDb =
    accentDbs.length > 0 && mutedDbs.length > 0
      ? round2(mean(accentDbs) - mean(mutedDbs))
      : null;

  const chopHitRate =
    plan.slots.length > 0 ? round1((hitCount / plan.slots.length) * 100) : 0;

  const timingScore =
    meanOffsetMs !== null && timingSdMs !== null
      ? scoreTimingComponent(meanOffsetMs, timingSdMs, scoringCfg)
      : 0;
  const completionRatio =
    plan.slots.length > 0
      ? (plan.slots.length - missedCount) / plan.slots.length
      : 0;
  const overall = round1(
    clamp(
      (0.55 * timingScore + 0.45 * mutedNoteConsistency) *
        (0.45 + 0.55 * completionRatio),
      0,
      100,
    ),
  );

  const score = AttemptScoreSchema.parse({
    attempt_id: attemptId,
    pitch_accuracy: null,
    bend_accuracy: null,
    vibrato_score: null,
    timing_offset_ms: meanOffsetMs,
    timing_sd_ms: timingSdMs,
    legato_evenness: mutedNoteConsistency,
    chord_tone_targeting: null,
    overall,
  });

  const histogram = buildTimingHistogram(
    timingOffsetsMs,
    scoringCfg.timingToleranceMs,
  );

  const scoring: AttemptScoringSummary = {
    attemptId,
    score,
    noteResults,
    evaluatedNotes,
    skillSnapshots: buildSkillSnapshots(score),
    stats: {
      totalExpected: plan.slots.length,
      detectedCount: plan.slots.length - missedCount,
      hitCount,
      missedCount,
      lowConfidenceCount: 0,
      pitchScoredCount: 0,
      timingScoredCount: timingOffsetsMs.length,
      timingBiasLabel: biasLabel,
      timingWithinTarget:
        meanOffsetMs !== null
          ? Math.abs(meanOffsetMs) <= scoringCfg.timingToleranceMs
          : true,
      appliedLatencyMs: latencyMs,
    },
    configUsed: scoringCfg,
  };

  return {
    plan,
    chopResults,
    meanOffsetMs,
    timingSdMs,
    biasLabel,
    mutedNoteConsistency,
    accentVsGhostSeparationDb,
    chopHitRate,
    histogram,
    scoring,
  };
}

// ============================================================================
// 2. FUSION CHORD-VOCABULARY DRILL (LOV-289)
// ============================================================================

export type FusionChordCategory =
  | "all"
  | "maj7#11"
  | "m9"
  | "13"
  | "sus"
  | "slash";

export type ChordDrillMode = "voicing_recognition" | "sight_playing";

export type NeckPositionZone = "all" | "low" | "mid" | "high";

export interface FusionChordVoicingTone {
  string: number; // 1..6
  fret: number;
  midiPitch: number;
  degreeLabel: string;
  leftFinger: LeftFinger;
}

export interface FusionChordVoicing {
  id: string;
  symbol: string;
  category: Exclude<FusionChordCategory, "all">;
  positionZone: Exclude<NeckPositionZone, "all">;
  positionLabel: string;
  tones: FusionChordVoicingTone[];
}

function makeVoicing(
  id: string,
  symbol: string,
  category: Exclude<FusionChordCategory, "all">,
  positionZone: Exclude<NeckPositionZone, "all">,
  positionLabel: string,
  frets: ReadonlyArray<{
    string: number;
    fret: number;
    degreeLabel: string;
    leftFinger: LeftFinger;
  }>,
): FusionChordVoicing {
  return {
    id,
    symbol,
    category,
    positionZone,
    positionLabel,
    tones: frets.map((f) => ({
      ...f,
      midiPitch: stringFretToMidi(f.string, f.fret, STANDARD_GUITAR_TUNING, 0),
    })),
  };
}

/**
 * Curated electric-guitar fusion chord voicing library covering maj7#11, m9, 13, sus,
 * and slash chords across low, mid, and high fretboard positions.
 */
export const FUSION_CHORD_VOICINGS: readonly FusionChordVoicing[] = [
  // maj7#11 voicings
  makeVoicing("v-cmaj7s11-low", "Cmaj7#11", "maj7#11", "low", "Frets 2–5", [
    { string: 5, fret: 3, degreeLabel: "R", leftFinger: 2 },
    { string: 4, fret: 4, degreeLabel: "#11", leftFinger: 3 },
    { string: 3, fret: 4, degreeLabel: "7", leftFinger: 4 },
    { string: 2, fret: 5, degreeLabel: "3", leftFinger: 4 },
  ]),
  makeVoicing("v-fmaj7s11-mid", "Fmaj7#11", "maj7#11", "mid", "Frets 7–10", [
    { string: 5, fret: 8, degreeLabel: "R", leftFinger: 2 },
    { string: 4, fret: 9, degreeLabel: "#11", leftFinger: 3 },
    { string: 3, fret: 9, degreeLabel: "7", leftFinger: 4 },
    { string: 2, fret: 10, degreeLabel: "3", leftFinger: 4 },
  ]),
  makeVoicing("v-gmaj7s11-high", "Gmaj7#11", "maj7#11", "high", "Frets 10–14", [
    { string: 5, fret: 10, degreeLabel: "R", leftFinger: 1 },
    { string: 4, fret: 11, degreeLabel: "#11", leftFinger: 2 },
    { string: 3, fret: 11, degreeLabel: "7", leftFinger: 3 },
    { string: 2, fret: 12, degreeLabel: "3", leftFinger: 4 },
  ]),

  // m9 voicings
  makeVoicing("v-dm9-low", "Dm9", "m9", "low", "Frets 3–5", [
    { string: 5, fret: 5, degreeLabel: "R", leftFinger: 2 },
    { string: 4, fret: 3, degreeLabel: "b3", leftFinger: 1 },
    { string: 3, fret: 5, degreeLabel: "b7", leftFinger: 3 },
    { string: 2, fret: 5, degreeLabel: "9", leftFinger: 4 },
  ]),
  makeVoicing("v-am9-mid", "Am9", "m9", "mid", "Frets 5–7", [
    { string: 6, fret: 5, degreeLabel: "R", leftFinger: 1 },
    { string: 4, fret: 5, degreeLabel: "b7", leftFinger: 1 },
    { string: 3, fret: 5, degreeLabel: "b3", leftFinger: 2 },
    { string: 1, fret: 7, degreeLabel: "9", leftFinger: 4 },
  ]),
  makeVoicing("v-em9-high", "Em9", "m9", "high", "Frets 12–14", [
    { string: 6, fret: 12, degreeLabel: "R", leftFinger: 1 },
    { string: 4, fret: 12, degreeLabel: "b7", leftFinger: 1 },
    { string: 3, fret: 12, degreeLabel: "b3", leftFinger: 2 },
    { string: 1, fret: 14, degreeLabel: "9", leftFinger: 4 },
  ]),

  // 13 voicings
  makeVoicing("v-g13-low", "G13", "13", "low", "Frets 3–5", [
    { string: 6, fret: 3, degreeLabel: "R", leftFinger: 1 },
    { string: 4, fret: 3, degreeLabel: "b7", leftFinger: 2 },
    { string: 3, fret: 4, degreeLabel: "3", leftFinger: 3 },
    { string: 2, fret: 5, degreeLabel: "13", leftFinger: 4 },
  ]),
  makeVoicing("v-d13-mid", "D13", "13", "mid", "Frets 10–12", [
    { string: 6, fret: 10, degreeLabel: "R", leftFinger: 1 },
    { string: 4, fret: 10, degreeLabel: "b7", leftFinger: 2 },
    { string: 3, fret: 11, degreeLabel: "3", leftFinger: 3 },
    { string: 2, fret: 12, degreeLabel: "13", leftFinger: 4 },
  ]),
  makeVoicing("v-a13-high", "A13", "13", "high", "Frets 12–14", [
    { string: 5, fret: 12, degreeLabel: "R", leftFinger: 1 },
    { string: 3, fret: 12, degreeLabel: "b7", leftFinger: 2 },
    { string: 2, fret: 14, degreeLabel: "3", leftFinger: 4 },
    { string: 1, fret: 14, degreeLabel: "13", leftFinger: 4 },
  ]),

  // sus voicings (7sus4 / 9sus4)
  makeVoicing("v-g7sus4-low", "G7sus4", "sus", "low", "Frets 3–5", [
    { string: 6, fret: 3, degreeLabel: "R", leftFinger: 1 },
    { string: 4, fret: 3, degreeLabel: "b7", leftFinger: 2 },
    { string: 3, fret: 5, degreeLabel: "4", leftFinger: 4 },
    { string: 2, fret: 3, degreeLabel: "5", leftFinger: 1 },
  ]),
  makeVoicing("v-d9sus4-mid", "D9sus4", "sus", "mid", "Frets 5–7", [
    { string: 5, fret: 5, degreeLabel: "R", leftFinger: 1 },
    { string: 4, fret: 5, degreeLabel: "4", leftFinger: 1 },
    { string: 3, fret: 5, degreeLabel: "b7", leftFinger: 1 },
    { string: 2, fret: 5, degreeLabel: "9", leftFinger: 1 },
  ]),
  makeVoicing("v-a9sus4-high", "A9sus4", "sus", "high", "Frets 12–14", [
    { string: 5, fret: 12, degreeLabel: "R", leftFinger: 1 },
    { string: 4, fret: 12, degreeLabel: "4", leftFinger: 1 },
    { string: 3, fret: 12, degreeLabel: "b7", leftFinger: 1 },
    { string: 2, fret: 12, degreeLabel: "9", leftFinger: 1 },
  ]),

  // Slash chord voicings
  makeVoicing("v-fmaj7-g-low", "Fmaj7/G", "slash", "low", "Frets 3–5", [
    { string: 6, fret: 3, degreeLabel: "Bass", leftFinger: 1 },
    { string: 4, fret: 3, degreeLabel: "R", leftFinger: 2 },
    { string: 3, fret: 5, degreeLabel: "5", leftFinger: 4 },
    { string: 2, fret: 5, degreeLabel: "7", leftFinger: 4 },
    { string: 1, fret: 5, degreeLabel: "3", leftFinger: 4 },
  ]),
  makeVoicing("v-d-fs-low", "D/F#", "slash", "low", "Frets 2–4", [
    { string: 6, fret: 2, degreeLabel: "Bass", leftFinger: 1 },
    { string: 4, fret: 4, degreeLabel: "3", leftFinger: 3 },
    { string: 3, fret: 2, degreeLabel: "5", leftFinger: 1 },
    { string: 2, fret: 3, degreeLabel: "R", leftFinger: 2 },
  ]),
  makeVoicing("v-g-a-mid", "G/A", "slash", "mid", "Frets 5–8", [
    { string: 6, fret: 5, degreeLabel: "Bass", leftFinger: 1 },
    { string: 4, fret: 5, degreeLabel: "R", leftFinger: 1 },
    { string: 3, fret: 7, degreeLabel: "5", leftFinger: 3 },
    { string: 2, fret: 8, degreeLabel: "R", leftFinger: 4 },
    { string: 1, fret: 7, degreeLabel: "3", leftFinger: 2 },
  ]),
  makeVoicing("v-cadd9-e-high", "Cadd9/E", "slash", "high", "Frets 12–15", [
    { string: 6, fret: 12, degreeLabel: "Bass", leftFinger: 1 },
    { string: 4, fret: 14, degreeLabel: "3", leftFinger: 3 },
    { string: 3, fret: 12, degreeLabel: "5", leftFinger: 1 },
    { string: 2, fret: 13, degreeLabel: "R", leftFinger: 2 },
    { string: 1, fret: 15, degreeLabel: "9", leftFinger: 4 },
  ]),
];

export interface ChordVocabularyDrillConfig {
  category: FusionChordCategory;
  mode: ChordDrillMode;
  positionZone: NeckPositionZone;
  bpm: number;
  beatsPerChord: number; // default 2 or 4
}

export const DEFAULT_CHORD_VOCAB_DRILL_CONFIG: ChordVocabularyDrillConfig = {
  category: "all",
  mode: "voicing_recognition",
  positionZone: "all",
  bpm: 76,
  beatsPerChord: 2,
};

export interface ChordDrillStep {
  id: string;
  index: number;
  bar: number;
  beat: number;
  startTimeSec: number;
  endTimeSec: number;
  voicing: FusionChordVoicing;
}

export interface ChordVocabularyDrillPlan {
  drillId: string;
  config: ChordVocabularyDrillConfig;
  label: string;
  totalDurationSec: number;
  steps: ChordDrillStep[];
}

export interface ChordDrillStepResult {
  stepId: string;
  index: number;
  expectedSymbol: string;
  category: Exclude<FusionChordCategory, "all">;
  positionLabel: string;
  detectedSymbol: string | null;
  bestCandidateSymbol: string | null;
  matched: boolean;
  bassMatched: boolean;
  chordToneCoverage: number;
  confidence: number;
  gated: boolean;
  gateReason: PolyphonicChordDetection["gateReason"];
  detectedMidis: number[];
  status: "hit" | "wrong_voicing" | "gated" | "missed";
}

export interface ChordVocabularyDrillEvaluation {
  plan: ChordVocabularyDrillPlan;
  stepResults: ChordDrillStepResult[];
  matchedCount: number;
  gatedCount: number;
  voicingAccuracy: number; // 0-100
  meanChordToneCoverage: number; // 0-100
  meanConfidence: number;
  scoring: AttemptScoringSummary;
}

export function buildChordVocabularyDrillPlan(
  config: ChordVocabularyDrillConfig,
): ChordVocabularyDrillPlan {
  const bpm = clamp(Math.round(config.bpm), 45, 130);
  const beatsPerChord = clamp(Math.round(config.beatsPerChord), 1, 4);
  const stepDurSec = (60 / bpm) * beatsPerChord;

  let pool = FUSION_CHORD_VOICINGS.filter((v) => {
    const catOk = config.category === "all" || v.category === config.category;
    const posOk =
      config.positionZone === "all" || v.positionZone === config.positionZone;
    return catOk && posOk;
  });

  if (pool.length === 0) {
    pool = FUSION_CHORD_VOICINGS.filter(
      (v) => config.category === "all" || v.category === config.category,
    );
  }

  // When category === "all", pick one representative from each of the 5 fusion families!
  let selected: FusionChordVoicing[];
  if (config.category === "all") {
    const families: ReadonlyArray<Exclude<FusionChordCategory, "all">> = [
      "maj7#11",
      "m9",
      "13",
      "sus",
      "slash",
    ];
    selected = families
      .map((fam) => pool.find((v) => v.category === fam))
      .filter((v): v is FusionChordVoicing => v !== undefined);
  } else {
    selected = pool.slice(0, 5);
  }

  const drillId = `drill-chord-${config.category}-${config.mode}-${config.positionZone}`;
  const leadInSec = 0.08;
  const steps: ChordDrillStep[] = selected.map((voicing, idx) => {
    const startTimeSec = Number((leadInSec + idx * stepDurSec).toFixed(4));
    const endTimeSec = Number((startTimeSec + stepDurSec).toFixed(4));
    const totalBeat = idx * beatsPerChord;
    return {
      id: `${drillId}-c${idx + 1}`,
      index: idx,
      bar: Math.floor(totalBeat / 4) + 1,
      beat: (totalBeat % 4) + 1,
      startTimeSec,
      endTimeSec,
      voicing,
    };
  });

  const totalDurationSec = Number(
    (leadInSec + steps.length * stepDurSec + 0.25).toFixed(3),
  );

  return {
    drillId,
    config: { ...config, bpm, beatsPerChord },
    label:
      config.mode === "sight_playing"
        ? `Fusion Sight-Playing (${config.category === "all" ? "All Voicings" : config.category})`
        : `Fusion Voicing Recognition (${config.category === "all" ? "All Voicings" : config.category})`,
    totalDurationSec,
    steps,
  };
}

/**
 * Synthesizes a clean-DI (or distorted / wrong-voicing) polyphonic chord drill take.
 */
export function synthesizeChordVocabularyDrillTake(
  config: ChordVocabularyDrillConfig,
  variant: "clean" | "wrong_chord" | "distorted" = "clean",
  sampleRate = 44100,
): Float32Array {
  const plan = buildChordVocabularyDrillPlan(config);
  const strums: SynthPolyphonicStrumEvent[] = plan.steps.map((step, idx) => {
    const baseMidis = step.voicing.tones.map((t) => t.midiPitch);
    // In wrong_chord variant, transpose 2nd and 4th chords up a tritone so they clearly mismatch
    const midis =
      variant === "wrong_chord" && idx % 2 === 1
        ? baseMidis.map((m) => m + 6)
        : baseMidis;

    return {
      startSec: step.startTimeSec + 0.015,
      durationSec: Math.max(0.35, step.endTimeSec - step.startTimeSec - 0.06),
      midiNotes: midis,
      style: "open_chord",
      gain: 0.45,
      strumStaggerMs: 7,
    };
  });

  return synthesizePolyphonicGuitarDiClip(
    {
      sampleRate,
      durationSec: plan.totalDurationSec,
      noiseFloorAmplitude: 0.00025,
      seed: 1289 + config.bpm,
      overdriveGain: variant === "distorted" ? 9.5 : 1.0,
    },
    strums,
  );
}

function chordsHarmonicallyMatch(expectedSymbol: string, detectedSymbol: string): boolean {
  if (expectedSymbol.toLowerCase() === detectedSymbol.toLowerCase()) return true;
  try {
    const a = parseChordSymbol(expectedSymbol);
    const b = parseChordSymbol(detectedSymbol);
    if (a.bassPitchClass !== b.bassPitchClass) return false;
    if (a.isSlashChord || b.isSlashChord) {
      return (
        a.bassPitchClass === b.bassPitchClass &&
        a.allPitchClasses.length === b.allPitchClasses.length &&
        a.allPitchClasses.every((pc) => b.allPitchClasses.includes(pc))
      );
    }
    return (
      a.rootPitchClass === b.rootPitchClass &&
      a.quality === b.quality &&
      a.chordTonePitchClasses.every((pc) => b.allPitchClasses.includes(pc))
    );
  } catch {
    return false;
  }
}

/**
 * Evaluates a clean-DI Fusion Chord-Vocabulary drill take using the polyphonic chord
 * detector on each target voicing window and outputs `AttemptScore` & per-chord `NoteResult[]`.
 */
export function evaluateChordVocabularyDrill(
  attemptId: string,
  config: ChordVocabularyDrillConfig,
  samples: Float32Array,
  sampleRate: number,
  options: {
    noiseGateDb?: number;
    deviceInputLatencyMs?: number;
    minConfidence?: number;
    scoringConfig?: Partial<ScoringConfig> | null;
  } = {},
): ChordVocabularyDrillEvaluation {
  const plan = buildChordVocabularyDrillPlan(config);
  const scoringCfg = resolveScoringConfig(options.scoringConfig);
  const latencyMs = Math.max(0, options.deviceInputLatencyMs ?? 0);
  const latencySec = latencyMs / 1000;

  const candidateSymbols = Array.from(
    new Set([
      ...FUSION_CHORD_VOICINGS.map((v) => v.symbol),
      ...plan.steps.map((s) => s.voicing.symbol),
    ]),
  );

  const stepResults: ChordDrillStepResult[] = [];
  const noteResults: NoteResult[] = [];
  const evaluatedNotes: EvaluatedNoteResult[] = [];

  let matchedCount = 0;
  let gatedCount = 0;
  const coverages: number[] = [];
  const confidences: number[] = [];

  for (let i = 0; i < plan.steps.length; i += 1) {
    const step = plan.steps[i]!;
    const rawStartSec = Math.max(0, step.startTimeSec + latencySec);
    const rawEndSec = Math.min(
      samples.length / sampleRate,
      step.endTimeSec + latencySec,
    );
    const startIdx = Math.max(0, Math.floor(rawStartSec * sampleRate));
    const endIdx = Math.min(samples.length, Math.ceil(rawEndSec * sampleRate));
    const slice = samples.subarray(startIdx, endIdx);

    const det = detectPolyphonicChordWindow(slice, {
      sampleRate,
      noiseGateDb: options.noiseGateDb ?? -46,
      minConfidence: options.minConfidence ?? 0.58,
      candidateSymbols,
    });

    const parsedExp = parseChordSymbol(step.voicing.symbol);
    const expectedPcs = new Set(step.voicing.tones.map((t) => mod12(t.midiPitch)));
    const detectedPcSet = new Set(det.detectedMidis.map((m) => mod12(m)));

    let covered = 0;
    for (const pc of expectedPcs) {
      if (detectedPcSet.has(pc) || (det.chroma[pc] ?? 0) >= 0.2) {
        covered += 1;
      }
    }
    const coverage = expectedPcs.size > 0 ? covered / expectedPcs.size : 0;
    const bassMatched =
      det.detectedBassPitchClass !== null &&
      det.detectedBassPitchClass === parsedExp.bassPitchClass;

    const matched =
      !det.gated &&
      det.detectedSymbol !== null &&
      (chordsHarmonicallyMatch(step.voicing.symbol, det.detectedSymbol) ||
        (coverage >= 0.85 && bassMatched));

    if (matched) matchedCount += 1;
    if (det.gated) gatedCount += 1;
    coverages.push(coverage * 100);
    confidences.push(det.confidence);

    const status: ChordDrillStepResult["status"] =
      det.gateReason === "below_noise_gate"
        ? "missed"
        : det.gated
          ? "gated"
          : matched
            ? "hit"
            : "wrong_voicing";

    stepResults.push({
      stepId: step.id,
      index: step.index,
      expectedSymbol: step.voicing.symbol,
      category: step.voicing.category,
      positionLabel: step.voicing.positionLabel,
      detectedSymbol: det.detectedSymbol,
      bestCandidateSymbol: det.bestCandidateSymbol,
      matched,
      bassMatched,
      chordToneCoverage: round1(coverage * 100),
      confidence: det.confidence,
      gated: det.gated,
      gateReason: det.gateReason,
      detectedMidis: det.detectedMidis,
      status,
    });

    const anchorTone = step.voicing.tones[0]!;
    const nr = NoteResultSchema.parse({
      id: `${attemptId}-nr-${i + 1}`,
      attempt_id: attemptId,
      expected_note_id: step.id,
      detected_pitch: det.detectedBassMidi,
      cents_error: matched ? 0 : null,
      onset_offset_ms: status === "missed" ? null : 0,
      detected: status !== "missed",
      confidence: det.confidence,
    });
    noteResults.push(nr);
    evaluatedNotes.push({
      noteResult: nr,
      status:
        status === "hit"
          ? "hit"
          : status === "gated"
            ? "low_confidence"
            : status === "missed"
              ? "missed"
              : "flat",
      string: anchorTone.string,
      fret: anchorTone.fret,
      expectedMidi: anchorTone.midiPitch,
      expectedNoteName: step.voicing.symbol,
      detectedNoteName:
        det.detectedSymbol ?? (det.gated ? `Gated (${det.gateReason})` : null),
      expectedTimeSec: step.startTimeSec,
      detectedTimeSec: status === "missed" ? null : step.startTimeSec,
      articulation: "picked",
      rmsDb: det.signalHealth.rmsDb,
      isLowConfidence: det.gated,
      isBendNote: false,
      bendPeakCentsError: null,
      bar: step.bar,
      beat: step.beat,
    });
  }

  const voicingAccuracy =
    plan.steps.length > 0
      ? round1((matchedCount / plan.steps.length) * 100)
      : 0;
  const meanChordToneCoverage =
    coverages.length > 0 ? round1(mean(coverages)) : 0;
  const meanConfidence =
    confidences.length > 0 ? round2(mean(confidences)) : 0;
  const overall = round1(
    clamp(0.72 * voicingAccuracy + 0.28 * meanChordToneCoverage, 0, 100),
  );

  const score = AttemptScoreSchema.parse({
    attempt_id: attemptId,
    pitch_accuracy: voicingAccuracy,
    bend_accuracy: null,
    vibrato_score: null,
    timing_offset_ms: null,
    timing_sd_ms: null,
    legato_evenness: null,
    chord_tone_targeting: meanChordToneCoverage,
    overall,
  });

  const scoring: AttemptScoringSummary = {
    attemptId,
    score,
    noteResults,
    evaluatedNotes,
    skillSnapshots: buildSkillSnapshots(score),
    stats: {
      totalExpected: plan.steps.length,
      detectedCount: stepResults.filter((s) => s.status !== "missed").length,
      hitCount: matchedCount,
      missedCount: stepResults.filter((s) => s.status === "missed").length,
      lowConfidenceCount: gatedCount,
      pitchScoredCount: plan.steps.length,
      timingScoredCount: 0,
      timingBiasLabel: "in_pocket",
      timingWithinTarget: true,
      appliedLatencyMs: latencyMs,
    },
    configUsed: scoringCfg,
  };

  return {
    plan,
    stepResults,
    matchedCount,
    gatedCount,
    voicingAccuracy,
    meanChordToneCoverage,
    meanConfidence,
    scoring,
  };
}
