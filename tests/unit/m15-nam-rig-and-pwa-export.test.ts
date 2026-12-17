import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_CAB_IR_PRESETS,
  BUILTIN_NAM_PRESETS,
  DEFAULT_NAM_RIG_CONFIG,
  GlessonDocumentSchema,
  NamAmpProcessor,
  NamModelFileSchema,
  NamRigConfigSchema,
  analyzeDiTake,
  buildPrintableTabLayout,
  createSampleLessonDocument,
  encodeMonoWavPcm16,
  exportLessonToGlesson,
  exportLessonToTabPdf,
  generateCabinetIrSamples,
  importGlessonToLessonDocument,
  parseCustomCabIrWav,
  parseNamModelJson,
  processParallelDryTapAndNamMonitor,
  serializeGlessonDocument,
  summarizeNamModel,
  synthesizeGuitarDiClip,
  validateGlessonDocument,
} from "@/core";
import manifest from "@/app/manifest";

describe("Milestone 15: Neural Amp Rig (NAM), Mobile Companion PWA & .glesson / PDF Export", () => {
  describe("LOV-292: Optional Neural Amp Modeler (NAM) & Cab IR Web Audio Rig", () => {
    it("defaults to strictly optional lazy-loaded hardware bypass mode (zero overhead)", () => {
      expect(DEFAULT_NAM_RIG_CONFIG.enabled).toBe(false);
      expect(DEFAULT_NAM_RIG_CONFIG.bypass).toBe(true);
      expect(DEFAULT_NAM_RIG_CONFIG.routeTabSynth).toBe(false);
    });

    it("validates all built-in .nam captures and parses custom WaveNet & LSTM .nam files", () => {
      expect(BUILTIN_NAM_PRESETS.length).toBeGreaterThanOrEqual(4);
      for (const preset of BUILTIN_NAM_PRESETS) {
        const parsed = NamModelFileSchema.parse(preset.model);
        const summary = summarizeNamModel(parsed, preset.name);
        expect(summary.weightCount).toBeGreaterThan(0);
        expect(summary.sampleRate).toBe(48000);
      }

      // Custom LSTM .nam capture (hidden_size=2 -> 4*2 + 4*2*2 + 4*2 + 2 + 1 = 35 weights)
      const lstmWeights = Array.from({ length: 35 }, (_, i) => ((i % 7) - 3) * 0.12);
      const customLstm = parseNamModelJson(
        JSON.stringify({
          version: "0.5.4",
          architecture: "LSTM",
          sample_rate: 48000,
          config: { hidden_size: 2, num_layers: 1 },
          weights: lstmWeights,
          metadata: {
            name: "Custom Studio Twin LSTM",
            modeled_by: "Test Rig",
            tone_type: "Clean",
          },
        }),
      );
      expect(customLstm.architecture).toBe("LSTM");
      const amp = new NamAmpProcessor({ sampleRate: 48000, model: customLstm, bypass: false });
      const testSignal = new Float32Array(256).map((_, i) => Math.sin((2 * Math.PI * 220 * i) / 48000) * 0.35);
      const out = amp.processBlock(testSignal);
      expect(out.length).toBe(256);
      expect(out.every((v) => Number.isFinite(v))).toBe(true);

      // Invalid .nam file rejected
      expect(() => parseNamModelJson('{"version":"0.5.4","architecture":"WaveNet","config":{},"weights":[]}')).toThrow();
    });

    it("processes audio identically in bypass mode and applies nonlinear saturation + tone shaping when engaged", () => {
      const sampleRate = 48000;
      const input = new Float32Array(1024);
      for (let i = 0; i < input.length; i += 1) {
        input[i] = Math.sin((2 * Math.PI * 330 * i) / sampleRate) * 0.45;
      }

      const leadPreset = BUILTIN_NAM_PRESETS.find((p) => p.id === "nam-modern-lead")!;
      const bypassedAmp = new NamAmpProcessor({
        sampleRate,
        model: leadPreset.model,
        bypass: true,
      });
      const bypassedOut = bypassedAmp.processBlock(input);
      expect(Array.from(bypassedOut)).toEqual(Array.from(input));

      const activeAmp = new NamAmpProcessor({
        sampleRate,
        model: leadPreset.model,
        bypass: false,
        inputGainDb: 6,
        bass: 6,
        mid: 7,
        treble: 6,
      });
      const wetOut = activeAmp.processBlock(input);
      let diffEnergy = 0;
      let wetEnergy = 0;
      for (let i = 0; i < input.length; i += 1) {
        const d = wetOut[i]! - input[i]!;
        diffEnergy += d * d;
        wetEnergy += wetOut[i]! * wetOut[i]!;
      }
      expect(wetEnergy).toBeGreaterThan(0.1);
      expect(diffEnergy).toBeGreaterThan(0.1);
      expect(wetOut.every((v) => Number.isFinite(v) && Math.abs(v) <= 1.0)).toBe(true);
    });

    it("generates normalized built-in Cabinet IRs and decodes custom WAV Cab IR uploads", () => {
      for (const preset of BUILTIN_CAB_IR_PRESETS) {
        const ir = generateCabinetIrSamples(preset.id, 48000);
        expect(ir.length).toBeGreaterThan(0);
        const energy = ir.reduce((acc, v) => acc + v * v, 0);
        expect(energy).toBeGreaterThan(0.9);
        expect(energy).toBeLessThan(1.1);
      }

      // Custom WAV IR round-trip
      const syntheticIr = generateCabinetIrSamples("cab-4x12-v30", 48000);
      const wavBytes = encodeMonoWavPcm16(syntheticIr, 48000);
      const parsedIr = parseCustomCabIrWav(wavBytes);
      expect(parsedIr.sampleRate).toBe(48000);
      expect(parsedIr.samples.length).toBe(syntheticIr.length);
      expect(parsedIr.durationMs).toBeGreaterThan(0);
    });

    it("taps pitch and onset detection strictly pre-amp so high-gain NAM + Cab IR monitoring leaves DI accuracy unchanged", () => {
      const sampleRate = 44100;
      const dryFixture = synthesizeGuitarDiClip(
        { sampleRate, durationSec: 2.2, noiseFloorAmplitude: 0.0002, seed: 1501 },
        [
          { startSec: 0.15, durationSec: 0.45, midi: 62, gain: 0.55, picked: true }, // D4
          { startSec: 0.75, durationSec: 0.45, midi: 64, gain: 0.55, picked: true }, // E4
          {
            startSec: 1.35,
            durationSec: 0.65,
            midi: 67,
            gain: 0.55,
            picked: true,
            bend: {
              semitones: 2,
              riseStartOffsetSec: 0.12,
              riseDurationSec: 0.18,
              holdDurationSec: 0.25,
            },
          },
        ],
      );

      const highGainConfig = NamRigConfigSchema.parse({
        enabled: true,
        bypass: false,
        captureId: "nam-modern-lead",
        cabIrId: "cab-4x12-v30",
        inputGainDb: 12,
        bass: 6,
        mid: 7,
        treble: 6,
        outputGainDb: 0,
      });

      const { dryDetectionTap, monitoredOutput, isRigActive } =
        processParallelDryTapAndNamMonitor(dryFixture, sampleRate, highGainConfig);

      expect(isRigActive).toBe(true);
      // Verify monitored output actually has heavy amp + cab coloration compared to dry input
      let monitorDiff = 0;
      for (let i = 0; i < dryFixture.length; i += 1) {
        monitorDiff += Math.abs(monitoredOutput[i]! - dryFixture[i]!);
      }
      expect(monitorDiff / dryFixture.length).toBeGreaterThan(0.01);

      // Run full M2 DI pitch + onset + bend analyzer on raw dry fixture vs pre-amp tap
      const baseline = analyzeDiTake(dryFixture, { sampleRate });
      const fromTap = analyzeDiTake(dryDetectionTap, { sampleRate });

      expect(fromTap.notes.length).toBe(baseline.notes.length);
      expect(fromTap.notes.length).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < baseline.notes.length; i += 1) {
        expect(fromTap.notes[i]!.startTimeSec).toBe(baseline.notes[i]!.startTimeSec);
        expect(fromTap.notes[i]!.medianMidiFloat).toBe(baseline.notes[i]!.medianMidiFloat);
        expect(fromTap.notes[i]!.centsDeviation).toBe(baseline.notes[i]!.centsDeviation);
      }
      // Verify sustained notes remain within ±5 cents accuracy on the pre-amp tap
      expect(fromTap.notes[0]!.midiPitch).toBe(62);
      expect(fromTap.notes[1]!.midiPitch).toBe(64);
      expect(Math.abs(fromTap.notes[0]!.centsDeviation!)).toBeLessThanOrEqual(5);
      expect(Math.abs(fromTap.notes[1]!.centsDeviation!)).toBeLessThanOrEqual(5);
    });
  });

  describe("LOV-293: Portable .glesson Export, Printable Vector PDF Tab & Mobile Companion PWA", () => {
    it("exports lessons to open .glesson JSON validating against the schema and round-trips cleanly", () => {
      const lesson = createSampleLessonDocument();
      const glesson = exportLessonToGlesson(lesson, {
        exportedAt: "2026-12-17T12:00:00.000Z",
      });

      expect(GlessonDocumentSchema.safeParse(glesson).success).toBe(true);
      expect(glesson.format).toBe("glesson");
      expect(glesson.schemaVersion).toBe("1.0.0");
      expect(glesson.metadata.title).toBe(lesson.title);
      expect(glesson.metadata.bpm).toBe(108);
      expect(glesson.metadata.tuningNames).toEqual(["E2", "A2", "D3", "G3", "B3", "E4"]);
      expect(glesson.sections.length).toBe(lesson.sections.length);
      expect(glesson.practiceCues.length).toBe(lesson.cues.length);
      expect(glesson.notes.length).toBe(lesson.notes.length);
      expect(glesson.notes[4]!.techniques).toContain("bend");
      expect(glesson.notes[4]!.techniques).toContain("vibrato");
      expect(glesson.notes[4]!.fingering.left).toBe(3);
      expect(glesson.alphaTex).toContain("\\tempo 108");

      // Serialize, validate, and round-trip back to LessonDocument
      const jsonText = serializeGlessonDocument(lesson);
      const validation = validateGlessonDocument(jsonText);
      expect(validation.valid).toBe(true);

      const reimported = importGlessonToLessonDocument(jsonText);
      expect(reimported.title).toBe(lesson.title);
      expect(reimported.notes.length).toBe(lesson.notes.length);
      expect(reimported.notes[4]!.bendSemitones).toBe(2);
      expect(reimported.sections.map((s) => s.name)).toEqual(
        lesson.sections.map((s) => s.name),
      );

      // Malformed payload fails schema validation cleanly
      const bad = validateGlessonDocument({ format: "wrong", schemaVersion: "0.0.1" });
      expect(bad.valid).toBe(false);
    });

    it("generates a valid multi-section vector PDF 1.4 tablature document with articulations and section headers", () => {
      const lesson = createSampleLessonDocument();
      // Add an extra palm-muted slide note in bar 3 so multiple sections & articulations render
      lesson.notes.push({
        id: "n-6",
        startBeat: 8.5,
        startTime: 4.722,
        durationBeats: 0.5,
        string: 3,
        fret: 14,
        midiPitch: 69,
        techniques: ["slide", "palm_mute"],
        slideType: "legato",
        leftFinger: 2,
        rightFinger: "down",
        fingeringSource: "visible",
        confidence: 0.95,
      });

      const layout = buildPrintableTabLayout(lesson);
      expect(layout.totalPages).toBeGreaterThanOrEqual(1);
      expect(layout.systems.some((s) => s.sectionHeader === "Bar 1-2 Legato Ascent")).toBe(true);

      const pdfBytes = exportLessonToTabPdf(lesson);
      expect(pdfBytes.byteLength).toBeGreaterThan(1000);

      const pdfText = new TextDecoder("latin1").decode(pdfBytes);
      expect(pdfText.startsWith("%PDF-1.4\n")).toBe(true);
      expect(pdfText).toContain("xref\n");
      expect(pdfText).toContain("trailer\n");
      expect(pdfText.trimEnd().endsWith("%%EOF")).toBe(true);

      // Verify title, section headers, bar numbers, practice cues, and articulation markings are present
      expect(pdfText).toContain(lesson.title);
      expect(pdfText).toContain("Bar 1-2 Legato Ascent");
      expect(pdfText).toContain("Bar 3-4 Target Bend & Vibrato");
      expect(pdfText).toContain("13b");
      expect(pdfText).toContain("b1 ~");
      expect(pdfText).toContain("14h");
      expect(pdfText).toContain("14/");
      expect(pdfText).toContain("PM");
      expect(pdfText).toContain("Cue \\(Bar 1\\):");
    });

    it("provides an installable PWA web manifest, PNG icons, and service worker", () => {
      const pwa = manifest();
      expect(pwa.display).toBe("standalone");
      expect(pwa.start_url).toBe("/mobile");
      expect(pwa.short_name).toBe("Guitar Home");
      expect(pwa.icons?.length).toBeGreaterThanOrEqual(3);

      for (const icon of pwa.icons ?? []) {
        const iconPath = path.join(process.cwd(), "public", icon.src.replace(/^\//, ""));
        expect(fs.existsSync(iconPath)).toBe(true);
        const bytes = fs.readFileSync(iconPath);
        // Valid PNG magic header: 89 50 4E 47
        expect(bytes[0]).toBe(0x89);
        expect(bytes[1]).toBe(0x50);
        expect(bytes[2]).toBe(0x4e);
        expect(bytes[3]).toBe(0x47);
      }

      const swPath = path.join(process.cwd(), "public/sw.js");
      expect(fs.existsSync(swPath)).toBe(true);
      const swContent = fs.readFileSync(swPath, "utf8");
      expect(swContent).toContain("guitar-home-pwa-v1");
    });
  });
});
