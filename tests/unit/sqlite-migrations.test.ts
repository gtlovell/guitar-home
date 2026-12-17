import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AIUsageSchema,
  ENTITY_TABLE_NAMES,
  GuitarHomeRepository,
  runMigrations,
  STANDARD_GUITAR_TUNING,
} from "@/core";
import { createSqliteAdapter } from "@/server/storage/sqlite-adapter";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("SQLite 21-entity migrations & round-trip CRUD", () => {
  it("runs migrations idempotently from an empty database and creates all 21 entity tables", async () => {
    const db = await createSqliteAdapter();
    try {
      const firstRun = runMigrations(db);
      expect(firstRun.applied).toEqual([1, 2]);
      expect(firstRun.currentVersion).toBe(2);

      const secondRun = runMigrations(db);
      expect(secondRun.applied).toEqual([]);
      expect(secondRun.currentVersion).toBe(2);

      const tables = db
        .query<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_migrations' ORDER BY name ASC",
        )
        .map((r) => r.name);

      expect(tables).toEqual([...ENTITY_TABLE_NAMES].sort());
      expect(tables).toHaveLength(21);
    } finally {
      db.close();
    }
  });

  it("performs round-trip CRUD for every one of the 21 entities and enforces key relationships", async () => {
    const db = await createSqliteAdapter();
    try {
      runMigrations(db);
      const repo = new GuitarHomeRepository(db);
      const now = "2026-12-15T18:30:00.000Z";

      // 1. Song
      const song = repo.songs.create({
        id: "song-1",
        title: "Electric Groove",
        artist: "Suno Export",
        source_type: "suno",
        file_path: "audio/song-1.wav",
        duration: 184.5,
        tempo_map_id: null,
        key: "Dm",
        created_at: now,
      });
      expect(repo.songs.getById(song.id)).toEqual(song);
      expect(repo.songs.list()).toHaveLength(1);

      // 2. Stem (Song 1-N Stem)
      const stem = repo.stems.create({
        id: "stem-1",
        song_id: song.id,
        kind: "guitar",
        file_path: "stems/song-1/guitar.wav",
        model: "htdemucs_6s",
        created_at: now,
      });
      expect(repo.stems.getById(stem.id)).toEqual(stem);
      const updatedStem = repo.stems.update({ ...stem, model: "bs-roformer" });
      expect(repo.stems.listBySong(song.id)[0]).toEqual(updatedStem);

      // 3. TempoMap (Song 1-N TempoMap)
      const tempoMap = repo.tempoMaps.create({
        id: "tm-1",
        song_id: song.id,
        beats_json: [
          { time: 0, bar: 1, beat: 1 },
          { time: 0.5, bar: 1, beat: 2 },
        ],
        bpm_estimate: 120,
        time_signature: "4/4",
      });
      expect(repo.tempoMaps.getById(tempoMap.id)).toEqual(tempoMap);
      const updatedTempo = repo.tempoMaps.update({
        ...tempoMap,
        bpm_estimate: 122,
      });
      expect(repo.tempoMaps.listBySong(song.id)[0]).toEqual(updatedTempo);
      const updatedSong = repo.songs.update({ ...song, tempo_map_id: tempoMap.id });
      expect(repo.songs.getById(song.id)?.tempo_map_id).toBe(tempoMap.id);
      expect(updatedSong.tempo_map_id).toBe(tempoMap.id);

      // 4. Marker (Song 1-N Marker)
      const marker = repo.markers.create({
        id: "marker-1",
        song_id: song.id,
        name: "Solo Breakdown",
        start_time: 64.2,
        end_time: 92.8,
      });
      expect(repo.markers.getById(marker.id)).toEqual(marker);
      repo.markers.update({ ...marker, name: "Fusion Solo" });
      expect(repo.markers.listBySong(song.id)[0]?.name).toBe("Fusion Solo");

      // 7. Tab (Lesson 1-1 Tab)
      const tab = repo.tabs.create({
        id: "tab-1",
        format: "internal",
        data_json: { version: "1.0", tracks: 1 },
        file_path: "tabs/tab-1.json",
        tuning_json: [...STANDARD_GUITAR_TUNING],
        capo: 0,
      });
      expect(repo.tabs.getById(tab.id)).toEqual(tab);
      repo.tabs.update({ ...tab, capo: 2 });
      expect(repo.tabs.list()[0]?.capo).toBe(2);

      // 6. Lesson (Song 1-N Lesson, Lesson 1-1 Tab)
      const lesson = repo.lessons.create({
        id: "lesson-1",
        song_id: song.id,
        title: "Solo Breakdown Study",
        source: "local",
        model_used: "basic-pitch",
        cost_estimate: 0,
        tab_id: tab.id,
        sections_json: [{ id: "s1", name: "Chorus Lead", startTime: 0, endTime: 16 }],
        cues_json: [{ time: 4, bar: 2, text: "Target F# on beat 1" }],
        created_at: now,
      });
      expect(repo.lessons.getById(lesson.id)).toEqual(lesson);
      repo.lessons.update({ ...lesson, title: "Updated Solo Study" });
      expect(repo.lessons.listBySong(song.id)[0]?.title).toBe("Updated Solo Study");

      // Enforce Lesson 1-1 Tab uniqueness
      expect(() =>
        repo.lessons.create({
          ...lesson,
          id: "lesson-duplicate-tab",
        }),
      ).toThrow();

      // 5. Loop (Song 1-N Loop, optional Lesson)
      const loop = repo.loops.create({
        id: "loop-1",
        song_id: song.id,
        lesson_id: lesson.id,
        start_time: 12.0,
        end_time: 24.0,
        speed: 0.75,
        label: "Fast legato phrase",
      });
      expect(repo.loops.getById(loop.id)).toEqual(loop);
      repo.loops.update({ ...loop, speed: 0.85 });
      expect(repo.loops.listBySong(song.id)[0]?.speed).toBe(0.85);

      // 8. TabNote (Tab 1-N TabNote)
      const tabNote = repo.tabNotes.create({
        id: "tn-1",
        tab_id: tab.id,
        start_beat: 0,
        duration: 0.5,
        string: 2,
        fret: 13,
        midi_pitch: 72,
        techniques_json: ["bend", "vibrato"],
        left_finger: 3,
        right_finger: "down",
        confidence: 0.92,
      });
      expect(repo.tabNotes.getById(tabNote.id)).toEqual(tabNote);
      repo.tabNotes.update({ ...tabNote, fret: 15, left_finger: "T" });
      expect(repo.tabNotes.listByTab(tab.id)[0]?.left_finger).toBe("T");

      // 9. Progression
      const progression = repo.progressions.create({
        id: "prog-1",
        name: "D Dorian Funk Vamp",
        key: "D Dorian",
        bars_json: [
          { chords: [{ symbol: "Dm9", beats: 4 }] },
          { chords: [{ symbol: "G13", beats: 4 }] },
        ],
        style: "tight-session-funk",
      });
      expect(repo.progressions.getById(progression.id)).toEqual(progression);
      repo.progressions.update({ ...progression, style: "fusion-legato" });
      expect(repo.progressions.list()[0]?.style).toBe("fusion-legato");

      // 10. Phrase (Progression 1-N Phrase)
      const phrase = repo.phrases.create({
        id: "phrase-1",
        progression_id: progression.id,
        style: "fusion-legato",
        difficulty: 3,
        position: "frets-10-14",
        notes_json: [{ midi: 62, beat: 0 }],
        fingerprint: "fp-abc-123",
        favorite: false,
        created_at: now,
      });
      expect(repo.phrases.getById(phrase.id)).toEqual(phrase);
      repo.phrases.update({ ...phrase, favorite: true });
      expect(repo.phrases.listByProgression(progression.id)[0]?.favorite).toBe(true);

      // 11. Drill
      const drill = repo.drills.create({
        id: "drill-1",
        type: "bend",
        settings_json: { targetSemitones: 2, toleranceCents: 10 },
      });
      expect(repo.drills.getById(drill.id)).toEqual(drill);
      repo.drills.update({ ...drill, type: "vibrato" });
      expect(repo.drills.list()[0]?.type).toBe("vibrato");

      // 12. PracticeSession
      const session = repo.practiceSessions.create({
        id: "sess-1",
        started_at: now,
        ended_at: null,
        plan_json: { blocks: ["bends", "dorian-improv"] },
        notes: "Warm up slowly",
      });
      expect(repo.practiceSessions.getById(session.id)).toEqual(session);
      repo.practiceSessions.update({
        ...session,
        ended_at: "2026-12-15T19:15:00.000Z",
      });
      expect(repo.practiceSessions.list()[0]?.ended_at).toBe(
        "2026-12-15T19:15:00.000Z",
      );

      // 13. Attempt (PracticeSession 1-N Attempt)
      const attempt = repo.attempts.create({
        id: "att-1",
        session_id: session.id,
        target_type: "drill",
        target_id: drill.id,
        tempo: 104,
        speed: 0.85,
        recording_path: "recordings/att-1.wav",
        created_at: now,
      });
      expect(repo.attempts.getById(attempt.id)).toEqual(attempt);
      repo.attempts.update({ ...attempt, tempo: 108 });
      expect(repo.attempts.listBySession(session.id)[0]?.tempo).toBe(108);

      // 14. NoteResult (Attempt 1-N NoteResult)
      const noteResult = repo.noteResults.create({
        id: "nr-1",
        attempt_id: attempt.id,
        expected_note_id: tabNote.id,
        detected_pitch: 72.04,
        cents_error: 4.0,
        onset_offset_ms: -6.5,
        detected: true,
        confidence: 0.95,
      });
      expect(repo.noteResults.getById(noteResult.id)).toEqual(noteResult);
      repo.noteResults.update({ ...noteResult, cents_error: 2.5 });
      expect(repo.noteResults.listByAttempt(attempt.id)[0]?.cents_error).toBe(2.5);

      // 15. AttemptScore (Attempt 1-1 AttemptScore)
      const attemptScore = repo.attemptScores.create({
        attempt_id: attempt.id,
        pitch_accuracy: 94.5,
        bend_accuracy: 91.0,
        vibrato_score: 88.2,
        timing_offset_ms: -4.2,
        timing_sd_ms: 8.7,
        legato_evenness: 86.0,
        chord_tone_targeting: 79.0,
        overall: 89.4,
      });
      expect(repo.attemptScores.getByAttemptId(attempt.id)).toEqual(attemptScore);
      repo.attemptScores.update({ ...attemptScore, overall: 92.0 });
      expect(repo.attemptScores.getByAttemptId(attempt.id)?.overall).toBe(92.0);

      // 16. SkillSnapshot
      const snapshot = repo.skillSnapshots.create({
        id: "snap-1",
        date: "2026-12-15",
        skill: "bends",
        value: 91.0,
      });
      expect(repo.skillSnapshots.getById(snapshot.id)).toEqual(snapshot);
      repo.skillSnapshots.update({ ...snapshot, value: 93.5 });
      expect(repo.skillSnapshots.list()[0]?.value).toBe(93.5);

      // 17. ReviewItem
      const review = repo.reviewItems.create({
        id: "rev-1",
        target_type: "phrase",
        target_id: phrase.id,
        due_at: "2026-12-16T00:00:00.000Z",
        interval: 2,
        ease: 2.5,
        last_score: 88,
      });
      expect(repo.reviewItems.getById(review.id)).toEqual(review);
      repo.reviewItems.update({ ...review, interval: 4 });
      expect(repo.reviewItems.listDue("2026-12-17T00:00:00.000Z")[0]?.interval).toBe(4);

      // 18. BackingTrack
      const backing = repo.backingTracks.create({
        id: "bt-1",
        source: "builtin",
        progression_id: progression.id,
        riff_attempt_id: attempt.id,
        stems_json: [{ kind: "drums", path: "stems/bt-1/drums.wav" }],
        tempo: 108,
        key: "D Dorian",
      });
      expect(repo.backingTracks.getById(backing.id)).toEqual(backing);
      repo.backingTracks.update({ ...backing, tempo: 112 });
      expect(repo.backingTracks.list()[0]?.tempo).toBe(112);

      // 19. VideoRecording (Attempt 1-N VideoRecording)
      const video = repo.videoRecordings.create({
        id: "vid-1",
        attempt_id: attempt.id,
        file_path: "videos/vid-1.webm",
        overlays_json: { showPitchTrace: true },
      });
      expect(repo.videoRecordings.getById(video.id)).toEqual(video);
      repo.videoRecordings.update({
        ...video,
        overlays_json: { showPitchTrace: true, showFretboard: true },
      });
      expect(repo.videoRecordings.listByAttempt(attempt.id)[0]?.overlays_json).toEqual({
        showPitchTrace: true,
        showFretboard: true,
      });

      // 20. DeviceProfile
      const device = repo.deviceProfiles.create({
        id: "dev-1",
        input_device: "Focusrite Scarlett 4i4",
        channel: 2,
        input_latency_ms: 4.8,
        output_latency_ms: 5.2,
      });
      expect(repo.deviceProfiles.getById(device.id)).toEqual(device);
      repo.deviceProfiles.update({ ...device, input_latency_ms: 4.1 });
      expect(repo.deviceProfiles.list()[0]?.input_latency_ms).toBe(4.1);

      // 21. AIUsage (Approved providers only)
      const usage = repo.aiUsage.create({
        id: "ai-1",
        provider: "gemini",
        model: "gemini-2.5-pro",
        feature: "song-to-lesson",
        input_tokens: 1200,
        output_tokens: 450,
        cost_estimate: 0.012,
        created_at: now,
      });
      expect(repo.aiUsage.getById(usage.id)).toEqual(usage);
      repo.aiUsage.update({ ...usage, cost_estimate: 0.015 });
      expect(repo.aiUsage.list()[0]?.cost_estimate).toBe(0.015);

      // Enforce strict AI provider policy
      expect(
        AIUsageSchema.safeParse({ ...usage, provider: "anthropic" }).success,
      ).toBe(false);

      // Enforce FK integrity on orphan stem
      expect(() =>
        repo.stems.create({ ...stem, id: "stem-orphan", song_id: "missing-song" }),
      ).toThrow();

      // Verify cascading deletes & explicit deletes
      repo.aiUsage.delete(usage.id);
      expect(repo.aiUsage.getById(usage.id)).toBeNull();

      repo.deviceProfiles.delete(device.id);
      expect(repo.deviceProfiles.getById(device.id)).toBeNull();

      repo.reviewItems.delete(review.id);
      expect(repo.reviewItems.getById(review.id)).toBeNull();

      repo.skillSnapshots.delete(snapshot.id);
      expect(repo.skillSnapshots.getById(snapshot.id)).toBeNull();

      repo.drills.delete(drill.id);
      expect(repo.drills.getById(drill.id)).toBeNull();

      repo.backingTracks.delete(backing.id);
      expect(repo.backingTracks.getById(backing.id)).toBeNull();

      // Deleting PracticeSession cascades Attempt -> NoteResult, AttemptScore, VideoRecording
      repo.practiceSessions.delete(session.id);
      expect(repo.attempts.getById(attempt.id)).toBeNull();
      expect(repo.noteResults.getById(noteResult.id)).toBeNull();
      expect(repo.attemptScores.getByAttemptId(attempt.id)).toBeNull();
      expect(repo.videoRecordings.getById(video.id)).toBeNull();

      // Deleting Progression cascades Phrase
      repo.progressions.delete(progression.id);
      expect(repo.phrases.getById(phrase.id)).toBeNull();

      // Deleting Song cascades Stem, TempoMap, Marker, Loop, Lesson
      repo.songs.delete(song.id);
      expect(repo.stems.getById(stem.id)).toBeNull();
      expect(repo.tempoMaps.getById(tempoMap.id)).toBeNull();
      expect(repo.markers.getById(marker.id)).toBeNull();
      expect(repo.loops.getById(loop.id)).toBeNull();
      expect(repo.lessons.getById(lesson.id)).toBeNull();

      // Deleting Tab cascades TabNote (now that Lesson referencing it is deleted)
      repo.tabs.delete(tab.id);
      expect(repo.tabNotes.getById(tabNote.id)).toBeNull();
    } finally {
      db.close();
    }
  });

  it("persists SQLite state across file reopen", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "guitar-home-db-"));
    tempDirs.push(tmpDir);
    const dbFile = path.join(tmpDir, "studio.sqlite");

    const db1 = await createSqliteAdapter({ filePath: dbFile });
    runMigrations(db1);
    const repo1 = new GuitarHomeRepository(db1);
    repo1.deviceProfiles.create({
      id: "dev-persist",
      input_device: "UA Volt 2",
      channel: 1,
      input_latency_ms: 5.5,
      output_latency_ms: 6.1,
    });
    db1.close();

    const db2 = await createSqliteAdapter({ filePath: dbFile });
    try {
      const migrationResult = runMigrations(db2);
      expect(migrationResult.applied).toEqual([]);
      const repo2 = new GuitarHomeRepository(db2);
      expect(repo2.deviceProfiles.getById("dev-persist")?.input_device).toBe(
        "UA Volt 2",
      );
    } finally {
      db2.close();
    }
  });
});
