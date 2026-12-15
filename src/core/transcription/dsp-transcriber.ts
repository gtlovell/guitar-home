/**
 * Pure-TS DSP guitar note transcription fallback built on the M2 pitch-contour,
 * onset, bend, and vibrato analysis core.
 *
 * Segments both sharp-attack picked notes AND smooth/fingerstyle/stem-isolated notes
 * by combining contiguous voiced contour islands with spectral-flux onsets and
 * discrete pitch-step boundaries, while keeping smooth bends intact.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { analyzeBend } from "../analysis/bend-analyzer";
import { MpmPitchContourExtractor, type PitchContourPoint } from "../analysis/pitch-contour";
import { analyzeVibrato } from "../analysis/vibrato-analyzer";
import { detectOnsetsOffline } from "../dsp/onset-detector";
import {
  normalizeTranscriptionSettings,
  type RawTranscribedNote,
  type TranscriptionSettings,
} from "./types";

function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(Math.max(1, hz) / 440);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : 0.5 * (sorted[mid - 1]! + sorted[mid]!);
}

/**
 * Transcribes mono guitar PCM audio into timed `RawTranscribedNote` events with
 * per-note confidence scores and pitch-bend contours, honoring configurable
 * electric-guitar sensitivity thresholds.
 */
export function transcribeAudioDspFallback(
  samples: Float32Array,
  sampleRate: number,
  settingsInput?: Partial<TranscriptionSettings> | null,
): RawTranscribedNote[] {
  const settings = normalizeTranscriptionSettings(settingsInput);
  if (samples.length === 0 || sampleRate <= 0) {
    return [];
  }

  // Map sensitivity thresholds to noise gate & confidence gates:
  // onsetThreshold (0.1..0.95) -> higher values raise noise floor to suppress fret noise
  // frameThreshold (0.1..0.9)  -> higher values raise minimum pitch confidence
  const noiseGateDb = -54 + settings.onsetThreshold * 24; // ~ -40.8 dBFS at default 0.55
  const minPitchConfidence = Math.max(
    0.25,
    Math.min(0.92, settings.frameThreshold + 0.15),
  );
  const minNoteDurationSec = settings.minNoteDurationMs / 1000;
  const minMidi = Math.floor(hzToMidi(settings.minFrequencyHz));
  const maxMidi = Math.ceil(hzToMidi(settings.maxFrequencyHz));

  const pitchWindowSize = sampleRate <= 24000 ? 1024 : 2048;
  const contourHopSize = sampleRate <= 24000 ? 128 : 256;
  const hopSec = contourHopSize / sampleRate;

  const extractor = new MpmPitchContourExtractor();
  const contour = extractor.extract(samples, {
    sampleRate,
    windowSize: pitchWindowSize,
    hopSize: contourHopSize,
    noiseGateDb,
    minFrequencyHz: settings.minFrequencyHz,
    maxFrequencyHz: settings.maxFrequencyHz,
    despike: true,
  });

  if (contour.length === 0) return [];

  const onsets = detectOnsetsOffline(samples, {
    sampleRate,
    noiseGateDb,
    minInterOnsetMs: Math.max(40, settings.minNoteDurationMs * 0.8),
  });

  // Map onset times onto contour frame indices
  const onsetFrames = new Set<number>();
  for (const onset of onsets) {
    const idx = Math.round(onset.timeSec / hopSec);
    if (idx >= 0 && idx < contour.length) {
      onsetFrames.add(idx);
    }
  }

  // Step 1: Segment contiguous voiced islands separated by silence gaps,
  // splitting inside islands on confirmed pick onsets or sharp discrete pitch steps (>= 0.85 st)
  const segments: Array<{
    startIdx: number;
    endIdx: number;
    articulation: "picked" | "hammer_on" | "pull_off";
  }> = [];

  const maxSilenceFrames = Math.max(3, Math.round(0.028 / hopSec));
  const minSegFrames = Math.max(3, Math.round(minNoteDurationSec / hopSec));

  let inNote = false;
  let segStart = 0;
  let segArticulation: "picked" | "hammer_on" | "pull_off" = "picked";
  let silentFrames = 0;
  let lastVoicedMidi: number | null = null;

  const isFrameActive = (pt: PitchContourPoint): boolean =>
    pt.rmsDb >= noiseGateDb &&
    pt.midiFloat !== null &&
    pt.confidence >= minPitchConfidence * 0.7;

  for (let i = 0; i < contour.length; i += 1) {
    const pt = contour[i]!;
    const active = isFrameActive(pt);

    if (active) {
      if (!inNote) {
        inNote = true;
        segStart = i;
        segArticulation = "picked";
        silentFrames = 0;
        lastVoicedMidi = pt.midiFloat;
      } else {
        silentFrames = 0;
        const nearOnset =
          i - segStart >= minSegFrames &&
          (onsetFrames.has(i) || onsetFrames.has(i - 1));
        const sharpPitchStep =
          lastVoicedMidi !== null &&
          pt.midiFloat !== null &&
          Math.abs(pt.midiFloat - lastVoicedMidi) >= 0.85 &&
          i - segStart >= minSegFrames;

        if (nearOnset || sharpPitchStep) {
          segments.push({
            startIdx: segStart,
            endIdx: i,
            articulation: segArticulation,
          });
          segStart = i;
          segArticulation = nearOnset
            ? "picked"
            : (pt.midiFloat ?? 0) > (lastVoicedMidi ?? 0)
              ? "hammer_on"
              : "pull_off";
        }
        lastVoicedMidi = pt.midiFloat;
      }
    } else if (inNote) {
      silentFrames += 1;
      if (silentFrames >= maxSilenceFrames) {
        const endIdx = i - silentFrames + 1;
        if (endIdx > segStart) {
          segments.push({
            startIdx: segStart,
            endIdx,
            articulation: segArticulation,
          });
        }
        inNote = false;
        silentFrames = 0;
        lastVoicedMidi = null;
      }
    }
  }

  if (inNote) {
    const endIdx = contour.length - silentFrames;
    if (endIdx > segStart) {
      segments.push({
        startIdx: segStart,
        endIdx,
        articulation: segArticulation,
      });
    }
  }

  const notes: RawTranscribedNote[] = [];

  for (let idx = 0; idx < segments.length; idx += 1) {
    const seg = segments[idx]!;
    const slice = contour.slice(seg.startIdx, seg.endIdx);
    if (slice.length < 3) continue;

    const startTimeSec = Math.max(0, slice[0]!.t);
    const endTimeSec = Math.max(
      startTimeSec + hopSec,
      slice[slice.length - 1]!.t + hopSec,
    );
    const durationSec = endTimeSec - startTimeSec;
    if (durationSec < minNoteDurationSec) continue;

    const voiced = slice.filter(
      (p): p is PitchContourPoint & { midiFloat: number } =>
        p.midiFloat !== null && p.confidence > 0,
    );
    if (voiced.length < 3) continue;

    const meanConf =
      voiced.reduce((acc, p) => acc + p.confidence, 0) / voiced.length;
    if (meanConf < minPitchConfidence * 0.7) continue;

    let rmsPeak = 0;
    for (const p of slice) {
      if (p.rms > rmsPeak) rmsPeak = p.rms;
    }

    const noteId = `dsp-note-${idx + 1}`;
    const bend = analyzeBend(noteId, slice);
    const vibrato = bend ? null : analyzeVibrato(noteId, slice);

    // Anchor base MIDI pitch to early steady window when a bend is present
    const earlySlice = voiced.slice(0, Math.min(5, voiced.length));
    const earlyMidi = median(earlySlice.map((p) => p.midiFloat));
    const steadyMidi = median(voiced.map((p) => p.midiFloat));
    const baseMidiFloat = bend ? earlyMidi : steadyMidi;
    const midiPitch = Math.round(baseMidiFloat);

    if (midiPitch < minMidi || midiPitch > maxMidi) continue;

    // Extract downsampled pitch-bend contour (semitones relative to base midiPitch)
    const pitchBendSemitones: number[] = [];
    const pitchBendContour: Array<{ timeOffsetSec: number; semitones: number }> = [];
    const stride = Math.max(1, Math.floor(voiced.length / 28));

    for (let i = 0; i < voiced.length; i += stride) {
      const pt = voiced[i]!;
      const st = Number(
        Math.max(-6, Math.min(6, pt.midiFloat - midiPitch)).toFixed(3),
      );
      pitchBendSemitones.push(st);
      pitchBendContour.push({
        timeOffsetSec: Number(Math.max(0, pt.t - startTimeSec).toFixed(4)),
        semitones: st,
      });
    }

    const detectedBendSemitones = bend
      ? Math.min(4, Math.max(0.5, Math.round(bend.bendSemitones * 2) / 2))
      : undefined;

    notes.push({
      startTimeSec: Number(startTimeSec.toFixed(4)),
      endTimeSec: Number(endTimeSec.toFixed(4)),
      durationSec: Number(durationSec.toFixed(4)),
      midiPitch,
      confidence: Number(Math.max(0.15, Math.min(0.99, meanConf)).toFixed(3)),
      amplitude: Number(Math.max(0.05, Math.min(1, rmsPeak)).toFixed(3)),
      ...(pitchBendSemitones.length > 0 ? { pitchBendSemitones } : {}),
      ...(pitchBendContour.length > 0 ? { pitchBendContour } : {}),
      ...(detectedBendSemitones !== undefined ? { detectedBendSemitones } : {}),
      hasVibrato: vibrato !== null,
      articulationHint: seg.articulation,
    });
  }

  return notes;
}
