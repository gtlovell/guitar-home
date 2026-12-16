"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  AudioWaveform,
  Compass,
  Dices,
  Ear,
  EyeOff,
  Gauge,
  History,
  Layers,
  Link2,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import {
  CHORDS_ONLY_HEATMAP_VISIBILITY,
  DEFAULT_BACKING_MIX,
  DEFAULT_HEATMAP_VISIBILITY,
  DEFAULT_TRAINING_RAMP_CONFIG,
  FRET_POSITION_BLOCKS,
  IMPROV_STYLE_LIST,
  PRESET_PROGRESSIONS,
  STANDARD_GUITAR_TUNING,
  buildBackingArrangement,
  buildCallResponseBackingArrangement,
  buildCallResponseHeatmap,
  buildCallResponsePlan,
  buildChordFretboardHeatmap,
  createTrainingModeState,
  decodeImprovShareParams,
  decodeWavPcm,
  encodeImprovShareParams,
  evaluateCallAndResponseTake,
  evaluateEarTrainingTake,
  evaluateTrainingModeTake,
  flattenProgressionTimeline,
  generateImprovPhrase,
  getCallResponsePhaseAtTime,
  getChordSpanAtTime,
  getLessonPlaybackSnapshot,
  normalizeTrainingRampConfig,
  resolveEarTrainingVisibility,
  synthesizeCallResponseDiTake,
  synthesizePhraseDiTake,
  type BackingChannel,
  type BackingChannelMix,
  type CallResponseEvaluation,
  type EarSpeedPreset,
  type EarTrainingEvaluation,
  type GeneratedPhrase,
  type HeatmapLayerVisibility,
  type ImprovStyleId,
  type Phrase,
  type Progression,
  type ProgressionRecord,
  type ReviewItem,
  type TrainingModeState,
  type TrainingRampConfig,
  type TrainingTakeEvaluation,
  type VisualFadeStage,
} from "@/core";
import {
  Fretboard,
  type FretboardHeatmapCell,
  type FretboardNoteErrorMarker,
  type FretboardNoteMarker,
} from "@/components/fretboard/Fretboard";
import { AlphaTabPlayer } from "@/components/lesson/AlphaTabPlayer";
import { getStudioBackingEngine } from "@/lib/audio/backing-engine";
import { ensureStudioAudioContextRunning } from "@/lib/audio/audio-context";
import { getDryDiInputManager } from "@/lib/audio/di-input";
import { analyzeDiTakeInWorker } from "@/lib/audio/take-analyzer-client";
import { useTransportStore } from "@/lib/transport/transport-store";
import { BackingMixerPanel } from "./BackingMixerPanel";
import { CallResponsePanel } from "./CallResponsePanel";
import { EarTrainingPanel } from "./EarTrainingPanel";
import { ProgressionEditorPanel } from "./ProgressionEditorPanel";
import { RiffBandPanel } from "./RiffBandPanel";
import { TrainingModePanel } from "./TrainingModePanel";

type ImprovStudioMode =
  | "explore"
  | "training"
  | "call-response"
  | "ear"
  | "riff-band";

const IMPROV_MODE_TABS: readonly {
  id: ImprovStudioMode;
  label: string;
  badge: string;
  icon: typeof Compass;
}[] = [
  { id: "explore", label: "Explore", badge: "Heatmap & Backing", icon: Compass },
  { id: "training", label: "Training Mode", badge: "Ramp & Fade", icon: Gauge },
  {
    id: "call-response",
    label: "Call & Response",
    badge: "IN & Landing",
    icon: AudioWaveform,
  },
  { id: "ear", label: "Ear Training", badge: "50/75/100% Blind", icon: Ear },
  { id: "riff-band", label: "Riff Band", badge: "Riff → Stems", icon: Layers },
] as const;

const STRING_OPTIONS = [
  { num: 1, label: "1 e" },
  { num: 2, label: "2 B" },
  { num: 3, label: "3 G" },
  { num: 4, label: "4 D" },
  { num: 5, label: "5 A" },
  { num: 6, label: "6 E" },
] as const;

interface HydratedProgressionApi extends ProgressionRecord {
  mix?: BackingChannelMix;
}

export function ImprovTrainerStudio() {
  // Progression library state (initialized immediately with 6 built-in presets, hydrated from SQLite)
  const [progressions, setProgressions] = useState<ProgressionRecord[]>(() => [
    ...PRESET_PROGRESSIONS,
  ]);
  const [selectedProgId, setSelectedProgId] = useState<string>(
    PRESET_PROGRESSIONS[0]!.id,
  );

  // Phrase generator configuration state
  const [style, setStyle] = useState<ImprovStyleId>("tight_funk");
  const [difficulty, setDifficulty] = useState<number>(3);
  const [tempoBpm, setTempoBpm] = useState<number>(PRESET_PROGRESSIONS[0]!.tempo);
  const [fretBlock, setFretBlock] = useState<{
    minFret: number;
    maxFret: number;
    label: string;
  }>({
    minFret: 7,
    maxFret: 12,
    label: "Frets 7–12",
  });
  const [allowedStrings, setAllowedStrings] = useState<number[]>([1, 2, 3, 4]);
  const [seed, setSeed] = useState<number>(4207);

  // Active phrase, SQLite history & favorites
  const [historyPhrases, setHistoryPhrases] = useState<Phrase[]>([]);
  const [historyOpen, setHistoryOpen] = useState<boolean>(false);
  const [historyFilter, setHistoryFilter] = useState<"all" | "favorites">("all");
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => new Set());
  const [savedPhraseIds, setSavedPhraseIds] = useState<Set<string>>(() => new Set());
  const [shareCopied, setShareCopied] = useState<boolean>(false);
  const [selectedChordSpanIdx, setSelectedChordSpanIdx] = useState<number | null>(
    null,
  );

  // Heatmap visibility toggles
  const [heatmapVis, setHeatmapVis] = useState<HeatmapLayerVisibility>({
    ...DEFAULT_HEATMAP_VISIBILITY,
  });

  // Backing instrument mix (independently mutable drums, bass, keys, guitar demo preview)
  const [backingMix, setBackingMix] = useState<BackingChannelMix>({
    drums: { ...DEFAULT_BACKING_MIX.drums },
    bass: { ...DEFAULT_BACKING_MIX.bass },
    keys: { ...DEFAULT_BACKING_MIX.keys },
    guitar: { ...DEFAULT_BACKING_MIX.guitar },
  });
  const [backingActive, setBackingActive] = useState<boolean>(false);

  // Global transport state
  const isPlaying = useTransportStore((s) => s.isPlaying);
  const currentTime = useTransportStore((s) => s.currentTime);
  const speed = useTransportStore((s) => s.speed);
  const loopEnabled = useTransportStore((s) => s.loopEnabled);
  const seekNonce = useTransportStore((s) => s.seekNonce);
  const liveMidiFloat = useTransportStore((s) => s.liveMidiFloat);
  const livePitchNoteName = useTransportStore((s) => s.livePitchNoteName);
  const liveCentsDeviation = useTransportStore((s) => s.liveCentsDeviation);
  const livePitchConfidence = useTransportStore((s) => s.livePitchConfidence);
  const liveGated = useTransportStore((s) => s.liveGated);
  const noiseGateDb = useTransportStore((s) => s.noiseGateDb);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);
  const calibratedLatencyMs = activeDeviceProfile?.inputLatencyMs ?? 0;

  // M10 Advanced Improv Studio Mode state
  const [studioMode, setStudioMode] = useState<ImprovStudioMode>("explore");

  const setPlaying = useTransportStore((s) => s.setPlaying);
  const seek = useTransportStore((s) => s.seek);
  const setSpeed = useTransportStore((s) => s.setSpeed);
  const setLoopEnabled = useTransportStore((s) => s.setLoopEnabled);
  const setLoopBounds = useTransportStore((s) => s.setLoopBounds);
  const setBpm = useTransportStore((s) => s.setBpm);
  const loadTrack = useTransportStore((s) => s.loadTrack);

  const activeProgression = useMemo(
    () =>
      progressions.find((p) => p.id === selectedProgId) ??
      progressions[0] ??
      PRESET_PROGRESSIONS[0]!,
    [progressions, selectedProgId],
  );

  // Recent fingerprints used by the rule-based generator for automatic anti-duplicate rejection
  const recentFingerprintsRef = useRef<string[]>([]);

  // Active generated phrase state
  const [activePhrase, setActivePhrase] = useState<GeneratedPhrase>(() =>
    generateImprovPhrase({
      progression: PRESET_PROGRESSIONS[0]!,
      style: "tight_funk",
      difficulty: 3,
      tempoBpm: PRESET_PROGRESSIONS[0]!.tempo,
      allowedStrings: [1, 2, 3, 4],
      fretBlock: { minFret: 7, maxFret: 12, label: "Frets 7–12" },
      seed: 4207,
    }),
  );

  // M10 LOV-280: Training Mode state (locked phrase, auto tempo ramp, visual fade)
  const [lockedPhrase, setLockedPhrase] = useState<GeneratedPhrase | null>(null);
  const [trainingState, setTrainingState] = useState<TrainingModeState>(() =>
    createTrainingModeState(
      {
        id: "phrase-initial",
        seed: 4207,
        tempoBpm: PRESET_PROGRESSIONS[0]!.tempo,
      },
      DEFAULT_TRAINING_RAMP_CONFIG,
    ),
  );
  const [trainingEval, setTrainingEval] =
    useState<TrainingTakeEvaluation | null>(null);
  const [trainingBusy, setTrainingBusy] = useState(false);
  const [trainingRecording, setTrainingRecording] = useState(false);
  const [trainingSavedId, setTrainingSavedId] = useState<string | null>(null);
  const [trainingError, setTrainingError] = useState<string | null>(null);

  // M10 LOV-281: Call & Response state
  const [crAutoCapture, setCrAutoCapture] = useState(false);
  const [crRecording, setCrRecording] = useState(false);
  const [crBusy, setCrBusy] = useState(false);
  const [crEval, setCrEval] = useState<CallResponseEvaluation | null>(null);
  const [crCycleCount, setCrCycleCount] = useState(0);
  const [crSavedId, setCrSavedId] = useState<string | null>(null);
  const [crError, setCrError] = useState<string | null>(null);
  const prevCrPhaseRef = useRef<"call" | "response">("call");

  // M10 LOV-282: Ear Training state
  const [earSpeed, setEarSpeed] = useState<EarSpeedPreset>(75);
  const [earStartingNoteOnly, setEarStartingNoteOnly] = useState(false);
  const [earPeeking, setEarPeeking] = useState(false);
  const [earRevealed, setEarRevealed] = useState(false);
  const [earPeeksUsed, setEarPeeksUsed] = useState(0);
  const [earRecording, setEarRecording] = useState(false);
  const [earBusy, setEarBusy] = useState(false);
  const [earEval, setEarEval] = useState<EarTrainingEvaluation | null>(null);
  const [earSavedReview, setEarSavedReview] = useState<ReviewItem | null>(null);
  const [earError, setEarError] = useState<string | null>(null);
  const [earHistory, setEarHistory] = useState<
    Array<{ matchPercent: number; blindSolve: boolean }>
  >([]);

  // Effective phrase used for playback/display (respects locked phrase in Training Mode)
  const displayPhrase =
    studioMode === "training" && lockedPhrase ? lockedPhrase : activePhrase;

  // Hydrate URL share params + SQLite progressions & phrase history on mount
  const hydratedUrlRef = useRef(false);
  useEffect(() => {
    let cancelled = false;

    async function hydrateFromSqlite() {
      let fetchedProgs: ProgressionRecord[] = [...PRESET_PROGRESSIONS];
      try {
        const res = await fetch("/api/progressions");
        if (res.ok) {
          const data = (await res.json()) as {
            progressions?: HydratedProgressionApi[];
          };
          if (data.progressions && data.progressions.length > 0) {
            fetchedProgs = data.progressions;
            if (!cancelled) {
              setProgressions(data.progressions);
            }
          }
        }
      } catch {
        // Keep built-in presets if offline
      }

      try {
        const phraseRes = await fetch("/api/phrases?limit=80");
        if (phraseRes.ok) {
          const data = (await phraseRes.json()) as { phrases?: Phrase[] };
          const list = data.phrases ?? [];
          if (!cancelled) {
            setHistoryPhrases(list);
            setFavoriteIds(new Set(list.filter((p) => p.favorite).map((p) => p.id)));
            setSavedPhraseIds(new Set(list.map((p) => p.id)));
            recentFingerprintsRef.current = list
              .slice(0, 24)
              .map((p) => p.fingerprint);
          }
        }
      } catch {
        // Ignore history hydrate failure
      }

      // Apply shareable URL seed/state params & optional M10 ?mode= deep-link if present
      if (!cancelled && !hydratedUrlRef.current && typeof window !== "undefined") {
        hydratedUrlRef.current = true;
        const rawParams = new URLSearchParams(window.location.search);
        const modeParam = rawParams.get("mode");
        if (
          modeParam === "training" ||
          modeParam === "call-response" ||
          modeParam === "ear" ||
          modeParam === "explore"
        ) {
          setStudioMode(modeParam);
        }
        const urlState = decodeImprovShareParams(window.location.search);
        if (Object.keys(urlState).length > 0) {
          const matchedProg =
            fetchedProgs.find((p) => p.id === urlState.progressionId) ??
            fetchedProgs[0]!;
          const nextStyle = urlState.style ?? style;
          const nextDiff = urlState.difficulty ?? difficulty;
          const nextBpm = urlState.tempoBpm ?? matchedProg.tempo;
          const nextMinFret = urlState.minFret ?? fretBlock.minFret;
          const nextMaxFret = urlState.maxFret ?? fretBlock.maxFret;
          const nextBlock = {
            minFret: nextMinFret,
            maxFret: nextMaxFret,
            label: `Frets ${nextMinFret}–${nextMaxFret}`,
          };
          const nextStrings = urlState.allowedStrings ?? allowedStrings;
          const nextSeed = urlState.seed ?? seed;

          setSelectedProgId(matchedProg.id);
          setStyle(nextStyle);
          setDifficulty(nextDiff);
          setTempoBpm(nextBpm);
          setFretBlock(nextBlock);
          setAllowedStrings(nextStrings);
          setSeed(nextSeed);

          const restored = generateImprovPhrase({
            progression: matchedProg,
            style: nextStyle,
            difficulty: nextDiff,
            tempoBpm: nextBpm,
            allowedStrings: nextStrings,
            fretBlock: nextBlock,
            seed: nextSeed,
          });
          setActivePhrase(restored);
        }
      }
    }

    void hydrateFromSqlite();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist a generated phrase into SQLite History
  const persistPhraseToSqlite = useCallback(
    async (phrase: GeneratedPhrase, favorite = false): Promise<Phrase | null> => {
      try {
        const res = await fetch("/api/phrases", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: phrase.id,
            progression_id: phrase.progressionId,
            style: phrase.style,
            difficulty: phrase.difficulty,
            position: `${phrase.positionLabel} · seed:${phrase.seed} · bpm:${phrase.tempoBpm} · s:${phrase.allowedStrings.join(",")}`,
            notes_json: phrase.notes.map((n) => ({ ...n })),
            fingerprint: phrase.fingerprint,
            favorite,
            created_at: phrase.createdAt,
          }),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { phrase: Phrase };
        const saved = data.phrase;
        setHistoryPhrases((prev) => [
          saved,
          ...prev.filter((item) => item.id !== saved.id),
        ]);
        setSavedPhraseIds((prev) => new Set(prev).add(saved.id));
        if (saved.favorite) {
          setFavoriteIds((prev) => new Set(prev).add(saved.id));
        }
        return saved;
      } catch {
        return null;
      }
    },
    [],
  );

  // Core generator trigger (either deterministic re-gen on setting change or fresh anti-duplicate roll)
  const regeneratePhrase = useCallback(
    (overrides?: {
      progression?: ProgressionRecord;
      style?: ImprovStyleId;
      difficulty?: number;
      tempoBpm?: number;
      allowedStrings?: number[];
      fretBlock?: { minFret: number; maxFret: number; label: string };
      seed?: number;
      persist?: boolean;
      useAntiDuplicate?: boolean;
    }) => {
      const targetProg = overrides?.progression ?? activeProgression;
      const targetStyle = overrides?.style ?? style;
      const targetDiff = overrides?.difficulty ?? difficulty;
      const targetBpm = overrides?.tempoBpm ?? tempoBpm;
      const targetStrings = overrides?.allowedStrings ?? allowedStrings;
      const targetBlock = overrides?.fretBlock ?? fretBlock;
      const targetSeed = overrides?.seed ?? seed;

      const generated = generateImprovPhrase({
        progression: targetProg,
        style: targetStyle,
        difficulty: targetDiff,
        tempoBpm: targetBpm,
        allowedStrings: targetStrings,
        fretBlock: targetBlock,
        seed: targetSeed,
        recentFingerprints: overrides?.useAntiDuplicate
          ? recentFingerprintsRef.current
          : [],
      });

      setActivePhrase(generated);
      setSeed(generated.seed);
      recentFingerprintsRef.current = [
        generated.fingerprint,
        ...recentFingerprintsRef.current,
      ].slice(0, 32);

      if (overrides?.persist) {
        void persistPhraseToSqlite(generated, false);
      }
      return generated;
    },
    [
      activeProgression,
      allowedStrings,
      difficulty,
      fretBlock,
      persistPhraseToSqlite,
      seed,
      style,
      tempoBpm,
    ],
  );

  const handleGenerateFreshPhrase = () => {
    const nextSeed = ((seed * 1664525 + 1013904223) >>> 0) % 999983 || 17;
    regeneratePhrase({
      seed: nextSeed,
      persist: true,
      useAntiDuplicate: true,
    });
  };

  // Progression timeline & backing arrangement (exact same Progression bars_json!)
  const timeline = useMemo(
    () => flattenProgressionTimeline(activeProgression, tempoBpm, 4),
    [activeProgression, tempoBpm],
  );

  // M10 LOV-281: Call-and-Response Plan & Lead-Muted Response Arrangement
  const callResponsePlan = useMemo(
    () =>
      buildCallResponsePlan({
        progression: activeProgression,
        phrase: displayPhrase,
        style,
        tempoBpm,
        beatsPerBar: 4,
      }),
    [activeProgression, displayPhrase, style, tempoBpm],
  );

  const callResponsePhase = useMemo(
    () => getCallResponsePhaseAtTime(callResponsePlan, currentTime),
    [callResponsePlan, currentTime],
  );

  // M10 LOV-282: Ear-Training strict visibility flags
  const earVisibility = useMemo(
    () =>
      resolveEarTrainingVisibility({
        startingNoteOnly: earStartingNoteOnly,
        isPeeking: earPeeking,
        isRevealed: earRevealed,
      }),
    [earStartingNoteOnly, earPeeking, earRevealed],
  );

  const backingArrangement = useMemo(() => {
    if (studioMode === "call-response") {
      return buildCallResponseBackingArrangement(callResponsePlan);
    }
    return buildBackingArrangement({
      progression: activeProgression,
      style,
      tempoBpm,
      phraseNotes: displayPhrase.lessonDocument.notes,
      beatsPerBar: 4,
    });
  }, [
    studioMode,
    callResponsePlan,
    activeProgression,
    style,
    tempoBpm,
    displayPhrase.lessonDocument.notes,
  ]);

  // Sync backing engine arrangement, mix, seek & play state cleanly
  useEffect(() => {
    const engine = getStudioBackingEngine();
    engine.setTransportReader(() => {
      const s = useTransportStore.getState();
      return {
        isPlaying: s.isPlaying,
        currentTime: s.currentTime,
        speed: s.speed,
        loopEnabled: s.loopEnabled,
        loopStart: s.loopStart,
        loopEnd: s.loopEnd,
      };
    });
    engine.setArrangement(backingArrangement);
  }, [backingArrangement]);

  useEffect(() => {
    getStudioBackingEngine().setMix(backingMix);
  }, [backingMix]);

  useEffect(() => {
    getStudioBackingEngine().notifySeek(useTransportStore.getState().currentTime);
  }, [seekNonce]);

  useEffect(() => {
    const engine = getStudioBackingEngine();
    if (backingActive && isPlaying) {
      void engine.start();
    } else {
      engine.stop();
    }
  }, [backingActive, isPlaying]);

  // Stop backing audio cleanly on unmount
  useEffect(() => {
    return () => {
      getStudioBackingEngine().stop();
    };
  }, []);

  // Determine active chord span from playhead (or clicked chord when paused)
  const playheadChordSpan = useMemo(
    () => getChordSpanAtTime(timeline, currentTime, true) ?? timeline.spans[0]!,
    [timeline, currentTime],
  );

  const activeChordSpan = useMemo(() => {
    if (!isPlaying && selectedChordSpanIdx !== null) {
      return timeline.spans[selectedChordSpanIdx] ?? playheadChordSpan;
    }
    return playheadChordSpan;
  }, [isPlaying, selectedChordSpanIdx, timeline.spans, playheadChordSpan]);

  // Clear manual chord click override once transport starts playing
  useEffect(() => {
    if (isPlaying) {
      setSelectedChordSpanIdx(null);
    }
  }, [isPlaying]);

  // Dynamic Chord-Tone Fretboard Heatmap updating on every chord change
  const effectiveHeatmapVisibility: HeatmapLayerVisibility = useMemo(() => {
    if (
      studioMode === "training" &&
      trainingState.visualFadeStage === "chords_only"
    ) {
      return CHORDS_ONLY_HEATMAP_VISIBILITY;
    }
    return heatmapVis;
  }, [studioMode, trainingState.visualFadeStage, heatmapVis]);

  const heatmapResult = useMemo(
    () =>
      buildChordFretboardHeatmap({
        chord: activeChordSpan.parsed,
        style,
        fretBlock,
        allowedStrings,
        tuning: STANDARD_GUITAR_TUNING,
        capo: 0,
        visibility: effectiveHeatmapVisibility,
      }),
    [
      activeChordSpan.parsed,
      style,
      fretBlock,
      allowedStrings,
      effectiveHeatmapVisibility,
    ],
  );

  // M10 LOV-281: Call-and-Response blue "IN" entry + green target landing heatmap
  const callResponseHeatmap = useMemo(() => {
    const lastCallMidi =
      callResponsePlan.callNotes.length > 0
        ? callResponsePlan.callNotes[callResponsePlan.callNotes.length - 1]!
            .midiPitch
        : null;
    return buildCallResponseHeatmap({
      chord: callResponsePhase.activeChordSpan.parsed,
      style,
      fretBlock: displayPhrase.fretBlock,
      allowedStrings: displayPhrase.allowedStrings,
      referenceMidiPitch: lastCallMidi,
      tuning: STANDARD_GUITAR_TUNING,
      capo: 0,
    });
  }, [
    callResponsePlan.callNotes,
    callResponsePhase.activeChordSpan.parsed,
    style,
    displayPhrase.fretBlock,
    displayPhrase.allowedStrings,
  ]);

  const fretboardHeatmapCells: FretboardHeatmapCell[] = useMemo(() => {
    if (
      studioMode === "training" &&
      trainingState.visualFadeStage === "hidden"
    ) {
      return [];
    }
    if (studioMode === "ear" && !earVisibility.showHeatmap) {
      return [];
    }
    if (studioMode === "call-response") {
      return callResponseHeatmap.cells.map((c) => ({
        string: c.string,
        fret: c.fret,
        role: c.role,
        intensity: c.intensity,
        label: c.label,
        isHotZone: c.isHotZone,
      }));
    }
    return heatmapResult.cells.map((c) => ({
      string: c.string,
      fret: c.fret,
      role: c.role,
      intensity: c.intensity,
      label: c.label,
      isHotZone: c.isHotZone,
    }));
  }, [
    studioMode,
    trainingState.visualFadeStage,
    earVisibility.showHeatmap,
    callResponseHeatmap.cells,
    heatmapResult.cells,
  ]);

  // Synced active & upcoming phrase notes on the fretboard
  const playbackSnapshot = useMemo(
    () =>
      getLessonPlaybackSnapshot(
        displayPhrase.lessonDocument,
        currentTime % Math.max(0.5, timeline.totalDurationSec),
        1.5,
      ),
    [displayPhrase.lessonDocument, currentTime, timeline.totalDurationSec],
  );

  const activeFretMarkers: FretboardNoteMarker[] = useMemo(() => {
    if (
      studioMode === "training" &&
      trainingState.visualFadeStage !== "full_guide"
    ) {
      return [];
    }
    if (studioMode === "call-response" && callResponsePhase.phase === "response") {
      return [];
    }
    if (studioMode === "ear") {
      if (earVisibility.showStartingNoteOnly && displayPhrase.notes[0]) {
        const first = displayPhrase.notes[0];
        return [
          {
            id: `ear-start-${first.id}`,
            string: first.string,
            fret: first.fret,
            midiPitch: first.midiPitch,
            label: "1st",
          },
        ];
      }
      if (!earVisibility.showFullPhraseNotes) {
        return [];
      }
    }
    return playbackSnapshot.activeNotes.map((n) => ({
      id: n.id,
      string: n.string,
      fret: n.fret,
      midiPitch: n.midiPitch,
      leftFinger: n.leftFinger,
      rightFinger: n.rightFinger,
      fingeringSource: n.fingeringSource,
      confidence: n.confidence,
      techniques: n.techniques,
      bendSemitones: n.bendSemitones,
    }));
  }, [
    studioMode,
    trainingState.visualFadeStage,
    callResponsePhase.phase,
    earVisibility.showStartingNoteOnly,
    earVisibility.showFullPhraseNotes,
    displayPhrase.notes,
    playbackSnapshot.activeNotes,
  ]);

  const upcomingFretMarkers: FretboardNoteMarker[] = useMemo(() => {
    if (
      studioMode === "training" &&
      trainingState.visualFadeStage !== "full_guide"
    ) {
      return [];
    }
    if (studioMode === "call-response") {
      return [];
    }
    if (studioMode === "ear" && !earVisibility.showFullPhraseNotes) {
      return [];
    }
    return playbackSnapshot.upcomingNotes.map((n) => ({
      id: n.id,
      string: n.string,
      fret: n.fret,
      midiPitch: n.midiPitch,
      leftFinger: n.leftFinger,
      fingeringSource: n.fingeringSource,
      confidence: n.confidence,
    }));
  }, [
    studioMode,
    trainingState.visualFadeStage,
    earVisibility.showFullPhraseNotes,
    playbackSnapshot.upcomingNotes,
  ]);

  const fretboardErrorMarkers: FretboardNoteErrorMarker[] = useMemo(() => {
    if (
      studioMode === "training" &&
      trainingState.visualFadeStage === "full_guide" &&
      trainingEval
    ) {
      return trainingEval.scoring.evaluatedNotes.map((ev) => ({
        string: ev.string,
        fret: ev.fret,
        status: ev.status,
        centsError: ev.noteResult.cents_error,
        timingOffsetMs: ev.noteResult.onset_offset_ms,
      }));
    }
    return [];
  }, [studioMode, trainingState.visualFadeStage, trainingEval]);

  const fretboardHotZoneRange = useMemo(() => {
    if (
      studioMode === "training" &&
      trainingState.visualFadeStage === "hidden"
    ) {
      return null;
    }
    if (studioMode === "ear" && !earVisibility.showHeatmap) {
      return null;
    }
    if (studioMode === "call-response") {
      return callResponseHeatmap.hotZoneRange;
    }
    return heatmapResult.hotZoneRange;
  }, [
    studioMode,
    trainingState.visualFadeStage,
    earVisibility.showHeatmap,
    callResponseHeatmap.hotZoneRange,
    heatmapResult.hotZoneRange,
  ]);

  // Sync global transport with this progression cleanly (preserving speed)
  const syncTransportForBacking = useCallback(
    (prog: ProgressionRecord, bpm: number, startPlaying: boolean) => {
      const tl = flattenProgressionTimeline(prog, bpm, 4);
      const currentSpeed = useTransportStore.getState().speed;
      loadTrack({
        songId: null,
        title: `${prog.name} (${IMPROV_STYLE_LIST.find((s) => s.id === style)?.shortLabel ?? style})`,
        meta: `${bpm} BPM · ${prog.key} · Built-in Backing`,
        duration: Math.max(2, tl.totalDurationSec),
        bpm,
        hasLoadedAudio: false,
      });
      setSpeed(currentSpeed);
      setLoopBounds(0, Math.max(2, tl.totalDurationSec));
      setLoopEnabled(true);
      if (startPlaying) {
        setBackingActive(true);
        void ensureStudioAudioContextRunning();
        setPlaying(true);
      }
    },
    [loadTrack, setLoopBounds, setLoopEnabled, setPlaying, setSpeed, style],
  );

  const handleToggleBackingPlay = () => {
    if (isPlaying && backingActive) {
      setPlaying(false);
      setBackingActive(false);
      return;
    }
    syncTransportForBacking(activeProgression, tempoBpm, true);
  };

  const handleRestartBacking = () => {
    seek(0);
    setSelectedChordSpanIdx(0);
  };

  const handleSelectProgression = (prog: ProgressionRecord) => {
    setSelectedProgId(prog.id);
    const nextBpm = prog.tempo;
    setTempoBpm(nextBpm);
    setBpm(nextBpm);
    setSelectedChordSpanIdx(0);

    const matchedStyle = IMPROV_STYLE_LIST.some((s) => s.id === prog.style)
      ? (prog.style as ImprovStyleId)
      : style;
    setStyle(matchedStyle);

    regeneratePhrase({
      progression: prog,
      style: matchedStyle,
      tempoBpm: nextBpm,
      useAntiDuplicate: false,
    });

    if (backingActive) {
      syncTransportForBacking(prog, nextBpm, isPlaying);
    }
  };

  const handleChangeStyle = (nextStyle: ImprovStyleId) => {
    setStyle(nextStyle);
    regeneratePhrase({ style: nextStyle, useAntiDuplicate: false });
  };

  const handleChangeDifficulty = (nextDiff: number) => {
    setDifficulty(nextDiff);
    regeneratePhrase({ difficulty: nextDiff, useAntiDuplicate: false });
  };

  const handleChangeTempo = (nextBpm: number) => {
    const clamped = Math.max(40, Math.min(240, Math.round(nextBpm)));
    setTempoBpm(clamped);
    setBpm(clamped);
    regeneratePhrase({ tempoBpm: clamped, useAntiDuplicate: false });
    if (backingActive) {
      const tl = flattenProgressionTimeline(activeProgression, clamped, 4);
      setLoopBounds(0, Math.max(2, tl.totalDurationSec));
    }
  };

  const handleSelectFretBlock = (block: {
    minFret: number;
    maxFret: number;
    label: string;
  }) => {
    setFretBlock(block);
    regeneratePhrase({ fretBlock: block, useAntiDuplicate: false });
  };

  const handleToggleAllowedString = (strNum: number) => {
    setAllowedStrings((prev) => {
      const exists = prev.includes(strNum);
      if (exists && prev.length <= 1) return prev; // Keep at least 1 string active
      const next = exists
        ? prev.filter((s) => s !== strNum)
        : [...prev, strNum].sort((a, b) => a - b);
      regeneratePhrase({ allowedStrings: next, useAntiDuplicate: false });
      return next;
    });
  };

  const handleClickChordSpan = (spanIndex: number, startTimeSec: number) => {
    setSelectedChordSpanIdx(spanIndex);
    seek(startTimeSec);
  };

  const handleToggleFavoriteActive = async () => {
    const currentlyFav = favoriteIds.has(activePhrase.id);
    const nextFav = !currentlyFav;

    if (!savedPhraseIds.has(activePhrase.id)) {
      await persistPhraseToSqlite(activePhrase, nextFav);
      return;
    }

    try {
      const res = await fetch(`/api/phrases/${encodeURIComponent(activePhrase.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: nextFav }),
      });
      if (res.ok) {
        setFavoriteIds((prev) => {
          const next = new Set(prev);
          if (nextFav) next.add(activePhrase.id);
          else next.delete(activePhrase.id);
          return next;
        });
        setHistoryPhrases((prev) =>
          prev.map((p) =>
            p.id === activePhrase.id ? { ...p, favorite: nextFav } : p,
          ),
        );
      }
    } catch {
      // Ignore network errors
    }
  };

  const handleToggleHistoryFavorite = async (phrase: Phrase) => {
    const nextFav = !phrase.favorite;
    const res = await fetch(`/api/phrases/${encodeURIComponent(phrase.id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ favorite: nextFav }),
    });
    if (res.ok) {
      setFavoriteIds((prev) => {
        const next = new Set(prev);
        if (nextFav) next.add(phrase.id);
        else next.delete(phrase.id);
        return next;
      });
      setHistoryPhrases((prev) =>
        prev.map((p) => (p.id === phrase.id ? { ...p, favorite: nextFav } : p)),
      );
    }
  };

  const handleDeleteHistoryPhrase = async (phraseId: string) => {
    const res = await fetch(`/api/phrases/${encodeURIComponent(phraseId)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      setHistoryPhrases((prev) => prev.filter((p) => p.id !== phraseId));
      setFavoriteIds((prev) => {
        const next = new Set(prev);
        next.delete(phraseId);
        return next;
      });
      setSavedPhraseIds((prev) => {
        const next = new Set(prev);
        next.delete(phraseId);
        return next;
      });
    }
  };

  const handleLoadHistoryPhrase = (saved: Phrase) => {
    const prog =
      progressions.find((p) => p.id === saved.progression_id) ?? activeProgression;
    const seedMatch = /seed:(\d+)/.exec(saved.position);
    const bpmMatch = /bpm:(\d+)/.exec(saved.position);
    const fretMatch = /(\d+)[–-](\d+)/.exec(saved.position);
    const strMatch = /s:([\d,]+)/.exec(saved.position);

    const parsedSeed = seedMatch ? Number(seedMatch[1]) : seed;
    const parsedBpm = bpmMatch ? Number(bpmMatch[1]) : prog.tempo;
    const parsedBlock = fretMatch
      ? {
          minFret: Number(fretMatch[1]),
          maxFret: Number(fretMatch[2]),
          label: `Frets ${fretMatch[1]}–${fretMatch[2]}`,
        }
      : fretBlock;
    const parsedStrings = strMatch
      ? strMatch[1]!
          .split(",")
          .map(Number)
          .filter((n) => n >= 1 && n <= 6)
      : allowedStrings;
    const parsedStyle = IMPROV_STYLE_LIST.some((s) => s.id === saved.style)
      ? (saved.style as ImprovStyleId)
      : style;

    setSelectedProgId(prog.id);
    setStyle(parsedStyle);
    setDifficulty(saved.difficulty);
    setTempoBpm(parsedBpm);
    setFretBlock(parsedBlock);
    setAllowedStrings(parsedStrings.length > 0 ? parsedStrings : [1, 2, 3, 4]);
    setSeed(parsedSeed);

    regeneratePhrase({
      progression: prog,
      style: parsedStyle,
      difficulty: saved.difficulty,
      tempoBpm: parsedBpm,
      allowedStrings: parsedStrings.length > 0 ? parsedStrings : [1, 2, 3, 4],
      fretBlock: parsedBlock,
      seed: parsedSeed,
      useAntiDuplicate: false,
    });
  };

  const handleShareSeedUrl = () => {
    const query = encodeImprovShareParams({
      progressionId: activeProgression.id,
      style,
      difficulty,
      tempoBpm,
      minFret: fretBlock.minFret,
      maxFret: fretBlock.maxFret,
      allowedStrings,
      seed: activePhrase.seed,
    });
    const fullUrl =
      typeof window !== "undefined"
        ? `${window.location.origin}/improv?${query}`
        : `/improv?${query}`;
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `/improv?${query}`);
      void navigator.clipboard?.writeText(fullUrl).catch(() => undefined);
    }
    setShareCopied(true);
    setTimeout(() => setShareCopied(false), 2400);
  };

  // Progression SQLite CRUD callbacks
  const handleCreateProgression = async (payload: {
    name: string;
    key: string;
    style: string;
    tempo: number;
    bars_json: Progression["bars_json"];
  }): Promise<ProgressionRecord | null> => {
    const res = await fetch("/api/progressions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, mix: backingMix }),
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error ?? "Failed to create progression");
    }
    const data = (await res.json()) as { progression: ProgressionRecord };
    setProgressions((prev) => [...prev, data.progression]);
    return data.progression;
  };

  const handleUpdateProgression = async (
    id: string,
    payload: {
      name: string;
      key: string;
      style: string;
      tempo: number;
      bars_json: Progression["bars_json"];
    },
  ): Promise<ProgressionRecord | null> => {
    const res = await fetch(`/api/progressions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, mix: backingMix }),
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error ?? "Failed to update progression");
    }
    const data = (await res.json()) as { progression: ProgressionRecord };
    setProgressions((prev) =>
      prev.map((p) => (p.id === id ? data.progression : p)),
    );
    return data.progression;
  };

  const handleDeleteProgression = async (id: string) => {
    const res = await fetch(`/api/progressions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (res.ok) {
      const remaining = progressions.filter((p) => p.id !== id);
      setProgressions(remaining);
      const fallback = remaining[0] ?? PRESET_PROGRESSIONS[0]!;
      handleSelectProgression(fallback);
    }
  };

  const handleToggleChannelMute = (channel: BackingChannel) => {
    setBackingMix((prev) => ({
      ...prev,
      [channel]: { ...prev[channel], muted: !prev[channel].muted },
    }));
  };

  const handleChangeChannelVolume = (channel: BackingChannel, volume: number) => {
    setBackingMix((prev) => ({
      ...prev,
      [channel]: {
        ...prev[channel],
        volume: Math.max(0, Math.min(1, volume)),
        muted: volume > 0 ? false : prev[channel].muted,
      },
    }));
  };

  // =========================================================================
  // M10 LOV-280: Training Mode Handlers (Lock, Ramp, Fade, DI Score & Save)
  // =========================================================================

  const handleSelectStudioMode = (nextMode: ImprovStudioMode) => {
    setStudioMode(nextMode);
    if (nextMode === "training") {
      const target = lockedPhrase ?? activePhrase;
      setTrainingState((prev) =>
        prev.lockedPhraseId === target.id
          ? prev
          : createTrainingModeState(target, prev.config, prev.visualFadeStage),
      );
      setSpeed(trainingState.currentSpeedPercent);
    } else if (nextMode === "ear") {
      setSpeed(earSpeed);
      setEarPeeking(false);
      setEarRevealed(false);
    } else if (nextMode === "call-response") {
      setCrError(null);
      prevCrPhaseRef.current = "call";
    } else if (nextMode === "riff-band") {
      setBackingActive(false);
      getStudioBackingEngine().stop();
      setPlaying(false);
    }
  };

  const handleLockCurrentPhrase = () => {
    setLockedPhrase(activePhrase);
    const nextState = createTrainingModeState(
      activePhrase,
      trainingState.config,
      "full_guide",
    );
    setTrainingState(nextState);
    setTrainingEval(null);
    setTrainingSavedId(null);
    setTrainingError(null);
    setSpeed(nextState.currentSpeedPercent);
    if (!savedPhraseIds.has(activePhrase.id)) {
      void persistPhraseToSqlite(activePhrase, favoriteIds.has(activePhrase.id));
    }
  };

  const handleUnlockPhrase = () => {
    setLockedPhrase(null);
  };

  const handleLockFavoritePhrase = (saved: Phrase) => {
    const prog =
      progressions.find((p) => p.id === saved.progression_id) ?? activeProgression;
    const seedMatch = /seed:(\d+)/.exec(saved.position);
    const bpmMatch = /bpm:(\d+)/.exec(saved.position);
    const fretMatch = /(\d+)[–-](\d+)/.exec(saved.position);
    const strMatch = /s:([\d,]+)/.exec(saved.position);

    const parsedSeed = seedMatch ? Number(seedMatch[1]) : seed;
    const parsedBpm = bpmMatch ? Number(bpmMatch[1]) : prog.tempo;
    const parsedBlock = fretMatch
      ? {
          minFret: Number(fretMatch[1]),
          maxFret: Number(fretMatch[2]),
          label: `Frets ${fretMatch[1]}–${fretMatch[2]}`,
        }
      : fretBlock;
    const parsedStrings = strMatch
      ? strMatch[1]!
          .split(",")
          .map(Number)
          .filter((n) => n >= 1 && n <= 6)
      : allowedStrings;
    const parsedStyle = IMPROV_STYLE_LIST.some((s) => s.id === saved.style)
      ? (saved.style as ImprovStyleId)
      : style;

    const restored = generateImprovPhrase({
      progression: prog,
      style: parsedStyle,
      difficulty: saved.difficulty,
      tempoBpm: parsedBpm,
      allowedStrings: parsedStrings.length > 0 ? parsedStrings : [1, 2, 3, 4],
      fretBlock: parsedBlock,
      seed: parsedSeed,
    });
    const withId: GeneratedPhrase = { ...restored, id: saved.id };
    setSelectedProgId(prog.id);
    setStyle(parsedStyle);
    setDifficulty(saved.difficulty);
    setTempoBpm(parsedBpm);
    setFretBlock(parsedBlock);
    setAllowedStrings(parsedStrings.length > 0 ? parsedStrings : [1, 2, 3, 4]);
    setSeed(parsedSeed);
    setActivePhrase(withId);
    setLockedPhrase(withId);
    const nextState = createTrainingModeState(
      withId,
      trainingState.config,
      "full_guide",
    );
    setTrainingState(nextState);
    setTrainingEval(null);
    setSpeed(nextState.currentSpeedPercent);
  };

  const handleUpdateTrainingConfig = (patch: Partial<TrainingRampConfig>) => {
    setTrainingState((prev) => {
      const nextCfg = normalizeTrainingRampConfig({ ...prev.config, ...patch });
      const nextSpeed =
        patch.startSpeedPercent !== undefined && prev.totalAttempts === 0
          ? nextCfg.startSpeedPercent
          : Math.max(
              nextCfg.startSpeedPercent,
              Math.min(nextCfg.targetSpeedPercent, prev.currentSpeedPercent),
            );
      setSpeed(nextSpeed);
      return {
        ...prev,
        config: nextCfg,
        currentSpeedPercent: nextSpeed,
      };
    });
  };

  const handleSelectTrainingFadeStage = (stage: VisualFadeStage) => {
    setTrainingState((prev) => ({ ...prev, visualFadeStage: stage }));
  };

  const handleResetTrainingSession = () => {
    const target = lockedPhrase ?? activePhrase;
    const reset = createTrainingModeState(target, trainingState.config, "full_guide");
    setTrainingState(reset);
    setTrainingEval(null);
    setTrainingSavedId(null);
    setTrainingError(null);
    setSpeed(reset.currentSpeedPercent);
  };

  const scoreTrainingSamples = useCallback(
    async (
      samples: Float32Array,
      sampleRate: number,
      overrideLatencyMs?: number,
    ) => {
      setTrainingBusy(true);
      setTrainingError(null);
      setTrainingSavedId(null);
      const phraseTarget = lockedPhrase ?? activePhrase;
      const latencyToApply = overrideLatencyMs ?? calibratedLatencyMs;

      try {
        const analyzed = await analyzeDiTakeInWorker(samples, {
          sampleRate,
          noiseGateDb,
          latencyCompensationMs: latencyToApply,
        });

        const attemptId = `attempt-training-${Date.now()}`;
        const evalResult = evaluateTrainingModeTake({
          attemptId,
          phrase: phraseTarget,
          state: trainingState,
          analysis: analyzed.result,
          deviceInputLatencyMs: latencyToApply,
        });

        setTrainingEval(evalResult);
        setTrainingState(evalResult.nextState);
        setSpeed(evalResult.nextSpeedPercent);

        // Ensure phrase exists in SQLite so Progress displays its rich label
        if (!savedPhraseIds.has(phraseTarget.id)) {
          await persistPhraseToSqlite(
            phraseTarget,
            favoriteIds.has(phraseTarget.id),
          );
        }

        // Persist scored phrase training attempt to SQLite -> updates Progress clean tempo ceilings
        const res = await fetch("/api/attempts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: attemptId,
            target_type: "phrase",
            target_id: phraseTarget.id,
            tempo: phraseTarget.tempoBpm,
            speed: evalResult.previousSpeedPercent / 100,
            score: {
              pitch_accuracy: evalResult.scoring.score.pitch_accuracy,
              bend_accuracy: evalResult.scoring.score.bend_accuracy,
              vibrato_score: evalResult.scoring.score.vibrato_score,
              timing_offset_ms: evalResult.scoring.score.timing_offset_ms,
              timing_sd_ms: evalResult.scoring.score.timing_sd_ms,
              legato_evenness: evalResult.scoring.score.legato_evenness,
              chord_tone_targeting: evalResult.scoring.score.chord_tone_targeting,
              overall: evalResult.scoring.score.overall,
            },
            note_results: evalResult.scoring.noteResults.map((nr) => ({
              id: nr.id,
              expected_note_id: nr.expected_note_id,
              detected_pitch: nr.detected_pitch,
              cents_error: nr.cents_error,
              onset_offset_ms: nr.onset_offset_ms,
              detected: nr.detected,
              confidence: nr.confidence,
            })),
            plan_json: {
              mode: "m10-training-ramp",
              visualFadeStage: evalResult.previousFadeStage,
              nextFadeStage: evalResult.nextFadeStage,
              passedStage: evalResult.takeRecord.passedStage,
            },
          }),
        });
        if (res.ok) {
          setTrainingSavedId(attemptId);
        }
      } catch (err) {
        setTrainingError(
          err instanceof Error ? err.message : "Failed to score training take",
        );
      } finally {
        setTrainingBusy(false);
      }
    },
    [
      lockedPhrase,
      activePhrase,
      calibratedLatencyMs,
      noiseGateDb,
      trainingState,
      setSpeed,
      savedPhraseIds,
      persistPhraseToSqlite,
      favoriteIds,
    ],
  );

  const handleToggleTrainingLiveRecord = async () => {
    const di = getDryDiInputManager();
    if (trainingRecording) {
      setTrainingRecording(false);
      setPlaying(false);
      setBackingActive(false);
      const take = di.stopTakeRecording(calibratedLatencyMs);
      if (take.alignedSamples.length === 0) {
        setTrainingError(
          "No dry-DI samples captured. Connect your USB interface in Audio & Settings.",
        );
        return;
      }
      await scoreTrainingSamples(take.alignedSamples, take.sampleRate, 0);
      return;
    }

    setTrainingError(null);
    if (!di.isArmed()) {
      try {
        await di.armInput({
          noiseGateDb,
          latencyCompensationMs: calibratedLatencyMs,
        });
      } catch {
        setTrainingError(
          "Dry-DI microphone/interface permission not granted. You can also upload a WAV or run DI Synth Verify.",
        );
        return;
      }
    }
    setSpeed(trainingState.currentSpeedPercent);
    syncTransportForBacking(activeProgression, tempoBpm, true);
    di.startTakeRecording(0);
    setTrainingRecording(true);
  };

  const handleUploadTrainingWav = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeWavPcm(bytes);
      const mono = decoded.channels[0];
      if (!mono || mono.length === 0) {
        throw new Error("WAV file contains no audio samples");
      }
      await scoreTrainingSamples(mono, decoded.sampleRate, 0);
    } catch (err) {
      setTrainingError(
        err instanceof Error ? err.message : "Could not decode WAV file",
      );
    }
  };

  const handleSimulateTrainingTake = async (quality: "clean" | "sloppy") => {
    const phraseTarget = lockedPhrase ?? activePhrase;
    if (!lockedPhrase) {
      setLockedPhrase(phraseTarget);
    }
    const synth = synthesizePhraseDiTake(phraseTarget, {
      speedPercent: trainingState.currentSpeedPercent,
      quality,
    });
    await scoreTrainingSamples(synth.samples, synth.sampleRate, 0);
  };

  // =========================================================================
  // M10 LOV-281: Call & Response Handlers (Loop, Phase Capture, Score & Save)
  // =========================================================================

  const scoreCallResponseSamples = useCallback(
    async (
      samples: Float32Array,
      sampleRate: number,
      overrideLatencyMs?: number,
    ) => {
      setCrBusy(true);
      setCrError(null);
      setCrSavedId(null);
      const latencyToApply = overrideLatencyMs ?? calibratedLatencyMs;

      try {
        const analyzed = await analyzeDiTakeInWorker(samples, {
          sampleRate,
          noiseGateDb,
          latencyCompensationMs: latencyToApply,
        });

        const attemptId = `attempt-cr-${Date.now()}`;
        const evalResult = evaluateCallAndResponseTake({
          attemptId,
          plan: callResponsePlan,
          analysis: analyzed.result,
          speedPercent: speed,
          deviceInputLatencyMs: latencyToApply,
        });

        setCrEval(evalResult);
        setCrCycleCount((c) => c + 1);

        const drillId = `drill-call-response-${activeProgression.id}`;
        const res = await fetch("/api/attempts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: attemptId,
            target_type: "drill",
            target_id: drillId,
            tempo: callResponsePlan.tempoBpm,
            speed: speed / 100,
            drill: {
              id: drillId,
              type: "call_response",
              settings_json: {
                progressionId: activeProgression.id,
                progressionName: activeProgression.name,
                style,
                callBars: callResponsePlan.callBars,
                responseBars: callResponsePlan.responseBars,
                entryNote: callResponsePlan.entryNote?.noteName ?? null,
                phraseResolutionScore: evalResult.phraseResolutionScore,
              },
            },
            score: {
              pitch_accuracy: evalResult.score.pitch_accuracy,
              bend_accuracy: evalResult.score.bend_accuracy,
              vibrato_score: evalResult.score.vibrato_score,
              timing_offset_ms: evalResult.score.timing_offset_ms,
              timing_sd_ms: evalResult.score.timing_sd_ms,
              legato_evenness: evalResult.score.legato_evenness,
              chord_tone_targeting: evalResult.score.chord_tone_targeting,
              overall: evalResult.score.overall,
            },
            note_results: evalResult.noteResults.map((nr) => ({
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
        if (res.ok) {
          setCrSavedId(attemptId);
        }
      } catch (err) {
        setCrError(
          err instanceof Error
            ? err.message
            : "Failed to score Call-and-Response take",
        );
      } finally {
        setCrBusy(false);
      }
    },
    [
      calibratedLatencyMs,
      noiseGateDb,
      callResponsePlan,
      speed,
      activeProgression.id,
      activeProgression.name,
      style,
    ],
  );

  // Auto-arm & score DI capture across Call -> Response -> Call phase boundaries
  useEffect(() => {
    if (studioMode !== "call-response" || !isPlaying || !backingActive) {
      prevCrPhaseRef.current = callResponsePhase.phase;
      return;
    }

    const prevPhase = prevCrPhaseRef.current;
    const nextPhase = callResponsePhase.phase;
    prevCrPhaseRef.current = nextPhase;

    if (!crAutoCapture) return;
    const di = getDryDiInputManager();

    if (prevPhase === "call" && nextPhase === "response") {
      if (di.isArmed() && !crRecording) {
        try {
          di.startTakeRecording(0);
          setCrRecording(true);
        } catch {
          // Ignore if worklet not armed yet
        }
      }
    } else if (prevPhase === "response" && nextPhase === "call") {
      if (crRecording) {
        setCrRecording(false);
        const take = di.stopTakeRecording(calibratedLatencyMs);
        if (take.alignedSamples.length > 0) {
          void scoreCallResponseSamples(take.alignedSamples, take.sampleRate, 0);
        }
      }
    }
  }, [
    studioMode,
    isPlaying,
    backingActive,
    callResponsePhase.phase,
    crAutoCapture,
    crRecording,
    calibratedLatencyMs,
    scoreCallResponseSamples,
  ]);

  const handleToggleCallResponseLoop = () => {
    if (isPlaying && backingActive) {
      setPlaying(false);
      setBackingActive(false);
      return;
    }
    const currentSpeed = useTransportStore.getState().speed;
    loadTrack({
      songId: null,
      title: `Call & Response · ${activeProgression.name}`,
      meta: `${tempoBpm} BPM · Call B1–${callResponsePlan.callBars} / Resp B${callResponsePlan.callBars + 1}–${callResponsePlan.totalBars}`,
      duration: Math.max(2, callResponsePlan.totalDurationSec),
      bpm: tempoBpm,
      hasLoadedAudio: false,
    });
    setSpeed(currentSpeed);
    setLoopBounds(0, Math.max(2, callResponsePlan.totalDurationSec));
    setLoopEnabled(true);
    setBackingMix((prev) => ({
      ...prev,
      guitar: { ...prev.guitar, muted: false },
    }));
    setBackingActive(true);
    void ensureStudioAudioContextRunning();
    setPlaying(true);
  };

  const handleToggleCallResponseLiveRecord = async () => {
    const di = getDryDiInputManager();
    if (crRecording) {
      setCrRecording(false);
      const take = di.stopTakeRecording(calibratedLatencyMs);
      if (take.alignedSamples.length === 0) {
        setCrError("No dry-DI samples captured.");
        return;
      }
      await scoreCallResponseSamples(take.alignedSamples, take.sampleRate, 0);
      return;
    }

    setCrError(null);
    if (!di.isArmed()) {
      try {
        await di.armInput({
          noiseGateDb,
          latencyCompensationMs: calibratedLatencyMs,
        });
      } catch {
        setCrError(
          "Dry-DI input unavailable. Upload a WAV or click Verify Guide-Tone Response.",
        );
        return;
      }
    }
    di.startTakeRecording(0);
    setCrRecording(true);
  };

  const handleUploadCallResponseWav = async (
    e: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeWavPcm(bytes);
      const mono = decoded.channels[0];
      if (!mono || mono.length === 0) {
        throw new Error("WAV file contains no audio samples");
      }
      await scoreCallResponseSamples(mono, decoded.sampleRate, 0);
    } catch (err) {
      setCrError(err instanceof Error ? err.message : "Could not decode WAV");
    }
  };

  const handleSimulateCallResponse = async (
    profile: "guide_tones" | "roots_only" | "off_grid_outside",
  ) => {
    const synth = synthesizeCallResponseDiTake(callResponsePlan, {
      profile,
      speedPercent: speed,
    });
    await scoreCallResponseSamples(synth.samples, synth.sampleRate, 0);
  };

  // =========================================================================
  // M10 LOV-282: Ear Training Handlers (50/75/100%, Peek, Reveal, DI Check)
  // =========================================================================

  const handleSelectEarSpeed = (preset: EarSpeedPreset) => {
    setEarSpeed(preset);
    setSpeed(preset);
  };

  const handleEarPeekStart = () => {
    if (earRevealed || earPeeking) return;
    setEarPeeking(true);
    setEarPeeksUsed((n) => n + 1);
  };

  const handleEarPeekEnd = () => {
    setEarPeeking(false);
  };

  const handleToggleEarPlayPhrase = () => {
    if (isPlaying && backingActive) {
      setPlaying(false);
      setBackingActive(false);
      return;
    }
    setSpeed(earSpeed);
    setBackingMix((prev) => ({
      ...prev,
      guitar: { ...prev.guitar, muted: false },
    }));
    syncTransportForBacking(activeProgression, tempoBpm, true);
  };

  const handleNextMysteryEarPhrase = () => {
    setEarPeeking(false);
    setEarRevealed(false);
    setEarPeeksUsed(0);
    setEarEval(null);
    setEarSavedReview(null);
    setEarError(null);
    handleGenerateFreshPhrase();
  };

  const scoreEarSamples = useCallback(
    async (
      samples: Float32Array,
      sampleRate: number,
      overrideLatencyMs?: number,
    ) => {
      setEarBusy(true);
      setEarError(null);
      const latencyToApply = overrideLatencyMs ?? calibratedLatencyMs;

      try {
        const analyzed = await analyzeDiTakeInWorker(samples, {
          sampleRate,
          noiseGateDb,
          latencyCompensationMs: latencyToApply,
        });

        const attemptId = `attempt-ear-${Date.now()}`;
        const evalResult = evaluateEarTrainingTake({
          attemptId,
          phrase: activePhrase,
          speedPercent: earSpeed,
          analysis: analyzed.result,
          peeksUsed: earPeeksUsed,
          revealedBeforeAttempt: earRevealed,
          startingNoteHintUsed: earStartingNoteOnly,
          existingReviewItem: earSavedReview,
          deviceInputLatencyMs: latencyToApply,
        });

        setEarEval(evalResult);
        setEarHistory((prev) => [
          {
            matchPercent: evalResult.noteMatchPercent,
            blindSolve: evalResult.blindSolve,
          },
          ...prev,
        ]);

        // Ensure phrase exists in SQLite
        if (!savedPhraseIds.has(activePhrase.id)) {
          await persistPhraseToSqlite(
            activePhrase,
            favoriteIds.has(activePhrase.id),
          );
        }

        // Persist Ear-Training drill attempt + auto ReviewItem scheduling in SQLite
        const drillId = `drill-ear-${activePhrase.id}`;
        const attemptRes = await fetch("/api/attempts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: attemptId,
            target_type: "drill",
            target_id: drillId,
            tempo: activePhrase.tempoBpm,
            speed: earSpeed / 100,
            drill: {
              id: drillId,
              type: "ear",
              settings_json: {
                phraseId: activePhrase.id,
                progressionId: activeProgression.id,
                style,
                speedPercent: earSpeed,
                noteMatchPercent: evalResult.noteMatchPercent,
                contourAccuracyPercent: evalResult.contourAccuracyPercent,
                blindSolve: evalResult.blindSolve,
                peeksUsed: evalResult.peeksUsed,
                startingNoteHintUsed: evalResult.startingNoteHintUsed,
              },
            },
            score: {
              pitch_accuracy: evalResult.noteMatchPercent,
              bend_accuracy: evalResult.scoring.score.bend_accuracy,
              vibrato_score: evalResult.scoring.score.vibrato_score,
              timing_offset_ms: evalResult.scoring.score.timing_offset_ms,
              timing_sd_ms: evalResult.scoring.score.timing_sd_ms,
              legato_evenness: evalResult.scoring.score.legato_evenness,
              chord_tone_targeting: evalResult.scoring.score.chord_tone_targeting,
              overall: evalResult.reviewProjection.item.last_score ?? evalResult.noteMatchPercent,
            },
            note_results: evalResult.scoring.noteResults.map((nr) => ({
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
        if (attemptRes.ok) {
          const data = (await attemptRes.json()) as {
            reviewItem?: ReviewItem | null;
          };
          if (data.reviewItem) {
            setEarSavedReview(data.reviewItem);
          }
        }
      } catch (err) {
        setEarError(
          err instanceof Error
            ? err.message
            : "Failed to score ear-training DI answer",
        );
      } finally {
        setEarBusy(false);
      }
    },
    [
      calibratedLatencyMs,
      noiseGateDb,
      activePhrase,
      earSpeed,
      earPeeksUsed,
      earRevealed,
      earStartingNoteOnly,
      earSavedReview,
      savedPhraseIds,
      persistPhraseToSqlite,
      favoriteIds,
      activeProgression.id,
      style,
    ],
  );

  const handleToggleEarRecordAnswer = async () => {
    const di = getDryDiInputManager();
    if (earRecording) {
      setEarRecording(false);
      const take = di.stopTakeRecording(calibratedLatencyMs);
      if (take.alignedSamples.length === 0) {
        setEarError("No dry-DI samples captured.");
        return;
      }
      await scoreEarSamples(take.alignedSamples, take.sampleRate, 0);
      return;
    }

    setEarError(null);
    if (!di.isArmed()) {
      try {
        await di.armInput({
          noiseGateDb,
          latencyCompensationMs: calibratedLatencyMs,
        });
      } catch {
        setEarError(
          "Dry-DI input unavailable. Upload a WAV or use Verify Exact DI Answer.",
        );
        return;
      }
    }
    di.startTakeRecording(0);
    setEarRecording(true);
  };

  const handleUploadEarWav = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeWavPcm(bytes);
      const mono = decoded.channels[0];
      if (!mono || mono.length === 0) {
        throw new Error("WAV file contains no audio samples");
      }
      await scoreEarSamples(mono, decoded.sampleRate, 0);
    } catch (err) {
      setEarError(err instanceof Error ? err.message : "Could not decode WAV");
    }
  };

  const handleSimulateEarAnswer = async (quality: "clean" | "partial") => {
    const synth = synthesizePhraseDiTake(activePhrase, {
      speedPercent: earSpeed,
      quality,
    });
    await scoreEarSamples(synth.samples, synth.sampleRate, 0);
  };

  const earSessionStats = useMemo(() => {
    const attempts = earHistory.length;
    const blindSolves = earHistory.filter((h) => h.blindSolve).length;
    const averageMatchPercent =
      attempts > 0
        ? Number(
            (
              earHistory.reduce((acc, h) => acc + h.matchPercent, 0) / attempts
            ).toFixed(1),
          )
        : null;
    return { attempts, blindSolves, averageMatchPercent };
  }, [earHistory]);

  const favoriteHistoryPhrases = useMemo(
    () => historyPhrases.filter((p) => p.favorite),
    [historyPhrases],
  );

  const visibleHistory = useMemo(
    () =>
      historyFilter === "favorites"
        ? historyPhrases.filter((p) => p.favorite)
        : historyPhrases,
    [historyFilter, historyPhrases],
  );

  const isActiveFavorite = favoriteIds.has(activePhrase.id);

  // Derived fretboard title/subtitle & notation visibility across all 4 studio modes
  const fretboardTitle =
    studioMode === "call-response"
      ? `Call & Response Neck: ${callResponsePhase.activeChordSpan.symbol} (${callResponsePhase.phase === "response" ? "Response — Blue IN & Green Targets" : "Call Audition"})`
      : studioMode === "ear" && earVisibility.isBlind
        ? earVisibility.showStartingNoteOnly
          ? "Ear Training Neck — Starting Note Hint Only"
          : "Ear Training Neck — Blind Mode (Heatmap Hidden)"
        : studioMode === "training" && trainingState.visualFadeStage === "hidden"
          ? "Training Mode Neck — Hidden Stage (Play from Memory)"
          : studioMode === "training" &&
              trainingState.visualFadeStage === "chords_only"
            ? `Training Mode Neck — Chords Only (${activeChordSpan.symbol})`
            : `Chord-Tone Heatmap: ${activeChordSpan.symbol} (${heatmapResult.scaleName})`;

  const fretboardSubtitle =
    studioMode === "call-response"
      ? callResponseHeatmap.tip
      : studioMode === "ear" && earVisibility.isBlind
        ? earVisibility.showStartingNoteOnly
          ? "Only the starting note position is revealed. Use Hold to Peek or Reveal Answer to check the full line."
          : "All visual hints are hidden. Listen at 50/75/100% speed and play back via dry DI."
        : studioMode === "training" && trainingState.visualFadeStage === "hidden"
          ? "Play the locked phrase purely from muscle memory — heatmap and tab are hidden."
          : studioMode === "training" &&
              trainingState.visualFadeStage === "chords_only"
            ? "Chord roots, 3rds/7ths, and tensions only — phrase markers and tab are faded out."
            : heatmapResult.chordTip;

  const showNotationPlayer =
    (studioMode === "explore" ||
      studioMode === "call-response" ||
      (studioMode === "training" &&
        trainingState.visualFadeStage === "full_guide") ||
      (studioMode === "ear" && earVisibility.showStaffAndTab));

  const showCoachingTipsSection =
    studioMode === "explore" ||
    studioMode === "call-response" ||
    (studioMode === "training" &&
      trainingState.visualFadeStage === "full_guide") ||
    (studioMode === "ear" && earVisibility.showCoachingTips);

  const hideChordTimelineVisualHints =
    (studioMode === "ear" && earVisibility.isBlind) ||
    (studioMode === "training" && trainingState.visualFadeStage === "hidden");

  return (
    <div data-testid="improv-trainer-studio" className="flex flex-col gap-5">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight">Improv</h1>
          <p
            className="m-0 mt-1 max-w-[68ch] text-sm"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Rule-based style-aware phrase generator, dynamic chord-tone fretboard
            heatmap, and built-in multi-instrument backing tracks synced to your
            studio transport.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="improv-generate-phrase-btn"
            onClick={handleGenerateFreshPhrase}
            className="inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-xs font-semibold"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <Dices aria-hidden="true" className="h-4 w-4" />
            <span>Generate Fresh Phrase</span>
          </button>

          <button
            type="button"
            data-testid="improv-favorite-btn"
            aria-pressed={isActiveFavorite}
            onClick={() => void handleToggleFavoriteActive()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            style={{
              backgroundColor: isActiveFavorite
                ? "oklch(0.24 0.06 75)"
                : "var(--studio-surface)",
              border: `1px solid ${
                isActiveFavorite
                  ? "var(--studio-warning)"
                  : "var(--studio-border-strong)"
              }`,
              color: isActiveFavorite
                ? "var(--studio-warning)"
                : "var(--studio-ink)",
            }}
          >
            <Star
              aria-hidden="true"
              className="h-3.5 w-3.5"
              fill={isActiveFavorite ? "currentColor" : "none"}
            />
            <span>{isActiveFavorite ? "Favorited" : "Favorite"}</span>
          </button>

          <button
            type="button"
            data-testid="improv-share-seed-btn"
            onClick={handleShareSeedUrl}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: shareCopied
                ? "var(--studio-success)"
                : "var(--studio-ink)",
            }}
          >
            <Link2 aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{shareCopied ? "Seed URL Copied" : `Share Seed #${activePhrase.seed}`}</span>
          </button>

          <button
            type="button"
            data-testid="improv-history-toggle-btn"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((v) => !v)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
            style={{
              backgroundColor: historyOpen
                ? "var(--studio-accent-soft)"
                : "var(--studio-surface)",
              border: `1px solid ${
                historyOpen ? "var(--studio-accent)" : "var(--studio-border-strong)"
              }`,
              color: historyOpen ? "var(--studio-accent)" : "var(--studio-ink)",
            }}
          >
            <History aria-hidden="true" className="h-3.5 w-3.5" />
            <span>History ({historyPhrases.length})</span>
          </button>
        </div>
      </header>

      {/* M10 & M11 Studio Mode Switcher */}
      <nav
        aria-label="Improv practice modes"
        role="tablist"
        data-testid="improv-mode-tablist"
        className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5"
      >
        {IMPROV_MODE_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = studioMode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`improv-mode-tab-${tab.id}`}
              onClick={() => handleSelectStudioMode(tab.id)}
              className="studio-tab flex items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left transition-colors"
              style={{
                backgroundColor: active
                  ? "var(--studio-surface-hover)"
                  : "var(--studio-surface)",
                border: `1px solid ${
                  active ? "var(--studio-primary)" : "var(--studio-border)"
                }`,
                color: active ? "var(--studio-ink)" : "var(--studio-ink-secondary)",
              }}
            >
              <span className="flex items-center gap-2 text-xs font-semibold">
                <Icon
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0"
                  style={{
                    color: active
                      ? "var(--studio-primary-text)"
                      : "var(--studio-ink-muted)",
                  }}
                />
                <span>{tab.label}</span>
              </span>
              <span
                className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                style={{
                  backgroundColor: "var(--studio-well)",
                  color: active
                    ? "var(--studio-primary-text)"
                    : "var(--studio-ink-muted)",
                }}
              >
                {tab.badge}
              </span>
            </button>
          );
        })}
      </nav>

      {/* M10 Active Training Mode Panels (LOV-280, LOV-281, LOV-282) */}
      {studioMode === "training" ? (
        <TrainingModePanel
          activePhrase={activePhrase}
          lockedPhrase={lockedPhrase}
          trainingState={trainingState}
          latestEvaluation={trainingEval}
          favoritePhrases={favoriteHistoryPhrases}
          isRecordingLive={trainingRecording}
          isBusy={trainingBusy}
          lastSavedAttemptId={trainingSavedId}
          errorMessage={trainingError}
          onLockCurrentPhrase={handleLockCurrentPhrase}
          onUnlockPhrase={handleUnlockPhrase}
          onLockFavoritePhrase={handleLockFavoritePhrase}
          onUpdateConfig={handleUpdateTrainingConfig}
          onSelectFadeStage={handleSelectTrainingFadeStage}
          onResetSession={handleResetTrainingSession}
          onToggleLiveRecord={() => void handleToggleTrainingLiveRecord()}
          onUploadWav={(e) => void handleUploadTrainingWav(e)}
          onSimulateTake={(q) => void handleSimulateTrainingTake(q)}
        />
      ) : null}

      {studioMode === "call-response" ? (
        <CallResponsePanel
          plan={callResponsePlan}
          phaseSnapshot={callResponsePhase}
          isLoopPlaying={isPlaying && backingActive}
          isRecordingResponse={crRecording}
          autoCaptureDi={crAutoCapture}
          isBusy={crBusy}
          latestEvaluation={crEval}
          cycleCount={crCycleCount}
          lastSavedAttemptId={crSavedId}
          errorMessage={crError}
          onToggleLoopPlay={handleToggleCallResponseLoop}
          onToggleAutoCapture={() => setCrAutoCapture((v) => !v)}
          onToggleLiveRecordResponse={() =>
            void handleToggleCallResponseLiveRecord()
          }
          onUploadResponseWav={(e) => void handleUploadCallResponseWav(e)}
          onSimulateResponse={(p) => void handleSimulateCallResponse(p)}
        />
      ) : null}

      {studioMode === "ear" ? (
        <EarTrainingPanel
          phrase={activePhrase}
          speedPercent={earSpeed}
          startingNoteOnly={earStartingNoteOnly}
          isPeeking={earPeeking}
          isRevealed={earRevealed}
          visibility={earVisibility}
          isPlayingPhrase={isPlaying && backingActive}
          isRecordingAnswer={earRecording}
          isBusy={earBusy}
          peeksUsed={earPeeksUsed}
          sessionStats={earSessionStats}
          latestEvaluation={earEval}
          savedReviewItem={earSavedReview}
          errorMessage={earError}
          onSelectSpeed={handleSelectEarSpeed}
          onToggleStartingNoteOnly={() => setEarStartingNoteOnly((v) => !v)}
          onPeekStart={handleEarPeekStart}
          onPeekEnd={handleEarPeekEnd}
          onToggleReveal={() => {
            setEarPeeking(false);
            setEarRevealed((v) => !v);
          }}
          onTogglePlayPhrase={handleToggleEarPlayPhrase}
          onToggleRecordAnswer={() => void handleToggleEarRecordAnswer()}
          onUploadAnswerWav={(e) => void handleUploadEarWav(e)}
          onSimulateAnswer={(q) => void handleSimulateEarAnswer(q)}
          onNextMysteryPhrase={handleNextMysteryEarPhrase}
        />
      ) : null}

      {studioMode === "riff-band" ? <RiffBandPanel /> : null}

      {studioMode !== "riff-band" ? (
        <>
      {/* 1. Progression Library & Bar/Chord Grid Editor (LOV-272) */}
      <ProgressionEditorPanel
        progressions={progressions}
        selectedProgressionId={activeProgression.id}
        onSelectProgression={handleSelectProgression}
        onCreateProgression={handleCreateProgression}
        onUpdateProgression={handleUpdateProgression}
        onDeleteProgression={handleDeleteProgression}
      />

      {/* 2. Phrase Generator Controls (Style, Difficulty, Fret Block, Allowed Strings) (LOV-273) */}
      <section
        data-testid="phrase-controls-panel"
        className="flex flex-col gap-3 rounded-xl p-4"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="grid gap-3 lg:grid-cols-4">
          {/* Style Selector */}
          <div className="flex flex-col gap-1.5 lg:col-span-2">
            <span
              className="text-[11px] font-medium uppercase tracking-wider"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Improv Style
            </span>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {IMPROV_STYLE_LIST.map((item) => {
                const active = item.id === style;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`style-btn-${item.id}`}
                    aria-pressed={active}
                    onClick={() => handleChangeStyle(item.id)}
                    className="rounded-lg px-2.5 py-2 text-left text-xs font-semibold transition-colors duration-150"
                    style={{
                      backgroundColor: active
                        ? "var(--studio-primary)"
                        : "var(--studio-well)",
                      border: `1px solid ${
                        active ? "var(--studio-primary)" : "var(--studio-border)"
                      }`,
                      color: active
                        ? "var(--studio-primary-fg)"
                        : "var(--studio-ink)",
                    }}
                  >
                    {item.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Fret Position Block */}
          <label className="flex flex-col gap-1.5 text-xs">
            <span
              className="text-[11px] font-medium uppercase tracking-wider"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Fret Position Block
            </span>
            <select
              data-testid="improv-fret-block-select"
              value={`${fretBlock.minFret}-${fretBlock.maxFret}`}
              onChange={(e) => {
                const match = FRET_POSITION_BLOCKS.find(
                  (b) => `${b.minFret}-${b.maxFret}` === e.target.value,
                );
                if (match) {
                  handleSelectFretBlock({
                    minFret: match.minFret,
                    maxFret: match.maxFret,
                    label: match.label,
                  });
                }
              }}
              className="h-9 rounded-lg px-2.5 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              {FRET_POSITION_BLOCKS.map((b) => (
                <option key={b.id} value={`${b.minFret}-${b.maxFret}`}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>

          {/* Difficulty & Allowed Strings */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span
                className="font-medium uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Difficulty
              </span>
              <span
                data-testid="improv-difficulty-value"
                className="font-mono font-semibold"
                style={{ color: "var(--studio-primary-text)" }}
              >
                Level {difficulty}/5
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {[1, 2, 3, 4, 5].map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  data-testid={`difficulty-btn-${lvl}`}
                  aria-pressed={difficulty === lvl}
                  onClick={() => handleChangeDifficulty(lvl)}
                  className="h-9 rounded-md font-mono text-xs font-semibold"
                  style={{
                    backgroundColor:
                      difficulty === lvl
                        ? "var(--studio-accent-soft)"
                        : "var(--studio-well)",
                    border: `1px solid ${
                      difficulty === lvl
                        ? "var(--studio-accent)"
                        : "var(--studio-border)"
                    }`,
                    color:
                      difficulty === lvl
                        ? "var(--studio-accent)"
                        : "var(--studio-ink-secondary)",
                  }}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Allowed Strings + Phrase Quality Telemetry */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3" style={{ borderColor: "var(--studio-border)" }}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="mr-1 text-[11px] font-medium"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Allowed strings:
            </span>
            {STRING_OPTIONS.map((st) => {
              const active = allowedStrings.includes(st.num);
              return (
                <button
                  key={st.num}
                  type="button"
                  data-testid={`allowed-string-${st.num}`}
                  aria-pressed={active}
                  onClick={() => handleToggleAllowedString(st.num)}
                  className="h-7 rounded-md px-2 font-mono text-[11px] font-medium"
                  style={{
                    backgroundColor: active
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-well)",
                    border: `1px solid ${
                      active ? "var(--studio-primary-text)" : "var(--studio-border)"
                    }`,
                    color: active
                      ? "var(--studio-primary-text)"
                      : "var(--studio-ink-muted)",
                  }}
                >
                  {st.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
            <span
              data-testid="phrase-chord-tone-ratio"
              className="rounded px-2 py-0.5"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-success)",
              }}
            >
              Strong-beat chord tones:{" "}
              {Math.round(activePhrase.metrics.strongBeatChordToneRatio * 100)}%
            </span>
            <span
              data-testid="phrase-articulation-count"
              className="rounded px-2 py-0.5"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-accent)",
              }}
            >
              Articulations: {activePhrase.metrics.articulationCount}
            </span>
            <span
              data-testid="phrase-fingerprint-badge"
              className="rounded px-2 py-0.5"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              FP {activePhrase.fingerprint.split(":")[1] ?? activePhrase.fingerprint.slice(0, 8)}
            </span>
          </div>
        </div>
      </section>

      {/* 3. Built-in MIDI/Web Audio Backing Mixer (LOV-274) */}
      <BackingMixerPanel
        isPlaying={isPlaying && backingActive}
        bpm={tempoBpm}
        speed={speed}
        loopEnabled={loopEnabled}
        activeChordSymbol={activeChordSpan.symbol}
        activeBarNumber={activeChordSpan.barNumber}
        totalBars={timeline.totalBars}
        mix={backingMix}
        onTogglePlay={handleToggleBackingPlay}
        onRestart={handleRestartBacking}
        onToggleLoop={() => setLoopEnabled(!loopEnabled)}
        onChangeBpm={handleChangeTempo}
        onChangeSpeed={setSpeed}
        onToggleChannelMute={handleToggleChannelMute}
        onChangeChannelVolume={handleChangeChannelVolume}
      />

      {/* 4. Interactive Chord Timeline Bar Strip (hidden while blind in Ear Mode / Hidden stage) */}
      {!hideChordTimelineVisualHints ? (
      <section
        data-testid="chord-timeline-strip"
        className="flex flex-col gap-2 rounded-xl p-3.5"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-semibold">Chord Changes</span>
            <span
              data-testid="active-chord-scale-badge"
              className="rounded px-2 py-0.5 font-mono text-[11px]"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              {activeChordSpan.symbol} → {heatmapResult.scaleName}
            </span>
          </div>

          {/* Heatmap Overlay Layer Toggles */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <Layers aria-hidden="true" className="h-3.5 w-3.5" style={{ color: "var(--studio-ink-muted)" }} />
            {(
              [
                ["roots", "Roots"],
                ["chordTones", "3rd/7th"],
                ["extensions", "Ext"],
                ["pentatonic", "Pent"],
                ["blueNote", "♭5"],
                ["bendTargets", "Bends"],
                ["hotZoneOnly", "Hot Zone Only"],
              ] as const
            ).map(([key, label]) => {
              const enabled = heatmapVis[key];
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`heatmap-toggle-${key}`}
                  aria-pressed={enabled}
                  onClick={() =>
                    setHeatmapVis((prev) => ({ ...prev, [key]: !prev[key] }))
                  }
                  className="rounded px-2 py-0.5 font-medium"
                  style={{
                    backgroundColor: enabled
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-well)",
                    border: `1px solid ${
                      enabled ? "var(--studio-primary-text)" : "var(--studio-border)"
                    }`,
                    color: enabled
                      ? "var(--studio-primary-text)"
                      : "var(--studio-ink-muted)",
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Progression chord timeline">
          {timeline.spans.map((span) => {
            const isCurrent = span.index === activeChordSpan.index;
            return (
              <button
                key={`span-${span.index}`}
                type="button"
                data-testid={`chord-span-${span.index}`}
                aria-current={isCurrent ? "step" : undefined}
                onClick={() => handleClickChordSpan(span.index, span.startTimeSec)}
                className="flex flex-col items-start rounded-lg px-2.5 py-1.5 font-mono transition-colors duration-100"
                style={{
                  backgroundColor: isCurrent
                    ? "var(--studio-primary)"
                    : "var(--studio-well)",
                  border: `1px solid ${
                    isCurrent ? "var(--studio-primary)" : "var(--studio-border)"
                  }`,
                  color: isCurrent
                    ? "var(--studio-primary-fg)"
                    : "var(--studio-ink)",
                }}
              >
                <span className="text-[10px] opacity-80">
                  B{span.barNumber} · {span.beats}b
                </span>
                <span className="text-xs font-bold">{span.symbol}</span>
              </button>
            );
          })}
        </div>
      </section>
      ) : null}

      {/* 5. Dynamic Chord-Tone Fretboard Heatmap + Live Phrase Notes (LOV-274 + M10) */}
      <Fretboard
        title={fretboardTitle}
        subtitle={fretboardSubtitle}
        tuning={STANDARD_GUITAR_TUNING}
        capo={0}
        startFret={0}
        endFret={24}
        heatmapLayer={fretboardHeatmapCells}
        hotZoneRange={fretboardHotZoneRange}
        activeNotes={activeFretMarkers}
        upcomingNotes={upcomingFretMarkers}
        noteErrorOverlay={fretboardErrorMarkers}
        livePitchOverlay={{
          midiFloat: liveMidiFloat,
          noteName: livePitchNoteName,
          centsDeviation: liveCentsDeviation,
          confidence: livePitchConfidence,
          gated: liveGated,
        }}
      />

      {/* 6. Contextual Coaching Tips */}
      {showCoachingTipsSection ? (
      <section
        data-testid="improv-coaching-tips"
        className="flex flex-col gap-1.5 rounded-xl p-3.5"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <Sparkles
            aria-hidden="true"
            className="h-3.5 w-3.5"
            style={{ color: "var(--studio-primary-text)" }}
          />
          <span>Contextual Coaching Tips</span>
        </div>
        <ul className="m-0 flex flex-col gap-1 pl-4 text-xs" style={{ color: "var(--studio-ink-secondary)" }}>
          {displayPhrase.coachingTips.map((tip, idx) => (
            <li key={`tip-${idx}`}>{tip}</li>
          ))}
        </ul>
      </section>
      ) : null}

      {/* 7. Synced Staff + Tab Phrase Renderer (`alphaTab`) — strictly hidden in Chords-Only/Hidden/Blind Ear modes */}
      {showNotationPlayer ? (
        <AlphaTabPlayer
          lesson={displayPhrase.lessonDocument}
          onSelectBar={(barNum) => {
            const span = timeline.spans.find((s) => s.barNumber === barNum);
            if (span) setSelectedChordSpanIdx(span.index);
          }}
        />
      ) : (
        <section
          data-testid={
            studioMode === "ear"
              ? "ear-hidden-notation-card"
              : trainingState.visualFadeStage === "chords_only"
                ? "training-chords-only-placeholder"
                : "training-hidden-memory-placeholder"
          }
          className="flex flex-col items-center justify-center gap-2 rounded-xl px-6 py-8 text-center"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px dashed var(--studio-border-strong)",
          }}
        >
          <EyeOff
            aria-hidden="true"
            className="h-6 w-6"
            style={{ color: "var(--studio-warning)" }}
          />
          <h3 className="m-0 text-sm font-semibold">
            {studioMode === "ear"
              ? "Staff & Tab Hidden (Ear-Training Blind Mode)"
              : trainingState.visualFadeStage === "chords_only"
                ? "Staff & Tab Faded (Chords-Only Stage)"
                : "All Visual Guides Hidden (Play from Memory)"}
          </h3>
          <p
            className="m-0 max-w-[54ch] text-xs"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            {studioMode === "ear"
              ? "Listen to the target phrase at 50%, 75%, or 100% speed and play your transcription via dry DI. Use Hold to Peek or Reveal Answer above whenever you want to inspect the notation."
              : trainingState.visualFadeStage === "chords_only"
                ? "Follow the chord roots, 3rds/7ths, and extensions on the fretboard above to internalize the harmonic landmarks without reading tab."
                : "Complete clean DI takes from memory to lock in your tempo ceiling."}
          </p>
        </section>
      )}

      {/* 8. Phrase Favorites & History Drawer */}
      {historyOpen ? (
        <section
          data-testid="phrase-history-drawer"
          className="flex flex-col gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-accent)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="m-0 text-sm font-semibold">
                Phrase History &amp; Favorites
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="history-filter-all"
                  aria-pressed={historyFilter === "all"}
                  onClick={() => setHistoryFilter("all")}
                  className="rounded px-2 py-0.5 text-xs font-medium"
                  style={{
                    backgroundColor:
                      historyFilter === "all"
                        ? "var(--studio-primary)"
                        : "var(--studio-well)",
                    color:
                      historyFilter === "all"
                        ? "var(--studio-primary-fg)"
                        : "var(--studio-ink-secondary)",
                  }}
                >
                  All ({historyPhrases.length})
                </button>
                <button
                  type="button"
                  data-testid="history-filter-favorites"
                  aria-pressed={historyFilter === "favorites"}
                  onClick={() => setHistoryFilter("favorites")}
                  className="rounded px-2 py-0.5 text-xs font-medium"
                  style={{
                    backgroundColor:
                      historyFilter === "favorites"
                        ? "var(--studio-primary)"
                        : "var(--studio-well)",
                    color:
                      historyFilter === "favorites"
                        ? "var(--studio-primary-fg)"
                        : "var(--studio-ink-secondary)",
                  }}
                >
                  Favorites ({historyPhrases.filter((p) => p.favorite).length})
                </button>
              </div>
            </div>

            <button
              type="button"
              aria-label="Close history drawer"
              onClick={() => setHistoryOpen(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          {visibleHistory.length === 0 ? (
            <p
              className="m-0 text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              No saved phrases yet. Click &ldquo;Generate Fresh Phrase&rdquo; or
              star your favorite lines to store them in SQLite.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {visibleHistory.map((item) => {
                const prog = progressions.find((p) => p.id === item.progression_id);
                return (
                  <div
                    key={item.id}
                    data-testid={`history-phrase-${item.id}`}
                    className="flex items-center justify-between gap-2 rounded-lg p-2.5"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: `1px solid ${
                        item.id === activePhrase.id
                          ? "var(--studio-primary-text)"
                          : "var(--studio-border)"
                      }`,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => handleLoadHistoryPhrase(item)}
                      className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-left"
                    >
                      <span className="truncate text-xs font-semibold">
                        {prog?.name ?? item.progression_id}
                      </span>
                      <span
                        className="truncate font-mono text-[10px]"
                        style={{ color: "var(--studio-ink-secondary)" }}
                      >
                        {item.style} · L{item.difficulty} · {item.position.split("·")[0]?.trim()}
                      </span>
                      <span
                        className="font-mono text-[10px]"
                        style={{ color: "var(--studio-ink-muted)" }}
                      >
                        {item.notes_json.length} notes · FP {item.fingerprint.split(":")[1] ?? ""}
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label={item.favorite ? "Remove favorite" : "Add favorite"}
                        onClick={() => void handleToggleHistoryFavorite(item)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md"
                        style={{
                          backgroundColor: "var(--studio-surface)",
                          color: item.favorite
                            ? "var(--studio-warning)"
                            : "var(--studio-ink-muted)",
                        }}
                      >
                        <Star
                          aria-hidden="true"
                          className="h-3.5 w-3.5"
                          fill={item.favorite ? "currentColor" : "none"}
                        />
                      </button>
                      <button
                        type="button"
                        aria-label="Delete phrase"
                        onClick={() => void handleDeleteHistoryPhrase(item.id)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md"
                        style={{
                          backgroundColor: "var(--studio-surface)",
                          color: "var(--studio-ink-muted)",
                        }}
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
        </>
      ) : null}
    </div>
  );
}
