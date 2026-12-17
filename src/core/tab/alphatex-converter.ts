import { midiToNoteName } from "../music/constants";
import type { LeftFinger, LessonDocument, LessonNote } from "../schema/lesson";
import {
  getBarTimeBounds,
  getTotalLessonBars,
  timeSecondsToBeat,
  type BarTimeBounds,
} from "./tempo-sync";

export interface AlphaTexBarMeta extends BarTimeBounds {
  barIndex: number; // 0-based index matching alphaTab MasterBar.index
  sectionName: string | null;
  cueText: string | null;
  noteIds: string[];
  uncertainCount: number;
}

export interface AlphaTexUncertainMarker {
  noteId: string;
  bar: number;
  barIndex: number;
  beatInBar: number;
  string: number;
  fret: number;
  confidence: number;
  fingeringSource?: LessonNote["fingeringSource"];
}

export interface AlphaTexConversionResult {
  alphaTex: string;
  totalBars: number;
  beatsPerBar: number;
  bars: AlphaTexBarMeta[];
  uncertainNotes: AlphaTexUncertainMarker[];
}

export const UNCERTAIN_CONFIDENCE_THRESHOLD = 0.75;

/**
 * Duration options in quarter-note beats, ordered largest to smallest
 * for greedy subdivision of rests and note spans.
 */
interface RhythmToken {
  beats: number;
  denom: 1 | 2 | 4 | 8 | 16 | 32;
  dotted: boolean;
}

const RHYTHM_TOKENS: readonly RhythmToken[] = [
  { beats: 4, denom: 1, dotted: false },
  { beats: 3, denom: 2, dotted: true },
  { beats: 2, denom: 2, dotted: false },
  { beats: 1.5, denom: 4, dotted: true },
  { beats: 1, denom: 4, dotted: false },
  { beats: 0.75, denom: 8, dotted: true },
  { beats: 0.5, denom: 8, dotted: false },
  { beats: 0.375, denom: 16, dotted: true },
  { beats: 0.25, denom: 16, dotted: false },
  { beats: 0.125, denom: 32, dotted: false },
];

const QUANTIZE_STEP = 0.125; // 32nd-note grid in quarter-note beats

function quantizeBeats(beats: number): number {
  return Math.max(0, Math.round(beats / QUANTIZE_STEP) * QUANTIZE_STEP);
}

function decomposeDurationBeats(beats: number): RhythmToken[] {
  let remaining = quantizeBeats(beats);
  if (remaining < QUANTIZE_STEP) {
    return [{ beats: 0.125, denom: 32, dotted: false }];
  }
  const tokens: RhythmToken[] = [];
  let guard = 0;
  while (remaining >= QUANTIZE_STEP - 1e-6 && guard < 16) {
    guard += 1;
    const match =
      RHYTHM_TOKENS.find((t) => t.beats <= remaining + 1e-6) ??
      RHYTHM_TOKENS[RHYTHM_TOKENS.length - 1]!;
    tokens.push(match);
    remaining = Number((remaining - match.beats).toFixed(4));
  }
  return tokens;
}

function escapeAlphaTexString(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, "'").replace(/\r?\n/g, " ").trim();
}

/**
 * Maps Guitar Home LeftFinger (`1`..`4`, `"T"`) to alphaTex `lf` value:
 * alphaTex v1.9 maps lf 1=Thumb, 2=Index, 3=Middle, 4=Ring, 5=Pinky.
 */
function leftFingerToAlphaTex(finger: LeftFinger | undefined): number | null {
  if (finger === undefined) return null;
  if (finger === "T") return 1;
  return finger + 1;
}

/**
 * Convert Guitar Home LessonDocument.tuning (low-to-high MIDI pitches)
 * to alphaTex `\tuning (...)` (high-to-low note names, string 1 -> string N).
 */
export function formatAlphaTexTuning(tuningLowToHigh: readonly number[]): string {
  const highToLow = [...tuningLowToHigh].reverse();
  return highToLow.map((midi) => midiToNoteName(midi)).join(" ");
}

/**
 * Determine whether a note should be flagged as uncertain on the rendered tab.
 */
export function isNoteUncertain(note: LessonNote): boolean {
  return (
    note.confidence < UNCERTAIN_CONFIDENCE_THRESHOLD ||
    note.fingeringSource === "uncertain"
  );
}

function formatNoteEffects(
  note: LessonNote,
  isHammerOrPullOrigin: boolean,
): string {
  const props: string[] = [];

  if (note.techniques.includes("bend")) {
    // alphaTab bend values are in quarter-tones (2 = half step, 4 = whole step, 6 = 1.5 steps)
    if (note.bendCurve && note.bendCurve.length >= 2) {
      const qValues = note.bendCurve.map((pt) =>
        Math.max(0, Math.min(12, Math.round(pt.semitones * 2))),
      );
      props.push(`b (${qValues.join(" ")})`);
    } else {
      const semitones = note.bendSemitones ?? 2;
      const quarterTones = Math.max(1, Math.min(12, Math.round(semitones * 2)));
      props.push(`b (0 ${quarterTones} ${quarterTones})`);
    }
  }

  if (note.techniques.includes("vibrato")) {
    props.push(note.vibratoStyle === "wide" ? "vw" : "v");
  }

  if (
    isHammerOrPullOrigin ||
    note.techniques.includes("hammer_on") ||
    note.techniques.includes("pull_off")
  ) {
    props.push("h");
  }

  if (note.techniques.includes("slide")) {
    if (note.slideType === "shift") {
      props.push("ss");
    } else if (note.slideType === "into_from_below") {
      props.push("sib");
    } else if (note.slideType === "into_from_above") {
      props.push("sia");
    } else if (note.slideType === "out_down") {
      props.push("sod");
    } else if (note.slideType === "out_up") {
      props.push("sou");
    } else {
      props.push("sl");
    }
  }

  if (note.techniques.includes("palm_mute")) {
    props.push("pm");
  }

  if (note.techniques.includes("ghost")) {
    props.push("g");
  }

  const lf = leftFingerToAlphaTex(note.leftFinger);
  if (lf !== null) {
    props.push(`lf ${lf}`);
  }

  return props.length > 0 ? `{${props.join(" ")}}` : "";
}

function formatBeatEffects(options: {
  dotted: boolean;
  rightFinger?: LessonNote["rightFinger"];
  grace?: boolean;
  graceType?: LessonNote["graceType"];
  cueText?: string | null;
  uncertain?: boolean;
}): string {
  const props: string[] = [];
  if (options.dotted) {
    props.push("d");
  }
  if (options.grace) {
    props.push(options.graceType === "on_beat" ? "gr ob" : "gr");
  }
  if (options.rightFinger === "down") {
    props.push("sd");
  } else if (options.rightFinger === "up") {
    props.push("su");
  }

  const labels: string[] = [];
  if (options.uncertain) {
    labels.push("?");
  }
  if (options.cueText) {
    labels.push(options.cueText);
  }
  if (labels.length > 0) {
    const combined = escapeAlphaTexString(labels.join(" · ")).slice(0, 64);
    props.push(`txt "${combined}"`);
  }

  return props.length > 0 ? `{${props.join(" ")}}` : "";
}

/**
 * Pure TypeScript converter from Guitar Home's internal LessonDocument schema
 * to alphaTex v1.9 markup with bar/beat metadata and confidence annotations.
 */
export function lessonToAlphaTex(
  lesson: LessonDocument,
): AlphaTexConversionResult {
  const [tsNum, tsDen] = lesson.tempoMap.timeSignature;
  const beatsPerBar = Math.max(1, tsNum);
  const beatUnitScale = 4 / Math.max(1, tsDen); // e.g. 4/4 -> 1.0, 6/8 -> 0.5
  const barQuarterBeats = beatsPerBar * beatUnitScale;
  const totalBars = getTotalLessonBars(lesson);

  const sortedNotes = [...lesson.notes].sort((a, b) => {
    if (a.startBeat !== b.startBeat) return a.startBeat - b.startBeat;
    return a.string - b.string;
  });

  // Identify notes that act as origins for a following hammer-on / pull-off on the same string
  const hoOriginIds = new Set<string>();
  for (let i = 0; i < sortedNotes.length - 1; i += 1) {
    const cur = sortedNotes[i]!;
    const next = sortedNotes[i + 1]!;
    if (
      cur.string === next.string &&
      (next.techniques.includes("hammer_on") ||
        next.techniques.includes("pull_off"))
    ) {
      hoOriginIds.add(cur.id);
    }
  }

  // Map sections and cues to 1-based bar numbers
  const sectionByBar = new Map<number, string>();
  for (const sec of lesson.sections) {
    const beat = timeSecondsToBeat(sec.startTime, lesson.tempoMap);
    const bar = Math.max(1, Math.min(totalBars, Math.floor(beat / beatsPerBar) + 1));
    if (!sectionByBar.has(bar)) {
      sectionByBar.set(bar, sec.name);
    }
  }

  const cueByBar = new Map<number, string>();
  for (const cue of lesson.cues) {
    const bar =
      cue.bar ??
      Math.max(
        1,
        Math.min(
          totalBars,
          Math.floor(timeSecondsToBeat(cue.time, lesson.tempoMap) / beatsPerBar) + 1,
        ),
      );
    if (!cueByBar.has(bar)) {
      cueByBar.set(bar, cue.text);
    }
  }

  // Group notes into 1-based bars
  const notesByBar = new Map<number, LessonNote[]>();
  for (const note of sortedNotes) {
    const bar = Math.max(1, Math.floor(note.startBeat / beatsPerBar) + 1);
    const list = notesByBar.get(bar) ?? [];
    list.push(note);
    notesByBar.set(bar, list);
  }

  const headerLines: string[] = [
    `\\title "${escapeAlphaTexString(lesson.title)}"`,
    `\\tempo ${Math.round(lesson.tempoMap.bpmEstimate)}`,
    `\\ts (${tsNum} ${tsDen})`,
    `\\tuning (${formatAlphaTexTuning(lesson.tuning)})`,
    `\\capo ${lesson.capo}`,
  ];

  const barStrings: string[] = [];
  const barMetas: AlphaTexBarMeta[] = [];
  const uncertainNotes: AlphaTexUncertainMarker[] = [];

  for (let bar = 1; bar <= totalBars; bar += 1) {
    const barIndex = bar - 1;
    const barStartBeat = barIndex * beatsPerBar;
    const barNotes = notesByBar.get(bar) ?? [];
    const sectionName = sectionByBar.get(bar) ?? null;
    const cueText = cueByBar.get(bar) ?? null;

    const bounds = getBarTimeBounds(bar, lesson.tempoMap);
    let uncertainCount = 0;
    for (const note of barNotes) {
      if (isNoteUncertain(note)) {
        uncertainCount += 1;
        uncertainNotes.push({
          noteId: note.id,
          bar,
          barIndex,
          beatInBar: Math.max(0, note.startBeat - barStartBeat),
          string: note.string,
          fret: note.fret,
          confidence: note.confidence,
          fingeringSource: note.fingeringSource,
        });
      }
    }

    barMetas.push({
      ...bounds,
      barIndex,
      sectionName,
      cueText,
      noteIds: barNotes.map((n) => n.id),
      uncertainCount,
    });

    const tokens: string[] = [];
    if (sectionName) {
      tokens.push(`\\section "${escapeAlphaTexString(sectionName)}"`);
    }

    if (barNotes.length === 0) {
      // Fill empty bar with rests totaling barQuarterBeats
      const restParts = decomposeDurationBeats(barQuarterBeats);
      restParts.forEach((part, idx) => {
        const beatFx = formatBeatEffects({
          dotted: part.dotted,
          cueText: idx === 0 ? cueText : null,
        });
        tokens.push(`r.${part.denom}${beatFx}`);
      });
    } else {
      // Group simultaneous notes inside this bar by quantized offset in quarter-note beats
      const slotMap = new Map<number, LessonNote[]>();
      for (const note of barNotes) {
        const localQuarterOffset = quantizeBeats(
          Math.max(0, note.startBeat - barStartBeat) * beatUnitScale,
        );
        const clampedOffset = Math.min(
          Math.max(0, barQuarterBeats - QUANTIZE_STEP),
          localQuarterOffset,
        );
        const existing = slotMap.get(clampedOffset) ?? [];
        // Keep one note per string within the same slot
        if (!existing.some((n) => n.string === note.string)) {
          existing.push(note);
        }
        slotMap.set(clampedOffset, existing);
      }

      const sortedOffsets = Array.from(slotMap.keys()).sort((a, b) => a - b);
      let cursor = 0;
      let cuePlaced = false;

      for (let i = 0; i < sortedOffsets.length; i += 1) {
        const slotOffset = sortedOffsets[i]!;
        const slotNotes = slotMap.get(slotOffset)!;
        const nextOffset =
          i + 1 < sortedOffsets.length ? sortedOffsets[i + 1]! : barQuarterBeats;

        // Leading rest before this slot
        if (slotOffset > cursor + 1e-4) {
          const restParts = decomposeDurationBeats(slotOffset - cursor);
          for (const part of restParts) {
            const restFx = formatBeatEffects({
              dotted: part.dotted,
              cueText: !cuePlaced ? cueText : null,
            });
            cuePlaced = true;
            tokens.push(`r.${part.denom}${restFx}`);
          }
          cursor = slotOffset;
        }

        const maxAvailable = Math.max(QUANTIZE_STEP, nextOffset - cursor);
        const desiredDuration = Math.max(
          QUANTIZE_STEP,
          Math.min(
            maxAvailable,
            Math.max(...slotNotes.map((n) => n.durationBeats * beatUnitScale)),
          ),
        );
        const noteDurationParts = decomposeDurationBeats(desiredDuration);
        const primaryPart = noteDurationParts[0]!;
        const hasGrace = slotNotes.some((n) => n.techniques.includes("grace"));
        const primaryGraceType = slotNotes.find((n) => n.graceType)?.graceType;
        const primaryRightFinger = slotNotes.find((n) => n.rightFinger)?.rightFinger;
        const slotUncertain = slotNotes.some((n) => isNoteUncertain(n));

        const beatFx = formatBeatEffects({
          dotted: primaryPart.dotted,
          rightFinger: primaryRightFinger,
          grace: hasGrace,
          graceType: primaryGraceType,
          cueText: !cuePlaced ? cueText : null,
          uncertain: slotUncertain,
        });
        cuePlaced = true;

        if (slotNotes.length === 1) {
          const n = slotNotes[0]!;
          const noteFx = formatNoteEffects(n, hoOriginIds.has(n.id));
          tokens.push(`${n.fret}.${n.string}${noteFx}.${primaryPart.denom}${beatFx}`);
        } else {
          const chordInner = slotNotes
            .sort((a, b) => a.string - b.string)
            .map((n) => `${n.fret}.${n.string}${formatNoteEffects(n, hoOriginIds.has(n.id))}`)
            .join(" ");
          tokens.push(`(${chordInner}).${primaryPart.denom}${beatFx}`);
        }

        // If the desired duration needed additional tied segments within the bar, emit tied notes
        for (let tIdx = 1; tIdx < noteDurationParts.length; tIdx += 1) {
          const tiedPart = noteDurationParts[tIdx]!;
          const tiedBeatFx = formatBeatEffects({ dotted: tiedPart.dotted });
          if (slotNotes.length === 1) {
            const n = slotNotes[0]!;
            tokens.push(`-.${n.string}.${tiedPart.denom}${tiedBeatFx}`);
          } else {
            const tiedChord = slotNotes
              .sort((a, b) => a.string - b.string)
              .map((n) => `-.${n.string}`)
              .join(" ");
            tokens.push(`(${tiedChord}).${tiedPart.denom}${tiedBeatFx}`);
          }
        }

        const consumed = noteDurationParts.reduce((acc, p) => acc + p.beats, 0);
        cursor = Number((cursor + consumed).toFixed(4));
      }

      // Trailing rest to fill out the bar cleanly
      if (barQuarterBeats - cursor >= QUANTIZE_STEP - 1e-4) {
        const tailRests = decomposeDurationBeats(barQuarterBeats - cursor);
        for (const part of tailRests) {
          const restFx = formatBeatEffects({ dotted: part.dotted });
          tokens.push(`r.${part.denom}${restFx}`);
        }
      }
    }

    barStrings.push(tokens.join(" "));
  }

  const alphaTex = `${headerLines.join("\n")}\n${barStrings.join(" |\n")}`;

  return {
    alphaTex,
    totalBars,
    beatsPerBar,
    bars: barMetas,
    uncertainNotes,
  };
}
