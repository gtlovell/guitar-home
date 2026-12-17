"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Download,
  FileText,
  Flame,
  Gauge,
  Printer,
  Repeat,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  buildLessonExportSlug,
  exportLessonToTabPdf,
  getBarRangeTimeBounds,
  lessonToAlphaTex,
  serializeGlessonDocument,
  timeSecondsToBeat,
  type AlphaTexBarMeta,
  type EvaluatedNoteResult,
  type LessonDocument,
  type LessonNote,
} from "@/core";
import {
  ensureStudioAudioContextRunning,
  getStudioAudioContext,
} from "@/lib/audio/audio-context";
import { getNamRigAudioEngine } from "@/lib/audio/nam-rig-engine";
import { useTransportStore } from "@/lib/transport/transport-store";

interface RenderedBarRect {
  barIndex: number;
  barNumber: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AlphaTabPlayerProps {
  lesson: LessonDocument;
  selectedNoteId?: string | null;
  noteFeedback?: readonly EvaluatedNoteResult[];
  onSelectNote?: (noteId: string) => void;
  onSelectBar?: (barNumber: number) => void;
  onSeekToTime?: (seconds: number) => void;
  onLoopBarRange?: (startBar: number, endBar: number) => void;
}

const SPEED_PRESETS = [50, 60, 75, 100] as const;

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Plays an articulated electric guitar preview note in Web Audio:
 * supports multi-point bend/release curves, vibrato LFO, slides, palm mutes,
 * ghost notes, grace notes, and legato attacks.
 */
function playArticulatedPreviewNote(note: LessonNote, durationSec: number): void {
  const ctx = getStudioAudioContext();
  if (!ctx || ctx.state !== "running") return;
  const now = ctx.currentTime;
  const isGhost = note.techniques.includes("ghost");
  const isPalmMute = note.techniques.includes("palm_mute");
  const isLegato =
    note.techniques.includes("hammer_on") || note.techniques.includes("pull_off");
  const isGrace = note.techniques.includes("grace");
  const hasBend = note.techniques.includes("bend");
  const hasVibrato = note.techniques.includes("vibrato");
  const hasSlide = note.techniques.includes("slide");

  const effectiveDur = isGhost
    ? 0.065
    : isPalmMute
      ? Math.max(0.09, Math.min(0.24, durationSec * 0.5))
      : Math.max(0.12, Math.min(2.4, durationSec));
  const baseFreq = midiToHz(note.midiPitch);

  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = isPalmMute || isGhost ? "triangle" : "sawtooth";
  osc.frequency.setValueAtTime(baseFreq, now);

  // Grace note quick ornamental approach (-2 semitones -> target)
  if (isGrace) {
    osc.frequency.setValueAtTime(midiToHz(note.midiPitch - 2), now);
    osc.frequency.linearRampToValueAtTime(baseFreq, now + 0.04);
  }

  // Multi-point bend/release curve automation
  if (hasBend) {
    const curve =
      note.bendCurve && note.bendCurve.length >= 2
        ? note.bendCurve
        : [
            { position: 0, semitones: 0 },
            { position: 0.38, semitones: note.bendSemitones ?? 2 },
            { position: 1, semitones: note.bendSemitones ?? 2 },
          ];
    const startPt = curve[0]!;
    osc.frequency.setValueAtTime(
      midiToHz(note.midiPitch + startPt.semitones),
      now + startPt.position * effectiveDur,
    );
    for (let i = 1; i < curve.length; i += 1) {
      const pt = curve[i]!;
      osc.frequency.linearRampToValueAtTime(
        midiToHz(note.midiPitch + pt.semitones),
        now + Math.max(0.015, pt.position * effectiveDur),
      );
    }
  } else if (hasSlide) {
    // Approximate slide glide pitch contour
    const slideType = note.slideType ?? "legato";
    if (slideType === "into_from_below") {
      osc.frequency.setValueAtTime(midiToHz(note.midiPitch - 3), now);
      osc.frequency.linearRampToValueAtTime(baseFreq, now + Math.min(0.09, effectiveDur * 0.35));
    } else if (slideType === "into_from_above") {
      osc.frequency.setValueAtTime(midiToHz(note.midiPitch + 3), now);
      osc.frequency.linearRampToValueAtTime(baseFreq, now + Math.min(0.09, effectiveDur * 0.35));
    } else if (slideType === "out_down") {
      osc.frequency.setValueAtTime(baseFreq, now + effectiveDur * 0.45);
      osc.frequency.linearRampToValueAtTime(midiToHz(note.midiPitch - 3), now + effectiveDur);
    } else {
      osc.frequency.setValueAtTime(baseFreq, now + effectiveDur * 0.55);
      osc.frequency.linearRampToValueAtTime(midiToHz(note.midiPitch + 2), now + effectiveDur);
    }
  }

  // Vibrato LFO modulation (5.5 Hz standard, 6.8 Hz wide)
  let lfo: OscillatorNode | null = null;
  if (hasVibrato && effectiveDur >= 0.18) {
    lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const wide = note.vibratoStyle === "wide";
    lfo.frequency.value = wide ? 6.6 : 5.4;
    const depthHz = baseFreq * (Math.pow(2, (wide ? 55 : 28) / 1200) - 1);
    lfoGain.gain.setValueAtTime(0, now);
    lfoGain.gain.linearRampToValueAtTime(
      depthHz,
      now + Math.min(0.16, effectiveDur * 0.35),
    );
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    lfo.start(now);
    lfo.stop(now + effectiveDur + 0.04);
  }

  filter.type = "lowpass";
  const startCutoff = isPalmMute
    ? Math.min(1100, baseFreq * 2.2)
    : isGhost
      ? 900
      : Math.min(3600, baseFreq * 5.2);
  const endCutoff = isPalmMute
    ? Math.max(240, baseFreq * 1.15)
    : Math.max(380, baseFreq * 1.6);
  filter.frequency.setValueAtTime(startCutoff, now);
  filter.frequency.exponentialRampToValueAtTime(endCutoff, now + effectiveDur);

  const peakGain = isGhost ? 0.045 : isPalmMute ? 0.11 : isLegato ? 0.115 : 0.135;
  const attackSec = isLegato ? 0.018 : 0.006;
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + attackSec);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + effectiveDur);

  osc.connect(filter);
  filter.connect(gain);
  // Route through optional lazy-loaded NAM Amp & Cab IR chain when enabled for Tab Synth;
  // otherwise direct to ctx.destination with zero NAM overhead.
  const dest = getNamRigAudioEngine().getTabSynthDestination(ctx);
  gain.connect(dest);

  osc.start(now);
  osc.stop(now + effectiveDur + 0.03);
}

/**
 * Synced alphaTab notation & 6-string tablature renderer driven strictly by
 * Guitar Home's authoritative Web Audio transport clock (25%-100% speed).
 */
export function AlphaTabPlayer({
  lesson,
  selectedNoteId = null,
  noteFeedback = [],
  onSelectNote,
  onSelectBar,
  onSeekToTime,
  onLoopBarRange,
}: AlphaTabPlayerProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const alphaTabHostRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<import("@coderline/alphatab").AlphaTabApi | null>(null);
  const lastScrolledBarRef = useRef<number>(-1);
  const lastAuditionedIdsRef = useRef<Set<string>>(new Set());

  const [barRects, setBarRects] = useState<RenderedBarRect[]>([]);
  const [renderStatus, setRenderStatus] = useState<"loading" | "ready" | "error">("loading");
  const [renderError, setRenderError] = useState<string | null>(null);
  const [loopAnchorBar, setLoopAnchorBar] = useState<number>(1);
  const [loopEndBar, setLoopEndBar] = useState<number>(Math.min(2, lesson.tempoMap.beats.length > 0 ? 2 : 1));
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const [synthPreviewEnabled, setSynthPreviewEnabled] = useState<boolean>(false);
  const [namRigForTab, setNamRigForTab] = useState<boolean>(() =>
    getNamRigAudioEngine().isActiveForTabSynth(),
  );
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  useEffect(() => {
    const engine = getNamRigAudioEngine();
    setNamRigForTab(engine.isActiveForTabSynth());
    return engine.subscribe(() => {
      setNamRigForTab(engine.isActiveForTabSynth());
    });
  }, []);

  const handleToggleNamForTab = useCallback(async () => {
    const engine = getNamRigAudioEngine();
    const next = !engine.isActiveForTabSynth();
    await ensureStudioAudioContextRunning();
    const applied = await engine.applyConfig(
      next
        ? { enabled: true, bypass: false, routeTabSynth: true }
        : { routeTabSynth: false },
    );
    setNamRigForTab(engine.isActiveForTabSynth());
    if (next && !synthPreviewEnabled) {
      setSynthPreviewEnabled(true);
    }
    void fetch("/api/nam-rig", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(applied),
    }).catch(() => undefined);
  }, [synthPreviewEnabled]);

  const triggerBlobDownload = useCallback(
    (blob: Blob, filename: string, message: string) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportFeedback(message);
    },
    [],
  );

  const handleExportGlesson = useCallback(() => {
    const json = serializeGlessonDocument(lesson);
    const filename = `${buildLessonExportSlug(lesson.title)}.glesson`;
    triggerBlobDownload(
      new Blob([json], { type: "application/json;charset=utf-8" }),
      filename,
      `Exported ${filename} (open .glesson v1.0.0 schema).`,
    );
  }, [lesson, triggerBlobDownload]);

  const handleExportPdfTab = useCallback(() => {
    const pdfBytes = exportLessonToTabPdf(lesson);
    const filename = `${buildLessonExportSlug(lesson.title)}-tab.pdf`;
    triggerBlobDownload(
      new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" }),
      filename,
      `Exported printable PDF tablature (${filename}).`,
    );
  }, [lesson, triggerBlobDownload]);

  const handlePrintTab = useCallback(() => {
    if (apiRef.current && typeof apiRef.current.print === "function") {
      try {
        apiRef.current.print();
        return;
      } catch {
        // Fall back to window.print()
      }
    }
    if (typeof window !== "undefined") {
      window.print();
    }
  }, []);

  // Authoritative transport state
  const currentTime = useTransportStore((s) => s.currentTime);
  const isPlaying = useTransportStore((s) => s.isPlaying);
  const speed = useTransportStore((s) => s.speed);
  const loopEnabled = useTransportStore((s) => s.loopEnabled);
  const loopStart = useTransportStore((s) => s.loopStart);
  const loopEnd = useTransportStore((s) => s.loopEnd);
  const seek = useTransportStore((s) => s.seek);
  const setSpeed = useTransportStore((s) => s.setSpeed);
  const setLoopBounds = useTransportStore((s) => s.setLoopBounds);
  const setLoopEnabled = useTransportStore((s) => s.setLoopEnabled);

  // Convert internal LessonDocument -> alphaTex v1.9 + bar & confidence metadata
  const conversion = useMemo(() => lessonToAlphaTex(lesson), [lesson]);

  // Keep bar range inputs clamped when lesson length changes
  useEffect(() => {
    setLoopAnchorBar((prev) => Math.max(1, Math.min(conversion.totalBars, prev)));
    setLoopEndBar((prev) =>
      Math.max(1, Math.min(conversion.totalBars, prev || conversion.totalBars)),
    );
  }, [conversion.totalBars]);

  // Compute current musical beat & bar from Web Audio currentTime via TempoMap
  const currentBeat = useMemo(
    () => timeSecondsToBeat(currentTime, lesson.tempoMap),
    [currentTime, lesson.tempoMap],
  );
  const activeBarNumber = Math.max(
    1,
    Math.min(
      conversion.totalBars,
      Math.floor(currentBeat / conversion.beatsPerBar) + 1,
    ),
  );
  const beatFractionInBar = Math.max(
    0,
    Math.min(0.999, (currentBeat % conversion.beatsPerBar) / conversion.beatsPerBar),
  );

  // Optional lightweight Web Audio synth preview synced to transport clock (off by default)
  useEffect(() => {
    if (!synthPreviewEnabled || !isPlaying) {
      lastAuditionedIdsRef.current.clear();
      return;
    }
    const activeIds = new Set<string>();
    const beatDurSec = (60 / Math.max(30, lesson.tempoMap.bpmEstimate)) / (speed / 100);
    for (const note of lesson.notes) {
      if (
        currentBeat >= note.startBeat - 0.03 &&
        currentBeat < note.startBeat + Math.max(0.125, note.durationBeats)
      ) {
        activeIds.add(note.id);
        if (!lastAuditionedIdsRef.current.has(note.id)) {
          playArticulatedPreviewNote(note, note.durationBeats * beatDurSec);
        }
      }
    }
    lastAuditionedIdsRef.current = activeIds;
  }, [synthPreviewEnabled, isPlaying, currentBeat, lesson, speed]);

  // Handle clicking any bar -> seek Web Audio transport cleanly
  const handleSeekBar = useCallback(
    (barMeta: AlphaTexBarMeta, extendLoopRange = false) => {
      if (extendLoopRange) {
        const range = getBarRangeTimeBounds(
          loopAnchorBar,
          barMeta.bar,
          lesson.tempoMap,
        );
        setLoopAnchorBar(range.startBar);
        setLoopEndBar(range.endBar);
        setLoopBounds(range.startTime, range.endTime);
        setLoopEnabled(true);
        seek(range.startTime);
        onLoopBarRange?.(range.startBar, range.endBar);
      } else {
        setLoopAnchorBar(barMeta.bar);
        seek(barMeta.startTime);
        onSelectBar?.(barMeta.bar);
        onSeekToTime?.(barMeta.startTime);
        // Also select first note in clicked bar if editor callback is provided
        if (barMeta.noteIds.length > 0 && onSelectNote) {
          onSelectNote(barMeta.noteIds[0]!);
        }
      }
    },
    [
      lesson.tempoMap,
      loopAnchorBar,
      onLoopBarRange,
      onSeekToTime,
      onSelectBar,
      onSelectNote,
      seek,
      setLoopBounds,
      setLoopEnabled,
    ],
  );

  // Apply explicit bar-range loop [startBar..endBar]
  const applyBarRangeLoop = useCallback(
    (startBar: number, endBar: number) => {
      const range = getBarRangeTimeBounds(startBar, endBar, lesson.tempoMap);
      setLoopAnchorBar(range.startBar);
      setLoopEndBar(range.endBar);
      setLoopBounds(range.startTime, range.endTime);
      setLoopEnabled(true);
      seek(range.startTime);
      onLoopBarRange?.(range.startBar, range.endBar);
    },
    [lesson.tempoMap, onLoopBarRange, seek, setLoopBounds, setLoopEnabled],
  );

  // Refs so alphaTab's beatMouseDown callback always sees fresh handlers without re-instantiating API
  const conversionRef = useRef(conversion);
  conversionRef.current = conversion;
  const handleSeekBarRef = useRef(handleSeekBar);
  handleSeekBarRef.current = handleSeekBar;
  const shiftHeldRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Shift") shiftHeldRef.current = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") shiftHeldRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  // Initialize alphaTab once on mount (main-thread SVG rendering, local Bravura font, Web Audio stays authoritative)
  useEffect(() => {
    let cancelled = false;
    let instance: import("@coderline/alphatab").AlphaTabApi | null = null;

    async function mountAlphaTab() {
      const host = alphaTabHostRef.current;
      if (!host) return;
      try {
        setRenderStatus("loading");
        setRenderError(null);
        const alphaTab = await import("@coderline/alphatab");
        if (cancelled || !alphaTabHostRef.current) return;

        const settings = new alphaTab.Settings();
        settings.core.engine = "svg";
        settings.core.useWorkers = false;
        settings.core.enableLazyLoading = false;
        settings.core.fontDirectory = "/alphatab/font/";
        settings.core.includeNoteBounds = true;
        settings.core.logLevel = alphaTab.LogLevel.None;

        // Strictly renderer-only: Guitar Home Web Audio transport is the single source of truth
        settings.player.enablePlayer = false;
        settings.player.enableCursor = false;
        settings.player.enableUserInteraction = true;

        settings.display.scale = 0.92;
        settings.display.layoutMode = alphaTab.LayoutMode.Page;
        settings.display.barsPerRow = 4;
        settings.display.staveProfile = alphaTab.StaveProfile.Default;
        settings.notation.fingeringMode = alphaTab.FingeringMode.SingleNoteEffectBand;

        // Dark-first studio palette matching globals.css OKLCH surface
        const res = settings.display.resources;
        res.mainGlyphColor = alphaTab.model.Color.fromJson("#f4f4f5")!;
        res.secondaryGlyphColor = alphaTab.model.Color.fromJson("#a1a1aa")!;
        res.staffLineColor = alphaTab.model.Color.fromJson("#3f3f46")!;
        res.barSeparatorColor = alphaTab.model.Color.fromJson("#52525b")!;
        res.barNumberColor = alphaTab.model.Color.fromJson("#f59e0b")!;
        res.scoreInfoColor = alphaTab.model.Color.fromJson("#d4d4d8")!;

        host.innerHTML = "";
        instance = new alphaTab.AlphaTabApi(host, settings);
        apiRef.current = instance;

        instance.postRenderFinished.on(() => {
          if (cancelled || !instance) return;
          const lookup = instance.renderer.boundsLookup;
          const extracted: RenderedBarRect[] = [];
          if (lookup) {
            for (const sys of lookup.staffSystems) {
              for (const mb of sys.bars) {
                const b = mb.visualBounds;
                extracted.push({
                  barIndex: mb.index,
                  barNumber: mb.index + 1,
                  x: b.x,
                  y: b.y,
                  w: b.w,
                  h: b.h,
                });
              }
            }
          }
          setBarRects(extracted);
          setRenderStatus("ready");
        });

        instance.error.on((err) => {
          if (cancelled) return;
          setRenderStatus("error");
          setRenderError(err?.message ?? "Failed to render alphaTex notation");
        });

        instance.beatMouseDown.on((beat) => {
          const barIndex = beat.voice?.bar?.index ?? 0;
          const meta = conversionRef.current.bars[barIndex];
          if (meta) {
            handleSeekBarRef.current(meta, shiftHeldRef.current);
          }
        });

        instance.tex(conversionRef.current.alphaTex);
      } catch (err) {
        if (!cancelled) {
          setRenderStatus("error");
          setRenderError(
            err instanceof Error ? err.message : "Unable to load alphaTab",
          );
        }
      }
    }

    void mountAlphaTab();

    return () => {
      cancelled = true;
      if (instance) {
        try {
          instance.destroy();
        } catch {
          // Ignore teardown errors
        }
      }
      apiRef.current = null;
    };
  }, []);

  // Re-render alphaTex immediately whenever LessonDocument edits occur
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    try {
      api.tex(conversion.alphaTex);
    } catch (err) {
      setRenderStatus("error");
      setRenderError(
        err instanceof Error ? err.message : "Failed to update alphaTex score",
      );
    }
  }, [conversion.alphaTex]);

  // Compute live Web Audio playhead cursor geometry from alphaTab's BoundsLookup
  const activeBarRect = useMemo(
    () => barRects.find((r) => r.barNumber === activeBarNumber) ?? null,
    [barRects, activeBarNumber],
  );

  // Auto-scroll active staff system cleanly into view during playback
  useEffect(() => {
    if (!autoScroll || !isPlaying || !activeBarRect) return;
    if (lastScrolledBarRef.current === activeBarRect.barNumber) return;
    lastScrolledBarRef.current = activeBarRect.barNumber;

    const container = scrollContainerRef.current;
    if (!container) return;

    const viewTop = container.scrollTop;
    const viewBottom = viewTop + container.clientHeight;
    const barTop = activeBarRect.y;
    const barBottom = activeBarRect.y + activeBarRect.h;

    if (barTop < viewTop + 16 || barBottom > viewBottom - 16) {
      container.scrollTo({
        top: Math.max(0, barTop - 24),
        behavior: "smooth",
      });
    }
  }, [autoScroll, isPlaying, activeBarRect]);

  // Determine which bars overlap the active A/B loop for visual highlight on the score
  const loopedBarRects = useMemo(() => {
    if (!loopEnabled || loopEnd <= loopStart) return [];
    return barRects.filter((rect) => {
      const meta = conversion.bars[rect.barIndex];
      if (!meta) return false;
      return meta.endTime > loopStart + 0.02 && meta.startTime < loopEnd - 0.02;
    });
  }, [barRects, conversion.bars, loopEnabled, loopStart, loopEnd]);

  const cursorX = activeBarRect
    ? activeBarRect.x + beatFractionInBar * activeBarRect.w
    : 0;

  return (
    <section
      data-testid="alphatab-lesson-player"
      className="flex flex-col gap-3 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      {/* Lesson Player Toolbar: Speed (25-100%), Practice at 60%, Bar-Range Loop, Synth Preview */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              data-testid="lesson-player-title"
              className="m-0 text-sm font-semibold"
            >
              {lesson.title}
            </h2>
            <span
              className="rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              {Math.round(lesson.tempoMap.bpmEstimate)} BPM ·{" "}
              {lesson.tempoMap.timeSignature[0]}/{lesson.tempoMap.timeSignature[1]} ·{" "}
              {conversion.totalBars} bars
            </span>
            <span
              data-testid="lesson-playhead-bar"
              className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums"
              style={{
                backgroundColor: "var(--studio-accent-soft)",
                border: "1px solid var(--studio-accent)",
                color: "var(--studio-accent)",
              }}
            >
              Bar {activeBarNumber} · Beat{" "}
              {Math.min(
                conversion.beatsPerBar,
                Math.floor(currentBeat % conversion.beatsPerBar) + 1,
              )}
            </span>
          </div>
          <p
            className="m-0 mt-0.5 text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Click any bar to seek audio · Shift+click or use bar range to loop ·
            Web Audio transport clock synced
          </p>
        </div>

        {/* Speed & Practice at 60% controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="lesson-practice-60-btn"
            onClick={() => setSpeed(60)}
            aria-pressed={speed === 60}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors duration-150"
            style={{
              backgroundColor:
                speed === 60 ? "var(--studio-primary)" : "var(--studio-rail)",
              border: `1px solid ${
                speed === 60 ? "var(--studio-primary)" : "var(--studio-border-strong)"
              }`,
              color:
                speed === 60
                  ? "var(--studio-primary-fg)"
                  : "var(--studio-primary-text)",
            }}
          >
            <Gauge aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Practice at 60%</span>
          </button>

          <div
            className="flex items-center gap-1 rounded-md p-0.5"
            role="group"
            aria-label="Speed presets"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
            }}
          >
            {SPEED_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                data-testid={`lesson-speed-${preset}`}
                onClick={() => setSpeed(preset)}
                aria-pressed={speed === preset}
                className="rounded px-2 py-1 font-mono text-[11px] font-medium tabular-nums"
                style={{
                  backgroundColor:
                    speed === preset ? "var(--studio-surface-hover)" : "transparent",
                  color:
                    speed === preset
                      ? "var(--studio-primary-text)"
                      : "var(--studio-ink-secondary)",
                }}
              >
                {preset}%
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="lesson-speed-slider"
              className="sr-only"
            >
              Lesson playback speed percentage
            </label>
            <input
              id="lesson-speed-slider"
              data-testid="lesson-speed-slider"
              type="range"
              min={25}
              max={100}
              step={1}
              value={speed}
              aria-valuetext={`${speed}% speed`}
              onChange={(e) => setSpeed(Number(e.target.value))}
              className="studio-range w-24"
            />
            <span
              data-testid="lesson-speed-readout"
              className="w-9 font-mono text-xs tabular-nums"
              style={{ color: "var(--studio-ink)" }}
            >
              {speed}%
            </span>
          </div>

          <button
            type="button"
            data-testid="lesson-synth-preview-toggle"
            aria-pressed={synthPreviewEnabled}
            onClick={() => {
              const next = !synthPreviewEnabled;
              setSynthPreviewEnabled(next);
              if (next) {
                void ensureStudioAudioContextRunning();
              }
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: synthPreviewEnabled
                ? "var(--studio-accent-soft)"
                : "var(--studio-rail)",
              border: `1px solid ${
                synthPreviewEnabled
                  ? "var(--studio-accent)"
                  : "var(--studio-border)"
              }`,
              color: synthPreviewEnabled
                ? "var(--studio-accent)"
                : "var(--studio-ink-secondary)",
            }}
          >
            {synthPreviewEnabled ? (
              <Volume2 aria-hidden="true" className="h-3.5 w-3.5" />
            ) : (
              <VolumeX aria-hidden="true" className="h-3.5 w-3.5" />
            )}
            <span>Tab Synth</span>
          </button>

          <button
            type="button"
            data-testid="lesson-nam-rig-toggle"
            aria-pressed={namRigForTab}
            onClick={() => void handleToggleNamForTab()}
            title="Route Tab Synth preview through optional NAM Amp & Cab IR rig"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: namRigForTab
                ? "var(--studio-primary)"
                : "var(--studio-rail)",
              border: `1px solid ${
                namRigForTab ? "var(--studio-primary)" : "var(--studio-border)"
              }`,
              color: namRigForTab
                ? "var(--studio-primary-fg)"
                : "var(--studio-ink-secondary)",
            }}
          >
            <Flame aria-hidden="true" className="h-3.5 w-3.5" />
            <span>NAM Amp</span>
          </button>

          <button
            type="button"
            data-testid="lesson-export-glesson-btn"
            onClick={handleExportGlesson}
            title="Export lesson to Guitar Lessons open .glesson JSON format"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            <Download aria-hidden="true" className="h-3.5 w-3.5" />
            <span>.glesson</span>
          </button>

          <button
            type="button"
            data-testid="lesson-export-pdf-btn"
            onClick={handleExportPdfTab}
            title="Export printable vector PDF tablature with articulations and section headers"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            <FileText aria-hidden="true" className="h-3.5 w-3.5" />
            <span>PDF Tab</span>
          </button>

          <button
            type="button"
            data-testid="lesson-print-tab-btn"
            onClick={handlePrintTab}
            aria-label="Print tablature"
            title="Print score sheet"
            className="inline-flex h-8 items-center justify-center rounded-md px-2 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink-secondary)",
            }}
          >
            <Printer aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {exportFeedback ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="lesson-export-status"
          className="flex items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-xs"
          style={{
            backgroundColor: "var(--studio-accent-soft)",
            border: "1px solid var(--studio-accent)",
            color: "var(--studio-ink)",
          }}
        >
          <span>{exportFeedback}</span>
          <button
            type="button"
            onClick={() => setExportFeedback(null)}
            className="text-[11px] underline"
            style={{ color: "var(--studio-accent)" }}
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Interactive Bar Strip: Click-to-Seek + Bar-Range Loop + Auto-scroll */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2"
        style={{
          backgroundColor: "var(--studio-rail)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Lesson bars"
        >
          <span
            className="mr-1 text-[11px] font-medium"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Bars:
          </span>
          {conversion.bars.map((barMeta) => {
            const isCurrent = barMeta.bar === activeBarNumber;
            const inLoop =
              loopEnabled &&
              barMeta.endTime > loopStart + 0.02 &&
              barMeta.startTime < loopEnd - 0.02;

            return (
              <button
                key={barMeta.bar}
                type="button"
                data-testid={`tab-bar-btn-${barMeta.bar}`}
                onClick={(e) => handleSeekBar(barMeta, e.shiftKey)}
                aria-current={isCurrent ? "step" : undefined}
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 font-mono text-[11px] font-medium tabular-nums transition-colors duration-100"
                style={{
                  backgroundColor: isCurrent
                    ? "var(--studio-primary)"
                    : inLoop
                      ? "var(--studio-accent-soft)"
                      : "var(--studio-surface)",
                  border: `1px solid ${
                    isCurrent
                      ? "var(--studio-primary)"
                      : inLoop
                        ? "var(--studio-accent)"
                        : "var(--studio-border)"
                  }`,
                  color: isCurrent
                    ? "var(--studio-primary-fg)"
                    : inLoop
                      ? "var(--studio-accent)"
                      : "var(--studio-ink)",
                }}
              >
                <span>B{barMeta.bar}</span>
                {barMeta.uncertainCount > 0 ? (
                  <span
                    aria-label={`${barMeta.uncertainCount} uncertain note`}
                    className="rounded px-1 text-[9px] font-bold"
                    style={{
                      backgroundColor: "var(--studio-warning)",
                      color: "oklch(0.1 0 0)",
                    }}
                  >
                    ?{barMeta.uncertainCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Bar-range click-to-loop selector */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label
            htmlFor="loop-bar-start"
            className="text-[11px]"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            Loop bars
          </label>
          <select
            id="loop-bar-start"
            data-testid="tab-loop-start-bar"
            value={loopAnchorBar}
            onChange={(e) => {
              const nextStart = Number(e.target.value);
              setLoopAnchorBar(nextStart);
              if (loopEndBar < nextStart) setLoopEndBar(nextStart);
            }}
            className="h-7 rounded-md px-1.5 font-mono text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {conversion.bars.map((b) => (
              <option key={b.bar} value={b.bar}>
                Bar {b.bar}
              </option>
            ))}
          </select>
          <span style={{ color: "var(--studio-ink-muted)" }}>–</span>
          <label htmlFor="loop-bar-end" className="sr-only">
            Loop end bar
          </label>
          <select
            id="loop-bar-end"
            data-testid="tab-loop-end-bar"
            value={loopEndBar}
            onChange={(e) => setLoopEndBar(Number(e.target.value))}
            className="h-7 rounded-md px-1.5 font-mono text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border)",
              color: "var(--studio-ink)",
            }}
          >
            {conversion.bars.map((b) => (
              <option key={b.bar} value={b.bar}>
                Bar {b.bar}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="tab-apply-bar-loop"
            onClick={() => applyBarRangeLoop(loopAnchorBar, loopEndBar)}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-accent-soft)",
              border: "1px solid var(--studio-accent)",
              color: "var(--studio-accent)",
            }}
          >
            <Repeat aria-hidden="true" className="h-3 w-3" />
            <span>Loop Range</span>
          </button>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px]">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
            />
            <span style={{ color: "var(--studio-ink-secondary)" }}>
              Auto-scroll
            </span>
          </label>
        </div>
      </div>

      {/* Confidence Markers Banner (clickable to inspect uncertain notes in the manual editor) */}
      {conversion.uncertainNotes.length > 0 ? (
        <div
          data-testid="tab-confidence-markers"
          className="flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "oklch(0.18 0.035 75)",
            border: "1px solid oklch(0.45 0.11 75)",
          }}
        >
          <span
            className="inline-flex items-center gap-1.5 font-medium"
            style={{ color: "var(--studio-warning)" }}
          >
            <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
            <span>
              {conversion.uncertainNotes.length} uncertain{" "}
              {conversion.uncertainNotes.length === 1 ? "note" : "notes"} flagged
              for review:
            </span>
          </span>
          {conversion.uncertainNotes.map((marker) => {
            const isSelected = selectedNoteId === marker.noteId;
            return (
              <button
                key={marker.noteId}
                type="button"
                data-testid={`uncertain-note-pill-${marker.noteId}`}
                onClick={() => {
                  const barMeta = conversion.bars[marker.barIndex];
                  if (barMeta) seek(barMeta.startTime);
                  onSelectNote?.(marker.noteId);
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[11px] tabular-nums"
                style={{
                  backgroundColor: isSelected
                    ? "var(--studio-warning)"
                    : "var(--studio-well)",
                  border: "1px solid var(--studio-warning)",
                  color: isSelected
                    ? "oklch(0.1 0 0)"
                    : "var(--studio-warning)",
                }}
              >
                <span>
                  B{marker.bar} · S{marker.string}/F{marker.fret}
                </span>
                <span>({Math.round(marker.confidence * 100)}%)</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* M6 Note-Level Take Error Badges Overlay Strip */}
      {noteFeedback.length > 0 ? (
        <div
          data-testid="tab-note-feedback-overlay"
          className="flex flex-wrap items-center gap-1.5 rounded-lg px-3 py-2 text-xs"
          style={{
            backgroundColor: "var(--studio-rail)",
            border: "1px solid var(--studio-border-strong)",
          }}
        >
          <span
            className="mr-1 text-[11px] font-semibold"
            style={{ color: "var(--studio-ink)" }}
          >
            Note Feedback ({noteFeedback.length}):
          </span>
          {noteFeedback.map((fb) => {
            const color =
              fb.status === "hit"
                ? "var(--studio-success)"
                : fb.status === "missed"
                  ? "var(--studio-danger)"
                  : fb.status === "low_confidence"
                    ? "var(--studio-ink-secondary)"
                    : fb.status === "early"
                      ? "var(--studio-accent)"
                      : "var(--studio-warning)";
            const centsStr =
              fb.noteResult.cents_error !== null
                ? `${fb.noteResult.cents_error >= 0 ? "+" : ""}${Math.round(fb.noteResult.cents_error)}¢`
                : null;
            const msStr =
              fb.noteResult.onset_offset_ms !== null
                ? `${fb.noteResult.onset_offset_ms >= 0 ? "+" : ""}${Math.round(fb.noteResult.onset_offset_ms)}ms`
                : null;
            const badgeDetail =
              fb.status === "missed"
                ? "Missed"
                : fb.status === "low_confidence"
                  ? "Low Conf"
                  : [centsStr, msStr].filter(Boolean).join(" · ") || "✓";
            const expectedId = fb.noteResult.expected_note_id;

            return (
              <button
                key={fb.noteResult.id}
                type="button"
                data-testid={`tab-feedback-badge-${expectedId ?? fb.noteResult.id}`}
                onClick={() => {
                  const barIdx = Math.max(0, (fb.bar ?? 1) - 1);
                  const barMeta = conversion.bars[barIdx];
                  if (barMeta) seek(barMeta.startTime);
                  if (expectedId) onSelectNote?.(expectedId);
                }}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-[10px] tabular-nums"
                style={{
                  backgroundColor: "var(--studio-well)",
                  border: `1px solid ${color}`,
                  color,
                }}
              >
                <span>
                  {fb.bar ? `B${fb.bar} ` : ""}
                  {fb.expectedNoteName}
                </span>
                <span>({badgeDetail})</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {/* alphaTab SVG Canvas + Synced Web Audio Playhead & Loop Overlays */}
      <div
        ref={scrollContainerRef}
        data-testid="alphatab-scroll-viewport"
        className="relative max-h-[460px] overflow-auto rounded-lg p-3"
        style={{
          backgroundColor: "var(--studio-well)",
          border: "1px solid var(--studio-border)",
        }}
      >
        <div className="relative min-h-[180px]">
          {/* alphaTab mount target */}
          <div
            ref={alphaTabHostRef}
            data-testid="alphatab-render-surface"
            className="w-full"
          />

          {/* Looped bar-range visual highlight overlays */}
          {loopedBarRects.map((rect) => (
            <div
              key={`loop-bar-${rect.barIndex}`}
              aria-hidden="true"
              data-testid={`alphatab-loop-overlay-${rect.barNumber}`}
              className="pointer-events-none absolute rounded"
              style={{
                left: `${rect.x}px`,
                top: `${rect.y}px`,
                width: `${rect.w}px`,
                height: `${rect.h}px`,
                backgroundColor: "var(--studio-accent)",
                opacity: 0.12,
                border: "1px solid var(--studio-accent)",
              }}
            />
          ))}

          {/* Uncertain bar subtle visual indicators directly on top of rendered tab */}
          {barRects.map((rect) => {
            const meta = conversion.bars[rect.barIndex];
            if (!meta || meta.uncertainCount === 0) return null;
            return (
              <div
                key={`uncertain-bar-${rect.barIndex}`}
                aria-hidden="true"
                className="pointer-events-none absolute rounded px-1 font-mono text-[9px] font-bold"
                style={{
                  left: `${rect.x + Math.max(4, rect.w - 38)}px`,
                  top: `${Math.max(0, rect.y - 2)}px`,
                  backgroundColor: "oklch(0.24 0.06 75)",
                  border: "1px solid var(--studio-warning)",
                  color: "var(--studio-warning)",
                }}
              >
                ? {meta.uncertainCount}
              </div>
            );
          })}

          {/* Web Audio-synced 60 fps playhead cursor */}
          {activeBarRect ? (
            <div
              aria-hidden="true"
              data-testid="alphatab-playhead-cursor"
              className="pointer-events-none absolute left-0 top-0 w-0.5 rounded-full"
              style={{
                height: `${Math.max(48, activeBarRect.h)}px`,
                backgroundColor: "var(--studio-primary-text)",
                boxShadow: "0 0 10px oklch(0.76 0.165 48 / 0.85)",
                transform: `translate3d(${cursorX}px, ${activeBarRect.y}px, 0)`,
                willChange: "transform",
              }}
            />
          ) : null}

          {renderStatus === "loading" ? (
            <div
              className="flex min-h-[160px] items-center justify-center text-xs"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Rendering staff &amp; 6-string tablature with alphaTab...
            </div>
          ) : null}

          {renderStatus === "error" && renderError ? (
            <div
              role="alert"
              className="rounded-lg p-3 text-xs"
              style={{
                backgroundColor: "oklch(0.20 0.06 25)",
                border: "1px solid var(--studio-danger)",
                color: "var(--studio-ink)",
              }}
            >
              Tab render error: {renderError}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
