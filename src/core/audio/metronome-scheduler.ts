import type { TempoBeat } from "../schema/lesson";

export type MetronomeSubdivision =
  | "quarter"
  | "eighth"
  | "sixteenth"
  | "triplet"
  | "shuffle";

export type ClickAccentLevel =
  | "accent"
  | "beat"
  | "subdivision"
  | "countin"
  | "silent";

export interface MetronomeConfig {
  bpm: number;
  timeSignature: [number, number];
  subdivision: MetronomeSubdivision;
  accentPattern: boolean[];
  countInBars: number; // 0, 1, 2
  gapClickEnabled: boolean;
  gapPlayBars: number; // M bars audible (1..8)
  gapMuteBars: number; // N bars silent (1..8)
  volume: number; // 0..1
  syncToTempoMap: boolean;
}

export interface ScheduledClickEvent {
  /** Exact AudioContext schedule timestamp (seconds) */
  audioTimeSeconds: number;
  /** Corresponding song timeline position (seconds) when synced to a TempoMap, else null */
  songTimeSeconds: number | null;
  /** Musical bar number (0 or negative during count-in, >= 1 during main playback) */
  bar: number;
  /** 1-indexed beat within bar */
  beat: number;
  /** 0 for primary beat, >= 1 for subdivisions within the beat */
  subdivisionIndex: number;
  level: ClickAccentLevel;
  isCountIn: boolean;
  isGapMuted: boolean;
  /** Instantaneous song BPM for the current beat interval (tracks organic tempo drift) */
  localBpm?: number;
  /** Speed-scaled audible click BPM (`localBpm * speedRatio`) */
  effectiveBpm?: number;
}

export interface TempoMapPlaybackAnchor {
  anchorInputTimeSeconds: number;
  anchorContextTimeSeconds: number;
  speedRatio: number;
  loopEnabled: boolean;
  loopStartSeconds: number;
  loopEndSeconds: number;
}

export function createDefaultAccentPattern(beatsPerBar: number): boolean[] {
  const count = Math.max(1, Math.min(16, Math.round(beatsPerBar)));
  return Array.from({ length: count }, (_, idx) => idx === 0);
}

export function createDefaultMetronomeConfig(): MetronomeConfig {
  return {
    bpm: 108,
    timeSignature: [4, 4],
    subdivision: "quarter",
    accentPattern: createDefaultAccentPattern(4),
    countInBars: 0,
    gapClickEnabled: false,
    gapPlayBars: 2,
    gapMuteBars: 1,
    volume: 0.75,
    syncToTempoMap: true,
  };
}

/**
 * Returns normalized beat-fraction offsets in [0, 1) for each supported subdivision / feel.
 */
export function getSubdivisionOffsets(
  subdivision: MetronomeSubdivision,
): readonly number[] {
  switch (subdivision) {
    case "quarter":
      return [0];
    case "eighth":
      return [0, 0.5];
    case "sixteenth":
      return [0, 0.25, 0.5, 0.75];
    case "triplet":
      return [0, 1 / 3, 2 / 3];
    case "shuffle":
      return [0, 2 / 3];
  }
}

/**
 * Determines whether a 1-indexed musical bar should be silent in gap-click mode.
 * Plays for M bars (`gapPlayBars`), then drops silent for N bars (`gapMuteBars`), repeating.
 * Count-in bars (`barNumber <= 0`) are never muted.
 */
export function isBarGapMuted(
  barNumber: number,
  gapClickEnabled: boolean,
  gapPlayBars: number,
  gapMuteBars: number,
): boolean {
  if (!gapClickEnabled || barNumber <= 0) return false;
  const playBars = Math.max(1, Math.round(gapPlayBars));
  const muteBars = Math.max(1, Math.round(gapMuteBars));
  const cycle = playBars + muteBars;
  const posInCycle = (barNumber - 1) % cycle;
  return posInCycle >= playBars;
}

/**
 * Computes all standalone fixed-BPM click events falling inside `[windowStartAudio, windowEndAudio)`.
 * Anchored to `originAudioTime` so toggling subdivisions, accents, or gap-click
 * mid-measure never drops or drifts a beat.
 */
export function scheduleStandaloneMetronomeWindow(options: {
  originAudioTime: number;
  windowStartAudio: number;
  windowEndAudio: number;
  config: MetronomeConfig;
}): ScheduledClickEvent[] {
  const { originAudioTime, windowStartAudio, windowEndAudio, config } = options;
  if (windowEndAudio <= windowStartAudio) return [];

  const bpm = Math.max(30, Math.min(300, config.bpm));
  const beatDuration = 60 / bpm;
  const beatsPerBar = Math.max(1, Math.min(16, config.timeSignature[0]));
  const countInBeats = Math.max(0, Math.min(4, Math.round(config.countInBars))) * beatsPerBar;
  const subOffsets = getSubdivisionOffsets(config.subdivision);

  const firstBeatIdx = Math.max(
    0,
    Math.floor((windowStartAudio - originAudioTime) / beatDuration) - 1,
  );
  const lastBeatIdx = Math.ceil((windowEndAudio - originAudioTime) / beatDuration);

  const events: ScheduledClickEvent[] = [];

  for (let beatIdx = firstBeatIdx; beatIdx <= lastBeatIdx; beatIdx += 1) {
    const beatTime = originAudioTime + beatIdx * beatDuration;
    const isCountIn = beatIdx < countInBeats;
    const mainBeatIdx = beatIdx - countInBeats;

    const bar = isCountIn
      ? -(Math.ceil((countInBeats - beatIdx) / beatsPerBar) - 1)
      : Math.floor(mainBeatIdx / beatsPerBar) + 1;
    const beatInBar = isCountIn
      ? (beatIdx % beatsPerBar) + 1
      : (mainBeatIdx % beatsPerBar) + 1;

    const gapMuted = isBarGapMuted(
      bar,
      config.gapClickEnabled,
      config.gapPlayBars,
      config.gapMuteBars,
    );

    const offsetsToUse = isCountIn ? [0] : subOffsets;
    for (let s = 0; s < offsetsToUse.length; s += 1) {
      const frac = offsetsToUse[s] ?? 0;
      const clickTime = beatTime + frac * beatDuration;
      if (clickTime < windowStartAudio - 1e-6 || clickTime >= windowEndAudio - 1e-6) {
        continue;
      }

      let level: ClickAccentLevel;
      if (gapMuted) {
        level = "silent";
      } else if (isCountIn) {
        level = "countin";
      } else if (s > 0) {
        level = "subdivision";
      } else {
        const isAccented =
          config.accentPattern[beatInBar - 1] ?? beatInBar === 1;
        level = isAccented ? "accent" : "beat";
      }

      events.push({
        audioTimeSeconds: clickTime,
        songTimeSeconds: null,
        bar,
        beat: beatInBar,
        subdivisionIndex: s,
        level,
        isCountIn,
        isGapMuted: gapMuted,
        localBpm: Number(bpm.toFixed(2)),
        effectiveBpm: Number(bpm.toFixed(2)),
      });
    }
  }

  return events;
}

/**
 * Computes all TempoMap-synced click events inside `[windowStartAudio, windowEndAudio)`.
 *
 * Maps every TempoMap beat & subdivision directly against the `StudioPlaybackEngine`'s
 * authoritative AudioContext anchor (`anchorInputTimeSeconds`, `anchorContextTimeSeconds`,
 * `speedRatio`, and A/B loop bounds), automatically scaling with 25%–100% speed changes
 * with sub-millisecond alignment (< 10 ms requirement).
 */
export function scheduleTempoMapMetronomeWindow(options: {
  beats: readonly TempoBeat[];
  fallbackBpm: number;
  anchor: TempoMapPlaybackAnchor;
  windowStartAudio: number;
  windowEndAudio: number;
  config: MetronomeConfig;
}): ScheduledClickEvent[] {
  const {
    beats,
    fallbackBpm,
    anchor,
    windowStartAudio,
    windowEndAudio,
    config,
  } = options;

  if (beats.length === 0 || windowEndAudio <= windowStartAudio) {
    return [];
  }

  const speed = Math.max(0.25, Math.min(1.0, anchor.speedRatio));
  const subOffsets = getSubdivisionOffsets(config.subdivision);

  // Convert AudioContext window into unwrapped song-timeline range
  const rawStartSong =
    anchor.anchorInputTimeSeconds +
    (windowStartAudio - anchor.anchorContextTimeSeconds) * speed;
  const rawEndSong =
    anchor.anchorInputTimeSeconds +
    (windowEndAudio - anchor.anchorContextTimeSeconds) * speed;

  if (rawEndSong <= 0) return [];

  const loopActive =
    anchor.loopEnabled && anchor.loopEndSeconds > anchor.loopStartSeconds + 0.05;

  // Build list of (unwrappedStartOffset, sliceStartSong, sliceEndSong) intervals
  // to handle seamless A/B loop wraps inside the lookahead window.
  const slices: Array<{
    cycleOffsetSong: number;
    songStart: number;
    songEnd: number;
  }> = [];

  if (loopActive) {
    const loopStart = anchor.loopStartSeconds;
    const loopSpan = anchor.loopEndSeconds - loopStart;
    const firstCycle = Math.floor((rawStartSong - loopStart) / loopSpan);
    const lastCycle = Math.floor((rawEndSong - loopStart) / loopSpan);

    for (let c = firstCycle; c <= lastCycle; c += 1) {
      const cycleBaseUnwrapped = loopStart + c * loopSpan;
      const segUnwrappedStart = Math.max(rawStartSong, cycleBaseUnwrapped);
      const segUnwrappedEnd = Math.min(rawEndSong, cycleBaseUnwrapped + loopSpan);
      if (segUnwrappedEnd <= segUnwrappedStart) continue;
      slices.push({
        cycleOffsetSong: c * loopSpan,
        songStart: segUnwrappedStart - c * loopSpan,
        songEnd: segUnwrappedEnd - c * loopSpan,
      });
    }
  } else {
    slices.push({
      cycleOffsetSong: 0,
      songStart: Math.max(0, rawStartSong),
      songEnd: Math.max(0, rawEndSong),
    });
  }

  const events: ScheduledClickEvent[] = [];

  for (const slice of slices) {
    for (let i = 0; i < beats.length; i += 1) {
      const beatObj = beats[i]!;
      const nextBeatObj = beats[i + 1];
      const prevBeatObj = i > 0 ? beats[i - 1] : null;
      const beatDurationSong = nextBeatObj
        ? Math.max(0.12, nextBeatObj.time - beatObj.time)
        : prevBeatObj
          ? Math.max(0.12, beatObj.time - prevBeatObj.time)
          : 60 / Math.max(30, fallbackBpm);

      // Quick bounds cull for this beat + its subdivisions
      if (beatObj.time + beatDurationSong < slice.songStart - 1e-4) continue;
      if (beatObj.time > slice.songEnd + 1e-4) break;

      const gapMuted = isBarGapMuted(
        beatObj.bar,
        config.gapClickEnabled,
        config.gapPlayBars,
        config.gapMuteBars,
      );

      for (let s = 0; s < subOffsets.length; s += 1) {
        const frac = subOffsets[s] ?? 0;
        const eventSongTime = beatObj.time + frac * beatDurationSong;
        if (
          eventSongTime < slice.songStart - 1e-6 ||
          eventSongTime >= slice.songEnd - 1e-6
        ) {
          continue;
        }
        if (loopActive && eventSongTime >= anchor.loopEndSeconds - 1e-5) {
          continue;
        }

        const unwrappedSongTime = eventSongTime + slice.cycleOffsetSong;
        const audioTime =
          anchor.anchorContextTimeSeconds +
          (unwrappedSongTime - anchor.anchorInputTimeSeconds) / speed;

        if (
          audioTime < windowStartAudio - 1e-6 ||
          audioTime >= windowEndAudio - 1e-6
        ) {
          continue;
        }

        let level: ClickAccentLevel;
        if (gapMuted) {
          level = "silent";
        } else if (s > 0) {
          level = "subdivision";
        } else {
          const isAccented =
            config.accentPattern[beatObj.beat - 1] ?? beatObj.beat === 1;
          level = isAccented ? "accent" : "beat";
        }

        const localBpm = Number(
          Math.max(20, Math.min(360, 60 / beatDurationSong)).toFixed(2),
        );
        const effectiveBpm = Number((localBpm * speed).toFixed(2));

        events.push({
          audioTimeSeconds: audioTime,
          songTimeSeconds: Number(eventSongTime.toFixed(4)),
          bar: beatObj.bar,
          beat: beatObj.beat,
          subdivisionIndex: s,
          level,
          isCountIn: false,
          isGapMuted: gapMuted,
          localBpm,
          effectiveBpm,
        });
      }
    }
  }

  events.sort((a, b) => a.audioTimeSeconds - b.audioTimeSeconds);
  return events;
}

/**
 * Lightweight deterministic fingerprint of `TempoMap.beats` so the Smart Metronome
 * immediately detects individual manual beat-marker edits without recreating the engine.
 */
export function computeTempoMapBeatsFingerprint(
  beats: readonly TempoBeat[],
): string {
  if (beats.length === 0) return "0:0";
  let checksum = 0;
  for (let i = 0; i < beats.length; i += 1) {
    const b = beats[i]!;
    checksum += Math.round(b.time * 10000) * ((i % 7) + 1) + b.bar * 13 + b.beat * 3;
  }
  const first = beats[0]!.time.toFixed(4);
  const last = beats[beats.length - 1]!.time.toFixed(4);
  return `${beats.length}:${first}:${last}:${checksum}`;
}

/**
 * Measures maximum and median audio-clock offset (in ms) between scheduled primary clicks
 * and ground-truth variable-tempo beat timestamps mapped through `anchor` at any speed.
 */
export function evaluateSmartMetronomeDriftAlignment(options: {
  events: readonly ScheduledClickEvent[];
  expectedBeatTimesSong: readonly number[];
  anchor: TempoMapPlaybackAnchor;
}): {
  matchedCount: number;
  totalExpected: number;
  maxErrorMs: number;
  medianErrorMs: number;
  meanErrorMs: number;
} {
  const { events, expectedBeatTimesSong, anchor } = options;
  const speed = Math.max(0.25, Math.min(1.0, anchor.speedRatio));
  const primaryAudioTimes = events
    .filter((e) => e.subdivisionIndex === 0 && !e.isCountIn)
    .map((e) => e.audioTimeSeconds);

  const errorsMs: number[] = [];
  for (const songT of expectedBeatTimesSong) {
    const expectedAudioT =
      anchor.anchorContextTimeSeconds +
      (songT - anchor.anchorInputTimeSeconds) / speed;
    let bestErr = Infinity;
    for (const scheduledAudioT of primaryAudioTimes) {
      const err = Math.abs(scheduledAudioT - expectedAudioT) * 1000;
      if (err < bestErr) bestErr = err;
    }
    if (Number.isFinite(bestErr)) {
      errorsMs.push(bestErr);
    }
  }

  if (errorsMs.length === 0) {
    return {
      matchedCount: 0,
      totalExpected: expectedBeatTimesSong.length,
      maxErrorMs: Infinity,
      medianErrorMs: Infinity,
      meanErrorMs: Infinity,
    };
  }

  errorsMs.sort((a, b) => a - b);
  const median = errorsMs[Math.floor(errorsMs.length / 2)] ?? 0;
  const mean = errorsMs.reduce((acc, v) => acc + v, 0) / errorsMs.length;
  const max = errorsMs[errorsMs.length - 1] ?? 0;

  return {
    matchedCount: errorsMs.length,
    totalExpected: expectedBeatTimesSong.length,
    maxErrorMs: Number(max.toFixed(3)),
    medianErrorMs: Number(median.toFixed(3)),
    meanErrorMs: Number(mean.toFixed(3)),
  };
}

/**
 * Synthesizes crisp, zero-latency woodblock/rim click PCM waveforms in pure TypeScript.
 * Peak transient occurs within < 0.5 ms of sample 0 for sub-millisecond timing accuracy.
 */
export function synthesizeClickWaveform(
  kind: Exclude<ClickAccentLevel, "silent">,
  sampleRate: number,
): Float32Array {
  const sr = Math.max(8000, Math.round(sampleRate));
  const durationSec = kind === "subdivision" ? 0.018 : 0.028;
  const length = Math.max(64, Math.round(sr * durationSec));
  const out = new Float32Array(length);

  const params =
    kind === "accent"
      ? { f1: 1760, f2: 3520, decay: 165, amp: 0.92, snap: 0.35 }
      : kind === "countin"
        ? { f1: 1480, f2: 2960, decay: 175, amp: 0.85, snap: 0.3 }
        : kind === "beat"
          ? { f1: 1046.5, f2: 2093, decay: 190, amp: 0.72, snap: 0.22 }
          : { f1: 2349, f2: 4698, decay: 290, amp: 0.38, snap: 0.14 };

  const attackSamples = Math.max(4, Math.round(sr * 0.0004)); // 0.4 ms crisp attack

  for (let i = 0; i < length; i += 1) {
    const t = i / sr;
    const attack = i < attackSamples ? i / attackSamples : 1;
    const env = attack * Math.exp(-t * params.decay);
    const tone =
      0.72 * Math.sin(2 * Math.PI * params.f1 * t) +
      0.28 * Math.sin(2 * Math.PI * params.f2 * t);
    // Short high-frequency transient impulse in the first 1.5 ms for crisp attack
    const transient =
      t < 0.0015
        ? params.snap * Math.sin(2 * Math.PI * params.f2 * 1.4 * t) * (1 - t / 0.0015)
        : 0;
    out[i] = Math.max(-1, Math.min(1, params.amp * env * (tone + transient)));
  }

  return out;
}
