/**
 * Deterministic generator for Guitar Home M2 synthetic dry-DI audio fixtures.
 * Writes PCM16 mono WAV files + paired ground-truth JSON annotations into
 * `tests/fixtures/audio/`.
 *
 * Run via: `npx vite-node scripts/generate-audio-fixtures.ts`
 */

import fs from "node:fs";
import path from "node:path";
import { encodeMonoWavPcm16 } from "../src/core/audio/wav";
import {
  synthesizeGuitarDiClip,
  type SynthLegatoRun,
  type SynthNoteEvent,
} from "../src/core/dsp/guitar-synth";
import { midiToNoteName } from "../src/core/music/constants";

const SAMPLE_RATE = 44100;
const OUT_DIR = path.join(process.cwd(), "tests/fixtures/audio");
const REAL_DI_DIR = path.join(OUT_DIR, "di");

function writeFixture(
  slug: string,
  samples: Float32Array,
  groundTruth: Record<string, unknown>,
): void {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const wavPath = path.join(OUT_DIR, `${slug}.wav`);
  const jsonPath = path.join(OUT_DIR, `${slug}.json`);
  const wavBytes = encodeMonoWavPcm16(samples, SAMPLE_RATE);
  fs.writeFileSync(wavPath, wavBytes);
  fs.writeFileSync(jsonPath, `${JSON.stringify(groundTruth, null, 2)}\n`, "utf8");
  console.log(
    `Generated ${path.relative(process.cwd(), wavPath)} (${(wavBytes.byteLength / 1024).toFixed(1)} KB)`,
  );
}

// 1. Sustained single notes across frets 0–22 (including Drop D2 -> Fret 22 D6)
{
  const midiNotes = [38, 40, 45, 50, 55, 59, 64, 69, 76, 86]; // D2, E2, A2, D3, G3, B3, E4, A4, E5, D6 (fret 22)
  const noteDur = 0.34;
  const stride = 0.44;
  const leadIn = 0.08;

  const events: SynthNoteEvent[] = midiNotes.map((midi, idx) => ({
    startSec: Number((leadIn + idx * stride).toFixed(4)),
    durationSec: noteDur,
    midi,
    gain: 0.48,
    picked: true,
  }));

  const durationSec = leadIn + midiNotes.length * stride + 0.15;
  const samples = synthesizeGuitarDiClip(
    { sampleRate: SAMPLE_RATE, durationSec, noiseFloorAmplitude: 0.0003, seed: 1001 },
    events,
  );

  writeFixture("sustained-frets-0-22", samples, {
    id: "sustained-frets-0-22",
    scenario: "sustained_notes",
    source: "synthetic",
    sampleRate: SAMPLE_RATE,
    toleranceCents: 5,
    toleranceOnsetMs: 10,
    notes: events.map((e) => ({
      startSec: e.startSec,
      durationSec: e.durationSec,
      midi: e.midi,
      noteName: midiToNoteName(e.midi),
      steadyWindowStartSec: Number((e.startSec + 0.06).toFixed(4)),
      steadyWindowEndSec: Number((e.startSec + e.durationSec - 0.04).toFixed(4)),
    })),
  });
}

// 2. Half-step (+1 st), whole-step (+2 st), and 1.5-step (+3 st) bends with hold & release
{
  const bendsSpec = [
    { startSec: 0.1, midi: 67, semitones: 1, label: "half-step" }, // G4 -> G#4
    { startSec: 1.95, midi: 62, semitones: 2, label: "whole-step" }, // D4 -> E4
    { startSec: 3.85, midi: 69, semitones: 3, label: "one-and-half-step" }, // A4 -> C5
  ];

  const events: SynthNoteEvent[] = bendsSpec.map((b) => ({
    startSec: b.startSec,
    durationSec: 1.65,
    midi: b.midi,
    gain: 0.5,
    picked: true,
    bend: {
      semitones: b.semitones,
      riseStartOffsetSec: 0.22,
      riseDurationSec: 0.26,
      holdDurationSec: 0.52,
      releaseDurationSec: 0.28,
    },
  }));

  const samples = synthesizeGuitarDiClip(
    { sampleRate: SAMPLE_RATE, durationSec: 5.7, noiseFloorAmplitude: 0.0003, seed: 2002 },
    events,
  );

  writeFixture("bends-half-whole-1p5", samples, {
    id: "bends-half-whole-1p5",
    scenario: "bends",
    source: "synthetic",
    sampleRate: SAMPLE_RATE,
    peakCentsTolerance: 10,
    bends: bendsSpec.map((b) => ({
      label: b.label,
      startSec: b.startSec,
      startMidi: b.midi,
      targetSemitones: b.semitones,
      expectedRelease: true,
    })),
  });
}

// 3. Sustained vibrato passages (known 5.0 Hz / 65c and 6.2 Hz / 90c)
{
  const passages = [
    { startSec: 0.1, durationSec: 1.65, midi: 69, rateHz: 5.0, widthCents: 65 },
    { startSec: 2.0, durationSec: 1.65, midi: 64, rateHz: 6.2, widthCents: 90 },
  ];

  const events: SynthNoteEvent[] = passages.map((p) => ({
    startSec: p.startSec,
    durationSec: p.durationSec,
    midi: p.midi,
    gain: 0.48,
    picked: true,
    vibrato: {
      startOffsetSec: 0.15,
      rateHz: p.rateHz,
      widthCents: p.widthCents,
    },
  }));

  const samples = synthesizeGuitarDiClip(
    { sampleRate: SAMPLE_RATE, durationSec: 3.85, noiseFloorAmplitude: 0.0003, seed: 3003 },
    events,
  );

  writeFixture("vibrato-passages", samples, {
    id: "vibrato-passages",
    scenario: "vibrato",
    source: "synthetic",
    sampleRate: SAMPLE_RATE,
    rateToleranceHz: 0.45,
    widthToleranceCents: 15,
    minEvenness: 75,
    passages,
  });
}

// 4. Hammer-on / pull-off legato run (16th notes @ 120 BPM = 125 ms IOI)
{
  const run: SynthLegatoRun = {
    startSec: 0.12,
    midiNotes: [62, 64, 66, 67, 66, 64, 62], // D4 - E4 - F#4 - G4 - F#4 - E4 - D4
    noteDurationsSec: [0.15, 0.15, 0.15, 0.15, 0.15, 0.15, 0.25],
    noteGains: [0.46, 0.43, 0.42, 0.41, 0.4, 0.39, 0.38],
  };

  const samples = synthesizeGuitarDiClip(
    { sampleRate: SAMPLE_RATE, durationSec: 1.4, noiseFloorAmplitude: 0.0003, seed: 4004 },
    [],
    [run],
  );

  writeFixture("legato-run", samples, {
    id: "legato-run",
    scenario: "legato",
    source: "synthetic",
    sampleRate: SAMPLE_RATE,
    expectedPickedCount: 1,
    expectedHammerOnCount: 3,
    expectedPullOffCount: 3,
    expectedMeanIoiMs: 150,
    ioiToleranceMs: 12,
    minOverallEvenness: 70,
    midiNotes: run.midiNotes,
  });
}

// 5a. 16th-note funk rhythm clip (108 BPM -> 16th = 138.89 ms)
{
  const bpm = 108;
  const stepSec = 60 / bpm / 4;
  const activeSteps = [0, 1, 2, 4, 6, 7, 8, 10, 12, 14];
  const pitches = [50, 50, 53, 55, 57, 55, 50, 53, 55, 57];
  const leadIn = 0.1;

  const events: SynthNoteEvent[] = activeSteps.map((st, i) => ({
    startSec: Number((leadIn + st * stepSec).toFixed(4)),
    durationSec: Number((stepSec * 0.78).toFixed(4)),
    midi: pitches[i] ?? 50,
    gain: 0.48,
    picked: true,
  }));

  const durationSec = leadIn + 16 * stepSec + 0.2;
  const samples = synthesizeGuitarDiClip(
    { sampleRate: SAMPLE_RATE, durationSec, noiseFloorAmplitude: 0.0003, seed: 5005 },
    events,
  );

  writeFixture("funk-16th-rhythm", samples, {
    id: "funk-16th-rhythm",
    scenario: "rhythm_onsets",
    groove: "funk_16th",
    bpm,
    source: "synthetic",
    sampleRate: SAMPLE_RATE,
    toleranceOnsetMs: 10,
    onsetsSec: events.map((e) => e.startSec),
  });
}

// 5b. Triplet shuffle rhythm clip (112 BPM, 2:1 swing)
{
  const bpm = 112;
  const beatSec = 60 / bpm;
  const tripletSec = beatSec / 3;
  const leadIn = 0.1;
  // Beat 1 (0), Beat 1 'let' (2/3), Beat 2 (1), Beat 2 'let' (5/3), ...
  const beatOffsets = [0, 2, 3, 5, 6, 8, 9, 11];
  const pitches = [45, 48, 50, 52, 55, 52, 50, 48];

  const events: SynthNoteEvent[] = beatOffsets.map((triIdx, i) => ({
    startSec: Number((leadIn + triIdx * tripletSec).toFixed(4)),
    durationSec: Number((tripletSec * 0.82).toFixed(4)),
    midi: pitches[i] ?? 45,
    gain: 0.48,
    picked: true,
  }));

  const durationSec = leadIn + 12 * tripletSec + 0.25;
  const samples = synthesizeGuitarDiClip(
    { sampleRate: SAMPLE_RATE, durationSec, noiseFloorAmplitude: 0.0003, seed: 6006 },
    events,
  );

  writeFixture("shuffle-rhythm", samples, {
    id: "shuffle-rhythm",
    scenario: "rhythm_onsets",
    groove: "shuffle",
    bpm,
    source: "synthetic",
    sampleRate: SAMPLE_RATE,
    toleranceOnsetMs: 10,
    onsetsSec: events.map((e) => e.startSec),
  });
}

fs.mkdirSync(REAL_DI_DIR, { recursive: true });
fs.writeFileSync(path.join(REAL_DI_DIR, ".gitkeep"), "", "utf8");
console.log("All M2 DI audio fixtures generated successfully.");
