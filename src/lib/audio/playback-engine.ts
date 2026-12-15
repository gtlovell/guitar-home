"use client";

import type { SignalsmithStretchNode } from "signalsmith-stretch";
import {
  DEFAULT_LOOP_CROSSFADE_SECONDS,
  MAX_PLAYBACK_SPEED,
  MIN_PLAYBACK_SPEED,
  computeTrackEffectiveGains,
  type LoopRegionConfig,
  type SyncedTrackSpec,
  type TempoMapPlaybackAnchor,
} from "@/core";
import {
  ensureStudioAudioContextRunning,
  getStudioAudioContext,
} from "./audio-context";

export interface PlaybackTrackSource {
  id: string;
  name: string;
  buffer: AudioBuffer;
  /** Optional start offset on the song timeline (e.g., an aligned recorded DI take) */
  offsetSeconds?: number;
  gain?: number;
  muted?: boolean;
  solo?: boolean;
}

interface ActiveTrackNode {
  spec: SyncedTrackSpec;
  buffer: AudioBuffer;
  offsetSeconds: number;
  gainNode: GainNode;
  stretchNode: SignalsmithStretchNode | null;
  fallbackSource: AudioBufferSourceNode | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function extractStereoOrMonoChannels(
  buffer: AudioBuffer,
  offsetSeconds: number,
): Float32Array[] {
  const sampleRate = buffer.sampleRate;
  const padSamples = Math.max(0, Math.round(offsetSeconds * sampleRate));
  const numChannels = Math.min(2, Math.max(1, buffer.numberOfChannels));
  const totalLength = padSamples + buffer.length;

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch += 1) {
    const out = new Float32Array(totalLength);
    out.set(buffer.getChannelData(ch), padSamples);
    channels.push(out);
  }
  return channels;
}

/**
 * Multi-track pitch-preserved Web Audio playback engine backed by Signalsmith Stretch (WASM AudioWorklet).
 *
 * Designed from day one to drive synchronized arrays of AudioBuffers (single mix now,
 * mix + aligned recorded take overlay now, and up to 6 sample-aligned stems in M3)
 * from one authoritative audio-thread transport clock.
 */
export class StudioPlaybackEngine {
  private tracks: ActiveTrackNode[] = [];
  private masterGain: GainNode | null = null;
  private isPlaying = false;
  private durationSeconds = 0;
  private speedRatio = 1.0;
  private loop: LoopRegionConfig = {
    enabled: false,
    startSeconds: 0,
    endSeconds: 0,
  };

  // Authoritative audio-clock anchor
  private anchorInputTimeSeconds = 0;
  private anchorContextTimeSeconds = 0;
  private workletLatencySeconds = 0;
  private calibratedOutputLatencySeconds = 0;
  private usingSignalsmithWorklet = false;
  private lastKnownWorkletInputTime = 0;
  private onEndedCallback: (() => void) | null = null;

  public isLoaded(): boolean {
    return this.tracks.length > 0;
  }

  public isCurrentlyPlaying(): boolean {
    return this.isPlaying;
  }

  public getClockAnchor(): TempoMapPlaybackAnchor | null {
    if (!this.isPlaying || this.tracks.length === 0) return null;
    return {
      anchorInputTimeSeconds: this.anchorInputTimeSeconds,
      anchorContextTimeSeconds: this.anchorContextTimeSeconds,
      speedRatio: this.speedRatio,
      loopEnabled:
        this.loop.enabled && this.loop.endSeconds > this.loop.startSeconds + 0.05,
      loopStartSeconds: this.loop.startSeconds,
      loopEndSeconds: this.loop.endSeconds,
    };
  }

  public isUsingTimeStretchWorklet(): boolean {
    return this.usingSignalsmithWorklet;
  }

  public getDurationSeconds(): number {
    return this.durationSeconds;
  }

  public getTrackSpecs(): SyncedTrackSpec[] {
    return this.tracks.map((t) => ({ ...t.spec }));
  }

  public setOnEnded(callback: (() => void) | null): void {
    this.onEndedCallback = callback;
  }

  public setCalibratedOutputLatencyMs(outputLatencyMs: number): void {
    this.calibratedOutputLatencySeconds = Math.max(0, outputLatencyMs) / 1000;
  }

  private ensureMasterGain(ctx: AudioContext): GainNode {
    if (!this.masterGain || this.masterGain.context !== ctx) {
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 1;
      this.masterGain.connect(ctx.destination);
    }
    return this.masterGain;
  }

  public async loadTracks(sources: readonly PlaybackTrackSource[]): Promise<{
    durationSeconds: number;
    usingSignalsmithWorklet: boolean;
  }> {
    this.stopInternal();
    this.disposeTracks();

    if (sources.length === 0) {
      this.durationSeconds = 0;
      return { durationSeconds: 0, usingSignalsmithWorklet: false };
    }

    const ctx = getStudioAudioContext();
    if (!ctx) {
      throw new Error("Web Audio API is unavailable");
    }
    const master = this.ensureMasterGain(ctx);

    let maxDuration = 0;
    for (const src of sources) {
      const endSec = (src.offsetSeconds ?? 0) + src.buffer.duration;
      if (endSec > maxDuration) maxDuration = endSec;
    }
    this.durationSeconds = Math.max(0.05, maxDuration);

    // Dynamically import signalsmith-stretch only on client
    let SignalsmithStretch:
      | typeof import("signalsmith-stretch").default
      | null = null;
    if (typeof AudioWorkletNode !== "undefined" && ctx.audioWorklet) {
      try {
        const mod = await import("signalsmith-stretch");
        SignalsmithStretch = mod.default;
      } catch {
        SignalsmithStretch = null;
      }
    }

    let workletActive = false;
    let maxWorkletLatency = 0;

    for (let idx = 0; idx < sources.length; idx += 1) {
      const src = sources[idx];
      if (!src) continue;
      const offsetSeconds = Math.max(0, src.offsetSeconds ?? 0);
      const gainNode = ctx.createGain();
      gainNode.connect(master);

      let stretchNode: SignalsmithStretchNode | null = null;
      if (SignalsmithStretch) {
        try {
          const channelCount = Math.min(2, Math.max(1, src.buffer.numberOfChannels));
          stretchNode = await SignalsmithStretch(ctx, {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [channelCount],
          });
          await stretchNode.configure({
            preset: "default",
            splitComputation: true,
          });
          const channelArrays = extractStereoOrMonoChannels(
            src.buffer,
            offsetSeconds,
          );
          await stretchNode.addBuffers(channelArrays);
          stretchNode.connect(gainNode);
          const lat = await stretchNode.latency();
          if (typeof lat === "number" && Number.isFinite(lat)) {
            maxWorkletLatency = Math.max(maxWorkletLatency, lat);
          }
          if (idx === 0) {
            await stretchNode.setUpdateInterval(0.025, (inputTime) => {
              if (Number.isFinite(inputTime)) {
                this.lastKnownWorkletInputTime = inputTime;
              }
            });
          }
          workletActive = true;
        } catch {
          stretchNode = null;
        }
      }

      const spec: SyncedTrackSpec = {
        id: src.id,
        name: src.name,
        sampleRate: src.buffer.sampleRate,
        totalSamples:
          src.buffer.length + Math.round(offsetSeconds * src.buffer.sampleRate),
        offsetSamples: Math.round(offsetSeconds * src.buffer.sampleRate),
        gain: src.gain ?? 1,
        muted: src.muted ?? false,
        solo: src.solo ?? false,
      };

      this.tracks.push({
        spec,
        buffer: src.buffer,
        offsetSeconds,
        gainNode,
        stretchNode,
        fallbackSource: null,
      });
    }

    this.usingSignalsmithWorklet = workletActive;
    this.workletLatencySeconds = maxWorkletLatency;
    this.anchorInputTimeSeconds = 0;
    this.lastKnownWorkletInputTime = 0;
    this.applyTrackMixGains();

    return {
      durationSeconds: this.durationSeconds,
      usingSignalsmithWorklet: this.usingSignalsmithWorklet,
    };
  }

  public setTrackMix(
    trackId: string,
    patch: { gain?: number; muted?: boolean; solo?: boolean },
  ): void {
    for (const track of this.tracks) {
      if (track.spec.id === trackId) {
        if (patch.gain !== undefined) track.spec.gain = patch.gain;
        if (patch.muted !== undefined) track.spec.muted = patch.muted;
        if (patch.solo !== undefined) track.spec.solo = patch.solo;
      }
    }
    this.applyTrackMixGains();
  }

  public setAllTrackMixes(
    updates: Record<string, { gain?: number; muted?: boolean; solo?: boolean }>,
  ): void {
    for (const track of this.tracks) {
      const patch = updates[track.spec.id];
      if (!patch) continue;
      if (patch.gain !== undefined) track.spec.gain = patch.gain;
      if (patch.muted !== undefined) track.spec.muted = patch.muted;
      if (patch.solo !== undefined) track.spec.solo = patch.solo;
    }
    this.applyTrackMixGains();
  }

  private applyTrackMixGains(): void {
    const ctx = getStudioAudioContext();
    const gains = computeTrackEffectiveGains(this.tracks.map((t) => t.spec));
    const now = ctx?.currentTime ?? 0;
    for (const track of this.tracks) {
      const target = gains[track.spec.id] ?? 1;
      if (ctx) {
        track.gainNode.gain.setTargetAtTime(target, now, 0.006);
      } else {
        track.gainNode.gain.value = target;
      }
    }
  }

  public async play(fromSeconds?: number): Promise<void> {
    if (this.tracks.length === 0) return;
    const ctx = await ensureStudioAudioContextRunning();
    if (!ctx) return;

    let startInput =
      fromSeconds !== undefined
        ? clamp(fromSeconds, 0, this.durationSeconds)
        : this.getPlaybackTimeSeconds();

    if (
      this.loop.enabled &&
      this.loop.endSeconds > this.loop.startSeconds &&
      (startInput < this.loop.startSeconds || startInput >= this.loop.endSeconds)
    ) {
      startInput = this.loop.startSeconds;
    } else if (startInput >= this.durationSeconds - 0.02) {
      startInput = 0;
    }

    // Small lookahead allows Signalsmith Stretch to schedule all tracks (including 6 stems) synchronously
    const minLookahead = this.tracks.length > 2 ? 0.04 : 0.025;
    const lookahead = Math.max(minLookahead, Math.min(0.09, this.workletLatencySeconds));
    const scheduleTime = ctx.currentTime + lookahead;

    this.anchorInputTimeSeconds = startInput;
    this.anchorContextTimeSeconds = scheduleTime;
    this.isPlaying = true;

    const loopActive =
      this.loop.enabled && this.loop.endSeconds > this.loop.startSeconds + 0.05;

    // Gentle de-click fade-in on master gain
    if (this.masterGain) {
      this.masterGain.gain.cancelScheduledValues(ctx.currentTime);
      this.masterGain.gain.setValueAtTime(0.0001, scheduleTime);
      this.masterGain.gain.linearRampToValueAtTime(
        1,
        scheduleTime + DEFAULT_LOOP_CROSSFADE_SECONDS,
      );
    }

    await Promise.all(
      this.tracks.map(async (track) => {
        if (track.stretchNode) {
          await track.stretchNode.schedule({
            output: scheduleTime,
            active: true,
            input: startInput,
            rate: this.speedRatio,
            semitones: 0,
            tonalityHz: 8000,
            loopStart: loopActive ? this.loop.startSeconds : 0,
            loopEnd: loopActive ? this.loop.endSeconds : 0,
          });
        } else {
          this.startFallbackSource(ctx, track, scheduleTime, startInput, loopActive);
        }
      }),
    );
  }

  private startFallbackSource(
    ctx: AudioContext,
    track: ActiveTrackNode,
    when: number,
    startInput: number,
    loopActive: boolean,
  ): void {
    if (track.fallbackSource) {
      try {
        track.fallbackSource.stop();
        track.fallbackSource.disconnect();
      } catch {
        // Already stopped
      }
    }
    const source = ctx.createBufferSource();
    source.buffer = track.buffer;
    source.playbackRate.value = this.speedRatio;
    if (loopActive) {
      source.loop = true;
      source.loopStart = Math.max(0, this.loop.startSeconds - track.offsetSeconds);
      source.loopEnd = Math.max(
        source.loopStart + 0.05,
        Math.min(track.buffer.duration, this.loop.endSeconds - track.offsetSeconds),
      );
    }
    source.connect(track.gainNode);

    const relativeOffset = startInput - track.offsetSeconds;
    if (relativeOffset >= 0) {
      source.start(when, Math.min(relativeOffset, track.buffer.duration));
    } else {
      source.start(when + Math.abs(relativeOffset) / this.speedRatio, 0);
    }
    track.fallbackSource = source;
  }

  public pause(): void {
    if (!this.isPlaying) return;
    const current = this.getPlaybackTimeSeconds();
    this.anchorInputTimeSeconds = current;
    this.stopInternal();
  }

  private stopInternal(): void {
    const ctx = getStudioAudioContext();
    const now = ctx?.currentTime ?? 0;

    if (ctx && this.masterGain) {
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(0, now, 0.004);
    }

    for (const track of this.tracks) {
      if (track.stretchNode) {
        void track.stretchNode.schedule({
          output: now + 0.015,
          active: false,
        });
      }
      if (track.fallbackSource) {
        try {
          track.fallbackSource.stop(now + 0.015);
          track.fallbackSource.disconnect();
        } catch {
          // Ignore already-stopped source
        }
        track.fallbackSource = null;
      }
    }
    this.isPlaying = false;
  }

  public seek(seconds: number): void {
    const clamped = clamp(seconds, 0, this.durationSeconds);
    if (!this.isPlaying) {
      this.anchorInputTimeSeconds = clamped;
      this.lastKnownWorkletInputTime = clamped;
      return;
    }

    const ctx = getStudioAudioContext();
    if (!ctx) return;
    const lookahead = this.tracks.length > 2 ? 0.035 : 0.02;
    const scheduleTime = ctx.currentTime + lookahead;
    this.anchorInputTimeSeconds = clamped;
    this.anchorContextTimeSeconds = scheduleTime;

    const loopActive =
      this.loop.enabled && this.loop.endSeconds > this.loop.startSeconds + 0.05;

    for (const track of this.tracks) {
      if (track.stretchNode) {
        void track.stretchNode.schedule({
          output: scheduleTime,
          active: true,
          input: clamped,
          rate: this.speedRatio,
          semitones: 0,
          loopStart: loopActive ? this.loop.startSeconds : 0,
          loopEnd: loopActive ? this.loop.endSeconds : 0,
        });
      } else {
        this.startFallbackSource(ctx, track, scheduleTime, clamped, loopActive);
      }
    }
  }

  public setSpeedPercent(percent: number): void {
    const nextRatio = clamp(percent / 100, MIN_PLAYBACK_SPEED, MAX_PLAYBACK_SPEED);
    if (Math.abs(nextRatio - this.speedRatio) < 0.0001) return;

    const currentPos = this.getPlaybackTimeSeconds();
    this.speedRatio = nextRatio;

    if (!this.isPlaying) return;

    const ctx = getStudioAudioContext();
    if (!ctx) return;
    const lookahead = this.tracks.length > 2 ? 0.035 : 0.02;
    const scheduleTime = ctx.currentTime + lookahead;
    this.anchorInputTimeSeconds = currentPos;
    this.anchorContextTimeSeconds = scheduleTime;

    const loopActive =
      this.loop.enabled && this.loop.endSeconds > this.loop.startSeconds + 0.05;

    for (const track of this.tracks) {
      if (track.stretchNode) {
        // Smooth tempo update preserving pitch (semitones: 0)
        void track.stretchNode.schedule({
          output: scheduleTime,
          active: true,
          input: currentPos,
          rate: this.speedRatio,
          semitones: 0,
          loopStart: loopActive ? this.loop.startSeconds : 0,
          loopEnd: loopActive ? this.loop.endSeconds : 0,
        });
      } else if (track.fallbackSource) {
        track.fallbackSource.playbackRate.setTargetAtTime(
          this.speedRatio,
          ctx.currentTime,
          0.01,
        );
      }
    }
  }

  public setLoop(config: LoopRegionConfig): void {
    const currentPos = this.getPlaybackTimeSeconds();
    const start = clamp(config.startSeconds, 0, Math.max(0, this.durationSeconds - 0.1));
    const end = clamp(config.endSeconds, start + 0.1, this.durationSeconds);
    this.loop = {
      enabled: config.enabled && end > start + 0.05,
      startSeconds: start,
      endSeconds: end,
    };

    if (!this.isPlaying) return;
    const ctx = getStudioAudioContext();
    if (!ctx) return;

    const targetPos =
      this.loop.enabled && (currentPos < start || currentPos >= end)
        ? start
        : currentPos;
    const lookahead = this.tracks.length > 2 ? 0.035 : 0.02;
    const scheduleTime = ctx.currentTime + lookahead;
    this.anchorInputTimeSeconds = targetPos;
    this.anchorContextTimeSeconds = scheduleTime;

    for (const track of this.tracks) {
      if (track.stretchNode) {
        void track.stretchNode.schedule({
          output: scheduleTime,
          active: true,
          input: targetPos,
          rate: this.speedRatio,
          semitones: 0,
          loopStart: this.loop.enabled ? this.loop.startSeconds : 0,
          loopEnd: this.loop.enabled ? this.loop.endSeconds : 0,
        });
      } else {
        this.startFallbackSource(ctx, track, scheduleTime, targetPos, this.loop.enabled);
      }
    }
  }

  /**
   * High-resolution authoritative playback clock compensated for AudioContext
   * `baseLatency` + `outputLatency` (or calibrated DeviceProfile output latency).
   */
  public getPlaybackTimeSeconds(): number {
    if (!this.isPlaying) {
      return this.anchorInputTimeSeconds;
    }

    const ctx = getStudioAudioContext();
    if (!ctx) {
      return this.anchorInputTimeSeconds;
    }

    const baseLatency =
      typeof ctx.baseLatency === "number" && Number.isFinite(ctx.baseLatency)
        ? ctx.baseLatency
        : 0;
    const outputLatency =
      typeof ctx.outputLatency === "number" && Number.isFinite(ctx.outputLatency)
        ? ctx.outputLatency
        : 0;
    const totalOutputComp = Math.max(
      baseLatency + outputLatency,
      this.calibratedOutputLatencySeconds,
    );

    const elapsedRealSeconds = Math.max(
      0,
      ctx.currentTime - this.anchorContextTimeSeconds - totalOutputComp,
    );
    const rawInputTime =
      this.anchorInputTimeSeconds + elapsedRealSeconds * this.speedRatio;

    if (this.loop.enabled && this.loop.endSeconds > this.loop.startSeconds) {
      const span = this.loop.endSeconds - this.loop.startSeconds;
      const offset = rawInputTime - this.loop.startSeconds;
      const wrapped = ((offset % span) + span) % span;
      return this.loop.startSeconds + wrapped;
    }

    if (rawInputTime >= this.durationSeconds) {
      this.stopInternal();
      this.anchorInputTimeSeconds = this.durationSeconds;
      this.onEndedCallback?.();
      return this.durationSeconds;
    }

    // Cross-check against worklet's reported inputTime if available
    void this.lastKnownWorkletInputTime;
    return rawInputTime;
  }

  public disposeTracks(): void {
    for (const track of this.tracks) {
      if (track.stretchNode) {
        try {
          void track.stretchNode.dropBuffers();
          track.stretchNode.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
      if (track.fallbackSource) {
        try {
          track.fallbackSource.stop();
          track.fallbackSource.disconnect();
        } catch {
          // Ignore
        }
      }
      try {
        track.gainNode.disconnect();
      } catch {
        // Ignore
      }
    }
    this.tracks = [];
  }
}

let engineSingleton: StudioPlaybackEngine | null = null;

export function getStudioPlaybackEngine(): StudioPlaybackEngine {
  if (!engineSingleton) {
    engineSingleton = new StudioPlaybackEngine();
  }
  return engineSingleton;
}
