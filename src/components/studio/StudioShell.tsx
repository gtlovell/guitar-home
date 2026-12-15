"use client";

import { useEffect, type ReactNode } from "react";
import { KeyboardShortcutsListener } from "./KeyboardShortcutsListener";
import { StudioNavRail } from "./StudioNavRail";
import { TransportBar } from "./TransportBar";
import { useTransportClock } from "@/lib/transport/use-transport-clock";
import { useTransportStore } from "@/lib/transport/transport-store";

export function StudioShell({ children }: { children: ReactNode }) {
  useTransportClock();
  const setMlWorkerState = useTransportStore((s) => s.setMlWorkerState);

  useEffect(() => {
    let cancelled = false;

    async function checkWorkerHealth() {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (!res.ok) {
          if (!cancelled) setMlWorkerState("offline");
          return;
        }
        const data = (await res.json()) as {
          mlWorker?: { status?: "connected" | "offline"; url?: string };
        };
        if (!cancelled) {
          setMlWorkerState(
            data.mlWorker?.status === "connected" ? "connected" : "offline",
            data.mlWorker?.url,
          );
        }
      } catch {
        if (!cancelled) setMlWorkerState("offline");
      }
    }

    void checkWorkerHealth();
    return () => {
      cancelled = true;
    };
  }, [setMlWorkerState]);

  return (
    <div
      className="flex h-dvh flex-col overflow-hidden"
      style={{ backgroundColor: "var(--studio-bg)", color: "var(--studio-ink)" }}
    >
      <KeyboardShortcutsListener />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <StudioNavRail />
        <main className="min-w-0 flex-1 overflow-y-auto px-5 py-6 lg:px-8 lg:py-7">
          <div className="mx-auto max-w-[1200px]">{children}</div>
        </main>
      </div>

      <TransportBar />
    </div>
  );
}
