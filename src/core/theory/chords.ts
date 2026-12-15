/**
 * Pure TypeScript fusion chord-symbol parser, chord-tone resolver, and scale/mode mapper
 * (M7: LOV-272).
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

export const PITCH_CLASS_NAMES_SHARP = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

export const PITCH_CLASS_NAMES_FLAT = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
] as const;

const NOTE_LETTER_TO_PC: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

export type ChordQuality =
  | "major"
  | "minor"
  | "dominant"
  | "altered_dominant"
  | "half_diminished"
  | "diminished"
  | "augmented"
  | "suspended"
  | "power";

export type ChordToneRole =
  | "root"
  | "third"
  | "fifth"
  | "seventh"
  | "extension"
  | "bass";

export type ScaleId =
  | "ionian"
  | "dorian"
  | "phrygian"
  | "lydian"
  | "mixolydian"
  | "aeolian"
  | "locrian"
  | "locrian_nat2"
  | "lydian_dominant"
  | "altered"
  | "phrygian_dominant"
  | "melodic_minor"
  | "harmonic_minor"
  | "diminished_hw"
  | "diminished_wh"
  | "whole_tone"
  | "major_pentatonic"
  | "minor_pentatonic"
  | "blues";

export interface ScaleDefinition {
  id: ScaleId;
  name: string;
  intervals: readonly number[];
  pentatonicIntervals: readonly number[];
  /** Relative blue-note semitone offset from root (typically 6 = b5, or 3 = b3 for major blues). */
  blueNoteInterval: number;
}

export const SCALE_DEFINITIONS: Record<ScaleId, ScaleDefinition> = {
  ionian: {
    id: "ionian",
    name: "Ionian (Major)",
    intervals: [0, 2, 4, 5, 7, 9, 11],
    pentatonicIntervals: [0, 2, 4, 7, 9],
    blueNoteInterval: 3,
  },
  dorian: {
    id: "dorian",
    name: "Dorian",
    intervals: [0, 2, 3, 5, 7, 9, 10],
    pentatonicIntervals: [0, 3, 5, 7, 10],
    blueNoteInterval: 6,
  },
  phrygian: {
    id: "phrygian",
    name: "Phrygian",
    intervals: [0, 1, 3, 5, 7, 8, 10],
    pentatonicIntervals: [0, 3, 5, 7, 10],
    blueNoteInterval: 6,
  },
  lydian: {
    id: "lydian",
    name: "Lydian",
    intervals: [0, 2, 4, 6, 7, 9, 11],
    pentatonicIntervals: [0, 2, 4, 7, 9],
    blueNoteInterval: 6,
  },
  mixolydian: {
    id: "mixolydian",
    name: "Mixolydian",
    intervals: [0, 2, 4, 5, 7, 9, 10],
    pentatonicIntervals: [0, 2, 4, 7, 9],
    blueNoteInterval: 6,
  },
  aeolian: {
    id: "aeolian",
    name: "Aeolian (Natural Minor)",
    intervals: [0, 2, 3, 5, 7, 8, 10],
    pentatonicIntervals: [0, 3, 5, 7, 10],
    blueNoteInterval: 6,
  },
  locrian: {
    id: "locrian",
    name: "Locrian",
    intervals: [0, 1, 3, 5, 6, 8, 10],
    pentatonicIntervals: [0, 3, 5, 6, 10],
    blueNoteInterval: 6,
  },
  locrian_nat2: {
    id: "locrian_nat2",
    name: "Locrian ♮2",
    intervals: [0, 2, 3, 5, 6, 8, 10],
    pentatonicIntervals: [0, 3, 5, 6, 10],
    blueNoteInterval: 6,
  },
  lydian_dominant: {
    id: "lydian_dominant",
    name: "Lydian Dominant",
    intervals: [0, 2, 4, 6, 7, 9, 10],
    pentatonicIntervals: [0, 2, 4, 7, 9],
    blueNoteInterval: 6,
  },
  altered: {
    id: "altered",
    name: "Altered (Super Locrian)",
    intervals: [0, 1, 3, 4, 6, 8, 10],
    pentatonicIntervals: [0, 3, 6, 8, 10],
    blueNoteInterval: 6,
  },
  phrygian_dominant: {
    id: "phrygian_dominant",
    name: "Phrygian Dominant",
    intervals: [0, 1, 4, 5, 7, 8, 10],
    pentatonicIntervals: [0, 4, 5, 7, 10],
    blueNoteInterval: 6,
  },
  melodic_minor: {
    id: "melodic_minor",
    name: "Melodic Minor",
    intervals: [0, 2, 3, 5, 7, 9, 11],
    pentatonicIntervals: [0, 2, 3, 7, 9],
    blueNoteInterval: 6,
  },
  harmonic_minor: {
    id: "harmonic_minor",
    name: "Harmonic Minor",
    intervals: [0, 2, 3, 5, 7, 8, 11],
    pentatonicIntervals: [0, 3, 5, 7, 8],
    blueNoteInterval: 6,
  },
  diminished_hw: {
    id: "diminished_hw",
    name: "Half-Whole Diminished",
    intervals: [0, 1, 3, 4, 6, 7, 9, 10],
    pentatonicIntervals: [0, 3, 6, 9, 10],
    blueNoteInterval: 6,
  },
  diminished_wh: {
    id: "diminished_wh",
    name: "Whole-Half Diminished",
    intervals: [0, 2, 3, 5, 6, 8, 9, 11],
    pentatonicIntervals: [0, 3, 6, 9, 11],
    blueNoteInterval: 6,
  },
  whole_tone: {
    id: "whole_tone",
    name: "Whole Tone",
    intervals: [0, 2, 4, 6, 8, 10],
    pentatonicIntervals: [0, 2, 4, 8, 10],
    blueNoteInterval: 6,
  },
  major_pentatonic: {
    id: "major_pentatonic",
    name: "Major Pentatonic",
    intervals: [0, 2, 4, 7, 9],
    pentatonicIntervals: [0, 2, 4, 7, 9],
    blueNoteInterval: 3,
  },
  minor_pentatonic: {
    id: "minor_pentatonic",
    name: "Minor Pentatonic",
    intervals: [0, 3, 5, 7, 10],
    pentatonicIntervals: [0, 3, 5, 7, 10],
    blueNoteInterval: 6,
  },
  blues: {
    id: "blues",
    name: "Minor Blues",
    intervals: [0, 3, 5, 6, 7, 10],
    pentatonicIntervals: [0, 3, 5, 7, 10],
    blueNoteInterval: 6,
  },
};

export interface ChordDegreeInterval {
  semitones: number;
  pitchClass: number;
  degreeLabel: string;
  role: ChordToneRole;
}

export interface ScaleSuggestion {
  id: ScaleId;
  name: string;
  rootPitchClass: number;
  pitchClasses: number[];
  pentatonicPitchClasses: number[];
  blueNotePitchClass: number;
  reason: string;
}

export interface ParsedChord {
  /** Original input string (trimmed). */
  symbol: string;
  /** Root note spelling (e.g., "D", "F#", "Bb"). */
  root: string;
  /** Root pitch class 0..11 (C=0 .. B=11). */
  rootPitchClass: number;
  /** Optional slash-bass spelling (e.g., "F#" in "D/F#"). */
  bass: string | null;
  /** Bass pitch class (equals rootPitchClass when not a slash chord). */
  bassPitchClass: number;
  /** Canonical harmonic quality bucket. */
  quality: ChordQuality;
  /** Detailed chord intervals (root, 3rd/sus, 5th, 7th, extensions). */
  degrees: ChordDegreeInterval[];
  /** Core chord tone pitch classes (R, 3rd/sus, 5th, 7th/6th). */
  chordTonePitchClasses: number[];
  /** Color extension pitch classes (9, b9, #9, 11, #11, 13, b13). */
  extensionPitchClasses: number[];
  /** All pitch classes present in the chord (including slash bass). */
  allPitchClasses: number[];
  /** Lookup map from pitchClass (0..11) to its primary chord role & degree label. */
  toneRoleMap: Record<number, { role: ChordToneRole; degreeLabel: string }>;
  /** Ranked compatible scales/modes for improvising over this chord. */
  compatibleScales: ScaleSuggestion[];
  /** Whether the chord contains altered dominant tensions (b9, #9, b5, #5, b13, alt). */
  isAltered: boolean;
  /** Whether the chord is a slash chord with a distinct bass note. */
  isSlashChord: boolean;
}

export function mod12(n: number): number {
  return ((n % 12) + 12) % 12;
}

export function pitchClassToName(pc: number, preferFlats = false): string {
  const idx = mod12(pc);
  return preferFlats
    ? PITCH_CLASS_NAMES_FLAT[idx]!
    : PITCH_CLASS_NAMES_SHARP[idx]!;
}

/**
 * Parse a note name (e.g. "C", "F#", "Bb", "E♭", "G♯") into a pitch class (0..11).
 */
export function parseNoteNameToPitchClass(note: string): number | null {
  const cleaned = note
    .trim()
    .replace(/♭/g, "b")
    .replace(/♯/g, "#");
  const match = /^([A-Ga-g])(bb|##|b|#)?$/.exec(cleaned);
  if (!match) return null;
  const base = NOTE_LETTER_TO_PC[match[1]!.toUpperCase()];
  if (base === undefined) return null;
  const acc = match[2] ?? "";
  let delta = 0;
  if (acc === "#") delta = 1;
  else if (acc === "b") delta = -1;
  else if (acc === "##") delta = 2;
  else if (acc === "bb") delta = -2;
  return mod12(base + delta);
}

/**
 * Resolve pitch classes (0..11) for a scale rooted on `rootPitchClass`.
 */
export function resolveScalePitchClasses(
  rootPitchClass: number,
  scaleId: ScaleId,
): number[] {
  const def = SCALE_DEFINITIONS[scaleId];
  return def.intervals.map((iv) => mod12(rootPitchClass + iv));
}

function makeScaleSuggestion(
  rootPitchClass: number,
  scaleId: ScaleId,
  reason: string,
): ScaleSuggestion {
  const def = SCALE_DEFINITIONS[scaleId];
  return {
    id: scaleId,
    name: def.name,
    rootPitchClass,
    pitchClasses: def.intervals.map((iv) => mod12(rootPitchClass + iv)),
    pentatonicPitchClasses: def.pentatonicIntervals.map((iv) =>
      mod12(rootPitchClass + iv),
    ),
    blueNotePitchClass: mod12(rootPitchClass + def.blueNoteInterval),
    reason,
  };
}

function normalizeChordInput(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, "")
    .replace(/♭/g, "b")
    .replace(/♯/g, "#")
    .replace(/Δ/g, "maj")
    .replace(/△/g, "maj")
    .replace(/ø7?/g, "m7b5")
    .replace(/Ø7?/g, "m7b5")
    .replace(/°/g, "dim")
    .replace(/º/g, "dim");
}

/**
 * Parse any standard, jazz, funk, neo-soul, or fusion chord symbol (including
 * `maj7#11`, `m9`, `13`, `sus`, slash chords, and altered dominants) into
 * resolved chord tones, extensions, and ranked compatible scales/modes.
 */
export function parseChordSymbol(rawSymbol: string): ParsedChord {
  const original = rawSymbol.trim();
  if (!original) {
    throw new Error("Chord symbol cannot be empty");
  }

  const normalized = normalizeChordInput(original);

  // Split optional slash bass (careful not to confuse "6/9" with a slash bass!)
  let chordBody = normalized;
  let bassText: string | null = null;
  let bassPitchClass: number | null = null;

  const slashIdx = normalized.lastIndexOf("/");
  if (slashIdx > 0) {
    const candidateBass = normalized.slice(slashIdx + 1);
    const parsedBass = parseNoteNameToPitchClass(candidateBass);
    if (parsedBass !== null) {
      bassText =
        candidateBass[0]!.toUpperCase() + candidateBass.slice(1);
      bassPitchClass = parsedBass;
      chordBody = normalized.slice(0, slashIdx);
    }
  }

  // Extract root note
  const rootMatch = /^([A-Ga-g])(b|#)?(.*)$/.exec(chordBody);
  if (!rootMatch) {
    throw new Error(`Invalid chord symbol: "${rawSymbol}"`);
  }

  const rootLetter = rootMatch[1]!.toUpperCase();
  const rootAcc = rootMatch[2] ?? "";
  const root = `${rootLetter}${rootAcc}`;
  const rootPitchClass = parseNoteNameToPitchClass(root);
  if (rootPitchClass === null) {
    throw new Error(`Invalid chord root in "${rawSymbol}"`);
  }

  const suffix = rootMatch[3] ?? "";

  // Validate unknown junk characters early
  if (/[^A-Za-z0-9#b+\-(),/]/.test(suffix)) {
    throw new Error(`Unsupported token in chord symbol: "${rawSymbol}"`);
  }

  // Track semitone intervals by role so alterations cleanly override defaults
  let third: { semitones: number; label: string } | null = {
    semitones: 4,
    label: "3",
  };
  let fifth: { semitones: number; label: string } | null = {
    semitones: 7,
    label: "5",
  };
  let seventh: { semitones: number; label: string } | null = null;
  const extensions = new Map<string, { semitones: number; label: string }>();

  let quality: ChordQuality = "major";
  let isAltered = false;
  let hasSharp11 = false;
  let hasNatural13 = false;
  let hasFlat13 = false;
  let hasFlat9 = false;
  let hasSharp9 = false;
  let isMinorMajor = false;

  // Tokenize suffix cleanly into base quality + parenthesized/inline modifiers
  let rest = suffix;

  // Detect minor-major first: m(maj7), min(maj7), mMaj7, mMaj9, -maj7
  const minorMajMatch = /^(?:min|m|-)\(?maj(7|9|11|13)?\)?/i.exec(rest);
  if (minorMajMatch) {
    quality = "minor";
    isMinorMajor = true;
    third = { semitones: 3, label: "b3" };
    seventh = { semitones: 11, label: "7" };
    const extNum = minorMajMatch[1];
    if (extNum === "9" || extNum === "11" || extNum === "13") {
      extensions.set("9", { semitones: 14, label: "9" });
    }
    if (extNum === "11" || extNum === "13") {
      extensions.set("11", { semitones: 17, label: "11" });
    }
    if (extNum === "13") {
      extensions.set("13", { semitones: 21, label: "13" });
      hasNatural13 = true;
    }
    rest = rest.slice(minorMajMatch[0].length);
  } else if (/^5$/.test(rest)) {
    quality = "power";
    third = null;
    rest = "";
  } else if (/^dim7/i.test(rest)) {
    quality = "diminished";
    third = { semitones: 3, label: "b3" };
    fifth = { semitones: 6, label: "b5" };
    seventh = { semitones: 9, label: "bb7" };
    rest = rest.slice(4);
  } else if (/^dim/i.test(rest)) {
    quality = "diminished";
    third = { semitones: 3, label: "b3" };
    fifth = { semitones: 6, label: "b5" };
    rest = rest.slice(3);
  } else if (/^(?:aug|\+)/i.test(rest)) {
    const m = /^(?:aug|\+)/i.exec(rest)!;
    quality = "augmented";
    fifth = { semitones: 8, label: "#5" };
    rest = rest.slice(m[0].length);
  } else if (/^(?:maj|M)(?!in)/.test(rest)) {
    const m = /^(?:maj|M)/.exec(rest)!;
    quality = "major";
    rest = rest.slice(m[0].length);
    // Bare "Cmaj" -> major triad; "Cmaj7/9/11/13" -> major 7th+
    const majNum = /^(7|9|11|13)/.exec(rest);
    if (majNum) {
      seventh = { semitones: 11, label: "7" };
      if (majNum[1] === "9" || majNum[1] === "11" || majNum[1] === "13") {
        extensions.set("9", { semitones: 14, label: "9" });
      }
      if (majNum[1] === "11") {
        extensions.set("11", { semitones: 17, label: "11" });
      }
      if (majNum[1] === "13") {
        extensions.set("13", { semitones: 21, label: "13" });
        hasNatural13 = true;
      }
      rest = rest.slice(majNum[0].length);
    } else if (/^(?:maj|M)$/.test(suffix)) {
      // Plain major triad
    } else if (suffix.startsWith("maj") && rest.startsWith("#11")) {
      // e.g. CΔ#11 -> assume maj7#11
      seventh = { semitones: 11, label: "7" };
    }
  } else if (/^(?:min|m|-)/.test(rest)) {
    const m = /^(?:min|m|-)/.exec(rest)!;
    quality = "minor";
    third = { semitones: 3, label: "b3" };
    rest = rest.slice(m[0].length);
  }

  // Handle "6/9" or "69" or "6"
  const sixNineMatch = /^(6\/9|69)/.exec(rest);
  if (sixNineMatch) {
    extensions.set("6", { semitones: 9, label: "6" });
    extensions.set("9", { semitones: 14, label: "9" });
    hasNatural13 = true;
    rest = rest.slice(sixNineMatch[0].length);
  } else if (/^6(?![0-9])/.test(rest)) {
    extensions.set("6", { semitones: 9, label: "6" });
    hasNatural13 = true;
    rest = rest.slice(1);
  }

  // Handle primary numeric extension (7, 9, 11, 13) if not already consumed by majN
  const numExtMatch = /^(7|9|11|13)/.exec(rest);
  if (numExtMatch) {
    const num = numExtMatch[1]!;
    if (quality === "major") {
      quality = "dominant";
    }
    if (quality === "augmented") {
      // +7 / aug7 is an altered dominant with #5
      quality = "altered_dominant";
      isAltered = true;
    }
    seventh = { semitones: 10, label: "b7" };
    if (num === "9" || num === "11" || num === "13") {
      extensions.set("9", { semitones: 14, label: "9" });
    }
    if (num === "11") {
      extensions.set("11", { semitones: 17, label: "11" });
    }
    if (num === "13") {
      extensions.set("13", { semitones: 21, label: "13" });
      hasNatural13 = true;
    }
    rest = rest.slice(num.length);
  }

  // Handle standalone "2" (e.g. C2 -> add9/sus2 flavor)
  if (/^2$/.test(rest)) {
    extensions.set("9", { semitones: 14, label: "9" });
    rest = "";
  }

  // Parse remaining modifiers: sus4, sus2, sus, alt, add9, add11, add13, b5, #5, b9, #9, #11, b13, 13, 11, 9, maj7, omit/no3/no5
  // Strip outer parentheses and commas for linear modifier scanning
  let modStr = rest.replace(/[(),]/g, "");

  while (modStr.length > 0) {
    let matched = false;

    const patterns: Array<[RegExp, (m: RegExpExecArray) => void]> = [
      [
        /^maj(7|9|13)?/i,
        (m) => {
          seventh = { semitones: 11, label: "7" };
          if (quality === "minor") isMinorMajor = true;
          if (m[1] === "9" || m[1] === "13") {
            extensions.set("9", { semitones: 14, label: "9" });
          }
          if (m[1] === "13") {
            extensions.set("13", { semitones: 21, label: "13" });
            hasNatural13 = true;
          }
        },
      ],
      [
        /^sus(4|2)?/i,
        (m) => {
          const deg = m[1] ?? "4";
          if (deg === "2") {
            third = { semitones: 2, label: "2" };
          } else {
            third = { semitones: 5, label: "4" };
          }
          if (quality === "major") {
            quality = "suspended";
          }
        },
      ],
      [
        /^alt/i,
        () => {
          quality = "altered_dominant";
          isAltered = true;
          seventh = { semitones: 10, label: "b7" };
          fifth = { semitones: 8, label: "#5" };
          extensions.set("b9", { semitones: 13, label: "b9" });
          extensions.set("#9", { semitones: 15, label: "#9" });
          extensions.set("#11", { semitones: 18, label: "#11" });
          extensions.set("b13", { semitones: 20, label: "b13" });
          extensions.delete("9");
          extensions.delete("13");
          hasFlat9 = true;
          hasSharp9 = true;
          hasSharp11 = true;
          hasFlat13 = true;
        },
      ],
      [
        /^add(2|4|6|9|11|13)/i,
        (m) => {
          const n = m[1]!;
          if (n === "2" || n === "9") extensions.set("9", { semitones: 14, label: "9" });
          else if (n === "4" || n === "11") extensions.set("11", { semitones: 17, label: "11" });
          else if (n === "6" || n === "13") {
            extensions.set("13", { semitones: 21, label: "13" });
            hasNatural13 = true;
          }
        },
      ],
      [
        /^b5/i,
        () => {
          fifth = { semitones: 6, label: "b5" };
          if (quality === "minor" && seventh?.semitones === 10) {
            quality = "half_diminished";
          } else if (quality === "dominant") {
            isAltered = true;
          }
        },
      ],
      [
        /^(?:#5|\+5|\+)/i,
        () => {
          fifth = { semitones: 8, label: "#5" };
          if (quality === "dominant") {
            quality = "altered_dominant";
            isAltered = true;
          }
        },
      ],
      [
        /^b9/i,
        () => {
          extensions.delete("9");
          extensions.set("b9", { semitones: 13, label: "b9" });
          hasFlat9 = true;
          if (quality === "dominant") isAltered = true;
        },
      ],
      [
        /^#9/i,
        () => {
          extensions.delete("9");
          extensions.set("#9", { semitones: 15, label: "#9" });
          hasSharp9 = true;
          if (quality === "dominant") isAltered = true;
        },
      ],
      [
        /^#11/i,
        () => {
          extensions.delete("11");
          extensions.set("#11", { semitones: 18, label: "#11" });
          hasSharp11 = true;
        },
      ],
      [
        /^b13/i,
        () => {
          extensions.delete("13");
          extensions.set("b13", { semitones: 20, label: "b13" });
          hasFlat13 = true;
          if (quality === "dominant") isAltered = true;
        },
      ],
      [
        /^13/,
        () => {
          extensions.set("13", { semitones: 21, label: "13" });
          hasNatural13 = true;
        },
      ],
      [
        /^11/,
        () => {
          extensions.set("11", { semitones: 17, label: "11" });
        },
      ],
      [
        /^9/,
        () => {
          extensions.set("9", { semitones: 14, label: "9" });
        },
      ],
      [
        /^(?:no|omit)(3|5)/i,
        (m) => {
          if (m[1] === "3") third = null;
          if (m[1] === "5") fifth = null;
        },
      ],
    ];

    for (const [re, handler] of patterns) {
      const m = re.exec(modStr);
      if (m) {
        handler(m);
        modStr = modStr.slice(m[0].length);
        matched = true;
        break;
      }
    }

    if (!matched) {
      throw new Error(
        `Unrecognized modifier "${modStr}" in chord symbol "${rawSymbol}"`,
      );
    }
  }

  // Upgrade dominant with multiple altered tensions to altered_dominant
  if (
    quality === "dominant" &&
    (hasFlat13 || (hasFlat9 && hasSharp9) || fifth?.semitones === 8)
  ) {
    quality = "altered_dominant";
    isAltered = true;
  }

  // Assemble degrees array
  const degrees: ChordDegreeInterval[] = [
    {
      semitones: 0,
      pitchClass: rootPitchClass,
      degreeLabel: "R",
      role: "root",
    },
  ];

  if (third) {
    degrees.push({
      semitones: third.semitones,
      pitchClass: mod12(rootPitchClass + third.semitones),
      degreeLabel: third.label,
      role: "third",
    });
  }
  if (fifth) {
    degrees.push({
      semitones: fifth.semitones,
      pitchClass: mod12(rootPitchClass + fifth.semitones),
      degreeLabel: fifth.label,
      role: "fifth",
    });
  }
  if (seventh) {
    degrees.push({
      semitones: seventh.semitones,
      pitchClass: mod12(rootPitchClass + seventh.semitones),
      degreeLabel: seventh.label,
      role: "seventh",
    });
  }
  for (const ext of extensions.values()) {
    degrees.push({
      semitones: ext.semitones,
      pitchClass: mod12(rootPitchClass + ext.semitones),
      degreeLabel: ext.label,
      role: ext.label === "6" && !seventh ? "seventh" : "extension",
    });
  }

  const finalBassPc = bassPitchClass ?? rootPitchClass;
  const isSlashChord = bassPitchClass !== null && bassPitchClass !== rootPitchClass;

  const chordToneSet = new Set<number>();
  const extensionSet = new Set<number>();
  const allSet = new Set<number>();
  const toneRoleMap: Record<number, { role: ChordToneRole; degreeLabel: string }> = {};

  for (const deg of degrees) {
    allSet.add(deg.pitchClass);
    if (deg.role === "extension") {
      extensionSet.add(deg.pitchClass);
    } else {
      chordToneSet.add(deg.pitchClass);
    }
    if (!toneRoleMap[deg.pitchClass]) {
      toneRoleMap[deg.pitchClass] = {
        role: deg.role,
        degreeLabel: deg.degreeLabel,
      };
    }
  }

  if (isSlashChord) {
    allSet.add(finalBassPc);
    chordToneSet.add(finalBassPc);
    if (!toneRoleMap[finalBassPc]) {
      toneRoleMap[finalBassPc] = {
        role: "bass",
        degreeLabel: "Bass",
      };
    }
  }

  // Select compatible scales/modes ordered by best harmonic fit
  const compatibleScales = resolveCompatibleScales({
    rootPitchClass,
    quality,
    isAltered,
    hasSharp11,
    hasNatural13,
    hasFlat13,
    hasFlat9,
    hasSharp9,
    isMinorMajor,
    hasFlat5: fifth?.semitones === 6,
  });

  return {
    symbol: original,
    root,
    rootPitchClass,
    bass: bassText,
    bassPitchClass: finalBassPc,
    quality,
    degrees,
    chordTonePitchClasses: Array.from(chordToneSet),
    extensionPitchClasses: Array.from(extensionSet),
    allPitchClasses: Array.from(allSet),
    toneRoleMap,
    compatibleScales,
    isAltered,
    isSlashChord,
  };
}

function resolveCompatibleScales(ctx: {
  rootPitchClass: number;
  quality: ChordQuality;
  isAltered: boolean;
  hasSharp11: boolean;
  hasNatural13: boolean;
  hasFlat13: boolean;
  hasFlat9: boolean;
  hasSharp9: boolean;
  isMinorMajor: boolean;
  hasFlat5: boolean;
}): ScaleSuggestion[] {
  const r = ctx.rootPitchClass;

  if (ctx.isMinorMajor) {
    return [
      makeScaleSuggestion(r, "melodic_minor", "Matches minor 3rd, major 7th, and natural 6th"),
      makeScaleSuggestion(r, "harmonic_minor", "Dramatic b6 color over minor-major 7th"),
    ];
  }

  switch (ctx.quality) {
    case "major":
      if (ctx.hasSharp11) {
        return [
          makeScaleSuggestion(r, "lydian", "Highlights #11 fusion tension cleanly"),
          makeScaleSuggestion(r, "major_pentatonic", "Open singing pentatonic over Lydian harmony"),
        ];
      }
      return [
        makeScaleSuggestion(r, "ionian", "Primary major scale matching R, 3, 5, 7"),
        makeScaleSuggestion(r, "lydian", "Modern fusion #11 color tone"),
        makeScaleSuggestion(r, "major_pentatonic", "Clean melodic guide tones"),
      ];

    case "minor":
      return [
        makeScaleSuggestion(r, "dorian", "Modern funk, jazz, and fusion natural-6 minor sound"),
        makeScaleSuggestion(r, "minor_pentatonic", "Core guitar box vocabulary"),
        makeScaleSuggestion(r, "blues", "Adds expressive b5 blue note"),
        makeScaleSuggestion(r, "aeolian", "Natural minor with singing b6 tension"),
      ];

    case "dominant":
      if (ctx.hasSharp11 && !ctx.hasFlat9 && !ctx.hasSharp9) {
        return [
          makeScaleSuggestion(r, "lydian_dominant", "Matches dominant 7th + #11 + 13"),
          makeScaleSuggestion(r, "mixolydian", "Classic dominant groove vocabulary"),
          makeScaleSuggestion(r, "blues", "Bluesy b3/b5 tension against dominant 3rd"),
        ];
      }
      if ((ctx.hasFlat9 || ctx.hasSharp9) && ctx.hasNatural13) {
        return [
          makeScaleSuggestion(r, "diminished_hw", "Symmetrical half-whole fits 13b9 / 13#9 perfectly"),
          makeScaleSuggestion(r, "altered", "Outside tension resolving into tonic"),
          makeScaleSuggestion(r, "mixolydian", "Inside dominant chord tones"),
        ];
      }
      if (ctx.hasFlat9 || ctx.hasSharp9) {
        return [
          makeScaleSuggestion(r, "diminished_hw", "Matches b9/#9/#11/13 dominant tensions"),
          makeScaleSuggestion(r, "phrygian_dominant", "Strong b9 dominant pull"),
          makeScaleSuggestion(r, "altered", "Full altered dominant tension"),
        ];
      }
      return [
        makeScaleSuggestion(r, "mixolydian", "Primary dominant 7th / 9th / 13th mode"),
        makeScaleSuggestion(r, "lydian_dominant", "Modern fusion #11 dominant color"),
        makeScaleSuggestion(r, "blues", "Classic blues/funk bends over dominant 7th"),
        makeScaleSuggestion(r, "major_pentatonic", "Bright melodic dominant phrasing"),
      ];

    case "altered_dominant":
      return [
        makeScaleSuggestion(r, "altered", "Contains b9, #9, #11/b5, and b13/#5 tensions"),
        makeScaleSuggestion(r, "diminished_hw", "Symmetrical dominant tension vocabulary"),
        makeScaleSuggestion(r, "phrygian_dominant", "Strong minor-resolution dominant color"),
      ];

    case "half_diminished":
      return [
        makeScaleSuggestion(r, "locrian_nat2", "Jazz/fusion ii° choice with natural 9th"),
        makeScaleSuggestion(r, "locrian", "Diatonic half-diminished mode"),
        makeScaleSuggestion(r, "blues", "Bluesy b5 phrasing anchored on root"),
      ];

    case "diminished":
      return [
        makeScaleSuggestion(r, "diminished_wh", "Symmetrical whole-half scale for dim7"),
        makeScaleSuggestion(r, "diminished_hw", "Dominant-function diminished alternative"),
      ];

    case "augmented":
      return [
        makeScaleSuggestion(r, "whole_tone", "Symmetrical augmented triad & #5 harmony"),
        makeScaleSuggestion(r, "altered", "Altered dominant #5 resolution"),
      ];

    case "suspended":
      return [
        makeScaleSuggestion(r, "mixolydian", "Natural 4th & b7 fit sus4/9sus4/13sus4 cleanly"),
        makeScaleSuggestion(r, "dorian", "Smooth modal sus vamp option"),
        makeScaleSuggestion(r, "major_pentatonic", "Open suspended voicing vocabulary"),
      ];

    case "power":
      return [
        makeScaleSuggestion(r, "minor_pentatonic", "Classic rock/blues power-chord soloing"),
        makeScaleSuggestion(r, "dorian", "Modal rock phrasing"),
        makeScaleSuggestion(r, "blues", "Adds gritty b5 bends"),
      ];
  }
}

/**
 * Safely check whether a chord symbol string parses without errors.
 */
export function isValidChordSymbol(symbol: string): boolean {
  try {
    parseChordSymbol(symbol);
    return true;
  } catch {
    return false;
  }
}

/**
 * Safe parser returning `null` instead of throwing for interactive form validation.
 */
export function tryParseChordSymbol(symbol: string): ParsedChord | null {
  try {
    return parseChordSymbol(symbol);
  } catch {
    return null;
  }
}

/**
 * Build a balanced MIDI voicing (keys comping + bass note) from a ParsedChord
 * suitable for the built-in MIDI/Web Audio backing engine.
 */
export function buildChordVoicingMidi(
  chord: ParsedChord,
  options: { bassOctaveMidi?: number; keysCenterMidi?: number } = {},
): { bassMidi: number; keysMidi: number[] } {
  const bassBase = options.bassOctaveMidi ?? 36; // C2
  const keysCenter = options.keysCenterMidi ?? 60; // C4

  // Keep bass comfortably in electric bass range E1(28)..E3(52)
  let bassMidi = bassBase + chord.bassPitchClass;
  if (bassMidi < 34) bassMidi += 12;
  if (bassMidi > 48) bassMidi -= 12;

  // Build 4-voice close/drop-2 electric piano voicing centered near C4 (55..74)
  const keysMidi: number[] = [];
  const usedPcs = new Set<number>();

  // Prioritize guide tones (3rd, 7th), then extensions (9th, 13th/#11), then 5th, then root
  const prioritized = [
    ...chord.degrees.filter((d) => d.role === "third" || d.role === "seventh"),
    ...chord.degrees.filter((d) => d.role === "extension"),
    ...chord.degrees.filter((d) => d.role === "fifth"),
    ...chord.degrees.filter((d) => d.role === "root"),
  ];

  for (const deg of prioritized) {
    if (keysMidi.length >= 4) break;
    if (usedPcs.has(deg.pitchClass)) continue;
    usedPcs.add(deg.pitchClass);

    let midi = keysCenter + deg.pitchClass;
    // Place within [53 (F3) .. 74 (D5)] for warm Rhodes comping
    while (midi > 74) midi -= 12;
    while (midi < 53) midi += 12;
    keysMidi.push(midi);
  }

  keysMidi.sort((a, b) => a - b);
  return { bassMidi, keysMidi };
}
