import crypto from "node:crypto";
import {
  AIMultimodalChunkOutputSchema,
  MAX_AI_CHUNK_SECONDS,
  STANDARD_GUITAR_TUNING,
  beatToTimeSeconds,
  createEditHistory,
  crossValidateAINotesWithDsp,
  decodeWavPcm,
  encodeMonoWavPcm16,
  extractDspChunkAnchors,
  formatAIFeatureKey,
  generateRegularBeats,
  getDefaultModelForProvider,
  getModelSpec,
  parseTimeSignature,
  resyncNotesToTempoMap,
  sliceAudioIntoChunks,
  synthesizeDspAnchoredMultimodalChunk,
  type ApprovedAIProvider,
  type AssetStore,
  type CrossValidationStats,
  type LessonDocument,
  type LessonEditHistory,
  type LessonNote,
  type LessonSection,
  type LessonTempoMap,
  type PracticeCue,
  type TempoMap,
  type TranscriptionAudioSource,
  type AIUsage,
  LessonDocumentSchema,
} from "@/core";
import { getServerAssetStore } from "@/server/storage/assets";
import { saveLessonRecord } from "@/server/storage/lessons";
import type { ServerStorageContext } from "@/server/storage/sqlite-adapter";
import type { AIProvider, AIVideoFrameAttachment } from "./provider";
import {
  executeStructuredAI,
  getAIProviderSettings,
} from "./service";

export interface MultimodalLessonRequest {
  songId: string;
  source?: TranscriptionAudioSource;
  attemptId?: string | null;
  title?: string;
  tuning?: readonly number[];
  capo?: number;
  startSec?: number;
  endSec?: number;
  maxChunkSeconds?: number;
  videoFrames?: readonly AIVideoFrameAttachment[];
  providerOverride?: ApprovedAIProvider;
  modelOverride?: string;
  forceRefresh?: boolean;
  /** Optional injectable dependencies for deterministic unit testing */
  providerInstance?: AIProvider;
  assetStoreOverride?: AssetStore;
}

export interface MultimodalLessonResult {
  lesson: LessonDocument;
  history: LessonEditHistory;
  isDemo: boolean;
  cached: boolean;
  cacheKey: string;
  provider: ApprovedAIProvider;
  model: string;
  executionMode: "live-api" | "dsp-simulated" | "cache";
  audioSourceUsed: TranscriptionAudioSource;
  chunkCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  usageRecords: AIUsage[];
  validationStats: CrossValidationStats;
}

interface CachedMultimodalPayload {
  version: 1;
  cacheKey: string;
  lesson: LessonDocument;
  provider: ApprovedAIProvider;
  model: string;
  audioSourceUsed: TranscriptionAudioSource;
  chunkCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  validationStats: CrossValidationStats;
  cachedAt: string;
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

function buildLessonTempoMap(
  songTempoMap: TempoMap | null,
  durationSeconds: number,
): LessonTempoMap {
  if (songTempoMap && songTempoMap.beats_json.length > 0) {
    const [num, den] = parseTimeSignature(songTempoMap.time_signature);
    const validDen = (
      [1, 2, 4, 8, 16].includes(den) ? den : 4
    ) as 1 | 2 | 4 | 8 | 16;
    return {
      bpmEstimate: songTempoMap.bpm_estimate,
      timeSignature: [num, validDen],
      beats: songTempoMap.beats_json,
    };
  }
  const bpm = 110;
  return {
    bpmEstimate: bpm,
    timeSignature: [4, 4],
    beats: generateRegularBeats({
      bpm,
      timeSignature: "4/4",
      durationSeconds: Math.max(4, durationSeconds),
    }),
  };
}

function computeAudioDigest(bytes: Uint8Array): string {
  const hash = crypto.createHash("sha256");
  hash.update(bytes);
  return hash.digest("hex").slice(0, 24);
}

function buildCacheKey(params: {
  songId: string;
  audioSource: TranscriptionAudioSource;
  audioDigest: string;
  startSec: number;
  endSec: number;
  maxChunkSeconds: number;
  tuning: readonly number[];
  capo: number;
  provider: ApprovedAIProvider;
  model: string;
  videoFrameCount: number;
}): string {
  const raw = JSON.stringify(params);
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 32);
}

function buildMultimodalSystemPrompt(): string {
  return [
    "You are an expert electric guitar transcriber and pedagogy specialist (funk, fusion, rock, smooth jazz).",
    "Analyze the provided guitar audio passage (and optional fretboard video frames) alongside the local DSP onset and pitch-contour anchor timestamps.",
    "Return ONLY valid JSON matching this schema:",
    "{",
    '  "notes": [{ "id": string, "startTimeSec": number, "durationSec": number, "string": 1..6, "fret": 0..24, "midiPitch": number, "techniques": ("bend"|"vibrato"|"hammer_on"|"pull_off"|"slide"|"palm_mute"|"ghost"|"grace")[], "bendSemitones"?: 0.5..4, "leftFinger"?: 1|2|3|4|"T", "rightFinger"?: "down"|"up"|"hybrid"|"p"|"i"|"m"|"a", "fingeringSource": "visible"|"inferred"|"uncertain", "confidence": 0..1 }],',
    '  "sections": [{ "name": string, "startTimeSec": number, "endTimeSec": number }],',
    '  "cues": [{ "timeSec": number, "bar"?: number, "text": string }],',
    '  "summaryNotes"?: string',
    "}",
    "Rules:",
    "- Anchor note startTimeSec tightly to the candidate DSP attack timestamps provided.",
    "- Assign ergonomic both-hands fingering (left-hand finger 1/2/3/4/T, right-hand down/up/hybrid; omit rightFinger on hammer_on/pull_off).",
    "- Only set fingeringSource='visible' when fretboard video frames actually show the fretting hand; otherwise use 'inferred' or 'uncertain'.",
    "- Only set bendSemitones when 'bend' is included in techniques.",
  ].join("\n");
}

function buildMultimodalUserPrompt(params: {
  songTitle: string;
  chunkIndex: number;
  totalChunks: number;
  startSec: number;
  endSec: number;
  tuning: readonly number[];
  capo: number;
  bpm: number;
  timeSignature: readonly [number, number];
  candidateOnsetsSec: readonly number[];
  dspNoteSummary: Array<{
    t: number;
    dur: number;
    midi: number;
    conf: number;
    bend?: number;
    vib?: boolean;
    hint?: string;
  }>;
  hasVideoFrames: boolean;
}): string {
  return JSON.stringify(
    {
      task: "multimodal_song_to_lesson",
      songTitle: params.songTitle,
      chunk: `${params.chunkIndex + 1}/${params.totalChunks}`,
      windowSec: [params.startSec, params.endSec],
      tuningMidi: params.tuning,
      capo: params.capo,
      tempo: {
        bpm: params.bpm,
        timeSignature: `${params.timeSignature[0]}/${params.timeSignature[1]}`,
      },
      hasVideoFrames: params.hasVideoFrames,
      localDspCandidateAttackTimesSec: params.candidateOnsetsSec.slice(0, 120),
      localDspPitchContours: params.dspNoteSummary.slice(0, 100),
    },
    null,
    2,
  );
}

/**
 * Generates a multimodal AI Song-to-Lesson `LessonDocument` (LOV-278):
 * 1. Resolves isolated guitar stem / song audio / DI take from local storage.
 * 2. Checks local cache so re-running identical passages never re-bills the API.
 * 3. Slices passage into <= 20s chunks.
 * 4. Runs local DSP onset + pitch-contour extraction FIRST and anchors AI prompts.
 * 5. Calls the configured `AIProvider` (Gemini / OpenAI / xAI / Local) with strict Zod validation.
 * 6. Cross-validates every note against local DSP onsets & pitch contours with confidence & provenance.
 * 7. Persists `LessonDocument` to SQLite and `AIUsage` rows with accurate token/USD costs.
 */
export async function generateMultimodalAILesson(
  ctx: ServerStorageContext,
  request: MultimodalLessonRequest,
): Promise<MultimodalLessonResult> {
  const song = ctx.repository.songs.getById(request.songId);
  if (!song) {
    throw new Error(`Song ${request.songId} not found`);
  }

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

  // Resolve target audio file (prefer isolated guitar stem unless caller picked another source)
  let audioSourceUsed: TranscriptionAudioSource = "song_mix";
  let audioPath = song.file_path;

  if (request.source === "attempt" && request.attemptId) {
    const attempt = ctx.repository.attempts.getById(request.attemptId);
    if (!attempt?.recording_path) {
      throw new Error(`Recorded DI take ${request.attemptId} not found`);
    }
    audioSourceUsed = "attempt";
    audioPath = attempt.recording_path;
  } else if (request.source === "guitar_stem" || !request.source) {
    const guitarStem = ctx.repository.stems
      .listBySong(song.id)
      .find((s) => s.kind === "guitar");
    if (guitarStem) {
      audioSourceUsed = "guitar_stem";
      audioPath = guitarStem.file_path;
    } else if (request.source === "guitar_stem") {
      throw new Error(
        "Isolated guitar stem not found. Separate stems first or switch source to Song Audio / DI Take.",
      );
    }
  }

  const asset = await assetStore.get(audioPath);
  if (!asset) {
    throw new Error(`Audio asset missing at ${audioPath}`);
  }

  const decoded = decodeWavPcm(asset.data);
  const mono = mixToMono(decoded.channels);
  const totalDuration = decoded.durationSeconds || song.duration || 4;

  const tuning =
    request.tuning && request.tuning.length >= 4
      ? [...request.tuning]
      : [...STANDARD_GUITAR_TUNING];
  const capo = Math.max(0, Math.min(24, Math.round(request.capo ?? 0)));
  const maxChunkSeconds = Math.max(
    4,
    Math.min(MAX_AI_CHUNK_SECONDS, request.maxChunkSeconds ?? MAX_AI_CHUNK_SECONDS),
  );
  const startSec = Math.max(0, request.startSec ?? 0);
  const endSec = Math.min(
    totalDuration,
    request.endSec !== undefined && request.endSec > startSec
      ? request.endSec
      : totalDuration,
  );
  const videoFrames = request.videoFrames ?? [];

  const audioDigest = computeAudioDigest(asset.data);
  const cacheKey = buildCacheKey({
    songId: song.id,
    audioSource: audioSourceUsed,
    audioDigest,
    startSec: Number(startSec.toFixed(2)),
    endSec: Number(endSec.toFixed(2)),
    maxChunkSeconds,
    tuning,
    capo,
    provider: providerId,
    model: spec.id,
    videoFrameCount: videoFrames.length,
  });
  const cacheAssetPath = `ai-cache/multimodal-lesson/${cacheKey}.json`;

  // Check local cache so re-opening or re-running identical passages never re-bills the API
  if (!request.forceRefresh) {
    const cachedAsset = await assetStore.get(cacheAssetPath);
    if (cachedAsset) {
      try {
        const cachedPayload = JSON.parse(
          Buffer.from(cachedAsset.data).toString("utf8"),
        ) as CachedMultimodalPayload;
        const parsedLesson = LessonDocumentSchema.safeParse(cachedPayload.lesson);
        if (parsedLesson.success) {
          // Ensure cached lesson still exists in SQLite
          const persisted = saveLessonRecord(
            ctx,
            parsedLesson.data,
            createEditHistory(),
          );
          return {
            lesson: persisted.lesson,
            history: persisted.history,
            isDemo: false,
            cached: true,
            cacheKey,
            provider: cachedPayload.provider,
            model: cachedPayload.model,
            executionMode: "cache",
            audioSourceUsed: cachedPayload.audioSourceUsed,
            chunkCount: cachedPayload.chunkCount,
            totalInputTokens: cachedPayload.totalInputTokens,
            totalOutputTokens: cachedPayload.totalOutputTokens,
            totalCostUsd: 0,
            usageRecords: [],
            validationStats: cachedPayload.validationStats,
          };
        }
      } catch {
        // Ignore corrupted cache entry and regenerate cleanly
      }
    }
  }

  const songTempoMap =
    (song.tempo_map_id
      ? ctx.repository.tempoMaps.getById(song.tempo_map_id)
      : null) ??
    ctx.repository.tempoMaps.listBySong(song.id)[0] ??
    null;
  const tempoMap = buildLessonTempoMap(songTempoMap, totalDuration);

  // Slice passage into <= 20s chunks
  const chunks = sliceAudioIntoChunks(mono, decoded.sampleRate, {
    startSec,
    endSec,
    maxChunkSeconds,
  });

  if (chunks.length === 0) {
    throw new Error("Selected audio passage is too short to transcribe.");
  }

  const lessonId = `lesson-ai-${crypto.randomUUID().slice(0, 8)}`;
  const featureKey = formatAIFeatureKey("multimodal_lesson", lessonId);
  const systemPrompt = buildMultimodalSystemPrompt();

  const mergedNotes: LessonNote[] = [];
  const mergedSections: LessonSection[] = [];
  const mergedCues: PracticeCue[] = [];
  const usageRecords: AIUsage[] = [];

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let executionMode: "live-api" | "dsp-simulated" = "live-api";

  let aggMatchedOnsets = 0;
  let aggMatchedPitch = 0;
  let aggUncertain = 0;
  let aggVisible = 0;
  let aggInferred = 0;
  let aggArticulations = 0;
  let aggWeightedConf = 0;
  let aggWeightedDelta = 0;
  let aggDeltaCount = 0;
  let aggFingered = 0;

  for (const chunk of chunks) {
    // ALWAYS run local onset/pitch extraction first so candidate timestamps anchor the prompt
    const anchors = extractDspChunkAnchors(chunk);
    const chunkWavBytes = encodeMonoWavPcm16(chunk.samples, chunk.sampleRate);
    const chunkBase64 = Buffer.from(chunkWavBytes).toString("base64");

    const chunkFrames = videoFrames.filter(
      (f) => f.timeSec >= chunk.startSec - 0.1 && f.timeSec <= chunk.endSec + 0.1,
    );

    const userPrompt = buildMultimodalUserPrompt({
      songTitle: song.title,
      chunkIndex: chunk.chunkIndex,
      totalChunks: chunks.length,
      startSec: chunk.startSec,
      endSec: chunk.endSec,
      tuning,
      capo,
      bpm: tempoMap.bpmEstimate,
      timeSignature: tempoMap.timeSignature,
      candidateOnsetsSec: anchors.candidateOnsetsSec,
      dspNoteSummary: anchors.dspNotes.map((n) => ({
        t: n.startTimeSec,
        dur: n.durationSec,
        midi: n.midiPitch,
        conf: n.confidence,
        ...(n.detectedBendSemitones ? { bend: n.detectedBendSemitones } : {}),
        ...(n.hasVibrato ? { vib: true } : {}),
        ...(n.articulationHint ? { hint: n.articulationHint } : {}),
      })),
      hasVideoFrames: chunkFrames.length > 0,
    });

    const aiResult = await executeStructuredAI(ctx, {
      feature: featureKey,
      providerOverride: providerId,
      modelOverride: spec.id,
      providerInstance: request.providerInstance,
      systemPrompt,
      userPrompt,
      schema: AIMultimodalChunkOutputSchema,
      audio: {
        dataBase64: chunkBase64,
        mimeType: "audio/wav",
        durationSeconds: chunk.durationSec,
      },
      videoFrames: chunkFrames,
      temperature: 0.15,
      simulationFallback: () =>
        synthesizeDspAnchoredMultimodalChunk({
          anchors,
          tuning,
          capo,
          tempoMap,
          hasVideoFrames: chunkFrames.length > 0,
        }),
    });

    if (aiResult.executionMode === "dsp-simulated") {
      executionMode = "dsp-simulated";
    }
    usageRecords.push(aiResult.usageRecord);
    totalInputTokens += aiResult.inputTokens;
    totalOutputTokens += aiResult.outputTokens;
    totalCostUsd = Number((totalCostUsd + aiResult.costEstimateUsd).toFixed(6));

    // Cross-validate AI notes against local DSP onsets & pitch contours
    const validated = crossValidateAINotesWithDsp({
      aiNotes: aiResult.data.notes,
      anchors,
      tempoMap,
      tuning,
      capo,
      hasVideoFrames: chunkFrames.length > 0,
      idPrefix: `ai-c${chunk.chunkIndex}`,
    });

    mergedNotes.push(...validated.notes);

    const st = validated.stats;
    aggMatchedOnsets += st.matchedOnsetCount;
    aggMatchedPitch += st.matchedPitchCount;
    aggUncertain += st.uncertainCount;
    aggVisible += st.visibleCount;
    aggInferred += st.inferredCount;
    aggArticulations += st.articulationCount;
    aggWeightedConf += st.averageConfidence * st.totalNotes;
    aggWeightedDelta += st.averageOnsetDeltaMs * st.matchedOnsetCount;
    aggDeltaCount += st.matchedOnsetCount;
    aggFingered += Math.round(st.fingeringCoverage * st.totalNotes);

    // Collect sections & cues from chunk
    if (aiResult.data.sections.length > 0) {
      aiResult.data.sections.forEach((sec, idx) => {
        const sStart = Math.max(0, sec.startTimeSec);
        const sEnd = Math.max(sStart, sec.endTimeSec);
        mergedSections.push({
          id: `sec-ai-${chunk.chunkIndex}-${idx + 1}`,
          name: sec.name,
          startTime: Number(sStart.toFixed(3)),
          endTime: Number(sEnd.toFixed(3)),
        });
      });
    } else {
      mergedSections.push({
        id: `sec-ai-${chunk.chunkIndex}-1`,
        name: `Passage ${chunk.chunkIndex + 1}`,
        startTime: Number(chunk.startSec.toFixed(3)),
        endTime: Number(chunk.endSec.toFixed(3)),
      });
    }

    for (const cue of aiResult.data.cues) {
      mergedCues.push({
        time: Number(Math.max(0, cue.timeSec).toFixed(3)),
        ...(cue.bar !== undefined ? { bar: cue.bar } : {}),
        text: cue.text,
      });
    }
  }

  // Deduplicate note IDs and ensure non-empty cue list
  const seenIds = new Set<string>();
  const uniqueNotes = mergedNotes.map((n, idx) => {
    let id = n.id;
    if (seenIds.has(id)) {
      id = `ai-note-${idx + 1}`;
    }
    seenIds.add(id);
    return { ...n, id };
  });

  if (mergedCues.length === 0) {
    mergedCues.push({
      time: beatToTimeSeconds(0, tempoMap),
      bar: 1,
      text: `AI Multimodal lesson (${providerId}:${spec.id}) cross-validated against local DSP onsets.`,
    });
  }

  const totalNotes = uniqueNotes.length;
  const validationStats: CrossValidationStats = {
    totalNotes,
    matchedOnsetCount: aggMatchedOnsets,
    matchedPitchCount: aggMatchedPitch,
    averageConfidence:
      totalNotes > 0 ? Number((aggWeightedConf / totalNotes).toFixed(3)) : 0,
    uncertainCount: aggUncertain,
    visibleCount: aggVisible,
    inferredCount: aggInferred,
    averageOnsetDeltaMs:
      aggDeltaCount > 0
        ? Number((aggWeightedDelta / aggDeltaCount).toFixed(1))
        : 0,
    articulationCount: aggArticulations,
    fingeringCoverage:
      totalNotes > 0 ? Number((aggFingered / totalNotes).toFixed(3)) : 0,
  };

  const sourceLabel =
    audioSourceUsed === "guitar_stem"
      ? "Guitar Stem"
      : audioSourceUsed === "attempt"
        ? "DI Take"
        : "Audio";

  const rawLesson = LessonDocumentSchema.parse({
    version: "1.0",
    id: lessonId,
    songId: song.id,
    title:
      request.title?.trim() || `${song.title} — AI Multimodal (${sourceLabel})`,
    source: "ai",
    modelUsed: `${providerId}:${spec.id}`,
    costEstimateUsd: totalCostUsd,
    tuning,
    capo,
    tempoMap,
    sections: mergedSections.sort((a, b) => a.startTime - b.startTime),
    cues: mergedCues.sort((a, b) => a.time - b.time),
    notes: uniqueNotes,
  });

  const syncedLesson = resyncNotesToTempoMap(rawLesson);
  const persisted = saveLessonRecord(ctx, syncedLesson, createEditHistory());

  // Persist local cache so re-opening or re-running never re-bills
  const cachePayload: CachedMultimodalPayload = {
    version: 1,
    cacheKey,
    lesson: persisted.lesson,
    provider: providerId,
    model: spec.id,
    audioSourceUsed,
    chunkCount: chunks.length,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd,
    validationStats,
    cachedAt: new Date().toISOString(),
  };
  await assetStore.put(
    cacheAssetPath,
    new Uint8Array(Buffer.from(JSON.stringify(cachePayload, null, 2), "utf8")),
    { contentType: "application/json" },
  );

  return {
    lesson: persisted.lesson,
    history: persisted.history,
    isDemo: false,
    cached: false,
    cacheKey,
    provider: providerId,
    model: spec.id,
    executionMode,
    audioSourceUsed,
    chunkCount: chunks.length,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd,
    usageRecords,
    validationStats,
  };
}
