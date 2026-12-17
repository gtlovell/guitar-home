import { TechniqueDrillsStudio } from "@/components/drills/TechniqueDrillsStudio";
import { LiveTuner } from "@/components/studio/LiveTuner";
import { MetronomePanel } from "@/components/studio/MetronomePanel";
import { TakeAnalyzerPanel } from "@/components/studio/TakeAnalyzerPanel";

export default function DrillsPage() {
  return (
    <div className="flex flex-col gap-7">
      <header>
        <h1 className="m-0 text-2xl font-semibold tracking-tight">Drills</h1>
        <p
          className="m-0 mt-1 max-w-[65ch] text-sm"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          Practice Bend Intonation, Vibrato Control, Legato Evenness, Funk
          Timing &amp; Groove, Funk Rhythm Guitar, and Fusion Chord Vocabulary
          directly from your dry DI signal with live pitch-contour &amp;
          polyphonic feedback, objective scoring, and SQLite take logging.
        </p>
      </header>

      <TechniqueDrillsStudio />

      <LiveTuner compact />

      <MetronomePanel />

      <TakeAnalyzerPanel />
    </div>
  );
}
