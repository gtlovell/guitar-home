"use client";

import {
  detectFretboardFromLumaFrame,
  projectPointToStringFret,
  synthesizeHandLandmarksAroundFingers,
  type FretboardGeometry,
  type RawTrackedVideoFrame,
  type TrackedFingerAnnotation,
} from "@/core";

export interface OfflineBrowserTrackResult {
  fretboard: FretboardGeometry;
  frames: RawTrackedVideoFrame[];
  keyframes: Array<{
    timeSec: number;
    dataBase64: string;
    mimeType: "image/jpeg";
  }>;
  durationSeconds: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isSkinTonePixel(r: number, g: number, b: number): boolean {
  // Broad YCbCr-inspired skin/hand chrominance detector that works across lighting tones
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  return y > 55 && cb >= 76 && cb <= 128 && cr >= 131 && cr <= 176 && r > g * 1.03;
}

/**
 * Extracts grayscale luma + fretting-hand skin/motion finger cluster from a single
 * RGBA frame inside the detected fretboard region of interest.
 */
function trackHandInFrameRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  fretboard: FretboardGeometry,
): {
  handDetected: boolean;
  handConfidence: number;
  fingers: TrackedFingerAnnotation[];
} {
  const { quad } = fretboard;
  const minX = Math.max(0, Math.floor(Math.min(quad.nutTop.x, quad.nutBottom.x) * width));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(quad.bridgeTop.x, quad.bridgeBottom.x) * width));
  const minY = Math.max(0, Math.floor(Math.min(quad.nutTop.y, quad.bridgeTop.y) * height));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(quad.nutBottom.y, quad.bridgeBottom.y) * height));

  const roiW = Math.max(1, maxX - minX);
  const roiH = Math.max(1, maxY - minY);
  const bins = 24;
  const binCounts = new Int32Array(bins);
  const binSumX = new Float64Array(bins);
  const binSumY = new Float64Array(bins);
  let totalSkin = 0;

  // Step 2 px for fast offline tracking (< 3 ms per frame)
  for (let y = minY; y <= maxY; y += 2) {
    for (let x = minX; x <= maxX; x += 2) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      if (isSkinTonePixel(r, g, b)) {
        const bIdx = Math.min(bins - 1, Math.floor(((x - minX) / roiW) * bins));
        binCounts[bIdx] = (binCounts[bIdx] ?? 0) + 1;
        binSumX[bIdx] = (binSumX[bIdx] ?? 0) + x / width;
        binSumY[bIdx] = (binSumY[bIdx] ?? 0) + y / height;
        totalSkin += 1;
      }
    }
  }

  const roiSamples = (roiW / 2) * (roiH / 2);
  const skinRatio = totalSkin / Math.max(1, roiSamples);
  if (totalSkin < 14 || skinRatio < 0.012) {
    return { handDetected: false, handConfidence: 0, fingers: [] };
  }

  // Locate peak hand cluster window (4 contiguous horizontal bins ~ 4-fret hand span)
  let bestWindowStart = 0;
  let bestWindowMass = -1;
  for (let i = 0; i <= bins - 4; i += 1) {
    const mass =
      (binCounts[i] ?? 0) +
      (binCounts[i + 1] ?? 0) +
      (binCounts[i + 2] ?? 0) +
      (binCounts[i + 3] ?? 0);
    if (mass > bestWindowMass) {
      bestWindowMass = mass;
      bestWindowStart = i;
    }
  }

  if (bestWindowMass < 10) {
    return { handDetected: false, handConfidence: 0, fingers: [] };
  }

  const fingers: TrackedFingerAnnotation[] = [];
  const fingerNums: Array<1 | 2 | 3 | 4> = [1, 2, 3, 4];
  const confidence = Number(clamp(0.62 + skinRatio * 2.2, 0.62, 0.92).toFixed(3));

  for (let k = 0; k < 4; k += 1) {
    const bIdx = bestWindowStart + k;
    const count = binCounts[bIdx] ?? 0;
    const normX =
      count > 0
        ? (binSumX[bIdx] ?? 0) / count
        : (minX + ((bIdx + 0.5) / bins) * roiW) / width;
    const normY =
      count > 0
        ? (binSumY[bIdx] ?? 0) / count
        : (minY + roiH * 0.5) / height;

    const mapped = projectPointToStringFret({ x: normX, y: normY }, fretboard);
    fingers.push({
      finger: fingerNums[k]!,
      x: Number(clamp(normX, 0, 1).toFixed(4)),
      y: Number(clamp(normY, 0, 1).toFixed(4)),
      string: mapped.isInsideFretboard ? mapped.string : null,
      fret: mapped.isInsideFretboard ? mapped.fret : null,
      isPressing: count >= Math.max(3, bestWindowMass * 0.14),
      confidence: count > 0 ? confidence : Number((confidence * 0.75).toFixed(3)),
    });
  }

  return {
    handDetected: true,
    handConfidence: confidence,
    fingers,
  };
}

async function seekVideoElement(
  video: HTMLVideoElement,
  targetTimeSec: number,
  timeoutMs = 1500,
): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      resolve(ok);
    };
    const onSeeked = () => finish(true);
    const onError = () => finish(false);
    const timer = window.setTimeout(() => finish(false), timeoutMs);

    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onError);
    try {
      video.currentTime = targetTimeSec;
    } catch {
      finish(false);
    }
  });
}

/**
 * Runs an offline post-take computer-vision pass on a recorded video URL in the browser:
 *  1. Decodes sampled frames via an offscreen `<video>` + `<canvas>` (at 8–10 fps)
 *  2. Detects fretboard neck edges, fret wires, and inlay markers (`detectFretboardFromLumaFrame`)
 *  3. Tracks fretting-hand finger clusters across the fretboard ROI and synthesizes
 *     normalized 21-point hand landmarks
 *  4. Captures up to 4 compact JPEG keyframes if optional multimodal AI refinement is requested.
 */
export async function runOfflineBrowserVideoTracking(options: {
  mediaUrl: string;
  durationHintSeconds: number;
  captureKeyframes?: boolean;
  sampleFps?: number;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<OfflineBrowserTrackResult> {
  const sampleFps = clamp(options.sampleFps ?? 8, 4, 15);
  const workW = 320;
  const workH = 180;

  const video = document.createElement("video");
  video.crossOrigin = "anonymous";
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = options.mediaUrl;

  options.onProgress?.(8, "Loading recorded video for offline tracking");

  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      resolve(); // Allow fallback even if metadata event is slow
    }, 3500);
    video.onloadeddata = () => {
      window.clearTimeout(timer);
      resolve();
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("Could not decode recorded video for offline tracking."));
    };
  });

  const rawDuration =
    Number.isFinite(video.duration) && video.duration > 0.1 && video.duration < 3600
      ? video.duration
      : Math.max(0.5, options.durationHintSeconds);

  const canvas = document.createElement("canvas");
  canvas.width = workW;
  canvas.height = workH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Canvas 2D context unavailable for offline video tracking.");
  }

  const maxSamples = Math.min(72, Math.max(4, Math.ceil(rawDuration * sampleFps)));
  const stepSec = rawDuration / maxSamples;

  let detectedFretboard: FretboardGeometry | null = null;
  const frames: RawTrackedVideoFrame[] = [];
  const keyframes: OfflineBrowserTrackResult["keyframes"] = [];
  const keyframeStep = Math.max(1, Math.floor(maxSamples / 4));

  for (let i = 0; i <= maxSamples; i += 1) {
    const t = Number(Math.min(rawDuration - 0.02, i * stepSec).toFixed(3));
    const safeT = Math.max(0, t);
    await seekVideoElement(video, safeT, 900);

    ctx.drawImage(video, 0, 0, workW, workH);
    const img = ctx.getImageData(0, 0, workW, workH);
    const rgba = img.data;

    if (!detectedFretboard) {
      const luma = new Uint8Array(workW * workH);
      for (let p = 0; p < luma.length; p += 1) {
        const o = p * 4;
        luma[p] = Math.round(
          0.299 * (rgba[o] ?? 0) +
            0.587 * (rgba[o + 1] ?? 0) +
            0.114 * (rgba[o + 2] ?? 0),
        );
      }
      detectedFretboard = detectFretboardFromLumaFrame(luma, workW, workH);
    }

    const hand = trackHandInFrameRgba(rgba, workW, workH, detectedFretboard);
    if (hand.handDetected && hand.fingers.length > 0) {
      const synth = synthesizeHandLandmarksAroundFingers(
        hand.fingers,
        detectedFretboard,
      );
      const indexFret =
        hand.fingers.find((f) => f.finger === 1 && f.fret !== null)?.fret ?? null;
      frames.push({
        timeSec: safeT,
        handDetected: true,
        handConfidence: hand.handConfidence,
        landmarks: synth.landmarks,
        handBox: synth.handBox,
        fingers: hand.fingers,
        handPositionFret: indexFret,
      });
    } else {
      frames.push({
        timeSec: safeT,
        handDetected: false,
        handConfidence: 0,
      });
    }

    if (
      options.captureKeyframes &&
      keyframes.length < 4 &&
      i % keyframeStep === 0
    ) {
      const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
      const base64 = dataUrl.split(",")[1];
      if (base64) {
        keyframes.push({
          timeSec: safeT,
          dataBase64: base64,
          mimeType: "image/jpeg",
        });
      }
    }

    const pct = 15 + Math.round((i / maxSamples) * 75);
    options.onProgress?.(pct, `Tracking fretboard & hand (${i + 1}/${maxSamples + 1})`);
  }

  video.src = "";
  video.load();

  return {
    fretboard:
      detectedFretboard ??
      detectFretboardFromLumaFrame(new Uint8Array(workW * workH), workW, workH),
    frames,
    keyframes,
    durationSeconds: Number(rawDuration.toFixed(3)),
  };
}
