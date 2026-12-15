"use client";

import { useState, type ChangeEvent } from "react";
import { Activity, Cpu, Upload, Waves } from "lucide-react";
import {
  decodeWavPcm,
  midiToNoteName,
  synthesizeGuitarDiClip,
  type TakeAnalysisResult,
} from "@/core";
import { analyzeDiTakeInWorker } from "@/lib/audio/take-analyzer-client";
import { useTransportStore } from "@/lib/transport/transport-store";

type DemoPresetId = "bend" | "vibrato" | "legato" | "funk";

const DEMO_PRESETS: Array<{ id: DemoPresetId; label: string; summary: string }> = [
  {
    id: "bend",
    label: "Whole-Step Bend + Release",
    summary: "D4 -> E4 (+2 semitones) bend, plateau hold & controlled release",
  },
  {
    id: "vibrato",
    label: "5.5 Hz Singing Vibrato",
    summary: "Sustained A4 with 5.5 Hz rate and 70-cent peak-to-peak width",
  },
  {
    id: "legato",
    label: "Hammer-On / Pull-Off Run",
    summary: "Picked D4 followed by hammer-ons & pull-offs at 120 BPM 16ths",
  },
  {
    id: "funk",
    label: "16th-Note Funk Groove",
    summary: "Crisp syncopated 16th-note dry-DI pick attacks at 108 BPM",
  },
];

function buildDemoSamples(preset: DemoPresetId, sampleRate = 48000): Float32Array {
  if (preset === "bend") {
    return synthesizeGuitarDiClip(
      { sampleRate, durationSec: 2.0, noiseFloorAmplitude: 0.0003, seed: 101 },
      [
        {
          startSec: 0.12,
          durationSec: 1.72,
          midi: 62, // D4
          gain: 0.5,
          picked: true,
          bend: {
            semitones: 2,
            riseStartOffsetSec: 0.25,
            riseDurationSec: 0.28,
            holdDurationSec: 0.55,
            releaseDurationSec: 0.28,
          },
        },
      ],
    );
  }

  if (preset === "vibrato") {
    return synthesizeGuitarDiClip(
      { sampleRate, durationSec: 2.0, noiseFloorAmplitude: 0.0003, seed: 202 },
      [
        {
          startSec: 0.1,
          durationSec: 1.75,
          midi: 69, // A4
          gain: 0.48,
          picked: true,
          vibrato: {
            startOffsetSec: 0.18,
            rateHz: 5.5,
            widthCents: 70,
          },
        },
      ],
    );
  }

  if (preset === "legato") {
    return synthesizeGuitarDiClip(
      { sampleRate, durationSec: 1.4, noiseFloorAmplitude: 0.0003, seed: 303 },
      [],
      [
        {
          startSec: 0.12,
          midiNotes: [62, 64, 65, 64, 62, 60], // D4-E4-F4-E4-D4-C4
          noteDurationsSec: [0.16, 0.16, 0.16, 0.16, 0.16, 0.24],
          noteGains: [0.46, 0.43, 0.42, 0.41, 0.4, 0.39],
        },
      ],
    );
  }

  // 16th-note funk pocket at 108 BPM (16th = 138.89 ms)
  const step = 60 / 108 / 4;
  const patternSteps = [0, 1, 2, 4, 6, 7, 8, 10, 12, 14];
  const notes = [50, 50, 53, 55, 57, 55, 50, 53, 55, 57];
  return synthesizeGuitarDiClip(
    { sampleRate, durationSec: 2.4, noiseFloorAmplitude: 0.0003, seed: 404 },
    patternSteps.map((st, idx) => ({
      startSec: 0.12 + st * step,
      durationSec: step * 0.78,
      midi: notes[idx] ?? 50,
      gain: 0.48,
      picked: true,
    })),
  );
}

export function TakeAnalyzerPanel() {
  const noiseGateDb = useTransportStore((s) => s.noiseGateDb);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [activeLabel, setActiveLabel] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<TakeAnalysisResult | null>(null);
  const [meta, setMeta] = useState<{
    elapsedMs: number;
    executedIn: "web-worker" | "main-thread";
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runAnalysis = async (
    label: string,
    samples: Float32Array,
    sampleRate: number,
  ) => {
    setError(null);
    setIsAnalyzing(true);
    setActiveLabel(label);
    try {
      const output = await analyzeDiTakeInWorker(samples, {
        sampleRate,
        noiseGateDb,
        latencyCompensationMs: activeDeviceProfile?.inputLatencyMs ?? 0,
      });
      setAnalysis(output.result);
      setMeta({
        elapsedMs: output.elapsedMs,
        executedIn: output.executedIn,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not analyze DI take.",
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleRunPreset = (preset: DemoPresetId) => {
    const info = DEMO_PRESETS.find((p) => p.id === preset);
    const samples = buildDemoSamples(preset, 48000);
    void runAnalysis(info?.label ?? preset, samples, 48000);
  };

  const handleWavUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      const decoded = decodeWavPcm(new Uint8Array(buf));
      const mono = decoded.channels[0];
      if (!mono) throw new Error("WAV file contains no audio channels");
      await runAnalysis(file.name, mono, decoded.sampleRate);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Upload a valid PCM WAV dry-DI recording.",
      );
    }
  };

  // Build SVG path for extracted pitch contour
  const voicedPoints = analysis
    ? analysis.contour.filter(
        (p): p is typeof p & { midiFloat: number } => p.midiFloat !== null,
      )
    : [];
  const minMidi =
    voicedPoints.length > 0
      ? Math.floor(Math.min(...voicedPoints.map((p) => p.midiFloat)) - 1)
      : 56;
  const maxMidi =
    voicedPoints.length > 0
      ? Math.ceil(Math.max(...voicedPoints.map((p) => p.midiFloat)) + 1)
      : 72;
  const midiSpan = Math.max(2, maxMidi - minMidi);
  const totalDur = Math.max(0.2, analysis?.durationSeconds ?? 1);

  const svgWidth = 640;
  const svgHeight = 140;

  const contourPolylineSegments: string[] = [];
  if (analysis) {
    let currentSegment: string[] = [];
    for (const pt of analysis.contour) {
      if (pt.midiFloat === null || pt.confidence < 0.5) {
        if (currentSegment.length >= 2) {
          contourPolylineSegments.push(currentSegment.join(" "));
        }
        currentSegment = [];
      } else {
        const x = (pt.t / totalDur) * svgWidth;
        const y =
          svgHeight - ((pt.midiFloat - minMidi) / midiSpan) * (svgHeight - 20) - 10;
        currentSegment.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
    }
    if (currentSegment.length >= 2) {
      contourPolylineSegments.push(currentSegment.join(" "));
    }
  }

  return (
    <section
      data-testid="offline-take-analyzer"
      className="flex flex-col gap-4 rounded-xl p-5"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cpu
            aria-hidden="true"
            className="h-4 w-4"
            style={{ color: "var(--studio-primary-text)" }}
          />
          <h2 className="m-0 text-sm font-semibold">
            Offline Dry-DI Take Analyzer (Web Worker)
          </h2>
        </div>

        <label
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
          style={{
            backgroundColor: "var(--studio-rail)",
            border: "1px solid var(--studio-border-strong)",
            color: "var(--studio-ink)",
          }}
        >
          <Upload aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Analyze DI WAV</span>
          <input
            type="file"
            accept=".wav,audio/wav"
            data-testid="analyzer-wav-upload"
            onChange={(e) => void handleWavUpload(e)}
            className="sr-only"
          />
        </label>
      </div>

      <p
        className="m-0 text-xs leading-relaxed"
        style={{ color: "var(--studio-ink-secondary)" }}
      >
        Runs dense MPM pitch-contour extraction, spectral-flux onset detection,
        and bend, vibrato, and legato segmentation inside a background Web
        Worker so 60-second takes never block the studio UI.
      </p>

      {/* Preset test triggers */}
      <div className="flex flex-wrap gap-2">
        {DEMO_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={isAnalyzing}
            onClick={() => handleRunPreset(preset.id)}
            data-testid={`analyzer-preset-${preset.id}`}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor:
                activeLabel === preset.label
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-rail)",
              border: `1px solid ${
                activeLabel === preset.label
                  ? "var(--studio-accent)"
                  : "var(--studio-border)"
              }`,
              color:
                activeLabel === preset.label
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-secondary)",
            }}
          >
            <Waves aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{preset.label}</span>
          </button>
        ))}
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "oklch(0.22 0.08 25)",
            border: "1px solid var(--studio-danger)",
          }}
        >
          {error}
        </div>
      ) : null}

      {analysis && meta ? (
        <div
          data-testid="take-analysis-results"
          className="flex flex-col gap-4 rounded-lg p-4"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          {/* Header summary badges */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <Activity
                aria-hidden="true"
                className="h-3.5 w-3.5"
                style={{ color: "var(--studio-accent)" }}
              />
              <span className="font-semibold">{activeLabel}</span>
            </div>
            <div
              className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              <span data-testid="analysis-runtime-badge">
                {meta.executedIn} · {meta.elapsedMs} ms
              </span>
              <span>· {analysis.notes.length} notes</span>
              <span>· {analysis.onsets.length} pick onsets</span>
              <span>· {analysis.contour.length} contour pts</span>
            </div>
          </div>

          {/* Pitch contour visualization */}
          <figure className="m-0 flex flex-col gap-1.5">
            <svg
              role="img"
              aria-label={`Pitch contour plot for ${activeLabel ?? "take"} spanning ${midiToNoteName(minMidi)} to ${midiToNoteName(maxMidi)}`}
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="h-36 w-full rounded-md"
              style={{
                backgroundColor: "var(--studio-bg)",
                border: "1px solid var(--studio-border)",
              }}
            >
              {/* Horizontal semitone gridlines */}
              {Array.from({ length: midiSpan + 1 }, (_, idx) => {
                const y =
                  svgHeight - (idx / midiSpan) * (svgHeight - 20) - 10;
                return (
                  <line
                    key={idx}
                    x1={0}
                    y1={y}
                    x2={svgWidth}
                    y2={y}
                    stroke="oklch(0.2 0 0)"
                    strokeWidth={1}
                  />
                );
              })}

              {/* Pick onset vertical markers */}
              {analysis.onsets.map((onset, idx) => {
                const x = (onset.timeSec / totalDur) * svgWidth;
                return (
                  <line
                    key={idx}
                    x1={x}
                    y1={0}
                    x2={x}
                    y2={svgHeight}
                    stroke="var(--studio-primary)"
                    strokeWidth={1.25}
                    strokeDasharray="3 3"
                    opacity={0.65}
                  />
                );
              })}

              {/* Continuous pitch contour segments */}
              {contourPolylineSegments.map((pts, idx) => (
                <polyline
                  key={idx}
                  points={pts}
                  fill="none"
                  stroke="var(--studio-accent)"
                  strokeWidth={2.25}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
            </svg>
            <figcaption
              className="flex justify-between font-mono text-[10px] tabular-nums"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              <span>
                Range: {midiToNoteName(minMidi)}–{midiToNoteName(maxMidi)}
              </span>
              <span>Dashed amber = pick onset · Teal = pitch contour</span>
            </figcaption>
          </figure>

          {/* Technique metric cards */}
          <div className="grid gap-3 md:grid-cols-3">
            <div
              data-testid="analysis-bends-card"
              className="rounded-lg p-3 text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <h3 className="m-0 text-xs font-semibold">
                Bends ({analysis.bends.length})
              </h3>
              {analysis.bends[0] ? (
                <dl className="m-0 mt-2 flex flex-col gap-1 font-mono text-[11px] tabular-nums">
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Target</dt>
                    <dd className="m-0">+{analysis.bends[0].targetSemitones} st</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Peak err</dt>
                    <dd className="m-0">
                      {analysis.bends[0].peakCentsError >= 0 ? "+" : ""}
                      {analysis.bends[0].peakCentsError}¢
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Rise speed</dt>
                    <dd className="m-0">
                      {analysis.bends[0].riseSpeedSemitonesPerSec} st/s
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Release</dt>
                    <dd className="m-0">
                      {analysis.bends[0].hasRelease
                        ? `${analysis.bends[0].releaseControlScore}/100`
                        : "Hold"}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p
                  className="m-0 mt-1.5 text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  No bends detected in this take.
                </p>
              )}
            </div>

            <div
              data-testid="analysis-vibrato-card"
              className="rounded-lg p-3 text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <h3 className="m-0 text-xs font-semibold">
                Vibrato ({analysis.vibratoPassages.length})
              </h3>
              {analysis.vibratoPassages[0] ? (
                <dl className="m-0 mt-2 flex flex-col gap-1 font-mono text-[11px] tabular-nums">
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Rate</dt>
                    <dd className="m-0">{analysis.vibratoPassages[0].rateHz} Hz</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Width</dt>
                    <dd className="m-0">
                      {analysis.vibratoPassages[0].widthCents}¢ p-p
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Evenness</dt>
                    <dd className="m-0">
                      {analysis.vibratoPassages[0].evenness}/100
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Cycles</dt>
                    <dd className="m-0">
                      {analysis.vibratoPassages[0].cycleCount}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p
                  className="m-0 mt-1.5 text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  No periodic vibrato detected.
                </p>
              )}
            </div>

            <div
              data-testid="analysis-legato-card"
              className="rounded-lg p-3 text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <h3 className="m-0 text-xs font-semibold">
                Legato ({analysis.legato.legatoTransitionCount} H/P)
              </h3>
              {analysis.legato.overallEvenness !== null ? (
                <dl className="m-0 mt-2 flex flex-col gap-1 font-mono text-[11px] tabular-nums">
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>H / P</dt>
                    <dd className="m-0">
                      {analysis.legato.hammerOnCount} HO ·{" "}
                      {analysis.legato.pullOffCount} PO
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Mean IOI</dt>
                    <dd className="m-0">
                      {analysis.legato.meanIoiMs} ms (SD{" "}
                      {analysis.legato.ioiStdDevMs} ms)
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Amp SD</dt>
                    <dd className="m-0">
                      {analysis.legato.amplitudeStdDevDb} dB
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt style={{ color: "var(--studio-ink-muted)" }}>Evenness</dt>
                    <dd className="m-0">
                      {analysis.legato.overallEvenness}/100
                    </dd>
                  </div>
                </dl>
              ) : (
                <p
                  className="m-0 mt-1.5 text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Picked passage ({analysis.legato.pickedCount} picked notes).
                </p>
              )}
            </div>
          </div>

          {/* Semantic note table (accessible data alternative to contour plot) */}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
              <caption className="sr-only">
                Segmented notes detected from offline dry-DI take analysis
              </caption>
              <thead>
                <tr
                  style={{
                    borderBottom: "1px solid var(--studio-border)",
                    color: "var(--studio-ink-muted)",
                  }}
                >
                  <th scope="col" className="py-1.5 pr-3">
                    #
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Note
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Start
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Dur
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Cents
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Articulation
                  </th>
                  <th scope="col" className="py-1.5">
                    Conf
                  </th>
                </tr>
              </thead>
              <tbody>
                {analysis.notes.slice(0, 12).map((note, idx) => (
                  <tr
                    key={note.id}
                    style={{ borderBottom: "1px solid var(--studio-border)" }}
                  >
                    <td className="py-1.5 pr-3">{idx + 1}</td>
                    <td className="py-1.5 pr-3 font-semibold">
                      {note.noteName ?? "Low Conf"}
                    </td>
                    <td className="py-1.5 pr-3">{note.startTimeSec.toFixed(3)}s</td>
                    <td className="py-1.5 pr-3">
                      {Math.round(note.durationSec * 1000)}ms
                    </td>
                    <td className="py-1.5 pr-3">
                      {note.centsDeviation !== null
                        ? `${note.centsDeviation >= 0 ? "+" : ""}${note.centsDeviation.toFixed(1)}¢`
                        : "—"}
                    </td>
                    <td className="py-1.5 pr-3">{note.articulation}</td>
                    <td
                      className="py-1.5"
                      style={{
                        color: note.lowConfidence
                          ? "var(--studio-warning)"
                          : "var(--studio-success)",
                      }}
                    >
                      {Math.round(note.confidence * 100)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
