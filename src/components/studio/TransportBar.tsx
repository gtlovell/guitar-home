"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import {
  Cable,
  Gauge,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
} from "lucide-react";
import { MetronomePanel } from "./MetronomePanel";
import {
  formatTimecode,
  useTransportStore,
} from "@/lib/transport/transport-store";

const METER_SEGMENTS = 12;

function getRangeVars(value: number, min: number, max: number): CSSProperties {
  return {
    "--control-value": value,
    "--attr-min": min,
    "--attr-max": max,
  } as CSSProperties;
}

export function TransportBar() {
  const activeTrackTitle = useTransportStore((s) => s.activeTrackTitle);
  const activeTrackMeta = useTransportStore((s) => s.activeTrackMeta);
  const isPlaying = useTransportStore((s) => s.isPlaying);
  const currentTime = useTransportStore((s) => s.currentTime);
  const duration = useTransportStore((s) => s.duration);
  const speed = useTransportStore((s) => s.speed);
  const loopEnabled = useTransportStore((s) => s.loopEnabled);
  const loopStart = useTransportStore((s) => s.loopStart);
  const loopEnd = useTransportStore((s) => s.loopEnd);
  const metronomeEnabled = useTransportStore((s) => s.metronomeEnabled);
  const bpm = useTransportStore((s) => s.bpm);
  const timeSignature = useTransportStore((s) => s.timeSignature);
  const gapClickEnabled = useTransportStore((s) => s.gapClickEnabled);
  const isGapSilent = useTransportStore((s) => s.isGapSilent);
  const currentBeat = useTransportStore((s) => s.currentBeat);
  const metronomePopoverId = useId();
  const metronomeContainerRef = useRef<HTMLDivElement | null>(null);
  const [metronomeOpen, setMetronomeOpen] = useState(false);

  useEffect(() => {
    if (!metronomeOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMetronomeOpen(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (
        metronomeContainerRef.current &&
        !metronomeContainerRef.current.contains(e.target as Node)
      ) {
        setMetronomeOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [metronomeOpen]);
  const inputLevelDb = useTransportStore((s) => s.inputLevelDb);
  const inputClipping = useTransportStore((s) => s.inputClipping);
  const livePitchNoteName = useTransportStore((s) => s.livePitchNoteName);
  const liveCentsDeviation = useTransportStore((s) => s.liveCentsDeviation);
  const liveOnsetCount = useTransportStore((s) => s.liveOnsetCount);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);

  const togglePlay = useTransportStore((s) => s.togglePlay);
  const seek = useTransportStore((s) => s.seek);
  const scrubBy = useTransportStore((s) => s.scrubBy);
  const setSpeed = useTransportStore((s) => s.setSpeed);
  const toggleLoop = useTransportStore((s) => s.toggleLoop);
  const setLoopStartAtPlayhead = useTransportStore(
    (s) => s.setLoopStartAtPlayhead,
  );
  const setLoopEndAtPlayhead = useTransportStore((s) => s.setLoopEndAtPlayhead);
  const toggleMetronome = useTransportStore((s) => s.toggleMetronome);

  const loopStartPct = duration > 0 ? (loopStart / duration) * 100 : 0;
  const loopWidthPct =
    duration > 0 ? Math.max(1, ((loopEnd - loopStart) / duration) * 100) : 0;

  // Map -60..0 dB to 0..12 lit segments
  const normalizedLevel = Math.max(0, Math.min(1, (inputLevelDb + 60) / 60));
  const litSegments = Math.round(normalizedLevel * METER_SEGMENTS);

  const totalLatencyMs = activeDeviceProfile
    ? Number(
        (
          activeDeviceProfile.inputLatencyMs +
          activeDeviceProfile.outputLatencyMs
        ).toFixed(1),
      )
    : null;

  return (
    <footer
      aria-label="Studio transport"
      data-testid="transport-bar"
      className="sticky bottom-0 z-40 shrink-0 px-3 py-2 sm:px-4 sm:py-2.5 print:hidden"
      style={{
        backgroundColor: "var(--studio-rail)",
        borderTop: "1px solid var(--studio-border)",
      }}
    >
      <div className="mx-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {/* Left: Playback controls + Active material */}
        <div className="flex min-w-0 items-center gap-2.5 sm:min-w-[230px] sm:gap-3">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => scrubBy(-5)}
              aria-label="Scrub back 5 seconds"
              title="Scrub back 5s (Left Arrow)"
              className="flex h-8 w-8 items-center justify-center rounded-md transition-colors duration-150"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <SkipBack aria-hidden="true" className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? "Pause playback" : "Start playback"}
              aria-pressed={isPlaying}
              data-testid="transport-play"
              title="Play or pause (Space)"
              className="flex h-9 w-9 items-center justify-center rounded-full transition-colors duration-150"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              {isPlaying ? (
                <Pause aria-hidden="true" className="h-4 w-4" />
              ) : (
                <Play aria-hidden="true" className="ml-0.5 h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => scrubBy(5)}
              aria-label="Scrub forward 5 seconds"
              title="Scrub forward 5s (Right Arrow)"
              className="flex h-8 w-8 items-center justify-center rounded-md transition-colors duration-150"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <SkipForward aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="min-w-0 max-w-[200px]">
            <p
              className="m-0 truncate text-xs font-medium"
              style={{ color: "var(--studio-ink)" }}
              title={activeTrackTitle}
            >
              {activeTrackTitle}
            </p>
            <p
              className="m-0 truncate font-mono text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {activeTrackMeta}
            </p>
          </div>
        </div>

        {/* Center: Timeline scrubber + A/B loop controls */}
        <div className="flex min-w-[160px] flex-1 items-center gap-2 sm:min-w-[260px] sm:gap-3">
          <span
            data-testid="transport-time"
            className="w-11 shrink-0 text-right font-mono text-xs tabular-nums"
            style={{ color: "var(--studio-ink)" }}
          >
            {formatTimecode(currentTime)}
          </span>

          <div className="relative flex flex-1 items-center">
            {loopEnabled ? (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 h-2 -translate-y-1/2 rounded-full"
                style={{
                  left: `${loopStartPct}%`,
                  width: `${loopWidthPct}%`,
                  backgroundColor: "var(--studio-accent)",
                  opacity: 0.3,
                }}
              />
            ) : null}
            <input
              type="range"
              aria-label="Playback position"
              aria-valuetext={`${formatTimecode(currentTime)} of ${formatTimecode(duration)}`}
              data-testid="transport-scrubber"
              min={0}
              max={duration}
              step={0.1}
              value={Number(currentTime.toFixed(1))}
              onChange={(event) => seek(Number(event.target.value))}
              className="studio-range relative z-10"
              style={getRangeVars(currentTime, 0, duration)}
            />
          </div>

          <span
            className="w-11 shrink-0 font-mono text-xs tabular-nums"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            {formatTimecode(duration)}
          </span>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={toggleLoop}
              aria-label="Toggle loop"
              aria-pressed={loopEnabled}
              data-testid="transport-loop"
              title="Toggle A/B loop (L)"
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors duration-150"
              style={{
                backgroundColor: loopEnabled
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-surface)",
                border: `1px solid ${
                  loopEnabled ? "var(--studio-accent)" : "var(--studio-border)"
                }`,
                color: loopEnabled
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              <Repeat aria-hidden="true" className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Loop</span>
            </button>

            <button
              type="button"
              onClick={setLoopStartAtPlayhead}
              aria-label="Set loop start"
              data-testid="transport-loop-in"
              title="Set loop start at playhead ([)"
              className="flex h-8 w-7 items-center justify-center rounded-md font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              [
            </button>
            <button
              type="button"
              onClick={setLoopEndAtPlayhead}
              aria-label="Set loop end"
              data-testid="transport-loop-out"
              title="Set loop end at playhead (])"
              className="flex h-8 w-7 items-center justify-center rounded-md font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              ]
            </button>

            <span
              data-testid="transport-loop-range"
              className="hidden pl-1 font-mono text-[11px] tabular-nums xl:inline"
              style={{
                color: loopEnabled
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-muted)",
              }}
            >
              {formatTimecode(loopStart)}-{formatTimecode(loopEnd)}
            </span>
          </div>
        </div>

        {/* Right: Speed 25-100%, Metronome, Live DI Meter, Active DeviceProfile badge */}
        <div className="hidden flex-wrap items-center gap-3 sm:flex">
          {/* Speed slider (25%-100%) */}
          <div className="flex items-center gap-2">
            <label
              htmlFor="transport-speed-slider"
              className="flex items-center gap-1 text-xs"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
              <span className="sr-only">Playback speed</span>
            </label>
            <div className="w-24">
              <input
                id="transport-speed-slider"
                type="range"
                data-testid="transport-speed"
                min={25}
                max={100}
                step={1}
                value={speed}
                aria-valuetext={`${speed}% speed`}
                onChange={(event) => setSpeed(Number(event.target.value))}
                className="studio-range"
                style={getRangeVars(speed, 25, 100)}
              />
            </div>
            <span
              data-testid="transport-speed-value"
              className="w-10 font-mono text-xs tabular-nums"
              style={{
                color:
                  speed < 100
                    ? "var(--studio-primary-text)"
                    : "var(--studio-ink)",
              }}
            >
              {speed}%
            </span>
            <button
              type="button"
              onClick={() => setSpeed(speed === 60 ? 100 : 60)}
              aria-label={
                speed === 60
                  ? "Reset playback speed to 100%"
                  : "Set playback speed to 60% practice preset"
              }
              aria-pressed={speed === 60}
              data-testid="transport-speed-60"
              title="Toggle 60% pitch-preserved practice speed"
              className="inline-flex h-7 items-center rounded-md px-1.5 font-mono text-[11px] font-medium transition-colors duration-150"
              style={{
                backgroundColor:
                  speed === 60
                    ? "var(--studio-primary)"
                    : "var(--studio-surface)",
                border: `1px solid ${
                  speed === 60
                    ? "var(--studio-primary)"
                    : "var(--studio-border)"
                }`,
                color:
                  speed === 60
                    ? "var(--studio-primary-fg)"
                    : "var(--studio-ink-secondary)",
              }}
            >
              60%
            </button>
          </div>

          {/* Metronome toggle + beat LEDs + settings drawer */}
          <div ref={metronomeContainerRef} className="relative flex items-center gap-1">
            <button
              type="button"
              onClick={toggleMetronome}
              aria-label="Toggle metronome"
              aria-pressed={metronomeEnabled}
              data-testid="transport-metronome"
              title="Toggle metronome (M)"
              className="inline-flex h-8 items-center gap-2 rounded-md px-2.5 text-xs font-medium transition-colors duration-150"
              style={{
                backgroundColor: metronomeEnabled
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-surface)",
                border: `1px solid ${
                  metronomeEnabled
                    ? "var(--studio-accent)"
                    : "var(--studio-border)"
                }`,
                color: metronomeEnabled
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              <span className="font-mono tabular-nums">{bpm} BPM</span>
              {gapClickEnabled ? (
                <span
                  className="rounded px-1 font-mono text-[10px] font-semibold"
                  style={{
                    backgroundColor: isGapSilent
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-primary)",
                    color: isGapSilent
                      ? "var(--studio-ink-muted)"
                      : "var(--studio-primary-fg)",
                  }}
                >
                  GAP
                </span>
              ) : null}
              <span className="flex items-center gap-0.5" aria-hidden="true">
                {Array.from(
                  { length: Math.min(8, Math.max(1, timeSignature[0])) },
                  (_, idx) => idx + 1,
                ).map((beat) => {
                  const active =
                    metronomeEnabled && !isGapSilent && currentBeat === beat;
                  return (
                    <span
                      key={beat}
                      className="h-1.5 w-1.5 rounded-full"
                      style={{
                        backgroundColor: active
                          ? beat === 1
                            ? "var(--studio-primary-text)"
                            : "var(--studio-accent)"
                          : "var(--studio-border-strong)",
                      }}
                    />
                  );
                })}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMetronomeOpen((open) => !open)}
              aria-label="Configure metronome subdivisions, accents, and gap-click"
              aria-expanded={metronomeOpen}
              aria-controls={metronomePopoverId}
              data-testid="transport-metronome-settings"
              title="Metronome settings (subdivisions, accents, gap-click)"
              className="flex h-8 w-8 items-center justify-center rounded-md transition-colors duration-150"
              style={{
                backgroundColor: metronomeOpen
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-surface)",
                border: `1px solid ${
                  metronomeOpen ? "var(--studio-accent)" : "var(--studio-border)"
                }`,
                color: metronomeOpen
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
            </button>

            {metronomeOpen ? (
              <div
                id={metronomePopoverId}
                role="dialog"
                aria-label="Metronome settings"
                className="absolute right-0 bottom-11 z-50 rounded-xl shadow-2xl"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border-strong)",
                }}
              >
                <MetronomePanel compact />
              </div>
            ) : null}
          </div>

          {/* Live DI input level meter */}
          <div
            aria-label={`Dry DI input level ${inputLevelDb} dB${inputClipping ? " (clipping)" : ""}`}
            data-testid="transport-input-meter"
            className="hidden items-center gap-1.5 rounded-md px-2 py-1.5 sm:flex"
            style={{
              backgroundColor: "var(--studio-well)",
              border: `1px solid ${
                inputClipping ? "var(--studio-danger)" : "var(--studio-border)"
              }`,
            }}
          >
            <span
              className="font-mono text-[10px] uppercase tracking-wider"
              style={{
                color: inputClipping
                  ? "var(--studio-danger)"
                  : "var(--studio-ink-muted)",
              }}
            >
              {inputClipping ? "CLIP" : "DI"}
            </span>
            <div className="flex items-center gap-0.5" aria-hidden="true">
              {Array.from({ length: METER_SEGMENTS }, (_, idx) => {
                const isLit = idx < litSegments;
                const segColor =
                  idx >= 10
                    ? "var(--studio-danger)"
                    : idx >= 8
                      ? "var(--studio-warning)"
                      : "var(--studio-success)";
                return (
                  <span
                    key={idx}
                    className="h-3 w-1 rounded-[1px]"
                    style={{
                      backgroundColor: isLit
                        ? segColor
                        : "var(--studio-surface-hover)",
                    }}
                  />
                );
              })}
            </div>
            {livePitchNoteName ? (
              <span
                data-testid="transport-live-pitch"
                className="ml-1 border-l pl-1.5 font-mono text-[11px] tabular-nums"
                style={{
                  borderColor: "var(--studio-border)",
                  color:
                    liveCentsDeviation !== null &&
                    Math.abs(liveCentsDeviation) <= 5
                      ? "var(--studio-success)"
                      : "var(--studio-accent)",
                }}
              >
                {livePitchNoteName}
                {liveOnsetCount > 0 ? " ·" : ""}
              </span>
            ) : null}
          </div>

          {/* Active DeviceProfile badge */}
          <Link
            href="/settings"
            data-testid="transport-device-badge"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors duration-150"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <Cable
              aria-hidden="true"
              className="h-3.5 w-3.5"
              style={{ color: "var(--studio-ink-muted)" }}
            />
            <span className="max-w-[130px] truncate">
              {activeDeviceProfile
                ? activeDeviceProfile.inputDevice
                : "No DI profile"}
            </span>
            {totalLatencyMs !== null ? (
              <span
                className="font-mono text-[11px] tabular-nums"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                {totalLatencyMs > 0 ? `${totalLatencyMs}ms` : "Calibrate"}
              </span>
            ) : null}
          </Link>
        </div>
      </div>
    </footer>
  );
}
