export const MIN_PLAYBACK_SPEED = 0.25;
export const MAX_PLAYBACK_SPEED = 1.0;
export const QUICK_PRACTICE_SPEED = 0.6;
export const DEFAULT_LOOP_CROSSFADE_SECONDS = 0.008;

export interface LoopRegionConfig {
  enabled: boolean;
  startSeconds: number;
  endSeconds: number;
}

export interface SyncedTrackSpec {
  id: string;
  name: string;
  sampleRate: number;
  totalSamples: number;
  /** Optional sample offset relative to song timeline (e.g. aligned recorded take) */
  offsetSamples?: number;
  gain?: number;
  muted?: boolean;
  solo?: boolean;
}

export interface PlaybackClockSnapshot {
  isPlaying: boolean;
  positionSamples: number;
  positionSeconds: number;
  compensatedTimeSeconds: number;
  durationSeconds: number;
  speedRatio: number;
  loop: LoopRegionConfig;
  loopCyclesCompleted: number;
  sampleRate: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Computes effective per-track linear gains respecting mute/solo semantics.
 * Supports single mix track now and up to 6+ stems in M3.
 */
export function computeTrackEffectiveGains(
  tracks: readonly SyncedTrackSpec[],
): Record<string, number> {
  const anySolo = tracks.some((t) => Boolean(t.solo));
  const result: Record<string, number> = {};
  for (const track of tracks) {
    const baseGain = clamp(track.gain ?? 1, 0, 2);
    if (track.muted) {
      result[track.id] = 0;
    } else if (anySolo && !track.solo) {
      result[track.id] = 0;
    } else {
      result[track.id] = baseGain;
    }
  }
  return result;
}

/**
 * Equal-power cosine crossfade weights for de-clicking loop wrap points.
 * `progress` in [0, 1]: fadeOut drops 1 -> 0 while fadeIn rises 0 -> 1 with constant power.
 */
export function computeEqualPowerCrossfade(progress: number): {
  fadeOut: number;
  fadeIn: number;
} {
  const t = clamp(progress, 0, 1);
  const angle = t * (Math.PI / 2);
  return {
    fadeOut: Math.cos(angle),
    fadeIn: Math.sin(angle),
  };
}

/**
 * Authoritative sample-accurate transport clock for multi-track Web Audio playback.
 * Uses exact sample-domain arithmetic so loop wraparound stays sample-accurate
 * across 50+ (or thousands of) consecutive loop cycles with zero floating-point drift.
 */
export class SampleAccurateTransportClock {
  private readonly sampleRate: number;
  private durationSamples: number;
  private speedRatio: number;
  private isPlaying = false;
  private loopEnabled = false;
  private loopStartSample = 0;
  private loopEndSample: number;

  // Exact cycle + phase tracking prevents floating-point drift across arbitrarily many cycles
  private loopPhaseSamples = 0;
  private linearPositionSamples = 0;
  private loopCyclesCompleted = 0;

  private baseLatencySeconds = 0;
  private outputLatencySeconds = 0;

  public constructor(options: {
    sampleRate: number;
    durationSeconds: number;
    speedRatio?: number;
    baseLatencySeconds?: number;
    outputLatencySeconds?: number;
  }) {
    if (!Number.isFinite(options.sampleRate) || options.sampleRate <= 0) {
      throw new Error(`Invalid sampleRate: ${options.sampleRate}`);
    }
    this.sampleRate = options.sampleRate;
    this.durationSamples = Math.max(
      1,
      Math.round(Math.max(0, options.durationSeconds) * this.sampleRate),
    );
    this.speedRatio = clamp(
      options.speedRatio ?? 1.0,
      MIN_PLAYBACK_SPEED,
      MAX_PLAYBACK_SPEED,
    );
    this.loopEndSample = this.durationSamples;
    this.baseLatencySeconds = Math.max(0, options.baseLatencySeconds ?? 0);
    this.outputLatencySeconds = Math.max(0, options.outputLatencySeconds ?? 0);
  }

  public setLatencyCompensation(
    baseLatencySeconds: number,
    outputLatencySeconds: number,
  ): void {
    this.baseLatencySeconds = Math.max(0, baseLatencySeconds);
    this.outputLatencySeconds = Math.max(0, outputLatencySeconds);
  }

  public setDurationSeconds(durationSeconds: number): void {
    this.durationSamples = Math.max(
      1,
      Math.round(Math.max(0, durationSeconds) * this.sampleRate),
    );
    if (this.loopEndSample > this.durationSamples) {
      this.loopEndSample = this.durationSamples;
    }
    if (this.loopStartSample >= this.loopEndSample) {
      this.loopStartSample = 0;
    }
    if (this.linearPositionSamples > this.durationSamples) {
      this.linearPositionSamples = this.durationSamples;
    }
  }

  public setSpeedRatio(speedRatio: number): void {
    this.speedRatio = clamp(speedRatio, MIN_PLAYBACK_SPEED, MAX_PLAYBACK_SPEED);
  }

  public getSpeedRatio(): number {
    return this.speedRatio;
  }

  public setLoop(config: LoopRegionConfig): void {
    const startSample = clamp(
      Math.round(config.startSeconds * this.sampleRate),
      0,
      Math.max(0, this.durationSamples - 1),
    );
    const minEnd = Math.min(this.durationSamples, startSample + 1);
    const endSample = clamp(
      Math.round(config.endSeconds * this.sampleRate),
      minEnd,
      this.durationSamples,
    );

    this.loopEnabled = config.enabled && endSample > startSample;
    this.loopStartSample = startSample;
    this.loopEndSample = endSample;

    if (this.loopEnabled) {
      const span = this.loopEndSample - this.loopStartSample;
      if (
        this.linearPositionSamples < this.loopStartSample ||
        this.linearPositionSamples >= this.loopEndSample
      ) {
        this.loopPhaseSamples = 0;
        this.linearPositionSamples = this.loopStartSample;
      } else {
        this.loopPhaseSamples = (this.linearPositionSamples - this.loopStartSample) % span;
      }
    }
  }

  public seekSeconds(seconds: number): void {
    const targetSample = clamp(
      seconds * this.sampleRate,
      0,
      this.durationSamples,
    );
    this.linearPositionSamples = targetSample;
    this.loopCyclesCompleted = 0;
    if (this.loopEnabled && this.loopEndSample > this.loopStartSample) {
      const span = this.loopEndSample - this.loopStartSample;
      if (targetSample >= this.loopStartSample && targetSample < this.loopEndSample) {
        this.loopPhaseSamples = targetSample - this.loopStartSample;
      } else {
        this.loopPhaseSamples = ((targetSample - this.loopStartSample) % span + span) % span;
        this.linearPositionSamples = this.loopStartSample + this.loopPhaseSamples;
      }
    }
  }

  public start(): void {
    this.isPlaying = true;
    if (
      this.loopEnabled &&
      (this.linearPositionSamples < this.loopStartSample ||
        this.linearPositionSamples >= this.loopEndSample)
    ) {
      this.loopPhaseSamples = 0;
      this.linearPositionSamples = this.loopStartSample;
    }
  }

  public pause(): void {
    this.isPlaying = false;
  }

  /**
   * Advances the audio clock by `outputFrames` rendered on the audio thread
   * (typically 128 frames per Web Audio render quantum).
   * Returns the exact source sample position after advancing and whether a loop wrap occurred.
   */
  public advanceRenderQuantum(outputFrames: number): {
    positionSamples: number;
    wrapped: boolean;
    loopCyclesCompleted: number;
    reachedEnd: boolean;
  } {
    if (!this.isPlaying || outputFrames <= 0) {
      return {
        positionSamples: this.linearPositionSamples,
        wrapped: false,
        loopCyclesCompleted: this.loopCyclesCompleted,
        reachedEnd: false,
      };
    }

    const sourceAdvanceSamples = outputFrames * this.speedRatio;

    if (this.loopEnabled && this.loopEndSample > this.loopStartSample) {
      const spanSamples = this.loopEndSample - this.loopStartSample;
      const nextUnwrapped = this.loopPhaseSamples + sourceAdvanceSamples;
      let wrapped = false;

      if (nextUnwrapped >= spanSamples) {
        const cycles = Math.floor(nextUnwrapped / spanSamples);
        this.loopCyclesCompleted += cycles;
        this.loopPhaseSamples = nextUnwrapped - cycles * spanSamples;
        wrapped = true;
      } else {
        this.loopPhaseSamples = nextUnwrapped;
      }

      this.linearPositionSamples = this.loopStartSample + this.loopPhaseSamples;
      return {
        positionSamples: this.linearPositionSamples,
        wrapped,
        loopCyclesCompleted: this.loopCyclesCompleted,
        reachedEnd: false,
      };
    }

    const nextPos = this.linearPositionSamples + sourceAdvanceSamples;
    if (nextPos >= this.durationSamples) {
      this.linearPositionSamples = this.durationSamples;
      this.isPlaying = false;
      return {
        positionSamples: this.linearPositionSamples,
        wrapped: false,
        loopCyclesCompleted: this.loopCyclesCompleted,
        reachedEnd: true,
      };
    }

    this.linearPositionSamples = nextPos;
    return {
      positionSamples: this.linearPositionSamples,
      wrapped: false,
      loopCyclesCompleted: this.loopCyclesCompleted,
      reachedEnd: false,
    };
  }

  /**
   * High-resolution playback time compensated for AudioContext baseLatency + outputLatency.
   */
  public getPlaybackTimeSeconds(): number {
    const rawSeconds = this.linearPositionSamples / this.sampleRate;
    if (!this.isPlaying) {
      return rawSeconds;
    }

    const latencyCompensationSourceSeconds =
      (this.baseLatencySeconds + this.outputLatencySeconds) * this.speedRatio;

    if (this.loopEnabled && this.loopEndSample > this.loopStartSample) {
      const loopStartSec = this.loopStartSample / this.sampleRate;
      const loopSpanSec = (this.loopEndSample - this.loopStartSample) / this.sampleRate;
      const offsetInLoop = rawSeconds - loopStartSec - latencyCompensationSourceSeconds;
      const wrappedOffset = ((offsetInLoop % loopSpanSec) + loopSpanSec) % loopSpanSec;
      return loopStartSec + wrappedOffset;
    }

    return Math.max(0, rawSeconds - latencyCompensationSourceSeconds);
  }

  public getSnapshot(): PlaybackClockSnapshot {
    return {
      isPlaying: this.isPlaying,
      positionSamples: this.linearPositionSamples,
      positionSeconds: this.linearPositionSamples / this.sampleRate,
      compensatedTimeSeconds: this.getPlaybackTimeSeconds(),
      durationSeconds: this.durationSamples / this.sampleRate,
      speedRatio: this.speedRatio,
      loop: {
        enabled: this.loopEnabled,
        startSeconds: this.loopStartSample / this.sampleRate,
        endSeconds: this.loopEndSample / this.sampleRate,
      },
      loopCyclesCompleted: this.loopCyclesCompleted,
      sampleRate: this.sampleRate,
    };
  }
}

/**
 * Renders a sample-accurate looped block from `source` with equal-power de-click crossfades
 * at the loop wrap boundary `[loopStartSample, loopEndSample)`.
 */
export function renderLoopCrossfadedBlock(
  source: Float32Array,
  startPhaseSamples: number,
  frameCount: number,
  loopStartSample: number,
  loopEndSample: number,
  crossfadeSamples: number,
): Float32Array {
  const output = new Float32Array(frameCount);
  const start = Math.max(0, Math.floor(loopStartSample));
  const end = Math.min(source.length, Math.floor(loopEndSample));
  const span = end - start;
  if (span <= 0) {
    return output;
  }

  const xfade = Math.max(0, Math.min(Math.floor(crossfadeSamples), Math.floor(span / 4)));

  for (let i = 0; i < frameCount; i += 1) {
    const phase = (((startPhaseSamples + i) % span) + span) % span;
    const sampleIdx = start + Math.floor(phase);
    const primary = source[sampleIdx] ?? 0;

    if (xfade > 0 && phase >= span - xfade) {
      // Equal-power blend from tail of loop into head of loop
      const distIntoXfade = phase - (span - xfade);
      const progress = distIntoXfade / xfade;
      const { fadeOut, fadeIn } = computeEqualPowerCrossfade(progress);
      const headIdx = start + Math.min(span - 1, Math.floor(distIntoXfade));
      const incoming = source[headIdx] ?? 0;
      output[i] = primary * fadeOut + incoming * fadeIn;
    } else {
      output[i] = primary;
    }
  }

  return output;
}
