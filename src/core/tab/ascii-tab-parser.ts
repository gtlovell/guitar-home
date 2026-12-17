/**
 * Pure TypeScript ASCII Guitar Tablature Parser (M12 / LOV-288).
 * Parses 4–8 string ASCII tablature into Guitar Home's internal `LessonDocument` schema,
 * including multi-system blocks, custom string tunings, bends/releases, vibrato,
 * hammer-ons, pull-offs, legato/shift slides, palm mutes, ghost notes, grace notes,
 * chords/double-stops, and section markers.
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import { generateRegularBeats } from "../audio/tempo-map";
import {
  MAX_FRET,
  MAX_MIDI_PITCH,
  MIN_MIDI_PITCH,
  STANDARD_GUITAR_TUNING,
  stringFretToMidi,
} from "../music/constants";
import {
  LessonDocumentSchema,
  type BendCurvePoint,
  type LessonDocument,
  type LessonNote,
  type LessonSection,
  type LessonTempoMap,
  type SlideType,
  type Technique,
} from "../schema/lesson";
import { beatToTimeSeconds } from "./tempo-sync";

export interface AsciiTabImportOptions {
  id?: string;
  songId?: string;
  title?: string;
  defaultBpm?: number;
  defaultTimeSignature?: [number, number];
  originalFileName?: string;
  originalAssetPath?: string | null;
}

const NOTE_BASE_PC: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const DEFAULT_TUNINGS_BY_STRING_COUNT: Record<number, readonly number[]> = {
  4: [28, 33, 38, 43], // 4-string bass E1 A1 D2 G2
  5: [23, 28, 33, 38, 43], // 5-string bass B0 E1 A1 D2 G2
  6: [...STANDARD_GUITAR_TUNING], // E2 A2 D3 G3 B3 E4
  7: [35, 40, 45, 50, 55, 59, 64], // 7-string B1 E2 A2 D3 G3 B3 E4
  8: [30, 35, 40, 45, 50, 55, 59, 64], // 8-string F#1 B1 E2 A2 D3 G3 B3 E4
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function parsePitchClassFromLabel(label: string): number | null {
  const cleaned = label.trim().replace(/♭/g, "b").replace(/♯/g, "#");
  const m = /^([A-Ga-g])([#b])?/.exec(cleaned);
  if (!m) return null;
  const base = NOTE_BASE_PC[m[1]!.toUpperCase()];
  if (base === undefined) return null;
  const acc = m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0;
  return ((base + acc) % 12 + 12) % 12;
}

/**
 * Resolves low-to-high MIDI tuning array from high-to-low ASCII string labels (e.g. ["e","B","G","D","A","E"]).
 */
function inferTuningFromLabels(labelsHighToLow: readonly string[]): number[] {
  const count = clamp(labelsHighToLow.length, 4, 8);
  const defaultsLowToHigh =
    DEFAULT_TUNINGS_BY_STRING_COUNT[count] ?? STANDARD_GUITAR_TUNING;
  const defaultsHighToLow = [...defaultsLowToHigh].reverse();

  const resolvedHighToLow = labelsHighToLow.slice(0, count).map((raw, idx) => {
    const defMidi = defaultsHighToLow[idx] ?? 64 - idx * 5;
    const pc = parsePitchClassFromLabel(raw);
    if (pc === null) return defMidi;
    const defPc = ((defMidi % 12) + 12) % 12;
    let delta = pc - defPc;
    if (delta > 6) delta -= 12;
    if (delta < -6) delta += 12;
    return clamp(defMidi + delta, MIN_MIDI_PITCH, MAX_MIDI_PITCH);
  });

  return resolvedHighToLow.reverse();
}

interface ParsedTabLine {
  label: string;
  body: string;
}

interface TabSystemBlock {
  sectionName: string | null;
  pmLine: string | null;
  lines: ParsedTabLine[];
}

const TAB_LINE_REGEX = /^\s*([A-Ga-g][#b♭♯]?|[1-8])?\s*\|([0-9a-zA-Z\-|/~\\^()xX*.\s]+)\|?\s*$/;

function isPlausibleTabLine(line: string): ParsedTabLine | null {
  if (!line.includes("|") || !line.includes("-")) return null;
  const match = TAB_LINE_REGEX.exec(line);
  if (!match) return null;
  const body = match[2] ?? "";
  // Must have at least 4 dashes or tab chars so section dividers aren't misread
  const dashCount = (body.match(/-/g) ?? []).length;
  if (dashCount < 3) return null;
  return {
    label: (match[1] ?? "").trim(),
    body,
  };
}

function isPalmMuteAnnotationLine(line: string): boolean {
  return /\bP\.?M\.?/i.test(line) && !isPlausibleTabLine(line);
}

function extractSectionLabel(line: string): string | null {
  const trimmed = line.trim();
  const bracketMatch = /^\[([^\]]{1,48})\]$/.exec(trimmed);
  if (bracketMatch) return bracketMatch[1]!.trim();
  const colonMatch = /^(Intro|Verse|Chorus|Bridge|Solo|Outro|Riff|Groove|Breakdown|Interlude|Turnaround|Part\s*\w*)\s*:?\s*$/i.exec(
    trimmed,
  );
  if (colonMatch) return colonMatch[1]!.trim();
  return null;
}

interface RawParsedEvent {
  barIndex: number;
  columnFraction: number;
  stringNumber: number; // 1 = highest string
  fret: number;
  techniques: Technique[];
  bendSemitones?: number;
  bendCurve?: BendCurvePoint[];
  slideType?: SlideType;
  isPalmMute: boolean;
}

function parseMeasureString(
  segment: string,
  pmSegment: string | null,
  stringNumber: number,
  barIndex: number,
): RawParsedEvent[] {
  const events: RawParsedEvent[] = [];
  const len = Math.max(1, segment.length);
  let i = 0;
  let pendingTechnique: Technique | null = null;
  let pendingSlideType: SlideType | undefined;

  while (i < segment.length) {
    const ch = segment[i]!;

    // Dead / ghost percussive note 'x' or 'X'
    if (ch === "x" || ch === "X") {
      const colFrac = i / len;
      const isPm = pmSegment ? (pmSegment[i] ?? " ") !== " " && (pmSegment[i] ?? "") !== "" : false;
      const techniques: Technique[] = ["ghost"];
      if (isPm) techniques.push("palm_mute");
      events.push({
        barIndex,
        columnFraction: colFrac,
        stringNumber,
        fret: 0,
        techniques,
        isPalmMute: isPm,
      });
      pendingTechnique = null;
      pendingSlideType = undefined;
      i += 1;
      continue;
    }

    // Parenthesized ghost note e.g. (12)
    if (ch === "(") {
      const parenMatch = /^\((\d{1,2})\)/.exec(segment.slice(i));
      if (parenMatch) {
        const fret = clamp(Number(parenMatch[1]), 0, MAX_FRET);
        const colFrac = i / len;
        const isPm = pmSegment ? (pmSegment[i] ?? " ") !== " " : false;
        const techniques: Technique[] = ["ghost"];
        if (isPm) techniques.push("palm_mute");
        events.push({
          barIndex,
          columnFraction: colFrac,
          stringNumber,
          fret,
          techniques,
          isPalmMute: isPm,
        });
        pendingTechnique = null;
        pendingSlideType = undefined;
        i += parenMatch[0].length;
        continue;
      }
    }

    // Grace note prefix 'g12'
    if ((ch === "g" || ch === "G") && i + 1 < segment.length && /\d/.test(segment[i + 1]!)) {
      pendingTechnique = "grace";
      i += 1;
      continue;
    }

    // Standard fret number (1 or 2 digits)
    if (/\d/.test(ch)) {
      const startCol = i;
      let numStr = ch;
      if (i + 1 < segment.length && /\d/.test(segment[i + 1]!)) {
        const candidate = Number(ch + segment[i + 1]!);
        if (candidate <= MAX_FRET) {
          numStr += segment[i + 1]!;
          i += 1;
        }
      }
      const fret = clamp(Number(numStr), 0, MAX_FRET);
      i += 1;

      const techniques: Technique[] = [];
      let bendSemitones: number | undefined;
      let bendCurve: BendCurvePoint[] | undefined;
      let slideType: SlideType | undefined;

      if (pendingTechnique) {
        techniques.push(pendingTechnique);
        if (pendingTechnique === "slide" && pendingSlideType) {
          slideType = pendingSlideType;
        }
        pendingTechnique = null;
        pendingSlideType = undefined;
      }

      const isPm =
        pmSegment !== null &&
        startCol < pmSegment.length &&
        pmSegment[startCol] !== " " &&
        pmSegment[startCol] !== undefined;
      if (isPm) {
        techniques.push("palm_mute");
      }

      // Inspect trailing articulation modifiers directly attached to this fret
      let scanningTrailing = true;
      while (scanningTrailing && i < segment.length) {
        const nextCh = segment[i]!;

        // Bend & optional release: e.g. 12b14, 12b14r12, 12b(14), 12^
        if (nextCh === "b" || nextCh === "B" || nextCh === "^") {
          const bendMatch = /^(?:b|B|\^)\(?(\d{1,2})?\)?(?:r(\d{1,2}))?/.exec(
            segment.slice(i),
          );
          if (bendMatch) {
            if (!techniques.includes("bend")) techniques.push("bend");
            const targetFret = bendMatch[1] ? Number(bendMatch[1]) : fret + 2;
            const releaseFret = bendMatch[2] ? Number(bendMatch[2]) : null;
            const semi = clamp(
              targetFret > fret ? targetFret - fret : 2,
              0.5,
              4,
            );
            bendSemitones = semi;
            if (releaseFret !== null) {
              const endSemi = clamp(Math.max(0, releaseFret - fret), 0, semi);
              bendCurve = [
                { position: 0, semitones: 0 },
                { position: 0.35, semitones: semi },
                { position: 0.65, semitones: semi },
                { position: 1, semitones: endSemi },
              ];
            } else {
              bendCurve = [
                { position: 0, semitones: 0 },
                { position: 0.4, semitones: semi },
                { position: 1, semitones: semi },
              ];
            }
            i += bendMatch[0].length;
            continue;
          }
        }

        // Vibrato: ~ or v
        if (nextCh === "~" || nextCh === "v" || nextCh === "V") {
          if (!techniques.includes("vibrato")) techniques.push("vibrato");
          i += 1;
          continue;
        }

        // Hammer-on / pull-off connecting to the next fret
        if (nextCh === "h" || nextCh === "H") {
          pendingTechnique = "hammer_on";
          i += 1;
          scanningTrailing = false;
          continue;
        }
        if (nextCh === "p" || nextCh === "P") {
          pendingTechnique = "pull_off";
          i += 1;
          scanningTrailing = false;
          continue;
        }

        // Slides: / or \ (shift slide), s (legato slide)
        if (nextCh === "/" || nextCh === "\\") {
          if (!techniques.includes("slide")) techniques.push("slide");
          slideType = "shift";
          i += 1;
          scanningTrailing = false;
          continue;
        }
        if (nextCh === "s" || nextCh === "S") {
          if (!techniques.includes("slide")) techniques.push("slide");
          slideType = "legato";
          i += 1;
          scanningTrailing = false;
          continue;
        }

        scanningTrailing = false;
      }

      events.push({
        barIndex,
        columnFraction: startCol / len,
        stringNumber,
        fret,
        techniques: Array.from(new Set(techniques)),
        ...(bendSemitones !== undefined ? { bendSemitones } : {}),
        ...(bendCurve !== undefined ? { bendCurve } : {}),
        ...(slideType !== undefined ? { slideType } : {}),
        isPalmMute: isPm,
      });
      continue;
    }

    // Standalone slide-in symbol before a fret (e.g. /12 or \10)
    if (ch === "/" || ch === "\\") {
      pendingTechnique = "slide";
      pendingSlideType = ch === "/" ? "into_from_below" : "into_from_above";
      i += 1;
      continue;
    }

    i += 1;
  }

  return events;
}

/**
 * Parses an ASCII guitar/bass tablature string (4–8 strings) into a validated `LessonDocument`.
 */
export function parseAsciiTabToLesson(
  asciiText: string,
  options: AsciiTabImportOptions = {},
): LessonDocument {
  const rawLines = asciiText.replace(/\r\n/g, "\n").split("\n");

  // Extract optional header metadata (Title, BPM, Time Signature)
  let detectedBpm = options.defaultBpm ?? 112;
  let detectedTimeSig: [number, number] = options.defaultTimeSignature ?? [4, 4];
  let detectedTitle = options.title?.trim() || "";

  for (const line of rawLines.slice(0, 12)) {
    const titleMatch = /^(?:Title|Song)\s*[:=]\s*(.+)$/i.exec(line.trim());
    if (titleMatch && !detectedTitle) {
      detectedTitle = titleMatch[1]!.trim();
    }
    const bpmMatch = /(?:Tempo|BPM)\s*[:=]?\s*(\d{2,3})|(\d{2,3})\s*BPM/i.exec(line);
    if (bpmMatch) {
      const val = Number(bpmMatch[1] ?? bpmMatch[2]);
      if (Number.isFinite(val) && val >= 30 && val <= 300) {
        detectedBpm = val;
      }
    }
    const tsMatch = /(?:Time(?:\s*Sig(?:nature)?)?\s*[:=]?\s*)(\d{1,2})\s*\/\s*(2|4|8|16)/i.exec(
      line,
    );
    if (tsMatch) {
      const num = Number(tsMatch[1]);
      const den = Number(tsMatch[2]);
      if (num >= 1 && num <= 16) {
        detectedTimeSig = [num, den];
      }
    }
  }

  // Group contiguous tab lines into multi-string system blocks
  const systems: TabSystemBlock[] = [];
  let pendingSection: string | null = null;
  let pendingPmLine: string | null = null;
  let currentLines: ParsedTabLine[] = [];

  const flushSystem = () => {
    if (currentLines.length >= 4 && currentLines.length <= 8) {
      systems.push({
        sectionName: pendingSection,
        pmLine: pendingPmLine,
        lines: currentLines,
      });
      pendingSection = null;
      pendingPmLine = null;
    }
    currentLines = [];
  };

  for (const line of rawLines) {
    const parsed = isPlausibleTabLine(line);
    if (parsed) {
      currentLines.push(parsed);
      continue;
    }

    flushSystem();

    if (isPalmMuteAnnotationLine(line)) {
      pendingPmLine = line;
      continue;
    }

    const sec = extractSectionLabel(line);
    if (sec) {
      pendingSection = sec;
    }
  }
  flushSystem();

  if (systems.length === 0) {
    throw new Error(
      "No valid 4–8 string ASCII tablature block found. Expected lines like e|---12h14---|",
    );
  }

  const firstSystem = systems[0]!;
  const stringCount = firstSystem.lines.length;
  const tuning = inferTuningFromLabels(firstSystem.lines.map((l) => l.label));
  const beatsPerBar = detectedTimeSig[0];

  const allRawEvents: RawParsedEvent[] = [];
  const sectionStarts: Array<{ barIndex: number; name: string }> = [];
  let runningBarIndex = 0;

  for (const sys of systems) {
    if (sys.sectionName) {
      sectionStarts.push({ barIndex: runningBarIndex, name: sys.sectionName });
    }

    // Split each string's body by measure barlines '|'
    const splitLines = sys.lines.slice(0, stringCount).map((line) =>
      line.body
        .split("|")
        .filter((seg) => seg.trim().length > 0),
    );
    const barCountInSystem = Math.max(
      1,
      ...splitLines.map((segments) => segments.length),
    );

    // Align optional PM line segments to the same bar splits if present
    const pmSegments = sys.pmLine
      ? sys.pmLine
          .slice(Math.max(0, sys.pmLine.indexOf("|") + 1))
          .split("|")
      : null;

    for (let localBar = 0; localBar < barCountInSystem; localBar += 1) {
      const globalBarIdx = runningBarIndex + localBar;
      const pmSeg = pmSegments ? (pmSegments[localBar] ?? null) : null;

      for (let strIdx = 0; strIdx < splitLines.length; strIdx += 1) {
        const seg = splitLines[strIdx]?.[localBar] ?? "";
        if (!seg) continue;
        const barEvents = parseMeasureString(seg, pmSeg, strIdx + 1, globalBarIdx);
        allRawEvents.push(...barEvents);
      }
    }

    runningBarIndex += barCountInSystem;
  }

  const totalBars = Math.max(1, runningBarIndex);
  const totalDurationSeconds = Math.max(
    4,
    (totalBars * beatsPerBar * 60) / Math.max(30, detectedBpm),
  );
  const beats = generateRegularBeats({
    bpm: detectedBpm,
    timeSignature: `${detectedTimeSig[0]}/${detectedTimeSig[1]}`,
    durationSeconds: totalDurationSeconds + 0.1,
  });

  const validDen = (
    [1, 2, 4, 8, 16].includes(detectedTimeSig[1]) ? detectedTimeSig[1] : 4
  ) as 1 | 2 | 4 | 8 | 16;

  const tempoMap: LessonTempoMap = {
    bpmEstimate: detectedBpm,
    timeSignature: [beatsPerBar, validDen],
    beats,
  };

  // Quantize each bar's column fractions to 16th-note grid (0.25 beat increments)
  const notes: LessonNote[] = [];
  const eventsByBar = new Map<number, RawParsedEvent[]>();
  for (const ev of allRawEvents) {
    const arr = eventsByBar.get(ev.barIndex) ?? [];
    arr.push(ev);
    eventsByBar.set(ev.barIndex, arr);
  }

  let noteCounter = 1;
  for (let barIdx = 0; barIdx < totalBars; barIdx += 1) {
    const barEvents = eventsByBar.get(barIdx) ?? [];
    if (barEvents.length === 0) continue;

    // Snap column fractions to nearest 16th-note slot inside the bar
    const slotsPerBar = beatsPerBar * 4;
    const quantized = barEvents.map((ev) => {
      const rawSlot = Math.round(ev.columnFraction * slotsPerBar);
      const clampedSlot = clamp(rawSlot, 0, Math.max(0, slotsPerBar - 1));
      return {
        ...ev,
        localBeat: clampedSlot / 4,
      };
    });

    // Compute distinct beat positions inside bar to infer natural note durations
    const uniqueBeats = Array.from(new Set(quantized.map((q) => q.localBeat))).sort(
      (a, b) => a - b,
    );

    const seenKey = new Set<string>();
    for (const q of quantized) {
      const key = `${q.localBeat}:${q.stringNumber}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);

      const posIdx = uniqueBeats.indexOf(q.localBeat);
      const nextBeatInBar =
        posIdx >= 0 && posIdx + 1 < uniqueBeats.length
          ? uniqueBeats[posIdx + 1]!
          : beatsPerBar;
      const durationBeats = clamp(
        Number(Math.max(0.25, nextBeatInBar - q.localBeat).toFixed(4)),
        0.125,
        beatsPerBar,
      );

      const startBeat = Number((barIdx * beatsPerBar + q.localBeat).toFixed(4));
      const midiPitch = clamp(
        stringFretToMidi(q.stringNumber, q.fret, tuning, 0),
        MIN_MIDI_PITCH,
        MAX_MIDI_PITCH,
      );

      notes.push({
        id: `n-ascii-${noteCounter++}`,
        startBeat,
        startTime: beatToTimeSeconds(startBeat, tempoMap),
        durationBeats,
        string: q.stringNumber,
        fret: q.fret,
        midiPitch,
        techniques: q.techniques,
        ...(q.bendSemitones !== undefined ? { bendSemitones: q.bendSemitones } : {}),
        ...(q.bendCurve !== undefined ? { bendCurve: q.bendCurve } : {}),
        ...(q.slideType !== undefined ? { slideType: q.slideType } : {}),
        fingeringSource: "visible",
        confidence: 1.0,
      });
    }
  }

  notes.sort((a, b) => a.startBeat - b.startBeat || a.string - b.string);

  // Convert section labels to LessonSections
  const sections: LessonSection[] = [];
  if (sectionStarts.length > 0) {
    for (let idx = 0; idx < sectionStarts.length; idx += 1) {
      const cur = sectionStarts[idx]!;
      const nextBar =
        idx + 1 < sectionStarts.length ? sectionStarts[idx + 1]!.barIndex : totalBars;
      const startTime = beatToTimeSeconds(cur.barIndex * beatsPerBar, tempoMap);
      const endTime = Math.max(
        startTime,
        beatToTimeSeconds(nextBar * beatsPerBar, tempoMap),
      );
      sections.push({
        id: `sec-ascii-${idx + 1}`,
        name: cur.name,
        startTime,
        endTime,
      });
    }
  } else {
    sections.push({
      id: "sec-ascii-1",
      name: "Imported Tab",
      startTime: 0,
      endTime: beatToTimeSeconds(totalBars * beatsPerBar, tempoMap),
    });
  }

  const lessonId = options.id || `lesson-import-ascii-${Date.now().toString(36)}`;
  const finalTitle = detectedTitle || "Imported ASCII Tab";

  return LessonDocumentSchema.parse({
    version: "1.0",
    id: lessonId,
    songId: options.songId || `song-import-${lessonId}`,
    title: finalTitle,
    source: "import",
    tuning,
    capo: 0,
    tempoMap,
    sections,
    cues: [
      {
        time: 0,
        bar: 1,
        text: `Imported from ASCII tab (${stringCount}-string · ${notes.length} notes)`,
      },
    ],
    notes,
    tracks: [
      {
        id: "track-1",
        name: stringCount <= 5 ? `${stringCount}-String Bass` : `${stringCount}-String Guitar`,
        instrument: stringCount <= 5 ? "bass" : "guitar",
        tuning,
        capo: 0,
        notes,
      },
    ],
    activeTrackIndex: 0,
    importedSource: {
      format: "ascii",
      originalFileName: options.originalFileName || "imported-tab.txt",
      originalAssetPath: options.originalAssetPath ?? null,
      trackCount: 1,
    },
  });
}
