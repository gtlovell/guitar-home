import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BEND_DRILL_CONFIG,
  DEFAULT_LEGATO_DRILL_CONFIG,
  DEFAULT_TIMING_DRILL_CONFIG,
  DEFAULT_VIBRATO_DRILL_CONFIG,
  GuitarHomeRepository,
  alignAndScoreTake,
  analyzeDiTake,
  buildLegatoDrillPlan,
  buildTimingDrillPlan,
  decodeWavPcm,
  evaluateBendDrill,
  evaluateLegatoDrill,
  evaluateTimingDrill,
  evaluateVibratoDrill,
  runMigrations,
  synthesizeBendDrillTake,
  synthesizeLegatoDrillTake,
  synthesizeTimingDrillTake,
  synthesizeVibratoDrillTake,
  type ExpectedNote,
  type TakeAnalysisResult,
} from "../../src/core";
import { createSqliteAdapter } from "../../src/server/storage/sqlite-adapter";

const FIXTURES_DIR = path.join(process.cwd(), "tests/fixtures/audio");

function loadWavFixture(slug: string): {
  samples: Float32Array;
  sampleRate: number;
} {
  const wavBytes = new Uint8Array(
    fs.readFileSync(path.join(FIXTURES_DIR, `${slug}.wav`)),
  );
  const decoded = decodeWavPcm(wavBytes);
  const mono = decoded.channels[0];
  if (!mono) throw new Error(`Missing audio channel in ${slug}.wav`);
  return { samples: mono, sampleRate: decoded.sampleRate };
}

function makeMockTakeAnalysis(
  notes: TakeAnalysisResult["notes"],
  latencyCompensatedMs = 0,
): TakeAnalysisResult {
  return {
    sampleRate: 44100,
    durationSeconds: 3.0,
    latencyCompensatedMs,
    extractorName: "mock",
    contour: [],
    onsets: notes.map((n) => ({
      timeSec: n.startTimeSec,
      strength: 0.9,
      flux: 0.9,
      rms: n.rmsMean,
      rmsDb: n.rmsDb,
    })),
    notes,
    bends: [],
    vibratoPassages: [],
    legato: {
      runs: [],
      totalNotes: notes.length,
      pickedCount: notes.length,
      hammerOnCount: 0,
      pullOffCount: 0,
      legatoTransitionCount: 0,
      meanIoiMs: null,
      ioiStdDevMs: null,
      amplitudeStdDevDb: null,
      timingEvenness: null,
      amplitudeEvenness: null,
      overallEvenness: null,
    },
    lowConfidenceNoteCount: notes.filter((n) => n.lowConfidence).length,
  };
}

describe("Milestone 6: Scoring Engine, Technique Drills & Take Persistence", () => {
  describe("Pure-TS Attempt Scoring Engine (LOV-271)", () => {
    const expectedFour: ExpectedNote[] = [
      { id: "e1", expectedTimeSec: 0.2, durationSec: 0.3, midiPitch: 62, string: 3, fret: 7, isStrongBeat: true, isChordTone: true },
      { id: "e2", expectedTimeSec: 0.6, durationSec: 0.3, midiPitch: 64, string: 3, fret: 9 },
      { id: "e3", expectedTimeSec: 1.0, durationSec: 0.3, midiPitch: 65, string: 3, fret: 10, isStrongBeat: true, isChordTone: true },
      { id: "e4", expectedTimeSec: 1.4, durationSec: 0.3, midiPitch: 67, string: 3, fret: 12 },
    ];

    it("marks low-confidence detections neutrally instead of penalizing pitch accuracy", () => {
      const analysis = makeMockTakeAnalysis([
        {
          id: "n1", startTimeSec: 0.203, endTimeSec: 0.45, durationSec: 0.247,
          articulation: "picked", startMidiFloat: 62.02, medianMidiFloat: 62.02,
          midiPitch: 62, noteName: "D4", centsDeviation: 2, confidence: 0.94,
          lowConfidence: false, rmsMean: 0.2, rmsPeak: 0.4, rmsDb: -14,
          contourStartIndex: 0, contourEndIndex: 0, bend: null, vibrato: null,
        },
        {
          id: "n2", startTimeSec: 0.602, endTimeSec: 0.85, durationSec: 0.248,
          articulation: "picked", startMidiFloat: 64.9, medianMidiFloat: 64.9,
          midiPitch: 65, noteName: "F4", centsDeviation: -10, confidence: 0.41,
          lowConfidence: true, rmsMean: 0.05, rmsPeak: 0.1, rmsDb: -26,
          contourStartIndex: 0, contourEndIndex: 0, bend: null, vibrato: null,
        },
        {
          id: "n3", startTimeSec: 0.998, endTimeSec: 1.25, durationSec: 0.252,
          articulation: "picked", startMidiFloat: 65.01, medianMidiFloat: 65.01,
          midiPitch: 65, noteName: "F4", centsDeviation: 1, confidence: 0.92,
          lowConfidence: false, rmsMean: 0.2, rmsPeak: 0.4, rmsDb: -14,
          contourStartIndex: 0, contourEndIndex: 0, bend: null, vibrato: null,
        },
        {
          id: "n4", startTimeSec: 1.404, endTimeSec: 1.65, durationSec: 0.246,
          articulation: "picked", startMidiFloat: 66.98, medianMidiFloat: 66.98,
          midiPitch: 67, noteName: "G4", centsDeviation: -2, confidence: 0.91,
          lowConfidence: false, rmsMean: 0.2, rmsPeak: 0.4, rmsDb: -14,
          contourStartIndex: 0, contourEndIndex: 0, bend: null, vibrato: null,
        },
      ]);

      const summary = alignAndScoreTake({
        attemptId: "att-low-conf",
        expectedNotes: expectedFour,
        analysis,
      });

      // Low-confidence note e2 must be marked neutral and excluded from penalty
      expect(summary.evaluatedNotes[1]?.status).toBe("low_confidence");
      expect(summary.evaluatedNotes[1]?.isLowConfidence).toBe(true);
      expect(summary.stats.lowConfidenceCount).toBe(1);
      expect(summary.score.pitch_accuracy).toBe(100);
      expect(summary.score.chord_tone_targeting).toBe(100);
    });

    it("handles missed notes deterministically and reflects tunable ScoringConfig thresholds", () => {
      const analysis = makeMockTakeAnalysis([
        {
          id: "n1", startTimeSec: 0.201, endTimeSec: 0.45, durationSec: 0.249,
          articulation: "picked", startMidiFloat: 62.14, medianMidiFloat: 62.14, // +14 cents
          midiPitch: 62, noteName: "D4", centsDeviation: 14, confidence: 0.95,
          lowConfidence: false, rmsMean: 0.2, rmsPeak: 0.4, rmsDb: -14,
          contourStartIndex: 0, contourEndIndex: 0, bend: null, vibrato: null,
        },
        // e2 missed!
        {
          id: "n3", startTimeSec: 1.002, endTimeSec: 1.25, durationSec: 0.248,
          articulation: "picked", startMidiFloat: 65.0, medianMidiFloat: 65.0,
          midiPitch: 65, noteName: "F4", centsDeviation: 0, confidence: 0.95,
          lowConfidence: false, rmsMean: 0.2, rmsPeak: 0.4, rmsDb: -14,
          contourStartIndex: 0, contourEndIndex: 0, bend: null, vibrato: null,
        },
        {
          id: "n4", startTimeSec: 1.401, endTimeSec: 1.65, durationSec: 0.249,
          articulation: "picked", startMidiFloat: 67.0, medianMidiFloat: 67.0,
          midiPitch: 67, noteName: "G4", centsDeviation: 0, confidence: 0.95,
          lowConfidence: false, rmsMean: 0.2, rmsPeak: 0.4, rmsDb: -14,
          contourStartIndex: 0, contourEndIndex: 0, bend: null, vibrato: null,
        },
      ]);

      // Default ±20c: e1 (+14c) passes -> 3/4 = 75%
      const defaultRes = alignAndScoreTake({
        attemptId: "att-default-tol",
        expectedNotes: expectedFour,
        analysis,
      });
      expect(defaultRes.stats.missedCount).toBe(1);
      expect(defaultRes.evaluatedNotes[1]?.status).toBe("missed");
      expect(defaultRes.evaluatedNotes[0]?.status).toBe("hit");
      expect(defaultRes.score.pitch_accuracy).toBe(75);

      // Tightened ±10c config: e1 (+14c) becomes "sharp" -> 2/4 = 50%
      const strictRes = alignAndScoreTake({
        attemptId: "att-strict-tol",
        expectedNotes: expectedFour,
        analysis,
        config: { pitchToleranceCents: 10 },
      });
      expect(strictRes.evaluatedNotes[0]?.status).toBe("sharp");
      expect(strictRes.score.pitch_accuracy).toBe(50);
    });

    it("persists Drill, PracticeSession, Attempt, NoteResult, AttemptScore, and SkillSnapshot to SQLite", async () => {
      const adapter = await createSqliteAdapter();
      runMigrations(adapter);
      const repo = new GuitarHomeRepository(adapter);

      const samples = synthesizeBendDrillTake(DEFAULT_BEND_DRILL_CONFIG, "clean", 44100);
      const analysis = analyzeDiTake(samples, { sampleRate: 44100 });
      const evalRes = evaluateBendDrill("att-sql-bend-1", DEFAULT_BEND_DRILL_CONFIG, analysis);

      const drill = repo.drills.create({
        id: evalRes.plan.drillId,
        type: "bend",
        settings_json: { ...DEFAULT_BEND_DRILL_CONFIG },
      });
      const session = repo.practiceSessions.create({
        id: "sess-m6-1",
        started_at: "2026-12-15T15:00:00.000Z",
        ended_at: null,
        plan_json: { source: "m6-test" },
        notes: null,
      });
      const attempt = repo.attempts.create({
        id: evalRes.scoring.attemptId,
        session_id: session.id,
        target_type: "drill",
        target_id: drill.id,
        tempo: 90,
        speed: 1.0,
        recording_path: null,
        created_at: "2026-12-15T15:01:00.000Z",
      });
      for (const nr of evalRes.scoring.noteResults) {
        repo.noteResults.create(nr);
      }
      repo.attemptScores.create(evalRes.scoring.score);
      for (let i = 0; i < evalRes.scoring.skillSnapshots.length; i += 1) {
        const snap = evalRes.scoring.skillSnapshots[i]!;
        repo.skillSnapshots.create({
          id: `snap-test-${i}`,
          date: "2026-12-15",
          skill: snap.skill,
          value: snap.value,
        });
      }

      const loadedScore = repo.attemptScores.getByAttemptId(attempt.id);
      const loadedNotes = repo.noteResults.listByAttempt(attempt.id);
      const loadedSnaps = repo.skillSnapshots.list();

      expect(loadedScore).not.toBeNull();
      expect(loadedScore?.bend_accuracy).toBeGreaterThanOrEqual(85);
      expect(loadedNotes).toHaveLength(1);
      expect(loadedSnaps.some((s) => s.skill === "bend_accuracy")).toBe(true);
      adapter.close();
    });
  });

  describe("Bend Intonation & Vibrato Drills (LOV-269)", () => {
    it("excludes bend travel frames so slow expressive bends still achieve ≤ 10 cents peak accuracy", () => {
      const slowSamples = synthesizeBendDrillTake(
        DEFAULT_BEND_DRILL_CONFIG,
        "slow_expressive",
        44100,
      );
      const analysis = analyzeDiTake(slowSamples, { sampleRate: 44100 });
      const evalRes = evaluateBendDrill(
        "att-bend-slow",
        DEFAULT_BEND_DRILL_CONFIG,
        analysis,
      );

      expect(evalRes.detectedBend).not.toBeNull();
      expect(evalRes.travelFramesExcluded).toBeGreaterThan(20);
      expect(evalRes.plateauFramesCount).toBeGreaterThan(20);
      expect(Math.abs(evalRes.peakCentsError ?? 999)).toBeLessThanOrEqual(10);
      expect(evalRes.withinTargetCents).toBe(true);
      expect(evalRes.scoring.score.bend_accuracy ?? 0).toBeGreaterThanOrEqual(90);
      expect(evalRes.hasRelease).toBe(true);
      expect(evalRes.releaseControlScore ?? 0).toBeGreaterThanOrEqual(75);
    });

    it("flags under-bent takes (-24c) outside ±10c target and scores half/whole/1.5-step DI fixture", () => {
      const flatSamples = synthesizeBendDrillTake(
        DEFAULT_BEND_DRILL_CONFIG,
        "flat",
        44100,
      );
      const flatAnalysis = analyzeDiTake(flatSamples, { sampleRate: 44100 });
      const flatEval = evaluateBendDrill(
        "att-bend-flat",
        DEFAULT_BEND_DRILL_CONFIG,
        flatAnalysis,
      );

      expect(flatEval.withinTargetCents).toBe(false);
      expect(flatEval.peakCentsError ?? 0).toBeLessThan(-12);

      // Checked-in DI audio fixture: first bend is half-step (+1 st) from G4 (S3/F12)
      const fixture = loadWavFixture("bends-half-whole-1p5");
      const fixAnalysis = analyzeDiTake(fixture.samples, {
        sampleRate: fixture.sampleRate,
      });
      const halfCfg = {
        ...DEFAULT_BEND_DRILL_CONFIG,
        targetSemitones: 1 as const,
        string: 3 as const,
        fret: 12,
      };
      const fixEval = evaluateBendDrill("att-bend-fix", halfCfg, fixAnalysis);
      expect(fixEval.withinTargetCents).toBe(true);
      expect(Math.abs(fixEval.peakCentsError ?? 99)).toBeLessThanOrEqual(10);
    });

    it("measures vibrato rate (4-7 Hz zone), width, and evenness on fixtures and rejects fast 8.6 Hz vibrato", () => {
      const cleanVib = synthesizeVibratoDrillTake(
        DEFAULT_VIBRATO_DRILL_CONFIG,
        "clean",
        44100,
      );
      const cleanAnalysis = analyzeDiTake(cleanVib, { sampleRate: 44100 });
      const cleanEval = evaluateVibratoDrill(
        "att-vib-clean",
        DEFAULT_VIBRATO_DRILL_CONFIG,
        cleanAnalysis,
      );

      expect(cleanEval.inRateZone).toBe(true);
      expect(cleanEval.rateHz ?? 0).toBeGreaterThanOrEqual(4.5);
      expect(cleanEval.rateHz ?? 99).toBeLessThanOrEqual(6.5);
      expect(cleanEval.widthCents ?? 0).toBeGreaterThan(45);
      expect(cleanEval.evenness ?? 0).toBeGreaterThanOrEqual(75);
      expect(cleanEval.scoring.score.vibrato_score ?? 0).toBeGreaterThanOrEqual(80);

      const fastVib = synthesizeVibratoDrillTake(
        DEFAULT_VIBRATO_DRILL_CONFIG,
        "too_fast",
        44100,
      );
      const fastAnalysis = analyzeDiTake(fastVib, { sampleRate: 44100 });
      const fastEval = evaluateVibratoDrill(
        "att-vib-fast",
        DEFAULT_VIBRATO_DRILL_CONFIG,
        fastAnalysis,
      );
      expect(fastEval.inRateZone).toBe(false);
      expect(fastEval.scoring.score.vibrato_score ?? 100).toBeLessThan(
        cleanEval.scoring.score.vibrato_score ?? 0,
      );

      // Checked-in vibrato-passages.wav fixture (first passage: A4 @ 5.0 Hz, 65c width)
      const fixture = loadWavFixture("vibrato-passages");
      const fixAnalysis = analyzeDiTake(fixture.samples, {
        sampleRate: fixture.sampleRate,
      });
      const fixEval = evaluateVibratoDrill(
        "att-vib-fix",
        DEFAULT_VIBRATO_DRILL_CONFIG,
        fixAnalysis,
      );
      expect(fixEval.inRateZone).toBe(true);
      expect(fixEval.evenness ?? 0).toBeGreaterThanOrEqual(75);
    });
  });

  describe("Legato Evenness & Funk Timing/Groove Drills (LOV-270)", () => {
    it("measures IOI evenness and picked-vs-legato amplitude balance cleanly on fixtures", () => {
      const evenSamples = synthesizeLegatoDrillTake(
        DEFAULT_LEGATO_DRILL_CONFIG,
        "clean",
        44100,
      );
      const evenAnalysis = analyzeDiTake(evenSamples, { sampleRate: 44100 });
      const evenEval = evaluateLegatoDrill(
        "att-legato-even",
        DEFAULT_LEGATO_DRILL_CONFIG,
        evenAnalysis,
      );

      const unevenSamples = synthesizeLegatoDrillTake(
        DEFAULT_LEGATO_DRILL_CONFIG,
        "uneven",
        44100,
      );
      const unevenAnalysis = analyzeDiTake(unevenSamples, { sampleRate: 44100 });
      const unevenEval = evaluateLegatoDrill(
        "att-legato-uneven",
        DEFAULT_LEGATO_DRILL_CONFIG,
        unevenAnalysis,
      );

      expect(evenEval.hammerOnCount + evenEval.pullOffCount).toBeGreaterThanOrEqual(4);
      expect(evenEval.overallEvenness ?? 0).toBeGreaterThanOrEqual(75);
      expect(evenEval.pickedVsLegatoBalanceDb).not.toBeNull();
      expect(evenEval.overallEvenness ?? 0).toBeGreaterThan(
        unevenEval.overallEvenness ?? 100,
      );
      // Uneven run has weak hammer-ons compared to loud picked note (negative dB delta)
      expect(unevenEval.pickedVsLegatoBalanceDb ?? 0).toBeLessThan(-3);

      // Checked-in legato-run.wav fixture (150ms IOI = 100 BPM 16ths)
      const fixture = loadWavFixture("legato-run");
      const fixAnalysis = analyzeDiTake(fixture.samples, {
        sampleRate: fixture.sampleRate,
      });
      const plan = buildLegatoDrillPlan(DEFAULT_LEGATO_DRILL_CONFIG);
      expect(plan.expectedIoiMs).toBe(150);
      const fixEval = evaluateLegatoDrill(
        "att-legato-fix",
        DEFAULT_LEGATO_DRILL_CONFIG,
        fixAnalysis,
      );
      expect(fixEval.overallEvenness ?? 0).toBeGreaterThanOrEqual(70);
    });

    it("separates signed offset bias (rushing vs dragging) from SD consistency and applies DeviceProfile latency", () => {
      const cfg = {
        ...DEFAULT_TIMING_DRILL_CONFIG,
        groove: "sixteenth" as const,
        bpm: 108,
        bars: 2,
        gapClickEnabled: true,
        gapPlayBars: 1,
        gapMuteBars: 1,
      };

      // 1. Rushing (-22 ms consistent bias, low SD!)
      const rushingSamples = synthesizeTimingDrillTake(cfg, "rushing", {
        sampleRate: 44100,
      });
      const rushingEval = evaluateTimingDrill(
        "att-time-rush",
        cfg,
        analyzeDiTake(rushingSamples, { sampleRate: 44100 }),
      );
      expect(rushingEval.biasLabel).toBe("rushing");
      expect(rushingEval.signedMeanOffsetMs ?? 0).toBeLessThan(-15);
      expect(rushingEval.timingSdMs ?? 99).toBeLessThan(10); // consistent despite rushing!
      expect(rushingEval.gapMutedMeanMs).not.toBeNull();
      expect(rushingEval.clickOnMeanMs).not.toBeNull();

      // 2. Dragging (+24 ms consistent bias, low SD!)
      const draggingSamples = synthesizeTimingDrillTake(cfg, "dragging", {
        sampleRate: 44100,
      });
      const draggingEval = evaluateTimingDrill(
        "att-time-drag",
        cfg,
        analyzeDiTake(draggingSamples, { sampleRate: 44100 }),
      );
      expect(draggingEval.biasLabel).toBe("dragging");
      expect(draggingEval.signedMeanOffsetMs ?? 0).toBeGreaterThan(15);
      expect(draggingEval.timingSdMs ?? 99).toBeLessThan(10);

      // 3. Inconsistent SD (~0 ms mean bias, high SD!)
      const inconsSamples = synthesizeTimingDrillTake(cfg, "inconsistent", {
        sampleRate: 44100,
      });
      const inconsEval = evaluateTimingDrill(
        "att-time-incons",
        cfg,
        analyzeDiTake(inconsSamples, { sampleRate: 44100 }),
      );
      expect(Math.abs(inconsEval.signedMeanOffsetMs ?? 99)).toBeLessThan(10);
      expect(inconsEval.timingSdMs ?? 0).toBeGreaterThan(20);

      // 4. Calibrated DeviceProfile latency offset (28 ms hardware delay must NOT masquerade as dragging!)
      const delayedPocket = synthesizeTimingDrillTake(cfg, "pocket", {
        sampleRate: 44100,
        simulatedInterfaceLatencyMs: 28,
      });
      const rawAnalysis = analyzeDiTake(delayedPocket, {
        sampleRate: 44100,
        latencyCompensationMs: 0,
      });
      const uncompensated = evaluateTimingDrill("att-uncomp", cfg, rawAnalysis, {
        deviceInputLatencyMs: 0,
      });
      expect(uncompensated.biasLabel).toBe("dragging");

      const compensated = evaluateTimingDrill("att-comp", cfg, rawAnalysis, {
        deviceInputLatencyMs: 28,
      });
      expect(compensated.biasLabel).toBe("in_pocket");
      expect(compensated.withinPocketTarget).toBe(true);
      expect(Math.abs(compensated.signedMeanOffsetMs ?? 99)).toBeLessThanOrEqual(8);
      expect(compensated.appliedLatencyMs).toBe(28);
    });

    it("evaluates checked-in funk-16th-rhythm.wav and shuffle-rhythm.wav fixtures accurately", () => {
      const funkWav = loadWavFixture("funk-16th-rhythm");
      const funkCfg = {
        ...DEFAULT_TIMING_DRILL_CONFIG,
        groove: "sixteenth" as const,
        bpm: 108,
        bars: 1,
        gapClickEnabled: false,
      };
      const funkPlan = buildTimingDrillPlan(funkCfg);
      expect(funkPlan.expectedNotes).toHaveLength(10);
      const funkEval = evaluateTimingDrill(
        "att-funk-fix",
        funkCfg,
        analyzeDiTake(funkWav.samples, { sampleRate: funkWav.sampleRate }),
      );
      expect(funkEval.biasLabel).toBe("in_pocket");
      expect(funkEval.withinPocketTarget).toBe(true);
      expect(funkEval.hitCount).toBe(10);
      expect(funkEval.timingSdMs ?? 99).toBeLessThan(8);

      const shuffleWav = loadWavFixture("shuffle-rhythm");
      const shuffleCfg = {
        ...DEFAULT_TIMING_DRILL_CONFIG,
        groove: "shuffle" as const,
        bpm: 112,
        bars: 1,
        gapClickEnabled: false,
      };
      const shuffleEval = evaluateTimingDrill(
        "att-shuffle-fix",
        shuffleCfg,
        analyzeDiTake(shuffleWav.samples, { sampleRate: shuffleWav.sampleRate }),
      );
      expect(shuffleEval.biasLabel).toBe("in_pocket");
      expect(shuffleEval.withinPocketTarget).toBe(true);
      expect(shuffleEval.hitCount).toBe(8);
    });
  });
});
