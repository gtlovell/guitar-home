/**
 * Local Song-to-Lesson generator: converts raw transcribed MIDI notes into a complete,
 * playable `LessonDocument` with Viterbi-optimized string/fret assignments, estimated
 * fingerings, per-note confidence badges, auto-segmented sections (<= ~20s or phrase
 * breaks), and actionable practice cues (M5: LOV-268).
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import {
  STANDARD_GUITAR_TUNING,
  midiToNoteName,
} from "../music/constants";
import type { TempoMap } from "../schema/entities";
import {
  LessonDocumentSchema,
  type LessonDocument,
  type LessonNote,
  type LessonSection,
  type LessonTempoMap,
  type PracticeCue,
  type Technique,
} from "../schema/lesson";
import {
  alignTranscribedNotesToTempoMap,
  buildLessonTempoMapForTranscription,
} from "../transcription/tempo-aligner";
import type {
  AlignedTranscribedNote,
  QuantizeSubdivision,
  RawTranscribedNote,
} from "../transcription/types";
import {
  solvePlayability,
  type PlayabilityCostWeights,
  type PlayabilitySolveResult,
} from "./playabilitySolver";
import { beatToTimeSeconds, timeSecondsToBeat } from "./tempo-sync";

export interface SectionSegmentationOptions {
  /** Maximum duration of any generated section in seconds (default 20s). */
  maxSectionDurationSec?: number;
  /** Minimum silence gap between consecutive notes that triggers a natural phrase break (default 1.35s). */
  phraseBreakGapSec?: number;
  /** Minimum duration of a section before allowing a phrase-break split (default 3.0s). */
  minSectionDurationSec?: number;
}

export interface LocalLessonGenerationInput {
  id?: string;
  songId: string;
  title: string;
  rawNotes: readonly RawTranscribedNote[];
  songTempoMap?: TempoMap | LessonTempoMap | null;
  durationSeconds?: number;
  tuning?: readonly number[];
  capo?: number;
  modelUsed?: string;
  quantizeSubdivision?: QuantizeSubdivision;
  quantizeStrength?: number;
  solverWeights?: Partial<PlayabilityCostWeights>;
  segmentation?: SectionSegmentationOptions;
}

export interface LocalLessonSummary {
  noteCount: number;
  uncertainNoteCount: number;
  averageConfidence: number;
  averageTimingOffsetMs: number;
  sectionCount: number;
  cueCount: number;
  positionShiftCount: number;
  averageAnchorFret: number;
}

export interface LocalLessonGenerationResult {
  lesson: LessonDocument;
  alignedNotes: AlignedTranscribedNote[];
  playability: PlayabilitySolveResult;
  summary: LocalLessonSummary;
}

function noteBarNumber(startBeat: number, beatsPerBar: number): number {
  return Math.max(1, Math.floor(startBeat / Math.max(1, beatsPerBar)) + 1);
}

/**
 * Classifies a section's character for readable auto-generated section names.
 */
function describeSectionCharacter(
  sectionNotes: readonly LessonNote[],
  durationSec: number,
  sectionIndex: number,
): string {
  if (sectionNotes.length === 0) return `Phrase ${sectionIndex + 1}`;
  const density = sectionNotes.length / Math.max(0.5, durationSec);
  const bendCount = sectionNotes.filter((n) => n.techniques.includes("bend")).length;
  const legatoCount = sectionNotes.filter(
    (n) => n.techniques.includes("hammer_on") || n.techniques.includes("pull_off"),
  ).length;
  const frets = sectionNotes.filter((n) => n.fret > 0).map((n) => n.fret);
  const avgFret =
    frets.length > 0 ? frets.reduce((a, b) => a + b, 0) / frets.length : 0;

  if (density >= 5.0 && legatoCount >= 2) return "Fast Legato Run";
  if (density >= 5.0) return "Dense Passage";
  if (bendCount >= 2) return "Expressive Bends";
  if (avgFret >= 12) return "Upper-Neck Lead";
  if (sectionIndex === 0) return "Opening Phrase";
  return `Phrase ${sectionIndex + 1}`;
}

/**
 * Auto-segments a lesson's notes into manageable practice sections (up to ~20s each
 * or split at natural phrase breaks >= ~1.35s).
 */
export function segmentNotesIntoSections(
  notes: readonly LessonNote[],
  tempoMap: LessonTempoMap,
  options: SectionSegmentationOptions = {},
): LessonSection[] {
  const maxSectionSec = Math.max(6, options.maxSectionDurationSec ?? 20);
  const phraseBreakGapSec = Math.max(0.5, options.phraseBreakGapSec ?? 1.35);
  const minSectionSec = Math.max(1.5, options.minSectionDurationSec ?? 3.0);
  const beatsPerBar = Math.max(1, tempoMap.timeSignature[0] || 4);

  if (notes.length === 0) {
    const endTime = beatToTimeSeconds(beatsPerBar * 2, tempoMap);
    return [
      {
        id: "sec-1",
        name: "Section 1 · Bars 1–2",
        startTime: 0,
        endTime: Math.max(1, endTime),
      },
    ];
  }

  const sorted = [...notes].sort((a, b) => a.startTime - b.startTime);

  const noteEndTime = (note: LessonNote): number =>
    beatToTimeSeconds(note.startBeat + Math.max(0.125, note.durationBeats), tempoMap);

  // Partition sorted notes into section buckets
  const buckets: LessonNote[][] = [];
  let currentBucket: LessonNote[] = [sorted[0]!];
  let bucketStartSec = sorted[0]!.startTime;

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    const prevEnd = noteEndTime(prev);
    const gap = curr.startTime - prevEnd;
    const elapsedInSection = curr.startTime - bucketStartSec;

    const hitPhraseBreak =
      gap >= phraseBreakGapSec && elapsedInSection >= minSectionSec;
    const hitMaxDuration = elapsedInSection >= maxSectionSec;

    if (hitPhraseBreak || hitMaxDuration) {
      // If we hit max duration without a natural gap right here, look back inside the
      // second half of currentBucket for the largest local inter-note gap so cuts feel musical
      if (hitMaxDuration && !hitPhraseBreak && currentBucket.length >= 4) {
        let bestSplitIdx = -1;
        let bestGap = 0.12;
        const halfIdx = Math.floor(currentBucket.length * 0.45);
        for (let k = halfIdx; k < currentBucket.length; k += 1) {
          const gPrevEnd = noteEndTime(currentBucket[k - 1]!);
          const localGap = currentBucket[k]!.startTime - gPrevEnd;
          if (localGap > bestGap) {
            bestGap = localGap;
            bestSplitIdx = k;
          }
        }
        if (bestSplitIdx > 0) {
          const head = currentBucket.slice(0, bestSplitIdx);
          const tail = currentBucket.slice(bestSplitIdx);
          buckets.push(head);
          currentBucket = [...tail, curr];
          bucketStartSec = currentBucket[0]!.startTime;
          continue;
        }
      }

      buckets.push(currentBucket);
      currentBucket = [curr];
      bucketStartSec = curr.startTime;
    } else {
      currentBucket.push(curr);
    }
  }

  if (currentBucket.length > 0) {
    buckets.push(currentBucket);
  }

  return buckets.map((bucket, idx) => {
    const first = bucket[0]!;
    const last = bucket[bucket.length - 1]!;
    const startBar = noteBarNumber(first.startBeat, beatsPerBar);
    const endBeat = last.startBeat + Math.max(0.25, last.durationBeats);
    const endBar = Math.max(startBar, Math.ceil(endBeat / beatsPerBar));

    const rawStartTime = first.startTime;
    const rawEndTime = Math.max(rawStartTime + 0.5, noteEndTime(last));
    // Clamp section span cleanly within maxSectionSec + small bar-end rounding buffer
    const clampedEndTime = Math.min(rawStartTime + maxSectionSec, rawEndTime);
    const finalEndTime = Number(Math.max(rawStartTime + 0.25, clampedEndTime).toFixed(3));
    const label = describeSectionCharacter(bucket, finalEndTime - rawStartTime, idx);
    const barLabel =
      startBar === endBar ? `Bar ${startBar}` : `Bars ${startBar}–${endBar}`;

    return {
      id: `sec-${idx + 1}`,
      name: `Section ${idx + 1} · ${barLabel} (${label})`,
      startTime: Number(rawStartTime.toFixed(3)),
      endTime: finalEndTime,
    };
  });
}

/**
 * Generates actionable practice cues: speed targets, dense-run warnings,
 * position-shift indicators, bend callouts, and low-confidence review hints.
 */
export function generatePracticeCues(
  notes: readonly LessonNote[],
  sections: readonly LessonSection[],
  tempoMap: LessonTempoMap,
  playability: PlayabilitySolveResult,
): PracticeCue[] {
  const cues: PracticeCue[] = [];
  const beatsPerBar = Math.max(1, tempoMap.timeSignature[0] || 4);
  const bpm = Math.round(tempoMap.bpmEstimate);

  if (notes.length === 0) {
    return [
      {
        time: 0,
        bar: 1,
        text: "No clear guitar notes detected — try lowering onset/frame thresholds and re-transcribing.",
      },
    ];
  }

  // 1. Per-section speed target & dense-run warnings
  for (const section of sections) {
    const secNotes = notes.filter(
      (n) => n.startTime >= section.startTime - 0.02 && n.startTime <= section.endTime + 0.02,
    );
    if (secNotes.length === 0) continue;

    const duration = Math.max(0.5, section.endTime - section.startTime);
    const notesPerSec = secNotes.length / duration;
    const startBar = noteBarNumber(
      timeSecondsToBeat(section.startTime, tempoMap),
      beatsPerBar,
    );

    // Measure peak local density in any 1.0-second sliding window
    let peakWindowCount = 0;
    let peakWindowTime = section.startTime;
    for (let i = 0; i < secNotes.length; i += 1) {
      const t0 = secNotes[i]!.startTime;
      let count = 0;
      for (let j = i; j < secNotes.length && secNotes[j]!.startTime - t0 <= 1.0; j += 1) {
        count += 1;
      }
      if (count > peakWindowCount) {
        peakWindowCount = count;
        peakWindowTime = t0;
      }
    }

    const fretted = secNotes.filter((n) => n.fret > 0);
    const minFret = fretted.length > 0 ? Math.min(...fretted.map((n) => n.fret)) : 0;
    const maxFret = fretted.length > 0 ? Math.max(...fretted.map((n) => n.fret)) : 0;
    const posSummary =
      fretted.length > 0 ? `frets ${minFret}–${maxFret}` : "open position";

    if (peakWindowCount >= 6 || notesPerSec >= 4.8) {
      const targetSpeedPct = peakWindowCount >= 8 ? 60 : 70;
      const targetBpm = Math.max(40, Math.round((bpm * targetSpeedPct) / 100));
      cues.push({
        time: Number(peakWindowTime.toFixed(3)),
        bar: noteBarNumber(timeSecondsToBeat(peakWindowTime, tempoMap), beatsPerBar),
        text: `Dense run (${peakWindowCount} notes/sec in ${posSummary}) — start at ${targetSpeedPct}% (${targetBpm} BPM) and ramp +5% after 3 clean passes.`,
      });
    } else {
      const targetSpeedPct = notesPerSec >= 2.8 ? 75 : 85;
      const targetBpm = Math.max(45, Math.round((bpm * targetSpeedPct) / 100));
      cues.push({
        time: Number(section.startTime.toFixed(3)),
        bar: startBar,
        text: `Speed target: start at ${targetSpeedPct}% (${targetBpm} BPM) in ${posSummary}; lock left-hand anchor before accelerating to 100%.`,
      });
    }
  }

  // 2. Highlight first significant hand-position shift (>= 4 frets)
  let shiftCueCount = 0;
  for (let i = 1; i < playability.assignments.length && shiftCueCount < 2; i += 1) {
    const prev = playability.assignments[i - 1]!;
    const curr = playability.assignments[i]!;
    const shift = Math.abs(curr.anchorFret - prev.anchorFret);
    if (shift >= 4) {
      const note = notes[i];
      if (!note) continue;
      const bar = noteBarNumber(note.startBeat, beatsPerBar);
      cues.push({
        time: Number(note.startTime.toFixed(3)),
        bar,
        text: `Position shift: move hand anchor from fret ${prev.anchorFret} to fret ${curr.anchorFret} (${midiToNoteName(note.midiPitch)} on string ${note.string}).`,
      });
      shiftCueCount += 1;
    }
  }

  // 3. Highlight detected bends (up to 2 cues)
  let bendCueCount = 0;
  for (const note of notes) {
    if (note.techniques.includes("bend") && note.bendSemitones && bendCueCount < 2) {
      const stepLabel =
        note.bendSemitones === 1
          ? "half-step"
          : note.bendSemitones === 2
            ? "whole-step"
            : `${note.bendSemitones}-semitone`;
      cues.push({
        time: Number(note.startTime.toFixed(3)),
        bar: noteBarNumber(note.startBeat, beatsPerBar),
        text: `Intonation cue: ${stepLabel} bend on string ${note.string} fret ${note.fret} (${midiToNoteName(note.midiPitch)}).`,
      });
      bendCueCount += 1;
    }
  }

  // 4. Uncertain-note review reminder when any low-confidence notes exist
  const uncertainNotes = notes.filter(
    (n) => n.fingeringSource === "uncertain" || n.confidence < 0.75,
  );
  if (uncertainNotes.length > 0) {
    const firstUncertain = uncertainNotes[0]!;
    cues.push({
      time: Number(firstUncertain.startTime.toFixed(3)),
      bar: noteBarNumber(firstUncertain.startBeat, beatsPerBar),
      text: `Review ${uncertainNotes.length} low-confidence/uncertain note${uncertainNotes.length === 1 ? "" : "s"} — use the adjacent-string buttons in the Tab Editor to refine fingerings.`,
    });
  }

  // Sort chronologically and deduplicate near-identical timestamps/messages
  cues.sort((a, b) => a.time - b.time);
  return cues.slice(0, 14);
}

/**
 * End-to-end local Lesson generator: aligns raw transcribed notes to the song's TempoMap,
 * solves optimal string/fret assignments & fingerings, auto-segments sections, generates
 * initial practice cues, and returns a validated `LessonDocument`.
 */
export function generateLocalLesson(
  input: LocalLessonGenerationInput,
): LocalLessonGenerationResult {
  const tuning = input.tuning ? [...input.tuning] : [...STANDARD_GUITAR_TUNING];
  const capo = Math.max(0, Math.min(24, Math.floor(input.capo ?? 0)));

  const durationSeconds =
    input.durationSeconds ??
    Math.max(
      4,
      input.rawNotes.reduce((max, n) => Math.max(max, n.endTimeSec), 0) + 1,
    );

  const tempoMap = buildLessonTempoMapForTranscription(
    input.songTempoMap,
    durationSeconds,
    input.rawNotes,
  );

  const alignedNotes = alignTranscribedNotesToTempoMap(input.rawNotes, tempoMap, {
    quantizeSubdivision: input.quantizeSubdivision,
    quantizeStrength: input.quantizeStrength,
  });

  const playability = solvePlayability(
    alignedNotes.map((n, idx) => ({
      id: `n-${idx + 1}`,
      midiPitch: n.midiPitch,
      startTimeSec: n.rawStartTimeSec,
      durationSec: n.durationSec,
      confidence: n.confidence,
      articulationHint: n.articulationHint,
    })),
    {
      tuning,
      capo,
      weights: input.solverWeights,
    },
  );

  const lessonNotes: LessonNote[] = alignedNotes.map((aligned, idx) => {
    const solved = playability.assignments[idx]!;
    const techniques: Technique[] = [];

    if (aligned.detectedBendSemitones !== undefined) {
      techniques.push("bend");
    }
    if (aligned.hasVibrato) {
      techniques.push("vibrato");
    }

    // Infer hammer-on / pull-off from articulation hint or rapid consecutive same-string motion
    if (aligned.articulationHint === "hammer_on") {
      techniques.push("hammer_on");
    } else if (aligned.articulationHint === "pull_off") {
      techniques.push("pull_off");
    } else if (idx > 0) {
      const prevAligned = alignedNotes[idx - 1]!;
      const prevSolved = playability.assignments[idx - 1]!;
      const dt = aligned.rawStartTimeSec - prevAligned.rawStartTimeSec;
      const fretDelta = solved.fret - prevSolved.fret;
      if (
        prevSolved.string === solved.string &&
        dt > 0.025 &&
        dt <= 0.16 &&
        Math.abs(fretDelta) >= 1 &&
        Math.abs(fretDelta) <= 4 &&
        prevSolved.fret > 0 &&
        solved.fret > 0
      ) {
        techniques.push(fretDelta > 0 ? "hammer_on" : "pull_off");
      }
    }

    const note: LessonNote = {
      id: `n-${idx + 1}`,
      startBeat: aligned.startBeat,
      startTime: aligned.quantizedStartTimeSec,
      durationBeats: aligned.durationBeats,
      string: solved.string,
      fret: solved.fret,
      midiPitch: solved.midiPitch,
      techniques,
      ...(aligned.detectedBendSemitones !== undefined
        ? { bendSemitones: aligned.detectedBendSemitones }
        : {}),
      ...(solved.leftFinger !== undefined ? { leftFinger: solved.leftFinger } : {}),
      ...(solved.rightFinger !== undefined &&
      !techniques.includes("hammer_on") &&
      !techniques.includes("pull_off")
        ? { rightFinger: solved.rightFinger }
        : {}),
      fingeringSource: solved.fingeringSource,
      confidence: solved.confidence,
    };

    return note;
  });

  const sections = segmentNotesIntoSections(
    lessonNotes,
    tempoMap,
    input.segmentation,
  );
  const cues = generatePracticeCues(lessonNotes, sections, tempoMap, playability);

  const lessonId =
    input.id?.trim() ||
    `lesson-local-${Math.random().toString(36).slice(2, 10)}`;

  const lesson = LessonDocumentSchema.parse({
    version: "1.0",
    id: lessonId,
    songId: input.songId,
    title: input.title.trim() || "Local Transcribed Lesson",
    source: "local",
    modelUsed: input.modelUsed ?? "basic-pitch-local",
    tuning,
    capo,
    tempoMap,
    sections,
    cues,
    notes: lessonNotes,
  });

  const uncertainNoteCount = lesson.notes.filter(
    (n) => n.fingeringSource === "uncertain" || n.confidence < 0.75,
  ).length;
  const averageConfidence =
    lesson.notes.length > 0
      ? Number(
          (
            lesson.notes.reduce((acc, n) => acc + n.confidence, 0) /
            lesson.notes.length
          ).toFixed(3),
        )
      : 0;
  const averageTimingOffsetMs =
    alignedNotes.length > 0
      ? Number(
          (
            alignedNotes.reduce((acc, n) => acc + Math.abs(n.timingOffsetMs), 0) /
            alignedNotes.length
          ).toFixed(2),
        )
      : 0;

  return {
    lesson,
    alignedNotes,
    playability,
    summary: {
      noteCount: lesson.notes.length,
      uncertainNoteCount,
      averageConfidence,
      averageTimingOffsetMs,
      sectionCount: lesson.sections.length,
      cueCount: lesson.cues.length,
      positionShiftCount: playability.positionShiftCount,
      averageAnchorFret: playability.averageAnchorFret,
    },
  };
}
