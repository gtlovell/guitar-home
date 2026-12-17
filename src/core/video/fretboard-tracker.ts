/**
 * Pure-TypeScript Fretboard Edge/Marker Detection, Perspective Projection,
 * MediaPipe Hands Landmark-to-Fret Mapping, and Offline Overlay Fusion Engine.
 *
 * Zero React, Next.js, DOM, or Node dependencies — runs identically in browser,
 * Node server routes, and Vitest unit tests.
 */

import {
  STANDARD_GUITAR_TUNING,
  midiToNoteName,
} from "../music/constants";
import type { TakeAnalysisResult } from "../analysis/take-analyzer";
import type { LeftFinger } from "../schema/lesson";
import {
  FretboardGeometrySchema,
  VideoOverlayDataSchema,
  type ChordOverlaySegment,
  type FretInlayMarker,
  type FretLineSegment,
  type FretboardGeometry,
  type FretboardGeometrySource,
  type FretboardQuad,
  type HandBoundingBox,
  type HandLandmarkPoint,
  type NormalizedPoint,
  type PitchTracePoint,
  type RawTrackedVideoFrame,
  type StringLineSegment,
  type TrackedFingerAnnotation,
  type VideoOverlayData,
  type VideoOverlayFrame,
  type VideoSyncMetadata,
  type VideoTrackingBackend,
} from "./types";

const STANDARD_INLAY_FRETS = new Set([3, 5, 7, 9, 12, 15, 17, 19, 21, 24]);

/** Default ergonomic single-camera fretboard framing quad (frets 0..12 centered horizontally). */
export const DEFAULT_FRETBOARD_QUAD: FretboardQuad = {
  nutTop: { x: 0.08, y: 0.34 },
  nutBottom: { x: 0.08, y: 0.68 },
  bridgeTop: { x: 0.92, y: 0.31 },
  bridgeBottom: { x: 0.92, y: 0.71 },
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Guitar equal-temperament fret distance from the nut as a fraction of scale length:
 *   d(n) = 1 - 2^(-n / 12)
 */
export function equalTemperamentFretPosition(fret: number): number {
  return 1 - Math.pow(2, -Math.max(0, fret) / 12);
}

/**
 * Normalizes a fret index into u ∈ [0, 1] across a visible fret span [startFret, endFret].
 */
export function fretToNormalizedU(
  fret: number,
  visibleFretStart: number,
  visibleFretEnd: number,
): number {
  const dStart = equalTemperamentFretPosition(visibleFretStart);
  const dEnd = equalTemperamentFretPosition(
    Math.max(visibleFretStart + 1, visibleFretEnd),
  );
  const span = Math.max(1e-6, dEnd - dStart);
  return (equalTemperamentFretPosition(fret) - dStart) / span;
}

/**
 * Inverse equal-temperament mapping from normalized u ∈ [0, 1] along the visible neck
 * to a continuous fret coordinate.
 */
export function normalizedUToContinuousFret(
  u: number,
  visibleFretStart: number,
  visibleFretEnd: number,
): number {
  const dStart = equalTemperamentFretPosition(visibleFretStart);
  const dEnd = equalTemperamentFretPosition(
    Math.max(visibleFretStart + 1, visibleFretEnd),
  );
  const d = clamp(dStart + clamp(u, 0, 1) * (dEnd - dStart), 0, 0.94);
  return -12 * Math.log2(1 - d);
}

/**
 * Evaluates a point (u, v) ∈ [0, 1]² inside a 4-corner fretboard quadrilateral via
 * bilinear surface interpolation (u = nut -> bridge, v = top edge -> bottom edge).
 */
export function evaluateQuadPoint(
  quad: FretboardQuad,
  u: number,
  v: number,
): NormalizedPoint {
  const topX = lerp(quad.nutTop.x, quad.bridgeTop.x, u);
  const topY = lerp(quad.nutTop.y, quad.bridgeTop.y, u);
  const botX = lerp(quad.nutBottom.x, quad.bridgeBottom.x, u);
  const botY = lerp(quad.nutBottom.y, quad.bridgeBottom.y, u);
  return {
    x: clamp(lerp(topX, botX, v), 0, 1),
    y: clamp(lerp(topY, botY, v), 0, 1),
  };
}

/**
 * Builds complete `FretboardGeometry` (equal-temperament fret wires, 6 string lines,
 * and standard inlay markers) from a 4-corner single-camera fretboard quadrilateral.
 */
export function buildFretboardGeometryFromQuad(
  quad: FretboardQuad,
  options?: {
    visibleFretStart?: number;
    visibleFretEnd?: number;
    lowStringAtTop?: boolean;
    confidence?: number;
    source?: FretboardGeometrySource;
  },
): FretboardGeometry {
  const visibleFretStart = Math.max(0, Math.min(20, Math.round(options?.visibleFretStart ?? 0)));
  const visibleFretEnd = Math.max(
    visibleFretStart + 1,
    Math.min(24, Math.round(options?.visibleFretEnd ?? 12)),
  );
  const lowStringAtTop = options?.lowStringAtTop ?? true;

  const fretLines: FretLineSegment[] = [];
  for (let fret = visibleFretStart; fret <= visibleFretEnd; fret += 1) {
    const u = clamp(fretToNormalizedU(fret, visibleFretStart, visibleFretEnd), 0, 1);
    const top = evaluateQuadPoint(quad, u, 0);
    const bottom = evaluateQuadPoint(quad, u, 1);
    fretLines.push({
      fret,
      topX: Number(top.x.toFixed(4)),
      topY: Number(top.y.toFixed(4)),
      bottomX: Number(bottom.x.toFixed(4)),
      bottomY: Number(bottom.y.toFixed(4)),
    });
  }

  const stringLines: StringLineSegment[] = [];
  for (let idx = 0; idx < 6; idx += 1) {
    // 6 strings evenly inset from fretboard binding edges (8%..92%)
    const v = 0.08 + (idx / 5) * 0.84;
    const stringNumber = lowStringAtTop ? 6 - idx : idx + 1;
    const start = evaluateQuadPoint(quad, 0, v);
    const end = evaluateQuadPoint(quad, 1, v);
    stringLines.push({
      string: stringNumber,
      startX: Number(start.x.toFixed(4)),
      startY: Number(start.y.toFixed(4)),
      endX: Number(end.x.toFixed(4)),
      endY: Number(end.y.toFixed(4)),
    });
  }

  const inlayMarkers: FretInlayMarker[] = [];
  for (let fret = Math.max(1, visibleFretStart + 1); fret <= visibleFretEnd; fret += 1) {
    if (!STANDARD_INLAY_FRETS.has(fret)) continue;
    const uPrev = fretToNormalizedU(fret - 1, visibleFretStart, visibleFretEnd);
    const uCurr = fretToNormalizedU(fret, visibleFretStart, visibleFretEnd);
    const uMid = clamp(0.5 * (uPrev + uCurr), 0, 1);
    const isDouble = fret === 12 || fret === 24;
    const center = evaluateQuadPoint(quad, uMid, 0.5);
    inlayMarkers.push({
      fret,
      x: Number(center.x.toFixed(4)),
      y: Number(center.y.toFixed(4)),
      isDouble,
    });
  }

  return FretboardGeometrySchema.parse({
    quad,
    visibleFretStart,
    visibleFretEnd,
    lowStringAtTop,
    fretLines,
    stringLines,
    inlayMarkers,
    confidence: clamp(options?.confidence ?? 0.85, 0, 1),
    source: options?.source ?? "edge_marker_cv",
  });
}

/**
 * Projects a guitar `(string, fret)` position into normalized video coordinates `(x, y)`
 * centered in the middle of the fret slot (just behind the fret wire).
 */
export function projectStringFretToPoint(
  string: number,
  fret: number,
  fretboard: FretboardGeometry,
): NormalizedPoint {
  const clampedString = clamp(Math.round(string), 1, 6);
  const clampedFret = clamp(Math.round(fret), 0, 24);

  const u =
    clampedFret <= fretboard.visibleFretStart
      ? 0.02
      : clamp(
          0.62 *
            fretToNormalizedU(
              clampedFret,
              fretboard.visibleFretStart,
              fretboard.visibleFretEnd,
            ) +
            0.38 *
              fretToNormalizedU(
                Math.max(0, clampedFret - 1),
                fretboard.visibleFretStart,
                fretboard.visibleFretEnd,
              ),
          0,
          1,
        );

  const idx = fretboard.lowStringAtTop ? 6 - clampedString : clampedString - 1;
  const v = 0.08 + (idx / 5) * 0.84;
  return evaluateQuadPoint(fretboard.quad, u, v);
}

/**
 * Inverse projection: maps a normalized video point `(x, y)` to the closest
 * guitar `(string, fret)` using iterative Gauss-Newton inversion of the fretboard quad.
 */
export function projectPointToStringFret(
  point: NormalizedPoint,
  fretboard: FretboardGeometry,
): {
  string: number;
  fret: number;
  normalizedU: number;
  normalizedV: number;
  isInsideFretboard: boolean;
} {
  const { quad } = fretboard;
  let u = 0.5;
  let v = 0.5;

  // 6 Newton iterations converge bilinear quad inverse to < 1e-6 accuracy
  for (let iter = 0; iter < 6; iter += 1) {
    const p = evaluateQuadPoint(quad, u, v);
    const rx = p.x - point.x;
    const ry = p.y - point.y;
    if (rx * rx + ry * ry < 1e-10) break;

    const dxdU =
      lerp(quad.bridgeTop.x - quad.nutTop.x, quad.bridgeBottom.x - quad.nutBottom.x, v);
    const dydU =
      lerp(quad.bridgeTop.y - quad.nutTop.y, quad.bridgeBottom.y - quad.nutBottom.y, v);
    const dxdV =
      lerp(quad.nutBottom.x - quad.nutTop.x, quad.bridgeBottom.x - quad.bridgeTop.x, u);
    const dydV =
      lerp(quad.nutBottom.y - quad.nutTop.y, quad.bridgeBottom.y - quad.bridgeTop.y, u);

    const det = dxdU * dydV - dxdV * dydU;
    if (Math.abs(det) < 1e-8) break;

    u -= (rx * dydV - ry * dxdV) / det;
    v -= (dxdU * ry - dydU * rx) / det;
  }

  const isInsideFretboard = u >= -0.06 && u <= 1.06 && v >= -0.12 && v <= 1.12;
  const clampedU = clamp(u, 0, 1);
  const clampedV = clamp(v, 0, 1);

  const continuousFret = normalizedUToContinuousFret(
    clampedU,
    fretboard.visibleFretStart,
    fretboard.visibleFretEnd,
  );
  // Points between fret wire (n-1) and fret wire (n) play fret n
  const fret = clamp(
    Math.ceil(continuousFret - 0.08),
    fretboard.visibleFretStart,
    fretboard.visibleFretEnd,
  );

  const stringIdx = clamp(Math.round(((clampedV - 0.08) / 0.84) * 5), 0, 5);
  const string = fretboard.lowStringAtTop ? 6 - stringIdx : stringIdx + 1;

  return {
    string,
    fret,
    normalizedU: Number(clampedU.toFixed(4)),
    normalizedV: Number(clampedV.toFixed(4)),
    isInsideFretboard,
  };
}

/**
 * Pure-TS offline computer-vision fretboard edge & inlay marker detector operating on
 * a single-camera grayscale (luma 0..255) frame.
 *
 * Pipeline:
 *  1. Computes vertical gradient profile (Sobel-Y) across left and right halves of the frame
 *     to locate the top and bottom edges of the guitar neck (handles mild camera tilt).
 *  2. Computes horizontal gradient profile (Sobel-X) inside the detected neck band to confirm
 *     periodic metallic fret-wire edges and identify the active horizontal fretboard span.
 *  3. Detects bright circular inlay markers near the fretboard centerline to refine confidence.
 */
export function detectFretboardFromLumaFrame(
  luma: Uint8Array,
  width: number,
  height: number,
  options?: {
    visibleFretStart?: number;
    visibleFretEnd?: number;
  },
): FretboardGeometry {
  if (width < 32 || height < 24 || luma.length < width * height) {
    return buildFretboardGeometryFromQuad(DEFAULT_FRETBOARD_QUAD, {
      visibleFretStart: options?.visibleFretStart ?? 0,
      visibleFretEnd: options?.visibleFretEnd ?? 12,
      confidence: 0.55,
      source: "edge_marker_cv",
    });
  }

  const xMin = Math.floor(width * 0.06);
  const xMax = Math.ceil(width * 0.94);
  const xMid = Math.floor(width * 0.5);

  const scanVerticalEdges = (colStart: number, colEnd: number) => {
    const rowEnergy = new Float64Array(height);
    const cols = Math.max(1, colEnd - colStart);
    for (let y = 2; y < height - 2; y += 1) {
      let sum = 0;
      const prevRow = (y - 1) * width;
      const nextRow = (y + 1) * width;
      for (let x = colStart; x < colEnd; x += 1) {
        sum += Math.abs((luma[nextRow + x] ?? 0) - (luma[prevRow + x] ?? 0));
      }
      rowEnergy[y] = sum / cols;
    }

    // Search top edge in [12%..52%] and bottom edge in [48%..88%]
    const topStart = Math.floor(height * 0.12);
    const topEnd = Math.floor(height * 0.52);
    let bestTopY = Math.floor(height * 0.34);
    let bestTopEnergy = -1;
    for (let y = topStart; y < topEnd; y += 1) {
      if (rowEnergy[y]! > bestTopEnergy) {
        bestTopEnergy = rowEnergy[y]!;
        bestTopY = y;
      }
    }

    const minNeckPx = Math.max(10, Math.floor(height * 0.14));
    const botStart = Math.max(bestTopY + minNeckPx, Math.floor(height * 0.45));
    const botEnd = Math.floor(height * 0.9);
    let bestBotY = Math.floor(height * 0.68);
    let bestBotEnergy = -1;
    for (let y = botStart; y < botEnd; y += 1) {
      if (rowEnergy[y]! > bestBotEnergy) {
        bestBotEnergy = rowEnergy[y]!;
        bestBotY = y;
      }
    }

    return {
      topNorm: clamp(bestTopY / height, 0.1, 0.55),
      botNorm: clamp(bestBotY / height, 0.45, 0.92),
      edgeStrength: 0.5 * (bestTopEnergy + bestBotEnergy),
    };
  };

  const leftHalf = scanVerticalEdges(xMin, xMid);
  const rightHalf = scanVerticalEdges(xMid, xMax);

  // Check if horizontal neck edges are actually salient; if frame is blank/uniform, fall back gracefully
  const meanEdgeStrength = 0.5 * (leftHalf.edgeStrength + rightHalf.edgeStrength);
  if (meanEdgeStrength < 6) {
    return buildFretboardGeometryFromQuad(DEFAULT_FRETBOARD_QUAD, {
      visibleFretStart: options?.visibleFretStart ?? 0,
      visibleFretEnd: options?.visibleFretEnd ?? 12,
      confidence: 0.52,
      source: "edge_marker_cv",
    });
  }

  // Scan vertical fret-wire edges (Sobel-X) inside the detected neck band
  const bandTopPx = Math.floor(Math.min(leftHalf.topNorm, rightHalf.topNorm) * height);
  const bandBotPx = Math.ceil(Math.max(leftHalf.botNorm, rightHalf.botNorm) * height);
  const bandHeight = Math.max(1, bandBotPx - bandTopPx);

  const colEnergy = new Float64Array(width);
  let maxColEnergy = 0;
  for (let x = 2; x < width - 2; x += 1) {
    let sum = 0;
    for (let y = bandTopPx + 2; y < bandBotPx - 2; y += 1) {
      const idx = y * width + x;
      sum += Math.abs((luma[idx + 1] ?? 0) - (luma[idx - 1] ?? 0));
    }
    const avg = sum / bandHeight;
    colEnergy[x] = avg;
    if (avg > maxColEnergy) maxColEnergy = avg;
  }

  // Count distinct vertical fret-wire peaks to estimate geometry confidence and horizontal extent
  const peakThreshold = Math.max(8, maxColEnergy * 0.42);
  const fretPeakXs: number[] = [];
  const minPeakSpacing = Math.max(4, Math.floor(width * 0.025));
  for (let x = xMin; x < xMax; x += 1) {
    if (
      colEnergy[x]! >= peakThreshold &&
      colEnergy[x]! >= colEnergy[x - 1]! &&
      colEnergy[x]! >= colEnergy[x + 1]!
    ) {
      const last = fretPeakXs[fretPeakXs.length - 1];
      if (last === undefined || x - last >= minPeakSpacing) {
        fretPeakXs.push(x);
      }
    }
  }

  const leftEdgeNorm =
    fretPeakXs.length >= 3
      ? clamp((fretPeakXs[0]! - width * 0.01) / width, 0.02, 0.25)
      : 0.08;
  const rightEdgeNorm =
    fretPeakXs.length >= 3
      ? clamp((fretPeakXs[fretPeakXs.length - 1]! + width * 0.01) / width, 0.72, 0.98)
      : 0.92;

  // Detect bright center-strip contrast for inlay markers
  const midY = Math.floor(0.5 * (bandTopPx + bandBotPx));
  let brightInlayPixels = 0;
  let neckMeanLuma = 0;
  let neckSampleCount = 0;
  for (let x = Math.floor(leftEdgeNorm * width); x < Math.floor(rightEdgeNorm * width); x += 2) {
    const val = luma[midY * width + x] ?? 0;
    neckMeanLuma += val;
    neckSampleCount += 1;
  }
  const avgCenterLuma = neckSampleCount > 0 ? neckMeanLuma / neckSampleCount : 100;
  for (let x = Math.floor(leftEdgeNorm * width); x < Math.floor(rightEdgeNorm * width); x += 2) {
    const val = luma[midY * width + x] ?? 0;
    if (val > avgCenterLuma + 35) brightInlayPixels += 1;
  }

  const edgeScore = clamp((meanEdgeStrength - 6) / 36, 0, 1);
  const fretScore = clamp(fretPeakXs.length / 8, 0, 1);
  const inlayBonus = brightInlayPixels >= 3 ? 0.08 : 0;
  const confidence = clamp(0.45 + 0.3 * edgeScore + 0.2 * fretScore + inlayBonus, 0.5, 0.97);

  const quad: FretboardQuad = {
    nutTop: { x: Number(leftEdgeNorm.toFixed(4)), y: Number(leftHalf.topNorm.toFixed(4)) },
    nutBottom: { x: Number(leftEdgeNorm.toFixed(4)), y: Number(leftHalf.botNorm.toFixed(4)) },
    bridgeTop: { x: Number(rightEdgeNorm.toFixed(4)), y: Number(rightHalf.topNorm.toFixed(4)) },
    bridgeBottom: { x: Number(rightEdgeNorm.toFixed(4)), y: Number(rightHalf.botNorm.toFixed(4)) },
  };

  return buildFretboardGeometryFromQuad(quad, {
    visibleFretStart: options?.visibleFretStart ?? 0,
    visibleFretEnd: options?.visibleFretEnd ?? 12,
    confidence: Number(confidence.toFixed(3)),
    source: "edge_marker_cv",
  });
}

/**
 * MediaPipe Hands 21-landmark fingertip and PIP joint indices.
 */
const MEDIAPIPE_FINGER_SPEC: ReadonlyArray<{
  finger: LeftFinger;
  tipIndex: number;
  pipIndex: number;
}> = [
  { finger: "T", tipIndex: 4, pipIndex: 3 },
  { finger: 1, tipIndex: 8, pipIndex: 6 },
  { finger: 2, tipIndex: 12, pipIndex: 10 },
  { finger: 3, tipIndex: 16, pipIndex: 14 },
  { finger: 4, tipIndex: 20, pipIndex: 18 },
];

/**
 * Maps MediaPipe Hands 21-point normalized landmarks onto guitar fretboard
 * finger annotations, pressing state, hand bounding box, and anchor fret position.
 */
export function mapMediaPipeLandmarksToFingers(
  landmarks: readonly HandLandmarkPoint[],
  fretboard: FretboardGeometry,
  handConfidence = 0.88,
): {
  fingers: TrackedFingerAnnotation[];
  handBox: HandBoundingBox | null;
  handPositionFret: number | null;
} {
  if (landmarks.length < 21) {
    return { fingers: [], handBox: null, handPositionFret: null };
  }

  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const pt of landmarks) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const pad = 0.02;
  const handBox: HandBoundingBox = {
    x: Number(clamp(minX - pad, 0, 1).toFixed(4)),
    y: Number(clamp(minY - pad, 0, 1).toFixed(4)),
    width: Number(clamp(maxX - minX + pad * 2, 0.02, 1).toFixed(4)),
    height: Number(clamp(maxY - minY + pad * 2, 0.02, 1).toFixed(4)),
  };

  const fingers: TrackedFingerAnnotation[] = [];
  for (const spec of MEDIAPIPE_FINGER_SPEC) {
    const tip = landmarks[spec.tipIndex]!;
    const pip = landmarks[spec.pipIndex]!;
    const mapped = projectPointToStringFret(tip, fretboard);

    // Determine pressing heuristic: fingertip inside fretboard AND (z closer to fretboard or finger curled)
    const curlDist = Math.hypot(tip.x - pip.x, tip.y - pip.y);
    const zPress = tip.z !== undefined && pip.z !== undefined ? tip.z <= pip.z + 0.03 : true;
    const isPressing =
      mapped.isInsideFretboard && spec.finger !== "T" && (zPress || curlDist < 0.09);

    fingers.push({
      finger: spec.finger,
      x: Number(clamp(tip.x, 0, 1).toFixed(4)),
      y: Number(clamp(tip.y, 0, 1).toFixed(4)),
      string: mapped.isInsideFretboard ? mapped.string : null,
      fret: mapped.isInsideFretboard ? mapped.fret : null,
      isPressing,
      confidence: Number(clamp(handConfidence * (mapped.isInsideFretboard ? 1 : 0.72), 0, 1).toFixed(3)),
    });
  }

  // Hand position = index finger fret (or lowest active non-thumb fret)
  const indexFinger = fingers.find((f) => f.finger === 1 && f.fret !== null);
  const frettedFingers = fingers
    .filter((f) => f.finger !== "T" && f.fret !== null && f.fret > 0)
    .map((f) => f.fret!);
  const handPositionFret =
    indexFinger?.fret ??
    (frettedFingers.length > 0 ? Math.min(...frettedFingers) : null);

  return { fingers, handBox, handPositionFret };
}

/**
 * Finds the best guitar (string, fret) in the visible fretboard range for a MIDI pitch,
 * preferring positions near `anchorFret` for smooth kinematic fretting hand motion.
 */
function findPlayableStringFretForMidi(
  midiPitch: number,
  fretboard: FretboardGeometry,
  anchorFret: number,
): { string: number; fret: number } {
  const roundedMidi = Math.round(midiPitch);
  let best = { string: 3, fret: clamp(anchorFret, 1, fretboard.visibleFretEnd), cost: Infinity };

  for (let str = 1; str <= 6; str += 1) {
    // STANDARD_GUITAR_TUNING is low-E (str 6) -> high-E (str 1)
    const openMidi = STANDARD_GUITAR_TUNING[6 - str] ?? 40;
    const fret = roundedMidi - openMidi;
    if (fret < fretboard.visibleFretStart || fret > fretboard.visibleFretEnd) {
      continue;
    }
    const distFromAnchor = Math.abs(fret - anchorFret);
    const middleStringBonus = str >= 2 && str <= 5 ? -0.4 : 0;
    const cost = distFromAnchor + middleStringBonus;
    if (cost < best.cost) {
      best = { string: str, fret, cost };
    }
  }
  return { string: best.string, fret: best.fret };
}

/**
 * Generates a realistic 21-point MediaPipe Hands skeleton anchored around active
 * finger tips when direct MediaPipe landmarks were occluded or unavailable.
 */
export function synthesizeHandLandmarksAroundFingers(
  fingers: readonly TrackedFingerAnnotation[],
  fretboard: FretboardGeometry,
): { landmarks: HandLandmarkPoint[]; handBox: HandBoundingBox } {
  const activeFingers = fingers.filter((f) => f.finger !== "T");
  const avgX =
    activeFingers.length > 0
      ? activeFingers.reduce((acc, f) => acc + f.x, 0) / activeFingers.length
      : 0.45;
  const avgY =
    activeFingers.length > 0
      ? activeFingers.reduce((acc, f) => acc + f.y, 0) / activeFingers.length
      : 0.5;

  const wrist: HandLandmarkPoint = {
    x: clamp(avgX - 0.02, 0.02, 0.98),
    y: clamp(avgY + 0.2, 0.05, 0.97),
    z: 0.04,
  };

  const getFingerTip = (finger: LeftFinger, dx: number, dy: number): HandLandmarkPoint => {
    const found = fingers.find((f) => f.finger === finger);
    if (found) return { x: found.x, y: found.y, z: -0.02 };
    return {
      x: clamp(avgX + dx, 0.02, 0.98),
      y: clamp(avgY + dy, 0.02, 0.98),
      z: 0.01,
    };
  };

  const tTip = getFingerTip("T", -0.05, -0.04);
  const f1Tip = getFingerTip(1, -0.045, 0);
  const f2Tip = getFingerTip(2, -0.012, -0.015);
  const f3Tip = getFingerTip(3, 0.022, -0.01);
  const f4Tip = getFingerTip(4, 0.055, 0.01);

  const chain = (tip: HandLandmarkPoint, spreadX: number): HandLandmarkPoint[] => {
    const mcp = {
      x: clamp(lerp(wrist.x, tip.x, 0.48) + spreadX, 0.01, 0.99),
      y: clamp(lerp(wrist.y, tip.y, 0.44), 0.01, 0.99),
      z: 0.02,
    };
    const pip = {
      x: clamp(lerp(mcp.x, tip.x, 0.52), 0.01, 0.99),
      y: clamp(lerp(mcp.y, tip.y, 0.55), 0.01, 0.99),
      z: 0.0,
    };
    const dip = {
      x: clamp(lerp(pip.x, tip.x, 0.58), 0.01, 0.99),
      y: clamp(lerp(pip.y, tip.y, 0.6), 0.01, 0.99),
      z: -0.01,
    };
    return [mcp, pip, dip, tip];
  };

  // Ensure fretboard ref is respected for wrist placement below bottom neck edge
  const neckBottomCenter = evaluateQuadPoint(fretboard.quad, clamp(avgX, 0, 1), 1);
  wrist.y = clamp(Math.max(wrist.y, neckBottomCenter.y + 0.09), 0.1, 0.96);

  const landmarks: HandLandmarkPoint[] = [
    wrist,
    ...chain(tTip, -0.03),
    ...chain(f1Tip, -0.02),
    ...chain(f2Tip, -0.005),
    ...chain(f3Tip, 0.012),
    ...chain(f4Tip, 0.028),
  ];

  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const pt of landmarks) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  return {
    landmarks,
    handBox: {
      x: Number(clamp(minX - 0.015, 0, 1).toFixed(4)),
      y: Number(clamp(minY - 0.015, 0, 1).toFixed(4)),
      width: Number(clamp(maxX - minX + 0.03, 0.04, 1).toFixed(4)),
      height: Number(clamp(maxY - minY + 0.03, 0.04, 1).toFixed(4)),
    },
  };
}

/**
 * Fuses offline video tracking (MediaPipe Hands + fretboard edge/marker geometry)
 * with the aligned dry-DI audio take analysis (pitch contour, bends, vibrato, polyphonic chords)
 * into a validated `VideoOverlayData` structure persisted to `VideoRecording.overlays_json`.
 */
export function buildOfflineVideoOverlayData(params: {
  sync: VideoSyncMetadata;
  fretboard?: FretboardGeometry | null;
  rawFrames?: readonly RawTrackedVideoFrame[];
  takeAnalysis?: TakeAnalysisResult | null;
  chordHints?: readonly ChordOverlaySegment[];
  trackingBackend?: VideoTrackingBackend;
  sampleFps?: number;
}): VideoOverlayData {
  const fretboard =
    params.fretboard ??
    buildFretboardGeometryFromQuad(DEFAULT_FRETBOARD_QUAD, {
      visibleFretStart: 0,
      visibleFretEnd: 12,
      confidence: 0.78,
      source: "edge_marker_cv",
    });

  const durationSec = Math.max(
    0.5,
    params.sync.durationSeconds ||
      params.takeAnalysis?.durationSeconds ||
      (params.rawFrames?.length
        ? params.rawFrames[params.rawFrames.length - 1]!.timeSec
        : 4),
  );
  const videoOffsetSec = params.sync.videoStartOffsetMs / 1000;

  // 1. Build video-aligned pitch trace from DI TakeAnalysisResult (downsampled to ~30 Hz for compact storage)
  const pitchTrace: PitchTracePoint[] = [];
  if (params.takeAnalysis && params.takeAnalysis.contour.length > 0) {
    const bendRanges = params.takeAnalysis.bends.map((b) => ({
      start: b.riseStartTimeSec - videoOffsetSec,
      end: b.plateauEndTimeSec - videoOffsetSec,
    }));
    const vibratoRanges = params.takeAnalysis.vibratoPassages.map((v) => ({
      start: v.startTimeSec - videoOffsetSec,
      end: v.endTimeSec - videoOffsetSec,
    }));

    let lastIncludedT = -1;
    for (const pt of params.takeAnalysis.contour) {
      const videoT = pt.t - videoOffsetSec;
      if (videoT < 0 || videoT > durationSec + 0.05) continue;
      if (lastIncludedT >= 0 && videoT - lastIncludedT < 0.032) continue;
      lastIncludedT = videoT;

      const roundedMidi = pt.midiFloat !== null ? Math.round(pt.midiFloat) : null;
      const centsError =
        pt.midiFloat !== null && roundedMidi !== null
          ? Number(((pt.midiFloat - roundedMidi) * 100).toFixed(1))
          : null;

      pitchTrace.push({
        timeSec: Number(videoT.toFixed(3)),
        midiFloat: pt.midiFloat !== null ? Number(pt.midiFloat.toFixed(3)) : null,
        centsError,
        confidence: Number(clamp(pt.confidence, 0, 1).toFixed(3)),
        noteName: roundedMidi !== null ? midiToNoteName(roundedMidi) : null,
        isBend: bendRanges.some((r) => videoT >= r.start && videoT <= r.end),
        isVibrato: vibratoRanges.some((r) => videoT >= r.start && videoT <= r.end),
      });
    }
  }

  // 2. Build synchronized chord overlay segments from DI polyphonic detections + optional progression hints
  const chords: ChordOverlaySegment[] = [];
  if (params.takeAnalysis?.chords && params.takeAnalysis.chords.length > 0) {
    for (const evt of params.takeAnalysis.chords) {
      const symbol = evt.detectedSymbol ?? evt.bestCandidateSymbol;
      if (!symbol || evt.confidence < 0.42) continue;
      const startT = clamp(evt.startTimeSec - videoOffsetSec, 0, durationSec);
      const endT = clamp(evt.endTimeSec - videoOffsetSec, startT + 0.1, durationSec);
      chords.push({
        startTimeSec: Number(startT.toFixed(3)),
        endTimeSec: Number(endT.toFixed(3)),
        symbol,
        confidence: Number(clamp(evt.confidence, 0, 1).toFixed(3)),
        source: "di_polyphonic",
      });
    }
  }
  if (chords.length === 0 && params.chordHints && params.chordHints.length > 0) {
    for (const hint of params.chordHints) {
      chords.push({
        ...hint,
        startTimeSec: clamp(hint.startTimeSec, 0, durationSec),
        endTimeSec: clamp(hint.endTimeSec, 0, durationSec),
      });
    }
  }
  // If single-note DI take without explicit chords, infer tonal center chord badge from dominant note cluster
  if (chords.length === 0 && pitchTrace.length > 0) {
    const voiced = pitchTrace.filter((p) => p.midiFloat !== null && p.confidence >= 0.65);
    if (voiced.length > 0) {
      const pcCounts = new Array<number>(12).fill(0);
      for (const p of voiced) {
        const pc = ((Math.round(p.midiFloat!) % 12) + 12) % 12;
        pcCounts[pc] = (pcCounts[pc] ?? 0) + 1;
      }
      let topPc = 9; // A
      let topCount = -1;
      for (let pc = 0; pc < 12; pc += 1) {
        if ((pcCounts[pc] ?? 0) > topCount) {
          topCount = pcCounts[pc]!;
          topPc = pc;
        }
      }
      const hasMinorThird = (pcCounts[(topPc + 3) % 12] ?? 0) > (pcCounts[(topPc + 4) % 12] ?? 0);
      const noteNames = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
      const root = noteNames[topPc] ?? "A";
      chords.push({
        startTimeSec: 0,
        endTimeSec: Number(durationSec.toFixed(3)),
        symbol: hasMinorThird ? `${root}m7` : `${root}7`,
        confidence: 0.64,
        source: "hand_voicing",
      });
    }
  }

  // 3. Build per-frame overlay metadata
  const sampleFps = clamp(params.sampleFps ?? 12, 4, 30);
  const sourceFrames: RawTrackedVideoFrame[] =
    params.rawFrames && params.rawFrames.length > 0
      ? [...params.rawFrames].sort((a, b) => a.timeSec - b.timeSec)
      : (() => {
          const generated: RawTrackedVideoFrame[] = [];
          const step = 1 / sampleFps;
          for (let t = 0; t <= durationSec + 0.001; t += step) {
            generated.push({
              timeSec: Number(Math.min(t, durationSec).toFixed(3)),
              handDetected: false,
              handConfidence: 0,
            });
          }
          return generated;
        })();

  let anchorFret = Math.max(
    1,
    Math.min(5, Math.round((fretboard.visibleFretStart + fretboard.visibleFretEnd) * 0.4)),
  );

  const frames: VideoOverlayFrame[] = sourceFrames.map((raw) => {
    const t = clamp(raw.timeSec, 0, durationSec);

    // Nearest pitch trace point
    let nearestPitch: PitchTracePoint | null = null;
    let bestPitchDist = Infinity;
    for (const pt of pitchTrace) {
      const dist = Math.abs(pt.timeSec - t);
      if (dist < bestPitchDist) {
        bestPitchDist = dist;
        nearestPitch = pt;
      } else if (pt.timeSec > t + 0.15) {
        break;
      }
    }
    const pitchAtFrame = bestPitchDist <= 0.12 ? nearestPitch : null;

    // Active chord at this timestamp
    const chordAtFrame =
      chords.find((c) => t >= c.startTimeSec - 0.02 && t <= c.endTimeSec + 0.02) ??
      null;

    let fingers: TrackedFingerAnnotation[] = [];
    let handBox: HandBoundingBox | null = raw.handBox ?? null;
    let landmarks: HandLandmarkPoint[] = raw.landmarks ? [...raw.landmarks] : [];
    let handPositionFret: number | null = raw.handPositionFret ?? null;
    let handDetected = raw.handDetected;
    let handConfidence = raw.handConfidence;

    if (landmarks.length >= 21) {
      const mapped = mapMediaPipeLandmarksToFingers(
        landmarks,
        fretboard,
        Math.max(0.5, raw.handConfidence),
      );
      fingers = mapped.fingers;
      handBox = mapped.handBox;
      handPositionFret = mapped.handPositionFret;
      handDetected = true;
      if (handPositionFret !== null && handPositionFret > 0) {
        anchorFret = handPositionFret;
      }
    } else if (raw.fingers && raw.fingers.length > 0) {
      fingers = raw.fingers.map((f) => {
        if (f.string !== null && f.fret !== null) return f;
        const proj = projectPointToStringFret({ x: f.x, y: f.y }, fretboard);
        return {
          ...f,
          string: proj.isInsideFretboard ? proj.string : null,
          fret: proj.isInsideFretboard ? proj.fret : null,
        };
      });
      const synth = synthesizeHandLandmarksAroundFingers(fingers, fretboard);
      landmarks = synth.landmarks;
      handBox = handBox ?? synth.handBox;
      const idxF = fingers.find((f) => f.finger === 1 && f.fret !== null);
      handPositionFret = handPositionFret ?? idxF?.fret ?? anchorFret;
      handDetected = true;
      handConfidence = Math.max(0.65, raw.handConfidence);
    } else if (pitchAtFrame && pitchAtFrame.midiFloat !== null) {
      // DI-assisted kinematic hand estimation when hand landmarks are occluded
      const target = findPlayableStringFretForMidi(
        pitchAtFrame.midiFloat,
        fretboard,
        anchorFret,
      );
      const basePos = clamp(
        target.fret <= 1 ? 1 : Math.max(1, target.fret - 1),
        1,
        Math.max(1, fretboard.visibleFretEnd - 3),
      );
      anchorFret = basePos;
      const activeFingerNum = clamp(target.fret - basePos + 1, 1, 4) as 1 | 2 | 3 | 4;

      fingers = ([1, 2, 3, 4] as const).map((fingerNum) => {
        const fingerFret = clamp(
          basePos + (fingerNum - 1),
          fretboard.visibleFretStart,
          fretboard.visibleFretEnd,
        );
        const fingerStr = fingerNum === activeFingerNum ? target.string : clamp(target.string + (fingerNum % 2 === 0 ? 0 : 1), 1, 6);
        const pt = projectStringFretToPoint(fingerStr, fingerFret, fretboard);
        return {
          finger: fingerNum,
          x: Number(pt.x.toFixed(4)),
          y: Number(pt.y.toFixed(4)),
          string: fingerStr,
          fret: fingerFret,
          isPressing: fingerNum === activeFingerNum,
          confidence: Number(clamp(pitchAtFrame.confidence * 0.84, 0.45, 0.9).toFixed(3)),
        };
      });

      const synth = synthesizeHandLandmarksAroundFingers(fingers, fretboard);
      landmarks = synth.landmarks;
      handBox = synth.handBox;
      handPositionFret = basePos;
      handDetected = true;
      handConfidence = Number(clamp(pitchAtFrame.confidence * 0.84, 0.5, 0.9).toFixed(3));
    }

    return {
      timeSec: Number(t.toFixed(3)),
      handDetected,
      handConfidence: Number(clamp(handConfidence, 0, 1).toFixed(3)),
      handPositionFret,
      handBox,
      landmarks,
      fingers,
      chordSymbol: chordAtFrame?.symbol ?? null,
      chordConfidence: chordAtFrame?.confidence ?? 0,
      midiPitch: pitchAtFrame?.midiFloat ?? null,
      noteName: pitchAtFrame?.noteName ?? null,
      centsError: pitchAtFrame?.centsError ?? null,
      isBending: pitchAtFrame?.isBend ?? false,
      isVibrato: pitchAtFrame?.isVibrato ?? false,
    };
  });

  return VideoOverlayDataSchema.parse({
    version: 1,
    sync: {
      ...params.sync,
      durationSeconds: Number(durationSec.toFixed(3)),
    },
    analysisStatus: "completed",
    analyzedAt: new Date().toISOString(),
    trackingBackend: params.trackingBackend ?? "browser-cv-fallback",
    aiRefinement: null,
    fretboard,
    frames,
    chords,
    pitchTrace,
    defaultVisibility: {
      fretboard: true,
      hand: true,
      chord: true,
      pitchTrace: true,
    },
  });
}
