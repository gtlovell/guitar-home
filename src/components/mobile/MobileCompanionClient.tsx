"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Activity,
  CalendarCheck2,
  CheckCircle2,
  Circle,
  Compass,
  Download,
  FileText,
  Flame,
  Laptop,
  Music2,
  Play,
  Smartphone,
  Sparkles,
  Square,
  Star,
  TrendingUp,
} from "lucide-react";
import {
  buildLessonExportSlug,
  buildPrintableTabLayout,
  exportLessonToTabPdf,
  midiToNoteName,
  serializeGlessonDocument,
  type CleanTempoCeiling,
  type DailyPlanBlock,
  type DailyPracticePlan,
  type EndOfSessionSummary,
  type LessonDocument,
  type PersistedCoachReview,
  type Phrase,
  type PracticeConsistencyMetrics,
  type Progression,
  type ReviewItemUrgency,
  type SkillBalanceRadarPoint,
  type TechniqueTrendPoint,
} from "@/core";
import { SkillRadarChart } from "@/components/progress/SkillRadarChart";
import { ensureStudioAudioContextRunning } from "@/lib/audio/audio-context";

type CompanionTab = "today" | "progress" | "lessons" | "phrases";

interface TodayApiPayload {
  plan: DailyPracticePlan;
  summary: EndOfSessionSummary;
  consistency: PracticeConsistencyMetrics;
  reviewQueue: Array<ReviewItemUrgency & { label: string }>;
  latestCoachReview?: PersistedCoachReview | null;
}

interface ProgressApiPayload {
  sessionCount: number;
  attemptCount: number;
  scoredAttemptCount: number;
  consistency: PracticeConsistencyMetrics;
  cleanTempoCeilings: CleanTempoCeiling[];
  highestCeilingBpm: number | null;
  weeklyTrends: TechniqueTrendPoint[];
  recentAttemptTrends: TechniqueTrendPoint[];
  skillRadar: SkillBalanceRadarPoint[];
  averageOverallScore: number | null;
  dueReviewCount: number;
}

interface LessonListItem {
  lesson: LessonDocument;
  isDemo: boolean;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const COMPANION_TABS: readonly {
  id: CompanionTab;
  label: string;
  icon: typeof CalendarCheck2;
}[] = [
  { id: "today", label: "Today", icon: CalendarCheck2 },
  { id: "progress", label: "Progress", icon: Compass },
  { id: "lessons", label: "Lessons", icon: Music2 },
  { id: "phrases", label: "Phrases", icon: Sparkles },
] as const;

const LISTEN_SPEEDS = [50, 60, 75, 100] as const;

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function parseCompanionTab(value: string | null): CompanionTab {
  if (
    value === "today" ||
    value === "progress" ||
    value === "lessons" ||
    value === "phrases"
  ) {
    return value;
  }
  return "today";
}

function extractPhraseNotePreview(phrase: Phrase): Array<{
  midi: number;
  string: number;
  fret: number;
  startBeat: number;
  durationBeats: number;
}> {
  const out: Array<{
    midi: number;
    string: number;
    fret: number;
    startBeat: number;
    durationBeats: number;
  }> = [];
  for (const raw of phrase.notes_json) {
    const midi = Number(raw.midiPitch ?? raw.midi ?? 64);
    const string = Number(raw.string ?? 3);
    const fret = Number(raw.fret ?? 5);
    const startBeat = Number(raw.startBeat ?? out.length * 0.5);
    const durationBeats = Math.max(0.2, Number(raw.durationBeats ?? 0.5));
    if (Number.isFinite(midi)) {
      out.push({ midi, string, fret, startBeat, durationBeats });
    }
  }
  return out;
}

export function MobileCompanionClient() {
  const searchParams = useSearchParams();
  const [activeTab, setActiveTab] = useState<CompanionTab>(() =>
    parseCompanionTab(searchParams.get("tab")),
  );
  const [todayData, setTodayData] = useState<TodayApiPayload | null>(null);
  const [progressData, setProgressData] = useState<ProgressApiPayload | null>(
    null,
  );
  const [lessons, setLessons] = useState<LessonListItem[]>([]);
  const [selectedLessonId, setSelectedLessonId] = useState<string | null>(null);
  const [phrases, setPhrases] = useState<Phrase[]>([]);
  const [progressions, setProgressions] = useState<Progression[]>([]);
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(true);
  const [listenSpeed, setListenSpeed] = useState<number>(75);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isStandalone, setIsStandalone] = useState<boolean>(false);
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  const playbackTimersRef = useRef<number[]>([]);

  useEffect(() => {
    const paramTab = searchParams.get("tab");
    if (paramTab) {
      setActiveTab(parseCompanionTab(paramTab));
    }
  }, [searchParams]);

  // Standard cross-browser standalone display-mode detection & optional beforeinstallprompt
  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia?.("(display-mode: standalone)");
    setIsStandalone(Boolean(media?.matches));

    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setDeferredInstallPrompt(event as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
    };
  }, []);

  const stopPreviewPlayback = useCallback(() => {
    for (const timer of playbackTimersRef.current) {
      window.clearTimeout(timer);
    }
    playbackTimersRef.current = [];
    setPlayingId(null);
  }, []);

  useEffect(() => {
    return () => stopPreviewPlayback();
  }, [stopPreviewPlayback]);

  // Hydrate all companion review datasets in parallel
  const hydrateCompanion = useCallback(async () => {
    setLoading(true);
    try {
      const [todayRes, progressRes, lessonsRes, phrasesRes, progsRes] =
        await Promise.all([
          fetch("/api/today", { cache: "no-store" }),
          fetch("/api/progress", { cache: "no-store" }),
          fetch("/api/lessons?includeDemo=true", { cache: "no-store" }),
          fetch("/api/phrases?limit=40", { cache: "no-store" }),
          fetch("/api/progressions", { cache: "no-store" }),
        ]);

      if (todayRes.ok) {
        setTodayData((await todayRes.json()) as TodayApiPayload);
      }
      if (progressRes.ok) {
        setProgressData((await progressRes.json()) as ProgressApiPayload);
      }
      if (lessonsRes.ok) {
        const payload = (await lessonsRes.json()) as {
          lessons: LessonListItem[];
        };
        setLessons(payload.lessons);
        if (payload.lessons.length > 0) {
          setSelectedLessonId((prev) => prev ?? payload.lessons[0]!.lesson.id);
        }
      }
      if (phrasesRes.ok) {
        const payload = (await phrasesRes.json()) as { phrases: Phrase[] };
        setPhrases(payload.phrases);
        if (!payload.phrases.some((p) => p.favorite)) {
          setFavoritesOnly(false);
        }
      }
      if (progsRes.ok) {
        const payload = (await progsRes.json()) as {
          progressions: Progression[];
        };
        setProgressions(payload.progressions);
      }
    } catch {
      // Offline cache fallback handled by SW when installed
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrateCompanion();
  }, [hydrateCompanion]);

  const handleTogglePlanBlock = async (block: DailyPlanBlock) => {
    try {
      const res = await fetch("/api/today/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "toggle_block",
          blockId: block.id,
          completed: !block.completed,
        }),
      });
      if (res.ok) {
        const updated = (await res.json()) as TodayApiPayload;
        setTodayData((prev) => ({
          ...(prev ?? updated),
          ...updated,
        }));
      }
    } catch {
      setStatusNote("Offline: reconnect to sync Today plan updates.");
    }
  };

  const handleToggleFavoritePhrase = async (phrase: Phrase) => {
    const nextFav = !phrase.favorite;
    setPhrases((prev) =>
      prev.map((p) => (p.id === phrase.id ? { ...p, favorite: nextFav } : p)),
    );
    try {
      await fetch(`/api/phrases/${phrase.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: nextFav }),
      });
    } catch {
      // Revert on failure
      setPhrases((prev) =>
        prev.map((p) =>
          p.id === phrase.id ? { ...p, favorite: phrase.favorite } : p,
        ),
      );
    }
  };

  const playNoteSequence = useCallback(
    async (
      id: string,
      bpm: number,
      notes: Array<{ midi: number; startBeat: number; durationBeats: number }>,
    ) => {
      if (playingId === id) {
        stopPreviewPlayback();
        return;
      }
      stopPreviewPlayback();
      const ctx = await ensureStudioAudioContextRunning();
      if (!ctx || notes.length === 0) return;

      setPlayingId(id);
      const secPerBeat = (60 / Math.max(40, bpm)) / (listenSpeed / 100);
      const startOffset = ctx.currentTime + 0.04;
      let maxEndSec = 0;

      for (const note of notes.slice(0, 32)) {
        const t0 = startOffset + note.startBeat * secPerBeat;
        const dur = Math.max(0.1, Math.min(1.6, note.durationBeats * secPerBeat));
        maxEndSec = Math.max(maxEndSec, note.startBeat * secPerBeat + dur);

        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(midiToHz(note.midi), t0);
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(2400, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(0.14, t0 + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      }

      const timer = window.setTimeout(() => {
        setPlayingId(null);
      }, Math.ceil((maxEndSec + 0.15) * 1000));
      playbackTimersRef.current.push(timer);
    },
    [listenSpeed, playingId, stopPreviewPlayback],
  );

  const triggerDownload = (blob: Blob, filename: string, note: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusNote(note);
  };

  const handleExportGlesson = (lesson: LessonDocument) => {
    const json = serializeGlessonDocument(lesson);
    const filename = `${buildLessonExportSlug(lesson.title)}.glesson`;
    triggerDownload(
      new Blob([json], { type: "application/json;charset=utf-8" }),
      filename,
      `Exported ${filename}`,
    );
  };

  const handleExportPdf = (lesson: LessonDocument) => {
    const bytes = exportLessonToTabPdf(lesson);
    const filename = `${buildLessonExportSlug(lesson.title)}-tab.pdf`;
    triggerDownload(
      new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
      filename,
      `Exported ${filename}`,
    );
  };

  const selectedLesson = useMemo(
    () =>
      lessons.find((item) => item.lesson.id === selectedLessonId)?.lesson ??
      lessons[0]?.lesson ??
      null,
    [lessons, selectedLessonId],
  );

  const selectedLessonLayout = useMemo(
    () => (selectedLesson ? buildPrintableTabLayout(selectedLesson, { barsPerSystem: 2 }) : null),
    [selectedLesson],
  );

  const progressionMap = useMemo(() => {
    const map = new Map<string, Progression>();
    for (const p of progressions) map.set(p.id, p);
    return map;
  }, [progressions]);

  const visiblePhrases = useMemo(
    () => (favoritesOnly ? phrases.filter((p) => p.favorite) : phrases),
    [phrases, favoritesOnly],
  );

  const trendPoints = useMemo(() => {
    const raw =
      progressData?.recentAttemptTrends.length
        ? progressData.recentAttemptTrends
        : progressData?.weeklyTrends ?? [];
    return raw.slice(-8);
  }, [progressData]);

  return (
    <div
      data-testid="mobile-companion-root"
      className="mx-auto flex w-full max-w-[600px] flex-col gap-4 pb-6"
      style={{ containerType: "inline-size" }}
    >
      {/* Mobile Companion Header */}
      <header className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Smartphone aria-hidden="true" className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h1 className="m-0 text-lg font-semibold tracking-tight">
                Mobile Companion
              </h1>
              <p
                className="m-0 text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Away-from-desk review, listening &amp; daily planning
              </p>
            </div>
          </div>

          {deferredInstallPrompt ? (
            <button
              type="button"
              data-testid="pwa-install-btn"
              onClick={async () => {
                await deferredInstallPrompt.prompt();
                await deferredInstallPrompt.userChoice;
                setDeferredInstallPrompt(null);
              }}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <Download aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Install PWA</span>
            </button>
          ) : (
            <span
              data-testid="pwa-status-pill"
              className="rounded-full px-2.5 py-1 font-mono text-[10px]"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: isStandalone
                  ? "var(--studio-success)"
                  : "var(--studio-ink-secondary)",
              }}
            >
              {isStandalone ? "Installed PWA" : "PWA Ready"}
            </span>
          )}
        </div>

        {/* Desktop-Studio vs Mobile-Review Scope Note */}
        <aside
          aria-label="Mobile companion scope"
          className="flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: "var(--studio-rail)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink-secondary)",
          }}
        >
          <Laptop
            aria-hidden="true"
            className="mt-0.5 h-3.5 w-3.5 shrink-0"
            style={{ color: "var(--studio-accent)" }}
          />
          <p className="m-0 leading-relaxed">
            Live USB dry-DI recording and pitch drills run in desktop Chrome.
            Use this mobile companion to review Today&apos;s plan, progress
            trends, saved lessons, and favorite improv phrases anywhere.
          </p>
        </aside>
      </header>

      {/* Touch-Friendly Segmented Companion Tab Bar (44px+ hit targets) */}
      <nav aria-label="Mobile companion views">
        <div
          role="tablist"
          aria-label="Companion sections"
          className="grid grid-cols-4 gap-1.5 rounded-xl p-1"
          style={{
            backgroundColor: "var(--studio-rail)",
            border: "1px solid var(--studio-border)",
          }}
        >
          {COMPANION_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`mobile-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className="studio-tab flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: selected
                    ? "var(--studio-surface-hover)"
                    : "transparent",
                  color: selected
                    ? "var(--studio-ink)"
                    : "var(--studio-ink-secondary)",
                }}
              >
                <Icon
                  aria-hidden="true"
                  className="h-4 w-4"
                  style={{
                    color: selected
                      ? "var(--studio-primary-text)"
                      : "var(--studio-ink-muted)",
                  }}
                />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {statusNote ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="mobile-companion-status"
          className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "var(--studio-accent-soft)",
            border: "1px solid var(--studio-accent)",
          }}
        >
          <span className="truncate">{statusNote}</span>
          <button
            type="button"
            onClick={() => setStatusNote(null)}
            className="shrink-0 text-[11px] underline"
            style={{ color: "var(--studio-accent)" }}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {loading ? (
        <div
          className="rounded-xl p-6 text-center text-xs"
          style={{
            backgroundColor: "var(--studio-surface)",
            border: "1px solid var(--studio-border)",
            color: "var(--studio-ink-muted)",
          }}
        >
          Loading practice companion data...
        </div>
      ) : null}

      {/* TAB 1: TODAY'S PLAN */}
      {!loading && activeTab === "today" ? (
        <section
          aria-label="Today's practice plan"
          data-testid="mobile-panel-today"
          className="flex flex-col gap-3.5"
        >
          {/* Compact KPI Strip */}
          <div className="grid grid-cols-3 gap-2">
            <div
              className="rounded-xl p-3"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="flex items-center gap-1 text-[10px] uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                <Flame
                  aria-hidden="true"
                  className="h-3 w-3"
                  style={{ color: "var(--studio-primary-text)" }}
                />
                <span>Streak</span>
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {todayData?.consistency.currentStreakDays ?? 0}d
              </div>
            </div>

            <div
              className="rounded-xl p-3"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[10px] uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Target
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {todayData?.plan.totalPlannedMinutes ?? 35}m
              </div>
            </div>

            <div
              className="rounded-xl p-3"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[10px] uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Due Reviews
              </div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {todayData?.reviewQueue.length ?? 0}
              </div>
            </div>
          </div>

          {/* Checklist of Today's Blocks */}
          <div
            className="flex flex-col gap-2.5 rounded-xl p-4"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-sm font-semibold">
                Today&apos;s Practice Blocks
              </h2>
              <span
                className="font-mono text-[11px] tabular-nums"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                {todayData?.plan.blocks.filter((b) => b.completed).length ?? 0}/
                {todayData?.plan.blocks.length ?? 0} done
              </span>
            </div>

            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {(todayData?.plan.blocks ?? []).map((block) => (
                <li key={block.id}>
                  <button
                    type="button"
                    data-testid={`mobile-plan-block-${block.id}`}
                    onClick={() => void handleTogglePlanBlock(block)}
                    className="flex min-h-[52px] w-full items-start gap-3 rounded-lg p-3 text-left transition-colors"
                    style={{
                      backgroundColor: block.completed
                        ? "var(--studio-rail)"
                        : "var(--studio-well)",
                      border: `1px solid ${
                        block.completed
                          ? "var(--studio-success)"
                          : "var(--studio-border)"
                      }`,
                    }}
                  >
                    {block.completed ? (
                      <CheckCircle2
                        aria-hidden="true"
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{ color: "var(--studio-success)" }}
                      />
                    ) : (
                      <Circle
                        aria-hidden="true"
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{ color: "var(--studio-ink-muted)" }}
                      />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2 text-xs font-semibold">
                        <span
                          className={block.completed ? "line-through opacity-75" : ""}
                        >
                          {block.title}
                        </span>
                        <span
                          className="shrink-0 font-mono text-[11px] tabular-nums"
                          style={{ color: "var(--studio-primary-text)" }}
                        >
                          {block.durationMinutes}m
                        </span>
                      </span>
                      <span
                        className="mt-0.5 block text-[11px] leading-snug"
                        style={{ color: "var(--studio-ink-secondary)" }}
                      >
                        {block.detail || block.subtitle}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {/* Latest AI Practice Coach Note (if available) */}
          {todayData?.latestCoachReview ? (
            <div
              className="rounded-xl p-4"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border-strong)",
              }}
            >
              <div className="mb-1 text-xs font-semibold">
                Latest Measured Coach Summary
              </div>
              <p
                className="m-0 text-xs leading-relaxed"
                style={{ color: "var(--studio-ink-secondary)" }}
              >
                {todayData.latestCoachReview.review.summary}
              </p>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* TAB 2: PROGRESS TRENDS & SKILL BALANCE */}
      {!loading && activeTab === "progress" ? (
        <section
          aria-label="Progress trends and skill balance"
          data-testid="mobile-panel-progress"
          className="flex flex-col gap-3.5"
        >
          <div className="grid grid-cols-2 gap-2">
            <div
              className="rounded-xl p-3"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[10px] uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Avg Overall Score
              </div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
                {progressData?.averageOverallScore !== null &&
                progressData?.averageOverallScore !== undefined
                  ? `${progressData.averageOverallScore.toFixed(1)}`
                  : "—"}
              </div>
            </div>

            <div
              className="rounded-xl p-3"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <div
                className="text-[10px] uppercase tracking-wider"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Clean Tempo Ceiling
              </div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
                {progressData?.highestCeilingBpm
                  ? `${progressData.highestCeilingBpm} BPM`
                  : "—"}
              </div>
            </div>
          </div>

          {/* Progress Trend Sparkline Bars */}
          <div
            data-testid="mobile-progress-trends"
            className="flex flex-col gap-3 rounded-xl p-4"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <TrendingUp
                  aria-hidden="true"
                  className="h-4 w-4"
                  style={{ color: "var(--studio-accent)" }}
                />
                <h2 className="m-0 text-sm font-semibold">Progress Trends</h2>
              </div>
              <span
                className="font-mono text-[11px]"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                {progressData?.scoredAttemptCount ?? 0} scored takes
              </span>
            </div>

            {trendPoints.length === 0 ? (
              <p
                className="m-0 text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Complete scored drills on desktop Chrome to populate trend
                history.
              </p>
            ) : (
              <div className="flex items-end gap-1.5 pt-2" style={{ height: 96 }}>
                {trendPoints.map((pt, idx) => {
                  const score = Math.max(
                    8,
                    Math.min(100, pt.overall ?? pt.bendAccuracy ?? 50),
                  );
                  return (
                    <div
                      key={`${pt.label}-${idx}`}
                      className="flex min-w-0 flex-1 flex-col items-center gap-1"
                    >
                      <span className="font-mono text-[10px] tabular-nums">
                        {Math.round(score)}
                      </span>
                      <div
                        className="w-full rounded-t"
                        style={{
                          height: `${Math.round((score / 100) * 58)}px`,
                          backgroundColor:
                            score >= 85
                              ? "var(--studio-success)"
                              : "var(--studio-primary)",
                        }}
                      />
                      <span
                        className="w-full truncate text-center font-mono text-[9px]"
                        style={{ color: "var(--studio-ink-muted)" }}
                      >
                        {pt.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Skill Balance Radar & Bars */}
          <div
            data-testid="mobile-skill-balance"
            className="flex flex-col gap-3 rounded-xl p-4"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex items-center gap-1.5">
              <Activity
                aria-hidden="true"
                className="h-4 w-4"
                style={{ color: "var(--studio-primary-text)" }}
              />
              <h2 className="m-0 text-sm font-semibold">Skill Balance</h2>
            </div>

            {progressData && progressData.skillRadar.length > 0 ? (
              <>
                <div className="mx-auto w-full max-w-[260px]">
                  <SkillRadarChart points={progressData.skillRadar} />
                </div>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {progressData.skillRadar.map((point) => (
                    <li key={point.axis} className="flex flex-col gap-1">
                      <div className="flex items-center justify-between text-xs">
                        <span>{point.label}</span>
                        <span className="font-mono text-[11px] tabular-nums">
                          {point.hasData ? `${Math.round(point.value)}/100` : "No data"}
                        </span>
                      </div>
                      <progress
                        className="studio-progress"
                        value={point.hasData ? point.value : 0}
                        max={100}
                        aria-label={`${point.label} score`}
                      />
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p
                className="m-0 text-xs"
                style={{ color: "var(--studio-ink-muted)" }}
              >
                Skill balance builds automatically from scored practice takes.
              </p>
            )}
          </div>
        </section>
      ) : null}

      {/* TAB 3: SAVED LESSONS (REVIEW, LISTEN & EXPORT) */}
      {!loading && activeTab === "lessons" ? (
        <section
          aria-label="Saved lessons review"
          data-testid="mobile-panel-lessons"
          className="flex flex-col gap-3.5"
        >
          {/* Lesson selector + listening speed */}
          <div
            className="flex flex-col gap-3 rounded-xl p-4"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border)",
            }}
          >
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="mobile-lesson-select"
                className="text-xs font-semibold"
              >
                Saved Lessons ({lessons.length})
              </label>
              <select
                id="mobile-lesson-select"
                data-testid="mobile-lesson-select"
                value={selectedLesson?.id ?? ""}
                onChange={(e) => {
                  stopPreviewPlayback();
                  setSelectedLessonId(e.target.value);
                }}
                className="h-10 rounded-lg px-3 text-xs"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                {lessons.map((item) => (
                  <option key={item.lesson.id} value={item.lesson.id}>
                    {item.lesson.title} ({Math.round(item.lesson.tempoMap.bpmEstimate)} BPM)
                  </option>
                ))}
              </select>
            </div>

            {selectedLesson ? (
              <>
                <div
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px]"
                  style={{ color: "var(--studio-ink-secondary)" }}
                >
                  <span>{Math.round(selectedLesson.tempoMap.bpmEstimate)} BPM</span>
                  <span>
                    {selectedLesson.tempoMap.timeSignature[0]}/
                    {selectedLesson.tempoMap.timeSignature[1]}
                  </span>
                  <span>{selectedLesson.notes.length} notes</span>
                  <span>{selectedLesson.sections.length} sections</span>
                </div>

                {/* Listening Speed & Play Preview */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="mobile-lesson-listen-btn"
                    onClick={() =>
                      void playNoteSequence(
                        selectedLesson.id,
                        selectedLesson.tempoMap.bpmEstimate,
                        selectedLesson.notes.map((n) => ({
                          midi: n.midiPitch,
                          startBeat: n.startBeat,
                          durationBeats: n.durationBeats,
                        })),
                      )
                    }
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold"
                    style={{
                      backgroundColor: "var(--studio-primary)",
                      color: "var(--studio-primary-fg)",
                    }}
                  >
                    {playingId === selectedLesson.id ? (
                      <>
                        <Square aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Stop</span>
                      </>
                    ) : (
                      <>
                        <Play aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Listen ({listenSpeed}%)</span>
                      </>
                    )}
                  </button>

                  <div
                    role="group"
                    aria-label="Listening speed"
                    className="flex items-center gap-1 rounded-lg p-1"
                    style={{
                      backgroundColor: "var(--studio-well)",
                      border: "1px solid var(--studio-border)",
                    }}
                  >
                    {LISTEN_SPEEDS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => setListenSpeed(spd)}
                        aria-pressed={listenSpeed === spd}
                        className="min-h-[32px] rounded px-2 font-mono text-[11px]"
                        style={{
                          backgroundColor:
                            listenSpeed === spd
                              ? "var(--studio-surface-hover)"
                              : "transparent",
                          color:
                            listenSpeed === spd
                              ? "var(--studio-primary-text)"
                              : "var(--studio-ink-muted)",
                        }}
                      >
                        {spd}%
                      </button>
                    ))}
                  </div>
                </div>

                {/* Portable .glesson & PDF Tab Export Buttons */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="mobile-export-glesson-btn"
                    onClick={() => handleExportGlesson(selectedLesson)}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                    style={{
                      backgroundColor: "var(--studio-rail)",
                      border: "1px solid var(--studio-border-strong)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    <Download aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Export .glesson</span>
                  </button>
                  <button
                    type="button"
                    data-testid="mobile-export-pdf-btn"
                    onClick={() => handleExportPdf(selectedLesson)}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                    style={{
                      backgroundColor: "var(--studio-rail)",
                      border: "1px solid var(--studio-border-strong)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    <FileText aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Export PDF Tab</span>
                  </button>
                </div>

                {/* Sections & Cues */}
                {selectedLesson.sections.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <h3 className="m-0 text-xs font-semibold">Sections</h3>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedLesson.sections.map((sec) => (
                        <span
                          key={sec.id}
                          className="rounded-md px-2 py-1 text-[11px]"
                          style={{
                            backgroundColor: "var(--studio-well)",
                            border: "1px solid var(--studio-border)",
                          }}
                        >
                          {sec.name}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {selectedLesson.cues.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <h3 className="m-0 text-xs font-semibold">Practice Cues</h3>
                    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                      {selectedLesson.cues.map((cue, idx) => (
                        <li
                          key={`${cue.time}-${idx}`}
                          className="rounded-lg px-3 py-2 text-xs"
                          style={{
                            backgroundColor: "var(--studio-well)",
                            border: "1px solid var(--studio-border)",
                            color: "var(--studio-ink-secondary)",
                          }}
                        >
                          <span
                            className="mr-1.5 font-mono text-[10px]"
                            style={{ color: "var(--studio-primary-text)" }}
                          >
                            {cue.bar ? `Bar ${cue.bar}` : `${cue.time.toFixed(1)}s`}
                          </span>
                          {cue.text}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {/* Compact Mobile Tab Strip Preview */}
                {selectedLessonLayout ? (
                  <div className="flex flex-col gap-1.5">
                    <h3 className="m-0 text-xs font-semibold">
                      Tab Overview ({selectedLessonLayout.tuningLabel})
                    </h3>
                    <div
                      className="overflow-x-auto rounded-lg p-3 font-mono text-[11px] leading-relaxed"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                      }}
                    >
                      {selectedLessonLayout.systems.slice(0, 2).map((sys) => (
                        <div key={sys.systemIndex} className="mb-2 last:mb-0">
                          {sys.sectionHeader ? (
                            <div
                              className="mb-1 text-[10px] font-semibold"
                              style={{ color: "var(--studio-primary-text)" }}
                            >
                              [{sys.sectionHeader}]
                            </div>
                          ) : null}
                          <div className="flex flex-wrap gap-2">
                            {sys.bars.map((bar) => (
                              <span
                                key={bar.barNumber}
                                className="rounded px-2 py-1"
                                style={{
                                  backgroundColor: "var(--studio-surface)",
                                  border: "1px solid var(--studio-border)",
                                }}
                              >
                                <span
                                  style={{ color: "var(--studio-ink-muted)" }}
                                >
                                  B{bar.barNumber}:{" "}
                                </span>
                                {bar.notes.length > 0
                                  ? bar.notes
                                      .map((n) => `S${n.string}:${n.label}`)
                                      .join(" ")
                                  : "rest"}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* TAB 4: FAVORITE IMPROV PHRASES */}
      {!loading && activeTab === "phrases" ? (
        <section
          aria-label="Favorite improv phrases"
          data-testid="mobile-panel-phrases"
          className="flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="m-0 text-sm font-semibold">
              Improv Phrases ({visiblePhrases.length})
            </h2>
            <div
              className="flex items-center gap-1 rounded-lg p-0.5 text-xs"
              style={{
                backgroundColor: "var(--studio-rail)",
                border: "1px solid var(--studio-border)",
              }}
            >
              <button
                type="button"
                data-testid="mobile-phrases-favorites-filter"
                onClick={() => setFavoritesOnly(true)}
                aria-pressed={favoritesOnly}
                className="min-h-[32px] rounded px-2.5 text-[11px] font-medium"
                style={{
                  backgroundColor: favoritesOnly
                    ? "var(--studio-surface-hover)"
                    : "transparent",
                  color: favoritesOnly
                    ? "var(--studio-primary-text)"
                    : "var(--studio-ink-muted)",
                }}
              >
                Favorites
              </button>
              <button
                type="button"
                data-testid="mobile-phrases-all-filter"
                onClick={() => setFavoritesOnly(false)}
                aria-pressed={!favoritesOnly}
                className="min-h-[32px] rounded px-2.5 text-[11px] font-medium"
                style={{
                  backgroundColor: !favoritesOnly
                    ? "var(--studio-surface-hover)"
                    : "transparent",
                  color: !favoritesOnly
                    ? "var(--studio-primary-text)"
                    : "var(--studio-ink-muted)",
                }}
              >
                All Saved
              </button>
            </div>
          </div>

          {visiblePhrases.length === 0 ? (
            <div
              className="flex flex-col items-center gap-2 rounded-xl p-6 text-center text-xs"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-muted)",
              }}
            >
              <p className="m-0">
                {favoritesOnly
                  ? "No favorite improv phrases starred yet."
                  : "No saved improv phrases yet. Generate phrases in the Improv Trainer."}
              </p>
              <Link
                href="/improv"
                className="inline-flex min-h-[36px] items-center rounded-lg px-3 text-xs font-medium"
                style={{
                  backgroundColor: "var(--studio-primary)",
                  color: "var(--studio-primary-fg)",
                }}
              >
                Open Improv Trainer
              </Link>
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
              {visiblePhrases.map((phrase) => {
                const prog = progressionMap.get(phrase.progression_id);
                const parsedNotes = extractPhraseNotePreview(phrase);
                const isPlaying = playingId === phrase.id;
                return (
                  <li
                    key={phrase.id}
                    data-testid={`mobile-phrase-card-${phrase.id}`}
                    className="flex flex-col gap-2 rounded-xl p-3.5"
                    style={{
                      backgroundColor: "var(--studio-surface)",
                      border: "1px solid var(--studio-border)",
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold">
                          {prog?.name ?? phrase.progression_id}
                        </div>
                        <div
                          className="mt-0.5 flex flex-wrap gap-1.5 font-mono text-[10px]"
                          style={{ color: "var(--studio-ink-muted)" }}
                        >
                          <span>{phrase.style}</span>
                          <span>· Lvl {phrase.difficulty}</span>
                          <span>· {phrase.position}</span>
                          {prog ? <span>· Key {prog.key}</span> : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={
                            phrase.favorite
                              ? "Remove phrase from favorites"
                              : "Star phrase as favorite"
                          }
                          aria-pressed={phrase.favorite}
                          onClick={() => void handleToggleFavoritePhrase(phrase)}
                          className="flex h-9 w-9 items-center justify-center rounded-lg"
                          style={{
                            backgroundColor: "var(--studio-well)",
                            border: "1px solid var(--studio-border)",
                            color: phrase.favorite
                              ? "var(--studio-primary-text)"
                              : "var(--studio-ink-muted)",
                          }}
                        >
                          <Star
                            aria-hidden="true"
                            className="h-4 w-4"
                            fill={phrase.favorite ? "currentColor" : "none"}
                          />
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            void playNoteSequence(phrase.id, 108, parsedNotes)
                          }
                          aria-label={
                            isPlaying ? "Stop phrase preview" : "Listen to phrase"
                          }
                          className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
                          style={{
                            backgroundColor: "var(--studio-accent-soft)",
                            border: "1px solid var(--studio-accent)",
                            color: "var(--studio-accent)",
                          }}
                        >
                          {isPlaying ? (
                            <Square aria-hidden="true" className="h-3.5 w-3.5" />
                          ) : (
                            <Play aria-hidden="true" className="h-3.5 w-3.5" />
                          )}
                          <span>{isPlaying ? "Stop" : "Listen"}</span>
                        </button>
                      </div>
                    </div>

                    {parsedNotes.length > 0 ? (
                      <div
                        className="truncate rounded-md px-2.5 py-1.5 font-mono text-[11px]"
                        style={{
                          backgroundColor: "var(--studio-well)",
                          color: "var(--studio-ink-secondary)",
                        }}
                      >
                        {parsedNotes
                          .slice(0, 10)
                          .map((n) => `${midiToNoteName(n.midi)}(S${n.string}F${n.fret})`)
                          .join(" → ")}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
