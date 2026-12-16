import crypto from "node:crypto";
import {
  AIProposeFixOutputSchema,
  MAX_AI_CHUNK_SECONDS,
  beatToTimeSeconds,
  buildPassageDiff,
  crossValidateAINotesWithDsp,
  decodeWavPcm,
  encodeMonoWavPcm16,
  extractDspChunkAnchors,
  formatAIFeatureKey,
  getBarRangeTimeBounds,
  getDefaultModelForProvider,
  getModelSpec,
  sliceAudioIntoChunks,
  synthesizeGuitarDiClip,
  synthesizeHintAwarePassageFix,
  type AIUsage,
  type ApprovedAIProvider,
  type AssetStore,
  type DspChunkAnchors,
  type LessonNote,
  type PassageFixDiff,
  type PracticeCue,
} from "@/core";
import { getServerAssetStore } from "@/server/storage/assets";
import { loadLessonRecord } from "@/server/storage/lessons";
import type { ServerStorageContext } from "@/server/storage/sqlite-adapter";
import type { AIProvider } from "./provider";
import { executeStructuredAI, getAIProviderSettings } from "./service";

export interface ProposeFixRequest {
  lessonId: string;
  startBar: number;
  endBar: number;
  userHint?: string | null;
  providerOverride?: ApprovedAIProvider;
  modelOverride?: string;
  providerInstance?: AIProvider;
  assetStoreOverride?: AssetStore;
}

export interface ProposeFixResult {
  proposalId: string;
  lessonId: string;
  range: PassageFixDiff["range"];
  beforeNotes: LessonNote[];
  proposedNotes: LessonNote[];
  proposedCues: PracticeCue[];
  diff: PassageFixDiff;
  summary: string;
  provider: ApprovedAIProvider;
  model: string;
  executionMode: "live-api" | "dsp-simulated";
  usageRecord: AIUsage;
  costEstimateUsd: number;
  inputTokens: number;
  outputTokens: number;
}

function mixToMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0]!;
  const len = channels[0]!.length;
  const mono = new Float32Array(len);
  const scale = 1 / channels.length;
  for (let i = 0; i < len; i += 1) {
    let sum = 0;
    for (let ch = 0; ch < channels.length; ch += 1) {
      sum += channels[ch]?.[i] ?? 0;
    }
    mono[i] = sum * scale;
  }
  return mono;
}

function buildProposeFixSystemPrompt(): string {
  return [
    "You are an expert electric guitar tab editor correcting a specific passage in an existing Guitar Home lesson.",
    "You receive the passage audio, local DSP onset/pitch anchors, the current tab notes for the selected bar range, and an optional guitarist hint.",
    "Return ONLY valid JSON matching:",
    "{",
    '  "summary": string,',
    '  "notes": [{ "id"?: string, "startTimeSec": number, "durationSec": number, "string": 1..6, "fret": 0..24, "midiPitch": number, "techniques": ("bend"|"vibrato"|"hammer_on"|"pull_off"|"slide"|"palm_mute"|"ghost"|"grace")[], "bendSemitones"?: 0.5..4, "leftFinger"?: 1|2|3|4|"T", "rightFinger"?: "down"|"up"|"hybrid"|"p"|"i"|"m"|"a", "fingeringSource": "visible"|"inferred"|"uncertain", "confidence": 0..1 }],',
    '  "cues": [{ "timeSec": number, "bar"?: number, "text": string }]',
    "}",
    "Rules:",
    "- Modify ONLY notes inside the requested bar range; preserve exact audio sync and existing note IDs when editing existing notes.",
    "- Honor the guitarist's hint strictly when physically playable in the lesson tuning/capo.",
    "- Resolve uncertain notes (< 0.7 confidence) with playable neck positions and both-hands fingering.",
  ].join("\n");
}

/**
 * Runs an AI "Propose Fix" request for a selected bar range in any lesson (LOV-279):
 * 1. Slices passage audio (from song/guitar stem if persisted, else synthesized reference audio).
 * 2. Runs local DSP onset & pitch-contour extraction for tight timing grounding.
 * 3. Sends passage audio + current tab JSON + optional user hint through `AIProvider`.
 * 4. Cross-validates proposed notes, builds a structured before/after diff, and logs cost to `AIUsage`.
 */
export async function generateProposeFix(
  ctx: ServerStorageContext,
  request: ProposeFixRequest,
): Promise<ProposeFixResult> {
  const record = loadLessonRecord(ctx, request.lessonId);
  if (!record) {
    throw new Error(`Lesson ${request.lessonId} not found`);
  }

  const lesson = record.lesson;
  const assetStore = request.assetStoreOverride ?? getServerAssetStore();
  const settings = await getAIProviderSettings();
  const providerId: ApprovedAIProvider =
    request.providerOverride ?? settings.provider;
  const model =
    request.modelOverride?.trim() ||
    (providerId === settings.provider
      ? settings.model
      : getDefaultModelForProvider(providerId));
  const spec = getModelSpec(providerId, model);

  const bounds = getBarRangeTimeBounds(
    Math.max(1, Math.round(request.startBar)),
    Math.max(1, Math.round(request.endBar)),
    lesson.tempoMap,
  );
  const beatsPerBar = lesson.tempoMap.timeSignature[0] || 4;
  const startBeat = (bounds.startBar - 1) * beatsPerBar;
  const endBeat = bounds.endBar * beatsPerBar;

  const range: PassageFixDiff["range"] = {
    startBar: bounds.startBar,
    endBar: bounds.endBar,
    startBeat,
    endBeat,
    startTime: bounds.startTime,
    endTime: bounds.endTime,
  };

  const beforeNotes = lesson.notes.filter(
    (note) => note.startBeat >= startBeat - 1e-4 && note.startBeat < endBeat - 1e-4,
  );

  // Extract passage audio + local DSP anchors if song audio exists on disk
  let passageAudioBase64: string | null = null;
  let passageDurationSec = Math.max(
    0.5,
    Math.min(MAX_AI_CHUNK_SECONDS, Math.max(0.5, bounds.endTime - bounds.startTime)),
  );
  let dspAnchors: DspChunkAnchors | null = null;

  const song = ctx.repository.songs.getById(lesson.songId);
  if (song) {
    const guitarStem = ctx.repository.stems
      .listBySong(song.id)
      .find((s) => s.kind === "guitar");
    const audioPath = guitarStem?.file_path ?? song.file_path;
    const asset = await assetStore.get(audioPath);
    if (asset) {
      try {
        const decoded = decodeWavPcm(asset.data);
        const mono = mixToMono(decoded.channels);
        const chunks = sliceAudioIntoChunks(mono, decoded.sampleRate, {
          startSec: bounds.startTime,
          endSec: Math.min(bounds.endTime, bounds.startTime + MAX_AI_CHUNK_SECONDS),
          maxChunkSeconds: MAX_AI_CHUNK_SECONDS,
        });
        if (chunks[0]) {
          dspAnchors = extractDspChunkAnchors(chunks[0]);
          passageDurationSec = chunks[0].durationSec;
          passageAudioBase64 = Buffer.from(
            encodeMonoWavPcm16(chunks[0].samples, chunks[0].sampleRate),
          ).toString("base64");
        }
      } catch {
        // Non-WAV or unreadable audio; fall back cleanly to synthesized passage reference
      }
    }
  }

  // Synthesize a clean mono reference clip for built-in demo lessons without an uploaded WAV
  if (!passageAudioBase64 && beforeNotes.length > 0) {
    const sampleRate = 22050;
    const beatDurSec = 60 / Math.max(30, lesson.tempoMap.bpmEstimate);
    const clipDur = Math.max(1.0, Math.min(MAX_AI_CHUNK_SECONDS, passageDurationSec + 0.25));
    const synthSamples = synthesizeGuitarDiClip(
      { sampleRate, durationSec: clipDur, noiseFloorAmplitude: 0.0002, seed: 909 },
      beforeNotes.map((n) => ({
        startSec: Math.max(0.02, n.startTime - bounds.startTime),
        durationSec: Math.max(0.12, n.durationBeats * beatDurSec),
        midi: n.midiPitch,
        gain: 0.45,
        picked:
          !n.techniques.includes("hammer_on") && !n.techniques.includes("pull_off"),
        bend: n.techniques.includes("bend")
          ? {
              semitones: n.bendSemitones ?? 2,
              riseStartOffsetSec: 0.08,
              riseDurationSec: 0.16,
              holdDurationSec: 0.2,
            }
          : undefined,
      })),
    );
    passageAudioBase64 = Buffer.from(
      encodeMonoWavPcm16(synthSamples, sampleRate),
    ).toString("base64");
    dspAnchors = {
      chunkIndex: 0,
      startSec: bounds.startTime,
      endSec: bounds.endTime,
      candidateOnsetsSec: beforeNotes.map((n) => n.startTime),
      dspNotes: [],
    };
  }

  const hintText = request.userHint?.trim() || "";
  const userPrompt = JSON.stringify(
    {
      task: "propose_tab_fix",
      lessonTitle: lesson.title,
      barRange: { startBar: bounds.startBar, endBar: bounds.endBar },
      beatRange: { startBeat, endBeat },
      timeRangeSec: { startTime: bounds.startTime, endTime: bounds.endTime },
      tuningMidi: lesson.tuning,
      capo: lesson.capo,
      bpm: lesson.tempoMap.bpmEstimate,
      timeSignature: `${lesson.tempoMap.timeSignature[0]}/${lesson.tempoMap.timeSignature[1]}`,
      userHint: hintText || null,
      currentPassageNotes: beforeNotes,
      localDspCandidateAttackTimesSec: dspAnchors?.candidateOnsetsSec ?? [],
    },
    null,
    2,
  );

  const aiResult = await executeStructuredAI(ctx, {
    feature: formatAIFeatureKey("propose_fix", lesson.id),
    providerOverride: providerId,
    modelOverride: spec.id,
    providerInstance: request.providerInstance,
    systemPrompt: buildProposeFixSystemPrompt(),
    userPrompt,
    schema: AIProposeFixOutputSchema,
    audio: passageAudioBase64
      ? {
          dataBase64: passageAudioBase64,
          mimeType: "audio/wav",
          durationSeconds: passageDurationSec,
        }
      : undefined,
    temperature: 0.15,
    simulationFallback: () =>
      synthesizeHintAwarePassageFix({
        beforeNotes,
        tempoMap: lesson.tempoMap,
        tuning: lesson.tuning,
        capo: lesson.capo,
        startBar: bounds.startBar,
        endBar: bounds.endBar,
        userHint: hintText,
        dspAnchors,
      }),
  });

  // Cross-validate proposed notes against lesson TempoMap + DSP anchors
  const fallbackAnchors: DspChunkAnchors = dspAnchors ?? {
    chunkIndex: 0,
    startSec: bounds.startTime,
    endSec: bounds.endTime,
    candidateOnsetsSec: beforeNotes.map((n) => n.startTime),
    dspNotes: [],
  };

  const validated = crossValidateAINotesWithDsp({
    aiNotes: aiResult.data.notes,
    anchors: fallbackAnchors,
    tempoMap: lesson.tempoMap,
    tuning: lesson.tuning,
    capo: lesson.capo,
    hasVideoFrames: false,
    idPrefix: `fix-b${bounds.startBar}`,
  });

  // Keep proposed notes tightly clamped to [startBeat, endBeat) and exact TempoMap timing
  const proposedNotes: LessonNote[] = validated.notes.map((n) => {
    const clampedBeat = Math.max(
      startBeat,
      Math.min(Math.max(startBeat, endBeat - 0.125), n.startBeat),
    );
    return {
      ...n,
      startBeat: Number(clampedBeat.toFixed(4)),
      startTime: beatToTimeSeconds(clampedBeat, lesson.tempoMap),
    };
  });

  const proposedCues: PracticeCue[] = aiResult.data.cues.map((c) => ({
    time: Number(Math.max(bounds.startTime, Math.min(bounds.endTime, c.timeSec)).toFixed(3)),
    bar: c.bar ?? bounds.startBar,
    text: c.text,
  }));

  const diff = buildPassageDiff(beforeNotes, proposedNotes, range);

  return {
    proposalId: `prop-${crypto.randomUUID().slice(0, 8)}`,
    lessonId: lesson.id,
    range,
    beforeNotes,
    proposedNotes,
    proposedCues,
    diff,
    summary: aiResult.data.summary,
    provider: aiResult.provider,
    model: aiResult.model,
    executionMode: aiResult.executionMode,
    usageRecord: aiResult.usageRecord,
    costEstimateUsd: aiResult.costEstimateUsd,
    inputTokens: aiResult.inputTokens,
    outputTokens: aiResult.outputTokens,
  };
}
