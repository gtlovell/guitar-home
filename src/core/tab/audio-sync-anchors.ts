/**
 * Pure TypeScript Section/Bar Audio Alignment Anchor engine (M12 / LOV-288).
 * Syncs an imported Guitar Pro / MusicXML / ASCII tab to an imported audio track
 * by warping `TempoMap.beats` piecewise-linearly across user-defined `(bar, beat) -> audioTimeSec`
 * anchors and resynchronizing all notes, multi-track notes, sections, and cues.
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import { estimateMedianBpmFromBeats } from "../audio/tempo-map";
import type { Marker } from "../schema/entities";
import {
  LessonDocumentSchema,
  type LessonDocument,
  type LessonTempoMap,
  type TabAudioSyncAnchor,
  type TempoBeat,
} from "../schema/lesson";
import { beatToTimeSeconds, getTotalLessonBars } from "./tempo-sync";

export interface ApplySyncAnchorsOptions {
  songDurationSeconds?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function anchorToAbsoluteBeat(
  anchor: Pick<TabAudioSyncAnchor, "bar" | "beat">,
  beatsPerBar: number,
): number {
  return Math.max(0, (anchor.bar - 1) * beatsPerBar + (anchor.beat - 1));
}

/**
 * Generates a warped `TempoBeat[]` grid whose anchored bars hit their exact `audioTimeSec`
 * timestamps via piecewise-linear interpolation, preserving smooth tempo drift between sections.
 */
export function buildAnchoredTempoMap(
  baseTempoMap: LessonTempoMap,
  anchors: readonly TabAudioSyncAnchor[],
  totalBars: number,
  options: ApplySyncAnchorsOptions = {},
): LessonTempoMap {
  const beatsPerBar = Math.max(1, baseTempoMap.timeSignature[0] || 4);
  const fallbackBeatDur = 60 / clamp(baseTempoMap.bpmEstimate || 120, 20, 360);

  const normalizedAnchors = [...anchors]
    .filter((a) => Number.isFinite(a.audioTimeSec) && a.audioTimeSec >= 0 && a.bar >= 1)
    .map((a) => ({
      ...a,
      absBeat: anchorToAbsoluteBeat(a, beatsPerBar),
    }))
    .sort((a, b) => a.absBeat - b.absBeat);

  // Deduplicate anchors targeting the same absolute beat (keep latest)
  const deduped: Array<TabAudioSyncAnchor & { absBeat: number }> = [];
  for (const a of normalizedAnchors) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.absBeat - a.absBeat) < 1e-4) {
      deduped[deduped.length - 1] = a;
    } else {
      deduped.push(a);
    }
  }

  if (deduped.length === 0) {
    return baseTempoMap;
  }

  const maxAnchoredBar = Math.max(totalBars, ...deduped.map((a) => a.bar + 1));
  const totalBeatsCount = Math.max(beatsPerBar, maxAnchoredBar * beatsPerBar);

  // Compute monotonic beat timestamps
  const beats: TempoBeat[] = [];

  if (deduped.length === 1) {
    const single = deduped[0]!;
    const oldAnchorTime = beatToTimeSeconds(single.absBeat, baseTempoMap);
    const shift = single.audioTimeSec - oldAnchorTime;

    for (let abs = 0; abs < totalBeatsCount; abs += 1) {
      const baseTime = beatToTimeSeconds(abs, baseTempoMap);
      const t = Math.max(0, baseTime + shift);
      beats.push({
        time: Number(t.toFixed(4)),
        bar: Math.floor(abs / beatsPerBar) + 1,
        beat: (abs % beatsPerBar) + 1,
      });
    }
  } else {
    // Enforce strictly non-decreasing audio times across anchors
    const monotonicAnchors = [deduped[0]!];
    for (let i = 1; i < deduped.length; i += 1) {
      const cur = deduped[i]!;
      const prev = monotonicAnchors[monotonicAnchors.length - 1]!;
      const minTime = prev.audioTimeSec + Math.max(0.05, (cur.absBeat - prev.absBeat) * 0.12);
      monotonicAnchors.push({
        ...cur,
        audioTimeSec: Math.max(cur.audioTimeSec, minTime),
      });
    }

    const first = monotonicAnchors[0]!;
    const second = monotonicAnchors[1]!;
    const leadBeatDur =
      second.absBeat > first.absBeat
        ? (second.audioTimeSec - first.audioTimeSec) / (second.absBeat - first.absBeat)
        : fallbackBeatDur;

    const last = monotonicAnchors[monotonicAnchors.length - 1]!;
    const prevLast = monotonicAnchors[monotonicAnchors.length - 2]!;
    const tailBeatDur =
      last.absBeat > prevLast.absBeat
        ? (last.audioTimeSec - prevLast.audioTimeSec) / (last.absBeat - prevLast.absBeat)
        : fallbackBeatDur;

    for (let abs = 0; abs < totalBeatsCount; abs += 1) {
      let t: number;
      if (abs <= first.absBeat) {
        t = Math.max(0, first.audioTimeSec - (first.absBeat - abs) * leadBeatDur);
      } else if (abs >= last.absBeat) {
        t = last.audioTimeSec + (abs - last.absBeat) * tailBeatDur;
      } else {
        // Find segment [lo, lo + 1] enclosing abs
        let segIdx = 0;
        for (let k = 0; k < monotonicAnchors.length - 1; k += 1) {
          if (
            abs >= monotonicAnchors[k]!.absBeat &&
            abs <= monotonicAnchors[k + 1]!.absBeat
          ) {
            segIdx = k;
            break;
          }
        }
        const a = monotonicAnchors[segIdx]!;
        const b = monotonicAnchors[segIdx + 1]!;
        const span = Math.max(1e-4, b.absBeat - a.absBeat);
        const frac = (abs - a.absBeat) / span;
        t = a.audioTimeSec + frac * (b.audioTimeSec - a.audioTimeSec);
      }

      if (
        options.songDurationSeconds !== undefined &&
        options.songDurationSeconds > 0 &&
        t > options.songDurationSeconds + 4
      ) {
        break;
      }

      beats.push({
        time: Number(t.toFixed(4)),
        bar: Math.floor(abs / beatsPerBar) + 1,
        beat: (abs % beatsPerBar) + 1,
      });
    }
  }

  return {
    bpmEstimate: estimateMedianBpmFromBeats(beats, baseTempoMap.bpmEstimate),
    timeSignature: baseTempoMap.timeSignature,
    beats: beats.length > 0 ? beats : [{ time: 0, bar: 1, beat: 1 }],
  };
}

/**
 * Applies section/bar alignment anchors to a `LessonDocument`, warping its `TempoMap.beats`
 * and resynchronizing all notes (including multi-track notes), sections, and cues.
 */
export function applyTabAudioSyncAnchors(
  lesson: LessonDocument,
  anchors: readonly TabAudioSyncAnchor[],
  options: ApplySyncAnchorsOptions = {},
): LessonDocument {
  const totalBars = getTotalLessonBars(lesson);
  const nextTempoMap = buildAnchoredTempoMap(
    lesson.tempoMap,
    anchors,
    totalBars,
    options,
  );
  const beatsPerBar = Math.max(1, nextTempoMap.timeSignature[0] || 4);

  const resyncNotes = (notes: LessonDocument["notes"]) =>
    notes.map((n) => ({
      ...n,
      startTime: beatToTimeSeconds(n.startBeat, nextTempoMap),
    }));

  const nextTracks = lesson.tracks?.map((track) => ({
    ...track,
    notes: resyncNotes(track.notes),
  }));

  const nextCues = lesson.cues.map((cue) => ({
    ...cue,
    time:
      cue.bar !== undefined
        ? beatToTimeSeconds((cue.bar - 1) * beatsPerBar, nextTempoMap)
        : cue.time,
  }));

  return LessonDocumentSchema.parse({
    ...lesson,
    tempoMap: nextTempoMap,
    notes: resyncNotes(lesson.notes),
    ...(nextTracks ? { tracks: nextTracks } : {}),
    cues: nextCues,
    syncAnchors: [...anchors].sort((a, b) => a.bar - b.bar || a.beat - b.beat),
  });
}

/**
 * Helper to derive initial bar alignment anchors by pairing a lesson's section boundaries
 * with an imported song's audio Markers (in chronological order).
 */
export function deriveSyncAnchorsFromSongMarkers(
  lesson: LessonDocument,
  markers: readonly Marker[],
): TabAudioSyncAnchor[] {
  if (markers.length === 0) return [];
  const sortedMarkers = [...markers].sort((a, b) => a.start_time - b.start_time);
  const beatsPerBar = Math.max(1, lesson.tempoMap.timeSignature[0] || 4);
  const totalBars = getTotalLessonBars(lesson);

  return sortedMarkers.map((marker, idx) => {
    const sec = lesson.sections[idx];
    const bar = sec
      ? Math.max(
          1,
          Math.min(
            totalBars,
            Math.round(
              (sec.startTime * (lesson.tempoMap.bpmEstimate / 60)) / beatsPerBar,
            ) + 1,
          ),
        )
      : Math.min(totalBars, idx * 4 + 1);

    return {
      id: `anchor-marker-${marker.id}`,
      bar,
      beat: 1,
      audioTimeSec: Number(marker.start_time.toFixed(3)),
      label: marker.name,
    };
  });
}
