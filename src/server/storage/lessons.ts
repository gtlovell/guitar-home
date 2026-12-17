import crypto from "node:crypto";
import {
  LessonDocumentSchema,
  STANDARD_GUITAR_TUNING,
  beatToTimeSeconds,
  createEditHistory,
  generateRegularBeats,
  normalizeEditHistory,
  parseTimeSignature,
  resyncNotesToTempoMap,
  stringFretToMidi,
  type LessonDocument,
  type LessonEditHistory,
  type LessonTempoMap,
  type Tab,
  type TempoMap,
} from "@/core";
import type { ServerStorageContext } from "./sqlite-adapter";

export const DEMO_LESSON_ID = "lesson-sample-fusion-01";
export const DEMO_TAB_ID = "tab-lesson-sample-fusion-01";
export const DEMO_SONG_ID = "song-sample-fusion-01";

export interface PersistedLessonRecord {
  lesson: LessonDocument;
  history: LessonEditHistory;
  isDemo: boolean;
}

/**
 * Rich 4-bar studio demo lesson showcasing bends, vibrato, hammer-ons, pull-offs,
 * slides, palm mutes, double-stops, both-hands fingering, and confidence states.
 */
export function createStudioDemoLessonDocument(): LessonDocument {
  const bpm = 108;
  const beats = generateRegularBeats({
    bpm,
    timeSignature: "4/4",
    durationSeconds: 8.5,
  });
  const tempoMap: LessonTempoMap = {
    bpmEstimate: bpm,
    timeSignature: [4, 4],
    beats,
  };
  const tuning = [...STANDARD_GUITAR_TUNING];

  const makeNote = (spec: {
    id: string;
    startBeat: number;
    durationBeats: number;
    string: number;
    fret: number;
    techniques?: LessonDocument["notes"][number]["techniques"];
    bendSemitones?: number;
    leftFinger?: LessonDocument["notes"][number]["leftFinger"];
    rightFinger?: LessonDocument["notes"][number]["rightFinger"];
    fingeringSource?: LessonDocument["notes"][number]["fingeringSource"];
    confidence: number;
  }) => ({
    id: spec.id,
    startBeat: spec.startBeat,
    startTime: beatToTimeSeconds(spec.startBeat, tempoMap),
    durationBeats: spec.durationBeats,
    string: spec.string,
    fret: spec.fret,
    midiPitch: stringFretToMidi(spec.string, spec.fret, tuning, 0),
    techniques: spec.techniques ?? [],
    ...(spec.bendSemitones !== undefined ? { bendSemitones: spec.bendSemitones } : {}),
    ...(spec.leftFinger !== undefined ? { leftFinger: spec.leftFinger } : {}),
    ...(spec.rightFinger !== undefined ? { rightFinger: spec.rightFinger } : {}),
    ...(spec.fingeringSource !== undefined
      ? { fingeringSource: spec.fingeringSource }
      : {}),
    confidence: spec.confidence,
  });

  return LessonDocumentSchema.parse({
    version: "1.0",
    id: DEMO_LESSON_ID,
    songId: DEMO_SONG_ID,
    title: "D Dorian Legato & Singing Bend Study",
    source: "local",
    tuning,
    capo: 0,
    tempoMap,
    sections: [
      {
        id: "sec-phrase-a",
        name: "Bar 1-2 Legato Ascent",
        startTime: beatToTimeSeconds(0, tempoMap),
        endTime: beatToTimeSeconds(8, tempoMap),
      },
      {
        id: "sec-phrase-b",
        name: "Bar 3-4 Singing Bend & Resolve",
        startTime: beatToTimeSeconds(8, tempoMap),
        endTime: beatToTimeSeconds(16, tempoMap),
      },
    ],
    cues: [
      {
        time: beatToTimeSeconds(0, tempoMap),
        bar: 1,
        text: "Light pick into 3-note-per-string hammer-ons",
      },
      {
        time: beatToTimeSeconds(4, tempoMap),
        bar: 2,
        text: "Shift smoothly into position 12 with slide",
      },
      {
        time: beatToTimeSeconds(8, tempoMap),
        bar: 3,
        text: "Whole-step bend on B-string fret 13 to E5 with 5.5 Hz vibrato",
      },
      {
        time: beatToTimeSeconds(12, tempoMap),
        bar: 4,
        text: "Palm-muted turnaround resolving to D root",
      },
    ],
    notes: [
      // Bar 1 (beats 0..3.99)
      makeNote({
        id: "n-1",
        startBeat: 0,
        durationBeats: 0.5,
        string: 4,
        fret: 12,
        leftFinger: 1,
        rightFinger: "down",
        fingeringSource: "visible",
        confidence: 0.96,
      }),
      makeNote({
        id: "n-2",
        startBeat: 0.5,
        durationBeats: 0.5,
        string: 4,
        fret: 14,
        techniques: ["hammer_on"],
        leftFinger: 3,
        fingeringSource: "inferred",
        confidence: 0.94,
      }),
      makeNote({
        id: "n-3",
        startBeat: 1.0,
        durationBeats: 0.5,
        string: 4,
        fret: 15,
        techniques: ["hammer_on"],
        leftFinger: 4,
        fingeringSource: "inferred",
        confidence: 0.93,
      }),
      makeNote({
        id: "n-4",
        startBeat: 1.5,
        durationBeats: 1.0,
        string: 3,
        fret: 12,
        leftFinger: 1,
        rightFinger: "hybrid",
        fingeringSource: "inferred",
        confidence: 0.97,
      }),
      makeNote({
        id: "n-5",
        startBeat: 2.5,
        durationBeats: 1.5,
        string: 3,
        fret: 14,
        techniques: ["vibrato"],
        leftFinger: 3,
        rightFinger: "up",
        fingeringSource: "visible",
        confidence: 0.91,
      }),
      // Bar 2 (beats 4..7.99)
      makeNote({
        id: "n-6",
        startBeat: 4.0,
        durationBeats: 0.5,
        string: 2,
        fret: 10,
        techniques: ["slide"],
        leftFinger: 1,
        rightFinger: "down",
        fingeringSource: "inferred",
        confidence: 0.88,
      }),
      makeNote({
        id: "n-7",
        startBeat: 4.5,
        durationBeats: 0.5,
        string: 2,
        fret: 12,
        leftFinger: 2,
        rightFinger: "up",
        fingeringSource: "uncertain",
        confidence: 0.62,
      }),
      makeNote({
        id: "n-8",
        startBeat: 5.0,
        durationBeats: 1.0,
        string: 2,
        fret: 13,
        techniques: ["pull_off"],
        leftFinger: 3,
        fingeringSource: "inferred",
        confidence: 0.9,
      }),
      makeNote({
        id: "n-9",
        startBeat: 6.0,
        durationBeats: 2.0,
        string: 1,
        fret: 10,
        techniques: ["vibrato"],
        leftFinger: 1,
        rightFinger: "down",
        fingeringSource: "visible",
        confidence: 0.95,
      }),
      // Bar 3 (beats 8..11.99)
      makeNote({
        id: "n-10",
        startBeat: 8.0,
        durationBeats: 2.0,
        string: 2,
        fret: 13,
        techniques: ["bend", "vibrato"],
        bendSemitones: 2,
        leftFinger: 3,
        rightFinger: "down",
        fingeringSource: "visible",
        confidence: 0.92,
      }),
      makeNote({
        id: "n-11",
        startBeat: 10.0,
        durationBeats: 1.0,
        string: 1,
        fret: 13,
        leftFinger: 4,
        rightFinger: "up",
        fingeringSource: "uncertain",
        confidence: 0.68,
      }),
      makeNote({
        id: "n-12",
        startBeat: 11.0,
        durationBeats: 1.0,
        string: 1,
        fret: 12,
        techniques: ["pull_off"],
        leftFinger: 3,
        fingeringSource: "inferred",
        confidence: 0.89,
      }),
      // Bar 4 (beats 12..15.99)
      makeNote({
        id: "n-13",
        startBeat: 12.0,
        durationBeats: 1.0,
        string: 4,
        fret: 10,
        techniques: ["palm_mute"],
        leftFinger: 1,
        rightFinger: "down",
        fingeringSource: "visible",
        confidence: 0.94,
      }),
      makeNote({
        id: "n-14",
        startBeat: 13.0,
        durationBeats: 1.0,
        string: 4,
        fret: 12,
        techniques: ["palm_mute"],
        leftFinger: 3,
        rightFinger: "down",
        fingeringSource: "visible",
        confidence: 0.95,
      }),
      makeNote({
        id: "n-15",
        startBeat: 14.0,
        durationBeats: 2.0,
        string: 3,
        fret: 7,
        techniques: ["vibrato"],
        leftFinger: 1,
        rightFinger: "hybrid",
        fingeringSource: "visible",
        confidence: 0.98,
      }),
    ],
  });
}

function buildLessonTempoMapFromSongTempoMap(
  songTempoMap: TempoMap | null,
  fallbackDurationSeconds: number,
): LessonTempoMap {
  if (songTempoMap && songTempoMap.beats_json.length > 0) {
    const [num, den] = parseTimeSignature(songTempoMap.time_signature);
    const validDen = (
      [1, 2, 4, 8, 16].includes(den) ? den : 4
    ) as 1 | 2 | 4 | 8 | 16;
    return {
      bpmEstimate: songTempoMap.bpm_estimate,
      timeSignature: [num, validDen],
      beats: songTempoMap.beats_json,
    };
  }
  const bpm = 110;
  return {
    bpmEstimate: bpm,
    timeSignature: [4, 4],
    beats: generateRegularBeats({
      bpm,
      timeSignature: "4/4",
      durationSeconds: Math.max(8, fallbackDurationSeconds),
    }),
  };
}

function parseTabStoredPayload(
  dataJson: Record<string, unknown>,
): { lesson: LessonDocument; history: LessonEditHistory } | null {
  const parsedLesson = LessonDocumentSchema.safeParse(dataJson.lessonDocument);
  if (!parsedLesson.success) return null;
  return {
    lesson: parsedLesson.data,
    history: normalizeEditHistory(dataJson.editHistory),
  };
}

/**
 * Ensures the built-in studio demo lesson is persisted in SQLite (`tabs` + `tab_notes`)
 * without inserting any synthetic song into the user's Song Library.
 */
export function ensureDemoLessonPersisted(
  ctx: ServerStorageContext,
): PersistedLessonRecord {
  const existingTab = ctx.repository.tabs.getById(DEMO_TAB_ID);
  if (existingTab) {
    const payload = parseTabStoredPayload(existingTab.data_json);
    if (payload) {
      return { ...payload, isDemo: true };
    }
  }

  const demoLesson = createStudioDemoLessonDocument();
  const history = createEditHistory();
  saveLessonRecord(ctx, demoLesson, history);
  return { lesson: demoLesson, history, isDemo: true };
}

/**
 * Persist a LessonDocument and its serializable undo/redo editHistory atomically
 * across `tabs`, `tab_notes`, and (when attached to an imported Song) `lessons`.
 */
export function saveLessonRecord(
  ctx: ServerStorageContext,
  lesson: LessonDocument,
  history: LessonEditHistory,
  options?: {
    tabFormat?: Tab["format"];
    originalFilePath?: string | null;
  },
): PersistedLessonRecord {
  const validated = resyncNotesToTempoMap(LessonDocumentSchema.parse(lesson));
  const cleanHistory = normalizeEditHistory(history);
  const isDemo = validated.id === DEMO_LESSON_ID;
  const tabId = isDemo ? DEMO_TAB_ID : `tab-${validated.id}`;

  ctx.adapter.transaction(() => {
    const existingTab = ctx.repository.tabs.getById(tabId);
    const resolvedFormat: Tab["format"] =
      options?.tabFormat ??
      existingTab?.format ??
      validated.importedSource?.format ??
      "internal";
    const resolvedFilePath =
      options?.originalFilePath !== undefined
        ? options.originalFilePath
        : (existingTab?.file_path ??
            validated.importedSource?.originalAssetPath ??
            null);

    const tabRow = {
      id: tabId,
      format: resolvedFormat,
      data_json: {
        lessonDocument: validated,
        editHistory: cleanHistory,
      } as Record<string, unknown>,
      file_path: resolvedFilePath,
      tuning_json: validated.tuning,
      capo: validated.capo,
    };

    if (existingTab) {
      ctx.repository.tabs.update(tabRow);
    } else {
      ctx.repository.tabs.create(tabRow);
    }

    // If attached to an actual Song row, keep the `lessons` table in sync too
    const songExists = ctx.repository.songs.getById(validated.songId) !== null;
    if (songExists) {
      const existingLesson = ctx.repository.lessons.getById(validated.id);
      const lessonRow = {
        id: validated.id,
        song_id: validated.songId,
        title: validated.title,
        source: validated.source,
        model_used: validated.modelUsed ?? null,
        cost_estimate: validated.costEstimateUsd ?? null,
        tab_id: tabId,
        sections_json: validated.sections,
        cues_json: validated.cues,
        created_at: existingLesson?.created_at ?? new Date().toISOString(),
      };
      if (existingLesson) {
        ctx.repository.lessons.update(lessonRow);
      } else {
        ctx.repository.lessons.create(lessonRow);
      }
    }

    // Sync normalized `tab_notes` rows cleanly inside the same SQLite transaction
    ctx.adapter.run("DELETE FROM tab_notes WHERE tab_id = ?", [tabId]);
    for (const note of validated.notes) {
      ctx.repository.tabNotes.create({
        id: `${tabId}:${note.id}`,
        tab_id: tabId,
        start_beat: note.startBeat,
        duration: note.durationBeats,
        string: note.string,
        fret: note.fret,
        midi_pitch: note.midiPitch,
        techniques_json: note.techniques,
        left_finger: note.leftFinger ?? null,
        right_finger: note.rightFinger ?? null,
        confidence: note.confidence,
      });
    }
  });

  return {
    lesson: validated,
    history: cleanHistory,
    isDemo,
  };
}

/**
 * Load a persisted lesson + undo/redo history by lesson ID.
 */
export function loadLessonRecord(
  ctx: ServerStorageContext,
  lessonId: string,
): PersistedLessonRecord | null {
  if (lessonId === DEMO_LESSON_ID) {
    return ensureDemoLessonPersisted(ctx);
  }

  const lessonRow = ctx.repository.lessons.getById(lessonId);
  const tabId = lessonRow?.tab_id ?? `tab-${lessonId}`;
  const tabRow = ctx.repository.tabs.getById(tabId);
  if (!tabRow) return null;

  const payload = parseTabStoredPayload(tabRow.data_json);
  if (!payload) return null;

  return {
    ...payload,
    isDemo: false,
  };
}

/**
 * List persisted lessons (optionally scoped to a songId, optionally including the built-in studio demo).
 */
export function listLessonRecords(
  ctx: ServerStorageContext,
  options: { songId?: string | null; includeDemo?: boolean } = {},
): PersistedLessonRecord[] {
  const results: PersistedLessonRecord[] = [];

  if (options.songId) {
    const rows = ctx.repository.lessons.listBySong(options.songId);
    for (const row of rows) {
      const rec = loadLessonRecord(ctx, row.id);
      if (rec) results.push(rec);
    }
  } else {
    const allTabs = ctx.repository.tabs.list();
    for (const tab of allTabs) {
      if (tab.id === DEMO_TAB_ID) continue;
      const payload = parseTabStoredPayload(tab.data_json);
      if (payload) {
        results.push({ ...payload, isDemo: false });
      }
    }
  }

  if (options.includeDemo !== false) {
    const demo = ensureDemoLessonPersisted(ctx);
    results.push(demo);
  }

  return results;
}

/**
 * Create a timing-synced starter lesson for an imported Song, inheriting the song's
 * persisted TempoMap so bars/notes stay tightly aligned with audio and stems.
 */
export function createLessonForSong(
  ctx: ServerStorageContext,
  songId: string,
  titleOverride?: string,
): PersistedLessonRecord | null {
  const song = ctx.repository.songs.getById(songId);
  if (!song) return null;

  const songTempoMap =
    (song.tempo_map_id ? ctx.repository.tempoMaps.getById(song.tempo_map_id) : null) ??
    ctx.repository.tempoMaps.listBySong(songId)[0] ??
    null;

  const tempoMap = buildLessonTempoMapFromSongTempoMap(
    songTempoMap,
    song.duration,
  );
  const tuning = [...STANDARD_GUITAR_TUNING];
  const lessonId = `lesson-${crypto.randomUUID().slice(0, 8)}`;

  const makeNote = (
    id: string,
    startBeat: number,
    durationBeats: number,
    string: number,
    fret: number,
    techniques: LessonDocument["notes"][number]["techniques"] = [],
    leftFinger?: LessonDocument["notes"][number]["leftFinger"],
    rightFinger?: LessonDocument["notes"][number]["rightFinger"],
    confidence = 0.92,
    bendSemitones?: number,
  ) => ({
    id,
    startBeat,
    startTime: beatToTimeSeconds(startBeat, tempoMap),
    durationBeats,
    string,
    fret,
    midiPitch: stringFretToMidi(string, fret, tuning, 0),
    techniques,
    ...(bendSemitones !== undefined ? { bendSemitones } : {}),
    ...(leftFinger !== undefined ? { leftFinger } : {}),
    ...(rightFinger !== undefined ? { rightFinger } : {}),
    fingeringSource:
      confidence < 0.75 ? ("uncertain" as const) : ("inferred" as const),
    confidence,
  });

  const beatsPerBar = tempoMap.timeSignature[0] || 4;
  const lesson: LessonDocument = LessonDocumentSchema.parse({
    version: "1.0",
    id: lessonId,
    songId: song.id,
    title: titleOverride?.trim() || `${song.title} — Practice Tab`,
    source: "local",
    tuning,
    capo: 0,
    tempoMap,
    sections: [
      {
        id: "sec-1",
        name: "Bar 1-2 Main Motif",
        startTime: beatToTimeSeconds(0, tempoMap),
        endTime: beatToTimeSeconds(beatsPerBar * 2, tempoMap),
      },
    ],
    cues: [
      {
        time: beatToTimeSeconds(0, tempoMap),
        bar: 1,
        text: "Locked to song TempoMap — click any bar to seek or loop",
      },
    ],
    notes: [
      makeNote("n-1", 0, 1, 5, 5, [], 1, "down", 0.95),
      makeNote("n-2", 1, 0.5, 4, 5, [], 1, "down", 0.93),
      makeNote("n-3", 1.5, 0.5, 4, 7, ["hammer_on"], 3, undefined, 0.91),
      makeNote("n-4", 2, 1, 3, 5, [], 1, "up", 0.68),
      makeNote("n-5", 3, 1, 3, 7, ["bend", "vibrato"], 3, "down", 0.94, 2),
      makeNote("n-6", beatsPerBar, 1, 2, 6, [], 2, "down", 0.92),
      makeNote("n-7", beatsPerBar + 1, 1, 2, 8, ["slide"], 4, "up", 0.9),
      makeNote("n-8", beatsPerBar + 2, 2, 1, 5, ["vibrato"], 1, "down", 0.96),
    ],
  });

  return saveLessonRecord(ctx, lesson, createEditHistory());
}

/**
 * Delete a persisted non-demo lesson and its backing tab/notes.
 */
export function deleteLessonRecord(
  ctx: ServerStorageContext,
  lessonId: string,
): boolean {
  if (lessonId === DEMO_LESSON_ID) return false;
  const lessonRow = ctx.repository.lessons.getById(lessonId);
  const tabId = lessonRow?.tab_id ?? `tab-${lessonId}`;
  const tabRow = ctx.repository.tabs.getById(tabId);
  if (!lessonRow && !tabRow) return false;

  ctx.adapter.transaction(() => {
    if (lessonRow) {
      ctx.repository.lessons.delete(lessonId);
    }
    if (tabRow) {
      ctx.repository.tabs.delete(tabId);
    }
  });
  return true;
}
