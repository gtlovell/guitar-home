"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type FormEvent,
} from "react";
import {
  AudioWaveform,
  Check,
  Copy,
  Disc3,
  Download,
  Drum,
  Guitar,
  Layers,
  Mic,
  Piano,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import {
  BACKING_STYLE_PRESETS,
  DEMO_RIFF_PRESETS,
  JAM_CHANNEL_IDS,
  buildSunoPromptFromRiffAnalysis,
  createDefaultJamMix,
  type BackingProviderId,
  type BackingProviderInfo,
  type BackingStylePresetId,
  type DemoRiffPresetId,
  type JamChannelId,
  type JamChannelMixEntry,
  type JamMixStateMap,
  type RiffAnalysisResult,
  type RiffBackingMetadataEntry,
  type StemSeparationModel,
} from "@/core";
import { ensureStudioAudioContextRunning, getStudioAudioContext } from "@/lib/audio/audio-context";
import { getDryDiInputManager } from "@/lib/audio/di-input";
import { getStudioPlaybackEngine } from "@/lib/audio/playback-engine";
import { useTransportStore } from "@/lib/transport/transport-store";

export interface ClientHydratedBackingTrack {
  id: string;
  source: "builtin" | "generated";
  riff_attempt_id: string | null;
  progression_id: string | null;
  tempo: number;
  key: string;
  channels: JamChannelMixEntry[];
  meta: RiffBackingMetadataEntry;
}

interface AnalyzedRiffSession {
  riffAttemptId: string;
  title: string;
  recordingPath: string;
  analysis: RiffAnalysisResult;
  sunoPrompt: string;
}

const CHANNEL_UI_META: Record<
  JamChannelId,
  { label: string; accent: string; icon: typeof Guitar; hint: string }
> = {
  riff: {
    label: "Original Riff",
    accent: "var(--studio-primary-text)",
    icon: Guitar,
    hint: "Your recorded take",
  },
  drums: {
    label: "Drums",
    accent: "var(--studio-warning)",
    icon: Drum,
    hint: "Separated & beat-locked",
  },
  bass: {
    label: "Bass",
    accent: "var(--studio-accent)",
    icon: Disc3,
    hint: "Separated & key-locked",
  },
  keys: {
    label: "Keys",
    accent: "#a78bfa",
    icon: Piano,
    hint: "Optional Rhodes/EP stem",
  },
};

function getRangeVars(value: number, min: number, max: number): CSSProperties {
  return {
    "--control-value": value,
    "--attr-min": min,
    "--attr-max": max,
  } as CSSProperties;
}

function buildMixMapFromChannels(
  channels: readonly JamChannelMixEntry[],
): JamMixStateMap {
  const defaults = createDefaultJamMix();
  const next: JamMixStateMap = {
    riff: { ...defaults.riff },
    drums: { ...defaults.drums },
    bass: { ...defaults.bass },
    keys: { ...defaults.keys },
  };
  for (const ch of channels) {
    next[ch.kind] = {
      gain: ch.gain,
      muted: ch.muted,
      solo: ch.solo,
    };
  }
  return next;
}

export function RiffBandPanel() {
  // Saved BackingTracks & pluggable BackingGenerator providers
  const [savedTracks, setSavedTracks] = useState<ClientHydratedBackingTrack[]>([]);
  const [providers, setProviders] = useState<BackingProviderInfo[]>([]);
  const [activeTrack, setActiveTrack] = useState<ClientHydratedBackingTrack | null>(
    null,
  );

  // Step 1: Riff capture & local analysis state
  const [selectedDemoPreset, setSelectedDemoPreset] =
    useState<DemoRiffPresetId>("am_funk_104");
  const [analyzedRiff, setAnalzyedRiff] = useState<AnalyzedRiffSession | null>(
    null,
  );
  const [isRecordingRiff, setIsRecordingRiff] = useState(false);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // Step 2: BackingGenerator & style prompt state
  const [providerId, setProviderId] = useState<BackingProviderId>("local_synth");
  const [stylePreset, setStylePreset] =
    useState<BackingStylePresetId>("tight_funk");
  const [stylePrompt, setStylePrompt] = useState<string>(
    BACKING_STYLE_PRESETS[0]!.defaultPrompt,
  );
  const [stemModel, setStemModel] = useState<StemSeparationModel>("htdemucs_6s");
  const [loopBars, setLoopBars] = useState<number>(4);
  const [includeKeys, setIncludeKeys] = useState<boolean>(true);
  const [sunoFile, setSunoFile] = useState<File | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationWarnings, setGenerationWarnings] = useState<string[]>([]);

  // Step 3: Jam mixer, fine nudge (±ms), and A/B loop state
  const [mixState, setMixState] = useState<JamMixStateMap>(() =>
    createDefaultJamMix(),
  );
  const [nudgeMs, setNudgeMs] = useState<number>(0);
  const [loopStartBar, setLoopStartBar] = useState<number>(1);
  const [loopEndBar, setLoopEndBar] = useState<number>(4);
  const [isLoopActive, setIsLoopActive] = useState<boolean>(true);
  const [isDecodingStems, setIsDecodingStems] = useState<boolean>(false);
  const [isJamPlaying, setIsJamPlaying] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Decoded AudioBuffers cache for active backing track so nudge/mix updates are instant
  const decodedBuffersRef = useRef<
    Partial<Record<JamChannelId, AudioBuffer>> & { trackId?: string }
  >({});
  const patchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Studio transport integration
  const speed = useTransportStore((s) => s.speed);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);
  const loadTrack = useTransportStore((s) => s.loadTrack);
  const setBpm = useTransportStore((s) => s.setBpm);
  const setLoopBounds = useTransportStore((s) => s.setLoopBounds);
  const setLoopEnabled = useTransportStore((s) => s.setLoopEnabled);
  const setPlaying = useTransportStore((s) => s.setPlaying);

  const calibratedLatencyMs = activeDeviceProfile?.inputLatencyMs ?? 0;

  // Hydrate saved BackingTracks & BackingGenerator providers on mount
  const refreshBackingLibrary = useCallback(async () => {
    try {
      const res = await fetch("/api/backing-tracks", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as {
        backingTracks: ClientHydratedBackingTrack[];
        providers: BackingProviderInfo[];
      };
      setSavedTracks(data.backingTracks ?? []);
      setProviders(data.providers ?? []);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void refreshBackingLibrary();
  }, [refreshBackingLibrary]);

  // Recording elapsed timer
  useEffect(() => {
    if (!isRecordingRiff) return;
    const started = Date.now();
    const timer = setInterval(() => {
      setRecordingElapsedSec((Date.now() - started) / 1000);
    }, 100);
    return () => clearInterval(timer);
  }, [isRecordingRiff]);

  // Keep playback engine speed synced with global transport speed slider
  useEffect(() => {
    const engine = getStudioPlaybackEngine();
    if (engine.isLoaded() && isJamPlaying) {
      engine.setSpeedPercent(speed);
    }
  }, [speed, isJamPlaying]);

  // Cleanup playback on unmount
  useEffect(() => {
    return () => {
      if (patchTimerRef.current) clearTimeout(patchTimerRef.current);
      const engine = getStudioPlaybackEngine();
      if (engine.isCurrentlyPlaying()) {
        engine.pause();
      }
    };
  }, []);

  const sunoPromptText = useMemo(() => {
    if (!analyzedRiff) return "";
    return buildSunoPromptFromRiffAnalysis(analyzedRiff.analysis, stylePrompt);
  }, [analyzedRiff, stylePrompt]);

  // Persist mix / nudge / loop changes cleanly to SQLite BackingTrack
  const schedulePersistTrackPatch = useCallback(
    (
      trackId: string,
      patch: {
        nudgeMs?: number;
        loopStartBar?: number;
        loopEndBar?: number;
        mix?: JamMixStateMap;
      },
    ) => {
      if (patchTimerRef.current) clearTimeout(patchTimerRef.current);
      patchTimerRef.current = setTimeout(() => {
        void (async () => {
          try {
            const res = await fetch(`/api/backing-tracks/${trackId}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(patch),
            });
            if (!res.ok) return;
            const data = (await res.json()) as {
              backingTrack?: ClientHydratedBackingTrack;
            };
            if (data.backingTrack) {
              setActiveTrack(data.backingTrack);
              setSavedTracks((prev) =>
                prev.map((t) =>
                  t.id === data.backingTrack!.id ? data.backingTrack! : t,
                ),
              );
            }
          } catch {
            // Keep optimistic local state
          }
        })();
      }, 180);
    },
    [],
  );

  // Load decoded multi-track buffers into StudioPlaybackEngine with fine nudge offset
  const loadBuffersIntoPlaybackEngine = useCallback(
    async (
      track: ClientHydratedBackingTrack,
      buffers: Partial<Record<JamChannelId, AudioBuffer>>,
      mix: JamMixStateMap,
      appliedNudgeMs: number,
      startBar: number,
      endBar: number,
      loopOn: boolean,
    ) => {
      const engine = getStudioPlaybackEngine();
      const nudgeSec = appliedNudgeMs / 1000;
      const riffOffsetSec = nudgeSec < 0 ? Math.abs(nudgeSec) : 0;
      const backingOffsetSec = nudgeSec > 0 ? nudgeSec : 0;

      const sources = JAM_CHANNEL_IDS.flatMap((id) => {
        const buf = buffers[id];
        if (!buf) return [];
        const chMix = mix[id];
        return [
          {
            id,
            name: CHANNEL_UI_META[id].label,
            buffer: buf,
            offsetSeconds: id === "riff" ? riffOffsetSec : backingOffsetSec,
            gain: chMix.gain,
            muted: chMix.muted,
            solo: chMix.solo,
          },
        ];
      });

      if (sources.length === 0) return;
      const loaded = await engine.loadTracks(sources);
      const barSec = (60 / Math.max(40, track.tempo)) * 4;
      const loopStartSec = Math.max(0, (startBar - 1) * barSec);
      const loopEndSec = Math.min(loaded.durationSeconds, endBar * barSec);

      engine.setLoop({
        enabled: loopOn && loopEndSec > loopStartSec + 0.1,
        startSeconds: loopStartSec,
        endSeconds: loopEndSec,
      });
      engine.setSpeedPercent(speed);

      loadTrack({
        title: track.meta.title,
        meta: `${track.tempo.toFixed(1)} BPM · ${track.key} · Riff Band`,
        duration: loaded.durationSeconds,
        bpm: Math.round(track.tempo),
        hasLoadedAudio: true,
      });
      setBpm(Math.round(track.tempo));
      setLoopBounds(loopStartSec, loopEndSec);
      setLoopEnabled(loopOn);
    },
    [loadTrack, setBpm, setLoopBounds, setLoopEnabled, speed],
  );

  // Select a BackingTrack into UI state synchronously (AudioContext decoding happens on Play
  // so headless/suspended browsers never stall while switching or regenerating tracks)
  const selectBackingTrack = useCallback(
    (track: ClientHydratedBackingTrack) => {
      setActiveTrack(track);
      const nextMix = buildMixMapFromChannels(track.channels);
      setMixState(nextMix);
      setNudgeMs(track.meta.nudgeMs);
      setLoopStartBar(track.meta.loopStartBar);
      setLoopEndBar(track.meta.loopEndBar);
      setLoopBars(track.meta.loopBars);
      setStylePreset(track.meta.stylePreset);
      setStylePrompt(track.meta.stylePrompt);

      // Invalidate cached buffers if track changed or was regenerated
      if (decodedBuffersRef.current.trackId === track.id) {
        decodedBuffersRef.current = {};
      }

      const barSec = (60 / Math.max(40, track.tempo)) * 4;
      const loopStartSec = Math.max(0, (track.meta.loopStartBar - 1) * barSec);
      const loopEndSec = Math.min(
        track.meta.alignment.durationSec,
        track.meta.loopEndBar * barSec,
      );
      loadTrack({
        title: track.meta.title,
        meta: `${track.tempo.toFixed(1)} BPM · ${track.key} · Riff Band`,
        duration: track.meta.alignment.durationSec,
        bpm: Math.round(track.tempo),
        hasLoadedAudio: true,
      });
      setBpm(Math.round(track.tempo));
      setLoopBounds(loopStartSec, loopEndSec);
      setLoopEnabled(isLoopActive);

      // Update analyzed riff summary if we don't already have it for this attempt
      if (track.riff_attempt_id) {
        setAnalzyedRiff((prev) =>
          prev && prev.riffAttemptId === track.riff_attempt_id
            ? prev
            : {
                riffAttemptId: track.riff_attempt_id!,
                title: track.meta.title.replace(/\s*·\s*Band Mix$/i, ""),
                recordingPath: `riffs/${track.riff_attempt_id}/original-riff.wav`,
                analysis: {
                  bpm: track.tempo,
                  bpmConfidence: 0.9,
                  timeSignature: track.meta.timeSignature,
                  beatsPerBar: 4,
                  downbeatOffsetSec: 0,
                  barDurationSec: barSec,
                  barCount: track.meta.chords.length || 4,
                  durationSec: track.meta.alignment.durationSec,
                  sampleRate: track.meta.alignment.sampleRate,
                  beats: [],
                  key: track.key,
                  keyRoot: track.key.split(" ")[0] || "A",
                  keyRootPitchClass: track.meta.chords[0]?.rootPitchClass ?? 9,
                  keyMode: track.key.toLowerCase().includes("major")
                    ? "major"
                    : track.key.toLowerCase().includes("dorian")
                      ? "dorian"
                      : "minor",
                  keyConfidence: 0.85,
                  chromaProfile: Array.from({ length: 12 }, () => 0),
                  chords: track.meta.chords,
                  chordProgressionSummary: track.meta.chordSummary,
                  progressionBars: track.meta.chords.map((c) => ({
                    chords: [{ symbol: c.symbol, beats: c.durationBeats }],
                  })),
                },
                sunoPrompt: "",
              },
        );
      }
    },
    [isLoopActive, loadTrack, setBpm, setLoopBounds, setLoopEnabled],
  );

  // Decode all 4 aligned WAV stems from the local server into Web Audio buffers on demand (Play)
  const ensureTrackBuffersLoaded = useCallback(
    async (
      track: ClientHydratedBackingTrack,
      mix: JamMixStateMap,
      appliedNudgeMs: number,
      startBar: number,
      endBar: number,
      loopOn: boolean,
    ) => {
      const ctx = getStudioAudioContext();
      if (!ctx) return;

      setIsDecodingStems(true);
      try {
        const decoded: Partial<Record<JamChannelId, AudioBuffer>> = {};
        await Promise.all(
          track.channels.map(async (ch) => {
            const res = await fetch(
              `/api/backing-tracks/${track.id}/audio?channel=${ch.kind}`,
              { cache: "no-store" },
            );
            if (!res.ok) return;
            const arr = await res.arrayBuffer();
            decoded[ch.kind] = await ctx.decodeAudioData(arr.slice(0));
          }),
        );
        decodedBuffersRef.current = { ...decoded, trackId: track.id };
        await loadBuffersIntoPlaybackEngine(
          track,
          decoded,
          mix,
          appliedNudgeMs,
          startBar,
          endBar,
          loopOn,
        );
      } catch {
        // Headless/audio decode fallback
      } finally {
        setIsDecodingStems(false);
      }
    },
    [loadBuffersIntoPlaybackEngine],
  );

  // -------------------------------------------------------------------------
  // Step 1 Handlers: Record DI Riff / Upload Riff WAV / Load Demo Riff
  // -------------------------------------------------------------------------

  const handleAnalyzeDemoRiff = async (presetId: DemoRiffPresetId = selectedDemoPreset) => {
    setErrorMessage(null);
    setIsAnalyzing(true);
    setStatusMessage("Analyzing guitar riff tempo, key & chord outline...");
    try {
      const res = await fetch("/api/backing-tracks/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          demoPresetId: presetId,
          stylePrompt,
        }),
      });
      const data = (await res.json()) as AnalyzedRiffSession & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to analyze demo riff");
      }
      setAnalzyedRiff(data);
      setLoopBars(Math.max(4, data.analysis.barCount));
      setStatusMessage(
        `Analyzed "${data.title}": ${Math.round(data.analysis.bpm)} BPM · ${data.analysis.key} · ${data.analysis.chordProgressionSummary}`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Riff analysis failed",
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleUploadRiffWav = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setErrorMessage(null);
    setIsAnalyzing(true);
    setStatusMessage(`Analyzing uploaded riff "${file.name}"...`);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("title", file.name.replace(/\.[^.]+$/, ""));
      form.append("stylePrompt", stylePrompt);

      const res = await fetch("/api/backing-tracks/analyze", {
        method: "POST",
        body: form,
      });
      const data = (await res.json()) as AnalyzedRiffSession & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to analyze uploaded WAV riff");
      }
      setAnalzyedRiff(data);
      setLoopBars(Math.max(4, data.analysis.barCount));
      setStatusMessage(
        `Analyzed "${data.title}": ${Math.round(data.analysis.bpm)} BPM · ${data.analysis.key}`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to upload & analyze riff",
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleToggleRecordRiff = async () => {
    setErrorMessage(null);
    const di = getDryDiInputManager();

    if (!isRecordingRiff) {
      try {
        if (!di.isArmed()) {
          await di.armInput({});
        }
        await ensureStudioAudioContextRunning();
        di.startTakeRecording(0);
        setRecordingElapsedSec(0);
        setIsRecordingRiff(true);
        setStatusMessage("Recording guitar riff via armed audio input...");
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : "Could not start recording. Connect your USB interface in Audio & Settings or use Upload / Demo Riff.",
        );
      }
      return;
    }

    setIsRecordingRiff(false);
    setIsAnalyzing(true);
    setStatusMessage("Stopping take & running local riff analysis...");
    try {
      const recorded = di.stopTakeRecording(calibratedLatencyMs);
      if (!recorded || recorded.wavBytes.byteLength < 44) {
        throw new Error("Recorded riff was empty. Play a 2–4 bar riff and try again.");
      }

      const form = new FormData();
      const copy = new Uint8Array(recorded.wavBytes.byteLength);
      copy.set(recorded.wavBytes);
      form.append(
        "file",
        new Blob([copy], { type: "audio/wav" }),
        `recorded-riff-${Date.now()}.wav`,
      );
      form.append("title", `Live Guitar Riff (${new Date().toLocaleTimeString()})`);
      form.append("stylePrompt", stylePrompt);

      const res = await fetch("/api/backing-tracks/analyze", {
        method: "POST",
        body: form,
      });
      const data = (await res.json()) as AnalyzedRiffSession & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || "Failed to analyze recorded riff");
      }
      setAnalzyedRiff(data);
      setLoopBars(Math.max(4, data.analysis.barCount));
      setStatusMessage(
        `Analyzed live take: ${Math.round(data.analysis.bpm)} BPM · ${data.analysis.key}`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to analyze live recording",
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  // -------------------------------------------------------------------------
  // Step 2 Handlers: Generate / Regenerate / Upload Suno Export & Align Stems
  // -------------------------------------------------------------------------

  const runBackingGeneration = async (regenerateInPlace: boolean) => {
    if (!analyzedRiff) {
      setErrorMessage("Capture, upload, or load a demo guitar riff first.");
      return;
    }
    if (providerId === "suno_upload" && !sunoFile) {
      setErrorMessage(
        "Choose your exported Suno WAV file before running Suno Export Upload.",
      );
      return;
    }

    setErrorMessage(null);
    setGenerationWarnings([]);
    setIsGenerating(true);
    setStatusMessage(
      providerId === "suno_upload"
        ? "Separating Suno export into drums & bass stems and aligning to riff..."
        : "Generating backing band, separating stems & aligning to your riff...",
    );

    try {
      let res: Response;
      if (providerId === "suno_upload" && sunoFile) {
        const form = new FormData();
        form.append("riffAttemptId", analyzedRiff.riffAttemptId);
        form.append("providerId", "suno_upload");
        form.append("stylePreset", stylePreset);
        form.append("stylePrompt", stylePrompt || "Suno backing export");
        form.append("stemModel", stemModel);
        form.append("loopBars", String(loopBars));
        form.append("includeKeys", String(includeKeys));
        form.append("backingFile", sunoFile);
        if (regenerateInPlace && activeTrack) {
          form.append("backingTrackId", activeTrack.id);
        }
        res = await fetch("/api/backing-tracks/generate", {
          method: "POST",
          body: form,
        });
      } else {
        res = await fetch("/api/backing-tracks/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            riffAttemptId: analyzedRiff.riffAttemptId,
            providerId,
            stylePreset,
            stylePrompt,
            stemModel,
            loopBars,
            includeKeys,
            backingTrackId: regenerateInPlace && activeTrack ? activeTrack.id : null,
            seed: Math.floor(Math.random() * 900000) + 1000,
          }),
        });
      }

      const data = (await res.json()) as {
        backingTrack?: ClientHydratedBackingTrack;
        warnings?: string[];
        error?: string;
      };
      if (!res.ok || !data.backingTrack) {
        throw new Error(data.error || "Backing generation & alignment failed");
      }

      setGenerationWarnings(data.warnings ?? []);
      selectBackingTrack(data.backingTrack);
      void refreshBackingLibrary();
      setStatusMessage(
        `Band aligned (${data.backingTrack.meta.alignment.loopBars} bars · max drift ${data.backingTrack.meta.alignment.maxDriftMsAcross16Bars.toFixed(1)} ms · stripped ${data.backingTrack.meta.alignment.strippedStems.join("/")}).`,
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to generate backing band",
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const handleGenerateFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runBackingGeneration(false);
  };

  const handleCopySunoPrompt = () => {
    if (!sunoPromptText) return;
    void navigator.clipboard?.writeText(sunoPromptText).catch(() => undefined);
    setPromptCopied(true);
    setTimeout(() => setPromptCopied(false), 1800);
  };

  // -------------------------------------------------------------------------
  // Step 3 Handlers: Jam Mixer (Mute/Solo/Gain), Fine Nudge (±ms), A/B Loop
  // -------------------------------------------------------------------------

  const updateMixChannel = (
    channelId: JamChannelId,
    patch: Partial<{ gain: number; muted: boolean; solo: boolean }>,
  ) => {
    setMixState((prev) => {
      const next: JamMixStateMap = {
        ...prev,
        [channelId]: {
          ...prev[channelId],
          ...patch,
        },
      };
      getStudioPlaybackEngine().setTrackMix(channelId, next[channelId]);
      if (activeTrack) {
        schedulePersistTrackPatch(activeTrack.id, { mix: next });
      }
      return next;
    });
  };

  const applyQuickMixPreset = (preset: "full" | "no_riff" | "drums_riff") => {
    const base = createDefaultJamMix();
    if (preset === "no_riff") {
      base.riff.muted = true;
    } else if (preset === "drums_riff") {
      base.bass.muted = true;
      base.keys.muted = true;
    }
    setMixState(base);
    getStudioPlaybackEngine().setAllTrackMixes(base);
    if (activeTrack) {
      schedulePersistTrackPatch(activeTrack.id, { mix: base });
    }
  };

  const handleNudgeChange = (nextMs: number) => {
    const clamped = Math.max(-250, Math.min(250, Math.round(nextMs)));
    setNudgeMs(clamped);
    if (!activeTrack) return;

    schedulePersistTrackPatch(activeTrack.id, { nudgeMs: clamped });

    // Re-apply track offset in StudioPlaybackEngine if buffers are loaded
    if (decodedBuffersRef.current.trackId === activeTrack.id) {
      const wasPlaying = getStudioPlaybackEngine().isCurrentlyPlaying();
      void (async () => {
        await loadBuffersIntoPlaybackEngine(
          activeTrack,
          decodedBuffersRef.current,
          mixState,
          clamped,
          loopStartBar,
          loopEndBar,
          isLoopActive,
        );
        if (wasPlaying) {
          await getStudioPlaybackEngine().play();
        }
      })();
    }
  };

  const handleLoopBarsChange = (startBar: number, endBar: number, enabled: boolean) => {
    if (!activeTrack) return;
    const maxB = activeTrack.meta.loopBars;
    const safeStart = Math.max(1, Math.min(maxB, startBar));
    const safeEnd = Math.max(safeStart, Math.min(maxB, endBar));
    setLoopStartBar(safeStart);
    setLoopEndBar(safeEnd);
    setIsLoopActive(enabled);

    const barSec = (60 / Math.max(40, activeTrack.tempo)) * 4;
    const startSec = (safeStart - 1) * barSec;
    const endSec = Math.min(activeTrack.meta.alignment.durationSec, safeEnd * barSec);
    getStudioPlaybackEngine().setLoop({
      enabled,
      startSeconds: startSec,
      endSeconds: endSec,
    });
    setLoopBounds(startSec, endSec);
    setLoopEnabled(enabled);
    schedulePersistTrackPatch(activeTrack.id, {
      loopStartBar: safeStart,
      loopEndBar: safeEnd,
    });
  };

  const handleTogglePlayJam = async () => {
    if (!activeTrack) return;
    const engine = getStudioPlaybackEngine();
    if (isJamPlaying && engine.isCurrentlyPlaying()) {
      engine.pause();
      setIsJamPlaying(false);
      setPlaying(false);
      return;
    }

    await ensureStudioAudioContextRunning();
    if (decodedBuffersRef.current.trackId !== activeTrack.id || !engine.isLoaded()) {
      await ensureTrackBuffersLoaded(
        activeTrack,
        mixState,
        nudgeMs,
        loopStartBar,
        loopEndBar,
        isLoopActive,
      );
    }
    engine.setOnEnded(() => {
      setIsJamPlaying(false);
      setPlaying(false);
    });
    await engine.play();
    setIsJamPlaying(true);
    setPlaying(true);
  };

  const handleDeleteSavedTrack = async (id: string) => {
    try {
      const res = await fetch(`/api/backing-tracks/${id}`, { method: "DELETE" });
      if (!res.ok) return;
      setSavedTracks((prev) => prev.filter((t) => t.id !== id));
      if (activeTrack?.id === id) {
        getStudioPlaybackEngine().pause();
        setIsJamPlaying(false);
        setActiveTrack(null);
      }
    } catch {
      // Ignore
    }
  };

  const anySolo = JAM_CHANNEL_IDS.some((id) => mixState[id].solo);

  return (
    <div
      data-testid="riff-band-panel"
      className="flex flex-col gap-5"
    >
      {/* Error / Status Live Announcements */}
      {errorMessage ? (
        <div
          role="alert"
          data-testid="riff-band-error"
          className="rounded-xl px-4 py-3 text-xs font-medium"
          style={{
            backgroundColor: "oklch(0.2 0.06 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-ink)",
          }}
        >
          {errorMessage}
        </div>
      ) : null}

      <div aria-live="polite" className="sr-only">
        {statusMessage}
      </div>

      {/* ==================================================================== */}
      {/* STEP 1: Capture / Load Guitar Riff & Local Riff Analyzer (LOV-283)   */}
      {/* ==================================================================== */}
      <section
        aria-label="Capture and analyze guitar riff"
        data-testid="riff-analyzer-section"
        className="flex flex-col gap-4 rounded-xl p-4"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-8 w-8 items-center justify-center rounded-lg"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-primary-text)",
              }}
            >
              <Guitar aria-hidden="true" className="h-4 w-4" />
            </span>
            <div>
              <h2 className="m-0 text-sm font-semibold">
                1. Capture &amp; Analyze Guitar Riff
              </h2>
              <p
                className="m-0 text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Record a dry or wet riff directly, upload a WAV idea, or load a studio
                demo riff for local tempo, key &amp; chord-outline analysis.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="riff-record-btn"
              onClick={() => void handleToggleRecordRiff()}
              disabled={isAnalyzing}
              aria-pressed={isRecordingRiff}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold disabled:opacity-50"
              style={{
                backgroundColor: isRecordingRiff
                  ? "var(--studio-danger)"
                  : "var(--studio-surface-hover)",
                border: `1px solid ${
                  isRecordingRiff
                    ? "var(--studio-danger)"
                    : "var(--studio-border-strong)"
                }`,
                color: "var(--studio-ink)",
              }}
            >
              {isRecordingRiff ? (
                <>
                  <Square aria-hidden="true" className="h-3.5 w-3.5" />
                  <span className="tabular-nums">
                    Stop Riff ({recordingElapsedSec.toFixed(1)}s)
                  </span>
                </>
              ) : (
                <>
                  <Mic aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Record Riff</span>
                </>
              )}
            </button>

            <label
              htmlFor="riff-wav-upload"
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Upload Riff WAV</span>
              <input
                id="riff-wav-upload"
                data-testid="riff-wav-upload-input"
                type="file"
                accept=".wav,audio/wav"
                onChange={(e) => void handleUploadRiffWav(e)}
                className="sr-only"
              />
            </label>
          </div>
        </div>

        {/* Built-in Demo Riff Selector (zero-hardware fast path) */}
        <div
          className="flex flex-wrap items-end justify-between gap-3 rounded-lg p-3"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex flex-1 min-w-[220px] flex-col gap-1">
            <label
              htmlFor="demo-riff-preset-select"
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Built-in Test Guitar Riffs (Dry DI)
            </label>
            <select
              id="demo-riff-preset-select"
              data-testid="demo-riff-preset-select"
              value={selectedDemoPreset}
              onChange={(e) =>
                setSelectedDemoPreset(e.target.value as DemoRiffPresetId)
              }
              className="h-9 rounded-md px-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              {DEMO_RIFF_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.title} — {preset.expectedChords.join(" | ")}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            data-testid="analyze-demo-riff-btn"
            disabled={isAnalyzing || isRecordingRiff}
            onClick={() => void handleAnalyzeDemoRiff(selectedDemoPreset)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <AudioWaveform aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{isAnalyzing ? "Analyzing Riff..." : "Load & Analyze Riff"}</span>
          </button>
        </div>

        {/* Local Riff Analysis Readout */}
        {analyzedRiff ? (
          <div
            data-testid="riff-analysis-card"
            className="flex flex-col gap-3 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold">
                  {analyzedRiff.title}
                </span>
                <span
                  data-testid="riff-attempt-id-badge"
                  className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    color: "var(--studio-ink-muted)",
                  }}
                >
                  {analyzedRiff.riffAttemptId}
                </span>
              </div>
              <span
                className="font-mono text-[11px] tabular-nums"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                {analyzedRiff.analysis.durationSec.toFixed(2)}s ·{" "}
                {analyzedRiff.analysis.barCount} bars ·{" "}
                {analyzedRiff.analysis.timeSignature}
              </span>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-3">
              <div
                className="rounded-lg px-3 py-2"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Detected Tempo
                </div>
                <div
                  data-testid="riff-analyzed-bpm"
                  className="mt-0.5 font-mono text-lg font-semibold tabular-nums"
                  style={{ color: "var(--studio-primary-text)" }}
                >
                  {analyzedRiff.analysis.bpm.toFixed(1)} BPM
                </div>
                <div
                  className="text-[10px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Confidence {Math.round(analyzedRiff.analysis.bpmConfidence * 100)}%
                </div>
              </div>

              <div
                className="rounded-lg px-3 py-2"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Tonal Center / Key
                </div>
                <div
                  data-testid="riff-analyzed-key"
                  className="mt-0.5 font-mono text-lg font-semibold"
                  style={{ color: "var(--studio-accent)" }}
                >
                  {analyzedRiff.analysis.key}
                </div>
                <div
                  className="text-[10px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Confidence {Math.round(analyzedRiff.analysis.keyConfidence * 100)}%
                </div>
              </div>

              <div
                className="rounded-lg px-3 py-2"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Chord Outline
                </div>
                <div
                  data-testid="riff-analyzed-chords"
                  className="mt-1 flex flex-wrap gap-1.5"
                >
                  {analyzedRiff.analysis.chords.map((c) => (
                    <span
                      key={`bar-${c.bar}`}
                      className="rounded px-2 py-0.5 font-mono text-xs font-semibold"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border-strong)",
                        color: "var(--studio-ink)",
                      }}
                    >
                      B{c.bar}: {c.symbol}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* ==================================================================== */}
      {/* STEP 2: Pluggable BackingGenerator & Style Prompt (LOV-283)          */}
      {/* ==================================================================== */}
      <form
        onSubmit={handleGenerateFormSubmit}
        aria-label="Generate or upload riff backing band"
        data-testid="backing-generator-form"
        className="flex flex-col gap-4 rounded-xl p-4"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className="flex h-8 w-8 items-center justify-center rounded-lg"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-accent)",
              }}
            >
              <Sparkles aria-hidden="true" className="h-4 w-4" />
            </span>
            <div>
              <h2 className="m-0 text-sm font-semibold">
                2. Pluggable Backing Generator &amp; Stem Separation
              </h2>
              <p
                className="m-0 text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Choose an automated band provider or upload a Suno WAV export.
                Generated audio runs through M3 stem separation to isolate clean
                drums &amp; bass.
              </p>
            </div>
          </div>
        </div>

        {/* Provider Selector Fieldset (2–4 exclusive options as radio cards per Modern Web Guidance) */}
        <fieldset className="m-0 border-0 p-0">
          <legend
            className="mb-2 text-xs font-medium"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Backing Generator Provider
          </legend>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {(providers.length > 0
              ? providers
              : [
                  {
                    id: "local_synth" as BackingProviderId,
                    label: "Local Band Synth (Instant)",
                    kind: "automated" as const,
                    available: true,
                    description:
                      "Instant local drums, bass & electric piano locked to your riff.",
                  },
                  {
                    id: "suno_upload" as BackingProviderId,
                    label: "Suno Export Upload (Resilient Manual Path)",
                    kind: "upload" as const,
                    available: true,
                    description:
                      "Upload a Suno WAV export; we separate clean drums & bass and beat-align to your riff.",
                  },
                  {
                    id: "ml_worker" as BackingProviderId,
                    label: "Local ML Worker (Magenta / Open Accompaniment)",
                    kind: "automated" as const,
                    available: false,
                    description:
                      "Open local accompaniment via ml-worker/.",
                  },
                  {
                    id: "suno_api" as BackingProviderId,
                    label: "Suno API (Configurable Endpoint)",
                    kind: "automated" as const,
                    available: false,
                    description:
                      "Optional user-configured Suno API endpoint.",
                  },
                ]
            ).map((p) => {
              const selected = providerId === p.id;
              return (
                <label
                  key={p.id}
                  data-testid={`backing-provider-option-${p.id}`}
                  className="flex cursor-pointer flex-col gap-1 rounded-lg p-2.5 text-xs transition-colors"
                  style={{
                    backgroundColor: selected
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-well)",
                    border: `1px solid ${
                      selected
                        ? "var(--studio-primary)"
                        : "var(--studio-border)"
                    }`,
                    opacity: !p.available && p.id === "suno_api" ? 0.65 : 1,
                  }}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <input
                        type="radio"
                        name="backingProvider"
                        value={p.id}
                        checked={selected}
                        onChange={() => setProviderId(p.id)}
                      />
                      <span>{p.label.split("(")[0]?.trim()}</span>
                    </span>
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        color: p.available
                          ? "var(--studio-success)"
                          : "var(--studio-ink-muted)",
                      }}
                    >
                      {p.kind === "upload"
                        ? "Upload"
                        : p.available
                          ? "Ready"
                          : "Fallback"}
                    </span>
                  </span>
                  <span
                    className="text-[11px] leading-snug"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {p.unavailableReason || p.description}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {/* Suno Export Upload Helper (first-class resilient path!) */}
        {providerId === "suno_upload" ? (
          <div
            data-testid="suno-upload-section"
            className="flex flex-col gap-3 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold">
                Suno Export Workflow (No Unofficial API Required)
              </span>
              {analyzedRiff ? (
                <button
                  type="button"
                  data-testid="copy-suno-prompt-btn"
                  onClick={handleCopySunoPrompt}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border-strong)",
                    color: promptCopied
                      ? "var(--studio-success)"
                      : "var(--studio-ink)",
                  }}
                >
                  {promptCopied ? (
                    <Check aria-hidden="true" className="h-3.5 w-3.5" />
                  ) : (
                    <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                  )}
                  <span>{promptCopied ? "Prompt Copied" : "Copy Suno Prompt"}</span>
                </button>
              ) : null}
            </div>

            {analyzedRiff ? (
              <p
                data-testid="suno-generated-prompt"
                className="m-0 rounded-md p-2.5 font-mono text-[11px] leading-relaxed"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-secondary)",
                }}
              >
                {sunoPromptText}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <label
                htmlFor="suno-backing-file-input"
                className="text-xs font-medium"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                Suno Export WAV File
              </label>
              <input
                id="suno-backing-file-input"
                data-testid="suno-backing-file-input"
                type="file"
                accept=".wav,audio/wav"
                onChange={(e) => setSunoFile(e.target.files?.[0] ?? null)}
                className="text-xs"
              />
              {sunoFile ? (
                <span
                  data-testid="suno-selected-filename"
                  className="font-mono text-[11px]"
                  style={{ color: "var(--studio-success)" }}
                >
                  {sunoFile.name}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Style Presets, Style Prompt, Stem Model & Loop Bars */}
        <div className="grid gap-3 md:grid-cols-12">
          <div className="flex flex-col gap-1 md:col-span-4">
            <label
              htmlFor="backing-style-preset"
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Groove Style Preset
            </label>
            <select
              id="backing-style-preset"
              data-testid="backing-style-preset-select"
              value={stylePreset}
              onChange={(e) => {
                const next = e.target.value as BackingStylePresetId;
                setStylePreset(next);
                const found = BACKING_STYLE_PRESETS.find((s) => s.id === next);
                if (found) setStylePrompt(found.defaultPrompt);
              }}
              className="h-9 rounded-md px-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              {BACKING_STYLE_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1 md:col-span-8">
            <label
              htmlFor="backing-style-prompt"
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Style Prompt (Regenerate anytime while keeping your riff intact)
            </label>
            <input
              id="backing-style-prompt"
              data-testid="backing-style-prompt-input"
              type="text"
              value={stylePrompt}
              onChange={(e) => setStylePrompt(e.target.value)}
              placeholder="e.g., tight funk pocket, crisp ghost-note snare, slap bass"
              className="h-9 rounded-md px-3 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            />
          </div>

          <div className="flex flex-col gap-1 md:col-span-4">
            <label
              htmlFor="backing-stem-model"
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              M3 Stem Separation Model
            </label>
            <select
              id="backing-stem-model"
              data-testid="backing-stem-model-select"
              value={stemModel}
              onChange={(e) =>
                setStemModel(e.target.value as StemSeparationModel)
              }
              className="h-9 rounded-md px-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <option value="htdemucs_6s">HT-Demucs 6-Stem (htdemucs_6s)</option>
              <option value="bs-roformer">BS-RoFormer</option>
            </select>
          </div>

          <div className="flex flex-col gap-1 md:col-span-4">
            <label
              htmlFor="backing-loop-bars"
              className="text-xs font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Aligned Loop Length
            </label>
            <select
              id="backing-loop-bars"
              data-testid="backing-loop-bars-select"
              value={loopBars}
              onChange={(e) => setLoopBars(Number(e.target.value))}
              className="h-9 rounded-md px-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <option value={4}>4 Bars (Quick Riff Loop)</option>
              <option value={8}>8 Bars (Extended Groove)</option>
              <option value={16}>16 Bars (Full Solo Jam Loop)</option>
            </select>
          </div>

          <div className="flex items-end md:col-span-4">
            <label className="inline-flex h-9 cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                data-testid="backing-include-keys-checkbox"
                checked={includeKeys}
                onChange={(e) => setIncludeKeys(e.target.checked)}
              />
              <span>Include optional Keys / Rhodes stem</span>
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              data-testid="generate-backing-band-btn"
              disabled={!analyzedRiff || isGenerating}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Layers aria-hidden="true" className="h-3.5 w-3.5" />
              <span>
                {isGenerating
                  ? "Generating, Separating & Aligning..."
                  : providerId === "suno_upload"
                    ? "Separate Suno Export & Align to Riff"
                    : "Generate Band, Separate Stems & Align"}
              </span>
            </button>

            {activeTrack && analyzedRiff ? (
              <button
                type="button"
                data-testid="regenerate-backing-keep-riff-btn"
                disabled={isGenerating}
                onClick={() => void runBackingGeneration(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium disabled:opacity-50"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Regenerate Style (Keep Riff)</span>
              </button>
            ) : null}
          </div>

          {generationWarnings.length > 0 ? (
            <span
              className="text-[11px]"
              style={{ color: "var(--studio-warning)" }}
            >
              {generationWarnings[0]}
            </span>
          ) : null}
        </div>
      </form>

      {/* ==================================================================== */}
      {/* STEP 3: Aligned Multi-Track Jam Mixer & Fine Nudge (LOV-284)         */}
      {/* ==================================================================== */}
      {activeTrack ? (
        <section
          aria-label="Aligned multi-track jam mixer"
          data-testid="jam-mixer-section"
          className="flex flex-col gap-4 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border-strong)",
          }}
        >
          {/* Header + Play + Export Mixdown */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                className="flex h-8 w-8 items-center justify-center rounded-lg"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-success)",
                }}
              >
                <Sliders aria-hidden="true" className="h-4 w-4" />
              </span>
              <div>
                <h2
                  data-testid="jam-mixer-title"
                  className="m-0 text-sm font-semibold"
                >
                  3. Aligned Jam Mixer — {activeTrack.meta.title}
                </h2>
                <p
                  data-testid="jam-mixer-subtitle"
                  className="m-0 text-xs"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  {activeTrack.tempo.toFixed(1)} BPM · {activeTrack.key} ·{" "}
                  {activeTrack.meta.providerLabel} · Stems:{" "}
                  {activeTrack.meta.stemBackend} · Stripped:{" "}
                  {activeTrack.meta.alignment.strippedStems.join(", ")}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="jam-play-toggle-btn"
                disabled={isDecodingStems}
                onClick={() => void handleTogglePlayJam()}
                aria-pressed={isJamPlaying}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: isJamPlaying
                    ? "var(--studio-accent)"
                    : "var(--studio-primary)",
                  color: isJamPlaying
                    ? "var(--studio-well)"
                    : "var(--studio-primary-fg)",
                }}
              >
                {isJamPlaying ? (
                  <>
                    <Square aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Stop Jam</span>
                  </>
                ) : (
                  <>
                    <Play aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>{isDecodingStems ? "Loading Stems..." : "Play Jam Mix"}</span>
                  </>
                )}
              </button>

              <a
                href={`/api/backing-tracks/${activeTrack.id}/audio?channel=mixdown&nudgeMs=${nudgeMs}&download=1`}
                download
                data-testid="jam-export-mixdown-link"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                <Download aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Export Mixdown WAV</span>
              </a>
            </div>
          </div>

          {/* Alignment Telemetry + SQLite Persistence Badges */}
          <div
            data-testid="jam-alignment-report"
            className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4"
          >
            <div
              className="rounded-lg px-3 py-2"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Auto Beat-1 Offset
              </div>
              <div
                data-testid="alignment-offset-ms"
                className="font-mono text-sm font-semibold tabular-nums"
              >
                {activeTrack.meta.alignment.detectedOffsetMs >= 0 ? "+" : ""}
                {activeTrack.meta.alignment.detectedOffsetMs.toFixed(1)} ms
              </div>
            </div>

            <div
              className="rounded-lg px-3 py-2"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Micro Time-Stretch
              </div>
              <div
                data-testid="alignment-stretch-ratio"
                className="font-mono text-sm font-semibold tabular-nums"
              >
                {(activeTrack.meta.alignment.appliedStretchRatio * 100).toFixed(2)}%
              </div>
            </div>

            <div
              className="rounded-lg px-3 py-2"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Max Drift ({activeTrack.meta.alignment.loopBars}-Bar Loop)
              </div>
              <div
                data-testid="alignment-max-drift"
                className="font-mono text-sm font-semibold tabular-nums"
                style={{
                  color:
                    activeTrack.meta.alignment.maxDriftMsAcross16Bars <= 10
                      ? "var(--studio-success)"
                      : "var(--studio-warning)",
                }}
              >
                {activeTrack.meta.alignment.maxDriftMsAcross16Bars.toFixed(1)} ms
              </div>
            </div>

            <div
              className="rounded-lg px-3 py-2"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                SQLite BackingTrack
              </div>
              <div
                data-testid="backing-track-persisted-badge"
                className="truncate font-mono text-xs font-semibold"
                style={{ color: "var(--studio-success)" }}
              >
                Saved · {activeTrack.id}
              </div>
            </div>
          </div>

          {/* Fine Nudge (±ms) & A/B Bar-Snapped Loop Controls */}
          <div className="grid gap-3 lg:grid-cols-2">
            {/* Fine Nudge Control (±ms) per LOV-284 Agent Notes */}
            <div
              data-testid="backing-fine-nudge-card"
              className="flex flex-col gap-2 rounded-lg p-3"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="backing-nudge-slider"
                  className="text-xs font-semibold"
                >
                  Backing Fine Nudge (±ms)
                </label>
                <span
                  data-testid="backing-nudge-value"
                  className="font-mono text-xs font-semibold tabular-nums"
                  style={{ color: "var(--studio-accent)" }}
                >
                  {nudgeMs >= 0 ? `+${nudgeMs}` : nudgeMs} ms
                </span>
              </div>
              <input
                id="backing-nudge-slider"
                data-testid="backing-nudge-slider"
                type="range"
                min={-250}
                max={250}
                step={1}
                value={nudgeMs}
                onChange={(e) => handleNudgeChange(Number(e.target.value))}
                className="studio-range"
                style={getRangeVars(nudgeMs, -250, 250)}
              />
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1">
                  {[-10, -5, -1, 0, 1, 5, 10].map((step) => (
                    <button
                      key={step}
                      type="button"
                      data-testid={
                        step === 0
                          ? "nudge-reset-btn"
                          : `nudge-step-${step > 0 ? `plus-${step}` : `minus-${Math.abs(step)}`}`
                      }
                      onClick={() =>
                        handleNudgeChange(step === 0 ? 0 : nudgeMs + step)
                      }
                      className="rounded px-2 py-1 font-mono text-[10px]"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        border: "1px solid var(--studio-border-strong)",
                        color: "var(--studio-ink)",
                      }}
                    >
                      {step === 0 ? "0ms" : step > 0 ? `+${step}` : `${step}`}
                    </button>
                  ))}
                </div>
                <span
                  className="text-[10px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Use if a syncopated funk riff shifts beat 1
                </span>
              </div>
            </div>

            {/* A/B Bar-Snapped Loop Controls */}
            <div
              data-testid="jam-ab-loop-card"
              className="flex flex-col justify-between gap-2 rounded-lg p-3"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold">
                  Bar-Snapped A/B Loop
                </span>
                <button
                  type="button"
                  data-testid="jam-loop-toggle-btn"
                  aria-pressed={isLoopActive}
                  onClick={() =>
                    handleLoopBarsChange(loopStartBar, loopEndBar, !isLoopActive)
                  }
                  className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium"
                  style={{
                    backgroundColor: isLoopActive
                      ? "var(--studio-accent-soft)"
                      : "var(--studio-surface)",
                    border: `1px solid ${
                      isLoopActive
                        ? "var(--studio-accent)"
                        : "var(--studio-border-strong)"
                    }`,
                    color: isLoopActive
                      ? "var(--studio-accent)"
                      : "var(--studio-ink-secondary)",
                  }}
                >
                  <Repeat aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>{isLoopActive ? "Loop On" : "Loop Off"}</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="jam-loop-start-bar"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Loop Start (Bar A)
                  </label>
                  <input
                    id="jam-loop-start-bar"
                    data-testid="jam-loop-start-bar"
                    type="number"
                    min={1}
                    max={activeTrack.meta.loopBars}
                    value={loopStartBar}
                    onChange={(e) =>
                      handleLoopBarsChange(
                        Number(e.target.value),
                        loopEndBar,
                        isLoopActive,
                      )
                    }
                    className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
                    style={{
                      backgroundColor: "var(--studio-surface)",
                      border: "1px solid var(--studio-border-strong)",
                      color: "var(--studio-ink)",
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="jam-loop-end-bar"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Loop End (Bar B)
                  </label>
                  <input
                    id="jam-loop-end-bar"
                    data-testid="jam-loop-end-bar"
                    type="number"
                    min={loopStartBar}
                    max={activeTrack.meta.loopBars}
                    value={loopEndBar}
                    onChange={(e) =>
                      handleLoopBarsChange(
                        loopStartBar,
                        Number(e.target.value),
                        isLoopActive,
                      )
                    }
                    className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
                    style={{
                      backgroundColor: "var(--studio-surface)",
                      border: "1px solid var(--studio-border-strong)",
                      color: "var(--studio-ink)",
                    }}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span style={{ color: "var(--studio-ink-muted)" }}>
                  Looping Bars {loopStartBar}–{loopEndBar} of{" "}
                  {activeTrack.meta.loopBars}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="jam-preset-full-btn"
                    onClick={() => applyQuickMixPreset("full")}
                    className="rounded px-2 py-0.5 text-[10px]"
                    style={{
                      backgroundColor: "var(--studio-surface)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink-secondary)",
                    }}
                  >
                    Full Band
                  </button>
                  <button
                    type="button"
                    data-testid="jam-preset-no-riff-btn"
                    onClick={() => applyQuickMixPreset("no_riff")}
                    className="rounded px-2 py-0.5 text-[10px]"
                    style={{
                      backgroundColor: "var(--studio-surface)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink-secondary)",
                    }}
                  >
                    Mute Riff
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickMixPreset("drums_riff")}
                    className="rounded px-2 py-0.5 text-[10px]"
                    style={{
                      backgroundColor: "var(--studio-surface)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink-secondary)",
                    }}
                  >
                    Drums + Riff
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 4-Channel Multi-Track Console Strips */}
          <div
            data-testid="jam-mixer-channels"
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            {JAM_CHANNEL_IDS.map((chId) => {
              const meta = CHANNEL_UI_META[chId];
              const Icon = meta.icon;
              const ch = mixState[chId];
              const isAudible = anySolo ? ch.solo : !ch.muted;
              const pct = Math.round(ch.gain * 100);

              return (
                <div
                  key={chId}
                  data-testid={`jam-channel-${chId}`}
                  className="flex flex-col gap-2.5 rounded-lg p-3"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: `1px solid ${
                      ch.solo ? meta.accent : "var(--studio-border)"
                    }`,
                    opacity: isAudible ? 1 : 0.55,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-xs font-semibold">
                      <Icon
                        aria-hidden="true"
                        className="h-4 w-4"
                        style={{ color: meta.accent }}
                      />
                      <span>{meta.label}</span>
                    </span>
                    <span className="font-mono text-[11px] tabular-nums">
                      {pct}%
                    </span>
                  </div>

                  <label className="sr-only" htmlFor={`jam-gain-${chId}`}>
                    {meta.label} volume
                  </label>
                  <input
                    id={`jam-gain-${chId}`}
                    data-testid={`jam-gain-${chId}`}
                    type="range"
                    min={0}
                    max={150}
                    step={1}
                    value={pct}
                    onChange={(e) =>
                      updateMixChannel(chId, {
                        gain: Number(e.target.value) / 100,
                      })
                    }
                    className="studio-range"
                    style={getRangeVars(pct, 0, 150)}
                  />

                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`jam-mute-${chId}`}
                        aria-pressed={ch.muted}
                        onClick={() =>
                          updateMixChannel(chId, { muted: !ch.muted })
                        }
                        className="rounded px-2 py-1 font-mono text-[11px] font-semibold"
                        style={{
                          backgroundColor: ch.muted
                            ? "var(--studio-danger)"
                            : "var(--studio-surface)",
                          border: "1px solid var(--studio-border-strong)",
                          color: "var(--studio-ink)",
                        }}
                      >
                        M
                      </button>
                      <button
                        type="button"
                        data-testid={`jam-solo-${chId}`}
                        aria-pressed={ch.solo}
                        onClick={() =>
                          updateMixChannel(chId, { solo: !ch.solo })
                        }
                        className="rounded px-2 py-1 font-mono text-[11px] font-semibold"
                        style={{
                          backgroundColor: ch.solo
                            ? "var(--studio-warning)"
                            : "var(--studio-surface)",
                          border: "1px solid var(--studio-border-strong)",
                          color: ch.solo
                            ? "var(--studio-well)"
                            : "var(--studio-ink)",
                        }}
                      >
                        S
                      </button>
                    </div>
                    <span
                      className="truncate text-[10px]"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      {meta.hint}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* ==================================================================== */}
      {/* Saved Riff Backing Tracks (SQLite Persistence)                       */}
      {/* ==================================================================== */}
      <section
        aria-label="Saved riff backing tracks"
        data-testid="saved-backing-tracks-section"
        className="flex flex-col gap-3 rounded-xl p-4"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold">
            Saved Riff Backing Tracks ({savedTracks.length})
          </h2>
          <button
            type="button"
            onClick={() => void refreshBackingLibrary()}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px]"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <RotateCcw aria-hidden="true" className="h-3 w-3" />
            <span>Refresh</span>
          </button>
        </div>

        {savedTracks.length === 0 ? (
          <p
            className="m-0 text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            No saved riff backing mixes yet. Analyze a guitar riff above and
            generate or upload a backing band to save it here.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {savedTracks.map((track) => {
              const isSelected = activeTrack?.id === track.id;
              return (
                <li
                  key={track.id}
                  data-testid={`saved-backing-track-${track.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-2.5"
                  style={{
                    backgroundColor: isSelected
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-well)",
                    border: `1px solid ${
                      isSelected
                        ? "var(--studio-primary)"
                        : "var(--studio-border)"
                    }`,
                  }}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-xs font-semibold">
                      {track.meta.title}
                    </span>
                    <span
                      className="font-mono text-[11px]"
                      style={{ color: "var(--studio-ink-muted)" }}
                    >
                      {track.tempo.toFixed(1)} BPM · {track.key} ·{" "}
                      {track.meta.loopBars} bars · {track.meta.providerId} ·
                      nudge {track.meta.nudgeMs >= 0 ? `+${track.meta.nudgeMs}` : track.meta.nudgeMs}ms
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid={`load-backing-track-${track.id}`}
                      onClick={() => selectBackingTrack(track)}
                      className="rounded-md px-2.5 py-1 text-xs font-medium"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        border: "1px solid var(--studio-border-strong)",
                        color: "var(--studio-ink)",
                      }}
                    >
                      {isSelected ? "Loaded" : "Load Mix"}
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${track.meta.title}`}
                      data-testid={`delete-backing-track-${track.id}`}
                      onClick={() => void handleDeleteSavedTrack(track.id)}
                      className="rounded-md p-1.5"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink-muted)",
                      }}
                    >
                      <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
