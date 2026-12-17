import {
  MAX_VIDEO_PLAYBACK_SPEED,
  MIN_VIDEO_PLAYBACK_SPEED,
  type ChordOverlaySegment,
  type PitchTracePoint,
  type TrackedFingerAnnotation,
  type VideoOverlayData,
  type VideoOverlayFrame,
  type VideoSyncMetadata,
} from "./types";

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Clamps requested practice review speed to the M14 supported range (50%–100%).
 */
export function clampVideoPlaybackSpeed(speedRatio: number): number {
  if (!Number.isFinite(speedRatio)) return 1.0;
  return Number(
    clamp(speedRatio, MIN_VIDEO_PLAYBACK_SPEED, MAX_VIDEO_PLAYBACK_SPEED).toFixed(
      3,
    ),
  );
}

/**
 * Maps an authoritative audio timeline position (seconds on song/take timeline)
 * into the exact expected media time of the synchronized `VideoRecording`.
 *
 * Accounts for:
 *  - `audioStartOffsetSeconds`: where the take began on the backing song timeline
 *  - `videoStartOffsetMs`: measured offset between MediaRecorder start and DI start
 *    (positive = video started after DI audio -> video media time is slightly smaller)
 */
export function computeExpectedVideoTime(params: {
  audioTimeSeconds: number;
  sync: Pick<
    VideoSyncMetadata,
    "audioStartOffsetSeconds" | "videoStartOffsetMs" | "durationSeconds"
  >;
  /** When true, `audioTimeSeconds` is already take-relative (0..takeDuration) rather than song-timeline time. */
  takeRelative?: boolean;
}): number {
  const relativeAudioSec = params.takeRelative
    ? params.audioTimeSeconds
    : params.audioTimeSeconds - params.sync.audioStartOffsetSeconds;
  const adjusted = relativeAudioSec - params.sync.videoStartOffsetMs / 1000;
  const maxDur = Math.max(0, params.sync.durationSeconds);
  return maxDur > 0 ? clamp(adjusted, 0, maxDur) : Math.max(0, adjusted);
}

/**
 * Inverse mapping: maps a video element's current media time back to the song/backing timeline.
 */
export function computeAudioTimeFromVideoTime(params: {
  videoTimeSeconds: number;
  sync: Pick<VideoSyncMetadata, "audioStartOffsetSeconds" | "videoStartOffsetMs">;
  takeRelative?: boolean;
}): number {
  const takeRelativeAudio =
    params.videoTimeSeconds + params.sync.videoStartOffsetMs / 1000;
  if (params.takeRelative) {
    return Math.max(0, takeRelativeAudio);
  }
  return Math.max(0, params.sync.audioStartOffsetSeconds + takeRelativeAudio);
}

/**
 * Wraps a playback position cleanly within an enabled A/B loop window.
 */
export function computeLoopWrappedTime(params: {
  timeSeconds: number;
  loopEnabled: boolean;
  loopStartSeconds: number;
  loopEndSeconds: number;
}): { wrappedTimeSeconds: number; didWrap: boolean } {
  const { timeSeconds, loopEnabled, loopStartSeconds, loopEndSeconds } = params;
  if (!loopEnabled || loopEndSeconds <= loopStartSeconds + 0.05) {
    return { wrappedTimeSeconds: Math.max(0, timeSeconds), didWrap: false };
  }
  if (timeSeconds >= loopEndSeconds) {
    const span = loopEndSeconds - loopStartSeconds;
    const overshoot = timeSeconds - loopEndSeconds;
    return {
      wrappedTimeSeconds: loopStartSeconds + (overshoot % span),
      didWrap: true,
    };
  }
  if (timeSeconds < loopStartSeconds) {
    return {
      wrappedTimeSeconds: loopStartSeconds,
      didWrap: true,
    };
  }
  return { wrappedTimeSeconds: timeSeconds, didWrap: false };
}

export interface VideoAudioDriftEvaluation {
  /** Signed drift in milliseconds: actualVideoTime - expectedVideoTime. */
  driftMs: number;
  absDriftMs: number;
  /** True when drift exceeds hard-seek threshold or a loop wrap occurred. */
  needsHardSeek: boolean;
  /** Target video time if hard-seeking. */
  targetVideoTimeSec: number;
  /**
   * Recommended HTMLVideoElement.playbackRate:
   *  - equals `baseSpeedRatio` when locked inside tolerance
   *  - gently nudged (±3%) when minor drift (15–45 ms) is present so playback never stutters
   */
  recommendedPlaybackRate: number;
}

/**
 * Evaluates instantaneous drift between an `<video>` element and the authoritative
 * Web Audio playback clock, choosing between locked rate, gentle rate micro-nudge,
 * or hard seek (for large drift, speed jumps, or A/B loop wraps).
 */
export function evaluateVideoAudioDrift(params: {
  actualVideoTimeSec: number;
  expectedVideoTimeSec: number;
  baseSpeedRatio: number;
  /** Force hard seek (e.g. immediately after an A/B loop wrap or user scrub). */
  forceResync?: boolean;
  /** Deadband below which playbackRate stays exact (default 14 ms). */
  deadbandMs?: number;
  /** Threshold above which a hard seek is issued (default 45 ms). */
  hardSeekThresholdMs?: number;
}): VideoAudioDriftEvaluation {
  const baseSpeed = clampVideoPlaybackSpeed(params.baseSpeedRatio);
  const deadbandMs = params.deadbandMs ?? 14;
  const hardSeekThresholdMs = params.hardSeekThresholdMs ?? 45;

  const driftMs = (params.actualVideoTimeSec - params.expectedVideoTimeSec) * 1000;
  const absDriftMs = Math.abs(driftMs);

  if (params.forceResync || absDriftMs > hardSeekThresholdMs) {
    return {
      driftMs: Number(driftMs.toFixed(2)),
      absDriftMs: Number(absDriftMs.toFixed(2)),
      needsHardSeek: true,
      targetVideoTimeSec: Math.max(0, params.expectedVideoTimeSec),
      recommendedPlaybackRate: baseSpeed,
    };
  }

  if (absDriftMs <= deadbandMs) {
    return {
      driftMs: Number(driftMs.toFixed(2)),
      absDriftMs: Number(absDriftMs.toFixed(2)),
      needsHardSeek: false,
      targetVideoTimeSec: Math.max(0, params.expectedVideoTimeSec),
      recommendedPlaybackRate: baseSpeed,
    };
  }

  // Proportional micro-nudge up to ±3% to smoothly eliminate minor drift without frame pops
  const nudgeFactor = clamp(-(driftMs / 1000) * 0.75, -0.03, 0.03);
  const recommendedPlaybackRate = Number(
    clamp(baseSpeed * (1 + nudgeFactor), 0.45, 1.05).toFixed(4),
  );

  return {
    driftMs: Number(driftMs.toFixed(2)),
    absDriftMs: Number(absDriftMs.toFixed(2)),
    needsHardSeek: false,
    targetVideoTimeSec: Math.max(0, params.expectedVideoTimeSec),
    recommendedPlaybackRate,
  };
}

export interface SampledOverlayState {
  timeSec: number;
  frame: VideoOverlayFrame | null;
  activeChord: ChordOverlaySegment | null;
  pitchWindow: PitchTracePoint[];
  currentPitchPoint: PitchTracePoint | null;
}

function findFrameIndex(
  frames: readonly VideoOverlayFrame[],
  timeSec: number,
): number {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((frames[mid]?.timeSec ?? 0) <= timeSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return Math.max(0, lo - 1);
}

function interpolateFingers(
  a: readonly TrackedFingerAnnotation[],
  b: readonly TrackedFingerAnnotation[],
  alpha: number,
): TrackedFingerAnnotation[] {
  if (alpha <= 0.001 || b.length === 0) return [...a];
  if (alpha >= 0.999 || a.length === 0) return [...b];

  const byFingerB = new Map(b.map((f) => [f.finger, f]));
  return a.map((fa) => {
    const fb = byFingerB.get(fa.finger);
    if (!fb) return fa;
    return {
      finger: fa.finger,
      x: lerp(fa.x, fb.x, alpha),
      y: lerp(fa.y, fb.y, alpha),
      string: alpha < 0.5 ? fa.string : fb.string,
      fret: alpha < 0.5 ? fa.fret : fb.fret,
      isPressing: alpha < 0.5 ? fa.isPressing : fb.isPressing,
      confidence: lerp(fa.confidence, fb.confidence, alpha),
    };
  });
}

/**
 * Samples and linearly interpolates `VideoOverlayData` at an arbitrary 60 fps playback
 * timestamp so hand landmarks, finger annotations, chord badges, and the scrolling
 * pitch-contour trace animate smoothly without step jitter.
 */
export function sampleOverlayStateAtTime(
  overlayData: VideoOverlayData | null,
  videoTimeSec: number,
  options?: {
    pitchHistoryWindowSec?: number;
    pitchLookaheadWindowSec?: number;
  },
): SampledOverlayState {
  const safeTime = Math.max(0, videoTimeSec);
  if (!overlayData) {
    return {
      timeSec: safeTime,
      frame: null,
      activeChord: null,
      pitchWindow: [],
      currentPitchPoint: null,
    };
  }

  // 1. Interpolate hand/finger frame
  let interpolatedFrame: VideoOverlayFrame | null = null;
  const frames = overlayData.frames;
  if (frames.length === 1) {
    interpolatedFrame = frames[0] ?? null;
  } else if (frames.length > 1) {
    const idx = findFrameIndex(frames, safeTime);
    const prev = frames[idx]!;
    const next = frames[Math.min(frames.length - 1, idx + 1)]!;
    const span = next.timeSec - prev.timeSec;
    const alpha =
      span > 0.0005 && span <= 0.5
        ? clamp((safeTime - prev.timeSec) / span, 0, 1)
        : 0;

    const landmarks =
      prev.landmarks.length > 0 && prev.landmarks.length === next.landmarks.length
        ? prev.landmarks.map((pt, i) => {
            const np = next.landmarks[i]!;
            return {
              x: lerp(pt.x, np.x, alpha),
              y: lerp(pt.y, np.y, alpha),
              z:
                pt.z !== undefined && np.z !== undefined
                  ? lerp(pt.z, np.z, alpha)
                  : pt.z,
            };
          })
        : alpha < 0.5
          ? prev.landmarks
          : next.landmarks;

    const handBox =
      prev.handBox && next.handBox
        ? {
            x: lerp(prev.handBox.x, next.handBox.x, alpha),
            y: lerp(prev.handBox.y, next.handBox.y, alpha),
            width: lerp(prev.handBox.width, next.handBox.width, alpha),
            height: lerp(prev.handBox.height, next.handBox.height, alpha),
          }
        : alpha < 0.5
          ? prev.handBox
          : next.handBox;

    interpolatedFrame = {
      timeSec: safeTime,
      handDetected: alpha < 0.5 ? prev.handDetected : next.handDetected,
      handConfidence: lerp(prev.handConfidence, next.handConfidence, alpha),
      handPositionFret:
        alpha < 0.5 ? prev.handPositionFret : next.handPositionFret,
      handBox,
      landmarks,
      fingers: interpolateFingers(prev.fingers, next.fingers, alpha),
      chordSymbol: alpha < 0.5 ? prev.chordSymbol : next.chordSymbol,
      chordConfidence: lerp(prev.chordConfidence, next.chordConfidence, alpha),
      midiPitch:
        prev.midiPitch !== null && next.midiPitch !== null
          ? lerp(prev.midiPitch, next.midiPitch, alpha)
          : alpha < 0.5
            ? prev.midiPitch
            : next.midiPitch,
      noteName: alpha < 0.5 ? prev.noteName : next.noteName,
      centsError:
        prev.centsError !== null && next.centsError !== null
          ? lerp(prev.centsError, next.centsError, alpha)
          : alpha < 0.5
            ? prev.centsError
            : next.centsError,
      isBending: alpha < 0.5 ? prev.isBending : next.isBending,
      isVibrato: alpha < 0.5 ? prev.isVibrato : next.isVibrato,
    };
  }

  // 2. Active chord segment
  const activeChord =
    overlayData.chords.find(
      (c) => safeTime >= c.startTimeSec - 0.02 && safeTime <= c.endTimeSec + 0.02,
    ) ?? null;

  // 3. Pitch trace rolling window
  const historySec = options?.pitchHistoryWindowSec ?? 2.2;
  const lookaheadSec = options?.pitchLookaheadWindowSec ?? 0.6;
  const minT = Math.max(0, safeTime - historySec);
  const maxT = safeTime + lookaheadSec;

  const pitchTrace = overlayData.pitchTrace;
  const pitchWindow: PitchTracePoint[] = [];
  let currentPitchPoint: PitchTracePoint | null = null;
  let bestDist = Infinity;

  if (pitchTrace.length > 0) {
    // Binary search start of window
    let lo = 0;
    let hi = pitchTrace.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((pitchTrace[mid]?.timeSec ?? 0) < minT) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    for (let i = lo; i < pitchTrace.length; i += 1) {
      const pt = pitchTrace[i]!;
      if (pt.timeSec > maxT) break;
      pitchWindow.push(pt);
      const dist = Math.abs(pt.timeSec - safeTime);
      if (dist < bestDist) {
        bestDist = dist;
        currentPitchPoint = pt;
      }
    }
  }

  return {
    timeSec: safeTime,
    frame: interpolatedFrame,
    activeChord,
    pitchWindow,
    currentPitchPoint: bestDist <= 0.12 ? currentPitchPoint : null,
  };
}
