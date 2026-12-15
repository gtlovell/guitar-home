"use client";

import {
  analyzeDiTake,
  type TakeAnalysisOptions,
  type TakeAnalysisResult,
} from "@/core";
import type {
  TakeAnalyzerWorkerRequest,
  TakeAnalyzerWorkerResponse,
} from "./workers/take-analyzer.worker";

const TAKE_ANALYZER_WORKER_URL = "/workers/take-analyzer.worker.js";

export interface WorkerTakeAnalysisOutput {
  result: TakeAnalysisResult;
  elapsedMs: number;
  executedIn: "web-worker" | "main-thread";
}

let sharedWorker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<
  number,
  {
    resolve: (value: WorkerTakeAnalysisOutput) => void;
    reject: (reason?: unknown) => void;
  }
>();

function getOrCreateWorker(): Worker | null {
  if (typeof window === "undefined" || typeof Worker === "undefined") {
    return null;
  }
  if (!sharedWorker) {
    sharedWorker = new Worker(TAKE_ANALYZER_WORKER_URL);
    sharedWorker.onmessage = (event: MessageEvent<TakeAnalyzerWorkerResponse>) => {
      const msg = event.data;
      if (!msg || typeof msg.id !== "number") return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok && msg.result) {
        entry.resolve({
          result: msg.result,
          elapsedMs: msg.elapsedMs ?? 0,
          executedIn: "web-worker",
        });
      } else {
        entry.reject(new Error(msg.error ?? "Worker analysis failed"));
      }
    };
    sharedWorker.onerror = (err) => {
      for (const [, entry] of pending) {
        entry.reject(new Error(err.message || "Take analyzer worker error"));
      }
      pending.clear();
      sharedWorker?.terminate();
      sharedWorker = null;
    };
  }
  return sharedWorker;
}

/**
 * Analyzes a dry-DI mono recording in a dedicated Web Worker (transferring a copy
 * of the PCM Float32Array so the caller's buffer remains intact and UI stays at 60 fps).
 */
export async function analyzeDiTakeInWorker(
  samples: Float32Array,
  options: Omit<TakeAnalysisOptions, "contourExtractor">,
): Promise<WorkerTakeAnalysisOutput> {
  const worker = getOrCreateWorker();
  if (!worker) {
    const t0 = performance.now();
    const result = analyzeDiTake(samples, options);
    const elapsedMs = Number((performance.now() - t0).toFixed(1));
    return { result, elapsedMs, executedIn: "main-thread" };
  }

  const copy = new Float32Array(samples.length);
  copy.set(samples);

  const id = nextRequestId;
  nextRequestId += 1;

  return new Promise<WorkerTakeAnalysisOutput>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    const req: TakeAnalyzerWorkerRequest = {
      id,
      samples: copy,
      options,
    };
    worker.postMessage(req, [copy.buffer]);
  });
}

export function disposeTakeAnalyzerWorker(): void {
  if (sharedWorker) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  pending.clear();
}
