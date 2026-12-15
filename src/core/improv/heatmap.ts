/**
 * Pure TypeScript Chord-Tone Fretboard Heatmap generator (M7: LOV-274).
 *
 * Computes fretboard overlays highlighting current-chord roots, 3rds/7ths,
 * extensions, pentatonic tones, blue note (b5), bend targets, and style "hot zones",
 * updating dynamically on every chord change.
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import {
  MAX_FRET,
  MIN_FRET,
  STANDARD_GUITAR_TUNING,
  stringFretToMidi,
} from "../music/constants";
import {
  mod12,
  pitchClassToName,
  SCALE_DEFINITIONS,
  type ParsedChord,
  type ScaleId,
} from "../theory/chords";
import type { ImprovStyleId } from "../theory/progressions";
import { IMPROV_STYLE_PROFILES } from "./types";

export type HeatmapRole =
  | "root"
  | "chord_tone"
  | "tension"
  | "pentatonic"
  | "blue_note"
  | "bend_target"
  | "scale"
  | "avoid";

export interface ImprovHeatmapCell {
  string: number; // 1..6
  fret: number; // 0..24
  midiPitch: number;
  pitchClass: number;
  noteName: string;
  role: HeatmapRole;
  /** Concise interval label for fretboard dot (e.g. "R", "b3", "7", "#11", "b5", "↑1"). */
  label: string;
  /** Visual emphasis 0..1 (higher inside style hot zone & for guide tones). */
  intensity: number;
  /** True when cell sits inside the active fret block + style preferred strings. */
  isHotZone: boolean;
  /** Optional bend-up hint when bending 1 or 2 semitones reaches a chord tone. */
  bendHint?: {
    semitones: 1 | 2;
    targetDegree: string;
    targetNoteName: string;
  };
}

export interface HeatmapLayerVisibility {
  roots: boolean;
  chordTones: boolean;
  extensions: boolean;
  pentatonic: boolean;
  blueNote: boolean;
  bendTargets: boolean;
  hotZoneOnly: boolean;
}

export const DEFAULT_HEATMAP_VISIBILITY: HeatmapLayerVisibility = {
  roots: true,
  chordTones: true,
  extensions: true,
  pentatonic: true,
  blueNote: true,
  bendTargets: true,
  hotZoneOnly: false,
};

export interface ChordHeatmapResult {
  chordSymbol: string;
  scaleId: ScaleId;
  scaleName: string;
  cells: ImprovHeatmapCell[];
  hotZoneRange: {
    minFret: number;
    maxFret: number;
    allowedStrings: number[];
  };
  chordTip: string;
}

/**
 * Compute the full chord-tone fretboard heatmap for any `ParsedChord`, `ImprovStyleId`,
 * and active fret position block.
 */
export function buildChordFretboardHeatmap(options: {
  chord: ParsedChord;
  style: ImprovStyleId;
  fretBlock: { minFret: number; maxFret: number };
  allowedStrings?: readonly number[];
  scaleOverride?: ScaleId;
  tuning?: readonly number[];
  capo?: number;
  visibility?: Partial<HeatmapLayerVisibility>;
}): ChordHeatmapResult {
  const tuning = options.tuning ?? STANDARD_GUITAR_TUNING;
  const capo = Math.max(0, Math.min(MAX_FRET - 1, Math.floor(options.capo ?? 0)));
  const vis: HeatmapLayerVisibility = {
    ...DEFAULT_HEATMAP_VISIBILITY,
    ...(options.visibility ?? {}),
  };

  const styleProfile = IMPROV_STYLE_PROFILES[options.style];
  const primaryScale =
    options.scaleOverride ??
    options.chord.compatibleScales.find((s) =>
      styleProfile.preferredScaleOrder.includes(s.id),
    )?.id ??
    options.chord.compatibleScales[0]?.id ??
    "dorian";

  const scaleDef = SCALE_DEFINITIONS[primaryScale];
  const rootPc = options.chord.rootPitchClass;
  const scalePcs = new Set(scaleDef.intervals.map((iv) => mod12(rootPc + iv)));
  const pentatonicPcs = new Set(
    scaleDef.pentatonicIntervals.map((iv) => mod12(rootPc + iv)),
  );
  const blueNotePc = mod12(rootPc + scaleDef.blueNoteInterval);

  const chordTonePcs = new Set(options.chord.chordTonePitchClasses);
  const extensionPcs = new Set(options.chord.extensionPitchClasses);

  const hotStrings = new Set(
    options.allowedStrings && options.allowedStrings.length > 0
      ? options.allowedStrings
      : styleProfile.preferredStrings,
  );

  const minFret = Math.max(MIN_FRET, Math.min(MAX_FRET - 1, Math.floor(options.fretBlock.minFret)));
  const maxFret = Math.max(minFret + 1, Math.min(MAX_FRET, Math.floor(options.fretBlock.maxFret)));

  const cells: ImprovHeatmapCell[] = [];

  for (let str = 1; str <= tuning.length; str += 1) {
    for (let fret = MIN_FRET; fret <= MAX_FRET; fret += 1) {
      const midiPitch = stringFretToMidi(str, fret, tuning, capo);
      const pc = mod12(midiPitch);
      const noteName = pitchClassToName(pc);
      const isHotZone =
        fret >= minFret && fret <= maxFret && hotStrings.has(str);

      if (vis.hotZoneOnly && !isHotZone) {
        continue;
      }

      // Determine bend target potential (strings 1-3, fretted >= 2, bends 1 or 2 semitones to R/3/5/7)
      let bendHint: ImprovHeatmapCell["bendHint"];
      if (str <= 3 && fret >= 2 && scalePcs.has(pc)) {
        const up2Pc = mod12(pc + 2);
        const up1Pc = mod12(pc + 1);
        const target2 = options.chord.toneRoleMap[up2Pc];
        const target1 = options.chord.toneRoleMap[up1Pc];
        if (target2 && (target2.role === "root" || target2.role === "third" || target2.role === "fifth" || target2.role === "seventh")) {
          bendHint = {
            semitones: 2,
            targetDegree: target2.degreeLabel,
            targetNoteName: pitchClassToName(up2Pc),
          };
        } else if (target1 && (target1.role === "root" || target1.role === "third" || target1.role === "seventh")) {
          bendHint = {
            semitones: 1,
            targetDegree: target1.degreeLabel,
            targetNoteName: pitchClassToName(up1Pc),
          };
        }
      }

      // Assign highest-priority heatmap role
      const toneInfo = options.chord.toneRoleMap[pc];
      let role: HeatmapRole | null = null;
      let label = noteName;
      let baseIntensity = 0.45;

      if (pc === rootPc) {
        if (!vis.roots) continue;
        role = "root";
        label = "R";
        baseIntensity = 0.92;
      } else if (
        toneInfo &&
        (toneInfo.role === "third" || toneInfo.role === "seventh" || toneInfo.role === "fifth" || toneInfo.role === "bass")
      ) {
        if (!vis.chordTones) continue;
        role = "chord_tone";
        label = toneInfo.degreeLabel;
        baseIntensity = toneInfo.role === "third" || toneInfo.role === "seventh" ? 0.84 : 0.72;
      } else if (extensionPcs.has(pc) && toneInfo) {
        if (!vis.extensions) continue;
        role = "tension";
        label = toneInfo.degreeLabel;
        baseIntensity = 0.76;
      } else if (pc === blueNotePc && !chordTonePcs.has(pc)) {
        if (!vis.blueNote) continue;
        role = "blue_note";
        label = "b5";
        baseIntensity = 0.7;
      } else if (
        bendHint &&
        vis.bendTargets &&
        (options.style === "singing_rock" || options.style === "fusion_legato" || isHotZone)
      ) {
        role = "bend_target";
        label = bendHint.semitones === 2 ? "↑1" : "↑½";
        baseIntensity = 0.74;
      } else if (pentatonicPcs.has(pc)) {
        if (!vis.pentatonic) continue;
        role = "pentatonic";
        label = noteName;
        baseIntensity = 0.56;
      } else if (scalePcs.has(pc)) {
        if (!vis.pentatonic) continue;
        role = "scale";
        label = noteName;
        baseIntensity = 0.4;
      }

      if (!role) continue;

      const intensity = Number(
        Math.max(
          0.22,
          Math.min(0.96, isHotZone ? baseIntensity : baseIntensity * 0.58),
        ).toFixed(2),
      );

      cells.push({
        string: str,
        fret,
        midiPitch,
        pitchClass: pc,
        noteName,
        role,
        label,
        intensity,
        isHotZone,
        ...(bendHint ? { bendHint } : {}),
      });
    }
  }

  const guideNames = options.chord.degrees
    .filter((d) => d.role === "third" || d.role === "seventh")
    .map((d) => `${pitchClassToName(d.pitchClass)} (${d.degreeLabel})`)
    .join(", ");

  const extNames = options.chord.degrees
    .filter((d) => d.role === "extension")
    .map((d) => `${pitchClassToName(d.pitchClass)} (${d.degreeLabel})`)
    .join(", ");

  const chordTip = [
    `${options.chord.symbol}: ${options.chord.root} ${scaleDef.name}.`,
    guideNames ? `Guide tones: ${guideNames}.` : "",
    extNames ? `Color extensions: ${extNames}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    chordSymbol: options.chord.symbol,
    scaleId: primaryScale,
    scaleName: `${options.chord.root} ${scaleDef.name}`,
    cells,
    hotZoneRange: {
      minFret,
      maxFret,
      allowedStrings: Array.from(hotStrings).sort((a, b) => a - b),
    },
    chordTip,
  };
}
