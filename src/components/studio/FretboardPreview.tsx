import React from "react";

export interface FretboardMarker {
  string: 1 | 2 | 3 | 4 | 5 | 6;
  fret: number;
  label?: string;
  role: "root" | "chord_tone" | "bend" | "scale";
}

const STRING_LABELS = ["e", "B", "G", "D", "A", "E"] as const;
const INLAY_FRETS = new Set([3, 5, 7, 9, 12, 15, 17, 19, 21, 24]);

const ROLE_COLORS: Record<
  FretboardMarker["role"],
  { fill: string; stroke: string; text: string }
> = {
  root: {
    fill: "var(--studio-success)",
    stroke: "oklch(0.90 0.12 150)",
    text: "oklch(0.10 0 0)",
  },
  chord_tone: {
    fill: "var(--studio-accent)",
    stroke: "oklch(0.88 0.10 196)",
    text: "oklch(0.10 0 0)",
  },
  bend: {
    fill: "var(--studio-primary)",
    stroke: "oklch(0.84 0.14 48)",
    text: "var(--studio-primary-fg)",
  },
  scale: {
    fill: "oklch(0.32 0.012 250)",
    stroke: "oklch(0.60 0.018 250)",
    text: "oklch(0.96 0 0)",
  },
};

export function FretboardPreview({
  title,
  subtitle,
  markers,
  startFret = 0,
  endFret = 15,
}: {
  title: string;
  subtitle?: string;
  markers: readonly FretboardMarker[];
  startFret?: number;
  endFret?: number;
}) {
  const fretCount = endFret - startFret;
  const width = 920;
  const height = 200;
  const leftPad = 46;
  const rightPad = 18;
  const topPad = 26;
  const bottomPad = 30;
  const boardW = width - leftPad - rightPad;
  const boardH = height - topPad - bottomPad;
  const fretW = boardW / fretCount;
  const stringGap = boardH / 5;

  const fretX = (fret: number) => leftPad + (fret - startFret) * fretW;
  const stringY = (str: number) => topPad + (str - 1) * stringGap;

  return (
    <section
      className="rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-well)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="m-0 text-sm font-semibold">{title}</h3>
          {subtitle ? (
            <p
              className="m-0 mt-0.5 text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {subtitle}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: "var(--studio-success)" }}
            />
            <span style={{ color: "var(--studio-ink-secondary)" }}>Root</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: "var(--studio-accent)" }}
            />
            <span style={{ color: "var(--studio-ink-secondary)" }}>
              3rd / 7th
            </span>
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: "var(--studio-primary)" }}
            />
            <span style={{ color: "var(--studio-ink-secondary)" }}>
              Bend / Target
            </span>
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{
                backgroundColor: "oklch(0.32 0.012 250)",
                border: "1px solid oklch(0.60 0.018 250)",
              }}
            />
            <span style={{ color: "var(--studio-ink-secondary)" }}>
              Scale
            </span>
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${title} fretboard view spanning frets ${startFret} to ${endFret}`}
          className="h-auto w-full min-w-[640px]"
        >
          {/* Neck surface */}
          <rect
            x={leftPad}
            y={topPad - 6}
            width={boardW}
            height={boardH + 12}
            rx={4}
            fill="oklch(0.125 0 0)"
            stroke="oklch(0.24 0 0)"
            strokeWidth={1}
          />

          {/* Fret wires & inlays */}
          {Array.from({ length: fretCount + 1 }, (_, i) => {
            const fret = startFret + i;
            const x = fretX(fret);
            const isNut = fret === 0;
            return (
              <g key={fret}>
                <line
                  x1={x}
                  y1={topPad - 6}
                  x2={x}
                  y2={topPad + boardH + 6}
                  stroke={isNut ? "oklch(0.75 0 0)" : "oklch(0.27 0 0)"}
                  strokeWidth={isNut ? 3.5 : 1}
                />
                {i > 0 && INLAY_FRETS.has(fret) ? (
                  fret === 12 || fret === 24 ? (
                    <>
                      <circle
                        cx={x - fretW / 2}
                        cy={topPad + stringGap * 1.5}
                        r={3.8}
                        fill="oklch(0.44 0.012 80)"
                      />
                      <circle
                        cx={x - fretW / 2}
                        cy={topPad + stringGap * 3.5}
                        r={3.8}
                        fill="oklch(0.44 0.012 80)"
                      />
                    </>
                  ) : (
                    <circle
                      cx={x - fretW / 2}
                      cy={topPad + boardH / 2}
                      r={3.8}
                      fill="oklch(0.42 0.012 80)"
                    />
                  )
                ) : null}
                {i > 0 ? (
                  <text
                    x={x - fretW / 2}
                    y={height - 7}
                    textAnchor="middle"
                    fontSize={10}
                    fontFamily="var(--font-mono)"
                    fill={
                      INLAY_FRETS.has(fret)
                        ? "oklch(0.72 0 0)"
                        : "oklch(0.48 0 0)"
                    }
                  >
                    {fret}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Strings (high e at top = string 1, low E at bottom = string 6) */}
          {STRING_LABELS.map((label, idx) => {
            const strNum = idx + 1;
            const y = stringY(strNum);
            return (
              <g key={label + strNum}>
                <text
                  x={18}
                  y={y + 3.5}
                  textAnchor="middle"
                  fontSize={11}
                  fontFamily="var(--font-mono)"
                  fill="oklch(0.62 0 0)"
                >
                  {label}
                </text>
                <line
                  x1={leftPad}
                  y1={y}
                  x2={leftPad + boardW}
                  y2={y}
                  stroke="oklch(0.45 0 0)"
                  strokeWidth={0.85 + idx * 0.25}
                />
              </g>
            );
          })}

          {/* Highlighted markers */}
          {markers
            .filter((m) => m.fret >= startFret && m.fret <= endFret)
            .map((marker) => {
              const cx =
                marker.fret === 0
                  ? leftPad - 12
                  : fretX(marker.fret) - fretW / 2;
              const cy = stringY(marker.string);
              const palette = ROLE_COLORS[marker.role];
              return (
                <g key={`${marker.string}-${marker.fret}`}>
                  <circle
                    cx={cx}
                    cy={cy}
                    r={11.5}
                    fill="oklch(0.125 0 0)"
                  />
                  <circle
                    cx={cx}
                    cy={cy}
                    r={10.5}
                    fill={palette.fill}
                    stroke={palette.stroke}
                    strokeWidth={1.35}
                  />
                  <text
                    x={cx}
                    y={cy + 3.5}
                    textAnchor="middle"
                    fontSize={10}
                    fontWeight={700}
                    fontFamily="var(--font-mono)"
                    fill={palette.text}
                  >
                    {marker.label ?? marker.fret}
                  </text>
                </g>
              );
            })}
        </svg>
      </div>
    </section>
  );
}
