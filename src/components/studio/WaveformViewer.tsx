"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  BookmarkPlus,
  Circle,
  Gauge,
  Grid2x2,
  Repeat,
  Square,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from "lucide-react";
import {
  sampleVisibleWaveformColumns,
  snapLoopRangeToBars,
  type Marker,
  type TempoMap,
  type WaveformPyramid,
} from "@/core";
import { formatPreciseTimecode } from "@/lib/transport/transport-store";

export interface WaveformViewerProps {
  peaks: WaveformPyramid | null;
  duration: number;
  currentTime: number;
  loopEnabled: boolean;
  loopStart: number;
  loopEnd: number;
  speed: number;
  markers: readonly Marker[];
  tempoMap?: TempoMap | null;
  snapLoopToBars?: boolean;
  isRecordingTake: boolean;
  canRecordTake: boolean;
  timeStretchReady: boolean;
  onSeek: (seconds: number) => void;
  onLoopRangeChange: (start: number, end: number, enableLoop?: boolean) => void;
  onToggleSnapLoopToBars?: () => void;
  onQuickSaveLoop: () => void;
  onQuickAddMarker: () => void;
  onSpeedPreset: (percent: number) => void;
  onToggleRecordTake: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 64;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function WaveformViewer({
  peaks,
  duration,
  currentTime,
  loopEnabled,
  loopStart,
  loopEnd,
  speed,
  markers,
  tempoMap = null,
  snapLoopToBars = false,
  isRecordingTake,
  canRecordTake,
  timeStretchReady,
  onSeek,
  onLoopRangeChange,
  onToggleSnapLoopToBars,
  onQuickSaveLoop,
  onQuickAddMarker,
  onSpeedPreset,
  onToggleRecordTake,
}: WaveformViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [zoom, setZoom] = useState(1);
  const [viewStartRatio, setViewStartRatio] = useState(0); // 0 .. (1 - 1/zoom)
  const [canvasWidth, setCanvasWidth] = useState(800);
  const [dragSelection, setDragSelection] = useState<{
    anchorSeconds: number;
    currentSeconds: number;
  } | null>(null);

  const safeDuration = Math.max(0.1, duration || peaks?.durationSeconds || 1);
  const visibleFraction = 1 / zoom;
  const maxStartRatio = Math.max(0, 1 - visibleFraction);
  const clampedStartRatio = clamp(viewStartRatio, 0, maxStartRatio);

  const viewStartSeconds = clampedStartRatio * safeDuration;
  const viewEndSeconds = Math.min(
    safeDuration,
    (clampedStartRatio + visibleFraction) * safeDuration,
  );
  const viewSpanSeconds = Math.max(0.05, viewEndSeconds - viewStartSeconds);

  // Track container resize cleanly
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width && width > 40) {
        setCanvasWidth(Math.floor(width));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const clientXToSeconds = useCallback(
    (clientX: number): number => {
      const canvas = canvasRef.current;
      if (!canvas) return 0;
      const rect = canvas.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      return clamp(viewStartSeconds + ratio * viewSpanSeconds, 0, safeDuration);
    },
    [viewStartSeconds, viewSpanSeconds, safeDuration],
  );

  const adjustZoom = useCallback(
    (nextZoomRaw: number, focalRatio = 0.5) => {
      const nextZoom = clamp(Number(nextZoomRaw.toFixed(2)), MIN_ZOOM, MAX_ZOOM);
      const prevFraction = 1 / zoom;
      const nextFraction = 1 / nextZoom;
      const focalGlobal = clampedStartRatio + focalRatio * prevFraction;
      const nextStart = clamp(
        focalGlobal - focalRatio * nextFraction,
        0,
        Math.max(0, 1 - nextFraction),
      );
      setZoom(nextZoom);
      setViewStartRatio(nextStart);
    },
    [zoom, clampedStartRatio],
  );

  const handleWheel = (event: ReactWheelEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerRatio = clamp(
      (event.clientX - rect.left) / Math.max(1, rect.width),
      0,
      1,
    );

    if (event.ctrlKey || event.metaKey || Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const factor = event.deltaY < 0 ? 1.35 : 1 / 1.35;
        adjustZoom(zoom * factor, pointerRatio);
      } else if (zoom > 1) {
        // Horizontal pan when zoomed in
        const panDelta = (event.deltaY / 900) * visibleFraction;
        setViewStartRatio((prev) => clamp(prev + panDelta, 0, maxStartRatio));
      }
    } else if (zoom > 1 && Math.abs(event.deltaX) > 0) {
      const panDelta = (event.deltaX / 900) * visibleFraction;
      setViewStartRatio((prev) => clamp(prev + panDelta, 0, maxStartRatio));
    }
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const sec = clientXToSeconds(event.clientX);
    setDragSelection({ anchorSeconds: sec, currentSeconds: sec });
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragSelection) return;
    const sec = clientXToSeconds(event.clientX);
    setDragSelection((prev) =>
      prev ? { ...prev, currentSeconds: sec } : null,
    );
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragSelection) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const endSec = clientXToSeconds(event.clientX);
    const span = Math.abs(endSec - dragSelection.anchorSeconds);
    if (span < Math.max(0.15, viewSpanSeconds * 0.008)) {
      // Single click -> seek playhead
      onSeek(endSec);
    } else {
      // Drag selection -> set A/B loop bounds (snapping to bars when enabled) & jump to loop start
      const rawStart = Math.min(dragSelection.anchorSeconds, endSec);
      const rawEnd = Math.max(dragSelection.anchorSeconds, endSec);
      if (snapLoopToBars && tempoMap && tempoMap.beats_json.length > 0) {
        const snapped = snapLoopRangeToBars(
          rawStart,
          rawEnd,
          tempoMap.beats_json,
          safeDuration,
        );
        onLoopRangeChange(snapped.startSeconds, snapped.endSeconds, true);
        onSeek(snapped.startSeconds);
      } else {
        onLoopRangeChange(rawStart, rawEnd, true);
        onSeek(rawStart);
      }
    }
    setDragSelection(null);
  };

  // Precompute visible columns from multi-resolution pyramid in O(canvasWidth)
  const visibleColumns = useMemo(() => {
    if (!peaks || peaks.totalSamples <= 0) return null;
    const startSample = (viewStartSeconds / safeDuration) * peaks.totalSamples;
    const endSample = (viewEndSeconds / safeDuration) * peaks.totalSamples;
    return sampleVisibleWaveformColumns(
      peaks,
      startSample,
      endSample,
      Math.max(120, Math.min(1400, canvasWidth)),
    );
  }, [peaks, viewStartSeconds, viewEndSeconds, safeDuration, canvasWidth]);

  // High-DPI canvas render pass
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const height = 168;
    const width = Math.max(240, canvasWidth);
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;

    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background well
    ctx.fillStyle = "#111111";
    ctx.fillRect(0, 0, width, height);

    const rulerHeight = 22;
    const waveTop = rulerHeight + 6;
    const waveHeight = height - waveTop - 10;
    const centerY = waveTop + waveHeight / 2;

    // Subtle time grid + ruler
    ctx.fillStyle = "#171717";
    ctx.fillRect(0, 0, width, rulerHeight);
    ctx.strokeStyle = "#262626";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, rulerHeight + 0.5);
    ctx.lineTo(width, rulerHeight + 0.5);
    ctx.stroke();

    const targetTickCount = Math.max(4, Math.floor(width / 110));
    const rawStep = viewSpanSeconds / targetTickCount;
    const niceSteps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60] as const;
    const step = niceSteps.find((s) => s >= rawStep) ?? 60;
    const firstTick = Math.ceil(viewStartSeconds / step) * step;

    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#8a8a8a";
    for (let t = firstTick; t <= viewEndSeconds; t += step) {
      const x = ((t - viewStartSeconds) / viewSpanSeconds) * width;
      ctx.strokeStyle = "#222222";
      ctx.beginPath();
      ctx.moveTo(x + 0.5, rulerHeight);
      ctx.lineTo(x + 0.5, height);
      ctx.stroke();
      ctx.fillText(formatPreciseTimecode(t), x + 4, 14);
    }

    // TempoMap Bar & Beat Gridlines
    if (tempoMap && tempoMap.beats_json.length > 0) {
      let lastBarLabelX = -100;
      for (const b of tempoMap.beats_json) {
        if (b.time < viewStartSeconds || b.time > viewEndSeconds) continue;
        const x = ((b.time - viewStartSeconds) / viewSpanSeconds) * width;
        const isDownbeat = b.beat === 1;

        ctx.strokeStyle = isDownbeat
          ? "rgba(240, 160, 75, 0.42)"
          : "rgba(92, 140, 145, 0.2)";
        ctx.lineWidth = isDownbeat ? 1.25 : 1;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, rulerHeight);
        ctx.lineTo(x + 0.5, height);
        ctx.stroke();

        if (isDownbeat && x - lastBarLabelX >= 28) {
          ctx.fillStyle = "#f0a04b";
          ctx.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillText(`B${b.bar}`, x + 3, height - 4);
          lastBarLabelX = x;
        }
      }
      ctx.lineWidth = 1;
      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    }

    // Named Marker overlays
    for (const marker of markers) {
      if (marker.end_time < viewStartSeconds || marker.start_time > viewEndSeconds) {
        continue;
      }
      const x1 =
        (clamp(marker.start_time - viewStartSeconds, 0, viewSpanSeconds) /
          viewSpanSeconds) *
        width;
      const x2 =
        (clamp(marker.end_time - viewStartSeconds, 0, viewSpanSeconds) /
          viewSpanSeconds) *
        width;
      const regionW = Math.max(2, x2 - x1);

      ctx.fillStyle = "rgba(232, 142, 46, 0.13)";
      ctx.fillRect(x1, rulerHeight, regionW, height - rulerHeight);
      ctx.fillStyle = "#f0a04b";
      ctx.fillRect(x1, rulerHeight, 2, height - rulerHeight);
      ctx.fillText(marker.name, x1 + 6, rulerHeight + 13);
    }

    // Active A/B loop or active drag selection overlay
    const activeSelection = dragSelection
      ? {
          start: Math.min(dragSelection.anchorSeconds, dragSelection.currentSeconds),
          end: Math.max(dragSelection.anchorSeconds, dragSelection.currentSeconds),
          active: true,
        }
      : {
          start: loopStart,
          end: loopEnd,
          active: loopEnabled,
        };

    if (
      activeSelection.end > activeSelection.start &&
      activeSelection.end >= viewStartSeconds &&
      activeSelection.start <= viewEndSeconds
    ) {
      const lx1 =
        (clamp(activeSelection.start - viewStartSeconds, 0, viewSpanSeconds) /
          viewSpanSeconds) *
        width;
      const lx2 =
        (clamp(activeSelection.end - viewStartSeconds, 0, viewSpanSeconds) /
          viewSpanSeconds) *
        width;
      ctx.fillStyle = activeSelection.active
        ? "rgba(45, 200, 212, 0.2)"
        : "rgba(45, 200, 212, 0.08)";
      ctx.fillRect(lx1, rulerHeight, Math.max(2, lx2 - lx1), height - rulerHeight);

      ctx.fillStyle = activeSelection.active ? "#3dd6e0" : "#5c8c91";
      ctx.fillRect(lx1, rulerHeight, 2, height - rulerHeight);
      ctx.fillRect(Math.max(lx1, lx2 - 2), rulerHeight, 2, height - rulerHeight);
    }

    // Center zero line
    ctx.strokeStyle = "#262626";
    ctx.beginPath();
    ctx.moveTo(0, centerY + 0.5);
    ctx.lineTo(width, centerY + 0.5);
    ctx.stroke();

    // Waveform peak bars
    if (visibleColumns) {
      const cols = visibleColumns.mins.length;
      const colWidth = width / cols;
      const halfAmp = waveHeight * 0.46;

      for (let i = 0; i < cols; i += 1) {
        const minV = visibleColumns.mins[i] ?? 0;
        const maxV = visibleColumns.maxs[i] ?? 0;
        const x = i * colWidth;
        const barTop = centerY - maxV * halfAmp;
        const barBottom = centerY - minV * halfAmp;
        const barHeight = Math.max(1.5, barBottom - barTop);

        const colTime = viewStartSeconds + (i / cols) * viewSpanSeconds;
        const isPast = colTime <= currentTime;
        ctx.fillStyle = isPast ? "#e88e2e" : "#5e6a73";
        ctx.fillRect(x, barTop, Math.max(1, colWidth - 0.4), barHeight);
      }
    } else {
      ctx.fillStyle = "#6e6e6e";
      ctx.font = "12px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText(
        "Decoding waveform peak pyramid...",
        16,
        centerY + 4,
      );
    }

    // Playhead cursor
    if (currentTime >= viewStartSeconds && currentTime <= viewEndSeconds) {
      const px = ((currentTime - viewStartSeconds) / viewSpanSeconds) * width;
      ctx.strokeStyle = "#f7f7f7";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
      ctx.stroke();

      ctx.fillStyle = "#f0a04b";
      ctx.beginPath();
      ctx.moveTo(px - 5, 0);
      ctx.lineTo(px + 5, 0);
      ctx.lineTo(px, 7);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }, [
    canvasWidth,
    visibleColumns,
    viewStartSeconds,
    viewEndSeconds,
    viewSpanSeconds,
    currentTime,
    loopEnabled,
    loopStart,
    loopEnd,
    markers,
    tempoMap,
    dragSelection,
  ]);

  return (
    <div
      data-testid="waveform-viewer"
      className="flex flex-col gap-3 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Waveform toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => adjustZoom(zoom / 1.5)}
            disabled={zoom <= MIN_ZOOM}
            aria-label="Zoom out waveform"
            data-testid="waveform-zoom-out"
            className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs disabled:opacity-40"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <ZoomOut aria-hidden="true" className="h-3.5 w-3.5" />
          </button>

          <span
            data-testid="waveform-zoom-level"
            className="min-w-12 text-center font-mono text-xs tabular-nums"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            {zoom.toFixed(zoom >= 10 ? 0 : 1)}x
          </span>

          <button
            type="button"
            onClick={() => adjustZoom(zoom * 1.5)}
            disabled={zoom >= MAX_ZOOM}
            aria-label="Zoom in waveform"
            data-testid="waveform-zoom-in"
            className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs disabled:opacity-40"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <ZoomIn aria-hidden="true" className="h-3.5 w-3.5" />
          </button>

          {zoom > 1 ? (
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setViewStartRatio(0);
              }}
              aria-label="Reset waveform zoom"
              className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Fit</span>
            </button>
          ) : null}

          <span
            className="ml-1 hidden rounded px-2 py-0.5 font-mono text-[11px] sm:inline-block"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: timeStretchReady
                ? "var(--studio-success)"
                : "var(--studio-ink-muted)",
            }}
          >
            {timeStretchReady
              ? "Signalsmith WASM Pitch-Lock"
              : "Web Audio Ready"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onSpeedPreset(speed === 60 ? 100 : 60)}
            aria-pressed={speed === 60}
            data-testid="waveform-speed-60"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 font-mono text-xs font-medium"
            style={{
              backgroundColor:
                speed === 60 ? "var(--studio-primary)" : "var(--studio-rail)",
              border: `1px solid ${
                speed === 60 ? "var(--studio-primary)" : "var(--studio-border)"
              }`,
              color:
                speed === 60
                  ? "var(--studio-primary-fg)"
                  : "var(--studio-ink-secondary)",
            }}
          >
            <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{speed === 60 ? "60% Active" : "60% Slowdown"}</span>
          </button>

          {onToggleSnapLoopToBars ? (
            <button
              type="button"
              onClick={onToggleSnapLoopToBars}
              disabled={!tempoMap}
              aria-pressed={Boolean(snapLoopToBars && tempoMap)}
              data-testid="waveform-snap-bars"
              title={
                tempoMap
                  ? "Snap A/B loop selections to detected bar boundaries"
                  : "Detect beats first to enable bar-snapped looping"
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-40"
              style={{
                backgroundColor:
                  snapLoopToBars && tempoMap
                    ? "var(--studio-accent-soft)"
                    : "var(--studio-rail)",
                border: `1px solid ${
                  snapLoopToBars && tempoMap
                    ? "var(--studio-accent)"
                    : "var(--studio-border)"
                }`,
                color:
                  snapLoopToBars && tempoMap
                    ? "var(--studio-accent)"
                    : "var(--studio-ink-secondary)",
              }}
            >
              <Grid2x2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Snap Bars</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={onQuickAddMarker}
            data-testid="waveform-add-marker"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <BookmarkPlus aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Add Marker</span>
          </button>

          <button
            type="button"
            onClick={onQuickSaveLoop}
            data-testid="waveform-save-loop"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-accent-soft)",
              border: "1px solid var(--studio-accent)",
              color: "var(--studio-accent)",
            }}
          >
            <Repeat aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Save A/B as Loop</span>
          </button>

          <button
            type="button"
            onClick={onToggleRecordTake}
            disabled={!canRecordTake && !isRecordingTake}
            aria-pressed={isRecordingTake}
            data-testid="waveform-record-take"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-45"
            style={{
              backgroundColor: isRecordingTake
                ? "var(--studio-danger)"
                : "var(--studio-rail)",
              border: `1px solid ${
                isRecordingTake
                  ? "var(--studio-danger)"
                  : "var(--studio-border-strong)"
              }`,
              color: isRecordingTake ? "#ffffff" : "var(--studio-ink)",
            }}
          >
            {isRecordingTake ? (
              <>
                <Square aria-hidden="true" className="h-3 w-3 fill-current" />
                <span>Stop &amp; Save Take</span>
              </>
            ) : (
              <>
                <Circle
                  aria-hidden="true"
                  className="h-3 w-3 fill-current"
                  style={{ color: "var(--studio-danger)" }}
                />
                <span>Record Dry-DI Take</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Interactive waveform canvas */}
      <div
        ref={containerRef}
        className="relative overflow-hidden rounded-lg"
        style={{ border: "1px solid var(--studio-border)" }}
      >
        <canvas
          ref={canvasRef}
          data-testid="waveform-canvas"
          role="slider"
          tabIndex={0}
          aria-label="Interactive song waveform. Click to seek or drag horizontally to select an A/B loop."
          aria-valuemin={0}
          aria-valuemax={Number(safeDuration.toFixed(1))}
          aria-valuenow={Number(currentTime.toFixed(1))}
          aria-valuetext={`${formatPreciseTimecode(currentTime)} of ${formatPreciseTimecode(safeDuration)}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onWheel={handleWheel}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              onSeek(Math.max(0, currentTime - 2));
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              onSeek(Math.min(safeDuration, currentTime + 2));
            }
          }}
          className="block h-[168px] w-full cursor-crosshair select-none"
          style={{ touchAction: "pan-y" }}
        />
      </div>

      {/* Horizontal pan bar when zoomed in */}
      {zoom > 1 ? (
        <div className="flex items-center gap-3">
          <label
            htmlFor="waveform-pan-slider"
            className="shrink-0 font-mono text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Pan ({formatPreciseTimecode(viewStartSeconds)}–
            {formatPreciseTimecode(viewEndSeconds)})
          </label>
          <input
            id="waveform-pan-slider"
            type="range"
            min={0}
            max={Number(maxStartRatio.toFixed(4))}
            step={0.001}
            value={Number(clampedStartRatio.toFixed(4))}
            onChange={(e) => setViewStartRatio(Number(e.target.value))}
            className="studio-range"
          />
        </div>
      ) : (
        <p
          className="m-0 text-[11px]"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          Click anywhere on the waveform to seek. Click and drag to set an A/B
          loop region (current A/B: {formatPreciseTimecode(loopStart)} –{" "}
          {formatPreciseTimecode(loopEnd)}).
        </p>
      )}
    </div>
  );
}
