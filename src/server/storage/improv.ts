import {
  DEFAULT_BACKING_MIX,
  PRESET_PROGRESSIONS,
  createBuiltinBackingTrackEntity,
  type BackingChannelMix,
  type BackingTrack,
  type GuitarHomeRepository,
  type Progression,
  type ProgressionRecord,
} from "@/core";

const PRESET_IDS = new Set(PRESET_PROGRESSIONS.map((p) => p.id));

export function isPresetProgressionId(id: string): boolean {
  return PRESET_IDS.has(id);
}

/**
 * Idempotently ensure all 6 built-in session progressions and their builtin
 * BackingTrack records exist in SQLite so generated Phrases can reference them
 * cleanly via foreign keys.
 */
export function ensurePresetProgressionsSeeded(
  repository: GuitarHomeRepository,
): void {
  const existingTracks = repository.backingTracks.list();
  const trackByProgId = new Map<string, BackingTrack>();
  for (const bt of existingTracks) {
    if (bt.source === "builtin" && bt.progression_id) {
      trackByProgId.set(bt.progression_id, bt);
    }
  }

  for (const preset of PRESET_PROGRESSIONS) {
    if (!repository.progressions.getById(preset.id)) {
      repository.progressions.create({
        id: preset.id,
        name: preset.name,
        key: preset.key,
        bars_json: preset.bars_json.map((bar) => ({
          chords: bar.chords.map((c) => ({ symbol: c.symbol, beats: c.beats })),
        })),
        style: preset.style,
      });
    }

    if (!trackByProgId.has(preset.id)) {
      const bt = createBuiltinBackingTrackEntity({
        progressionId: preset.id,
        tempo: preset.tempo,
        key: preset.key,
      });
      if (!repository.backingTracks.getById(bt.id)) {
        repository.backingTracks.create(bt);
      }
    }
  }
}

export function extractMixFromBackingTrack(
  bt: BackingTrack | null,
): BackingChannelMix {
  const mix: BackingChannelMix = {
    drums: { ...DEFAULT_BACKING_MIX.drums },
    bass: { ...DEFAULT_BACKING_MIX.bass },
    keys: { ...DEFAULT_BACKING_MIX.keys },
    guitar: { ...DEFAULT_BACKING_MIX.guitar },
  };
  if (!bt) return mix;
  for (const stem of bt.stems_json) {
    const ch = stem.channel;
    if (ch === "drums" || ch === "bass" || ch === "keys" || ch === "guitar") {
      mix[ch] = {
        muted: Boolean(stem.muted),
        volume:
          typeof stem.volume === "number" && Number.isFinite(stem.volume)
            ? Math.max(0, Math.min(1, stem.volume))
            : mix[ch].volume,
      };
    }
  }
  return mix;
}

export interface HydratedProgression extends ProgressionRecord {
  backingTrack: BackingTrack | null;
  mix: BackingChannelMix;
}

export function hydrateProgression(
  progression: Progression,
  backingTrack: BackingTrack | null,
): HydratedProgression {
  const presetMeta = PRESET_PROGRESSIONS.find((p) => p.id === progression.id);
  return {
    ...progression,
    tempo: backingTrack?.tempo ?? presetMeta?.tempo ?? 108,
    timeSignature: presetMeta?.timeSignature ?? [4, 4],
    description: presetMeta?.description,
    isPreset: Boolean(presetMeta),
    backingTrack,
    mix: extractMixFromBackingTrack(backingTrack),
  };
}
