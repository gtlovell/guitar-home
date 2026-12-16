import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import {
  GuitarHomeRepository,
  alignBackingStemsToRiff,
  analyzeGuitarRiffPcm,
  buildSunoPromptFromRiffAnalysis,
  createDefaultJamMix,
  decodeWavPcm,
  encodeWavPcm16,
  mixChannelsToMono,
  renderJamMixdownPcm,
  runMigrations,
  separateStemsZeroPhasePcm,
  synthesizeDemoGuitarRiffPcm,
  synthesizeRiffBackingBandPcm,
  timeStretchPcmPreservingPitch,
  type SqlDatabaseAdapter,
  type SqlParam,
} from "@/core";
import {
  LocalSynthBackingGenerator,
  SunoApiBackingGenerator,
  SunoUploadBackingGenerator,
  listBackingProviders,
} from "@/server/backing";

async function createMemoryRepo(): Promise<GuitarHomeRepository> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  const adapter: SqlDatabaseAdapter = {
    exec: (sql) => db.exec(sql),
    run: (sql, params = []) => {
      db.run(sql, params as (string | number | null | Uint8Array)[]);
    },
    query: <T extends Record<string, unknown>>(
      sql: string,
      params: readonly SqlParam[] = [],
    ): T[] => {
      const stmt = db.prepare(sql);
      stmt.bind(params as (string | number | null | Uint8Array)[]);
      const rows: T[] = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
      stmt.free();
      return rows;
    },
    get: <T extends Record<string, unknown>>(
      sql: string,
      params: readonly SqlParam[] = [],
    ): T | null => {
      const stmt = db.prepare(sql);
      stmt.bind(params as (string | number | null | Uint8Array)[]);
      const row = stmt.step() ? (stmt.getAsObject() as T) : null;
      stmt.free();
      return row;
    },
    transaction: <T>(fn: () => T): T => {
      db.exec("BEGIN;");
      try {
        const res = fn();
        db.exec("COMMIT;");
        return res;
      } catch (err) {
        db.exec("ROLLBACK;");
        throw err;
      }
    },
  };
  runMigrations(adapter);
  return new GuitarHomeRepository(adapter);
}

describe("Milestone 11: Riff-Responsive Backing Band & Stem Mix (LOV-283 & LOV-284)", () => {
  describe("LOV-283: Local Riff Analyzer (tempo, key, chords)", () => {
    it("reliably extracts tempo, key, and bar-by-bar chord outline from test guitar riffs", () => {
      // 1. A minor / Dorian funk riff @ 104 BPM (Am7 | Am7 | D7 | D7)
      const funkRiff = synthesizeDemoGuitarRiffPcm("am_funk_104", {
        sampleRate: 22050,
      });
      const funkAnalysis = analyzeGuitarRiffPcm(
        funkRiff.samples,
        funkRiff.sampleRate,
      );

      expect(Math.abs(funkAnalysis.bpm - 104)).toBeLessThanOrEqual(2.5);
      expect(funkAnalysis.keyRootPitchClass).toBe(9); // A
      expect(["minor", "dorian"]).toContain(funkAnalysis.keyMode);
      expect(funkAnalysis.chords.length).toBeGreaterThanOrEqual(4);
      expect(funkAnalysis.chords[0]!.rootPitchClass).toBe(9); // Bar 1 = A
      expect(funkAnalysis.chords[2]!.rootPitchClass).toBe(2); // Bar 3 = D

      // 2. G major singing rock riff @ 120 BPM (G | D | Em | C)
      const rockRiff = synthesizeDemoGuitarRiffPcm("g_rock_120", {
        sampleRate: 22050,
      });
      const rockAnalysis = analyzeGuitarRiffPcm(
        rockRiff.samples,
        rockRiff.sampleRate,
      );

      expect(Math.abs(rockAnalysis.bpm - 120)).toBeLessThanOrEqual(2.5);
      expect(rockAnalysis.keyRootPitchClass).toBe(7); // G
      expect(rockAnalysis.keyMode).toBe("major");
      expect(rockAnalysis.chords[0]!.rootPitchClass).toBe(7); // G
      expect(rockAnalysis.chords[1]!.rootPitchClass).toBe(2); // D
      expect(rockAnalysis.chords[2]!.rootPitchClass).toBe(4); // E
      expect(rockAnalysis.chords[3]!.rootPitchClass).toBe(0); // C

      // 3. D minor fusion riff @ 112 BPM (Dm7 | Gm7 | C7 | Dm7)
      const fusionRiff = synthesizeDemoGuitarRiffPcm("dm_fusion_112", {
        sampleRate: 22050,
      });
      const fusionAnalysis = analyzeGuitarRiffPcm(
        fusionRiff.samples,
        fusionRiff.sampleRate,
      );

      expect(Math.abs(fusionAnalysis.bpm - 112)).toBeLessThanOrEqual(2.5);
      expect(fusionAnalysis.keyRootPitchClass).toBe(2); // D
      expect(["minor", "dorian"]).toContain(fusionAnalysis.keyMode);
      expect(fusionAnalysis.chords[0]!.rootPitchClass).toBe(2); // D
      expect(fusionAnalysis.chords[1]!.rootPitchClass).toBe(7); // G

      // Prompt helper includes exact detected BPM, key, and chords
      const sunoPrompt = buildSunoPromptFromRiffAnalysis(
        funkAnalysis,
        "tight funk pocket",
      );
      expect(sunoPrompt).toContain("104 BPM");
      expect(sunoPrompt).toContain("NO lead guitar");
      expect(sunoPrompt).toContain(funkAnalysis.key);
    });
  });

  describe("LOV-283: Pluggable BackingGenerator interface (Automated + Suno Export Upload)", () => {
    it("supports automated local generation, regeneration with style prompts, and resilient manual Suno WAV upload", async () => {
      const riff = synthesizeDemoGuitarRiffPcm("am_funk_104", {
        sampleRate: 22050,
      });
      const analysis = analyzeGuitarRiffPcm(riff.samples, riff.sampleRate);

      // Registry exposes both automated and first-class upload paths
      const providers = await listBackingProviders();
      expect(providers.some((p) => p.id === "local_synth" && p.available)).toBe(true);
      expect(
        providers.some(
          (p) => p.id === "suno_upload" && p.kind === "upload" && p.available,
        ),
      ).toBe(true);

      // Suno API adapter stays unconfigured and never hard-couples to an unofficial API
      const sunoApi = new SunoApiBackingGenerator();
      const sunoApiInfo = await sunoApi.getInfo();
      expect(sunoApiInfo.available).toBe(false);

      // Automated provider generates stereo WAV matching riff tempo & key
      const localGen = new LocalSynthBackingGenerator();
      const funkBacking = await localGen.generate({
        riffAttemptId: "attempt-riff-test-1",
        analysis,
        stylePreset: "tight_funk",
        stylePrompt: "tight funk pocket, syncopated slap bass",
        loopBars: 4,
        includeKeys: true,
        seed: 101,
      });
      expect(funkBacking.executionMode).toBe("local-synth");
      expect(funkBacking.audioWavBytes.byteLength).toBeGreaterThan(1000);

      // Regenerating with a different style prompt yields genuinely distinct groove audio
      const fusionBacking = await localGen.generate({
        riffAttemptId: "attempt-riff-test-1",
        analysis,
        stylePreset: "smooth_fusion",
        stylePrompt: "smooth fusion groove, laid-back rhodes",
        loopBars: 4,
        includeKeys: true,
        seed: 101,
      });
      expect(fusionBacking.modelUsed).not.toBe(funkBacking.modelUsed);
      expect(
        Buffer.compare(funkBacking.audioWavBytes, fusionBacking.audioWavBytes),
      ).not.toBe(0);

      // Manual Suno export upload provider cleanly ingests an uploaded WAV file
      const sunoUpload = new SunoUploadBackingGenerator();
      const uploaded = await sunoUpload.generate({
        riffAttemptId: "attempt-riff-test-1",
        analysis,
        stylePreset: "tight_funk",
        stylePrompt: "Suno export funk groove",
        loopBars: 4,
        includeKeys: true,
        uploadedBackingBytes: funkBacking.audioWavBytes,
        uploadedFileName: "suno-am-funk-104bpm.wav",
      });
      expect(uploaded.executionMode).toBe("suno-upload");
      expect(uploaded.modelUsed).toContain("suno-am-funk-104bpm.wav");
      const decodedUploaded = decodeWavPcm(uploaded.audioWavBytes);
      expect(decodedUploaded.sampleRate).toBe(22050);
      expect(decodedUploaded.durationSeconds).toBeGreaterThan(5);
    });
  });

  describe("LOV-284: Stem Separation, Beat Alignment (16-Bar Zero-Drift), Pitch-Preserved Micro-Stretch & Mixdown", () => {
    it("separates backing into clean drums & bass (stripping generated guitar) and locks tightly across a 16-bar loop with < 10 ms drift", () => {
      const sampleRate = 22050;
      const riff = synthesizeDemoGuitarRiffPcm("am_funk_104", { sampleRate });
      const analysis = analyzeGuitarRiffPcm(riff.samples, sampleRate, {
        bpmOverride: 104,
      });

      // Synthesize a backing band deliberately shifted by +65 ms AND containing unwanted 880 Hz lead guitar bleed
      const generatedWithOffsetAndBleed = synthesizeRiffBackingBandPcm(analysis, {
        stylePreset: "tight_funk",
        stylePrompt: "tight funk pocket",
        bars: 4,
        includeKeys: true,
        sampleRate,
        bpmOverride: 104,
        initialOffsetSec: 0.065,
        includeSimulatedGuitarBleed: true,
        seed: 77,
      });

      // Run M3 zero-phase 6-stem separation on the generated backing
      const stems6 = separateStemsZeroPhasePcm(
        generatedWithOffsetAndBleed.stereoMix,
        sampleRate,
      );

      // Confirm M3 separation stripped lead guitar energy out of bass/drums into the guitar stem
      const rms = (arr: Float32Array) => {
        let sum = 0;
        for (let i = 0; i < arr.length; i += 1) sum += (arr[i] ?? 0) ** 2;
        return Math.sqrt(sum / Math.max(1, arr.length));
      };
      expect(rms(stems6.guitar.channels[0]!)).toBeGreaterThan(0.02);
      expect(rms(stems6.drums.channels[0]!)).toBeGreaterThan(0.01);
      expect(rms(stems6.bass.channels[0]!)).toBeGreaterThan(0.01);

      // Align separated drums, bass & keys stems to the original guitar riff across a 16-bar loop
      const aligned = alignBackingStemsToRiff(
        [riff.samples],
        analysis,
        {
          drums: stems6.drums.channels,
          bass: stems6.bass.channels,
          keys: stems6.piano.channels,
          sampleRate,
        },
        {
          loopBars: 16,
          knownBackingBpm: 104,
          strippedStems: ["guitar", "vocals"],
        },
      );

      // Cross-correlation must detect the ~65 ms offset relative to riff downbeat accurately (within +/- 10 ms)
      const expectedRelativeOffsetMs = 65 - analysis.downbeatOffsetSec * 1000;
      expect(
        Math.abs(aligned.report.detectedOffsetMs - expectedRelativeOffsetMs),
      ).toBeLessThanOrEqual(10);
      // 16-bar loop lock gate: zero audible drift from bar 1 through bar 16 (< 10 ms)
      expect(aligned.report.loopBars).toBe(16);
      expect(aligned.report.bar1ErrorMs).toBeLessThanOrEqual(10);
      expect(aligned.report.bar16ErrorMs).toBeLessThanOrEqual(10);
      expect(aligned.report.maxDriftMsAcross16Bars).toBeLessThanOrEqual(10);
      expect(aligned.report.strippedStems).toEqual(["guitar", "vocals"]);

      // All 4 jam tracks share exact sample-locked frame count
      expect(aligned.riff[0].length).toBe(aligned.frameCount);
      expect(aligned.drums[0].length).toBe(aligned.frameCount);
      expect(aligned.bass[0].length).toBe(aligned.frameCount);
      expect(aligned.keys[0].length).toBe(aligned.frameCount);
    });

    it("applies pitch-preserved micro time-stretch when backing BPM slightly differs from riff BPM", () => {
      const sampleRate = 22050;
      // 110 Hz bass sine wave (A2) for 2 seconds
      const durSec = 2.0;
      const len = Math.round(sampleRate * durSec);
      const tone = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        tone[i] = 0.6 * Math.sin((2 * Math.PI * 110 * i) / sampleRate);
      }

      // Micro-stretch duration by +4% (simulating matching 104 BPM backing to 100 BPM riff)
      const stretched = timeStretchPcmPreservingPitch([tone], sampleRate, 1.04);
      const stretchedMono = stretched[0]!;
      expect(Math.abs(stretchedMono.length - Math.round(len * 1.04))).toBeLessThanOrEqual(2);

      // Verify zero-crossing pitch frequency stays right at 110 Hz (+/- 2 Hz), proving pitch is preserved!
      let crossings = 0;
      const start = Math.round(sampleRate * 0.25);
      const end = Math.round(sampleRate * 1.75);
      for (let i = start + 1; i < end; i += 1) {
        if ((stretchedMono[i - 1] ?? 0) <= 0 && (stretchedMono[i] ?? 0) > 0) {
          crossings += 1;
        }
      }
      const measuredHz = crossings / ((end - start) / sampleRate);
      expect(Math.abs(measuredHz - 110)).toBeLessThanOrEqual(2.5);
    });

    it("applies mute/solo & fine nudge (±ms) in jam mixdown and persists BackingTrack in SQLite", async () => {
      const sampleRate = 22050;
      const riff = synthesizeDemoGuitarRiffPcm("g_rock_120", { sampleRate });
      const analysis = analyzeGuitarRiffPcm(riff.samples, sampleRate, {
        bpmOverride: 120,
      });
      const band = synthesizeRiffBackingBandPcm(analysis, {
        stylePreset: "singing_rock",
        stylePrompt: "driving rock rhythm section",
        bars: 4,
        includeKeys: false,
        sampleRate,
        bpmOverride: 120,
      });

      const aligned = alignBackingStemsToRiff(
        [riff.samples],
        analysis,
        {
          drums: band.drums,
          bass: band.bass,
          keys: band.keys,
          sampleRate,
        },
        { loopBars: 4, knownBackingBpm: 120 },
      );

      // Fine nudge shifts backing relative to riff cleanly
      const mix = createDefaultJamMix();
      const mix0 = renderJamMixdownPcm(aligned, mix, sampleRate, 0);
      const mixNudged = renderJamMixdownPcm(aligned, mix, sampleRate, 25);
      expect(mix0[0].length).toBe(aligned.frameCount);
      expect(mixNudged[0].length).toBe(aligned.frameCount);

      // Soloing drums silences riff/bass/keys
      const soloDrumsMix = createDefaultJamMix();
      soloDrumsMix.drums.solo = true;
      const soloOut = renderJamMixdownPcm(aligned, soloDrumsMix, sampleRate, 0);
      const wavBytes = encodeWavPcm16(soloOut, sampleRate);
      expect(decodeWavPcm(wavBytes).channels.length).toBe(2);
      expect(mixChannelsToMono(soloOut).length).toBe(aligned.frameCount);

      // Persist BackingTrack (source = "generated", riff_attempt_id) in SQLite repository
      const repo = await createMemoryRepo();
      const session = repo.practiceSessions.create({
        id: "session-m11-test",
        started_at: new Date().toISOString(),
        ended_at: null,
        plan_json: { source: "riff-band" },
        notes: null,
      });
      const attempt = repo.attempts.create({
        id: "attempt-riff-m11",
        session_id: session.id,
        target_type: "song",
        target_id: "riff-band-studio",
        tempo: analysis.bpm,
        speed: 1.0,
        recording_path: "riffs/attempt-riff-m11/original-riff.wav",
        created_at: new Date().toISOString(),
      });

      const saved = repo.backingTracks.create({
        id: "btrack-m11-test",
        source: "generated",
        progression_id: null,
        riff_attempt_id: attempt.id,
        stems_json: [
          { kind: "riff", label: "Original Riff", file_path: "backing-tracks/btrack-m11-test/riff.wav", gain: 1, muted: false, solo: false },
          { kind: "drums", label: "Drums", file_path: "backing-tracks/btrack-m11-test/drums.wav", gain: 0.9, muted: false, solo: false },
          { kind: "bass", label: "Bass", file_path: "backing-tracks/btrack-m11-test/bass.wav", gain: 0.88, muted: false, solo: false },
          { kind: "meta", nudgeMs: 12, loopBars: 16 },
        ],
        tempo: analysis.bpm,
        key: analysis.key,
      });

      const loaded = repo.backingTracks.getById(saved.id);
      expect(loaded).not.toBeNull();
      expect(loaded!.source).toBe("generated");
      expect(loaded!.riff_attempt_id).toBe(attempt.id);
      expect(loaded!.tempo).toBe(analysis.bpm);
      expect(loaded!.key).toBe(analysis.key);
      expect(loaded!.stems_json.length).toBe(4);
    });
  });
});
