/**
 * Deterministic synthetic dry-DI electric guitar audio generator.
 * Used for reproducible audio accuracy fixtures (Vitest CI gates) and
 * built-in signal-health / analyzer verification clips.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { midiFloatToFrequency } from "./pitch-mpm";

export interface SynthNoteEvent {
  /** Onset time in seconds. */
  startSec: number;
  /** Duration in seconds. */
  durationSec: number;
  /** Starting MIDI pitch (float allowed). */
  midi: number;
  /** Peak linear gain (0..1). Default 0.45. */
  gain?: number;
  /** Whether a sharp pick-attack transient is synthesized. Default true. */
  picked?: boolean;
  /** Optional smooth bend trajectory inside the note. */
  bend?: {
    /** Semitones to bend upward (e.g. 1 = half-step, 2 = whole-step, 3 = 1.5-step). */
    semitones: number;
    /** Time after note start when bend begins rising (sec). */
    riseStartOffsetSec: number;
    /** Duration of the smooth rise (sec). */
    riseDurationSec: number;
    /** Duration held at peak plateau (sec). */
    holdDurationSec: number;
    /** Optional release duration back toward starting pitch (sec). */
    releaseDurationSec?: number;
    /** Optional cents offset at peak to test intentional under/over-bends. */
    peakCentsBias?: number;
  };
  /** Optional vibrato oscillation applied during sustain (or plateau). */
  vibrato?: {
    /** Time after note start when vibrato begins (sec). */
    startOffsetSec: number;
    /** Oscillation rate in Hz (e.g. 5.5 Hz). */
    rateHz: number;
    /** Peak-to-peak width in cents (e.g. 60 cents = +/- 30 cents). */
    widthCents: number;
  };
}

export interface SynthLegatoRun {
  /** Start time of the initial picked note (sec). */
  startSec: number;
  /** Sequence of MIDI pitches in the run. First note is picked; subsequent notes are hammer-on / pull-off. */
  midiNotes: number[];
  /** Per-note durations in seconds (length = midiNotes.length). */
  noteDurationsSec: number[];
  /** Per-note linear gains (optional; defaults to realistic slight legato decay). */
  noteGains?: number[];
}

export interface GuitarSynthOptions {
  sampleRate: number;
  durationSec: number;
  /** Optional deterministic noise floor amplitude (linear, e.g. 0.0005 for ~-66 dBFS). */
  noiseFloorAmplitude?: number;
  /** PRNG seed for deterministic pick-noise & floor. */
  seed?: number;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep01(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
}

/**
 * Relative harmonic amplitudes modeled after a clean electric guitar neck/middle pickup DI.
 * Strong fundamental + rich 2nd..8th harmonics with natural high-harmonic damping.
 */
const GUITAR_HARMONIC_WEIGHTS = [
  1.0, // f0
  0.58, // 2*f0
  0.34, // 3*f0
  0.22, // 4*f0
  0.14, // 5*f0
  0.09, // 6*f0
  0.055, // 7*f0
  0.035, // 8*f0
];

function computeInstantaneousMidi(note: SynthNoteEvent, localSec: number): number {
  let midi = note.midi;

  if (note.bend) {
    const b = note.bend;
    const targetSemi = b.semitones + (b.peakCentsBias ?? 0) / 100;
    const riseStart = b.riseStartOffsetSec;
    const riseEnd = riseStart + Math.max(0.01, b.riseDurationSec);
    const holdEnd = riseEnd + Math.max(0, b.holdDurationSec);

    if (localSec >= riseStart && localSec < riseEnd) {
      const p = smoothstep01((localSec - riseStart) / (riseEnd - riseStart));
      midi += targetSemi * p;
    } else if (localSec >= riseEnd && localSec < holdEnd) {
      midi += targetSemi;
    } else if (localSec >= holdEnd) {
      if (b.releaseDurationSec && b.releaseDurationSec > 0) {
        const relEnd = holdEnd + b.releaseDurationSec;
        if (localSec < relEnd) {
          const p = smoothstep01((localSec - holdEnd) / b.releaseDurationSec);
          midi += targetSemi * (1 - p);
        }
      } else {
        midi += targetSemi;
      }
    }
  }

  if (note.vibrato && localSec >= note.vibrato.startOffsetSec) {
    const vibTime = localSec - note.vibrato.startOffsetSec;
    const rampIn = Math.min(1, vibTime / 0.04);
    const halfWidthSemitones = note.vibrato.widthCents / 200;
    midi +=
      rampIn *
      halfWidthSemitones *
      Math.sin(2 * Math.PI * note.vibrato.rateHz * vibTime);
  }

  return midi;
}

/**
 * Synthesizes a clean electric-guitar dry-DI buffer containing picked notes,
 * bends, vibrato, and/or phase-continuous legato runs.
 */
export function synthesizeGuitarDiClip(
  options: GuitarSynthOptions,
  events: readonly SynthNoteEvent[] = [],
  legatoRuns: readonly SynthLegatoRun[] = [],
): Float32Array {
  const { sampleRate, durationSec } = options;
  const totalSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const out = new Float32Array(totalSamples);
  const rand = createMulberry32(options.seed ?? 0x67756974);
  const nyquist = sampleRate * 0.46;

  // Optional ambient noise floor
  const noiseAmp = options.noiseFloorAmplitude ?? 0;
  if (noiseAmp > 0) {
    for (let i = 0; i < totalSamples; i += 1) {
      out[i] = (rand() * 2 - 1) * noiseAmp;
    }
  }

  // Render individual notes (sustained, bends, vibrato, rhythmic funk/shuffle)
  for (const note of events) {
    const startSample = Math.max(0, Math.round(note.startSec * sampleRate));
    const noteSamples = Math.max(1, Math.round(note.durationSec * sampleRate));
    const endSample = Math.min(totalSamples, startSample + noteSamples);
    const gain = note.gain ?? 0.45;
    const picked = note.picked ?? true;

    let phase = 0;
    let pickLp1 = 0;
    let pickLp2 = 0;

    for (let s = startSample; s < endSample; s += 1) {
      const localIdx = s - startSample;
      const localSec = localIdx / sampleRate;
      const instMidi = computeInstantaneousMidi(note, localSec);
      const f0 = midiFloatToFrequency(instMidi);

      phase += (2 * Math.PI * f0) / sampleRate;

      // Natural plucked guitar amplitude envelope: crisp 2.5ms attack + exponential string decay + 12ms release
      const attackEnv = Math.min(1, localSec / 0.0025);
      const decayEnv = Math.exp(-localSec * 1.15);
      const remainingSec = (endSample - 1 - s) / sampleRate;
      const releaseEnv = Math.min(1, remainingSec / 0.012);
      const env = attackEnv * decayEnv * releaseEnv;

      let sample = 0;
      for (let h = 0; h < GUITAR_HARMONIC_WEIGHTS.length; h += 1) {
        const harmNum = h + 1;
        if (f0 * harmNum >= nyquist) break;
        const w = GUITAR_HARMONIC_WEIGHTS[h] ?? 0;
        // Upper harmonics decay faster than fundamental (classic plucked string physics)
        const harmDecay = Math.exp(-localSec * (0.45 * h));
        sample += w * harmDecay * Math.sin(phase * harmNum);
      }

      // Normalize harmonic sum
      sample *= 0.44 * env * gain;

      // Crisp broadband pick-attack transient burst (first ~6 ms)
      if (picked && localSec < 0.009) {
        const white = rand() * 2 - 1;
        // High-pass / band-pass shaped pick click emphasizing 1.5–7 kHz
        pickLp1 = pickLp1 * 0.65 + white * 0.35;
        pickLp2 = pickLp2 * 0.92 + white * 0.08;
        const pickClick = pickLp1 - pickLp2;
        const pickEnv = Math.exp(-localSec / 0.0022);
        sample += pickClick * pickEnv * gain * 0.72;
      }

      out[s] = (out[s] ?? 0) + sample;
    }
  }

  // Render phase-continuous legato runs (1 picked note + smooth hammer-ons / pull-offs)
  for (const run of legatoRuns) {
    if (run.midiNotes.length === 0) continue;
    const totalRunSec = run.noteDurationsSec.reduce((acc, d) => acc + d, 0);
    const startSample = Math.max(0, Math.round(run.startSec * sampleRate));
    const runSamples = Math.max(1, Math.round(totalRunSec * sampleRate));
    const endSample = Math.min(totalSamples, startSample + runSamples);

    // Precompute segment boundary times relative to run start
    const boundaries: number[] = [0];
    let cursor = 0;
    for (const d of run.noteDurationsSec) {
      cursor += d;
      boundaries.push(cursor);
    }

    let phase = 0;
    let pickLp1 = 0;
    let pickLp2 = 0;

    for (let s = startSample; s < endSample; s += 1) {
      const localSec = (s - startSample) / sampleRate;

      // Find active note index in the legato run
      let segIdx = run.midiNotes.length - 1;
      for (let k = 0; k < run.midiNotes.length; k += 1) {
        if (localSec < (boundaries[k + 1] ?? totalRunSec)) {
          segIdx = k;
          break;
        }
      }

      const segStart = boundaries[segIdx] ?? 0;
      const segLocalSec = localSec - segStart;
      const currMidi = run.midiNotes[segIdx] ?? 60;
      const prevMidi = segIdx > 0 ? (run.midiNotes[segIdx - 1] ?? currMidi) : currMidi;

      // Fast 4ms fret-contact transition on hammer-on/pull-off (no broadband pick transient!)
      let instMidi = currMidi;
      if (segIdx > 0 && segLocalSec < 0.004) {
        const p = smoothstep01(segLocalSec / 0.004);
        instMidi = prevMidi + (currMidi - prevMidi) * p;
      }

      const f0 = midiFloatToFrequency(instMidi);
      phase += (2 * Math.PI * f0) / sampleRate;

      const noteGain =
        run.noteGains?.[segIdx] ?? Math.max(0.28, 0.44 * Math.pow(0.96, segIdx));

      // Gentle amplitude smoothing across legato note transitions
      const attackEnv = segIdx === 0 ? Math.min(1, localSec / 0.0025) : 1;
      const remainingSec = (endSample - 1 - s) / sampleRate;
      const releaseEnv = Math.min(1, remainingSec / 0.015);
      const decayWithinSeg = Math.exp(-segLocalSec * 0.9);
      const env = attackEnv * releaseEnv * decayWithinSeg;

      // Slightly mellower harmonic profile after hammer-on/pull-off vs picked attack
      const legatoWarmth = segIdx === 0 ? 1.0 : 0.72;
      let sample = 0;
      for (let h = 0; h < GUITAR_HARMONIC_WEIGHTS.length; h += 1) {
        const harmNum = h + 1;
        if (f0 * harmNum >= nyquist) break;
        const w = (GUITAR_HARMONIC_WEIGHTS[h] ?? 0) * (h === 0 ? 1 : legatoWarmth);
        const harmDecay = Math.exp(-segLocalSec * (0.4 * h));
        sample += w * harmDecay * Math.sin(phase * harmNum);
      }

      sample *= 0.44 * env * noteGain;

      // Pick click ONLY on the very first note of the legato run!
      if (segIdx === 0 && localSec < 0.008) {
        const white = rand() * 2 - 1;
        pickLp1 = pickLp1 * 0.65 + white * 0.35;
        pickLp2 = pickLp2 * 0.92 + white * 0.08;
        const pickClick = pickLp1 - pickLp2;
        const pickEnv = Math.exp(-localSec / 0.0022);
        sample += pickClick * pickEnv * noteGain * 0.72;
      }

      out[s] = (out[s] ?? 0) + sample;
    }
  }

  // Soft-clamp to [-0.98, 0.98]
  for (let i = 0; i < totalSamples; i += 1) {
    const v = out[i] ?? 0;
    if (v > 0.98) out[i] = 0.98;
    else if (v < -0.98) out[i] = -0.98;
  }

  return out;
}
