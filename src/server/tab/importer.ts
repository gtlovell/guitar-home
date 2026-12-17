import crypto from "node:crypto";
import path from "node:path";
import {
  alphaTabScoreToLessonDocument,
  createEditHistory,
  parseAsciiTabToLesson,
  type AlphaTabScoreLike,
  type ImportedTabFormat,
  type LessonDocument,
} from "@/core";
import { getServerAssetStore } from "@/server/storage/assets";
import {
  saveLessonRecord,
  type PersistedLessonRecord,
} from "@/server/storage/lessons";
import type { ServerStorageContext } from "@/server/storage/sqlite-adapter";

export interface TabImportInput {
  fileName: string;
  bytes: Uint8Array;
  songId?: string | null;
  titleOverride?: string;
}

export interface TabImportResult extends PersistedLessonRecord {
  format: ImportedTabFormat;
  originalAssetPath: string;
  originalFileName: string;
}

const GP_EXTENSIONS = new Set([".gp", ".gp3", ".gp4", ".gp5", ".gpx", ".gp7"]);
const MUSICXML_EXTENSIONS = new Set([".xml", ".musicxml", ".mxl"]);
const ASCII_EXTENSIONS = new Set([".txt", ".tab", ".ascii"]);

export function detectTabImportFormat(fileName: string): {
  format: ImportedTabFormat;
  ext: string;
} | null {
  const ext = path.extname(fileName).toLowerCase();
  if (GP_EXTENSIONS.has(ext)) return { format: "gp", ext };
  if (MUSICXML_EXTENSIONS.has(ext)) return { format: "musicxml", ext };
  if (ASCII_EXTENSIONS.has(ext)) return { format: "ascii", ext };
  return null;
}

function getMimeForTabFormat(format: ImportedTabFormat, ext: string): string {
  if (format === "ascii") return "text/plain; charset=utf-8";
  if (format === "musicxml") {
    return ext === ".mxl"
      ? "application/vnd.recordare.musicxml"
      : "application/vnd.recordare.musicxml+xml";
  }
  return "application/octet-stream";
}

/**
 * Imports a Guitar Pro (.gp/.gp5/.gpx), MusicXML (.xml/.musicxml/.mxl), or ASCII tab file
 * into Guitar Home's normalized `LessonDocument` / `Tab` / `TabNote` schema while preserving
 * the raw original file bytes alongside it in `ServerAssetStore`.
 */
export async function importExternalTabFile(
  ctx: ServerStorageContext,
  input: TabImportInput,
): Promise<TabImportResult> {
  const detected = detectTabImportFormat(input.fileName);
  if (!detected) {
    throw new Error(
      "Unsupported tab format. Please import Guitar Pro (.gp, .gp5, .gpx), MusicXML (.xml, .musicxml, .mxl), or ASCII tab (.txt, .tab).",
    );
  }

  if (input.bytes.byteLength === 0) {
    throw new Error("Uploaded tab file is empty.");
  }

  const lessonId = `lesson-import-${detected.format}-${crypto.randomUUID().slice(0, 8)}`;
  const tabId = `tab-${lessonId}`;
  const originalAssetPath = `tabs/${tabId}/original${detected.ext}`;

  let lessonDoc: LessonDocument;

  if (detected.format === "ascii") {
    const asciiText = new TextDecoder("utf-8").decode(input.bytes);
    lessonDoc = parseAsciiTabToLesson(asciiText, {
      id: lessonId,
      songId: input.songId ?? undefined,
      title: input.titleOverride,
      originalFileName: input.fileName,
      originalAssetPath,
    });
  } else {
    const alphaTab = await import("@coderline/alphatab");
    const settings = new alphaTab.Settings();
    settings.core.logLevel = alphaTab.LogLevel.None;
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
      input.bytes,
      settings,
    ) as unknown as AlphaTabScoreLike;

    lessonDoc = alphaTabScoreToLessonDocument(score, {
      id: lessonId,
      songId: input.songId ?? undefined,
      titleOverride: input.titleOverride,
      format: detected.format,
      originalFileName: input.fileName,
      originalAssetPath,
    });
  }

  // Preserve original GP / MusicXML / ASCII bytes verbatim so zero source metadata is lost
  const assetStore = getServerAssetStore();
  await assetStore.put(originalAssetPath, input.bytes, {
    contentType: getMimeForTabFormat(detected.format, detected.ext),
    custom: {
      originalFileName: input.fileName,
      format: detected.format,
      lessonId,
      tabId,
    },
  });

  const saved = saveLessonRecord(ctx, lessonDoc, createEditHistory(), {
    tabFormat: detected.format,
    originalFilePath: originalAssetPath,
  });

  return {
    ...saved,
    format: detected.format,
    originalAssetPath,
    originalFileName: input.fileName,
  };
}
