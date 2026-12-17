import {
  MAX_FRET,
  MAX_MIDI_PITCH,
  MIN_FRET,
  MIN_MIDI_PITCH,
  stringFretToMidi,
} from "../music/constants";
import {
  LessonDocumentSchema,
  type BendCurvePoint,
  type FingeringSource,
  type GraceType,
  type LeftFinger,
  type LessonDocument,
  type LessonNote,
  type LessonSection,
  type LessonTrack,
  type LessonTrackInstrument,
  type PracticeCue,
  type RightFinger,
  type SlideType,
  type Technique,
  type VibratoStyle,
} from "../schema/lesson";
import { beatToTimeSeconds } from "./tempo-sync";

export interface LessonNotePatch {
  startBeat?: number;
  durationBeats?: number;
  string?: number;
  fret?: number;
  techniques?: Technique[];
  bendSemitones?: number | undefined;
  bendCurve?: BendCurvePoint[] | undefined;
  slideType?: SlideType | undefined;
  vibratoStyle?: VibratoStyle | undefined;
  graceType?: GraceType | undefined;
  leftFinger?: LeftFinger | undefined;
  rightFinger?: RightFinger | undefined;
  fingeringSource?: FingeringSource | undefined;
  confidence?: number;
}

export interface AddLessonNoteInput {
  id?: string;
  startBeat: number;
  durationBeats?: number;
  string: number;
  fret: number;
  techniques?: Technique[];
  bendSemitones?: number;
  bendCurve?: BendCurvePoint[];
  slideType?: SlideType;
  vibratoStyle?: VibratoStyle;
  graceType?: GraceType;
  leftFinger?: LeftFinger;
  rightFinger?: RightFinger;
  fingeringSource?: FingeringSource;
  confidence?: number;
}

export type BendCurvePresetId =
  | "half_bend"
  | "whole_bend"
  | "one_half_bend"
  | "bend_release"
  | "pre_bend_release";

export function createBendCurvePreset(preset: BendCurvePresetId): {
  bendSemitones: number;
  bendCurve: BendCurvePoint[];
} {
  switch (preset) {
    case "half_bend":
      return {
        bendSemitones: 1,
        bendCurve: [
          { position: 0, semitones: 0 },
          { position: 0.4, semitones: 1 },
          { position: 1, semitones: 1 },
        ],
      };
    case "one_half_bend":
      return {
        bendSemitones: 3,
        bendCurve: [
          { position: 0, semitones: 0 },
          { position: 0.45, semitones: 3 },
          { position: 1, semitones: 3 },
        ],
      };
    case "bend_release":
      return {
        bendSemitones: 2,
        bendCurve: [
          { position: 0, semitones: 0 },
          { position: 0.35, semitones: 2 },
          { position: 0.65, semitones: 2 },
          { position: 1, semitones: 0 },
        ],
      };
    case "pre_bend_release":
      return {
        bendSemitones: 2,
        bendCurve: [
          { position: 0, semitones: 2 },
          { position: 0.45, semitones: 2 },
          { position: 1, semitones: 0 },
        ],
      };
    case "whole_bend":
    default:
      return {
        bendSemitones: 2,
        bendCurve: [
          { position: 0, semitones: 0 },
          { position: 0.4, semitones: 2 },
          { position: 1, semitones: 2 },
        ],
      };
  }
}

function mirrorActiveTrack(
  lesson: LessonDocument,
  nextNotes: LessonNote[],
  nextTuning = lesson.tuning,
  nextCapo = lesson.capo,
): LessonDocument["tracks"] {
  if (!lesson.tracks || lesson.tracks.length === 0) return lesson.tracks;
  const activeIdx = clamp(
    lesson.activeTrackIndex ?? 0,
    0,
    lesson.tracks.length - 1,
  );
  return lesson.tracks.map((track, idx) =>
    idx === activeIdx
      ? { ...track, tuning: [...nextTuning], capo: nextCapo, notes: nextNotes }
      : track,
  );
}

export interface LessonEditHistory {
  past: LessonDocument[];
  future: LessonDocument[];
}

export const MAX_UNDO_HISTORY_DEPTH = 40;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sortLessonNotes(notes: readonly LessonNote[]): LessonNote[] {
  return [...notes].sort((a, b) => {
    if (Math.abs(a.startBeat - b.startBeat) > 1e-6) {
      return a.startBeat - b.startBeat;
    }
    if (a.string !== b.string) return a.string - b.string;
    return a.id.localeCompare(b.id);
  });
}

function sortSections(sections: readonly LessonSection[]): LessonSection[] {
  return [...sections].sort((a, b) => a.startTime - b.startTime);
}

function sortCues(cues: readonly PracticeCue[]): PracticeCue[] {
  return [...cues].sort((a, b) => a.time - b.time);
}

function cloneLesson(lesson: LessonDocument): LessonDocument {
  return LessonDocumentSchema.parse(JSON.parse(JSON.stringify(lesson)));
}

/**
 * Re-synchronizes every note's `startTime` from its `startBeat` via the lesson's
 * immutable `TempoMap`, guaranteeing edits never drift from audio playback.
 */
export function resyncNotesToTempoMap(lesson: LessonDocument): LessonDocument {
  const syncedNotes = sortLessonNotes(
    lesson.notes.map((note) => ({
      ...note,
      startTime: beatToTimeSeconds(note.startBeat, lesson.tempoMap),
    })),
  );
  const syncedTracks = lesson.tracks?.map((track) => ({
    ...track,
    notes: sortLessonNotes(
      track.notes.map((note) => ({
        ...note,
        startTime: beatToTimeSeconds(note.startBeat, lesson.tempoMap),
      })),
    ),
  }));
  return LessonDocumentSchema.parse({
    ...lesson,
    notes: syncedNotes,
    ...(syncedTracks ? { tracks: syncedTracks } : {}),
  });
}

/**
 * Computes the equivalent { string, fret } on an adjacent string ("higher" = string - 1,
 * "lower" = string + 1) that produces the exact same MIDI pitch within frets 0..24.
 * Returns null if no adjacent string exists or the equivalent fret is out of range.
 */
export function findAdjacentStringSamePitch(
  note: Pick<LessonNote, "string" | "fret" | "midiPitch">,
  direction: "higher" | "lower",
  tuning: readonly number[],
  capo = 0,
): { string: number; fret: number; midiPitch: number } | null {
  const stringCount = tuning.length;
  const targetString = direction === "higher" ? note.string - 1 : note.string + 1;
  if (targetString < 1 || targetString > stringCount) {
    return null;
  }

  const targetOpenMidi = stringFretToMidi(targetString, 0, tuning, capo);
  const currentMidi = stringFretToMidi(note.string, note.fret, tuning, capo);
  const targetFret = currentMidi - targetOpenMidi;

  if (targetFret < MIN_FRET || targetFret > MAX_FRET) {
    return null;
  }

  return {
    string: targetString,
    fret: targetFret,
    midiPitch: clamp(currentMidi, MIN_MIDI_PITCH, MAX_MIDI_PITCH),
  };
}

/**
 * Timing-safe inline note update.
 * - Changing `fret` auto-recomputes `midiPitch`.
 * - Changing `string` either recomputes `midiPitch` at the current fret OR, when
 *   `options.preservePitchOnStringChange` is true, moves `fret` to keep `midiPitch` identical
 *   (falling back to clamping if out of neck range).
 * - Changing `startBeat` recalculates `startTime` directly from `lesson.tempoMap`
 *   without ever modifying `lesson.tempoMap`.
 */
export function updateLessonNote(
  lesson: LessonDocument,
  noteId: string,
  patch: LessonNotePatch,
  options: { preservePitchOnStringChange?: boolean } = {},
): LessonDocument {
  const stringCount = lesson.tuning.length;
  const nextNotes = lesson.notes.map((note) => {
    if (note.id !== noteId) return note;

    const nextString =
      patch.string !== undefined
        ? Math.round(clamp(patch.string, 1, stringCount))
        : note.string;

    let nextFret =
      patch.fret !== undefined
        ? Math.round(clamp(patch.fret, MIN_FRET, MAX_FRET))
        : note.fret;

    // If string changed without explicit fret override and caller asked to preserve pitch
    if (
      patch.string !== undefined &&
      patch.fret === undefined &&
      options.preservePitchOnStringChange &&
      nextString !== note.string
    ) {
      const targetOpen = stringFretToMidi(nextString, 0, lesson.tuning, lesson.capo);
      const preservedFret = note.midiPitch - targetOpen;
      if (preservedFret >= MIN_FRET && preservedFret <= MAX_FRET) {
        nextFret = preservedFret;
      }
    }

    const nextMidi = clamp(
      stringFretToMidi(nextString, nextFret, lesson.tuning, lesson.capo),
      MIN_MIDI_PITCH,
      MAX_MIDI_PITCH,
    );

    const nextStartBeat =
      patch.startBeat !== undefined
        ? Number(Math.max(0, patch.startBeat).toFixed(4))
        : note.startBeat;

    const nextDuration =
      patch.durationBeats !== undefined
        ? Number(Math.max(0.125, Math.min(16, patch.durationBeats)).toFixed(4))
        : note.durationBeats;

    const nextTechniques =
      patch.techniques !== undefined
        ? Array.from(new Set(patch.techniques))
        : note.techniques;

    const hasBend = nextTechniques.includes("bend");
    let nextBendCurve = hasBend
      ? "bendCurve" in patch
        ? patch.bendCurve
        : note.bendCurve
      : undefined;
    if (nextBendCurve && nextBendCurve.length >= 2) {
      nextBendCurve = [...nextBendCurve]
        .map((pt) => ({
          position: Number(clamp(pt.position, 0, 1).toFixed(3)),
          semitones: Number(clamp(pt.semitones, 0, 4).toFixed(2)),
        }))
        .sort((a, b) => a.position - b.position)
        .slice(0, 16);
    }

    const peakFromCurve =
      nextBendCurve && nextBendCurve.length >= 2
        ? Math.max(...nextBendCurve.map((p) => p.semitones))
        : null;

    const nextBendSemitones = hasBend
      ? patch.bendSemitones !== undefined
        ? Number(clamp(patch.bendSemitones, 0.5, 4).toFixed(2))
        : peakFromCurve !== null && peakFromCurve >= 0.5
          ? Number(clamp(peakFromCurve, 0.5, 4).toFixed(2))
          : (note.bendSemitones ?? 2)
      : undefined;

    const hasSlide = nextTechniques.includes("slide");
    const nextSlideType = hasSlide
      ? "slideType" in patch
        ? patch.slideType
        : (note.slideType ?? "legato")
      : undefined;

    const hasVibrato = nextTechniques.includes("vibrato");
    const nextVibratoStyle = hasVibrato
      ? "vibratoStyle" in patch
        ? patch.vibratoStyle
        : note.vibratoStyle
      : undefined;

    const hasGrace = nextTechniques.includes("grace");
    const nextGraceType = hasGrace
      ? "graceType" in patch
        ? patch.graceType
        : note.graceType
      : undefined;

    const nextLeftFinger =
      "leftFinger" in patch ? patch.leftFinger : note.leftFinger;
    const nextRightFinger =
      "rightFinger" in patch ? patch.rightFinger : note.rightFinger;
    const nextFingeringSource =
      "fingeringSource" in patch ? patch.fingeringSource : note.fingeringSource;
    const nextConfidence =
      patch.confidence !== undefined
        ? Number(clamp(patch.confidence, 0, 1).toFixed(3))
        : note.confidence;

    return {
      ...note,
      startBeat: nextStartBeat,
      startTime: beatToTimeSeconds(nextStartBeat, lesson.tempoMap),
      durationBeats: nextDuration,
      string: nextString,
      fret: nextFret,
      midiPitch: nextMidi,
      techniques: nextTechniques,
      ...(nextBendSemitones !== undefined
        ? { bendSemitones: nextBendSemitones }
        : { bendSemitones: undefined }),
      ...(nextBendCurve !== undefined
        ? { bendCurve: nextBendCurve }
        : { bendCurve: undefined }),
      ...(nextSlideType !== undefined
        ? { slideType: nextSlideType }
        : { slideType: undefined }),
      ...(nextVibratoStyle !== undefined
        ? { vibratoStyle: nextVibratoStyle }
        : { vibratoStyle: undefined }),
      ...(nextGraceType !== undefined
        ? { graceType: nextGraceType }
        : { graceType: undefined }),
      ...(nextLeftFinger !== undefined ? { leftFinger: nextLeftFinger } : { leftFinger: undefined }),
      ...(nextRightFinger !== undefined ? { rightFinger: nextRightFinger } : { rightFinger: undefined }),
      ...(nextFingeringSource !== undefined
        ? { fingeringSource: nextFingeringSource }
        : { fingeringSource: undefined }),
      confidence: nextConfidence,
    };
  });

  const sortedNotes = sortLessonNotes(nextNotes);
  const nextTracks = mirrorActiveTrack(lesson, sortedNotes);
  return LessonDocumentSchema.parse({
    ...lesson,
    notes: sortedNotes,
    ...(nextTracks ? { tracks: nextTracks } : {}),
  });
}

/**
 * Quick action: Move a note to an adjacent string while keeping the exact same MIDI pitch
 * and exact TempoMap timing alignment. Returns null if the move is out of neck bounds.
 */
export function moveNoteToAdjacentStringSamePitch(
  lesson: LessonDocument,
  noteId: string,
  direction: "higher" | "lower",
): LessonDocument | null {
  const target = lesson.notes.find((n) => n.id === noteId);
  if (!target) return null;

  const candidate = findAdjacentStringSamePitch(
    target,
    direction,
    lesson.tuning,
    lesson.capo,
  );
  if (!candidate) return null;

  return updateLessonNote(lesson, noteId, {
    string: candidate.string,
    fret: candidate.fret,
  });
}

/**
 * Add a new timing-safe note aligned to `lesson.tempoMap`.
 */
export function addLessonNote(
  lesson: LessonDocument,
  input: AddLessonNoteInput,
): { lesson: LessonDocument; addedNoteId: string } {
  const stringCount = lesson.tuning.length;
  const safeString = Math.round(clamp(input.string, 1, stringCount));
  const safeFret = Math.round(clamp(input.fret, MIN_FRET, MAX_FRET));
  const safeStartBeat = Number(Math.max(0, input.startBeat).toFixed(4));
  const safeDuration = Number(
    Math.max(0.125, Math.min(16, input.durationBeats ?? 0.5)).toFixed(4),
  );
  const midiPitch = clamp(
    stringFretToMidi(safeString, safeFret, lesson.tuning, lesson.capo),
    MIN_MIDI_PITCH,
    MAX_MIDI_PITCH,
  );
  const techniques = input.techniques ? Array.from(new Set(input.techniques)) : [];
  const addedNoteId =
    input.id && !lesson.notes.some((n) => n.id === input.id)
      ? input.id
      : `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  const newNote: LessonNote = {
    id: addedNoteId,
    startBeat: safeStartBeat,
    startTime: beatToTimeSeconds(safeStartBeat, lesson.tempoMap),
    durationBeats: safeDuration,
    string: safeString,
    fret: safeFret,
    midiPitch,
    techniques,
    ...(techniques.includes("bend")
      ? {
          bendSemitones: clamp(input.bendSemitones ?? 2, 0.5, 4),
          ...(input.bendCurve ? { bendCurve: input.bendCurve } : {}),
        }
      : {}),
    ...(techniques.includes("slide") && input.slideType
      ? { slideType: input.slideType }
      : {}),
    ...(techniques.includes("vibrato") && input.vibratoStyle
      ? { vibratoStyle: input.vibratoStyle }
      : {}),
    ...(techniques.includes("grace") && input.graceType
      ? { graceType: input.graceType }
      : {}),
    ...(input.leftFinger !== undefined ? { leftFinger: input.leftFinger } : {}),
    ...(input.rightFinger !== undefined ? { rightFinger: input.rightFinger } : {}),
    fingeringSource: input.fingeringSource ?? "visible",
    confidence: Number(clamp(input.confidence ?? 1.0, 0, 1).toFixed(3)),
  };

  const sortedNotes = sortLessonNotes([...lesson.notes, newNote]);
  const nextTracks = mirrorActiveTrack(lesson, sortedNotes);
  const nextLesson = LessonDocumentSchema.parse({
    ...lesson,
    notes: sortedNotes,
    ...(nextTracks ? { tracks: nextTracks } : {}),
  });

  return { lesson: nextLesson, addedNoteId };
}

/**
 * Remove a note by ID without altering any other note's timing or TempoMap.
 */
export function deleteLessonNote(
  lesson: LessonDocument,
  noteId: string,
): LessonDocument {
  const remaining = lesson.notes.filter((n) => n.id !== noteId);
  const nextTracks = mirrorActiveTrack(lesson, remaining);
  return LessonDocumentSchema.parse({
    ...lesson,
    notes: remaining,
    ...(nextTracks ? { tracks: nextTracks } : {}),
  });
}

/**
 * Move a note horizontally by `deltaBeats` while preserving TempoMap sync.
 */
export function nudgeLessonNoteBeat(
  lesson: LessonDocument,
  noteId: string,
  deltaBeats: number,
): LessonDocument {
  const note = lesson.notes.find((n) => n.id === noteId);
  if (!note) return lesson;
  return updateLessonNote(lesson, noteId, {
    startBeat: Math.max(0, Number((note.startBeat + deltaBeats).toFixed(4))),
  });
}

/**
 * Section boundary editing (timing-safe against TempoMap).
 */
export function addLessonSection(
  lesson: LessonDocument,
  input: { id?: string; name: string; startTime: number; endTime: number },
): LessonDocument {
  const start = Number(Math.max(0, input.startTime).toFixed(3));
  const end = Number(Math.max(start, input.endTime).toFixed(3));
  const id =
    input.id ||
    `sec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
  return LessonDocumentSchema.parse({
    ...lesson,
    sections: sortSections([
      ...lesson.sections,
      { id, name: input.name.trim() || "New Section", startTime: start, endTime: end },
    ]),
  });
}

export function updateLessonSection(
  lesson: LessonDocument,
  sectionId: string,
  patch: Partial<Pick<LessonSection, "name" | "startTime" | "endTime">>,
): LessonDocument {
  const nextSections = lesson.sections.map((sec) => {
    if (sec.id !== sectionId) return sec;
    const nextStart =
      patch.startTime !== undefined ? Math.max(0, patch.startTime) : sec.startTime;
    const nextEnd =
      patch.endTime !== undefined
        ? Math.max(nextStart, patch.endTime)
        : Math.max(nextStart, sec.endTime);
    return {
      ...sec,
      name: patch.name !== undefined ? patch.name.trim() || sec.name : sec.name,
      startTime: Number(nextStart.toFixed(3)),
      endTime: Number(nextEnd.toFixed(3)),
    };
  });
  return LessonDocumentSchema.parse({
    ...lesson,
    sections: sortSections(nextSections),
  });
}

export function deleteLessonSection(
  lesson: LessonDocument,
  sectionId: string,
): LessonDocument {
  return LessonDocumentSchema.parse({
    ...lesson,
    sections: lesson.sections.filter((sec) => sec.id !== sectionId),
  });
}

/**
 * Inline practice cue editing.
 */
export function addLessonCue(
  lesson: LessonDocument,
  input: PracticeCue,
): LessonDocument {
  const cue: PracticeCue = {
    time: Number(Math.max(0, input.time).toFixed(3)),
    ...(input.bar !== undefined ? { bar: Math.max(1, Math.round(input.bar)) } : {}),
    text: input.text.trim() || "Practice cue",
  };
  return LessonDocumentSchema.parse({
    ...lesson,
    cues: sortCues([...lesson.cues, cue]),
  });
}

export function updateLessonCue(
  lesson: LessonDocument,
  cueIndex: number,
  patch: Partial<PracticeCue>,
): LessonDocument {
  const nextCues = lesson.cues.map((cue, idx) => {
    if (idx !== cueIndex) return cue;
    const nextBar =
      "bar" in patch
        ? patch.bar !== undefined
          ? Math.max(1, Math.round(patch.bar))
          : undefined
        : cue.bar;
    return {
      time:
        patch.time !== undefined
          ? Number(Math.max(0, patch.time).toFixed(3))
          : cue.time,
      ...(nextBar !== undefined ? { bar: nextBar } : {}),
      text: patch.text !== undefined ? patch.text.trim() || cue.text : cue.text,
    };
  });
  return LessonDocumentSchema.parse({
    ...lesson,
    cues: sortCues(nextCues),
  });
}

export function deleteLessonCue(
  lesson: LessonDocument,
  cueIndex: number,
): LessonDocument {
  return LessonDocumentSchema.parse({
    ...lesson,
    cues: lesson.cues.filter((_, idx) => idx !== cueIndex),
  });
}

/**
 * Update tuning or capo while recomputing note MIDI pitches cleanly.
 */
export function updateLessonTuningAndCapo(
  lesson: LessonDocument,
  tuning: readonly number[],
  capo: number,
): LessonDocument {
  const safeCapo = Math.round(clamp(capo, 0, MAX_FRET));
  const safeTuning = [...tuning];
  const nextNotes = lesson.notes.map((note) => {
    const safeStr = Math.min(note.string, safeTuning.length);
    const nextMidi = clamp(
      stringFretToMidi(safeStr, note.fret, safeTuning, safeCapo),
      MIN_MIDI_PITCH,
      MAX_MIDI_PITCH,
    );
    return {
      ...note,
      string: safeStr,
      midiPitch: nextMidi,
    };
  });
  const nextTracks = mirrorActiveTrack(lesson, nextNotes, safeTuning, safeCapo);
  return LessonDocumentSchema.parse({
    ...lesson,
    tuning: safeTuning,
    capo: safeCapo,
    notes: nextNotes,
    ...(nextTracks ? { tracks: nextTracks } : {}),
  });
}

/**
 * Multi-track 4–8 string helpers: ensure a lesson has an initialized tracks array,
 * switch the active track cleanly, or add a new 4–8 string track.
 */
export function ensureLessonTracks(lesson: LessonDocument): LessonTrack[] {
  if (lesson.tracks && lesson.tracks.length > 0) {
    return lesson.tracks;
  }
  return [
    {
      id: "track-1",
      name:
        lesson.tuning.length <= 5
          ? `${lesson.tuning.length}-String Bass`
          : `${lesson.tuning.length}-String Guitar`,
      instrument: lesson.tuning.length <= 5 ? "bass" : "guitar",
      tuning: [...lesson.tuning],
      capo: lesson.capo,
      notes: [...lesson.notes],
    },
  ];
}

export function switchLessonTrack(
  lesson: LessonDocument,
  trackIndex: number,
): LessonDocument {
  const tracks = ensureLessonTracks(lesson);
  const currentIdx = clamp(lesson.activeTrackIndex ?? 0, 0, tracks.length - 1);
  // Save latest edits on the currently active track first
  const syncedTracks = tracks.map((t, idx) =>
    idx === currentIdx
      ? { ...t, tuning: [...lesson.tuning], capo: lesson.capo, notes: [...lesson.notes] }
      : t,
  );
  const nextIdx = clamp(Math.round(trackIndex), 0, syncedTracks.length - 1);
  const target = syncedTracks[nextIdx]!;

  return LessonDocumentSchema.parse({
    ...lesson,
    tuning: [...target.tuning],
    capo: target.capo,
    notes: sortLessonNotes(target.notes),
    tracks: syncedTracks,
    activeTrackIndex: nextIdx,
  });
}

export function addLessonTrack(
  lesson: LessonDocument,
  input: {
    name: string;
    instrument?: LessonTrackInstrument;
    tuning: readonly number[];
    capo?: number;
  },
): LessonDocument {
  const existing = ensureLessonTracks(lesson);
  const currentIdx = clamp(lesson.activeTrackIndex ?? 0, 0, existing.length - 1);
  const synced = existing.map((t, idx) =>
    idx === currentIdx
      ? { ...t, tuning: [...lesson.tuning], capo: lesson.capo, notes: [...lesson.notes] }
      : t,
  );

  const safeTuning = [...input.tuning];
  const safeCapo = Math.round(clamp(input.capo ?? 0, 0, MAX_FRET));
  const newTrack: LessonTrack = {
    id: `track-${Date.now().toString(36)}-${synced.length + 1}`,
    name: input.name.trim() || `Track ${synced.length + 1}`,
    instrument:
      input.instrument ?? (safeTuning.length <= 5 ? "bass" : "guitar"),
    tuning: safeTuning,
    capo: safeCapo,
    notes: [],
  };

  const nextTracks = [...synced, newTrack];
  const nextIdx = nextTracks.length - 1;

  return LessonDocumentSchema.parse({
    ...lesson,
    tuning: safeTuning,
    capo: safeCapo,
    notes: [],
    tracks: nextTracks,
    activeTrackIndex: nextIdx,
  });
}

/**
 * Undo / Redo history helpers (serializable for SQLite persistence across page reloads).
 */
export function createEditHistory(): LessonEditHistory {
  return { past: [], future: [] };
}

export function normalizeEditHistory(raw: unknown): LessonEditHistory {
  if (!raw || typeof raw !== "object") {
    return createEditHistory();
  }
  const obj = raw as { past?: unknown; future?: unknown };
  const parseList = (items: unknown): LessonDocument[] => {
    if (!Array.isArray(items)) return [];
    const valid: LessonDocument[] = [];
    for (const item of items) {
      const parsed = LessonDocumentSchema.safeParse(item);
      if (parsed.success) valid.push(parsed.data);
    }
    return valid.slice(-MAX_UNDO_HISTORY_DEPTH);
  };
  return {
    past: parseList(obj.past),
    future: parseList(obj.future),
  };
}

export function pushLessonEdit(
  current: LessonDocument,
  next: LessonDocument,
  history: LessonEditHistory,
): { lesson: LessonDocument; history: LessonEditHistory } {
  const validatedNext = cloneLesson(next);
  const nextPast = [...history.past, cloneLesson(current)].slice(
    -MAX_UNDO_HISTORY_DEPTH,
  );
  return {
    lesson: validatedNext,
    history: {
      past: nextPast,
      future: [],
    },
  };
}

export function undoLessonEdit(
  current: LessonDocument,
  history: LessonEditHistory,
): { lesson: LessonDocument; history: LessonEditHistory } | null {
  if (history.past.length === 0) return null;
  const previous = history.past[history.past.length - 1]!;
  return {
    lesson: cloneLesson(previous),
    history: {
      past: history.past.slice(0, -1),
      future: [cloneLesson(current), ...history.future].slice(
        0,
        MAX_UNDO_HISTORY_DEPTH,
      ),
    },
  };
}

export function redoLessonEdit(
  current: LessonDocument,
  history: LessonEditHistory,
): { lesson: LessonDocument; history: LessonEditHistory } | null {
  if (history.future.length === 0) return null;
  const next = history.future[0]!;
  return {
    lesson: cloneLesson(next),
    history: {
      past: [...history.past, cloneLesson(current)].slice(
        -MAX_UNDO_HISTORY_DEPTH,
      ),
      future: history.future.slice(1),
    },
  };
}
