import { describe, expect, it } from "vitest";
import {
  SampleAccurateTransportClock,
  alignRecordingToBacking,
  buildWaveformPyramid,
  computeEqualPowerCrossfade,
  computeTrackEffectiveGains,
  decodeWavPcm,
  detectClickLatencyOffsetMs,
  encodeMonoWavPcm16,
  encodeWavPcm16,
  generateCalibrationClickTrain,
  renderLoopCrossfadedBlock,
  sampleVisibleWaveformColumns,
  selectPyramidLevel,
  splitRoundTripLatency,
} from "@/core";

describe("Pure-TS WAV PCM16 codec", () => {
  it("encodes and decodes mono and stereo PCM16 WAV buffers accurately", () => {
    const sampleRate = 48000;
    const length = 4800; // 0.1s
    const left = new Float32Array(length);
    const right = new Float32Array(length);
    for (let i = 0; i < length; i += 1) {
      left[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.75;
      right[i] = Math.cos((2 * Math.PI * 220 * i) / sampleRate) * 0.5;
    }

    const encoded = encodeWavPcm16([left, right], sampleRate);
    const decoded = decodeWavPcm(encoded);

    expect(decoded.sampleRate).toBe(sampleRate);
    expect(decoded.bitsPerSample).toBe(16);
    expect(decoded.channels).toHaveLength(2);
    expect(decoded.durationSeconds).toBeCloseTo(0.1, 4);

    // PCM16 quantization error is <= 1 / 32768 (~3e-5)
    for (let i = 0; i < length; i += 64) {
      expect(Math.abs((decoded.channels[0]?.[i] ?? 0) - (left[i] ?? 0))).toBeLessThan(
        0.0005,
      );
      expect(Math.abs((decoded.channels[1]?.[i] ?? 0) - (right[i] ?? 0))).toBeLessThan(
        0.0005,
      );
    }

    const monoBytes = encodeMonoWavPcm16(left, sampleRate);
    const decodedMono = decodeWavPcm(monoBytes);
    expect(decodedMono.channels).toHaveLength(1);
    expect(decodedMono.channels[0]?.length).toBe(length);
  });
});

describe("Multi-resolution waveform peak pyramid (LOV-255)", () => {
  it("builds a multi-level peak pyramid and selects optimal zoom levels in O(cols)", () => {
    const sampleRate = 44100;
    // Simulate a 60-second track (2.64M samples) to verify speed & peak preservation
    const totalSamples = sampleRate * 60;
    const mono = new Float32Array(totalSamples);
    // Place a sharp peak at exactly 30.0s
    const peakIndex = sampleRate * 30;
    mono[peakIndex] = 0.96;
    mono[peakIndex + 1] = -0.92;

    const pyramid = buildWaveformPyramid([mono], sampleRate);
    expect(pyramid.version).toBe(1);
    expect(pyramid.durationSeconds).toBeCloseTo(60, 3);
    expect(pyramid.levels.map((l) => l.blockSize)).toEqual([64, 256, 1024, 4096]);

    // Zoomed out (full 60s across 600px -> ~4410 samples/px) selects coarsest 4096 level
    const coarse = selectPyramidLevel(pyramid, totalSamples / 600);
    expect(coarse.blockSize).toBe(4096);

    // Zoomed in (1s across 600px -> ~73 samples/px) selects finest 64 level
    const fine = selectPyramidLevel(pyramid, sampleRate / 600);
    expect(fine.blockSize).toBe(64);

    // Peak at 30.0s must appear cleanly in the center column of full-track view
    const cols = sampleVisibleWaveformColumns(pyramid, 0, totalSamples, 600);
    const centerMax = Math.max(
      cols.maxs[299] ?? 0,
      cols.maxs[300] ?? 0,
      cols.maxs[301] ?? 0,
    );
    const centerMin = Math.min(
      cols.mins[299] ?? 0,
      cols.mins[300] ?? 0,
      cols.mins[301] ?? 0,
    );
    expect(centerMax).toBeGreaterThanOrEqual(0.95);
    expect(centerMin).toBeLessThanOrEqual(-0.91);
  });
});

describe("Sample-accurate A/B loop scheduler & multi-track clock (LOV-256)", () => {
  it("stays sample-accurate with zero drift across 60+ consecutive loop cycles at 100%, 60%, and 25% speed", () => {
    const sampleRate = 48000;
    const loopStartSec = 2.0; // 96,000 samples
    const loopEndSec = 3.0; // 144,000 samples (exact 48,000-sample span)
    const spanSamples = 48000;

    for (const speedRatio of [1.0, 0.6, 0.25]) {
      const clock = new SampleAccurateTransportClock({
        sampleRate,
        durationSeconds: 30,
        speedRatio,
      });
      clock.setLoop({
        enabled: true,
        startSeconds: loopStartSec,
        endSeconds: loopEndSec,
      });
      clock.seekSeconds(loopStartSec);
      clock.start();

      // Advance exactly 60 full loop cycles in 128-frame Web Audio render quanta
      // Source samples needed for 60 cycles = 60 * 48000 = 2,880,000
      // Output frames needed = (60 * 48000) / speedRatio
      const totalOutputFrames = Math.round((60 * spanSamples) / speedRatio);
      const quantum = 128;
      let remaining = totalOutputFrames;
      while (remaining > 0) {
        const step = Math.min(quantum, remaining);
        clock.advanceRenderQuantum(step);
        remaining -= step;
      }

      const snap = clock.getSnapshot();
      expect(snap.loopCyclesCompleted).toBe(60);
      // Must land back at loopStartSample with sub-millisecond / sub-sample accuracy
      const driftSamples = Math.abs(snap.positionSamples - loopStartSec * sampleRate);
      expect(driftSamples).toBeLessThan(1e-4);
    }
  });

  it("compensates getPlaybackTimeSeconds() for AudioContext baseLatency + outputLatency", () => {
    const clock = new SampleAccurateTransportClock({
      sampleRate: 48000,
      durationSeconds: 20,
      speedRatio: 0.5,
      baseLatencySeconds: 0.01,
      outputLatencySeconds: 0.02,
    });
    clock.seekSeconds(4.0);
    clock.start();

    // At 50% speed, 30ms output+base latency shifts heard source time by 15ms
    expect(clock.getPlaybackTimeSeconds()).toBeCloseTo(4.0 - 0.015, 5);
  });

  it("applies equal-power de-click crossfade across loop wrap boundary", () => {
    const { fadeOut, fadeIn } = computeEqualPowerCrossfade(0.5);
    // Equal-power invariant: fadeOut^2 + fadeIn^2 === 1
    expect(fadeOut * fadeOut + fadeIn * fadeIn).toBeCloseTo(1, 6);

    // Construct a buffer with +0.8 at loop tail and -0.8 at loop head
    const source = new Float32Array(2000);
    source.fill(-0.8, 0, 500);
    source.fill(0.8, 500, 1000);

    const rendered = renderLoopCrossfadedBlock(source, 950, 100, 0, 1000, 32);
    // Verify smooth monotonic transition across the wrap boundary (no sudden 1.6 jump)
    let maxStepDelta = 0;
    for (let i = 1; i < rendered.length; i += 1) {
      const delta = Math.abs((rendered[i] ?? 0) - (rendered[i - 1] ?? 0));
      if (delta > maxStepDelta) maxStepDelta = delta;
    }
    expect(maxStepDelta).toBeLessThan(0.15);
  });

  it("computes multi-track mute/solo gains cleanly for up to 6 stems", () => {
    const tracks = [
      { id: "guitar", name: "Guitar", sampleRate: 48000, totalSamples: 48000, gain: 1.0, solo: true },
      { id: "bass", name: "Bass", sampleRate: 48000, totalSamples: 48000, gain: 0.9 },
      { id: "drums", name: "Drums", sampleRate: 48000, totalSamples: 48000, gain: 0.8, solo: true, muted: true },
      { id: "vocals", name: "Vocals", sampleRate: 48000, totalSamples: 48000, gain: 1.0 },
    ];
    const gains = computeTrackEffectiveGains(tracks);
    expect(gains.guitar).toBe(1.0);
    expect(gains.bass).toBe(0);
    expect(gains.drums).toBe(0); // muted overrides solo
    expect(gains.vocals).toBe(0);
  });
});

describe("Loopback click-detection latency calibration & take alignment (LOV-257)", () => {
  it("measures round-trip latency within ±0.25 ms across noisy loopback takes", () => {
    const sampleRate = 48000;
    const probe = generateCalibrationClickTrain({
      sampleRate,
      clickCount: 6,
      clickIntervalSeconds: 0.3,
      leadInSeconds: 0.15,
      tailSeconds: 0.3,
    });

    for (const trueLatencyMs of [11.5, 24.75, 42.2]) {
      const delaySamples = Math.round((trueLatencyMs * sampleRate) / 1000);
      const recorded = new Float32Array(probe.samples.length + delaySamples + 512);

      // Add deterministic low-level noise floor + attenuated delayed probe
      let seed = 1337;
      for (let i = 0; i < recorded.length; i += 1) {
        seed = (seed * 16807) % 2147483647;
        recorded[i] = ((seed / 2147483647) * 2 - 1) * 0.015;
      }
      for (let i = 0; i < probe.samples.length; i += 1) {
        recorded[i + delaySamples] =
          (recorded[i + delaySamples] ?? 0) + (probe.samples[i] ?? 0) * 0.72;
      }

      const measurement = detectClickLatencyOffsetMs(recorded, probe);
      expect(measurement.validClickCount).toBe(6);
      expect(measurement.confidence).toBeGreaterThan(0.8);
      expect(Math.abs(measurement.roundTripMs - trueLatencyMs)).toBeLessThanOrEqual(
        0.25,
      );
    }
  });

  it("splits round-trip latency using browser diagnostics and aligns recorded takes within ±1 sample", () => {
    const split = splitRoundTripLatency(16.4, 2.6, 5.4);
    expect(split.outputLatencyMs).toBeCloseTo(8.0, 2);
    expect(split.inputLatencyMs).toBeCloseTo(8.4, 2);

    const sampleRate = 48000;
    const latencyMs = 16.4;
    const latencySamples = Math.round((latencyMs * sampleRate) / 1000);

    // Backing click at sample 10,000; recorded take hears it delayed by latencySamples
    const recordedTake = new Float32Array(20000);
    recordedTake[10000 + latencySamples] = 0.95;

    const aligned = alignRecordingToBacking(recordedTake, sampleRate, latencyMs);
    // Find peak sample in aligned recording
    let peakIdx = 0;
    let peakVal = 0;
    for (let i = 0; i < aligned.length; i += 1) {
      const abs = Math.abs(aligned[i] ?? 0);
      if (abs > peakVal) {
        peakVal = abs;
        peakIdx = i;
      }
    }
    expect(Math.abs(peakIdx - 10000)).toBeLessThanOrEqual(1);
  });
});
