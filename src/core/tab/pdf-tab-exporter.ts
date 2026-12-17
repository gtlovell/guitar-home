import { midiToNoteName } from "../music/constants";
import {
  LessonDocumentSchema,
  type LessonDocument,
  type LessonNote,
} from "../schema/lesson";
import { getTotalLessonBars, timeSecondsToBeat } from "./tempo-sync";

export interface PdfTabNoteCell {
  noteId: string;
  string: number; // 1 = highest string, N = lowest string
  fret: number;
  beatOffsetInBar: number;
  label: string; // e.g. "13b1~", "(12)", "14h", "7/"
  articulationBadge: string; // above-staff cue such as "PM", "b1", "~"
  fingerLabel: string; // e.g. "3" or "T"
  uncertain: boolean;
}

export interface PdfTabBarLayout {
  barNumber: number;
  sectionHeader: string | null;
  cueTexts: string[];
  notes: PdfTabNoteCell[];
}

export interface PdfTabSystemLayout {
  systemIndex: number;
  pageNumber: number;
  sectionHeader: string | null;
  bars: PdfTabBarLayout[];
  cues: Array<{ bar: number; text: string }>;
}

export interface PrintableTabLayout {
  title: string;
  bpm: number;
  timeSignature: string;
  tuningLabel: string;
  stringLabelsHighToLow: string[];
  capo: number;
  totalBars: number;
  totalPages: number;
  systems: PdfTabSystemLayout[];
}

export interface PdfTabExportOptions {
  barsPerSystem?: number;
  systemsPerPage?: number;
  exportedAt?: string;
}

function escapePdfText(raw: string): string {
  // Replace common Unicode music/punctuation glyphs with crisp PDF WinAnsi/ASCII equivalents
  const normalized = raw
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u00B7/g, "|")
    .replace(/\u266D/g, "b")
    .replace(/\u266F/g, "#")
    .replace(/[^\x20-\x7E]/g, " ");
  return normalized
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

export function formatNoteArticulationLabel(note: LessonNote): {
  fretText: string;
  aboveText: string;
} {
  let fretText = String(note.fret);
  const aboveParts: string[] = [];

  if (note.techniques.includes("ghost")) {
    fretText = `(${note.fret})`;
  } else if (note.techniques.includes("grace")) {
    fretText = `g${note.fret}`;
  }

  if (note.techniques.includes("bend")) {
    const semi = note.bendSemitones ?? 2;
    const stepStr =
      Math.abs(semi - 1) < 0.1
        ? "1/2"
        : Math.abs(semi - 2) < 0.1
          ? "1"
          : Math.abs(semi - 3) < 0.1
            ? "1.5"
            : `${Number((semi / 2).toFixed(1))}`;
    fretText += `b`;
    aboveParts.push(`b${stepStr}`);
  }

  if (note.techniques.includes("vibrato")) {
    const sym = note.vibratoStyle === "wide" ? "~~" : "~";
    aboveParts.push(sym);
  }

  if (note.techniques.includes("hammer_on")) {
    fretText += "h";
  } else if (note.techniques.includes("pull_off")) {
    fretText += "p";
  }

  if (note.techniques.includes("slide")) {
    const isDown =
      note.slideType === "into_from_above" || note.slideType === "out_down";
    fretText += isDown ? "\\" : "/";
  }

  if (note.techniques.includes("palm_mute")) {
    aboveParts.push("PM");
  }

  if (note.confidence < 0.75 || note.fingeringSource === "uncertain") {
    aboveParts.push("?");
  }

  return {
    fretText,
    aboveText: aboveParts.join(" "),
  };
}

/**
 * Computes a clean, paginated tablature layout (bars -> systems -> pages) with section headers,
 * practice cues, tuning labels, and note-level articulation markings.
 */
export function buildPrintableTabLayout(
  lessonInput: LessonDocument,
  options?: PdfTabExportOptions,
): PrintableTabLayout {
  const lesson = LessonDocumentSchema.parse(lessonInput);
  const totalBars = getTotalLessonBars(lesson);
  const beatsPerBar = Math.max(1, lesson.tempoMap.timeSignature[0] || 4);
  const barsPerSystem = Math.max(2, Math.min(6, options?.barsPerSystem ?? 4));
  const systemsPerPage = Math.max(2, Math.min(6, options?.systemsPerPage ?? 4));

  // Map section starts to bar numbers
  const sectionByBar = new Map<number, string>();
  for (const sec of lesson.sections) {
    const startBeat = timeSecondsToBeat(sec.startTime, lesson.tempoMap);
    const barNum = Math.max(
      1,
      Math.min(totalBars, Math.floor(startBeat / beatsPerBar) + 1),
    );
    if (!sectionByBar.has(barNum)) {
      sectionByBar.set(barNum, sec.name);
    }
  }

  // Map practice cues to bar numbers
  const cuesByBar = new Map<number, string[]>();
  for (const cue of lesson.cues) {
    const barNum =
      cue.bar ??
      Math.max(
        1,
        Math.min(
          totalBars,
          Math.floor(timeSecondsToBeat(cue.time, lesson.tempoMap) / beatsPerBar) + 1,
        ),
      );
    const list = cuesByBar.get(barNum) ?? [];
    list.push(cue.text);
    cuesByBar.set(barNum, list);
  }

  // Group notes into bars
  const notesByBar = new Map<number, PdfTabNoteCell[]>();
  const sortedNotes = [...lesson.notes].sort((a, b) =>
    a.startBeat !== b.startBeat ? a.startBeat - b.startBeat : a.string - b.string,
  );
  for (const note of sortedNotes) {
    const barNum = Math.max(
      1,
      Math.min(totalBars, Math.floor(note.startBeat / beatsPerBar) + 1),
    );
    const beatOffsetInBar = Math.max(0, note.startBeat - (barNum - 1) * beatsPerBar);
    const { fretText, aboveText } = formatNoteArticulationLabel(note);
    const list = notesByBar.get(barNum) ?? [];
    list.push({
      noteId: note.id,
      string: note.string,
      fret: note.fret,
      beatOffsetInBar,
      label: fretText,
      articulationBadge: aboveText,
      fingerLabel:
        note.leftFinger !== undefined ? String(note.leftFinger) : "",
      uncertain: note.confidence < 0.75 || note.fingeringSource === "uncertain",
    });
    notesByBar.set(barNum, list);
  }

  const bars: PdfTabBarLayout[] = [];
  for (let b = 1; b <= totalBars; b += 1) {
    bars.push({
      barNumber: b,
      sectionHeader: sectionByBar.get(b) ?? null,
      cueTexts: cuesByBar.get(b) ?? [],
      notes: notesByBar.get(b) ?? [],
    });
  }

  // Break into systems; start a new system when a section header appears mid-row (except bar 1 of row)
  const rawSystems: PdfTabBarLayout[][] = [];
  let currentRow: PdfTabBarLayout[] = [];
  for (const bar of bars) {
    if (
      currentRow.length >= barsPerSystem ||
      (bar.sectionHeader && currentRow.length > 0)
    ) {
      rawSystems.push(currentRow);
      currentRow = [];
    }
    currentRow.push(bar);
  }
  if (currentRow.length > 0) {
    rawSystems.push(currentRow);
  }

  const systems: PdfTabSystemLayout[] = rawSystems.map((rowBars, idx) => {
    const cues: Array<{ bar: number; text: string }> = [];
    for (const bar of rowBars) {
      for (const text of bar.cueTexts) {
        cues.push({ bar: bar.barNumber, text });
      }
    }
    return {
      systemIndex: idx,
      pageNumber: Math.floor(idx / systemsPerPage) + 1,
      sectionHeader: rowBars[0]?.sectionHeader ?? null,
      bars: rowBars,
      cues,
    };
  });

  const totalPages = Math.max(
    1,
    systems.reduce((max, s) => Math.max(max, s.pageNumber), 1),
  );

  // High-to-low string labels matching standard tablature (top line = string 1)
  const stringLabelsHighToLow = [...lesson.tuning]
    .reverse()
    .map((midi) => midiToNoteName(midi).replace(/\d+$/, ""));

  const tuningLabel = lesson.tuning.map((m) => midiToNoteName(m)).join(" ");

  return {
    title: lesson.title,
    bpm: Math.round(lesson.tempoMap.bpmEstimate),
    timeSignature: `${lesson.tempoMap.timeSignature[0]}/${lesson.tempoMap.timeSignature[1]}`,
    tuningLabel,
    stringLabelsHighToLow,
    capo: lesson.capo,
    totalBars,
    totalPages,
    systems,
  };
}

/**
 * Generates a real, self-contained, multi-page vector PDF 1.4 tablature document (`Uint8Array`)
 * directly from a Guitar Home `LessonDocument`, preserving section headers, practice cues,
 * tuning/capo header, bar numbers, string lines, fret numbers, fingering, and articulations.
 */
export function exportLessonToTabPdf(
  lessonInput: LessonDocument,
  options?: PdfTabExportOptions,
): Uint8Array {
  const layout = buildPrintableTabLayout(lessonInput, options);
  const beatsPerBar = Math.max(
    1,
    Number(layout.timeSignature.split("/")[0] || 4),
  );

  const pageWidth = 612; // US Letter 8.5in * 72pt
  const pageHeight = 792; // US Letter 11in * 72pt
  const marginX = 44;
  const contentWidth = pageWidth - marginX * 2;
  const stringCount = layout.stringLabelsHighToLow.length;
  const stringSpacing = 11;
  const staffHeight = (stringCount - 1) * stringSpacing;

  const pageStreams: string[] = [];

  for (let pageNum = 1; pageNum <= layout.totalPages; pageNum += 1) {
    const cmds: string[] = [];

    // White paper background
    cmds.push("1 1 1 rg");
    cmds.push(`0 0 ${pageWidth} ${pageHeight} re f`);

    // Header block on page 1 (compact running header on subsequent pages)
    let cursorY = pageHeight - 46;
    if (pageNum === 1) {
      cmds.push("0.1 0.1 0.12 rg");
      cmds.push(
        `BT /F2 17 Tf ${marginX} ${cursorY} Td (${escapePdfText(layout.title)}) Tj ET`,
      );
      cursorY -= 17;
      const metaLine = `Tempo: ${layout.bpm} BPM  |  Time: ${layout.timeSignature}  |  Tuning: ${layout.tuningLabel}${layout.capo > 0 ? `  |  Capo: Fret ${layout.capo}` : ""}  |  ${layout.totalBars} Bars`;
      cmds.push("0.32 0.32 0.36 rg");
      cmds.push(
        `BT /F1 9.5 Tf ${marginX} ${cursorY} Td (${escapePdfText(metaLine)}) Tj ET`,
      );
      cursorY -= 11;
      // Warm amber accent rule
      cmds.push("0.78 0.45 0.12 RG 1.4 w");
      cmds.push(`${marginX} ${cursorY} m ${pageWidth - marginX} ${cursorY} l S`);
      cursorY -= 26;
    } else {
      cmds.push("0.35 0.35 0.4 rg");
      cmds.push(
        `BT /F2 10 Tf ${marginX} ${cursorY} Td (${escapePdfText(layout.title)} - Continued) Tj ET`,
      );
      cursorY -= 10;
      cmds.push("0.78 0.78 0.82 RG 0.6 w");
      cmds.push(`${marginX} ${cursorY} m ${pageWidth - marginX} ${cursorY} l S`);
      cursorY -= 24;
    }

    const pageSystems = layout.systems.filter((s) => s.pageNumber === pageNum);

    for (const system of pageSystems) {
      // Section Header banner above staff system
      if (system.sectionHeader) {
        cmds.push("0.96 0.94 0.90 rg");
        cmds.push(`${marginX} ${cursorY - 3} ${contentWidth} 15 re f`);
        cmds.push("0.68 0.36 0.08 RG 2 w");
        cmds.push(`${marginX} ${cursorY - 3} m ${marginX} ${cursorY + 12} l S`);
        cmds.push("0.12 0.12 0.14 rg");
        cmds.push(
          `BT /F2 10 Tf ${marginX + 7} ${cursorY + 1} Td (${escapePdfText(system.sectionHeader)}) Tj ET`,
        );
        cursorY -= 24;
      }

      const staffTopY = cursorY - 12;
      const staffBottomY = staffTopY - staffHeight;
      const clefWidth = 26;
      const usableBarWidth = contentWidth - clefWidth;
      const barWidth = usableBarWidth / Math.max(1, system.bars.length);

      // Draw horizontal string lines (string 1 at top -> string N at bottom)
      cmds.push("0.55 0.55 0.6 RG 0.65 w");
      for (let s = 0; s < stringCount; s += 1) {
        const y = staffTopY - s * stringSpacing;
        cmds.push(`${marginX} ${y.toFixed(1)} m ${pageWidth - marginX} ${y.toFixed(1)} l S`);
      }

      // Draw left string tuning labels & "TAB" column divider
      cmds.push("0.22 0.22 0.26 rg");
      for (let s = 0; s < stringCount; s += 1) {
        const y = staffTopY - s * stringSpacing - 3;
        const lbl = layout.stringLabelsHighToLow[s] ?? "";
        cmds.push(
          `BT /F4 8 Tf ${marginX + 3} ${y.toFixed(1)} Td (${escapePdfText(lbl)}) Tj ET`,
        );
      }

      // Left outer barline
      cmds.push("0.15 0.15 0.18 RG 1.2 w");
      cmds.push(
        `${marginX} ${staffTopY.toFixed(1)} m ${marginX} ${staffBottomY.toFixed(1)} l S`,
      );

      // Draw each bar in the system
      system.bars.forEach((bar, bIdx) => {
        const barLeft = marginX + clefWidth + bIdx * barWidth;
        const barRight = barLeft + barWidth;

        // Bar number above top string
        cmds.push("0.45 0.30 0.12 rg");
        cmds.push(
          `BT /F2 8 Tf ${(barLeft + 2).toFixed(1)} ${(staffTopY + 13).toFixed(1)} Td (Bar ${bar.barNumber}) Tj ET`,
        );

        // Bar separator vertical line
        const isFinalBar = bar.barNumber === layout.totalBars;
        cmds.push("0.2 0.2 0.24 RG 0.8 w");
        cmds.push(
          `${barLeft.toFixed(1)} ${staffTopY.toFixed(1)} m ${barLeft.toFixed(1)} ${staffBottomY.toFixed(1)} l S`,
        );
        if (bIdx === system.bars.length - 1) {
          cmds.push(
            `${barRight.toFixed(1)} ${staffTopY.toFixed(1)} m ${barRight.toFixed(1)} ${staffBottomY.toFixed(1)} l S`,
          );
          if (isFinalBar) {
            cmds.push("0.12 0.12 0.14 RG 1.8 w");
            cmds.push(
              `${(barRight - 3.2).toFixed(1)} ${staffTopY.toFixed(1)} m ${(barRight - 3.2).toFixed(1)} ${staffBottomY.toFixed(1)} l S`,
            );
          }
        }

        // Draw notes inside bar
        const padLeft = 10;
        const padRight = 14;
        const innerSpan = Math.max(16, barWidth - padLeft - padRight);

        for (const note of bar.notes) {
          const frac = Math.max(
            0,
            Math.min(0.95, note.beatOffsetInBar / beatsPerBar),
          );
          const x = barLeft + padLeft + frac * innerSpan;
          const stringIdx = Math.max(0, Math.min(stringCount - 1, note.string - 1));
          const y = staffTopY - stringIdx * stringSpacing;

          // White knockout pill behind fret number so string line stays crisp
          const textW = Math.max(10, note.label.length * 5.6 + 4);
          cmds.push("1 1 1 rg");
          cmds.push(
            `${(x - 2).toFixed(1)} ${(y - 4.2).toFixed(1)} ${textW.toFixed(1)} 9.2 re f`,
          );

          // Fret & inline articulation glyph (e.g. "13b", "14h", "(7)")
          cmds.push(note.uncertain ? "0.62 0.34 0.04 rg" : "0.06 0.06 0.08 rg");
          cmds.push(
            `BT /F4 8.5 Tf ${x.toFixed(1)} ${(y - 3).toFixed(1)} Td (${escapePdfText(note.label)}) Tj ET`,
          );

          // Above-staff articulation badge (b1, ~, PM, ?)
          if (note.articulationBadge) {
            cmds.push("0.55 0.25 0.05 rg");
            cmds.push(
              `BT /F2 7 Tf ${x.toFixed(1)} ${(staffTopY + 4).toFixed(1)} Td (${escapePdfText(note.articulationBadge)}) Tj ET`,
            );
          }

          // Left-hand fingering below bottom string
          if (note.fingerLabel) {
            cmds.push("0.35 0.35 0.42 rg");
            cmds.push(
              `BT /F1 6.8 Tf ${(x + 1).toFixed(1)} ${(staffBottomY - 10).toFixed(1)} Td (L${escapePdfText(note.fingerLabel)}) Tj ET`,
            );
          }
        }
      });

      cursorY = staffBottomY - 22;

      // Practice cues below the system
      if (system.cues.length > 0) {
        for (const cue of system.cues.slice(0, 2)) {
          cmds.push("0.28 0.28 0.34 rg");
          const cueLine = `Cue (Bar ${cue.bar}): ${cue.text.slice(0, 108)}`;
          cmds.push(
            `BT /F1 8 Tf ${marginX + 4} ${cursorY.toFixed(1)} Td (${escapePdfText(cueLine)}) Tj ET`,
          );
          cursorY -= 12;
        }
      }

      cursorY -= 18;
    }

    // Articulation legend on page 1 footer
    if (pageNum === 1) {
      cmds.push("0.42 0.42 0.46 rg");
      cmds.push(
        `BT /F1 7.5 Tf ${marginX} 42 Td (Legend: b = bend [b1/2 half, b1 whole, b1.5], ~ / ~~ = vibrato, h/p = hammer-on/pull-off, / \\\\ = slide, PM = palm mute, (x) = ghost, L1-L4/LT = fretting finger) Tj ET`,
      );
    }

    // Running page footer
    cmds.push("0.82 0.82 0.85 RG 0.5 w");
    cmds.push(`${marginX} 32 m ${pageWidth - marginX} 32 l S`);
    cmds.push("0.42 0.42 0.46 rg");
    const footerLeft = `Guitar Home Tablature Export`;
    const footerRight = `Page ${pageNum} of ${layout.totalPages}`;
    cmds.push(
      `BT /F1 8 Tf ${marginX} 20 Td (${escapePdfText(footerLeft)}) Tj ET`,
    );
    cmds.push(
      `BT /F1 8 Tf ${pageWidth - marginX - 52} 20 Td (${escapePdfText(footerRight)}) Tj ET`,
    );

    pageStreams.push(cmds.join("\n"));
  }

  // Assemble valid PDF 1.4 binary with exact byte offsets
  // Object IDs:
  // 1: Catalog
  // 2: Pages
  // 3: Font /F1 Helvetica
  // 4: Font /F2 Helvetica-Bold
  // 5: Font /F3 Courier
  // 6: Font /F4 Courier-Bold
  // For each page i (0..N-1):
  //   pageObjId    = 7 + i * 2
  //   contentObjId = 8 + i * 2
  const objects: string[] = [];
  const pageIds: number[] = [];

  for (let i = 0; i < pageStreams.length; i += 1) {
    pageIds.push(7 + i * 2);
  }

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>\nendobj\n`,
  );
  objects.push(
    `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
  );
  objects.push(
    `4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n`,
  );
  objects.push(
    `5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n`,
  );
  objects.push(
    `6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>\nendobj\n`,
  );

  for (let i = 0; i < pageStreams.length; i += 1) {
    const pageObjId = 7 + i * 2;
    const contentObjId = 8 + i * 2;
    const stream = pageStreams[i]!;
    const byteLength = new TextEncoder().encode(stream).length;

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${byteLength} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  }

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let offset = 0;

  const pushStr = (s: string) => {
    const bytes = encoder.encode(s);
    chunks.push(bytes);
    offset += bytes.length;
  };

  // PDF header + binary hint comment
  pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

  const offsets: number[] = [0]; // obj 0 free entry
  for (const obj of objects) {
    offsets.push(offset);
    pushStr(obj);
  }

  const xrefOffset = offset;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i <= objects.length; i += 1) {
    pushStr(`${String(offsets[i]!).padStart(10, "0")} 00000 n \n`);
  }

  pushStr(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    result.set(c, pos);
    pos += c.length;
  }
  return result;
}
