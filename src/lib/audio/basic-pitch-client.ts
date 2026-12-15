"use client";

import {
  normalizeTranscriptionSettings,
  transcribeAudioDspFallback,
  type RawTranscribedNote,
  type TranscriptionBackend,
  type TranscriptionSettings,
} from "@/core";
import type {
  BasicPitchWorkerMessage,
  BasicPitchWorkerRequest,
} from "./workers/basic-pitch.worker";

const BASIC_PITCH_WORKER_URL = "/workers/basic-pitch.worker.js";
const BASIC_PITCH_MODEL_PATH = "/models/basic-pitch/model.json";

export interface BrowserTranscriptionOutput {
  notes: RawTranscribedNote[];
  backend: TranscriptionBackend;
  model: string;
  elapsedMs: number;
  executedIn: "web-worker" | "main-thread";
}

export interface BrowserTranscriptionOptions {
  settings?: Partial<TranscriptionSettings>;
  onProgress?: (progress: number, stage: string) => void;
}

interface PendingJob {
  resolve: (output: BrowserTranscriptionOutput) => void;
  reject: (err: unknown) => void;
  onProgress?: (progress: number, stage: string) => void;
}

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pendingJobs = new Map<number, PendingJob>();

function getOrCreateWorker(): Worker | null {
  if (typeof window === "undefined" || typeof Worker === "undefined") {
    return null;
  }
  if (!sharedWorker) {
    sharedWorker = new Worker(BASIC_PITCH_WORKER_URL);
    sharedWorker.onmessage = (event: MessageEvent<BasicPitchWorkerMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg.id !== "number") return;
      const entry = pendingJobs.get(msg.id);
      if (!entry) return;

      if (msg.type === "progress") {
        entry.onProgress?.(msg.progress, msg.stage);
        return;
      }

      pendingJobs.delete(msg.id);
      if (msg.ok && msg.notes) {
        entry.resolve({
          notes: msg.notes,
          backend: msg.backend ?? "browser-basic-pitch-worker",
          model: msg.model ?? "@spotify/basic-pitch (Web Worker)",
          elapsedMs: msg.elapsedMs ?? 0,
          executedIn: "web-worker",
        });
      } else {
        entry.reject(new Error(msg.error ?? "Basic Pitch Web Worker failed"));
      }
    };

    sharedWorker.onerror = (err) => {
      for (const [, entry] of pendingJobs) {
        entry.reject(new Error(err.message || "Basic Pitch Web Worker error"));
      }
      pendingJobs.clear();
      sharedWorker?.terminate();
      sharedWorker = null;
    };
  }
  return sharedWorker;
}

/**
 * Downmixes a multi-channel Web Audio `AudioBuffer` into a mono `Float32Array`.
 */
export function audioBufferToMonoFloat32(buffer: AudioBuffer): Float32Array {
  if (buffer.numberOfChannels <= 1) {
    const out = new Float32Array(buffer.length);
    out.set(buffer.getChannelData(0));
    return out;
  }
  const length = buffer.length;
  const out = new Float32Array(length);
  const scale = 1 / buffer.numberOfChannels;
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    const channelData = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      out[i] = (out[i] ?? 0) + (channelData[i] ?? 0) * scale;
    }
  }
  return out;
}

/**
 * Transcribes mono guitar PCM audio in a dedicated Web Worker using `@spotify/basic-pitch`
 * (keeping the main UI thread completely responsive while the Python ML worker is offline).
 */
export async function transcribeGuitarInBrowserWorker(
  monoSamples: Float32Array,
  sampleRate: number,
  options: BrowserTranscriptionOptions = {},
): Promise<BrowserTranscriptionOutput> {
  const settings = normalizeTranscriptionSettings(options.settings);
  const worker = getOrCreateWorker();

  if (!worker) {
    const t0 = performance.now();
    options.onProgress?.(40, "Running local DSP guitar transcription");
    const notes = transcribeAudioDspFallback(monoSamples, sampleRate, settings);
    options.onProgress?.(100, "Transcription complete");
    return {
      notes,
      backend: "browser-dsp-worker-fallback",
      model: "dsp-fallback (main-thread)",
      elapsedMs: Number((performance.now() - t0).toFixed(1)),
      executedIn: "main-thread",
    };
  }

  const copy = new Float32Array(monoSamples.length);
  copy.set(monoSamples);
  const modelUrl =
    typeof window !== "undefined"
      ? new URL(BASIC_PITCH_MODEL_PATH, window.location.origin).href
      : BASIC_PITCH_MODEL_PATH;

  const id = nextRequestId;
  nextRequestId += 1;

  return new Promise<BrowserTranscriptionOutput>((resolve, reject) => {
    pendingJobs.set(id, {
      resolve,
      reject,
      onProgress: options.onProgress,
    });
    const req: BasicPitchWorkerRequest = {
      id,
      samples: copy,
      sampleRate,
      modelUrl,
      settings,
    };
    worker.postMessage(req, [copy.buffer]);
  });
}

export function disposeBasicPitchWorker(): void {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  pendingJobs.clear();
}
