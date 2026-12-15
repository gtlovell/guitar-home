import { describe, expect, it } from "vitest";
import {
  DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS,
  DEFAULT_PLAYABILITY_COST_WEIGHTS,
  LessonDocumentSchema,
  STANDARD_GUITAR_TUNING,
  alignTranscribedNotesToTempoMap,
  analyzePitchBendContour,
  buildLessonTempoMapForTranscription,
  generateLocalLesson,
  generateRegularBeats,
  resampleMonoPcm,
  segmentNotesIntoSections,
  solvePlayability,
  stringFretToMidi,
  transcribeAudioDspFallback,
  type LessonTempoMap,
  type PlayabilityNoteInput,
  type RawTranscribedNote,
} from "@/core";

function synthesizeGuitarPassage(
  events: Array<{
    startSec: number;
    endSec: number;
    midi: number;
    bendSemitones?: number;
    amplitude?: number;
  }>,
  durationSec: number,
  sampleRate = 22050,
): Float32Array {
  const total = Math.round(durationSec * sampleRate);
  const out = new Float32Array(total);
  for (const ev of events) {
    const startIdx = Math.max(0, Math.round(ev.startSec * sampleRate));
    const endIdx = Math.min(total, Math.round(ev.endSec * sampleRate));
    const len = endIdx - startIdx;
    if (len <= 0) continue;

    let phase = 0;
    const amp = ev.amplitude ?? 0.6;
    const bend = ev.bendSemitones ?? 0;
    for (let i = 0; i < len; i += 1) {
      const t = i / sampleRate;
      const ramp =
        bend > 0 ? Math.max(0, Math.min(1, (t - 0.16) / 0.25)) : 0;
      const midiFloat = ev.midi + bend * ramp;
      const hz = 440 * Math.pow(2, (midiFloat - 69) / 12);
      phase += (2 * Math.PI * hz) / sampleRate;
      const attack = Math.min(1, t / 0.012);
      const decay = Math.exp(-t * 0.7);
      const sample =
        (0.58 * Math.sin(phase) +
          0.26 * Math.sin(2 * phase) +
          0.12 * Math.sin(3 * phase)) *
        amp *
        attack *
        decay;
      out[startIdx + i] = (out[startIdx + i] ?? 0) + sample;
    }
  }
  return out;
}

describe("M5 Playability String/Fret Assignment Solver (LOV-268)", () => {
  it("selects an idiomatic 1-position box on an A minor pentatonic scale rather than jumping across the neck", () => {
    // A2 C3 D3 E3 G3 A3 C4 D4 E4 G4 A4 (classic Box 1 at fret 5)
    const scaleMidis = [45, 48, 50, 52, 55, 57, 60, 62, 64, 67, 69];
    const inputs: PlayabilityNoteInput[] = scaleMidis.map((midiPitch, idx) => ({
      midiPitch,
      startTimeSec: idx * 0.2,
      durationSec: 0.18,
      confidence: 0.94,
    }));

    const solved = solvePlayability(inputs, {
      preferredAnchorFret: 5,
    });

    expect(solved.assignments).toHaveLength(scaleMidis.length);
    // Every assignment must produce the exact requested MIDI pitch
    for (let i = 0; i < scaleMidis.length; i += 1) {
      const a = solved.assignments[i]!;
      expect(stringFretToMidi(a.string, a.fret, STANDARD_GUITAR_TUNING, 0)).toBe(
        scaleMidis[i],
      );
      expect(a.fret).toBeGreaterThanOrEqual(5);
      expect(a.fret).toBeLessThanOrEqual(8);
      expect(a.leftFinger).toBeDefined();
      expect([1, 2, 3, 4]).toContain(a.leftFinger);
      expect(a.fingeringSource).toBe("inferred");
    }

    expect(solved.positionShiftCount).toBe(0);
    expect(solved.maxFretSpan).toBeLessThanOrEqual(3);
  });

  it("keeps a 2-octave Am7 arpeggio inside a tight 1-position box without open-string mismatches", () => {
    // A3(57) C4(60) E4(64) G4(67) A4(69) C5(72) E5(76) G5(79)
    const arpeggioMidis = [57, 60, 64, 67, 69, 72, 76, 79, 76, 72, 69, 67, 64, 60, 57];
    const inputs: PlayabilityNoteInput[] = arpeggioMidis.map((midiPitch, idx) => ({
      midiPitch,
      startTimeSec: idx * 0.16,
      durationSec: 0.15,
      confidence: 0.92,
    }));

    const solved = solvePlayability(inputs, { preferredAnchorFret: 12 });

    expect(solved.assignments).toHaveLength(arpeggioMidis.length);
    // Should stay cleanly in an upper-neck box without dropping to open E4 (fret 0)
    const openStringNotes = solved.assignments.filter((a) => a.fret === 0);
    expect(openStringNotes).toHaveLength(0);
    expect(solved.positionShiftCount).toBeLessThanOrEqual(1);
    expect(solved.maxFretSpan).toBeLessThanOrEqual(5);

    for (let i = 0; i < arpeggioMidis.length; i += 1) {
      const a = solved.assignments[i]!;
      expect(stringFretToMidi(a.string, a.fret)).toBe(arpeggioMidis[i]);
    }
  });

  it("keeps a fast 3-notes-per-string fusion-legato D Dorian run inside a single box with 3NPS stretch", () => {
    // D3 E3 F3 G3 A3 B3 C4 D4 E4 F4 G4 A4 (frets 10-12-13 / 10-12-14 on strings 6..3)
    const legatoMidis = [50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69];
    const inputs: PlayabilityNoteInput[] = legatoMidis.map((midiPitch, idx) => ({
      midiPitch,
      startTimeSec: idx * 0.09, // fast 16th-note fusion legato (~11 notes/sec)
      durationSec: 0.085,
      confidence: 0.91,
      articulationHint: idx % 3 === 0 ? "picked" : "hammer_on",
    }));

    const solved = solvePlayability(inputs, { preferredAnchorFret: 10 });

    expect(solved.assignments).toHaveLength(legatoMidis.length);
    expect(solved.positionShiftCount).toBe(0);
    expect(solved.maxFretSpan).toBeLessThanOrEqual(4);
    for (let i = 0; i < legatoMidis.length; i += 1) {
      const a = solved.assignments[i]!;
      expect(stringFretToMidi(a.string, a.fret)).toBe(legatoMidis[i]);
      expect(a.fret).toBeGreaterThanOrEqual(5);
      expect(a.fret).toBeLessThanOrEqual(14);
    }
  });

  it("respects Drop D tuning, capo offsets, chord voicing string uniqueness, and configurable cost weights", () => {
    const dropDTuning = [38, 45, 50, 55, 59, 64];
    // Low D2 (38) + A2 (45) + D3 (50) power chord simultaneously in Drop D
    const chordSolved = solvePlayability(
      [
        { midiPitch: 38, startTimeSec: 0, confidence: 0.95 },
        { midiPitch: 45, startTimeSec: 0.005, confidence: 0.95 },
        { midiPitch: 50, startTimeSec: 0.008, confidence: 0.95 },
      ],
      { tuning: dropDTuning, capo: 0 },
    );
    const strings = new Set(chordSolved.assignments.map((a) => a.string));
    expect(strings.size).toBe(3); // Distinct strings for simultaneous chord
    expect(chordSolved.assignments[0]!.string).toBe(6);
    expect(chordSolved.assignments[0]!.fret).toBe(0);

    // Capo 2 shifts open pitches up by 2 semitones
    const capoSolved = solvePlayability(
      [
        { midiPitch: 66, startTimeSec: 0, confidence: 0.9 }, // F#4 = open high E string with capo 2
        { midiPitch: 69, startTimeSec: 0.25, confidence: 0.9 }, // A4 = fret 3 on string 1 with capo 2
      ],
      { tuning: STANDARD_GUITAR_TUNING, capo: 2 },
    );
    for (const a of capoSolved.assignments) {
      expect(stringFretToMidi(a.string, a.fret, STANDARD_GUITAR_TUNING, 2)).toBe(
        a.midiPitch,
      );
    }

    // Configurable cost weights: heavy highFretPenalty pushes mid-range notes down the neck
    const midNotes: PlayabilityNoteInput[] = [64, 67, 69, 71, 72].map(
      (midiPitch, idx) => ({
        midiPitch,
        startTimeSec: idx * 0.25,
        confidence: 0.9,
      }),
    );
    const lowNeck = solvePlayability(midNotes, {
      weights: {
        ...DEFAULT_PLAYABILITY_COST_WEIGHTS,
        highFretThreshold: 5,
        highFretPenalty: 2.5,
      },
    });
    const highNeck = solvePlayability(midNotes, {
      preferredAnchorFret: 12,
      weights: {
        ...DEFAULT_PLAYABILITY_COST_WEIGHTS,
        highFretPenalty: 0,
      },
    });
    expect(lowNeck.averageAnchorFret).toBeLessThan(highNeck.averageAnchorFret);

    // Low-confidence notes get tagged `uncertain`
    const uncertainSolved = solvePlayability([
      { midiPitch: 62, startTimeSec: 0, confidence: 0.52 },
      { midiPitch: 64, startTimeSec: 0.3, confidence: 0.94 },
    ]);
    expect(uncertainSolved.assignments[0]!.fingeringSource).toBe("uncertain");
    expect(uncertainSolved.assignments[1]!.fingeringSource).toBe("inferred");
  });
});

describe("M5 Local Guitar Transcription, TempoMap Alignment & Lesson Generator (LOV-267 & LOV-268)", () => {
  it("transcribes a clean guitar passage with bend contour and honors sensitivity thresholds", () => {
    const sampleRate = 22050;
    const pcm = synthesizeGuitarPassage(
      [
        { startSec: 0.12, endSec: 0.58, midi: 57, amplitude: 0.65 }, // A3
        { startSec: 0.68, endSec: 1.15, midi: 60, amplitude: 0.65 }, // C4
        { startSec: 1.25, endSec: 2.25, midi: 62, bendSemitones: 2, amplitude: 0.65 }, // D4 -> E4 bend
        // Tiny quiet fret-noise blip (30ms, very quiet)
        { startSec: 2.45, endSec: 2.48, midi: 74, amplitude: 0.025 },
      ],
      2.7,
      sampleRate,
    );

    const transcribed = transcribeAudioDspFallback(
      pcm,
      sampleRate,
      DEFAULT_GUITAR_TRANSCRIPTION_SETTINGS,
    );

    expect(transcribed.length).toBeGreaterThanOrEqual(3);
    const pitches = transcribed.map((n) => n.midiPitch);
    expect(pitches).toContain(57);
    expect(pitches).toContain(60);
    expect(pitches).toContain(62);
    // Quiet 30ms fret noise should be suppressed by default electric-guitar thresholds
    expect(pitches).not.toContain(74);

    const bentD4 = transcribed.find((n) => n.midiPitch === 62);
    expect(bentD4).toBeDefined();
    expect(bentD4!.detectedBendSemitones).toBeGreaterThanOrEqual(1.5);
    expect(bentD4!.pitchBendContour?.length).toBeGreaterThan(2);
    expect(bentD4!.confidence).toBeGreaterThan(0.5);
  });

  it("quantizes raw notes against a TempoMap while preserving exact unquantized timing offsets", () => {
    const bpm = 120; // 0.5s per beat, 0.125s per 16th note
    const tempoMap: LessonTempoMap = {
      bpmEstimate: bpm,
      timeSignature: [4, 4],
      beats: generateRegularBeats({ bpm, timeSignature: "4/4", durationSeconds: 6 }),
    };

    // Note 1 is 18 ms behind beat 0; Note 2 is 22 ms ahead of beat 1 (0.478s)
    const rawNotes: RawTranscribedNote[] = [
      {
        startTimeSec: 0.018,
        endTimeSec: 0.45,
        durationSec: 0.432,
        midiPitch: 57,
        confidence: 0.92,
      },
      {
        startTimeSec: 0.478,
        endTimeSec: 0.95,
        durationSec: 0.472,
        midiPitch: 60,
        confidence: 0.88,
      },
      {
        startTimeSec: 1.01,
        endTimeSec: 1.48,
        durationSec: 0.47,
        midiPitch: 62,
        confidence: 0.61,
        pitchBendSemitones: [0, 0.05, 0.4, 1.1, 1.85, 2.0, 2.02, 1.98, 2.0, 1.95],
      },
    ];

    const aligned = alignTranscribedNotesToTempoMap(rawNotes, tempoMap, {
      quantizeSubdivision: 0.25,
      quantizeStrength: 1,
    });

    expect(aligned).toHaveLength(3);
    expect(aligned[0]!.startBeat).toBe(0);
    expect(aligned[0]!.timingOffsetMs).toBeCloseTo(18, 0);
    expect(aligned[0]!.rawStartTimeSec).toBeCloseTo(0.018, 3);

    expect(aligned[1]!.startBeat).toBe(1);
    expect(aligned[1]!.timingOffsetMs).toBeCloseTo(-22, 0);

    expect(aligned[2]!.startBeat).toBe(2);
    expect(aligned[2]!.detectedBendSemitones).toBe(2);

    // Resampling 48 kHz -> 22.05 kHz preserves duration
    const buf48 = new Float32Array(48000);
    const resampled = resampleMonoPcm(buf48, 48000, 22050);
    expect(resampled.length).toBe(22050);

    // Contour vibrato detection
    const vibratoContour = Array.from({ length: 40 }, (_, i) => {
      const t = (i / 39) * 1.0;
      return 0.22 * Math.sin(2 * Math.PI * 5.5 * t);
    });
    const vibSummary = analyzePitchBendContour(vibratoContour, 1.0);
    expect(vibSummary.hasVibrato).toBe(true);
  });

  it("auto-segments passages into <=20s sections, generates practice cues, and outputs a valid LessonDocument", () => {
    const bpm = 120;
    const tempoMap = buildLessonTempoMapForTranscription(null, 46, []);
    // Build a 45-second sequence with a natural 2.2s phrase break around t=12s and dense 16th-note run around t=24s
    const rawNotes: RawTranscribedNote[] = [];

    // Phrase 1: 0s..11s (every 0.5s)
    for (let i = 0; i < 22; i += 1) {
      rawNotes.push({
        startTimeSec: i * 0.5,
        endTimeSec: i * 0.5 + 0.42,
        durationSec: 0.42,
        midiPitch: 57 + (i % 5),
        confidence: i === 4 ? 0.58 : 0.91,
      });
    }
    // Natural phrase break of 2.2s, then Phrase 2: 13.2s..42s continuous (must auto-split <= 20s)
    for (let i = 0; i < 48; i += 1) {
      const start = 13.2 + i * 0.6;
      rawNotes.push({
        startTimeSec: start,
        endTimeSec: start + 0.5,
        durationSec: 0.5,
        midiPitch: 60 + (i % 7),
        confidence: 0.9,
      });
    }
    // Fast dense run burst (8 notes in 1 second) at 43s
    for (let i = 0; i < 8; i += 1) {
      const start = 43.0 + i * 0.12;
      rawNotes.push({
        startTimeSec: start,
        endTimeSec: start + 0.1,
        durationSec: 0.1,
        midiPitch: 62 + i,
        confidence: 0.89,
      });
    }

    const generated = generateLocalLesson({
      songId: "song-test-m5",
      title: "M5 Auto-Segmented Fusion Etude",
      rawNotes,
      songTempoMap: {
        bpmEstimate: bpm,
        timeSignature: [4, 4],
        beats: generateRegularBeats({ bpm, timeSignature: "4/4", durationSeconds: 46 }),
      },
      durationSeconds: 46,
    });

    // Must validate cleanly against LessonDocumentSchema
    const validated = LessonDocumentSchema.parse(generated.lesson);
    expect(validated.source).toBe("local");
    expect(validated.notes.length).toBe(rawNotes.length);
    expect(validated.sections.length).toBeGreaterThanOrEqual(3);

    // Every auto-segmented section must stay within ~20s max duration
    for (const sec of validated.sections) {
      expect(sec.endTime - sec.startTime).toBeLessThanOrEqual(20.05);
    }

    // Verify section helper directly too
    const directSections = segmentNotesIntoSections(validated.notes, tempoMap);
    expect(directSections.length).toBeGreaterThanOrEqual(3);

    // Verify initial practice cues include speed target, dense-run warning, and uncertain-note review
    expect(validated.cues.length).toBeGreaterThanOrEqual(3);
    expect(
      validated.cues.some((c) => c.text.toLowerCase().includes("dense run")),
    ).toBe(true);
    expect(
      validated.cues.some((c) => c.text.toLowerCase().includes("speed target")),
    ).toBe(true);
    expect(
      validated.cues.some((c) => c.text.toLowerCase().includes("uncertain")),
    ).toBe(true);
    expect(generated.summary.uncertainNoteCount).toBeGreaterThanOrEqual(1);
  });
});
