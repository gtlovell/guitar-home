"use client";

import { useMemo } from "react";
import { FileAudio2, Layers, Play, Repeat } from "lucide-react";
import { createSampleLessonDocument, midiToNoteName } from "@/core";
import {
  FretboardPreview,
  type FretboardMarker,
} from "@/components/studio/FretboardPreview";
import {
  formatTimecode,
  useTransportStore,
} from "@/lib/transport/transport-store";

export default function SongsAndLessonsPage() {
  const sampleLesson = useMemo(() => createSampleLessonDocument(), []);
  const loadTrack = useTransportStore((s) => s.loadTrack);
  const setLoopBounds = useTransportStore((s) => s.setLoopBounds);
  const seek = useTransportStore((s) => s.seek);
  const setPlaying = useTransportStore((s) => s.setPlaying);

  const markers: FretboardMarker[] = useMemo(
    () =>
      sampleLesson.notes.map((note) => ({
        string: note.string as 1 | 2 | 3 | 4 | 5 | 6,
        fret: note.fret,
        label: note.leftFinger ? String(note.leftFinger) : String(note.fret),
        role: note.techniques.includes("bend")
          ? "bend"
          : note.midiPitch % 12 === 2
            ? "root"
            : "chord_tone",
      })),
    [sampleLesson],
  );

  const handleLoopSection = (startTime: number, endTime: number) => {
    loadTrack({
      title: sampleLesson.title,
      meta: `${sampleLesson.tempoMap.bpmEstimate} BPM · ${sampleLesson.tempoMap.timeSignature[0]}/${sampleLesson.tempoMap.timeSignature[1]} · Local study`,
      duration: 60,
      bpm: sampleLesson.tempoMap.bpmEstimate,
    });
    setLoopBounds(startTime, endTime);
    seek(startTime);
    setPlaying(true);
  };

  return (
    <div className="flex flex-col gap-7">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight">
            Songs &amp; Lessons
          </h1>
          <p
            className="m-0 mt-1 max-w-[65ch] text-sm"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Import local recordings or Suno exports, separate 6 stems locally,
            and study timed tablature with both-hands fingering cues.
          </p>
        </div>

        <button
          type="button"
          onClick={() => handleLoopSection(0, 8.888)}
          className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium"
          style={{
            backgroundColor: "var(--studio-primary)",
            color: "var(--studio-primary-fg)",
          }}
        >
          <Play aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Load sample lesson in transport</span>
        </button>
      </header>

      {/* Import dropzone stage (wired to local audio/Suno import in M1) */}
      <section
        aria-label="Song import"
        className="flex flex-col items-start justify-between gap-4 rounded-xl p-5 sm:flex-row sm:items-center"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px dashed var(--studio-border-strong)",
        }}
      >
        <div className="flex items-start gap-3">
          <span
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-primary-text)",
            }}
          >
            <FileAudio2 aria-hidden="true" className="h-5 w-5" />
          </span>
          <div>
            <h2 className="m-0 text-sm font-semibold">
              Local audio &amp; Suno export library
            </h2>
            <p
              className="m-0 mt-1 text-xs"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              WAV, FLAC, and MP3 import with waveform markers, saved loops, and
              6-stem separation arrives in Milestone 1 and Milestone 3.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 font-mono text-xs">
          <span
            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <Layers aria-hidden="true" className="h-3.5 w-3.5" />
            <span>6-stem ready</span>
          </span>
        </div>
      </section>

      {/* Validated LessonDocument inspector */}
      <FretboardPreview
        title={sampleLesson.title}
        subtitle={`Schema v${sampleLesson.version} · ${sampleLesson.tempoMap.bpmEstimate} BPM · ${sampleLesson.notes.length} timed notes with left/right fingering`}
        markers={markers}
        startFret={9}
        endFret={18}
      />

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Sections & Cues */}
        <section
          className="rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <h2 className="m-0 mb-3 text-sm font-semibold">
            Lesson sections &amp; cues
          </h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {sampleLesson.sections.map((section) => (
              <li
                key={section.id}
                className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">
                    {section.name}
                  </div>
                  <div
                    className="font-mono text-[11px] tabular-nums"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {formatTimecode(section.startTime)} to{" "}
                    {formatTimecode(section.endTime)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleLoopSection(section.startTime, section.endTime)
                  }
                  className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--studio-surface-hover)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-ink)",
                  }}
                >
                  <Repeat aria-hidden="true" className="h-3 w-3" />
                  <span>Loop section</span>
                </button>
              </li>
            ))}
          </ul>

          <div
            className="mt-4 pt-3"
            style={{ borderTop: "1px solid var(--studio-border)" }}
          >
            <h3
              className="m-0 mb-2 text-xs font-medium"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Practice cues
            </h3>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {sampleLesson.cues.map((cue) => (
                <li
                  key={`${cue.time}-${cue.text}`}
                  className="flex items-start gap-2.5 text-xs"
                >
                  <span
                    className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      color: "var(--studio-accent)",
                    }}
                  >
                    Bar {cue.bar ?? 1}
                  </span>
                  <span style={{ color: "var(--studio-ink-secondary)" }}>
                    {cue.text}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Timed Note Table */}
        <section
          className="rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <h2 className="m-0 mb-3 text-sm font-semibold">
            Validated tab notes
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr
                  style={{
                    borderBottom: "1px solid var(--studio-border)",
                    color: "var(--studio-ink-muted)",
                  }}
                >
                  <th className="py-2 pr-3 font-medium">Beat</th>
                  <th className="py-2 pr-3 font-medium">Str / Fret</th>
                  <th className="py-2 pr-3 font-medium">Pitch</th>
                  <th className="py-2 pr-3 font-medium">Fingering</th>
                  <th className="py-2 pr-3 font-medium">Technique</th>
                  <th className="py-2 text-right font-medium">Conf</th>
                </tr>
              </thead>
              <tbody>
                {sampleLesson.notes.map((note) => (
                  <tr
                    key={note.id}
                    style={{ borderBottom: "1px solid var(--studio-border)" }}
                  >
                    <td className="py-2 pr-3 font-mono tabular-nums">
                      {note.startBeat.toFixed(1)}
                    </td>
                    <td className="py-2 pr-3 font-mono tabular-nums">
                      S{note.string} / F{note.fret}
                    </td>
                    <td className="py-2 pr-3 font-mono">
                      {midiToNoteName(note.midiPitch)}
                    </td>
                    <td
                      className="py-2 pr-3 font-mono"
                      style={{ color: "var(--studio-ink-secondary)" }}
                    >
                      L:{note.leftFinger ?? "-"} R:{note.rightFinger ?? "-"}
                    </td>
                    <td
                      className="py-2 pr-3"
                      style={{ color: "var(--studio-primary-text)" }}
                    >
                      {note.techniques.length > 0
                        ? note.techniques.join(", ")
                        : "Picked"}
                    </td>
                    <td
                      className="py-2 text-right font-mono tabular-nums"
                      style={{ color: "var(--studio-success)" }}
                    >
                      {Math.round(note.confidence * 100)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
