import { describe, expect, it } from "vitest";
import * as alphaTab from "@coderline/alphatab";
import {
  GuitarHomeRepository,
  STANDARD_GUITAR_TUNING,
  addLessonCue,
  addLessonNote,
  addLessonSection,
  beatToTimeSeconds,
  computeFretWireNormalizedX,
  createEditHistory,
  createSampleLessonDocument,
  deleteLessonNote,
  findAdjacentStringSamePitch,
  findFretPositionsForMidi,
  getBarRangeTimeBounds,
  getBarTimeBounds,
  getLessonPlaybackSnapshot,
  lessonToAlphaTex,
  mapLivePitchToFretboard,
  moveNoteToAdjacentStringSamePitch,
  nudgeLessonNoteBeat,
  pushLessonEdit,
  redoLessonEdit,
  runMigrations,
  stringFretToMidi,
  timeSecondsToBeat,
  undoLessonEdit,
  updateLessonNote,
  updateLessonTuningAndCapo,
  type LessonTempoMap,
} from "@/core";
import { createSqliteAdapter } from "@/server/storage/sqlite-adapter";
import {
  createStudioDemoLessonDocument,
  loadLessonRecord,
  saveLessonRecord,
} from "@/server/storage/lessons";

describe("M4: alphaTex Converter & TempoMap Sync (LOV-264)", () => {
  it("converts sample and studio demo lessons to valid alphaTex parsed cleanly by alphaTab", () => {
    const demo = createStudioDemoLessonDocument();
    const conversion = lessonToAlphaTex(demo);

    expect(conversion.totalBars).toBe(4);
    expect(conversion.bars).toHaveLength(4);
    expect(conversion.uncertainNotes.length).toBeGreaterThanOrEqual(2);
    expect(conversion.alphaTex).toContain("\\tuning (E4 B3 G3 D3 A2 E2)");
    expect(conversion.alphaTex).toContain("\\tempo 108");
    expect(conversion.alphaTex).toContain("\\ts (4 4)");
    expect(conversion.alphaTex).toContain("b (0 4 4)");
    expect(conversion.alphaTex).toContain("pm");

    // Validate directly against alphaTab v1.9 AlphaTexImporter with zero errors
    const importer = new alphaTab.importer.AlphaTexImporter();
    const settings = new alphaTab.Settings();
    importer.initFromString(conversion.alphaTex, settings);
    const score = importer.readScore();

    expect(score.title).toBe(demo.title);
    expect(score.masterBars).toHaveLength(4);
    expect(score.tracks[0]?.staves[0]?.stringTuning.tunings).toEqual([
      64, 59, 55, 50, 45, 40,
    ]);

    // Verify bend & vibrato preserved in Bar 3
    const bar3Beats = score.tracks[0]!.staves[0]!.bars[2]!.voices[0]!.beats;
    const bendNote = bar3Beats
      .flatMap((b) => b.notes)
      .find((n) => n.hasBend && n.vibrato > 0);
    expect(bendNote).toBeDefined();
    expect(bendNote!.fret).toBe(13);
    // alphaTab internally stores note.string bottom-up (1=low E .. 6=high e), so B-string (guitar string 2) is 5
    expect(bendNote!.string).toBe(5);
    expect(bendNote!.realValue).toBe(72); // C5 on B-string fret 13
  });

  it("supports chords, ghost notes, grace notes, slides, and custom tunings + capo in alphaTex", () => {
    const base = createSampleLessonDocument();
    const dropD = updateLessonTuningAndCapo(
      base,
      [38, 45, 50, 55, 59, 64],
      2,
    );
    const { lesson: withChord } = addLessonNote(dropD, {
      id: "n-chord-pair",
      startBeat: 0,
      durationBeats: 0.5,
      string: 3,
      fret: 12,
      techniques: ["slide", "ghost"],
      leftFinger: "T",
      rightFinger: "up",
      confidence: 0.9,
    });
    const { lesson: withGrace } = addLessonNote(withChord, {
      id: "n-grace",
      startBeat: 4.0,
      durationBeats: 0.5,
      string: 1,
      fret: 15,
      techniques: ["grace"],
      confidence: 0.55,
      fingeringSource: "uncertain",
    });

    const conversion = lessonToAlphaTex(withGrace);
    expect(conversion.alphaTex).toContain("\\capo 2");
    expect(conversion.alphaTex).toContain("\\tuning (E4 B3 G3 D3 A2 D2)");

    const importer = new alphaTab.importer.AlphaTexImporter();
    importer.initFromString(conversion.alphaTex, new alphaTab.Settings());
    const score = importer.readScore();
    expect(score.tracks[0]?.staves[0]?.capo).toBe(2);
    expect(score.masterBars.length).toBeGreaterThanOrEqual(2);
  });

  it("round-trips beatToTimeSeconds and timeSecondsToBeat on drifting TempoMaps and bar ranges", () => {
    const driftingMap: LessonTempoMap = {
      bpmEstimate: 120,
      timeSignature: [4, 4],
      beats: [
        { time: 0.0, bar: 1, beat: 1 },
        { time: 0.48, bar: 1, beat: 2 },
        { time: 1.0, bar: 1, beat: 3 },
        { time: 1.54, bar: 1, beat: 4 },
        { time: 2.08, bar: 2, beat: 1 },
        { time: 2.6, bar: 2, beat: 2 },
        { time: 3.12, bar: 2, beat: 3 },
        { time: 3.64, bar: 2, beat: 4 },
        { time: 4.16, bar: 3, beat: 1 },
      ],
    };

    const tHalf = beatToTimeSeconds(0.5, driftingMap);
    expect(tHalf).toBeCloseTo(0.24, 3);
    expect(timeSecondsToBeat(tHalf, driftingMap)).toBeCloseTo(0.5, 3);

    const bar2 = getBarTimeBounds(2, driftingMap);
    expect(bar2.startTime).toBeCloseTo(2.08, 3);
    expect(bar2.endTime).toBeCloseTo(4.16, 3);

    const range = getBarRangeTimeBounds(1, 2, driftingMap);
    expect(range.startTime).toBeCloseTo(0.0, 3);
    expect(range.endTime).toBeCloseTo(4.16, 3);
  });
});

describe("M4: 24-Fret Interactive Fretboard Geometry & Live Pitch Overlay (LOV-265)", () => {
  it("computes strictly monotonic normalized fret coordinates across frets 0..24", () => {
    const wires = computeFretWireNormalizedX(0, 24);
    expect(wires.get(0)).toBe(0);
    expect(wires.get(24)).toBeCloseTo(1, 5);
    for (let f = 1; f <= 24; f += 1) {
      expect(wires.get(f)!).toBeGreaterThan(wires.get(f - 1)!);
    }
  });

  it("maps custom tunings, capo, and live DI pitches near the active hand position", () => {
    // D4 (MIDI 62) in standard tuning appears on strings 2(3), 3(7), 4(12), 5(17), 6(22)
    const standardPositions = findFretPositionsForMidi(62, STANDARD_GUITAR_TUNING, 0);
    expect(standardPositions.map((p) => `${p.string}:${p.fret}`)).toEqual([
      "2:3",
      "3:7",
      "4:12",
      "5:17",
      "6:22",
    ]);

    // With Capo 2, all frets shift down by 2 (string 4 fret 10 = D4)
    const capo2Positions = findFretPositionsForMidi(62, STANDARD_GUITAR_TUNING, 2);
    expect(capo2Positions.some((p) => p.string === 4 && p.fret === 10)).toBe(true);

    // Live pitch mapping anchors preferred halo near reference note S4/F12
    const liveMatches = mapLivePitchToFretboard(
      62.04,
      4.0,
      STANDARD_GUITAR_TUNING,
      0,
      { string: 4, fret: 12 },
    );
    const preferred = liveMatches.find((m) => m.isPreferred);
    expect(preferred).toBeDefined();
    expect(preferred!.string).toBe(4);
    expect(preferred!.fret).toBe(12);
    expect(preferred!.noteName).toBe("D4");
    expect(preferred!.centsDeviation).toBe(4.0);
  });

  it("computes active and upcoming lesson notes smoothly at any playback timestamp", () => {
    const demo = createStudioDemoLessonDocument();
    const snap = getLessonPlaybackSnapshot(demo, 0.05, 2.0);
    expect(snap.currentBar).toBe(1);
    expect(snap.activeNotes.map((n) => n.id)).toContain("n-1");
    expect(snap.upcomingNotes.map((n) => n.id)).toEqual(
      expect.arrayContaining(["n-2", "n-3", "n-4"]),
    );
    expect(snap.activeSection?.id).toBe("sec-phrase-a");
    expect(snap.activeCue?.bar).toBe(1);
  });
});

describe("M4: Timing-Safe Manual Tab Editor & SQLite Undo/Redo Persistence (LOV-266)", () => {
  it("supports fret/string editing, adjacent-string same-pitch move, and TempoMap preservation", () => {
    const demo = createStudioDemoLessonDocument();
    const originalTempoMap = structuredClone(demo.tempoMap);
    const n1 = demo.notes.find((n) => n.id === "n-1")!;
    expect(n1.string).toBe(4);
    expect(n1.fret).toBe(12);
    expect(n1.midiPitch).toBe(62); // D4

    // Move n-1 to higher adjacent string (string 3) preserving exact pitch D4 -> fret 7
    const adjHigher = findAdjacentStringSamePitch(n1, "higher", demo.tuning, demo.capo);
    expect(adjHigher).toEqual({ string: 3, fret: 7, midiPitch: 62 });

    const movedHigher = moveNoteToAdjacentStringSamePitch(demo, "n-1", "higher");
    expect(movedHigher).not.toBeNull();
    const updatedN1 = movedHigher!.notes.find((n) => n.id === "n-1")!;
    expect(updatedN1.string).toBe(3);
    expect(updatedN1.fret).toBe(7);
    expect(updatedN1.midiPitch).toBe(62);
    expect(updatedN1.startBeat).toBe(n1.startBeat);
    expect(updatedN1.startTime).toBe(n1.startTime);
    expect(movedHigher!.tempoMap).toEqual(originalTempoMap);

    // Move back down to string 4 -> fret 12
    const movedBack = moveNoteToAdjacentStringSamePitch(movedHigher!, "n-1", "lower");
    expect(movedBack?.notes.find((n) => n.id === "n-1")).toMatchObject({
      string: 4,
      fret: 12,
      midiPitch: 62,
    });

    // Editing fret auto-recomputes MIDI pitch; nudging beat recalculates startTime from TempoMap
    const fretEdited = updateLessonNote(demo, "n-1", { fret: 14 });
    expect(fretEdited.notes.find((n) => n.id === "n-1")?.midiPitch).toBe(
      stringFretToMidi(4, 14),
    );

    const nudged = nudgeLessonNoteBeat(fretEdited, "n-1", 1.0);
    const nudgedNote = nudged.notes.find((n) => n.id === "n-1")!;
    expect(nudgedNote.startBeat).toBe(1.0);
    expect(nudgedNote.startTime).toBeCloseTo(
      beatToTimeSeconds(1.0, originalTempoMap),
      4,
    );
    expect(nudged.tempoMap).toEqual(originalTempoMap);
  });

  it("persists manual edits, sections, cues, and undo/redo history cleanly in SQLite", async () => {
    const adapter = await createSqliteAdapter();
    const migrations = runMigrations(adapter);
    const repository = new GuitarHomeRepository(adapter);
    const ctx = { adapter, repository, migrations, dbPath: ":memory:" };

    const initial = createStudioDemoLessonDocument();
    let history = createEditHistory();

    // Edit 1: Move n-1 to adjacent string (same pitch)
    const step1Lesson = moveNoteToAdjacentStringSamePitch(initial, "n-1", "higher")!;
    const push1 = pushLessonEdit(initial, step1Lesson, history);
    history = push1.history;

    // Edit 2: Add section, add cue, delete n-15
    const step2Lesson = deleteLessonNote(
      addLessonCue(
        addLessonSection(push1.lesson, {
          name: "Outro Coda",
          startTime: 8.8,
          endTime: 10.0,
        }),
        { bar: 4, time: 6.667, text: "Let D ring out cleanly" },
      ),
      "n-15",
    );
    const push2 = pushLessonEdit(push1.lesson, step2Lesson, history);
    history = push2.history;

    saveLessonRecord(ctx, push2.lesson, history);

    // Reload directly from SQLite (simulating full page reload)
    const reloaded = loadLessonRecord(ctx, initial.id);
    expect(reloaded).not.toBeNull();
    expect(reloaded!.lesson.notes.find((n) => n.id === "n-1")).toMatchObject({
      string: 3,
      fret: 7,
      midiPitch: 62,
    });
    expect(reloaded!.lesson.notes.some((n) => n.id === "n-15")).toBe(false);
    expect(reloaded!.lesson.sections.some((s) => s.name === "Outro Coda")).toBe(true);
    expect(reloaded!.history.past).toHaveLength(2);

    // Verify normalized tab_notes rows stayed in sync inside SQLite
    const persistedTabNotes = repository.tabNotes.listByTab(`tab-${initial.id}`);
    expect(persistedTabNotes).toHaveLength(reloaded!.lesson.notes.length);

    // Perform Undo twice and Redo once from reloaded SQLite history
    const undo1 = undoLessonEdit(reloaded!.lesson, reloaded!.history);
    expect(undo1).not.toBeNull();
    expect(undo1!.lesson.notes.some((n) => n.id === "n-15")).toBe(true);
    expect(undo1!.lesson.notes.find((n) => n.id === "n-1")?.string).toBe(3);

    const undo2 = undoLessonEdit(undo1!.lesson, undo1!.history);
    expect(undo2).not.toBeNull();
    expect(undo2!.lesson.notes.find((n) => n.id === "n-1")?.string).toBe(4);
    expect(undo2!.lesson.notes.find((n) => n.id === "n-1")?.fret).toBe(12);

    const redo1 = redoLessonEdit(undo2!.lesson, undo2!.history);
    expect(redo1).not.toBeNull();
    expect(redo1!.lesson.notes.find((n) => n.id === "n-1")?.string).toBe(3);

    adapter.close();
  });
});
