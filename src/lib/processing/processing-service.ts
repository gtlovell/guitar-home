"use client";

import type {
  LessonDocument,
  LocalLessonSummary,
  Stem,
  StemSeparationModel,
  TempoBeat,
  TempoMap,
  TempoMapBeatEdit,
  TranscriptionAudioSource,
  TranscriptionSettings,
} from "@/core";

export type ProcessingJobKind = "stems" | "beats" | "transcribe";
export type ProcessingJobStatus = "queued" | "running" | "completed" | "failed";
export type ProcessingExecutionMode = "ml-worker" | "local-dsp-fallback";

export interface ProcessingJobSnapshot {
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

export interface TranscribeSubmissionRequest {
  source?: TranscriptionAudioSource;
  attemptId?: string | null;
  title?: string;
  tuning?: number[];
  capo?: number;
  settings?: Partial<TranscriptionSettings>;
  preferBrowserWorker?: boolean;
}

export type TranscribeSubmissionResponse =
  | {
      mode: "browser-fallback";
      audioUrl: string;
      audioSourceUsed: TranscriptionAudioSource;
      songTitle: string;
      songDuration: number;
      tempoMap: TempoMap | null;
      settings: TranscriptionSettings;
    }
  | {
      mode: "ml-worker" | "server-fallback";
      audioSourceUsed: TranscriptionAudioSource;
      job: ProcessingJobSnapshot;
    };

export interface TempoMapOverrideRequest {
  bpmOverride?: number;
  timeSignature?: string;
  downbeatOffsetSeconds?: number;
  beatPhaseShift?: number;
  halfDoubleFactor?: 0.5 | 1 | 2;
  beatEdit?: TempoMapBeatEdit;
  editedBeats?: TempoBeat[];
}

/**
 * Clean HTTP ProcessingService contract decoupling UI components from local vs.
 * remote/cloud ML worker execution.
 */
export interface ProcessingService {
  submitStemSeparation(
    songId: string,
    model: StemSeparationModel,
  ): Promise<ProcessingJobSnapshot>;
  submitBeatTracking(songId: string): Promise<ProcessingJobSnapshot>;
  submitLocalTranscription(
    songId: string,
    request?: TranscribeSubmissionRequest,
  ): Promise<TranscribeSubmissionResponse>;
  getJobStatus(jobId: string): Promise<ProcessingJobSnapshot>;
  waitForJob(
    jobId: string,
    onProgress?: (snapshot: ProcessingJobSnapshot) => void,
  ): Promise<ProcessingJobSnapshot>;
  listStems(songId: string): Promise<Stem[]>;
  deleteStems(songId: string): Promise<void>;
  getStemAudioUrl(songId: string, stemId: string): string;
  getTempoMap(songId: string): Promise<TempoMap | null>;
  updateTempoMapOverride(
    songId: string,
    override: TempoMapOverrideRequest,
  ): Promise<TempoMap>;
}

export class HttpProcessingService implements ProcessingService {
  public constructor(private readonly basePath = "/api") {}

  public async submitStemSeparation(
    songId: string,
    model: StemSeparationModel,
  ): Promise<ProcessingJobSnapshot> {
    const res = await fetch(`${this.basePath}/songs/${songId}/stems`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || "Failed to start stem separation job");
    }
    const data = (await res.json()) as { job: ProcessingJobSnapshot };
    return data.job;
  }

  public async submitBeatTracking(songId: string): Promise<ProcessingJobSnapshot> {
    const res = await fetch(`${this.basePath}/songs/${songId}/tempo-map`, {
      method: "POST",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || "Failed to start beat tracking job");
    }
    const data = (await res.json()) as { job: ProcessingJobSnapshot };
    return data.job;
  }

  public async submitLocalTranscription(
    songId: string,
    request: TranscribeSubmissionRequest = {},
  ): Promise<TranscribeSubmissionResponse> {
    const res = await fetch(`${this.basePath}/songs/${songId}/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || "Failed to start local guitar transcription");
    }
    return (await res.json()) as TranscribeSubmissionResponse;
  }

  public async getJobStatus(jobId: string): Promise<ProcessingJobSnapshot> {
    const res = await fetch(`${this.basePath}/jobs/${jobId}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error("Could not fetch processing job status");
    }
    const data = (await res.json()) as { job: ProcessingJobSnapshot };
    return data.job;
  }

  public async waitForJob(
    jobId: string,
    onProgress?: (snapshot: ProcessingJobSnapshot) => void,
  ): Promise<ProcessingJobSnapshot> {
    // Prefer Server-Sent Events (SSE) for real-time progress; fall back to polling if SSE closes early
    if (typeof window !== "undefined" && typeof EventSource !== "undefined") {
      try {
        const sseResult = await new Promise<ProcessingJobSnapshot>(
          (resolve, reject) => {
            const source = new EventSource(
              `${this.basePath}/jobs/${jobId}/events`,
            );
            let settled = false;

            const finish = (fn: () => void) => {
              if (settled) return;
              settled = true;
              source.close();
              fn();
            };

            source.onmessage = (event) => {
              try {
                const snapshot = JSON.parse(event.data) as ProcessingJobSnapshot;
                onProgress?.(snapshot);
                if (snapshot.status === "completed") {
                  finish(() => resolve(snapshot));
                } else if (snapshot.status === "failed") {
                  finish(() =>
                    reject(new Error(snapshot.error || "Processing job failed")),
                  );
                }
              } catch {
                // Ignore malformed SSE frame
              }
            };

            source.onerror = () => {
              finish(() => reject(new Error("__SSE_FALLBACK__")));
            };
          },
        );
        return sseResult;
      } catch (err) {
        if (!(err instanceof Error) || err.message !== "__SSE_FALLBACK__") {
          throw err;
        }
      }
    }

    // Polling fallback
    while (true) {
      const snapshot = await this.getJobStatus(jobId);
      onProgress?.(snapshot);
      if (snapshot.status === "completed") return snapshot;
      if (snapshot.status === "failed") {
        throw new Error(snapshot.error || "Processing job failed");
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  public async listStems(songId: string): Promise<Stem[]> {
    const res = await fetch(`${this.basePath}/songs/${songId}/stems`, {
      cache: "no-store",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { stems: Stem[] };
    return data.stems;
  }

  public async deleteStems(songId: string): Promise<void> {
    const res = await fetch(`${this.basePath}/songs/${songId}/stems`, {
      method: "DELETE",
    });
    if (!res.ok) {
      throw new Error("Could not delete separated stems");
    }
  }

  public getStemAudioUrl(songId: string, stemId: string): string {
    return `${this.basePath}/songs/${songId}/stems/${stemId}/audio`;
  }

  public async getTempoMap(songId: string): Promise<TempoMap | null> {
    const res = await fetch(`${this.basePath}/songs/${songId}/tempo-map`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { tempoMap: TempoMap | null };
    return data.tempoMap;
  }

  public async updateTempoMapOverride(
    songId: string,
    override: TempoMapOverrideRequest,
  ): Promise<TempoMap> {
    const res = await fetch(`${this.basePath}/songs/${songId}/tempo-map`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(override),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error || "Could not update TempoMap override");
    }
    const data = (await res.json()) as { tempoMap: TempoMap };
    return data.tempoMap;
  }
}

let processingServiceSingleton: ProcessingService | null = null;

export function getProcessingService(): ProcessingService {
  if (!processingServiceSingleton) {
    processingServiceSingleton = new HttpProcessingService();
  }
  return processingServiceSingleton;
}
