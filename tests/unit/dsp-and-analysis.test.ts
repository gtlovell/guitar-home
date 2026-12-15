import { describe, expect, it } from "vitest";
import {
  MpmPitchDetector,
  RealtimeDiDetector,
  analyzeDiTake,
  synthesizeGuitarDiClip,
  type PitchContourExtractor,
  type PitchContourOptions,
  type PitchContourPoint,
} from "../../src/core";

describe("M2 DSP & Offline Take Analysis Unit Tests (LOV-258, LOV-259)", () => {
  it("compensates streamed real-time telemetry timestamps by DeviceProfile input latency", () => {
    const sampleRate = 48000;
    const samples = synthesizeGuitarDiClip(
      { sampleRate, durationSec: 0.4, seed: 42 },
      [{ startSec: 0.12, durationSec: 0.22, midi: 57, gain: 0.5, picked: true }],
    );

    const latencyMs = 14.5;
    const detector = new RealtimeDiDetector({
      sampleRate,
      noiseGateDb: -50,
      latencyCompensationMs: latencyMs,
    });

    const frames = [];
    for (let i = 0; i < samples.length; i += 128) {
      frames.push(
        ...detector.processBlock(
          samples.subarray(i, Math.min(samples.length, i + 128)),
          i / sampleRate,
        ),
      );
    }

    const onset = frames.find((f) => f.isOnset);
    expect(onset).toBeDefined();
    // Raw timestamp minus compensated timestamp must equal latencyCompensationMs
    expect((onset!.rawTimestampSec - onset!.timestampSec) * 1000).toBeCloseTo(
      latencyMs,
      1,
    );
    // Compensated onset time should be ~120ms - 14.5ms = 105.5ms (+/- 8ms)
    expect(
      Math.abs((onset!.onsetTimeSec! - (0.12 - latencyMs / 1000)) * 1000),
    ).toBeLessThanOrEqual(8);
  });

  it("rejects 60 Hz hum and pickup buzz when noise-gate threshold is calibrated above the floor", () => {
    const sampleRate = 48000;
    const n = sampleRate; // 1 second of -54 dBFS pickup hum + hiss
    const humBuffer = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const t = i / sampleRate;
      humBuffer[i] =
        0.0022 * Math.sin(2 * Math.PI * 60 * t) +
        0.0008 * Math.sin(2 * Math.PI * 180 * t);
    }

    const detector = new RealtimeDiDetector({
      sampleRate,
      noiseGateDb: -46,
    });

    const frames = [];
    for (let i = 0; i < humBuffer.length; i += 128) {
      frames.push(
        ...detector.processBlock(
          humBuffer.subarray(i, Math.min(humBuffer.length, i + 128)),
          i / sampleRate,
        ),
      );
    }

    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((f) => f.gated && f.frequencyHz === null && !f.isOnset)).toBe(
      true,
    );
  });

  it("flags noisy/inharmonic signals as lowConfidence rather than producing bogus extreme pitch or bend errors", () => {
    const sampleRate = 44100;
    // Deterministic burst of broadband white noise (simulates muted string scrape)
    const buf = new Float32Array(sampleRate);
    let seed = 1337;
    for (let i = Math.round(0.1 * sampleRate); i < Math.round(0.6 * sampleRate); i += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const white = (seed / 4294967296) * 2 - 1;
      buf[i] = white * 0.25;
    }

    const analysis = analyzeDiTake(buf, { sampleRate, noiseGateDb: -50 });
    expect(analysis.bends.length).toBe(0);
    expect(analysis.vibratoPassages.length).toBe(0);
    for (const note of analysis.notes) {
      expect(note.lowConfidence).toBe(true);
    }
  });

  it("produces deterministic, bit-identical offline take analysis across repeated runs", () => {
    const sampleRate = 44100;
    const samples = synthesizeGuitarDiClip(
      { sampleRate, durationSec: 1.5, noiseFloorAmplitude: 0.0003, seed: 77 },
      [
        {
          startSec: 0.1,
          durationSec: 1.2,
          midi: 64,
          bend: {
            semitones: 2,
            riseStartOffsetSec: 0.2,
            riseDurationSec: 0.25,
            holdDurationSec: 0.45,
            releaseDurationSec: 0.2,
          },
        },
      ],
    );

    const run1 = analyzeDiTake(samples, { sampleRate });
    const run2 = analyzeDiTake(samples, { sampleRate });

    expect(JSON.stringify(run1)).toBe(JSON.stringify(run2));
    expect(run1.bends.length).toBe(1);
  });

  it("supports plugging in an alternate PitchContourExtractor implementation (SwiftF0 / CREPE interface)", () => {
    const sampleRate = 44100;
    const samples = synthesizeGuitarDiClip(
      { sampleRate, durationSec: 0.6, seed: 99 },
      [{ startSec: 0.08, durationSec: 0.42, midi: 69, gain: 0.45, picked: true }],
    );

    const mockNeuralExtractor: PitchContourExtractor = {
      name: "mock-swiftf0-onnx",
      extract(buf: Float32Array, options: PitchContourOptions): PitchContourPoint[] {
        const hop = options.hopSize ?? 256;
        const pts: PitchContourPoint[] = [];
        for (let i = 0; i < buf.length; i += hop) {
          const t = i / options.sampleRate;
          const active = t >= 0.08 && t <= 0.5;
          pts.push({
            t,
            midiFloat: active ? 69.01 : null,
            frequencyHz: active ? 440.25 : null,
            confidence: active ? 0.99 : 0,
            rms: active ? 0.2 : 0,
            rmsDb: active ? -14 : -96,
          });
        }
        return pts;
      },
    };

    const result = analyzeDiTake(samples, {
      sampleRate,
      contourExtractor: mockNeuralExtractor,
    });

    expect(result.extractorName).toBe("mock-swiftf0-onnx");
    expect(result.notes.length).toBe(1);
    expect(result.notes[0]?.midiPitch).toBe(69);
    expect(Math.abs(result.notes[0]?.centsDeviation ?? 99)).toBeLessThanOrEqual(2);
  });

  it("handles Drop C2 (65.4 Hz) through High E6 (1318.5 Hz) in MpmPitchDetector", () => {
    const sampleRate = 48000;
    const detector = new MpmPitchDetector({ sampleRate, windowSize: 2048 });

    for (const midi of [36, 38, 40, 64, 88]) {
      const clip = synthesizeGuitarDiClip(
        { sampleRate, durationSec: 0.25, seed: midi * 13 },
        [{ startSec: 0.01, durationSec: 0.22, midi, gain: 0.5, picked: false }],
      );
      const frame = clip.subarray(2048, 4096);
      const est = detector.detect(frame);
      expect(est.midiFloat).not.toBeNull();
      expect(Math.abs((est.midiFloat! - midi) * 100)).toBeLessThanOrEqual(5);
    }
  });
});
