/**
 * Dedicated Web Worker running Spotify Basic Pitch (`@spotify/basic-pitch` + TFJS)
 * off the main UI thread so local browser fallback guitar transcription never drops frames.
 *
 * Bundled by `scripts/build-worklets.mjs` into `public/workers/basic-pitch.worker.js`,
 * using locally synced model weights at `/models/basic-pitch/model.json` (COOP/COEP safe).
 */

import * as tf from "@tensorflow/tfjs";
import {
  BasicPitch,
  addPitchBendsToNoteEvents,
  noteFramesToTime,
  outputToNotesPoly,
} from "@spotify/basic-pitch";
import {
  analyzePitchBendContour,
  normalizeTranscriptionSettings,
  resampleMonoPcm,
  transcribeAudioDspFallback,
  type RawTranscribedNote,
  type TranscriptionBackend,
  type TranscriptionSettings,
} from "../../../core/transcription";

const BASIC_PITCH_SAMPLE_RATE = 22050;
const BASIC_PITCH_FPS = Math.floor(BASIC_PITCH_SAMPLE_RATE / 256); // 86 fps

export interface BasicPitchWorkerRequest {
  id: number;
  samples: Float32Array;
  sampleRate: number;
  modelUrl: string;
  settings?: Partial<TranscriptionSettings>;
}

export interface BasicPitchWorkerProgressMessage {
  id: number;
  type: "progress";
  progress: number;
  stage: string;
}

export interface BasicPitchWorkerResultMessage {
  id: number;
  type: "result";
  ok: boolean;
  notes?: RawTranscribedNote[];
  backend?: TranscriptionBackend;
  model?: string;
  elapsedMs?: number;
  error?: string;
}

export type BasicPitchWorkerMessage =
  | BasicPitchWorkerProgressMessage
  | BasicPitchWorkerResultMessage;

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<BasicPitchWorkerRequest>) => void) | null;
  postMessage: (message: BasicPitchWorkerMessage) => void;
};

let cachedModelUrl: string | null = null;
let cachedBasicPitch: BasicPitch | null = null;
let tfBackendInitialized = false;

async function ensureTfBackend(): Promise<void> {
  if (tfBackendInitialized) return;
  try {
    await tf.setBackend("cpu");
  } catch {
    // Use whatever backend TFJS registers by default
  }
  await tf.ready();
  tfBackendInitialized = true;
}

function getBasicPitchModel(modelUrl: string): BasicPitch {
  if (!cachedBasicPitch || cachedModelUrl !== modelUrl) {
    cachedModelUrl = modelUrl;
    cachedBasicPitch = new BasicPitch(modelUrl);
  }
  return cachedBasicPitch;
}

async function runBasicPitchNeural(
  monoSamples: Float32Array,
  sampleRate: number,
  modelUrl: string,
  settings: TranscriptionSettings,
  onProgress: (pct: number, stage: string) => void,
): Promise<RawTranscribedNote[]> {
  onProgress(10, "Resampling guitar audio to 22.05 kHz for Spotify Basic Pitch");
  const resampled = resampleMonoPcm(
    monoSamples,
    sampleRate,
    BASIC_PITCH_SAMPLE_RATE,
  );

  // Guard against completely silent clips
  let peak = 0;
  for (let i = 0; i < resampled.length; i += 1) {
    const abs = Math.abs(resampled[i] ?? 0);
    if (abs > peak) peak = abs;
  }
  if (peak < 1e-4) {
    return [];
  }

  onProgress(18, "Loading local Spotify Basic Pitch model (off main thread)");
  await ensureTfBackend();
  const basicPitch = getBasicPitchModel(modelUrl);

  const frames: number[][] = [];
  const onsets: number[][] = [];
  const contours: number[][] = [];

  await basicPitch.evaluateModel(
    resampled,
    (f: number[][], o: number[][], c: number[][]) => {
      frames.push(...f);
      onsets.push(...o);
      contours.push(...c);
    },
    (pct: number) => {
      const mapped = 22 + Math.round(Math.max(0, Math.min(1, pct)) * 58);
      onProgress(mapped, "Running Spotify Basic Pitch neural inference");
    },
  );

  if (frames.length === 0 || onsets.length === 0) {
    return [];
  }

  // Verify frames contain activation energy above zero so Basic Pitch's getInferredOnsets never divides by 0
  let maxFrameVal = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const row = frames[i]!;
    for (let j = 0; j < row.length; j += 1) {
      if ((row[j] ?? 0) > maxFrameVal) maxFrameVal = row[j]!;
    }
  }
  if (maxFrameVal < settings.frameThreshold * 0.4) {
    return [];
  }

  onProgress(86, "Decoding polyphonic notes and pitch-bend contours");
  const minNoteLenFrames = Math.max(
    2,
    Math.round((settings.minNoteDurationMs / 1000) * BASIC_PITCH_FPS),
  );

  const polyNotes = outputToNotesPoly(
    frames,
    onsets,
    settings.onsetThreshold,
    settings.frameThreshold,
    minNoteLenFrames,
    true,
    settings.maxFrequencyHz,
    settings.minFrequencyHz,
    settings.melodiaTrick,
    11,
  );

  const withBends = addPitchBendsToNoteEvents(contours, polyNotes);
  const timedNotes = noteFramesToTime(withBends);

  const minDurSec = settings.minNoteDurationMs / 1000;
  const results: RawTranscribedNote[] = [];

  for (const n of timedNotes) {
    const startTimeSec = Math.max(0, n.startTimeSeconds);
    const durationSec = Math.max(0, n.durationSeconds);
    if (durationSec < minDurSec) continue;

    const endTimeSec = startTimeSec + durationSec;
    const midiPitch = Math.max(0, Math.min(127, Math.round(n.pitchMidi)));
    const amp = Math.max(0, Math.min(1, Number.isFinite(n.amplitude) ? n.amplitude : 0.6));
    const confidence = Number(Math.max(0.2, Math.min(0.99, 0.35 + amp * 0.63)).toFixed(3));

    // Basic Pitch pitchBends are expressed in 1/3-semitone contour bins
    const rawBendsSt = Array.isArray(n.pitchBends)
      ? n.pitchBends.map((bin) => Number((bin / 3).toFixed(3)))
      : [];
    const summary = analyzePitchBendContour(rawBendsSt, durationSec);

    results.push({
      startTimeSec: Number(startTimeSec.toFixed(4)),
      endTimeSec: Number(endTimeSec.toFixed(4)),
      durationSec: Number(durationSec.toFixed(4)),
      midiPitch,
      confidence,
      amplitude: Number(amp.toFixed(3)),
      ...(rawBendsSt.length > 0 ? { pitchBendSemitones: rawBendsSt } : {}),
      ...(summary.pitchBendContour.length > 0
        ? { pitchBendContour: summary.pitchBendContour }
        : {}),
      ...(summary.detectedBendSemitones !== undefined
        ? { detectedBendSemitones: summary.detectedBendSemitones }
        : {}),
      hasVibrato: summary.hasVibrato,
    });
  }

  results.sort((a, b) =>
    Math.abs(a.startTimeSec - b.startTimeSec) > 1e-4
      ? a.startTimeSec - b.startTimeSec
      : a.midiPitch - b.midiPitch,
  );
  return results;
}

workerScope.onmessage = async (event: MessageEvent<BasicPitchWorkerRequest>) => {
  const req = event.data;
  if (!req || typeof req.id !== "number") return;

  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const settings = normalizeTranscriptionSettings(req.settings);

  const report = (progress: number, stage: string) => {
    workerScope.postMessage({
      id: req.id,
      type: "progress",
      progress,
      stage,
    });
  };

  try {
    let notes: RawTranscribedNote[] = [];
    let backend: TranscriptionBackend = "browser-basic-pitch-worker";
    let model = "@spotify/basic-pitch (Web Worker)";

    try {
      notes = await runBasicPitchNeural(
        req.samples,
        req.sampleRate,
        req.modelUrl,
        settings,
        report,
      );
    } catch {
      // Fall back cleanly inside the same off-thread worker if TFJS cannot run
      notes = [];
    }

    if (notes.length === 0) {
      report(88, "Refining guitar notes with off-thread DSP contour fallback");
      const dspNotes = transcribeAudioDspFallback(
        req.samples,
        req.sampleRate,
        settings,
      );
      if (dspNotes.length > 0) {
        notes = dspNotes;
        backend = "browser-dsp-worker-fallback";
        model = "@spotify/basic-pitch + DSP fallback (Web Worker)";
      }
    }

    report(100, "Browser guitar transcription complete");
    const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
    workerScope.postMessage({
      id: req.id,
      type: "result",
      ok: true,
      notes,
      backend,
      model,
      elapsedMs: Number((t1 - t0).toFixed(1)),
    });
  } catch (err) {
    workerScope.postMessage({
      id: req.id,
      type: "result",
      ok: false,
      error: err instanceof Error ? err.message : "Browser transcription failed",
    });
  }
};
