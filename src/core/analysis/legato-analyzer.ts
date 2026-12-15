/**
 * Offline guitar legato analyzer.
 * Summarizes hammer-on / pull-off runs (pitch transitions without pick transient),
 * inter-onset interval (IOI) variance, and note-to-note amplitude evenness.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

export type NoteArticulation = "picked" | "hammer_on" | "pull_off";

export interface LegatoNoteSummary {
  id: string;
  startTimeSec: number;
  endTimeSec: number;
  articulation: NoteArticulation;
  rmsDb: number;
  lowConfidence: boolean;
}

export interface LegatoRunMetrics {
  noteIds: string[];
  startTimeSec: number;
  endTimeSec: number;
  noteCount: number;
  hammerOnCount: number;
  pullOffCount: number;
  interOnsetIntervalsMs: number[];
  meanIoiMs: number;
  ioiStdDevMs: number;
  ioiCv: number;
  amplitudeDbValues: number[];
  amplitudeStdDevDb: number;
  timingEvenness: number; // 0-100
  amplitudeEvenness: number; // 0-100
  overallEvenness: number; // 0-100
}

export interface LegatoAnalysis {
  runs: LegatoRunMetrics[];
  totalNotes: number;
  pickedCount: number;
  hammerOnCount: number;
  pullOffCount: number;
  legatoTransitionCount: number;
  meanIoiMs: number | null;
  ioiStdDevMs: number | null;
  amplitudeStdDevDb: number | null;
  timingEvenness: number | null;
  amplitudeEvenness: number | null;
  overallEvenness: number | null;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values: readonly number[]): number {
  if (values.length <= 1) return 0;
  const avg = mean(values);
  let sumSq = 0;
  for (const v of values) {
    const d = v - avg;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / values.length);
}

function scoreRun(notes: readonly LegatoNoteSummary[]): LegatoRunMetrics {
  const ioisMs: number[] = [];
  for (let i = 1; i < notes.length; i += 1) {
    const dtMs = (notes[i]!.startTimeSec - notes[i - 1]!.startTimeSec) * 1000;
    if (dtMs > 0) {
      ioisMs.push(Number(dtMs.toFixed(2)));
    }
  }

  const meanIoiMs = mean(ioisMs);
  const ioiStdDevMs = stdDev(ioisMs);
  const ioiCv = meanIoiMs > 1e-3 ? ioiStdDevMs / meanIoiMs : 0;

  const ampDbs = notes.map((n) => Number(n.rmsDb.toFixed(2)));
  const ampSdDb = stdDev(ampDbs);

  // Timing evenness: CV = 0 -> 100; CV >= 0.35 -> 0
  const timingEvenness = Math.max(0, Math.min(100, 100 * (1 - ioiCv / 0.35)));
  // Amplitude evenness: SD = 0 dB -> 100; SD >= 8 dB -> 0
  const amplitudeEvenness = Math.max(0, Math.min(100, 100 * (1 - ampSdDb / 8)));
  const overallEvenness = 0.6 * timingEvenness + 0.4 * amplitudeEvenness;

  let hammerOnCount = 0;
  let pullOffCount = 0;
  for (const n of notes) {
    if (n.articulation === "hammer_on") hammerOnCount += 1;
    else if (n.articulation === "pull_off") pullOffCount += 1;
  }

  return {
    noteIds: notes.map((n) => n.id),
    startTimeSec: Number(notes[0]!.startTimeSec.toFixed(4)),
    endTimeSec: Number(notes[notes.length - 1]!.endTimeSec.toFixed(4)),
    noteCount: notes.length,
    hammerOnCount,
    pullOffCount,
    interOnsetIntervalsMs: ioisMs,
    meanIoiMs: Number(meanIoiMs.toFixed(2)),
    ioiStdDevMs: Number(ioiStdDevMs.toFixed(2)),
    ioiCv: Number(ioiCv.toFixed(3)),
    amplitudeDbValues: ampDbs,
    amplitudeStdDevDb: Number(ampSdDb.toFixed(2)),
    timingEvenness: Number(timingEvenness.toFixed(1)),
    amplitudeEvenness: Number(amplitudeEvenness.toFixed(1)),
    overallEvenness: Number(overallEvenness.toFixed(1)),
  };
}

/**
 * Extracts contiguous legato runs and aggregate legato metrics from a segmented note list.
 */
export function analyzeLegato(notes: readonly LegatoNoteSummary[]): LegatoAnalysis {
  let pickedCount = 0;
  let hammerOnCount = 0;
  let pullOffCount = 0;

  for (const n of notes) {
    if (n.articulation === "picked") pickedCount += 1;
    else if (n.articulation === "hammer_on") hammerOnCount += 1;
    else if (n.articulation === "pull_off") pullOffCount += 1;
  }

  // Group runs: a picked note followed by one or more hammer_on/pull_off notes
  const runs: LegatoRunMetrics[] = [];
  let i = 0;
  while (i < notes.length) {
    const startNote = notes[i]!;
    let end = i;
    while (
      end + 1 < notes.length &&
      notes[end + 1]!.articulation !== "picked" &&
      notes[end + 1]!.startTimeSec - notes[end]!.endTimeSec <= 0.12
    ) {
      end += 1;
    }

    const hasLegato = end > i || startNote.articulation !== "picked";
    if (hasLegato && end - i + 1 >= 2) {
      runs.push(scoreRun(notes.slice(i, end + 1)));
    }
    i = end + 1;
  }

  if (runs.length === 0) {
    return {
      runs: [],
      totalNotes: notes.length,
      pickedCount,
      hammerOnCount,
      pullOffCount,
      legatoTransitionCount: hammerOnCount + pullOffCount,
      meanIoiMs: null,
      ioiStdDevMs: null,
      amplitudeStdDevDb: null,
      timingEvenness: null,
      amplitudeEvenness: null,
      overallEvenness: null,
    };
  }

  const allIois = runs.flatMap((r) => r.interOnsetIntervalsMs);
  const avgMeanIoi = mean(allIois);
  const avgIoiSd = mean(runs.map((r) => r.ioiStdDevMs));
  const avgAmpSd = mean(runs.map((r) => r.amplitudeStdDevDb));
  const avgTimingEvenness = mean(runs.map((r) => r.timingEvenness));
  const avgAmpEvenness = mean(runs.map((r) => r.amplitudeEvenness));
  const avgOverallEvenness = mean(runs.map((r) => r.overallEvenness));

  return {
    runs,
    totalNotes: notes.length,
    pickedCount,
    hammerOnCount,
    pullOffCount,
    legatoTransitionCount: hammerOnCount + pullOffCount,
    meanIoiMs: Number(avgMeanIoi.toFixed(2)),
    ioiStdDevMs: Number(avgIoiSd.toFixed(2)),
    amplitudeStdDevDb: Number(avgAmpSd.toFixed(2)),
    timingEvenness: Number(avgTimingEvenness.toFixed(1)),
    amplitudeEvenness: Number(avgAmpEvenness.toFixed(1)),
    overallEvenness: Number(avgOverallEvenness.toFixed(1)),
  };
}
