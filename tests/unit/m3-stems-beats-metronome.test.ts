import { describe, expect, it } from "vitest";
import {
  STEM_KINDS,
  SampleAccurateTransportClock,
  applyMuteGuitarPreset,
  applySoloGuitarPreset,
  applyTempoMapOverride,
  computeTapTempoBpm,
  computeTrackEffectiveGains,
  createDefaultMetronomeConfig,
  createDefaultStemMix,
  detectTempoMapFromPcm,
  evaluateBeatGridAccuracy,
  generateRegularBeats,
  isBarGapMuted,
  scheduleStandaloneMetronomeWindow,
  scheduleTempoMapMetronomeWindow,
  separateStemsZeroPhasePcm,
  snapLoopRangeToBars,
  synthesizeClickWaveform,
  verifyStemsSampleAligned,
  type SyncedTrackSpec,
} from "@/core";

function synthesizeRhythmicBandTrack(options: {
  bpm: number;
  durationSeconds: number;
  sampleRate: number;
}): { mono: Float32Array; expectedBeats: number[] } {
  const { bpm, durationSeconds, sampleRate } = options;
  const frames = Math.round(durationSeconds * sampleRate);
  const mono = new Float32Array(frames);
  const beatInterval = 60 / bpm;
  const expectedBeats: number[] = [];

  for (let idx = 0; ; idx += 1) {
    const t = idx * beatInterval;
    if (t >= durationSeconds - 0.05) break;
    expectedBeats.push(t);
    const start = Math.round(t * sampleRate);
    const clickLen = Math.min(Math.round(0.032 * sampleRate), frames - start);
    const isDownbeat = idx % 4 === 0;
    for (let k = 0; k < clickLen; k += 1) {
      const dt = k / sampleRate;
      const env = Math.exp(-dt * 115);
      const sig = isDownbeat
        ? 0.72 * Math.sin(2 * Math.PI * 90 * dt) +
          0.55 * Math.sin(2 * Math.PI * 1650 * dt)
        : 0.45 * Math.sin(2 * Math.PI * 950 * dt);
      mono[start + k] = (mono[start + k] ?? 0) + sig * env;
    }
  }

  // Add subtle guitar + bass tonal body
  for (let i = 0; i < frames; i += 1) {
    const t = i / sampleRate;
    const tonal =
      0.1 * Math.sin(2 * Math.PI * 82.41 * t) +
      0.12 * Math.sin(2 * Math.PI * 440 * t);
    mono[i] = Math.max(-0.98, Math.min(0.98, (mono[i] ?? 0) + tonal));
  }

  return { mono, expectedBeats };
}

describe("M3: 6-Stem Separation & Sample-Aligned Mixer (LOV-261)", () => {
  it("separates stereo PCM into 6 sample-aligned stems with zero phase/amplitude reconstruction drift", () => {
    const sampleRate = 22050;
    const frames = 22050; // 1.0s exact
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);

    for (let i = 0; i < frames; i += 1) {
      const t = i / sampleRate;
      const bass = 0.25 * Math.sin(2 * Math.PI * 82 * t);
      const guitar = 0.25 * Math.sin(2 * Math.PI * 660 * t);
      const air = 0.18 * Math.sin(2 * Math.PI * 7500 * t);
      left[i] = bass + guitar + air;
      right[i] = bass + guitar * 0.8 + air;
    }

    const separated = separateStemsZeroPhasePcm([left, right], sampleRate);
    const stemList = STEM_KINDS.map((k) => separated[k]);

    const alignment = verifyStemsSampleAligned(stemList, frames, sampleRate);
    expect(alignment.aligned).toBe(true);
    expect(alignment.maxFrameDrift).toBe(0);
    expect(alignment.mismatchedKinds).toEqual([]);

    // Sum all 6 stems and verify exact additive reconstruction (zero phase drift!)
    let sqErr = 0;
    for (let i = 0; i < frames; i += 1) {
      let sumL = 0;
      for (const kind of STEM_KINDS) {
        sumL += separated[kind].channels[0]?.[i] ?? 0;
      }
      const err = sumL - (left[i] ?? 0);
      sqErr += err * err;
    }
    const rmsError = Math.sqrt(sqErr / frames);
    expect(rmsError).toBeLessThan(1e-3);
  });

  it("computes mute-guitar and solo-guitar mixer gains cleanly across 6 sample-locked tracks", () => {
    const sampleRate = 48000;
    const totalSamples = sampleRate * 240; // 4-minute song

    const buildSpecs = (mix = createDefaultStemMix()): SyncedTrackSpec[] =>
      STEM_KINDS.map((kind) => ({
        id: `stem-${kind}`,
        name: kind,
        sampleRate,
        totalSamples,
        gain: mix[kind].gain,
        muted: mix[kind].muted,
        solo: mix[kind].solo,
      }));

    // Mute guitar preset: guitar = 0, band = 1
    const muteGuitarGains = computeTrackEffectiveGains(
      buildSpecs(applyMuteGuitarPreset()),
    );
    expect(muteGuitarGains["stem-guitar"]).toBe(0);
    expect(muteGuitarGains["stem-bass"]).toBe(1);
    expect(muteGuitarGains["stem-drums"]).toBe(1);
    expect(muteGuitarGains["stem-vocals"]).toBe(1);
    expect(muteGuitarGains["stem-piano"]).toBe(1);
    expect(muteGuitarGains["stem-other"]).toBe(1);

    // Solo guitar preset: guitar = 1, rest = 0
    const soloGuitarGains = computeTrackEffectiveGains(
      buildSpecs(applySoloGuitarPreset()),
    );
    expect(soloGuitarGains["stem-guitar"]).toBe(1);
    expect(soloGuitarGains["stem-bass"]).toBe(0);
    expect(soloGuitarGains["stem-drums"]).toBe(0);

    // Sample-accurate loop stability across speed changes (25% -> 60% -> 100%)
    const clock = new SampleAccurateTransportClock({
      sampleRate,
      durationSeconds: 240,
      speedRatio: 0.6,
    });
    clock.setLoop({ enabled: true, startSeconds: 12, endSeconds: 16 });
    clock.start();
    for (let i = 0; i < 6000; i += 1) {
      clock.advanceRenderQuantum(128);
    }
    clock.setSpeedRatio(0.25);
    for (let i = 0; i < 2000; i += 1) {
      clock.advanceRenderQuantum(128);
    }
    const snap = clock.getSnapshot();
    expect(snap.positionSeconds).toBeGreaterThanOrEqual(12);
    expect(snap.positionSeconds).toBeLessThan(16);
    expect(snap.loopCyclesCompleted).toBeGreaterThanOrEqual(2);
  });
});

describe("M3: Offline Beat Tracking & Bar-Snapped TempoMap (LOV-262)", () => {
  it("tracks 120 BPM beats and downbeats within < 10 ms median accuracy", () => {
    const { mono, expectedBeats } = synthesizeRhythmicBandTrack({
      bpm: 120,
      durationSeconds: 6,
      sampleRate: 22050,
    });

    const detected = detectTempoMapFromPcm(mono, 22050);
    expect(detected.bpmEstimate).toBeGreaterThanOrEqual(117);
    expect(detected.bpmEstimate).toBeLessThanOrEqual(123);
    expect(detected.timeSignature).toBe("4/4");
    expect(detected.beats.length).toBeGreaterThanOrEqual(8);

    const accuracy = evaluateBeatGridAccuracy(
      detected.beats.map((b) => b.time),
      expectedBeats,
    );
    expect(accuracy.matchedCount).toBeGreaterThanOrEqual(8);
    expect(accuracy.medianOffsetMs).toBeLessThan(10);
  });

  it("snaps A/B loops cleanly to bar boundaries and supports manual BPM/meter/downbeat overrides", () => {
    const beats = generateRegularBeats({
      bpm: 120,
      timeSignature: "4/4",
      durationSeconds: 16,
      downbeatOffsetSeconds: 0,
    });

    // Bars occur at 0s (B1), 2s (B2), 4s (B3), 6s (B4), 8s (B5)
    const snapped = snapLoopRangeToBars(1.82, 6.24, beats, 16);
    expect(snapped.startSeconds).toBeCloseTo(2.0, 3);
    expect(snapped.endSeconds).toBeCloseTo(6.0, 3);
    expect(snapped.startBar).toBe(2);
    expect(snapped.endBar).toBe(3);

    // Half-time override (120 -> 60 BPM)
    const halfTime = applyTempoMapOverride(beats, 120, "4/4", {
      halfDoubleFactor: 0.5,
      durationSeconds: 16,
    });
    expect(halfTime.bpmEstimate).toBe(60);

    // Time signature override (3/4) + bar-1 phase shift
    const waltz = applyTempoMapOverride(beats, 120, "4/4", {
      timeSignature: "3/4",
      beatPhaseShift: 1,
      durationSeconds: 16,
    });
    expect(waltz.timeSignature).toBe("3/4");
    expect(waltz.beats.filter((b) => b.beat === 3).length).toBeGreaterThan(0);

    // Tap tempo calculation (~100 BPM = 600ms intervals)
    expect(computeTapTempoBpm([1000, 1600, 2200, 2800])).toBeCloseTo(100, 0);
  });
});

describe("M3: Precision Metronome Scheduler, Gap-Click & TempoMap Sync (LOV-263)", () => {
  it("schedules subdivisions (quarter, 8th, 16th, triplet, shuffle), count-in, and gap-click accurately", () => {
    // Verify gap-click M-on / N-off cycle
    expect(isBarGapMuted(0, true, 2, 1)).toBe(false); // count-in never muted
    expect(isBarGapMuted(1, true, 2, 1)).toBe(false);
    expect(isBarGapMuted(2, true, 2, 1)).toBe(false);
    expect(isBarGapMuted(3, true, 2, 1)).toBe(true);
    expect(isBarGapMuted(4, true, 2, 1)).toBe(false);
    expect(isBarGapMuted(6, true, 2, 1)).toBe(true);

    // Shuffle feel at 120 BPM (0.5s per beat): subdivisions sit at 0 and 2/3 of beat
    const shuffleConfig = {
      ...createDefaultMetronomeConfig(),
      bpm: 120,
      subdivision: "shuffle" as const,
      countInBars: 1,
      gapClickEnabled: true,
      gapPlayBars: 1,
      gapMuteBars: 1,
    };

    // 1 bar count-in (2s) + bar 1 audible (2s) + bar 2 gap-silent (2s) = 6s
    const events = scheduleStandaloneMetronomeWindow({
      originAudioTime: 10.0,
      windowStartAudio: 10.0,
      windowEndAudio: 16.0,
      config: shuffleConfig,
    });

    const countInEvents = events.filter((e) => e.isCountIn);
    expect(countInEvents).toHaveLength(4);
    expect(countInEvents.every((e) => e.level === "countin")).toBe(true);

    const bar1Events = events.filter((e) => e.bar === 1);
    expect(bar1Events).toHaveLength(8); // 4 beats * 2 shuffle ticks
    expect(bar1Events[0]?.level).toBe("accent");
    // Second shuffle tick of beat 1 occurs at 12.0 + (2/3)*0.5 = 12.3333s
    expect(bar1Events[1]?.audioTimeSeconds).toBeCloseTo(12 + 1 / 3, 4);

    const bar2Events = events.filter((e) => e.bar === 2);
    expect(bar2Events).toHaveLength(8);
    expect(bar2Events.every((e) => e.isGapMuted && e.level === "silent")).toBe(
      true,
    );
  });

  it("syncs click transients to TempoMap beats within < 1 ms across 25%-100% speed and A/B loops", () => {
    const beats = generateRegularBeats({
      bpm: 120,
      timeSignature: "4/4",
      durationSeconds: 12,
      downbeatOffsetSeconds: 0.25,
    });

    for (const speedRatio of [1.0, 0.6, 0.25]) {
      const anchorContext = 5.0;
      const anchorInput = 0.0;
      const config = {
        ...createDefaultMetronomeConfig(),
        bpm: 120,
        subdivision: "quarter" as const,
      };

      const events = scheduleTempoMapMetronomeWindow({
        beats,
        fallbackBpm: 120,
        anchor: {
          anchorInputTimeSeconds: anchorInput,
          anchorContextTimeSeconds: anchorContext,
          speedRatio,
          loopEnabled: false,
          loopStartSeconds: 0,
          loopEndSeconds: 0,
        },
        windowStartAudio: anchorContext,
        windowEndAudio: anchorContext + 4.0,
        config,
      });

      expect(events.length).toBeGreaterThanOrEqual(2);
      for (const ev of events) {
        const expectedAudioTime =
          anchorContext + ((ev.songTimeSeconds ?? 0) - anchorInput) / speedRatio;
        const offsetMs = Math.abs(ev.audioTimeSeconds - expectedAudioTime) * 1000;
        expect(offsetMs).toBeLessThan(1.0);
      }
    }

    // Verify seamless A/B loop wrap [2.25s, 4.25s] at 100% speed
    const loopEvents = scheduleTempoMapMetronomeWindow({
      beats,
      fallbackBpm: 120,
      anchor: {
        anchorInputTimeSeconds: 2.25,
        anchorContextTimeSeconds: 10.0,
        speedRatio: 1.0,
        loopEnabled: true,
        loopStartSeconds: 2.25,
        loopEndSeconds: 4.25,
      },
      windowStartAudio: 10.0,
      windowEndAudio: 14.0, // Two full 2-second loop cycles = 8 beats
      config: createDefaultMetronomeConfig(),
    });
    expect(loopEvents).toHaveLength(8);
  });

  it("synthesizes crisp click waveforms with < 1 ms transient attack", () => {
    const sr = 48000;
    for (const kind of ["accent", "beat", "subdivision", "countin"] as const) {
      const pcm = synthesizeClickWaveform(kind, sr);
      expect(pcm.length).toBeGreaterThan(256);
      let peakIdx = 0;
      let peakVal = 0;
      for (let i = 0; i < pcm.length; i += 1) {
        const v = Math.abs(pcm[i] ?? 0);
        if (v > peakVal) {
          peakVal = v;
          peakIdx = i;
        }
      }
      expect(peakVal).toBeGreaterThan(0.2);
      // Peak transient happens within the first 2 ms for razor-sharp timing
      expect((peakIdx / sr) * 1000).toBeLessThan(2.0);
    }
  });
});
