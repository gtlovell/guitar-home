import { describe, expect, it } from "vitest";
import {
  createSampleLessonDocument,
  LessonDocumentSchema,
  midiToNoteName,
  parseLessonDocument,
  serializeLessonDocument,
  STANDARD_GUITAR_TUNING,
  stringFretToMidi,
} from "@/core";

describe("Music constants & helpers", () => {
  it("maps standard guitar strings and frets to expected MIDI pitches", () => {
    expect(STANDARD_GUITAR_TUNING).toEqual([40, 45, 50, 55, 59, 64]);
    expect(stringFretToMidi(6, 0)).toBe(40); // Low E2
    expect(stringFretToMidi(1, 0)).toBe(64); // High E4
    expect(stringFretToMidi(4, 12)).toBe(62); // D4
    expect(stringFretToMidi(2, 13)).toBe(72); // C5
    expect(midiToNoteName(64)).toBe("E4");
    expect(midiToNoteName(40)).toBe("E2");
  });
});

describe("Internal Lesson/Tab JSON schema", () => {
  it("validates sample lesson and round-trips through JSON serialization", () => {
    const sample = createSampleLessonDocument();
    const json = serializeLessonDocument(sample);
    const parsed = parseLessonDocument(json);
    expect(parsed).toEqual(sample);
  });

  it("rejects out-of-range string numbers", () => {
    const sample = createSampleLessonDocument();
    const invalidLow = {
      ...sample,
      notes: [{ ...sample.notes[0]!, string: 0 }],
    };
    const invalidHigh = {
      ...sample,
      notes: [{ ...sample.notes[0]!, string: 7 }],
    };
    expect(LessonDocumentSchema.safeParse(invalidLow).success).toBe(false);
    expect(LessonDocumentSchema.safeParse(invalidHigh).success).toBe(false);
  });

  it("rejects notes whose string exceeds the document tuning count", () => {
    const sample = createSampleLessonDocument();
    const fourStringDoc = {
      ...sample,
      tuning: [28, 33, 38, 43],
      notes: [{ ...sample.notes[0]!, string: 5 }],
    };
    const result = LessonDocumentSchema.safeParse(fourStringDoc);
    expect(result.success).toBe(false);
  });

  it("rejects invalid fret ranges, MIDI pitches, and confidence scores", () => {
    const sample = createSampleLessonDocument();
    const baseNote = sample.notes[0]!;

    expect(
      LessonDocumentSchema.safeParse({
        ...sample,
        notes: [{ ...baseNote, fret: -1 }],
      }).success,
    ).toBe(false);

    expect(
      LessonDocumentSchema.safeParse({
        ...sample,
        notes: [{ ...baseNote, fret: 25 }],
      }).success,
    ).toBe(false);

    expect(
      LessonDocumentSchema.safeParse({
        ...sample,
        notes: [{ ...baseNote, midiPitch: 128 }],
      }).success,
    ).toBe(false);

    expect(
      LessonDocumentSchema.safeParse({
        ...sample,
        notes: [{ ...baseNote, confidence: 1.5 }],
      }).success,
    ).toBe(false);
  });

  it("rejects bendSemitones when 'bend' technique is missing", () => {
    const sample = createSampleLessonDocument();
    const badBend = {
      ...sample,
      notes: [
        {
          ...sample.notes[0]!,
          techniques: ["vibrato"],
          bendSemitones: 2,
        },
      ],
    };
    expect(LessonDocumentSchema.safeParse(badBend).success).toBe(false);
  });

  it("rejects inverted section time ranges and unsupported versions", () => {
    const sample = createSampleLessonDocument();
    expect(
      LessonDocumentSchema.safeParse({
        ...sample,
        sections: [{ id: "bad", name: "Inverted", startTime: 10, endTime: 5 }],
      }).success,
    ).toBe(false);

    expect(
      LessonDocumentSchema.safeParse({
        ...sample,
        version: "2.0",
      }).success,
    ).toBe(false);
  });
});
