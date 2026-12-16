import { z } from "zod";
import type { Progression } from "../schema/entities";
import type { TempoBeat } from "../schema/lesson";

export type RiffProgressionBar = Progression["bars_json"][number];

export const BackingProviderIdSchema = z.enum([
  "local_synth",
  "ml_worker",
  "suno_upload",
  "suno_api",
]);
export type BackingProviderId = z.infer<typeof BackingProviderIdSchema>;

export const BackingStylePresetIdSchema = z.enum([
  "tight_funk",
  "smooth_fusion",
  "smooth_jazz",
  "singing_rock",
  "neo_soul",
]);
export type BackingStylePresetId = z.infer<typeof BackingStylePresetIdSchema>;

export const JamChannelIdSchema = z.enum(["riff", "drums", "bass", "keys"]);
export type JamChannelId = z.infer<typeof JamChannelIdSchema>;

export const JAM_CHANNEL_IDS: readonly JamChannelId[] = [
  "riff",
  "drums",
  "bass",
  "keys",
] as const;

export const RiffChordSegmentSchema = z.object({
  bar: z.number().int().min(1),
  startBeat: z.number().finite().nonnegative(),
  durationBeats: z.number().finite().positive(),
  startSec: z.number().finite().nonnegative(),
  endSec: z.number().finite().nonnegative(),
  symbol: z.string().min(1),
  rootPitchClass: z.number().int().min(0).max(11),
  quality: z.enum(["major", "minor", "dominant7", "minor7", "major7", "sus4", "power"]),
  confidence: z.number().finite().min(0).max(1),
});
export type RiffChordSegment = z.infer<typeof RiffChordSegmentSchema>;

export const RiffAnalysisResultSchema = z.object({
  bpm: z.number().finite().min(40).max(240),
  bpmConfidence: z.number().finite().min(0).max(1),
  timeSignature: z.string().min(3),
  beatsPerBar: z.number().int().min(2).max(12),
  downbeatOffsetSec: z.number().finite().nonnegative(),
  barDurationSec: z.number().finite().positive(),
  barCount: z.number().int().min(1),
  durationSec: z.number().finite().positive(),
  sampleRate: z.number().int().positive(),
  beats: z.array(
    z.object({
      time: z.number().finite().nonnegative(),
      bar: z.number().int().min(1),
      beat: z.number().int().min(1),
    }),
  ),
  key: z.string().min(1),
  keyRoot: z.string().min(1),
  keyRootPitchClass: z.number().int().min(0).max(11),
  keyMode: z.enum(["major", "minor", "dorian", "mixolydian"]),
  keyConfidence: z.number().finite().min(0).max(1),
  chromaProfile: z.array(z.number().finite().nonnegative()).length(12),
  chords: z.array(RiffChordSegmentSchema).min(1),
  chordProgressionSummary: z.string().min(1),
});
export type RiffAnalysisResult = z.infer<typeof RiffAnalysisResultSchema> & {
  beats: TempoBeat[];
  progressionBars: RiffProgressionBar[];
};

export interface BackingProviderInfo {
  id: BackingProviderId;
  label: string;
  kind: "automated" | "upload";
  available: boolean;
  description: string;
  unavailableReason?: string;
}

export interface BackingGenerationRequest {
  riffAttemptId: string;
  analysis: RiffAnalysisResult;
  stylePrompt: string;
  stylePreset: BackingStylePresetId;
  loopBars: number;
  includeKeys: boolean;
  seed?: number;
  /** Uploaded audio payload when providerId === "suno_upload" */
  uploadedBackingBytes?: Uint8Array;
  uploadedFileName?: string;
}

export interface BackingGenerationResult {
  providerId: BackingProviderId;
  providerLabel: string;
  modelUsed: string;
  executionMode: "local-synth" | "ml-worker" | "suno-upload" | "suno-api";
  audioWavBytes: Uint8Array;
  sampleRate: number;
  durationSec: number;
  tempoBpm: number;
  key: string;
  stylePrompt: string;
  warnings: string[];
}

/**
 * Pluggable BackingGenerator interface (LOV-283).
 * Cleanly supports automated local/worker/API providers alongside first-class
 * manual Suno export upload without coupling the UI to any unofficial API.
 */
export interface BackingGenerator {
  readonly id: BackingProviderId;
  readonly label: string;
  readonly kind: "automated" | "upload";
  getInfo(): Promise<BackingProviderInfo>;
  generate(request: BackingGenerationRequest): Promise<BackingGenerationResult>;
}

export const JamChannelMixEntrySchema = z.object({
  kind: JamChannelIdSchema,
  label: z.string().min(1),
  file_path: z.string().min(1),
  gain: z.number().finite().min(0).max(1.5),
  muted: z.boolean(),
  solo: z.boolean(),
});
export type JamChannelMixEntry = z.infer<typeof JamChannelMixEntrySchema>;

export const RiffBackingAlignmentReportSchema = z.object({
  detectedBackingBpm: z.number().finite().positive(),
  targetRiffBpm: z.number().finite().positive(),
  appliedStretchRatio: z.number().finite().positive(),
  detectedOffsetMs: z.number().finite(),
  nudgeMs: z.number().finite().min(-500).max(500),
  effectiveOffsetMs: z.number().finite(),
  bar1ErrorMs: z.number().finite().nonnegative(),
  bar16ErrorMs: z.number().finite().nonnegative(),
  maxDriftMsAcross16Bars: z.number().finite().nonnegative(),
  correlationConfidence: z.number().finite().min(0).max(1),
  alignedFrameCount: z.number().int().positive(),
  sampleRate: z.number().int().positive(),
  loopBars: z.number().int().min(1),
  durationSec: z.number().finite().positive(),
  strippedStems: z.array(z.string()),
});
export type RiffBackingAlignmentReport = z.infer<
  typeof RiffBackingAlignmentReportSchema
>;

export const RiffBackingMetadataEntrySchema = z.object({
  kind: z.literal("meta"),
  title: z.string().min(1),
  providerId: BackingProviderIdSchema,
  providerLabel: z.string().min(1),
  modelUsed: z.string().min(1),
  stemModel: z.string().min(1),
  stemBackend: z.string().min(1),
  stylePrompt: z.string(),
  stylePreset: BackingStylePresetIdSchema,
  timeSignature: z.string().min(3),
  loopBars: z.number().int().min(1),
  loopStartBar: z.number().int().min(1),
  loopEndBar: z.number().int().min(1),
  nudgeMs: z.number().finite().min(-500).max(500),
  chordSummary: z.string().min(1),
  chords: z.array(RiffChordSegmentSchema),
  alignment: RiffBackingAlignmentReportSchema,
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type RiffBackingMetadataEntry = z.infer<
  typeof RiffBackingMetadataEntrySchema
>;

export interface JamChannelState {
  gain: number;
  muted: boolean;
  solo: boolean;
}

export type JamMixStateMap = Record<JamChannelId, JamChannelState>;

export function createDefaultJamMix(): JamMixStateMap {
  return {
    riff: { gain: 1.0, muted: false, solo: false },
    drums: { gain: 0.9, muted: false, solo: false },
    bass: { gain: 0.88, muted: false, solo: false },
    keys: { gain: 0.55, muted: false, solo: false },
  };
}

export interface BackingStylePresetSpec {
  id: BackingStylePresetId;
  label: string;
  defaultPrompt: string;
  description: string;
}

export const BACKING_STYLE_PRESETS: readonly BackingStylePresetSpec[] = [
  {
    id: "tight_funk",
    label: "Tight Funk Pocket",
    defaultPrompt: "tight funk pocket, crisp ghost-note snare, syncopated slap bass, subtle clav/rhodes comp",
    description: "16th-note syncopated kick/snare pocket with tight muted bass groove.",
  },
  {
    id: "smooth_fusion",
    label: "Smooth Fusion Groove",
    defaultPrompt: "smooth fusion groove, linear drums, lyrical melodic bass, warm Fender Rhodes chords",
    description: "Linear modern fusion drums with articulate 8th/16th bass and lush Rhodes pads.",
  },
  {
    id: "smooth_jazz",
    label: "Smooth Jazz Swing",
    defaultPrompt: "smooth jazz swing, ride cymbal pocket, walking upright bass, soft electric piano",
    description: "Swung ride cymbal, walking bass lines, and warm jazz comping.",
  },
  {
    id: "singing_rock",
    label: "Singing Rock Drive",
    defaultPrompt: "driving rock rhythm section, punchy backbeat drums, locked eighth-note bass, minimal keys",
    description: "Solid rock backbeat with driving eighth-note bass locking under lead guitar.",
  },
  {
    id: "neo_soul",
    label: "Neo-Soul Pocket",
    defaultPrompt: "laid-back neo-soul pocket, deep kick, warm sub bass, lush electric piano extensions",
    description: "Laid-back pocket drums with deep sub-heavy bass and lush 9th/11th Rhodes voicings.",
  },
] as const;
