"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ClipboardCheck,
  Coins,
  Plus,
  Redo2,
  Repeat,
  RotateCcw,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from "lucide-react";
import {
  GUITAR_TUNING_PRESETS,
  addLessonCue,
  addLessonNote,
  addLessonSection,
  addLessonTrack,
  alignAndScoreTake,
  applyTabAudioSyncAnchors,
  beatToTimeSeconds,
  computeTempoMapBeatsFingerprint,
  createBendCurvePreset,
  createEditHistory,
  deleteLessonCue,
  deleteLessonNote,
  deleteLessonSection,
  ensureLessonTracks,
  findAdjacentStringSamePitch,
  formatUsdCost,
  getLessonPlaybackSnapshot,
  getTotalLessonBars,
  isNoteUncertain,
  lessonToExpectedNotes,
  midiToNoteName,
  moveNoteToAdjacentStringSamePitch,
  nudgeLessonNoteBeat,
  pushLessonEdit,
  redoLessonEdit,
  resyncNotesToTempoMap,
  switchLessonTrack,
  synthesizeGuitarDiClip,
  timeSecondsToBeat,
  undoLessonEdit,
  updateLessonCue,
  updateLessonNote,
  updateLessonSection,
  updateLessonTuningAndCapo,
  type AILessonUsageBreakdown,
  type Attempt,
  type AttemptScoringSummary,
  type BendCurvePoint,
  type BendCurvePresetId,
  type FingeringSource,
  type GraceType,
  type LeftFinger,
  type LessonDocument,
  type LessonEditHistory,
  type RightFinger,
  type SlideType,
  type Song,
  type Stem,
  type TabAudioSyncAnchor,
  type Technique,
  type TempoMap,
  type VibratoStyle,
} from "@/core";
import {
  Fretboard,
  type FretboardNoteErrorMarker,
  type FretboardNoteMarker,
} from "@/components/fretboard/Fretboard";
import { TakeSummaryCard } from "@/components/drills/TakeSummaryCard";
import { analyzeDiTakeInWorker } from "@/lib/audio/take-analyzer-client";
import { AlphaTabPlayer } from "./AlphaTabPlayer";
import { LocalTranscriptionPanel } from "./LocalTranscriptionPanel";
import { MultimodalAILessonPanel } from "./MultimodalAILessonPanel";
import { ProposeFixDialog } from "./ProposeFixDialog";
import { TabImportPanel } from "./TabImportPanel";
import {
  formatPreciseTimecode,
  useTransportStore,
} from "@/lib/transport/transport-store";

interface LessonRecordPayload {
  lesson: LessonDocument;
  history: LessonEditHistory;
  isDemo: boolean;
}

export interface LessonStudioPanelProps {
  activeSong?: Song | null;
  activeSongTempoMap?: TempoMap | null;
  activeSongStems?: readonly Stem[];
  activeSongTakes?: readonly Attempt[];
}

const ARTICULATION_TAGS: readonly { id: Technique; label: string }[] = [
  { id: "bend", label: "Bend" },
  { id: "vibrato", label: "Vibrato" },
  { id: "hammer_on", label: "H-On" },
  { id: "pull_off", label: "P-Off" },
  { id: "slide", label: "Slide" },
  { id: "palm_mute", label: "Palm Mute" },
  { id: "ghost", label: "Ghost" },
  { id: "grace", label: "Grace" },
] as const;

const DURATION_OPTIONS = [
  { value: 0.25, label: "16th (0.25)" },
  { value: 0.5, label: "8th (0.5)" },
  { value: 0.75, label: "Dotted 8th (0.75)" },
  { value: 1, label: "Quarter (1.0)" },
  { value: 1.5, label: "Dotted Quarter (1.5)" },
  { value: 2, label: "Half (2.0)" },
  { value: 3, label: "Dotted Half (3.0)" },
  { value: 4, label: "Whole (4.0)" },
] as const;

const LEFT_FINGERS: readonly { value: string; label: string; parsed?: LeftFinger }[] = [
  { value: "", label: "None" },
  { value: "1", label: "1 (Index)", parsed: 1 },
  { value: "2", label: "2 (Middle)", parsed: 2 },
  { value: "3", label: "3 (Ring)", parsed: 3 },
  { value: "4", label: "4 (Pinky)", parsed: 4 },
  { value: "T", label: "T (Thumb)", parsed: "T" },
];

const RIGHT_FINGERS: readonly { value: string; label: string; parsed?: RightFinger }[] = [
  { value: "", label: "None" },
  { value: "down", label: "Down (∏)", parsed: "down" },
  { value: "up", label: "Up (∨)", parsed: "up" },
  { value: "hybrid", label: "Hybrid (H)", parsed: "hybrid" },
  { value: "p", label: "p (Thumb)", parsed: "p" },
  { value: "i", label: "i (Index)", parsed: "i" },
  { value: "m", label: "m (Middle)", parsed: "m" },
  { value: "a", label: "a (Ring)", parsed: "a" },
];

export function LessonStudioPanel({
  activeSong = null,
  activeSongTempoMap = null,
  activeSongStems = [],
  activeSongTakes = [],
}: LessonStudioPanelProps) {
  const [lessons, setLessons] = useState<LessonRecordPayload[]>([]);
  const [activeLessonId, setActiveLessonId] = useState<string | null>(null);
  const [lesson, setLesson] = useState<LessonDocument | null>(null);
  const [history, setHistory] = useState<LessonEditHistory>(() =>
    createEditHistory(),
  );
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [preservePitchOnStringChange, setPreservePitchOnStringChange] =
    useState<boolean>(true);
  const [fretboardMode, setFretboardMode] = useState<"select" | "add-note">(
    "select",
  );
  const [fretRange, setFretRange] = useState<"0-24" | "0-12" | "12-24">("0-24");
  const [showNoteNames, setShowNoteNames] = useState<boolean>(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [editorError, setEditorError] = useState<string | null>(null);
  const [scoringLessonTake, setScoringLessonTake] = useState(false);
  const [lessonTakeSummary, setLessonTakeSummary] =
    useState<AttemptScoringSummary | null>(null);
  const [persistedLessonAttemptId, setPersistedLessonAttemptId] = useState<
    string | null
  >(null);

  // M9: Per-lesson AIUsage cost tracking + Propose Fix dialog state
  const [lessonAIUsage, setLessonAIUsage] =
    useState<AILessonUsageBreakdown | null>(null);
  const [proposeFixOpen, setProposeFixOpen] = useState<boolean>(false);
  const [proposeFixRange, setProposeFixRange] = useState<{
    startBar: number;
    endBar: number;
    hint?: string;
  }>({ startBar: 1, endBar: 2 });

  // New section / cue inline form states
  const [newSectionName, setNewSectionName] = useState("");
  const [newSectionStart, setNewSectionStart] = useState("0");
  const [newSectionEnd, setNewSectionEnd] = useState("4");
  const [newCueBar, setNewCueBar] = useState("1");
  const [newCueText, setNewCueText] = useState("");

  // M12 (LOV-288): Multi-track & Audio Sync Anchor inline state
  const [newTrackPresetId, setNewTrackPresetId] = useState("guitar-7");
  const [newTrackName, setNewTrackName] = useState("");
  const [anchorBarDraft, setAnchorBarDraft] = useState("1");
  const [anchorTimeDraft, setAnchorTimeDraft] = useState("0");
  const [anchorLabelDraft, setAnchorLabelDraft] = useState("");

  const persistRequestIdRef = useRef(0);
  const lastInheritedTempoFpRef = useRef<string | null>(null);

  // Transport store bindings for synced 60 fps fretboard & live DI overlay
  const currentTime = useTransportStore((s) => s.currentTime);
  const speed = useTransportStore((s) => s.speed);
  const noiseGateDb = useTransportStore((s) => s.noiseGateDb);
  const activeDeviceProfile = useTransportStore((s) => s.activeDeviceProfile);
  const hasLoadedAudio = useTransportStore((s) => s.hasLoadedAudio);
  const liveMidiFloat = useTransportStore((s) => s.liveMidiFloat);
  const livePitchNoteName = useTransportStore((s) => s.livePitchNoteName);
  const liveCentsDeviation = useTransportStore((s) => s.liveCentsDeviation);
  const livePitchConfidence = useTransportStore((s) => s.livePitchConfidence);
  const liveGated = useTransportStore((s) => s.liveGated);
  const lastOnsetPulseAt = useTransportStore((s) => s.lastOnsetPulseAt);

  const seek = useTransportStore((s) => s.seek);
  const setLoopBounds = useTransportStore((s) => s.setLoopBounds);
  const setLoopEnabled = useTransportStore((s) => s.setLoopEnabled);
  const setBpm = useTransportStore((s) => s.setBpm);

  // Load persisted lessons from SQLite API on mount and when activeSong changes
  const fetchLessons = useCallback(async (preferredId?: string | null) => {
    try {
      const res = await fetch("/api/lessons?includeDemo=true", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed to fetch lessons");
      const data = (await res.json()) as { lessons: LessonRecordPayload[] };
      setLessons(data.lessons);

      const nextRecord =
        (preferredId
          ? data.lessons.find((r) => r.lesson.id === preferredId)
          : null) ??
        (activeSong
          ? data.lessons.find((r) => r.lesson.songId === activeSong.id)
          : null) ??
        data.lessons[0] ??
        null;

      if (nextRecord) {
        setActiveLessonId(nextRecord.lesson.id);
        setLesson(nextRecord.lesson);
        setHistory(nextRecord.history);
        setSelectedNoteId((prev) =>
          prev && nextRecord.lesson.notes.some((n) => n.id === prev)
            ? prev
            : nextRecord.lesson.notes[0]?.id ?? null,
        );
      }
    } catch (err) {
      setEditorError(
        err instanceof Error ? err.message : "Unable to load lessons",
      );
    }
  }, [activeSong]);

  useEffect(() => {
    void fetchLessons(activeLessonId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSong?.id]);

  // Fetch per-lesson AIUsage cost summary for the active lesson header badge
  const refreshLessonAIUsage = useCallback(async (lessonId: string | null) => {
    if (!lessonId) {
      setLessonAIUsage(null);
      return;
    }
    try {
      const res = await fetch(
        `/api/ai-usage?lessonId=${encodeURIComponent(lessonId)}`,
        { cache: "no-store" },
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        lessonUsage: AILessonUsageBreakdown | null;
      };
      setLessonAIUsage(data.lessonUsage);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void refreshLessonAIUsage(lesson?.id ?? null);
  }, [lesson?.id, refreshLessonAIUsage]);

  // M12 (LOV-285): Automatically inherit manual beat-marker edits from activeSongTempoMap
  // so synced alphaTab cursor & note startTime stay tightly aligned with Smart Metronome.
  useEffect(() => {
    if (
      !activeSong ||
      !activeSongTempoMap ||
      activeSongTempoMap.beats_json.length === 0 ||
      !lesson ||
      lesson.songId !== activeSong.id
    ) {
      return;
    }
    const songFp = `${activeSongTempoMap.id}:${computeTempoMapBeatsFingerprint(activeSongTempoMap.beats_json)}`;
    const lessonFp = `${activeSongTempoMap.id}:${computeTempoMapBeatsFingerprint(lesson.tempoMap.beats)}`;
    if (songFp === lastInheritedTempoFpRef.current || songFp === lessonFp) {
      lastInheritedTempoFpRef.current = songFp;
      return;
    }
    lastInheritedTempoFpRef.current = songFp;
    const [numRaw, denRaw] = activeSongTempoMap.time_signature
      .split("/")
      .map(Number);
    const num =
      Number.isInteger(numRaw) && numRaw! >= 1 && numRaw! <= 16 ? numRaw! : 4;
    const den = ([1, 2, 4, 8, 16].includes(denRaw ?? 4) ? denRaw : 4) as
      | 1
      | 2
      | 4
      | 8
      | 16;
    const synced = resyncNotesToTempoMap({
      ...lesson,
      tempoMap: {
        bpmEstimate: activeSongTempoMap.bpm_estimate,
        timeSignature: [num, den],
        beats: activeSongTempoMap.beats_json,
      },
    });
    setLesson(synced);
  }, [activeSong, activeSongTempoMap, lesson]);

  const openProposeFixForBars = useCallback(
    (startBar: number, endBar: number, hint?: string) => {
      setProposeFixRange({
        startBar: Math.max(1, startBar),
        endBar: Math.max(startBar, endBar),
        hint,
      });
      setProposeFixOpen(true);
    },
    [],
  );

  // Persist lesson + undo/redo history immediately to SQLite
  const persistLessonState = useCallback(
    async (nextLesson: LessonDocument, nextHistory: LessonEditHistory) => {
      const reqId = ++persistRequestIdRef.current;
      setSaveState("saving");
      setEditorError(null);
      try {
        const res = await fetch(`/api/lessons/${nextLesson.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lesson: nextLesson,
            history: nextHistory,
          }),
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(payload.error || "Failed to save lesson edits");
        }
        const saved = (await res.json()) as LessonRecordPayload;
        if (reqId === persistRequestIdRef.current) {
          setSaveState("saved");
          setLessons((prev) =>
            prev.map((item) =>
              item.lesson.id === saved.lesson.id ? saved : item,
            ),
          );
        }
      } catch (err) {
        if (reqId === persistRequestIdRef.current) {
          setSaveState("error");
          setEditorError(
            err instanceof Error ? err.message : "Failed to save edits",
          );
        }
      }
    },
    [],
  );

  // Commit a timing-safe edit onto undo stack and persist to SQLite
  const commitEdit = useCallback(
    (nextLesson: LessonDocument) => {
      if (!lesson) return;
      const pushed = pushLessonEdit(lesson, nextLesson, history);
      setLesson(pushed.lesson);
      setHistory(pushed.history);
      void persistLessonState(pushed.lesson, pushed.history);
    },
    [lesson, history, persistLessonState],
  );

  const handleUndo = useCallback(() => {
    if (!lesson) return;
    const result = undoLessonEdit(lesson, history);
    if (!result) return;
    setLesson(result.lesson);
    setHistory(result.history);
    setSelectedNoteId((prev) =>
      prev && result.lesson.notes.some((n) => n.id === prev)
        ? prev
        : result.lesson.notes[0]?.id ?? null,
    );
    void persistLessonState(result.lesson, result.history);
  }, [lesson, history, persistLessonState]);

  const handleRedo = useCallback(() => {
    if (!lesson) return;
    const result = redoLessonEdit(lesson, history);
    if (!result) return;
    setLesson(result.lesson);
    setHistory(result.history);
    setSelectedNoteId((prev) =>
      prev && result.lesson.notes.some((n) => n.id === prev)
        ? prev
        : result.lesson.notes[0]?.id ?? null,
    );
    void persistLessonState(result.lesson, result.history);
  }, [lesson, history, persistLessonState]);

  const handleSelectLesson = useCallback(
    (id: string) => {
      const match = lessons.find((item) => item.lesson.id === id);
      if (!match) return;
      setActiveLessonId(match.lesson.id);
      setLesson(match.lesson);
      setHistory(match.history);
      setSelectedNoteId(match.lesson.notes[0]?.id ?? null);
      if (!hasLoadedAudio) {
        setBpm(Math.round(match.lesson.tempoMap.bpmEstimate));
      }
    },
    [lessons, hasLoadedAudio, setBpm],
  );

  const handleCreateLessonForActiveSong = useCallback(async () => {
    if (!activeSong) return;
    setEditorError(null);
    try {
      const res = await fetch("/api/lessons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ songId: activeSong.id }),
      });
      if (!res.ok) throw new Error("Failed to create lesson for song");
      const created = (await res.json()) as LessonRecordPayload;
      setLessons((prev) => [created, ...prev]);
      setActiveLessonId(created.lesson.id);
      setLesson(created.lesson);
      setHistory(created.history);
      setSelectedNoteId(created.lesson.notes[0]?.id ?? null);
    } catch (err) {
      setEditorError(
        err instanceof Error ? err.message : "Failed to create lesson",
      );
    }
  }, [activeSong]);

  const handleLocalLessonGenerated = useCallback(
    (created: LessonRecordPayload) => {
      setLessons((prev) => [
        created,
        ...prev.filter((item) => item.lesson.id !== created.lesson.id),
      ]);
      setActiveLessonId(created.lesson.id);
      setLesson(created.lesson);
      setHistory(created.history);
      setSelectedNoteId(created.lesson.notes[0]?.id ?? null);
      setSaveState("saved");
      setEditorError(null);
      if (!hasLoadedAudio) {
        setBpm(Math.round(created.lesson.tempoMap.bpmEstimate));
      }
    },
    [hasLoadedAudio, setBpm],
  );

  const handleSyncLessonToSongTempoMap = useCallback(() => {
    if (!lesson || !activeSongTempoMap) return;
    const [numRaw, denRaw] = activeSongTempoMap.time_signature
      .split("/")
      .map(Number);
    const num = Number.isInteger(numRaw) && numRaw! >= 1 && numRaw! <= 16 ? numRaw! : 4;
    const den = (
      [1, 2, 4, 8, 16].includes(denRaw ?? 4) ? denRaw : 4
    ) as 1 | 2 | 4 | 8 | 16;

    const synced = resyncNotesToTempoMap({
      ...lesson,
      tempoMap: {
        bpmEstimate: activeSongTempoMap.bpm_estimate,
        timeSignature: [num, den],
        beats: activeSongTempoMap.beats_json,
      },
    });
    commitEdit(synced);
  }, [lesson, activeSongTempoMap, commitEdit]);

  const handleResetDemoLesson = useCallback(async () => {
    if (!lesson) return;
    const res = await fetch(`/api/lessons/${lesson.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resetDemo: true }),
    });
    if (!res.ok) return;
    const resetRecord = (await res.json()) as LessonRecordPayload;
    setLesson(resetRecord.lesson);
    setHistory(resetRecord.history);
    setSelectedNoteId(resetRecord.lesson.notes[0]?.id ?? null);
    setSaveState("saved");
  }, [lesson]);

  // Score a dry-DI pass against the active lesson notes, overlay errors on tab & fretboard, and persist to SQLite
  const handleRunScoredLessonPass = useCallback(async () => {
    if (!lesson || lesson.notes.length === 0) return;
    setScoringLessonTake(true);
    setEditorError(null);
    setPersistedLessonAttemptId(null);
    try {
      const speedRatio = Math.max(0.25, Math.min(1.0, speed / 100));
      const expected = lessonToExpectedNotes(lesson, { speedRatio });
      if (expected.length === 0) return;

      const lastExp = expected[expected.length - 1]!;
      const totalDur = Math.max(1.5, lastExp.expectedTimeSec + lastExp.durationSec + 0.35);
      const sampleRate = 44100;

      // Synthesize a realistic dry-DI pass of the lesson notes (with slight natural timing/pitch nuance)
      const synthNotes = expected.map((exp, idx) => {
        const isBend = exp.bendSemitones !== undefined;
        const timingJitterSec = (((idx % 5) - 2) * 0.004);
        const startSec = Math.max(0.03, exp.expectedTimeSec + timingJitterSec);
        const dur = Math.max(0.12, Math.min(exp.durationSec, 1.4));
        return {
          startSec,
          durationSec: dur,
          midi: exp.midiPitch,
          gain: 0.48,
          picked: true,
          bend: isBend
            ? {
                semitones: exp.bendSemitones ?? 2,
                riseStartOffsetSec: Math.min(0.15, dur * 0.2),
                riseDurationSec: Math.min(0.22, dur * 0.28),
                holdDurationSec: Math.max(0.25, dur * 0.4),
              }
            : undefined,
        };
      });

      const samples = synthesizeGuitarDiClip(
        { sampleRate, durationSec: totalDur, noiseFloorAmplitude: 0.0003, seed: 707 },
        synthNotes,
      );

      const latencyMs = activeDeviceProfile?.inputLatencyMs ?? 0;
      const analyzed = await analyzeDiTakeInWorker(samples, {
        sampleRate,
        noiseGateDb,
        latencyCompensationMs: latencyMs,
      });

      const attemptId = `attempt-lesson-${Date.now()}`;
      const scored = alignAndScoreTake({
        attemptId,
        expectedNotes: expected,
        analysis: analyzed.result,
        deviceInputLatencyMs: latencyMs,
      });
      setLessonTakeSummary(scored);

      // Persist Attempt, NoteResults, AttemptScore, and SkillSnapshots to SQLite
      const res = await fetch("/api/attempts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: attemptId,
          target_type: "lesson",
          target_id: lesson.id,
          tempo: Math.round(lesson.tempoMap.bpmEstimate),
          speed: speedRatio,
          score: {
            pitch_accuracy: scored.score.pitch_accuracy,
            bend_accuracy: scored.score.bend_accuracy,
            vibrato_score: scored.score.vibrato_score,
            timing_offset_ms: scored.score.timing_offset_ms,
            timing_sd_ms: scored.score.timing_sd_ms,
            legato_evenness: scored.score.legato_evenness,
            chord_tone_targeting: scored.score.chord_tone_targeting,
            overall: scored.score.overall,
          },
          note_results: scored.noteResults.map((nr) => ({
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
        setPersistedLessonAttemptId(attemptId);
      }
    } catch (err) {
      setEditorError(
        err instanceof Error ? err.message : "Failed to score lesson take",
      );
    } finally {
      setScoringLessonTake(false);
    }
  }, [lesson, speed, noiseGateDb, activeDeviceProfile]);

  const fretboardErrorOverlay: FretboardNoteErrorMarker[] = useMemo(() => {
    if (!lessonTakeSummary) return [];
    return lessonTakeSummary.evaluatedNotes.map((ev) => ({
      string: ev.string,
      fret: ev.fret,
      status: ev.status,
      centsError: ev.noteResult.cents_error,
      timingOffsetMs: ev.noteResult.onset_offset_ms,
    }));
  }, [lessonTakeSummary]);

  // Compute live 60 fps fretboard active & upcoming note layers
  const playbackSnapshot = useMemo(() => {
    if (!lesson) return null;
    return getLessonPlaybackSnapshot(lesson, currentTime, 2.0);
  }, [lesson, currentTime]);

  const selectedNote = useMemo(() => {
    if (!lesson || !selectedNoteId) return null;
    return lesson.notes.find((n) => n.id === selectedNoteId) ?? null;
  }, [lesson, selectedNoteId]);

  // Convert active & upcoming LessonNotes -> FretboardNoteMarker props
  const fretboardActiveNotes: FretboardNoteMarker[] = useMemo(() => {
    if (!playbackSnapshot) return [];
    const base = playbackSnapshot.activeNotes.map((n) => ({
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
    // Always keep the selected note visibly highlighted on the neck during editing
    if (selectedNote && !base.some((m) => m.id === selectedNote.id)) {
      base.push({
        id: selectedNote.id,
        string: selectedNote.string,
        fret: selectedNote.fret,
        midiPitch: selectedNote.midiPitch,
        leftFinger: selectedNote.leftFinger,
        rightFinger: selectedNote.rightFinger,
        fingeringSource: selectedNote.fingeringSource,
        confidence: selectedNote.confidence,
        techniques: selectedNote.techniques,
        bendSemitones: selectedNote.bendSemitones,
      });
    }
    return base;
  }, [playbackSnapshot, selectedNote]);

  const fretboardUpcomingNotes: FretboardNoteMarker[] = useMemo(() => {
    if (!playbackSnapshot) return [];
    const activeIds = new Set(fretboardActiveNotes.map((n) => n.id));
    return playbackSnapshot.upcomingNotes
      .filter((n) => !activeIds.has(n.id))
      .map((n) => ({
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
  }, [playbackSnapshot, fretboardActiveNotes]);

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

  // Adjacent-string same-pitch quick move availability
  const adjacentHigher = useMemo(() => {
    if (!lesson || !selectedNote) return null;
    return findAdjacentStringSamePitch(
      selectedNote,
      "higher",
      lesson.tuning,
      lesson.capo,
    );
  }, [lesson, selectedNote]);

  const adjacentLower = useMemo(() => {
    if (!lesson || !selectedNote) return null;
    return findAdjacentStringSamePitch(
      selectedNote,
      "lower",
      lesson.tuning,
      lesson.capo,
    );
  }, [lesson, selectedNote]);

  // Interactive fret click handler on the 24-fret neck
  const handleFretClick = useCallback(
    (stringNumber: number, fret: number) => {
      if (!lesson) return;
      if (fretboardMode === "add-note") {
        const beatAtCursor = Math.max(
          0,
          Math.round(timeSecondsToBeat(currentTime, lesson.tempoMap) * 4) / 4,
        );
        const { lesson: nextLesson, addedNoteId } = addLessonNote(lesson, {
          startBeat: beatAtCursor,
          durationBeats: 0.5,
          string: stringNumber,
          fret,
          leftFinger: 1,
          rightFinger: "down",
          fingeringSource: "visible",
          confidence: 1,
        });
        setSelectedNoteId(addedNoteId);
        commitEdit(nextLesson);
        return;
      }

      if (selectedNote) {
        commitEdit(
          updateLessonNote(lesson, selectedNote.id, {
            string: stringNumber,
            fret,
          }),
        );
      }
    },
    [lesson, fretboardMode, currentTime, selectedNote, commitEdit],
  );

  const handleToggleTechnique = useCallback(
    (tech: Technique) => {
      if (!lesson || !selectedNote) return;
      const exists = selectedNote.techniques.includes(tech);
      const nextTechniques = exists
        ? selectedNote.techniques.filter((t) => t !== tech)
        : [...selectedNote.techniques, tech];
      commitEdit(
        updateLessonNote(lesson, selectedNote.id, {
          techniques: nextTechniques,
          bendSemitones: nextTechniques.includes("bend")
            ? (selectedNote.bendSemitones ?? 2)
            : undefined,
        }),
      );
    },
    [lesson, selectedNote, commitEdit],
  );

  const handleAddNoteAtPlayhead = useCallback(() => {
    if (!lesson) return;
    const beat = selectedNote
      ? Number((selectedNote.startBeat + selectedNote.durationBeats).toFixed(4))
      : Math.max(
          0,
          Math.round(timeSecondsToBeat(currentTime, lesson.tempoMap) * 4) / 4,
        );
    const { lesson: nextLesson, addedNoteId } = addLessonNote(lesson, {
      startBeat: beat,
      durationBeats: selectedNote?.durationBeats ?? 0.5,
      string: selectedNote?.string ?? 3,
      fret: selectedNote?.fret ?? 12,
      leftFinger: 1,
      rightFinger: "down",
      fingeringSource: "visible",
      confidence: 1,
    });
    setSelectedNoteId(addedNoteId);
    commitEdit(nextLesson);
  }, [lesson, selectedNote, currentTime, commitEdit]);

  const handleDeleteSelectedNote = useCallback(() => {
    if (!lesson || !selectedNote) return;
    const next = deleteLessonNote(lesson, selectedNote.id);
    setSelectedNoteId(next.notes[0]?.id ?? null);
    commitEdit(next);
  }, [lesson, selectedNote, commitEdit]);

  const handleAddSection = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!lesson) return;
      const start = Number(newSectionStart);
      const end = Number(newSectionEnd);
      if (!newSectionName.trim() || !Number.isFinite(start) || !Number.isFinite(end)) {
        return;
      }
      commitEdit(
        addLessonSection(lesson, {
          name: newSectionName.trim(),
          startTime: Math.max(0, start),
          endTime: Math.max(start, end),
        }),
      );
      setNewSectionName("");
    },
    [lesson, newSectionName, newSectionStart, newSectionEnd, commitEdit],
  );

  const handleAddCue = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      if (!lesson || !newCueText.trim()) return;
      const barNum = Math.max(1, Math.round(Number(newCueBar) || 1));
      const beatsPerBar = lesson.tempoMap.timeSignature[0] || 4;
      const time = beatToTimeSeconds((barNum - 1) * beatsPerBar, lesson.tempoMap);
      commitEdit(
        addLessonCue(lesson, {
          bar: barNum,
          time,
          text: newCueText.trim(),
        }),
      );
      setNewCueText("");
    },
    [lesson, newCueBar, newCueText, commitEdit],
  );

  const [startFret, endFret] =
    fretRange === "0-12" ? [0, 12] : fretRange === "12-24" ? [12, 24] : [0, 24];

  const isDemoLesson =
    lessons.find((r) => r.lesson.id === lesson?.id)?.isDemo ?? false;

  if (!lesson) {
    return (
      <section
        className="rounded-xl p-6 text-center text-xs"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
          color: "var(--studio-ink-muted)",
        }}
      >
        Loading Lesson Player, alphaTab notation, and 24-fret neck...
      </section>
    );
  }

  const totalBars = getTotalLessonBars(lesson);
  const beatsPerBar = lesson.tempoMap.timeSignature[0] || 4;
  const uncertainNotes = lesson.notes.filter((n) => n.confidence < 0.7);
  const firstUncertainBar =
    uncertainNotes.length > 0
      ? Math.max(1, Math.floor(uncertainNotes[0]!.startBeat / beatsPerBar) + 1)
      : 1;
  const displayedLessonCostUsd =
    lessonAIUsage?.costUsd ?? lesson.costEstimateUsd ?? 0;

  return (
    <div
      data-testid="lesson-studio-panel"
      className="flex flex-col gap-5 pt-2"
    >
      {/* Top Lesson Bar: Lesson Selector, Tuning/Capo, Undo/Redo, Save Status */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3"
        style={{
          backgroundColor: "var(--studio-rail)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <label
            htmlFor="active-lesson-select"
            className="text-xs font-semibold"
          >
            Lesson Player
          </label>
          <select
            id="active-lesson-select"
            data-testid="lesson-selector"
            value={lesson.id}
            onChange={(e) => handleSelectLesson(e.target.value)}
            className="h-8 rounded-md px-2.5 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {lessons.map((item) => (
              <option key={item.lesson.id} value={item.lesson.id}>
                {item.lesson.title}
                {item.isDemo ? " (Built-in Demo)" : ""}
              </option>
            ))}
          </select>

          {activeSong ? (
            <button
              type="button"
              data-testid="create-song-lesson-btn"
              onClick={() => void handleCreateLessonForActiveSong()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              <span>New Tab for {activeSong.title}</span>
            </button>
          ) : null}

          {activeSong &&
          activeSongTempoMap &&
          lesson.songId === activeSong.id ? (
            <button
              type="button"
              data-testid="sync-lesson-tempomap-btn"
              onClick={handleSyncLessonToSongTempoMap}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-accent)",
              }}
            >
              <span>Sync Song TempoMap</span>
            </button>
          ) : null}
        </div>

        {/* Tuning, Capo, Undo/Redo, Persist Status */}
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="lesson-tuning-select" className="sr-only">
            Guitar tuning
          </label>
          <select
            id="lesson-tuning-select"
            data-testid="lesson-tuning-select"
            value={
              GUITAR_TUNING_PRESETS.find(
                (p) => p.tuning.join(",") === lesson.tuning.join(","),
              )?.id ?? "standard"
            }
            onChange={(e) => {
              const preset = GUITAR_TUNING_PRESETS.find(
                (p) => p.id === e.target.value,
              );
              if (preset) {
                commitEdit(
                  updateLessonTuningAndCapo(lesson, preset.tuning, lesson.capo),
                );
              }
            }}
            className="h-8 rounded-md px-2 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {GUITAR_TUNING_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1">
            <label
              htmlFor="lesson-capo-select"
              className="text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Capo
            </label>
            <select
              id="lesson-capo-select"
              data-testid="lesson-capo-select"
              value={lesson.capo}
              onChange={(e) =>
                commitEdit(
                  updateLessonTuningAndCapo(
                    lesson,
                    lesson.tuning,
                    Number(e.target.value),
                  ),
                )
              }
              className="h-8 rounded-md px-1.5 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              {Array.from({ length: 13 }, (_, idx) => (
                <option key={idx} value={idx}>
                  {idx === 0 ? "None" : `Fret ${idx}`}
                </option>
              ))}
            </select>
          </div>

          <div
            className="flex items-center gap-1 border-l pl-2"
            style={{ borderColor: "var(--studio-border)" }}
          >
            <button
              type="button"
              data-testid="lesson-undo-btn"
              onClick={handleUndo}
              disabled={history.past.length === 0}
              aria-label={`Undo last tab edit (${history.past.length} available)`}
              className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium disabled:opacity-40"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              <Undo2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Undo</span>
              <span className="font-mono text-[10px] tabular-nums">
                ({history.past.length})
              </span>
            </button>

            <button
              type="button"
              data-testid="lesson-redo-btn"
              onClick={handleRedo}
              disabled={history.future.length === 0}
              aria-label={`Redo tab edit (${history.future.length} available)`}
              className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium disabled:opacity-40"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            >
              <Redo2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Redo</span>
              <span className="font-mono text-[10px] tabular-nums">
                ({history.future.length})
              </span>
            </button>

            {isDemoLesson ? (
              <button
                type="button"
                data-testid="lesson-reset-demo-btn"
                onClick={() => void handleResetDemoLesson()}
                title="Reset built-in demo lesson to default notes"
                className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-secondary)",
                }}
              >
                <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Reset</span>
              </button>
            ) : null}

            <button
              type="button"
              data-testid="open-propose-fix-btn"
              onClick={() =>
                openProposeFixForBars(
                  uncertainNotes.length > 0
                    ? firstUncertainBar
                    : playbackSnapshot?.currentBar ?? 1,
                  uncertainNotes.length > 0
                    ? firstUncertainBar
                    : Math.min(totalBars, (playbackSnapshot?.currentBar ?? 1) + 1),
                )
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-primary-text)",
                color: "var(--studio-primary-text)",
              }}
            >
              <Sparkles aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Propose Fix</span>
            </button>

            <button
              type="button"
              data-testid="lesson-score-take-btn"
              disabled={scoringLessonTake || lesson.notes.length === 0}
              onClick={() => void handleRunScoredLessonPass()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium disabled:opacity-45"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              <ClipboardCheck aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{scoringLessonTake ? "Scoring..." : "Score Take"}</span>
            </button>
          </div>

          <span
            data-testid="lesson-ai-cost-badge"
            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] tabular-nums"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color:
                displayedLessonCostUsd > 0 || lesson.source === "ai"
                  ? "var(--studio-primary-text)"
                  : "var(--studio-ink-muted)",
            }}
            title={
              lessonAIUsage
                ? `${lessonAIUsage.calls} AI call(s) logged (${lessonAIUsage.lastProvider}/${lessonAIUsage.lastModel})`
                : lesson.modelUsed
                  ? `Model: ${lesson.modelUsed}`
                  : "Local lesson ($0.00 AI cost)"
            }
          >
            <Coins aria-hidden="true" className="h-3 w-3" />
            <span>
              {lesson.source === "ai"
                ? `AI (${lesson.modelUsed ?? "multimodal"})`
                : "Local"}{" "}
              · {formatUsdCost(displayedLessonCostUsd)}
            </span>
          </span>

          <span
            role="status"
            aria-live="polite"
            data-testid="lesson-save-status"
            className="font-mono text-[11px]"
            style={{
              color:
                saveState === "error"
                  ? "var(--studio-danger)"
                  : saveState === "saved"
                    ? "var(--studio-success)"
                    : "var(--studio-ink-muted)",
            }}
          >
            {saveState === "saving"
              ? "Saving..."
              : saveState === "saved"
                ? "Saved to SQLite"
                : saveState === "error"
                  ? "Save failed"
                  : `${lesson.notes.length} notes`}
          </span>
        </div>
      </div>

      {/* M12 (LOV-288): Guitar Pro, MusicXML & ASCII Tab Importer */}
      <TabImportPanel
        activeSongId={activeSong?.id ?? null}
        onImported={(imported) => handleLocalLessonGenerated(imported)}
      />

      {/* M12 (LOV-288): Multi-Track 4–8 String Switcher & Preserved Original File Badge */}
      <div
        data-testid="lesson-track-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Tracks ({lesson.tuning.length}-str)
          </span>
          {ensureLessonTracks(lesson).map((track, idx) => {
            const active = (lesson.activeTrackIndex ?? 0) === idx;
            return (
              <button
                key={track.id}
                type="button"
                data-testid={`lesson-track-btn-${idx}`}
                aria-pressed={active}
                onClick={() => {
                  const switched = switchLessonTrack(lesson, idx);
                  setSelectedNoteId(switched.notes[0]?.id ?? null);
                  commitEdit(switched);
                }}
                className="h-7 rounded-md px-2.5 text-xs font-medium"
                style={{
                  backgroundColor: active
                    ? "var(--studio-primary)"
                    : "var(--studio-well)",
                  border: `1px solid ${
                    active ? "var(--studio-primary)" : "var(--studio-border)"
                  }`,
                  color: active
                    ? "var(--studio-primary-fg)"
                    : "var(--studio-ink-secondary)",
                }}
              >
                {track.name} ({track.tuning.length}s · {track.notes.length})
              </button>
            );
          })}

          {lesson.importedSource?.originalAssetPath ? (
            <a
              href={`/api/lessons/${lesson.id}/original`}
              data-testid="lesson-original-file-link"
              className="ml-1 inline-flex h-7 items-center rounded-md px-2 font-mono text-[11px] underline"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-accent)",
              }}
            >
              Original: {lesson.importedSource.originalFileName}
            </a>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            data-testid="lesson-new-track-name"
            placeholder="New track name"
            value={newTrackName}
            onChange={(e) => setNewTrackName(e.target.value)}
            className="h-7 w-32 rounded-md px-2 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          />
          <select
            aria-label="New track tuning"
            data-testid="lesson-new-track-tuning"
            value={newTrackPresetId}
            onChange={(e) => setNewTrackPresetId(e.target.value)}
            className="h-7 rounded-md px-1.5 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {GUITAR_TUNING_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="lesson-add-track-btn"
            onClick={() => {
              const preset =
                GUITAR_TUNING_PRESETS.find((p) => p.id === newTrackPresetId) ??
                GUITAR_TUNING_PRESETS[0]!;
              const next = addLessonTrack(lesson, {
                name: newTrackName.trim() || preset.label.split("(")[0]!.trim(),
                tuning: preset.tuning,
              });
              setNewTrackName("");
              setSelectedNoteId(null);
              commitEdit(next);
            }}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <Plus aria-hidden="true" className="h-3 w-3" />
            <span>Add Track</span>
          </button>
        </div>
      </div>

      {/* M12 (LOV-288): Tab-to-Audio Bar Alignment Anchors (always visible for imported/edited tabs) */}
      <div
        data-testid="tab-audio-sync-panel"
        className="flex flex-col gap-2 rounded-xl p-3"
        style={{
          backgroundColor: "var(--studio-surface)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className="text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: "var(--studio-ink-secondary)" }}
          >
            Audio Sync Anchors (Bar → Song Audio)
          </span>
          <button
            type="button"
            data-testid="sync-anchor-use-playhead"
            onClick={() => setAnchorTimeDraft(currentTime.toFixed(3))}
            className="h-6 rounded px-2 font-mono text-[10px]"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-accent)",
            }}
          >
            Use Playhead ({currentTime.toFixed(2)}s)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <label className="flex items-center gap-1">
            <span
              className="font-mono text-[10px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Bar
            </span>
            <input
              type="number"
              data-testid="sync-anchor-bar-input"
              min={1}
              max={Math.max(1, totalBars)}
              value={anchorBarDraft}
              onChange={(e) => setAnchorBarDraft(e.target.value)}
              className="h-7 w-14 rounded px-1.5 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
          </label>
          <label className="flex items-center gap-1">
            <span
              className="font-mono text-[10px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Audio(s)
            </span>
            <input
              type="number"
              data-testid="sync-anchor-time-input"
              step={0.05}
              min={0}
              value={anchorTimeDraft}
              onChange={(e) => setAnchorTimeDraft(e.target.value)}
              className="h-7 w-20 rounded px-1.5 font-mono text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
          </label>
          <input
            type="text"
            data-testid="sync-anchor-label-input"
            placeholder="Label (e.g. Verse)"
            value={anchorLabelDraft}
            onChange={(e) => setAnchorLabelDraft(e.target.value)}
            className="h-7 min-w-[100px] flex-1 rounded px-2 text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          />
          <button
            type="button"
            data-testid="sync-anchor-add-btn"
            onClick={() => {
              const bar = Math.max(1, Math.round(Number(anchorBarDraft) || 1));
              const audioTimeSec = Math.max(0, Number(anchorTimeDraft) || 0);
              const existing = lesson.syncAnchors ?? [];
              const nextAnchors: TabAudioSyncAnchor[] = [
                ...existing.filter((a) => a.bar !== bar),
                {
                  id: `anchor-b${bar}-${Date.now().toString(36)}`,
                  bar,
                  beat: 1,
                  audioTimeSec: Number(audioTimeSec.toFixed(3)),
                  label: anchorLabelDraft.trim() || `Bar ${bar}`,
                },
              ];
              setAnchorLabelDraft("");
              commitEdit(
                applyTabAudioSyncAnchors(lesson, nextAnchors, {
                  songDurationSeconds: activeSong?.duration,
                }),
              );
            }}
            className="h-7 rounded px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            Anchor &amp; Sync
          </button>
        </div>

        {(lesson.syncAnchors?.length ?? 0) > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {lesson.syncAnchors!.map((anchor) => (
              <span
                key={anchor.id}
                data-testid={`sync-anchor-pill-${anchor.bar}`}
                className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[10px]"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-accent)",
                  color: "var(--studio-accent)",
                }}
              >
                <span>
                  Bar {anchor.bar} → {anchor.audioTimeSec.toFixed(2)}s
                  {anchor.label ? ` (${anchor.label})` : ""}
                </span>
                <button
                  type="button"
                  aria-label={`Remove Bar ${anchor.bar} sync anchor`}
                  onClick={() => {
                    const remaining = (lesson.syncAnchors ?? []).filter(
                      (a) => a.id !== anchor.id,
                    );
                    commitEdit({
                      ...lesson,
                      syncAnchors: remaining,
                    });
                  }}
                  style={{ color: "var(--studio-danger)" }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </div>

      {/* M5: Local Song-to-Lesson Transcription (Spotify Basic Pitch ML Worker + Browser Web Worker Fallback) */}
      <LocalTranscriptionPanel
        activeSong={activeSong}
        stems={activeSongStems}
        takes={activeSongTakes}
        activeSongTempoMap={activeSongTempoMap}
        onLessonGenerated={handleLocalLessonGenerated}
      />

      {/* M9 (LOV-278): Multimodal AI Song-to-Lesson Generation with DSP Cross-Validation & Local Cache */}
      <MultimodalAILessonPanel
        activeSong={activeSong}
        stems={activeSongStems}
        takes={activeSongTakes}
        onLessonGenerated={handleLocalLessonGenerated}
        onUsageLogged={() => void refreshLessonAIUsage(lesson.id)}
      />

      {/* M9 (LOV-279): Uncertain notes (< 0.7) highlight banner with one-click Propose Fix shortcut */}
      {uncertainNotes.length > 0 ? (
        <div
          data-testid="uncertain-notes-shortcut-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3.5 py-2 text-xs"
          style={{
            backgroundColor: "oklch(0.19 0.045 78 / 0.45)",
            border: "1px solid var(--studio-warning)",
            color: "var(--studio-ink)",
          }}
        >
          <div className="flex items-center gap-2">
            <AlertTriangle
              aria-hidden="true"
              className="h-4 w-4 shrink-0"
              style={{ color: "var(--studio-warning)" }}
            />
            <span>
              <strong>
                {uncertainNotes.length} uncertain note
                {uncertainNotes.length === 1 ? "" : "s"} (&lt;70% confidence)
              </strong>{" "}
              detected starting in Bar {firstUncertainBar}. Review or run AI
              Propose Fix to inspect before/after tab &amp; fretboard changes.
            </span>
          </div>
          <button
            type="button"
            data-testid="uncertain-quick-propose-fix-btn"
            onClick={() =>
              openProposeFixForBars(
                firstUncertainBar,
                firstUncertainBar,
                `Resolve uncertain note(s) in bar ${firstUncertainBar}`,
              )
            }
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold"
            style={{
              backgroundColor: "var(--studio-warning)",
              color: "#09090b",
            }}
          >
            <Wand2 aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Propose Fix (Bar {firstUncertainBar})</span>
          </button>
        </div>
      ) : null}

      {editorError ? (
        <div
          role="alert"
          className="rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "oklch(0.20 0.06 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-ink)",
          }}
        >
          {editorError}
        </div>
      ) : null}

      {/* 1. alphaTab Synced Staff & 6-String Tablature Player (LOV-264 + LOV-271 Note Error Overlay) */}
      <AlphaTabPlayer
        lesson={lesson}
        selectedNoteId={selectedNoteId}
        noteFeedback={lessonTakeSummary?.evaluatedNotes}
        onSelectNote={(noteId) => setSelectedNoteId(noteId)}
      />

      {lessonTakeSummary ? (
        <TakeSummaryCard
          title={`Lesson Take Score — ${lesson.title}`}
          subtitle={`Scored at ${speed}% speed (${Math.round(lesson.tempoMap.bpmEstimate)} BPM)`}
          summary={lessonTakeSummary}
          persistedAttemptId={persistedLessonAttemptId}
          onSelectNote={(noteId) => setSelectedNoteId(noteId)}
          compactTable
        />
      ) : null}

      {/* 2. Custom 24-Fret Interactive Fretboard with Both-Hands Fingering & Live DI Overlay (LOV-265) */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className="font-medium"
              style={{ color: "var(--studio-ink-secondary)" }}
            >
              Neck view:
            </span>
            {(["0-24", "0-12", "12-24"] as const).map((range) => (
              <button
                key={range}
                type="button"
                data-testid={`fretboard-range-${range}`}
                aria-pressed={fretRange === range}
                onClick={() => setFretRange(range)}
                className="rounded-md px-2 py-1 font-mono text-[11px]"
                style={{
                  backgroundColor:
                    fretRange === range
                      ? "var(--studio-surface-hover)"
                      : "var(--studio-rail)",
                  border: `1px solid ${
                    fretRange === range
                      ? "var(--studio-primary-text)"
                      : "var(--studio-border)"
                  }`,
                  color:
                    fretRange === range
                      ? "var(--studio-ink)"
                      : "var(--studio-ink-secondary)",
                }}
              >
                Frets {range}
              </button>
            ))}

            <button
              type="button"
              data-testid="fretboard-toggle-mode"
              aria-pressed={fretboardMode === "add-note"}
              onClick={() =>
                setFretboardMode((m) => (m === "select" ? "add-note" : "select"))
              }
              className="rounded-md px-2.5 py-1 text-[11px] font-medium"
              style={{
                backgroundColor:
                  fretboardMode === "add-note"
                    ? "var(--studio-primary)"
                    : "var(--studio-rail)",
                border: `1px solid ${
                  fretboardMode === "add-note"
                    ? "var(--studio-primary)"
                    : "var(--studio-border)"
                }`,
                color:
                  fretboardMode === "add-note"
                    ? "var(--studio-primary-fg)"
                    : "var(--studio-ink-secondary)",
              }}
            >
              {fretboardMode === "add-note"
                ? "Click Neck: Adding Notes"
                : "Click Neck: Edit Selected"}
            </button>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]">
              <input
                type="checkbox"
                checked={showNoteNames}
                onChange={(e) => setShowNoteNames(e.target.checked)}
              />
              <span style={{ color: "var(--studio-ink-secondary)" }}>
                Show note names
              </span>
            </label>
          </div>

          {playbackSnapshot?.activeCue ? (
            <div
              data-testid="lesson-active-cue"
              className="rounded-md px-2.5 py-1 text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <strong style={{ color: "var(--studio-primary-text)" }}>
                Cue:
              </strong>{" "}
              {playbackSnapshot.activeCue.text}
            </div>
          ) : null}
        </div>

        <Fretboard
          title={`Interactive 24-Fret Neck — ${lesson.title}`}
          subtitle={
            playbackSnapshot
              ? `Bar ${playbackSnapshot.currentBar} · Beat ${playbackSnapshot.beatInBar.toFixed(1)} · ${lesson.notes.length} timed notes · ${
                  playbackSnapshot.activeSection
                    ? playbackSnapshot.activeSection.name
                    : "Full lesson"
                }`
              : undefined
          }
          tuning={lesson.tuning}
          capo={lesson.capo}
          startFret={startFret}
          endFret={endFret}
          activeNotes={fretboardActiveNotes}
          upcomingNotes={fretboardUpcomingNotes}
          livePitchOverlay={livePitchOverlay}
          noteErrorOverlay={fretboardErrorOverlay}
          selectedNoteId={selectedNoteId}
          interactiveMode={fretboardMode}
          onSelectNote={(id) => setSelectedNoteId(id)}
          onFretClick={handleFretClick}
          showNoteNames={showNoteNames}
        />
      </div>

      {/* 3. Timing-Safe Manual Tab & Lesson Editor (LOV-266) */}
      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left: Inline Note Inspector */}
        <section
          data-testid="note-inspector-panel"
          className="flex flex-col gap-3 rounded-xl p-4 lg:col-span-5"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="m-0 text-sm font-semibold">
                Timing-Safe Note Inspector
              </h3>
              <p
                className="m-0 mt-0.5 text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Edits sync alphaTab &amp; fretboard immediately while preserving
                TempoMap timing.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="add-note-btn"
                onClick={handleAddNoteAtPlayhead}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium"
                style={{
                  backgroundColor: "var(--studio-primary)",
                  color: "var(--studio-primary-fg)",
                }}
              >
                <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                <span>Add Note</span>
              </button>
              {selectedNote ? (
                <button
                  type="button"
                  data-testid="delete-note-btn"
                  onClick={handleDeleteSelectedNote}
                  aria-label="Delete selected note"
                  className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium"
                  style={{
                    backgroundColor: "var(--studio-rail)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-danger)",
                  }}
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              ) : null}
            </div>
          </div>

          {selectedNote ? (
            <div className="flex flex-col gap-3">
              {/* Selected Note Identity + Quick Move to Adjacent String (Same Pitch) */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="flex items-center gap-2 font-mono text-xs">
                  <span
                    data-testid="inspector-note-pitch"
                    className="rounded px-1.5 py-0.5 font-semibold"
                    style={{
                      backgroundColor: "var(--studio-primary)",
                      color: "var(--studio-primary-fg)",
                    }}
                  >
                    {midiToNoteName(selectedNote.midiPitch)}
                  </span>
                  <span data-testid="inspector-note-pos">
                    S{selectedNote.string} / F{selectedNote.fret}
                  </span>
                  <span style={{ color: "var(--studio-ink-muted)" }}>
                    @{formatPreciseTimecode(selectedNote.startTime)}
                  </span>
                </div>

                {isNoteUncertain(selectedNote) ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="inspector-propose-fix-btn"
                      onClick={() => {
                        const noteBar = Math.max(
                          1,
                          Math.floor(selectedNote.startBeat / beatsPerBar) + 1,
                        );
                        openProposeFixForBars(noteBar, noteBar);
                      }}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        border: "1px solid var(--studio-warning)",
                        color: "var(--studio-warning)",
                      }}
                    >
                      <Sparkles aria-hidden="true" className="h-3 w-3" />
                      <span>Propose Fix</span>
                    </button>
                    <button
                      type="button"
                      data-testid="inspector-confirm-confidence"
                      onClick={() =>
                        commitEdit(
                          updateLessonNote(lesson, selectedNote.id, {
                            confidence: 1,
                            fingeringSource: "visible",
                          }),
                        )
                      }
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        backgroundColor: "var(--studio-surface)",
                        border: "1px solid var(--studio-success)",
                        color: "var(--studio-success)",
                      }}
                    >
                      <CheckCircle2 aria-hidden="true" className="h-3 w-3" />
                      <span>Mark Verified</span>
                    </button>
                  </div>
                ) : null}
              </div>

              {/* Quick "Move note to adjacent string (same pitch)" action */}
              <div className="flex flex-col gap-1.5">
                <span
                  className="text-[11px] font-medium"
                  style={{ color: "var(--studio-ink-secondary)" }}
                >
                  Quick action: Move to adjacent string (same pitch)
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="move-note-higher-string-btn"
                    disabled={!adjacentHigher}
                    onClick={() => {
                      const moved = moveNoteToAdjacentStringSamePitch(
                        lesson,
                        selectedNote.id,
                        "higher",
                      );
                      if (moved) commitEdit(moved);
                    }}
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium disabled:opacity-40"
                    style={{
                      backgroundColor: "var(--studio-rail)",
                      border: "1px solid var(--studio-border-strong)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>
                      {adjacentHigher
                        ? `Higher Str → S${adjacentHigher.string}/F${adjacentHigher.fret}`
                        : "Higher Str (N/A)"}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="move-note-lower-string-btn"
                    disabled={!adjacentLower}
                    onClick={() => {
                      const moved = moveNoteToAdjacentStringSamePitch(
                        lesson,
                        selectedNote.id,
                        "lower",
                      );
                      if (moved) commitEdit(moved);
                    }}
                    className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium disabled:opacity-40"
                    style={{
                      backgroundColor: "var(--studio-rail)",
                      border: "1px solid var(--studio-border-strong)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>
                      {adjacentLower
                        ? `Lower Str → S${adjacentLower.string}/F${adjacentLower.fret}`
                        : "Lower Str (N/A)"}
                    </span>
                  </button>
                </div>
              </div>

              {/* String & Fret Controls */}
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="inspector-string"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    String (1=high e, 6=low E)
                  </label>
                  <select
                    id="inspector-string"
                    data-testid="inspector-string-select"
                    value={selectedNote.string}
                    onChange={(e) =>
                      commitEdit(
                        updateLessonNote(
                          lesson,
                          selectedNote.id,
                          { string: Number(e.target.value) },
                          { preservePitchOnStringChange },
                        ),
                      )
                    }
                    className="h-8 rounded-md px-2 font-mono text-xs"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    {Array.from({ length: lesson.tuning.length }, (_, idx) => {
                      const str = idx + 1;
                      return (
                        <option key={str} value={str}>
                          String {str}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="inspector-fret"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Fret (0–24)
                  </label>
                  <input
                    id="inspector-fret"
                    data-testid="inspector-fret-input"
                    type="number"
                    min={0}
                    max={24}
                    value={selectedNote.fret}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        commitEdit(
                          updateLessonNote(lesson, selectedNote.id, {
                            fret: val,
                          }),
                        );
                      }
                    }}
                    className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  />
                </div>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-[11px]">
                <input
                  type="checkbox"
                  data-testid="inspector-preserve-pitch"
                  checked={preservePitchOnStringChange}
                  onChange={(e) =>
                    setPreservePitchOnStringChange(e.target.checked)
                  }
                />
                <span style={{ color: "var(--studio-ink-secondary)" }}>
                  Preserve MIDI pitch automatically when changing string
                </span>
              </label>

              {/* Timing Controls (Start Beat + Nudge + Duration) */}
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="inspector-start-beat"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Start Beat (TempoMap-locked)
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      data-testid="inspector-nudge-left"
                      aria-label="Move note earlier by half beat"
                      onClick={() =>
                        commitEdit(
                          nudgeLessonNoteBeat(lesson, selectedNote.id, -0.5),
                        )
                      }
                      className="h-8 rounded-md px-2 font-mono text-xs"
                      style={{
                        backgroundColor: "var(--studio-rail)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink)",
                      }}
                    >
                      -½
                    </button>
                    <input
                      id="inspector-start-beat"
                      data-testid="inspector-start-beat-input"
                      type="number"
                      step={0.25}
                      min={0}
                      value={selectedNote.startBeat}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val >= 0) {
                          commitEdit(
                            updateLessonNote(lesson, selectedNote.id, {
                              startBeat: val,
                            }),
                          );
                        }
                      }}
                      className="h-8 w-full rounded-md px-2 font-mono text-xs tabular-nums"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink)",
                      }}
                    />
                    <button
                      type="button"
                      data-testid="inspector-nudge-right"
                      aria-label="Move note later by half beat"
                      onClick={() =>
                        commitEdit(
                          nudgeLessonNoteBeat(lesson, selectedNote.id, 0.5),
                        )
                      }
                      className="h-8 rounded-md px-2 font-mono text-xs"
                      style={{
                        backgroundColor: "var(--studio-rail)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink)",
                      }}
                    >
                      +½
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="inspector-duration"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Duration (beats)
                  </label>
                  <select
                    id="inspector-duration"
                    data-testid="inspector-duration-select"
                    value={selectedNote.durationBeats}
                    onChange={(e) =>
                      commitEdit(
                        updateLessonNote(lesson, selectedNote.id, {
                          durationBeats: Number(e.target.value),
                        }),
                      )
                    }
                    className="h-8 rounded-md px-2 font-mono text-xs"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    {DURATION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Left & Right Hand Fingering + Fingering Source */}
              <div className="grid grid-cols-3 gap-2">
                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="inspector-left-finger"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Left Hand
                  </label>
                  <select
                    id="inspector-left-finger"
                    data-testid="inspector-left-finger-select"
                    value={
                      selectedNote.leftFinger !== undefined
                        ? String(selectedNote.leftFinger)
                        : ""
                    }
                    onChange={(e) => {
                      const match = LEFT_FINGERS.find(
                        (f) => f.value === e.target.value,
                      );
                      commitEdit(
                        updateLessonNote(lesson, selectedNote.id, {
                          leftFinger: match?.parsed,
                        }),
                      );
                    }}
                    className="h-8 rounded-md px-1.5 text-xs"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    {LEFT_FINGERS.map((f) => (
                      <option key={f.value || "none"} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="inspector-right-finger"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Right Hand
                  </label>
                  <select
                    id="inspector-right-finger"
                    data-testid="inspector-right-finger-select"
                    value={selectedNote.rightFinger ?? ""}
                    onChange={(e) => {
                      const match = RIGHT_FINGERS.find(
                        (f) => f.value === e.target.value,
                      );
                      commitEdit(
                        updateLessonNote(lesson, selectedNote.id, {
                          rightFinger: match?.parsed,
                        }),
                      );
                    }}
                    className="h-8 rounded-md px-1.5 text-xs"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    {RIGHT_FINGERS.map((f) => (
                      <option key={f.value || "none"} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="inspector-confidence-source"
                    className="text-[11px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Confidence
                  </label>
                  <select
                    id="inspector-confidence-source"
                    data-testid="inspector-source-select"
                    value={selectedNote.fingeringSource ?? "inferred"}
                    onChange={(e) => {
                      const src = e.target.value as FingeringSource;
                      commitEdit(
                        updateLessonNote(lesson, selectedNote.id, {
                          fingeringSource: src,
                          confidence:
                            src === "visible"
                              ? Math.max(0.92, selectedNote.confidence)
                              : src === "uncertain"
                                ? Math.min(0.65, selectedNote.confidence)
                                : Math.max(0.8, selectedNote.confidence),
                        }),
                      );
                    }}
                    className="h-8 rounded-md px-1.5 text-xs"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    <option value="visible">Visible</option>
                    <option value="inferred">Inferred</option>
                    <option value="uncertain">Uncertain</option>
                  </select>
                </div>
              </div>

              {/* Articulation Tags */}
              <div className="flex flex-col gap-1.5">
                <span
                  className="text-[11px]"
                  style={{ color: "var(--studio-ink-muted)" }}
                >
                  Articulations
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {ARTICULATION_TAGS.map((tag) => {
                    const active = selectedNote.techniques.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        data-testid={`inspector-tech-${tag.id}`}
                        aria-pressed={active}
                        onClick={() => handleToggleTechnique(tag.id)}
                        className="rounded-md px-2 py-1 text-[11px] font-medium transition-colors duration-100"
                        style={{
                          backgroundColor: active
                            ? "var(--studio-primary)"
                            : "var(--studio-rail)",
                          border: `1px solid ${
                            active
                              ? "var(--studio-primary)"
                              : "var(--studio-border)"
                          }`,
                          color: active
                            ? "var(--studio-primary-fg)"
                            : "var(--studio-ink-secondary)",
                        }}
                      >
                        {tag.label}
                      </button>
                    );
                  })}
                </div>

                {selectedNote.techniques.includes("bend") ? (
                  <div
                    data-testid="bend-curve-editor"
                    className="mt-1.5 flex flex-col gap-2 rounded-lg p-2.5"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <label
                          htmlFor="inspector-bend-semitones"
                          className="text-[11px] font-medium"
                          style={{ color: "var(--studio-ink-secondary)" }}
                        >
                          Bend Peak:
                        </label>
                        <select
                          id="inspector-bend-semitones"
                          data-testid="inspector-bend-semitones"
                          value={selectedNote.bendSemitones ?? 2}
                          onChange={(e) => {
                            const semi = Number(e.target.value);
                            commitEdit(
                              updateLessonNote(lesson, selectedNote.id, {
                                bendSemitones: semi,
                                bendCurve: [
                                  { position: 0, semitones: 0 },
                                  { position: 0.4, semitones: semi },
                                  { position: 1, semitones: semi },
                                ],
                              }),
                            );
                          }}
                          className="h-7 rounded-md px-2 font-mono text-xs"
                          style={{
                            backgroundColor: "var(--studio-surface)",
                            border: "1px solid var(--studio-border)",
                            color: "var(--studio-ink)",
                          }}
                        >
                          <option value={0.5}>Quarter (0.5 st)</option>
                          <option value={1}>Half-step (1 st)</option>
                          <option value={1.5}>3/4 step (1.5 st)</option>
                          <option value={2}>Whole-step (2 st)</option>
                          <option value={3}>1.5-step (3 st)</option>
                          <option value={4}>2-step (4 st)</option>
                        </select>
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        {(
                          [
                            { id: "half_bend", label: "½" },
                            { id: "whole_bend", label: "Full" },
                            { id: "bend_release", label: "Bend+Rel" },
                            { id: "pre_bend_release", label: "Pre+Rel" },
                          ] as const satisfies ReadonlyArray<{
                            id: BendCurvePresetId;
                            label: string;
                          }>
                        ).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            data-testid={`bend-preset-${p.id}`}
                            onClick={() => {
                              const preset = createBendCurvePreset(p.id);
                              commitEdit(
                                updateLessonNote(lesson, selectedNote.id, {
                                  bendSemitones: preset.bendSemitones,
                                  bendCurve: preset.bendCurve,
                                }),
                              );
                            }}
                            className="h-6 rounded px-1.5 font-mono text-[10px]"
                            style={{
                              backgroundColor: "var(--studio-surface)",
                              border: "1px solid var(--studio-border)",
                              color: "var(--studio-ink-secondary)",
                            }}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Multi-point Bend/Release Curve SVG Preview + Point Editor */}
                    {(() => {
                      const activeCurve: BendCurvePoint[] =
                        selectedNote.bendCurve && selectedNote.bendCurve.length >= 2
                          ? selectedNote.bendCurve
                          : [
                              { position: 0, semitones: 0 },
                              { position: 0.4, semitones: selectedNote.bendSemitones ?? 2 },
                              { position: 1, semitones: selectedNote.bendSemitones ?? 2 },
                            ];
                      const maxSemi = Math.max(
                        2,
                        ...activeCurve.map((pt) => pt.semitones),
                      );
                      const svgPoints = activeCurve
                        .map((pt) => {
                          const x = 8 + pt.position * 184;
                          const y = 44 - (pt.semitones / maxSemi) * 34;
                          return `${x.toFixed(1)},${y.toFixed(1)}`;
                        })
                        .join(" ");

                      return (
                        <div className="flex flex-col gap-1.5">
                          <svg
                            viewBox="0 0 200 52"
                            className="h-12 w-full rounded"
                            style={{ backgroundColor: "var(--studio-surface)" }}
                            aria-label="Bend release curve preview"
                          >
                            <line
                              x1="8"
                              y1="44"
                              x2="192"
                              y2="44"
                              stroke="var(--studio-border)"
                              strokeDasharray="3 3"
                            />
                            <polyline
                              fill="none"
                              stroke="var(--studio-accent)"
                              strokeWidth="2.2"
                              points={svgPoints}
                            />
                            {activeCurve.map((pt, idx) => {
                              const cx = 8 + pt.position * 184;
                              const cy = 44 - (pt.semitones / maxSemi) * 34;
                              return (
                                <circle
                                  key={idx}
                                  cx={cx}
                                  cy={cy}
                                  r="3.2"
                                  fill="var(--studio-primary)"
                                />
                              );
                            })}
                          </svg>

                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            {activeCurve.map((pt, idx) => (
                              <div
                                key={idx}
                                className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono"
                                style={{
                                  backgroundColor: "var(--studio-surface)",
                                  border: "1px solid var(--studio-border)",
                                }}
                              >
                                <span>{Math.round(pt.position * 100)}%</span>
                                <input
                                  type="number"
                                  aria-label={`Bend point ${idx + 1} semitones`}
                                  data-testid={`bend-point-semi-${idx}`}
                                  step={0.5}
                                  min={0}
                                  max={4}
                                  value={pt.semitones}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    if (!Number.isFinite(val)) return;
                                    const nextCurve = activeCurve.map((p, i) =>
                                      i === idx
                                        ? { ...p, semitones: Math.max(0, Math.min(4, val)) }
                                        : p,
                                    );
                                    const peak = Math.max(
                                      0.5,
                                      ...nextCurve.map((p) => p.semitones),
                                    );
                                    commitEdit(
                                      updateLessonNote(lesson, selectedNote.id, {
                                        bendCurve: nextCurve,
                                        bendSemitones: peak,
                                      }),
                                    );
                                  }}
                                  className="h-5 w-11 rounded px-1 text-center text-[10px]"
                                  style={{
                                    backgroundColor: "var(--studio-well)",
                                    color: "var(--studio-ink)",
                                  }}
                                />
                                <span>st</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : null}

                {/* Slide / Vibrato / Grace Sub-Options */}
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {selectedNote.techniques.includes("slide") ? (
                    <label className="flex items-center gap-1.5 text-[11px]">
                      <span style={{ color: "var(--studio-ink-muted)" }}>
                        Slide:
                      </span>
                      <select
                        data-testid="inspector-slide-type"
                        value={selectedNote.slideType ?? "legato"}
                        onChange={(e) =>
                          commitEdit(
                            updateLessonNote(lesson, selectedNote.id, {
                              slideType: e.target.value as SlideType,
                            }),
                          )
                        }
                        className="h-7 rounded-md px-1.5 text-xs"
                        style={{
                          backgroundColor: "var(--studio-well)",
                          border: "1px solid var(--studio-border)",
                          color: "var(--studio-ink)",
                        }}
                      >
                        <option value="legato">Legato Slide (sl)</option>
                        <option value="shift">Shift Slide (ss)</option>
                        <option value="into_from_below">Slide In Below</option>
                        <option value="into_from_above">Slide In Above</option>
                        <option value="out_down">Slide Out Down</option>
                        <option value="out_up">Slide Out Up</option>
                      </select>
                    </label>
                  ) : null}

                  {selectedNote.techniques.includes("vibrato") ? (
                    <label className="flex items-center gap-1.5 text-[11px]">
                      <span style={{ color: "var(--studio-ink-muted)" }}>
                        Vibrato:
                      </span>
                      <select
                        data-testid="inspector-vibrato-style"
                        value={selectedNote.vibratoStyle ?? "slight"}
                        onChange={(e) =>
                          commitEdit(
                            updateLessonNote(lesson, selectedNote.id, {
                              vibratoStyle: e.target.value as VibratoStyle,
                            }),
                          )
                        }
                        className="h-7 rounded-md px-1.5 text-xs"
                        style={{
                          backgroundColor: "var(--studio-well)",
                          border: "1px solid var(--studio-border)",
                          color: "var(--studio-ink)",
                        }}
                      >
                        <option value="slight">Standard (v)</option>
                        <option value="wide">Wide (vw)</option>
                      </select>
                    </label>
                  ) : null}

                  {selectedNote.techniques.includes("grace") ? (
                    <label className="flex items-center gap-1.5 text-[11px]">
                      <span style={{ color: "var(--studio-ink-muted)" }}>
                        Grace:
                      </span>
                      <select
                        data-testid="inspector-grace-type"
                        value={selectedNote.graceType ?? "before_beat"}
                        onChange={(e) =>
                          commitEdit(
                            updateLessonNote(lesson, selectedNote.id, {
                              graceType: e.target.value as GraceType,
                            }),
                          )
                        }
                        className="h-7 rounded-md px-1.5 text-xs"
                        style={{
                          backgroundColor: "var(--studio-well)",
                          border: "1px solid var(--studio-border)",
                          color: "var(--studio-ink)",
                        }}
                      >
                        <option value="before_beat">Before Beat</option>
                        <option value="on_beat">On Beat</option>
                      </select>
                    </label>
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <p
              className="m-0 text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Select any note in the table or on the fretboard, or click{" "}
              <strong>Add Note</strong> to insert one at the playhead.
            </p>
          )}
        </section>

        {/* Right: Interactive Note List Table */}
        <section
          data-testid="lesson-notes-table-panel"
          className="flex flex-col gap-3 rounded-xl p-4 lg:col-span-7"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 text-sm font-semibold">
              Timed Tab Notes ({lesson.notes.length})
            </h3>
            <span
              className="font-mono text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              {totalBars} bars · Click row to inspect &amp; seek
            </span>
          </div>

          <div className="max-h-[340px] overflow-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr
                  style={{
                    borderBottom: "1px solid var(--studio-border)",
                    color: "var(--studio-ink-muted)",
                  }}
                >
                  <th scope="col" className="py-2 pr-2 font-medium">
                    Beat
                  </th>
                  <th scope="col" className="py-2 pr-2 font-medium">
                    Str / Fret
                  </th>
                  <th scope="col" className="py-2 pr-2 font-medium">
                    Pitch
                  </th>
                  <th scope="col" className="py-2 pr-2 font-medium">
                    Fingering
                  </th>
                  <th scope="col" className="py-2 pr-2 font-medium">
                    Tech
                  </th>
                  <th scope="col" className="py-2 text-right font-medium">
                    Conf
                  </th>
                </tr>
              </thead>
              <tbody>
                {lesson.notes.map((note) => {
                  const isSelected = note.id === selectedNoteId;
                  const uncertain = isNoteUncertain(note);
                  return (
                    <tr
                      key={note.id}
                      data-testid={`lesson-note-row-${note.id}`}
                      onClick={() => {
                        setSelectedNoteId(note.id);
                        seek(note.startTime);
                      }}
                      className="cursor-pointer transition-colors duration-100"
                      style={{
                        borderBottom: "1px solid var(--studio-border)",
                        backgroundColor: isSelected
                          ? "var(--studio-surface-hover)"
                          : "transparent",
                      }}
                    >
                      <td className="py-1.5 pr-2 font-mono tabular-nums">
                        {note.startBeat.toFixed(2)}
                      </td>
                      <td className="py-1.5 pr-2 font-mono font-medium tabular-nums">
                        S{note.string} / F{note.fret}
                      </td>
                      <td className="py-1.5 pr-2 font-mono">
                        {midiToNoteName(note.midiPitch)}
                      </td>
                      <td
                        className="py-1.5 pr-2 font-mono"
                        style={{ color: "var(--studio-ink-secondary)" }}
                      >
                        L:{note.leftFinger ?? "-"} R:{note.rightFinger ?? "-"}
                      </td>
                      <td
                        className="py-1.5 pr-2 font-mono text-[11px]"
                        style={{ color: "var(--studio-primary-text)" }}
                      >
                        {note.techniques.length > 0
                          ? note.techniques.join(", ")
                          : "—"}
                      </td>
                      <td
                        className="py-1.5 text-right font-mono tabular-nums"
                        style={{
                          color: uncertain
                            ? "var(--studio-warning)"
                            : "var(--studio-success)",
                        }}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <span>
                            {uncertain ? "? " : ""}
                            {Math.round(note.confidence * 100)}%
                          </span>
                          {note.confidence < 0.7 ? (
                            <button
                              type="button"
                              data-testid={`row-propose-fix-${note.id}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                const noteBar = Math.max(
                                  1,
                                  Math.floor(note.startBeat / beatsPerBar) + 1,
                                );
                                openProposeFixForBars(noteBar, noteBar);
                              }}
                              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                backgroundColor: "var(--studio-rail)",
                                border: "1px solid var(--studio-warning)",
                                color: "var(--studio-warning)",
                              }}
                            >
                              Fix
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* 4. Section Boundaries & Inline Practice Cues Editors */}
      <div className="grid gap-5 lg:grid-cols-2">
        {/* Section Boundaries Editor */}
        <section
          data-testid="lesson-sections-editor"
          className="flex flex-col gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <h3 className="m-0 text-sm font-semibold">
            Lesson Sections ({lesson.sections.length})
          </h3>

          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {lesson.sections.map((section) => (
              <li
                key={section.id}
                data-testid={`lesson-section-row-${section.id}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <input
                    type="text"
                    aria-label={`Section name for ${section.name}`}
                    value={section.name}
                    onChange={(e) =>
                      commitEdit(
                        updateLessonSection(lesson, section.id, {
                          name: e.target.value,
                        }),
                      )
                    }
                    className="h-7 min-w-[140px] flex-1 rounded px-2 text-xs font-medium"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  />
                  <div className="flex items-center gap-1 font-mono text-[11px]">
                    <input
                      type="number"
                      step={0.1}
                      min={0}
                      aria-label={`Start time for ${section.name}`}
                      value={section.startTime}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val >= 0) {
                          commitEdit(
                            updateLessonSection(lesson, section.id, {
                              startTime: val,
                            }),
                          );
                        }
                      }}
                      className="h-7 w-16 rounded px-1.5 text-xs tabular-nums"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink)",
                      }}
                    />
                    <span style={{ color: "var(--studio-ink-muted)" }}>–</span>
                    <input
                      type="number"
                      step={0.1}
                      min={section.startTime}
                      aria-label={`End time for ${section.name}`}
                      value={section.endTime}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          commitEdit(
                            updateLessonSection(lesson, section.id, {
                              endTime: val,
                            }),
                          );
                        }
                      }}
                      className="h-7 w-16 rounded px-1.5 text-xs tabular-nums"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink)",
                      }}
                    />
                    <span style={{ color: "var(--studio-ink-muted)" }}>s</span>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setLoopBounds(section.startTime, section.endTime);
                      setLoopEnabled(true);
                      seek(section.startTime);
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded px-2 text-xs font-medium"
                    style={{
                      backgroundColor: "var(--studio-surface-hover)",
                      border: "1px solid var(--studio-border-strong)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    <Repeat aria-hidden="true" className="h-3 w-3" />
                    <span>Loop</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete section ${section.name}`}
                    onClick={() =>
                      commitEdit(deleteLessonSection(lesson, section.id))
                    }
                    className="flex h-7 w-7 items-center justify-center rounded"
                    style={{
                      backgroundColor: "var(--studio-surface)",
                      color: "var(--studio-ink-muted)",
                    }}
                  >
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>

          <form
            onSubmit={handleAddSection}
            aria-label="Add lesson section"
            className="flex flex-wrap items-end gap-2 pt-1"
          >
            <div className="flex min-w-[130px] flex-1 flex-col gap-1">
              <label
                htmlFor="new-section-name"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                New section name
              </label>
              <input
                id="new-section-name"
                data-testid="new-section-name-input"
                type="text"
                value={newSectionName}
                onChange={(e) => setNewSectionName(e.target.value)}
                placeholder="e.g. Turnaround"
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor="new-section-start"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Start (s)
              </label>
              <input
                id="new-section-start"
                data-testid="new-section-start-input"
                type="number"
                step={0.1}
                min={0}
                value={newSectionStart}
                onChange={(e) => setNewSectionStart(e.target.value)}
                className="h-8 w-16 rounded-md px-2 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                htmlFor="new-section-end"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                End (s)
              </label>
              <input
                id="new-section-end"
                data-testid="new-section-end-input"
                type="number"
                step={0.1}
                min={0}
                value={newSectionEnd}
                onChange={(e) => setNewSectionEnd(e.target.value)}
                className="h-8 w-16 rounded-md px-2 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>
            <button
              type="submit"
              data-testid="add-section-btn"
              className="inline-flex h-8 items-center gap-1 rounded-md px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Add</span>
            </button>
          </form>
        </section>

        {/* Inline Practice Cues Editor */}
        <section
          data-testid="lesson-cues-editor"
          className="flex flex-col gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
          }}
        >
          <h3 className="m-0 text-sm font-semibold">
            Inline Practice Cues ({lesson.cues.length})
          </h3>

          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {lesson.cues.map((cue, idx) => (
              <li
                key={`cue-${idx}-${cue.time}`}
                data-testid={`lesson-cue-row-${idx}`}
                className="flex flex-wrap items-center gap-2 rounded-lg px-3 py-2"
                style={{
                  backgroundColor: "var(--studio-rail)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <button
                  type="button"
                  onClick={() => seek(cue.time)}
                  className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-primary-text)",
                  }}
                >
                  {cue.bar ? `Bar ${cue.bar}` : formatPreciseTimecode(cue.time)}
                </button>
                <input
                  type="text"
                  aria-label={`Practice cue ${idx + 1} text`}
                  value={cue.text}
                  onChange={(e) =>
                    commitEdit(
                      updateLessonCue(lesson, idx, { text: e.target.value }),
                    )
                  }
                  className="h-7 min-w-[160px] flex-1 rounded px-2 text-xs"
                  style={{
                    backgroundColor: "var(--studio-well)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink)",
                  }}
                />
                <button
                  type="button"
                  aria-label={`Delete practice cue ${idx + 1}`}
                  onClick={() => commitEdit(deleteLessonCue(lesson, idx))}
                  className="flex h-7 w-7 items-center justify-center rounded"
                  style={{
                    backgroundColor: "var(--studio-surface)",
                    color: "var(--studio-ink-muted)",
                  }}
                >
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>

          <form
            onSubmit={handleAddCue}
            aria-label="Add practice cue"
            className="flex flex-wrap items-end gap-2 pt-1"
          >
            <div className="flex flex-col gap-1">
              <label
                htmlFor="new-cue-bar"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Bar
              </label>
              <input
                id="new-cue-bar"
                data-testid="new-cue-bar-input"
                type="number"
                min={1}
                max={Math.max(1, totalBars)}
                value={newCueBar}
                onChange={(e) => setNewCueBar(e.target.value)}
                className="h-8 w-16 rounded-md px-2 font-mono text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>
            <div className="flex min-w-[160px] flex-1 flex-col gap-1">
              <label
                htmlFor="new-cue-text"
                className="text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Practice cue instruction
              </label>
              <input
                id="new-cue-text"
                data-testid="new-cue-text-input"
                type="text"
                value={newCueText}
                onChange={(e) => setNewCueText(e.target.value)}
                placeholder="e.g. Anchor ring finger before bend"
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink)",
                }}
              />
            </div>
            <button
              type="submit"
              data-testid="add-cue-btn"
              className="inline-flex h-8 items-center gap-1 rounded-md px-3 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Add Cue</span>
            </button>
          </form>
        </section>
      </div>
      {/* M9 (LOV-279): AI Propose Fix Before/After Diff & Audition Dialog */}
      <ProposeFixDialog
        open={proposeFixOpen}
        lesson={lesson}
        initialStartBar={proposeFixRange.startBar}
        initialEndBar={proposeFixRange.endBar}
        initialHint={proposeFixRange.hint}
        onClose={() => setProposeFixOpen(false)}
        onAcceptFix={(updatedLesson) => {
          commitEdit(updatedLesson);
          void refreshLessonAIUsage(updatedLesson.id);
        }}
        onUsageLogged={() => void refreshLessonAIUsage(lesson.id)}
      />
    </div>
  );
}
