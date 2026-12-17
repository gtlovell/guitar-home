/**
 * Pure TypeScript mapper from alphaTab's parsed `Score` object (Guitar Pro `.gp`, `.gp5`,
 * `.gpx`, `.gp7` and MusicXML `.xml`, `.musicxml`, `.mxl`) into Guitar Home's internal
 * `LessonDocument` schema with multi-track 4–8 string support and full articulations.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

import { generateRegularBeats } from "../audio/tempo-map";
import {
  MAX_FRET,
  MAX_MIDI_PITCH,
  MIN_MIDI_PITCH,
  STANDARD_GUITAR_TUNING,
  stringFretToMidi,
} from "../music/constants";
import {
  LessonDocumentSchema,
  type BendCurvePoint,
  type GraceType,
  type ImportedTabFormat,
  type LeftFinger,
  type LessonDocument,
  type LessonNote,
  type LessonSection,
  type LessonTempoMap,
  type LessonTrack,
  type LessonTrackInstrument,
  type PracticeCue,
  type SlideType,
  type Technique,
  type TempoBeat,
  type VibratoStyle,
} from "../schema/lesson";
import { beatToTimeSeconds } from "./tempo-sync";

// Structural interfaces matching `@coderline/alphatab`'s Score model without importing alphaTab into src/core/
export interface AlphaTabBendPointLike {
  offset: number; // 0..60
  value: number; // quarter-tones (4 = whole step)
}

export interface AlphaTabNoteLike {
  fret: number;
  string: number; // 1 = lowest string in alphaTab, N = highest string
  realValue?: number;
  isDead?: boolean;
  isGhost?: boolean;
  isPalmMute?: boolean;
  isTieDestination?: boolean;
  isHammerPullOrigin?: boolean;
  hammerPullOrigin?: AlphaTabNoteLike | null;
  hammerPullDestination?: AlphaTabNoteLike | null;
  vibrato?: number; // 0=None, 1=Slight, 2=Wide
  slideOutType?: number; // 0=None, 1=Shift, 2=Legato, 3=OutUp, 4=OutDown
  slideInType?: number; // 0=None, 1=IntoFromBelow, 2=IntoFromAbove
  bendPoints?: readonly AlphaTabBendPointLike[] | null;
  leftHandFinger?: number; // 0=Thumb, 1=Index, 2=Middle, 3=Ring, 4=Pinky
}

export interface AlphaTabBeatLike {
  isRest?: boolean;
  playbackStart?: number; // MIDI ticks within bar (960 ticks = 1 quarter)
  playbackDuration?: number; // MIDI ticks
  duration?: number; // 1, 2, 4, 8, 16, 32, ...
  graceType?: number; // 0=None, 1=OnBeat, 2=BeforeBeat, 3=BendGrace
  brushType?: number;
  pickStroke?: number; // 0=None, 1=Up, 2=Down
  text?: string | null;
  notes: readonly AlphaTabNoteLike[];
}

export interface AlphaTabVoiceLike {
  beats: readonly AlphaTabBeatLike[];
}

export interface AlphaTabBarLike {
  index?: number;
  voices: readonly AlphaTabVoiceLike[];
}

export interface AlphaTabStaffLike {
  capo?: number;
  isPercussion?: boolean;
  stringTuning?: {
    tunings?: readonly number[];
  } | null;
  bars: readonly AlphaTabBarLike[];
}

export interface AlphaTabTrackLike {
  index?: number;
  name?: string;
  shortName?: string;
  staves: readonly AlphaTabStaffLike[];
}

export interface AlphaTabMasterBarLike {
  index?: number;
  timeSignatureNumerator?: number;
  timeSignatureDenominator?: number;
  tempoAutomations?: readonly { value: number }[];
  section?: { text?: string; marker?: string } | null;
  start?: number; // ticks
}

export interface AlphaTabScoreLike {
  title?: string;
  artist?: string;
  tempo?: number;
  masterBars: readonly AlphaTabMasterBarLike[];
  tracks: readonly AlphaTabTrackLike[];
}

export interface MapAlphaTabScoreOptions {
  id?: string;
  songId?: string;
  titleOverride?: string;
  format: Exclude<ImportedTabFormat, "ascii">;
  originalFileName: string;
  originalAssetPath?: string | null;
}

const TICKS_PER_QUARTER = 960;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function mapAlphaTabLeftFinger(raw: number | undefined): LeftFinger | undefined {
  if (raw === 0) return "T";
  if (raw === 1 || raw === 2 || raw === 3 || raw === 4) return raw;
  return undefined;
}

function mapAlphaTabTrackInstrument(
  name: string,
  stringCount: number,
  tuning: readonly number[],
): LessonTrackInstrument {
  const lower = name.toLowerCase();
  if (lower.includes("bass") || (stringCount <= 5 && (tuning[0] ?? 40) < 35)) {
    return "bass";
  }
  if (lower.includes("lead") || lower.includes("solo")) return "lead_guitar";
  if (lower.includes("rhythm")) return "rhythm_guitar";
  if (lower.includes("clean") || lower.includes("jazz")) return "clean_guitar";
  return "guitar";
}

function extractTempoMapFromScore(score: AlphaTabScoreLike): {
  tempoMap: LessonTempoMap;
  barStartBeats: number[];
  barLengthBeats: number[];
} {
  const baseBpm = clamp(score.tempo && score.tempo > 0 ? score.tempo : 112, 20, 360);
  const firstMasterBar = score.masterBars[0];
  const tsNum = clamp(firstMasterBar?.timeSignatureNumerator ?? 4, 1, 16);
  const rawDen = firstMasterBar?.timeSignatureDenominator ?? 4;
  const tsDen = (
    [1, 2, 4, 8, 16].includes(rawDen) ? rawDen : 4
  ) as 1 | 2 | 4 | 8 | 16;

  const masterBars = score.masterBars;
  if (masterBars.length === 0) {
    const beats = generateRegularBeats({
      bpm: baseBpm,
      timeSignature: `${tsNum}/${tsDen}`,
      durationSeconds: 16,
    });
    return {
      tempoMap: {
        bpmEstimate: baseBpm,
        timeSignature: [tsNum, tsDen],
        beats,
      },
      barStartBeats: [0],
      barLengthBeats: [tsNum * (4 / tsDen)],
    };
  }

  const beats: TempoBeat[] = [];
  const barStartBeats: number[] = [];
  const barLengthBeats: number[] = [];

  let currentTime = 0;
  let currentBpm = baseBpm;
  let cumulativeQuarterBeats = 0;

  for (let bIdx = 0; bIdx < masterBars.length; bIdx += 1) {
    const mb = masterBars[bIdx]!;
    const auto = mb.tempoAutomations?.[0];
    if (auto && Number.isFinite(auto.value) && auto.value >= 20 && auto.value <= 360) {
      currentBpm = auto.value;
    }

    const barNum = clamp(mb.timeSignatureNumerator ?? tsNum, 1, 16);
    const barDen = mb.timeSignatureDenominator ?? tsDen;
    const beatUnitQuarters = 4 / Math.max(1, barDen);
    const barQuarters = barNum * beatUnitQuarters;
    const beatDurSec = (60 / currentBpm) * beatUnitQuarters;

    barStartBeats.push(cumulativeQuarterBeats);
    barLengthBeats.push(barQuarters);

    for (let beat = 1; beat <= barNum; beat += 1) {
      beats.push({
        time: Number(currentTime.toFixed(4)),
        bar: bIdx + 1,
        beat,
      });
      currentTime += beatDurSec;
    }

    cumulativeQuarterBeats += barQuarters;
  }

  return {
    tempoMap: {
      bpmEstimate: Number(baseBpm.toFixed(2)),
      timeSignature: [tsNum, tsDen],
      beats: beats.length > 0 ? beats : [{ time: 0, bar: 1, beat: 1 }],
    },
    barStartBeats,
    barLengthBeats,
  };
}

function mapBendPointsToCurve(
  points: readonly AlphaTabBendPointLike[] | null | undefined,
): { bendSemitones: number; bendCurve: BendCurvePoint[] } | null {
  if (!points || points.length < 2) return null;
  const curve: BendCurvePoint[] = [];
  let maxSemi = 0;
  for (const pt of points) {
    const pos = clamp(pt.offset / 60, 0, 1);
    const semi = clamp(pt.value / 2, 0, 4);
    if (semi > maxSemi) maxSemi = semi;
    curve.push({
      position: Number(pos.toFixed(3)),
      semitones: Number(semi.toFixed(2)),
    });
  }
  if (maxSemi <= 0.1) return null;
  // Ensure sorted and <= 16 points
  curve.sort((a, b) => a.position - b.position);
  return {
    bendSemitones: Number(clamp(maxSemi, 0.5, 4).toFixed(2)),
    bendCurve: curve.slice(0, 16),
  };
}

function extractTrack(
  track: AlphaTabTrackLike,
  trackIndex: number,
  tempoMap: LessonTempoMap,
  barStartBeats: readonly number[],
  barLengthBeats: readonly number[],
): LessonTrack | null {
  const staff =
    track.staves.find(
      (s) => !s.isPercussion && (s.stringTuning?.tunings?.length ?? 0) >= 4,
    ) ?? track.staves.find((s) => !s.isPercussion);

  if (!staff) return null;

  // alphaTab tunings are HIGH-to-LOW; Guitar Home stores LOW-to-HIGH (4–8 strings)
  const rawTunings = staff.stringTuning?.tunings ?? [];
  const validTunings = rawTunings
    .filter((m) => Number.isFinite(m) && m >= MIN_MIDI_PITCH && m <= MAX_MIDI_PITCH)
    .map((m) => Math.round(m));

  const tuningLowToHigh =
    validTunings.length >= 4 && validTunings.length <= 8
      ? [...validTunings].reverse()
      : [...STANDARD_GUITAR_TUNING];

  const stringCount = tuningLowToHigh.length;
  const capo = clamp(Math.round(staff.capo ?? 0), 0, MAX_FRET);

  const notes: LessonNote[] = [];
  let noteCounter = 1;

  for (let barIdx = 0; barIdx < staff.bars.length; barIdx += 1) {
    const bar = staff.bars[barIdx]!;
    const barOriginBeat = barStartBeats[barIdx] ?? barIdx * (tempoMap.timeSignature[0] || 4);
    const barSpanBeats = barLengthBeats[barIdx] ?? (tempoMap.timeSignature[0] || 4);
    const voice = bar.voices[0];
    if (!voice) continue;

    let runningLocalBeat = 0;

    for (let beatIdx = 0; beatIdx < voice.beats.length; beatIdx += 1) {
      const beat = voice.beats[beatIdx]!;
      const durBeats =
        beat.playbackDuration && beat.playbackDuration > 0
          ? beat.playbackDuration / TICKS_PER_QUARTER
          : beat.duration && beat.duration > 0
            ? 4 / beat.duration
            : 0.5;

      const localBeat =
        beat.playbackStart !== undefined && beat.playbackStart >= 0
          ? beat.playbackStart / TICKS_PER_QUARTER
          : runningLocalBeat;

      runningLocalBeat = Math.min(barSpanBeats, localBeat + durBeats);

      if (beat.isRest || !beat.notes || beat.notes.length === 0) {
        continue;
      }

      const startBeat = Number(Math.max(0, barOriginBeat + localBeat).toFixed(4));
      const safeDuration = Number(clamp(durBeats, 0.125, 16).toFixed(4));
      const isGrace = (beat.graceType ?? 0) > 0;
      const graceType: GraceType | undefined =
        beat.graceType === 1
          ? "on_beat"
          : beat.graceType === 2 || beat.graceType === 3
            ? "before_beat"
            : undefined;
      const rightFinger =
        beat.pickStroke === 2 ? "down" : beat.pickStroke === 1 ? "up" : undefined;

      for (const n of beat.notes) {
        if (n.isTieDestination) continue;

        // Convert alphaTab 1=lowest..N=highest string into Guitar Home 1=highest..N=lowest
        const rawString = Number.isFinite(n.string) ? Math.round(n.string) : 1;
        const ghString = clamp(stringCount - rawString + 1, 1, stringCount);

        let fret = Number.isFinite(n.fret) ? Math.round(n.fret) : NaN;
        if (!Number.isFinite(fret) && Number.isFinite(n.realValue)) {
          const openMidi = stringFretToMidi(ghString, 0, tuningLowToHigh, capo);
          fret = Math.round(n.realValue! - openMidi);
        }
        const safeFret = clamp(Number.isFinite(fret) ? fret : 0, 0, MAX_FRET);
        const midiPitch = clamp(
          stringFretToMidi(ghString, safeFret, tuningLowToHigh, capo),
          MIN_MIDI_PITCH,
          MAX_MIDI_PITCH,
        );

        const techniques: Technique[] = [];
        const bendMapped = mapBendPointsToCurve(n.bendPoints);
        if (bendMapped) {
          techniques.push("bend");
        }
        let vibratoStyle: VibratoStyle | undefined;
        if ((n.vibrato ?? 0) > 0) {
          techniques.push("vibrato");
          vibratoStyle = n.vibrato === 2 ? "wide" : "slight";
        }

        // Hammer-on / pull-off destination note
        if (n.hammerPullOrigin) {
          const originFret = Number.isFinite(n.hammerPullOrigin.fret)
            ? n.hammerPullOrigin.fret
            : safeFret;
          techniques.push(safeFret >= originFret ? "hammer_on" : "pull_off");
        } else if (n.isHammerPullOrigin && n.hammerPullDestination) {
          // Origin note stays picked; destination carries hammer_on/pull_off
        }

        let slideType: SlideType | undefined;
        if (n.slideOutType === 1) {
          techniques.push("slide");
          slideType = "shift";
        } else if (n.slideOutType === 2) {
          techniques.push("slide");
          slideType = "legato";
        } else if (n.slideOutType === 3) {
          techniques.push("slide");
          slideType = "out_up";
        } else if (n.slideOutType === 4) {
          techniques.push("slide");
          slideType = "out_down";
        } else if (n.slideInType === 1) {
          techniques.push("slide");
          slideType = "into_from_below";
        } else if (n.slideInType === 2) {
          techniques.push("slide");
          slideType = "into_from_above";
        }

        if (n.isPalmMute) techniques.push("palm_mute");
        if (n.isGhost || n.isDead) techniques.push("ghost");
        if (isGrace) techniques.push("grace");

        const leftFinger = mapAlphaTabLeftFinger(n.leftHandFinger);

        notes.push({
          id: `t${trackIndex + 1}-n-${noteCounter++}`,
          startBeat,
          startTime: beatToTimeSeconds(startBeat, tempoMap),
          durationBeats: safeDuration,
          string: ghString,
          fret: safeFret,
          midiPitch,
          techniques: Array.from(new Set(techniques)),
          ...(bendMapped
            ? {
                bendSemitones: bendMapped.bendSemitones,
                bendCurve: bendMapped.bendCurve,
              }
            : {}),
          ...(slideType ? { slideType } : {}),
          ...(vibratoStyle ? { vibratoStyle } : {}),
          ...(graceType ? { graceType } : {}),
          ...(leftFinger !== undefined ? { leftFinger } : {}),
          ...(rightFinger !== undefined ? { rightFinger } : {}),
          fingeringSource: "visible",
          confidence: 1.0,
        });
      }
    }
  }

  notes.sort((a, b) => a.startBeat - b.startBeat || a.string - b.string);
  const cleanName =
    (track.name ?? track.shortName ?? `Track ${trackIndex + 1}`)
      .replace(/\u00a0/g, " ")
      .trim() || `Track ${trackIndex + 1}`;

  return {
    id: `track-${trackIndex + 1}`,
    name: cleanName,
    instrument: mapAlphaTabTrackInstrument(cleanName, stringCount, tuningLowToHigh),
    tuning: tuningLowToHigh,
    capo,
    notes,
  };
}

/**
 * Converts a parsed alphaTab `Score` (from Guitar Pro or MusicXML) into a validated `LessonDocument`.
 */
export function alphaTabScoreToLessonDocument(
  score: AlphaTabScoreLike,
  options: MapAlphaTabScoreOptions,
): LessonDocument {
  const { tempoMap, barStartBeats, barLengthBeats } = extractTempoMapFromScore(score);

  const tracks: LessonTrack[] = [];
  for (let i = 0; i < score.tracks.length; i += 1) {
    const mapped = extractTrack(
      score.tracks[i]!,
      i,
      tempoMap,
      barStartBeats,
      barLengthBeats,
    );
    if (mapped) {
      tracks.push(mapped);
    }
  }

  if (tracks.length === 0) {
    throw new Error(
      "Imported score contains no pitched fretted tracks (4–8 strings).",
    );
  }

  // Prefer the first guitar track that actually has notes as primary active track
  const preferredTrackIdx = Math.max(
    0,
    tracks.findIndex((t) => t.notes.length > 0 && t.instrument !== "bass"),
  );
  const activeTrackIdx =
    tracks[preferredTrackIdx]?.notes.length
      ? preferredTrackIdx
      : Math.max(0, tracks.findIndex((t) => t.notes.length > 0));
  const primaryTrack = tracks[activeTrackIdx] ?? tracks[0]!;

  // Extract sections from masterBars
  const sections: LessonSection[] = [];
  const totalBars = Math.max(1, score.masterBars.length);
  const totalEndBeat =
    (barStartBeats[totalBars - 1] ?? 0) +
    (barLengthBeats[totalBars - 1] ?? (tempoMap.timeSignature[0] || 4));
  const totalEndTime = beatToTimeSeconds(totalEndBeat, tempoMap);

  const rawSections: Array<{ barIdx: number; name: string }> = [];
  score.masterBars.forEach((mb, idx) => {
    const text = (mb.section?.text || mb.section?.marker || "")
      .replace(/\u00a0/g, " ")
      .trim();
    if (text) {
      rawSections.push({ barIdx: idx, name: text });
    }
  });

  if (rawSections.length > 0) {
    for (let i = 0; i < rawSections.length; i += 1) {
      const cur = rawSections[i]!;
      const nextBarIdx =
        i + 1 < rawSections.length ? rawSections[i + 1]!.barIdx : totalBars;
      const startBeat = barStartBeats[cur.barIdx] ?? 0;
      const endBeat =
        nextBarIdx < barStartBeats.length ? barStartBeats[nextBarIdx]! : totalEndBeat;
      const startTime = beatToTimeSeconds(startBeat, tempoMap);
      const endTime = Math.max(startTime, beatToTimeSeconds(endBeat, tempoMap));
      sections.push({
        id: `sec-imp-${i + 1}`,
        name: cur.name,
        startTime,
        endTime,
      });
    }
  } else {
    sections.push({
      id: "sec-imp-1",
      name: "Full Score",
      startTime: 0,
      endTime: Math.max(0.5, totalEndTime),
    });
  }

  const cues: PracticeCue[] = [
    {
      time: 0,
      bar: 1,
      text: `Imported ${options.format.toUpperCase()} (${tracks.length} ${tracks.length === 1 ? "track" : "tracks"}, ${primaryTrack.tuning.length}-string)`,
    },
  ];

  const cleanTitle =
    options.titleOverride?.trim() ||
    (score.title ?? "").replace(/\u00a0/g, " ").trim() ||
    options.originalFileName.replace(/\.[^.]+$/, "") ||
    "Imported Tab";

  const lessonId =
    options.id || `lesson-import-${options.format}-${Date.now().toString(36)}`;

  return LessonDocumentSchema.parse({
    version: "1.0",
    id: lessonId,
    songId: options.songId || `song-import-${lessonId}`,
    title: cleanTitle,
    source: "import",
    tuning: primaryTrack.tuning,
    capo: primaryTrack.capo,
    tempoMap,
    sections,
    cues,
    notes: primaryTrack.notes,
    tracks,
    activeTrackIndex: activeTrackIdx,
    importedSource: {
      format: options.format,
      originalFileName: options.originalFileName,
      originalAssetPath: options.originalAssetPath ?? null,
      trackCount: tracks.length,
    },
  });
}
