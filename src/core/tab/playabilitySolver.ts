/**
 * Pure TypeScript Viterbi / dynamic-programming string-and-fret assignment solver
 * (M5: LOV-268).
 *
 * Minimizes hand-position jumps, awkward finger stretches, string skips, high-fret
 * sprawl, and open-string mismatches while respecting arbitrary guitar tunings & capos.
 * Assigns initial left-hand fingerings (1-4) and tags every note with its
 * transcription/fingering confidence (`inferred` / `uncertain`).
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import {
  MAX_FRET,
  MIN_FRET,
  STANDARD_GUITAR_TUNING,
  stringFretToMidi,
} from "../music/constants";
import type { FingeringSource, LeftFinger, RightFinger } from "../schema/lesson";
import { findFretPositionsForMidi, type FretPositionCandidate } from "./fretboard-geometry";

export interface PlayabilityCostWeights {
  /** Cost per fret of hand-position (`anchorFret`) shift between consecutive notes. */
  handShiftCost: number;
  /** Extra penalty per fret when a hand shift exceeds `largeShiftThreshold` frets. */
  largeJumpPenalty: number;
  /** Fret delta above which `largeJumpPenalty` activates. */
  largeShiftThreshold: number;
  /** Cost for stretching a finger outside the natural 4-fret box (`fret - anchor >= 4`). */
  fingerStretchCost: number;
  /** Gentle cost per fret above `highFretThreshold` (prefers mid-neck boxes unless continuous). */
  highFretPenalty: number;
  /** Fret index above which `highFretPenalty` applies. */
  highFretThreshold: number;
  /** Cost per skipped string (`max(0, |s2 - s1| - 1)`). */
  stringSkipPenalty: number;
  /** Penalty for mixing an open string (fret 0) while the hand is anchored high on the neck. */
  openStringMismatchPenalty: number;
  /** Hand anchor fret at or above which an open string incurs `openStringMismatchPenalty`. */
  openStringMismatchAnchor: number;
  /** Slight reward (negative cost) for staying in the exact same hand-position box. */
  sameBoxBonus: number;
  /** Reward (negative cost) for smooth 1..4 fret stepwise motion on the same string (legato). */
  sameStringStepBonus: number;
  /** Gentle preference for middle/comfortable frets (frets 3..12) on the opening note. */
  initialPositionBias: number;
  /** Tiny tie-breaker penalty for 4th-finger (pinky) when an unstretched 1-3 option ties. */
  pinkyPenalty: number;
}

export const DEFAULT_PLAYABILITY_COST_WEIGHTS: PlayabilityCostWeights = {
  handShiftCost: 1.85,
  largeJumpPenalty: 2.4,
  largeShiftThreshold: 4,
  fingerStretchCost: 1.55,
  highFretPenalty: 0.16,
  highFretThreshold: 12,
  stringSkipPenalty: 1.15,
  openStringMismatchPenalty: 4.5,
  openStringMismatchAnchor: 5,
  sameBoxBonus: -0.45,
  sameStringStepBonus: -0.35,
  initialPositionBias: 0.08,
  pinkyPenalty: 0.06,
};

export interface PlayabilityNoteInput {
  id?: string;
  midiPitch: number;
  startTimeSec: number;
  durationSec?: number;
  confidence?: number;
  articulationHint?: "picked" | "hammer_on" | "pull_off";
}

export interface PlayabilitySolverOptions {
  tuning?: readonly number[];
  capo?: number;
  minFret?: number;
  maxFret?: number;
  /** Optional subset of allowed guitar strings (1 = high e .. 6 = low E). */
  allowedStrings?: readonly number[];
  /** Preferred starting hand anchor fret (optional). */
  preferredAnchorFret?: number;
  /** Time window (seconds) in which notes are treated as a simultaneous chord/double-stop. */
  chordWindowSec?: number;
  /** Transcription confidence threshold below which a note is tagged `uncertain`. */
  uncertainConfidenceThreshold?: number;
  /** Override any cost weight to tune for fusion, funk, jazz, or rock styles. */
  weights?: Partial<PlayabilityCostWeights>;
}

export interface SolvedNotePosition {
  inputIndex: number;
  string: number;
  fret: number;
  midiPitch: number;
  anchorFret: number;
  leftFinger?: LeftFinger;
  rightFinger?: RightFinger;
  fingeringSource: FingeringSource;
  confidence: number;
  wasOctaveFolded: boolean;
  transitionCost: number;
}

export interface PlayabilitySolveResult {
  assignments: SolvedNotePosition[];
  totalCost: number;
  averageAnchorFret: number;
  positionShiftCount: number;
  maxFretSpan: number;
  weightsUsed: PlayabilityCostWeights;
}

interface CandidatePlacement {
  inputIndex: number;
  string: number;
  fret: number;
  midiPitch: number;
  wasOctaveFolded: boolean;
}

interface GroupState {
  placements: CandidatePlacement[];
  anchorFret: number;
  minString: number;
  maxString: number;
  meanString: number;
  hasOpenString: boolean;
  internalCost: number;
  isStretched: boolean;
}

/**
 * Folds an out-of-range MIDI pitch by octaves so it lands within the playable
 * guitar range for the given tuning & capo.
 */
function foldMidiToPlayableRange(
  midiPitch: number,
  tuning: readonly number[],
  capo: number,
  minFret: number,
  maxFret: number,
): { midiPitch: number; wasFolded: boolean } {
  const lowestOpen = Math.min(...tuning) + capo + minFret;
  const highestNote = Math.max(...tuning) + capo + maxFret;
  let pitch = Math.round(midiPitch);
  let wasFolded = false;

  while (pitch < lowestOpen && pitch + 12 <= highestNote) {
    pitch += 12;
    wasFolded = true;
  }
  while (pitch > highestNote && pitch - 12 >= lowestOpen) {
    pitch -= 12;
    wasFolded = true;
  }
  if (pitch < lowestOpen) {
    pitch = lowestOpen;
    wasFolded = true;
  } else if (pitch > highestNote) {
    pitch = highestNote;
    wasFolded = true;
  }
  return { midiPitch: pitch, wasFolded };
}

/**
 * Computes left-hand finger (1-4) for a fretted note given the current hand anchor fret.
 * Returns `undefined` for open strings (fret 0).
 */
export function estimateLeftHandFinger(
  fret: number,
  anchorFret: number,
): LeftFinger | undefined {
  if (fret <= 0) return undefined;
  const offset = fret - anchorFret;
  if (offset <= 0) return 1;
  if (offset === 1) return 2;
  if (offset === 2) return 3;
  return 4;
}

function getCandidatesForSingleNote(
  note: PlayabilityNoteInput,
  inputIndex: number,
  tuning: readonly number[],
  capo: number,
  minFret: number,
  maxFret: number,
  allowedStringsSet?: ReadonlySet<number>,
): CandidatePlacement[] {
  const filterByAllowed = (list: FretPositionCandidate[]) =>
    allowedStringsSet && allowedStringsSet.size > 0
      ? list.filter((c) => allowedStringsSet.has(c.string))
      : list;

  let candidates: FretPositionCandidate[] = filterByAllowed(
    findFretPositionsForMidi(note.midiPitch, tuning, capo, minFret, maxFret),
  );
  let wasFolded = false;

  if (candidates.length === 0) {
    // Try octave shifts that land inside allowedStrings + [minFret, maxFret]
    for (const shift of [-12, 12, -24, 24]) {
      const shifted = filterByAllowed(
        findFretPositionsForMidi(
          note.midiPitch + shift,
          tuning,
          capo,
          minFret,
          maxFret,
        ),
      );
      if (shifted.length > 0) {
        candidates = shifted;
        wasFolded = true;
        break;
      }
    }
  }

  if (candidates.length === 0) {
    const folded = foldMidiToPlayableRange(
      note.midiPitch,
      tuning,
      capo,
      minFret,
      maxFret,
    );
    wasFolded = folded.wasFolded;
    candidates = filterByAllowed(
      findFretPositionsForMidi(folded.midiPitch, tuning, capo, minFret, maxFret),
    );
  }

  // Fallback safety: pick closest allowed string/fret if tuning has exotic gaps
  if (candidates.length === 0) {
    const allowedList =
      allowedStringsSet && allowedStringsSet.size > 0
        ? Array.from(allowedStringsSet).filter((s) => s >= 1 && s <= tuning.length)
        : Array.from({ length: tuning.length }, (_, idx) => idx + 1);
    let bestStr = allowedList[0] ?? 1;
    let bestFret = minFret;
    let bestErr = Infinity;
    for (const s of allowedList) {
      const open = stringFretToMidi(s, 0, tuning, capo);
      const rawFret = Math.round(note.midiPitch - open);
      const clampedFret = Math.max(minFret, Math.min(maxFret, rawFret));
      const err = Math.abs(open + clampedFret - note.midiPitch);
      if (err < bestErr) {
        bestErr = err;
        bestStr = s;
        bestFret = clampedFret;
      }
    }
    return [
      {
        inputIndex,
        string: bestStr,
        fret: bestFret,
        midiPitch: stringFretToMidi(bestStr, bestFret, tuning, capo),
        wasOctaveFolded: true,
      },
    ];
  }

  return candidates.map((c) => ({
    inputIndex,
    string: c.string,
    fret: c.fret,
    midiPitch: c.midiPitch,
    wasOctaveFolded: wasFolded,
  }));
}

function buildStatesForSingleNote(
  placements: readonly CandidatePlacement[],
  weights: PlayabilityCostWeights,
  maxFret: number,
): GroupState[] {
  const states: GroupState[] = [];

  for (const p of placements) {
    const highFretCost =
      p.fret > weights.highFretThreshold
        ? (p.fret - weights.highFretThreshold) * weights.highFretPenalty
        : 0;

    if (p.fret === 0) {
      // Open string: natural anchor 1 (zero penalty), plus allow high anchor states with mismatch penalty
      // so the Viterbi DP only picks an open string mid-neck if truly unavoidable.
      states.push({
        placements: [p],
        anchorFret: 1,
        minString: p.string,
        maxString: p.string,
        meanString: p.string,
        hasOpenString: true,
        internalCost: 0,
        isStretched: false,
      });
      continue;
    }

    // Generate hand-position anchors where this fret can be played by fingers 1, 2, 3, 4,
    // plus a 5-fret stretch (offset 4 -> finger 4) for 3-note-per-string fusion legato boxes!
    const minAnchor = Math.max(1, p.fret - 4);
    const maxAnchor = Math.min(Math.max(1, maxFret - 3), p.fret);

    for (let anchor = minAnchor; anchor <= maxAnchor; anchor += 1) {
      const offset = p.fret - anchor; // 0..4
      const stretchCost = offset >= 4 ? (offset - 3) * weights.fingerStretchCost : 0;
      const pinkyCost = offset >= 3 ? weights.pinkyPenalty : 0;

      states.push({
        placements: [p],
        anchorFret: anchor,
        minString: p.string,
        maxString: p.string,
        meanString: p.string,
        hasOpenString: false,
        internalCost: highFretCost + stretchCost + pinkyCost,
        isStretched: offset >= 4,
      });
    }
  }

  return states;
}

function buildStatesForChordGroup(
  groupCandidates: readonly CandidatePlacement[][],
  weights: PlayabilityCostWeights,
): GroupState[] {
  // Limit simultaneous chord group size to string count (typically <= 6)
  const limited = groupCandidates.slice(0, 6);
  const results: GroupState[] = [];

  const chosen: CandidatePlacement[] = [];
  const usedStrings = new Set<number>();

  const dfs = (depth: number) => {
    if (depth === limited.length) {
      const fretted = chosen.filter((c) => c.fret > 0);
      const minFretted =
        fretted.length > 0 ? Math.min(...fretted.map((c) => c.fret)) : 1;
      const maxFretted =
        fretted.length > 0 ? Math.max(...fretted.map((c) => c.fret)) : 0;
      const span = fretted.length > 0 ? maxFretted - minFretted : 0;

      if (span > 5) return; // Unplayable chord stretch

      const anchorFret = Math.max(1, minFretted);
      const hasOpen = chosen.some((c) => c.fret === 0);
      const openPenalty =
        hasOpen && anchorFret >= weights.openStringMismatchAnchor
          ? weights.openStringMismatchPenalty
          : 0;
      const stretchPenalty = span > 3 ? (span - 3) * weights.fingerStretchCost : 0;
      const highFretCost = fretted.reduce(
        (acc, c) =>
          acc +
          (c.fret > weights.highFretThreshold
            ? (c.fret - weights.highFretThreshold) * weights.highFretPenalty
            : 0),
        0,
      );

      // Penalize internal string gaps inside chord voicings
      const sortedStrings = chosen.map((c) => c.string).sort((a, b) => a - b);
      let stringGaps = 0;
      for (let i = 1; i < sortedStrings.length; i += 1) {
        const diff = sortedStrings[i]! - sortedStrings[i - 1]!;
        if (diff > 1) stringGaps += diff - 1;
      }

      const internalCost =
        highFretCost +
        stretchPenalty +
        openPenalty +
        stringGaps * weights.stringSkipPenalty * 0.6;

      results.push({
        placements: [...chosen],
        anchorFret,
        minString: sortedStrings[0]!,
        maxString: sortedStrings[sortedStrings.length - 1]!,
        meanString:
          sortedStrings.reduce((acc, s) => acc + s, 0) / sortedStrings.length,
        hasOpenString: hasOpen,
        internalCost,
        isStretched: span > 3,
      });
      return;
    }

    const candidates = limited[depth]!;
    for (const cand of candidates) {
      if (usedStrings.has(cand.string)) continue;
      usedStrings.add(cand.string);
      chosen.push(cand);
      dfs(depth + 1);
      chosen.pop();
      usedStrings.delete(cand.string);
    }
  };

  dfs(0);

  // If no strictly distinct-string combination exists (e.g. duplicate MIDI pitch detected),
  // fall back to taking the lowest-fret placement per note without string uniqueness.
  if (results.length === 0) {
    const fallbackPlacements = limited.map((cands) => cands[0]!);
    const fretted = fallbackPlacements.filter((c) => c.fret > 0);
    const anchorFret =
      fretted.length > 0 ? Math.min(...fretted.map((c) => c.fret)) : 1;
    const strings = fallbackPlacements.map((c) => c.string);
    return [
      {
        placements: fallbackPlacements,
        anchorFret,
        minString: Math.min(...strings),
        maxString: Math.max(...strings),
        meanString: strings.reduce((a, b) => a + b, 0) / strings.length,
        hasOpenString: fallbackPlacements.some((c) => c.fret === 0),
        internalCost: 12,
        isStretched: true,
      },
    ];
  }

  // Keep the top 16 lowest-internal-cost voicings to keep Viterbi super fast
  results.sort((a, b) => a.internalCost - b.internalCost);
  return results.slice(0, 16);
}

function computeTransitionCost(
  prev: GroupState,
  curr: GroupState,
  timeDeltaSec: number,
  weights: PlayabilityCostWeights,
): number {
  const anchorDelta = Math.abs(curr.anchorFret - prev.anchorFret);
  const stringDelta = Math.abs(curr.meanString - prev.meanString);
  const stringSkips = Math.max(0, Math.round(stringDelta) - 1);

  let cost = 0;

  // Hand shift penalty (scales slightly higher on very fast passages where shifting is harder)
  const speedMultiplier =
    timeDeltaSec < 0.14 ? 1.35 : timeDeltaSec < 0.28 ? 1.15 : 1.0;

  if (anchorDelta === 0) {
    cost += weights.sameBoxBonus;
  } else {
    cost += anchorDelta * weights.handShiftCost * speedMultiplier;
    if (anchorDelta > weights.largeShiftThreshold) {
      cost +=
        (anchorDelta - weights.largeShiftThreshold) *
        weights.largeJumpPenalty *
        speedMultiplier;
    }
  }

  // String skip penalty
  if (stringSkips > 0) {
    cost += stringSkips * weights.stringSkipPenalty;
  }

  // Open-string mismatch penalty: jumping from a high neck box (anchor >= 5) to an open string
  // (or from an open string immediately up to a high neck box)
  if (
    curr.hasOpenString &&
    prev.anchorFret >= weights.openStringMismatchAnchor
  ) {
    cost += weights.openStringMismatchPenalty;
  } else if (
    prev.hasOpenString &&
    curr.anchorFret >= weights.openStringMismatchAnchor
  ) {
    cost += weights.openStringMismatchPenalty * 0.7;
  }

  // Same-string stepwise bonus for single-note passages (encourages 3NPS legato & horizontal slides)
  if (prev.placements.length === 1 && curr.placements.length === 1) {
    const p1 = prev.placements[0]!;
    const p2 = curr.placements[0]!;
    if (p1.string === p2.string && p1.fret > 0 && p2.fret > 0) {
      const fretDiff = Math.abs(p2.fret - p1.fret);
      if (fretDiff >= 1 && fretDiff <= 4) {
        cost += weights.sameStringStepBonus;
      } else if (fretDiff > 4) {
        cost += (fretDiff - 4) * 0.9;
      }
    }
  }

  return cost;
}

/**
 * Runs Viterbi dynamic programming over a sequence of timed MIDI notes to find the
 * globally optimal string/fret assignments and left-hand fingerings.
 */
export function solvePlayability(
  notes: readonly PlayabilityNoteInput[],
  options: PlayabilitySolverOptions = {},
): PlayabilitySolveResult {
  const weights: PlayabilityCostWeights = {
    ...DEFAULT_PLAYABILITY_COST_WEIGHTS,
    ...(options.weights ?? {}),
  };

  if (notes.length === 0) {
    return {
      assignments: [],
      totalCost: 0,
      averageAnchorFret: 1,
      positionShiftCount: 0,
      maxFretSpan: 0,
      weightsUsed: weights,
    };
  }

  const tuning = options.tuning ?? STANDARD_GUITAR_TUNING;
  const capo = Math.max(0, Math.min(MAX_FRET - 1, Math.floor(options.capo ?? 0)));
  const minFret = Math.max(MIN_FRET, Math.floor(options.minFret ?? MIN_FRET));
  const maxFret = Math.min(MAX_FRET, Math.floor(options.maxFret ?? MAX_FRET));
  const allowedStringsSet =
    options.allowedStrings && options.allowedStrings.length > 0
      ? new Set(
          options.allowedStrings.filter((s) => s >= 1 && s <= tuning.length),
        )
      : undefined;
  const chordWindowSec = Math.max(0.005, options.chordWindowSec ?? 0.03);
  const uncertainThreshold = options.uncertainConfidenceThreshold ?? 0.75;

  // Sort note indices by startTimeSec while preserving original indices
  const indexed = notes
    .map((note, index) => ({ note, index }))
    .sort((a, b) => {
      if (Math.abs(a.note.startTimeSec - b.note.startTimeSec) > 1e-5) {
        return a.note.startTimeSec - b.note.startTimeSec;
      }
      return a.note.midiPitch - b.note.midiPitch;
    });

  // Group simultaneous notes within chordWindowSec
  const groups: Array<{
    startTimeSec: number;
    items: Array<{ note: PlayabilityNoteInput; index: number }>;
  }> = [];

  for (const item of indexed) {
    const lastGroup = groups[groups.length - 1];
    if (
      lastGroup &&
      Math.abs(item.note.startTimeSec - lastGroup.startTimeSec) <= chordWindowSec
    ) {
      lastGroup.items.push(item);
    } else {
      groups.push({
        startTimeSec: item.note.startTimeSec,
        items: [item],
      });
    }
  }

  // Build candidate states for each group
  const stateLayers: GroupState[][] = groups.map((group) => {
    const perNoteCandidates = group.items.map((item) =>
      getCandidatesForSingleNote(
        item.note,
        item.index,
        tuning,
        capo,
        minFret,
        maxFret,
        allowedStringsSet,
      ),
    );
    if (perNoteCandidates.length === 1) {
      return buildStatesForSingleNote(perNoteCandidates[0]!, weights, maxFret);
    }
    return buildStatesForChordGroup(perNoteCandidates, weights);
  });

  // Viterbi DP forward pass
  const dpCosts: number[][] = [];
  const backpointers: number[][] = [];
  const stepTransitionCosts: number[][] = [];

  // Initialize layer 0
  const layer0 = stateLayers[0]!;
  const preferredAnchor = options.preferredAnchorFret;
  const costs0: number[] = layer0.map((state) => {
    let initBias = 0;
    if (preferredAnchor !== undefined) {
      initBias = Math.abs(state.anchorFret - preferredAnchor) * 0.4;
    } else {
      // Gentle comfort bias around frets 3..10 (avoid unnecessary open vs fret-17 tie)
      initBias = Math.abs(state.anchorFret - 5) * weights.initialPositionBias;
    }
    return state.internalCost + initBias;
  });
  dpCosts.push(costs0);
  backpointers.push(layer0.map(() => -1));
  stepTransitionCosts.push(layer0.map(() => 0));

  for (let g = 1; g < stateLayers.length; g += 1) {
    const prevLayer = stateLayers[g - 1]!;
    const currLayer = stateLayers[g]!;
    const prevDp = dpCosts[g - 1]!;
    const timeDeltaSec = Math.max(
      0.01,
      groups[g]!.startTimeSec - groups[g - 1]!.startTimeSec,
    );

    const currDp = new Array<number>(currLayer.length).fill(Infinity);
    const currBack = new Array<number>(currLayer.length).fill(0);
    const currTrans = new Array<number>(currLayer.length).fill(0);

    for (let j = 0; j < currLayer.length; j += 1) {
      const currState = currLayer[j]!;
      let bestCost = Infinity;
      let bestPrevIdx = 0;
      let bestTransCost = 0;

      for (let i = 0; i < prevLayer.length; i += 1) {
        const trans = computeTransitionCost(
          prevLayer[i]!,
          currState,
          timeDeltaSec,
          weights,
        );
        const total = prevDp[i]! + trans + currState.internalCost;
        if (total < bestCost) {
          bestCost = total;
          bestPrevIdx = i;
          bestTransCost = trans;
        }
      }

      currDp[j] = bestCost;
      currBack[j] = bestPrevIdx;
      currTrans[j] = bestTransCost;
    }

    dpCosts.push(currDp);
    backpointers.push(currBack);
    stepTransitionCosts.push(currTrans);
  }

  // Backtrack optimal path
  const lastLayerCosts = dpCosts[dpCosts.length - 1]!;
  let bestFinalIdx = 0;
  let bestFinalCost = Infinity;
  for (let i = 0; i < lastLayerCosts.length; i += 1) {
    if (lastLayerCosts[i]! < bestFinalCost) {
      bestFinalCost = lastLayerCosts[i]!;
      bestFinalIdx = i;
    }
  }

  const chosenStateIndices = new Array<number>(stateLayers.length);
  let cursor = bestFinalIdx;
  for (let g = stateLayers.length - 1; g >= 0; g -= 1) {
    chosenStateIndices[g] = cursor;
    cursor = backpointers[g]![cursor]!;
  }

  // Assemble SolvedNotePosition entries with fingerings & confidence tags
  const assignmentsByInputIndex = new Array<SolvedNotePosition>(notes.length);
  let positionShiftCount = 0;
  let prevAnchor: number | null = null;
  let prevRightHand: RightFinger = "up";
  const frettedFrets: number[] = [];
  let anchorSum = 0;

  for (let g = 0; g < stateLayers.length; g += 1) {
    const stateIdx = chosenStateIndices[g]!;
    const state = stateLayers[g]![stateIdx]!;
    const transCost = stepTransitionCosts[g]![stateIdx]!;

    if (prevAnchor !== null && Math.abs(state.anchorFret - prevAnchor) >= 2) {
      positionShiftCount += 1;
    }
    prevAnchor = state.anchorFret;
    anchorSum += state.anchorFret;

    for (const p of state.placements) {
      const originalNote = notes[p.inputIndex]!;
      const rawConf = originalNote.confidence ?? 0.85;
      if (p.fret > 0) frettedFrets.push(p.fret);

      const leftFinger = estimateLeftHandFinger(p.fret, state.anchorFret);
      const isLegato =
        originalNote.articulationHint === "hammer_on" ||
        originalNote.articulationHint === "pull_off";

      let rightFinger: RightFinger | undefined;
      if (!isLegato) {
        if (state.placements.length > 1) {
          rightFinger = "down";
        } else {
          rightFinger = prevRightHand === "down" ? "up" : "down";
          prevRightHand = rightFinger;
        }
      }

      // Determine confidence & fingeringSource ("inferred" vs "uncertain")
      let adjustedConfidence = rawConf;
      if (p.wasOctaveFolded) {
        adjustedConfidence = Math.min(adjustedConfidence, 0.55);
      }
      if (transCost > 8.5 || state.isStretched) {
        adjustedConfidence = Math.max(0.35, adjustedConfidence - 0.12);
      }
      adjustedConfidence = Number(
        Math.max(0.1, Math.min(0.99, adjustedConfidence)).toFixed(3),
      );

      const isUncertain =
        adjustedConfidence < uncertainThreshold ||
        p.wasOctaveFolded ||
        transCost > 10;

      assignmentsByInputIndex[p.inputIndex] = {
        inputIndex: p.inputIndex,
        string: p.string,
        fret: p.fret,
        midiPitch: p.midiPitch,
        anchorFret: state.anchorFret,
        ...(leftFinger !== undefined ? { leftFinger } : {}),
        ...(rightFinger !== undefined ? { rightFinger } : {}),
        fingeringSource: isUncertain ? "uncertain" : "inferred",
        confidence: adjustedConfidence,
        wasOctaveFolded: p.wasOctaveFolded,
        transitionCost: Number(transCost.toFixed(3)),
      };
    }
  }

  const maxFretSpan =
    frettedFrets.length > 0
      ? Math.max(...frettedFrets) - Math.min(...frettedFrets)
      : 0;

  return {
    assignments: assignmentsByInputIndex,
    totalCost: Number(bestFinalCost.toFixed(3)),
    averageAnchorFret: Number((anchorSum / stateLayers.length).toFixed(2)),
    positionShiftCount,
    maxFretSpan,
    weightsUsed: weights,
  };
}
