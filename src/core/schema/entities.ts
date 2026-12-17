import { z } from "zod";
import {
  MAX_FRET,
  MAX_GUITAR_STRING,
  MAX_MIDI_PITCH,
  MIN_FRET,
  MIN_GUITAR_STRING,
  MIN_MIDI_PITCH,
} from "../music/constants";
import {
  LeftFingerSchema,
  LessonSectionSchema,
  LessonSourceSchema,
  PracticeCueSchema,
  RightFingerSchema,
  TechniqueSchema,
  TempoBeatSchema,
} from "./lesson";

const IsoTimestampSchema = z.string().min(1);

// 1. Song
export const SongSourceTypeSchema = z.enum(["file", "suno", "url"]);
export const SongSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  artist: z.string().nullable(),
  source_type: SongSourceTypeSchema,
  file_path: z.string().min(1),
  duration: z.number().finite().nonnegative(),
  tempo_map_id: z.string().min(1).nullable(),
  key: z.string().nullable(),
  created_at: IsoTimestampSchema,
});
export type Song = z.infer<typeof SongSchema>;

// 2. Stem
export const StemKindSchema = z.enum([
  "guitar",
  "bass",
  "drums",
  "vocals",
  "piano",
  "other",
]);
export const StemSchema = z.object({
  id: z.string().min(1),
  song_id: z.string().min(1),
  kind: StemKindSchema,
  file_path: z.string().min(1),
  model: z.string().min(1),
  created_at: IsoTimestampSchema,
});
export type Stem = z.infer<typeof StemSchema>;

// 3. TempoMap
export const TempoMapSchema = z.object({
  id: z.string().min(1),
  song_id: z.string().min(1),
  beats_json: z.array(TempoBeatSchema),
  bpm_estimate: z.number().finite().min(20).max(360),
  time_signature: z.string().min(3),
});
export type TempoMap = z.infer<typeof TempoMapSchema>;

// 4. Marker
export const MarkerSchema = z
  .object({
    id: z.string().min(1),
    song_id: z.string().min(1),
    name: z.string().min(1),
    start_time: z.number().finite().nonnegative(),
    end_time: z.number().finite().nonnegative(),
  })
  .refine((m) => m.end_time >= m.start_time, {
    message: "Marker end_time must be >= start_time",
    path: ["end_time"],
  });
export type Marker = z.infer<typeof MarkerSchema>;

// 5. Loop
export const LoopSchema = z
  .object({
    id: z.string().min(1),
    song_id: z.string().min(1),
    lesson_id: z.string().min(1).nullable(),
    start_time: z.number().finite().nonnegative(),
    end_time: z.number().finite().nonnegative(),
    speed: z.number().finite().min(0.25).max(1.0),
    label: z.string().min(1),
  })
  .refine((l) => l.end_time >= l.start_time, {
    message: "Loop end_time must be >= start_time",
    path: ["end_time"],
  });
export type Loop = z.infer<typeof LoopSchema>;

// 6. Lesson
export const LessonSchema = z.object({
  id: z.string().min(1),
  song_id: z.string().min(1),
  title: z.string().min(1),
  source: LessonSourceSchema,
  model_used: z.string().nullable(),
  cost_estimate: z.number().finite().nonnegative().nullable(),
  tab_id: z.string().min(1),
  sections_json: z.array(LessonSectionSchema),
  cues_json: z.array(PracticeCueSchema),
  created_at: IsoTimestampSchema,
});
export type Lesson = z.infer<typeof LessonSchema>;

// 7. Tab
export const TabFormatSchema = z.enum(["internal", "gp", "musicxml", "ascii"]);
export const TabSchema = z.object({
  id: z.string().min(1),
  format: TabFormatSchema,
  data_json: z.record(z.string(), z.unknown()),
  file_path: z.string().nullable(),
  tuning_json: z
    .array(z.number().int().min(MIN_MIDI_PITCH).max(MAX_MIDI_PITCH))
    .min(4)
    .max(8),
  capo: z.number().int().min(0).max(MAX_FRET),
});
export type Tab = z.infer<typeof TabSchema>;

// 8. TabNote
export const TabNoteSchema = z.object({
  id: z.string().min(1),
  tab_id: z.string().min(1),
  start_beat: z.number().finite().nonnegative(),
  duration: z.number().finite().positive(),
  string: z.number().int().min(MIN_GUITAR_STRING).max(MAX_GUITAR_STRING),
  fret: z.number().int().min(MIN_FRET).max(MAX_FRET),
  midi_pitch: z.number().int().min(MIN_MIDI_PITCH).max(MAX_MIDI_PITCH),
  techniques_json: z.array(TechniqueSchema),
  left_finger: LeftFingerSchema.nullable(),
  right_finger: RightFingerSchema.nullable(),
  confidence: z.number().finite().min(0).max(1),
});
export type TabNote = z.infer<typeof TabNoteSchema>;

// 9. Progression
export const ProgressionChordSchema = z.object({
  symbol: z.string().min(1),
  beats: z.number().finite().positive(),
});
export const ProgressionBarSchema = z.object({
  chords: z.array(ProgressionChordSchema).min(1),
});
export const ProgressionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  key: z.string().min(1),
  bars_json: z.array(ProgressionBarSchema).min(1),
  style: z.string().min(1),
});
export type Progression = z.infer<typeof ProgressionSchema>;

// 10. Phrase
export const PhraseSchema = z.object({
  id: z.string().min(1),
  progression_id: z.string().min(1),
  style: z.string().min(1),
  difficulty: z.number().int().min(1).max(5),
  position: z.string().min(1),
  notes_json: z.array(z.record(z.string(), z.unknown())),
  fingerprint: z.string().min(1),
  favorite: z.boolean(),
  created_at: IsoTimestampSchema,
});
export type Phrase = z.infer<typeof PhraseSchema>;

// 11. Drill
export const DrillTypeSchema = z.enum([
  "bend",
  "vibrato",
  "legato",
  "timing",
  "rhythm",
  "chord_vocabulary",
  "call_response",
  "ear",
]);
export const DrillSchema = z.object({
  id: z.string().min(1),
  type: DrillTypeSchema,
  settings_json: z.record(z.string(), z.unknown()),
});
export type Drill = z.infer<typeof DrillSchema>;

// 12. PracticeSession
export const PracticeSessionSchema = z.object({
  id: z.string().min(1),
  started_at: IsoTimestampSchema,
  ended_at: IsoTimestampSchema.nullable(),
  plan_json: z.record(z.string(), z.unknown()),
  notes: z.string().nullable(),
});
export type PracticeSession = z.infer<typeof PracticeSessionSchema>;

// 13. Attempt
export const TargetTypeSchema = z.enum(["lesson", "drill", "phrase", "song"]);
export const AttemptSchema = z.object({
  id: z.string().min(1),
  session_id: z.string().min(1),
  target_type: TargetTypeSchema,
  target_id: z.string().min(1),
  tempo: z.number().finite().positive(),
  speed: z.number().finite().min(0.25).max(1.0),
  recording_path: z.string().nullable(),
  created_at: IsoTimestampSchema,
});
export type Attempt = z.infer<typeof AttemptSchema>;

// 14. NoteResult
export const NoteResultSchema = z.object({
  id: z.string().min(1),
  attempt_id: z.string().min(1),
  expected_note_id: z.string().nullable(),
  detected_pitch: z.number().finite().nullable(),
  cents_error: z.number().finite().nullable(),
  onset_offset_ms: z.number().finite().nullable(),
  detected: z.boolean(),
  confidence: z.number().finite().min(0).max(1),
});
export type NoteResult = z.infer<typeof NoteResultSchema>;

// 15. AttemptScore
export const AttemptScoreSchema = z.object({
  attempt_id: z.string().min(1),
  pitch_accuracy: z.number().finite().min(0).max(100).nullable(),
  bend_accuracy: z.number().finite().min(0).max(100).nullable(),
  vibrato_score: z.number().finite().min(0).max(100).nullable(),
  timing_offset_ms: z.number().finite().nullable(),
  timing_sd_ms: z.number().finite().nonnegative().nullable(),
  legato_evenness: z.number().finite().min(0).max(100).nullable(),
  chord_tone_targeting: z.number().finite().min(0).max(100).nullable(),
  overall: z.number().finite().min(0).max(100),
});
export type AttemptScore = z.infer<typeof AttemptScoreSchema>;

// 16. SkillSnapshot
export const SkillSnapshotSchema = z.object({
  id: z.string().min(1),
  date: z.string().min(1),
  skill: z.string().min(1),
  value: z.number().finite(),
});
export type SkillSnapshot = z.infer<typeof SkillSnapshotSchema>;

// 17. ReviewItem
export const ReviewItemSchema = z.object({
  id: z.string().min(1),
  target_type: TargetTypeSchema,
  target_id: z.string().min(1),
  due_at: IsoTimestampSchema,
  interval: z.number().finite().nonnegative(),
  ease: z.number().finite().min(1.0),
  last_score: z.number().finite().min(0).max(100).nullable(),
});
export type ReviewItem = z.infer<typeof ReviewItemSchema>;

// 18. BackingTrack
export const BackingSourceSchema = z.enum(["builtin", "generated"]);
export const BackingTrackSchema = z.object({
  id: z.string().min(1),
  source: BackingSourceSchema,
  progression_id: z.string().nullable(),
  riff_attempt_id: z.string().nullable(),
  stems_json: z.array(z.record(z.string(), z.unknown())),
  tempo: z.number().finite().positive(),
  key: z.string().min(1),
});
export type BackingTrack = z.infer<typeof BackingTrackSchema>;

// 19. VideoRecording
export const VideoRecordingSchema = z.object({
  id: z.string().min(1),
  attempt_id: z.string().min(1),
  file_path: z.string().min(1),
  overlays_json: z.record(z.string(), z.unknown()),
});
export type VideoRecording = z.infer<typeof VideoRecordingSchema>;

// 20. DeviceProfile
export const DeviceProfileSchema = z.object({
  id: z.string().min(1),
  input_device: z.string().min(1),
  channel: z.number().int().min(0),
  input_latency_ms: z.number().finite().nonnegative(),
  output_latency_ms: z.number().finite().nonnegative(),
});
export type DeviceProfile = z.infer<typeof DeviceProfileSchema>;

// 21. AIUsage — enforces strict AI model policy (OpenAI, Gemini, xAI, local only)
export const ApprovedAIProviderSchema = z.enum([
  "openai",
  "gemini",
  "xai",
  "local",
]);
export type ApprovedAIProvider = z.infer<typeof ApprovedAIProviderSchema>;

export const AIUsageSchema = z.object({
  id: z.string().min(1),
  provider: ApprovedAIProviderSchema,
  model: z.string().min(1),
  feature: z.string().min(1),
  input_tokens: z.number().int().nonnegative(),
  output_tokens: z.number().int().nonnegative(),
  cost_estimate: z.number().finite().nonnegative(),
  created_at: IsoTimestampSchema,
});
export type AIUsage = z.infer<typeof AIUsageSchema>;

export const ENTITY_TABLE_NAMES = [
  "songs",
  "stems",
  "tempo_maps",
  "markers",
  "loops",
  "lessons",
  "tabs",
  "tab_notes",
  "progressions",
  "phrases",
  "drills",
  "practice_sessions",
  "attempts",
  "note_results",
  "attempt_scores",
  "skill_snapshots",
  "review_items",
  "backing_tracks",
  "video_recordings",
  "device_profiles",
  "ai_usage",
] as const;

export type EntityTableName = (typeof ENTITY_TABLE_NAMES)[number];
