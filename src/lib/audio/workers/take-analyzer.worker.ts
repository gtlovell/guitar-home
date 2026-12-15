/**
 * Web Worker running pure-TS offline dry-DI take analysis off the main UI thread
 * so analyzing a 60-second guitar take never drops animation frames.
 *
 * Bundled by `scripts/build-worklets.mjs` into `public/workers/take-analyzer.worker.js`.
 */

import {
  analyzeDiTake,
  type TakeAnalysisOptions,
  type TakeAnalysisResult,
} from "../../../core/analysis";

export interface TakeAnalyzerWorkerRequest {
  id: number;
  samples: Float32Array;
  options: Omit<TakeAnalysisOptions, "contourExtractor">;
}

export interface TakeAnalyzerWorkerResponse {
  id: number;
  ok: boolean;
  result?: TakeAnalysisResult;
  elapsedMs?: number;
  error?: string;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<TakeAnalyzerWorkerRequest>) => void) | null;
  postMessage: (message: TakeAnalyzerWorkerResponse) => void;
};

workerScope.onmessage = (event: MessageEvent<TakeAnalyzerWorkerRequest>) => {
  const req = event.data;
  if (!req || typeof req.id !== "number") return;

  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  try {
    const result = analyzeDiTake(req.samples, req.options);
    const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
    workerScope.postMessage({
      id: req.id,
      ok: true,
      result,
      elapsedMs: Number((t1 - t0).toFixed(1)),
    });
  } catch (err) {
    workerScope.postMessage({
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : "Offline take analysis failed",
    });
  }
};
