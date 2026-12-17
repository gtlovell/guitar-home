import { z } from "zod";
import { midiToNoteName } from "../music/constants";
import {
  BendCurvePointSchema,
  FingeringSourceSchema,
  GraceTypeSchema,
  LeftFingerSchema,
  LessonDocumentSchema,
  LessonSourceSchema,
  LessonTempoMapSchema,
  LessonTrackInstrumentSchema,
  PracticeCueSchema,
  RightFingerSchema,
  SlideTypeSchema,
  TabAudioSyncAnchorSchema,
  TechniqueSchema,
  TimeSignatureSchema,
  VibratoStyleSchema,
  type LessonDocument,
  type LessonNote,
} from "../schema/lesson";
import { lessonToAlphaTex } from "./alphatex-converter";
import { ensureLessonTracks } from "./lesson-editor";
import {
  beatToTimeSeconds,
  getTotalLessonBars,
  timeSecondsToBeat,
} from "./tempo-sync";

export const GLESSON_FORMAT = "glesson" as const;
export const GLESSON_SCHEMA_VERSION = "1.0.0" as const;

export const GlessonNoteSchema = z.object({
  id: z.string().min(1),
  bar: z.number().int().min(1),
  beatInBar: z.number().finite().min(1),
  startBeat: z.number().finite().nonnegative(),
  startTime: z.number().finite().nonnegative(),
  durationBeats: z.number().finite().positive(),
  durationSeconds: z.number().finite().positive(),
  string: z.number().int().min(1).max(8),
  fret: z.number().int().min(0).max(24),
  midiPitch: z.number().int().min(21).max(108),
  noteName: z.string().min(1),
  techniques: z.array(TechniqueSchema),
  bendSemitones: z.number().finite().positive().max(4).optional(),
  bendCurve: z.array(BendCurvePointSchema).min(2).max(16).optional(),
  slideType: SlideTypeSchema.optional(),
  vibratoStyle: VibratoStyleSchema.optional(),
  graceType: GraceTypeSchema.optional(),
  fingering: z.object({
    left: LeftFingerSchema.optional(),
    right: RightFingerSchema.optional(),
    source: FingeringSourceSchema.optional(),
  }),
  confidence: z.number().finite().min(0).max(1),
});
export type GlessonNote = z.infer<typeof GlessonNoteSchema>;

export const GlessonTrackSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  instrument: LessonTrackInstrumentSchema,
  tuning: z.array(z.number().int().min(21).max(108)).min(4).max(8),
  tuningNames: z.array(z.string().min(1)).min(4).max(8),
  capo: z.number().int().min(0).max(24),
  notes: z.array(GlessonNoteSchema),
});
export type GlessonTrack = z.infer<typeof GlessonTrackSchema>;

export const GlessonSectionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  startTime: z.number().finite().nonnegative(),
  endTime: z.number().finite().nonnegative(),
  startBar: z.number().int().min(1),
  endBar: z.number().int().min(1),
});
export type GlessonSection = z.infer<typeof GlessonSectionSchema>;

/**
 * Open portable `.glesson` JSON schema compatible with Guitar Lessons interchange.
 */
export const GlessonDocumentSchema = z
  .object({
    format: z.literal(GLESSON_FORMAT),
    schemaVersion: z.literal(GLESSON_SCHEMA_VERSION),
    exportedAt: z.string().min(1),
    exportedBy: z.string().min(1),
    metadata: z.object({
      id: z.string().min(1),
      title: z.string().min(1),
      songId: z.string().min(1),
      source: LessonSourceSchema,
      modelUsed: z.string().min(1).optional(),
      costEstimateUsd: z.number().finite().nonnegative().optional(),
      bpm: z.number().finite().min(20).max(360),
      timeSignature: TimeSignatureSchema,
      tuning: z.array(z.number().int().min(21).max(108)).min(4).max(8),
      tuningNames: z.array(z.string().min(1)).min(4).max(8),
      capo: z.number().int().min(0).max(24),
      totalBars: z.number().int().min(1),
      durationSeconds: z.number().finite().nonnegative(),
    }),
    tempoMap: LessonTempoMapSchema,
    sections: z.array(GlessonSectionSchema),
    practiceCues: z.array(PracticeCueSchema),
    tracks: z.array(GlessonTrackSchema).min(1),
    activeTrackIndex: z.number().int().min(0),
    notes: z.array(GlessonNoteSchema),
    syncAnchors: z.array(TabAudioSyncAnchorSchema).optional(),
    alphaTex: z.string().min(1),
  })
  .superRefine((doc, ctx) => {
    if (doc.activeTrackIndex >= doc.tracks.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "activeTrackIndex must reference an existing track",
        path: ["activeTrackIndex"],
      });
    }
    if (doc.metadata.tuning.length !== doc.metadata.tuningNames.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "tuning and tuningNames must have the same length",
        path: ["metadata", "tuningNames"],
      });
    }
  });

export type GlessonDocument = z.infer<typeof GlessonDocumentSchema>;

export function buildLessonExportSlug(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || "guitar-home-lesson";
}

function mapLessonNoteToGlessonNote(
  note: LessonNote,
  lesson: LessonDocument,
): GlessonNote {
  const beatsPerBar = Math.max(1, lesson.tempoMap.timeSignature[0] || 4);
  const bar = Math.floor(note.startBeat / beatsPerBar) + 1;
  const beatInBar = Number(((note.startBeat % beatsPerBar) + 1).toFixed(4));
  const endTime = beatToTimeSeconds(
    note.startBeat + note.durationBeats,
    lesson.tempoMap,
  );
  const durationSeconds = Math.max(
    0.02,
    Number((endTime - note.startTime).toFixed(4)),
  );

  return {
    id: note.id,
    bar,
    beatInBar,
    startBeat: note.startBeat,
    startTime: note.startTime,
    durationBeats: note.durationBeats,
    durationSeconds,
    string: note.string,
    fret: note.fret,
    midiPitch: note.midiPitch,
    noteName: midiToNoteName(note.midiPitch),
    techniques: [...note.techniques],
    ...(note.bendSemitones !== undefined
      ? { bendSemitones: note.bendSemitones }
      : {}),
    ...(note.bendCurve ? { bendCurve: note.bendCurve } : {}),
    ...(note.slideType ? { slideType: note.slideType } : {}),
    ...(note.vibratoStyle ? { vibratoStyle: note.vibratoStyle } : {}),
    ...(note.graceType ? { graceType: note.graceType } : {}),
    fingering: {
      ...(note.leftFinger !== undefined ? { left: note.leftFinger } : {}),
      ...(note.rightFinger !== undefined ? { right: note.rightFinger } : {}),
      ...(note.fingeringSource !== undefined
        ? { source: note.fingeringSource }
        : {}),
    },
    confidence: note.confidence,
  };
}

/**
 * Converts a validated Guitar Home `LessonDocument` into the open portable `.glesson` JSON structure.
 */
export function exportLessonToGlesson(
  lessonInput: LessonDocument,
  options?: { exportedAt?: string },
): GlessonDocument {
  const lesson = LessonDocumentSchema.parse(lessonInput);
  const rawTracks = ensureLessonTracks(lesson);
  const totalBars = getTotalLessonBars(lesson);
  const beatsPerBar = Math.max(1, lesson.tempoMap.timeSignature[0] || 4);
  const alphaTexConversion = lessonToAlphaTex(lesson);
  const durationSeconds = Number(
    beatToTimeSeconds(totalBars * beatsPerBar, lesson.tempoMap).toFixed(3),
  );

  const tracks: GlessonTrack[] = rawTracks.map((track) => ({
    id: track.id,
    name: track.name,
    instrument: track.instrument,
    tuning: [...track.tuning],
    tuningNames: track.tuning.map((m) => midiToNoteName(m)),
    capo: track.capo,
    notes: track.notes.map((n) => mapLessonNoteToGlessonNote(n, lesson)),
  }));

  const activeTrackIndex = Math.max(
    0,
    Math.min(tracks.length - 1, lesson.activeTrackIndex ?? 0),
  );
  const activeTrack = tracks[activeTrackIndex]!;

  const sections: GlessonSection[] = lesson.sections.map((sec) => {
    const startBeat = timeSecondsToBeat(sec.startTime, lesson.tempoMap);
    const endBeat = timeSecondsToBeat(sec.endTime, lesson.tempoMap);
    const startBar = Math.max(
      1,
      Math.min(totalBars, Math.floor(startBeat / beatsPerBar) + 1),
    );
    const endBar = Math.max(
      startBar,
      Math.min(totalBars, Math.ceil(Math.max(startBeat + 0.01, endBeat) / beatsPerBar)),
    );
    return {
      id: sec.id,
      name: sec.name,
      startTime: sec.startTime,
      endTime: sec.endTime,
      startBar,
      endBar,
    };
  });

  return GlessonDocumentSchema.parse({
    format: GLESSON_FORMAT,
    schemaVersion: GLESSON_SCHEMA_VERSION,
    exportedAt: options?.exportedAt ?? new Date().toISOString(),
    exportedBy: "Guitar Home",
    metadata: {
      id: lesson.id,
      title: lesson.title,
      songId: lesson.songId,
      source: lesson.source,
      ...(lesson.modelUsed ? { modelUsed: lesson.modelUsed } : {}),
      ...(lesson.costEstimateUsd !== undefined
        ? { costEstimateUsd: lesson.costEstimateUsd }
        : {}),
      bpm: lesson.tempoMap.bpmEstimate,
      timeSignature: lesson.tempoMap.timeSignature,
      tuning: [...lesson.tuning],
      tuningNames: lesson.tuning.map((m) => midiToNoteName(m)),
      capo: lesson.capo,
      totalBars,
      durationSeconds,
    },
    tempoMap: lesson.tempoMap,
    sections,
    practiceCues: lesson.cues,
    tracks,
    activeTrackIndex,
    notes: activeTrack.notes,
    ...(lesson.syncAnchors && lesson.syncAnchors.length > 0
      ? { syncAnchors: lesson.syncAnchors }
      : {}),
    alphaTex: alphaTexConversion.alphaTex,
  });
}

export function serializeGlessonDocument(
  lesson: LessonDocument,
  options?: { exportedAt?: string },
): string {
  const glesson = exportLessonToGlesson(lesson, options);
  return JSON.stringify(glesson, null, 2);
}

export function validateGlessonDocument(
  input: string | unknown,
): { valid: true; data: GlessonDocument } | { valid: false; errors: string[] } {
  try {
    const raw = typeof input === "string" ? (JSON.parse(input) as unknown) : input;
    const parsed = GlessonDocumentSchema.safeParse(raw);
    if (parsed.success) {
      return { valid: true, data: parsed.data };
    }
    return {
      valid: false,
      errors: parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "root"}: ${issue.message}`,
      ),
    };
  } catch (err) {
    return {
      valid: false,
      errors: [err instanceof Error ? err.message : "Invalid JSON"],
    };
  }
}

function mapGlessonNoteToLessonNote(note: GlessonNote): LessonNote {
  return {
    id: note.id,
    startBeat: note.startBeat,
    startTime: note.startTime,
    durationBeats: note.durationBeats,
    string: note.string,
    fret: note.fret,
    midiPitch: note.midiPitch,
    techniques: [...note.techniques],
    ...(note.bendSemitones !== undefined
      ? { bendSemitones: note.bendSemitones }
      : {}),
    ...(note.bendCurve ? { bendCurve: note.bendCurve } : {}),
    ...(note.slideType ? { slideType: note.slideType } : {}),
    ...(note.vibratoStyle ? { vibratoStyle: note.vibratoStyle } : {}),
    ...(note.graceType ? { graceType: note.graceType } : {}),
    ...(note.fingering.left !== undefined
      ? { leftFinger: note.fingering.left }
      : {}),
    ...(note.fingering.right !== undefined
      ? { rightFinger: note.fingering.right }
      : {}),
    ...(note.fingering.source !== undefined
      ? { fingeringSource: note.fingering.source }
      : {}),
    confidence: note.confidence,
  };
}

/**
 * Imports a validated `.glesson` file back into Guitar Home's internal `LessonDocument`.
 */
export function importGlessonToLessonDocument(
  input: string | unknown,
): LessonDocument {
  const checked = validateGlessonDocument(input);
  if (!checked.valid) {
    throw new Error(`Invalid .glesson file: ${checked.errors.join("; ")}`);
  }
  const doc = checked.data;
  const tracks = doc.tracks.map((track) => ({
    id: track.id,
    name: track.name,
    instrument: track.instrument,
    tuning: [...track.tuning],
    capo: track.capo,
    notes: track.notes.map(mapGlessonNoteToLessonNote),
  }));
  const activeTrack = tracks[doc.activeTrackIndex] ?? tracks[0]!;

  return LessonDocumentSchema.parse({
    version: "1.0",
    id: doc.metadata.id,
    songId: doc.metadata.songId,
    title: doc.metadata.title,
    source: doc.metadata.source,
    ...(doc.metadata.modelUsed ? { modelUsed: doc.metadata.modelUsed } : {}),
    ...(doc.metadata.costEstimateUsd !== undefined
      ? { costEstimateUsd: doc.metadata.costEstimateUsd }
      : {}),
    tuning: [...activeTrack.tuning],
    capo: activeTrack.capo,
    tempoMap: doc.tempoMap,
    sections: doc.sections.map((s) => ({
      id: s.id,
      name: s.name,
      startTime: s.startTime,
      endTime: s.endTime,
    })),
    cues: doc.practiceCues,
    notes: activeTrack.notes,
    tracks,
    activeTrackIndex: doc.activeTrackIndex,
    ...(doc.syncAnchors ? { syncAnchors: doc.syncAnchors } : {}),
  });
}
