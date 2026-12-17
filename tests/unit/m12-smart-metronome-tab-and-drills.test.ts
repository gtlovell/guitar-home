import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CHORD_VOCAB_DRILL_CONFIG,
  DEFAULT_FUNK_RHYTHM_DRILL_CONFIG,
  FUSION_CHORD_VOICINGS,
  GuitarHomeRepository,
  addLessonTrack,
  analyzeDiTake,
  analyzeTempoDrift,
  applyTabAudioSyncAnchors,
  applyTempoMapOverride,
  beatToTimeSeconds,
  buildChordVocabularyDrillPlan,
  buildFunkRhythmDrillPlan,
  classifyNoteTransient,
  computeTempoMapBeatsFingerprint,
  createBendCurvePreset,
  createDefaultMetronomeConfig,
  deleteBeatMarker,
  detectPolyphonicChordWindow,
  detectTempoMapFromPcm,
  evaluateChordVocabularyDrill,
  evaluateFunkRhythmDrill,
  evaluateSmartMetronomeDriftAlignment,
  insertBeatMarker,
  lessonToAlphaTex,
  nudgeBeatMarker,
  parseAsciiTabToLesson,
  runMigrations,
  scheduleTempoMapMetronomeWindow,
  setBeatMarkerTime,
  switchLessonTrack,
  synthesizeChordVocabularyDrillTake,
  synthesizeClickWaveform,
  synthesizeFunkRhythmDrillTake,
  synthesizeGuitarDiClip,
  synthesizePolyphonicGuitarDiClip,
  updateLessonNote,
  type TempoBeat,
  type TempoMapPlaybackAnchor,
} from "@/core";
import { createSqliteAdapter } from "@/server/storage/sqlite-adapter";
import { importExternalTabFile } from "@/server/tab/importer";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

/**
 * Synthesizes a percussive click/drum track with smooth ±8 BPM organic tempo drift
 * (e.g., 102 BPM -> 118 BPM) and returns both PCM and exact ground-truth beat times.
 */
function synthesizeDriftingLiveRecording(options: {
  sampleRate: number;
  beatBpms: readonly number[];
  startOffsetSec?: number;
}): { mono: Float32Array; beatTimes: number[]; beats: TempoBeat[] } {
  const { sampleRate, beatBpms } = options;
  const startOffset = options.startOffsetSec ?? 0.25;
  const beatTimes: number[] = [];
  const beats: TempoBeat[] = [];

  let t = startOffset;
  for (let i = 0; i < beatBpms.length; i += 1) {
    beatTimes.push(Number(t.toFixed(4)));
    beats.push({
      time: Number(t.toFixed(4)),
      bar: Math.floor(i / 4) + 1,
      beat: (i % 4) + 1,
    });
    const bpm = beatBpms[i]!;
    t += 60 / bpm;
  }

  const totalSec = t + 0.4;
  const mono = new Float32Array(Math.ceil(totalSec * sampleRate));
  const accentClick = synthesizeClickWaveform("accent", sampleRate);
  const beatClick = synthesizeClickWaveform("beat", sampleRate);

  for (let i = 0; i < beatTimes.length; i += 1) {
    const sampleIdx = Math.round(beatTimes[i]! * sampleRate);
    const click = i % 4 === 0 ? accentClick : beatClick;
    for (let k = 0; k < click.length && sampleIdx + k < mono.length; k += 1) {
      mono[sampleIdx + k] = (mono[sampleIdx + k] ?? 0) + (click[k] ?? 0) * 0.85;
    }
  }

  return { mono, beatTimes, beats };
}

describe("Milestone 12: Smart Tempo-Drift Metronome, Full Tab Editor & Polyphonic Drills", () => {
  // ==========================================================================
  // LOV-285: Smart Tempo-Drift Metronome & Beat-Marker Nudge/Edit
  // ==========================================================================
  describe("LOV-285: Smart Tempo-Drift Metronome via TempoMap", () => {
    it("tracks ±8 BPM live tempo drift and keeps Smart Metronome clicks < 10 ms at 100% and 60% speed", () => {
      const sampleRate = 22050;
      // 24 beats drifting smoothly from 102 BPM up to 118 BPM (±8 BPM around 110 BPM)
      const beatBpms = Array.from({ length: 24 }, (_, idx) =>
        Number((102 + (16 * idx) / 23).toFixed(2)),
      );
      const { mono, beatTimes } = synthesizeDriftingLiveRecording({
        sampleRate,
        beatBpms,
      });

      const detected = detectTempoMapFromPcm(mono, sampleRate);
      expect(detected.beats.length).toBeGreaterThanOrEqual(20);

      const drift = analyzeTempoDrift(detected.beats, detected.bpmEstimate);
      expect(drift.hasTempoDrift).toBe(true);
      expect(drift.driftRangeBpm).toBeGreaterThanOrEqual(10);

      // Verify Smart Metronome click alignment at 100% AND 60% speed (< 10 ms error!)
      for (const speedRatio of [1.0, 0.6]) {
        const anchor: TempoMapPlaybackAnchor = {
          anchorInputTimeSeconds: 0,
          anchorContextTimeSeconds: 1.0,
          speedRatio,
          loopEnabled: false,
          loopStartSeconds: 0,
          loopEndSeconds: 0,
        };
        const events = scheduleTempoMapMetronomeWindow({
          beats: detected.beats,
          fallbackBpm: detected.bpmEstimate,
          anchor,
          windowStartAudio: 1.0,
          windowEndAudio: 1.0 + (beatTimes[beatTimes.length - 1]! + 1.0) / speedRatio,
          config: { ...createDefaultMetronomeConfig(), subdivision: "quarter" },
        });

        // Evaluate interior tracked beats (excluding boundary edge effects)
        const interiorTruth = beatTimes.slice(1, beatTimes.length - 1);
        const accuracy = evaluateSmartMetronomeDriftAlignment({
          events,
          expectedBeatTimesSong: interiorTruth,
          anchor,
        });

        expect(accuracy.matchedCount).toBe(interiorTruth.length);
        expect(accuracy.medianErrorMs).toBeLessThan(10);
        expect(accuracy.maxErrorMs).toBeLessThan(10);

        // Verify live localBpm & effectiveBpm follow the tempo acceleration
        const primaryEvents = events.filter((e) => e.subdivisionIndex === 0);
        expect(primaryEvents[primaryEvents.length - 2]!.localBpm!).toBeGreaterThan(
          primaryEvents[1]!.localBpm! + 10,
        );
        expect(primaryEvents[1]!.effectiveBpm!).toBeCloseTo(
          primaryEvents[1]!.localBpm! * speedRatio,
          1,
        );
      }
    });

    it("interpolates 8ths, 16ths, triplets, and shuffle proportionally across adjacent variable-length beats", () => {
      // Beat 1->2 = 0.600s (100 BPM), Beat 2->3 = 0.480s (125 BPM)
      const beats: TempoBeat[] = [
        { time: 0.0, bar: 1, beat: 1 },
        { time: 0.6, bar: 1, beat: 2 },
        { time: 1.08, bar: 1, beat: 3 },
        { time: 1.56, bar: 1, beat: 4 },
      ];
      const anchor: TempoMapPlaybackAnchor = {
        anchorInputTimeSeconds: 0,
        anchorContextTimeSeconds: 0,
        speedRatio: 0.6,
        loopEnabled: false,
        loopStartSeconds: 0,
        loopEndSeconds: 0,
      };

      const checkSub = (
        subdivision: "eighth" | "sixteenth" | "triplet" | "shuffle",
        expectedFracs: readonly number[],
      ) => {
        const evs = scheduleTempoMapMetronomeWindow({
          beats,
          fallbackBpm: 112,
          anchor,
          windowStartAudio: 0,
          windowEndAudio: 3.0,
          config: { ...createDefaultMetronomeConfig(), subdivision },
        });

        const beat1Subs = evs.filter((e) => e.bar === 1 && e.beat === 1);
        const beat2Subs = evs.filter((e) => e.bar === 1 && e.beat === 2);
        expect(beat1Subs).toHaveLength(expectedFracs.length);
        expect(beat2Subs).toHaveLength(expectedFracs.length);

        expectedFracs.forEach((frac, idx) => {
          expect(beat1Subs[idx]!.songTimeSeconds!).toBeCloseTo(0.0 + frac * 0.6, 3);
          expect(beat2Subs[idx]!.songTimeSeconds!).toBeCloseTo(0.6 + frac * 0.48, 3);
          // AudioContext time must scale cleanly by 1 / 0.6
          expect(beat2Subs[idx]!.audioTimeSeconds).toBeCloseTo(
            (0.6 + frac * 0.48) / 0.6,
            3,
          );
        });
      };

      checkSub("eighth", [0, 0.5]);
      checkSub("sixteenth", [0, 0.25, 0.5, 0.75]);
      checkSub("triplet", [0, 1 / 3, 2 / 3]);
      checkSub("shuffle", [0, 2 / 3]);
    });

    it("edits individual beat markers directly on TempoMap.beats with ripple, insert, delete, and live fingerprint invalidation", () => {
      const initial: TempoBeat[] = [
        { time: 0.0, bar: 1, beat: 1 },
        { time: 0.5, bar: 1, beat: 2 },
        { time: 1.0, bar: 1, beat: 3 },
        { time: 1.5, bar: 1, beat: 4 },
        { time: 2.0, bar: 2, beat: 1 },
      ];
      const fpBefore = computeTempoMapBeatsFingerprint(initial);

      // Single-beat nudge (+25ms on beat index 2)
      const nudged = nudgeBeatMarker(initial, 2, 0.025, { ripple: "none" });
      expect(nudged[2]!.time).toBeCloseTo(1.025, 4);
      expect(nudged[1]!.time).toBe(0.5);
      expect(nudged[3]!.time).toBe(1.5);
      expect(computeTempoMapBeatsFingerprint(nudged)).not.toBe(fpBefore);

      // Shift-following ripple (+40ms from beat index 2 onward)
      const shifted = setBeatMarkerTime(initial, 2, 1.04, {
        ripple: "shift_following",
      });
      expect(shifted[2]!.time).toBeCloseTo(1.04, 4);
      expect(shifted[3]!.time).toBeCloseTo(1.54, 4);
      expect(shifted[4]!.time).toBeCloseTo(2.04, 4);

      // Insert & delete beat marker with clean bar/beat renumbering
      const inserted = insertBeatMarker(initial, 1.25, "4/4");
      expect(inserted).toHaveLength(6);
      expect(inserted[3]!.time).toBeCloseTo(1.25, 4);

      const deleted = deleteBeatMarker(inserted, 3, "4/4");
      expect(deleted).toHaveLength(5);
      expect(deleted[4]!.bar).toBe(2);
      expect(deleted[4]!.beat).toBe(1);

      // applyTempoMapOverride integrates beatEdit directly and updates synced beatToTimeSeconds
      const overrideRes = applyTempoMapOverride(initial, 120, "4/4", {
        beatEdit: {
          action: "nudge",
          beatIndex: 4,
          deltaSeconds: 0.035,
          ripple: "none",
        },
        durationSeconds: 10,
      });
      expect(overrideRes.beats[4]!.time).toBeCloseTo(2.035, 4);
      expect(
        beatToTimeSeconds(4, {
          bpmEstimate: overrideRes.bpmEstimate,
          timeSignature: [4, 4],
          beats: overrideRes.beats,
        }),
      ).toBeCloseTo(2.035, 4);
    });
  });

  // ==========================================================================
  // LOV-288: Guitar Pro, MusicXML & ASCII Tab Import + Full Articulation Editor
  // ==========================================================================
  describe("LOV-288: GP / MusicXML / ASCII Import, Articulations & Audio Sync Anchors", () => {
    it("parses 6-string and 7-string ASCII tabs with bends/releases, vibrato, slides, hammer-ons, pull-offs, PM, and ghost notes", () => {
      const ascii6 = `
Title: Fusion Lick Study
Tempo: 116
Time: 4/4

[Solo Phrase]
PM-----
e|-----------------------------|
B|---------12b14r12--15~-------|
G|--10h12p10--------14/16--x---|
D|-----------------------------|
A|--5--7-----------------------|
E|-----------------------------|
`;
      const lesson = parseAsciiTabToLesson(ascii6, {
        originalFileName: "fusion-lick.txt",
      });

      expect(lesson.source).toBe("import");
      expect(lesson.title).toBe("Fusion Lick Study");
      expect(lesson.tempoMap.bpmEstimate).toBe(116);
      expect(lesson.tuning).toHaveLength(6);
      expect(lesson.sections[0]?.name).toBe("Solo Phrase");

      const bendNote = lesson.notes.find((n) => n.techniques.includes("bend"));
      expect(bendNote).toBeDefined();
      expect(bendNote!.bendSemitones).toBe(2);
      expect(bendNote!.bendCurve?.length).toBeGreaterThanOrEqual(3);
      expect(bendNote!.bendCurve![bendNote!.bendCurve!.length - 1]!.semitones).toBe(0);

      expect(lesson.notes.some((n) => n.techniques.includes("hammer_on"))).toBe(true);
      expect(lesson.notes.some((n) => n.techniques.includes("pull_off"))).toBe(true);
      expect(lesson.notes.some((n) => n.techniques.includes("vibrato"))).toBe(true);
      expect(lesson.notes.some((n) => n.techniques.includes("slide"))).toBe(true);
      expect(lesson.notes.some((n) => n.techniques.includes("ghost"))).toBe(true);

      // Verify 7-string ASCII tab support (4–8 strings)
      const ascii7 = `
e|----------------|
B|----------------|
G|----------------|
D|----------------|
A|----------------|
E|---0--2---------|
B|---0--3--5------|
`;
      const lesson7 = parseAsciiTabToLesson(ascii7);
      expect(lesson7.tuning).toHaveLength(7);
      expect(lesson7.notes.some((n) => n.string === 7)).toBe(true);

      // Verify alphaTex rendering includes multi-point bend curve & distinct slide notation
      const tex = lessonToAlphaTex(lesson);
      expect(tex.alphaTex).toContain("b (0 4 4 0)");
      expect(tex.alphaTex).toContain("ss");
    });

    it("imports real binary Guitar Pro (.gp) and MusicXML files via alphaTab ScoreLoader and preserves original bytes", async () => {
      const alphaTab = await import("@coderline/alphatab");

      // Build a real multi-track GP7 binary (Track 1: 7-string guitar with multi-point bend + vibrato + PM + ghost; Track 2: 4-string bass)
      const importer = new alphaTab.importer.AlphaTexImporter();
      const atSettings = new alphaTab.Settings();
      atSettings.core.logLevel = alphaTab.LogLevel.None;
      importer.initFromString(
        `
\\title "M12 GP7 Fusion"
\\tempo 118
\\track "Lead 7-Str"
\\tuning (E4 B3 G3 D3 A2 E2 B1)
12.4{b (0 4 4 0) vw}.4 14.4{h}.8 12.4{ss}.8 3.7{pm g}.2
\\track "Bass 4-Str"
\\tuning (G2 D2 A1 E1)
5.4.2 7.3.2
`,
        atSettings,
      );
      const builtScore = importer.readScore();
      const gp7Bytes = new alphaTab.exporter.Gp7Exporter().export(builtScore, null);
      expect(gp7Bytes.byteLength).toBeGreaterThan(200);

      // Import into a temporary SQLite DB
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "guitar-home-m12-"));
      tempDirs.push(tmpDir);
      const dbPath = path.join(tmpDir, "test.sqlite");
      const db = await createSqliteAdapter({ filePath: dbPath });
      const migrations = runMigrations(db);
      const ctx = {
        adapter: db,
        repository: new GuitarHomeRepository(db),
        migrations,
        dbPath,
      };

      try {
        const gpImported = await importExternalTabFile(ctx, {
          fileName: "m12-fusion-demo.gp",
          bytes: gp7Bytes,
        });

        expect(gpImported.format).toBe("gp");
        expect(gpImported.lesson.source).toBe("import");
        expect(gpImported.lesson.tracks?.length).toBe(2);
        expect(gpImported.lesson.tuning).toHaveLength(7);
        expect(gpImported.lesson.notes.some((n) => n.string === 7)).toBe(true);
        expect(gpImported.lesson.notes.some((n) => n.techniques.includes("bend"))).toBe(
          true,
        );
        expect(
          gpImported.lesson.notes.some(
            (n) => (n.bendCurve?.length ?? 0) >= 4 && n.bendSemitones === 2,
          ),
        ).toBe(true);

        // Verify tab row preserved original file_path and format = "gp"
        const tabRow = ctx.repository.tabs.getById(`tab-${gpImported.lesson.id}`);
        expect(tabRow?.format).toBe("gp");
        expect(tabRow?.file_path).toBe(gpImported.originalAssetPath);

        // Switch to 4-string bass track cleanly
        const onBass = switchLessonTrack(gpImported.lesson, 1);
        expect(onBass.tuning).toHaveLength(4);
        expect(onBass.notes.length).toBeGreaterThanOrEqual(2);

        // Import MusicXML file with explicit 6-string <staff-tuning>
        const musicXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>MusicXML Dorian Study</work-title></work>
  <part-list><score-part id="P1"><part-name>Electric Guitar</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>2</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>TAB</sign><line>5</line></clef>
        <staff-details>
          <staff-lines>6</staff-lines>
          <staff-tuning line="1"><tuning-step>E</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
          <staff-tuning line="2"><tuning-step>A</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
          <staff-tuning line="3"><tuning-step>D</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="4"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="5"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="6"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning>
        </staff-details>
      </attributes>
      <direction><sound tempo="110"/></direction>
      <note>
        <pitch><step>D</step><octave>4</octave></pitch>
        <duration>4</duration><type>half</type>
        <notations><technical><string>4</string><fret>12</fret></technical></notations>
      </note>
      <note>
        <pitch><step>E</step><octave>4</octave></pitch>
        <duration>4</duration><type>half</type>
        <notations><technical><string>4</string><fret>14</fret></technical></notations>
      </note>
    </measure>
  </part>
</score-partwise>`;

        const xmlImported = await importExternalTabFile(ctx, {
          fileName: "dorian-study.musicxml",
          bytes: new TextEncoder().encode(musicXml),
        });
        expect(xmlImported.format).toBe("musicxml");
        expect(xmlImported.lesson.notes.length).toBeGreaterThanOrEqual(2);
        expect(xmlImported.lesson.notes[0]!.fret).toBe(12);
        expect(xmlImported.lesson.notes[0]!.string).toBe(4);
      } finally {
        db.close();
      }
    });

    it("supports full articulation authoring, 8-string multi-track editing, and bar-to-audio alignment anchors", () => {
      let lesson = parseAsciiTabToLesson(`
Tempo: 120
e|---12---14---|---15---17---|
B|-------------|-------------|
G|-------------|-------------|
D|-------------|-------------|
A|-------------|-------------|
E|-------------|-------------|
`);
      const firstNoteId = lesson.notes[0]!.id;
      const preset = createBendCurvePreset("bend_release");
      lesson = updateLessonNote(lesson, firstNoteId, {
        techniques: ["bend", "vibrato", "slide", "grace"],
        bendSemitones: preset.bendSemitones,
        bendCurve: preset.bendCurve,
        slideType: "shift",
        vibratoStyle: "wide",
        graceType: "on_beat",
      });

      const updated = lesson.notes.find((n) => n.id === firstNoteId)!;
      expect(updated.bendCurve).toHaveLength(4);
      expect(updated.slideType).toBe("shift");
      expect(updated.vibratoStyle).toBe("wide");
      expect(updated.graceType).toBe("on_beat");

      const tex = lessonToAlphaTex(lesson);
      expect(tex.alphaTex).toContain("b (0 4 4 0)");
      expect(tex.alphaTex).toContain("vw");
      expect(tex.alphaTex).toContain("ss");
      expect(tex.alphaTex).toContain("gr ob");

      // Add an 8-string extended-range track
      lesson = addLessonTrack(lesson, {
        name: "8-String Rhythm",
        tuning: [30, 35, 40, 45, 50, 55, 59, 64],
      });
      expect(lesson.tuning).toHaveLength(8);
      expect(lesson.tracks).toHaveLength(2);

      // Apply Bar 1 -> 0.500s and Bar 2 -> 2.700s audio alignment anchors
      const synced = applyTabAudioSyncAnchors(lesson, [
        { id: "a1", bar: 1, beat: 1, audioTimeSec: 0.5, label: "Intro" },
        { id: "a2", bar: 2, beat: 1, audioTimeSec: 2.7, label: "Bar 2" },
      ]);
      expect(beatToTimeSeconds(0, synced.tempoMap)).toBeCloseTo(0.5, 3);
      expect(beatToTimeSeconds(4, synced.tempoMap)).toBeCloseTo(2.7, 3);
      // Midpoint of bar 1 (beat 2) should sit halfway at 1.600s
      expect(beatToTimeSeconds(2, synced.tempoMap)).toBeCloseTo(1.6, 3);
    });
  });

  // ==========================================================================
  // LOV-289: Polyphonic Chord Detection, Pick-vs-Legato Classifier & M12 Drills
  // ==========================================================================
  describe("LOV-289: Polyphonic Chord Detection, Transient Classifier & Funk/Chord Drills", () => {
    it("identifies target fusion voicings (maj7#11, m9, 13, sus, slash) on clean DI fixtures and strictly gates distorted signals", () => {
      const sampleRate = 44100;
      const targetSymbols = ["Cmaj7#11", "Dm9", "G13", "D9sus4", "Fmaj7/G", "D/F#"];
      const candidates = FUSION_CHORD_VOICINGS.map((v) => v.symbol);

      for (const sym of targetSymbols) {
        const voicing = FUSION_CHORD_VOICINGS.find((v) => v.symbol === sym)!;
        expect(voicing).toBeDefined();

        const cleanPcm = synthesizePolyphonicGuitarDiClip(
          { sampleRate, durationSec: 0.9, seed: 42 },
          [
            {
              startSec: 0.02,
              durationSec: 0.82,
              midiNotes: voicing.tones.map((t) => t.midiPitch),
              style: "open_chord",
              gain: 0.46,
            },
          ],
        );

        const det = detectPolyphonicChordWindow(cleanPcm, {
          sampleRate,
          candidateSymbols: candidates,
        });
        expect(det.gated).toBe(false);
        expect(det.signalHealth.isCleanDi).toBe(true);
        expect(det.detectedSymbol).toBe(sym);
        expect(det.confidence).toBeGreaterThanOrEqual(0.62);
      }

      // Verify distortion/overdrive gating prevents false chord reads!
      const dm9 = FUSION_CHORD_VOICINGS.find((v) => v.symbol === "Dm9")!;
      const distortedPcm = synthesizePolyphonicGuitarDiClip(
        { sampleRate, durationSec: 0.9, overdriveGain: 10.0, seed: 99 },
        [
          {
            startSec: 0.02,
            durationSec: 0.82,
            midiNotes: dm9.tones.map((t) => t.midiPitch),
            style: "open_chord",
            gain: 0.55,
          },
        ],
      );
      const distortedDet = detectPolyphonicChordWindow(distortedPcm, {
        sampleRate,
        candidateSymbols: candidates,
      });
      expect(distortedDet.gated).toBe(true);
      expect(distortedDet.gateReason).toBe("distortion_detected");
      expect(distortedDet.detectedSymbol).toBeNull();
    });

    it("classifies picked, hammer-on/pull-off, palm-mute, and ghost-chuck transients reliably", () => {
      const sampleRate = 44100;

      // 1. Legato run: picked first note + hammer-on + pull-off
      const legatoPcm = synthesizeGuitarDiClip(
        { sampleRate, durationSec: 1.2, noiseFloorAmplitude: 0.0002, seed: 11 },
        [],
        [
          {
            startSec: 0.08,
            midiNotes: [62, 64, 62],
            noteDurationsSec: [0.28, 0.28, 0.32],
          },
        ],
      );
      const analyzedLegato = analyzeDiTake(legatoPcm, { sampleRate });
      expect(analyzedLegato.notes.length).toBeGreaterThanOrEqual(3);
      expect(analyzedLegato.notes[0]!.articulationClass).toBe("picked");
      expect(analyzedLegato.notes[1]!.articulationClass).toBe("hammer_on");
      expect(analyzedLegato.notes[2]!.articulationClass).toBe("pull_off");

      // 2. Ghost chuck vs palm mute
      const funkPcm = synthesizePolyphonicGuitarDiClip(
        { sampleRate, durationSec: 0.8, seed: 22 },
        [
          { startSec: 0.06, durationSec: 0.06, midiNotes: [], style: "ghost_chuck", gain: 0.32 },
          { startSec: 0.35, durationSec: 0.14, midiNotes: [45, 50], style: "palm_mute", gain: 0.44 },
        ],
      );
      const ghostClass = classifyNoteTransient(funkPcm, sampleRate, {
        startTimeSec: 0.06,
        endTimeSec: 0.14,
        contourArticulation: "picked",
        pitchConfidence: 0.12,
      });
      expect(ghostClass.articulationClass).toBe("ghost_chuck");

      const pmClass = classifyNoteTransient(funkPcm, sampleRate, {
        startTimeSec: 0.35,
        endTimeSec: 0.5,
        contourArticulation: "picked",
        pitchConfidence: 0.85,
      });
      expect(pmClass.articulationClass).toBe("palm_mute");
    });

    it("scores Funk Rhythm-Guitar Drill (timing offset, SD, muted-note consistency) and Fusion Chord-Vocabulary Drill accurately", () => {
      const sampleRate = 44100;

      // 1. Funk Rhythm-Guitar Drill
      const funkCfg = { ...DEFAULT_FUNK_RHYTHM_DRILL_CONFIG, bpm: 100, bars: 1 };
      const funkPlan = buildFunkRhythmDrillPlan(funkCfg);
      expect(funkPlan.slots).toHaveLength(16);

      const cleanFunk = synthesizeFunkRhythmDrillTake(funkCfg, "clean", sampleRate);
      const cleanFunkEval = evaluateFunkRhythmDrill(
        "att-funk-clean",
        funkCfg,
        cleanFunk,
        sampleRate,
      );
      expect(cleanFunkEval.scoring.score.overall).toBeGreaterThanOrEqual(80);
      expect(cleanFunkEval.mutedNoteConsistency).toBeGreaterThanOrEqual(75);
      expect(Math.abs(cleanFunkEval.meanOffsetMs ?? 99)).toBeLessThanOrEqual(15);
      expect(cleanFunkEval.scoring.noteResults).toHaveLength(16);

      const unmutedFunk = synthesizeFunkRhythmDrillTake(
        funkCfg,
        "unmuted_ghosts",
        sampleRate,
      );
      const unmutedEval = evaluateFunkRhythmDrill(
        "att-funk-unmuted",
        funkCfg,
        unmutedFunk,
        sampleRate,
      );
      expect(unmutedEval.mutedNoteConsistency).toBeLessThan(
        cleanFunkEval.mutedNoteConsistency,
      );

      // 2. Fusion Chord-Vocabulary Drill (all 5 fusion families: maj7#11, m9, 13, sus, slash)
      const chordCfg = {
        ...DEFAULT_CHORD_VOCAB_DRILL_CONFIG,
        category: "all" as const,
      };
      const chordPlan = buildChordVocabularyDrillPlan(chordCfg);
      expect(chordPlan.steps).toHaveLength(5);

      const cleanChords = synthesizeChordVocabularyDrillTake(
        chordCfg,
        "clean",
        sampleRate,
      );
      const cleanChordEval = evaluateChordVocabularyDrill(
        "att-chord-clean",
        chordCfg,
        cleanChords,
        sampleRate,
      );
      expect(cleanChordEval.matchedCount).toBe(5);
      expect(cleanChordEval.voicingAccuracy).toBe(100);
      expect(cleanChordEval.scoring.score.overall).toBeGreaterThanOrEqual(90);
      expect(cleanChordEval.scoring.noteResults).toHaveLength(5);

      // Distorted chord drill take must be strictly confidence-gated (no false hits)
      const distortedChords = synthesizeChordVocabularyDrillTake(
        chordCfg,
        "distorted",
        sampleRate,
      );
      const distortedEval = evaluateChordVocabularyDrill(
        "att-chord-distorted",
        chordCfg,
        distortedChords,
        sampleRate,
      );
      expect(distortedEval.gatedCount).toBe(5);
      expect(distortedEval.matchedCount).toBe(0);
    });
  });
});
