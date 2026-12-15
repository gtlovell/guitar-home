"use client";

import { useState } from "react";
import { Play } from "lucide-react";
import {
  FretboardPreview,
  type FretboardMarker,
} from "@/components/studio/FretboardPreview";
import { useTransportStore } from "@/lib/transport/transport-store";

interface PresetProgression {
  id: string;
  name: string;
  style: string;
  key: string;
  bpm: number;
  bars: readonly string[];
  markers: readonly FretboardMarker[];
}

const PRESET_PROGRESSIONS: readonly PresetProgression[] = [
  {
    id: "dorian-funk",
    name: "2-Chord Funk Jam",
    style: "Tight Session Funk",
    key: "D Dorian",
    bpm: 106,
    bars: ["Dm9", "Dm9", "G13", "G13"],
    markers: [
      { string: 6, fret: 10, label: "R", role: "root" },
      { string: 5, fret: 12, label: "5", role: "scale" },
      { string: 4, fret: 10, label: "b7", role: "chord_tone" },
      { string: 4, fret: 12, label: "R", role: "root" },
      { string: 3, fret: 10, label: "b3", role: "chord_tone" },
      { string: 2, fret: 12, label: "6", role: "bend" },
      { string: 1, fret: 10, label: "R", role: "root" },
    ],
  },
  {
    id: "fusion-ii-v-i",
    name: "Modern Fusion II-V-I",
    style: "Fusion Legato",
    key: "C Major / Lydian",
    bpm: 118,
    bars: ["Dm9", "G13b9", "Cmaj7#11", "A7alt"],
    markers: [
      { string: 5, fret: 10, label: "5", role: "scale" },
      { string: 4, fret: 9, label: "7", role: "chord_tone" },
      { string: 4, fret: 10, label: "R", role: "root" },
      { string: 3, fret: 9, label: "3", role: "chord_tone" },
      { string: 3, fret: 11, label: "#11", role: "bend" },
      { string: 2, fret: 12, label: "7", role: "chord_tone" },
      { string: 1, fret: 8, label: "R", role: "root" },
    ],
  },
  {
    id: "rock-ballad-bends",
    name: "Singing Rock Changes",
    style: "Singing Rock Bends",
    key: "E Minor",
    bpm: 84,
    bars: ["Em9", "Cmaj7", "Am9", "B7sus4"],
    markers: [
      { string: 6, fret: 12, label: "R", role: "root" },
      { string: 4, fret: 12, label: "b7", role: "chord_tone" },
      { string: 4, fret: 14, label: "R", role: "root" },
      { string: 3, fret: 12, label: "b3", role: "chord_tone" },
      { string: 3, fret: 14, label: "4", role: "bend" },
      { string: 2, fret: 15, label: "b7", role: "bend" },
      { string: 1, fret: 12, label: "R", role: "root" },
    ],
  },
] as const;

export default function ImprovPage() {
  const [selectedId, setSelectedId] = useState<string>(PRESET_PROGRESSIONS[0]!.id);
  const loadTrack = useTransportStore((s) => s.loadTrack);
  const setPlaying = useTransportStore((s) => s.setPlaying);

  const selected =
    PRESET_PROGRESSIONS.find((p) => p.id === selectedId) ??
    PRESET_PROGRESSIONS[0]!;

  const handleLoadProgression = () => {
    loadTrack({
      title: `${selected.name} (${selected.style})`,
      meta: `${selected.bpm} BPM · ${selected.key}`,
      duration: 120,
      bpm: selected.bpm,
    });
    setPlaying(true);
  };

  return (
    <div className="flex flex-col gap-7">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight">Improv</h1>
          <p
            className="m-0 mt-1 max-w-[65ch] text-sm"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Generate fresh, low-repetition phrases over funk, fusion, smooth
            jazz, and rock changes with chord-tone fretboard heatmaps.
          </p>
        </div>

        <button
          type="button"
          onClick={handleLoadProgression}
          className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium"
          style={{
            backgroundColor: "var(--studio-primary)",
            color: "var(--studio-primary-fg)",
          }}
        >
          <Play aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Load progression in transport</span>
        </button>
      </header>

      {/* Preset progression selector */}
      <section aria-label="Progression presets" className="grid gap-3 md:grid-cols-3">
        {PRESET_PROGRESSIONS.map((preset) => {
          const isSelected = preset.id === selected.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => setSelectedId(preset.id)}
              aria-pressed={isSelected}
              className="flex flex-col items-start gap-2 rounded-xl p-4 text-left transition-colors duration-150"
              style={{
                backgroundColor: isSelected
                  ? "var(--studio-surface-hover)"
                  : "var(--studio-surface)",
                border: `1px solid ${
                  isSelected
                    ? "var(--studio-primary-text)"
                    : "var(--studio-border)"
                }`,
              }}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-sm font-semibold">{preset.name}</span>
                <span
                  className="font-mono text-xs tabular-nums"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  {preset.bpm} BPM
                </span>
              </div>
              <span
                className="text-xs"
                style={{ color: "var(--studio-primary-text)" }}
              >
                {preset.style} · {preset.key}
              </span>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {preset.bars.map((chord, idx) => (
                  <span
                    key={`${preset.id}-${idx}`}
                    className="rounded px-2 py-0.5 font-mono text-[11px]"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    {chord}
                  </span>
                ))}
              </div>
            </button>
          );
        })}
      </section>

      <FretboardPreview
        title={`Chord-tone map: ${selected.name} (${selected.key})`}
        subtitle="Rule-based style phrase generator, n-gram variety control, and SoundFont backing arrive in Milestone 7."
        markers={selected.markers}
        startFret={7}
        endFret={19}
      />
    </div>
  );
}
