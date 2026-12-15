"use client";

import { useEffect, useState } from "react";
import { Cable, Database, HardDrive, Server, ShieldCheck } from "lucide-react";
import { isOpfsAvailable } from "@/lib/storage/opfs-asset-store";
import {
  useTransportStore,
  type ActiveDeviceProfileSummary,
} from "@/lib/transport/transport-store";

interface HealthResponse {
  ok: boolean;
  database: {
    migrationVersion: number;
    entityCount: number;
    expectedEntityCount: number;
  };
  mlWorker: {
    status: "connected" | "offline";
    url: string;
  };
  aiPolicy: {
    allowedProviders: string[];
    defaultProvider: string;
  };
}

const SAMPLE_PROFILES: readonly ActiveDeviceProfileSummary[] = [
  {
    id: "dev-default-usb",
    inputDevice: "USB DI (Uncalibrated)",
    channel: 1,
    inputLatencyMs: 0,
    outputLatencyMs: 0,
  },
  {
    id: "dev-scarlett-di",
    inputDevice: "Focusrite Scarlett (Ch 2 DI)",
    channel: 2,
    inputLatencyMs: 4.8,
    outputLatencyMs: 5.4,
  },
  {
    id: "dev-ua-volt-di",
    inputDevice: "Universal Audio Volt (Ch 1 DI)",
    channel: 1,
    inputLatencyMs: 4.2,
    outputLatencyMs: 4.9,
  },
] as const;

export default function AudioAndSettingsPage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [opfsSupported, setOpfsSupported] = useState<boolean>(false);
  const [crossOriginIsolated, setCrossOriginIsolated] = useState<boolean>(false);

  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);
  const setActiveDeviceProfile = useTransportStore(
    (s) => s.setActiveDeviceProfile,
  );
  const setMlWorkerState = useTransportStore((s) => s.setMlWorkerState);

  useEffect(() => {
    setOpfsSupported(isOpfsAvailable());
    setCrossOriginIsolated(
      typeof window !== "undefined" && Boolean(window.crossOriginIsolated),
    );

    let cancelled = false;
    fetch("/api/health", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<HealthResponse>) : null))
      .then((data) => {
        if (!cancelled && data) {
          setHealth(data);
          setMlWorkerState(data.mlWorker.status, data.mlWorker.url);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [setMlWorkerState]);

  return (
    <div className="flex flex-col gap-7">
      <header>
        <h1 className="m-0 text-2xl font-semibold tracking-tight">
          Audio &amp; Settings
        </h1>
        <p
          className="m-0 mt-1 max-w-[65ch] text-sm"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          Configure your dry-DI USB interface profile, verify local SQLite and
          OPFS storage, and check local ML worker connectivity.
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* DeviceProfile selection */}
        <section
          className="rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="mb-3 flex items-center gap-2">
            <Cable
              aria-hidden="true"
              className="h-4 w-4"
              style={{ color: "var(--studio-primary-text)" }}
            />
            <h2 className="m-0 text-sm font-semibold">
              Active DeviceProfile (Dry DI)
            </h2>
          </div>
          <p
            className="m-0 mb-4 text-xs leading-relaxed"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Select a device profile to update the persistent transport badge.
            Full Web Audio device enumeration and loopback latency calibration
            land in Milestone 1.
          </p>

          <div className="flex flex-col gap-2">
            {SAMPLE_PROFILES.map((profile) => {
              const selected = activeDeviceProfile?.id === profile.id;
              const roundTrip = Number(
                (profile.inputLatencyMs + profile.outputLatencyMs).toFixed(1),
              );
              return (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => setActiveDeviceProfile(profile)}
                  aria-pressed={selected}
                  className="flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-left transition-colors duration-150"
                  style={{
                    backgroundColor: selected
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-rail)",
                    border: `1px solid ${
                      selected
                        ? "var(--studio-primary-text)"
                        : "var(--studio-border)"
                    }`,
                  }}
                >
                  <div>
                    <div className="text-xs font-medium">
                      {profile.inputDevice}
                    </div>
                    <div
                      className="font-mono text-[11px]"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      Channel {profile.channel} · In {profile.inputLatencyMs}ms
                      / Out {profile.outputLatencyMs}ms
                    </div>
                  </div>
                  <span
                    className="font-mono text-xs tabular-nums"
                    style={{
                      color:
                        roundTrip > 0
                          ? "var(--studio-success)"
                          : "var(--studio-ink-muted)",
                    }}
                  >
                    {roundTrip > 0 ? `${roundTrip} ms` : "Uncalibrated"}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* System Diagnostics */}
        <section
          className="rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="mb-4 flex items-center gap-2">
            <Database
              aria-hidden="true"
              className="h-4 w-4"
              style={{ color: "var(--studio-accent)" }}
            />
            <h2 className="m-0 text-sm font-semibold">
              Local storage &amp; runtime health
            </h2>
          </div>

          <dl className="m-0 flex flex-col gap-3 text-xs">
            <div
              className="flex items-center justify-between gap-2 pb-2.5"
              style={{ borderBottom: "1px solid var(--studio-border)" }}
            >
              <dt
                className="flex items-center gap-2"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                <Database aria-hidden="true" className="h-3.5 w-3.5" />
                <span>SQLite schema</span>
              </dt>
              <dd className="m-0 font-mono tabular-nums">
                {health
                  ? `v${health.database.migrationVersion} (${health.database.entityCount}/${health.database.expectedEntityCount} tables)`
                  : "Loading..."}
              </dd>
            </div>

            <div
              className="flex items-center justify-between gap-2 pb-2.5"
              style={{ borderBottom: "1px solid var(--studio-border)" }}
            >
              <dt
                className="flex items-center gap-2"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                <HardDrive aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Browser OPFS &amp; SharedArrayBuffer</span>
              </dt>
              <dd className="m-0 font-mono">
                {opfsSupported ? "OPFS Ready" : "Node FS fallback"} ·{" "}
                {crossOriginIsolated ? "COI Isolated" : "Standard"}
              </dd>
            </div>

            <div
              className="flex items-center justify-between gap-2 pb-2.5"
              style={{ borderBottom: "1px solid var(--studio-border)" }}
            >
              <dt
                className="flex items-center gap-2"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                <Server aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Local Python ML worker</span>
              </dt>
              <dd
                className="m-0 font-mono"
                style={{
                  color:
                    health?.mlWorker.status === "connected"
                      ? "var(--studio-success)"
                      : "var(--studio-ink-secondary)",
                }}
              >
                {health
                  ? health.mlWorker.status === "connected"
                    ? `Connected (${health.mlWorker.url})`
                    : "Offline - Browser fallback"
                  : "Checking..."}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-2">
              <dt
                className="flex items-center gap-2"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Approved AI providers</span>
              </dt>
              <dd className="m-0 font-mono">
                {health
                  ? health.aiPolicy.allowedProviders.join(", ")
                  : "openai, gemini, xai, local"}
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  );
}
