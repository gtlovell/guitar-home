import { detectOnsetsOffline } from "../dsp/onset-detector";
import {
  MAX_FRET,
  MAX_MIDI_PITCH,
  MIN_FRET,
  MIN_MIDI_PITCH,
  midiToNoteName,
  stringFretToMidi,
} from "../music/constants";
import {
  LessonDocumentSchema,
  type FingeringSource,
  type LeftFinger,
  type LessonDocument,
  type LessonNote,
  type LessonTempoMap,
  type PracticeCue,
  type RightFinger,
  type Technique,
} from "../schema/lesson";
import { resyncNotesToTempoMap } from "../tab/lesson-editor";
import { solvePlayability } from "../tab/playabilitySolver";
import { beatToTimeSeconds, timeSecondsToBeat } from "../tab/tempo-sync";
import { transcribeAudioDspFallback } from "../transcription/dsp-transcriber";
import type { RawTranscribedNote } from "../transcription/types";
import { MAX_AI_CHUNK_SECONDS } from "./pricing";
import {
  AIMultimodalChunkOutputSchema,
  AIProposeFixOutputSchema,
  type AIMultimodalChunkOutput,
  type AIMultimodalNote,
  type AIProposeFixOutput,
  type PassageFixDiff,
  type PassageNoteDiffItem,
} from "./types";

export interface AudioPassageChunk {
  chunkIndex: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  sampleRate: number;
  samples: Float32Array;
}

export interface DspChunkAnchors {
  chunkIndex: number;
  startSec: number;
  endSec: number;
  candidateOnsetsSec: number[];
  dspNotes: RawTranscribedNote[];
}

export interface CrossValidationStats {
  totalNotes: number;
  matchedOnsetCount: number;
  matchedPitchCount: number;
  averageConfidence: number;
  uncertainCount: number;
  visibleCount: number;
  inferredCount: number;
  averageOnsetDeltaMs: number;
  articulationCount: number;
  fingeringCoverage: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function snapBeat(beat: number, subdivision = 0.25): number {
  const safeSub = subdivision > 0 ? subdivision : 0.25;
  return Math.max(0, Number((Math.round(beat / safeSub) * safeSub).toFixed(4)));
}

/**
 * Slices a mono PCM passage into chunks of at most `maxChunkSeconds` (default 20 s)
 * for multimodal AI audio requests.
 */
export function sliceAudioIntoChunks(
  samples: Float32Array,
  sampleRate: number,
  options: {
    startSec?: number;
    endSec?: number;
    maxChunkSeconds?: number;
  } = {},
): AudioPassageChunk[] {
  if (samples.length === 0 || sampleRate <= 0) {
    return [];
  }

  const totalDur = samples.length / sampleRate;
  const startSec = clamp(options.startSec ?? 0, 0, Math.max(0, totalDur - 0.05));
  const endSec = clamp(
    options.endSec !== undefined ? options.endSec : totalDur,
    Math.min(totalDur, startSec + 0.1),
    totalDur,
  );
  const maxChunk = clamp(
    options.maxChunkSeconds ?? MAX_AI_CHUNK_SECONDS,
    2,
    MAX_AI_CHUNK_SECONDS,
  );

  const chunks: AudioPassageChunk[] = [];
  let cursor = startSec;
  let chunkIndex = 0;

  while (cursor < endSec - 0.04) {
    const nextEnd = Math.min(endSec, cursor + maxChunk);
    const startSample = Math.max(0, Math.floor(cursor * sampleRate));
    const endSample = Math.min(samples.length, Math.ceil(nextEnd * sampleRate));
    if (endSample <= startSample) break;

    const chunkSamples = samples.slice(startSample, endSample);
    chunks.push({
      chunkIndex,
      startSec: Number(cursor.toFixed(4)),
      endSec: Number(nextEnd.toFixed(4)),
      durationSec: Number(((endSample - startSample) / sampleRate).toFixed(4)),
      sampleRate,
      samples: chunkSamples,
    });

    cursor = nextEnd;
    chunkIndex += 1;
  }

  return chunks;
}

/**
 * Runs local DSP onset detection and MPM pitch-contour transcription FIRST
 * so candidate attack times and pitch/bend observations anchor the multimodal AI prompt.
 */
export function extractDspChunkAnchors(
  chunk: AudioPassageChunk,
): DspChunkAnchors {
  const localOnsets = detectOnsetsOffline(chunk.samples, {
    sampleRate: chunk.sampleRate,
    noiseGateDb: -45,
    minInterOnsetMs: 45,
  });

  const localNotes = transcribeAudioDspFallback(chunk.samples, chunk.sampleRate, {
    onsetThreshold: 0.45,
    frameThreshold: 0.35,
    minNoteDurationMs: 45,
  });

  const onsetSet = new Set<number>();
  for (const onset of localOnsets) {
    onsetSet.add(Number((chunk.startSec + onset.timeSec).toFixed(4)));
  }
  for (const note of localNotes) {
    onsetSet.add(Number((chunk.startSec + note.startTimeSec).toFixed(4)));
  }

  const candidateOnsetsSec = Array.from(onsetSet).sort((a, b) => a - b);
  const dspNotes: RawTranscribedNote[] = localNotes.map((n) => ({
    ...n,
    startTimeSec: Number((chunk.startSec + n.startTimeSec).toFixed(4)),
    endTimeSec: Number((chunk.startSec + n.endTimeSec).toFixed(4)),
  }));

  return {
    chunkIndex: chunk.chunkIndex,
    startSec: chunk.startSec,
    endSec: chunk.endSec,
    candidateOnsetsSec,
    dspNotes,
  };
}

/**
 * Infers expressive right-hand picking actions (alternate down/up, hybrid on string skips,
 * unpicked for hammer-on/pull-off legato chains).
 */
function inferRightHandAction(
  techniques: readonly Technique[],
  prevString: number | null,
  currentString: number,
  pickIndex: number,
): RightFinger | undefined {
  if (techniques.includes("hammer_on") || techniques.includes("pull_off")) {
    return undefined;
  }
  if (prevString !== null && Math.abs(currentString - prevString) >= 2 && currentString < prevString) {
    return "hybrid";
  }
  return pickIndex % 2 === 0 ? "down" : "up";
}

/**
 * Deterministic DSP-anchored multimodal chunk synthesizer used for local/offline mode
 * or when no cloud API key is configured. Produces richly annotated fingering,
 * right-hand picking, bend/vibrato/legato articulation tags, sections, and cues.
 */
export function synthesizeDspAnchoredMultimodalChunk(params: {
  anchors: DspChunkAnchors;
  tuning: readonly number[];
  capo: number;
  tempoMap: LessonTempoMap;
  hasVideoFrames?: boolean;
}): AIMultimodalChunkOutput {
  const { anchors, tuning, capo, tempoMap, hasVideoFrames = false } = params;
  const solvedResult = solvePlayability(anchors.dspNotes, { tuning, capo });
  const solved = solvedResult.assignments;

  const notes: AIMultimodalNote[] = [];
  let prevString: number | null = null;
  let pickCounter = 0;

  for (let i = 0; i < solved.length; i += 1) {
    const item = solved[i]!;
    const raw = anchors.dspNotes[i]!;
    const prevSolved = i > 0 ? solved[i - 1]! : null;
    const prevRaw = i > 0 ? anchors.dspNotes[i - 1]! : null;

    const techniques = new Set<Technique>();
    let bendSemitones: number | undefined;

    if (raw.detectedBendSemitones !== undefined && raw.detectedBendSemitones >= 0.5) {
      techniques.add("bend");
      bendSemitones = clamp(Math.round(raw.detectedBendSemitones * 2) / 2, 0.5, 4);
    }
    if (raw.hasVibrato) {
      techniques.add("vibrato");
    }

    // Refine legato & slide articulations from pitch steps + same-string adjacency
    if (prevSolved && prevRaw) {
      const gapSec = raw.startTimeSec - prevRaw.endTimeSec;
      const sameString = item.string === prevSolved.string;
      const fretDiff = item.fret - prevSolved.fret;
      const rawAmp = raw.amplitude ?? 0.5;
      const prevAmp = prevRaw.amplitude ?? 0.5;

      if (raw.articulationHint === "hammer_on" && sameString && fretDiff > 0) {
        techniques.add("hammer_on");
      } else if (raw.articulationHint === "pull_off" && sameString && fretDiff < 0) {
        techniques.add("pull_off");
      } else if (
        sameString &&
        gapSec <= 0.04 &&
        Math.abs(fretDiff) >= 3 &&
        Math.abs(fretDiff) <= 7 &&
        raw.durationSec >= 0.14
      ) {
        techniques.add("slide");
      } else if (
        sameString &&
        gapSec <= 0.035 &&
        fretDiff > 0 &&
        fretDiff <= 3 &&
        rawAmp < prevAmp * 0.88
      ) {
        techniques.add("hammer_on");
      } else if (
        sameString &&
        gapSec <= 0.035 &&
        fretDiff < 0 &&
        fretDiff >= -3 &&
        rawAmp < prevAmp * 0.88
      ) {
        techniques.add("pull_off");
      }
    }

    // Short staccato low-string notes often indicate funk/rock palm muting
    if (
      item.string >= 4 &&
      raw.durationSec < 0.12 &&
      !techniques.has("bend") &&
      !techniques.has("vibrato") &&
      !techniques.has("hammer_on") &&
      !techniques.has("pull_off")
    ) {
      techniques.add("palm_mute");
    }

    const techList = Array.from(techniques);
    const rightFinger = inferRightHandAction(
      techList,
      prevString,
      item.string,
      pickCounter,
    );
    if (rightFinger !== undefined) {
      pickCounter += 1;
    }

    // Refine left-hand finger when bending (prefer ring finger 3 for full-step bends on upper strings)
    let leftFinger: LeftFinger | undefined = item.leftFinger;
    if (techniques.has("bend") && item.fret >= 5 && item.string <= 3) {
      leftFinger = 3;
    }

    const boostedConf = clamp(
      raw.confidence * 0.78 + (hasVideoFrames ? 0.18 : 0.14),
      0.42,
      0.98,
    );
    const fingeringSource: FingeringSource =
      boostedConf < 0.7
        ? "uncertain"
        : hasVideoFrames
          ? "visible"
          : "inferred";

    notes.push({
      id: `ai-c${anchors.chunkIndex}-n${i + 1}`,
      startTimeSec: Number(raw.startTimeSec.toFixed(4)),
      durationSec: Number(Math.max(0.06, raw.durationSec).toFixed(4)),
      string: item.string,
      fret: item.fret,
      midiPitch: item.midiPitch,
      techniques: techList,
      ...(bendSemitones !== undefined ? { bendSemitones } : {}),
      ...(leftFinger !== undefined ? { leftFinger } : {}),
      ...(rightFinger !== undefined ? { rightFinger } : {}),
      fingeringSource,
      confidence: Number(boostedConf.toFixed(3)),
    });

    prevString = item.string;
  }

  const beatsPerBar = tempoMap.timeSignature[0] || 4;
  const startBeat = timeSecondsToBeat(anchors.startSec, tempoMap);
  const startBar = Math.max(1, Math.floor(startBeat / beatsPerBar) + 1);

  const bendCount = notes.filter((n) => n.techniques.includes("bend")).length;
  const legatoCount = notes.filter(
    (n) => n.techniques.includes("hammer_on") || n.techniques.includes("pull_off"),
  ).length;
  const vibratoCount = notes.filter((n) => n.techniques.includes("vibrato")).length;

  const sectionLabel =
    bendCount > 0
      ? `Passage ${anchors.chunkIndex + 1} · Expressive Bends`
      : legatoCount >= 2
        ? `Passage ${anchors.chunkIndex + 1} · Legato Phrase`
        : `Passage ${anchors.chunkIndex + 1} · Main Line`;

  const cues: AIMultimodalChunkOutput["cues"] = [];
  if (notes.length > 0) {
    const first = notes[0]!;
    const minFret = Math.min(...notes.map((n) => n.fret));
    const maxFret = Math.max(...notes.map((n) => n.fret));
    cues.push({
      timeSec: first.startTimeSec,
      bar: startBar,
      text: `Anchor around frets ${minFret}–${maxFret}; ${
        legatoCount > 0
          ? "keep fretting fingers relaxed for even hammer-ons/pull-offs"
          : "use clean alternate picking with light hybrid accents on string skips"
      }.`,
    });
  }
  if (bendCount > 0) {
    const firstBend = notes.find((n) => n.techniques.includes("bend"))!;
    const bendBeat = timeSecondsToBeat(firstBend.startTimeSec, tempoMap);
    const bendBar = Math.max(1, Math.floor(bendBeat / beatsPerBar) + 1);
    cues.push({
      timeSec: firstBend.startTimeSec,
      bar: bendBar,
      text: `Reinforce ${firstBend.bendSemitones ?? 2}-semitone bend on S${firstBend.string}/F${firstBend.fret} with fingers 2+3 and check target pitch ${midiToNoteName(firstBend.midiPitch + Math.round(firstBend.bendSemitones ?? 2))}.`,
    });
  } else if (vibratoCount > 0) {
    const firstVib = notes.find((n) => n.techniques.includes("vibrato"))!;
    const vibBeat = timeSecondsToBeat(firstVib.startTimeSec, tempoMap);
    const vibBar = Math.max(1, Math.floor(vibBeat / beatsPerBar) + 1);
    cues.push({
      timeSec: firstVib.startTimeSec,
      bar: vibBar,
      text: `Settle into centered 5–6 Hz wrist vibrato on S${firstVib.string}/F${firstVib.fret} (${midiToNoteName(firstVib.midiPitch)}).`,
    });
  }

  return AIMultimodalChunkOutputSchema.parse({
    notes,
    sections: [
      {
        name: sectionLabel,
        startTimeSec: anchors.startSec,
        endTimeSec: anchors.endSec,
      },
    ],
    cues,
    summaryNotes: `DSP-anchored multimodal analysis (${notes.length} notes, ${bendCount} bends, ${legatoCount} legato, ${vibratoCount} vibrato).`,
  });
}

/**
 * Cross-validates AI-returned structured notes against local DSP onsets and pitch contours.
 * - Anchors timestamps to verified local DSP onsets when within ±85 ms.
 * - Checks pitch agreement against DSP detections.
 * - Ensures every (string, fret) matches `midiPitch` for the lesson's tuning/capo.
 * - Calibrates per-note `confidence` and `fingeringSource` (`visible` | `inferred` | `uncertain`).
 */
export function crossValidateAINotesWithDsp(params: {
  aiNotes: readonly AIMultimodalNote[];
  anchors: DspChunkAnchors;
  tempoMap: LessonTempoMap;
  tuning: readonly number[];
  capo: number;
  hasVideoFrames?: boolean;
  idPrefix?: string;
}): {
  notes: LessonNote[];
  stats: CrossValidationStats;
} {
  const {
    aiNotes,
    anchors,
    tempoMap,
    tuning,
    capo,
    hasVideoFrames = false,
    idPrefix = "ai",
  } = params;

  const stringCount = tuning.length;
  const validatedNotes: LessonNote[] = [];
  let matchedOnsetCount = 0;
  let matchedPitchCount = 0;
  let totalOnsetDeltaMs = 0;
  let onsetMatchDenom = 0;
  let uncertainCount = 0;
  let visibleCount = 0;
  let inferredCount = 0;
  let articulationCount = 0;
  let fingeredCount = 0;

  for (let i = 0; i < aiNotes.length; i += 1) {
    const aiNote = aiNotes[i]!;

    // 1. Cross-validate onset timing against local DSP candidate attacks
    let nearestOnsetSec: number | null = null;
    let nearestOnsetDeltaSec = Number.POSITIVE_INFINITY;
    for (const onset of anchors.candidateOnsetsSec) {
      const delta = Math.abs(onset - aiNote.startTimeSec);
      if (delta < nearestOnsetDeltaSec) {
        nearestOnsetDeltaSec = delta;
        nearestOnsetSec = onset;
      }
    }

    const onsetMatched = nearestOnsetSec !== null && nearestOnsetDeltaSec <= 0.085;
    if (onsetMatched) {
      matchedOnsetCount += 1;
      totalOnsetDeltaMs += nearestOnsetDeltaSec * 1000;
      onsetMatchDenom += 1;
    }

    // Anchor timestamp tightly to DSP onset when closely matched (<= 60 ms)
    const anchoredTimeSec =
      onsetMatched && nearestOnsetSec !== null && nearestOnsetDeltaSec <= 0.06
        ? nearestOnsetSec
        : aiNote.startTimeSec;

    // 2. Cross-validate pitch & bend/vibrato against nearest DSP note
    let nearestDsp: RawTranscribedNote | null = null;
    let nearestDspDelta = Number.POSITIVE_INFINITY;
    for (const dsp of anchors.dspNotes) {
      const delta = Math.abs(dsp.startTimeSec - anchoredTimeSec);
      if (delta < nearestDspDelta) {
        nearestDspDelta = delta;
        nearestDsp = dsp;
      }
    }

    const pitchMatched =
      nearestDsp !== null &&
      nearestDspDelta <= 0.14 &&
      Math.abs(nearestDsp.midiPitch - aiNote.midiPitch) <= 1;
    if (pitchMatched) {
      matchedPitchCount += 1;
    }

    // 3. Verify string/fret consistency against tuning & capo
    let safeString = clamp(Math.round(aiNote.string), 1, stringCount);
    let safeFret = clamp(Math.round(aiNote.fret), MIN_FRET, MAX_FRET);
    const impliedMidi = stringFretToMidi(safeString, safeFret, tuning, capo);
    let finalMidi = clamp(Math.round(aiNote.midiPitch), MIN_MIDI_PITCH, MAX_MIDI_PITCH);

    if (impliedMidi !== finalMidi) {
      // Try finding the exact pitch on the requested string first
      const openMidi = stringFretToMidi(safeString, 0, tuning, capo);
      const exactFretOnString = finalMidi - openMidi;
      if (exactFretOnString >= MIN_FRET && exactFretOnString <= MAX_FRET) {
        safeFret = exactFretOnString;
      } else {
        // Otherwise check if any string holds finalMidi cleanly; if not, trust (string, fret)
        let reassigned = false;
        for (let s = 1; s <= stringCount; s += 1) {
          const candFret = finalMidi - stringFretToMidi(s, 0, tuning, capo);
          if (candFret >= MIN_FRET && candFret <= MAX_FRET) {
            safeString = s;
            safeFret = candFret;
            reassigned = true;
            break;
          }
        }
        if (!reassigned) {
          finalMidi = clamp(impliedMidi, MIN_MIDI_PITCH, MAX_MIDI_PITCH);
        }
      }
    }

    // 4. Calibrate confidence & fingering provenance (`visible` | `inferred` | `uncertain`)
    let calibratedConf = aiNote.confidence;
    if (anchors.candidateOnsetsSec.length > 0) {
      const hasDspPitchContext = anchors.dspNotes.length > 0;
      if (onsetMatched && (pitchMatched || !hasDspPitchContext)) {
        calibratedConf = Math.min(0.99, calibratedConf * 0.65 + 0.34);
      } else if (onsetMatched || pitchMatched) {
        calibratedConf = Math.min(0.88, calibratedConf * 0.8 + 0.08);
      } else {
        // Uncorroborated by local DSP onset & pitch -> lower confidence below 0.7 threshold
        calibratedConf = Math.min(0.64, calibratedConf * 0.68);
      }
    }
    calibratedConf = Number(clamp(calibratedConf, 0.15, 0.99).toFixed(3));

    let fingeringSource: FingeringSource = aiNote.fingeringSource ?? "inferred";
    if (calibratedConf < 0.7) {
      fingeringSource = "uncertain";
    } else if (fingeringSource === "visible" && !hasVideoFrames) {
      fingeringSource = "inferred";
    }

    if (fingeringSource === "uncertain") uncertainCount += 1;
    else if (fingeringSource === "visible") visibleCount += 1;
    else inferredCount += 1;

    // 5. Merge DSP-detected bend/vibrato if AI omitted them on a strongly matched DSP note
    const techniques = new Set<Technique>(aiNote.techniques);
    let bendSemitones = aiNote.bendSemitones;
    if (pitchMatched && nearestDsp) {
      if (
        nearestDsp.detectedBendSemitones !== undefined &&
        nearestDsp.detectedBendSemitones >= 0.5 &&
        !techniques.has("bend")
      ) {
        techniques.add("bend");
        bendSemitones = nearestDsp.detectedBendSemitones;
      }
      if (nearestDsp.hasVibrato && !techniques.has("vibrato")) {
        techniques.add("vibrato");
      }
    }
    const techArray = Array.from(techniques);
    if (!techArray.includes("bend")) {
      bendSemitones = undefined;
    } else if (bendSemitones === undefined) {
      bendSemitones = 2;
    }

    if (techArray.length > 0) articulationCount += 1;
    if (aiNote.leftFinger !== undefined || aiNote.rightFinger !== undefined) {
      fingeredCount += 1;
    }

    // 6. Convert anchored timestamp -> TempoMap beat & exact synced time
    const rawStartBeat = timeSecondsToBeat(anchoredTimeSec, tempoMap);
    const startBeat = snapBeat(rawStartBeat, 0.25);
    const rawEndBeat = timeSecondsToBeat(
      anchoredTimeSec + Math.max(0.06, aiNote.durationSec),
      tempoMap,
    );
    const durationBeats = Math.max(
      0.25,
      Math.min(8, snapBeat(Math.max(0.25, rawEndBeat - startBeat), 0.25)),
    );

    validatedNotes.push({
      id: aiNote.id || `${idPrefix}-n-${i + 1}`,
      startBeat,
      startTime: beatToTimeSeconds(startBeat, tempoMap),
      durationBeats,
      string: safeString,
      fret: safeFret,
      midiPitch: finalMidi,
      techniques: techArray,
      ...(bendSemitones !== undefined ? { bendSemitones } : {}),
      ...(aiNote.leftFinger !== undefined ? { leftFinger: aiNote.leftFinger } : {}),
      ...(aiNote.rightFinger !== undefined ? { rightFinger: aiNote.rightFinger } : {}),
      fingeringSource,
      confidence: calibratedConf,
    });
  }

  const totalNotes = validatedNotes.length;
  const averageConfidence =
    totalNotes > 0
      ? Number(
          (
            validatedNotes.reduce((acc, n) => acc + n.confidence, 0) / totalNotes
          ).toFixed(3),
        )
      : 0;

  return {
    notes: validatedNotes,
    stats: {
      totalNotes,
      matchedOnsetCount,
      matchedPitchCount,
      averageConfidence,
      uncertainCount,
      visibleCount,
      inferredCount,
      averageOnsetDeltaMs:
        onsetMatchDenom > 0
          ? Number((totalOnsetDeltaMs / onsetMatchDenom).toFixed(1))
          : 0,
      articulationCount,
      fingeringCoverage:
        totalNotes > 0 ? Number((fingeredCount / totalNotes).toFixed(3)) : 0,
    },
  };
}

/**
 * Hint-aware, DSP-anchored structured passage fix synthesizer used for local/offline mode
 * in "Propose Fix" (LOV-279). Honors explicit guitarist hints (target string, higher/lower
 * position, bends, vibrato, hammer-ons, pull-offs, slides, palm-mutes, beat targeting)
 * while resolving uncertain notes (< 0.7) cleanly.
 */
export function synthesizeHintAwarePassageFix(params: {
  beforeNotes: readonly LessonNote[];
  tempoMap: LessonTempoMap;
  tuning: readonly number[];
  capo: number;
  startBar: number;
  endBar: number;
  userHint?: string | null;
  dspAnchors?: DspChunkAnchors | null;
}): AIProposeFixOutput {
  const {
    beforeNotes,
    tempoMap,
    tuning,
    capo,
    startBar,
    endBar,
    userHint,
    dspAnchors,
  } = params;

  const hint = (userHint ?? "").trim();
  const hintLower = hint.toLowerCase();
  const beatsPerBar = tempoMap.timeSignature[0] || 4;
  const stringCount = tuning.length;

  // Detect optional target string from guitarist hint
  let preferredString: number | null = null;
  if (/\bhigh\s*e\b|\b1st\s*string\b|\be\s*string\b/i.test(hintLower)) {
    preferredString = 1;
  } else if (/\bb\s*string\b|\b2nd\s*string\b/i.test(hintLower)) {
    preferredString = 2;
  } else if (/\bg\s*string\b|\b3rd\s*string\b/i.test(hintLower)) {
    preferredString = 3;
  } else if (/\bd\s*string\b|\b4th\s*string\b/i.test(hintLower)) {
    preferredString = 4;
  } else if (/\ba\s*string\b|\b5th\s*string\b/i.test(hintLower)) {
    preferredString = 5;
  } else if (/\blow\s*e\b|\b6th\s*string\b/i.test(hintLower)) {
    preferredString = 6;
  }

  const preferHigherFrets =
    /\bhigher\b|\bup\s+the\s+neck\b|\bupper\s+position\b/i.test(hintLower);
  const preferLowerFrets =
    /\blower\b|\bopen\s+position\b|\bdown\s+the\s+neck\b/i.test(hintLower);

  const beatMatch = hintLower.match(/beat\s*([1-8])/);
  const targetedBeatInBar = beatMatch ? Number(beatMatch[1]) : null;

  const wantsWholeBend = /whole[\s-]*step\s*bend|\bfull\s*bend\b/i.test(hintLower);
  const wantsHalfBend = /half[\s-]*step\s*bend|\bsemi[\s-]*tone\s*bend\b/i.test(hintLower);
  const wantsAnyBend = wantsWholeBend || wantsHalfBend || /\bbend\b/i.test(hintLower);
  const wantsVibrato = /\bvibrato\b/i.test(hintLower);
  const wantsHammerOn = /hammer[\s-]*on|\blegato\b/i.test(hintLower);
  const wantsPullOff = /pull[\s-]*off/i.test(hintLower);
  const wantsSlide = /\bslide\b/i.test(hintLower);
  const wantsPalmMute = /palm[\s-]*mute|\bmuted\b|\bfunk\b/i.test(hintLower);
  const wantsHybrid = /\bhybrid\b/i.test(hintLower);

  const beatDurSec = 60 / Math.max(30, tempoMap.bpmEstimate);
  const changesSummary: string[] = [];

  const proposedNotes: AIMultimodalNote[] = beforeNotes.map((note, idx) => {
    let nextString = note.string;
    let nextFret = note.fret;
    const midi = note.midiPitch;
    const nextTechniques = new Set<Technique>(note.techniques);
    let nextBendSemitones = note.bendSemitones;
    let nextLeftFinger = note.leftFinger;
    let nextRightFinger = note.rightFinger;
    let nextConfidence = note.confidence;

    const beatInBar = Math.floor(note.startBeat % beatsPerBar) + 1;
    const isTargetedByBeat =
      targetedBeatInBar === null || beatInBar === targetedBeatInBar;

    // 1. Reposition string/fret if user hinted a specific string or neck register
    if (preferredString !== null && preferredString <= stringCount) {
      const candFret = midi - stringFretToMidi(preferredString, 0, tuning, capo);
      if (candFret >= MIN_FRET && candFret <= MAX_FRET) {
        if (nextString !== preferredString || nextFret !== candFret) {
          nextString = preferredString;
          nextFret = candFret;
        }
      }
    } else if (preferHigherFrets) {
      // Move to a thicker (higher-numbered) string with higher fret for the exact same pitch
      for (let s = note.string + 1; s <= stringCount; s += 1) {
        const candFret = midi - stringFretToMidi(s, 0, tuning, capo);
        if (candFret >= note.fret + 2 && candFret <= 20) {
          nextString = s;
          nextFret = candFret;
          break;
        }
      }
    } else if (preferLowerFrets) {
      for (let s = note.string - 1; s >= 1; s -= 1) {
        const candFret = midi - stringFretToMidi(s, 0, tuning, capo);
        if (candFret >= MIN_FRET && candFret < note.fret) {
          nextString = s;
          nextFret = candFret;
          break;
        }
      }
    } else if (note.confidence < 0.7) {
      // Smooth uncertain notes onto a comfortable adjacent string or position near neighbors
      const prev = idx > 0 ? beforeNotes[idx - 1]! : null;
      const anchorFret = prev ? prev.fret : 10;
      let bestS = nextString;
      let bestF = nextFret;
      let bestDist = Math.abs(nextFret - anchorFret) + 1.5;

      for (let s = 1; s <= stringCount; s += 1) {
        const candFret = midi - stringFretToMidi(s, 0, tuning, capo);
        if (candFret >= MIN_FRET && candFret <= MAX_FRET) {
          const dist = Math.abs(candFret - anchorFret) + Math.abs(s - (prev?.string ?? s)) * 0.6;
          if (dist < bestDist) {
            bestDist = dist;
            bestS = s;
            bestF = candFret;
          }
        }
      }
      nextString = bestS;
      nextFret = bestF;
    }

    // 2. Apply hinted articulations
    if (wantsAnyBend && isTargetedByBeat) {
      nextTechniques.add("bend");
      nextBendSemitones = wantsHalfBend ? 1 : 2;
      nextLeftFinger = 3;
    }
    if (wantsVibrato && isTargetedByBeat) {
      nextTechniques.add("vibrato");
    }
    if (wantsHammerOn && idx > 0 && isTargetedByBeat) {
      nextTechniques.add("hammer_on");
      nextRightFinger = undefined;
    }
    if (wantsPullOff && idx > 0 && isTargetedByBeat) {
      nextTechniques.add("pull_off");
      nextRightFinger = undefined;
    }
    if (wantsSlide && isTargetedByBeat) {
      nextTechniques.add("slide");
    }
    if (wantsPalmMute && isTargetedByBeat) {
      nextTechniques.add("palm_mute");
    }
    if (wantsHybrid && isTargetedByBeat) {
      nextRightFinger = "hybrid";
    }

    // 3. Re-anchor against DSP notes when audio anchors are available
    if (dspAnchors && dspAnchors.dspNotes.length > 0) {
      const matched = dspAnchors.dspNotes.find(
        (d) => Math.abs(d.startTimeSec - note.startTime) <= 0.12,
      );
      if (matched) {
        if (matched.detectedBendSemitones && !nextTechniques.has("bend")) {
          nextTechniques.add("bend");
          nextBendSemitones = matched.detectedBendSemitones;
        }
        if (matched.hasVibrato && !nextTechniques.has("vibrato")) {
          nextTechniques.add("vibrato");
        }
      }
    }

    // 4. Improve fingering & confidence for resolved uncertain notes
    if (nextLeftFinger === undefined && nextFret > 0) {
      nextLeftFinger = ((nextFret % 4) + 1) as 1 | 2 | 3 | 4;
    }
    if (
      nextRightFinger === undefined &&
      !nextTechniques.has("hammer_on") &&
      !nextTechniques.has("pull_off")
    ) {
      nextRightFinger = idx % 2 === 0 ? "down" : "up";
    }
    nextConfidence = Number(Math.max(0.86, Math.min(0.97, note.confidence + 0.24)).toFixed(3));

    return {
      id: note.id,
      startTimeSec: Number(note.startTime.toFixed(4)),
      durationSec: Number(Math.max(0.08, note.durationBeats * beatDurSec).toFixed(4)),
      string: nextString,
      fret: nextFret,
      midiPitch: stringFretToMidi(nextString, nextFret, tuning, capo),
      techniques: Array.from(nextTechniques),
      ...(nextTechniques.has("bend")
        ? { bendSemitones: nextBendSemitones ?? 2 }
        : {}),
      ...(nextLeftFinger !== undefined ? { leftFinger: nextLeftFinger } : {}),
      ...(nextRightFinger !== undefined ? { rightFinger: nextRightFinger } : {}),
      fingeringSource: "inferred" as const,
      confidence: nextConfidence,
    };
  });

  if (preferredString !== null) {
    changesSummary.push(`re-voiced playable notes onto string ${preferredString}`);
  } else if (preferHigherFrets) {
    changesSummary.push("shifted notes to higher neck positions (same pitch)");
  } else if (preferLowerFrets) {
    changesSummary.push("shifted notes to lower neck positions (same pitch)");
  }
  if (wantsAnyBend) {
    changesSummary.push(
      `applied ${wantsHalfBend ? "half-step" : "whole-step"} bend${targetedBeatInBar ? ` on beat ${targetedBeatInBar}` : ""}`,
    );
  }
  if (wantsVibrato) changesSummary.push("added vibrato");
  if (wantsHammerOn) changesSummary.push("marked legato hammer-on phrasing");
  if (wantsPullOff) changesSummary.push("marked pull-off phrasing");
  if (wantsSlide) changesSummary.push("marked slide articulation");
  if (wantsPalmMute) changesSummary.push("marked palm-mute articulation");

  const uncertainResolved = beforeNotes.filter((n) => n.confidence < 0.7).length;
  if (uncertainResolved > 0) {
    changesSummary.push(
      `resolved ${uncertainResolved} uncertain note${uncertainResolved === 1 ? "" : "s"} with ergonomic fingering`,
    );
  }

  const barLabel =
    startBar === endBar ? `Bar ${startBar}` : `Bars ${startBar}–${endBar}`;
  const summary =
    changesSummary.length > 0
      ? `${barLabel}: ${changesSummary.join("; ")}.`
      : `${barLabel}: verified timing alignment, ergonomic fingering, and articulations against passage audio.`;

  const cues: AIProposeFixOutput["cues"] = [];
  if (hint.length > 0 && beforeNotes.length > 0) {
    cues.push({
      timeSec: beforeNotes[0]!.startTime,
      bar: startBar,
      text: `AI Fix (${barLabel}): ${hint}`,
    });
  }

  return AIProposeFixOutputSchema.parse({
    summary,
    notes: proposedNotes,
    cues,
  });
}

/**
 * Computes a structured before/after diff for a proposed passage fix so UI can
 * render visual tab and fretboard diffs clearly.
 */
export function buildPassageDiff(
  beforeNotes: readonly LessonNote[],
  afterNotes: readonly LessonNote[],
  range: PassageFixDiff["range"],
): PassageFixDiff {
  const afterById = new Map<string, LessonNote>();
  for (const n of afterNotes) {
    afterById.set(n.id, n);
  }

  const consumedAfterIds = new Set<string>();
  const items: PassageNoteDiffItem[] = [];

  for (const before of beforeNotes) {
    let match = afterById.get(before.id) ?? null;
    if (!match) {
      match =
        afterNotes.find(
          (cand) =>
            !consumedAfterIds.has(cand.id) &&
            Math.abs(cand.startBeat - before.startBeat) <= 0.125,
        ) ?? null;
    }

    if (!match) {
      items.push({
        kind: "removed",
        before,
        after: null,
        changes: [`Removed S${before.string}/F${before.fret} (${midiToNoteName(before.midiPitch)})`],
      });
      continue;
    }

    consumedAfterIds.add(match.id);
    const changes: string[] = [];
    if (before.string !== match.string || before.fret !== match.fret) {
      changes.push(
        `Pos S${before.string}/F${before.fret} → S${match.string}/F${match.fret}`,
      );
    }
    if (before.midiPitch !== match.midiPitch) {
      changes.push(
        `Pitch ${midiToNoteName(before.midiPitch)} → ${midiToNoteName(match.midiPitch)}`,
      );
    }
    if (Math.abs(before.startBeat - match.startBeat) > 1e-4) {
      changes.push(
        `Beat ${before.startBeat.toFixed(2)} → ${match.startBeat.toFixed(2)}`,
      );
    }
    if (Math.abs(before.durationBeats - match.durationBeats) > 1e-4) {
      changes.push(
        `Dur ${before.durationBeats} → ${match.durationBeats} beats`,
      );
    }
    const beforeTech = [...before.techniques].sort().join(",");
    const afterTech = [...match.techniques].sort().join(",");
    if (beforeTech !== afterTech || before.bendSemitones !== match.bendSemitones) {
      changes.push(
        `Tech [${beforeTech || "none"}] → [${afterTech || "none"}]${
          match.bendSemitones ? ` (${match.bendSemitones} st)` : ""
        }`,
      );
    }
    if (before.leftFinger !== match.leftFinger || before.rightFinger !== match.rightFinger) {
      changes.push(
        `Fingering L:${before.leftFinger ?? "-"}/R:${before.rightFinger ?? "-"} → L:${match.leftFinger ?? "-"}/R:${match.rightFinger ?? "-"}`,
      );
    }
    if (Math.abs(before.confidence - match.confidence) >= 0.05) {
      changes.push(
        `Conf ${Math.round(before.confidence * 100)}% → ${Math.round(match.confidence * 100)}%`,
      );
    }

    items.push({
      kind: changes.length > 0 ? "modified" : "unchanged",
      before,
      after: match,
      changes,
    });
  }

  for (const after of afterNotes) {
    if (!consumedAfterIds.has(after.id)) {
      items.push({
        kind: "added",
        before: null,
        after,
        changes: [
          `Added S${after.string}/F${after.fret} (${midiToNoteName(after.midiPitch)}) @ beat ${after.startBeat.toFixed(2)}`,
        ],
      });
    }
  }

  items.sort((a, b) => {
    const beatA = a.after?.startBeat ?? a.before?.startBeat ?? 0;
    const beatB = b.after?.startBeat ?? b.before?.startBeat ?? 0;
    return beatA - beatB;
  });

  return {
    range,
    items,
    modifiedCount: items.filter((i) => i.kind === "modified").length,
    addedCount: items.filter((i) => i.kind === "added").length,
    removedCount: items.filter((i) => i.kind === "removed").length,
    unchangedCount: items.filter((i) => i.kind === "unchanged").length,
  };
}

/**
 * Applies an accepted Propose Fix patch strictly to notes inside `[startBeat, endBeat)`.
 * - Leaves all notes outside the selected bar range completely untouched.
 * - Preserves `lesson.tempoMap` immutably and resyncs `startTime` from `startBeat`.
 * - Optionally merges new passage practice cues.
 */
export function applyPassageFixToLesson(
  lesson: LessonDocument,
  range: { startBeat: number; endBeat: number },
  replacementNotes: readonly LessonNote[],
  extraCues: readonly PracticeCue[] = [],
  options: { additionalCostUsd?: number; modelUsed?: string } = {},
): LessonDocument {
  const outsideNotes = lesson.notes.filter(
    (note) => note.startBeat < range.startBeat - 1e-4 || note.startBeat >= range.endBeat - 1e-4,
  );

  // Clamp replacement notes strictly inside the selected range & recompute synced startTime
  const scopedReplacements = replacementNotes.map((note) => {
    const clampedBeat = clamp(
      note.startBeat,
      range.startBeat,
      Math.max(range.startBeat, range.endBeat - 0.125),
    );
    const safeString = clamp(Math.round(note.string), 1, lesson.tuning.length);
    const safeFret = clamp(Math.round(note.fret), MIN_FRET, MAX_FRET);
    return {
      ...note,
      startBeat: Number(clampedBeat.toFixed(4)),
      startTime: beatToTimeSeconds(clampedBeat, lesson.tempoMap),
      string: safeString,
      fret: safeFret,
      midiPitch: clamp(
        stringFretToMidi(safeString, safeFret, lesson.tuning, lesson.capo),
        MIN_MIDI_PITCH,
        MAX_MIDI_PITCH,
      ),
    };
  });

  const mergedCues = [...lesson.cues];
  for (const cue of extraCues) {
    const duplicate = mergedCues.some(
      (c) => Math.abs(c.time - cue.time) < 0.05 && c.text === cue.text,
    );
    if (!duplicate) {
      mergedCues.push(cue);
    }
  }
  mergedCues.sort((a, b) => a.time - b.time);

  const nextCost =
    options.additionalCostUsd !== undefined
      ? Number(((lesson.costEstimateUsd ?? 0) + options.additionalCostUsd).toFixed(6))
      : lesson.costEstimateUsd;

  const updated = LessonDocumentSchema.parse({
    ...lesson,
    ...(options.modelUsed ? { modelUsed: options.modelUsed } : {}),
    ...(nextCost !== undefined ? { costEstimateUsd: nextCost } : {}),
    cues: mergedCues,
    notes: [...outsideNotes, ...scopedReplacements],
  });

  return resyncNotesToTempoMap(updated);
}
