"use client";

import React, { useRef, useState, type ChangeEvent } from "react";
import { FileCode2, FileUp, Upload } from "lucide-react";
import type { LessonDocument, LessonEditHistory } from "@/core";

interface ImportedLessonPayload {
  lesson: LessonDocument;
  history: LessonEditHistory;
  isDemo: boolean;
  format?: string;
  originalAssetPath?: string;
  originalFileName?: string;
}

export interface TabImportPanelProps {
  activeSongId?: string | null;
  onImported: (record: ImportedLessonPayload) => void;
}

const SAMPLE_FUSION_ASCII_TAB = `Title: D Dorian Fusion Study (ASCII)
Tempo: 112
Time: 4/4

[Verse Legato]
e|----------------------------|--------10~-----------------|
B|----------------10/12--13b15r13-|----10---13b15~---------|
G|---------10h12--------------|----------------------------|
D|--10h12---------------------|--12p10---------------------|
A|----------------------------|----------------------------|
E|----------------------------|----------------------------|
`;

export function TabImportPanel({
  activeSongId = null,
  onImported,
}: TabImportPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [asciiDraft, setAsciiDraft] = useState("");
  const [titleDraft, setTitleDraft] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsImporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const form = new FormData();
      form.append("file", file);
      if (activeSongId) form.append("songId", activeSongId);
      if (titleDraft.trim()) form.append("title", titleDraft.trim());

      const res = await fetch("/api/lessons/import", {
        method: "POST",
        body: form,
      });
      const data = (await res.json()) as ImportedLessonPayload & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to import tab file");
      }
      setStatusMsg(
        `Imported "${data.lesson.title}" (${data.format?.toUpperCase() ?? "TAB"} · ${data.lesson.notes.length} notes · original file preserved)`,
      );
      onImported(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Tab import failed");
    } finally {
      setIsImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleImportAscii = async () => {
    if (!asciiDraft.trim()) return;
    setIsImporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/lessons/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          asciiText: asciiDraft,
          title: titleDraft.trim() || undefined,
          songId: activeSongId ?? null,
          fileName: "pasted-ascii-tab.txt",
        }),
      });
      const data = (await res.json()) as ImportedLessonPayload & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Failed to parse ASCII tab");
      }
      setStatusMsg(
        `Imported "${data.lesson.title}" (${data.lesson.tuning.length}-string · ${data.lesson.notes.length} notes)`,
      );
      onImported(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "ASCII import failed");
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div
      data-testid="tab-import-panel"
      className="flex flex-col gap-2.5 rounded-xl p-3.5"
      style={{
        backgroundColor: "var(--studio-rail)",
        border: "1px solid var(--studio-border)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileUp
            aria-hidden="true"
            className="h-4 w-4"
            style={{ color: "var(--studio-accent)" }}
          />
          <div>
            <h3 className="m-0 text-xs font-semibold">
              Import External Tab (Guitar Pro · MusicXML · ASCII)
            </h3>
            <p
              className="m-0 text-[11px]"
              style={{ color: "var(--studio-ink-muted)" }}
            >
              Imports .gp, .gp5, .gpx, MusicXML, and 4–8 string ASCII tabs into the
              editor while preserving the original file.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".gp,.gp3,.gp4,.gp5,.gpx,.gp7,.xml,.musicxml,.mxl,.txt,.tab"
            data-testid="tab-import-file-input"
            onChange={(e) => void handleFileChange(e)}
            className="sr-only"
          />
          <button
            type="button"
            disabled={isImporting}
            data-testid="tab-import-upload-btn"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-50"
            style={{
              backgroundColor: "var(--studio-accent)",
              color: "var(--studio-bg)",
            }}
          >
            <Upload aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{isImporting ? "Importing..." : "Upload GP / XML / TXT"}</span>
          </button>

          <button
            type="button"
            data-testid="tab-import-ascii-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--studio-surface)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          >
            <FileCode2 aria-hidden="true" className="h-3.5 w-3.5" />
            <span>{expanded ? "Hide ASCII Paste" : "Paste ASCII Tab"}</span>
          </button>
        </div>
      </div>

      {statusMsg ? (
        <div
          role="status"
          data-testid="tab-import-status"
          className="rounded-md px-2.5 py-1.5 text-xs"
          style={{
            backgroundColor: "var(--studio-well)",
            border: "1px solid var(--studio-success)",
            color: "var(--studio-success)",
          }}
        >
          {statusMsg}
        </div>
      ) : null}

      {errorMsg ? (
        <div
          role="alert"
          data-testid="tab-import-error"
          className="rounded-md px-2.5 py-1.5 text-xs"
          style={{
            backgroundColor: "oklch(0.20 0.06 25)",
            border: "1px solid var(--studio-danger)",
            color: "var(--studio-ink)",
          }}
        >
          {errorMsg}
        </div>
      ) : null}

      {expanded ? (
        <div className="flex flex-col gap-2 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              data-testid="tab-import-title-input"
              placeholder="Optional custom lesson title"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              className="h-8 min-w-[200px] flex-1 rounded-md px-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-well)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-ink)",
              }}
            />
            <button
              type="button"
              data-testid="tab-import-load-sample-ascii"
              onClick={() => setAsciiDraft(SAMPLE_FUSION_ASCII_TAB)}
              className="h-8 rounded-md px-2.5 text-xs"
              style={{
                backgroundColor: "var(--studio-surface)",
                border: "1px solid var(--studio-border)",
                color: "var(--studio-primary-text)",
              }}
            >
              Load Sample Fusion ASCII
            </button>
          </div>

          <textarea
            data-testid="tab-import-ascii-textarea"
            rows={7}
            placeholder={"e|---12h14p12b14r12---|\nB|--------------------|\n..."}
            value={asciiDraft}
            onChange={(e) => setAsciiDraft(e.target.value)}
            className="w-full rounded-md p-2.5 font-mono text-xs"
            style={{
              backgroundColor: "var(--studio-well)",
              border: "1px solid var(--studio-border-strong)",
              color: "var(--studio-ink)",
            }}
          />

          <div className="flex justify-end">
            <button
              type="button"
              disabled={isImporting || !asciiDraft.trim()}
              data-testid="tab-import-ascii-submit"
              onClick={() => void handleImportAscii()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold disabled:opacity-45"
              style={{
                backgroundColor: "var(--studio-primary)",
                color: "var(--studio-primary-fg)",
              }}
            >
              <span>{isImporting ? "Parsing..." : "Import ASCII Tab"}</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
