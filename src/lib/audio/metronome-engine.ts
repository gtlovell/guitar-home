"use client";

import {
  computeTempoMapBeatsFingerprint,
  createDefaultMetronomeConfig,
  scheduleStandaloneMetronomeWindow,
  scheduleTempoMapMetronomeWindow,
  synthesizeClickWaveform,
  type ClickAccentLevel,
  type MetronomeConfig,
  type ScheduledClickEvent,
  type TempoMap,
} from "@/core";
import {
  ensureStudioAudioContextRunning,
  getStudioAudioContext,
} from "./audio-context";
import { getStudioPlaybackEngine } from "./playback-engine";

export interface MetronomeVisualTick {
  bar: number;
  beat: number;
  subdivisionIndex: number;
  level: ClickAccentLevel;
  isCountIn: boolean;
  isGapMuted: boolean;
  syncedToTempoMap: boolean;
  localBpm?: number;
  effectiveBpm?: number;
}

type VisualTickListener = (tick: MetronomeVisualTick) => void;

const LOOKAHEAD_INTERVAL_MS = 25;
const SCHEDULE_AHEAD_SECONDS = 0.12;

/**
 * Sample-accurate Web Audio lookahead metronome engine.
 *
 * - Synthesizes crisp, zero-latency woodblock/tick AudioBuffers directly in memory.
 * - Supports quarter, 8th, 16th, triplet, and shuffle subdivisions, configurable bar
 *   accents, count-in bars, and gap-click (M bars audible, N bars silent).
 * - Automatically locks to a song's TempoMap via StudioPlaybackEngine's authoritative
 *   AudioContext clock anchor when song playback is active, scaling seamlessly across
 *   25%–100% speed changes and A/B loops.
 */
export class StudioMetronomeEngine {
  private config: MetronomeConfig = createDefaultMetronomeConfig();
  private tempoMap: TempoMap | null = null;
  private isRunning = false;
  private timerId: ReturnType<typeof setInterval> | null = null;

  private masterGain: GainNode | null = null;
  private clickBuffers: Record<
    Exclude<ClickAccentLevel, "silent">,
    AudioBuffer
  > | null = null;
  private bufferContext: AudioContext | null = null;

  // Scheduler cursors
  private standaloneOriginAudioTime = 0;
  private nextWindowStartAudio = 0;
  private lastAnchorSignature: string | null = null;
  private scheduledEventKeys = new Set<string>();
  private visualTimers = new Set<ReturnType<typeof setTimeout>>();
  private listeners = new Set<VisualTickListener>();

  public subscribeVisualTick(listener: VisualTickListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getConfig(): MetronomeConfig {
    return {
      ...this.config,
      timeSignature: [...this.config.timeSignature] as [number, number],
      accentPattern: [...this.config.accentPattern],
    };
  }

  public setConfig(patch: Partial<MetronomeConfig>): void {
    const prevBpm = this.config.bpm;
    this.config = {
      ...this.config,
      ...patch,
      timeSignature: patch.timeSignature
        ? ([patch.timeSignature[0], patch.timeSignature[1]] as [number, number])
        : this.config.timeSignature,
      accentPattern: patch.accentPattern
        ? [...patch.accentPattern]
        : this.config.accentPattern,
    };

    // Update volume smoothly on the audio thread
    const ctx = getStudioAudioContext();
    if (ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(
        Math.max(0, Math.min(1, this.config.volume)),
        ctx.currentTime,
        0.008,
      );
    }

    // If BPM changed while running in standalone mode, re-anchor smoothly without dropping a beat
    if (
      this.isRunning &&
      ctx &&
      patch.bpm !== undefined &&
      Math.abs(patch.bpm - prevBpm) > 0.01
    ) {
      const playback = getStudioPlaybackEngine();
      const syncedActive =
        this.config.syncToTempoMap &&
        this.tempoMap !== null &&
        this.tempoMap.beats_json.length > 0 &&
        playback.isCurrentlyPlaying();
      if (!syncedActive) {
        const now = ctx.currentTime;
        const oldBeatDur = 60 / Math.max(30, prevBpm);
        const newBeatDur = 60 / Math.max(30, this.config.bpm);
        const elapsedBeats = Math.max(
          0,
          (now - this.standaloneOriginAudioTime) / oldBeatDur,
        );
        this.standaloneOriginAudioTime = now - elapsedBeats * newBeatDur;
        this.nextWindowStartAudio = Math.max(now, this.nextWindowStartAudio);
      }
    }
  }

  public setTempoMap(tempoMap: TempoMap | null): void {
    this.tempoMap = tempoMap;
    this.lastAnchorSignature = null;
  }

  public isActive(): boolean {
    return this.isRunning;
  }

  private ensureAudioResources(ctx: AudioContext): void {
    if (!this.masterGain || this.masterGain.context !== ctx) {
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = Math.max(0, Math.min(1, this.config.volume));
      this.masterGain.connect(ctx.destination);
    }

    if (!this.clickBuffers || this.bufferContext !== ctx) {
      const sr = ctx.sampleRate;
      const makeBuf = (kind: Exclude<ClickAccentLevel, "silent">) => {
        const pcm = synthesizeClickWaveform(kind, sr);
        const buf = ctx.createBuffer(1, pcm.length, sr);
        buf.getChannelData(0).set(pcm);
        return buf;
      };
      this.clickBuffers = {
        accent: makeBuf("accent"),
        beat: makeBuf("beat"),
        subdivision: makeBuf("subdivision"),
        countin: makeBuf("countin"),
      };
      this.bufferContext = ctx;
    }
  }

  public async start(): Promise<void> {
    if (this.isRunning) return;
    const ctx = await ensureStudioAudioContextRunning();
    if (!ctx) return;

    this.ensureAudioResources(ctx);
    this.isRunning = true;
    this.standaloneOriginAudioTime = ctx.currentTime + 0.03;
    this.nextWindowStartAudio = ctx.currentTime;
    this.lastAnchorSignature = null;
    this.scheduledEventKeys.clear();

    // Schedule first lookahead slice immediately, then tick every 25 ms
    this.schedulerTick();
    this.timerId = setInterval(() => this.schedulerTick(), LOOKAHEAD_INTERVAL_MS);
  }

  public stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    if (this.timerId !== null) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    for (const handle of this.visualTimers) {
      clearTimeout(handle);
    }
    this.visualTimers.clear();
    this.scheduledEventKeys.clear();
    this.lastAnchorSignature = null;
  }

  private schedulerTick(): void {
    if (!this.isRunning) return;
    const ctx = getStudioAudioContext();
    if (!ctx || ctx.state !== "running") return;

    this.ensureAudioResources(ctx);
    const now = ctx.currentTime;
    const windowEnd = now + SCHEDULE_AHEAD_SECONDS;

    const playback = getStudioPlaybackEngine();
    const anchor = playback.getClockAnchor();
    const useTempoMap =
      this.config.syncToTempoMap &&
      this.tempoMap !== null &&
      this.tempoMap.beats_json.length > 0 &&
      anchor !== null;

    let events: ScheduledClickEvent[];

    if (useTempoMap && anchor && this.tempoMap) {
      const beatsFp = computeTempoMapBeatsFingerprint(this.tempoMap.beats_json);
      const sig = `${this.tempoMap.id}:${beatsFp}:${anchor.anchorContextTimeSeconds.toFixed(4)}:${anchor.anchorInputTimeSeconds.toFixed(4)}:${anchor.speedRatio.toFixed(4)}:${anchor.loopEnabled}:${anchor.loopStartSeconds.toFixed(3)}:${anchor.loopEndSeconds.toFixed(3)}`;
      if (sig !== this.lastAnchorSignature) {
        this.lastAnchorSignature = sig;
        this.nextWindowStartAudio = Math.max(now, anchor.anchorContextTimeSeconds);
        this.scheduledEventKeys.clear();
      }
      const winStart = Math.max(now, this.nextWindowStartAudio);
      if (windowEnd <= winStart) return;

      events = scheduleTempoMapMetronomeWindow({
        beats: this.tempoMap.beats_json,
        fallbackBpm: this.tempoMap.bpm_estimate,
        anchor,
        windowStartAudio: winStart,
        windowEndAudio: windowEnd,
        config: this.config,
      });
      this.nextWindowStartAudio = windowEnd;
    } else {
      if (this.lastAnchorSignature !== null) {
        // Transitioned from TempoMap sync to standalone mode
        this.lastAnchorSignature = null;
        this.standaloneOriginAudioTime = now + 0.025;
        this.nextWindowStartAudio = now;
        this.scheduledEventKeys.clear();
      }
      const winStart = Math.max(now, this.nextWindowStartAudio);
      if (windowEnd <= winStart) return;

      events = scheduleStandaloneMetronomeWindow({
        originAudioTime: this.standaloneOriginAudioTime,
        windowStartAudio: winStart,
        windowEndAudio: windowEnd,
        config: this.config,
      });
      this.nextWindowStartAudio = windowEnd;
    }

    // Schedule each event precisely on the Web Audio clock
    for (const ev of events) {
      const key = `${Math.round(ev.audioTimeSeconds * 1000)}:${ev.bar}:${ev.beat}:${ev.subdivisionIndex}`;
      if (this.scheduledEventKeys.has(key)) continue;
      this.scheduledEventKeys.add(key);

      if (ev.level !== "silent" && this.clickBuffers && this.masterGain) {
        const buffer = this.clickBuffers[ev.level];
        if (buffer) {
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(this.masterGain);
          source.start(Math.max(now, ev.audioTimeSeconds));
        }
      }

      // Schedule synchronized UI beat LED / bar update
      if (ev.subdivisionIndex === 0) {
        const delayMs = Math.max(0, (ev.audioTimeSeconds - now) * 1000);
        const handle = setTimeout(() => {
          this.visualTimers.delete(handle);
          if (!this.isRunning) return;
          for (const listener of this.listeners) {
            listener({
              bar: ev.bar,
              beat: ev.beat,
              subdivisionIndex: ev.subdivisionIndex,
              level: ev.level,
              isCountIn: ev.isCountIn,
              isGapMuted: ev.isGapMuted,
              syncedToTempoMap: useTempoMap,
              localBpm: ev.localBpm,
              effectiveBpm: ev.effectiveBpm,
            });
          }
        }, delayMs);
        this.visualTimers.add(handle);
      }
    }

    // Keep deduplication cache bounded
    if (this.scheduledEventKeys.size > 256) {
      this.scheduledEventKeys.clear();
    }
  }
}

let metronomeSingleton: StudioMetronomeEngine | null = null;

export function getStudioMetronomeEngine(): StudioMetronomeEngine {
  if (!metronomeSingleton) {
    metronomeSingleton = new StudioMetronomeEngine();
  }
  return metronomeSingleton;
}
