import {
  AIUsage,
  AIUsageSchema,
  Attempt,
  AttemptSchema,
  AttemptScore,
  AttemptScoreSchema,
  BackingTrack,
  BackingTrackSchema,
  DeviceProfile,
  DeviceProfileSchema,
  Drill,
  DrillSchema,
  Lesson,
  LessonSchema,
  Loop,
  LoopSchema,
  Marker,
  MarkerSchema,
  NoteResult,
  NoteResultSchema,
  Phrase,
  PhraseSchema,
  PracticeSession,
  PracticeSessionSchema,
  Progression,
  ProgressionSchema,
  ReviewItem,
  ReviewItemSchema,
  SkillSnapshot,
  SkillSnapshotSchema,
  Song,
  SongSchema,
  Stem,
  StemSchema,
  Tab,
  TabNote,
  TabNoteSchema,
  TabSchema,
  TempoMap,
  TempoMapSchema,
  VideoRecording,
  VideoRecordingSchema,
} from "../schema/entities";
import type { SqlDatabaseAdapter } from "./migrations";

type Row = Record<string, unknown>;

function parseJson<T>(raw: unknown): T {
  if (typeof raw !== "string") {
    throw new Error("Expected JSON string from SQLite column");
  }
  return JSON.parse(raw) as T;
}

function parseLeftFinger(raw: unknown): TabNote["left_finger"] {
  if (raw === null || raw === undefined) return null;
  if (raw === "T") return "T";
  const num = Number(raw);
  if (num === 1 || num === 2 || num === 3 || num === 4) return num;
  return null;
}

/**
 * Strongly-typed CRUD repository for all 21 Guitar Home entities.
 * Pure TypeScript — operates over any SqlDatabaseAdapter (SQLite WASM or Node SQLite).
 */
export class GuitarHomeRepository {
  public constructor(private readonly db: SqlDatabaseAdapter) {}

  // 1. Song
  public readonly songs = {
    create: (input: Song): Song => {
      const v = SongSchema.parse(input);
      this.db.run(
        `INSERT INTO songs (id, title, artist, source_type, file_path, duration, tempo_map_id, key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.title,
          v.artist,
          v.source_type,
          v.file_path,
          v.duration,
          v.tempo_map_id,
          v.key,
          v.created_at,
        ],
      );
      return v;
    },
    getById: (id: string): Song | null => {
      const row = this.db.get<Row>("SELECT * FROM songs WHERE id = ?", [id]);
      return row ? SongSchema.parse(row) : null;
    },
    list: (): Song[] =>
      this.db
        .query<Row>("SELECT * FROM songs ORDER BY created_at DESC")
        .map((r) => SongSchema.parse(r)),
    update: (input: Song): Song => {
      const v = SongSchema.parse(input);
      this.db.run(
        `UPDATE songs
         SET title = ?, artist = ?, source_type = ?, file_path = ?, duration = ?, tempo_map_id = ?, key = ?
         WHERE id = ?`,
        [
          v.title,
          v.artist,
          v.source_type,
          v.file_path,
          v.duration,
          v.tempo_map_id,
          v.key,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM songs WHERE id = ?", [id]);
    },
  };

  // 2. Stem
  public readonly stems = {
    create: (input: Stem): Stem => {
      const v = StemSchema.parse(input);
      this.db.run(
        `INSERT INTO stems (id, song_id, kind, file_path, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [v.id, v.song_id, v.kind, v.file_path, v.model, v.created_at],
      );
      return v;
    },
    getById: (id: string): Stem | null => {
      const row = this.db.get<Row>("SELECT * FROM stems WHERE id = ?", [id]);
      return row ? StemSchema.parse(row) : null;
    },
    listBySong: (songId: string): Stem[] =>
      this.db
        .query<Row>("SELECT * FROM stems WHERE song_id = ? ORDER BY kind ASC", [
          songId,
        ])
        .map((r) => StemSchema.parse(r)),
    update: (input: Stem): Stem => {
      const v = StemSchema.parse(input);
      this.db.run(
        `UPDATE stems SET kind = ?, file_path = ?, model = ? WHERE id = ?`,
        [v.kind, v.file_path, v.model, v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM stems WHERE id = ?", [id]);
    },
  };

  // 3. TempoMap
  public readonly tempoMaps = {
    create: (input: TempoMap): TempoMap => {
      const v = TempoMapSchema.parse(input);
      this.db.run(
        `INSERT INTO tempo_maps (id, song_id, beats_json, bpm_estimate, time_signature)
         VALUES (?, ?, ?, ?, ?)`,
        [
          v.id,
          v.song_id,
          JSON.stringify(v.beats_json),
          v.bpm_estimate,
          v.time_signature,
        ],
      );
      return v;
    },
    getById: (id: string): TempoMap | null => {
      const row = this.db.get<Row>("SELECT * FROM tempo_maps WHERE id = ?", [
        id,
      ]);
      if (!row) return null;
      return TempoMapSchema.parse({
        ...row,
        beats_json: parseJson(row.beats_json),
      });
    },
    listBySong: (songId: string): TempoMap[] =>
      this.db
        .query<Row>("SELECT * FROM tempo_maps WHERE song_id = ?", [songId])
        .map((row) =>
          TempoMapSchema.parse({
            ...row,
            beats_json: parseJson(row.beats_json),
          }),
        ),
    update: (input: TempoMap): TempoMap => {
      const v = TempoMapSchema.parse(input);
      this.db.run(
        `UPDATE tempo_maps SET beats_json = ?, bpm_estimate = ?, time_signature = ? WHERE id = ?`,
        [
          JSON.stringify(v.beats_json),
          v.bpm_estimate,
          v.time_signature,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM tempo_maps WHERE id = ?", [id]);
    },
  };

  // 4. Marker
  public readonly markers = {
    create: (input: Marker): Marker => {
      const v = MarkerSchema.parse(input);
      this.db.run(
        `INSERT INTO markers (id, song_id, name, start_time, end_time)
         VALUES (?, ?, ?, ?, ?)`,
        [v.id, v.song_id, v.name, v.start_time, v.end_time],
      );
      return v;
    },
    getById: (id: string): Marker | null => {
      const row = this.db.get<Row>("SELECT * FROM markers WHERE id = ?", [id]);
      return row ? MarkerSchema.parse(row) : null;
    },
    listBySong: (songId: string): Marker[] =>
      this.db
        .query<Row>(
          "SELECT * FROM markers WHERE song_id = ? ORDER BY start_time ASC",
          [songId],
        )
        .map((r) => MarkerSchema.parse(r)),
    update: (input: Marker): Marker => {
      const v = MarkerSchema.parse(input);
      this.db.run(
        `UPDATE markers SET name = ?, start_time = ?, end_time = ? WHERE id = ?`,
        [v.name, v.start_time, v.end_time, v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM markers WHERE id = ?", [id]);
    },
  };

  // 5. Loop
  public readonly loops = {
    create: (input: Loop): Loop => {
      const v = LoopSchema.parse(input);
      this.db.run(
        `INSERT INTO loops (id, song_id, lesson_id, start_time, end_time, speed, label)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.song_id,
          v.lesson_id,
          v.start_time,
          v.end_time,
          v.speed,
          v.label,
        ],
      );
      return v;
    },
    getById: (id: string): Loop | null => {
      const row = this.db.get<Row>("SELECT * FROM loops WHERE id = ?", [id]);
      return row ? LoopSchema.parse(row) : null;
    },
    listBySong: (songId: string): Loop[] =>
      this.db
        .query<Row>(
          "SELECT * FROM loops WHERE song_id = ? ORDER BY start_time ASC",
          [songId],
        )
        .map((r) => LoopSchema.parse(r)),
    list: (): Loop[] =>
      this.db
        .query<Row>("SELECT * FROM loops ORDER BY song_id ASC, start_time ASC")
        .map((r) => LoopSchema.parse(r)),
    update: (input: Loop): Loop => {
      const v = LoopSchema.parse(input);
      this.db.run(
        `UPDATE loops SET lesson_id = ?, start_time = ?, end_time = ?, speed = ?, label = ? WHERE id = ?`,
        [v.lesson_id, v.start_time, v.end_time, v.speed, v.label, v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM loops WHERE id = ?", [id]);
    },
  };

  // 6. Lesson
  public readonly lessons = {
    create: (input: Lesson): Lesson => {
      const v = LessonSchema.parse(input);
      this.db.run(
        `INSERT INTO lessons (id, song_id, title, source, model_used, cost_estimate, tab_id, sections_json, cues_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.song_id,
          v.title,
          v.source,
          v.model_used,
          v.cost_estimate,
          v.tab_id,
          JSON.stringify(v.sections_json),
          JSON.stringify(v.cues_json),
          v.created_at,
        ],
      );
      return v;
    },
    getById: (id: string): Lesson | null => {
      const row = this.db.get<Row>("SELECT * FROM lessons WHERE id = ?", [id]);
      if (!row) return null;
      return LessonSchema.parse({
        ...row,
        sections_json: parseJson(row.sections_json),
        cues_json: parseJson(row.cues_json),
      });
    },
    listBySong: (songId: string): Lesson[] =>
      this.db
        .query<Row>(
          "SELECT * FROM lessons WHERE song_id = ? ORDER BY created_at DESC",
          [songId],
        )
        .map((row) =>
          LessonSchema.parse({
            ...row,
            sections_json: parseJson(row.sections_json),
            cues_json: parseJson(row.cues_json),
          }),
        ),
    list: (): Lesson[] =>
      this.db
        .query<Row>("SELECT * FROM lessons ORDER BY created_at DESC")
        .map((row) =>
          LessonSchema.parse({
            ...row,
            sections_json: parseJson(row.sections_json),
            cues_json: parseJson(row.cues_json),
          }),
        ),
    update: (input: Lesson): Lesson => {
      const v = LessonSchema.parse(input);
      this.db.run(
        `UPDATE lessons
         SET title = ?, source = ?, model_used = ?, cost_estimate = ?, sections_json = ?, cues_json = ?
         WHERE id = ?`,
        [
          v.title,
          v.source,
          v.model_used,
          v.cost_estimate,
          JSON.stringify(v.sections_json),
          JSON.stringify(v.cues_json),
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM lessons WHERE id = ?", [id]);
    },
  };

  // 7. Tab
  public readonly tabs = {
    create: (input: Tab): Tab => {
      const v = TabSchema.parse(input);
      this.db.run(
        `INSERT INTO tabs (id, format, data_json, file_path, tuning_json, capo)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.format,
          JSON.stringify(v.data_json),
          v.file_path,
          JSON.stringify(v.tuning_json),
          v.capo,
        ],
      );
      return v;
    },
    getById: (id: string): Tab | null => {
      const row = this.db.get<Row>("SELECT * FROM tabs WHERE id = ?", [id]);
      if (!row) return null;
      return TabSchema.parse({
        ...row,
        data_json: parseJson(row.data_json),
        tuning_json: parseJson(row.tuning_json),
      });
    },
    list: (): Tab[] =>
      this.db.query<Row>("SELECT * FROM tabs").map((row) =>
        TabSchema.parse({
          ...row,
          data_json: parseJson(row.data_json),
          tuning_json: parseJson(row.tuning_json),
        }),
      ),
    update: (input: Tab): Tab => {
      const v = TabSchema.parse(input);
      this.db.run(
        `UPDATE tabs SET format = ?, data_json = ?, file_path = ?, tuning_json = ?, capo = ? WHERE id = ?`,
        [
          v.format,
          JSON.stringify(v.data_json),
          v.file_path,
          JSON.stringify(v.tuning_json),
          v.capo,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM tabs WHERE id = ?", [id]);
    },
  };

  // 8. TabNote
  public readonly tabNotes = {
    create: (input: TabNote): TabNote => {
      const v = TabNoteSchema.parse(input);
      this.db.run(
        `INSERT INTO tab_notes (id, tab_id, start_beat, duration, string, fret, midi_pitch, techniques_json, left_finger, right_finger, confidence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.tab_id,
          v.start_beat,
          v.duration,
          v.string,
          v.fret,
          v.midi_pitch,
          JSON.stringify(v.techniques_json),
          v.left_finger === null ? null : String(v.left_finger),
          v.right_finger,
          v.confidence,
        ],
      );
      return v;
    },
    getById: (id: string): TabNote | null => {
      const row = this.db.get<Row>("SELECT * FROM tab_notes WHERE id = ?", [
        id,
      ]);
      if (!row) return null;
      return TabNoteSchema.parse({
        ...row,
        techniques_json: parseJson(row.techniques_json),
        left_finger: parseLeftFinger(row.left_finger),
      });
    },
    listByTab: (tabId: string): TabNote[] =>
      this.db
        .query<Row>(
          "SELECT * FROM tab_notes WHERE tab_id = ? ORDER BY start_beat ASC",
          [tabId],
        )
        .map((row) =>
          TabNoteSchema.parse({
            ...row,
            techniques_json: parseJson(row.techniques_json),
            left_finger: parseLeftFinger(row.left_finger),
          }),
        ),
    update: (input: TabNote): TabNote => {
      const v = TabNoteSchema.parse(input);
      this.db.run(
        `UPDATE tab_notes
         SET start_beat = ?, duration = ?, string = ?, fret = ?, midi_pitch = ?, techniques_json = ?, left_finger = ?, right_finger = ?, confidence = ?
         WHERE id = ?`,
        [
          v.start_beat,
          v.duration,
          v.string,
          v.fret,
          v.midi_pitch,
          JSON.stringify(v.techniques_json),
          v.left_finger === null ? null : String(v.left_finger),
          v.right_finger,
          v.confidence,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM tab_notes WHERE id = ?", [id]);
    },
  };

  // 9. Progression
  public readonly progressions = {
    create: (input: Progression): Progression => {
      const v = ProgressionSchema.parse(input);
      this.db.run(
        `INSERT INTO progressions (id, name, key, bars_json, style) VALUES (?, ?, ?, ?, ?)`,
        [v.id, v.name, v.key, JSON.stringify(v.bars_json), v.style],
      );
      return v;
    },
    getById: (id: string): Progression | null => {
      const row = this.db.get<Row>("SELECT * FROM progressions WHERE id = ?", [
        id,
      ]);
      if (!row) return null;
      return ProgressionSchema.parse({
        ...row,
        bars_json: parseJson(row.bars_json),
      });
    },
    list: (): Progression[] =>
      this.db
        .query<Row>("SELECT * FROM progressions ORDER BY name ASC")
        .map((row) =>
          ProgressionSchema.parse({
            ...row,
            bars_json: parseJson(row.bars_json),
          }),
        ),
    update: (input: Progression): Progression => {
      const v = ProgressionSchema.parse(input);
      this.db.run(
        `UPDATE progressions SET name = ?, key = ?, bars_json = ?, style = ? WHERE id = ?`,
        [v.name, v.key, JSON.stringify(v.bars_json), v.style, v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM progressions WHERE id = ?", [id]);
    },
  };

  // 10. Phrase
  public readonly phrases = {
    create: (input: Phrase): Phrase => {
      const v = PhraseSchema.parse(input);
      this.db.run(
        `INSERT INTO phrases (id, progression_id, style, difficulty, position, notes_json, fingerprint, favorite, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.progression_id,
          v.style,
          v.difficulty,
          v.position,
          JSON.stringify(v.notes_json),
          v.fingerprint,
          v.favorite ? 1 : 0,
          v.created_at,
        ],
      );
      return v;
    },
    getById: (id: string): Phrase | null => {
      const row = this.db.get<Row>("SELECT * FROM phrases WHERE id = ?", [id]);
      if (!row) return null;
      return PhraseSchema.parse({
        ...row,
        notes_json: parseJson(row.notes_json),
        favorite: Boolean(row.favorite),
      });
    },
    listByProgression: (progressionId: string): Phrase[] =>
      this.db
        .query<Row>(
          "SELECT * FROM phrases WHERE progression_id = ? ORDER BY created_at DESC",
          [progressionId],
        )
        .map((row) =>
          PhraseSchema.parse({
            ...row,
            notes_json: parseJson(row.notes_json),
            favorite: Boolean(row.favorite),
          }),
        ),
    list: (): Phrase[] =>
      this.db
        .query<Row>("SELECT * FROM phrases ORDER BY created_at DESC")
        .map((row) =>
          PhraseSchema.parse({
            ...row,
            notes_json: parseJson(row.notes_json),
            favorite: Boolean(row.favorite),
          }),
        ),
    update: (input: Phrase): Phrase => {
      const v = PhraseSchema.parse(input);
      this.db.run(
        `UPDATE phrases
         SET style = ?, difficulty = ?, position = ?, notes_json = ?, fingerprint = ?, favorite = ?
         WHERE id = ?`,
        [
          v.style,
          v.difficulty,
          v.position,
          JSON.stringify(v.notes_json),
          v.fingerprint,
          v.favorite ? 1 : 0,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM phrases WHERE id = ?", [id]);
    },
  };

  // 11. Drill
  public readonly drills = {
    create: (input: Drill): Drill => {
      const v = DrillSchema.parse(input);
      this.db.run(
        `INSERT INTO drills (id, type, settings_json) VALUES (?, ?, ?)`,
        [v.id, v.type, JSON.stringify(v.settings_json)],
      );
      return v;
    },
    getById: (id: string): Drill | null => {
      const row = this.db.get<Row>("SELECT * FROM drills WHERE id = ?", [id]);
      if (!row) return null;
      return DrillSchema.parse({
        ...row,
        settings_json: parseJson(row.settings_json),
      });
    },
    list: (): Drill[] =>
      this.db.query<Row>("SELECT * FROM drills").map((row) =>
        DrillSchema.parse({
          ...row,
          settings_json: parseJson(row.settings_json),
        }),
      ),
    update: (input: Drill): Drill => {
      const v = DrillSchema.parse(input);
      this.db.run(`UPDATE drills SET type = ?, settings_json = ? WHERE id = ?`, [
        v.type,
        JSON.stringify(v.settings_json),
        v.id,
      ]);
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM drills WHERE id = ?", [id]);
    },
  };

  // 12. PracticeSession
  public readonly practiceSessions = {
    create: (input: PracticeSession): PracticeSession => {
      const v = PracticeSessionSchema.parse(input);
      this.db.run(
        `INSERT INTO practice_sessions (id, started_at, ended_at, plan_json, notes)
         VALUES (?, ?, ?, ?, ?)`,
        [
          v.id,
          v.started_at,
          v.ended_at,
          JSON.stringify(v.plan_json),
          v.notes,
        ],
      );
      return v;
    },
    getById: (id: string): PracticeSession | null => {
      const row = this.db.get<Row>(
        "SELECT * FROM practice_sessions WHERE id = ?",
        [id],
      );
      if (!row) return null;
      return PracticeSessionSchema.parse({
        ...row,
        plan_json: parseJson(row.plan_json),
      });
    },
    list: (): PracticeSession[] =>
      this.db
        .query<Row>(
          "SELECT * FROM practice_sessions ORDER BY started_at DESC",
        )
        .map((row) =>
          PracticeSessionSchema.parse({
            ...row,
            plan_json: parseJson(row.plan_json),
          }),
        ),
    update: (input: PracticeSession): PracticeSession => {
      const v = PracticeSessionSchema.parse(input);
      this.db.run(
        `UPDATE practice_sessions SET ended_at = ?, plan_json = ?, notes = ? WHERE id = ?`,
        [v.ended_at, JSON.stringify(v.plan_json), v.notes, v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM practice_sessions WHERE id = ?", [id]);
    },
  };

  // 13. Attempt
  public readonly attempts = {
    create: (input: Attempt): Attempt => {
      const v = AttemptSchema.parse(input);
      this.db.run(
        `INSERT INTO attempts (id, session_id, target_type, target_id, tempo, speed, recording_path, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.session_id,
          v.target_type,
          v.target_id,
          v.tempo,
          v.speed,
          v.recording_path,
          v.created_at,
        ],
      );
      return v;
    },
    getById: (id: string): Attempt | null => {
      const row = this.db.get<Row>("SELECT * FROM attempts WHERE id = ?", [id]);
      return row ? AttemptSchema.parse(row) : null;
    },
    listBySession: (sessionId: string): Attempt[] =>
      this.db
        .query<Row>(
          "SELECT * FROM attempts WHERE session_id = ? ORDER BY created_at DESC",
          [sessionId],
        )
        .map((r) => AttemptSchema.parse(r)),
    listByTarget: (
      targetType: Attempt["target_type"],
      targetId: string,
    ): Attempt[] =>
      this.db
        .query<Row>(
          "SELECT * FROM attempts WHERE target_type = ? AND target_id = ? ORDER BY created_at DESC",
          [targetType, targetId],
        )
        .map((r) => AttemptSchema.parse(r)),
    list: (): Attempt[] =>
      this.db
        .query<Row>("SELECT * FROM attempts ORDER BY created_at DESC")
        .map((r) => AttemptSchema.parse(r)),
    update: (input: Attempt): Attempt => {
      const v = AttemptSchema.parse(input);
      this.db.run(
        `UPDATE attempts SET tempo = ?, speed = ?, recording_path = ? WHERE id = ?`,
        [v.tempo, v.speed, v.recording_path, v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM attempts WHERE id = ?", [id]);
    },
  };

  // 14. NoteResult
  public readonly noteResults = {
    create: (input: NoteResult): NoteResult => {
      const v = NoteResultSchema.parse(input);
      this.db.run(
        `INSERT INTO note_results (id, attempt_id, expected_note_id, detected_pitch, cents_error, onset_offset_ms, detected, confidence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.attempt_id,
          v.expected_note_id,
          v.detected_pitch,
          v.cents_error,
          v.onset_offset_ms,
          v.detected ? 1 : 0,
          v.confidence,
        ],
      );
      return v;
    },
    getById: (id: string): NoteResult | null => {
      const row = this.db.get<Row>("SELECT * FROM note_results WHERE id = ?", [
        id,
      ]);
      if (!row) return null;
      return NoteResultSchema.parse({
        ...row,
        detected: Boolean(row.detected),
      });
    },
    listByAttempt: (attemptId: string): NoteResult[] =>
      this.db
        .query<Row>("SELECT * FROM note_results WHERE attempt_id = ?", [
          attemptId,
        ])
        .map((row) =>
          NoteResultSchema.parse({
            ...row,
            detected: Boolean(row.detected),
          }),
        ),
    update: (input: NoteResult): NoteResult => {
      const v = NoteResultSchema.parse(input);
      this.db.run(
        `UPDATE note_results
         SET expected_note_id = ?, detected_pitch = ?, cents_error = ?, onset_offset_ms = ?, detected = ?, confidence = ?
         WHERE id = ?`,
        [
          v.expected_note_id,
          v.detected_pitch,
          v.cents_error,
          v.onset_offset_ms,
          v.detected ? 1 : 0,
          v.confidence,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM note_results WHERE id = ?", [id]);
    },
  };

  // 15. AttemptScore (1-1 with Attempt, PK = attempt_id)
  public readonly attemptScores = {
    create: (input: AttemptScore): AttemptScore => {
      const v = AttemptScoreSchema.parse(input);
      this.db.run(
        `INSERT INTO attempt_scores (attempt_id, pitch_accuracy, bend_accuracy, vibrato_score, timing_offset_ms, timing_sd_ms, legato_evenness, chord_tone_targeting, overall)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.attempt_id,
          v.pitch_accuracy,
          v.bend_accuracy,
          v.vibrato_score,
          v.timing_offset_ms,
          v.timing_sd_ms,
          v.legato_evenness,
          v.chord_tone_targeting,
          v.overall,
        ],
      );
      return v;
    },
    getByAttemptId: (attemptId: string): AttemptScore | null => {
      const row = this.db.get<Row>(
        "SELECT * FROM attempt_scores WHERE attempt_id = ?",
        [attemptId],
      );
      return row ? AttemptScoreSchema.parse(row) : null;
    },
    list: (): AttemptScore[] =>
      this.db
        .query<Row>("SELECT * FROM attempt_scores")
        .map((r) => AttemptScoreSchema.parse(r)),
    update: (input: AttemptScore): AttemptScore => {
      const v = AttemptScoreSchema.parse(input);
      this.db.run(
        `UPDATE attempt_scores
         SET pitch_accuracy = ?, bend_accuracy = ?, vibrato_score = ?, timing_offset_ms = ?, timing_sd_ms = ?, legato_evenness = ?, chord_tone_targeting = ?, overall = ?
         WHERE attempt_id = ?`,
        [
          v.pitch_accuracy,
          v.bend_accuracy,
          v.vibrato_score,
          v.timing_offset_ms,
          v.timing_sd_ms,
          v.legato_evenness,
          v.chord_tone_targeting,
          v.overall,
          v.attempt_id,
        ],
      );
      return v;
    },
    delete: (attemptId: string): void => {
      this.db.run("DELETE FROM attempt_scores WHERE attempt_id = ?", [
        attemptId,
      ]);
    },
  };

  // 16. SkillSnapshot
  public readonly skillSnapshots = {
    create: (input: SkillSnapshot): SkillSnapshot => {
      const v = SkillSnapshotSchema.parse(input);
      this.db.run(
        `INSERT INTO skill_snapshots (id, date, skill, value) VALUES (?, ?, ?, ?)`,
        [v.id, v.date, v.skill, v.value],
      );
      return v;
    },
    getById: (id: string): SkillSnapshot | null => {
      const row = this.db.get<Row>(
        "SELECT * FROM skill_snapshots WHERE id = ?",
        [id],
      );
      return row ? SkillSnapshotSchema.parse(row) : null;
    },
    list: (): SkillSnapshot[] =>
      this.db
        .query<Row>("SELECT * FROM skill_snapshots ORDER BY date DESC")
        .map((r) => SkillSnapshotSchema.parse(r)),
    update: (input: SkillSnapshot): SkillSnapshot => {
      const v = SkillSnapshotSchema.parse(input);
      this.db.run(
        `UPDATE skill_snapshots SET date = ?, skill = ?, value = ? WHERE id = ?`,
        [v.date, v.skill, v.value, v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM skill_snapshots WHERE id = ?", [id]);
    },
  };

  // 17. ReviewItem
  public readonly reviewItems = {
    create: (input: ReviewItem): ReviewItem => {
      const v = ReviewItemSchema.parse(input);
      this.db.run(
        `INSERT INTO review_items (id, target_type, target_id, due_at, interval, ease, last_score)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.target_type,
          v.target_id,
          v.due_at,
          v.interval,
          v.ease,
          v.last_score,
        ],
      );
      return v;
    },
    getById: (id: string): ReviewItem | null => {
      const row = this.db.get<Row>("SELECT * FROM review_items WHERE id = ?", [
        id,
      ]);
      return row ? ReviewItemSchema.parse(row) : null;
    },
    getByTarget: (
      targetType: ReviewItem["target_type"],
      targetId: string,
    ): ReviewItem | null => {
      const row = this.db.get<Row>(
        "SELECT * FROM review_items WHERE target_type = ? AND target_id = ? LIMIT 1",
        [targetType, targetId],
      );
      return row ? ReviewItemSchema.parse(row) : null;
    },
    list: (): ReviewItem[] =>
      this.db
        .query<Row>("SELECT * FROM review_items ORDER BY due_at ASC")
        .map((r) => ReviewItemSchema.parse(r)),
    listDue: (asOfIso: string): ReviewItem[] =>
      this.db
        .query<Row>(
          "SELECT * FROM review_items WHERE due_at <= ? ORDER BY due_at ASC",
          [asOfIso],
        )
        .map((r) => ReviewItemSchema.parse(r)),
    update: (input: ReviewItem): ReviewItem => {
      const v = ReviewItemSchema.parse(input);
      this.db.run(
        `UPDATE review_items SET due_at = ?, interval = ?, ease = ?, last_score = ? WHERE id = ?`,
        [v.due_at, v.interval, v.ease, v.last_score, v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM review_items WHERE id = ?", [id]);
    },
  };

  // 18. BackingTrack
  public readonly backingTracks = {
    create: (input: BackingTrack): BackingTrack => {
      const v = BackingTrackSchema.parse(input);
      this.db.run(
        `INSERT INTO backing_tracks (id, source, progression_id, riff_attempt_id, stems_json, tempo, key)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.source,
          v.progression_id,
          v.riff_attempt_id,
          JSON.stringify(v.stems_json),
          v.tempo,
          v.key,
        ],
      );
      return v;
    },
    getById: (id: string): BackingTrack | null => {
      const row = this.db.get<Row>(
        "SELECT * FROM backing_tracks WHERE id = ?",
        [id],
      );
      if (!row) return null;
      return BackingTrackSchema.parse({
        ...row,
        stems_json: parseJson(row.stems_json),
      });
    },
    list: (): BackingTrack[] =>
      this.db.query<Row>("SELECT * FROM backing_tracks").map((row) =>
        BackingTrackSchema.parse({
          ...row,
          stems_json: parseJson(row.stems_json),
        }),
      ),
    update: (input: BackingTrack): BackingTrack => {
      const v = BackingTrackSchema.parse(input);
      this.db.run(
        `UPDATE backing_tracks
         SET source = ?, progression_id = ?, riff_attempt_id = ?, stems_json = ?, tempo = ?, key = ?
         WHERE id = ?`,
        [
          v.source,
          v.progression_id,
          v.riff_attempt_id,
          JSON.stringify(v.stems_json),
          v.tempo,
          v.key,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM backing_tracks WHERE id = ?", [id]);
    },
  };

  // 19. VideoRecording
  public readonly videoRecordings = {
    create: (input: VideoRecording): VideoRecording => {
      const v = VideoRecordingSchema.parse(input);
      this.db.run(
        `INSERT INTO video_recordings (id, attempt_id, file_path, overlays_json)
         VALUES (?, ?, ?, ?)`,
        [v.id, v.attempt_id, v.file_path, JSON.stringify(v.overlays_json)],
      );
      return v;
    },
    getById: (id: string): VideoRecording | null => {
      const row = this.db.get<Row>(
        "SELECT * FROM video_recordings WHERE id = ?",
        [id],
      );
      if (!row) return null;
      return VideoRecordingSchema.parse({
        ...row,
        overlays_json: parseJson(row.overlays_json),
      });
    },
    listByAttempt: (attemptId: string): VideoRecording[] =>
      this.db
        .query<Row>("SELECT * FROM video_recordings WHERE attempt_id = ?", [
          attemptId,
        ])
        .map((row) =>
          VideoRecordingSchema.parse({
            ...row,
            overlays_json: parseJson(row.overlays_json),
          }),
        ),
    list: (): VideoRecording[] =>
      this.db
        .query<Row>("SELECT * FROM video_recordings ORDER BY rowid DESC")
        .map((row) =>
          VideoRecordingSchema.parse({
            ...row,
            overlays_json: parseJson(row.overlays_json),
          }),
        ),
    update: (input: VideoRecording): VideoRecording => {
      const v = VideoRecordingSchema.parse(input);
      this.db.run(
        `UPDATE video_recordings SET file_path = ?, overlays_json = ? WHERE id = ?`,
        [v.file_path, JSON.stringify(v.overlays_json), v.id],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM video_recordings WHERE id = ?", [id]);
    },
  };

  // 20. DeviceProfile
  public readonly deviceProfiles = {
    create: (input: DeviceProfile): DeviceProfile => {
      const v = DeviceProfileSchema.parse(input);
      this.db.run(
        `INSERT INTO device_profiles (id, input_device, channel, input_latency_ms, output_latency_ms)
         VALUES (?, ?, ?, ?, ?)`,
        [
          v.id,
          v.input_device,
          v.channel,
          v.input_latency_ms,
          v.output_latency_ms,
        ],
      );
      return v;
    },
    getById: (id: string): DeviceProfile | null => {
      const row = this.db.get<Row>(
        "SELECT * FROM device_profiles WHERE id = ?",
        [id],
      );
      return row ? DeviceProfileSchema.parse(row) : null;
    },
    list: (): DeviceProfile[] =>
      this.db
        .query<Row>("SELECT * FROM device_profiles ORDER BY input_device ASC")
        .map((r) => DeviceProfileSchema.parse(r)),
    update: (input: DeviceProfile): DeviceProfile => {
      const v = DeviceProfileSchema.parse(input);
      this.db.run(
        `UPDATE device_profiles
         SET input_device = ?, channel = ?, input_latency_ms = ?, output_latency_ms = ?
         WHERE id = ?`,
        [
          v.input_device,
          v.channel,
          v.input_latency_ms,
          v.output_latency_ms,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM device_profiles WHERE id = ?", [id]);
    },
  };

  // 21. AIUsage
  public readonly aiUsage = {
    create: (input: AIUsage): AIUsage => {
      const v = AIUsageSchema.parse(input);
      this.db.run(
        `INSERT INTO ai_usage (id, provider, model, feature, input_tokens, output_tokens, cost_estimate, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          v.id,
          v.provider,
          v.model,
          v.feature,
          v.input_tokens,
          v.output_tokens,
          v.cost_estimate,
          v.created_at,
        ],
      );
      return v;
    },
    getById: (id: string): AIUsage | null => {
      const row = this.db.get<Row>("SELECT * FROM ai_usage WHERE id = ?", [id]);
      return row ? AIUsageSchema.parse(row) : null;
    },
    list: (): AIUsage[] =>
      this.db
        .query<Row>("SELECT * FROM ai_usage ORDER BY created_at DESC")
        .map((r) => AIUsageSchema.parse(r)),
    update: (input: AIUsage): AIUsage => {
      const v = AIUsageSchema.parse(input);
      this.db.run(
        `UPDATE ai_usage
         SET provider = ?, model = ?, feature = ?, input_tokens = ?, output_tokens = ?, cost_estimate = ?
         WHERE id = ?`,
        [
          v.provider,
          v.model,
          v.feature,
          v.input_tokens,
          v.output_tokens,
          v.cost_estimate,
          v.id,
        ],
      );
      return v;
    },
    delete: (id: string): void => {
      this.db.run("DELETE FROM ai_usage WHERE id = ?", [id]);
    },
  };
}
