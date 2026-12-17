"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  Activity,
  AlertTriangle,
  Cable,
  CheckCircle2,
  Database,
  HardDrive,
  Headphones,
  Info,
  Mic,
  MicOff,
  RefreshCw,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type { DeviceProfile } from "@/core";
import { LiveTuner } from "@/components/studio/LiveTuner";
import { AIProvidersAndUsagePanel } from "@/components/settings/AIProvidersAndUsagePanel";
import { NamRigPanel } from "@/components/settings/NamRigPanel";
import { isOpfsAvailable } from "@/lib/storage/opfs-asset-store";
import {
  ensureStudioAudioContextRunning,
  getBrowserAudioDiagnostics,
  type BrowserAudioDiagnostics,
} from "@/lib/audio/audio-context";
import {
  choosePreferredAudioInputDevice,
  getDryDiInputManager,
  type AudioDevicePermissionState,
  type AudioInputDeviceOption,
  type CalibrationWizardResult,
  type DiMeterReading,
  type DiTrackConstraintStatus,
  type NoiseGateCalibrationResult,
} from "@/lib/audio/di-input";
import { useTransportStore } from "@/lib/transport/transport-store";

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
    device?: string;
    version?: string;
  };
  aiPolicy: {
    allowedProviders: string[];
    defaultProvider: string;
  };
}

const METER_BARS = 24;

function getRangeVars(value: number, min: number, max: number): CSSProperties {
  return {
    "--control-value": value,
    "--attr-min": min,
    "--attr-max": max,
  } as CSSProperties;
}

export default function AudioAndSettingsPage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [opfsSupported, setOpfsSupported] = useState(false);
  const [crossOriginIsolated, setCrossOriginIsolated] = useState(false);
  const [audioDiag, setAudioDiag] = useState<BrowserAudioDiagnostics | null>(
    null,
  );

  // Persisted SQLite DeviceProfiles
  const [profiles, setProfiles] = useState<DeviceProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);

  // Dry DI input device enumeration & live capture controls
  const [inputDevices, setInputDevices] = useState<AudioInputDeviceOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("default");
  const [devicePermissionState, setDevicePermissionState] =
    useState<AudioDevicePermissionState>("unknown");
  const [deviceLabelsHidden, setDeviceLabelsHidden] = useState<boolean>(false);
  const [isScanningDevices, setIsScanningDevices] = useState<boolean>(false);
  const [profileDeviceName, setProfileDeviceName] = useState<string>(
    "USB Audio Interface (Dry DI)",
  );
  const selectedDeviceIdRef = useRef<string>(selectedDeviceId);
  const profileDeviceNameRef = useRef<string>(profileDeviceName);
  selectedDeviceIdRef.current = selectedDeviceId;
  profileDeviceNameRef.current = profileDeviceName;
  const [selectedChannel, setSelectedChannel] = useState<number>(1); // 1..4 for UI
  const [inputGain, setInputGain] = useState<number>(1.0);
  const [directMonitor, setDirectMonitor] = useState<boolean>(false);
  const [isArmed, setIsArmed] = useState<boolean>(false);
  const [constraintStatus, setConstraintStatus] =
    useState<DiTrackConstraintStatus | null>(null);
  const [meter, setMeter] = useState<DiMeterReading>({
    rmsDb: -60,
    peakDb: -60,
    clipping: false,
  });
  const [clipLatched, setClipLatched] = useState<boolean>(false);

  // Guided loopback latency calibration wizard state
  const [calibrationMode, setCalibrationMode] = useState<
    "hardware" | "simulated"
  >("hardware");
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibrationResult, setCalibrationResult] =
    useState<CalibrationWizardResult | null>(null);
  const [inputLatencyDraft, setInputLatencyDraft] = useState<number>(4.8);
  const [outputLatencyDraft, setOutputLatencyDraft] = useState<number>(5.4);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Noise-gate calibration state
  const [isCalibratingGate, setIsCalibratingGate] = useState(false);
  const [gateCalibrationResult, setGateCalibrationResult] =
    useState<NoiseGateCalibrationResult | null>(null);
  const [mlWorkerUrlDraft, setMlWorkerUrlDraft] = useState(
    "http://127.0.0.1:8765",
  );
  const [isSavingWorkerUrl, setIsSavingWorkerUrl] = useState(false);

  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);
  const setActiveDeviceProfile = useTransportStore(
    (s) => s.setActiveDeviceProfile,
  );
  const setMlWorkerState = useTransportStore((s) => s.setMlWorkerState);
  const noiseGateDb = useTransportStore((s) => s.noiseGateDb);
  const setNoiseGateDb = useTransportStore((s) => s.setNoiseGateDb);

  const refreshDiagnostics = useCallback(async () => {
    await ensureStudioAudioContextRunning();
    setAudioDiag(getBrowserAudioDiagnostics());
  }, []);

  const fetchProfiles = useCallback(async () => {
    const res = await fetch("/api/device-profiles", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as {
      profiles: DeviceProfile[];
      activeProfileId: string | null;
    };
    setProfiles(data.profiles);
    setActiveProfileId(data.activeProfileId);

    const active =
      data.profiles.find((p) => p.id === data.activeProfileId) ??
      data.profiles[0] ??
      null;
    if (active) {
      setActiveDeviceProfile({
        id: active.id,
        inputDevice: active.input_device,
        channel: active.channel,
        inputLatencyMs: active.input_latency_ms,
        outputLatencyMs: active.output_latency_ms,
      });
      setProfileDeviceName(active.input_device);
      setSelectedChannel(Math.max(1, Math.min(4, active.channel || 1)));
      setInputLatencyDraft(active.input_latency_ms);
      setOutputLatencyDraft(active.output_latency_ms);
    }
  }, [setActiveDeviceProfile]);

  const scanDevices = useCallback(async (requestPermission: boolean) => {
    if (requestPermission) {
      setErrorMessage(null);
    }
    setIsScanningDevices(true);
    try {
      const di = getDryDiInputManager();
      const result = await di.scanInputDevices(requestPermission);
      setInputDevices(result.devices);
      setDevicePermissionState(result.permissionState);
      setDeviceLabelsHidden(result.labelsHidden);

      if (result.error && requestPermission) {
        setErrorMessage(result.error);
      }

      const preferred = choosePreferredAudioInputDevice(result.devices, {
        currentDeviceId: selectedDeviceIdRef.current,
        savedProfileName: profileDeviceNameRef.current,
        preferExternalOnFreshScan: requestPermission || !result.labelsHidden,
      });

      if (preferred) {
        const nextId = preferred.deviceId || "default";
        setSelectedDeviceId(nextId);
        selectedDeviceIdRef.current = nextId;

        if (preferred.hasLabel) {
          setProfileDeviceName((prev) =>
            prev === "USB Audio Interface (Dry DI)" ||
            /^Audio Input \d+$/i.test(prev) ||
            /^Default\s*-/i.test(prev)
              ? preferred.label
              : prev,
          );
        }
      } else {
        setSelectedDeviceId("default");
        selectedDeviceIdRef.current = "default";
      }

      if (requestPermission && !result.error) {
        const labeledCount = result.devices.filter((d) => d.hasLabel).length;
        if (labeledCount > 0 && preferred?.hasLabel) {
          setStatusMessage(
            `Detected ${labeledCount} audio input${labeledCount === 1 ? "" : "s"} — selected "${preferred.label}".`,
          );
        } else if (result.labelsHidden) {
          setStatusMessage(
            "Microphone permission is required before the browser exposes connected USB audio interfaces.",
          );
        }
      }
    } finally {
      setIsScanningDevices(false);
    }
  }, []);

  useEffect(() => {
    setOpfsSupported(isOpfsAvailable());
    setCrossOriginIsolated(
      typeof window !== "undefined" && Boolean(window.crossOriginIsolated),
    );
    setAudioDiag(getBrowserAudioDiagnostics());

    const di = getDryDiInputManager();
    setIsArmed(di.isArmed());
    if (di.isArmed()) {
      setConstraintStatus(di.getActiveTrackSettings());
    }

    const unsubMeter = di.subscribeMeter((reading) => {
      setMeter(reading);
      if (reading.clipping) setClipLatched(true);
    });

    // Automatically re-scan when a USB interface (e.g. Focusrite Scarlett Solo) is plugged in or woken up
    const unsubDeviceChange = di.subscribeDeviceChange(() => {
      void scanDevices(false);
    });

    let cancelled = false;
    void fetchProfiles().then(() => {
      if (!cancelled) void scanDevices(false);
    });

    fetch("/api/health", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<HealthResponse>) : null))
      .then((data) => {
        if (!cancelled && data) {
          setHealth(data);
          setMlWorkerUrlDraft(data.mlWorker.url);
          setMlWorkerState(data.mlWorker.status, data.mlWorker.url);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unsubMeter();
      unsubDeviceChange();
    };
  }, [fetchProfiles, scanDevices, setMlWorkerState]);

  const handleSaveMlWorkerUrl = async () => {
    setErrorMessage(null);
    setIsSavingWorkerUrl(true);
    try {
      const res = await fetch("/api/ml-worker-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: mlWorkerUrlDraft }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Could not save ML Worker URL");
      }
      const healthRes = await fetch("/api/health", { cache: "no-store" });
      if (healthRes.ok) {
        const data = (await healthRes.json()) as HealthResponse;
        setHealth(data);
        setMlWorkerUrlDraft(data.mlWorker.url);
        setMlWorkerState(data.mlWorker.status, data.mlWorker.url);
        setStatusMessage(
          data.mlWorker.status === "connected"
            ? `Connected to ML Worker at ${data.mlWorker.url} (${data.mlWorker.device?.toUpperCase() ?? "CPU"}).`
            : `Saved ML Worker URL (${data.mlWorker.url}). Worker currently offline — local DSP fallback active.`,
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to save ML Worker URL",
      );
    } finally {
      setIsSavingWorkerUrl(false);
    }
  };

  const handleArmToggle = async () => {
    setErrorMessage(null);
    const di = getDryDiInputManager();

    if (isArmed) {
      di.disarmInput();
      setIsArmed(false);
      setConstraintStatus(null);
      setStatusMessage("Disarmed dry-DI input.");
      return;
    }

    try {
      const settings = await di.armInput({
        deviceId: selectedDeviceId,
        channel: selectedChannel - 1,
        gain: inputGain,
        directMonitor,
        noiseGateDb,
        latencyCompensationMs: activeDeviceProfile?.inputLatencyMs ?? 0,
      });
      setIsArmed(true);
      setConstraintStatus(settings);
      setAudioDiag(getBrowserAudioDiagnostics());
      await scanDevices(false);
      setStatusMessage(
        `Armed dry-DI input on channel ${selectedChannel} with echoCancellation, noiseSuppression, and autoGainControl disabled.`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Could not access audio interface input.",
      );
    }
  };

  const handleChannelChange = (ch: number) => {
    setSelectedChannel(ch);
    getDryDiInputManager().setChannel(ch - 1);
  };

  const handleGainChange = (val: number) => {
    setInputGain(val);
    getDryDiInputManager().setInputGain(val);
  };

  const handleDirectMonitorToggle = () => {
    const next = !directMonitor;
    setDirectMonitor(next);
    getDryDiInputManager().setDirectMonitoring(next);
  };

  const handleRunCalibration = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsCalibrating(true);

    try {
      const di = getDryDiInputManager();
      const result = await di.runLoopbackCalibration({
        mode: calibrationMode,
      });
      setCalibrationResult(result);
      setAudioDiag(getBrowserAudioDiagnostics());

      if (result.measurement.validClickCount === 0) {
        setErrorMessage(
          "No loopback clicks were detected on the armed input channel. Verify your loopback patch cable (or speaker-to-mic level) and retry, or test with Loopback Pipeline Verification.",
        );
      } else {
        setInputLatencyDraft(result.split.inputLatencyMs);
        setOutputLatencyDraft(result.split.outputLatencyMs);
        setStatusMessage(
          `Measured ${result.measurement.roundTripMs} ms round-trip latency across ${result.measurement.validClickCount} clicks (SNR ${result.measurement.peakSnrDb} dB). Review and save to activate.`,
        );
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Latency calibration could not complete.",
      );
    } finally {
      setIsCalibrating(false);
    }
  };

  const handleSaveDeviceProfile = async () => {
    setErrorMessage(null);
    const name = profileDeviceName.trim() || "USB Audio Interface (Dry DI)";

    const res = await fetch("/api/device-profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input_device: name,
        channel: selectedChannel,
        input_latency_ms: Math.max(0, Number(inputLatencyDraft) || 0),
        output_latency_ms: Math.max(0, Number(outputLatencyDraft) || 0),
        setActive: true,
      }),
    });

    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      setErrorMessage(err.error || "Could not save DeviceProfile");
      return;
    }

    const data = (await res.json()) as { profile: DeviceProfile };
    await fetchProfiles();
    setStatusMessage(
      `Saved and activated "${data.profile.input_device}" (Ch ${data.profile.channel} · ${(data.profile.input_latency_ms + data.profile.output_latency_ms).toFixed(1)} ms round-trip).`,
    );
  };

  const handleActivateProfile = async (profile: DeviceProfile) => {
    const res = await fetch(`/api/device-profiles/${profile.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ setActive: true }),
    });
    if (!res.ok) return;
    await fetchProfiles();
    setStatusMessage(`Activated DeviceProfile "${profile.input_device}".`);
  };

  const handleDeleteProfile = async (id: string) => {
    const res = await fetch(`/api/device-profiles/${id}`, { method: "DELETE" });
    if (!res.ok) return;
    await fetchProfiles();
  };

  const persistNoiseGateDb = async (nextDb: number) => {
    setNoiseGateDb(nextDb);
    getDryDiInputManager().setNoiseGateDb(nextDb);
    const res = await fetch("/api/audio-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ noiseGateDb: nextDb }),
    });
    if (res.ok) {
      setStatusMessage(
        `Saved DI noise-gate threshold at ${nextDb.toFixed(1)} dBFS.`,
      );
    }
  };

  const handleCalibrateNoiseGate = async (mode: "hardware" | "simulated") => {
    setErrorMessage(null);
    setIsCalibratingGate(true);
    try {
      const result = await getDryDiInputManager().calibrateNoiseFloor({
        mode,
        durationMs: 1200,
      });
      await persistNoiseGateDb(result.recommendedGateDb);
      setGateCalibrationResult(result);
      setStatusMessage(
        `Measured ambient floor ${result.measuredFloorDb} dBFS (peak ${result.peakFloorDb} dBFS). Set noise gate to ${result.recommendedGateDb} dBFS (+6 dB headroom).`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Could not calibrate noise-gate threshold.",
      );
    } finally {
      setIsCalibratingGate(false);
    }
  };

  const normalizedMeter = Math.max(0, Math.min(1, (meter.rmsDb + 60) / 60));
  const litBars = Math.round(normalizedMeter * METER_BARS);

  return (
    <div className="flex flex-col gap-7">
      <header>
        <h1 className="m-0 text-2xl font-semibold tracking-tight">
          Audio &amp; Settings
        </h1>
        <p
          className="m-0 mt-1 max-w-[68ch] text-sm"
          style={{ color: "var(--studio-ink-secondary)" }}
        >
          Configure your USB audio interface dry-DI channel, monitor live gain
          without browser DSP processing, and run loopback click-detection
          latency calibration persisted per DeviceProfile.
        </p>
      </header>

      {/* Why Dry DI is Recommended Callout */}
      <aside
        aria-label="Dry DI signal guidance"
        className="flex items-start gap-3 rounded-xl p-4"
        style={{
          backgroundColor: "var(--studio-rail)",
          border: "1px solid var(--studio-border-strong)",
        }}
      >
        <Info
          aria-hidden="true"
          className="mt-0.5 h-4 w-4 shrink-0"
          style={{ color: "var(--studio-primary-text)" }}
        />
        <div className="text-xs leading-relaxed">
          <p className="m-0 font-semibold">
            Why Guitar Home recommends a Dry DI signal
          </p>
          <p
            className="m-0 mt-1"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Distorted amp, overdrive pedal, or wet cab signals add dense
            upper harmonics, intermodulation, and heavy compression that blur
            pick attacks and degrade real-time pitch and onset detection. Route
            your guitar&apos;s clean instrument-level DI input (e.g., interface
            Ch 1–4) into Guitar Home with browser{" "}
            <code>echoCancellation</code>, <code>noiseSuppression</code>, and{" "}
            <code>autoGainControl</code> disabled, and monitor your amp tone
            via your interface&apos;s hardware direct monitor or split output.
          </p>
        </div>
      </aside>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="settings-status"
          className="rounded-lg px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: "var(--studio-accent-soft)",
            border: "1px solid var(--studio-accent)",
            color: "var(--studio-ink)",
          }}
        >
          {statusMessage}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          data-testid="settings-error"
          className="rounded-lg px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: "oklch(0.22 0.08 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-ink)",
          }}
        >
          {errorMessage}
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Dry-DI USB Audio Interface Selector & Live Meter */}
        <section
          aria-label="Dry DI input setup"
          className="flex flex-col gap-4 rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cable
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-primary-text)" }}
              />
              <h2 className="m-0 text-sm font-semibold">
                USB Interface Dry-DI Input
              </h2>
            </div>
            <button
              type="button"
              disabled={isScanningDevices}
              onClick={() => void scanDevices(true)}
              data-testid="scan-audio-devices"
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-3 w-3 ${isScanningDevices ? "animate-spin" : ""}`}
              />
              <span>{isScanningDevices ? "Scanning..." : "Scan Interfaces"}</span>
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="di-device-select"
                className="text-xs"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Input Device
              </label>
              <select
                id="di-device-select"
                data-testid="di-device-select"
                value={selectedDeviceId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedDeviceId(id);
                  const found = inputDevices.find(
                    (d) => (d.deviceId || "default") === id,
                  );
                  if (found?.hasLabel) setProfileDeviceName(found.label);
                }}
                className="h-9 rounded-md px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                {inputDevices.length === 0 ? (
                  <option value="default">Default System Audio Input</option>
                ) : (
                  inputDevices.map((dev, index) => {
                    const optValue = dev.deviceId || "default";
                    const optLabel = dev.hasLabel
                      ? dev.label
                      : "Default Input (Click Detect)";
                    return (
                      <option key={`${optValue}-${index}`} value={optValue}>
                        {optLabel}
                      </option>
                    );
                  })
                )}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="di-channel-select"
                className="text-xs"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Mono DI Channel
              </label>
              <select
                id="di-channel-select"
                data-testid="di-channel-select"
                value={selectedChannel}
                onChange={(e) => handleChannelChange(Number(e.target.value))}
                className="h-9 rounded-md px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value={1}>Channel 1 (Mono DI)</option>
                <option value={2}>Channel 2 (Mono DI / Scarlett Solo Inst)</option>
                <option value={3}>Channel 3 (Mono DI)</option>
                <option value={4}>Channel 4 (Mono DI)</option>
              </select>
            </div>
          </div>

          {deviceLabelsHidden ? (
            <div
              data-testid="di-permission-prompt"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg px-3 py-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <p className="m-0 min-w-0 flex-1 leading-relaxed">
                {devicePermissionState === "denied"
                  ? "Microphone permission is blocked. Enable Microphone access for this site in your browser and macOS Privacy & Security settings to list USB interfaces like Focusrite Scarlett Solo."
                  : "USB audio interfaces (such as Focusrite Scarlett Solo) stay hidden by browser privacy until microphone access is granted."}
              </p>
              <button
                type="button"
                disabled={isScanningDevices}
                onClick={() => void scanDevices(true)}
                data-testid="allow-mic-scan-btn"
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
                style={{
                  backgroundColor: "var(--studio-accent-soft)",
                  border: "1px solid var(--studio-accent)",
                  color: "var(--studio-accent)",
                }}
              >
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Detect USB Interfaces</span>
              </button>
            </div>
          ) : null}

          {/* Arm button + Direct Monitoring toggle */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleArmToggle()}
              aria-pressed={isArmed}
              data-testid="arm-di-button"
              className="inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-xs font-medium"
              style={{
                backgroundColor: isArmed
                  ? "var(--studio-danger)"
                  : "var(--studio-primary)",
                color: "#ffffff",
              }}
            >
              {isArmed ? (
                <>
                  <MicOff aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Disarm DI Input</span>
                </>
              ) : (
                <>
                  <Mic aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Arm Dry-DI Input</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleDirectMonitorToggle}
              aria-pressed={directMonitor}
              data-testid="direct-monitor-toggle"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              style={{
                backgroundColor: directMonitor
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-rail)",
                border: `1px solid ${
                  directMonitor
                    ? "var(--studio-accent)"
                    : "var(--studio-border-strong)"
                }`,
                color: directMonitor
                  ? "var(--studio-accent)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              <Headphones aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Direct Monitor: {directMonitor ? "On" : "Off"}</span>
            </button>
          </div>

          {/* Live input gain meter + clipping indicator */}
          <div
            className="flex flex-col gap-2.5 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-well)",
              border: `1px solid ${
                clipLatched || meter.clipping
                  ? "var(--studio-danger)"
                  : "var(--studio-border)"
              }`,
            }}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-mono">
                RMS {meter.rmsDb.toFixed(1)} dBFS · Peak{" "}
                {meter.peakDb.toFixed(1)} dBFS
              </span>
              {clipLatched || meter.clipping ? (
                <button
                  type="button"
                  onClick={() => setClipLatched(false)}
                  data-testid="clip-indicator"
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[11px] font-semibold"
                  style={{
                    backgroundColor: "var(--studio-danger)",
                    color: "#ffffff",
                  }}
                >
                  <AlertTriangle aria-hidden="true" className="h-3 w-3" />
                  <span>CLIP (Reset)</span>
                </button>
              ) : (
                <span
                  className="font-mono text-[11px]"
                  style={{ color: "var(--studio-success)" }}
                >
                  HEADROOM OK
                </span>
              )}
            </div>

            <div
              className="flex items-center gap-1"
              aria-label={`Dry DI input meter ${meter.rmsDb} dBFS`}
            >
              {Array.from({ length: METER_BARS }, (_, i) => {
                const active = i < litBars;
                const color =
                  i >= 21
                    ? "var(--studio-danger)"
                    : i >= 16
                      ? "var(--studio-warning)"
                      : "var(--studio-success)";
                return (
                  <span
                    key={i}
                    className="h-4 flex-1 rounded-[2px]"
                    style={{
                      backgroundColor: active
                        ? color
                        : "var(--studio-surface)",
                    }}
                  />
                );
              })}
            </div>

            <div className="flex items-center gap-3 pt-1">
              <label
                htmlFor="di-input-gain"
                className="shrink-0 text-xs"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Input Trim
              </label>
              <input
                id="di-input-gain"
                type="range"
                min={0.25}
                max={3}
                step={0.05}
                value={inputGain}
                onChange={(e) => handleGainChange(Number(e.target.value))}
                className="studio-range"
              />
              <span className="w-12 text-right font-mono text-xs tabular-nums">
                {Math.round(inputGain * 100)}%
              </span>
            </div>
          </div>

          {/* Raw DSP bypass verification */}
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <span
              className="rounded px-2 py-1"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color:
                  constraintStatus?.echoCancellation === false
                    ? "var(--studio-success)"
                    : "var(--studio-ink-muted)",
              }}
            >
              echoCancellation: {String(constraintStatus?.echoCancellation ?? false)}
            </span>
            <span
              className="rounded px-2 py-1"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color:
                  constraintStatus?.noiseSuppression === false
                    ? "var(--studio-success)"
                    : "var(--studio-ink-muted)",
              }}
            >
              noiseSuppression: {String(constraintStatus?.noiseSuppression ?? false)}
            </span>
            <span
              className="rounded px-2 py-1"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color:
                  constraintStatus?.autoGainControl === false
                    ? "var(--studio-success)"
                    : "var(--studio-ink-muted)",
              }}
            >
              autoGainControl: {String(constraintStatus?.autoGainControl ?? false)}
            </span>
          </div>
        </section>

        {/* Guided Loopback / Click-Detection Latency Calibration Wizard */}
        <section
          aria-label="Latency calibration wizard"
          data-testid="latency-calibration-wizard"
          className="flex flex-col gap-4 rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-accent)" }}
              />
              <h2 className="m-0 text-sm font-semibold">
                Loopback Latency Calibration Wizard
              </h2>
            </div>
            <button
              type="button"
              onClick={() => void refreshDiagnostics()}
              className="rounded-md px-2 py-1 font-mono text-[11px]"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              Read AudioContext
            </button>
          </div>

          {/* Browser-reported AudioContext latency metrics */}
          <div
            data-testid="browser-audio-latency"
            className="grid grid-cols-3 gap-2 rounded-lg p-3 font-mono text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div>
              <div
                className="text-[10px] uppercase"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                baseLatency
              </div>
              <div className="mt-0.5 tabular-nums">
                {audioDiag ? `${audioDiag.baseLatencyMs.toFixed(2)} ms` : "—"}
              </div>
            </div>
            <div>
              <div
                className="text-[10px] uppercase"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                outputLatency
              </div>
              <div className="mt-0.5 tabular-nums">
                {audioDiag ? `${audioDiag.outputLatencyMs.toFixed(2)} ms` : "—"}
              </div>
            </div>
            <div>
              <div
                className="text-[10px] uppercase"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Sample Rate
              </div>
              <div className="mt-0.5 tabular-nums">
                {audioDiag
                  ? `${(audioDiag.sampleRate / 1000).toFixed(1)} kHz`
                  : "—"}
              </div>
            </div>
          </div>

          {/* Step 1: Mode & instructions */}
          <div className="flex flex-col gap-2">
            <label
              htmlFor="calibration-mode"
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              1. Calibration Probe Mode
            </label>
            <select
              id="calibration-mode"
              data-testid="calibration-mode-select"
              value={calibrationMode}
              onChange={(e) =>
                setCalibrationMode(e.target.value as "hardware" | "simulated")
              }
              className="h-9 rounded-md px-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <option value="hardware">
                Hardware Loopback / Acoustic Click-Detection (Armed Interface)
              </option>
              <option value="simulated">
                Loopback Pipeline Verification (No Patch Cable)
              </option>
            </select>
            <p
              className="m-0 text-xs leading-relaxed"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {calibrationMode === "hardware"
                ? "Connect an interface output to your dry-DI input (or hold headphones near a mic), arm the input on the left, then run the 6-click chirp train."
                : "Runs the exact 6-click chirp train through the matched-filter cross-correlation detector anchored to your browser's reported AudioContext latency."}
            </p>
          </div>

          {/* Step 2: Run probe */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void handleRunCalibration()}
              disabled={isCalibrating}
              data-testid="run-calibration-btn"
              className="inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <Activity aria-hidden="true" className="h-3.5 w-3.5" />
              <span>
                {isCalibrating
                  ? "Measuring Click Train..."
                  : "2. Run Click-Detection Calibration"}
              </span>
            </button>

            {calibrationResult &&
            calibrationResult.measurement.validClickCount > 0 ? (
              <span
                data-testid="calibration-result-badge"
                className="inline-flex items-center gap-1.5 font-mono text-xs"
                style={{ color: "var(--studio-success)" }}
              >
                <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                {calibrationResult.measurement.roundTripMs} ms (
                {calibrationResult.measurement.validClickCount}/6 clicks)
              </span>
            ) : null}
          </div>

          {/* Step 3: Name & persist DeviceProfile to SQLite */}
          <div
            className="flex flex-col gap-3 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-col gap-1">
              <label
                htmlFor="profile-device-name"
                className="text-xs"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                3. DeviceProfile Name
              </label>
              <input
                id="profile-device-name"
                data-testid="profile-device-name"
                type="text"
                value={profileDeviceName}
                onChange={(e) => setProfileDeviceName(e.target.value)}
                className="h-8 rounded-md px-2.5 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="input-latency-ms"
                  className="font-mono text-[11px]"
                  style={{ color: "var(--studio-ink-secondary)" }}
                >
                  input_latency_ms
                </label>
                <input
                  id="input-latency-ms"
                  data-testid="input-latency-ms"
                  type="number"
                  min={0}
                  max={500}
                  step={0.1}
                  value={inputLatencyDraft}
                  onChange={(e) => setInputLatencyDraft(Number(e.target.value))}
                  className="h-8 rounded-md px-2.5 font-mono text-xs tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink)",
                  }}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="output-latency-ms"
                  className="font-mono text-[11px]"
                  style={{ color: "var(--studio-ink-secondary)" }}
                >
                  output_latency_ms
                </label>
                <input
                  id="output-latency-ms"
                  data-testid="output-latency-ms"
                  type="number"
                  min={0}
                  max={500}
                  step={0.1}
                  value={outputLatencyDraft}
                  onChange={(e) =>
                    setOutputLatencyDraft(Number(e.target.value))
                  }
                  className="h-8 rounded-md px-2.5 font-mono text-xs tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink)",
                  }}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleSaveDeviceProfile()}
              data-testid="save-device-profile-btn"
              className="h-9 rounded-lg px-3.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              Save &amp; Activate Calibrated DeviceProfile
            </button>
          </div>
        </section>
      </div>

      {/* Middle Row: Real-Time DI Tuner & Noise-Gate Calibration (M2) */}
      <div className="grid gap-5 lg:grid-cols-2">
        <LiveTuner />

        <section
          aria-label="Noise-gate threshold calibration"
          data-testid="noise-gate-calibration"
          className="flex flex-col gap-4 rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SlidersHorizontal
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-primary-text)" }}
              />
              <h2 className="m-0 text-sm font-semibold">
                DI Noise-Gate Threshold Calibration
              </h2>
            </div>
            <span
              data-testid="noise-gate-value"
              className="rounded px-2 py-0.5 font-mono text-xs tabular-nums"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-accent)",
              }}
            >
              {noiseGateDb.toFixed(1)} dBFS
            </span>
          </div>

          <p
            id="noise-gate-hint"
            className="m-0 text-xs leading-relaxed"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Rejects 50/60 Hz mains hum, single-coil pickup buzz, and cable floor
            noise between phrases so the pitch &amp; onset detector only tracks
            real notes. Hold strings muted and measure your ambient floor to set
            a clean +6 dB threshold.
          </p>

          <div
            className="flex flex-col gap-2.5 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <label
                htmlFor="noise-gate-slider"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Gate Threshold
              </label>
              <span
                className="font-mono text-[11px] tabular-nums"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Live RMS {meter.rmsDb.toFixed(1)} dBFS (
                {meter.rmsDb >= noiseGateDb ? "OPEN" : "GATED"})
              </span>
            </div>

            <input
              id="noise-gate-slider"
              data-testid="noise-gate-slider"
              type="range"
              min={-75}
              max={-18}
              step={0.5}
              value={noiseGateDb}
              aria-describedby="noise-gate-hint"
              aria-valuetext={`${noiseGateDb.toFixed(1)} dBFS`}
              onChange={(e) => {
                const next = Number(e.target.value);
                setNoiseGateDb(next);
                getDryDiInputManager().setNoiseGateDb(next);
              }}
              onPointerUp={() => void persistNoiseGateDb(noiseGateDb)}
              onKeyUp={() => void persistNoiseGateDb(noiseGateDb)}
              className="studio-range"
              style={getRangeVars(noiseGateDb, -75, -18)}
            />

            <div
              className="flex justify-between font-mono text-[10px] tabular-nums"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              <span>-75 dBFS (Sensitive)</span>
              <span>-50 dBFS (Default)</span>
              <span>-18 dBFS (Aggressive)</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isCalibratingGate}
              onClick={() =>
                void handleCalibrateNoiseGate(isArmed ? "hardware" : "simulated")
              }
              data-testid="calibrate-noise-gate-btn"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
              <span>
                {isCalibratingGate
                  ? "Measuring Floor..."
                  : isArmed
                    ? "Measure Muted Guitar Floor"
                    : "Calibrate Pickup Floor (Simulated)"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void persistNoiseGateDb(noiseGateDb)}
              data-testid="save-noise-gate-btn"
              className="inline-flex h-9 items-center rounded-lg px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              Save Threshold
            </button>
          </div>

          {gateCalibrationResult ? (
            <div
              data-testid="noise-gate-result"
              className="font-mono text-[11px] tabular-nums"
              style={{ color: "var(--studio-success)" }}
            >
              Floor: {gateCalibrationResult.measuredFloorDb} dBFS (peak{" "}
              {gateCalibrationResult.peakFloorDb} dBFS) → Gate set to{" "}
              {gateCalibrationResult.recommendedGateDb} dBFS
            </div>
          ) : null}
        </section>
      </div>

      {/* M15: Optional Neural Amp Modeler (NAM) & Cab IR Web Audio Rig (LOV-292) */}
      <NamRigPanel />

      {/* M9: Swappable AI Providers (OpenAI, Gemini, xAI, Local) & AIUsage Cost Tracker */}
      <AIProvidersAndUsagePanel
        onStatusMessage={(msg) => setStatusMessage(msg)}
        onErrorMessage={(msg) => setErrorMessage(msg)}
      />

      {/* Bottom Row: Saved DeviceProfiles (SQLite) + System Diagnostics */}
      <div className="grid gap-5 lg:grid-cols-2">
        <section
          aria-label="Saved device profiles"
          data-testid="saved-device-profiles"
          className="rounded-xl p-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="m-0 text-sm font-semibold">
              Saved DeviceProfiles ({profiles.length})
            </h2>
            {activeDeviceProfile ? (
              <span
                className="font-mono text-[11px]"
                style={{ color: "var(--studio-success)" }}
              >
                Active: {activeDeviceProfile.inputDevice}
              </span>
            ) : null}
          </div>

          {profiles.length === 0 ? (
            <p
              className="m-0 text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              No calibrated DeviceProfiles saved in SQLite yet. Run the
              calibration wizard above and save to persist across sessions.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {profiles.map((profile) => {
                const selected = profile.id === activeProfileId;
                const roundTrip = Number(
                  (
                    profile.input_latency_ms + profile.output_latency_ms
                  ).toFixed(1),
                );
                return (
                  <li
                    key={profile.id}
                    data-testid={`device-profile-row-${profile.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg px-3.5 py-2.5"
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
                    <button
                      type="button"
                      onClick={() => void handleActivateProfile(profile)}
                      aria-pressed={selected}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-xs font-medium">
                        {profile.input_device}
                      </div>
                      <div
                        className="font-mono text-[11px] tabular-nums"
                        style={{ color: "var(--studio-ink-muted)" }}
                      >
                        Ch {profile.channel} · In {profile.input_latency_ms}ms /
                        Out {profile.output_latency_ms}ms · RT {roundTrip}ms
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteProfile(profile.id)}
                      aria-label={`Delete DeviceProfile ${profile.input_device}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        color: "var(--studio-ink-muted)",
                      }}
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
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
                    ? `Connected (${health.mlWorker.url}${health.mlWorker.device ? ` · ${health.mlWorker.device.toUpperCase()}` : ""})`
                    : "Offline - Browser/DSP fallback"
                  : "Checking..."}
              </dd>
            </div>

            <div
              className="flex flex-wrap items-center gap-2 pb-2.5"
              style={{ borderBottom: "1px solid var(--studio-border)" }}
            >
              <label
                htmlFor="ml-worker-url-input"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Worker Endpoint
              </label>
              <input
                id="ml-worker-url-input"
                data-testid="ml-worker-url-input"
                type="url"
                value={mlWorkerUrlDraft}
                onChange={(e) => setMlWorkerUrlDraft(e.target.value)}
                className="h-7 min-w-[180px] flex-1 rounded px-2 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              />
              <button
                type="button"
                disabled={isSavingWorkerUrl}
                onClick={() => void handleSaveMlWorkerUrl()}
                data-testid="ml-worker-url-save"
                className="h-7 rounded px-2.5 text-xs font-medium disabled:opacity-45"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                {isSavingWorkerUrl ? "Checking..." : "Save & Ping"}
              </button>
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
