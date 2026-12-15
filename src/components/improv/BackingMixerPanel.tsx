"use client";

import React from "react";
import {
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { BackingChannel, BackingChannelMix } from "@/core";

export interface BackingMixerPanelProps {
  isPlaying: boolean;
  bpm: number;
  speed: number;
  loopEnabled: boolean;
  activeChordSymbol: string;
  activeBarNumber: number;
  totalBars: number;
  mix: BackingChannelMix;
  onTogglePlay: () => void;
  onRestart: () => void;
  onToggleLoop: () => void;
  onChangeBpm: (bpm: number) => void;
  onChangeSpeed: (speed: number) => void;
  onToggleChannelMute: (channel: BackingChannel) => void;
  onChangeChannelVolume: (channel: BackingChannel, volume: number) => void;
}

const CHANNELS: readonly {
  id: BackingChannel;
  label: string;
  subtitle: string;
}[] = [
  { id: "drums", label: "Drums", subtitle: "Groove kit" },
  { id: "bass", label: "Bass", subtitle: "Root / walk" },
  { id: "keys", label: "Keys", subtitle: "Rhodes comp" },
  { id: "guitar", label: "Guitar Demo", subtitle: "Phrase audition" },
] as const;

const SPEED_PRESETS = [50, 75, 100] as const;

export function BackingMixerPanel({
  isPlaying,
  bpm,
  speed,
  loopEnabled,
  activeChordSymbol,
  activeBarNumber,
  totalBars,
  mix,
  onTogglePlay,
  onRestart,
  onToggleLoop,
  onChangeBpm,
  onChangeSpeed,
  onToggleChannelMute,
  onChangeChannelVolume,
}: BackingMixerPanelProps) {
  const effectiveBpm = Math.round((bpm * speed) / 100);

  return (
    <section
      data-testid="backing-mixer-panel"
      className="flex flex-col gap-3 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="backing-play-toggle"
            aria-pressed={isPlaying}
            onClick={onTogglePlay}
            className="inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-xs font-semibold"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            {isPlaying ? (
              <Pause aria-hidden="true" className="h-3.5 w-3.5" />
            ) : (
              <Play aria-hidden="true" className="h-3.5 w-3.5" />
            )}
            <span>{isPlaying ? "Pause Backing" : "Play Backing"}</span>
          </button>

          <button
            type="button"
            data-testid="backing-restart-btn"
            onClick={onRestart}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Bar 1</span>
          </button>

          <button
            type="button"
            data-testid="backing-loop-toggle"
            aria-pressed={loopEnabled}
            onClick={onToggleLoop}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            style={{
              backgroundColor: loopEnabled
                ? "var(--studio-accent-soft)"
                : "var(--studio-rail)",
              border: `1px solid ${
                loopEnabled ? "var(--studio-accent)" : "var(--studio-border-strong)"
              }`,
              color: loopEnabled
                ? "var(--studio-accent)"
                : "var(--studio-ink-secondary)",
            }}
          >
            <Repeat aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Loop</span>
          </button>

          <div
            data-testid="backing-active-chord-badge"
            className="ml-1 inline-flex items-center gap-2 rounded-lg px-3 py-1.5 font-mono text-xs tabular-nums"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
            }}
          >
            <span style={{ color: "var(--studio-ink-muted)" }}>
              Bar {activeBarNumber}/{totalBars}
            </span>
            <span
              className="text-sm font-bold"
              style={{ color: "var(--studio-primary-text)" }}
            >
              {activeChordSymbol}
            </span>
          </div>
        </div>

        {/* Tempo & Speed Controls synced to global transport */}
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs">
            <span style={{ color: "var(--studio-ink-muted)" }}>BPM</span>
            <input
              data-testid="backing-bpm-input"
              type="number"
              min={40}
              max={240}
              value={bpm}
              onChange={(e) => onChangeBpm(Number(e.target.value) || bpm)}
              className="h-8 w-16 rounded-md px-2 font-mono text-xs tabular-nums"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            />
          </label>

          <div className="flex items-center gap-1.5">
            {SPEED_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                data-testid={`backing-speed-${preset}`}
                aria-pressed={speed === preset}
                onClick={() => onChangeSpeed(preset)}
                className="h-8 rounded-md px-2 font-mono text-[11px] font-medium tabular-nums"
                style={{
                  backgroundColor:
                    speed === preset
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-well)",
                  border: `1px solid ${
                    speed === preset
                      ? "var(--studio-primary-text)"
                      : "var(--studio-border)"
                  }`,
                  color:
                    speed === preset
                      ? "var(--studio-primary-text)"
                      : "var(--studio-ink-secondary)",
                }}
              >
                {preset}%
              </button>
            ))}
            <span
              data-testid="backing-effective-bpm"
              className="font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              ({effectiveBpm} BPM)
            </span>
          </div>
        </div>
      </div>

      {/* Independent Instrument Mixers: Drums, Bass, Keys, Guitar Demo Preview */}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {CHANNELS.map((ch) => {
          const state = mix[ch.id];
          return (
            <div
              key={ch.id}
              data-testid={`backing-channel-${ch.id}`}
              className="flex items-center justify-between gap-2 rounded-lg px-3 py-2"
              style={{
                backgroundColor: "var(--studio-well)",
                border: `1px solid ${
                  state.muted ? "var(--studio-border)" : "var(--studio-border-strong)"
                }`,
                opacity: state.muted ? 0.65 : 1,
              }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  data-testid={`backing-mute-${ch.id}`}
                  aria-label={`${state.muted ? "Unmute" : "Mute"} ${ch.label}`}
                  aria-pressed={state.muted}
                  onClick={() => onToggleChannelMute(ch.id)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
                  style={{
                    backgroundColor: state.muted
                      ? "var(--studio-surface)"
                      : "var(--studio-accent-soft)",
                    border: `1px solid ${
                      state.muted ? "var(--studio-border)" : "var(--studio-accent)"
                    }`,
                    color: state.muted
                      ? "var(--studio-ink-muted)"
                      : "var(--studio-accent)",
                  }}
                >
                  {state.muted ? (
                    <VolumeX aria-hidden="true" className="h-3.5 w-3.5" />
                  ) : (
                    <Volume2 aria-hidden="true" className="h-3.5 w-3.5" />
                  )}
                </button>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold">{ch.label}</div>
                  <div
                    className="truncate text-[10px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {ch.subtitle}
                  </div>
                </div>
              </div>

              <input
                data-testid={`backing-vol-${ch.id}`}
                type="range"
                aria-label={`${ch.label} volume`}
                min={0}
                max={100}
                value={Math.round(state.volume * 100)}
                onChange={(e) =>
                  onChangeChannelVolume(ch.id, Number(e.target.value) / 100)
                }
                className="studio-range w-20"
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
