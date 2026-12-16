import {
  FretboardPreview,
  type FretboardMarker,
} from "@/components/studio/FretboardPreview";
import { TodayDailyPlanClient } from "@/components/today/TodayDailyPlanClient";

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

export default function TodayPage() {
  return (
    <div className="flex flex-col gap-7">
      <TodayDailyPlanClient />

      {/* High-contrast fretboard surface */}
      <FretboardPreview
        title="Active neck focus: D Dorian (Position 10-13)"
        subtitle="Fretboard surface ready for synced tab playback, chord-tone heatmaps, and live DI pitch overlay."
        markers={SAMPLE_DORIAN_MARKERS}
        startFret={7}
        endFret={19}
      />
    </div>
  );
}
