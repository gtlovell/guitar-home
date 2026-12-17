"use client";

import { useRef, type CSSProperties } from "react";
import {
  Hand,
  Link2,
  Minus,
  Pause,
  Play,
  Plus,
  Timer,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  analyzeTempoDrift,
  computeTapTempoBpm,
  type MetronomeSubdivision,
} from "@/core";
import { useTransportStore } from "@/lib/transport/transport-store";

export interface MetronomePanelProps {
  compact?: boolean;
}

const SUBDIVISIONS: Array<{ id: MetronomeSubdivision; label: string }> = [
  { id: "quarter", label: "Quarter" },
  { id: "eighth", label: "8ths" },
  { id: "sixteenth", label: "16ths" },
  { id: "triplet", label: "Triplets" },
  { id: "shuffle", label: "Shuffle" },
];

const TIME_SIGNATURES: Array<{ label: string; value: [number, number] }> = [
  { label: "4/4", value: [4, 4] },
  { label: "3/4", value: [3, 4] },
  { label: "6/8", value: [6, 8] },
  { label: "5/4", value: [5, 4] },
  { label: "7/8", value: [7, 8] },
];

function getRangeVars(value: number, min: number, max: number): CSSProperties {
  return {
    "--control-value": value,
    "--attr-min": min,
    "--attr-max": max,
  } as CSSProperties;
}

export function MetronomePanel({ compact = false }: MetronomePanelProps) {
  const tapTimesRef = useRef<number[]>([]);

  const metronomeEnabled = useTransportStore((s) => s.metronomeEnabled);
  const bpm = useTransportStore((s) => s.bpm);
  const speed = useTransportStore((s) => s.speed);
  const timeSignature = useTransportStore((s) => s.timeSignature);
  const subdivision = useTransportStore((s) => s.subdivision);
  const accentPattern = useTransportStore((s) => s.accentPattern);
  const countInBars = useTransportStore((s) => s.countInBars);
  const gapClickEnabled = useTransportStore((s) => s.gapClickEnabled);
  const gapPlayBars = useTransportStore((s) => s.gapPlayBars);
  const gapMuteBars = useTransportStore((s) => s.gapMuteBars);
  const metronomeVolume = useTransportStore((s) => s.metronomeVolume);
  const metronomeSyncToTempoMap = useTransportStore(
    (s) => s.metronomeSyncToTempoMap,
  );
  const activeTempoMap = useTransportStore((s) => s.activeTempoMap);
  const currentBar = useTransportStore((s) => s.currentBar);
  const currentBeat = useTransportStore((s) => s.currentBeat);
  const liveLocalBpm = useTransportStore((s) => s.liveLocalBpm);
  const isGapSilent = useTransportStore((s) => s.isGapSilent);
  const isCountingIn = useTransportStore((s) => s.isCountingIn);

  const toggleMetronome = useTransportStore((s) => s.toggleMetronome);
  const setBpm = useTransportStore((s) => s.setBpm);
  const setTimeSignature = useTransportStore((s) => s.setTimeSignature);
  const setSubdivision = useTransportStore((s) => s.setSubdivision);
  const toggleBeatAccent = useTransportStore((s) => s.toggleBeatAccent);
  const setCountInBars = useTransportStore((s) => s.setCountInBars);
  const setGapClickEnabled = useTransportStore((s) => s.setGapClickEnabled);
  const setGapPlayBars = useTransportStore((s) => s.setGapPlayBars);
  const setGapMuteBars = useTransportStore((s) => s.setGapMuteBars);
  const setMetronomeVolume = useTransportStore((s) => s.setMetronomeVolume);
  const setMetronomeSyncToTempoMap = useTransportStore(
    (s) => s.setMetronomeSyncToTempoMap,
  );

  const handleTap = () => {
    const now = performance.now();
    const prev = tapTimesRef.current;
    const last = prev[prev.length - 1];
    const next = last !== undefined && now - last > 2500 ? [now] : [...prev, now];
    tapTimesRef.current = next.slice(-8);
    const tapped = computeTapTempoBpm(tapTimesRef.current);
    if (tapped !== null) {
      setBpm(Math.round(tapped));
    }
  };

  const driftSummary = activeTempoMap
    ? analyzeTempoDrift(
        activeTempoMap.beats_json,
        activeTempoMap.bpm_estimate,
      )
    : null;
  const activeSongBpm = liveLocalBpm ?? activeTempoMap?.bpm_estimate ?? null;
  const effectiveSongBpm = activeSongBpm
    ? Number((activeSongBpm * (speed / 100)).toFixed(1))
    : null;

  return (
    <section
      aria-label="Precision Web Audio Metronome"
      data-testid={compact ? "metronome-popover-panel" : "metronome-panel"}
      className={
        compact
          ? "flex w-[360px] max-w-[92vw] flex-col gap-3.5 p-4"
          : "flex flex-col gap-4 rounded-xl p-5"
      }
      style={
        compact
          ? undefined
          : {
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }
      }
    >
      {/* Top bar: Title + Start/Stop + Bar/Beat status */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Timer
            aria-hidden="true"
            className="h-4 w-4"
            style={{ color: "var(--studio-accent)" }}
          />
          <div>
            <h2 className="m-0 text-sm font-semibold">
              {activeTempoMap && metronomeSyncToTempoMap
                ? "Smart Tempo-Drift Metronome"
                : "Precision Metronome"}
            </h2>
            <p
              className="m-0 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {isCountingIn
                ? `Count-in · Beat ${currentBeat}`
                : `Bar ${Math.max(1, currentBar)} · Beat ${currentBeat}/${timeSignature[0]}`}
              {gapClickEnabled && metronomeEnabled
                ? isGapSilent
                  ? " · GAP SILENT"
                  : " · AUDIBLE"
                : ""}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={toggleMetronome}
          aria-pressed={metronomeEnabled}
          data-testid="metronome-panel-toggle"
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold"
          style={{
            backgroundColor: metronomeEnabled
              ? "var(--studio-accent)"
              : "var(--studio-primary)",
            color: metronomeEnabled
              ? "var(--studio-bg)"
              : "var(--studio-primary-fg)",
          }}
        >
          {metronomeEnabled ? (
            <>
              <Pause aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Stop Click</span>
            </>
          ) : (
            <>
              <Play aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Start Click</span>
            </>
          )}
        </button>
      </div>

      {/* BPM control + Tap Tempo */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setBpm(bpm - 1)}
              aria-label="Decrease BPM by 1"
              className="flex h-7 w-7 items-center justify-center rounded-md"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <Minus aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
            <span
              data-testid="metronome-bpm-readout"
              className="min-w-[82px] text-center font-mono text-base font-semibold tabular-nums"
            >
              {bpm} BPM
            </span>
            <button
              type="button"
              onClick={() => setBpm(bpm + 1)}
              aria-label="Increase BPM by 1"
              className="flex h-7 w-7 items-center justify-center rounded-md"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleTap}
              data-testid="metronome-tap-tempo"
              className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-primary-text)",
              }}
            >
              <Hand aria-hidden="true" className="h-3 w-3" />
              <span>Tap</span>
            </button>

            <label htmlFor="metronome-timesig-select" className="sr-only">
              Time signature
            </label>
            <select
              id="metronome-timesig-select"
              data-testid="metronome-timesig"
              value={`${timeSignature[0]}/${timeSignature[1]}`}
              onChange={(e) => {
                const found = TIME_SIGNATURES.find(
                  (t) => t.label === e.target.value,
                );
                if (found) setTimeSignature(found.value);
              }}
              className="h-7 rounded-md px-2 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              {TIME_SIGNATURES.map((t) => (
                <option key={t.label} value={t.label}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <input
          type="range"
          aria-label="Metronome BPM"
          aria-valuetext={`${bpm} BPM`}
          data-testid="metronome-bpm-slider"
          min={30}
          max={260}
          step={1}
          value={bpm}
          onChange={(e) => setBpm(Number(e.target.value))}
          className="studio-range"
          style={getRangeVars(bpm, 30, 260)}
        />
      </div>

      {/* Subdivisions / Feel */}
      <div className="flex flex-col gap-1.5">
        <span
          className="text-[11px] font-medium uppercase tracking-wider"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          Subdivision &amp; Feel
        </span>
        <div className="grid grid-cols-5 gap-1">
          {SUBDIVISIONS.map((sub) => {
            const active = subdivision === sub.id;
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => setSubdivision(sub.id)}
                aria-pressed={active}
                data-testid={`metronome-sub-${sub.id}`}
                className="h-7 rounded-md px-1.5 text-[11px] font-medium"
                style={{
                  backgroundColor: active
                    ? "var(--studio-accent-soft)"
                    : "var(--studio-well)",
                  border: `1px solid ${
                    active ? "var(--studio-accent)" : "var(--studio-border)"
                  }`,
                  color: active
                    ? "var(--studio-accent)"
                    : "var(--studio-ink-secondary)",
                }}
              >
                {sub.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Interactive Bar Accent Pattern pads */}
      <div className="flex flex-col gap-1.5">
        <span
          className="text-[11px] font-medium uppercase tracking-wider"
          style={{ color: "var(--studio-ink-muted)" }}
        >
          Bar Accents (Click beats to toggle)
        </span>
        <div className="flex flex-wrap gap-1.5">
          {accentPattern.map((isAccented, idx) => {
            const beatNumber = idx + 1;
            const isCurrent = metronomeEnabled && currentBeat === beatNumber;
            return (
              <button
                key={beatNumber}
                type="button"
                onClick={() => toggleBeatAccent(idx)}
                aria-label={`Beat ${beatNumber} ${isAccented ? "accented" : "normal"}`}
                aria-pressed={isAccented}
                data-testid={`metronome-accent-${beatNumber}`}
                className="flex h-8 min-w-8 flex-1 items-center justify-center rounded-md font-mono text-xs font-semibold transition-transform duration-75"
                style={{
                  backgroundColor: isCurrent
                    ? isGapSilent
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-primary)"
                    : isAccented
                      ? "var(--studio-accent-soft)"
                      : "var(--studio-well)",
                  border: `1px solid ${
                    isCurrent
                      ? "var(--studio-primary-text)"
                      : isAccented
                        ? "var(--studio-accent)"
                        : "var(--studio-border)"
                  }`,
                  color: isCurrent
                    ? "var(--studio-primary-fg)"
                    : isAccented
                      ? "var(--studio-accent)"
                      : "var(--studio-ink-secondary)",
                }}
              >
                {beatNumber}
                {isAccented ? "•" : ""}
              </button>
            );
          })}
        </div>
      </div>

      {/* Count-in & Gap-Click training controls */}
      <div className="grid gap-2.5 sm:grid-cols-2">
        {/* Count-in */}
        <div
          className="flex flex-col gap-1.5 rounded-lg p-2.5"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <span
            className="text-[11px] font-medium"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Count-In Bars
          </span>
          <div className="flex gap-1">
            {[0, 1, 2].map((bars) => (
              <button
                key={bars}
                type="button"
                onClick={() => setCountInBars(bars)}
                aria-pressed={countInBars === bars}
                data-testid={`metronome-countin-${bars}`}
                className="h-7 flex-1 rounded font-mono text-xs"
                style={{
                  backgroundColor:
                    countInBars === bars
                      ? "var(--studio-primary)"
                      : "var(--studio-surface)",
                  border: `1px solid ${
                    countInBars === bars
                      ? "var(--studio-primary)"
                      : "var(--studio-border)"
                  }`,
                  color:
                    countInBars === bars
                      ? "var(--studio-primary-fg)"
                      : "var(--studio-ink-secondary)",
                }}
              >
                {bars === 0 ? "Off" : `${bars}b`}
              </button>
            ))}
          </div>
        </div>

        {/* Gap-Click mode */}
        <div
          className="flex flex-col gap-1.5 rounded-lg p-2.5"
          style={{
            backgroundColor: "var(--studio-well)",
            border: `1px solid ${
              gapClickEnabled ? "var(--studio-primary)" : "var(--studio-border)"
            }`,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[11px] font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Gap-Click
            </span>
            <button
              type="button"
              onClick={() => setGapClickEnabled(!gapClickEnabled)}
              aria-pressed={gapClickEnabled}
              data-testid="metronome-gap-toggle"
              className="inline-flex h-6 items-center gap-1 rounded px-2 font-mono text-[11px] font-semibold"
              style={{
                backgroundColor: gapClickEnabled
                  ? "var(--studio-primary)"
                  : "var(--studio-surface)",
                color: gapClickEnabled
                  ? "var(--studio-primary-fg)"
                  : "var(--studio-ink-muted)",
              }}
            >
              {gapClickEnabled ? (
                <>
                  <VolumeX aria-hidden="true" className="h-3 w-3" />
                  <span>ON</span>
                </>
              ) : (
                <span>OFF</span>
              )}
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
            <label className="flex items-center gap-1">
              <span style={{ color: "var(--studio-ink-muted)" }}>Play</span>
              <input
                type="number"
                data-testid="metronome-gap-play"
                min={1}
                max={8}
                value={gapPlayBars}
                onChange={(e) => setGapPlayBars(Number(e.target.value))}
                className="h-6 w-11 rounded px-1 text-center"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </label>
            <label className="flex items-center gap-1">
              <span style={{ color: "var(--studio-ink-muted)" }}>Silent</span>
              <input
                type="number"
                data-testid="metronome-gap-mute"
                min={1}
                max={8}
                value={gapMuteBars}
                onChange={(e) => setGapMuteBars(Number(e.target.value))}
                className="h-6 w-11 rounded px-1 text-center"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </label>
          </div>
        </div>
      </div>

      {/* TempoMap sync & click volume */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <button
          type="button"
          onClick={() => setMetronomeSyncToTempoMap(!metronomeSyncToTempoMap)}
          aria-pressed={metronomeSyncToTempoMap}
          data-testid="metronome-sync-tempomap"
          className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs"
          style={{
            backgroundColor:
              metronomeSyncToTempoMap && activeTempoMap
                ? "var(--studio-accent-soft)"
                : "var(--studio-well)",
            border: `1px solid ${
              metronomeSyncToTempoMap && activeTempoMap
                ? "var(--studio-accent)"
                : "var(--studio-border)"
            }`,
            color:
              metronomeSyncToTempoMap && activeTempoMap
                ? "var(--studio-accent)"
                : "var(--studio-ink-secondary)",
          }}
        >
          <Link2 aria-hidden="true" className="h-3.5 w-3.5" />
          <span>
            {activeTempoMap && metronomeSyncToTempoMap
              ? `Smart Sync (${activeSongBpm?.toFixed(1)} → ${effectiveSongBpm} BPM @ ${speed}%)`
              : "Sync to Song TempoMap"}
          </span>
        </button>

        {driftSummary && metronomeSyncToTempoMap ? (
          <span
            data-testid="smart-metronome-drift-status"
            className="rounded px-2 py-0.5 font-mono text-[11px] tabular-nums"
            style={{
              backgroundColor: driftSummary.hasTempoDrift
                ? "var(--studio-accent-soft)"
                : "var(--studio-well)",
              border: `1px solid ${
                driftSummary.hasTempoDrift
                  ? "var(--studio-accent)"
                  : "var(--studio-border)"
              }`,
              color: driftSummary.hasTempoDrift
                ? "var(--studio-accent)"
                : "var(--studio-ink-muted)",
            }}
          >
            {driftSummary.hasTempoDrift
              ? `Drift ${driftSummary.minBpm.toFixed(1)}–${driftSummary.maxBpm.toFixed(1)} BPM (±${(driftSummary.driftRangeBpm / 2).toFixed(1)})`
              : `Locked ${driftSummary.medianBpm.toFixed(1)} BPM`}
          </span>
        ) : null}

        <div className="flex min-w-[125px] flex-1 items-center gap-2">
          <Volume2
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: "var(--studio-ink-muted)" }}
          />
          <input
            type="range"
            aria-label="Metronome volume"
            min={0}
            max={100}
            step={1}
            value={Math.round(metronomeVolume * 100)}
            onChange={(e) => setMetronomeVolume(Number(e.target.value) / 100)}
            className="studio-range"
            style={getRangeVars(Math.round(metronomeVolume * 100), 0, 100)}
          />
        </div>
      </div>
    </section>
  );
}
