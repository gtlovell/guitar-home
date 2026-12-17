import { z } from "zod";
import {
  MAX_FRET,
  MAX_GUITAR_STRING,
  MAX_MIDI_PITCH,
  MIN_FRET,
  MIN_GUITAR_STRING,
  MIN_MIDI_PITCH,
  STANDARD_GUITAR_TUNING,
} from "../music/constants";

export const TechniqueSchema = z.enum([
  "bend",
  "vibrato",
  "hammer_on",
  "pull_off",
  "slide",
  "palm_mute",
  "ghost",
  "grace",
]);
export type Technique = z.infer<typeof TechniqueSchema>;

export const BendCurvePointSchema = z.object({
  /** Normalized horizontal time position along the note duration in [0, 1]. */
  position: z.number().finite().min(0).max(1),
  /** Pitch bend offset above fretted note in semitones (0..4). */
  semitones: z.number().finite().min(0).max(4),
});
export type BendCurvePoint = z.infer<typeof BendCurvePointSchema>;

export const SlideTypeSchema = z.enum([
  "legato",
  "shift",
  "into_from_below",
  "into_from_above",
  "out_down",
  "out_up",
]);
export type SlideType = z.infer<typeof SlideTypeSchema>;

export const VibratoStyleSchema = z.enum(["slight", "wide"]);
export type VibratoStyle = z.infer<typeof VibratoStyleSchema>;

export const GraceTypeSchema = z.enum(["before_beat", "on_beat"]);
export type GraceType = z.infer<typeof GraceTypeSchema>;

export const LeftFingerSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal("T"),
]);
export type LeftFinger = z.infer<typeof LeftFingerSchema>;

export const RightFingerSchema = z.enum([
  "down",
  "up",
  "p",
  "i",
  "m",
  "a",
  "hybrid",
]);
export type RightFinger = z.infer<typeof RightFingerSchema>;

export const FingeringSourceSchema = z.enum([
  "visible",
  "inferred",
  "uncertain",
]);
export type FingeringSource = z.infer<typeof FingeringSourceSchema>;

export const TempoBeatSchema = z.object({
  time: z.number().finite().nonnegative(),
  bar: z.number().int().min(1),
  beat: z.number().int().min(1),
});
export type TempoBeat = z.infer<typeof TempoBeatSchema>;

export const TimeSignatureSchema = z.tuple([
  z.number().int().min(1).max(16),
  z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
]);
export type TimeSignature = z.infer<typeof TimeSignatureSchema>;

export const LessonTempoMapSchema = z.object({
  bpmEstimate: z.number().finite().min(20).max(360),
  timeSignature: TimeSignatureSchema,
  beats: z.array(TempoBeatSchema),
});
export type LessonTempoMap = z.infer<typeof LessonTempoMapSchema>;

export const LessonSectionSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    startTime: z.number().finite().nonnegative(),
    endTime: z.number().finite().nonnegative(),
  })
  .refine((section) => section.endTime >= section.startTime, {
    message: "Section endTime must be greater than or equal to startTime",
    path: ["endTime"],
  });
export type LessonSection = z.infer<typeof LessonSectionSchema>;

export const PracticeCueSchema = z.object({
  time: z.number().finite().nonnegative(),
  bar: z.number().int().min(1).optional(),
  text: z.string().min(1),
});
export type PracticeCue = z.infer<typeof PracticeCueSchema>;

export const LessonNoteSchema = z
  .object({
    id: z.string().min(1),
    startBeat: z.number().finite().nonnegative(),
    startTime: z.number().finite().nonnegative(),
    durationBeats: z.number().finite().positive(),
    string: z.number().int().min(MIN_GUITAR_STRING).max(MAX_GUITAR_STRING),
    fret: z.number().int().min(MIN_FRET).max(MAX_FRET),
    midiPitch: z.number().int().min(MIN_MIDI_PITCH).max(MAX_MIDI_PITCH),
    techniques: z.array(TechniqueSchema),
    bendSemitones: z.number().finite().positive().max(4).optional(),
    bendCurve: z.array(BendCurvePointSchema).min(2).max(16).optional(),
    slideType: SlideTypeSchema.optional(),
    vibratoStyle: VibratoStyleSchema.optional(),
    graceType: GraceTypeSchema.optional(),
    leftFinger: LeftFingerSchema.optional(),
    rightFinger: RightFingerSchema.optional(),
    fingeringSource: FingeringSourceSchema.optional(),
    confidence: z.number().finite().min(0).max(1),
  })
  .refine(
    (note) =>
      (note.bendSemitones === undefined && note.bendCurve === undefined) ||
      note.techniques.includes("bend"),
    {
      message: "bendSemitones/bendCurve may only be set when 'bend' is in techniques",
      path: ["bendSemitones"],
    },
  );
export type LessonNote = z.infer<typeof LessonNoteSchema>;

export const LessonTrackInstrumentSchema = z.enum([
  "guitar",
  "lead_guitar",
  "rhythm_guitar",
  "clean_guitar",
  "bass",
  "other",
]);
export type LessonTrackInstrument = z.infer<typeof LessonTrackInstrumentSchema>;

export const LessonTrackSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  instrument: LessonTrackInstrumentSchema.default("guitar"),
  tuning: z
    .array(z.number().int().min(MIN_MIDI_PITCH).max(MAX_MIDI_PITCH))
    .min(4)
    .max(8),
  capo: z.number().int().min(0).max(MAX_FRET).default(0),
  notes: z.array(LessonNoteSchema),
});
export type LessonTrack = z.infer<typeof LessonTrackSchema>;

export const TabAudioSyncAnchorSchema = z.object({
  id: z.string().min(1),
  bar: z.number().int().min(1),
  beat: z.number().int().min(1).default(1),
  audioTimeSec: z.number().finite().nonnegative(),
  label: z.string().optional(),
});
export type TabAudioSyncAnchor = z.infer<typeof TabAudioSyncAnchorSchema>;

export const ImportedTabFormatSchema = z.enum(["gp", "musicxml", "ascii"]);
export type ImportedTabFormat = z.infer<typeof ImportedTabFormatSchema>;

export const ImportedTabSourceSchema = z.object({
  format: ImportedTabFormatSchema,
  originalFileName: z.string().min(1),
  originalAssetPath: z.string().min(1).nullable().optional(),
  trackCount: z.number().int().min(1).optional(),
});
export type ImportedTabSource = z.infer<typeof ImportedTabSourceSchema>;

export const LessonSourceSchema = z.enum(["local", "ai", "import"]);
export type LessonSource = z.infer<typeof LessonSourceSchema>;

export const LessonDocumentSchema = z
  .object({
    version: z.literal("1.0"),
    id: z.string().min(1),
    songId: z.string().min(1),
    title: z.string().min(1),
    source: LessonSourceSchema,
    modelUsed: z.string().min(1).optional(),
    costEstimateUsd: z.number().finite().nonnegative().optional(),
    tuning: z
      .array(z.number().int().min(MIN_MIDI_PITCH).max(MAX_MIDI_PITCH))
      .min(4)
      .max(8),
    capo: z.number().int().min(0).max(MAX_FRET),
    tempoMap: LessonTempoMapSchema,
    sections: z.array(LessonSectionSchema),
    cues: z.array(PracticeCueSchema),
    notes: z.array(LessonNoteSchema),
    tracks: z.array(LessonTrackSchema).min(1).optional(),
    activeTrackIndex: z.number().int().min(0).optional(),
    syncAnchors: z.array(TabAudioSyncAnchorSchema).optional(),
    importedSource: ImportedTabSourceSchema.optional(),
  })
  .superRefine((doc, ctx) => {
    const stringCount = doc.tuning.length;
    doc.notes.forEach((note, index) => {
      if (note.string > stringCount) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Note string ${note.string} exceeds tuning string count (${stringCount})`,
          path: ["notes", index, "string"],
        });
      }
    });
    if (doc.tracks) {
      doc.tracks.forEach((track, tIdx) => {
        const trackStrings = track.tuning.length;
        track.notes.forEach((note, nIdx) => {
          if (note.string > trackStrings) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: `Track "${track.name}" note string ${note.string} exceeds track tuning string count (${trackStrings})`,
              path: ["tracks", tIdx, "notes", nIdx, "string"],
            });
          }
        });
      });
    }
  });

export type LessonDocument = z.infer<typeof LessonDocumentSchema>;

/**
 * Serialize a validated LessonDocument to canonical JSON (foundation for Phase 3 .glesson export).
 */
export function serializeLessonDocument(doc: LessonDocument): string {
  const validated = LessonDocumentSchema.parse(doc);
  return JSON.stringify(validated, null, 2);
}

/**
 * Parse and validate a LessonDocument from raw JSON string or object.
 */
export function parseLessonDocument(input: string | unknown): LessonDocument {
  const raw = typeof input === "string" ? (JSON.parse(input) as unknown) : input;
  return LessonDocumentSchema.parse(raw);
}

/**
 * Built-in sample lesson fixture for initial workspace inspection and tests.
 */
export function createSampleLessonDocument(): LessonDocument {
  return LessonDocumentSchema.parse({
    version: "1.0",
    id: "lesson-sample-fusion-01",
    songId: "song-sample-fusion-01",
    title: "D Dorian Legato & Singing Bend Study",
    source: "local",
    tuning: [...STANDARD_GUITAR_TUNING],
    capo: 0,
    tempoMap: {
      bpmEstimate: 108,
      timeSignature: [4, 4],
      beats: [
        { time: 0.0, bar: 1, beat: 1 },
        { time: 0.556, bar: 1, beat: 2 },
        { time: 1.111, bar: 1, beat: 3 },
        { time: 1.667, bar: 1, beat: 4 },
        { time: 2.222, bar: 2, beat: 1 },
        { time: 2.778, bar: 2, beat: 2 },
        { time: 3.333, bar: 2, beat: 3 },
        { time: 3.889, bar: 2, beat: 4 },
      ],
    },
    sections: [
      { id: "sec-phrase-a", name: "Bar 1-2 Legato Ascent", startTime: 0, endTime: 4.444 },
      { id: "sec-phrase-b", name: "Bar 3-4 Target Bend & Vibrato", startTime: 4.444, endTime: 8.888 },
    ],
    cues: [
      { time: 0.0, bar: 1, text: "Light hybrid pick into 3-note-per-string hammer-ons" },
      { time: 4.444, bar: 3, text: "Whole-step bend on B-string fret 13 to E5; settle into 5.5 Hz vibrato" },
    ],
    notes: [
      {
        id: "n-1",
        startBeat: 0,
        startTime: 0.0,
        durationBeats: 0.5,
        string: 4,
        fret: 12,
        midiPitch: 62,
        techniques: [],
        leftFinger: 1,
        rightFinger: "down",
        fingeringSource: "inferred",
        confidence: 0.96,
      },
      {
        id: "n-2",
        startBeat: 0.5,
        startTime: 0.278,
        durationBeats: 0.5,
        string: 4,
        fret: 14,
        midiPitch: 64,
        techniques: ["hammer_on"],
        leftFinger: 3,
        fingeringSource: "inferred",
        confidence: 0.94,
      },
      {
        id: "n-3",
        startBeat: 1.0,
        startTime: 0.556,
        durationBeats: 0.5,
        string: 4,
        fret: 15,
        midiPitch: 65,
        techniques: ["hammer_on"],
        leftFinger: 4,
        fingeringSource: "inferred",
        confidence: 0.93,
      },
      {
        id: "n-4",
        startBeat: 1.5,
        startTime: 0.833,
        durationBeats: 1.0,
        string: 3,
        fret: 12,
        midiPitch: 67,
        techniques: [],
        leftFinger: 1,
        rightFinger: "hybrid",
        fingeringSource: "inferred",
        confidence: 0.97,
      },
      {
        id: "n-5",
        startBeat: 2.5,
        startTime: 1.389,
        durationBeats: 1.5,
        string: 2,
        fret: 13,
        midiPitch: 72,
        techniques: ["bend", "vibrato"],
        bendSemitones: 2,
        leftFinger: 3,
        rightFinger: "down",
        fingeringSource: "visible",
        confidence: 0.91,
      },
    ],
  });
}
