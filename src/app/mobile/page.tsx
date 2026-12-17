import { Suspense } from "react";
import { MobileCompanionClient } from "@/components/mobile/MobileCompanionClient";

export default function MobileCompanionPage() {
  return (
    <Suspense
      fallback={
        <div
          className="mx-auto max-w-[600px] rounded-xl p-6 text-center text-xs"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink-muted)",
          }}
        >
          Loading Mobile Companion...
        </div>
      }
    >
      <MobileCompanionClient />
    </Suspense>
  );
}
