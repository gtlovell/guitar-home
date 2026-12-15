"use client";

import { ensureStudioAudioContextRunning } from "./audio-context";

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Plays a clean, guitar-like reference pitch tone via Web Audio API.
 * Used before Bend Intonation (start pitch -> bent target pitch) and Vibrato repetitions.
 */
export async function playReferencePitchCue(options: {
  startMidi: number;
  targetMidi?: number;
  durationSec?: number;
}): Promise<boolean> {
  const ctx = await ensureStudioAudioContextRunning();
  if (!ctx || ctx.state !== "running") return false;

  const now = ctx.currentTime + 0.02;
  const dur = Math.max(0.3, Math.min(2.0, options.durationSec ?? 0.9));

  const scheduleTone = (midi: number, startTime: number, toneDur: number) => {
    const freq = midiToHz(midi);
    const osc = ctx.createOscillator();
    const harm = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, startTime);
    harm.type = "sine";
    harm.frequency.setValueAtTime(freq * 2, startTime);

    const harmGain = ctx.createGain();
    harmGain.gain.value = 0.18;

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(Math.min(3600, freq * 5), startTime);
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(500, freq * 2),
      startTime + toneDur,
    );

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(0.16, startTime + 0.015);
    gain.gain.setValueAtTime(0.14, startTime + Math.max(0.05, toneDur - 0.08));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + toneDur);

    osc.connect(filter);
    harm.connect(harmGain);
    harmGain.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    harm.start(startTime);
    osc.stop(startTime + toneDur + 0.02);
    harm.stop(startTime + toneDur + 0.02);
  };

  if (
    options.targetMidi !== undefined &&
    options.targetMidi !== options.startMidi
  ) {
    // Play base fret note briefly, then target bent pitch so the ear locks onto the interval
    scheduleTone(options.startMidi, now, 0.42);
    scheduleTone(options.targetMidi, now + 0.46, dur);
  } else {
    scheduleTone(options.startMidi, now, dur);
  }

  return true;
}
