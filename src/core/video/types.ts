import { z } from "zod";
import { ApprovedAIProviderSchema } from "../schema/entities";
import { LeftFingerSchema } from "../schema/lesson";

export const MIN_VIDEO_PLAYBACK_SPEED = 0.5;
export const MAX_VIDEO_PLAYBACK_SPEED = 1.0;

export const VideoCaptureModeSchema = z.enum(["webcam", "simulated_fretboard"]);
export type VideoCaptureMode = z.infer<typeof VideoCaptureModeSchema>;

export const VideoSyncMetadataSchema = z.object({
  durationSeconds: z.number().finite().nonnegative(),
  fps: z.number().finite().min(5).max(120).default(30),
  width: z.number().int().positive().default(1280),
  height: z.number().int().positive().default(720),
  mimeType: z.string().min(1).default("video/webm"),
  /** Song/backing timeline position (seconds) where the audio/video take begins. */
  audioStartOffsetSeconds: z.number().finite().nonnegative().default(0),
  /**
   * Measured delta (ms) between when MediaRecorder started emitting frames
   * and when Web Audio DI recording started. Positive means video started slightly after audio.
   */
  videoStartOffsetMs: z.number().finite().default(0),
  /** Total calibrated DeviceProfile round-trip/input latency (ms) applied to DI audio. */
  calibratedLatencyMs: z.number().finite().nonnegative().default(0),
  /** Optional linked song ID when recorded along with a song/stems. */
  songId: z.string().min(1).nullable().default(null),
  /** Single camera label (e.g., "FaceTime HD Camera" or "Simulated Fretboard Cam"). */
  cameraLabel: z.string().min(1).default("Single Fretboard Camera"),
  captureMode: VideoCaptureModeSchema.default("webcam"),
  recordedAt: z.string().min(1),
});
export type VideoSyncMetadata = z.infer<typeof VideoSyncMetadataSchema>;

export const NormalizedPointSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
});
export type NormalizedPoint = z.infer<typeof NormalizedPointSchema>;

export const FretboardQuadSchema = z.object({
  nutTop: NormalizedPointSchema,
  nutBottom: NormalizedPointSchema,
  bridgeTop: NormalizedPointSchema,
  bridgeBottom: NormalizedPointSchema,
});
export type FretboardQuad = z.infer<typeof FretboardQuadSchema>;

export const FretLineSegmentSchema = z.object({
  fret: z.number().int().min(0).max(24),
  topX: z.number().finite().min(0).max(1),
  topY: z.number().finite().min(0).max(1),
  bottomX: z.number().finite().min(0).max(1),
  bottomY: z.number().finite().min(0).max(1),
});
export type FretLineSegment = z.infer<typeof FretLineSegmentSchema>;

export const StringLineSegmentSchema = z.object({
  /** Guitar string number: 1 = high E (top/bottom depending on orientation), 6 = low E */
  string: z.number().int().min(1).max(6),
  startX: z.number().finite().min(0).max(1),
  startY: z.number().finite().min(0).max(1),
  endX: z.number().finite().min(0).max(1),
  endY: z.number().finite().min(0).max(1),
});
export type StringLineSegment = z.infer<typeof StringLineSegmentSchema>;

export const FretInlayMarkerSchema = z.object({
  fret: z.number().int().min(1).max(24),
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
  isDouble: z.boolean().default(false),
});
export type FretInlayMarker = z.infer<typeof FretInlayMarkerSchema>;

export const FretboardGeometrySourceSchema = z.enum([
  "edge_marker_cv",
  "mediapipe_calibrated",
  "ai_refined",
  "manual_calibration",
]);
export type FretboardGeometrySource = z.infer<typeof FretboardGeometrySourceSchema>;

export const FretboardGeometrySchema = z.object({
  quad: FretboardQuadSchema,
  visibleFretStart: z.number().int().min(0).max(20).default(0),
  visibleFretEnd: z.number().int().min(1).max(24).default(12),
  /** True when low E (string 6) is near the top edge of the camera frame (standard right-handed view). */
  lowStringAtTop: z.boolean().default(true),
  fretLines: z.array(FretLineSegmentSchema).default([]),
  stringLines: z.array(StringLineSegmentSchema).default([]),
  inlayMarkers: z.array(FretInlayMarkerSchema).default([]),
  confidence: z.number().finite().min(0).max(1).default(0.8),
  source: FretboardGeometrySourceSchema.default("edge_marker_cv"),
});
export type FretboardGeometry = z.infer<typeof FretboardGeometrySchema>;

export const HandLandmarkPointSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
  z: z.number().finite().optional(),
});
export type HandLandmarkPoint = z.infer<typeof HandLandmarkPointSchema>;

export const TrackedFingerAnnotationSchema = z.object({
  finger: LeftFingerSchema,
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
  string: z.number().int().min(1).max(6).nullable(),
  fret: z.number().int().min(0).max(24).nullable(),
  isPressing: z.boolean().default(true),
  confidence: z.number().finite().min(0).max(1).default(0.8),
});
export type TrackedFingerAnnotation = z.infer<typeof TrackedFingerAnnotationSchema>;

export const HandBoundingBoxSchema = z.object({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1),
  width: z.number().finite().min(0).max(1),
  height: z.number().finite().min(0).max(1),
});
export type HandBoundingBox = z.infer<typeof HandBoundingBoxSchema>;

export const VideoOverlayFrameSchema = z.object({
  timeSec: z.number().finite().nonnegative(),
  handDetected: z.boolean(),
  handConfidence: z.number().finite().min(0).max(1).default(0),
  handPositionFret: z.number().int().min(0).max(24).nullable().default(null),
  handBox: HandBoundingBoxSchema.nullable().default(null),
  /** Optional 21-point MediaPipe Hands landmark set in normalized video coordinates. */
  landmarks: z.array(HandLandmarkPointSchema).default([]),
  fingers: z.array(TrackedFingerAnnotationSchema).default([]),
  chordSymbol: z.string().min(1).nullable().default(null),
  chordConfidence: z.number().finite().min(0).max(1).default(0),
  midiPitch: z.number().finite().nullable().default(null),
  noteName: z.string().min(1).nullable().default(null),
  centsError: z.number().finite().nullable().default(null),
  isBending: z.boolean().default(false),
  isVibrato: z.boolean().default(false),
});
export type VideoOverlayFrame = z.infer<typeof VideoOverlayFrameSchema>;

export const PitchTracePointSchema = z.object({
  timeSec: z.number().finite().nonnegative(),
  midiFloat: z.number().finite().nullable(),
  centsError: z.number().finite().nullable(),
  confidence: z.number().finite().min(0).max(1),
  noteName: z.string().min(1).nullable(),
  isBend: z.boolean().default(false),
  isVibrato: z.boolean().default(false),
});
export type PitchTracePoint = z.infer<typeof PitchTracePointSchema>;

export const ChordOverlaySourceSchema = z.enum([
  "di_polyphonic",
  "hand_voicing",
  "ai_refined",
  "progression",
]);
export type ChordOverlaySource = z.infer<typeof ChordOverlaySourceSchema>;

export const ChordOverlaySegmentSchema = z.object({
  startTimeSec: z.number().finite().nonnegative(),
  endTimeSec: z.number().finite().nonnegative(),
  symbol: z.string().min(1),
  confidence: z.number().finite().min(0).max(1),
  source: ChordOverlaySourceSchema,
});
export type ChordOverlaySegment = z.infer<typeof ChordOverlaySegmentSchema>;

export const OverlayLayerVisibilitySchema = z.object({
  fretboard: z.boolean().default(true),
  hand: z.boolean().default(true),
  chord: z.boolean().default(true),
  pitchTrace: z.boolean().default(true),
});
export type OverlayLayerVisibility = z.infer<typeof OverlayLayerVisibilitySchema>;

export const AIVideoRefinementInfoSchema = z.object({
  applied: z.boolean(),
  provider: ApprovedAIProviderSchema,
  model: z.string().min(1),
  summary: z.string().min(1),
  adjustedFrameCount: z.number().int().nonnegative(),
  costEstimateUsd: z.number().finite().nonnegative(),
  refinedAt: z.string().min(1),
});
export type AIVideoRefinementInfo = z.infer<typeof AIVideoRefinementInfoSchema>;

export const VideoTrackingBackendSchema = z.enum([
  "mediapipe-hands+cv",
  "browser-cv-fallback",
  "hybrid-ai-refined",
]);
export type VideoTrackingBackend = z.infer<typeof VideoTrackingBackendSchema>;

export const VideoOverlayDataSchema = z.object({
  version: z.literal(1).default(1),
  sync: VideoSyncMetadataSchema,
  analysisStatus: z.enum(["pending", "completed", "failed"]).default("pending"),
  analyzedAt: z.string().min(1).nullable().default(null),
  trackingBackend: VideoTrackingBackendSchema.nullable().default(null),
  aiRefinement: AIVideoRefinementInfoSchema.nullable().default(null),
  fretboard: FretboardGeometrySchema.nullable().default(null),
  frames: z.array(VideoOverlayFrameSchema).default([]),
  chords: z.array(ChordOverlaySegmentSchema).default([]),
  pitchTrace: z.array(PitchTracePointSchema).default([]),
  defaultVisibility: OverlayLayerVisibilitySchema.default({
    fretboard: true,
    hand: true,
    chord: true,
    pitchTrace: true,
  }),
});
export type VideoOverlayData = z.infer<typeof VideoOverlayDataSchema>;

/**
 * Raw tracking sample emitted by MediaPipe Hands (Python ML worker or browser CV pass)
 * prior to fusion with DI audio pitch contour and chord detections.
 */
export interface RawTrackedVideoFrame {
  timeSec: number;
  handDetected: boolean;
  handConfidence: number;
  landmarks?: readonly HandLandmarkPoint[];
  handBox?: HandBoundingBox | null;
  fingers?: readonly TrackedFingerAnnotation[];
  handPositionFret?: number | null;
}

export function createPendingVideoOverlayData(
  sync: VideoSyncMetadata,
): VideoOverlayData {
  return VideoOverlayDataSchema.parse({
    version: 1,
    sync,
    analysisStatus: "pending",
    analyzedAt: null,
    trackingBackend: null,
    aiRefinement: null,
    fretboard: null,
    frames: [],
    chords: [],
    pitchTrace: [],
    defaultVisibility: {
      fretboard: true,
      hand: true,
      chord: true,
      pitchTrace: true,
    },
  });
}

export function parseVideoOverlayData(raw: unknown): VideoOverlayData | null {
  const parsed = VideoOverlayDataSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
