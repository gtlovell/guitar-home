const SKILL_TARGETS = [
  {
    skill: "Pitch accuracy",
    definition: "Notes within ±20 cents of target (excluding active bends)",
    target: "90%+",
    status: "No takes recorded yet",
  },
  {
    skill: "Bend intonation",
    definition: "Absolute cents error at bend peak vs target interval",
    target: "≤ 10 cents",
    status: "No takes recorded yet",
  },
  {
    skill: "Vibrato quality",
    definition: "Oscillation rate (4-7 Hz), width stability, cycle evenness",
    target: "Evenness 85+",
    status: "No takes recorded yet",
  },
  {
    skill: "Timing offset & SD",
    definition: "Signed onset bias vs beat grid reported separately from SD",
    target: "Within ±15 ms",
    status: "No takes recorded yet",
  },
  {
    skill: "Legato evenness",
    definition: "Inter-onset interval and note-level balance on H/P runs",
    target: "Low variance",
    status: "No takes recorded yet",
  },
  {
    skill: "Chord-tone targeting",
    definition: "Strong-beat landings on chord tones or prepared tensions",
    target: "Style-dependent",
    status: "No takes recorded yet",
  },
] as const;

export default function ProgressPage() {
  return (
    <div className="flex flex-col gap-7">
      <header>
        <h1 className="m-0 text-2xl font-semibold tracking-tight">Progress</h1>
        <p
          className="m-0 mt-1 max-w-[65ch] text-sm"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          Track clean tempo ceilings (3 clean passes), bend and timing trends,
          skill balance, and spaced-repetition review items.
        </p>
      </header>

      <section
        aria-labelledby="metrics-table-heading"
        className="rounded-xl p-5"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 id="metrics-table-heading" className="m-0 text-sm font-semibold">
            Scoring benchmarks &amp; clean tempo ceilings
          </h2>
          <span
            className="font-mono text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            AttemptScore &amp; SkillSnapshot schema active
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-muted)",
                }}
              >
                <th className="py-2.5 pr-4 font-medium">Skill</th>
                <th className="py-2.5 pr-4 font-medium">Measurement</th>
                <th className="py-2.5 pr-4 font-medium">Target</th>
                <th className="py-2.5 text-right font-medium">Current</th>
              </tr>
            </thead>
            <tbody>
              {SKILL_TARGETS.map((row) => (
                <tr
                  key={row.skill}
                  style={{ borderBottom: "1px solid var(--studio-border)" }}
                >
                  <td className="py-3 pr-4 font-medium">{row.skill}</td>
                  <td
                    className="py-3 pr-4"
                    style={{ color: "var(--studio-ink-secondary)" }}
                  >
                    {row.definition}
                  </td>
                  <td
                    className="py-3 pr-4 font-mono tabular-nums"
                    style={{ color: "var(--studio-accent)" }}
                  >
                    {row.target}
                  </td>
                  <td
                    className="py-3 text-right font-mono"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {row.status}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
