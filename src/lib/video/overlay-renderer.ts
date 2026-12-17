"use client";

import {
  sampleOverlayStateAtTime,
  type FretboardGeometry,
  type OverlayLayerVisibility,
  type VideoOverlayData,
} from "@/core";

const HAND_SKELETON_EDGES: ReadonlyArray<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4], // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8], // Index
  [0, 9], [9, 10], [10, 11], [11, 12], // Middle
  [0, 13], [13, 14], [14, 15], [15, 16], // Ring
  [0, 17], [17, 18], [18, 19], [19, 20], // Pinky
  [5, 9], [9, 13], [13, 17], // Knuckle bridge
];

const FINGER_COLORS: Record<string, string> = {
  T: "#a78bfa",
  "1": "#38bdf8",
  "2": "#34d399",
  "3": "#f59e0b",
  "4": "#f472b6",
};

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawFretboardLayer(
  ctx: CanvasRenderingContext2D,
  fretboard: FretboardGeometry,
  w: number,
  h: number,
): void {
  const { quad } = fretboard;
  ctx.save();

  // Translucent fretboard boundary polygon
  ctx.beginPath();
  ctx.moveTo(quad.nutTop.x * w, quad.nutTop.y * h);
  ctx.lineTo(quad.bridgeTop.x * w, quad.bridgeTop.y * h);
  ctx.lineTo(quad.bridgeBottom.x * w, quad.bridgeBottom.y * h);
  ctx.lineTo(quad.nutBottom.x * w, quad.nutBottom.y * h);
  ctx.closePath();
  ctx.fillStyle = "rgba(14, 165, 233, 0.06)";
  ctx.fill();
  ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Fret wires + subtle fret numbers
  ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  for (const fl of fretboard.fretLines) {
    ctx.strokeStyle =
      fl.fret === 0
        ? "rgba(245, 158, 11, 0.85)"
        : "rgba(148, 163, 184, 0.45)";
    ctx.lineWidth = fl.fret === 0 ? 2.2 : 1;
    ctx.beginPath();
    ctx.moveTo(fl.topX * w, fl.topY * h);
    ctx.lineTo(fl.bottomX * w, fl.bottomY * h);
    ctx.stroke();

    if (fl.fret === 0 || fl.fret % 3 === 0 || fl.fret === 5 || fl.fret === 7 || fl.fret === 12) {
      ctx.fillStyle = "rgba(226, 232, 240, 0.78)";
      ctx.fillText(String(fl.fret), fl.topX * w, Math.max(12, fl.topY * h - 6));
    }
  }

  // 6 strings
  for (const sl of fretboard.stringLines) {
    ctx.strokeStyle = "rgba(226, 232, 240, 0.28)";
    ctx.lineWidth = 0.85 + (sl.string - 1) * 0.15;
    ctx.beginPath();
    ctx.moveTo(sl.startX * w, sl.startY * h);
    ctx.lineTo(sl.endX * w, sl.endY * h);
    ctx.stroke();
  }

  // Inlay markers
  for (const inlay of fretboard.inlayMarkers) {
    ctx.fillStyle = "rgba(251, 191, 36, 0.55)";
    ctx.beginPath();
    ctx.arc(inlay.x * w, inlay.y * h, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Renders all enabled M14 synchronized video overlays onto a transparent 2D `<canvas>`
 * layered above the `<video>` element at 60 fps:
 *  - Fretboard perspective grid & inlay markers
 *  - Fretting-hand 21-point MediaPipe skeleton, position badge, & finger string/fret callouts
 *  - Active detected chord HUD badge
 *  - Scrolling live pitch-contour ribbon aligned to the dry-DI take
 */
export function renderVideoOverlaysToCanvas(params: {
  canvas: HTMLCanvasElement;
  overlayData: VideoOverlayData | null;
  videoTimeSec: number;
  visibility: OverlayLayerVisibility;
  syncDriftMs?: number;
}): {
  activeChordSymbol: string | null;
  handPositionFret: number | null;
  currentNoteName: string | null;
  currentCentsError: number | null;
} {
  const { canvas, overlayData, videoTimeSec, visibility } = params;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return {
      activeChordSymbol: null,
      handPositionFret: null,
      currentNoteName: null,
      currentCentsError: null,
    };
  }

  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (!overlayData) {
    return {
      activeChordSymbol: null,
      handPositionFret: null,
      currentNoteName: null,
      currentCentsError: null,
    };
  }

  const sampled = sampleOverlayStateAtTime(overlayData, videoTimeSec);
  const frame = sampled.frame;

  // 1. Fretboard geometry overlay layer
  if (visibility.fretboard && overlayData.fretboard) {
    drawFretboardLayer(ctx, overlayData.fretboard, w, h);
  }

  // 2. Fretting-hand position & finger annotations layer
  if (visibility.hand && frame && frame.handDetected) {
    ctx.save();

    // Hand bounding box + position fret pill
    if (frame.handBox) {
      const bx = frame.handBox.x * w;
      const by = frame.handBox.y * h;
      const bw = frame.handBox.width * w;
      const bh = frame.handBox.height * h;

      ctx.strokeStyle = "rgba(56, 189, 248, 0.5)";
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 4]);
      drawRoundedRect(ctx, bx, by, bw, bh, 8);
      ctx.stroke();
      ctx.setLineDash([]);

      if (frame.handPositionFret !== null) {
        const badgeText = `Pos: Fret ${frame.handPositionFret}`;
        ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(badgeText).width + 14;
        const badgeY = Math.max(8, by - 24);
        ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
        drawRoundedRect(ctx, bx, badgeY, tw, 20, 6);
        ctx.fill();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.7)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#e0f2fe";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(badgeText, bx + 7, badgeY + 10);
      }
    }

    // 21-point MediaPipe Hands skeleton
    if (frame.landmarks.length >= 21) {
      ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
      ctx.lineWidth = 1.6;
      for (const [aIdx, bIdx] of HAND_SKELETON_EDGES) {
        const a = frame.landmarks[aIdx];
        const b = frame.landmarks[bIdx];
        if (!a || !b) continue;
        ctx.beginPath();
        ctx.moveTo(a.x * w, a.y * h);
        ctx.lineTo(b.x * w, b.y * h);
        ctx.stroke();
      }
      ctx.fillStyle = "rgba(186, 230, 253, 0.75)";
      for (const pt of frame.landmarks) {
        ctx.beginPath();
        ctx.arc(pt.x * w, pt.y * h, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Individual finger annotations (1..4 + T) with string/fret badges
    for (const fi of frame.fingers) {
      const fx = fi.x * w;
      const fy = fi.y * h;
      const color = FINGER_COLORS[String(fi.finger)] ?? "#38bdf8";
      const radius = fi.isPressing ? 11 : 8;

      ctx.beginPath();
      ctx.arc(fx, fy, radius, 0, Math.PI * 2);
      ctx.fillStyle = fi.isPressing ? color : "rgba(15, 23, 42, 0.78)";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = fi.isPressing ? "#ffffff" : color;
      ctx.stroke();

      ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = fi.isPressing ? "#090d16" : "#f8fafc";
      ctx.fillText(String(fi.finger), fx, fy + 0.5);

      if (fi.isPressing && fi.string !== null && fi.fret !== null) {
        const label = `S${fi.string}·F${fi.fret}`;
        ctx.font = "600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        const lw = ctx.measureText(label).width + 8;
        const lx = fx - lw / 2;
        const ly = fy - radius - 17;
        ctx.fillStyle = "rgba(9, 13, 22, 0.85)";
        drawRoundedRect(ctx, lx, ly, lw, 14, 4);
        ctx.fill();
        ctx.fillStyle = "#f8fafc";
        ctx.fillText(label, fx, ly + 7.5);
      }
    }

    ctx.restore();
  }

  // 3. Synchronized detected chord label HUD (top-left)
  const chordSymbol = sampled.activeChord?.symbol ?? frame?.chordSymbol ?? null;
  const chordConfidence =
    sampled.activeChord?.confidence ?? frame?.chordConfidence ?? 0;

  if (visibility.chord && chordSymbol) {
    ctx.save();
    const padX = 14;
    const padY = 12;
    const cardW = 146;
    const cardH = 56;

    ctx.fillStyle = "rgba(12, 14, 18, 0.84)";
    drawRoundedRect(ctx, padX, padY, cardW, cardH, 10);
    ctx.fill();
    ctx.strokeStyle = "rgba(245, 158, 11, 0.65)";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.font = "600 10px ui-sans-serif, system-ui, sans-serif";
    ctx.fillStyle = "rgba(251, 191, 36, 0.9)";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const sourceTag =
      sampled.activeChord?.source === "ai_refined"
        ? "CHORD · AI"
        : sampled.activeChord?.source === "di_polyphonic"
          ? "CHORD · DI"
          : "CHORD";
    ctx.fillText(sourceTag, padX + 12, padY + 8);

    ctx.font = "700 22px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#ffffff";
    ctx.fillText(chordSymbol, padX + 12, padY + 23);

    ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(148, 163, 184, 0.95)";
    ctx.textAlign = "right";
    ctx.fillText(
      `${Math.round(chordConfidence * 100)}%`,
      padX + cardW - 10,
      padY + 10,
    );
    ctx.restore();
  }

  // 4. Synchronized live pitch-contour trace ribbon (bottom edge, aligned to DI take)
  if (visibility.pitchTrace) {
    ctx.save();
    const ribbonH = Math.max(66, Math.round(h * 0.16));
    const ribbonY = h - ribbonH - 10;
    const ribbonX = 14;
    const ribbonW = w - 28;

    ctx.fillStyle = "rgba(9, 11, 15, 0.82)";
    drawRoundedRect(ctx, ribbonX, ribbonY, ribbonW, ribbonH, 10);
    ctx.fill();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
    ctx.lineWidth = 1;
    ctx.stroke();

    const historySec = 2.2;
    const lookaheadSec = 0.6;
    const totalSpanSec = historySec + lookaheadSec;
    const playheadRatio = historySec / totalSpanSec;
    const playheadX = ribbonX + ribbonW * playheadRatio;

    // Playhead vertical cursor
    ctx.strokeStyle = "rgba(251, 191, 36, 0.85)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(playheadX, ribbonY + 6);
    ctx.lineTo(playheadX, ribbonY + ribbonH - 6);
    ctx.stroke();

    // Compute dynamic MIDI range for visible pitch window
    const voiced = sampled.pitchWindow.filter((p) => p.midiFloat !== null);
    let minMidi = 48;
    let maxMidi = 72;
    if (voiced.length > 0) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const p of voiced) {
        if (p.midiFloat! < lo) lo = p.midiFloat!;
        if (p.midiFloat! > hi) hi = p.midiFloat!;
      }
      minMidi = Math.floor(lo) - 2;
      maxMidi = Math.max(minMidi + 6, Math.ceil(hi) + 2);
    }

    // Semitone guide gridlines
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    for (let m = Math.ceil(minMidi); m <= Math.floor(maxMidi); m += 2) {
      const yNorm = 1 - (m - minMidi) / Math.max(1, maxMidi - minMidi);
      const gy = ribbonY + 12 + yNorm * (ribbonH - 24);
      ctx.beginPath();
      ctx.moveTo(ribbonX + 8, gy);
      ctx.lineTo(ribbonX + ribbonW - 8, gy);
      ctx.stroke();
    }

    // Draw continuous pitch trace polyline
    if (sampled.pitchWindow.length > 0) {
      let drawing = false;
      ctx.lineWidth = 2.4;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      for (const pt of sampled.pitchWindow) {
        if (pt.midiFloat === null || pt.confidence < 0.35) {
          if (drawing) {
            ctx.stroke();
            drawing = false;
          }
          continue;
        }
        const xNorm = (pt.timeSec - (videoTimeSec - historySec)) / totalSpanSec;
        const px = ribbonX + xNorm * ribbonW;
        const yNorm = 1 - (pt.midiFloat - minMidi) / Math.max(1, maxMidi - minMidi);
        const py = ribbonY + 12 + Math.max(0, Math.min(1, yNorm)) * (ribbonH - 24);

        if (!drawing) {
          ctx.beginPath();
          ctx.strokeStyle = pt.isBend
            ? "#f59e0b"
            : pt.isVibrato
              ? "#a78bfa"
              : "#38bdf8";
          ctx.moveTo(px, py);
          drawing = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      if (drawing) ctx.stroke();
    }

    // Current pitch + cents pill (top-right inside ribbon)
    const curPt = sampled.currentPitchPoint;
    const noteText = curPt?.noteName ?? frame?.noteName ?? "—";
    const cents = curPt?.centsError ?? frame?.centsError ?? null;
    const centsText =
      cents !== null ? `${cents >= 0 ? "+" : ""}${cents.toFixed(1)}¢` : "0.0¢";
    const tags: string[] = [];
    if (curPt?.isBend || frame?.isBending) tags.push("BEND");
    if (curPt?.isVibrato || frame?.isVibrato) tags.push("VIB");

    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "rgba(148, 163, 184, 0.92)";
    ctx.fillText("DI PITCH TRACE", ribbonX + 10, ribbonY + 7);

    ctx.textAlign = "right";
    ctx.fillStyle =
      cents !== null && Math.abs(cents) <= 10
        ? "#4ade80"
        : cents !== null && Math.abs(cents) <= 22
          ? "#fbbf24"
          : "#e2e8f0";
    ctx.fillText(
      `${noteText}  ${centsText}${tags.length > 0 ? `  [${tags.join("·")}]` : ""}`,
      ribbonX + ribbonW - 10,
      ribbonY + 7,
    );

    ctx.restore();
  }

  return {
    activeChordSymbol: chordSymbol,
    handPositionFret: frame?.handPositionFret ?? null,
    currentNoteName: sampled.currentPitchPoint?.noteName ?? frame?.noteName ?? null,
    currentCentsError: sampled.currentPitchPoint?.centsError ?? frame?.centsError ?? null,
  };
}
