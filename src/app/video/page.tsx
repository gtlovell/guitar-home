import { Suspense } from "react";
import { VideoPracticeStudio } from "@/components/video/VideoPracticeStudio";

export const metadata = {
  title: "Video Practice | Guitar Home",
};

export default function VideoPracticePage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 text-sm" style={{ color: "var(--studio-ink-muted)" }}>
          Loading Video Practice Studio...
        </div>
      }
    >
      <VideoPracticeStudio />
    </Suspense>
  );
}
