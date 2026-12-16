import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AIProviderSettingsSchema,
  ApprovedAIProviderSchema,
  GuitarHomeRepository,
  MemoryAssetStore,
  STANDARD_GUITAR_TUNING,
  aggregateAIUsage,
  applyPassageFixToLesson,
  beatToTimeSeconds,
  calculateAICostUsd,
  createEditHistory,
  crossValidateAINotesWithDsp,
  decodeWavPcm,
  encodeMonoWavPcm16,
  estimateMultimodalJobCost,
  estimateProposeFixCost,
  extractDspChunkAnchors,
  formatAIFeatureKey,
  generateLocalLesson,
  pushLessonEdit,
  runMigrations,
  sliceAudioIntoChunks,
  synthesizeGuitarDiClip,
  transcribeAudioDspFallback,
  undoLessonEdit,
  type AIMultimodalChunkOutput,
} from "@/core";
import {
  AIValidationError,
  GeminiProvider,
  LocalOpenAICompatibleProvider,
  OpenAIProvider,
  XAIProvider,
  createAIProvider,
  executeStructuredAI,
  generateMultimodalAILesson,
  generateProposeFix,
} from "@/server/ai";
import {
  DEMO_LESSON_ID,
  ensureDemoLessonPersisted,
} from "@/server/storage/lessons";
import {
  createSqliteAdapter,
  type ServerStorageContext,
} from "@/server/storage/sqlite-adapter";

async function createMemoryStorageContext(): Promise<ServerStorageContext> {
  const adapter = await createSqliteAdapter();
  const migrations = runMigrations(adapter);
  const repository = new GuitarHomeRepository(adapter);
  return { adapter, repository, migrations, dbPath: ":memory:" };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Milestone 9: AI Provider Interface, Multimodal Lessons & Propose Fix", () => {
  describe("LOV-277: Swappable AIProvider adapters, strict Zod validation & AIUsage cost tracker", () => {
    const SampleSchema = z.object({
      title: z.string().min(1),
      score: z.number().min(0).max(100),
    });

    it("executes structured JSON calls across OpenAI, Gemini, xAI, and Local adapters with accurate token & USD cost logging", async () => {
      const ctx = await createMemoryStorageContext();
      try {
        const calls: Array<{ url: string; body: Record<string, unknown> }> = [];

        // 1. OpenAI adapter (verifies input_audio attachment + Bearer auth + usage logging)
        const openaiFetch: typeof fetch = async (input, init) => {
          const url = String(input);
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          calls.push({ url, body });
          expect(url).toContain("api.openai.com/v1/chat/completions");
          expect(
            (init?.headers as Record<string, string>)?.Authorization,
          ).toBe("Bearer test-openai-key");
          return makeJsonResponse({
            choices: [
              { message: { content: JSON.stringify({ title: "OpenAI Lick", score: 94 }) } },
            ],
            usage: { prompt_tokens: 1500, completion_tokens: 350 },
          });
        };

        const openaiProvider = new OpenAIProvider({
          apiKey: "test-openai-key",
          defaultModel: "gpt-4o-audio-preview",
          fetchImpl: openaiFetch,
        });

        const openaiRes = await executeStructuredAI(ctx, {
          feature: formatAIFeatureKey("multimodal_lesson", "lesson-cost-1"),
          providerOverride: "openai",
          modelOverride: "gpt-4o-audio-preview",
          providerInstance: openaiProvider,
          systemPrompt: "Return JSON",
          userPrompt: "Analyze clip",
          schema: SampleSchema,
          audio: {
            dataBase64: "UklGRg==",
            mimeType: "audio/wav",
            durationSeconds: 6,
          },
        });

        expect(openaiRes.data).toEqual({ title: "OpenAI Lick", score: 94 });
        expect(openaiRes.executionMode).toBe("live-api");
        expect(openaiRes.inputTokens).toBe(1500);
        expect(openaiRes.outputTokens).toBe(350);
        expect(openaiRes.costEstimateUsd).toBeCloseTo(
          calculateAICostUsd("openai", "gpt-4o-audio-preview", 1500, 350),
          6,
        );
        // Confirm audio part was included in OpenAI request
        const oaiUserContent = (
          (calls[0]?.body.messages as Array<{ content: unknown }>)?.[1]?.content ?? []
        ) as Array<{ type?: string }>;
        expect(oaiUserContent.some((p) => p.type === "input_audio")).toBe(true);

        // 2. Google Gemini adapter (verifies inlineData audio + video frames + JSON mimeType)
        const geminiFetch: typeof fetch = async (input, init) => {
          const url = String(input);
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          calls.push({ url, body });
          expect(url).toContain("generativelanguage.googleapis.com");
          expect(url).toContain("gemini-2.5-flash:generateContent");
          return makeJsonResponse({
            candidates: [
              {
                content: {
                  parts: [
                    { text: '```json\n{"title":"Gemini Lick","score":97}\n```' },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 2200,
              candidatesTokenCount: 480,
            },
          });
        };

        const geminiProvider = new GeminiProvider({
          apiKey: "test-gemini-key",
          defaultModel: "gemini-2.5-flash",
          fetchImpl: geminiFetch,
        });

        const geminiRes = await executeStructuredAI(ctx, {
          feature: formatAIFeatureKey("propose_fix", "lesson-cost-1"),
          providerOverride: "gemini",
          modelOverride: "gemini-2.5-flash",
          providerInstance: geminiProvider,
          systemPrompt: "Return JSON",
          userPrompt: "Fix bar 2",
          schema: SampleSchema,
          audio: {
            dataBase64: "UklGRg==",
            mimeType: "audio/wav",
            durationSeconds: 4,
          },
          videoFrames: [
            { timeSec: 1.0, dataBase64: "iVBORw0=", mimeType: "image/png" },
          ],
        });

        expect(geminiRes.data).toEqual({ title: "Gemini Lick", score: 97 });
        expect(geminiRes.costEstimateUsd).toBeCloseTo(
          calculateAICostUsd("gemini", "gemini-2.5-flash", 2200, 480),
          6,
        );
        const gemParts = (
          (calls[1]?.body.contents as Array<{ parts: Array<Record<string, unknown>> }>)?.[0]
            ?.parts ?? []
        );
        expect(
          gemParts.some(
            (p) =>
              (p.inlineData as { mimeType?: string } | undefined)?.mimeType ===
              "audio/wav",
          ),
        ).toBe(true);
        expect(
          gemParts.some(
            (p) =>
              (p.inlineData as { mimeType?: string } | undefined)?.mimeType ===
              "image/png",
          ),
        ).toBe(true);

        // 3. xAI / Grok adapter
        const xaiFetch: typeof fetch = async (input) => {
          expect(String(input)).toContain("api.x.ai/v1/chat/completions");
          return makeJsonResponse({
            choices: [
              { message: { content: JSON.stringify({ title: "Grok Fix", score: 91 }) } },
            ],
            usage: { prompt_tokens: 900, completion_tokens: 210 },
          });
        };

        const xaiProvider = new XAIProvider({
          apiKey: "test-xai-key",
          defaultModel: "grok-3-mini",
          fetchImpl: xaiFetch,
        });

        const xaiRes = await executeStructuredAI(ctx, {
          feature: formatAIFeatureKey("propose_fix", "lesson-cost-2"),
          providerOverride: "xai",
          modelOverride: "grok-3-mini",
          providerInstance: xaiProvider,
          systemPrompt: "Return JSON",
          userPrompt: "Fix bar 1",
          schema: SampleSchema,
        });
        expect(xaiRes.data).toEqual({ title: "Grok Fix", score: 91 });

        // 4. Local OpenAI-compatible adapter
        const localProvider = new LocalOpenAICompatibleProvider({
          defaultModel: "local-dsp-hybrid",
        });
        const localRes = await executeStructuredAI(ctx, {
          feature: formatAIFeatureKey("multimodal_lesson", "lesson-cost-2"),
          providerOverride: "local",
          modelOverride: "local-dsp-hybrid",
          providerInstance: localProvider,
          systemPrompt: "Return JSON",
          userPrompt: "Local pass",
          schema: SampleSchema,
          simulationFallback: () => ({ title: "Local Hybrid", score: 88 }),
        });
        expect(localRes.data).toEqual({ title: "Local Hybrid", score: 88 });
        expect(localRes.costEstimateUsd).toBe(0);

        // Verify all 4 calls persisted into SQLite `ai_usage` and aggregate cleanly
        const usageRows = ctx.repository.aiUsage.list();
        expect(usageRows).toHaveLength(4);

        const summary = aggregateAIUsage(usageRows);
        expect(summary.totalCalls).toBe(4);
        expect(summary.byProvider.openai.calls).toBe(1);
        expect(summary.byProvider.gemini.calls).toBe(1);
        expect(summary.byProvider.xai.calls).toBe(1);
        expect(summary.byProvider.local.calls).toBe(1);
        expect(summary.byLesson["lesson-cost-1"]?.calls).toBe(2);
        expect(summary.byLesson["lesson-cost-1"]?.costUsd).toBeCloseTo(
          openaiRes.costEstimateUsd + geminiRes.costEstimateUsd,
          6,
        );
      } finally {
        ctx.adapter.close();
      }
    });

    it("enforces strict Zod validation and rejects unapproved AI providers", async () => {
      const badGemini = new GeminiProvider({
        apiKey: "test-key",
        fetchImpl: async () =>
          makeJsonResponse({
            candidates: [
              {
                content: {
                  parts: [{ text: JSON.stringify({ title: "", score: 999 }) }],
                },
              },
            ],
          }),
      });

      await expect(
        badGemini.generateStructured({
          feature: "test",
          systemPrompt: "JSON",
          userPrompt: "test",
          schema: SampleSchema,
        }),
      ).rejects.toThrow(AIValidationError);

      // Strict policy enforcement
      expect(ApprovedAIProviderSchema.safeParse("openai").success).toBe(true);
      expect(ApprovedAIProviderSchema.safeParse("gemini").success).toBe(true);
      expect(ApprovedAIProviderSchema.safeParse("xai").success).toBe(true);
      expect(ApprovedAIProviderSchema.safeParse("local").success).toBe(true);
      expect(
        AIProviderSettingsSchema.safeParse({
          provider: "unapproved-vendor",
          model: "foo",
        }).success,
      ).toBe(false);
      expect(() =>
        createAIProvider("unapproved-vendor" as never),
      ).toThrow();
    });
  });

  describe("LOV-278: Multimodal AI Song-to-Lesson generation, DSP cross-validation & caching", () => {
    it("slices long passages into <= 20s chunks and estimates job costs accurately before running", () => {
      const sampleRate = 22050;
      const samples = new Float32Array(sampleRate * 45); // 45 seconds
      const chunks = sliceAudioIntoChunks(samples, sampleRate);
      expect(chunks).toHaveLength(3);
      expect(chunks[0]!.durationSec).toBeLessThanOrEqual(20);
      expect(chunks[1]!.durationSec).toBeLessThanOrEqual(20);
      expect(chunks[2]!.durationSec).toBeCloseTo(5, 1);

      const est = estimateMultimodalJobCost({
        provider: "gemini",
        model: "gemini-2.5-flash",
        durationSeconds: 45,
        videoFrameCount: 3,
      });
      expect(est.chunkCount).toBe(3);
      expect(est.audioCapable).toBe(true);
      expect(est.estimatedCostUsd).toBeGreaterThan(0);
    });

    it("improves fingering & articulation richness over local DSP/Basic Pitch baseline on real DI fixtures, cross-validates provenance, and caches results locally without re-billing", async () => {
      const ctx = await createMemoryStorageContext();
      const assetStore = new MemoryAssetStore();
      try {
        const fixturePath = path.join(
          process.cwd(),
          "tests",
          "fixtures",
          "audio",
          "bends-half-whole-1p5.wav",
        );
        const wavBytes = new Uint8Array(fs.readFileSync(fixturePath));
        const decoded = decodeWavPcm(wavBytes);
        const mono = decoded.channels[0]!;

        // Baseline local DSP / Basic Pitch lesson
        const rawLocalNotes = transcribeAudioDspFallback(mono, decoded.sampleRate);
        const localLesson = generateLocalLesson({
          songId: "song-bends-fixture",
          title: "Local Baseline",
          rawNotes: rawLocalNotes,
          durationSeconds: decoded.durationSeconds,
          tuning: STANDARD_GUITAR_TUNING,
          capo: 0,
        });

        await assetStore.put("audio/song-bends-fixture.wav", wavBytes, {
          contentType: "audio/wav",
        });
        ctx.repository.songs.create({
          id: "song-bends-fixture",
          title: "Bends Study Fixture",
          artist: "DI Fixture",
          source_type: "file",
          file_path: "audio/song-bends-fixture.wav",
          duration: decoded.durationSeconds,
          tempo_map_id: null,
          key: "G",
          created_at: new Date().toISOString(),
        });

        // Run Multimodal AI Song-to-Lesson with optional video frame (visible fingering provenance)
        const firstRun = await generateMultimodalAILesson(ctx, {
          songId: "song-bends-fixture",
          source: "song_mix",
          providerOverride: "gemini",
          modelOverride: "gemini-2.5-flash",
          providerInstance: new GeminiProvider({
            apiKey: "",
            allowSimulatedFallback: true,
          }),
          videoFrames: [
            { timeSec: 0.5, dataBase64: "iVBORw0=", mimeType: "image/png" },
          ],
          assetStoreOverride: assetStore,
        });

        expect(firstRun.cached).toBe(false);
        expect(firstRun.lesson.source).toBe("ai");
        expect(firstRun.lesson.modelUsed).toBe("gemini:gemini-2.5-flash");
        expect(firstRun.lesson.notes.length).toBeGreaterThan(0);
        expect(firstRun.totalCostUsd).toBeGreaterThan(0);
        expect(firstRun.usageRecords).toHaveLength(firstRun.chunkCount);
        expect(firstRun.validationStats.matchedOnsetCount).toBeGreaterThan(0);

        // Verify fingering provenance (`visible` because video frame was supplied)
        expect(
          firstRun.lesson.notes.some((n) => n.fingeringSource === "visible"),
        ).toBe(true);

        // Verify right-hand picking + articulation coverage meets or exceeds local baseline
        const aiRightHandCoverage =
          firstRun.lesson.notes.filter((n) => n.rightFinger !== undefined).length /
          Math.max(1, firstRun.lesson.notes.length);
        const localRightHandCoverage =
          localLesson.lesson.notes.filter((n) => n.rightFinger !== undefined).length /
          Math.max(1, localLesson.lesson.notes.length);
        const aiArticulations = firstRun.lesson.notes.reduce(
          (acc, n) => acc + n.techniques.length,
          0,
        );
        const localArticulations = localLesson.lesson.notes.reduce(
          (acc, n) => acc + n.techniques.length,
          0,
        );

        expect(aiRightHandCoverage).toBeGreaterThanOrEqual(localRightHandCoverage);
        expect(aiArticulations).toBeGreaterThanOrEqual(localArticulations);

        const usageCountAfterFirst = ctx.repository.aiUsage.list().length;
        expect(usageCountAfterFirst).toBe(firstRun.chunkCount);

        // Second identical run MUST hit local cache with $0.00 cost and ZERO new AIUsage rows!
        const secondRun = await generateMultimodalAILesson(ctx, {
          songId: "song-bends-fixture",
          source: "song_mix",
          providerOverride: "gemini",
          modelOverride: "gemini-2.5-flash",
          videoFrames: [
            { timeSec: 0.5, dataBase64: "iVBORw0=", mimeType: "image/png" },
          ],
          assetStoreOverride: assetStore,
        });

        expect(secondRun.cached).toBe(true);
        expect(secondRun.executionMode).toBe("cache");
        expect(secondRun.totalCostUsd).toBe(0);
        expect(secondRun.usageRecords).toHaveLength(0);
        expect(ctx.repository.aiUsage.list().length).toBe(usageCountAfterFirst);
      } finally {
        ctx.adapter.close();
      }
    });

    it("downgrades uncorroborated AI hallucinated notes to uncertain (< 0.7) during DSP cross-validation", () => {
      const sampleRate = 22050;
      const samples = synthesizeGuitarDiClip(
        { sampleRate, durationSec: 2.0, noiseFloorAmplitude: 0.0002, seed: 42 },
        [{ startSec: 0.25, durationSec: 0.55, midi: 64, gain: 0.5, picked: true }],
      );
      const chunks = sliceAudioIntoChunks(samples, sampleRate);
      const anchors = extractDspChunkAnchors(chunks[0]!);

      const aiOutput: AIMultimodalChunkOutput["notes"] = [
        // Real note matching DSP onset & pitch
        {
          id: "real-1",
          startTimeSec: 0.26,
          durationSec: 0.5,
          string: 3,
          fret: 9,
          midiPitch: 64,
          techniques: [],
          leftFinger: 1,
          rightFinger: "down",
          fingeringSource: "inferred",
          confidence: 0.9,
        },
        // Hallucinated note at silent time t=1.6s with wrong pitch
        {
          id: "ghost-2",
          startTimeSec: 1.6,
          durationSec: 0.3,
          string: 1,
          fret: 17,
          midiPitch: 81,
          techniques: [],
          leftFinger: 4,
          rightFinger: "up",
          fingeringSource: "visible",
          confidence: 0.92,
        },
      ];

      const validated = crossValidateAINotesWithDsp({
        aiNotes: aiOutput,
        anchors,
        tempoMap: {
          bpmEstimate: 120,
          timeSignature: [4, 4],
          beats: [
            { time: 0, bar: 1, beat: 1 },
            { time: 0.5, bar: 1, beat: 2 },
            { time: 1.0, bar: 1, beat: 3 },
            { time: 1.5, bar: 1, beat: 4 },
          ],
        },
        tuning: STANDARD_GUITAR_TUNING,
        capo: 0,
        hasVideoFrames: false,
      });

      const realNote = validated.notes.find((n) => n.id === "real-1")!;
      const ghostNote = validated.notes.find((n) => n.id === "ghost-2")!;
      expect(realNote.confidence).toBeGreaterThanOrEqual(0.8);
      expect(realNote.fingeringSource).toBe("inferred");
      expect(ghostNote.confidence).toBeLessThan(0.7);
      expect(ghostNote.fingeringSource).toBe("uncertain");
    });
  });

  describe('LOV-279: AI "Propose Fix" tab correction workflow with before/after diff & undoable patch', () => {
    it("generates a hint-aware before/after diff, logs cost to AIUsage, updates only the selected passage, preserves audio sync, and supports clean Undo", async () => {
      const ctx = await createMemoryStorageContext();
      const assetStore = new MemoryAssetStore();
      try {
        const demo = ensureDemoLessonPersisted(ctx);
        const lesson = demo.lesson;

        // Pre-flight estimate check
        const est = estimateProposeFixCost({
          provider: "openai",
          model: "gpt-4o-audio-preview",
          durationSeconds: 2.2,
          noteCount: 4,
          hintLength: 32,
        });
        expect(est.estimatedCostUsd).toBeGreaterThan(0);

        // Bar 2 contains uncertain note n-7 (confidence 0.62)
        const bar1Before = lesson.notes.filter((n) => n.startBeat < 4);
        const bar3And4Before = lesson.notes.filter((n) => n.startBeat >= 8);

        const proposal = await generateProposeFix(ctx, {
          lessonId: DEMO_LESSON_ID,
          startBar: 2,
          endBar: 2,
          userHint: "played higher on the B string with whole-step bend on beat 3",
          providerOverride: "openai",
          modelOverride: "gpt-4o-audio-preview",
          providerInstance: new OpenAIProvider({
            apiKey: "",
            allowSimulatedFallback: true,
          }),
          assetStoreOverride: assetStore,
        });

        expect(proposal.range.startBar).toBe(2);
        expect(proposal.range.endBar).toBe(2);
        expect(proposal.beforeNotes.length).toBeGreaterThan(0);
        expect(proposal.proposedNotes.length).toBe(proposal.beforeNotes.length);
        expect(proposal.diff.modifiedCount).toBeGreaterThan(0);

        // Verify uncertain note n-7 was resolved above 0.7 confidence
        const fixedN7 = proposal.proposedNotes.find((n) => n.id === "n-7");
        expect(fixedN7).toBeDefined();
        expect(fixedN7!.confidence).toBeGreaterThanOrEqual(0.8);

        // Verify beat 3 in bar 2 (startBeat 6.0 -> beat 3 of bar 2) honored the whole-step bend hint
        const beat3Note = proposal.proposedNotes.find(
          (n) => Math.abs(n.startBeat - 6.0) < 0.01,
        );
        expect(beat3Note?.techniques).toContain("bend");
        expect(beat3Note?.bendSemitones).toBe(2);

        // Verify AIUsage logged in SQLite
        expect(proposal.usageRecord.provider).toBe("openai");
        expect(proposal.usageRecord.cost_estimate).toBeGreaterThan(0);
        expect(ctx.repository.aiUsage.getById(proposal.usageRecord.id)).not.toBeNull();

        // Accept fix into LessonDocument & push to Undo history
        const acceptedLesson = applyPassageFixToLesson(
          lesson,
          {
            startBeat: proposal.range.startBeat,
            endBeat: proposal.range.endBeat,
          },
          proposal.proposedNotes,
          proposal.proposedCues,
          { additionalCostUsd: proposal.costEstimateUsd },
        );

        // Bars 1, 3, 4 outside the selected passage MUST remain untouched
        expect(acceptedLesson.notes.filter((n) => n.startBeat < 4)).toEqual(
          bar1Before,
        );
        expect(acceptedLesson.notes.filter((n) => n.startBeat >= 8)).toEqual(
          bar3And4Before,
        );

        // TempoMap and audio sync preserved strictly
        expect(acceptedLesson.tempoMap).toEqual(lesson.tempoMap);
        for (const n of acceptedLesson.notes) {
          expect(n.startTime).toBeCloseTo(
            beatToTimeSeconds(n.startBeat, acceptedLesson.tempoMap),
            4,
          );
        }

        // Undo restores the exact original lesson cleanly
        const pushed = pushLessonEdit(lesson, acceptedLesson, createEditHistory());
        expect(pushed.history.past).toHaveLength(1);
        const undone = undoLessonEdit(pushed.lesson, pushed.history);
        expect(undone).not.toBeNull();
        expect(undone!.lesson.notes).toEqual(lesson.notes);
      } finally {
        ctx.adapter.close();
      }
    });
  });

  // Sanity check that audio encoder produces valid WAV bytes for chunk uploads
  it("encodes mono PCM chunk to valid WAV bytes for multimodal upload", () => {
    const wav = encodeMonoWavPcm16(new Float32Array(2205), 22050);
    const decoded = decodeWavPcm(wav);
    expect(decoded.sampleRate).toBe(22050);
    expect(decoded.channels).toHaveLength(1);
  });
});
