/**
 * Complete offline dry-DI take analyzer.
 * Turns a recorded dry-DI mono performance into:
 *  - Dense timestamped pitch contours (`t`, `midiFloat`, `confidence`, `rms`)
 *  - Spectral-flux pick onsets
 *  - Segmented notes (picked, hammer-on, pull-off) with low-confidence flags
 *  - Bend, vibrato, and legato technique metrics ready for M6 drill scoring & lesson alignment.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { midiToNoteName } from "../music/constants";
import {
  DEFAULT_NOISE_GATE_DB,
  computeCentsError,
  linearToDbfs,
} from "../dsp/pitch-mpm";
import {
  detectOnsetsOffline,
  type OnsetEvent,
} from "../dsp/onset-detector";
import {
  MpmPitchContourExtractor,
  type PitchContourExtractor,
  type PitchContourPoint,
} from "./pitch-contour";
import { analyzeBend, type BendAnalysis } from "./bend-analyzer";
import { analyzeVibrato, type VibratoAnalysis } from "./vibrato-analyzer";
import {
  analyzeLegato,
  type LegatoAnalysis,
  type NoteArticulation,
} from "./legato-analyzer";
import {
  classifyNoteTransient,
  type DetailedArticulationClass,
  type TransientClassificationFeatures,
} from "./articulation-classifier";
import {
  detectPolyphonicChordsInTake,
  type PolyphonicChordEvent,
} from "./polyphonic-chord-detector";

export interface AnalyzedNote {
  id: string;
  startTimeSec: number;
  endTimeSec: number;
  durationSec: number;
  articulation: NoteArticulation;
  /** Starting pitch (MIDI float) or null if low-confidence/unvoiced. */
  startMidiFloat: number | null;
  /** Steady-state trimmed median pitch (MIDI float) or null if unvoiced. */
  medianMidiFloat: number | null;
  /** Nearest integer MIDI note number, or null if unvoiced. */
  midiPitch: number | null;
  /** Scientific note name (e.g. "A3"), or null if unvoiced. */
  noteName: string | null;
  /** Signed cents deviation from nearest semitone (for steady notes), or null if unvoiced. */
  centsDeviation: number | null;
  /** Mean pitch confidence across the note in [0, 1]. */
  confidence: number;
  /** True when detection confidence is below threshold (avoids reporting bogus extreme errors). */
  lowConfidence: boolean;
  /** Mean linear RMS across note body. */
  rmsMean: number;
  /** Peak linear RMS across note body. */
  rmsPeak: number;
  /** Mean RMS in dBFS. */
  rmsDb: number;
  /** Index slice [start, end) into `TakeAnalysisResult.contour`. */
  contourStartIndex: number;
  contourEndIndex: number;
  bend: BendAnalysis | null;
  vibrato: VibratoAnalysis | null;
  /** M12: Acoustic pick-vs-legato / palm-mute / ghost-chuck classification. */
  articulationClass?: DetailedArticulationClass;
  articulationConfidence?: number;
  transientFeatures?: TransientClassificationFeatures;
}

export interface TakeAnalysisOptions {
  sampleRate: number;
  /** Noise-gate floor in dBFS. Default -50 dBFS. */
  noiseGateDb?: number;
  /** Input latency compensation subtracted from timestamps (ms). Default 0. */
  latencyCompensationMs?: number;
  /** Contour hop size in samples. Default 256 (~5.33 ms @ 48 kHz). */
  contourHopSize?: number;
  /** Pitch window size in samples. Default 2048. */
  pitchWindowSize?: number;
  /** Optional custom `PitchContourExtractor` (e.g. future SwiftF0 / CREPE ONNX backend). */
  contourExtractor?: PitchContourExtractor;
  /** Minimum mean pitch confidence before flagging a note as lowConfidence. Default 0.68. */
  lowConfidenceThreshold?: number;
  /** Minimum note duration in seconds. Default 0.035s. */
  minNoteDurationSec?: number;
  /** Optional M12 polyphonic chord detection pass on clean DI takes. */
  detectChords?: boolean;
  /** Optional target candidate chord symbols for polyphonic detection. */
  chordCandidates?: readonly string[];
  /** Optional explicit windows for polyphonic chord recognition. */
  chordWindows?: ReadonlyArray<{ startTimeSec: number; endTimeSec: number }>;
}

export interface TakeAnalysisResult {
  sampleRate: number;
  durationSeconds: number;
  latencyCompensatedMs: number;
  extractorName: string;
  contour: PitchContourPoint[];
  onsets: OnsetEvent[];
  notes: AnalyzedNote[];
  bends: BendAnalysis[];
  vibratoPassages: VibratoAnalysis[];
  legato: LegatoAnalysis;
  lowConfidenceNoteCount: number;
  /** M12: Optional polyphonic chord detections when `detectChords` is enabled. */
  chords?: PolyphonicChordEvent[];
}

interface RawNoteSegment {
  startIndex: number;
  endIndex: number; // exclusive
  startTimeSec: number;
  articulation: NoteArticulation;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

/**
 * Finds the first contour index whose timestamp is >= `targetSec`.
 */
function findContourIndexAtTime(
  contour: readonly PitchContourPoint[],
  targetSec: number,
): number {
  let lo = 0;
  let hi = contour.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((contour[mid]?.t ?? 0) < targetSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Splits a single picked segment into sub-segments whenever a sharp, discrete pitch
 * step occurs (hammer-on or pull-off) without a smooth bend ramp.
 */
function splitLegatoTransitions(
  contour: readonly PitchContourPoint[],
  segStart: number,
  segEnd: number,
  initialStartTimeSec: number,
  initialArticulation: NoteArticulation,
  hopSec: number,
): RawNoteSegment[] {
  const results: RawNoteSegment[] = [];
  const minStableFrames = Math.max(5, Math.round(0.042 / hopSec));
  const maxJumpWindowFrames = Math.max(4, Math.round(0.048 / hopSec));

  let curStart = segStart;
  let curStartTime = initialStartTimeSec;
  let curArticulation: NoteArticulation = initialArticulation;

  // Track running stable pitch anchor and the last frame index where pitch was truly steady
  let anchorMidi: number | null = null;
  let lastSteadyIdx = segStart;
  let i = segStart;

  while (i < segEnd) {
    const pt = contour[i]!;
    if (pt.midiFloat === null || pt.confidence < 0.6) {
      i += 1;
      continue;
    }

    if (anchorMidi === null) {
      // Establish initial anchor once we have a few consistent frames
      const seedSlice: number[] = [];
      for (let k = i; k < Math.min(segEnd, i + minStableFrames); k += 1) {
        const p = contour[k]!;
        if (p.midiFloat !== null && p.confidence >= 0.6) {
          seedSlice.push(p.midiFloat);
        }
      }
      if (seedSlice.length >= 2) {
        anchorMidi = median(seedSlice);
        lastSteadyIdx = i;
      }
      i += 1;
      continue;
    }

    const diff = pt.midiFloat - anchorMidi;

    // Only keep anchor stationary/updated while pitch is genuinely flat (not sloping into a bend!)
    const prev2Midi = contour[Math.max(curStart, i - 2)]?.midiFloat ?? pt.midiFloat;
    const localDelta = Math.abs(pt.midiFloat - prev2Midi);
    if (Math.abs(diff) < 0.22 && localDelta < 0.14) {
      anchorMidi = anchorMidi * 0.92 + pt.midiFloat * 0.08;
      lastSteadyIdx = i;
      i += 1;
      continue;
    }

    if (Math.abs(diff) < 0.35) {
      // Pitch is drifting or beginning a bend ramp — do NOT advance lastSteadyIdx
      i += 1;
      continue;
    }

    // Potential pitch change! Distinguish a DISCRETE legato step (hammer-on/pull-off)
    // from a SMOOTH bend rise or release:
    // 1. Pitch must leave the flat anchor rapidly (<= 55 ms total across the MPM window).
    // 2. The landed note must stay flat (+/- 0.16 st across >= 42 ms), rejecting mid-bend slopes.
    // 3. Pitch must NOT already be continuously ramping in the same direction beforehand.
    const departureElapsedSec = pt.t - (contour[lastSteadyIdx]?.t ?? pt.t);
    if (departureElapsedSec > 0.05) {
      // Already gliding smoothly away from anchor -> bend or release, never split!
      i += 1;
      continue;
    }

    let landedIdx = -1;
    let landedMidi = 0;

    for (
      let probe = i;
      probe < Math.min(segEnd - minStableFrames + 1, i + maxJumpWindowFrames + 1);
      probe += 1
    ) {
      const candidateWindow: number[] = [];
      for (let k = probe; k < Math.min(segEnd, probe + minStableFrames); k += 1) {
        const p = contour[k]!;
        if (p.midiFloat !== null && p.confidence >= 0.6) {
          candidateWindow.push(p.midiFloat);
        }
      }
      if (candidateWindow.length < Math.min(4, minStableFrames)) continue;

      const candMed = median(candidateWindow);
      const maxSpread = Math.max(
        ...candidateWindow.map((m) => Math.abs(m - candMed)),
      );
      const jump = candMed - anchorMidi;

      // Require flat landing (+/- 0.16 semitones over >= 42 ms), clear >= 0.72 semitone step,
      // and crisp transition <= 58 ms from the last steady anchor frame.
      const totalTransitionSec =
        (contour[probe]?.t ?? pt.t) - (contour[lastSteadyIdx]?.t ?? pt.t);
      if (
        maxSpread <= 0.16 &&
        Math.abs(jump) >= 0.72 &&
        totalTransitionSec <= 0.058
      ) {
        // Double-check that the preceding ~20ms before lastSteadyIdx was flat
        // (not already mid-ramp of a bend or release).
        const preIdx = Math.max(curStart, lastSteadyIdx - 3);
        const preMidi = contour[preIdx]?.midiFloat ?? anchorMidi;
        const preDriftSameDir = (anchorMidi - preMidi) * Math.sign(jump);
        if (preDriftSameDir < 0.16) {
          landedIdx = probe;
          landedMidi = candMed;
          break;
        }
      }
    }

    if (landedIdx !== -1 && landedIdx > curStart + 2) {
      // Split right where the pitch leaves the anchor
      const splitIdx = i;
      results.push({
        startIndex: curStart,
        endIndex: splitIdx,
        startTimeSec: curStartTime,
        articulation: curArticulation,
      });

      curStart = splitIdx;
      curStartTime = contour[splitIdx]?.t ?? curStartTime;
      curArticulation = landedMidi > anchorMidi ? "hammer_on" : "pull_off";
      anchorMidi = landedMidi;
      lastSteadyIdx = landedIdx;
      i = landedIdx + Math.min(3, minStableFrames - 1);
      continue;
    }

    // Not a discrete legato jump (likely a smooth bend or vibrato) — do not split
    i += 1;
  }

  if (segEnd > curStart) {
    results.push({
      startIndex: curStart,
      endIndex: segEnd,
      startTimeSec: curStartTime,
      articulation: curArticulation,
    });
  }

  return results;
}

/**
 * Analyzes a dry-DI mono recording offline and returns dense contours,
 * segmented notes, and bend/vibrato/legato metrics.
 */
export function analyzeDiTake(
  samples: Float32Array,
  options: TakeAnalysisOptions,
): TakeAnalysisResult {
  const sampleRate = options.sampleRate;
  const noiseGateDb = options.noiseGateDb ?? DEFAULT_NOISE_GATE_DB;
  const latencyCompMs = Math.max(0, options.latencyCompensationMs ?? 0);
  const latencyCompSec = latencyCompMs / 1000;
  const contourHopSize = options.contourHopSize ?? 256;
  const hopSec = contourHopSize / sampleRate;
  const lowConfidenceThreshold = options.lowConfidenceThreshold ?? 0.68;
  const minNoteDurationSec = options.minNoteDurationSec ?? 0.035;

  const extractor = options.contourExtractor ?? new MpmPitchContourExtractor();
  const contour = extractor.extract(samples, {
    sampleRate,
    windowSize: options.pitchWindowSize,
    hopSize: contourHopSize,
    noiseGateDb,
    latencyCompensationMs: latencyCompMs,
    despike: true,
  });

  const rawOnsets = detectOnsetsOffline(samples, {
    sampleRate,
    noiseGateDb,
  });
  const onsets: OnsetEvent[] = rawOnsets.map((o) => ({
    ...o,
    timeSec: Math.max(0, Number((o.timeSec - latencyCompSec).toFixed(4))),
  }));

  // Build coarse segments from picked onsets (or contiguous voiced islands if no sharp pick onset)
  const coarseSegments: RawNoteSegment[] = [];
  const halfPitchWindowSec = (options.pitchWindowSize ?? 2048) / (2 * sampleRate);

  if (onsets.length > 0) {
    for (let k = 0; k < onsets.length; k += 1) {
      const onset = onsets[k]!;
      const nextOnset = onsets[k + 1];
      const startIdx = findContourIndexAtTime(contour, onset.timeSec);
      // Guard against centered pitch window bleeding into the next picked note's attack
      const safeEndSec = nextOnset
        ? Math.max(onset.timeSec + hopSec, nextOnset.timeSec - halfPitchWindowSec)
        : contour[contour.length - 1]?.t ?? onset.timeSec;
      const endIdx = nextOnset
        ? findContourIndexAtTime(contour, safeEndSec)
        : contour.length;
      if (endIdx > startIdx) {
        coarseSegments.push({
          startIndex: startIdx,
          endIndex: endIdx,
          startTimeSec: onset.timeSec,
          articulation: "picked",
        });
      }
    }
  } else {
    // Fallback for soft/swelled notes with no sharp pick attack: segment voiced regions
    let inRegion = false;
    let regionStart = 0;
    let silentFrames = 0;
    const maxGapFrames = Math.max(3, Math.round(0.035 / hopSec));

    for (let i = 0; i < contour.length; i += 1) {
      const active = (contour[i]?.rmsDb ?? -96) >= noiseGateDb;
      if (active) {
        if (!inRegion) {
          inRegion = true;
          regionStart = i;
        }
        silentFrames = 0;
      } else if (inRegion) {
        silentFrames += 1;
        if (silentFrames >= maxGapFrames) {
          const regionEnd = i - silentFrames + 1;
          coarseSegments.push({
            startIndex: regionStart,
            endIndex: regionEnd,
            startTimeSec: contour[regionStart]?.t ?? 0,
            articulation: "picked",
          });
          inRegion = false;
          silentFrames = 0;
        }
      }
    }
    if (inRegion) {
      coarseSegments.push({
        startIndex: regionStart,
        endIndex: contour.length,
        startTimeSec: contour[regionStart]?.t ?? 0,
        articulation: "picked",
      });
    }
  }

  // Refine each coarse segment: cut at first sustained silence gap & trim trailing silence,
  // then split discrete legato transitions
  const refinedSegments: RawNoteSegment[] = [];
  const silenceGapFrames = Math.max(3, Math.round(0.028 / hopSec));
  for (const seg of coarseSegments) {
    // Cut at the first sustained silence gap after the note settles
    let trimmedEnd = seg.endIndex;
    let consecutiveSilent = 0;
    const scanStart = Math.min(seg.endIndex, seg.startIndex + 3);
    for (let k = scanStart; k < seg.endIndex; k += 1) {
      if ((contour[k]?.rmsDb ?? -96) < noiseGateDb) {
        consecutiveSilent += 1;
        if (consecutiveSilent >= silenceGapFrames) {
          trimmedEnd = k - consecutiveSilent + 1;
          break;
        }
      } else {
        consecutiveSilent = 0;
      }
    }

    // Trim any remaining trailing frames below noise gate
    while (
      trimmedEnd > seg.startIndex + 1 &&
      (contour[trimmedEnd - 1]?.rmsDb ?? -96) < noiseGateDb
    ) {
      trimmedEnd -= 1;
    }

    if (trimmedEnd <= seg.startIndex) continue;

    const split = splitLegatoTransitions(
      contour,
      seg.startIndex,
      trimmedEnd,
      seg.startTimeSec,
      seg.articulation,
      hopSec,
    );
    refinedSegments.push(...split);
  }

  // Build structured AnalyzedNote entries + bend & vibrato measurements
  const notes: AnalyzedNote[] = [];
  const bends: BendAnalysis[] = [];
  const vibratoPassages: VibratoAnalysis[] = [];

  for (let idx = 0; idx < refinedSegments.length; idx += 1) {
    const seg = refinedSegments[idx]!;
    const slice = contour.slice(seg.startIndex, seg.endIndex);
    if (slice.length === 0) continue;

    const startTimeSec = seg.startTimeSec;
    const endTimeSec = Math.max(
      startTimeSec + hopSec,
      slice[slice.length - 1]!.t + hopSec,
    );
    const durationSec = endTimeSec - startTimeSec;
    if (durationSec < minNoteDurationSec) continue;

    // RMS statistics over the sounding body
    let rmsSum = 0;
    let rmsPeak = 0;
    for (const p of slice) {
      rmsSum += p.rms;
      if (p.rms > rmsPeak) rmsPeak = p.rms;
    }
    const rmsMean = rmsSum / slice.length;
    const rmsDb = linearToDbfs(rmsMean);

    // Voiced pitch frames (skip first 15ms transient on picked notes when measuring steady pitch)
    const voicedAll = slice.filter(
      (p): p is PitchContourPoint & { midiFloat: number } =>
        p.midiFloat !== null && p.confidence > 0,
    );
    const bodyStartT =
      seg.articulation === "picked" ? startTimeSec + 0.015 : startTimeSec + 0.008;
    const voicedBody = voicedAll.filter((p) => p.t >= bodyStartT);
    const pitchSamples = voicedBody.length >= 3 ? voicedBody : voicedAll;

    const meanConfidence =
      pitchSamples.length > 0
        ? pitchSamples.reduce((acc, p) => acc + p.confidence, 0) /
          pitchSamples.length
        : 0;

    const lowConfidence =
      pitchSamples.length < 3 || meanConfidence < lowConfidenceThreshold;

    const id = `note-${notes.length + 1}`;

    let startMidiFloat: number | null = null;
    let medianMidiFloat: number | null = null;
    let midiPitch: number | null = null;
    let noteName: string | null = null;
    let centsDeviation: number | null = null;

    if (pitchSamples.length > 0 && meanConfidence >= 0.35) {
      const earlyWindow = pitchSamples.slice(0, Math.min(4, pitchSamples.length));
      startMidiFloat = Number(median(earlyWindow.map((p) => p.midiFloat)).toFixed(4));
      medianMidiFloat = Number(
        median(pitchSamples.map((p) => p.midiFloat)).toFixed(4),
      );
      midiPitch = Math.round(medianMidiFloat);
      noteName = midiToNoteName(midiPitch);
      centsDeviation = Number(
        computeCentsError(medianMidiFloat, midiPitch).toFixed(2),
      );
    }

    // Only run bend & vibrato extraction when pitch tracking is reasonably confident
    let bend: BendAnalysis | null = null;
    let vibrato: VibratoAnalysis | null = null;

    if (!lowConfidence) {
      bend = analyzeBend(id, slice);
      if (bend) {
        bends.push(bend);
        // Check for vibrato applied on top of a sustained bend plateau
        if (bend.plateauDurationMs >= 320) {
          const plateauSlice = slice.filter(
            (p) =>
              p.t >= bend!.plateauStartTimeSec && p.t <= bend!.plateauEndTimeSec,
          );
          vibrato = analyzeVibrato(id, plateauSlice);
        }
      } else {
        vibrato = analyzeVibrato(id, slice);
      }

      if (vibrato) {
        vibratoPassages.push(vibrato);
      }
    }

    const prevNoteMidi =
      notes.length > 0 ? notes[notes.length - 1]!.midiPitch : null;
    const rawStartForClassifier = startTimeSec + latencyCompSec;
    const rawEndForClassifier = endTimeSec + latencyCompSec;
    const transient = classifyNoteTransient(samples, sampleRate, {
      startTimeSec: rawStartForClassifier,
      endTimeSec: rawEndForClassifier,
      contourArticulation: seg.articulation,
      pitchConfidence: meanConfidence,
      prevMidi: prevNoteMidi,
      currentMidi: midiPitch,
    });

    notes.push({
      id,
      startTimeSec: Number(startTimeSec.toFixed(4)),
      endTimeSec: Number(endTimeSec.toFixed(4)),
      durationSec: Number(durationSec.toFixed(4)),
      articulation: seg.articulation,
      startMidiFloat,
      medianMidiFloat,
      midiPitch,
      noteName,
      centsDeviation,
      confidence: Number(meanConfidence.toFixed(3)),
      lowConfidence,
      rmsMean: Number(rmsMean.toFixed(5)),
      rmsPeak: Number(rmsPeak.toFixed(5)),
      rmsDb: Number(rmsDb.toFixed(2)),
      contourStartIndex: seg.startIndex,
      contourEndIndex: seg.endIndex,
      bend,
      vibrato,
      articulationClass: transient.articulationClass,
      articulationConfidence: transient.confidence,
      transientFeatures: transient.features,
    });
  }

  const legato = analyzeLegato(notes);
  const lowConfidenceNoteCount = notes.filter((n) => n.lowConfidence).length;

  const chords = options.detectChords
    ? detectPolyphonicChordsInTake(samples, {
        sampleRate,
        noiseGateDb,
        candidateSymbols: options.chordCandidates,
        windows: options.chordWindows,
      })
    : undefined;

  return {
    sampleRate,
    durationSeconds: Number((samples.length / sampleRate).toFixed(4)),
    latencyCompensatedMs: latencyCompMs,
    extractorName: extractor.name,
    contour,
    onsets,
    notes,
    bends,
    vibratoPassages,
    legato,
    lowConfidenceNoteCount,
    ...(chords !== undefined ? { chords } : {}),
  };
}
