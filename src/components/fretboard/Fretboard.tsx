"use client";

import React, { useMemo } from "react";
import {
  MAX_FRET,
  STANDARD_GUITAR_TUNING,
  computeFretWireNormalizedX,
  getTuningStringLabels,
  mapLivePitchToFretboard,
  midiToNoteName,
  stringFretToMidi,
  type FingeringSource,
  type LeftFinger,
  type RightFinger,
  type Technique,
} from "@/core";

export interface FretboardNoteMarker {
  id: string;
  string: number; // 1 = highest string (high e), 6 = lowest string (low E)
  fret: number; // 0..24
  midiPitch?: number;
  leftFinger?: LeftFinger;
  rightFinger?: RightFinger;
  fingeringSource?: FingeringSource;
  confidence?: number; // 0..1
  techniques?: readonly Technique[];
  bendSemitones?: number;
  label?: string;
}

export interface FretboardHeatmapCell {
  string: number;
  fret: number;
  role:
    | "root"
    | "chord_tone"
    | "tension"
    | "pentatonic"
    | "blue_note"
    | "bend_target"
    | "scale"
    | "avoid";
  intensity?: number; // 0..1
  label?: string;
  isHotZone?: boolean;
}

export interface FretboardHotZoneRange {
  minFret: number;
  maxFret: number;
  allowedStrings?: readonly number[];
}

export interface FretboardLivePitchOverlay {
  midiFloat: number | null;
  noteName: string | null;
  centsDeviation: number | null;
  confidence: number;
  gated?: boolean;
  isOnset?: boolean;
}

export interface FretboardNoteErrorMarker {
  string: number;
  fret: number;
  status:
    | "hit"
    | "sharp"
    | "flat"
    | "early"
    | "late"
    | "missed"
    | "low_confidence";
  centsError?: number | null;
  timingOffsetMs?: number | null;
}

export interface FretboardProps {
  title?: string;
  subtitle?: string;
  tuning?: readonly number[];
  capo?: number;
  startFret?: number;
  endFret?: number;
  activeNotes?: readonly FretboardNoteMarker[];
  upcomingNotes?: readonly FretboardNoteMarker[];
  heatmapLayer?: readonly FretboardHeatmapCell[];
  hotZoneRange?: FretboardHotZoneRange | null;
  livePitchOverlay?: FretboardLivePitchOverlay | null;
  noteErrorOverlay?: readonly FretboardNoteErrorMarker[];
  selectedNoteId?: string | null;
  interactiveMode?: "select" | "add-note";
  onSelectNote?: (noteId: string) => void;
  onFretClick?: (stringNumber: number, fret: number) => void;
  showNoteNames?: boolean;
  compact?: boolean;
}

const SINGLE_INLAY_FRETS = new Set([3, 5, 7, 9, 15, 17, 19, 21]);
const DOUBLE_INLAY_FRETS = new Set([12, 24]);

const HEATMAP_PALETTE: Record<
  FretboardHeatmapCell["role"],
  { fill: string; stroke: string; text: string }
> = {
  root: {
    fill: "var(--studio-success)",
    stroke: "var(--studio-success)",
    text: "oklch(0.11 0 0)",
  },
  chord_tone: {
    fill: "var(--studio-accent)",
    stroke: "var(--studio-accent)",
    text: "oklch(0.11 0 0)",
  },
  tension: {
    fill: "var(--studio-primary)",
    stroke: "var(--studio-primary)",
    text: "var(--studio-primary-fg)",
  },
  pentatonic: {
    fill: "oklch(0.32 0.04 235)",
    stroke: "oklch(0.58 0.08 235)",
    text: "oklch(0.92 0.02 235)",
  },
  blue_note: {
    fill: "oklch(0.56 0.16 295)",
    stroke: "oklch(0.75 0.16 295)",
    text: "oklch(0.98 0 0)",
  },
  bend_target: {
    fill: "var(--studio-warning)",
    stroke: "oklch(0.92 0.12 85)",
    text: "oklch(0.12 0 0)",
  },
  scale: {
    fill: "var(--studio-surface-hover)",
    stroke: "var(--studio-border-strong)",
    text: "var(--studio-ink-secondary)",
  },
  avoid: {
    fill: "var(--studio-danger)",
    stroke: "var(--studio-danger)",
    text: "oklch(0.98 0 0)",
  },
};

function formatPickIndicator(rightFinger?: RightFinger): string | null {
  switch (rightFinger) {
    case "down":
      return "∏";
    case "up":
      return "∨";
    case "hybrid":
      return "H";
    case "p":
    case "i":
    case "m":
    case "a":
      return rightFinger;
    default:
      return null;
  }
}

function formatTechniqueShort(
  techniques?: readonly Technique[],
  bendSemitones?: number,
): string | null {
  if (!techniques || techniques.length === 0) return null;
  if (techniques.includes("bend")) {
    const semi = bendSemitones ?? 2;
    return `↑${semi === 1 ? "½" : semi === 2 ? "1" : semi}`;
  }
  if (techniques.includes("vibrato")) return "~";
  if (techniques.includes("hammer_on")) return "HO";
  if (techniques.includes("pull_off")) return "PO";
  if (techniques.includes("slide")) return "/";
  if (techniques.includes("palm_mute")) return "PM";
  if (techniques.includes("ghost")) return "()";
  if (techniques.includes("grace")) return "gr";
  return null;
}

function resolveConfidenceKind(
  note: FretboardNoteMarker,
): "visible" | "inferred" | "uncertain" {
  if (note.fingeringSource === "uncertain") return "uncertain";
  if (note.confidence !== undefined && note.confidence < 0.75) return "uncertain";
  if (note.fingeringSource === "visible") return "visible";
  return "inferred";
}

function getLiveCentsColor(cents: number | null): string {
  if (cents === null) return "var(--studio-accent)";
  const abs = Math.abs(cents);
  if (abs <= 5) return "var(--studio-success)";
  if (abs <= 15) return "var(--studio-accent)";
  if (abs <= 30) return "var(--studio-warning)";
  return "var(--studio-danger)";
}

/**
 * Custom 24-fret interactive SVG electric guitar fretboard supporting custom tunings,
 * capo position, active/upcoming timed lesson notes with both-hands fingering and
 * confidence states, real-time DI pitch overlay with cents deviation, post-take
 * note error overlays, and M7 chord-tone heatmap layers.
 */
export function Fretboard({
  title = "24-Fret Interactive Neck",
  subtitle,
  tuning = STANDARD_GUITAR_TUNING,
  capo = 0,
  startFret = 0,
  endFret = MAX_FRET,
  activeNotes = [],
  upcomingNotes = [],
  heatmapLayer = [],
  hotZoneRange = null,
  livePitchOverlay = null,
  noteErrorOverlay = [],
  selectedNoteId = null,
  interactiveMode = "select",
  onSelectNote,
  onFretClick,
  showNoteNames = false,
  compact = false,
}: FretboardProps) {
  const safeStart = Math.max(0, Math.min(MAX_FRET - 1, Math.floor(startFret)));
  const safeEnd = Math.max(safeStart + 1, Math.min(MAX_FRET, Math.floor(endFret)));
  const stringCount = tuning.length;

  const width = 1120;
  const height = compact ? 196 : 222;
  const leftPad = 48;
  const rightPad = 20;
  const topPad = 32;
  const bottomPad = 30;
  const boardW = width - leftPad - rightPad;
  const boardH = height - topPad - bottomPad;
  const stringGap = boardH / Math.max(1, stringCount - 1);

  const wireNormalized = useMemo(
    () => computeFretWireNormalizedX(safeStart, safeEnd),
    [safeStart, safeEnd],
  );

  const stringLabels = useMemo(
    () => getTuningStringLabels(tuning, capo),
    [tuning, capo],
  );

  const fretWireX = (fret: number): number => {
    const norm = wireNormalized.get(fret) ?? 0;
    return Number((leftPad + norm * boardW).toFixed(2));
  };

  const fretCenterX = (fret: number): number => {
    if (fret <= 0) {
      return Number((leftPad - 15).toFixed(2));
    }
    const prevX = fretWireX(Math.max(safeStart, fret - 1));
    const curX = fretWireX(fret);
    return Number(((prevX + curX) / 2).toFixed(2));
  };

  const stringY = (str: number): number =>
    Number((topPad + (str - 1) * stringGap).toFixed(2));

  // Map live DI pitch to fretboard positions anchored near active/upcoming hand position
  const livePitchPositions = useMemo(() => {
    if (
      !livePitchOverlay ||
      livePitchOverlay.gated ||
      livePitchOverlay.midiFloat === null ||
      livePitchOverlay.confidence < 0.25
    ) {
      return [];
    }
    const refNote = activeNotes[0] ?? upcomingNotes[0] ?? null;
    return mapLivePitchToFretboard(
      livePitchOverlay.midiFloat,
      livePitchOverlay.centsDeviation ?? 0,
      tuning,
      capo,
      refNote ? { string: refNote.string, fret: refNote.fret } : null,
    );
  }, [livePitchOverlay, activeNotes, upcomingNotes, tuning, capo]);

  const livePrimary = livePitchPositions.find((p) => p.isPreferred) ?? null;

  // Determine frets visible for rendering
  const visibleFrets = useMemo(() => {
    const list: number[] = [];
    for (let f = safeStart; f <= safeEnd; f += 1) {
      list.push(f);
    }
    return list;
  }, [safeStart, safeEnd]);

  const isInteractive = Boolean(onFretClick || onSelectNote);

  return (
    <section
      data-testid="interactive-fretboard"
      className="rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-well)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Header & Legend */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="m-0 text-sm font-semibold">{title}</h3>
            <span
              data-testid="fretboard-tuning-badge"
              className="rounded px-1.5 py-0.5 font-mono text-[11px]"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              {stringLabels.slice().reverse().join(" ")}
              {capo > 0 ? ` · Capo ${capo}` : ""}
            </span>
            {livePrimary && livePitchOverlay?.noteName ? (
              <span
                data-testid="fretboard-live-pitch-badge"
                className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: `1px solid ${getLiveCentsColor(livePitchOverlay.centsDeviation)}`,
                  color: getLiveCentsColor(livePitchOverlay.centsDeviation),
                }}
              >
                <span>LIVE DI {livePitchOverlay.noteName}</span>
                <span>
                  {livePitchOverlay.centsDeviation !== null
                    ? `${livePitchOverlay.centsDeviation >= 0 ? "+" : ""}${livePitchOverlay.centsDeviation.toFixed(1)}c`
                    : ""}
                </span>
                <span style={{ color: "var(--studio-ink-muted)" }}>
                  S{livePrimary.string}/F{livePrimary.fret}
                </span>
              </span>
            ) : null}
          </div>
          {subtitle ? (
            <p
              className="m-0 mt-0.5 text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {subtitle}
            </p>
          ) : null}
        </div>

        {/* Declarative layer legend */}
        <div
          className="flex flex-wrap items-center gap-3 text-[11px]"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          {heatmapLayer.length > 0 ? (
            <>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: "var(--studio-success)" }}
                />
                <span>Root</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: "var(--studio-accent)" }}
                />
                <span>3rd/5th/7th</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: "var(--studio-primary)" }}
                />
                <span>Extension</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: "oklch(0.56 0.16 295)" }}
                />
                <span>♭5 Blue</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: "var(--studio-warning)" }}
                />
                <span>Bend Target</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-sm border border-dashed"
                  style={{
                    borderColor: "var(--studio-primary-text)",
                    backgroundColor: "oklch(0.68 0.16 48 / 0.12)",
                  }}
                />
                <span>Hot Zone</span>
              </span>
            </>
          ) : (
            <>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: "var(--studio-primary)" }}
                />
                <span>Active (L/R)</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full border border-dashed"
                  style={{
                    borderColor: "var(--studio-accent)",
                    backgroundColor: "var(--studio-accent-soft)",
                  }}
                />
                <span>Upcoming</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full border border-dashed"
                  style={{
                    borderColor: "var(--studio-warning)",
                    backgroundColor: "transparent",
                  }}
                />
                <span>Uncertain (?)</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: "var(--studio-success)" }}
                />
                <span>Live DI</span>
              </span>
            </>
          )}
        </div>
      </div>

      {/* 24-Fret SVG Surface */}
      <div className="overflow-x-auto pb-1">
        <svg
          data-testid="fretboard-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${title} showing ${stringCount} strings across frets ${safeStart} to ${safeEnd}${capo > 0 ? ` with capo on fret ${capo}` : ""}`}
          className="h-auto w-full min-w-[780px] select-none"
        >
          <defs>
            <linearGradient id="gh-fretboard-wood" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="oklch(0.145 0.01 55)" />
              <stop offset="50%" stopColor="oklch(0.12 0.008 55)" />
              <stop offset="100%" stopColor="oklch(0.105 0.008 55)" />
            </linearGradient>
            <linearGradient id="gh-capo-bar" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="oklch(0.68 0.16 48)" />
              <stop offset="100%" stopColor="oklch(0.55 0.17 42)" />
            </linearGradient>
          </defs>

          {/* Fingerboard surface */}
          <rect
            x={leftPad}
            y={topPad - 9}
            width={boardW}
            height={boardH + 18}
            rx={5}
            fill="url(#gh-fretboard-wood)"
            stroke="oklch(0.25 0 0)"
            strokeWidth={1.2}
          />

          {/* Subtle capo-shaded inactive frets behind capo */}
          {capo > safeStart && capo <= safeEnd ? (
            <rect
              x={leftPad}
              y={topPad - 9}
              width={Math.max(0, fretWireX(capo) - leftPad)}
              height={boardH + 18}
              rx={4}
              fill="oklch(0.06 0 0)"
              opacity={0.55}
            />
          ) : null}

          {/* Fret wires, pearloid inlay dots, and fret numbers */}
          {visibleFrets.map((fret) => {
            const x = fretWireX(fret);
            const isNut = fret === 0;
            const prevX = fret > safeStart ? fretWireX(fret - 1) : x;
            const cx = Number(((prevX + x) / 2).toFixed(2));

            return (
              <g key={`fret-${fret}`}>
                <line
                  x1={x}
                  y1={topPad - 9}
                  x2={x}
                  y2={topPad + boardH + 9}
                  stroke={isNut ? "oklch(0.84 0.01 80)" : "oklch(0.32 0 0)"}
                  strokeWidth={isNut ? 4.5 : 1.25}
                />

                {fret > safeStart && SINGLE_INLAY_FRETS.has(fret) ? (
                  <circle
                    cx={cx}
                    cy={topPad + boardH / 2}
                    r={3.8}
                    fill="oklch(0.30 0.008 80)"
                  />
                ) : null}

                {fret > safeStart && DOUBLE_INLAY_FRETS.has(fret) ? (
                  <>
                    <circle
                      cx={cx}
                      cy={topPad + stringGap * 1.5}
                      r={3.8}
                      fill="oklch(0.34 0.01 80)"
                    />
                    <circle
                      cx={cx}
                      cy={topPad + stringGap * Math.max(2.5, stringCount - 2.5)}
                      r={3.8}
                      fill="oklch(0.34 0.01 80)"
                    />
                  </>
                ) : null}

                {fret > safeStart ? (
                  <text
                    x={cx}
                    y={height - 8}
                    textAnchor="middle"
                    fontSize={10}
                    fontFamily="var(--font-mono)"
                    fontWeight={
                      SINGLE_INLAY_FRETS.has(fret) || DOUBLE_INLAY_FRETS.has(fret)
                        ? 600
                        : 400
                    }
                    fill={
                      DOUBLE_INLAY_FRETS.has(fret)
                        ? "var(--studio-primary-text)"
                        : SINGLE_INLAY_FRETS.has(fret)
                          ? "oklch(0.75 0 0)"
                          : "oklch(0.48 0 0)"
                    }
                  >
                    {fret}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Capo bar visualization */}
          {capo > 0 && capo >= safeStart && capo <= safeEnd ? (
            <g data-testid="fretboard-capo-bar">
              <rect
                x={fretWireX(capo) - 5}
                y={topPad - 13}
                width={7}
                height={boardH + 26}
                rx={3}
                fill="url(#gh-capo-bar)"
                stroke="oklch(0.15 0 0)"
                strokeWidth={1}
              />
              <text
                x={fretWireX(capo) - 1.5}
                y={13}
                textAnchor="middle"
                fontSize={9.5}
                fontWeight={700}
                fontFamily="var(--font-mono)"
                fill="var(--studio-primary-text)"
              >
                CAPO {capo}
              </text>
            </g>
          ) : null}

          {/* Guitar strings (string 1 = high e at top, string 6 = low E at bottom) */}
          {stringLabels.map((label, idx) => {
            const strNum = idx + 1;
            const y = stringY(strNum);
            const gauge = 0.85 + idx * 0.28;
            return (
              <g key={`string-${strNum}`}>
                <text
                  x={16}
                  y={y + 3.5}
                  textAnchor="middle"
                  fontSize={11}
                  fontWeight={600}
                  fontFamily="var(--font-mono)"
                  fill="oklch(0.72 0 0)"
                >
                  {label}
                </text>
                <line
                  x1={leftPad}
                  y1={y}
                  x2={leftPad + boardW}
                  y2={y}
                  stroke={idx >= 3 ? "oklch(0.50 0.015 70)" : "oklch(0.58 0 0)"}
                  strokeWidth={gauge}
                />
              </g>
            );
          })}

          {/* Interactive hit targets per string/fret for click-to-edit / click-to-add */}
          {onFretClick
            ? Array.from({ length: stringCount }, (_, sIdx) => {
                const strNum = sIdx + 1;
                const y = stringY(strNum);
                return visibleFrets.map((fret) => {
                  const xLeft =
                    fret === 0
                      ? leftPad - 24
                      : fretWireX(Math.max(safeStart, fret - 1));
                  const xRight = fret === 0 ? leftPad : fretWireX(fret);
                  const w = Math.max(12, xRight - xLeft);
                  return (
                    <rect
                      key={`hit-${strNum}-${fret}`}
                      data-testid={`fret-cell-${strNum}-${fret}`}
                      x={xLeft}
                      y={y - stringGap / 2}
                      width={w}
                      height={stringGap}
                      fill="transparent"
                      style={{
                        cursor:
                          interactiveMode === "add-note" ? "crosshair" : "pointer",
                      }}
                      onClick={() => onFretClick(strNum, fret)}
                    >
                      <title>{`String ${strNum}, Fret ${fret} (${midiToNoteName(stringFretToMidi(strNum, fret, tuning, capo))})`}</title>
                    </rect>
                  );
                });
              })
            : null}

          {/* LAYER 0.5: Style Hot Zone Frame (M7 position block + allowed strings) */}
          {hotZoneRange ? (() => {
            const hzMinFret = Math.max(safeStart, hotZoneRange.minFret);
            const hzMaxFret = Math.min(safeEnd, hotZoneRange.maxFret);
            if (hzMaxFret < hzMinFret) return null;
            const x1 =
              hzMinFret <= 0
                ? leftPad - 22
                : fretWireX(Math.max(safeStart, hzMinFret - 1));
            const x2 = fretWireX(hzMaxFret);
            const strs =
              hotZoneRange.allowedStrings && hotZoneRange.allowedStrings.length > 0
                ? hotZoneRange.allowedStrings
                : Array.from({ length: stringCount }, (_, i) => i + 1);
            const minS = Math.max(1, Math.min(...strs));
            const maxS = Math.min(stringCount, Math.max(...strs));
            const y1 = Number((stringY(minS) - stringGap * 0.45).toFixed(2));
            const y2 = Number((stringY(maxS) + stringGap * 0.45).toFixed(2));
            const boxW = Number(Math.max(18, x2 - x1).toFixed(2));
            const boxH = Number(Math.max(18, y2 - y1).toFixed(2));
            return (
              <g data-testid="fretboard-hot-zone" pointerEvents="none">
                <rect
                  x={x1}
                  y={y1}
                  width={boxW}
                  height={boxH}
                  rx={6}
                  fill="oklch(0.68 0.16 48)"
                  fillOpacity={0.09}
                  stroke="var(--studio-primary-text)"
                  strokeOpacity={0.55}
                  strokeWidth={1.25}
                  strokeDasharray="5 3"
                />
                <text
                  x={x1 + 6}
                  y={Math.max(14, y1 - 4)}
                  fontSize={8.5}
                  fontWeight={700}
                  fontFamily="var(--font-mono)"
                  fill="var(--studio-primary-text)"
                >
                  HOT ZONE F{hotZoneRange.minFret}–{hotZoneRange.maxFret}
                </text>
              </g>
            );
          })() : null}

          {/* LAYER 1: Declarative Heatmap Layer (M7 chord-tone heatmaps & scale overlays) */}
          {heatmapLayer
            .filter((cell) => cell.fret >= safeStart && cell.fret <= safeEnd)
            .map((cell) => {
              const cx = fretCenterX(cell.fret);
              const cy = stringY(cell.string);
              const palette = HEATMAP_PALETTE[cell.role];
              const opacity = Math.max(0.22, Math.min(0.95, cell.intensity ?? 0.6));
              const radius = cell.isHotZone ? 10.5 : 8.8;
              return (
                <g
                  key={`heat-${cell.string}-${cell.fret}-${cell.role}`}
                  data-testid={`fretboard-heatmap-${cell.string}-${cell.fret}`}
                  data-heatmap-role={cell.role}
                  pointerEvents="none"
                >
                  {cell.isHotZone && (cell.role === "root" || cell.role === "chord_tone" || cell.role === "bend_target") ? (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={radius + 3.2}
                      fill={palette.fill}
                      fillOpacity={0.18}
                    />
                  ) : null}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={radius}
                    fill={palette.fill}
                    fillOpacity={opacity}
                    stroke={palette.stroke}
                    strokeWidth={cell.isHotZone ? 1.5 : 1.0}
                  />
                  {cell.label ? (
                    <text
                      x={cx}
                      y={cy + 3.2}
                      textAnchor="middle"
                      fontSize={cell.label.length > 2 ? 7.5 : 8.8}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                      fill={palette.text}
                    >
                      {cell.label}
                    </text>
                  ) : null}
                </g>
              );
            })}

          {/* LAYER 2: Upcoming Notes (Lookahead ghost markers) */}
          {upcomingNotes
            .filter((n) => n.fret >= safeStart && n.fret <= safeEnd)
            .map((note) => {
              const cx = fretCenterX(note.fret);
              const cy = stringY(note.string);
              const confKind = resolveConfidenceKind(note);
              const isSelected = selectedNoteId === note.id;
              const badgeText = showNoteNames
                ? midiToNoteName(
                    note.midiPitch ??
                      stringFretToMidi(note.string, note.fret, tuning, capo),
                  )
                : note.leftFinger !== undefined
                  ? String(note.leftFinger)
                  : note.label ?? String(note.fret);

              return (
                <g
                  key={`up-${note.id}`}
                  data-testid={`fretboard-upcoming-${note.id}`}
                  style={{ cursor: isInteractive ? "pointer" : "default" }}
                  onClick={() => onSelectNote?.(note.id)}
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={10}
                    fill="var(--studio-accent-soft)"
                    fillOpacity={0.85}
                    stroke={
                      isSelected
                        ? "var(--studio-ink)"
                        : confKind === "uncertain"
                          ? "var(--studio-warning)"
                          : "var(--studio-accent)"
                    }
                    strokeWidth={isSelected ? 2.2 : 1.5}
                    strokeDasharray="3 2"
                  />
                  <text
                    x={cx}
                    y={cy + 3.5}
                    textAnchor="middle"
                    fontSize={9.5}
                    fontWeight={600}
                    fontFamily="var(--font-mono)"
                    fill="var(--studio-accent)"
                  >
                    {badgeText}
                  </text>
                  {confKind === "uncertain" ? (
                    <text
                      x={cx + 10}
                      y={cy - 7}
                      textAnchor="middle"
                      fontSize={9}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                      fill="var(--studio-warning)"
                    >
                      ?
                    </text>
                  ) : null}
                </g>
              );
            })}

          {/* LAYER 3: Active Notes (Currently sounding / selected with L+R fingering & confidence) */}
          {activeNotes
            .filter((n) => n.fret >= safeStart && n.fret <= safeEnd)
            .map((note) => {
              const cx = fretCenterX(note.fret);
              const cy = stringY(note.string);
              const confKind = resolveConfidenceKind(note);
              const pickGlyph = formatPickIndicator(note.rightFinger);
              const techTag = formatTechniqueShort(
                note.techniques,
                note.bendSemitones,
              );
              const isSelected = selectedNoteId === note.id;
              const fillColor =
                confKind === "uncertain"
                  ? "var(--studio-warning)"
                  : note.techniques?.includes("bend")
                    ? "var(--studio-primary)"
                    : "var(--studio-primary)";
              const strokeColor = isSelected
                ? "var(--studio-ink)"
                : confKind === "visible"
                  ? "oklch(0.95 0 0)"
                  : confKind === "uncertain"
                    ? "var(--studio-danger)"
                    : "oklch(0.14 0 0)";
              const mainText = showNoteNames
                ? midiToNoteName(
                    note.midiPitch ??
                      stringFretToMidi(note.string, note.fret, tuning, capo),
                  )
                : note.leftFinger !== undefined
                  ? String(note.leftFinger)
                  : note.label ?? String(note.fret);

              return (
                <g
                  key={`active-${note.id}`}
                  data-testid={`fretboard-active-${note.id}`}
                  style={{ cursor: isInteractive ? "pointer" : "default" }}
                  onClick={() => onSelectNote?.(note.id)}
                >
                  {/* Soft focus glow */}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={15.5}
                    fill={fillColor}
                    opacity={0.22}
                  />
                  {/* Main note marker */}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={11.5}
                    fill={fillColor}
                    stroke={strokeColor}
                    strokeWidth={isSelected ? 2.4 : 1.75}
                    strokeDasharray={
                      confKind === "inferred"
                        ? "4 2"
                        : confKind === "uncertain"
                          ? "2.5 2"
                          : undefined
                    }
                  />
                  {/* Left-hand finger (1-4, T) or fret/pitch label */}
                  <text
                    x={cx}
                    y={cy + 3.8}
                    textAnchor="middle"
                    fontSize={10.5}
                    fontWeight={700}
                    fontFamily="var(--font-mono)"
                    fill="oklch(0.08 0 0)"
                  >
                    {mainText}
                  </text>

                  {/* Right-hand pick direction badge (down/up/hybrid/pima) */}
                  {pickGlyph ? (
                    <g transform={`translate(${cx + 11}, ${cy - 10})`}>
                      <rect
                        x={-6.5}
                        y={-6.5}
                        width={13}
                        height={13}
                        rx={3}
                        fill="var(--studio-rail)"
                        stroke="var(--studio-accent)"
                        strokeWidth={1}
                      />
                      <text
                        x={0}
                        y={3.5}
                        textAnchor="middle"
                        fontSize={8.5}
                        fontWeight={700}
                        fontFamily="var(--font-mono)"
                        fill="var(--studio-accent)"
                      >
                        {pickGlyph}
                      </text>
                    </g>
                  ) : null}

                  {/* Technique pill (bend arrow, vibrato, HO/PO, slide, PM) */}
                  {techTag ? (
                    <g transform={`translate(${cx}, ${cy - 18})`}>
                      <rect
                        x={-13}
                        y={-7}
                        width={26}
                        height={12}
                        rx={3}
                        fill="var(--studio-surface)"
                        stroke="var(--studio-border-strong)"
                        strokeWidth={0.9}
                      />
                      <text
                        x={0}
                        y={2}
                        textAnchor="middle"
                        fontSize={8}
                        fontWeight={600}
                        fontFamily="var(--font-mono)"
                        fill="var(--studio-primary-text)"
                      >
                        {techTag}
                      </text>
                    </g>
                  ) : null}

                  {/* Confidence warning '?' indicator for uncertain notes */}
                  {confKind === "uncertain" ? (
                    <g transform={`translate(${cx - 12}, ${cy - 10})`}>
                      <circle
                        cx={0}
                        cy={0}
                        r={6}
                        fill="var(--studio-danger)"
                      />
                      <text
                        x={0}
                        y={3}
                        textAnchor="middle"
                        fontSize={8.5}
                        fontWeight={700}
                        fontFamily="var(--font-mono)"
                        fill="oklch(0.99 0 0)"
                      >
                        ?
                      </text>
                    </g>
                  ) : null}
                </g>
              );
            })}

          {/* LAYER 4: Post-Take / Drill Note Error Overlay */}
          {noteErrorOverlay
            .filter((err) => err.fret >= safeStart && err.fret <= safeEnd)
            .map((err, idx) => {
              const cx = fretCenterX(err.fret);
              const cy = stringY(err.string);
              const color =
                err.status === "hit"
                  ? "var(--studio-success)"
                  : err.status === "missed"
                    ? "var(--studio-danger)"
                    : err.status === "low_confidence"
                      ? "var(--studio-ink-secondary)"
                      : err.status === "early"
                        ? "var(--studio-accent)"
                        : "var(--studio-warning)";
              const tag =
                err.status === "missed"
                  ? "×"
                  : err.status === "low_confidence"
                    ? "~?"
                    : err.centsError !== null && err.centsError !== undefined
                      ? `${err.centsError >= 0 ? "+" : ""}${Math.round(err.centsError)}¢`
                      : err.timingOffsetMs !== null && err.timingOffsetMs !== undefined
                        ? `${err.timingOffsetMs >= 0 ? "+" : ""}${Math.round(err.timingOffsetMs)}ms`
                        : err.status === "hit"
                          ? "✓"
                          : "!";
              const secondaryTag =
                err.status !== "missed" &&
                err.status !== "low_confidence" &&
                err.centsError !== null &&
                err.centsError !== undefined &&
                err.timingOffsetMs !== null &&
                err.timingOffsetMs !== undefined &&
                Math.abs(err.timingOffsetMs) > 10
                  ? `${err.timingOffsetMs >= 0 ? "+" : ""}${Math.round(err.timingOffsetMs)}ms`
                  : null;
              return (
                <g
                  key={`err-${err.string}-${err.fret}-${idx}`}
                  data-testid={`fretboard-error-${err.string}-${err.fret}`}
                  pointerEvents="none"
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={14.5}
                    fill="none"
                    stroke={color}
                    strokeWidth={2}
                    strokeDasharray={
                      err.status === "low_confidence" ? "3 2" : undefined
                    }
                  />
                  <g transform={`translate(${cx}, ${cy + 21})`}>
                    <rect
                      x={secondaryTag ? -28 : -19}
                      y={-7.5}
                      width={secondaryTag ? 56 : 38}
                      height={12}
                      rx={3}
                      fill="var(--studio-rail)"
                      stroke={color}
                      strokeWidth={0.9}
                    />
                    <text
                      x={0}
                      y={1.8}
                      textAnchor="middle"
                      fontSize={8}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                      fill={color}
                    >
                      {secondaryTag ? `${tag} ${secondaryTag}` : tag}
                    </text>
                  </g>
                </g>
              );
            })}

          {/* LAYER 5: Real-Time Detected Dry-DI Live Pitch Overlay */}
          {livePitchPositions
            .filter((p) => p.fret >= safeStart && p.fret <= safeEnd)
            .map((pos) => {
              const cx = fretCenterX(pos.fret);
              const cy = stringY(pos.string);
              const color = getLiveCentsColor(pos.centsDeviation);
              return (
                <g
                  key={`live-${pos.string}-${pos.fret}`}
                  data-testid={
                    pos.isPreferred
                      ? "fretboard-live-pitch-primary"
                      : `fretboard-live-pitch-alt-${pos.string}-${pos.fret}`
                  }
                  pointerEvents="none"
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={pos.isPreferred ? 16 : 11}
                    fill={color}
                    fillOpacity={pos.isPreferred ? 0.24 : 0.1}
                    stroke={color}
                    strokeWidth={pos.isPreferred ? 2.4 : 1.1}
                    strokeDasharray={pos.isPreferred ? undefined : "2 2"}
                  />
                  {pos.isPreferred ? (
                    <g transform={`translate(${cx}, ${cy + 20})`}>
                      <rect
                        x={-22}
                        y={-7}
                        width={44}
                        height={13}
                        rx={3}
                        fill="var(--studio-rail)"
                        stroke={color}
                        strokeWidth={1}
                      />
                      <text
                        x={0}
                        y={2.5}
                        textAnchor="middle"
                        fontSize={8.5}
                        fontWeight={700}
                        fontFamily="var(--font-mono)"
                        fill={color}
                      >
                        {`${pos.centsDeviation >= 0 ? "+" : ""}${pos.centsDeviation.toFixed(0)}c`}
                      </text>
                    </g>
                  ) : null}
                </g>
              );
            })}
        </svg>
      </div>
    </section>
  );
}
