"use client";

import {
  DEFAULT_BACKING_MIX,
  GM_DRUM_NOTES,
  scheduleBackingWindow,
  type BackingArrangement,
  type BackingChannel,
  type BackingChannelMix,
  type ScheduledBackingEvent,
} from "@/core";
import {
  ensureStudioAudioContextRunning,
  getStudioAudioContext,
} from "./audio-context";

const LOOKAHEAD_INTERVAL_MS = 25;
const SCHEDULE_AHEAD_REAL_SEC = 0.12;

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Built-in browser Web Audio multi-instrument MIDI backing engine (M7: LOV-274).
 *
 * - Plays groove-matched drums, electric bass, Rhodes electric piano keys, and
 *   generated guitar phrase demo preview completely offline with zero CDN dependencies.
 * - Independent GainNode channels allow muting/soloing or adjusting levels for
 *   drums, bass, keys, and guitar demo preview in real time.
 * - Locks cleanly to the global transport playhead (`currentTime`, `speed` 25%–100%,
 *   and A/B loop bounds) so tempo scaling stays in exact sync with alphaTab & fretboard.
 */
export class StudioBackingEngine {
  private arrangement: BackingArrangement | null = null;
  private mix: BackingChannelMix = {
    drums: { ...DEFAULT_BACKING_MIX.drums },
    bass: { ...DEFAULT_BACKING_MIX.bass },
    keys: { ...DEFAULT_BACKING_MIX.keys },
    guitar: { ...DEFAULT_BACKING_MIX.guitar },
  };

  private isRunning = false;
  private timerId: ReturnType<typeof setInterval> | null = null;
  private channelGains: Record<BackingChannel, GainNode> | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private boundCtx: AudioContext | null = null;

  private lastScheduledTrackSec = 0;
  private scheduledKeys = new Set<string>();

  private transportReader: (() => {
    isPlaying: boolean;
    currentTime: number;
    speed: number;
    loopEnabled: boolean;
    loopStart: number;
    loopEnd: number;
  }) | null = null;

  public setTransportReader(
    reader: () => {
      isPlaying: boolean;
      currentTime: number;
      speed: number;
      loopEnabled: boolean;
      loopStart: number;
      loopEnd: number;
    },
  ): void {
    this.transportReader = reader;
  }

  public setArrangement(arrangement: BackingArrangement | null): void {
    this.arrangement = arrangement;
    this.scheduledKeys.clear();
    if (this.transportReader) {
      this.lastScheduledTrackSec = this.transportReader().currentTime;
    }
  }

  public getMix(): BackingChannelMix {
    return {
      drums: { ...this.mix.drums },
      bass: { ...this.mix.bass },
      keys: { ...this.mix.keys },
      guitar: { ...this.mix.guitar },
    };
  }

  public setMix(next: BackingChannelMix): void {
    this.mix = {
      drums: { ...next.drums },
      bass: { ...next.bass },
      keys: { ...next.keys },
      guitar: { ...next.guitar },
    };
    this.applyChannelGains();
  }

  public setChannelState(
    channel: BackingChannel,
    patch: Partial<{ muted: boolean; volume: number }>,
  ): void {
    this.mix[channel] = {
      muted: patch.muted ?? this.mix[channel].muted,
      volume:
        patch.volume !== undefined
          ? Math.max(0, Math.min(1, patch.volume))
          : this.mix[channel].volume,
    };
    this.applyChannelGains();
  }

  public notifySeek(trackTimeSec: number): void {
    this.lastScheduledTrackSec = Math.max(0, trackTimeSec);
    this.scheduledKeys.clear();
  }

  public async start(): Promise<void> {
    if (this.isRunning) return;
    const ctx = await ensureStudioAudioContextRunning();
    if (!ctx) return;

    this.ensureAudioGraph(ctx);
    this.isRunning = true;
    this.scheduledKeys.clear();
    this.lastScheduledTrackSec = this.transportReader
      ? this.transportReader().currentTime
      : 0;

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
    this.scheduledKeys.clear();
  }

  private ensureAudioGraph(ctx: AudioContext): void {
    if (this.boundCtx === ctx && this.channelGains && this.masterGain) {
      return;
    }

    const master = ctx.createGain();
    master.gain.value = 0.85;
    master.connect(ctx.destination);

    const makeChannelGain = (): GainNode => {
      const g = ctx.createGain();
      g.connect(master);
      return g;
    };

    this.masterGain = master;
    this.channelGains = {
      drums: makeChannelGain(),
      bass: makeChannelGain(),
      keys: makeChannelGain(),
      guitar: makeChannelGain(),
    };

    // Synthesize reusable white-noise buffer for snare & hi-hat/ride percussion
    const len = Math.floor(ctx.sampleRate * 0.5);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
    this.boundCtx = ctx;
    this.applyChannelGains();
  }

  private applyChannelGains(): void {
    const ctx = getStudioAudioContext();
    if (!ctx || !this.channelGains) return;
    const now = ctx.currentTime;
    (["drums", "bass", "keys", "guitar"] as const).forEach((ch) => {
      const cfg = this.mix[ch];
      const target = cfg.muted ? 0 : Math.max(0, Math.min(1, cfg.volume));
      this.channelGains![ch].gain.setTargetAtTime(target, now, 0.012);
    });
  }

  private schedulerTick(): void {
    if (!this.isRunning || !this.arrangement || !this.transportReader) return;
    const ctx = getStudioAudioContext();
    if (!ctx || ctx.state !== "running") return;

    const transport = this.transportReader();
    if (!transport.isPlaying) return;

    this.ensureAudioGraph(ctx);

    const speedRatio = Math.max(0.25, Math.min(1.0, transport.speed / 100));
    const currentTrackSec = transport.currentTime;
    const lookaheadTrackSec = SCHEDULE_AHEAD_REAL_SEC * speedRatio;

    // Detect external jump/wrap and reset scheduling cursor cleanly
    const delta = currentTrackSec - this.lastScheduledTrackSec;
    if (delta < -0.15 || delta > lookaheadTrackSec * 2.5) {
      this.lastScheduledTrackSec = currentTrackSec;
      this.scheduledKeys.clear();
    }

    const windowStartSec = Math.max(currentTrackSec, this.lastScheduledTrackSec);
    const windowEndSec = currentTrackSec + lookaheadTrackSec;
    if (windowEndSec <= windowStartSec + 1e-4) return;

    const events = scheduleBackingWindow({
      arrangement: this.arrangement,
      windowStartSec,
      windowEndSec,
      speedPercent: transport.speed,
      loopEnabled: transport.loopEnabled,
      loopStartSec: transport.loopStart,
      loopEndSec: transport.loopEnd,
    });

    const now = ctx.currentTime;
    const windowLeadRealSec = Math.max(
      0,
      (windowStartSec - currentTrackSec) / speedRatio,
    );

    for (const ev of events) {
      const key = `${ev.cycleIndex}:${ev.id}:${Math.round(ev.scheduledBeat * 100)}`;
      if (this.scheduledKeys.has(key)) continue;
      this.scheduledKeys.add(key);

      const audioTime = now + windowLeadRealSec + ev.offsetInWindowSec;
      this.triggerEvent(ctx, ev, audioTime);
    }

    this.lastScheduledTrackSec = windowEndSec;
    if (this.scheduledKeys.size > 512) {
      this.scheduledKeys.clear();
    }
  }

  private triggerEvent(
    ctx: AudioContext,
    ev: ScheduledBackingEvent,
    startTime: number,
  ): void {
    if (!this.channelGains) return;
    if (this.mix[ev.channel].muted || this.mix[ev.channel].volume <= 0.001) {
      return;
    }

    const dest = this.channelGains[ev.channel];
    switch (ev.channel) {
      case "drums":
        this.synthDrum(ctx, dest, ev.midiPitch, startTime, ev.velocity);
        break;
      case "bass":
        this.synthBass(ctx, dest, ev.midiPitch, startTime, ev.durationSec, ev.velocity);
        break;
      case "keys":
        this.synthRhodesKeys(ctx, dest, ev.midiPitch, startTime, ev.durationSec, ev.velocity);
        break;
      case "guitar":
        this.synthGuitarPreview(ctx, dest, ev, startTime);
        break;
    }
  }

  private synthDrum(
    ctx: AudioContext,
    dest: AudioNode,
    pitch: number,
    time: number,
    velocity: number,
  ): void {
    if (pitch === GM_DRUM_NOTES.KICK) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(145, time);
      osc.frequency.exponentialRampToValueAtTime(44, time + 0.09);

      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(0.75 * velocity, time + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.22);

      osc.connect(gain);
      gain.connect(dest);
      osc.start(time);
      osc.stop(time + 0.24);
      return;
    }

    if (pitch === GM_DRUM_NOTES.SNARE || pitch === GM_DRUM_NOTES.RIM_GHOST) {
      const isGhost = pitch === GM_DRUM_NOTES.RIM_GHOST;
      // Noise snap
      if (this.noiseBuffer) {
        const noise = ctx.createBufferSource();
        noise.buffer = this.noiseBuffer;
        const filter = ctx.createBiquadFilter();
        filter.type = "highpass";
        filter.frequency.value = isGhost ? 2200 : 1200;
        const nGain = ctx.createGain();
        const peak = (isGhost ? 0.22 : 0.42) * velocity;
        nGain.gain.setValueAtTime(0.0001, time);
        nGain.gain.linearRampToValueAtTime(peak, time + 0.003);
        nGain.gain.exponentialRampToValueAtTime(0.0001, time + (isGhost ? 0.07 : 0.16));
        noise.connect(filter);
        filter.connect(nGain);
        nGain.connect(dest);
        noise.start(time);
        noise.stop(time + 0.18);
      }

      // Snare drum body tone
      const osc = ctx.createOscillator();
      const tGain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(isGhost ? 260 : 195, time);
      osc.frequency.exponentialRampToValueAtTime(125, time + 0.06);
      tGain.gain.setValueAtTime(0.0001, time);
      tGain.gain.linearRampToValueAtTime((isGhost ? 0.14 : 0.32) * velocity, time + 0.003);
      tGain.gain.exponentialRampToValueAtTime(0.0001, time + 0.1);
      osc.connect(tGain);
      tGain.connect(dest);
      osc.start(time);
      osc.stop(time + 0.12);
      return;
    }

    // Closed Hi-Hat, Open Hi-Hat, or Ride Cymbal
    if (this.noiseBuffer) {
      const isOpen = pitch === GM_DRUM_NOTES.OPEN_HAT;
      const isRide = pitch === GM_DRUM_NOTES.RIDE;
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = isRide ? 6200 : 8800;
      bp.Q.value = isRide ? 2.4 : 1.6;
      const gain = ctx.createGain();
      const decay = isOpen ? 0.26 : isRide ? 0.34 : 0.055;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.linearRampToValueAtTime(0.24 * velocity, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + decay);
      noise.connect(bp);
      bp.connect(gain);
      gain.connect(dest);
      noise.start(time);
      noise.stop(time + decay + 0.02);
    }
  }

  private synthBass(
    ctx: AudioContext,
    dest: AudioNode,
    midi: number,
    time: number,
    durationSec: number,
    velocity: number,
  ): void {
    const freq = midiToHz(midi);
    const osc = ctx.createOscillator();
    const sub = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(freq, time);
    sub.type = "triangle";
    sub.frequency.setValueAtTime(freq, time);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(1600, freq * 5.2), time);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(220, freq * 2.1),
      time + Math.min(0.22, durationSec),
    );
    filter.Q.value = 1.4;

    const end = time + Math.max(0.08, Math.min(1.6, durationSec));
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.32 * velocity, time + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.18 * velocity, time + Math.min(0.15, durationSec * 0.6));
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(filter);
    sub.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    osc.start(time);
    sub.start(time);
    osc.stop(end + 0.02);
    sub.stop(end + 0.02);
  }

  private synthRhodesKeys(
    ctx: AudioContext,
    dest: AudioNode,
    midi: number,
    time: number,
    durationSec: number,
    velocity: number,
  ): void {
    const freq = midiToHz(midi);
    const fundamental = ctx.createOscillator();
    const tine = ctx.createOscillator();
    const tineGain = ctx.createGain();
    const gain = ctx.createGain();

    fundamental.type = "sine";
    fundamental.frequency.setValueAtTime(freq, time);

    tine.type = "triangle";
    tine.frequency.setValueAtTime(freq * 2, time);
    tineGain.gain.setValueAtTime(0.18 * velocity, time);
    tineGain.gain.exponentialRampToValueAtTime(0.001, time + 0.14);

    const end = time + Math.max(0.14, Math.min(2.2, durationSec + 0.12));
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(0.11 * velocity, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.055 * velocity, time + Math.min(0.25, durationSec));
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    fundamental.connect(gain);
    tine.connect(tineGain);
    tineGain.connect(gain);
    gain.connect(dest);

    fundamental.start(time);
    tine.start(time);
    fundamental.stop(end + 0.02);
    tine.stop(end + 0.02);
  }

  private synthGuitarPreview(
    ctx: AudioContext,
    dest: AudioNode,
    ev: ScheduledBackingEvent,
    time: number,
  ): void {
    const baseHz = midiToHz(ev.midiPitch);
    const techniques = ev.techniques ?? [];
    const isMuted =
      techniques.includes("palm_mute") || techniques.includes("ghost");
    const isLegato =
      techniques.includes("hammer_on") || techniques.includes("pull_off");
    const hasBend = techniques.includes("bend") && (ev.bendSemitones ?? 0) > 0;
    const hasVibrato = techniques.includes("vibrato");

    const osc = ctx.createOscillator();
    const body = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "sawtooth";
    body.type = "triangle";
    osc.frequency.setValueAtTime(baseHz, time);
    body.frequency.setValueAtTime(baseHz, time);

    const noteDur = isMuted
      ? Math.min(0.14, ev.durationSec)
      : Math.max(0.1, Math.min(2.4, ev.durationSec));
    const end = time + noteDur;

    if (hasBend) {
      const targetHz = midiToHz(ev.midiPitch + (ev.bendSemitones ?? 2));
      const bendStart = time + Math.min(0.04, noteDur * 0.12);
      const bendPeak = time + Math.min(0.24, noteDur * 0.45);
      osc.frequency.setValueAtTime(baseHz, bendStart);
      osc.frequency.exponentialRampToValueAtTime(targetHz, bendPeak);
      body.frequency.setValueAtTime(baseHz, bendStart);
      body.frequency.exponentialRampToValueAtTime(targetHz, bendPeak);
    }

    // Optional singing vibrato LFO
    let lfo: OscillatorNode | null = null;
    if (hasVibrato && noteDur > 0.25) {
      lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.value = 5.4;
      lfoGain.gain.value = baseHz * 0.012;
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      lfoGain.connect(body.frequency);
      lfo.start(time + Math.min(0.18, noteDur * 0.3));
      lfo.stop(end + 0.02);
    }

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(
      isMuted ? Math.min(1100, baseHz * 2.5) : Math.min(3400, baseHz * 5.8),
      time,
    );
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(480, baseHz * 2.0),
      end,
    );
    filter.Q.value = 1.2;

    const peakGain = (isLegato ? 0.16 : isMuted ? 0.13 : 0.21) * ev.velocity;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peakGain, time + (isLegato ? 0.018 : 0.007));
    gain.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(filter);
    body.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    osc.start(time);
    body.start(time);
    osc.stop(end + 0.02);
    body.stop(end + 0.02);
  }
}

let backingSingleton: StudioBackingEngine | null = null;

export function getStudioBackingEngine(): StudioBackingEngine {
  if (!backingSingleton) {
    backingSingleton = new StudioBackingEngine();
  }
  return backingSingleton;
}
