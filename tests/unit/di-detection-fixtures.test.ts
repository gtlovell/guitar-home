import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  RealtimeDiDetector,
  analyzeDiTake,
  decodeWavPcm,
  detectOnsetsOffline,
  type DetectionTelemetryFrame,
} from "../../src/core";

interface SustainedFixtureSpec {
  id: string;
  scenario: "sustained_notes";
  source: string;
  sampleRate: number;
  toleranceCents: number;
  toleranceOnsetMs: number;
  notes: Array<{
    startSec: number;
    durationSec: number;
    midi: number;
    noteName: string;
    steadyWindowStartSec: number;
    steadyWindowEndSec: number;
  }>;
}

interface BendsFixtureSpec {
  id: string;
  scenario: "bends";
  source: string;
  sampleRate: number;
  peakCentsTolerance: number;
  bends: Array<{
    label: string;
    startSec: number;
    startMidi: number;
    targetSemitones: number;
    expectedRelease: boolean;
  }>;
}

interface VibratoFixtureSpec {
  id: string;
  scenario: "vibrato";
  source: string;
  sampleRate: number;
  rateToleranceHz: number;
  widthToleranceCents: number;
  minEvenness: number;
  passages: Array<{
    startSec: number;
    durationSec: number;
    midi: number;
    rateHz: number;
    widthCents: number;
  }>;
}

interface LegatoFixtureSpec {
  id: string;
  scenario: "legato";
  source: string;
  sampleRate: number;
  expectedPickedCount: number;
  expectedHammerOnCount: number;
  expectedPullOffCount: number;
  expectedMeanIoiMs: number;
  ioiToleranceMs: number;
  minOverallEvenness: number;
  midiNotes: number[];
}

interface RhythmFixtureSpec {
  id: string;
  scenario: "rhythm_onsets";
  groove?: string;
  bpm?: number;
  source: string;
  sampleRate: number;
  toleranceOnsetMs: number;
  onsetsSec: number[];
}

type FixtureSpec =
  | SustainedFixtureSpec
  | BendsFixtureSpec
  | VibratoFixtureSpec
  | LegatoFixtureSpec
  | RhythmFixtureSpec;

const FIXTURES_DIR = path.join(process.cwd(), "tests/fixtures/audio");
const REAL_DI_DIR = path.join(FIXTURES_DIR, "di");

function loadFixture<T extends FixtureSpec>(dir: string, slug: string): {
  spec: T;
  samples: Float32Array;
  sampleRate: number;
} {
  const jsonPath = path.join(dir, `${slug}.json`);
  const wavPath = path.join(dir, `${slug}.wav`);
  const spec = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as T;
  const wavBytes = new Uint8Array(fs.readFileSync(wavPath));
  const decoded = decodeWavPcm(wavBytes);
  const mono = decoded.channels[0];
  if (!mono) {
    throw new Error(`Fixture ${slug}.wav has no audio channels`);
  }
  return { spec, samples: mono, sampleRate: decoded.sampleRate };
}

function streamThroughRealtimeDetector(
  samples: Float32Array,
  sampleRate: number,
  noiseGateDb = -50,
): DetectionTelemetryFrame[] {
  const detector = new RealtimeDiDetector({
    sampleRate,
    noiseGateDb,
    latencyCompensationMs: 0,
  });
  const frames: DetectionTelemetryFrame[] = [];
  for (let i = 0; i < samples.length; i += 128) {
    const block = samples.subarray(i, Math.min(samples.length, i + 128));
    frames.push(...detector.processBlock(block, i / sampleRate));
  }
  // Flush 2 silent quanta for peak lookahead at tail
  const tail = new Float32Array(256);
  frames.push(...detector.processBlock(tail, samples.length / sampleRate));
  return frames;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

function verifySustainedFixture(dir: string, slug: string): void {
  const { spec, samples, sampleRate } = loadFixture<SustainedFixtureSpec>(dir, slug);

  // 1. Real-time streaming AudioWorklet detector check (128-sample blocks)
  const rtFrames = streamThroughRealtimeDetector(samples, sampleRate);

  for (const expected of spec.notes) {
    const windowFrames = rtFrames.filter(
      (f) =>
        f.timestampSec >= expected.steadyWindowStartSec &&
        f.timestampSec <= expected.steadyWindowEndSec &&
        f.midiFloat !== null &&
        f.confidence >= 0.7,
    );
    expect(
      windowFrames.length,
      `${slug} RT note ${expected.noteName} should have stable voiced frames`,
    ).toBeGreaterThanOrEqual(4);

    const medMidi = median(windowFrames.map((f) => f.midiFloat!));
    const centsErr = Math.abs((medMidi - expected.midi) * 100);
    expect(
      centsErr,
      `${slug} RT pitch error on ${expected.noteName} (${expected.midi}) was ${centsErr.toFixed(2)} cents`,
    ).toBeLessThanOrEqual(spec.toleranceCents);
  }

  // 2. Offline take analyzer check
  const offline = analyzeDiTake(samples, { sampleRate });
  expect(offline.notes.length).toBe(spec.notes.length);

  for (let i = 0; i < spec.notes.length; i += 1) {
    const expected = spec.notes[i]!;
    const actual = offline.notes[i]!;
    expect(actual.lowConfidence).toBe(false);
    expect(actual.midiPitch).toBe(expected.midi);
    expect(actual.medianMidiFloat).not.toBeNull();
    const centsErr = Math.abs((actual.medianMidiFloat! - expected.midi) * 100);
    expect(
      centsErr,
      `${slug} offline pitch error on ${expected.noteName} was ${centsErr.toFixed(2)} cents`,
    ).toBeLessThanOrEqual(spec.toleranceCents);
  }
}

function verifyBendsFixture(dir: string, slug: string): void {
  const { spec, samples, sampleRate } = loadFixture<BendsFixtureSpec>(dir, slug);
  const result = analyzeDiTake(samples, { sampleRate });

  expect(result.bends.length).toBe(spec.bends.length);

  for (let i = 0; i < spec.bends.length; i += 1) {
    const expected = spec.bends[i]!;
    const actual = result.bends[i]!;
    expect(actual.targetSemitones).toBe(expected.targetSemitones);
    expect(
      Math.abs((actual.startMidiFloat - expected.startMidi) * 100),
      `${slug} bend ${expected.label} start pitch error`,
    ).toBeLessThanOrEqual(12);
    expect(
      Math.abs(actual.peakCentsError),
      `${slug} bend ${expected.label} peak error was ${actual.peakCentsError} cents`,
    ).toBeLessThanOrEqual(spec.peakCentsTolerance);
    expect(actual.riseSpeedSemitonesPerSec).toBeGreaterThan(1);
    expect(actual.plateauDurationMs).toBeGreaterThan(250);
    expect(actual.hasRelease).toBe(expected.expectedRelease);
    if (expected.expectedRelease) {
      expect(actual.releaseControlScore ?? 0).toBeGreaterThanOrEqual(75);
    }
  }
}

function verifyVibratoFixture(dir: string, slug: string): void {
  const { spec, samples, sampleRate } = loadFixture<VibratoFixtureSpec>(dir, slug);
  const result = analyzeDiTake(samples, { sampleRate });

  expect(result.vibratoPassages.length).toBe(spec.passages.length);

  for (let i = 0; i < spec.passages.length; i += 1) {
    const expected = spec.passages[i]!;
    const actual = result.vibratoPassages[i]!;
    expect(
      Math.abs(actual.rateHz - expected.rateHz),
      `${slug} vibrato rate mismatch (got ${actual.rateHz} Hz vs ${expected.rateHz} Hz)`,
    ).toBeLessThanOrEqual(spec.rateToleranceHz);
    expect(
      Math.abs(actual.widthCents - expected.widthCents),
      `${slug} vibrato width mismatch (got ${actual.widthCents}c vs ${expected.widthCents}c)`,
    ).toBeLessThanOrEqual(spec.widthToleranceCents);
    expect(actual.cycleCount).toBeGreaterThanOrEqual(3);
    expect(actual.evenness).toBeGreaterThanOrEqual(spec.minEvenness);
  }
}

function verifyLegatoFixture(dir: string, slug: string): void {
  const { spec, samples, sampleRate } = loadFixture<LegatoFixtureSpec>(dir, slug);
  const result = analyzeDiTake(samples, { sampleRate });

  expect(result.legato.pickedCount).toBe(spec.expectedPickedCount);
  expect(result.legato.hammerOnCount).toBe(spec.expectedHammerOnCount);
  expect(result.legato.pullOffCount).toBe(spec.expectedPullOffCount);
  expect(result.notes.length).toBe(spec.midiNotes.length);

  for (let i = 0; i < spec.midiNotes.length; i += 1) {
    expect(result.notes[i]?.midiPitch).toBe(spec.midiNotes[i]);
  }

  expect(result.legato.meanIoiMs).not.toBeNull();
  expect(
    Math.abs((result.legato.meanIoiMs ?? 0) - spec.expectedMeanIoiMs),
  ).toBeLessThanOrEqual(spec.ioiToleranceMs);
  expect(result.legato.ioiStdDevMs ?? 999).toBeLessThanOrEqual(15);
  expect(result.legato.overallEvenness ?? 0).toBeGreaterThanOrEqual(
    spec.minOverallEvenness,
  );
}

function verifyRhythmOnsetsFixture(dir: string, slug: string): void {
  const { spec, samples, sampleRate } = loadFixture<RhythmFixtureSpec>(dir, slug);

  // 1. Offline onset detector check
  const offlineOnsets = detectOnsetsOffline(samples, { sampleRate });
  expect(
    offlineOnsets.length,
    `${slug} offline onset count mismatch (detected ${offlineOnsets.length}, expected ${spec.onsetsSec.length})`,
  ).toBe(spec.onsetsSec.length);

  for (let i = 0; i < spec.onsetsSec.length; i += 1) {
    const errMs = Math.abs((offlineOnsets[i]!.timeSec - spec.onsetsSec[i]!) * 1000);
    expect(
      errMs,
      `${slug} offline onset #${i + 1} error was ${errMs.toFixed(2)} ms`,
    ).toBeLessThanOrEqual(spec.toleranceOnsetMs);
  }

  // 2. Real-time streaming AudioWorklet detector check (128-sample blocks)
  const rtFrames = streamThroughRealtimeDetector(samples, sampleRate);
  const rtOnsets = rtFrames.filter((f) => f.isOnset && f.onsetTimeSec !== null);
  expect(
    rtOnsets.length,
    `${slug} RT onset count mismatch (detected ${rtOnsets.length}, expected ${spec.onsetsSec.length})`,
  ).toBe(spec.onsetsSec.length);

  for (let i = 0; i < spec.onsetsSec.length; i += 1) {
    const errMs = Math.abs((rtOnsets[i]!.onsetTimeSec! - spec.onsetsSec[i]!) * 1000);
    expect(
      errMs,
      `${slug} RT onset #${i + 1} error was ${errMs.toFixed(2)} ms`,
    ).toBeLessThanOrEqual(spec.toleranceOnsetMs);
  }
}

describe("M2 DI Guitar Audio Fixture Accuracy Gates (LOV-260)", () => {
  it("Scenario 1: resolves sustained single notes across frets 0–22 within ±5 cents (RT + Offline)", () => {
    verifySustainedFixture(FIXTURES_DIR, "sustained-frets-0-22");
  });

  it("Scenario 2: accurately measures half-step, whole-step, and 1.5-step bends with hold & release", () => {
    verifyBendsFixture(FIXTURES_DIR, "bends-half-whole-1p5");
  });

  it("Scenario 3: accurately measures sustained vibrato rate (4–7 Hz), width, and evenness", () => {
    verifyVibratoFixture(FIXTURES_DIR, "vibrato-passages");
  });

  it("Scenario 4: classifies hammer-on / pull-off legato runs with accurate IOI and amplitude evenness", () => {
    verifyLegatoFixture(FIXTURES_DIR, "legato-run");
  });

  it("Scenario 5a: detects 16th-note funk rhythm pick onsets within ±10 ms with zero decay false triggers", () => {
    verifyRhythmOnsetsFixture(FIXTURES_DIR, "funk-16th-rhythm");
  });

  it("Scenario 5b: detects triplet shuffle rhythm pick onsets within ±10 ms with zero decay false triggers", () => {
    verifyRhythmOnsetsFixture(FIXTURES_DIR, "shuffle-rhythm");
  });

  // Automatically discover & enforce any optional real dry-DI recordings checked into tests/fixtures/audio/di/
  if (fs.existsSync(REAL_DI_DIR)) {
    const realJsonFiles = fs
      .readdirSync(REAL_DI_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();

    for (const file of realJsonFiles) {
      const slug = file.replace(/\.json$/, "");
      const wavExists = fs.existsSync(path.join(REAL_DI_DIR, `${slug}.wav`));
      if (!wavExists) continue;

      const parsed = JSON.parse(
        fs.readFileSync(path.join(REAL_DI_DIR, file), "utf8"),
      ) as FixtureSpec;

      it(`Real DI Fixture (${slug} · ${parsed.scenario}): passes accuracy gate`, () => {
        if (parsed.scenario === "sustained_notes") {
          verifySustainedFixture(REAL_DI_DIR, slug);
        } else if (parsed.scenario === "bends") {
          verifyBendsFixture(REAL_DI_DIR, slug);
        } else if (parsed.scenario === "vibrato") {
          verifyVibratoFixture(REAL_DI_DIR, slug);
        } else if (parsed.scenario === "legato") {
          verifyLegatoFixture(REAL_DI_DIR, slug);
        } else if (parsed.scenario === "rhythm_onsets") {
          verifyRhythmOnsetsFixture(REAL_DI_DIR, slug);
        }
      });
    }
  }
});
