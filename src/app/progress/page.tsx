import { ProgressOverviewClient } from "@/components/progress/ProgressOverviewClient";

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
          skill balance, and spaced-repetition review items from persisted takes.
        </p>
      </header>

      <ProgressOverviewClient />
    </div>
  );
}
