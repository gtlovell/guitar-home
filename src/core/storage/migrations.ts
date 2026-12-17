export type SqlParam = string | number | null | Uint8Array;

export interface SqlDatabaseAdapter {
  exec(sql: string): void;
  run(sql: string, params?: readonly SqlParam[]): void;
  query<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): T[];
  get<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): T | null;
  transaction<T>(fn: () => T): T;
}

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "0001_initial_21_entity_schema",
    sql: `
      CREATE TABLE IF NOT EXISTS songs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        artist TEXT,
        source_type TEXT NOT NULL CHECK (source_type IN ('file', 'suno', 'url')),
        file_path TEXT NOT NULL,
        duration REAL NOT NULL CHECK (duration >= 0),
        tempo_map_id TEXT,
        key TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stems (
        id TEXT PRIMARY KEY,
        song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('guitar', 'bass', 'drums', 'vocals', 'piano', 'other')),
        file_path TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_stems_song_id ON stems(song_id);

      CREATE TABLE IF NOT EXISTS tempo_maps (
        id TEXT PRIMARY KEY,
        song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
        beats_json TEXT NOT NULL,
        bpm_estimate REAL NOT NULL CHECK (bpm_estimate >= 20 AND bpm_estimate <= 360),
        time_signature TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tempo_maps_song_id ON tempo_maps(song_id);

      CREATE TABLE IF NOT EXISTS markers (
        id TEXT PRIMARY KEY,
        song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        start_time REAL NOT NULL CHECK (start_time >= 0),
        end_time REAL NOT NULL CHECK (end_time >= start_time)
      );
      CREATE INDEX IF NOT EXISTS idx_markers_song_id ON markers(song_id);

      CREATE TABLE IF NOT EXISTS tabs (
        id TEXT PRIMARY KEY,
        format TEXT NOT NULL CHECK (format IN ('internal', 'gp', 'musicxml')),
        data_json TEXT NOT NULL,
        file_path TEXT,
        tuning_json TEXT NOT NULL,
        capo INTEGER NOT NULL DEFAULT 0 CHECK (capo >= 0 AND capo <= 24)
      );

      CREATE TABLE IF NOT EXISTS lessons (
        id TEXT PRIMARY KEY,
        song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('local', 'ai', 'import')),
        model_used TEXT,
        cost_estimate REAL CHECK (cost_estimate IS NULL OR cost_estimate >= 0),
        tab_id TEXT NOT NULL UNIQUE REFERENCES tabs(id) ON DELETE RESTRICT,
        sections_json TEXT NOT NULL,
        cues_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_lessons_song_id ON lessons(song_id);

      CREATE TABLE IF NOT EXISTS loops (
        id TEXT PRIMARY KEY,
        song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
        lesson_id TEXT REFERENCES lessons(id) ON DELETE SET NULL,
        start_time REAL NOT NULL CHECK (start_time >= 0),
        end_time REAL NOT NULL CHECK (end_time >= start_time),
        speed REAL NOT NULL CHECK (speed >= 0.25 AND speed <= 1.0),
        label TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_loops_song_id ON loops(song_id);
      CREATE INDEX IF NOT EXISTS idx_loops_lesson_id ON loops(lesson_id);

      CREATE TABLE IF NOT EXISTS tab_notes (
        id TEXT PRIMARY KEY,
        tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
        start_beat REAL NOT NULL CHECK (start_beat >= 0),
        duration REAL NOT NULL CHECK (duration > 0),
        string INTEGER NOT NULL CHECK (string >= 1 AND string <= 6),
        fret INTEGER NOT NULL CHECK (fret >= 0 AND fret <= 24),
        midi_pitch INTEGER NOT NULL CHECK (midi_pitch >= 0 AND midi_pitch <= 127),
        techniques_json TEXT NOT NULL,
        left_finger TEXT,
        right_finger TEXT,
        confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1)
      );
      CREATE INDEX IF NOT EXISTS idx_tab_notes_tab_id ON tab_notes(tab_id);

      CREATE TABLE IF NOT EXISTS progressions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        key TEXT NOT NULL,
        bars_json TEXT NOT NULL,
        style TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS phrases (
        id TEXT PRIMARY KEY,
        progression_id TEXT NOT NULL REFERENCES progressions(id) ON DELETE CASCADE,
        style TEXT NOT NULL,
        difficulty INTEGER NOT NULL CHECK (difficulty >= 1 AND difficulty <= 5),
        position TEXT NOT NULL,
        notes_json TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_phrases_progression_id ON phrases(progression_id);
      CREATE INDEX IF NOT EXISTS idx_phrases_fingerprint ON phrases(fingerprint);

      CREATE TABLE IF NOT EXISTS drills (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK (type IN ('bend', 'vibrato', 'legato', 'timing', 'rhythm', 'call_response', 'ear')),
        settings_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS practice_sessions (
        id TEXT PRIMARY KEY,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        plan_json TEXT NOT NULL,
        notes TEXT
      );

      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
        target_type TEXT NOT NULL CHECK (target_type IN ('lesson', 'drill', 'phrase', 'song')),
        target_id TEXT NOT NULL,
        tempo REAL NOT NULL CHECK (tempo > 0),
        speed REAL NOT NULL CHECK (speed >= 0.25 AND speed <= 1.0),
        recording_path TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attempts_session_id ON attempts(session_id);
      CREATE INDEX IF NOT EXISTS idx_attempts_target ON attempts(target_type, target_id);

      CREATE TABLE IF NOT EXISTS note_results (
        id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
        expected_note_id TEXT,
        detected_pitch REAL,
        cents_error REAL,
        onset_offset_ms REAL,
        detected INTEGER NOT NULL CHECK (detected IN (0, 1)),
        confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1)
      );
      CREATE INDEX IF NOT EXISTS idx_note_results_attempt_id ON note_results(attempt_id);

      CREATE TABLE IF NOT EXISTS attempt_scores (
        attempt_id TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
        pitch_accuracy REAL CHECK (pitch_accuracy IS NULL OR (pitch_accuracy >= 0 AND pitch_accuracy <= 100)),
        bend_accuracy REAL CHECK (bend_accuracy IS NULL OR (bend_accuracy >= 0 AND bend_accuracy <= 100)),
        vibrato_score REAL CHECK (vibrato_score IS NULL OR (vibrato_score >= 0 AND vibrato_score <= 100)),
        timing_offset_ms REAL,
        timing_sd_ms REAL CHECK (timing_sd_ms IS NULL OR timing_sd_ms >= 0),
        legato_evenness REAL CHECK (legato_evenness IS NULL OR (legato_evenness >= 0 AND legato_evenness <= 100)),
        chord_tone_targeting REAL CHECK (chord_tone_targeting IS NULL OR (chord_tone_targeting >= 0 AND chord_tone_targeting <= 100)),
        overall REAL NOT NULL CHECK (overall >= 0 AND overall <= 100)
      );

      CREATE TABLE IF NOT EXISTS skill_snapshots (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        skill TEXT NOT NULL,
        value REAL NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_skill_snapshots_date_skill ON skill_snapshots(date, skill);

      CREATE TABLE IF NOT EXISTS review_items (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL CHECK (target_type IN ('lesson', 'drill', 'phrase', 'song')),
        target_id TEXT NOT NULL,
        due_at TEXT NOT NULL,
        interval REAL NOT NULL CHECK (interval >= 0),
        ease REAL NOT NULL CHECK (ease >= 1.0),
        last_score REAL CHECK (last_score IS NULL OR (last_score >= 0 AND last_score <= 100))
      );
      CREATE INDEX IF NOT EXISTS idx_review_items_due_at ON review_items(due_at);

      CREATE TABLE IF NOT EXISTS backing_tracks (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL CHECK (source IN ('builtin', 'generated')),
        progression_id TEXT REFERENCES progressions(id) ON DELETE SET NULL,
        riff_attempt_id TEXT REFERENCES attempts(id) ON DELETE SET NULL,
        stems_json TEXT NOT NULL,
        tempo REAL NOT NULL CHECK (tempo > 0),
        key TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS video_recordings (
        id TEXT PRIMARY KEY,
        attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        overlays_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_video_recordings_attempt_id ON video_recordings(attempt_id);

      CREATE TABLE IF NOT EXISTS device_profiles (
        id TEXT PRIMARY KEY,
        input_device TEXT NOT NULL,
        channel INTEGER NOT NULL CHECK (channel >= 0),
        input_latency_ms REAL NOT NULL CHECK (input_latency_ms >= 0),
        output_latency_ms REAL NOT NULL CHECK (output_latency_ms >= 0)
      );

      CREATE TABLE IF NOT EXISTS ai_usage (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL CHECK (provider IN ('openai', 'gemini', 'xai', 'local')),
        model TEXT NOT NULL,
        feature TEXT NOT NULL,
        input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
        output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
        cost_estimate REAL NOT NULL CHECK (cost_estimate >= 0),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_usage_created_at ON ai_usage(created_at);
    `,
  },
  {
    version: 2,
    name: "0002_m12_extended_strings_tab_formats_and_chord_drills",
    sql: `
      PRAGMA foreign_keys = OFF;

      CREATE TABLE tabs_v2 (
        id TEXT PRIMARY KEY,
        format TEXT NOT NULL CHECK (format IN ('internal', 'gp', 'musicxml', 'ascii')),
        data_json TEXT NOT NULL,
        file_path TEXT,
        tuning_json TEXT NOT NULL,
        capo INTEGER NOT NULL DEFAULT 0 CHECK (capo >= 0 AND capo <= 24)
      );
      INSERT INTO tabs_v2 (id, format, data_json, file_path, tuning_json, capo)
        SELECT id, format, data_json, file_path, tuning_json, capo FROM tabs;
      DROP TABLE tabs;
      ALTER TABLE tabs_v2 RENAME TO tabs;

      CREATE TABLE tab_notes_v2 (
        id TEXT PRIMARY KEY,
        tab_id TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
        start_beat REAL NOT NULL CHECK (start_beat >= 0),
        duration REAL NOT NULL CHECK (duration > 0),
        string INTEGER NOT NULL CHECK (string >= 1 AND string <= 8),
        fret INTEGER NOT NULL CHECK (fret >= 0 AND fret <= 24),
        midi_pitch INTEGER NOT NULL CHECK (midi_pitch >= 0 AND midi_pitch <= 127),
        techniques_json TEXT NOT NULL,
        left_finger TEXT,
        right_finger TEXT,
        confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1)
      );
      INSERT INTO tab_notes_v2 (id, tab_id, start_beat, duration, string, fret, midi_pitch, techniques_json, left_finger, right_finger, confidence)
        SELECT id, tab_id, start_beat, duration, string, fret, midi_pitch, techniques_json, left_finger, right_finger, confidence FROM tab_notes;
      DROP TABLE tab_notes;
      ALTER TABLE tab_notes_v2 RENAME TO tab_notes;
      CREATE INDEX IF NOT EXISTS idx_tab_notes_tab_id ON tab_notes(tab_id);

      CREATE TABLE drills_v2 (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK (type IN ('bend', 'vibrato', 'legato', 'timing', 'rhythm', 'chord_vocabulary', 'call_response', 'ear')),
        settings_json TEXT NOT NULL
      );
      INSERT INTO drills_v2 (id, type, settings_json)
        SELECT id, type, settings_json FROM drills;
      DROP TABLE drills;
      ALTER TABLE drills_v2 RENAME TO drills;

      PRAGMA foreign_keys = ON;
    `,
  },
] as const;

export interface MigrationRunResult {
  applied: number[];
  currentVersion: number;
}

/**
 * Run all pending versioned migrations idempotently.
 */
export function runMigrations(db: SqlDatabaseAdapter): MigrationRunResult {
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.query<{ version: number }>(
    "SELECT version FROM _migrations ORDER BY version ASC",
  );
  const appliedSet = new Set(appliedRows.map((row) => Number(row.version)));
  const newlyApplied: number[] = [];

  for (const migration of MIGRATIONS) {
    if (appliedSet.has(migration.version)) {
      continue;
    }

    db.transaction(() => {
      db.exec(migration.sql);
      db.run(
        "INSERT INTO _migrations (version, name, applied_at) VALUES (?, ?, ?)",
        [migration.version, migration.name, new Date().toISOString()],
      );
    });
    newlyApplied.push(migration.version);
    appliedSet.add(migration.version);
  }

  const currentVersion =
    appliedSet.size > 0 ? Math.max(...Array.from(appliedSet)) : 0;

  return {
    applied: newlyApplied,
    currentVersion,
  };
}
