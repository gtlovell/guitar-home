import crypto from "node:crypto";
import {
  STEM_KINDS,
  createEditHistory,
  decodeWavPcm,
  detectTempoMapFromPcm,
  encodeWavPcm16,
  generateLocalLesson,
  normalizeTranscriptionSettings,
  separateStemsZeroPhasePcm,
  sortStemsCanonical,
  transcribeAudioDspFallback,
  type LessonDocument,
  type LocalLessonSummary,
  type RawTranscribedNote,
  type Stem,
  type StemKind,
  type StemSeparationModel,
  type TempoMap,
  type TranscriptionAudioSource,
  type TranscriptionSettings,
} from "@/core";
import { getServerStorage } from "@/server/storage/sqlite-adapter";
import { saveLessonRecord } from "@/server/storage/lessons";
import {
  getConfiguredMlWorkerUrl,
  getMimeTypeForAudioPath,
  getServerAssetStore,
} from "@/server/storage/assets";

export type ProcessingJobKind = "stems" | "beats" | "transcribe";
export type ProcessingJobStatus = "queued" | "running" | "completed" | "failed";
export type ProcessingExecutionMode = "ml-worker" | "local-dsp-fallback";

export interface TranscriptionJobOptions {
  source?: TranscriptionAudioSource;
  attemptId?: string | null;
  title?: string;
  tuning?: number[];
  capo?: number;
  settings?: Partial<TranscriptionSettings>;
}

export interface ProcessingJobRecord {
  jobId: string;
  songId: string;
  kind: ProcessingJobKind;
  status: ProcessingJobStatus;
  progress: number;
  stage: string;
  model: string;
  backend: string | null;
  device: string | null;
  executionMode: ProcessingExecutionMode | null;
  error: string | null;
  result: {
    stems?: Stem[];
    tempoMap?: TempoMap;
    lesson?: LessonDocument;
    summary?: LocalLessonSummary;
    rawNotesCount?: number;
    audioSourceUsed?: TranscriptionAudioSource;
    sampleRate?: number;
    totalFrames?: number;
  } | null;
  createdAt: string;
  updatedAt: string;
}

type JobListener = (snapshot: ProcessingJobRecord) => void;

interface RemoteWorkerJobResponse {
  job_id: string;
  status: "queued" | "running" | "completed" | "failed";
  progress: number;
  stage: string;
  backend?: string | null;
  device?: string | null;
  error?: string | null;
  result?: Record<string, unknown> | null;
}

class ProcessingJobManager {
  private readonly jobs = new Map<string, ProcessingJobRecord>();
  private readonly listeners = new Map<string, Set<JobListener>>();

  public getJob(jobId: string): ProcessingJobRecord | null {
    return this.jobs.get(jobId) ?? null;
  }

  public listJobsForSong(songId: string): ProcessingJobRecord[] {
    return Array.from(this.jobs.values())
      .filter((j) => j.songId === songId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  public subscribe(jobId: string, listener: JobListener): () => void {
    let set = this.listeners.get(jobId);
    if (!set) {
      set = new Set();
      this.listeners.set(jobId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.listeners.delete(jobId);
      }
    };
  }

  private createJob(
    songId: string,
    kind: ProcessingJobKind,
    model: string,
  ): ProcessingJobRecord {
    const now = new Date().toISOString();
    const record: ProcessingJobRecord = {
      jobId: `gh-${kind}-${crypto.randomUUID().slice(0, 10)}`,
      songId,
      kind,
      status: "queued",
      progress: 0,
      stage: "Queued",
      model,
      backend: null,
      device: null,
      executionMode: null,
      error: null,
      result: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(record.jobId, record);
    return record;
  }

  private updateJob(
    jobId: string,
    patch: Partial<Omit<ProcessingJobRecord, "jobId" | "songId" | "kind" | "createdAt">>,
  ): ProcessingJobRecord | null {
    const existing = this.jobs.get(jobId);
    if (!existing) return null;
    const next: ProcessingJobRecord = {
      ...existing,
      ...patch,
      progress:
        patch.progress !== undefined
          ? Math.max(0, Math.min(100, Math.round(patch.progress)))
          : existing.progress,
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, next);

    const subs = this.listeners.get(jobId);
    if (subs) {
      for (const listener of subs) {
        try {
          listener(next);
        } catch {
          // Ignore broken SSE stream listener
        }
      }
    }
    return next;
  }

  public startStemSeparationJob(
    songId: string,
    model: StemSeparationModel = "htdemucs_6s",
  ): ProcessingJobRecord {
    const record = this.createJob(songId, "stems", model);
    void this.runStemSeparation(record.jobId, songId, model);
    return record;
  }

  public startBeatTrackingJob(songId: string): ProcessingJobRecord {
    const record = this.createJob(songId, "beats", "beat_this");
    void this.runBeatTracking(record.jobId, songId);
    return record;
  }

  public startTranscriptionJob(
    songId: string,
    options: TranscriptionJobOptions = {},
  ): ProcessingJobRecord {
    const record = this.createJob(songId, "transcribe", "basic_pitch");
    void this.runTranscription(record.jobId, songId, options);
    return record;
  }

  public async checkMlWorkerOnline(): Promise<{ online: boolean; workerUrl: string }> {
    const workerUrl = await getConfiguredMlWorkerUrl();
    const online = await this.isWorkerOnline(workerUrl);
    return { online, workerUrl };
  }

  private async isWorkerOnline(workerUrl: string): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    try {
      const res = await fetch(`${workerUrl.replace(/\/$/, "")}/health`, {
        signal: controller.signal,
        cache: "no-store",
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  private async runStemSeparation(
    jobId: string,
    songId: string,
    model: StemSeparationModel,
  ): Promise<void> {
    try {
      this.updateJob(jobId, {
        status: "running",
        progress: 5,
        stage: "Loading source song from local store",
      });

      const { repository } = await getServerStorage();
      const song = repository.songs.getById(songId);
      if (!song) {
        throw new Error(`Song ${songId} not found`);
      }

      const assetStore = getServerAssetStore();
      const audioAsset = await assetStore.get(song.file_path);
      if (!audioAsset) {
        throw new Error("Source audio file is missing from local storage");
      }

      const workerUrl = await getConfiguredMlWorkerUrl();
      const workerOnline = await this.isWorkerOnline(workerUrl);

      if (workerOnline) {
        this.updateJob(jobId, {
          progress: 12,
          stage: `Submitting to local ML worker (${model})`,
          executionMode: "ml-worker",
        });
        await this.runRemoteWorkerStems(
          jobId,
          songId,
          song.file_path,
          audioAsset.data,
          model,
          workerUrl,
        );
        return;
      }

      // Offline fallback: run pure-TS zero-phase STFT 6-stem separator directly on WAV PCM
      this.updateJob(jobId, {
        progress: 15,
        stage: "ML worker offline — running local zero-phase 6-stem DSP separator",
        executionMode: "local-dsp-fallback",
        backend: "dsp-fallback",
        device: "cpu",
      });

      let decoded;
      try {
        decoded = decodeWavPcm(audioAsset.data);
      } catch {
        throw new Error(
          "Local ML worker is offline and this song is not a PCM WAV file. Start ml-worker/start.sh to separate MP3/FLAC/M4A files with HT-Demucs or BS-RoFormer.",
        );
      }

      this.updateJob(jobId, {
        progress: 40,
        stage: "Separating 6 sample-aligned stems (guitar, bass, drums, vocals, piano, other)",
      });

      const separated = separateStemsZeroPhasePcm(
        decoded.channels,
        decoded.sampleRate,
      );

      this.updateJob(jobId, {
        progress: 78,
        stage: "Encoding and persisting aligned stem WAV assets",
      });

      // Remove previous stems for this song
      const previousStems = repository.stems.listBySong(songId);
      for (const oldStem of previousStems) {
        await assetStore.delete(oldStem.file_path).catch(() => undefined);
        repository.stems.delete(oldStem.id);
      }

      const now = new Date().toISOString();
      const savedStems: Stem[] = [];
      for (let idx = 0; idx < STEM_KINDS.length; idx += 1) {
        const kind = STEM_KINDS[idx]!;
        const stemBuf = separated[kind];
        const wavBytes = encodeWavPcm16(stemBuf.channels, stemBuf.sampleRate);
        const assetPath = `songs/${songId}/stems/${kind}.wav`;
        await assetStore.put(assetPath, wavBytes, {
          contentType: "audio/wav",
          custom: {
            songId,
            kind,
            sampleRate: String(stemBuf.sampleRate),
            frameCount: String(stemBuf.frameCount),
            model: `${model}:dsp-fallback`,
          },
        });
        const created = repository.stems.create({
          id: `stem-${songId}-${kind}-${crypto.randomUUID().slice(0, 6)}`,
          song_id: songId,
          kind,
          file_path: assetPath,
          model: `${model} (dsp-fallback)`,
          created_at: now,
        });
        savedStems.push(created);
        this.updateJob(jobId, {
          progress: 78 + Math.round(((idx + 1) / STEM_KINDS.length) * 20),
          stage: `Persisted ${kind} stem`,
        });
      }

      const canonical = sortStemsCanonical(savedStems);
      this.updateJob(jobId, {
        status: "completed",
        progress: 100,
        stage: "6-stem separation complete (Local DSP Fallback)",
        backend: "dsp-fallback",
        device: "cpu",
        executionMode: "local-dsp-fallback",
        result: {
          stems: canonical,
          sampleRate: decoded.sampleRate,
          totalFrames: decoded.channels[0]?.length ?? 0,
        },
      });
    } catch (err) {
      this.updateJob(jobId, {
        status: "failed",
        stage: "Stem separation failed",
        error: err instanceof Error ? err.message : "Unknown stem separation error",
      });
    }
  }

  private async runRemoteWorkerStems(
    jobId: string,
    songId: string,
    filePath: string,
    audioBytes: Uint8Array,
    model: StemSeparationModel,
    workerUrl: string,
  ): Promise<void> {
    const baseUrl = workerUrl.replace(/\/$/, "");
    const form = new FormData();
    const mime = getMimeTypeForAudioPath(filePath);
    const filename = filePath.split("/").pop() || "song.wav";
    const copy = new Uint8Array(audioBytes.byteLength);
    copy.set(audioBytes);
    form.append("file", new Blob([copy], { type: mime }), filename);
    form.append("model", model);

    const submitRes = await fetch(`${baseUrl}/jobs/stems`, {
      method: "POST",
      body: form,
    });
    if (!submitRes.ok) {
      throw new Error(`ML worker rejected stem job (${submitRes.status})`);
    }
    const submitted = (await submitRes.json()) as RemoteWorkerJobResponse;
    const remoteJobId = submitted.job_id;

    // Poll remote worker job progress until terminal state
    let finalState: RemoteWorkerJobResponse = submitted;
    const startedAt = Date.now();
    const maxWaitMs = 20 * 60 * 1000; // up to 20 min for large tracks on CPU

    while (Date.now() - startedAt < maxWaitMs) {
      const pollRes = await fetch(`${baseUrl}/jobs/${remoteJobId}`, {
        cache: "no-store",
      });
      if (!pollRes.ok) {
        throw new Error(`Failed to poll ML worker job (${pollRes.status})`);
      }
      finalState = (await pollRes.json()) as RemoteWorkerJobResponse;
      this.updateJob(jobId, {
        progress: Math.min(88, Math.max(15, Math.round(finalState.progress * 0.85))),
        stage: finalState.stage || "Separating stems on ML worker",
        backend: finalState.backend ?? null,
        device: finalState.device ?? null,
      });

      if (finalState.status === "completed") break;
      if (finalState.status === "failed") {
        throw new Error(finalState.error || "ML worker stem job failed");
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    }

    if (finalState.status !== "completed" || !finalState.result) {
      throw new Error("ML worker stem job timed out");
    }

    const remoteStems = (finalState.result.stems ?? []) as Array<{
      kind: StemKind;
      filename: string;
      artifact_url: string;
      sample_rate: number;
      frames: number;
    }>;

    const { repository } = await getServerStorage();
    const assetStore = getServerAssetStore();
    for (const oldStem of repository.stems.listBySong(songId)) {
      await assetStore.delete(oldStem.file_path).catch(() => undefined);
      repository.stems.delete(oldStem.id);
    }

    const now = new Date().toISOString();
    const backendName = String(finalState.backend || model);
    const savedStems: Stem[] = [];

    for (let idx = 0; idx < remoteStems.length; idx += 1) {
      const item = remoteStems[idx]!;
      const dlRes = await fetch(`${baseUrl}${item.artifact_url}`, {
        cache: "no-store",
      });
      if (!dlRes.ok) {
        throw new Error(`Failed to download stem artifact ${item.kind}`);
      }
      const bytes = new Uint8Array(await dlRes.arrayBuffer());
      const assetPath = `songs/${songId}/stems/${item.kind}.wav`;
      await assetStore.put(assetPath, bytes, {
        contentType: "audio/wav",
        custom: {
          songId,
          kind: item.kind,
          sampleRate: String(item.sample_rate),
          frameCount: String(item.frames),
          model: backendName,
        },
      });
      const created = repository.stems.create({
        id: `stem-${songId}-${item.kind}-${crypto.randomUUID().slice(0, 6)}`,
        song_id: songId,
        kind: item.kind,
        file_path: assetPath,
        model: backendName,
        created_at: now,
      });
      savedStems.push(created);
      this.updateJob(jobId, {
        progress: 88 + Math.round(((idx + 1) / Math.max(1, remoteStems.length)) * 11),
        stage: `Stored ${item.kind} stem locally`,
      });
    }

    this.updateJob(jobId, {
      status: "completed",
      progress: 100,
      stage: `6-stem separation complete (${backendName})`,
      backend: backendName,
      device: finalState.device ?? null,
      executionMode: "ml-worker",
      result: {
        stems: sortStemsCanonical(savedStems),
        sampleRate: Number(finalState.result.sample_rate ?? 44100),
        totalFrames: Number(finalState.result.total_frames ?? 0),
      },
    });
  }

  private async runBeatTracking(jobId: string, songId: string): Promise<void> {
    try {
      this.updateJob(jobId, {
        status: "running",
        progress: 6,
        stage: "Loading song audio for beat & downbeat analysis",
      });

      const { repository } = await getServerStorage();
      const song = repository.songs.getById(songId);
      if (!song) {
        throw new Error(`Song ${songId} not found`);
      }

      const assetStore = getServerAssetStore();
      const audioAsset = await assetStore.get(song.file_path);
      if (!audioAsset) {
        throw new Error("Source audio file is missing from local storage");
      }

      const workerUrl = await getConfiguredMlWorkerUrl();
      const workerOnline = await this.isWorkerOnline(workerUrl);

      let beats: Array<{ time: number; bar: number; beat: number }> = [];
      let bpmEstimate = 120;
      let timeSignature = "4/4";
      let backend = "local-dsp";
      let device = "cpu";
      let executionMode: ProcessingExecutionMode = "local-dsp-fallback";

      if (workerOnline) {
        executionMode = "ml-worker";
        this.updateJob(jobId, {
          progress: 15,
          stage: "Submitting audio to local ML worker (Beat This!)",
          executionMode,
        });

        const baseUrl = workerUrl.replace(/\/$/, "");
        const form = new FormData();
        const mime = getMimeTypeForAudioPath(song.file_path);
        const filename = song.file_path.split("/").pop() || "song.wav";
        const copy = new Uint8Array(audioAsset.data.byteLength);
        copy.set(audioAsset.data);
        form.append("file", new Blob([copy], { type: mime }), filename);

        const submitRes = await fetch(`${baseUrl}/jobs/beats`, {
          method: "POST",
          body: form,
        });
        if (!submitRes.ok) {
          throw new Error(`ML worker rejected beat tracking job (${submitRes.status})`);
        }
        let remoteState = (await submitRes.json()) as RemoteWorkerJobResponse;
        const remoteJobId = remoteState.job_id;
        const startedAt = Date.now();

        while (Date.now() - startedAt < 5 * 60 * 1000) {
          const pollRes = await fetch(`${baseUrl}/jobs/${remoteJobId}`, {
            cache: "no-store",
          });
          if (!pollRes.ok) {
            throw new Error(`Failed to poll ML worker beat job (${pollRes.status})`);
          }
          remoteState = (await pollRes.json()) as RemoteWorkerJobResponse;
          this.updateJob(jobId, {
            progress: Math.min(90, Math.max(20, Math.round(remoteState.progress * 0.9))),
            stage: remoteState.stage || "Tracking beats & downbeats",
            backend: remoteState.backend ?? null,
            device: remoteState.device ?? null,
          });
          if (remoteState.status === "completed") break;
          if (remoteState.status === "failed") {
            throw new Error(remoteState.error || "ML worker beat job failed");
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }

        if (remoteState.status !== "completed" || !remoteState.result) {
          throw new Error("ML worker beat job timed out");
        }

        beats = (remoteState.result.beats ?? []) as Array<{
          time: number;
          bar: number;
          beat: number;
        }>;
        bpmEstimate = Number(remoteState.result.bpm_estimate ?? 120);
        timeSignature = String(remoteState.result.time_signature ?? "4/4");
        backend = String(remoteState.backend || remoteState.result.backend || "beat_this");
        device = String(remoteState.device || "cpu");
      } else {
        this.updateJob(jobId, {
          progress: 22,
          stage: "ML worker offline — running local DSP beat & downbeat tracker",
          executionMode: "local-dsp-fallback",
          backend: "local-dsp",
          device: "cpu",
        });

        let decoded;
        try {
          decoded = decodeWavPcm(audioAsset.data);
        } catch {
          throw new Error(
            "Local ML worker is offline and this song is not a PCM WAV file. Start ml-worker/start.sh for Beat This! tracking on MP3/FLAC/M4A.",
          );
        }

        const ch0 = decoded.channels[0] ?? new Float32Array(0);
        let mono = ch0;
        if (decoded.channels.length > 1) {
          mono = new Float32Array(ch0.length);
          const scale = 1 / decoded.channels.length;
          for (const ch of decoded.channels) {
            for (let i = 0; i < mono.length; i += 1) {
              mono[i] = (mono[i] ?? 0) + (ch[i] ?? 0) * scale;
            }
          }
        }

        this.updateJob(jobId, {
          progress: 60,
          stage: "Detecting beat grid & bar-1 downbeat accents",
        });

        const detected = detectTempoMapFromPcm(mono, decoded.sampleRate);
        beats = detected.beats;
        bpmEstimate = detected.bpmEstimate;
        timeSignature = detected.timeSignature;
        backend = detected.backend;
      }

      this.updateJob(jobId, {
        progress: 92,
        stage: "Persisting TempoMap to SQLite",
      });

      // Replace existing TempoMap(s) for this song and link song.tempo_map_id
      const existingMaps = repository.tempoMaps.listBySong(songId);
      let savedMap: TempoMap;
      if (existingMaps[0]) {
        savedMap = repository.tempoMaps.update({
          id: existingMaps[0].id,
          song_id: songId,
          beats_json: beats,
          bpm_estimate: bpmEstimate,
          time_signature: timeSignature,
        });
      } else {
        savedMap = repository.tempoMaps.create({
          id: `tmap-${songId}-${crypto.randomUUID().slice(0, 6)}`,
          song_id: songId,
          beats_json: beats,
          bpm_estimate: bpmEstimate,
          time_signature: timeSignature,
        });
      }

      repository.songs.update({
        ...song,
        tempo_map_id: savedMap.id,
      });

      this.updateJob(jobId, {
        status: "completed",
        progress: 100,
        stage: `Beat grid ready (${savedMap.bpm_estimate} BPM · ${savedMap.time_signature})`,
        backend,
        device,
        executionMode,
        result: {
          tempoMap: savedMap,
        },
      });
    } catch (err) {
      this.updateJob(jobId, {
        status: "failed",
        stage: "Beat tracking failed",
        error: err instanceof Error ? err.message : "Unknown beat tracking error",
      });
    }
  }

  private async runTranscription(
    jobId: string,
    songId: string,
    options: TranscriptionJobOptions,
  ): Promise<void> {
    try {
      this.updateJob(jobId, {
        status: "running",
        progress: 6,
        stage: "Resolving guitar audio source for local transcription",
      });

      const ctx = await getServerStorage();
      const { repository } = ctx;
      const song = repository.songs.getById(songId);
      if (!song) {
        throw new Error(`Song ${songId} not found`);
      }

      const settings = normalizeTranscriptionSettings(options.settings);
      const assetStore = getServerAssetStore();

      // Resolve audio source: explicit attempt -> explicit/available guitar stem -> full song mix
      let audioPath = song.file_path;
      let audioSourceUsed: TranscriptionAudioSource = "song_mix";

      if (options.source === "attempt" && options.attemptId) {
        const attempt = repository.attempts.getById(options.attemptId);
        if (!attempt?.recording_path) {
          throw new Error(`Recorded DI take ${options.attemptId} not found`);
        }
        audioPath = attempt.recording_path;
        audioSourceUsed = "attempt";
      } else if (options.source === "guitar_stem" || !options.source) {
        const guitarStem = repository.stems
          .listBySong(songId)
          .find((s) => s.kind === "guitar");
        if (guitarStem) {
          audioPath = guitarStem.file_path;
          audioSourceUsed = "guitar_stem";
        } else if (options.source === "guitar_stem") {
          throw new Error(
            "Isolated guitar stem not found. Separate stems first or select Full Song / Dry-DI Take.",
          );
        }
      }

      const audioAsset = await assetStore.get(audioPath);
      if (!audioAsset) {
        throw new Error("Selected audio file is missing from local storage");
      }

      const workerUrl = await getConfiguredMlWorkerUrl();
      const workerOnline = await this.isWorkerOnline(workerUrl);

      let rawNotes: RawTranscribedNote[] = [];
      let sampleRate = 44100;
      let durationSeconds = song.duration || 4;
      let backend = "server-dsp-fallback";
      let device = "cpu";
      let modelUsed = "basic-pitch-dsp-fallback";
      let executionMode: ProcessingExecutionMode = "local-dsp-fallback";

      if (workerOnline) {
        executionMode = "ml-worker";
        this.updateJob(jobId, {
          progress: 14,
          stage: "Submitting guitar audio to local ML worker (Spotify Basic Pitch)",
          executionMode,
        });

        const baseUrl = workerUrl.replace(/\/$/, "");
        const form = new FormData();
        const mime = getMimeTypeForAudioPath(audioPath);
        const filename = audioPath.split("/").pop() || "guitar.wav";
        const copy = new Uint8Array(audioAsset.data.byteLength);
        copy.set(audioAsset.data);
        form.append("file", new Blob([copy], { type: mime }), filename);
        form.append("onset_threshold", String(settings.onsetThreshold));
        form.append("frame_threshold", String(settings.frameThreshold));
        form.append("min_note_duration_ms", String(settings.minNoteDurationMs));
        form.append("min_frequency_hz", String(settings.minFrequencyHz));
        form.append("max_frequency_hz", String(settings.maxFrequencyHz));
        form.append("melodia_trick", String(settings.melodiaTrick));

        const submitRes = await fetch(`${baseUrl}/jobs/transcribe`, {
          method: "POST",
          body: form,
        });
        if (!submitRes.ok) {
          throw new Error(
            `ML worker rejected transcription job (${submitRes.status})`,
          );
        }

        let remoteState = (await submitRes.json()) as RemoteWorkerJobResponse;
        const remoteJobId = remoteState.job_id;
        const startedAt = Date.now();

        while (Date.now() - startedAt < 5 * 60 * 1000) {
          const pollRes = await fetch(`${baseUrl}/jobs/${remoteJobId}`, {
            cache: "no-store",
          });
          if (!pollRes.ok) {
            throw new Error(
              `Failed to poll ML worker transcription job (${pollRes.status})`,
            );
          }
          remoteState = (await pollRes.json()) as RemoteWorkerJobResponse;
          this.updateJob(jobId, {
            progress: Math.min(82, Math.max(18, Math.round(remoteState.progress * 0.8))),
            stage: remoteState.stage || "Transcribing guitar notes on ML worker",
            backend: remoteState.backend ?? null,
            device: remoteState.device ?? null,
          });
          if (remoteState.status === "completed") break;
          if (remoteState.status === "failed") {
            throw new Error(remoteState.error || "ML worker transcription failed");
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }

        if (remoteState.status !== "completed" || !remoteState.result) {
          throw new Error("ML worker transcription job timed out");
        }

        rawNotes = (remoteState.result.notes ?? []) as RawTranscribedNote[];
        sampleRate = Number(remoteState.result.sample_rate ?? 44100);
        durationSeconds = Number(
          remoteState.result.duration_seconds ?? song.duration ?? 4,
        );
        backend = String(
          remoteState.backend || remoteState.result.backend || "basic_pitch",
        );
        device = String(remoteState.device || "cpu");
        modelUsed = String(remoteState.result.model || `ml-worker:${backend}`);
      } else {
        this.updateJob(jobId, {
          progress: 24,
          stage: "ML worker offline — running server-side DSP transcription fallback",
          executionMode: "local-dsp-fallback",
          backend: "server-dsp-fallback",
          device: "cpu",
        });

        let decoded;
        try {
          decoded = decodeWavPcm(audioAsset.data);
        } catch {
          throw new Error(
            "Local ML worker is offline and this audio asset is not PCM WAV. Use the browser Basic Pitch Web Worker or start ml-worker/start.sh.",
          );
        }

        const ch0 = decoded.channels[0] ?? new Float32Array(0);
        let mono = ch0;
        if (decoded.channels.length > 1) {
          mono = new Float32Array(ch0.length);
          const scale = 1 / decoded.channels.length;
          for (const ch of decoded.channels) {
            for (let i = 0; i < mono.length; i += 1) {
              mono[i] = (mono[i] ?? 0) + (ch[i] ?? 0) * scale;
            }
          }
        }

        sampleRate = decoded.sampleRate;
        durationSeconds = mono.length / Math.max(1, sampleRate);
        rawNotes = transcribeAudioDspFallback(mono, sampleRate, settings);
      }

      this.updateJob(jobId, {
        progress: 86,
        stage: "Solving optimal string/fret playability, sections & practice cues",
      });

      const songTempoMap =
        (song.tempo_map_id
          ? repository.tempoMaps.getById(song.tempo_map_id)
          : null) ??
        repository.tempoMaps.listBySong(songId)[0] ??
        null;

      const sourceLabel =
        audioSourceUsed === "guitar_stem"
          ? "Guitar Stem"
          : audioSourceUsed === "attempt"
            ? "Dry-DI Take"
            : "Local Transcription";

      const generated = generateLocalLesson({
        id: `lesson-local-${crypto.randomUUID().slice(0, 8)}`,
        songId: song.id,
        title: options.title?.trim() || `${song.title} — ${sourceLabel}`,
        rawNotes,
        songTempoMap,
        durationSeconds,
        tuning: options.tuning,
        capo: options.capo,
        modelUsed,
        quantizeSubdivision: settings.quantizeSubdivision,
        quantizeStrength: settings.quantizeStrength,
      });

      this.updateJob(jobId, {
        progress: 94,
        stage: "Saving playable Lesson & Tab to SQLite",
      });

      const saved = saveLessonRecord(ctx, generated.lesson, createEditHistory());

      this.updateJob(jobId, {
        status: "completed",
        progress: 100,
        stage: `Lesson ready (${generated.summary.noteCount} notes · ${generated.summary.sectionCount} sections)`,
        backend,
        device,
        executionMode,
        result: {
          lesson: saved.lesson,
          summary: generated.summary,
          rawNotesCount: rawNotes.length,
          audioSourceUsed,
          sampleRate,
        },
      });
    } catch (err) {
      this.updateJob(jobId, {
        status: "failed",
        stage: "Local transcription failed",
        error: err instanceof Error ? err.message : "Unknown transcription error",
      });
    }
  }
}

const globalForJobs = globalThis as typeof globalThis & {
  __guitarHomeProcessingJobs?: ProcessingJobManager;
};

export function getProcessingJobManager(): ProcessingJobManager {
  if (!globalForJobs.__guitarHomeProcessingJobs) {
    globalForJobs.__guitarHomeProcessingJobs = new ProcessingJobManager();
  }
  return globalForJobs.__guitarHomeProcessingJobs;
}
