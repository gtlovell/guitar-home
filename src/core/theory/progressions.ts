/**
 * Built-in session chord progressions, timeline flattening, and progression validation
 * (M7: LOV-272).
 *
 * Uses the exact `Progression` schema (`bars_json: [{ chords: [{ symbol, beats }] }]`)
 * so both the Phrase Generator and Built-in MIDI/SoundFont Backing Engine consume
 * the exact same data structure.
 */

import type { Progression } from "../schema/entities";
import { parseChordSymbol, type ParsedChord } from "./chords";

export type ImprovStyleId =
  | "fusion_legato"
  | "smooth_jazz"
  | "tight_funk"
  | "singing_rock";

export interface ProgressionRecord extends Progression {
  /** Default tempo in BPM (stored alongside BackingTrack in SQLite). */
  tempo: number;
  /** Time signature (e.g. [4, 4]). */
  timeSignature: [number, number];
  /** Short musical description for the session library. */
  description?: string;
  /** Whether this progression ships built-in (read-only base, can be duplicated/edited). */
  isPreset?: boolean;
}

export interface ProgressionChordSpan {
  index: number;
  barIndex: number; // 0-based
  barNumber: number; // 1-based
  chordIndexInBar: number;
  symbol: string;
  beats: number;
  startBeat: number;
  endBeat: number;
  startTimeSec: number;
  endTimeSec: number;
  parsed: ParsedChord;
}

export interface ProgressionTimeline {
  progressionId: string;
  tempoBpm: number;
  beatsPerBar: number;
  totalBars: number;
  totalBeats: number;
  totalDurationSec: number;
  spans: ProgressionChordSpan[];
}

/**
 * Six built-in session progressions required by LOV-272:
 * 1. 12-bar classic blues
 * 2. 12-bar minor blues
 * 3. Jazz II-V-I turnaround
 * 4. Urban neo-soul
 * 5. Pop canon
 * 6. 2-chord funk jam
 */
export const PRESET_PROGRESSIONS: readonly ProgressionRecord[] = [
  {
    id: "preset-2-chord-funk-jam",
    name: "2-Chord Funk Jam",
    key: "D Dorian",
    style: "tight_funk",
    tempo: 106,
    timeSignature: [4, 4],
    isPreset: true,
    description:
      "Classic Dorian i9–IV13 pocket vamp built for tight 16th-note funk phrasing and palm-muted syncopation.",
    bars_json: [
      { chords: [{ symbol: "Dm9", beats: 4 }] },
      { chords: [{ symbol: "Dm9", beats: 4 }] },
      { chords: [{ symbol: "G13", beats: 4 }] },
      { chords: [{ symbol: "G13", beats: 4 }] },
    ],
  },
  {
    id: "preset-jazz-ii-v-i",
    name: "Jazz II-V-I Turnaround",
    key: "C Major",
    style: "smooth_jazz",
    tempo: 118,
    timeSignature: [4, 4],
    isPreset: true,
    description:
      "Modern jazz/fusion ii9–V13b9–Imaj7#11–VI7alt turnaround highlighting guide-tone voice leading and Lydian color.",
    bars_json: [
      { chords: [{ symbol: "Dm9", beats: 4 }] },
      { chords: [{ symbol: "G13b9", beats: 4 }] },
      { chords: [{ symbol: "Cmaj7#11", beats: 4 }] },
      { chords: [{ symbol: "A7alt", beats: 4 }] },
      { chords: [{ symbol: "Em9", beats: 2 }, { symbol: "A13b9", beats: 2 }] },
      { chords: [{ symbol: "Dm9", beats: 2 }, { symbol: "G7#11", beats: 2 }] },
      { chords: [{ symbol: "Cmaj9", beats: 4 }] },
      { chords: [{ symbol: "Dm9", beats: 2 }, { symbol: "G13", beats: 2 }] },
    ],
  },
  {
    id: "preset-12-bar-blues",
    name: "12-Bar Classic Blues",
    key: "A Blues",
    style: "singing_rock",
    tempo: 96,
    timeSignature: [4, 4],
    isPreset: true,
    description:
      "Quick-change 12-bar dominant blues in A with singing bends, major/minor 3rd tension, and V7#9 turnaround.",
    bars_json: [
      { chords: [{ symbol: "A7", beats: 4 }] },
      { chords: [{ symbol: "D9", beats: 4 }] },
      { chords: [{ symbol: "A7", beats: 4 }] },
      { chords: [{ symbol: "A13", beats: 4 }] },
      { chords: [{ symbol: "D9", beats: 4 }] },
      { chords: [{ symbol: "D9", beats: 4 }] },
      { chords: [{ symbol: "A7", beats: 4 }] },
      { chords: [{ symbol: "A7", beats: 4 }] },
      { chords: [{ symbol: "E9", beats: 4 }] },
      { chords: [{ symbol: "D9", beats: 4 }] },
      { chords: [{ symbol: "A7", beats: 2 }, { symbol: "D9", beats: 2 }] },
      { chords: [{ symbol: "A7", beats: 2 }, { symbol: "E7#9", beats: 2 }] },
    ],
  },
  {
    id: "preset-12-bar-minor-blues",
    name: "12-Bar Minor Blues",
    key: "C Minor",
    style: "singing_rock",
    tempo: 88,
    timeSignature: [4, 4],
    isPreset: true,
    description:
      "Expressive C minor blues with lush m9 voicings and bVI13–V7alt turnaround for melodic bends and fusion legato.",
    bars_json: [
      { chords: [{ symbol: "Cm9", beats: 4 }] },
      { chords: [{ symbol: "Cm9", beats: 4 }] },
      { chords: [{ symbol: "Cm9", beats: 4 }] },
      { chords: [{ symbol: "Cm9", beats: 4 }] },
      { chords: [{ symbol: "Fm9", beats: 4 }] },
      { chords: [{ symbol: "Fm9", beats: 4 }] },
      { chords: [{ symbol: "Cm9", beats: 4 }] },
      { chords: [{ symbol: "Cm9", beats: 4 }] },
      { chords: [{ symbol: "Ab13", beats: 4 }] },
      { chords: [{ symbol: "G7alt", beats: 4 }] },
      { chords: [{ symbol: "Cm9", beats: 2 }, { symbol: "Ab13", beats: 2 }] },
      { chords: [{ symbol: "Dm7b5", beats: 2 }, { symbol: "G7b9", beats: 2 }] },
    ],
  },
  {
    id: "preset-urban-neo-soul",
    name: "Urban Neo-Soul",
    key: "C Minor",
    style: "fusion_legato",
    tempo: 86,
    timeSignature: [4, 4],
    isPreset: true,
    description:
      "Pocket-heavy neo-soul progression blending extended m9/m11 voicings, Lydian maj7#11, slash inversions, and sus dominants.",
    bars_json: [
      { chords: [{ symbol: "Cm9", beats: 4 }] },
      { chords: [{ symbol: "Fm11", beats: 4 }] },
      { chords: [{ symbol: "Abmaj7#11", beats: 4 }] },
      { chords: [{ symbol: "G7sus4", beats: 2 }, { symbol: "G7#9", beats: 2 }] },
      { chords: [{ symbol: "Cm9", beats: 2 }, { symbol: "Eb/G", beats: 2 }] },
      { chords: [{ symbol: "Fm9", beats: 4 }] },
      { chords: [{ symbol: "Bb13sus4", beats: 4 }] },
      { chords: [{ symbol: "Abmaj9", beats: 2 }, { symbol: "G7alt", beats: 2 }] },
    ],
  },
  {
    id: "preset-pop-canon",
    name: "Pop Canon",
    key: "G Major",
    style: "singing_rock",
    tempo: 102,
    timeSignature: [4, 4],
    isPreset: true,
    description:
      "Descending bass-line pop/rock canon with slash inversions (D/F#, G/B) and soaring melodic chord-tone targets.",
    bars_json: [
      { chords: [{ symbol: "Gmaj7", beats: 4 }] },
      { chords: [{ symbol: "D/F#", beats: 4 }] },
      { chords: [{ symbol: "Em9", beats: 4 }] },
      { chords: [{ symbol: "Bm7", beats: 4 }] },
      { chords: [{ symbol: "Cmaj9", beats: 4 }] },
      { chords: [{ symbol: "G/B", beats: 4 }] },
      { chords: [{ symbol: "Am9", beats: 4 }] },
      { chords: [{ symbol: "D13sus4", beats: 4 }] },
    ],
  },
] as const;

export function getPresetProgressionById(id: string): ProgressionRecord | null {
  return PRESET_PROGRESSIONS.find((p) => p.id === id) ?? null;
}

/**
 * Flatten a Progression's `bars_json` into an authoritative beat- and second-indexed
 * chord timeline shared by the Phrase Generator, Fretboard Heatmap, and MIDI Backing Engine.
 */
export function flattenProgressionTimeline(
  progression: Pick<Progression, "id" | "bars_json">,
  tempoBpm = 108,
  beatsPerBar = 4,
): ProgressionTimeline {
  const safeTempo = Math.max(30, Math.min(300, tempoBpm));
  const secPerBeat = 60 / safeTempo;
  const spans: ProgressionChordSpan[] = [];
  let cursorBeat = 0;
  let spanIdx = 0;

  progression.bars_json.forEach((bar, barIndex) => {
    const barChords = bar.chords;
    const rawBarSum = barChords.reduce((acc, c) => acc + c.beats, 0);
    const scale = rawBarSum > 0 ? beatsPerBar / rawBarSum : 1;

    barChords.forEach((chord, chordIndexInBar) => {
      const normalizedBeats = Number((chord.beats * scale).toFixed(4));
      const startBeat = Number(cursorBeat.toFixed(4));
      const endBeat = Number((cursorBeat + normalizedBeats).toFixed(4));
      const parsed = parseChordSymbol(chord.symbol);

      spans.push({
        index: spanIdx,
        barIndex,
        barNumber: barIndex + 1,
        chordIndexInBar,
        symbol: chord.symbol.trim(),
        beats: normalizedBeats,
        startBeat,
        endBeat,
        startTimeSec: Number((startBeat * secPerBeat).toFixed(4)),
        endTimeSec: Number((endBeat * secPerBeat).toFixed(4)),
        parsed,
      });

      cursorBeat = endBeat;
      spanIdx += 1;
    });
  });

  const totalBars = progression.bars_json.length;
  const totalBeats = Number(cursorBeat.toFixed(4));
  const totalDurationSec = Number((totalBeats * secPerBeat).toFixed(4));

  return {
    progressionId: progression.id,
    tempoBpm: safeTempo,
    beatsPerBar,
    totalBars,
    totalBeats,
    totalDurationSec,
    spans,
  };
}

/**
 * Resolve the active chord span at a given musical beat (wraps modulo totalBeats when looping).
 */
export function getChordSpanAtBeat(
  timeline: ProgressionTimeline,
  beat: number,
  wrap = true,
): ProgressionChordSpan | null {
  if (timeline.spans.length === 0 || timeline.totalBeats <= 0) return null;
  const queryBeat = wrap
    ? ((beat % timeline.totalBeats) + timeline.totalBeats) % timeline.totalBeats
    : Math.max(0, Math.min(timeline.totalBeats - 1e-4, beat));

  for (const span of timeline.spans) {
    if (queryBeat >= span.startBeat - 1e-4 && queryBeat < span.endBeat - 1e-4) {
      return span;
    }
  }
  return timeline.spans[timeline.spans.length - 1] ?? null;
}

/**
 * Resolve the active chord span at a given playback timestamp in seconds.
 */
export function getChordSpanAtTime(
  timeline: ProgressionTimeline,
  timeSec: number,
  wrap = true,
): ProgressionChordSpan | null {
  const beat = (Math.max(0, timeSec) * timeline.tempoBpm) / 60;
  return getChordSpanAtBeat(timeline, beat, wrap);
}

/**
 * Validate every chord symbol inside a Progression's `bars_json`.
 */
export function validateProgressionBars(
  bars: Progression["bars_json"],
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(bars) || bars.length === 0) {
    return { valid: false, errors: ["Progression must have at least 1 bar."] };
  }

  bars.forEach((bar, barIdx) => {
    if (!bar.chords || bar.chords.length === 0) {
      errors.push(`Bar ${barIdx + 1} must contain at least 1 chord.`);
      return;
    }
    bar.chords.forEach((c, cIdx) => {
      if (!Number.isFinite(c.beats) || c.beats <= 0) {
        errors.push(`Bar ${barIdx + 1}, chord ${cIdx + 1}: beats must be positive.`);
      }
      try {
        parseChordSymbol(c.symbol);
      } catch (err) {
        errors.push(
          `Bar ${barIdx + 1}, chord ${cIdx + 1} ("${c.symbol}"): ${
            err instanceof Error ? err.message : "invalid chord symbol"
          }`,
        );
      }
    });
  });

  return { valid: errors.length === 0, errors };
}
