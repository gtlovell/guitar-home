import crypto from "node:crypto";
import {
  JamChannelMixEntrySchema,
  RiffBackingMetadataEntrySchema,
  alignBackingStemsToRiff,
  analyzeGuitarRiffPcm,
  buildSunoPromptFromRiffAnalysis,
  createDefaultJamMix,
  decodeWavPcm,
  encodeMonoWavPcm16,
  encodeWavPcm16,
  mixChannelsToMono,
  renderJamMixdownPcm,
  separateStemsZeroPhasePcm,
  synthesizeDemoGuitarRiffPcm,
  toStereoChannels,
  toUtcDateKey,
  type BackingProviderId,
  type BackingStylePresetId,
  type BackingTrack,
  type DemoRiffPresetId,
  type JamChannelId,
  type JamChannelMixEntry,
  type JamMixStateMap,
  type RiffAnalysisResult,
  type RiffBackingMetadataEntry,
  type StemSeparationModel,
} from "@/core";
import {
  getConfiguredMlWorkerUrl,
  getServerAssetStore,
} from "@/server/storage/assets";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { getBackingGenerator } from "./providers";

export interface HydratedRiffBackingTrack {
  id: string;
  source: BackingTrack["source"];
  riff_attempt_id: string | null;
  progression_id: string | null;
  tempo: number;
  key: string;
  channels: JamChannelMixEntry[];
  meta: RiffBackingMetadataEntry;
}

export interface AnalyzeRiffOutput {
  riffAttemptId: string;
  title: string;
  recordingPath: string;
  analysis: RiffAnalysisResult;
  sunoPrompt: string;
}

export interface GenerateRiffBackingInput {
  riffAttemptId: string;
  providerId: BackingProviderId;
  stylePreset: BackingStylePresetId;
  stylePrompt: string;
  stemModel?: StemSeparationModel;
  loopBars?: number;
  includeKeys?: boolean;
  bpmOverride?: number;
  title?: string;
  /** Optional existing BackingTrack ID to regenerate in-place while keeping original riff intact */
  backingTrackId?: string | null;
  uploadedBackingBytes?: Uint8Array;
  uploadedFileName?: string;
  seed?: number;
}

function ensureRiffPracticeSession(
  repository: Awaited<ReturnType<typeof getServerStorage>>["repository"],
): string {
  const nowIso = new Date().toISOString();
  const today = toUtcDateKey(nowIso);
  const open = repository.practiceSessions
    .list()
    .find((s) => s.ended_at === null && toUtcDateKey(s.started_at) === today);
  if (open) return open.id;
  const created = repository.practiceSessions.create({
    id: `session-${crypto.randomUUID()}`,
    started_at: nowIso,
    ended_at: null,
    plan_json: { source: "riff-band-studio" },
    notes: "Riff-Responsive Backing Band session",
  });
  return created.id;
}

/**
 * Stores a guitar riff WAV (recorded DI, uploaded WAV, or built-in demo riff) as an Attempt
 * and runs local tempo, key, and bar-by-bar chord outline analysis.
 */
export async function ingestAndAnalyzeRiff(options: {
  wavBytes?: Uint8Array;
  demoPresetId?: DemoRiffPresetId;
  title?: string;
  bpmOverride?: number;
  stylePrompt?: string;
}): Promise<AnalyzeRiffOutput> {
  let wavBytes: Uint8Array;
  let title = options.title?.trim() || "Recorded Guitar Riff";

  if (options.wavBytes && options.wavBytes.byteLength >= 44) {
    wavBytes = options.wavBytes;
  } else {
    const presetId = options.demoPresetId ?? "am_funk_104";
    const synth = synthesizeDemoGuitarRiffPcm(presetId);
    wavBytes = encodeMonoWavPcm16(synth.samples, synth.sampleRate);
    title = options.title?.trim() || synth.preset.title;
  }

  const decoded = decodeWavPcm(wavBytes);
  const mono = mixChannelsToMono(decoded.channels);
  const analysis = analyzeGuitarRiffPcm(mono, decoded.sampleRate, {
    bpmOverride: options.bpmOverride,
  });

  const { repository } = await getServerStorage();
  const assetStore = getServerAssetStore();
  const sessionId = ensureRiffPracticeSession(repository);
  const riffAttemptId = `attempt-riff-${crypto.randomUUID().slice(0, 10)}`;
  const recordingPath = `riffs/${riffAttemptId}/original-riff.wav`;
  const analysisPath = `riffs/${riffAttemptId}/analysis.json`;

  await assetStore.put(recordingPath, wavBytes, {
    contentType: "audio/wav",
    custom: {
      title,
      sampleRate: String(decoded.sampleRate),
      durationSec: String(decoded.durationSeconds),
      bpm: String(analysis.bpm),
      key: analysis.key,
    },
  });

  await assetStore.put(
    analysisPath,
    new Uint8Array(
      Buffer.from(JSON.stringify({ title, analysis }, null, 2), "utf8"),
    ),
    { contentType: "application/json" },
  );

  repository.attempts.create({
    id: riffAttemptId,
    session_id: sessionId,
    target_type: "song",
    target_id: "riff-band-studio",
    tempo: analysis.bpm,
    speed: 1.0,
    recording_path: recordingPath,
    created_at: new Date().toISOString(),
  });

  const sunoPrompt = buildSunoPromptFromRiffAnalysis(
    analysis,
    options.stylePrompt ?? "tight funk pocket, crisp drums and bass",
  );

  return {
    riffAttemptId,
    title,
    recordingPath,
    analysis,
    sunoPrompt,
  };
}

/**
 * Loads an existing riff Attempt's WAV + cached or freshly computed analysis.
 */
export async function loadRiffAttemptAudioAndAnalysis(
  riffAttemptId: string,
  bpmOverride?: number,
): Promise<{
  title: string;
  recordingPath: string;
  channels: Float32Array[];
  sampleRate: number;
  analysis: RiffAnalysisResult;
}> {
  const { repository } = await getServerStorage();
  const attempt = repository.attempts.getById(riffAttemptId);
  if (!attempt || !attempt.recording_path) {
    throw new Error(`Riff attempt ${riffAttemptId} not found`);
  }

  const assetStore = getServerAssetStore();
  const wavAsset = await assetStore.get(attempt.recording_path);
  if (!wavAsset) {
    throw new Error(`Riff audio asset missing for ${riffAttemptId}`);
  }

  const decoded = decodeWavPcm(wavAsset.data);
  const title = wavAsset.metadata.custom?.title || "Recorded Guitar Riff";

  // Reuse cached analysis unless bpmOverride was requested
  if (!bpmOverride) {
    const analysisAsset = await assetStore.get(`riffs/${riffAttemptId}/analysis.json`);
    if (analysisAsset) {
      try {
        const parsed = JSON.parse(
          Buffer.from(analysisAsset.data).toString("utf8"),
        ) as { title?: string; analysis?: RiffAnalysisResult };
        if (parsed.analysis) {
          return {
            title: parsed.title || title,
            recordingPath: attempt.recording_path,
            channels: decoded.channels,
            sampleRate: decoded.sampleRate,
            analysis: parsed.analysis,
          };
        }
      } catch {
        // Re-analyze below
      }
    }
  }

  const mono = mixChannelsToMono(decoded.channels);
  const analysis = analyzeGuitarRiffPcm(mono, decoded.sampleRate, { bpmOverride });
  return {
    title,
    recordingPath: attempt.recording_path,
    channels: decoded.channels,
    sampleRate: decoded.sampleRate,
    analysis,
  };
}

async function trySeparateViaMlWorker(
  backingWavBytes: Uint8Array,
  model: StemSeparationModel,
): Promise<{
  drums: Float32Array[];
  bass: Float32Array[];
  keys: Float32Array[];
  sampleRate: number;
  backend: string;
} | null> {
  const workerUrl = (await getConfiguredMlWorkerUrl()).replace(/\/$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 700);
  try {
    const health = await fetch(`${workerUrl}/health`, {
      signal: controller.signal,
      cache: "no-store",
    });
    if (!health.ok) return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }

  const form = new FormData();
  const copy = new Uint8Array(backingWavBytes.byteLength);
  copy.set(backingWavBytes);
  form.append("file", new Blob([copy], { type: "audio/wav" }), "backing.wav");
  form.append("model", model);

  const submitRes = await fetch(`${workerUrl}/jobs/stems`, {
    method: "POST",
    body: form,
  });
  if (!submitRes.ok) return null;

  let state = (await submitRes.json()) as {
    job_id: string;
    status: string;
    backend?: string;
    result?: {
      stems?: Array<{ kind: string; artifact_url: string }>;
    };
  };

  const start = Date.now();
  while (
    state.status !== "completed" &&
    state.status !== "failed" &&
    Date.now() - start < 5 * 60 * 1000
  ) {
    await new Promise((r) => setTimeout(r, 250));
    const poll = await fetch(`${workerUrl}/jobs/${state.job_id}`, {
      cache: "no-store",
    });
    if (!poll.ok) return null;
    state = (await poll.json()) as typeof state;
  }

  if (state.status !== "completed" || !state.result?.stems) return null;

  const findUrl = (kind: string) =>
    state.result?.stems?.find((s) => s.kind === kind)?.artifact_url;

  const drumsUrl = findUrl("drums");
  const bassUrl = findUrl("bass");
  if (!drumsUrl || !bassUrl) return null;

  const [drumsRes, bassRes] = await Promise.all([
    fetch(`${workerUrl}${drumsUrl}`, { cache: "no-store" }),
    fetch(`${workerUrl}${bassUrl}`, { cache: "no-store" }),
  ]);
  if (!drumsRes.ok || !bassRes.ok) return null;

  const drumsDecoded = decodeWavPcm(new Uint8Array(await drumsRes.arrayBuffer()));
  const bassDecoded = decodeWavPcm(new Uint8Array(await bassRes.arrayBuffer()));

  // Combine piano + subtle other into optional keys stem (guitar & vocals deliberately stripped!)
  let keysChannels: Float32Array[] = drumsDecoded.channels.map(
    (c) => new Float32Array(c.length),
  );
  const pianoUrl = findUrl("piano");
  if (pianoUrl) {
    const pianoRes = await fetch(`${workerUrl}${pianoUrl}`, { cache: "no-store" });
    if (pianoRes.ok) {
      const pianoDecoded = decodeWavPcm(
        new Uint8Array(await pianoRes.arrayBuffer()),
      );
      keysChannels = pianoDecoded.channels;
    }
  }

  return {
    drums: drumsDecoded.channels,
    bass: bassDecoded.channels,
    keys: keysChannels,
    sampleRate: drumsDecoded.sampleRate,
    backend: String(state.backend || model),
  };
}

/**
 * Full M11 end-to-end riff-backing pipeline:
 * 1) Load original riff attempt & analysis
 * 2) Generate or ingest backing audio via pluggable BackingGenerator
 * 3) Separate backing into clean drums, bass, and keys via M3 stem separation (stripping guitar/vocals)
 * 4) Beat-align & micro time-stretch stems to the riff's beat grid across requested loop bars
 * 5) Persist aligned WAVs & SQLite BackingTrack (source = "generated", riff_attempt_id)
 */
export async function generateAndAlignRiffBacking(
  input: GenerateRiffBackingInput,
): Promise<{
  backingTrack: HydratedRiffBackingTrack;
  warnings: string[];
}> {
  const riff = await loadRiffAttemptAudioAndAnalysis(
    input.riffAttemptId,
    input.bpmOverride,
  );
  const stemModel: StemSeparationModel = input.stemModel ?? "htdemucs_6s";
  const includeKeys = input.includeKeys ?? true;
  const loopBars = Math.max(
    riff.analysis.barCount,
    Math.min(16, Math.round(input.loopBars ?? Math.max(riff.analysis.barCount, 4))),
  );

  // 1. Run pluggable BackingGenerator (for local_synth, generate the riff's bar cycle then lock-loop across loopBars)
  const generator = getBackingGenerator(input.providerId);
  const genBars =
    input.providerId === "local_synth"
      ? Math.min(loopBars, Math.max(riff.analysis.barCount, 4))
      : loopBars;
  const genResult = await generator.generate({
    riffAttemptId: input.riffAttemptId,
    analysis: riff.analysis,
    stylePrompt: input.stylePrompt,
    stylePreset: input.stylePreset,
    loopBars: genBars,
    includeKeys,
    seed: input.seed,
    uploadedBackingBytes: input.uploadedBackingBytes,
    uploadedFileName: input.uploadedFileName,
  });

  // 2. Run M3 stem separation on generated/uploaded backing audio (stripping generated guitar & vocals)
  const remoteSeparated = await trySeparateViaMlWorker(
    genResult.audioWavBytes,
    stemModel,
  );

  let separatedDrums: Float32Array[];
  let separatedBass: Float32Array[];
  let separatedKeys: Float32Array[];
  let backingSampleRate: number;
  let stemBackend: string;

  if (remoteSeparated) {
    separatedDrums = remoteSeparated.drums;
    separatedBass = remoteSeparated.bass;
    separatedKeys = remoteSeparated.keys;
    backingSampleRate = remoteSeparated.sampleRate;
    stemBackend = remoteSeparated.backend;
  } else {
    const decodedBacking = decodeWavPcm(genResult.audioWavBytes);
    const stems6 = separateStemsZeroPhasePcm(
      decodedBacking.channels,
      decodedBacking.sampleRate,
    );
    separatedDrums = stems6.drums.channels;
    separatedBass = stems6.bass.channels;
    // Combine piano + mild other for optional keys; deliberately strip guitar & vocals
    separatedKeys = stems6.piano.channels.map((pianoCh, chIdx) => {
      const otherCh = stems6.other.channels[chIdx];
      const out = new Float32Array(pianoCh.length);
      for (let i = 0; i < out.length; i += 1) {
        out[i] = (pianoCh[i] ?? 0) + (otherCh?.[i] ?? 0) * 0.35;
      }
      return out;
    });
    backingSampleRate = decodedBacking.sampleRate;
    stemBackend = `${stemModel} (dsp-fallback)`;
  }

  // 3. Beat-grid & cross-correlation alignment + micro time-stretch
  const aligned = alignBackingStemsToRiff(
    riff.channels,
    riff.analysis,
    {
      drums: separatedDrums,
      bass: separatedBass,
      keys: separatedKeys,
      sampleRate: backingSampleRate,
    },
    {
      loopBars,
      nudgeMs: 0,
      knownBackingBpm:
        input.providerId === "local_synth" ? genResult.tempoBpm : undefined,
      strippedStems: ["guitar", "vocals"],
    },
  );

  // 4. Persist aligned stem assets + BackingTrack row in SQLite
  const { repository } = await getServerStorage();
  const assetStore = getServerAssetStore();

  const existingTrack = input.backingTrackId
    ? repository.backingTracks.getById(input.backingTrackId)
    : null;
  const trackId = existingTrack
    ? existingTrack.id
    : `btrack-riff-${crypto.randomUUID().slice(0, 10)}`;

  const baseDir = `backing-tracks/${trackId}`;
  const riffPath = `${baseDir}/riff.wav`;
  const drumsPath = `${baseDir}/drums.wav`;
  const bassPath = `${baseDir}/bass.wav`;
  const keysPath = `${baseDir}/keys.wav`;
  const rawBackingPath = `${baseDir}/backing-source.wav`;

  await Promise.all([
    assetStore.put(riffPath, encodeWavPcm16(aligned.riff, aligned.sampleRate), {
      contentType: "audio/wav",
    }),
    assetStore.put(drumsPath, encodeWavPcm16(aligned.drums, aligned.sampleRate), {
      contentType: "audio/wav",
    }),
    assetStore.put(bassPath, encodeWavPcm16(aligned.bass, aligned.sampleRate), {
      contentType: "audio/wav",
    }),
    assetStore.put(keysPath, encodeWavPcm16(aligned.keys, aligned.sampleRate), {
      contentType: "audio/wav",
    }),
    assetStore.put(rawBackingPath, genResult.audioWavBytes, {
      contentType: "audio/wav",
    }),
  ]);

  const defaults = createDefaultJamMix();
  const channels: JamChannelMixEntry[] = [
    {
      kind: "riff",
      label: "Original Riff",
      file_path: riffPath,
      ...defaults.riff,
    },
    {
      kind: "drums",
      label: "Drums",
      file_path: drumsPath,
      ...defaults.drums,
    },
    {
      kind: "bass",
      label: "Bass",
      file_path: bassPath,
      ...defaults.bass,
    },
    {
      kind: "keys",
      label: "Keys",
      file_path: keysPath,
      gain: defaults.keys.gain,
      muted: !includeKeys,
      solo: false,
    },
  ];

  const nowIso = new Date().toISOString();
  const existingHydrated = existingTrack
    ? hydrateRiffBackingTrack(existingTrack)
    : null;

  const meta: RiffBackingMetadataEntry = {
    kind: "meta",
    title: input.title?.trim() || `${riff.title} · Band Mix`,
    providerId: genResult.providerId,
    providerLabel: genResult.providerLabel,
    modelUsed: genResult.modelUsed,
    stemModel,
    stemBackend,
    stylePrompt: input.stylePrompt,
    stylePreset: input.stylePreset,
    timeSignature: riff.analysis.timeSignature,
    loopBars: aligned.report.loopBars,
    loopStartBar: 1,
    loopEndBar: aligned.report.loopBars,
    nudgeMs: 0,
    chordSummary: riff.analysis.chordProgressionSummary,
    chords: riff.analysis.chords,
    alignment: aligned.report,
    createdAt: existingHydrated?.meta.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  const stemsJson: Record<string, unknown>[] = [...channels, meta];

  const saved: BackingTrack = existingTrack
    ? repository.backingTracks.update({
        id: trackId,
        source: "generated",
        progression_id: existingTrack.progression_id,
        riff_attempt_id: input.riffAttemptId,
        stems_json: stemsJson,
        tempo: riff.analysis.bpm,
        key: riff.analysis.key,
      })
    : repository.backingTracks.create({
        id: trackId,
        source: "generated",
        progression_id: null,
        riff_attempt_id: input.riffAttemptId,
        stems_json: stemsJson,
        tempo: riff.analysis.bpm,
        key: riff.analysis.key,
      });

  const hydrated = hydrateRiffBackingTrack(saved);
  if (!hydrated) {
    throw new Error("Failed hydrating persisted BackingTrack");
  }

  return {
    backingTrack: hydrated,
    warnings: genResult.warnings,
  };
}

/**
 * Parses a SQLite `BackingTrack` row into a strongly-typed `HydratedRiffBackingTrack`
 * if it is a generated riff-responsive backing track.
 */
export function hydrateRiffBackingTrack(
  row: BackingTrack,
): HydratedRiffBackingTrack | null {
  if (row.source !== "generated") return null;

  const channels: JamChannelMixEntry[] = [];
  let meta: RiffBackingMetadataEntry | null = null;

  for (const entry of row.stems_json) {
    if (entry.kind === "meta") {
      const parsedMeta = RiffBackingMetadataEntrySchema.safeParse(entry);
      if (parsedMeta.success) {
        meta = parsedMeta.data;
      }
    } else {
      const parsedChannel = JamChannelMixEntrySchema.safeParse(entry);
      if (parsedChannel.success) {
        channels.push(parsedChannel.data);
      }
    }
  }

  if (!meta || channels.length === 0) return null;

  return {
    id: row.id,
    source: row.source,
    riff_attempt_id: row.riff_attempt_id,
    progression_id: row.progression_id,
    tempo: row.tempo,
    key: row.key,
    channels,
    meta,
  };
}

/**
 * Lists all saved generated riff-responsive backing tracks (most recently updated first).
 */
export async function listRiffBackingTracks(): Promise<HydratedRiffBackingTrack[]> {
  const { repository } = await getServerStorage();
  const rows = repository.backingTracks.list();
  const hydrated: HydratedRiffBackingTrack[] = [];
  for (const row of rows) {
    const h = hydrateRiffBackingTrack(row);
    if (h) hydrated.push(h);
  }
  hydrated.sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt));
  return hydrated;
}

/**
 * Updates mixer channel states (gain/mute/solo), fine nudge (±ms), or A/B loop bar bounds
 * on a persisted BackingTrack in SQLite.
 */
export async function updateRiffBackingTrackState(
  id: string,
  patch: {
    title?: string;
    nudgeMs?: number;
    loopStartBar?: number;
    loopEndBar?: number;
    mix?: Partial<Record<JamChannelId, { gain?: number; muted?: boolean; solo?: boolean }>>;
  },
): Promise<HydratedRiffBackingTrack | null> {
  const { repository } = await getServerStorage();
  const row = repository.backingTracks.getById(id);
  if (!row) return null;
  const hydrated = hydrateRiffBackingTrack(row);
  if (!hydrated) return null;

  const nextChannels = hydrated.channels.map((ch) => {
    const p = patch.mix?.[ch.kind];
    if (!p) return ch;
    return {
      ...ch,
      gain:
        p.gain !== undefined
          ? Math.max(0, Math.min(1.5, Number(p.gain)))
          : ch.gain,
      muted: p.muted !== undefined ? Boolean(p.muted) : ch.muted,
      solo: p.solo !== undefined ? Boolean(p.solo) : ch.solo,
    };
  });

  const nextNudge =
    patch.nudgeMs !== undefined
      ? Math.max(-500, Math.min(500, Number(patch.nudgeMs)))
      : hydrated.meta.nudgeMs;
  const nextLoopStart =
    patch.loopStartBar !== undefined
      ? Math.max(1, Math.min(hydrated.meta.loopBars, Math.round(patch.loopStartBar)))
      : hydrated.meta.loopStartBar;
  const nextLoopEnd =
    patch.loopEndBar !== undefined
      ? Math.max(
          nextLoopStart,
          Math.min(hydrated.meta.loopBars, Math.round(patch.loopEndBar)),
        )
      : Math.max(nextLoopStart, hydrated.meta.loopEndBar);

  const nextMeta: RiffBackingMetadataEntry = {
    ...hydrated.meta,
    title: patch.title?.trim() || hydrated.meta.title,
    nudgeMs: nextNudge,
    loopStartBar: nextLoopStart,
    loopEndBar: nextLoopEnd,
    alignment: {
      ...hydrated.meta.alignment,
      nudgeMs: nextNudge,
      effectiveOffsetMs: Number(
        (hydrated.meta.alignment.detectedOffsetMs + nextNudge).toFixed(2),
      ),
    },
    updatedAt: new Date().toISOString(),
  };

  const updatedRow = repository.backingTracks.update({
    ...row,
    stems_json: [...nextChannels, nextMeta],
  });

  return hydrateRiffBackingTrack(updatedRow);
}

/**
 * Deletes a persisted BackingTrack and cleans up its stored WAV stems.
 */
export async function deleteRiffBackingTrack(id: string): Promise<boolean> {
  const { repository } = await getServerStorage();
  const row = repository.backingTracks.getById(id);
  if (!row) return false;
  const hydrated = hydrateRiffBackingTrack(row);
  const assetStore = getServerAssetStore();
  if (hydrated) {
    for (const ch of hydrated.channels) {
      await assetStore.delete(ch.file_path).catch(() => undefined);
    }
    await assetStore.delete(`backing-tracks/${id}/backing-source.wav`).catch(() => undefined);
  }
  repository.backingTracks.delete(id);
  return true;
}

/**
 * Renders an aligned stereo mixdown WAV for a saved BackingTrack (honoring stored mix + nudgeMs).
 */
export async function renderSavedBackingMixdownWav(
  id: string,
  overrideNudgeMs?: number,
): Promise<{ wavBytes: Uint8Array; filename: string } | null> {
  const { repository } = await getServerStorage();
  const row = repository.backingTracks.getById(id);
  if (!row) return null;
  const hydrated = hydrateRiffBackingTrack(row);
  if (!hydrated) return null;

  const assetStore = getServerAssetStore();
  const findCh = (kind: JamChannelId) =>
    hydrated.channels.find((c) => c.kind === kind);

  const loadStereo = async (
    kind: JamChannelId,
  ): Promise<{ stereo: [Float32Array, Float32Array]; sampleRate: number }> => {
    const ch = findCh(kind);
    if (!ch) {
      return {
        stereo: [new Float32Array(0), new Float32Array(0)],
        sampleRate: hydrated.meta.alignment.sampleRate,
      };
    }
    const asset = await assetStore.get(ch.file_path);
    if (!asset) {
      return {
        stereo: [new Float32Array(0), new Float32Array(0)],
        sampleRate: hydrated.meta.alignment.sampleRate,
      };
    }
    const decoded = decodeWavPcm(asset.data);
    return {
      stereo: toStereoChannels(decoded.channels),
      sampleRate: decoded.sampleRate,
    };
  };

  const [riff, drums, bass, keys] = await Promise.all([
    loadStereo("riff"),
    loadStereo("drums"),
    loadStereo("bass"),
    loadStereo("keys"),
  ]);

  const sampleRate = riff.sampleRate || hydrated.meta.alignment.sampleRate || 44100;
  const defaults = createDefaultJamMix();
  const mix: JamMixStateMap = {
    riff: findCh("riff") ?? defaults.riff,
    drums: findCh("drums") ?? defaults.drums,
    bass: findCh("bass") ?? defaults.bass,
    keys: findCh("keys") ?? defaults.keys,
  };

  const nudgeMs = overrideNudgeMs ?? hydrated.meta.nudgeMs;
  const mixed = renderJamMixdownPcm(
    {
      riff: riff.stereo,
      drums: drums.stereo,
      bass: bass.stereo,
      keys: keys.stereo,
    },
    mix,
    sampleRate,
    nudgeMs,
  );

  const safeTitle = hydrated.meta.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  return {
    wavBytes: encodeWavPcm16(mixed, sampleRate),
    filename: `${safeTitle || id}-jam-mixdown.wav`,
  };
}
