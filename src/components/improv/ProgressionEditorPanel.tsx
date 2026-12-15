"use client";

import React, { useMemo, useState } from "react";
import {
  Check,
  Copy,
  Edit3,
  Plus,
  Save,
  SplitSquareHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  IMPROV_STYLE_LIST,
  tryParseChordSymbol,
  validateProgressionBars,
  type ImprovStyleId,
  type Progression,
  type ProgressionRecord,
} from "@/core";

export interface ProgressionEditorPanelProps {
  progressions: readonly ProgressionRecord[];
  selectedProgressionId: string;
  onSelectProgression: (progression: ProgressionRecord) => void;
  onCreateProgression: (payload: {
    name: string;
    key: string;
    style: string;
    tempo: number;
    bars_json: Progression["bars_json"];
  }) => Promise<ProgressionRecord | null>;
  onUpdateProgression: (
    id: string,
    payload: {
      name: string;
      key: string;
      style: string;
      tempo: number;
      bars_json: Progression["bars_json"];
    },
  ) => Promise<ProgressionRecord | null>;
  onDeleteProgression: (id: string) => Promise<void>;
}

const FUSION_CHORD_CHIPS = [
  "Dm9",
  "G13b9",
  "Cmaj7#11",
  "A7alt",
  "Fm11",
  "Bb13sus4",
  "D/F#",
  "Bm7b5",
  "G7#9",
  "Abmaj7#11",
] as const;

interface DraftState {
  editingId: string | null; // null = creating new progression
  name: string;
  key: string;
  style: ImprovStyleId;
  tempo: number;
  bars: Progression["bars_json"];
}

function cloneBars(bars: Progression["bars_json"]): Progression["bars_json"] {
  return bars.map((bar) => ({
    chords: bar.chords.map((c) => ({ symbol: c.symbol, beats: c.beats })),
  }));
}

export function ProgressionEditorPanel({
  progressions,
  selectedProgressionId,
  onSelectProgression,
  onCreateProgression,
  onUpdateProgression,
  onDeleteProgression,
}: ProgressionEditorPanelProps) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [focusedCell, setFocusedCell] = useState<{ barIdx: number; chordIdx: number }>({
    barIdx: 0,
    chordIdx: 0,
  });

  const selected =
    progressions.find((p) => p.id === selectedProgressionId) ?? progressions[0]!;

  const [draft, setDraft] = useState<DraftState>(() => ({
    editingId: null,
    name: "Custom Fusion Sketch",
    key: "D Dorian",
    style: "fusion_legato",
    tempo: 108,
    bars: [
      { chords: [{ symbol: "Dm9", beats: 4 }] },
      { chords: [{ symbol: "G13", beats: 4 }] },
      { chords: [{ symbol: "Cmaj7#11", beats: 4 }] },
      { chords: [{ symbol: "A7alt", beats: 4 }] },
    ],
  }));

  const validation = useMemo(
    () => validateProgressionBars(draft.bars),
    [draft.bars],
  );

  const openNewDraft = () => {
    setErrorMsg(null);
    setStatusMsg(null);
    setDraft({
      editingId: null,
      name: "Custom Fusion Sketch",
      key: "D Dorian",
      style: "fusion_legato",
      tempo: 108,
      bars: [
        { chords: [{ symbol: "Dm9", beats: 4 }] },
        { chords: [{ symbol: "G13b9", beats: 4 }] },
        { chords: [{ symbol: "Cmaj7#11", beats: 4 }] },
        { chords: [{ symbol: "A7alt", beats: 4 }] },
      ],
    });
    setFocusedCell({ barIdx: 0, chordIdx: 0 });
    setEditorOpen(true);
  };

  const openDuplicateSelected = () => {
    if (!selected) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setDraft({
      editingId: null,
      name: `${selected.name} (Custom)`,
      key: selected.key,
      style: (IMPROV_STYLE_LIST.some((s) => s.id === selected.style)
        ? selected.style
        : "fusion_legato") as ImprovStyleId,
      tempo: selected.tempo,
      bars: cloneBars(selected.bars_json),
    });
    setFocusedCell({ barIdx: 0, chordIdx: 0 });
    setEditorOpen(true);
  };

  const openEditSelected = () => {
    if (!selected) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setDraft({
      editingId: selected.isPreset ? null : selected.id,
      name: selected.isPreset ? `${selected.name} (Edited)` : selected.name,
      key: selected.key,
      style: (IMPROV_STYLE_LIST.some((s) => s.id === selected.style)
        ? selected.style
        : "fusion_legato") as ImprovStyleId,
      tempo: selected.tempo,
      bars: cloneBars(selected.bars_json),
    });
    setFocusedCell({ barIdx: 0, chordIdx: 0 });
    setEditorOpen(true);
  };

  const updateChordSymbol = (barIdx: number, chordIdx: number, symbol: string) => {
    setDraft((prev) => {
      const nextBars = cloneBars(prev.bars);
      if (nextBars[barIdx]?.chords[chordIdx]) {
        nextBars[barIdx]!.chords[chordIdx]!.symbol = symbol;
      }
      return { ...prev, bars: nextBars };
    });
  };

  const toggleSplitBar = (barIdx: number) => {
    setDraft((prev) => {
      const nextBars = cloneBars(prev.bars);
      const bar = nextBars[barIdx];
      if (!bar) return prev;
      if (bar.chords.length === 1) {
        bar.chords = [
          { symbol: bar.chords[0]!.symbol, beats: 2 },
          { symbol: "G13", beats: 2 },
        ];
      } else {
        bar.chords = [{ symbol: bar.chords[0]!.symbol, beats: 4 }];
      }
      return { ...prev, bars: nextBars };
    });
  };

  const addBar = () => {
    setDraft((prev) => {
      if (prev.bars.length >= 16) return prev;
      const lastSymbol =
        prev.bars[prev.bars.length - 1]?.chords[0]?.symbol ?? "Dm9";
      return {
        ...prev,
        bars: [...cloneBars(prev.bars), { chords: [{ symbol: lastSymbol, beats: 4 }] }],
      };
    });
  };

  const removeBar = (barIdx: number) => {
    setDraft((prev) => {
      if (prev.bars.length <= 1) return prev;
      const nextBars = cloneBars(prev.bars);
      nextBars.splice(barIdx, 1);
      return { ...prev, bars: nextBars };
    });
  };

  const handleSave = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!draft.name.trim()) {
      setErrorMsg("Enter a progression name.");
      return;
    }
    if (!validation.valid) {
      setErrorMsg(validation.errors[0] ?? "Fix invalid chord symbols before saving.");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: draft.name.trim(),
        key: draft.key.trim() || "C Major",
        style: draft.style,
        tempo: Math.max(40, Math.min(260, Math.round(draft.tempo))),
        bars_json: draft.bars,
      };
      const saved = draft.editingId
        ? await onUpdateProgression(draft.editingId, payload)
        : await onCreateProgression(payload);
      if (saved) {
        onSelectProgression(saved);
        setStatusMsg(`Saved "${saved.name}" to SQLite`);
        setEditorOpen(false);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save progression",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      data-testid="progression-library-panel"
      className="flex flex-col gap-3 rounded-xl p-4"
      style={{
        backgroundColor: "var(--studio-surface)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 text-sm font-semibold">
            Session Progressions &amp; Chord Grid Editor
          </h2>
          <p
            className="m-0 mt-0.5 text-xs"
            style={{ color: "var(--studio-ink-muted)" }}
          >
            6 built-in jazz, funk, blues, neo-soul &amp; pop sessions plus custom
            SQLite progressions with fusion chord parsing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {statusMsg ? (
            <span
              data-testid="progression-saved-badge"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium"
              style={{
                backgroundColor: "oklch(0.22 0.05 150)",
                border: "1px solid var(--studio-success)",
                color: "var(--studio-success)",
              }}
            >
              <Check aria-hidden="true" className="h-3.5 w-3.5" />
              <span>{statusMsg}</span>
            </span>
          ) : null}

          <button
            type="button"
            data-testid="progression-new-btn"
            onClick={openNewDraft}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-primary)",
              color: "var(--studio-primary-fg)",
            }}
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
            <span>New Progression</span>
          </button>

          <button
            type="button"
            data-testid="progression-duplicate-btn"
            onClick={openDuplicateSelected}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <Copy aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Duplicate</span>
          </button>

          <button
            type="button"
            data-testid="progression-edit-btn"
            onClick={openEditSelected}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-rail)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <Edit3 aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{selected?.isPreset ? "Customize" : "Edit"}</span>
          </button>

          {selected && !selected.isPreset ? (
            <button
              type="button"
              data-testid="progression-delete-btn"
              onClick={() => void onDeleteProgression(selected.id)}
              className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-danger)",
                color: "var(--studio-danger)",
              }}
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Delete</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Preset & Custom Progression Cards */}
      <div
        className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3"
        role="listbox"
        aria-label="Chord progressions"
      >
        {progressions.map((prog) => {
          const isSelected = prog.id === selected?.id;
          const chordSummary = prog.bars_json
            .slice(0, 6)
            .map((b) => b.chords.map((c) => c.symbol).join(" / "));
          return (
            <button
              key={prog.id}
              type="button"
              role="option"
              aria-selected={isSelected}
              data-testid={`progression-card-${prog.id}`}
              onClick={() => onSelectProgression(prog)}
              className="flex flex-col items-start gap-1.5 rounded-lg p-3 text-left transition-colors duration-150"
              style={{
                backgroundColor: isSelected
                  ? "var(--studio-surface-hover)"
                  : "var(--studio-well)",
                border: `1px solid ${
                  isSelected
                    ? "var(--studio-primary-text)"
                    : "var(--studio-border)"
                }`,
              }}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold">
                  {prog.name}
                </span>
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                  style={{
                    backgroundColor: "var(--studio-rail)",
                    border: "1px solid var(--studio-border)",
                    color: "var(--studio-ink-secondary)",
                  }}
                >
                  {prog.tempo} BPM · {prog.bars_json.length}b
                </span>
              </div>

              <div className="flex items-center gap-1.5 text-[11px]">
                <span style={{ color: "var(--studio-primary-text)" }}>
                  {prog.key}
                </span>
                <span style={{ color: "var(--studio-ink-muted)" }}>·</span>
                <span style={{ color: "var(--studio-ink-secondary)" }}>
                  {prog.isPreset ? "Preset" : "Custom SQLite"}
                </span>
              </div>

              <div className="mt-0.5 flex flex-wrap gap-1">
                {chordSummary.map((label, idx) => (
                  <span
                    key={`${prog.id}-ch-${idx}`}
                    className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      backgroundColor: "var(--studio-surface)",
                      border: "1px solid var(--studio-border)",
                      color: "var(--studio-ink)",
                    }}
                  >
                    {label}
                  </span>
                ))}
                {prog.bars_json.length > 6 ? (
                  <span
                    className="px-1 py-0.5 font-mono text-[10px]"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    +{prog.bars_json.length - 6} bars
                  </span>
                ) : null}
              </div>
            </button>
          );
        })}
      </div>

      {/* Interactive Bar / Chord Grid Editor Drawer */}
      {editorOpen ? (
        <div
          data-testid="progression-editor-drawer"
          className="mt-1 flex flex-col gap-3 rounded-xl p-4"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-primary-text)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 text-xs font-semibold uppercase tracking-wider">
              {draft.editingId ? "Edit Custom Progression" : "Author Custom Progression"}
            </h3>
            <button
              type="button"
              aria-label="Close progression editor"
              onClick={() => setEditorOpen(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink-secondary)",
              }}
            >
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Name</span>
              <input
                data-testid="editor-prog-name"
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Key / Mode</span>
              <input
                data-testid="editor-prog-key"
                type="text"
                value={draft.key}
                onChange={(e) => setDraft({ ...draft, key: e.target.value })}
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              />
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Style Tag</span>
              <select
                data-testid="editor-prog-style"
                value={draft.style}
                onChange={(e) =>
                  setDraft({ ...draft, style: e.target.value as ImprovStyleId })
                }
                className="h-8 rounded-md px-2 text-xs"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              >
                {IMPROV_STYLE_LIST.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-xs">
              <span style={{ color: "var(--studio-ink-muted)" }}>Tempo (BPM)</span>
              <input
                data-testid="editor-prog-tempo"
                type="number"
                min={40}
                max={260}
                value={draft.tempo}
                onChange={(e) =>
                  setDraft({ ...draft, tempo: Number(e.target.value) || 108 })
                }
                className="h-8 rounded-md px-2 font-mono text-xs tabular-nums"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border-strong)",
                  color: "var(--studio-ink)",
                }}
              />
            </label>
          </div>

          {/* Quick Fusion Chord Palette */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span style={{ color: "var(--studio-ink-muted)" }}>
              Quick insert into Bar {focusedCell.barIdx + 1}:
            </span>
            {FUSION_CHORD_CHIPS.map((sym) => (
              <button
                key={sym}
                type="button"
                onClick={() =>
                  updateChordSymbol(focusedCell.barIdx, focusedCell.chordIdx, sym)
                }
                className="rounded px-1.5 py-0.5 font-mono text-[11px]"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-accent)",
                }}
              >
                {sym}
              </button>
            ))}
          </div>

          {/* Bar / Chord Grid */}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {draft.bars.map((bar, barIdx) => (
              <div
                key={`edit-bar-${barIdx}`}
                data-testid={`editor-bar-${barIdx + 1}`}
                className="flex flex-col gap-1.5 rounded-lg p-2.5"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                }}
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span
                    className="font-mono font-semibold"
                    style={{ color: "var(--studio-ink-muted)" }}
                  >
                    Bar {barIdx + 1}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      title={
                        bar.chords.length === 1
                          ? "Split bar into 2 chords (2+2 beats)"
                          : "Merge bar into 1 chord (4 beats)"
                      }
                      onClick={() => toggleSplitBar(barIdx)}
                      className="inline-flex h-5 items-center gap-0.5 rounded px-1 text-[10px]"
                      style={{
                        backgroundColor: "var(--studio-well)",
                        border: "1px solid var(--studio-border)",
                        color: "var(--studio-ink-secondary)",
                      }}
                    >
                      <SplitSquareHorizontal aria-hidden="true" className="h-3 w-3" />
                      <span>{bar.chords.length === 1 ? "2+2" : "4"}</span>
                    </button>
                    {draft.bars.length > 1 ? (
                      <button
                        type="button"
                        aria-label={`Remove bar ${barIdx + 1}`}
                        onClick={() => removeBar(barIdx)}
                        className="inline-flex h-5 w-5 items-center justify-center rounded"
                        style={{
                          backgroundColor: "var(--studio-well)",
                          color: "var(--studio-ink-muted)",
                        }}
                      >
                        <X aria-hidden="true" className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                </div>

                <div
                  className={
                    bar.chords.length > 1 ? "grid grid-cols-2 gap-1.5" : "flex flex-col gap-1"
                  }
                >
                  {bar.chords.map((chord, cIdx) => {
                    const parsed = tryParseChordSymbol(chord.symbol);
                    return (
                      <div key={`b-${barIdx}-c-${cIdx}`} className="flex flex-col gap-0.5">
                        <input
                          data-testid={`editor-chord-${barIdx + 1}-${cIdx + 1}`}
                          type="text"
                          value={chord.symbol}
                          onFocus={() => setFocusedCell({ barIdx, chordIdx: cIdx })}
                          onChange={(e) =>
                            updateChordSymbol(barIdx, cIdx, e.target.value)
                          }
                          aria-label={`Bar ${barIdx + 1} chord ${cIdx + 1}`}
                          className="h-7 w-full rounded px-2 font-mono text-xs font-semibold"
                          style={{
                            backgroundColor: "var(--studio-well)",
                            border: `1px solid ${
                              parsed ? "var(--studio-border-strong)" : "var(--studio-danger)"
                            }`,
                            color: "var(--studio-ink)",
                          }}
                        />
                        <span
                          className="truncate font-mono text-[10px]"
                          style={{
                            color: parsed
                              ? "var(--studio-ink-muted)"
                              : "var(--studio-danger)",
                          }}
                        >
                          {parsed
                            ? `${parsed.compatibleScales[0]?.name ?? parsed.quality} · ${chord.beats}b`
                            : "Invalid chord"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {errorMsg ? (
            <p
              data-testid="editor-error-msg"
              className="m-0 text-xs"
              style={{ color: "var(--studio-danger)" }}
            >
              {errorMsg}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-testid="editor-add-bar-btn"
              onClick={addBar}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border-strong)",
                color: "var(--studio-ink)",
              }}
            >
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Add Bar ({draft.bars.length}/16)</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="h-8 rounded-md px-3 text-xs font-medium"
                style={{
                  backgroundColor: "var(--studio-surface)",
                  border: "1px solid var(--studio-border)",
                  color: "var(--studio-ink-secondary)",
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="editor-save-progression-btn"
                disabled={saving || !validation.valid}
                onClick={() => void handleSave()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: "var(--studio-primary)",
                  color: "var(--studio-primary-fg)",
                }}
              >
                <Save aria-hidden="true" className="h-3.5 w-3.5" />
                <span>{saving ? "Saving..." : "Save to SQLite"}</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
