import {
  MAX_FRET,
  MIN_FRET,
  STANDARD_GUITAR_TUNING,
  midiToNoteName,
  stringFretToMidi,
} from "../music/constants";
import type {
  LessonDocument,
  LessonNote,
  LessonSection,
  PracticeCue,
} from "../schema/lesson";
import { timeSecondsToBeat } from "./tempo-sync";

export interface TuningPreset {
  id: string;
  label: string;
  tuning: readonly number[];
}

export const GUITAR_TUNING_PRESETS: readonly TuningPreset[] = [
  { id: "standard", label: "6-Str Standard (E A D G B e)", tuning: [40, 45, 50, 55, 59, 64] },
  { id: "drop-d", label: "6-Str Drop D (D A D G B e)", tuning: [38, 45, 50, 55, 59, 64] },
  { id: "eb-standard", label: "6-Str Eb Standard (Eb Ab Db Gb Bb eb)", tuning: [39, 44, 49, 54, 58, 63] },
  { id: "d-standard", label: "6-Str D Standard (D G C F A d)", tuning: [38, 43, 48, 53, 57, 62] },
  { id: "dadgad", label: "6-Str DADGAD (D A D G A d)", tuning: [38, 45, 50, 55, 57, 62] },
  { id: "bass-4", label: "4-Str Bass Standard (E A D G)", tuning: [28, 33, 38, 43] },
  { id: "bass-5", label: "5-Str Bass Standard (B E A D G)", tuning: [23, 28, 33, 38, 43] },
  { id: "guitar-7", label: "7-Str Standard (B E A D G B e)", tuning: [35, 40, 45, 50, 55, 59, 64] },
  { id: "guitar-8", label: "8-Str Standard (F# B E A D G B e)", tuning: [30, 35, 40, 45, 50, 55, 59, 64] },
] as const;

export interface FretPositionCandidate {
  string: number; // 1 = highest string, N = lowest string
  fret: number;
  midiPitch: number;
}

export interface LivePitchFretMatch extends FretPositionCandidate {
  centsDeviation: number;
  noteName: string;
  isPreferred: boolean;
}

export interface LessonPlaybackSnapshot {
  currentTime: number;
  currentBeat: number;
  currentBar: number;
  beatInBar: number;
  activeNotes: LessonNote[];
  upcomingNotes: LessonNote[];
  activeSection: LessonSection | null;
  activeCue: PracticeCue | null;
}

/**
 * Computes realistic tapered electric-guitar fret wire X positions normalized to [0..1]
 * using the standard 12th-root-of-2 rule (slightly softened so high frets 19-24 stay readable).
 */
export function computeFretWireNormalizedX(
  startFret = 0,
  endFret = MAX_FRET,
): Map<number, number> {
  const safeStart = Math.max(MIN_FRET, Math.min(MAX_FRET - 1, Math.floor(startFret)));
  const safeEnd = Math.max(safeStart + 1, Math.min(MAX_FRET, Math.floor(endFret)));

  // Blend 45% equal-temperament scale taper + 55% uniform so fret 24 stays spacious enough for finger badges
  const rawPos = (fret: number): number => {
    const scalePos = 1 - Math.pow(2, -fret / 12);
    const linearPos = fret / MAX_FRET;
    return 0.45 * scalePos + 0.55 * linearPos;
  };

  const minRaw = rawPos(safeStart);
  const maxRaw = rawPos(safeEnd);
  const span = Math.max(1e-6, maxRaw - minRaw);

  const map = new Map<number, number>();
  for (let f = safeStart; f <= safeEnd; f += 1) {
    map.set(f, (rawPos(f) - minRaw) / span);
  }
  return map;
}

/**
 * Returns every valid { string, fret } position on the neck that produces `midiPitch`
 * given a tuning (low-to-high MIDI pitches) and capo fret.
 */
export function findFretPositionsForMidi(
  midiPitch: number,
  tuning: readonly number[] = STANDARD_GUITAR_TUNING,
  capo = 0,
  minFret = MIN_FRET,
  maxFret = MAX_FRET,
): FretPositionCandidate[] {
  const roundedMidi = Math.round(midiPitch);
  const results: FretPositionCandidate[] = [];
  const stringCount = tuning.length;

  for (let str = 1; str <= stringCount; str += 1) {
    const openMidi = stringFretToMidi(str, 0, tuning, capo);
    const fret = roundedMidi - openMidi;
    if (fret >= minFret && fret <= maxFret) {
      results.push({
        string: str,
        fret,
        midiPitch: roundedMidi,
      });
    }
  }
  return results;
}

/**
 * Resolves the best fretboard position(s) for a live detected DI pitch (`midiFloat`).
 * When a reference active/upcoming note position is provided, highlights the closest
 * matching neck position as primary so the guitarist sees live intonation right on the target fret.
 */
export function mapLivePitchToFretboard(
  midiFloat: number,
  centsDeviation: number,
  tuning: readonly number[] = STANDARD_GUITAR_TUNING,
  capo = 0,
  referencePosition?: { string: number; fret: number } | null,
): LivePitchFretMatch[] {
  if (!Number.isFinite(midiFloat)) return [];
  const roundedMidi = Math.round(midiFloat);
  const candidates = findFretPositionsForMidi(roundedMidi, tuning, capo);
  if (candidates.length === 0) return [];

  let bestIndex = 0;
  let bestDist = Infinity;

  candidates.forEach((cand, idx) => {
    const dist = referencePosition
      ? Math.abs(cand.fret - referencePosition.fret) +
        Math.abs(cand.string - referencePosition.string) * 2.2
      : Math.abs(cand.fret - 7) + Math.abs(cand.string - 3) * 1.5;
    if (dist < bestDist) {
      bestDist = dist;
      bestIndex = idx;
    }
  });

  const noteName = midiToNoteName(roundedMidi);
  return candidates.map((cand, idx) => ({
    ...cand,
    centsDeviation,
    noteName,
    isPreferred: idx === bestIndex,
  }));
}

/**
 * Computes the active and upcoming notes, bar/beat coordinates, and active section/cue
 * for a lesson at any authoritative Web Audio playback timestamp `currentTimeSeconds`.
 */
export function getLessonPlaybackSnapshot(
  lesson: LessonDocument,
  currentTimeSeconds: number,
  lookaheadBeats = 2,
): LessonPlaybackSnapshot {
  const safeTime = Math.max(0, currentTimeSeconds);
  const beatsPerBar = Math.max(1, lesson.tempoMap.timeSignature[0] || 4);
  const currentBeat = timeSecondsToBeat(safeTime, lesson.tempoMap);
  const currentBar = Math.floor(currentBeat / beatsPerBar) + 1;
  const beatInBar = (currentBeat % beatsPerBar) + 1;

  const activeNotes: LessonNote[] = [];
  const upcomingNotes: LessonNote[] = [];

  for (const note of lesson.notes) {
    const noteStart = note.startBeat;
    const noteEnd = note.startBeat + Math.max(0.125, note.durationBeats);
    if (currentBeat >= noteStart - 0.04 && currentBeat < noteEnd) {
      activeNotes.push(note);
    } else if (
      noteStart > currentBeat &&
      noteStart <= currentBeat + Math.max(0.25, lookaheadBeats)
    ) {
      upcomingNotes.push(note);
    }
  }

  let activeSection: LessonSection | null = null;
  for (const sec of lesson.sections) {
    if (safeTime >= sec.startTime - 0.02 && safeTime <= sec.endTime + 0.02) {
      activeSection = sec;
      break;
    }
  }

  let activeCue: PracticeCue | null = null;
  for (const cue of lesson.cues) {
    if (cue.time <= safeTime + 0.15) {
      if (!activeCue || cue.time >= activeCue.time) {
        activeCue = cue;
      }
    }
  }

  return {
    currentTime: safeTime,
    currentBeat,
    currentBar,
    beatInBar,
    activeNotes,
    upcomingNotes,
    activeSection,
    activeCue,
  };
}

/**
 * Formats string labels (high-to-low, string 1 -> string N) from a tuning array,
 * reflecting any applied capo if requested.
 */
export function getTuningStringLabels(
  tuning: readonly number[] = STANDARD_GUITAR_TUNING,
  capo = 0,
): string[] {
  const stringCount = tuning.length;
  const labels: string[] = [];
  for (let str = 1; str <= stringCount; str += 1) {
    const midi = stringFretToMidi(str, 0, tuning, capo);
    const full = midiToNoteName(midi);
    // Strip octave for concise nut label, using lowercase 'e' for highest E4
    const pitchClass = full.replace(/-?\d+$/, "");
    labels.push(str === 1 && pitchClass === "E" ? "e" : pitchClass);
  }
  return labels;
}
