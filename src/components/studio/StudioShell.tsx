"use client";

import { useEffect, type ReactNode } from "react";
import type { DeviceProfile } from "@/core";
import { KeyboardShortcutsListener } from "./KeyboardShortcutsListener";
import { StudioNavRail } from "./StudioNavRail";
import { TransportBar } from "./TransportBar";
import { useTransportClock } from "@/lib/transport/use-transport-clock";
import { useTransportStore } from "@/lib/transport/transport-store";

export function StudioShell({ children }: { children: ReactNode }) {
  useTransportClock();
  const setMlWorkerState = useTransportStore((s) => s.setMlWorkerState);
  const setActiveDeviceProfile = useTransportStore(
    (s) => s.setActiveDeviceProfile,
  );
  const setNoiseGateDb = useTransportStore((s) => s.setNoiseGateDb);

  useEffect(() => {
    let cancelled = false;

    async function hydrateStudioState() {
      // 1. Check ML worker & DB health
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (!res.ok) {
          if (!cancelled) setMlWorkerState("offline");
        } else {
          const data = (await res.json()) as {
            mlWorker?: { status?: "connected" | "offline"; url?: string };
          };
          if (!cancelled) {
            setMlWorkerState(
              data.mlWorker?.status === "connected" ? "connected" : "offline",
              data.mlWorker?.url,
            );
          }
        }
      } catch {
        if (!cancelled) setMlWorkerState("offline");
      }

      // 2. Reload calibrated DeviceProfile automatically across sessions
      try {
        const profRes = await fetch("/api/device-profiles", {
          cache: "no-store",
        });
        if (profRes.ok) {
          const profData = (await profRes.json()) as {
            profiles: DeviceProfile[];
            activeProfileId: string | null;
          };
          const chosen =
            profData.profiles.find((p) => p.id === profData.activeProfileId) ??
            profData.profiles[0] ??
            null;
          if (!cancelled && chosen) {
            setActiveDeviceProfile({
              id: chosen.id,
              inputDevice: chosen.input_device,
              channel: chosen.channel,
              inputLatencyMs: chosen.input_latency_ms,
              outputLatencyMs: chosen.output_latency_ms,
            });
          }
        }
      } catch {
        // Keep default uncalibrated summary if request fails
      }

      // 3. Reload persisted noise-gate threshold across sessions
      try {
        const audioSettingsRes = await fetch("/api/audio-settings", {
          cache: "no-store",
        });
        if (audioSettingsRes.ok) {
          const data = (await audioSettingsRes.json()) as {
            settings?: { noiseGateDb?: number };
          };
          if (!cancelled && typeof data.settings?.noiseGateDb === "number") {
            setNoiseGateDb(data.settings.noiseGateDb);
          }
        }
      } catch {
        // Keep default noise gate if request fails
      }
    }

    void hydrateStudioState();
    return () => {
      cancelled = true;
    };
  }, [setMlWorkerState, setActiveDeviceProfile, setNoiseGateDb]);

  return (
    <div
      className="fixed inset-0 flex h-dvh flex-col overflow-hidden"
      style={{ backgroundColor: "var(--studio-bg)", color: "var(--studio-ink)" }}
    >
      <KeyboardShortcutsListener />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <StudioNavRail />
        <main className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-5 py-6 lg:px-8 lg:py-7">
          <div className="mx-auto max-w-[1200px]">{children}</div>
        </main>
      </div>

      <TransportBar />
    </div>
  );
}
