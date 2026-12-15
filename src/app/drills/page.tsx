import { Activity, AudioLines, Timer, Waves } from "lucide-react";
import { LiveTuner } from "@/components/studio/LiveTuner";
import { MetronomePanel } from "@/components/studio/MetronomePanel";
import { TakeAnalyzerPanel } from "@/components/studio/TakeAnalyzerPanel";

const MVP_DRILLS = [
  {
    id: "bend",
    name: "Bend Intonation",
    summary:
      "Half-step, whole-step, and 1.5-step bends measured at peak plateau, rise speed, and release control.",
    target: "Peak error ≤ ±10 cents",
    reference: "Singing rock & fusion target notes",
    icon: Waves,
  },
  {
    id: "vibrato",
    name: "Vibrato Control",
    summary:
      "Sustained vibrato cycle analysis measuring oscillation rate, peak-to-peak width, and evenness.",
    target: "Rate 4-7 Hz · Evenness 0-100",
    reference: "Smooth-jazz and vocal rock sustain",
    icon: AudioLines,
  },
  {
    id: "legato",
    name: "Legato Evenness",
    summary:
      "Hammer-on and pull-off runs scored by inter-onset interval stability and note-to-note dynamic balance.",
    target: "Low IOI & amplitude variance",
    reference: "Fluid 3-note-per-string fusion lines",
    icon: Activity,
  },
  {
    id: "timing",
    name: "Funk Timing & Groove",
    summary:
      "16th-note pocket and shuffle drills reporting signed early/late bias separately from consistency SD.",
    target: "Mean offset ≤ ±15 ms",
    reference: "Tight session funk pocket",
    icon: Timer,
  },
] as const;

export default function DrillsPage() {
  return (
    <div className="flex flex-col gap-7">
      <header>
        <h1 className="m-0 text-2xl font-semibold tracking-tight">Drills</h1>
        <p
          className="m-0 mt-1 max-w-[65ch] text-sm"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          Measure bends, vibrato, legato evenness, and funk pocket directly from
          your dry DI signal with real-time pitch/onset telemetry and offline
          contour analysis.
        </p>
      </header>

      <LiveTuner compact />

      <MetronomePanel />

      <TakeAnalyzerPanel />

      <section
        aria-label="Core MVP technique drills"
        className="grid gap-4 md:grid-cols-2"
      >
        {MVP_DRILLS.map((drill) => {
          const Icon = drill.icon;
          return (
            <article
              key={drill.id}
              className="flex flex-col justify-between gap-4 rounded-xl p-5"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="flex h-8 w-8 items-center justify-center rounded-lg"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-primary-text)",
                      }}
                    >
                      <Icon aria-hidden="true" className="h-4 w-4" />
                    </span>
                    <h2 className="m-0 text-base font-semibold">{drill.name}</h2>
                  </div>
                  <span
                    className="rounded-md px-2 py-0.5 font-mono text-[11px]"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-accent)",
                    }}
                  >
                    {drill.target}
                  </span>
                </div>

                <p
                  className="m-0 text-xs leading-relaxed"
                  style={{ color: "var(--studio-ink-secondary)" }}
                >
                  {drill.summary}
                </p>
              </div>

              <div
                className="flex items-center justify-between pt-3 text-xs"
                style={{ borderTop: "1px solid var(--studio-border)" }}
              >
                <span style={{ color: "var(--studio-ink-muted)" }}>
                  {drill.reference}
                </span>
                <span
                  className="font-mono text-[11px]"
                  style={{ color: "var(--studio-accent)" }}
                >
                  Detection core active · Scored drills in M6
                </span>
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
}
