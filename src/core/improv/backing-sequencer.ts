/**
 * Pure TypeScript MIDI / Built-in Backing Track Sequencer (M7: LOV-274).
 *
 * Consumes the exact same `Progression` (`bars_json`) as the Phrase Generator
 * and produces groove-matched drums, bass, keys, and optional guitar demo preview
 * events synced to beats & tempo, plus a lookahead window scheduler that scales
 * smoothly across 25%-100% playback speed.
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import type { BackingTrack, Progression } from "../schema/entities";
import type { LessonNote } from "../schema/lesson";
import { buildChordVoicingMidi } from "../theory/chords";
import {
  flattenProgressionTimeline,
  type ImprovStyleId,
  type ProgressionChordSpan,
  type ProgressionTimeline,
} from "../theory/progressions";

export type BackingChannel = "drums" | "bass" | "keys" | "guitar";

export interface BackingChannelMix {
  drums: { muted: boolean; volume: number };
  bass: { muted: boolean; volume: number };
  keys: { muted: boolean; volume: number };
  guitar: { muted: boolean; volume: number };
}

export const DEFAULT_BACKING_MIX: BackingChannelMix = {
  drums: { muted: false, volume: 0.82 },
  bass: { muted: false, volume: 0.8 },
  keys: { muted: false, volume: 0.65 },
  guitar: { muted: false, volume: 0.78 },
};

/** General MIDI Percussion notes used by the built-in backing engine. */
export const GM_DRUM_NOTES = {
  KICK: 36,
  RIM_GHOST: 37,
  SNARE: 38,
  CLOSED_HAT: 42,
  OPEN_HAT: 46,
  RIDE: 51,
} as const;

export interface BackingMidiEvent {
  id: string;
  channel: BackingChannel;
  midiPitch: number;
  startBeat: number;
  durationBeats: number;
  velocity: number; // 0..1
  techniques?: readonly string[];
  bendSemitones?: number;
}

export interface BackingArrangement {
  progressionId: string;
  style: ImprovStyleId;
  tempoBpm: number;
  beatsPerBar: number;
  totalBars: number;
  totalBeats: number;
  totalDurationSec: number;
  timeline: ProgressionTimeline;
  events: BackingMidiEvent[];
}

export interface ScheduledBackingEvent extends BackingMidiEvent {
  /** Absolute cycle index (0, 1, 2...) when looping. */
  cycleIndex: number;
  /** Exact musical beat relative to song/progression start. */
  scheduledBeat: number;
  /** Offset in seconds from the start of the scheduled window at current speed. */
  offsetInWindowSec: number;
  /** Real-time playback duration in seconds scaled by playback speed. */
  durationSec: number;
}

// ---------------------------------------------------------------------------
// Style Drum Groove Templates (per 4-beat bar)
// ---------------------------------------------------------------------------

interface DrumHitTemplate {
  offset: number;
  pitch: number;
  velocity: number;
}

const DRUM_PATTERNS: Record<ImprovStyleId, readonly DrumHitTemplate[]> = {
  tight_funk: [
    // Kick: syncopated 16th pocket
    { offset: 0, pitch: GM_DRUM_NOTES.KICK, velocity: 0.95 },
    { offset: 0.75, pitch: GM_DRUM_NOTES.KICK, velocity: 0.72 },
    { offset: 2.5, pitch: GM_DRUM_NOTES.KICK, velocity: 0.88 },
    { offset: 3.25, pitch: GM_DRUM_NOTES.KICK, velocity: 0.74 },
    // Snare: crisp 2 & 4 + 16th ghost notes
    { offset: 1.0, pitch: GM_DRUM_NOTES.SNARE, velocity: 0.92 },
    { offset: 1.75, pitch: GM_DRUM_NOTES.RIM_GHOST, velocity: 0.38 },
    { offset: 2.25, pitch: GM_DRUM_NOTES.RIM_GHOST, velocity: 0.35 },
    { offset: 3.0, pitch: GM_DRUM_NOTES.SNARE, velocity: 0.94 },
    { offset: 3.75, pitch: GM_DRUM_NOTES.RIM_GHOST, velocity: 0.4 },
    // Hi-hat: driving 16th pulse with open-hat lift on & of 4
    { offset: 0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.65 },
    { offset: 0.25, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.38 },
    { offset: 0.5, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.58 },
    { offset: 0.75, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.4 },
    { offset: 1.0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.62 },
    { offset: 1.25, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.36 },
    { offset: 1.5, pitch: GM_DRUM_NOTES.OPEN_HAT, velocity: 0.54 },
    { offset: 2.0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.65 },
    { offset: 2.25, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.38 },
    { offset: 2.5, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.58 },
    { offset: 2.75, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.4 },
    { offset: 3.0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.62 },
    { offset: 3.25, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.36 },
    { offset: 3.5, pitch: GM_DRUM_NOTES.OPEN_HAT, velocity: 0.56 },
  ],

  smooth_jazz: [
    // Feathered jazz kick
    { offset: 0, pitch: GM_DRUM_NOTES.KICK, velocity: 0.62 },
    { offset: 2.0, pitch: GM_DRUM_NOTES.KICK, velocity: 0.5 },
    // Ride cymbal swing feel
    { offset: 0, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.72 },
    { offset: 1.0, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.65 },
    { offset: 1.67, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.52 },
    { offset: 2.0, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.7 },
    { offset: 3.0, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.66 },
    { offset: 3.67, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.54 },
    // Crisp hi-hat chick on 2 & 4 + light rim comp
    { offset: 1.0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.62 },
    { offset: 2.67, pitch: GM_DRUM_NOTES.RIM_GHOST, velocity: 0.42 },
    { offset: 3.0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.64 },
  ],

  fusion_legato: [
    // Modern linear fusion groove
    { offset: 0, pitch: GM_DRUM_NOTES.KICK, velocity: 0.9 },
    { offset: 1.5, pitch: GM_DRUM_NOTES.KICK, velocity: 0.76 },
    { offset: 2.25, pitch: GM_DRUM_NOTES.KICK, velocity: 0.8 },
    { offset: 1.0, pitch: GM_DRUM_NOTES.SNARE, velocity: 0.88 },
    { offset: 2.75, pitch: GM_DRUM_NOTES.RIM_GHOST, velocity: 0.44 },
    { offset: 3.0, pitch: GM_DRUM_NOTES.SNARE, velocity: 0.9 },
    { offset: 3.5, pitch: GM_DRUM_NOTES.RIM_GHOST, velocity: 0.42 },
    // Tight 8th ride/hat pulse
    { offset: 0, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.68 },
    { offset: 0.5, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.48 },
    { offset: 1.0, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.64 },
    { offset: 1.5, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.48 },
    { offset: 2.0, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.68 },
    { offset: 2.5, pitch: GM_DRUM_NOTES.OPEN_HAT, velocity: 0.54 },
    { offset: 3.0, pitch: GM_DRUM_NOTES.RIDE, velocity: 0.64 },
    { offset: 3.5, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.5 },
  ],

  singing_rock: [
    // Solid rock backbeat
    { offset: 0, pitch: GM_DRUM_NOTES.KICK, velocity: 0.96 },
    { offset: 2.0, pitch: GM_DRUM_NOTES.KICK, velocity: 0.84 },
    { offset: 2.5, pitch: GM_DRUM_NOTES.KICK, velocity: 0.82 },
    { offset: 1.0, pitch: GM_DRUM_NOTES.SNARE, velocity: 0.95 },
    { offset: 3.0, pitch: GM_DRUM_NOTES.SNARE, velocity: 0.96 },
    // Steady 8th hi-hat
    { offset: 0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.7 },
    { offset: 0.5, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.52 },
    { offset: 1.0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.66 },
    { offset: 1.5, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.52 },
    { offset: 2.0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.7 },
    { offset: 2.5, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.54 },
    { offset: 3.0, pitch: GM_DRUM_NOTES.CLOSED_HAT, velocity: 0.66 },
    { offset: 3.5, pitch: GM_DRUM_NOTES.OPEN_HAT, velocity: 0.58 },
  ],
};

// ---------------------------------------------------------------------------
// Arrangement Builder
// ---------------------------------------------------------------------------

function buildBassEventsForSpan(
  span: ProgressionChordSpan,
  nextSpan: ProgressionChordSpan | null,
  style: ImprovStyleId,
  idPrefix: string,
): BackingMidiEvent[] {
  const { bassMidi } = buildChordVoicingMidi(span.parsed);
  const fifthMidi = bassMidi + 7 <= 55 ? bassMidi + 7 : bassMidi - 5;
  const octaveMidi = bassMidi + 12 <= 58 ? bassMidi + 12 : bassMidi;
  const nextBassMidi = nextSpan
    ? buildChordVoicingMidi(nextSpan.parsed).bassMidi
    : bassMidi;
  const approachMidi =
    nextBassMidi > bassMidi ? nextBassMidi - 1 : nextBassMidi + 1;

  const events: BackingMidiEvent[] = [];
  const dur = span.beats;

  if (style === "smooth_jazz") {
    // Walking bass line: quarter-note steps resolving into next chord
    const steps = Math.max(1, Math.round(dur));
    const walkPitches = [bassMidi, bassMidi + (span.parsed.quality === "minor" ? 3 : 4), fifthMidi, approachMidi];
    for (let i = 0; i < steps; i += 1) {
      const pitch =
        i === steps - 1 && steps >= 2
          ? approachMidi
          : walkPitches[i % walkPitches.length]!;
      events.push({
        id: `${idPrefix}-b-${i}`,
        channel: "bass",
        midiPitch: pitch,
        startBeat: Number((span.startBeat + i).toFixed(4)),
        durationBeats: 0.9,
        velocity: i === 0 ? 0.85 : 0.72,
      });
    }
  } else if (style === "tight_funk") {
    // Syncopated octave/fifth funk bass pocket
    const pattern: Array<{ off: number; pitch: number; d: number; v: number }> = [
      { off: 0, pitch: bassMidi, d: 0.4, v: 0.92 },
      { off: 0.75, pitch: octaveMidi, d: 0.22, v: 0.76 },
      { off: 1.5, pitch: fifthMidi, d: 0.35, v: 0.78 },
      { off: 2.0, pitch: bassMidi, d: 0.35, v: 0.86 },
      { off: 2.5, pitch: bassMidi + 10 <= 58 ? bassMidi + 10 : fifthMidi, d: 0.25, v: 0.74 },
      { off: 3.25, pitch: approachMidi, d: 0.4, v: 0.8 },
    ];
    pattern
      .filter((p) => p.off < dur - 0.05)
      .forEach((p, idx) => {
        events.push({
          id: `${idPrefix}-b-${idx}`,
          channel: "bass",
          midiPitch: p.pitch,
          startBeat: Number((span.startBeat + p.off).toFixed(4)),
          durationBeats: Math.min(p.d, dur - p.off),
          velocity: p.v,
        });
      });
  } else if (style === "fusion_legato") {
    const pattern: Array<{ off: number; pitch: number; d: number; v: number }> = [
      { off: 0, pitch: bassMidi, d: 1.35, v: 0.88 },
      { off: 1.5, pitch: fifthMidi, d: 0.45, v: 0.76 },
      { off: 2.25, pitch: octaveMidi, d: 0.6, v: 0.78 },
      { off: 3.5, pitch: approachMidi, d: 0.45, v: 0.74 },
    ];
    pattern
      .filter((p) => p.off < dur - 0.05)
      .forEach((p, idx) => {
        events.push({
          id: `${idPrefix}-b-${idx}`,
          channel: "bass",
          midiPitch: p.pitch,
          startBeat: Number((span.startBeat + p.off).toFixed(4)),
          durationBeats: Math.min(p.d, dur - p.off),
          velocity: p.v,
        });
      });
  } else {
    // singing_rock: solid pulsing root-5th bass
    const steps = Math.max(1, Math.round(dur * 2));
    for (let i = 0; i < steps; i += 1) {
      const off = i * 0.5;
      const isLast = i === steps - 1 && steps >= 4;
      const pitch = isLast ? approachMidi : i % 4 === 2 ? fifthMidi : bassMidi;
      events.push({
        id: `${idPrefix}-b-${i}`,
        channel: "bass",
        midiPitch: pitch,
        startBeat: Number((span.startBeat + off).toFixed(4)),
        durationBeats: 0.45,
        velocity: i === 0 ? 0.9 : i % 2 === 0 ? 0.76 : 0.62,
      });
    }
  }

  return events;
}

function buildKeysEventsForSpan(
  span: ProgressionChordSpan,
  style: ImprovStyleId,
  idPrefix: string,
): BackingMidiEvent[] {
  const { keysMidi } = buildChordVoicingMidi(span.parsed);
  const events: BackingMidiEvent[] = [];
  const dur = span.beats;

  let hits: Array<{ off: number; d: number; v: number }>;
  if (style === "tight_funk") {
    hits = [
      { off: 0, d: 0.35, v: 0.78 },
      { off: 0.75, d: 0.22, v: 0.62 },
      { off: 1.5, d: 0.3, v: 0.72 },
      { off: 2.5, d: 0.35, v: 0.68 },
      { off: 3.5, d: 0.25, v: 0.6 },
    ];
  } else if (style === "smooth_jazz") {
    hits = [
      { off: 0, d: 1.25, v: 0.7 },
      { off: 1.5, d: 1.0, v: 0.62 },
      { off: 3.0, d: 0.85, v: 0.58 },
    ];
  } else if (style === "fusion_legato") {
    hits = [
      { off: 0, d: 1.8, v: 0.72 },
      { off: 2.5, d: 1.35, v: 0.64 },
    ];
  } else {
    hits = [
      { off: 0, d: 1.9, v: 0.74 },
      { off: 2.0, d: 1.9, v: 0.64 },
    ];
  }

  hits
    .filter((h) => h.off < dur - 0.05)
    .forEach((h, hIdx) => {
      const clampedDur = Math.max(0.15, Math.min(h.d, dur - h.off));
      keysMidi.forEach((midi, vIdx) => {
        events.push({
          id: `${idPrefix}-k-${hIdx}-${vIdx}`,
          channel: "keys",
          midiPitch: midi,
          startBeat: Number((span.startBeat + h.off).toFixed(4)),
          durationBeats: clampedDur,
          velocity: h.v,
        });
      });
    });

  return events;
}

/**
 * Build a complete multi-instrument MIDI backing arrangement (drums, bass, keys,
 * plus optional guitar demo preview) directly from a `Progression` and active phrase.
 */
export function buildBackingArrangement(options: {
  progression: Pick<Progression, "id" | "bars_json">;
  style: ImprovStyleId;
  tempoBpm: number;
  phraseNotes?: readonly LessonNote[];
  beatsPerBar?: number;
}): BackingArrangement {
  const beatsPerBar = options.beatsPerBar ?? 4;
  const timeline = flattenProgressionTimeline(
    options.progression,
    options.tempoBpm,
    beatsPerBar,
  );

  const events: BackingMidiEvent[] = [];

  // 1. Drums per bar
  const drumTemplate = DRUM_PATTERNS[options.style];
  for (let barIdx = 0; barIdx < timeline.totalBars; barIdx += 1) {
    const barStart = barIdx * beatsPerBar;
    drumTemplate.forEach((hit, idx) => {
      if (hit.offset < beatsPerBar) {
        events.push({
          id: `drum-${barIdx}-${idx}`,
          channel: "drums",
          midiPitch: hit.pitch,
          startBeat: Number((barStart + hit.offset).toFixed(4)),
          durationBeats: 0.2,
          velocity: hit.velocity,
        });
      }
    });
  }

  // 2. Bass & Keys per chord span
  timeline.spans.forEach((span, idx) => {
    const nextSpan =
      timeline.spans[(idx + 1) % timeline.spans.length] ?? null;
    events.push(
      ...buildBassEventsForSpan(span, nextSpan, options.style, `s${idx}`),
    );
    events.push(...buildKeysEventsForSpan(span, options.style, `s${idx}`));
  });

  // 3. Optional Guitar Demo Preview channel (audition the generated phrase!)
  if (options.phraseNotes && options.phraseNotes.length > 0) {
    options.phraseNotes.forEach((note, idx) => {
      if (note.startBeat < timeline.totalBeats) {
        events.push({
          id: `gtr-${note.id || idx}`,
          channel: "guitar",
          midiPitch: note.midiPitch,
          startBeat: note.startBeat,
          durationBeats: Math.max(0.125, note.durationBeats),
          velocity: note.techniques.includes("ghost")
            ? 0.35
            : note.techniques.includes("palm_mute")
              ? 0.65
              : 0.85,
          techniques: note.techniques,
          ...(note.bendSemitones !== undefined
            ? { bendSemitones: note.bendSemitones }
            : {}),
        });
      }
    });
  }

  events.sort((a, b) => a.startBeat - b.startBeat);

  return {
    progressionId: options.progression.id,
    style: options.style,
    tempoBpm: timeline.tempoBpm,
    beatsPerBar,
    totalBars: timeline.totalBars,
    totalBeats: timeline.totalBeats,
    totalDurationSec: timeline.totalDurationSec,
    timeline,
    events,
  };
}

/**
 * Pure lookahead window scheduler: returns all backing MIDI events falling inside
 * `[windowStartSec, windowEndSec)` in progression-time, converted cleanly into
 * real-time offsets scaled by `speedPercent` (25%..100%) so backing playback stays
 * sample-aligned with the transport bar and alphaTab cursor at any speed.
 */
export function scheduleBackingWindow(options: {
  arrangement: BackingArrangement;
  windowStartSec: number;
  windowEndSec: number;
  speedPercent: number;
  loopEnabled: boolean;
  loopStartSec?: number;
  loopEndSec?: number;
}): ScheduledBackingEvent[] {
  const { arrangement } = options;
  if (
    arrangement.totalBeats <= 0 ||
    arrangement.totalDurationSec <= 0 ||
    options.windowEndSec <= options.windowStartSec
  ) {
    return [];
  }

  const speedRatio = Math.max(0.25, Math.min(1.0, options.speedPercent / 100));
  const secPerBeatAtBase = 60 / arrangement.tempoBpm;
  const secPerBeatAtSpeed = secPerBeatAtBase / speedRatio;

  const loopStart = options.loopEnabled
    ? Math.max(0, options.loopStartSec ?? 0)
    : 0;
  const loopEnd = options.loopEnabled
    ? Math.min(
        arrangement.totalDurationSec,
        options.loopEndSec && options.loopEndSec > loopStart + 0.1
          ? options.loopEndSec
          : arrangement.totalDurationSec,
      )
    : arrangement.totalDurationSec;

  const loopSpanSec = Math.max(0.25, loopEnd - loopStart);
  const startBeatWindow = options.windowStartSec / secPerBeatAtBase;
  const endBeatWindow = options.windowEndSec / secPerBeatAtBase;

  const scheduled: ScheduledBackingEvent[] = [];

  if (!options.loopEnabled) {
    for (const ev of arrangement.events) {
      if (ev.startBeat >= startBeatWindow && ev.startBeat < endBeatWindow) {
        const evSecBase = ev.startBeat * secPerBeatAtBase;
        const offsetInWindowSec = (evSecBase - options.windowStartSec) / speedRatio;
        scheduled.push({
          ...ev,
          cycleIndex: 0,
          scheduledBeat: ev.startBeat,
          offsetInWindowSec: Math.max(0, offsetInWindowSec),
          durationSec: Math.max(0.04, ev.durationBeats * secPerBeatAtSpeed),
        });
      }
    }
    return scheduled;
  }

  // Loop-aware scheduling across loop boundaries
  const loopStartBeat = loopStart / secPerBeatAtBase;
  const loopEndBeat = loopEnd / secPerBeatAtBase;
  const spanSec = options.windowEndSec - options.windowStartSec;

  // Map windowStartSec into [loopStart, loopEnd)
  const relStart =
    options.windowStartSec >= loopStart
      ? ((options.windowStartSec - loopStart) % loopSpanSec) + loopStart
      : loopStart;
  const cycleIndex =
    options.windowStartSec >= loopStart
      ? Math.floor((options.windowStartSec - loopStart) / loopSpanSec)
      : 0;

  const seg1StartBeat = relStart / secPerBeatAtBase;
  const seg1EndSec = Math.min(loopEnd, relStart + spanSec);
  const seg1EndBeat = seg1EndSec / secPerBeatAtBase;

  for (const ev of arrangement.events) {
    if (
      ev.startBeat >= loopStartBeat - 1e-4 &&
      ev.startBeat < loopEndBeat - 1e-4 &&
      ev.startBeat >= seg1StartBeat - 1e-5 &&
      ev.startBeat < seg1EndBeat - 1e-5
    ) {
      const evSecBase = ev.startBeat * secPerBeatAtBase;
      const offsetInWindowSec = Math.max(0, (evSecBase - relStart) / speedRatio);
      scheduled.push({
        ...ev,
        cycleIndex,
        scheduledBeat: ev.startBeat,
        offsetInWindowSec,
        durationSec: Math.max(0.04, ev.durationBeats * secPerBeatAtSpeed),
      });
    }
  }

  // If the lookahead slice crosses loopEnd, wrap the remainder from loopStart
  const remainderSec = relStart + spanSec - loopEnd;
  if (remainderSec > 1e-4) {
    const seg2EndBeat = (loopStart + remainderSec) / secPerBeatAtBase;
    const firstPartSec = loopEnd - relStart;
    for (const ev of arrangement.events) {
      if (
        ev.startBeat >= loopStartBeat - 1e-5 &&
        ev.startBeat < seg2EndBeat - 1e-5
      ) {
        const evSecBase = ev.startBeat * secPerBeatAtBase;
        const offsetInWindowSec = Math.max(
          0,
          (firstPartSec + (evSecBase - loopStart)) / speedRatio,
        );
        scheduled.push({
          ...ev,
          cycleIndex: cycleIndex + 1,
          scheduledBeat: ev.startBeat,
          offsetInWindowSec,
          durationSec: Math.max(0.04, ev.durationBeats * secPerBeatAtSpeed),
        });
      }
    }
  }

  return scheduled;
}

/**
 * Construct a valid SQLite `BackingTrack` entity (`source: "builtin"`) representing
 * a progression's tempo and independent instrument mix configuration.
 */
export function createBuiltinBackingTrackEntity(options: {
  id?: string;
  progressionId: string;
  tempo: number;
  key: string;
  mix?: BackingChannelMix;
}): BackingTrack {
  const mix = options.mix ?? DEFAULT_BACKING_MIX;
  return {
    id: options.id ?? `bt-builtin-${options.progressionId}`,
    source: "builtin",
    progression_id: options.progressionId,
    riff_attempt_id: null,
    stems_json: [
      { channel: "drums", muted: mix.drums.muted, volume: mix.drums.volume },
      { channel: "bass", muted: mix.bass.muted, volume: mix.bass.volume },
      { channel: "keys", muted: mix.keys.muted, volume: mix.keys.volume },
      { channel: "guitar", muted: mix.guitar.muted, volume: mix.guitar.volume },
    ],
    tempo: Math.max(40, Math.min(260, Math.round(options.tempo))),
    key: options.key,
  };
}
