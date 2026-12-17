/**
 * Pure music-theory & electric guitar constants.
 * Zero React, Next.js, DOM, or Node dependencies.
 */

/** Standard 6-string guitar tuning (E2 A2 D3 G3 B3 E4) as MIDI pitches low-to-high. */
export const STANDARD_GUITAR_TUNING: readonly number[] = [40, 45, 50, 55, 59, 64] as const;

export const MIN_GUITAR_STRING = 1;
export const MAX_GUITAR_STRING = 8;
export const MIN_FRET = 0;
export const MAX_FRET = 24;
export const MIN_MIDI_PITCH = 0;
export const MAX_MIDI_PITCH = 127;

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

/**
 * Convert a MIDI note number (0..127) to scientific pitch notation (e.g., 64 -> "E4").
 */
export function midiToNoteName(midi: number): string {
  const clamped = Math.max(MIN_MIDI_PITCH, Math.min(MAX_MIDI_PITCH, Math.round(midi)));
  const pitchClass = clamped % 12;
  const octave = Math.floor(clamped / 12) - 1;
  return `${NOTE_NAMES[pitchClass] ?? "C"}${octave}`;
}

/**
 * Compute expected MIDI pitch for a guitar string (1 = high E, 6 = low E) and fret.
 */
export function stringFretToMidi(
  stringNumber: number,
  fret: number,
  tuning: readonly number[] = STANDARD_GUITAR_TUNING,
  capo = 0,
): number {
  const stringCount = tuning.length;
  const tuningIndex = stringCount - stringNumber;
  const openMidi = tuning[tuningIndex];
  if (openMidi === undefined) {
    throw new RangeError(`String ${stringNumber} is out of range for ${stringCount}-string tuning`);
  }
  return openMidi + capo + fret;
}
