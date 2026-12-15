import type { LessonDocument, LessonTempoMap, TempoBeat } from "../schema/lesson";

export interface BarTimeBounds {
  bar: number;
  startBeat: number;
  endBeat: number;
  startTime: number;
  endTime: number;
}

function getBeatsPerBar(tempoMap: LessonTempoMap): number {
  return Math.max(1, tempoMap.timeSignature[0] || 4);
}

/**
 * Convert a TempoBeat entry { bar, beat } to a 0-based absolute beat index.
 */
export function tempoBeatToAbsoluteBeat(
  entry: TempoBeat,
  beatsPerBar: number,
): number {
  return Math.max(0, (entry.bar - 1) * beatsPerBar + (entry.beat - 1));
}

/**
 * Convert a 0-based continuous beat position (e.g. LessonNote.startBeat)
 * to audio timeline seconds using piecewise-linear interpolation over TempoMap.beats.
 * Preserves non-uniform tempo drift while extrapolating smoothly past the last beat.
 */
export function beatToTimeSeconds(
  beat: number,
  tempoMap: LessonTempoMap,
): number {
  const safeBeat = Math.max(0, beat);
  const beatsPerBar = getBeatsPerBar(tempoMap);
  const fallbackBeatDur = 60 / Math.max(20, Math.min(360, tempoMap.bpmEstimate || 120));
  const sortedBeats = tempoMap.beats;

  if (sortedBeats.length === 0) {
    return Number((safeBeat * fallbackBeatDur).toFixed(4));
  }

  const mapped = sortedBeats
    .map((b) => ({
      absBeat: tempoBeatToAbsoluteBeat(b, beatsPerBar),
      time: b.time,
    }))
    .sort((a, b) => a.absBeat - b.absBeat);

  const first = mapped[0]!;
  if (safeBeat <= first.absBeat) {
    const dt = (first.absBeat - safeBeat) * fallbackBeatDur;
    return Number(Math.max(0, first.time - dt).toFixed(4));
  }

  const last = mapped[mapped.length - 1]!;
  if (safeBeat >= last.absBeat) {
    let tailBeatDur = fallbackBeatDur;
    if (mapped.length >= 2) {
      const prev = mapped[mapped.length - 2]!;
      const beatSpan = last.absBeat - prev.absBeat;
      if (beatSpan > 0 && last.time > prev.time) {
        tailBeatDur = (last.time - prev.time) / beatSpan;
      }
    }
    return Number((last.time + (safeBeat - last.absBeat) * tailBeatDur).toFixed(4));
  }

  // Binary search for segment [lo, lo + 1] enclosing safeBeat
  let lo = 0;
  let hi = mapped.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if ((mapped[mid]?.absBeat ?? 0) <= safeBeat) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = mapped[lo]!;
  const b = mapped[lo + 1]!;
  const span = b.absBeat - a.absBeat;
  if (span <= 0) {
    return Number(a.time.toFixed(4));
  }
  const frac = (safeBeat - a.absBeat) / span;
  return Number((a.time + frac * (b.time - a.time)).toFixed(4));
}

/**
 * Inverse mapping: convert audio timeline seconds to 0-based continuous musical beat
 * using the lesson's TempoMap.
 */
export function timeSecondsToBeat(
  timeSeconds: number,
  tempoMap: LessonTempoMap,
): number {
  const safeTime = Math.max(0, timeSeconds);
  const beatsPerBar = getBeatsPerBar(tempoMap);
  const fallbackBeatDur = 60 / Math.max(20, Math.min(360, tempoMap.bpmEstimate || 120));
  const sortedBeats = tempoMap.beats;

  if (sortedBeats.length === 0) {
    return safeTime / fallbackBeatDur;
  }

  const mapped = sortedBeats
    .map((b) => ({
      absBeat: tempoBeatToAbsoluteBeat(b, beatsPerBar),
      time: b.time,
    }))
    .sort((a, b) => a.time - b.time);

  const first = mapped[0]!;
  if (safeTime <= first.time) {
    const beatDelta = (first.time - safeTime) / fallbackBeatDur;
    return Math.max(0, first.absBeat - beatDelta);
  }

  const last = mapped[mapped.length - 1]!;
  if (safeTime >= last.time) {
    let tailBeatDur = fallbackBeatDur;
    if (mapped.length >= 2) {
      const prev = mapped[mapped.length - 2]!;
      const beatSpan = last.absBeat - prev.absBeat;
      if (beatSpan > 0 && last.time > prev.time) {
        tailBeatDur = (last.time - prev.time) / beatSpan;
      }
    }
    return last.absBeat + (safeTime - last.time) / Math.max(0.05, tailBeatDur);
  }

  let lo = 0;
  let hi = mapped.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if ((mapped[mid]?.time ?? 0) <= safeTime) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const a = mapped[lo]!;
  const b = mapped[lo + 1]!;
  const dt = b.time - a.time;
  if (dt <= 0) {
    return a.absBeat;
  }
  const frac = (safeTime - a.time) / dt;
  return a.absBeat + frac * (b.absBeat - a.absBeat);
}

/**
 * Compute exact musical beat and audio time boundaries for a 1-based bar number.
 */
export function getBarTimeBounds(
  barNumber: number,
  tempoMap: LessonTempoMap,
): BarTimeBounds {
  const safeBar = Math.max(1, Math.floor(barNumber));
  const beatsPerBar = getBeatsPerBar(tempoMap);
  const startBeat = (safeBar - 1) * beatsPerBar;
  const endBeat = safeBar * beatsPerBar;
  const startTime = beatToTimeSeconds(startBeat, tempoMap);
  const endTime = beatToTimeSeconds(endBeat, tempoMap);
  return {
    bar: safeBar,
    startBeat,
    endBeat,
    startTime,
    endTime: Math.max(startTime + 0.1, endTime),
  };
}

/**
 * Compute inclusive audio time bounds for a range of 1-based bars [startBar..endBar].
 */
export function getBarRangeTimeBounds(
  startBar: number,
  endBar: number,
  tempoMap: LessonTempoMap,
): {
  startBar: number;
  endBar: number;
  startTime: number;
  endTime: number;
} {
  const loBar = Math.max(1, Math.floor(Math.min(startBar, endBar)));
  const hiBar = Math.max(loBar, Math.floor(Math.max(startBar, endBar)));
  const lo = getBarTimeBounds(loBar, tempoMap);
  const hi = getBarTimeBounds(hiBar, tempoMap);
  return {
    startBar: loBar,
    endBar: hiBar,
    startTime: lo.startTime,
    endTime: Math.max(lo.startTime + 0.25, hi.endTime),
  };
}

/**
 * Determine total bar count needed to display all notes, tempoMap beats, sections, and cues.
 */
export function getTotalLessonBars(lesson: LessonDocument): number {
  const beatsPerBar = getBeatsPerBar(lesson.tempoMap);
  let maxBar = 1;

  for (const b of lesson.tempoMap.beats) {
    if (b.bar > maxBar) maxBar = b.bar;
  }

  for (const n of lesson.notes) {
    const endBeat = n.startBeat + Math.max(0.0625, n.durationBeats);
    const noteBar = Math.max(1, Math.ceil(endBeat / beatsPerBar));
    if (noteBar > maxBar) maxBar = noteBar;
  }

  for (const sec of lesson.sections) {
    const endBeat = timeSecondsToBeat(sec.endTime, lesson.tempoMap);
    const secBar = Math.max(1, Math.ceil(Math.max(0.01, endBeat) / beatsPerBar));
    if (secBar > maxBar) maxBar = secBar;
  }

  for (const cue of lesson.cues) {
    if (cue.bar && cue.bar > maxBar) {
      maxBar = cue.bar;
    }
  }

  return Math.max(1, maxBar);
}
