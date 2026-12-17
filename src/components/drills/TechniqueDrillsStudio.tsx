"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from "react";
import {
  Activity,
  AudioLines,
  Eye,
  EyeOff,
  Guitar,
  Layers,
  Mic,
  SlidersHorizontal,
  Square,
  Timer,
  Upload,
  Volume2,
  Waves,
} from "lucide-react";
import {
  DEFAULT_BEND_DRILL_CONFIG,
  DEFAULT_CHORD_VOCAB_DRILL_CONFIG,
  DEFAULT_FUNK_RHYTHM_DRILL_CONFIG,
  DEFAULT_LEGATO_DRILL_CONFIG,
  DEFAULT_SCORING_CONFIG,
  DEFAULT_TIMING_DRILL_CONFIG,
  DEFAULT_VIBRATO_DRILL_CONFIG,
  FRET_ZONES,
  STANDARD_GUITAR_TUNING,
  buildBendDrillPlan,
  buildChordVocabularyDrillPlan,
  buildFunkRhythmDrillPlan,
  buildLegatoDrillPlan,
  buildTimingDrillPlan,
  buildVibratoDrillPlan,
  decodeWavPcm,
  evaluateBendDrill,
  evaluateChordVocabularyDrill,
  evaluateFunkRhythmDrill,
  evaluateLegatoDrill,
  evaluateTimingDrill,
  evaluateVibratoDrill,
  midiToNoteName,
  resolveScoringConfig,
  synthesizeBendDrillTake,
  synthesizeChordVocabularyDrillTake,
  synthesizeFunkRhythmDrillTake,
  synthesizeLegatoDrillTake,
  synthesizeTimingDrillTake,
  synthesizeVibratoDrillTake,
  type Attempt,
  type AttemptScore,
  type BendDrillConfig,
  type BendDrillEvaluation,
  type BendIntervalSemitones,
  type ChordDrillMode,
  type ChordVocabularyDrillConfig,
  type ChordVocabularyDrillEvaluation,
  type Drill,
  type FretZoneId,
  type FunkRhythmDrillConfig,
  type FunkRhythmDrillEvaluation,
  type FunkRhythmPatternId,
  type FusionChordCategory,
  type LegatoDrillConfig,
  type LegatoDrillEvaluation,
  type LegatoPatternId,
  type LegatoSubdivision,
  type NeckPositionZone,
  type NoteResult,
  type ScoringConfig,
  type TimingDrillConfig,
  type TimingDrillEvaluation,
  type TimingGrooveId,
  type VibratoDrillConfig,
  type VibratoDrillEvaluation,
} from "@/core";
import {
  Fretboard,
  type FretboardNoteErrorMarker,
  type FretboardNoteMarker,
} from "@/components/fretboard/Fretboard";
import { getDryDiInputManager } from "@/lib/audio/di-input";
import { getStudioMetronomeEngine } from "@/lib/audio/metronome-engine";
import { playReferencePitchCue } from "@/lib/audio/reference-tone";
import { analyzeDiTakeInWorker } from "@/lib/audio/take-analyzer-client";
import { useTransportStore } from "@/lib/transport/transport-store";
import {
  BendPitchGauge,
  type LivePitchTraceSample,
} from "./BendPitchGauge";
import { TakeSummaryCard } from "./TakeSummaryCard";
import { TimingOffsetHistogram } from "./TimingOffsetHistogram";
import { VibratoRibbon, type LiveVibratoSample } from "./VibratoRibbon";

type DrillTabId =
  | "bend"
  | "vibrato"
  | "legato"
  | "timing"
  | "rhythm"
  | "chord_vocabulary";

interface PersistedAttemptRow extends Attempt {
  score: AttemptScore | null;
  noteResults: NoteResult[];
  drill: Drill | null;
}

const DRILL_TABS: readonly {
  id: DrillTabId;
  label: string;
  target: string;
  icon: typeof Waves;
}[] = [
  {
    id: "bend",
    label: "Bend Intonation",
    target: "≤ ±10¢ peak",
    icon: Waves,
  },
  {
    id: "vibrato",
    label: "Vibrato Control",
    target: "4–7 Hz · 0–100",
    icon: AudioLines,
  },
  {
    id: "legato",
    label: "Legato Evenness",
    target: "IOI + Amp balance",
    icon: Activity,
  },
  {
    id: "timing",
    label: "Funk Timing & Groove",
    target: "±15 ms bias · SD",
    icon: Timer,
  },
  {
    id: "rhythm",
    label: "Funk Rhythm Guitar",
    target: "16th chops & mutes",
    icon: Guitar,
  },
  {
    id: "chord_vocabulary",
    label: "Fusion Chord Vocab",
    target: "maj7#11 · m9 · 13 · /",
    icon: Layers,
  },
] as const;

export function TechniqueDrillsStudio() {
  const [activeTab, setActiveTab] = useState<DrillTabId>("bend");
  const tabButtonRefs = useRef<Record<DrillTabId, HTMLButtonElement | null>>({
    bend: null,
    vibrato: null,
    legato: null,
    timing: null,
    rhythm: null,
    chord_vocabulary: null,
  });

  // Shared studio audio/transport settings
  const noiseGateDb = useTransportStore((s) => s.noiseGateDb);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);
  const metronomeEnabled = useTransportStore((s) => s.metronomeEnabled);
  const liveMidiFloat = useTransportStore((s) => s.liveMidiFloat);
  const livePitchNoteName = useTransportStore((s) => s.livePitchNoteName);
  const liveCentsDeviation = useTransportStore((s) => s.liveCentsDeviation);
  const livePitchConfidence = useTransportStore((s) => s.livePitchConfidence);
  const liveGated = useTransportStore((s) => s.liveGated);
  const lastOnsetPulseAt = useTransportStore((s) => s.lastOnsetPulseAt);

  const setBpm = useTransportStore((s) => s.setBpm);
  const setSpeed = useTransportStore((s) => s.setSpeed);
  const setSubdivision = useTransportStore((s) => s.setSubdivision);
  const setGapClickEnabled = useTransportStore((s) => s.setGapClickEnabled);
  const setGapPlayBars = useTransportStore((s) => s.setGapPlayBars);
  const setGapMuteBars = useTransportStore((s) => s.setGapMuteBars);
  const setMetronomeEnabled = useTransportStore((s) => s.setMetronomeEnabled);

  // Hydrate optional deep-link query params (?tab=bend|vibrato|legato|timing|rhythm|chord_vocabulary&speed=80&tempo=104)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get("tab");
    if (
      tabParam === "bend" ||
      tabParam === "vibrato" ||
      tabParam === "legato" ||
      tabParam === "timing" ||
      tabParam === "rhythm" ||
      tabParam === "chord_vocabulary"
    ) {
      setActiveTab(tabParam);
    }
    const speedParam = Number(params.get("speed"));
    if (Number.isFinite(speedParam) && speedParam >= 25 && speedParam <= 100) {
      setSpeed(Math.round(speedParam));
    }
    const tempoParam = Number(params.get("tempo"));
    if (Number.isFinite(tempoParam) && tempoParam >= 40 && tempoParam <= 260) {
      const clampedBpm = Math.round(tempoParam);
      setBendConfig((prev) => ({ ...prev, bpm: clampedBpm }));
      setVibratoConfig((prev) => ({ ...prev, bpm: clampedBpm }));
      setLegatoConfig((prev) => ({ ...prev, bpm: clampedBpm }));
      setTimingConfig((prev) => ({ ...prev, bpm: clampedBpm }));
      setRhythmConfig((prev) => ({ ...prev, bpm: clampedBpm }));
      setChordConfig((prev) => ({ ...prev, bpm: clampedBpm }));
    }
  }, [setSpeed]);

  // Configurable scoring thresholds (LOV-271 agent note: tunable by Garrett)
  const [scoringConfig, setScoringConfig] = useState<ScoringConfig>(() =>
    resolveScoringConfig(DEFAULT_SCORING_CONFIG),
  );
  const [showThresholds, setShowThresholds] = useState(false);

  // Drill configs
  const [bendConfig, setBendConfig] = useState<BendDrillConfig>(
    DEFAULT_BEND_DRILL_CONFIG,
  );
  const [vibratoConfig, setVibratoConfig] = useState<VibratoDrillConfig>(
    DEFAULT_VIBRATO_DRILL_CONFIG,
  );
  const [legatoConfig, setLegatoConfig] = useState<LegatoDrillConfig>(
    DEFAULT_LEGATO_DRILL_CONFIG,
  );
  const [timingConfig, setTimingConfig] = useState<TimingDrillConfig>(
    DEFAULT_TIMING_DRILL_CONFIG,
  );
  const [rhythmConfig, setRhythmConfig] = useState<FunkRhythmDrillConfig>(
    DEFAULT_FUNK_RHYTHM_DRILL_CONFIG,
  );
  const [chordConfig, setChordConfig] = useState<ChordVocabularyDrillConfig>(
    DEFAULT_CHORD_VOCAB_DRILL_CONFIG,
  );
  const [selectedChordStepIdx, setSelectedChordStepIdx] = useState<number>(0);
  const [sightRevealVoicing, setSightRevealVoicing] = useState<boolean>(false);

  // Active evaluations per drill
  const [bendEval, setBendEval] = useState<BendDrillEvaluation | null>(null);
  const [vibratoEval, setVibratoEval] = useState<VibratoDrillEvaluation | null>(
    null,
  );
  const [legatoEval, setLegatoEval] = useState<LegatoDrillEvaluation | null>(
    null,
  );
  const [timingEval, setTimingEval] = useState<TimingDrillEvaluation | null>(
    null,
  );
  const [rhythmEval, setRhythmEval] =
    useState<FunkRhythmDrillEvaluation | null>(null);
  const [chordEval, setChordEval] =
    useState<ChordVocabularyDrillEvaluation | null>(null);

  // Live DI pitch trace buffers for real-time Bend gauge & Vibrato ribbon
  const [liveBendTrace, setLiveBendTrace] = useState<LivePitchTraceSample[]>([]);
  const [liveVibratoTrace, setLiveVibratoTrace] = useState<LiveVibratoSample[]>(
    [],
  );

  // Processing / recording / persistence states
  const [busy, setBusy] = useState(false);
  const [isRecordingLive, setIsRecordingLive] = useState(false);
  const [savingAttempt, setSavingAttempt] = useState(false);
  const [lastPersistedIds, setLastPersistedIds] = useState<
    Record<DrillTabId, string | null>
  >({
    bend: null,
    vibrato: null,
    legato: null,
    timing: null,
    rhythm: null,
    chord_vocabulary: null,
  });
  const [referenceStatus, setReferenceStatus] = useState<string | null>(null);
  const [drillError, setDrillError] = useState<string | null>(null);
  const [recentAttempts, setRecentAttempts] = useState<PersistedAttemptRow[]>(
    [],
  );

  // Plans
  const bendPlan = useMemo(() => buildBendDrillPlan(bendConfig), [bendConfig]);
  const vibratoPlan = useMemo(
    () => buildVibratoDrillPlan(vibratoConfig),
    [vibratoConfig],
  );
  const legatoPlan = useMemo(
    () => buildLegatoDrillPlan(legatoConfig),
    [legatoConfig],
  );
  const timingPlan = useMemo(
    () => buildTimingDrillPlan(timingConfig),
    [timingConfig],
  );
  const rhythmPlan = useMemo(
    () => buildFunkRhythmDrillPlan(rhythmConfig),
    [rhythmConfig],
  );
  const chordPlan = useMemo(
    () => buildChordVocabularyDrillPlan(chordConfig),
    [chordConfig],
  );

  const calibratedLatencyMs = activeDeviceProfile?.inputLatencyMs ?? 0;

  // Fetch recent persisted drill attempts on mount
  const fetchRecentAttempts = useCallback(async () => {
    try {
      const res = await fetch("/api/attempts?targetType=drill&limit=15", {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { attempts: PersistedAttemptRow[] };
      setRecentAttempts(data.attempts ?? []);
    } catch {
      // Ignore transient network errors
    }
  }, []);

  useEffect(() => {
    void fetchRecentAttempts();
  }, [fetchRecentAttempts]);

  // Subscribe to real-time dry-DI pitch telemetry to drive live bend gauge & vibrato ribbon
  useEffect(() => {
    const di = getDryDiInputManager();
    const unsub = di.subscribeTelemetry((frame) => {
      if (frame.gated || frame.midiFloat === null || frame.confidence < 0.55) {
        return;
      }
      const nowSec = performance.now() / 1000;
      const centsFromBendStart = (frame.midiFloat - bendPlan.startMidi) * 100;
      setLiveBendTrace((prev) => {
        const next = [
          ...prev.filter((p) => nowSec - p.t <= 3.5),
          { t: nowSec, centsFromStart: centsFromBendStart },
        ];
        return next.length > 180 ? next.slice(-180) : next;
      });

      const centsFromVibTarget = (frame.midiFloat - vibratoPlan.targetMidi) * 100;
      setLiveVibratoTrace((prev) => {
        const next = [
          ...prev.filter((p) => nowSec - p.t <= 3.0),
          { t: nowSec, centsFromTarget: centsFromVibTarget },
        ];
        return next.length > 160 ? next.slice(-160) : next;
      });
    });
    return unsub;
  }, [bendPlan.startMidi, vibratoPlan.targetMidi]);

  const liveBendCentsFromStart = useMemo(() => {
    if (liveGated || liveMidiFloat === null || livePitchConfidence < 0.55) {
      return null;
    }
    return Number(((liveMidiFloat - bendPlan.startMidi) * 100).toFixed(1));
  }, [liveGated, liveMidiFloat, livePitchConfidence, bendPlan.startMidi]);

  // Persist a scored drill attempt to SQLite (/api/attempts)
  const persistScoredDrillAttempt = useCallback(
    async (params: {
      tab: DrillTabId;
      drillId: string;
      drillSettings: Record<string, unknown>;
      tempo: number;
      summary: BendDrillEvaluation["scoring"];
    }) => {
      setSavingAttempt(true);
      try {
        const res = await fetch("/api/attempts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: params.summary.attemptId,
            target_type: "drill",
            target_id: params.drillId,
            tempo: params.tempo,
            speed: 1.0,
            drill: {
              id: params.drillId,
              type: params.tab,
              settings_json: {
                ...params.drillSettings,
                scoringConfig,
                appliedLatencyMs: calibratedLatencyMs,
              },
            },
            score: {
              pitch_accuracy: params.summary.score.pitch_accuracy,
              bend_accuracy: params.summary.score.bend_accuracy,
              vibrato_score: params.summary.score.vibrato_score,
              timing_offset_ms: params.summary.score.timing_offset_ms,
              timing_sd_ms: params.summary.score.timing_sd_ms,
              legato_evenness: params.summary.score.legato_evenness,
              chord_tone_targeting: params.summary.score.chord_tone_targeting,
              overall: params.summary.score.overall,
            },
            note_results: params.summary.noteResults.map((nr) => ({
              id: nr.id,
              expected_note_id: nr.expected_note_id,
              detected_pitch: nr.detected_pitch,
              cents_error: nr.cents_error,
              onset_offset_ms: nr.onset_offset_ms,
              detected: nr.detected,
              confidence: nr.confidence,
            })),
          }),
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(payload.error || "Failed to persist drill attempt");
        }
        setLastPersistedIds((prev) => ({
          ...prev,
          [params.tab]: params.summary.attemptId,
        }));
        await fetchRecentAttempts();
      } catch (err) {
        setDrillError(
          err instanceof Error ? err.message : "Failed to save drill attempt",
        );
      } finally {
        setSavingAttempt(false);
      }
    },
    [scoringConfig, calibratedLatencyMs, fetchRecentAttempts],
  );

  // Core runner: analyze samples in Web Worker, score against active drill, persist to SQLite
  const scoreSamplesForTab = useCallback(
    async (
      tab: DrillTabId,
      samples: Float32Array,
      sampleRate: number,
      overrideLatencyMs?: number,
    ) => {
      setBusy(true);
      setDrillError(null);
      setLastPersistedIds((prev) => ({ ...prev, [tab]: null }));
      const latencyToApply = overrideLatencyMs ?? calibratedLatencyMs;

      try {
        const attemptId = `attempt-${tab}-${Date.now()}`;

        if (tab === "rhythm") {
          const evalResult = evaluateFunkRhythmDrill(
            attemptId,
            rhythmConfig,
            samples,
            sampleRate,
            {
              noiseGateDb,
              deviceInputLatencyMs: latencyToApply,
              scoringConfig,
            },
          );
          setRhythmEval(evalResult);
          await persistScoredDrillAttempt({
            tab: "rhythm",
            drillId: evalResult.plan.drillId,
            drillSettings: { ...rhythmConfig },
            tempo: rhythmConfig.bpm,
            summary: evalResult.scoring,
          });
          return;
        }

        if (tab === "chord_vocabulary") {
          const evalResult = evaluateChordVocabularyDrill(
            attemptId,
            chordConfig,
            samples,
            sampleRate,
            {
              noiseGateDb,
              deviceInputLatencyMs: latencyToApply,
              scoringConfig,
            },
          );
          setChordEval(evalResult);
          await persistScoredDrillAttempt({
            tab: "chord_vocabulary",
            drillId: evalResult.plan.drillId,
            drillSettings: { ...chordConfig },
            tempo: chordConfig.bpm,
            summary: evalResult.scoring,
          });
          return;
        }

        const analyzed = await analyzeDiTakeInWorker(samples, {
          sampleRate,
          noiseGateDb,
          latencyCompensationMs: latencyToApply,
        });

        if (tab === "bend") {
          const evalResult = evaluateBendDrill(
            attemptId,
            bendConfig,
            analyzed.result,
            {
              deviceInputLatencyMs: latencyToApply,
              scoringConfig,
            },
          );
          setBendEval(evalResult);
          await persistScoredDrillAttempt({
            tab: "bend",
            drillId: evalResult.plan.drillId,
            drillSettings: { ...bendConfig },
            tempo: 90,
            summary: evalResult.scoring,
          });
        } else if (tab === "vibrato") {
          const evalResult = evaluateVibratoDrill(
            attemptId,
            vibratoConfig,
            analyzed.result,
            {
              deviceInputLatencyMs: latencyToApply,
              scoringConfig,
            },
          );
          setVibratoEval(evalResult);
          await persistScoredDrillAttempt({
            tab: "vibrato",
            drillId: evalResult.plan.drillId,
            drillSettings: { ...vibratoConfig },
            tempo: 80,
            summary: evalResult.scoring,
          });
        } else if (tab === "legato") {
          const evalResult = evaluateLegatoDrill(
            attemptId,
            legatoConfig,
            analyzed.result,
            {
              deviceInputLatencyMs: latencyToApply,
              scoringConfig,
            },
          );
          setLegatoEval(evalResult);
          await persistScoredDrillAttempt({
            tab: "legato",
            drillId: evalResult.plan.drillId,
            drillSettings: { ...legatoConfig },
            tempo: legatoConfig.bpm,
            summary: evalResult.scoring,
          });
        } else {
          const evalResult = evaluateTimingDrill(
            attemptId,
            timingConfig,
            analyzed.result,
            {
              deviceInputLatencyMs: latencyToApply,
              scoringConfig,
            },
          );
          setTimingEval(evalResult);
          await persistScoredDrillAttempt({
            tab: "timing",
            drillId: evalResult.plan.drillId,
            drillSettings: { ...timingConfig },
            tempo: timingConfig.bpm,
            summary: evalResult.scoring,
          });
        }
      } catch (err) {
        setDrillError(
          err instanceof Error ? err.message : "Failed to score drill take",
        );
      } finally {
        setBusy(false);
      }
    },
    [
      calibratedLatencyMs,
      noiseGateDb,
      bendConfig,
      vibratoConfig,
      legatoConfig,
      timingConfig,
      rhythmConfig,
      chordConfig,
      scoringConfig,
      persistScoredDrillAttempt,
    ],
  );

  // Reference pitch cue handler (LOV-269)
  const handlePlayReference = useCallback(async () => {
    setDrillError(null);
    if (activeTab === "bend") {
      const ok = await playReferencePitchCue({
        startMidi: bendPlan.startMidi,
        targetMidi: bendPlan.targetMidi,
        durationSec: 0.9,
      });
      setReferenceStatus(
        ok
          ? `Played ${bendPlan.startNoteName} → ${bendPlan.targetNoteName} reference`
          : `Reference target: ${bendPlan.startNoteName} → ${bendPlan.targetNoteName}`,
      );
    } else if (activeTab === "vibrato") {
      const ok = await playReferencePitchCue({
        startMidi: vibratoPlan.targetMidi,
        durationSec: 1.0,
      });
      setReferenceStatus(
        ok
          ? `Played ${vibratoPlan.targetNoteName} reference tone`
          : `Reference target: ${vibratoPlan.targetNoteName}`,
      );
    }
  }, [activeTab, bendPlan, vibratoPlan]);

  // Live DI recording toggle for any drill
  const handleToggleLiveRecord = useCallback(async () => {
    setDrillError(null);
    const di = getDryDiInputManager();
    if (!isRecordingLive) {
      if (!di.isArmed()) {
        setDrillError(
          "Arm your USB dry-DI interface in Audio & Settings first, or use a fixture / WAV upload below.",
        );
        return;
      }
      if (
        (activeTab === "bend" && bendConfig.playReferenceBeforeTake) ||
        (activeTab === "vibrato" && vibratoConfig.playReferenceBeforeTake)
      ) {
        await handlePlayReference();
      }
      di.startTakeRecording(0);
      setIsRecordingLive(true);
      return;
    }

    const totalLatencyMs =
      (activeDeviceProfile?.inputLatencyMs ?? 0) +
      (activeDeviceProfile?.outputLatencyMs ?? 0);
    const take = di.stopTakeRecording(totalLatencyMs);
    setIsRecordingLive(false);
    // Samples are already aligned by stopTakeRecording -> pass 0 extra latency so we don't double-subtract
    await scoreSamplesForTab(activeTab, take.alignedSamples, take.sampleRate, 0);
  }, [
    isRecordingLive,
    activeTab,
    bendConfig.playReferenceBeforeTake,
    vibratoConfig.playReferenceBeforeTake,
    handlePlayReference,
    activeDeviceProfile,
    scoreSamplesForTab,
  ]);

  // Sync M3 metronome engine for Legato & Timing drills
  const handleToggleDrillMetronome = useCallback(async () => {
    const engine = getStudioMetronomeEngine();
    if (metronomeEnabled) {
      engine.stop();
      setMetronomeEnabled(false);
      return;
    }
    if (activeTab === "timing") {
      setBpm(timingConfig.bpm);
      setSubdivision(timingConfig.groove);
      setGapClickEnabled(timingConfig.gapClickEnabled);
      setGapPlayBars(timingConfig.gapPlayBars);
      setGapMuteBars(timingConfig.gapMuteBars);
      engine.setConfig({
        bpm: timingConfig.bpm,
        subdivision: timingConfig.groove,
        gapClickEnabled: timingConfig.gapClickEnabled,
        gapPlayBars: timingConfig.gapPlayBars,
        gapMuteBars: timingConfig.gapMuteBars,
      });
    } else if (activeTab === "legato") {
      setBpm(legatoConfig.bpm);
      setSubdivision(legatoConfig.subdivision);
      setGapClickEnabled(false);
      engine.setConfig({
        bpm: legatoConfig.bpm,
        subdivision: legatoConfig.subdivision,
        gapClickEnabled: false,
      });
    }
    await engine.start();
    setMetronomeEnabled(true);
  }, [
    metronomeEnabled,
    activeTab,
    timingConfig,
    legatoConfig,
    setBpm,
    setSubdivision,
    setGapClickEnabled,
    setGapPlayBars,
    setGapMuteBars,
    setMetronomeEnabled,
  ]);

  // WAV upload for active drill
  const handleWavUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeWavPcm(bytes);
      const mono = decoded.channels[0];
      if (!mono) throw new Error("WAV file contains no audio channels");
      await scoreSamplesForTab(activeTab, mono, decoded.sampleRate);
    } catch (err) {
      setDrillError(
        err instanceof Error ? err.message : "Could not decode uploaded WAV",
      );
    } finally {
      e.target.value = "";
    }
  };

  // Accessible keyboard arrow navigation for the tablist (per Modern Web Guidance tabs guide)
  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % DRILL_TABS.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + DRILL_TABS.length) % DRILL_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = DRILL_TABS.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const targetTab = DRILL_TABS[nextIdx]!;
      setActiveTab(targetTab.id);
      tabButtonRefs.current[targetTab.id]?.focus();
    }
  };

  // Build fretboard markers & error overlays for active tab
  const activeFretboardConfig = useMemo(() => {
    if (activeTab === "bend") {
      const zone = FRET_ZONES[bendConfig.fretZone];
      const activeNotes: FretboardNoteMarker[] = [
        {
          id: "bend-start",
          string: bendPlan.config.string,
          fret: bendPlan.config.fret,
          midiPitch: bendPlan.startMidi,
          leftFinger: 3,
          techniques: ["bend"],
          bendSemitones: bendPlan.config.targetSemitones,
          fingeringSource: "visible",
          confidence: 1,
        },
      ];
      const upcomingNotes: FretboardNoteMarker[] = [
        {
          id: "bend-target-ref",
          string: bendPlan.config.string,
          fret: Math.min(24, bendPlan.config.fret + bendPlan.config.targetSemitones),
          midiPitch: bendPlan.targetMidi,
          label: bendPlan.targetNoteName,
          fingeringSource: "visible",
          confidence: 1,
        },
      ];
      const noteErrorOverlay: FretboardNoteErrorMarker[] = bendEval
        ? bendEval.scoring.evaluatedNotes.map((ev) => ({
            string: ev.string,
            fret: ev.fret,
            status: ev.status,
            centsError: ev.noteResult.cents_error,
            timingOffsetMs: ev.noteResult.onset_offset_ms,
          }))
        : [];
      return {
        title: `Bend Target Zone — ${zone.label}`,
        subtitle: `Fret ${bendPlan.config.fret} (${bendPlan.startNoteName}) → bend to ${bendPlan.targetNoteName} (${bendPlan.intervalLabel})`,
        startFret: Math.max(0, zone.minFret - 2),
        endFret: Math.min(24, zone.maxFret + 4),
        activeNotes,
        upcomingNotes,
        noteErrorOverlay,
      };
    }

    if (activeTab === "vibrato") {
      const activeNotes: FretboardNoteMarker[] = [
        {
          id: "vibrato-target",
          string: vibratoPlan.config.string,
          fret: vibratoPlan.config.fret,
          midiPitch: vibratoPlan.targetMidi,
          leftFinger: 3,
          techniques: ["vibrato"],
          fingeringSource: "visible",
          confidence: 1,
        },
      ];
      const noteErrorOverlay: FretboardNoteErrorMarker[] = vibratoEval
        ? vibratoEval.scoring.evaluatedNotes.map((ev) => ({
            string: ev.string,
            fret: ev.fret,
            status: ev.status,
            centsError: ev.noteResult.cents_error,
            timingOffsetMs: ev.noteResult.onset_offset_ms,
          }))
        : [];
      return {
        title: `Vibrato Target — ${vibratoPlan.targetNoteName}`,
        subtitle: `Sustain String ${vibratoPlan.config.string}, Fret ${vibratoPlan.config.fret} · ${vibratoConfig.targetRateMinHz}–${vibratoConfig.targetRateMaxHz} Hz singing zone`,
        startFret: Math.max(0, vibratoPlan.config.fret - 4),
        endFret: Math.min(24, vibratoPlan.config.fret + 5),
        activeNotes,
        upcomingNotes: [],
        noteErrorOverlay,
      };
    }

    if (activeTab === "legato") {
      const activeNotes: FretboardNoteMarker[] = legatoPlan.steps.map(
        (st, idx) => ({
          id: `legato-step-${idx}`,
          string: st.string,
          fret: st.fret,
          leftFinger: st.leftFinger,
          techniques:
            st.articulation === "hammer_on"
              ? ["hammer_on"]
              : st.articulation === "pull_off"
                ? ["pull_off"]
                : [],
          fingeringSource: "visible",
          confidence: 1,
        }),
      );
      const noteErrorOverlay: FretboardNoteErrorMarker[] = legatoEval
        ? legatoEval.scoring.evaluatedNotes.map((ev) => ({
            string: ev.string,
            fret: ev.fret,
            status: ev.status,
            centsError: ev.noteResult.cents_error,
            timingOffsetMs: ev.noteResult.onset_offset_ms,
          }))
        : [];
      const minF = Math.min(...legatoPlan.steps.map((s) => s.fret));
      const maxF = Math.max(...legatoPlan.steps.map((s) => s.fret));
      return {
        title: `Legato Run — ${legatoPlan.label}`,
        subtitle: `${legatoConfig.bpm} BPM ${legatoConfig.subdivision}s · Target IOI ${legatoPlan.expectedIoiMs} ms`,
        startFret: Math.max(0, minF - 2),
        endFret: Math.min(24, maxF + 3),
        activeNotes: activeNotes.slice(0, 1),
        upcomingNotes: activeNotes.slice(1),
        noteErrorOverlay,
      };
    }

    if (activeTab === "rhythm") {
      const f = rhythmPlan.config.fretPosition;
      const activeNotes: FretboardNoteMarker[] = [
        { id: "rf-4", string: 4, fret: f, leftFinger: 1, fingeringSource: "visible", confidence: 1 },
        { id: "rf-3", string: 3, fret: f, leftFinger: 1, fingeringSource: "visible", confidence: 1 },
        { id: "rf-2", string: 2, fret: f + 1, leftFinger: 2, fingeringSource: "visible", confidence: 1 },
        { id: "rf-1", string: 1, fret: f, leftFinger: 1, fingeringSource: "visible", confidence: 1 },
      ];
      return {
        title: `Funk Rhythm Chop Voicing — ${rhythmPlan.chordSymbol}`,
        subtitle: `${rhythmPlan.label} · ${rhythmPlan.config.bpm} BPM · ${rhythmPlan.slots.length} 16th slots`,
        startFret: Math.max(0, f - 2),
        endFret: Math.min(24, f + 5),
        activeNotes,
        upcomingNotes: [],
        noteErrorOverlay: [],
      };
    }

    if (activeTab === "chord_vocabulary") {
      const safeIdx = Math.max(
        0,
        Math.min(chordPlan.steps.length - 1, selectedChordStepIdx),
      );
      const step = chordPlan.steps[safeIdx] ?? chordPlan.steps[0];
      const hideShape =
        chordConfig.mode === "sight_playing" && !sightRevealVoicing && !chordEval;
      const activeNotes: FretboardNoteMarker[] =
        step && !hideShape
          ? step.voicing.tones.map((t, idx) => ({
              id: `${step.id}-t-${idx}`,
              string: t.string,
              fret: t.fret,
              midiPitch: t.midiPitch,
              leftFinger: t.leftFinger,
              label: t.degreeLabel,
              fingeringSource: "visible",
              confidence: 1,
            }))
          : [];
      const minF =
        step && step.voicing.tones.length > 0
          ? Math.min(...step.voicing.tones.map((t) => t.fret))
          : 0;
      const maxF =
        step && step.voicing.tones.length > 0
          ? Math.max(...step.voicing.tones.map((t) => t.fret))
          : 15;
      return {
        title: step
          ? `Fusion Voicing — ${step.voicing.symbol} (${step.voicing.positionLabel})`
          : "Fusion Chord Vocabulary",
        subtitle: hideShape
          ? `Sight-Playing Mode: find ${step?.voicing.symbol ?? "voicing"} in ${step?.voicing.positionLabel ?? "zone"} (click Reveal Shape to peek)`
          : `${step?.voicing.category ?? "fusion"} voicing · clean DI polyphonic detection enabled`,
        startFret: Math.max(0, minF - 2),
        endFret: Math.min(24, maxF + 3),
        activeNotes,
        upcomingNotes: [],
        noteErrorOverlay: [],
      };
    }

    // Timing & Groove
    const uniquePositions = new Map<string, FretboardNoteMarker>();
    for (const exp of timingPlan.expectedNotes) {
      const key = `${exp.string}-${exp.fret}`;
      if (!uniquePositions.has(key)) {
        uniquePositions.set(key, {
          id: exp.id,
          string: exp.string,
          fret: exp.fret,
          midiPitch: exp.midiPitch,
          fingeringSource: "visible",
          confidence: 1,
        });
      }
    }
    const noteErrorOverlay: FretboardNoteErrorMarker[] = timingEval
      ? timingEval.scoring.evaluatedNotes.slice(0, 10).map((ev) => ({
          string: ev.string,
          fret: ev.fret,
          status: ev.status,
          centsError: null,
          timingOffsetMs: ev.noteResult.onset_offset_ms,
        }))
      : [];
    return {
      title: `Funk Pocket Positions — ${timingPlan.label}`,
      subtitle: `${timingConfig.bpm} BPM · ${timingConfig.bars} bar${timingConfig.bars > 1 ? "s" : ""} · ${timingPlan.expectedNotes.length} grid onsets${timingConfig.gapClickEnabled ? ` · Gap-Click (${timingConfig.gapPlayBars} on / ${timingConfig.gapMuteBars} mute)` : ""}`,
      startFret: 3,
      endFret: 12,
      activeNotes: Array.from(uniquePositions.values()),
      upcomingNotes: [],
      noteErrorOverlay,
    };
  }, [
    activeTab,
    bendConfig,
    bendPlan,
    bendEval,
    vibratoConfig,
    vibratoPlan,
    vibratoEval,
    legatoConfig,
    legatoPlan,
    legatoEval,
    timingConfig,
    timingPlan,
    timingEval,
    rhythmPlan,
    chordConfig.mode,
    chordPlan,
    chordEval,
    selectedChordStepIdx,
    sightRevealVoicing,
  ]);

  const livePitchOverlay = useMemo(
    () => ({
      midiFloat: liveMidiFloat,
      noteName: livePitchNoteName,
      centsDeviation: liveCentsDeviation,
      confidence: livePitchConfidence,
      gated: liveGated,
      isOnset: Date.now() - lastOnsetPulseAt < 180,
    }),
    [
      liveMidiFloat,
      livePitchNoteName,
      liveCentsDeviation,
      livePitchConfidence,
      liveGated,
      lastOnsetPulseAt,
    ],
  );

  return (
    <section
      data-testid="technique-drills-studio"
      className="flex flex-col gap-5 rounded-xl p-5"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Top Header + Tunable Scoring Thresholds Trigger */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="m-0 text-base font-semibold tracking-tight">
            Interactive Technique Drills &amp; Objective Scoring
          </h2>
          <p
            className="m-0 mt-0.5 text-xs"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Accuracy separated from feel · Low-confidence detections marked
            neutrally · Device latency ({calibratedLatencyMs.toFixed(1)} ms)
            applied to every take
          </p>
        </div>

        <button
          type="button"
          data-testid="toggle-scoring-thresholds-btn"
          aria-expanded={showThresholds}
          onClick={() => setShowThresholds((v) => !v)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
          style={{
            backgroundColor: showThresholds
              ? "var(--studio-surface-hover)"
              : "var(--studio-rail)",
            border: "1px solid var(--studio-border-strong)",
            color: "var(--studio-ink)",
          }}
        >
          <SlidersHorizontal aria-hidden="true" className="h-3.5 w-3.5" />
          <span>Scoring Thresholds</span>
        </button>
      </div>

      {/* Configurable ScoringConfig panel (LOV-271) */}
      {showThresholds ? (
        <div
          data-testid="scoring-thresholds-panel"
          className="grid gap-3 rounded-lg p-3.5 sm:grid-cols-2 lg:grid-cols-5"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-pitch-tol"
              className="text-[11px]"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Pitch Window (±¢)
            </label>
            <input
              id="cfg-pitch-tol"
              data-testid="cfg-pitch-tol"
              type="number"
              min={5}
              max={60}
              value={scoringConfig.pitchToleranceCents}
              onChange={(e) =>
                setScoringConfig((c) =>
                  resolveScoringConfig({
                    ...c,
                    pitchToleranceCents: Number(e.target.value) || 20,
                  }),
                )
              }
              className="h-8 rounded-md px-2 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-bend-tol"
              className="text-[11px]"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Bend Peak Target (≤¢)
            </label>
            <input
              id="cfg-bend-tol"
              data-testid="cfg-bend-tol"
              type="number"
              min={3}
              max={40}
              value={scoringConfig.bendPeakToleranceCents}
              onChange={(e) =>
                setScoringConfig((c) =>
                  resolveScoringConfig({
                    ...c,
                    bendPeakToleranceCents: Number(e.target.value) || 10,
                  }),
                )
              }
              className="h-8 rounded-md px-2 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-timing-tol"
              className="text-[11px]"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Timing Pocket (±ms)
            </label>
            <input
              id="cfg-timing-tol"
              data-testid="cfg-timing-tol"
              type="number"
              min={5}
              max={50}
              value={scoringConfig.timingToleranceMs}
              onChange={(e) =>
                setScoringConfig((c) =>
                  resolveScoringConfig({
                    ...c,
                    timingToleranceMs: Number(e.target.value) || 15,
                  }),
                )
              }
              className="h-8 rounded-md px-2 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-vib-min"
              className="text-[11px]"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Vibrato Zone (Hz)
            </label>
            <div className="flex items-center gap-1 font-mono text-xs">
              <input
                id="cfg-vib-min"
                aria-label="Minimum vibrato Hz"
                type="number"
                step={0.5}
                min={2.5}
                max={7}
                value={scoringConfig.vibratoMinRateHz}
                onChange={(e) =>
                  setScoringConfig((c) =>
                    resolveScoringConfig({
                      ...c,
                      vibratoMinRateHz: Number(e.target.value) || 4,
                    }),
                  )
                }
                className="h-8 w-14 rounded-md px-1.5"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
              <span>–</span>
              <input
                aria-label="Maximum vibrato Hz"
                type="number"
                step={0.5}
                min={4}
                max={10}
                value={scoringConfig.vibratoMaxRateHz}
                onChange={(e) =>
                  setScoringConfig((c) =>
                    resolveScoringConfig({
                      ...c,
                      vibratoMaxRateHz: Number(e.target.value) || 7,
                    }),
                  )
                }
                className="h-8 w-14 rounded-md px-1.5"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="cfg-min-conf"
              className="text-[11px]"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Min Confidence (0–1)
            </label>
            <input
              id="cfg-min-conf"
              type="number"
              step={0.02}
              min={0.3}
              max={0.95}
              value={scoringConfig.minConfidenceThreshold}
              onChange={(e) =>
                setScoringConfig((c) =>
                  resolveScoringConfig({
                    ...c,
                    minConfidenceThreshold: Number(e.target.value) || 0.68,
                  }),
                )
              }
              className="h-8 rounded-md px-2 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
          </div>
        </div>
      ) : null}

      {/* Accessible Single-Row Tablist (Modern Web Guidance: ARIA tablist + non-color underline) */}
      <div
        role="tablist"
        aria-label="Technique drills"
        className="flex flex-nowrap gap-1 overflow-x-auto border-b pb-1"
        style={{ borderColor: "var(--studio-border)" }}
      >
        {DRILL_TABS.map((tab, idx) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabButtonRefs.current[tab.id] = el;
              }}
              id={`drill-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              data-testid={`drill-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              className="studio-tab inline-flex shrink-0 items-center gap-2 rounded-t-lg px-3.5 py-2.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor: selected
                  ? "var(--studio-rail)"
                  : "transparent",
                color: selected
                  ? "var(--studio-ink)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              <Icon
                aria-hidden="true"
                className="h-3.5 w-3.5"
                style={{
                  color: selected
                    ? "var(--studio-primary-text)"
                    : "var(--studio-ink-muted)",
                }}
              />
              <span>{tab.label}</span>
              <span
                className="hidden rounded px-1.5 py-0.5 font-mono text-[10px] sm:inline"
                style={{
                  backgroundColor: "var(--studio-well)",
                  color: "var(--studio-accent)",
                }}
              >
                {tab.target}
              </span>
            </button>
          );
        })}
      </div>

      {drillError ? (
        <div
          role="alert"
          className="rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "oklch(0.22 0.08 25)",
            border: "1px solid var(--studio-danger)",
          }}
        >
          {drillError}
        </div>
      ) : null}

      {/* ==================================================================== */}
      {/* TAB 1: BEND INTONATION DRILL (LOV-269)                               */}
      {/* ==================================================================== */}
      {activeTab === "bend" ? (
        <div
          role="tabpanel"
          aria-labelledby="drill-tab-bend"
          data-testid="drill-panel-bend"
          className="flex flex-col gap-4"
        >
          {/* Bend Controls */}
          <div
            className="flex flex-wrap items-end gap-3 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-col gap-1">
              <label
                htmlFor="bend-interval-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Target Bend Interval
              </label>
              <select
                id="bend-interval-select"
                data-testid="bend-interval-select"
                value={bendConfig.targetSemitones}
                onChange={(e) =>
                  setBendConfig((c) => ({
                    ...c,
                    targetSemitones: Number(e.target.value) as BendIntervalSemitones,
                  }))
                }
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value={1}>½ Step (+1 semitone / +100¢)</option>
                <option value={2}>Whole Step (+2 semitones / +200¢)</option>
                <option value={3}>1½ Steps (+3 semitones / +300¢)</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="bend-zone-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Fret Zone
              </label>
              <select
                id="bend-zone-select"
                data-testid="bend-zone-select"
                value={bendConfig.fretZone}
                onChange={(e) => {
                  const zone = e.target.value as FretZoneId;
                  setBendConfig((c) => ({
                    ...c,
                    fretZone: zone,
                    fret: FRET_ZONES[zone].defaultFret,
                  }));
                }}
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                {(Object.keys(FRET_ZONES) as FretZoneId[]).map((z) => (
                  <option key={z} value={z}>
                    {FRET_ZONES[z].label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="bend-string-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                String &amp; Fret
              </label>
              <div className="flex items-center gap-1.5">
                <select
                  id="bend-string-select"
                  data-testid="bend-string-select"
                  value={bendConfig.string}
                  onChange={(e) =>
                    setBendConfig((c) => ({
                      ...c,
                      string: Number(e.target.value) as 1 | 2 | 3,
                    }))
                  }
                  className="h-8 rounded-md px-2 font-mono text-xs"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink)",
                  }}
                >
                  <option value={1}>S1 (e)</option>
                  <option value={2}>S2 (B)</option>
                  <option value={3}>S3 (G)</option>
                </select>
                <input
                  aria-label="Bend starting fret"
                  data-testid="bend-fret-input"
                  type="number"
                  min={FRET_ZONES[bendConfig.fretZone].minFret}
                  max={FRET_ZONES[bendConfig.fretZone].maxFret}
                  value={bendConfig.fret}
                  onChange={(e) =>
                    setBendConfig((c) => ({
                      ...c,
                      fret: Number(e.target.value) || FRET_ZONES[c.fretZone].defaultFret,
                    }))
                  }
                  className="h-8 w-16 rounded-md px-2 font-mono text-xs"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink)",
                  }}
                />
              </div>
            </div>

            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={bendConfig.requireRelease}
                onChange={(e) =>
                  setBendConfig((c) => ({
                    ...c,
                    requireRelease: e.target.checked,
                  }))
                }
              />
              <span>Score Release</span>
            </label>

            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={bendConfig.playReferenceBeforeTake}
                onChange={(e) =>
                  setBendConfig((c) => ({
                    ...c,
                    playReferenceBeforeTake: e.target.checked,
                  }))
                }
              />
              <span>Auto Reference</span>
            </label>
          </div>

          {/* Action Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="bend-play-reference-btn"
              onClick={() => void handlePlayReference()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <Volume2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>
                Reference Pitch ({bendPlan.startNoteName} →{" "}
                {bendPlan.targetNoteName})
              </span>
            </button>

            <button
              type="button"
              data-testid="bend-record-live-btn"
              disabled={busy}
              onClick={() => void handleToggleLiveRecord()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold"
              style={{
                backgroundColor: isRecordingLive
                  ? "var(--studio-danger)"
                  : "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              {isRecordingLive ? (
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <span>
                {isRecordingLive ? "Stop & Score DI" : "Record Live DI"}
              </span>
            </button>

            <button
              type="button"
              data-testid="bend-run-clean-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "bend",
                  synthesizeBendDrillTake(bendConfig, "clean", 44100),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <span>Run Clean Bend Fixture</span>
            </button>

            <button
              type="button"
              data-testid="bend-run-slow-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "bend",
                  synthesizeBendDrillTake(bendConfig, "slow_expressive", 44100),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <span>Slow Expressive</span>
            </button>

            <button
              type="button"
              data-testid="bend-run-flat-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "bend",
                  synthesizeBendDrillTake(bendConfig, "flat", 44100),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <span>Under-Bent (-24¢)</span>
            </button>

            <label
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Score WAV</span>
              <input
                type="file"
                accept=".wav,audio/wav"
                data-testid="bend-wav-upload"
                onChange={(e) => void handleWavUpload(e)}
                className="sr-only"
              />
            </label>

            {referenceStatus ? (
              <span
                role="status"
                aria-live="polite"
                data-testid="reference-pitch-status"
                className="font-mono text-[11px]"
                style={{ color: "var(--studio-accent)" }}
              >
                {referenceStatus}
              </span>
            ) : null}
          </div>

          {/* Live / Post-take Bend Pitch Trace Gauge */}
          <BendPitchGauge
            plan={bendPlan}
            toleranceCents={scoringConfig.bendPeakToleranceCents}
            liveSamples={liveBendTrace}
            liveCentsFromStart={liveBendCentsFromStart}
            evaluation={bendEval}
          />

          {/* Detailed Bend Diagnostics */}
          {bendEval ? (
            <div
              data-testid="bend-diagnostics-grid"
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
            >
              <div
                className="rounded-lg p-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Peak Cents Error (Target ≤{scoringConfig.bendPeakToleranceCents}¢)
                </div>
                <div
                  data-testid="bend-peak-cents-value"
                  className="mt-1 font-mono text-lg font-bold tabular-nums"
                  style={{
                    color: bendEval.withinTargetCents
                      ? "var(--studio-success)"
                      : "var(--studio-warning)",
                  }}
                >
                  {bendEval.peakCentsError !== null
                    ? `${bendEval.peakCentsError >= 0 ? "+" : ""}${bendEval.peakCentsError.toFixed(1)}¢`
                    : "—"}
                </div>
              </div>

              <div
                className="rounded-lg p-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Rise Speed &amp; Time
                </div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                  {bendEval.riseSpeedSemitonesPerSec !== null
                    ? `${bendEval.riseSpeedSemitonesPerSec} st/s (${bendEval.riseTimeMs} ms)`
                    : "—"}
                </div>
              </div>

              <div
                className="rounded-lg p-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Plateau Hold &amp; Stability
                </div>
                <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                  {bendEval.plateauDurationMs !== null
                    ? `${bendEval.plateauDurationMs} ms · ±${bendEval.plateauStabilityCents}¢`
                    : "—"}
                </div>
              </div>

              <div
                className="rounded-lg p-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Release Control
                </div>
                <div
                  data-testid="bend-release-score-value"
                  className="mt-1 font-mono text-sm font-semibold tabular-nums"
                >
                  {bendEval.hasRelease && bendEval.releaseControlScore !== null
                    ? `${bendEval.releaseControlScore}/100 (${bendEval.releaseReturnCentsError}¢)`
                    : "Hold Only"}
                </div>
              </div>
            </div>
          ) : null}

          {bendEval ? (
            <TakeSummaryCard
              title={`Bend Intonation — ${bendPlan.startNoteName} → ${bendPlan.targetNoteName} (${bendPlan.intervalLabel})`}
              subtitle={`Travel frames excluded: ${bendEval.travelFramesExcluded} · Hold frames measured: ${bendEval.plateauFramesCount}`}
              summary={bendEval.scoring}
              persistedAttemptId={lastPersistedIds.bend}
              saving={savingAttempt}
            />
          ) : null}
        </div>
      ) : null}

      {/* ==================================================================== */}
      {/* TAB 2: VIBRATO CONTROL DRILL (LOV-269)                               */}
      {/* ==================================================================== */}
      {activeTab === "vibrato" ? (
        <div
          role="tabpanel"
          aria-labelledby="drill-tab-vibrato"
          data-testid="drill-panel-vibrato"
          className="flex flex-col gap-4"
        >
          {/* Vibrato Controls */}
          <div
            className="flex flex-wrap items-end gap-3 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-col gap-1">
              <label
                htmlFor="vibrato-string-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Target String &amp; Fret ({vibratoPlan.targetNoteName})
              </label>
              <div className="flex items-center gap-1.5">
                <select
                  id="vibrato-string-select"
                  data-testid="vibrato-string-select"
                  value={vibratoConfig.string}
                  onChange={(e) =>
                    setVibratoConfig((c) => ({
                      ...c,
                      string: Number(e.target.value) as 1 | 2 | 3 | 4,
                    }))
                  }
                  className="h-8 rounded-md px-2 font-mono text-xs"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink)",
                  }}
                >
                  <option value={1}>S1 (e)</option>
                  <option value={2}>S2 (B)</option>
                  <option value={3}>S3 (G)</option>
                  <option value={4}>S4 (D)</option>
                </select>
                <input
                  aria-label="Vibrato target fret"
                  data-testid="vibrato-fret-input"
                  type="number"
                  min={1}
                  max={22}
                  value={vibratoConfig.fret}
                  onChange={(e) =>
                    setVibratoConfig((c) => ({
                      ...c,
                      fret: Number(e.target.value) || 10,
                    }))
                  }
                  className="h-8 w-16 rounded-md px-2 font-mono text-xs"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink)",
                  }}
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <span
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Rate Target Zone
              </span>
              <span
                className="inline-flex h-8 items-center rounded-md px-2.5 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-success)",
                }}
              >
                {vibratoConfig.targetRateMinHz}–{vibratoConfig.targetRateMaxHz} Hz
              </span>
            </div>

            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={vibratoConfig.playReferenceBeforeTake}
                onChange={(e) =>
                  setVibratoConfig((c) => ({
                    ...c,
                    playReferenceBeforeTake: e.target.checked,
                  }))
                }
              />
              <span>Auto Reference</span>
            </label>
          </div>

          {/* Action Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="vibrato-play-reference-btn"
              onClick={() => void handlePlayReference()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <Volume2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Reference Pitch ({vibratoPlan.targetNoteName})</span>
            </button>

            <button
              type="button"
              data-testid="vibrato-record-live-btn"
              disabled={busy}
              onClick={() => void handleToggleLiveRecord()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold"
              style={{
                backgroundColor: isRecordingLive
                  ? "var(--studio-danger)"
                  : "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              {isRecordingLive ? (
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <span>
                {isRecordingLive ? "Stop & Score DI" : "Record Live DI"}
              </span>
            </button>

            <button
              type="button"
              data-testid="vibrato-run-clean-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "vibrato",
                  synthesizeVibratoDrillTake(vibratoConfig, "clean", 44100),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <span>Run 5.4 Hz Singing Vibrato</span>
            </button>

            <button
              type="button"
              data-testid="vibrato-run-fast-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "vibrato",
                  synthesizeVibratoDrillTake(vibratoConfig, "too_fast", 44100),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <span>Nervous Fast (8.6 Hz)</span>
            </button>

            <label
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Score WAV</span>
              <input
                type="file"
                accept=".wav,audio/wav"
                data-testid="vibrato-wav-upload"
                onChange={(e) => void handleWavUpload(e)}
                className="sr-only"
              />
            </label>
          </div>

          <VibratoRibbon
            plan={vibratoPlan}
            liveSamples={liveVibratoTrace}
            evaluation={vibratoEval}
          />

          {vibratoEval ? (
            <TakeSummaryCard
              title={`Vibrato Control — ${vibratoPlan.targetNoteName}`}
              subtitle={
                vibratoEval.rateHz !== null
                  ? `Rate ${vibratoEval.rateHz} Hz · Width ${vibratoEval.widthCents}¢ p-p · Evenness ${vibratoEval.evenness}/100 · ${vibratoEval.cycleCount} cycles`
                  : "No periodic vibrato detected"
              }
              summary={vibratoEval.scoring}
              persistedAttemptId={lastPersistedIds.vibrato}
              saving={savingAttempt}
            />
          ) : null}
        </div>
      ) : null}

      {/* ==================================================================== */}
      {/* TAB 3: LEGATO EVENNESS DRILL (LOV-270)                               */}
      {/* ==================================================================== */}
      {activeTab === "legato" ? (
        <div
          role="tabpanel"
          aria-labelledby="drill-tab-legato"
          data-testid="drill-panel-legato"
          className="flex flex-col gap-4"
        >
          {/* Legato Controls */}
          <div
            className="flex flex-wrap items-end gap-3 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-col gap-1">
              <label
                htmlFor="legato-pattern-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Legato Pattern
              </label>
              <select
                id="legato-pattern-select"
                data-testid="legato-pattern-select"
                value={legatoConfig.pattern}
                onChange={(e) =>
                  setLegatoConfig((c) => ({
                    ...c,
                    pattern: e.target.value as LegatoPatternId,
                  }))
                }
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="dorian_3nps">3-NPS D Dorian Asc/Desc</option>
                <option value="hammer_triad">Ascending Hammer-On Roll</option>
                <option value="pull_cascade">Descending Pull-Off Cascade</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="legato-bpm-input"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Tempo (BPM)
              </label>
              <input
                id="legato-bpm-input"
                data-testid="legato-bpm-input"
                type="number"
                min={60}
                max={180}
                value={legatoConfig.bpm}
                onChange={(e) =>
                  setLegatoConfig((c) => ({
                    ...c,
                    bpm: Math.max(60, Math.min(180, Number(e.target.value) || 100)),
                  }))
                }
                className="h-8 w-20 rounded-md px-2 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="legato-sub-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Subdivision
              </label>
              <select
                id="legato-sub-select"
                data-testid="legato-sub-select"
                value={legatoConfig.subdivision}
                onChange={(e) =>
                  setLegatoConfig((c) => ({
                    ...c,
                    subdivision: e.target.value as LegatoSubdivision,
                  }))
                }
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="eighth">8th Notes</option>
                <option value="sixteenth">16th Notes</option>
                <option value="triplet">Triplets</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="legato-zone-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Fret Zone
              </label>
              <select
                id="legato-zone-select"
                value={legatoConfig.fretZone}
                onChange={(e) =>
                  setLegatoConfig((c) => ({
                    ...c,
                    fretZone: e.target.value as FretZoneId,
                  }))
                }
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                {(Object.keys(FRET_ZONES) as FretZoneId[]).map((z) => (
                  <option key={z} value={z}>
                    {FRET_ZONES[z].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Action Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="legato-metronome-btn"
              onClick={() => void handleToggleDrillMetronome()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium"
              style={{
                backgroundColor: metronomeEnabled
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-rail)",
                border: `1px solid ${
                  metronomeEnabled
                    ? "var(--studio-accent)"
                    : "var(--studio-border-strong)"
                }`,
                color: metronomeEnabled
                  ? "var(--studio-accent)"
                  : "var(--studio-ink)",
              }}
            >
              <Timer aria-hidden="true" className="h-3.5 w-3.5" />
              <span>
                {metronomeEnabled
                  ? "Stop Metronome"
                  : `Start Click (${legatoConfig.bpm} BPM)`}
              </span>
            </button>

            <button
              type="button"
              data-testid="legato-record-live-btn"
              disabled={busy}
              onClick={() => void handleToggleLiveRecord()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold"
              style={{
                backgroundColor: isRecordingLive
                  ? "var(--studio-danger)"
                  : "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              {isRecordingLive ? (
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <span>
                {isRecordingLive ? "Stop & Score DI" : "Record Live DI"}
              </span>
            </button>

            <button
              type="button"
              data-testid="legato-run-clean-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "legato",
                  synthesizeLegatoDrillTake(legatoConfig, "clean", 44100),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <span>Run Even Legato Fixture</span>
            </button>

            <button
              type="button"
              data-testid="legato-run-uneven-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "legato",
                  synthesizeLegatoDrillTake(legatoConfig, "uneven", 44100),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <span>Uneven / Weak H-O</span>
            </button>

            <label
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Score WAV</span>
              <input
                type="file"
                accept=".wav,audio/wav"
                data-testid="legato-wav-upload"
                onChange={(e) => void handleWavUpload(e)}
                className="sr-only"
              />
            </label>
          </div>

          {/* Legato IOI & Picked-vs-Hammered Amplitude Balance Diagnostics */}
          {legatoEval ? (
            <div
              data-testid="legato-diagnostics-panel"
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
            >
              <div
                className="rounded-lg p-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  IOI Evenness (Target {legatoEval.expectedIoiMs} ms)
                </div>
                <div
                  data-testid="legato-ioi-value"
                  className="mt-1 font-mono text-base font-bold tabular-nums"
                >
                  {legatoEval.meanIoiMs !== null
                    ? `${legatoEval.meanIoiMs} ms (SD ${legatoEval.ioiStdDevMs} ms)`
                    : "—"}
                </div>
                <div
                  className="mt-0.5 font-mono text-[10px]"
                  style={{ color: "var(--studio-accent)" }}
                >
                  Timing Evenness: {legatoEval.timingEvenness ?? "—"}/100
                </div>
              </div>

              <div
                className="rounded-lg p-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Picked vs H/P Amplitude Balance
                </div>
                <div
                  data-testid="legato-amp-balance-value"
                  className="mt-1 font-mono text-base font-bold tabular-nums"
                >
                  {legatoEval.pickedVsLegatoBalanceDb !== null
                    ? `${legatoEval.pickedVsLegatoBalanceDb >= 0 ? "+" : ""}${legatoEval.pickedVsLegatoBalanceDb} dB`
                    : "—"}
                </div>
                <div
                  className="mt-0.5 font-mono text-[10px]"
                  style={{ color: "var(--studio-ink-secondary)" }}
                >
                  Picked {legatoEval.pickedMeanDb ?? "—"} dB · H/P{" "}
                  {legatoEval.legatoMeanDb ?? "—"} dB
                </div>
              </div>

              <div
                className="rounded-lg p-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Articulation Split
                </div>
                <div className="mt-1 font-mono text-base font-bold tabular-nums">
                  {legatoEval.pickedCount} P · {legatoEval.hammerOnCount} HO ·{" "}
                  {legatoEval.pullOffCount} PO
                </div>
              </div>

              <div
                className="rounded-lg p-3"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Overall Legato Evenness
                </div>
                <div
                  data-testid="legato-overall-evenness"
                  className="mt-1 font-mono text-lg font-bold tabular-nums"
                  style={{ color: "var(--studio-success)" }}
                >
                  {legatoEval.overallEvenness !== null
                    ? `${legatoEval.overallEvenness}/100`
                    : "—"}
                </div>
              </div>
            </div>
          ) : null}

          {legatoEval ? (
            <TakeSummaryCard
              title={`Legato Evenness — ${legatoPlan.label}`}
              subtitle={`${legatoConfig.bpm} BPM ${legatoConfig.subdivision}s · Amp SD ${legatoEval.amplitudeStdDevDb ?? 0} dB`}
              summary={legatoEval.scoring}
              persistedAttemptId={lastPersistedIds.legato}
              saving={savingAttempt}
            />
          ) : null}
        </div>
      ) : null}

      {/* ==================================================================== */}
      {/* TAB 4: FUNK TIMING & GROOVE DRILL (LOV-270)                          */}
      {/* ==================================================================== */}
      {activeTab === "timing" ? (
        <div
          role="tabpanel"
          aria-labelledby="drill-tab-timing"
          data-testid="drill-panel-timing"
          className="flex flex-col gap-4"
        >
          {/* Timing & Groove Controls */}
          <div
            className="flex flex-wrap items-end gap-3 rounded-lg p-3.5"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-col gap-1">
              <label
                htmlFor="timing-groove-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Groove Subdivision
              </label>
              <select
                id="timing-groove-select"
                data-testid="timing-groove-select"
                value={timingConfig.groove}
                onChange={(e) =>
                  setTimingConfig((c) => ({
                    ...c,
                    groove: e.target.value as TimingGrooveId,
                  }))
                }
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="eighth">Straight 8ths</option>
                <option value="sixteenth">16th-Note Funk Pattern</option>
                <option value="triplet">8th-Note Triplets</option>
                <option value="shuffle">Shuffle (2:1 Swing)</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="timing-bpm-input"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Tempo (BPM)
              </label>
              <input
                id="timing-bpm-input"
                data-testid="timing-bpm-input"
                type="number"
                min={60}
                max={160}
                value={timingConfig.bpm}
                onChange={(e) =>
                  setTimingConfig((c) => ({
                    ...c,
                    bpm: Math.max(60, Math.min(160, Number(e.target.value) || 108)),
                  }))
                }
                className="h-8 w-20 rounded-md px-2 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="timing-bars-select"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Bars
              </label>
              <select
                id="timing-bars-select"
                data-testid="timing-bars-select"
                value={timingConfig.bars}
                onChange={(e) =>
                  setTimingConfig((c) => ({
                    ...c,
                    bars: Number(e.target.value) || 2,
                  }))
                }
                className="h-8 rounded-md px-2 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value={1}>1 Bar</option>
                <option value={2}>2 Bars</option>
                <option value={4}>4 Bars</option>
              </select>
            </div>

            <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                data-testid="timing-gap-click-checkbox"
                checked={timingConfig.gapClickEnabled}
                onChange={(e) =>
                  setTimingConfig((c) => ({
                    ...c,
                    gapClickEnabled: e.target.checked,
                  }))
                }
              />
              <span>
                Gap-Click ({timingConfig.gapPlayBars} on /{" "}
                {timingConfig.gapMuteBars} mute)
              </span>
            </label>
          </div>

          {/* Action Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="timing-metronome-btn"
              onClick={() => void handleToggleDrillMetronome()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium"
              style={{
                backgroundColor: metronomeEnabled
                  ? "var(--studio-accent-soft)"
                  : "var(--studio-rail)",
                border: `1px solid ${
                  metronomeEnabled
                    ? "var(--studio-accent)"
                    : "var(--studio-border-strong)"
                }`,
                color: metronomeEnabled
                  ? "var(--studio-accent)"
                  : "var(--studio-ink)",
              }}
            >
              <Timer aria-hidden="true" className="h-3.5 w-3.5" />
              <span>
                {metronomeEnabled
                  ? "Stop Metronome"
                  : `Start M3 Metronome (${timingConfig.bpm} BPM)`}
              </span>
            </button>

            <button
              type="button"
              data-testid="timing-record-live-btn"
              disabled={busy}
              onClick={() => void handleToggleLiveRecord()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold"
              style={{
                backgroundColor: isRecordingLive
                  ? "var(--studio-danger)"
                  : "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              {isRecordingLive ? (
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <span>
                {isRecordingLive ? "Stop & Score DI" : "Record Live DI"}
              </span>
            </button>

            <button
              type="button"
              data-testid="timing-run-pocket-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "timing",
                  synthesizeTimingDrillTake(timingConfig, "pocket", {
                    sampleRate: 44100,
                    simulatedInterfaceLatencyMs: calibratedLatencyMs,
                  }),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <span>Run Tight Pocket Fixture</span>
            </button>

            <button
              type="button"
              data-testid="timing-run-rushing-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "timing",
                  synthesizeTimingDrillTake(timingConfig, "rushing", {
                    sampleRate: 44100,
                    simulatedInterfaceLatencyMs: calibratedLatencyMs,
                  }),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <span>Rushing (-22 ms)</span>
            </button>

            <button
              type="button"
              data-testid="timing-run-dragging-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "timing",
                  synthesizeTimingDrillTake(timingConfig, "dragging", {
                    sampleRate: 44100,
                    simulatedInterfaceLatencyMs: calibratedLatencyMs,
                  }),
                  44100,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <span>Dragging (+24 ms)</span>
            </button>

            <label
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Score WAV</span>
              <input
                type="file"
                accept=".wav,audio/wav"
                data-testid="timing-wav-upload"
                onChange={(e) => void handleWavUpload(e)}
                className="sr-only"
              />
            </label>
          </div>

          {timingEval ? (
            <TimingOffsetHistogram
              evaluation={timingEval}
              toleranceMs={scoringConfig.timingToleranceMs}
            />
          ) : null}

          {timingEval ? (
            <TakeSummaryCard
              title={`Funk Timing & Groove — ${timingPlan.label}`}
              subtitle={`${timingConfig.bpm} BPM · ${timingConfig.bars} bars · Device latency -${timingEval.appliedLatencyMs.toFixed(1)} ms applied`}
              summary={timingEval.scoring}
              persistedAttemptId={lastPersistedIds.timing}
              saving={savingAttempt}
              compactTable
            />
          ) : null}
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* TAB 5: FUNK RHYTHM-GUITAR DRILL (M12 / LOV-289)                   */}
      {/* ================================================================= */}
      {activeTab === "rhythm" ? (
        <div
          id="drill-panel-rhythm"
          role="tabpanel"
          aria-labelledby="drill-tab-rhythm"
          data-testid="drill-panel-rhythm"
          className="flex flex-col gap-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="m-0 text-sm font-semibold">
                Funk Rhythm-Guitar Drill (16th Chops, Palm Mutes &amp; Ghost Chucks)
              </h3>
              <p
                className="m-0 text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Measures strum/chop timing offset, timing SD, muted-note consistency,
                and accent-vs-ghost separation using acoustic transient classification.
              </p>
            </div>
          </div>

          <div
            className="grid gap-3 rounded-lg p-3 sm:grid-cols-3"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Groove Pattern</span>
              <select
                data-testid="rhythm-pattern-select"
                value={rhythmConfig.pattern}
                onChange={(e) =>
                  setRhythmConfig((prev) => ({
                    ...prev,
                    pattern: e.target.value as FunkRhythmPatternId,
                  }))
                }
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="james_brown_16ths">James Brown 16th Chops &amp; Ghosts</option>
                <option value="nile_rodgers_chops">Session Syncopated Chops</option>
                <option value="palm_mute_pocket">Tight Palm-Mute 16th Pocket</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>
                Tempo ({rhythmConfig.bpm} BPM)
              </span>
              <input
                type="range"
                data-testid="rhythm-bpm-slider"
                min={70}
                max={135}
                step={2}
                value={rhythmConfig.bpm}
                onChange={(e) =>
                  setRhythmConfig((prev) => ({
                    ...prev,
                    bpm: Number(e.target.value),
                  }))
                }
                className="studio-range mt-1.5"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Bars</span>
              <select
                data-testid="rhythm-bars-select"
                value={rhythmConfig.bars}
                onChange={(e) =>
                  setRhythmConfig((prev) => ({
                    ...prev,
                    bars: Number(e.target.value),
                  }))
                }
                className="h-8 rounded-md px-2 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value={1}>1 Bar (16 slots)</option>
                <option value={2}>2 Bars (32 slots)</option>
              </select>
            </label>
          </div>

          {/* Visual 16th-note Chop / PM / Ghost Pattern Grid */}
          <div className="grid grid-cols-8 gap-1 sm:grid-cols-16">
            {rhythmPlan.slots.slice(0, 16).map((slot) => {
              const res = rhythmEval?.chopResults.find((c) => c.slotId === slot.id);
              const badgeColor =
                slot.kind === "chop"
                  ? "var(--studio-accent)"
                  : slot.kind === "palm_mute"
                    ? "var(--studio-primary-text)"
                    : "var(--studio-ink-muted)";
              return (
                <div
                  key={slot.id}
                  data-testid={`rhythm-slot-${slot.slotIndex}`}
                  className="flex flex-col items-center rounded p-1 font-mono text-[10px]"
                  style={{
                    backgroundColor:
                      res?.status === "hit"
                        ? "oklch(0.24 0.06 150)"
                        : res?.status === "wrong_muting"
                          ? "oklch(0.24 0.07 40)"
                          : "var(--studio-well)",
                    border: `1px solid ${
                      res?.status === "hit"
                        ? "var(--studio-success)"
                        : res?.status === "wrong_muting"
                          ? "var(--studio-warning)"
                          : "var(--studio-border)"
                    }`,
                  }}
                >
                  <span style={{ color: "var(--studio-ink-muted)" }}>
                    {slot.subLabel === "1" ? slot.beat : slot.subLabel}
                  </span>
                  <span className="font-bold" style={{ color: badgeColor }}>
                    {slot.kind === "chop" ? "CHOP" : slot.kind === "palm_mute" ? "PM" : "×"}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="rhythm-record-btn"
              disabled={busy}
              onClick={() => void handleToggleLiveRecord()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold disabled:opacity-50"
              style={{
                backgroundColor: isRecordingLive
                  ? "var(--studio-danger)"
                  : "var(--studio-primary)",
                color: isRecordingLive ? "#fff" : "var(--studio-primary-fg)",
              }}
            >
              {isRecordingLive ? (
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <span>{isRecordingLive ? "Stop & Score DI" : "Record DI Take"}</span>
            </button>

            <button
              type="button"
              data-testid="rhythm-run-clean-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "rhythm",
                  synthesizeFunkRhythmDrillTake(rhythmConfig, "clean", 44100),
                  44100,
                  0,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <span>Run Clean Funk Fixture</span>
            </button>

            <button
              type="button"
              data-testid="rhythm-run-unmuted-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "rhythm",
                  synthesizeFunkRhythmDrillTake(
                    rhythmConfig,
                    "unmuted_ghosts",
                    44100,
                  ),
                  44100,
                  0,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <span>Simulate Unmuted Ghosts</span>
            </button>

            <label
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Score WAV</span>
              <input
                type="file"
                accept=".wav,audio/wav"
                data-testid="rhythm-wav-upload"
                onChange={(e) => void handleWavUpload(e)}
                className="sr-only"
              />
            </label>
          </div>

          {rhythmEval ? (
            <div
              data-testid="rhythm-metrics-summary"
              className="grid gap-2.5 sm:grid-cols-4"
            >
              <div
                className="rounded-lg p-2.5 font-mono"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="text-[10px]" style={{ color: "var(--studio-ink-muted)" }}>
                  Chop Timing Bias
                </div>
                <div className="text-sm font-bold">
                  {rhythmEval.meanOffsetMs !== null
                    ? `${rhythmEval.meanOffsetMs >= 0 ? "+" : ""}${rhythmEval.meanOffsetMs} ms`
                    : "—"}
                </div>
              </div>
              <div
                className="rounded-lg p-2.5 font-mono"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="text-[10px]" style={{ color: "var(--studio-ink-muted)" }}>
                  Timing SD
                </div>
                <div className="text-sm font-bold">
                  {rhythmEval.timingSdMs !== null ? `${rhythmEval.timingSdMs} ms` : "—"}
                </div>
              </div>
              <div
                className="rounded-lg p-2.5 font-mono"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="text-[10px]" style={{ color: "var(--studio-ink-muted)" }}>
                  Muted-Note Consistency
                </div>
                <div
                  data-testid="rhythm-muted-consistency"
                  className="text-sm font-bold"
                  style={{ color: "var(--studio-accent)" }}
                >
                  {rhythmEval.mutedNoteConsistency}%
                </div>
              </div>
              <div
                className="rounded-lg p-2.5 font-mono"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="text-[10px]" style={{ color: "var(--studio-ink-muted)" }}>
                  Accent / Ghost Separation
                </div>
                <div className="text-sm font-bold">
                  {rhythmEval.accentVsGhostSeparationDb !== null
                    ? `${rhythmEval.accentVsGhostSeparationDb >= 0 ? "+" : ""}${rhythmEval.accentVsGhostSeparationDb} dB`
                    : "—"}
                </div>
              </div>
            </div>
          ) : null}

          {rhythmEval ? (
            <TakeSummaryCard
              title={`Funk Rhythm Guitar — ${rhythmPlan.label}`}
              subtitle={`${rhythmConfig.bpm} BPM · ${rhythmPlan.slots.length} chops/ghosts · Muted consistency ${rhythmEval.mutedNoteConsistency}%`}
              summary={rhythmEval.scoring}
              persistedAttemptId={lastPersistedIds.rhythm}
              saving={savingAttempt}
              compactTable
            />
          ) : null}
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* TAB 6: FUSION CHORD-VOCABULARY DRILL (M12 / LOV-289)              */}
      {/* ================================================================= */}
      {activeTab === "chord_vocabulary" ? (
        <div
          id="drill-panel-chord_vocabulary"
          role="tabpanel"
          aria-labelledby="drill-tab-chord_vocabulary"
          data-testid="drill-panel-chord_vocabulary"
          className="flex flex-col gap-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="m-0 text-sm font-semibold">
                Fusion Chord-Vocabulary Drill (Polyphonic Clean-DI Detection)
              </h3>
              <p
                className="m-0 text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Voicing recognition &amp; sight-playing for maj7#11, m9, 13, sus, and
                slash chords across fretboard positions. Strictly confidence-gated for
                clean DI guitar.
              </p>
            </div>
          </div>

          <div
            className="grid gap-3 rounded-lg p-3 sm:grid-cols-4"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Chord Family</span>
              <select
                data-testid="chord-category-select"
                value={chordConfig.category}
                onChange={(e) => {
                  setChordConfig((prev) => ({
                    ...prev,
                    category: e.target.value as FusionChordCategory,
                  }));
                  setSelectedChordStepIdx(0);
                }}
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="all">All 5 Fusion Families</option>
                <option value="maj7#11">maj7#11 (Lydian)</option>
                <option value="m9">m9 (Dorian/Fusion)</option>
                <option value="13">13 (Dominant)</option>
                <option value="sus">sus (7sus4 / 9sus4)</option>
                <option value="slash">Slash Chords (Fmaj7/G, G/A...)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Drill Mode</span>
              <select
                data-testid="chord-mode-select"
                value={chordConfig.mode}
                onChange={(e) => {
                  setChordConfig((prev) => ({
                    ...prev,
                    mode: e.target.value as ChordDrillMode,
                  }));
                  setSightRevealVoicing(false);
                }}
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="voicing_recognition">Voicing Recognition</option>
                <option value="sight_playing">Sight-Playing (Hide Shape)</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Fretboard Zone</span>
              <select
                data-testid="chord-zone-select"
                value={chordConfig.positionZone}
                onChange={(e) => {
                  setChordConfig((prev) => ({
                    ...prev,
                    positionZone: e.target.value as NeckPositionZone,
                  }));
                  setSelectedChordStepIdx(0);
                }}
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              >
                <option value="all">All Positions</option>
                <option value="low">Low (Frets 2–5)</option>
                <option value="mid">Mid (Frets 5–12)</option>
                <option value="high">High (Frets 10–15)</option>
              </select>
            </label>

            <div className="flex items-end">
              {chordConfig.mode === "sight_playing" ? (
                <button
                  type="button"
                  data-testid="chord-sight-reveal-btn"
                  onClick={() => setSightRevealVoicing((v) => !v)}
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border-strong)",
                    color: "var(--studio-accent)",
                  }}
                >
                  {sightRevealVoicing ? (
                    <>
                      <EyeOff aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Hide Voicing</span>
                    </>
                  ) : (
                    <>
                      <Eye aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Reveal Voicing</span>
                    </>
                  )}
                </button>
              ) : (
                <span
                  className="font-mono text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  {chordPlan.steps.length} target voicings · click any card to inspect
                </span>
              )}
            </div>
          </div>

          {/* Clickable Chord Progression Prompt Cards */}
          <div className="grid gap-2 sm:grid-cols-5">
            {chordPlan.steps.map((step, idx) => {
              const isSel = idx === selectedChordStepIdx;
              const stepRes = chordEval?.stepResults[idx];
              return (
                <button
                  key={step.id}
                  type="button"
                  data-testid={`chord-step-card-${idx}`}
                  onClick={() => setSelectedChordStepIdx(idx)}
                  className="flex flex-col items-start gap-1 rounded-lg p-2.5 text-left transition-colors"
                  style={{
                    backgroundColor: isSel
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-well)",
                    border: `1px solid ${
                      stepRes?.matched
                        ? "var(--studio-success)"
                        : stepRes?.gated
                          ? "var(--studio-warning)"
                          : isSel
                            ? "var(--studio-accent)"
                            : "var(--studio-border)"
                    }`,
                  }}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="font-mono text-sm font-bold">
                      {step.voicing.symbol}
                    </span>
                    <span
                      className="rounded px-1 text-[9px] uppercase"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        color: "var(--studio-ink-muted)",
                      }}
                    >
                      {step.voicing.category}
                    </span>
                  </div>
                  <span
                    className="font-mono text-[10px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    {step.voicing.positionLabel}
                  </span>
                  {stepRes ? (
                    <span
                      data-testid={`chord-step-result-${idx}`}
                      className="font-mono text-[10px] font-semibold"
                      style={{
                        color: stepRes.matched
                          ? "var(--studio-success)"
                          : stepRes.gated
                            ? "var(--studio-warning)"
                            : "var(--studio-danger)",
                      }}
                    >
                      {stepRes.matched
                        ? `✓ ${stepRes.detectedSymbol} (${Math.round(stepRes.confidence * 100)}%)`
                        : stepRes.gated
                          ? `Gated: ${stepRes.gateReason}`
                          : `Heard: ${stepRes.detectedSymbol ?? "—"}`}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="chord-record-btn"
              disabled={busy}
              onClick={() => void handleToggleLiveRecord()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold disabled:opacity-50"
              style={{
                backgroundColor: isRecordingLive
                  ? "var(--studio-danger)"
                  : "var(--studio-primary)",
                color: isRecordingLive ? "#fff" : "var(--studio-primary-fg)",
              }}
            >
              {isRecordingLive ? (
                <Square aria-hidden="true" className="h-3.5 w-3.5" />
              ) : (
                <Mic aria-hidden="true" className="h-3.5 w-3.5" />
              )}
              <span>{isRecordingLive ? "Stop & Score DI" : "Record Clean DI"}</span>
            </button>

            <button
              type="button"
              data-testid="chord-run-clean-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "chord_vocabulary",
                  synthesizeChordVocabularyDrillTake(chordConfig, "clean", 44100),
                  44100,
                  0,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <span>Run Clean DI Voicings</span>
            </button>

            <button
              type="button"
              data-testid="chord-run-distorted-btn"
              disabled={busy}
              onClick={() =>
                void scoreSamplesForTab(
                  "chord_vocabulary",
                  synthesizeChordVocabularyDrillTake(
                    chordConfig,
                    "distorted",
                    44100,
                  ),
                  44100,
                  0,
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-50"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <span>Test Distortion Gate</span>
            </button>

            <label
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <Upload aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Score WAV</span>
              <input
                type="file"
                accept=".wav,audio/wav"
                data-testid="chord-wav-upload"
                onChange={(e) => void handleWavUpload(e)}
                className="sr-only"
              />
            </label>
          </div>

          {chordEval ? (
            <TakeSummaryCard
              title={`Fusion Chord Vocabulary — ${chordPlan.label}`}
              subtitle={`${chordEval.matchedCount}/${chordPlan.steps.length} voicings matched · Mean chord-tone coverage ${chordEval.meanChordToneCoverage}%${chordEval.gatedCount > 0 ? ` · ${chordEval.gatedCount} confidence-gated` : ""}`}
              summary={chordEval.scoring}
              persistedAttemptId={lastPersistedIds.chord_vocabulary}
              saving={savingAttempt}
              compactTable
            />
          ) : null}
        </div>
      ) : null}

      {/* Synced Interactive Fretboard with Live DI Pitch & Note-Level Error Overlay */}
      <Fretboard
        title={activeFretboardConfig.title}
        subtitle={activeFretboardConfig.subtitle}
        tuning={STANDARD_GUITAR_TUNING}
        startFret={activeFretboardConfig.startFret}
        endFret={activeFretboardConfig.endFret}
        activeNotes={activeFretboardConfig.activeNotes}
        upcomingNotes={activeFretboardConfig.upcomingNotes}
        livePitchOverlay={livePitchOverlay}
        noteErrorOverlay={activeFretboardConfig.noteErrorOverlay}
        showNoteNames={activeTab === "bend" || activeTab === "vibrato"}
        compact
      />

      {/* Persisted Drill Attempt Log (SQLite) */}
      <div
        data-testid="drill-attempts-history"
        className="flex flex-col gap-2.5 rounded-xl p-4"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-xs font-semibold">
            Persisted Drill Attempts ({recentAttempts.length})
          </h3>
          <span
            className="font-mono text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            SQLite · PracticeSession + Attempt + NoteResult + AttemptScore +
            SkillSnapshot
          </span>
        </div>

        {recentAttempts.length === 0 ? (
          <p
            className="m-0 text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Complete any drill above to log note-level measurements and summary
            scores to SQLite.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left font-mono text-[11px] tabular-nums">
              <caption className="sr-only">
                Recent persisted technique drill attempts and scores
              </caption>
              <thead>
                <tr
                  style={{
                    borderBottom: "1px solid var(--studio-border)",
                    color: "var(--studio-ink-muted)",
                  }}
                >
                  <th scope="col" className="py-1.5 pr-3">
                    Drill
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Tempo
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Overall
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Key Metric
                  </th>
                  <th scope="col" className="py-1.5 pr-3">
                    Bias / SD
                  </th>
                  <th scope="col" className="py-1.5">
                    Notes
                  </th>
                </tr>
              </thead>
              <tbody>
                {recentAttempts.slice(0, 8).map((att) => {
                  const sc = att.score;
                  const keyMetric =
                    sc?.bend_accuracy !== null && sc?.bend_accuracy !== undefined
                      ? `Bend ${sc.bend_accuracy}/100`
                      : sc?.vibrato_score !== null &&
                          sc?.vibrato_score !== undefined
                        ? `Vib ${sc.vibrato_score}/100`
                        : sc?.legato_evenness !== null &&
                            sc?.legato_evenness !== undefined
                          ? `Legato ${sc.legato_evenness}/100`
                          : sc?.pitch_accuracy !== null &&
                              sc?.pitch_accuracy !== undefined
                            ? `Pitch ${sc.pitch_accuracy}%`
                            : "Timing";
                  const biasSd =
                    sc?.timing_offset_ms !== null &&
                    sc?.timing_offset_ms !== undefined
                      ? `${sc.timing_offset_ms >= 0 ? "+" : ""}${sc.timing_offset_ms}ms · SD ${sc.timing_sd_ms ?? 0}ms`
                      : "—";
                  return (
                    <tr
                      key={att.id}
                      data-testid={`persisted-drill-attempt-${att.id}`}
                      style={{ borderBottom: "1px solid var(--studio-border)" }}
                    >
                      <td className="py-1.5 pr-3 font-semibold">
                        {att.drill?.type?.toUpperCase() ?? "DRILL"} ·{" "}
                        {att.target_id}
                      </td>
                      <td className="py-1.5 pr-3">{att.tempo} BPM</td>
                      <td
                        className="py-1.5 pr-3 font-bold"
                        style={{ color: "var(--studio-primary-text)" }}
                      >
                        {sc ? `${Math.round(sc.overall)}/100` : "—"}
                      </td>
                      <td className="py-1.5 pr-3">{keyMetric}</td>
                      <td className="py-1.5 pr-3">{biasSd}</td>
                      <td className="py-1.5">{att.noteResults.length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Reference note helper text for screen readers when switching zones */}
      <span className="sr-only">
        Active target note {midiToNoteName(bendPlan.startMidi)}
      </span>
    </section>
  );
}
