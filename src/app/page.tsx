import Link from "next/link";
import { ArrowRight, Activity, Music2, Sparkles, SlidersHorizontal } from "lucide-react";
import {
  FretboardPreview,
  type FretboardMarker,
} from "@/components/studio/FretboardPreview";

const SAMPLE_DORIAN_MARKERS: readonly FretboardMarker[] = [
  { string: 6, fret: 10, label: "R", role: "root" },
  { string: 6, fret: 13, label: "b3", role: "chord_tone" },
  { string: 5, fret: 12, label: "5", role: "scale" },
  { string: 4, fret: 10, label: "b7", role: "chord_tone" },
  { string: 4, fret: 12, label: "R", role: "root" },
  { string: 3, fret: 10, label: "b3", role: "chord_tone" },
  { string: 3, fret: 12, label: "4", role: "scale" },
  { string: 2, fret: 10, label: "5", role: "scale" },
  { string: 2, fret: 12, label: "6", role: "scale" },
  { string: 2, fret: 13, label: "b7", role: "bend" },
  { string: 1, fret: 10, label: "R", role: "root" },
  { string: 1, fret: 13, label: "b3", role: "chord_tone" },
];

const TODAY_BLOCKS = [
  {
    step: "1",
    title: "Warm up bends & vibrato",
    detail: "Whole-step B-string targets within ±10 cents, steady 5-6 Hz vibrato.",
    duration: "10 min",
    href: "/drills",
    cta: "Open drills",
    icon: Activity,
  },
  {
    step: "2",
    title: "Loop active song section at 75%",
    detail: "D Dorian Legato & Singing Bend Study, bars 1-4 clean passes.",
    duration: "15 min",
    href: "/songs",
    cta: "Open songs",
    icon: Music2,
  },
  {
    step: "3",
    title: "Improvise over Dm9 to G13 vamp",
    detail: "Target 3rds and 7ths on beat 1 with tight session funk phrasing.",
    duration: "15 min",
    href: "/improv",
    cta: "Open improv",
    icon: Sparkles,
  },
] as const;

export default function TodayPage() {
  return (
    <div className="flex flex-col gap-7">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight">Today</h1>
          <p
            className="m-0 mt-1 max-w-[65ch] text-sm"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Pick material, loop it slow, record dry DI, and review objective
            pitch and timing feedback.
          </p>
        </div>

        <Link
          href="/settings"
          className="inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors duration-150"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink)",
          }}
        >
          <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Configure DI input</span>
        </Link>
      </header>

      {/* Ordered daily practice sequence */}
      <section aria-labelledby="today-plan-heading">
        <div className="mb-3 flex items-center justify-between">
          <h2
            id="today-plan-heading"
            className="m-0 text-sm font-semibold"
            style={{ color: "var(--studio-ink)" }}
          >
            Session queue
          </h2>
          <span
            className="font-mono text-xs tabular-nums"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            40 min planned
          </span>
        </div>

        <ol className="m-0 grid list-none gap-3 p-0 md:grid-cols-3">
          {TODAY_BLOCKS.map((block) => {
            const Icon = block.icon;
            return (
              <li
                key={block.step}
                className="flex flex-col justify-between gap-4 rounded-xl p-4"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md font-mono text-xs font-semibold"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-primary-text)",
                      }}
                    >
                      {block.step}
                    </span>
                    <span
                      className="font-mono text-xs tabular-nums"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      {block.duration}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <Icon
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0"
                      style={{ color: "var(--studio-ink-muted)" }}
                    />
                    <h3 className="m-0 text-sm font-semibold">{block.title}</h3>
                  </div>

                  <p
                    className="m-0 text-xs leading-relaxed"
                    style={{ color: "var(--studio-ink-secondary)" }}
                  >
                    {block.detail}
                  </p>
                </div>

                <Link
                  href={block.href}
                  className="inline-flex items-center gap-1.5 text-xs font-medium"
                  style={{ color: "var(--studio-primary-text)" }}
                >
                  <span>{block.cta}</span>
                  <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
                </Link>
              </li>
            );
          })}
        </ol>
      </section>

      {/* High-contrast fretboard surface */}
      <FretboardPreview
        title="Active neck focus: D Dorian (Position 10-13)"
        subtitle="Fretboard surface ready for synced tab playback, chord-tone heatmaps, and live DI pitch overlay."
        markers={SAMPLE_DORIAN_MARKERS}
        startFret={7}
        endFret={19}
      />

      {/* Studio status strip */}
      <section
        aria-label="Workspace readiness"
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      >
        {[
          { label: "Data schema", value: "21 SQLite entities" },
          { label: "Lesson format", value: "LessonDocument v1.0" },
          { label: "Speed range", value: "25% to 100% pitch-locked" },
          { label: "DI latency target", value: "< 15 ms calibrated" },
        ].map((item) => (
          <div
            key={item.label}
            className="rounded-lg px-4 py-3"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div
              className="text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {item.label}
            </div>
            <div className="mt-1 font-mono text-xs font-medium tabular-nums">
              {item.value}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
