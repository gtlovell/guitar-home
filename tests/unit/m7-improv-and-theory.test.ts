import { describe, expect, it } from "vitest";
import {
  PRESET_PROGRESSIONS,
  STANDARD_GUITAR_TUNING,
  buildBackingArrangement,
  buildChordFretboardHeatmap,
  buildChordVoicingMidi,
  computeFingerprintSimilarity,
  computePhraseFingerprint,
  createBuiltinBackingTrackEntity,
  decodeImprovShareParams,
  encodeImprovShareParams,
  evaluateNearDuplicate,
  flattenProgressionTimeline,
  generateImprovPhrase,
  getChordSpanAtBeat,
  getChordSpanAtTime,
  isValidChordSymbol,
  mod12,
  parseChordSymbol,
  scheduleBackingWindow,
  validateProgressionBars,
  type ImprovStyleId,
} from "@/core";

describe("M7 Theory: Fusion Chord Parser & Built-in Preset Progressions (LOV-272)", () => {
  it("parses standard, jazz, funk, neo-soul, and fusion chord symbols accurately", () => {
    // maj7#11 -> C, E, G, B, F# -> Lydian primary scale
    const cmaj7s11 = parseChordSymbol("Cmaj7#11");
    expect(cmaj7s11.root).toBe("C");
    expect(cmaj7s11.rootPitchClass).toBe(0);
    expect(cmaj7s11.quality).toBe("major");
    expect(cmaj7s11.chordTonePitchClasses).toEqual(expect.arrayContaining([0, 4, 7, 11]));
    expect(cmaj7s11.extensionPitchClasses).toContain(6); // #11 = F#
    expect(cmaj7s11.compatibleScales[0]?.id).toBe("lydian");

    // m9 -> D, F, A, C, E -> Dorian primary scale
    const dm9 = parseChordSymbol("Dm9");
    expect(dm9.rootPitchClass).toBe(2);
    expect(dm9.quality).toBe("minor");
    expect(dm9.chordTonePitchClasses).toEqual(expect.arrayContaining([2, 5, 9, 0]));
    expect(dm9.extensionPitchClasses).toContain(4); // 9 = E
    expect(dm9.compatibleScales[0]?.id).toBe("dorian");

    // 13 -> G, B, D, F, A, E -> Mixolydian primary scale
    const g13 = parseChordSymbol("G13");
    expect(g13.rootPitchClass).toBe(7);
    expect(g13.quality).toBe("dominant");
    expect(g13.chordTonePitchClasses).toEqual(expect.arrayContaining([7, 11, 2, 5]));
    expect(g13.extensionPitchClasses).toEqual(expect.arrayContaining([9, 4])); // 9=A, 13=E
    expect(g13.compatibleScales[0]?.id).toBe("mixolydian");

    // Altered dominant -> A7alt -> Altered (Super Locrian)
    const a7alt = parseChordSymbol("A7alt");
    expect(a7alt.rootPitchClass).toBe(9);
    expect(a7alt.quality).toBe("altered_dominant");
    expect(a7alt.isAltered).toBe(true);
    expect(a7alt.compatibleScales[0]?.id).toBe("altered");
    expect(a7alt.extensionPitchClasses).toEqual(
      expect.arrayContaining([10, 0, 3, 5]), // b9, #9, #11, b13
    );

    // 13b9 -> G13b9 -> Half-whole diminished
    const g13b9 = parseChordSymbol("G13b9");
    expect(g13b9.isAltered).toBe(true);
    expect(g13b9.extensionPitchClasses).toContain(8); // b9 = Ab
    expect(g13b9.extensionPitchClasses).toContain(4); // 13 = E
    expect(g13b9.compatibleScales[0]?.id).toBe("diminished_hw");

    // Sus chords -> B7sus4, Bb13sus4, Csus2
    const b7sus4 = parseChordSymbol("B7sus4");
    expect(b7sus4.chordTonePitchClasses).toEqual(expect.arrayContaining([11, 4, 6, 9]));
    const csus2 = parseChordSymbol("Csus2");
    expect(csus2.quality).toBe("suspended");
    expect(csus2.chordTonePitchClasses).toEqual(expect.arrayContaining([0, 2, 7]));

    // Half-diminished & diminished & minor-major & 6/9
    const dm7b5 = parseChordSymbol("Dm7b5");
    expect(dm7b5.quality).toBe("half_diminished");
    expect(dm7b5.chordTonePitchClasses).toEqual(expect.arrayContaining([2, 5, 8, 0]));
    expect(dm7b5.compatibleScales[0]?.id).toBe("locrian_nat2");

    const fSharpHalfDim = parseChordSymbol("F#ø7");
    expect(fSharpHalfDim.quality).toBe("half_diminished");
    expect(fSharpHalfDim.rootPitchClass).toBe(6);

    const bdim7 = parseChordSymbol("Bdim7");
    expect(bdim7.quality).toBe("diminished");
    expect(bdim7.chordTonePitchClasses).toEqual(expect.arrayContaining([11, 2, 5, 8]));

    const cmMaj7 = parseChordSymbol("Cm(maj7)");
    expect(cmMaj7.quality).toBe("minor");
    expect(cmMaj7.chordTonePitchClasses).toEqual(expect.arrayContaining([0, 3, 7, 11]));
    expect(cmMaj7.compatibleScales[0]?.id).toBe("melodic_minor");

    const c69 = parseChordSymbol("C6/9");
    expect(c69.isSlashChord).toBe(false);
    expect(c69.allPitchClasses).toEqual(expect.arrayContaining([0, 4, 7, 9, 2]));
  });

  it("parses slash chords with distinct bass pitch classes and rejects invalid chord symbols", () => {
    const dOverFs = parseChordSymbol("D/F#");
    expect(dOverFs.root).toBe("D");
    expect(dOverFs.bass).toBe("F#");
    expect(dOverFs.rootPitchClass).toBe(2);
    expect(dOverFs.bassPitchClass).toBe(6);
    expect(dOverFs.isSlashChord).toBe(true);

    const em9OverG = parseChordSymbol("Em9/G");
    expect(em9OverG.bass).toBe("G");
    expect(em9OverG.bassPitchClass).toBe(7);
    expect(em9OverG.isSlashChord).toBe(true);

    const g13OverF = parseChordSymbol("G13/F");
    expect(g13OverF.bassPitchClass).toBe(5);

    const voicing = buildChordVoicingMidi(dOverFs);
    expect(mod12(voicing.bassMidi)).toBe(6); // F# in bass
    expect(voicing.keysMidi.length).toBeGreaterThanOrEqual(3);

    expect(isValidChordSymbol("Cmaj7#11")).toBe(true);
    expect(isValidChordSymbol("F#m11")).toBe(true);
    expect(isValidChordSymbol("")).toBe(false);
    expect(isValidChordSymbol("Hmaj7")).toBe(false);
    expect(isValidChordSymbol("Cxyz99")).toBe(false);
  });

  it("ships all 6 built-in session progressions and flattens timelines cleanly", () => {
    expect(PRESET_PROGRESSIONS).toHaveLength(6);
    const names = PRESET_PROGRESSIONS.map((p) => p.name.toLowerCase());
    expect(names.some((n) => n.includes("12-bar classic blues"))).toBe(true);
    expect(names.some((n) => n.includes("12-bar minor blues"))).toBe(true);
    expect(names.some((n) => n.includes("ii-v-i"))).toBe(true);
    expect(names.some((n) => n.includes("neo-soul"))).toBe(true);
    expect(names.some((n) => n.includes("pop canon"))).toBe(true);
    expect(names.some((n) => n.includes("2-chord funk"))).toBe(true);

    for (const preset of PRESET_PROGRESSIONS) {
      const check = validateProgressionBars(preset.bars_json);
      expect(check.valid).toBe(true);
      const timeline = flattenProgressionTimeline(preset, preset.tempo, 4);
      expect(timeline.totalBars).toBe(preset.bars_json.length);
      expect(timeline.totalBeats).toBe(preset.bars_json.length * 4);
      expect(timeline.spans.length).toBeGreaterThanOrEqual(preset.bars_json.length);

      const firstSpan = getChordSpanAtBeat(timeline, 0);
      expect(firstSpan?.barNumber).toBe(1);
      const wrappedSpan = getChordSpanAtTime(timeline, timeline.totalDurationSec + 0.05, true);
      expect(wrappedSpan?.index).toBe(0);
    }
  });
});

describe("M7 Phrase Generator, Playability, Articulations & Variety Fingerprinting (LOV-273)", () => {
  const styles: readonly ImprovStyleId[] = [
    "fusion_legato",
    "smooth_jazz",
    "tight_funk",
    "singing_rock",
  ];

  it("enforces fret position block, allowed strings, strong-beat chord tones, and idiomatic articulations across all 4 styles", () => {
    const jazzProg = PRESET_PROGRESSIONS.find((p) => p.id === "preset-jazz-ii-v-i")!;
    const allowedStrings = [1, 2, 3, 4];
    const fretBlock = { minFret: 7, maxFret: 12, label: "Frets 7–12" };

    for (const style of styles) {
      const phrase = generateImprovPhrase({
        progression: jazzProg,
        style,
        difficulty: 3,
        tempoBpm: 112,
        allowedStrings,
        fretBlock,
        seed: 9001,
      });

      expect(phrase.notes.length).toBeGreaterThan(8);
      expect(phrase.fingerprint).toMatch(/^v1:[0-9a-f]{8}:/);
      expect(phrase.coachingTips.length).toBeGreaterThanOrEqual(2);
      expect(phrase.lessonDocument.notes.length).toBe(phrase.notes.length);

      // Every single note must fit strictly inside fretBlock and allowedStrings
      for (const note of phrase.notes) {
        expect(note.fret).toBeGreaterThanOrEqual(fretBlock.minFret);
        expect(note.fret).toBeLessThanOrEqual(fretBlock.maxFret);
        expect(allowedStrings).toContain(note.string);
      }

      // Strong beats must reliably target chord tones
      expect(phrase.metrics.strongBeatNoteCount).toBeGreaterThan(0);
      expect(phrase.metrics.strongBeatChordToneRatio).toBeGreaterThanOrEqual(0.85);

      // Must include idiomatic articulations for the chosen style
      expect(phrase.metrics.articulationCount).toBeGreaterThan(0);
      const allTechs = new Set(phrase.notes.flatMap((n) => n.techniques));
      if (style === "tight_funk") {
        expect(allTechs.has("palm_mute") || allTechs.has("ghost")).toBe(true);
      } else if (style === "fusion_legato") {
        expect(
          allTechs.has("hammer_on") || allTechs.has("pull_off") || allTechs.has("slide"),
        ).toBe(true);
      } else if (style === "singing_rock") {
        expect(allTechs.has("bend") || allTechs.has("vibrato")).toBe(true);
      } else if (style === "smooth_jazz") {
        expect(
          allTechs.has("vibrato") || allTechs.has("slide") || allTechs.has("hammer_on") || allTechs.has("pull_off"),
        ).toBe(true);
      }
    }
  });

  it("maintains a low near-duplicate rate across 100 generated phrases per style", () => {
    const funkProg = PRESET_PROGRESSIONS.find((p) => p.id === "preset-2-chord-funk-jam")!;

    for (const style of styles) {
      const fingerprints: string[] = [];
      let nearDuplicates = 0;

      for (let i = 0; i < 100; i += 1) {
        const phrase = generateImprovPhrase({
          progression: funkProg,
          style,
          difficulty: 3,
          tempoBpm: 108,
          allowedStrings: [1, 2, 3, 4],
          fretBlock: { minFret: 5, maxFret: 12 },
          seed: 1000 + i * 97,
          recentFingerprints: fingerprints.slice(-24),
          duplicateSimilarityThreshold: 0.48,
        });

        const check = evaluateNearDuplicate(phrase.fingerprint, fingerprints, 0.55);
        if (check.isDuplicate) {
          nearDuplicates += 1;
        }
        fingerprints.push(phrase.fingerprint);
      }

      // Verify variety: <= 5% near-duplicate rate across 100 phrases per style
      expect(nearDuplicates).toBeLessThanOrEqual(5);
      // Verify distinct hashes across the 100 phrases
      const uniqueHashes = new Set(fingerprints.map((fp) => fp.split(":")[1]));
      expect(uniqueHashes.size).toBeGreaterThanOrEqual(95);
    }
  });

  it("reproduces identical phrases deterministically from shareable seed URL parameters", () => {
    const neoSoul = PRESET_PROGRESSIONS.find((p) => p.id === "preset-urban-neo-soul")!;
    const shareQuery = encodeImprovShareParams({
      progressionId: neoSoul.id,
      style: "fusion_legato",
      difficulty: 4,
      tempoBpm: 92,
      minFret: 8,
      maxFret: 13,
      allowedStrings: [1, 2, 3],
      seed: 77421,
    });

    const decoded = decodeImprovShareParams(shareQuery);
    expect(decoded.progressionId).toBe(neoSoul.id);
    expect(decoded.style).toBe("fusion_legato");
    expect(decoded.difficulty).toBe(4);
    expect(decoded.tempoBpm).toBe(92);
    expect(decoded.minFret).toBe(8);
    expect(decoded.maxFret).toBe(13);
    expect(decoded.allowedStrings).toEqual([1, 2, 3]);
    expect(decoded.seed).toBe(77421);

    const p1 = generateImprovPhrase({
      progression: neoSoul,
      style: decoded.style!,
      difficulty: decoded.difficulty!,
      tempoBpm: decoded.tempoBpm!,
      allowedStrings: decoded.allowedStrings!,
      fretBlock: { minFret: decoded.minFret!, maxFret: decoded.maxFret! },
      seed: decoded.seed!,
    });
    const p2 = generateImprovPhrase({
      progression: neoSoul,
      style: decoded.style!,
      difficulty: decoded.difficulty!,
      tempoBpm: decoded.tempoBpm!,
      allowedStrings: decoded.allowedStrings!,
      fretBlock: { minFret: decoded.minFret!, maxFret: decoded.maxFret! },
      seed: decoded.seed!,
    });

    expect(p1.fingerprint).toBe(p2.fingerprint);
    expect(computeFingerprintSimilarity(p1.fingerprint, p2.fingerprint)).toBe(1);
    expect(p1.notes).toEqual(p2.notes);
  });

  it("supports the optional Phase 2 MotifIdeator seam while preserving playability constraints", () => {
    const bluesProg = PRESET_PROGRESSIONS.find((p) => p.id === "preset-12-bar-blues")!;
    const phrase = generateImprovPhrase({
      progression: bluesProg,
      style: "singing_rock",
      difficulty: 3,
      tempoBpm: 96,
      allowedStrings: [1, 2, 3],
      fretBlock: { minFret: 5, maxFret: 9 },
      seed: 555,
      maxBars: 4,
      motifIdeator: {
        suggestMotif: () => ({
          contourSteps: [2, 3, -2, 4],
        }),
      },
    });

    expect(phrase.notes.length).toBeGreaterThan(4);
    for (const n of phrase.notes) {
      expect([1, 2, 3]).toContain(n.string);
      expect(n.fret).toBeGreaterThanOrEqual(5);
      expect(n.fret).toBeLessThanOrEqual(9);
    }

    const fp = computePhraseFingerprint(phrase.notes);
    expect(fp.fingerprint).toBe(phrase.fingerprint);
  });
});

describe("M7 Chord-Tone Fretboard Heatmap & Built-in MIDI Backing Engine (LOV-274)", () => {
  it("builds dynamic fretboard heatmaps with roots, 3rds/7ths, extensions, pentatonic, b5 blue note, bend targets & hot zones", () => {
    const dm9 = parseChordSymbol("Dm9");
    const g13b9 = parseChordSymbol("G13b9");

    const mapDm9 = buildChordFretboardHeatmap({
      chord: dm9,
      style: "singing_rock",
      fretBlock: { minFret: 10, maxFret: 14 },
      allowedStrings: [1, 2, 3, 4],
      tuning: STANDARD_GUITAR_TUNING,
    });

    const rolesDm9 = new Set(mapDm9.cells.map((c) => c.role));
    expect(rolesDm9.has("root")).toBe(true);
    expect(rolesDm9.has("chord_tone")).toBe(true);
    expect(rolesDm9.has("tension")).toBe(true);
    expect(rolesDm9.has("blue_note")).toBe(true);
    expect(rolesDm9.has("bend_target")).toBe(true);
    expect(mapDm9.cells.some((c) => c.isHotZone)).toBe(true);
    expect(mapDm9.hotZoneRange).toEqual({
      minFret: 10,
      maxFret: 14,
      allowedStrings: [1, 2, 3, 4],
    });

    // Switching chords updates roots and guide tones immediately
    const mapG13b9 = buildChordFretboardHeatmap({
      chord: g13b9,
      style: "fusion_legato",
      fretBlock: { minFret: 10, maxFret: 14 },
      allowedStrings: [1, 2, 3, 4],
      tuning: STANDARD_GUITAR_TUNING,
    });

    const dm9Roots = mapDm9.cells.filter((c) => c.role === "root");
    const g13Roots = mapG13b9.cells.filter((c) => c.role === "root");
    expect(dm9Roots.every((c) => c.pitchClass === 2)).toBe(true); // D
    expect(g13Roots.every((c) => c.pitchClass === 7)).toBe(true); // G
    expect(mapG13b9.chordSymbol).toBe("G13b9");
  });

  it("generates synced multi-instrument MIDI backing events and scales cleanly across playback speeds", () => {
    const funkProg = PRESET_PROGRESSIONS.find((p) => p.id === "preset-2-chord-funk-jam")!;
    const phrase = generateImprovPhrase({
      progression: funkProg,
      style: "tight_funk",
      difficulty: 3,
      tempoBpm: 120,
      allowedStrings: [1, 2, 3, 4],
      fretBlock: { minFret: 7, maxFret: 12 },
      seed: 1234,
    });

    const arrangement = buildBackingArrangement({
      progression: funkProg,
      style: "tight_funk",
      tempoBpm: 120,
      phraseNotes: phrase.lessonDocument.notes,
    });

    expect(arrangement.totalBars).toBe(4);
    expect(arrangement.totalBeats).toBe(16);
    expect(arrangement.totalDurationSec).toBeCloseTo(8.0, 3);

    const channels = new Set(arrangement.events.map((e) => e.channel));
    expect(channels.has("drums")).toBe(true);
    expect(channels.has("bass")).toBe(true);
    expect(channels.has("keys")).toBe(true);
    expect(channels.has("guitar")).toBe(true);

    // At 50% speed, real-time offsets and durations double smoothly without dropping events
    const win100 = scheduleBackingWindow({
      arrangement,
      windowStartSec: 0,
      windowEndSec: 1.0,
      speedPercent: 100,
      loopEnabled: true,
    });
    const win50 = scheduleBackingWindow({
      arrangement,
      windowStartSec: 0,
      windowEndSec: 1.0,
      speedPercent: 50,
      loopEnabled: true,
    });

    expect(win100.length).toBeGreaterThan(0);
    expect(win50.length).toBe(win100.length);

    const nonZeroIdx = win100.findIndex((e) => e.offsetInWindowSec > 0.1);
    expect(nonZeroIdx).toBeGreaterThanOrEqual(0);
    expect(win50[nonZeroIdx]!.offsetInWindowSec).toBeCloseTo(
      win100[nonZeroIdx]!.offsetInWindowSec * 2,
      3,
    );
    expect(win50[nonZeroIdx]!.durationSec).toBeCloseTo(
      win100[nonZeroIdx]!.durationSec * 2,
      3,
    );

    // Looping across the end of the progression wraps seamlessly into cycleIndex 1
    const wrapEvents = scheduleBackingWindow({
      arrangement,
      windowStartSec: 7.75,
      windowEndSec: 8.25,
      speedPercent: 100,
      loopEnabled: true,
      loopStartSec: 0,
      loopEndSec: 8.0,
    });
    expect(wrapEvents.some((e) => e.cycleIndex === 0)).toBe(true);
    expect(wrapEvents.some((e) => e.cycleIndex === 1 && e.startBeat === 0)).toBe(true);

    // Builtin BackingTrack entity helper validates cleanly
    const btEntity = createBuiltinBackingTrackEntity({
      progressionId: funkProg.id,
      tempo: 120,
      key: funkProg.key,
    });
    expect(btEntity.source).toBe("builtin");
    expect(btEntity.stems_json).toHaveLength(4);
  });
});
