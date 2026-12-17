import { z } from "zod";
import {
  MAX_FRET,
  MAX_GUITAR_STRING,
  MAX_MIDI_PITCH,
  MIN_FRET,
  MIN_GUITAR_STRING,
  MIN_MIDI_PITCH,
} from "../music/constants";
import {
  ApprovedAIProviderSchema,
  type AIUsage,
  type ApprovedAIProvider,
} from "../schema/entities";
import {
  FingeringSourceSchema,
  LeftFingerSchema,
  RightFingerSchema,
  TechniqueSchema,
  type LessonNote,
} from "../schema/lesson";

export { ApprovedAIProviderSchema };
export type { ApprovedAIProvider };

export const AIFeatureKindSchema = z.enum([
  "multimodal_lesson",
  "propose_fix",
  "coach",
  "video_overlay",
  "other",
]);
export type AIFeatureKind = z.infer<typeof AIFeatureKindSchema>;

export function formatAIFeatureKey(
  kind: AIFeatureKind,
  targetId?: string | null,
): string {
  const cleanId = targetId?.trim();
  return cleanId ? `${kind}:${cleanId}` : kind;
}

export function parseAIFeatureKey(feature: string): {
  kind: AIFeatureKind;
  targetId: string | null;
} {
  const idx = feature.indexOf(":");
  const rawKind = idx >= 0 ? feature.slice(0, idx) : feature;
  const targetId = idx >= 0 ? feature.slice(idx + 1) || null : null;
  const parsed = AIFeatureKindSchema.safeParse(rawKind);
  return {
    kind: parsed.success ? parsed.data : "other",
    targetId,
  };
}

export interface AIModelSpec {
  provider: ApprovedAIProvider;
  id: string;
  label: string;
  supportsAudio: boolean;
  supportsVision: boolean;
  /** USD per 1,000,000 input tokens */
  inputPricePer1M: number;
  /** USD per 1,000,000 output tokens */
  outputPricePer1M: number;
  /** Approximate input tokens per second of inline WAV audio */
  audioInputTokensPerSec: number;
  contextWindow: number;
}

export const AIProviderSettingsSchema = z.object({
  provider: ApprovedAIProviderSchema,
  model: z.string().min(1),
  localEndpointUrl: z.string().default("http://127.0.0.1:11434/v1"),
  localModel: z.string().min(1).default("local-dsp-hybrid"),
  allowSimulatedFallback: z.boolean().default(true),
});
export type AIProviderSettings = z.infer<typeof AIProviderSettingsSchema>;

export interface AIJobCostEstimate {
  provider: ApprovedAIProvider;
  model: string;
  chunkCount: number;
  durationSeconds: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
  audioCapable: boolean;
}

export interface AIProviderUsageBreakdown {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface AILessonUsageBreakdown {
  lessonId: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  lastModel: string;
  lastProvider: ApprovedAIProvider;
  lastUpdatedAt: string;
}

export interface AIUsageSummary {
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  byProvider: Record<ApprovedAIProvider, AIProviderUsageBreakdown>;
  byLesson: Record<string, AILessonUsageBreakdown>;
  recent: AIUsage[];
}

/**
 * Structured note schema returned by multimodal AI providers before
 * cross-validation against local DSP onsets and pitch contours.
 */
export const AIMultimodalNoteSchema = z.object({
  id: z.string().min(1).optional(),
  startTimeSec: z.number().finite().nonnegative(),
  durationSec: z.number().finite().positive().max(16),
  string: z.number().int().min(MIN_GUITAR_STRING).max(MAX_GUITAR_STRING),
  fret: z.number().int().min(MIN_FRET).max(MAX_FRET),
  midiPitch: z.number().int().min(MIN_MIDI_PITCH).max(MAX_MIDI_PITCH),
  techniques: z.array(TechniqueSchema).default([]),
  bendSemitones: z.number().finite().positive().max(4).optional(),
  leftFinger: LeftFingerSchema.optional(),
  rightFinger: RightFingerSchema.optional(),
  fingeringSource: FingeringSourceSchema.default("inferred"),
  confidence: z.number().finite().min(0).max(1).default(0.85),
  rationale: z.string().max(240).optional(),
});
export type AIMultimodalNote = z.infer<typeof AIMultimodalNoteSchema>;

export const AIMultimodalSectionSchema = z.object({
  name: z.string().min(1).max(120),
  startTimeSec: z.number().finite().nonnegative(),
  endTimeSec: z.number().finite().nonnegative(),
});
export type AIMultimodalSection = z.infer<typeof AIMultimodalSectionSchema>;

export const AIMultimodalCueSchema = z.object({
  timeSec: z.number().finite().nonnegative(),
  bar: z.number().int().min(1).optional(),
  text: z.string().min(1).max(280),
});
export type AIMultimodalCue = z.infer<typeof AIMultimodalCueSchema>;

/**
 * Zod-validated structured JSON schema for multimodal audio-to-lesson chunks (LOV-278).
 */
export const AIMultimodalChunkOutputSchema = z.object({
  notes: z.array(AIMultimodalNoteSchema),
  sections: z.array(AIMultimodalSectionSchema).default([]),
  cues: z.array(AIMultimodalCueSchema).default([]),
  summaryNotes: z.string().max(400).optional(),
});
export type AIMultimodalChunkOutput = z.infer<
  typeof AIMultimodalChunkOutputSchema
>;

/**
 * Zod-validated structured JSON schema for AI "Propose Fix" tab corrections (LOV-279).
 */
export const AIProposeFixOutputSchema = z.object({
  summary: z.string().min(1).max(500),
  notes: z.array(AIMultimodalNoteSchema),
  cues: z.array(AIMultimodalCueSchema).default([]),
});
export type AIProposeFixOutput = z.infer<typeof AIProposeFixOutputSchema>;

export type PassageNoteDiffKind =
  | "unchanged"
  | "modified"
  | "added"
  | "removed";

export interface PassageNoteDiffItem {
  kind: PassageNoteDiffKind;
  before: LessonNote | null;
  after: LessonNote | null;
  changes: string[];
}

export interface PassageFixDiff {
  range: {
    startBar: number;
    endBar: number;
    startBeat: number;
    endBeat: number;
    startTime: number;
    endTime: number;
  };
  items: PassageNoteDiffItem[];
  modifiedCount: number;
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
}
