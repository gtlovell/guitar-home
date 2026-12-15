/**
 * Pure TypeScript schemas and types for local guitar transcription (M5: LOV-267).
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import { z } from "zod";
import { MAX_MIDI_PITCH, MIN_MIDI_PITCH } from "../music/constants";

export const QuantizeSubdivisionSchema = z.union([
  z.literal(0.125),
  z.literal(0.25),
  z.literal(0.3333),
  z.literal(0.5),
]);
export type QuantizeSubdivision = z.infer<typeof QuantizeSubdivisionSchema>;

export const TranscriptionSettingsSchema = z.object({
  /** Minimum onset activation threshold (0.1..0.95). Higher suppresses fret/pick noise. */
  onsetThreshold: z.number().finite().min(0.1).max(0.95).default(0.55),
  /** Minimum frame activation threshold (0.1..0.9). Higher suppresses harmonic bleed. */
  frameThreshold: z.number().finite().min(0.1).max(0.9).default(0.35),
  /** Minimum note duration in milliseconds (20..300). Suppresses short string squeaks. */
  minNoteDurationMs: z.number().finite().min(20).max(300).default(60),
  /** Minimum guitar fundamental frequency in Hz (default 75 Hz covers E2 & drop tunings). */
  minFrequencyHz: z.number().finite().min(40).max(500).default(75),
  /** Maximum guitar fundamental frequency in Hz (default 1400 Hz covers 24th fret E6). */
  maxFrequencyHz: z.number().finite().min(300).max(3000).default(1400),
  /** Enable Melodia post-processing to recover sustained notes without sharp onsets. */
  melodiaTrick: z.boolean().default(true),
  /** Musical beat quantization grid (0.25 = 16th note, 0.5 = 8th note, 0.3333 = triplet). */
  quantizeSubdivision: QuantizeSubdivisionSchema.default(0.25),
  /** Blend factor toward quantized beat grid (0 = raw, 1 = full snap). */
  quantizeStrength: z.number().finite().min(0).max(1).default(1),
});
export type TranscriptionSettings = z.infer<typeof TranscriptionSettingsSchema>;

/** Sensible electric-guitar defaults tuned to suppress fret noise and harmonic bleed. */
export const DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS: TranscriptionSettings =
  TranscriptionSettingsSchema.parse({});

export function normalizeTranscriptionSettings(
  input?: Partial<TranscriptionSettings> | null,
): TranscriptionSettings {
  return TranscriptionSettingsSchema.parse({
    ...DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS,
    ...(input ?? {}),
  });
}

export const PitchBendPointSchema = z.object({
  timeOffsetSec: z.number().finite().nonnegative(),
  semitones: z.number().finite().min(-12).max(12),
});
export type PitchBendPoint = z.infer<typeof PitchBendPointSchema>;

export const RawTranscribedNoteSchema = z.object({
  startTimeSec: z.number().finite().nonnegative(),
  endTimeSec: z.number().finite().nonnegative(),
  durationSec: z.number().finite().positive(),
  midiPitch: z.number().int().min(MIN_MIDI_PITCH).max(MAX_MIDI_PITCH),
  confidence: z.number().finite().min(0).max(1),
  amplitude: z.number().finite().min(0).max(1).optional(),
  /** Uniformly sampled pitch-bend offset in semitones relative to `midiPitch`. */
  pitchBendSemitones: z.array(z.number().finite()).optional(),
  /** Timestamped pitch-bend contour points relative to note onset. */
  pitchBendContour: z.array(PitchBendPointSchema).optional(),
  /** Detected peak bend magnitude in semitones (rounded to nearest 0.5 st) when >= 0.45 st. */
  detectedBendSemitones: z.number().finite().positive().max(4).optional(),
  /** Whether sustained periodic pitch modulation (vibrato) was detected in the contour. */
  hasVibrato: z.boolean().optional(),
  /** Optional articulation hint from onset/legato analysis. */
  articulationHint: z.enum(["picked", "hammer_on", "pull_off"]).optional(),
});
export type RawTranscribedNote = z.infer<typeof RawTranscribedNoteSchema>;

export const AlignedTranscribedNoteSchema = RawTranscribedNoteSchema.extend({
  /** Quantized 0-based musical beat aligned to the song's TempoMap. */
  startBeat: z.number().finite().nonnegative(),
  /** Quantized musical duration in beats. */
  durationBeats: z.number().finite().positive(),
  /** Exact continuous 0-based beat before grid quantization. */
  unquantizedStartBeat: z.number().finite().nonnegative(),
  /** Signed timing offset in milliseconds: (rawStartTimeSec - quantizedStartTimeSec) * 1000. */
  timingOffsetMs: z.number().finite(),
  /** Original unquantized start timestamp in seconds. */
  rawStartTimeSec: z.number().finite().nonnegative(),
  /** Original unquantized end timestamp in seconds. */
  rawEndTimeSec: z.number().finite().nonnegative(),
  /** Audio timestamp corresponding to quantized `startBeat` on the TempoMap. */
  quantizedStartTimeSec: z.number().finite().nonnegative(),
});
export type AlignedTranscribedNote = z.infer<typeof AlignedTranscribedNoteSchema>;

export const TranscriptionBackendSchema = z.enum([
  "ml-worker-basic-pitch",
  "ml-worker-dsp-fallback",
  "browser-basic-pitch-worker",
  "browser-dsp-worker-fallback",
  "server-dsp-fallback",
]);
export type TranscriptionBackend = z.infer<typeof TranscriptionBackendSchema>;

export const TranscriptionAudioSourceSchema = z.enum([
  "guitar_stem",
  "song_mix",
  "attempt",
]);
export type TranscriptionAudioSource = z.infer<typeof TranscriptionAudioSourceSchema>;

export const TranscriptionResultSchema = z.object({
  backend: TranscriptionBackendSchema,
  model: z.string().min(1),
  sampleRate: z.number().int().positive(),
  durationSeconds: z.number().finite().nonnegative(),
  settings: TranscriptionSettingsSchema,
  notes: z.array(RawTranscribedNoteSchema),
  elapsedMs: z.number().finite().nonnegative().optional(),
});
export type TranscriptionResult = z.infer<typeof TranscriptionResultSchema>;
