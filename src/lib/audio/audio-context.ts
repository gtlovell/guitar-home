"use client";

import { decodeWavPcm } from "@/core";

export interface BrowserAudioDiagnostics {
  supported: boolean;
  state: AudioContextState | "unsupported";
  sampleRate: number;
  baseLatencyMs: number;
  outputLatencyMs: number;
  totalBrowserLatencyMs: number;
  latencyHint: AudioContextLatencyCategory;
}

let sharedAudioContext: AudioContext | null = null;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

export function getStudioAudioContext(): AudioContext | null {
  if (sharedAudioContext && sharedAudioContext.state !== "closed") {
    return sharedAudioContext;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;

  sharedAudioContext = new Ctor({ latencyHint: "interactive" });
  return sharedAudioContext;
}

export async function ensureStudioAudioContextRunning(): Promise<AudioContext | null> {
  const ctx = getStudioAudioContext();
  if (!ctx) return null;
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      // May fail without user gesture; caller handles gracefully
    }
  }
  return ctx;
}

export function getBrowserAudioDiagnostics(): BrowserAudioDiagnostics {
  const ctx = sharedAudioContext ?? getStudioAudioContext();
  if (!ctx) {
    return {
      supported: false,
      state: "unsupported",
      sampleRate: 48000,
      baseLatencyMs: 0,
      outputLatencyMs: 0,
      totalBrowserLatencyMs: 0,
      latencyHint: "interactive",
    };
  }

  const baseLatencySec =
    typeof ctx.baseLatency === "number" && Number.isFinite(ctx.baseLatency)
      ? Math.max(0, ctx.baseLatency)
      : 0;
  const outputLatencySec =
    typeof ctx.outputLatency === "number" && Number.isFinite(ctx.outputLatency)
      ? Math.max(0, ctx.outputLatency)
      : 0;

  const baseLatencyMs = Number((baseLatencySec * 1000).toFixed(2));
  const outputLatencyMs = Number((outputLatencySec * 1000).toFixed(2));

  return {
    supported: true,
    state: ctx.state,
    sampleRate: ctx.sampleRate,
    baseLatencyMs,
    outputLatencyMs,
    totalBrowserLatencyMs: Number((baseLatencyMs + outputLatencyMs).toFixed(2)),
    latencyHint: "interactive",
  };
}

/**
 * Decodes an ArrayBuffer of WAV/MP3/FLAC/M4A into an AudioBuffer via Web Audio,
 * with a pure-TS WAV fallback if decodeAudioData is unavailable or rejects a PCM file.
 */
export async function decodeAudioArrayBuffer(
  arrayBuffer: ArrayBuffer,
): Promise<AudioBuffer> {
  const ctx = getStudioAudioContext();
  if (!ctx) {
    throw new Error("Web Audio API is unavailable in this browser");
  }

  // Copy buffer because decodeAudioData detaches the ArrayBuffer
  const copy = arrayBuffer.slice(0);
  try {
    return await ctx.decodeAudioData(copy);
  } catch (decodeErr) {
    // Attempt pure-TS WAV decoder fallback
    try {
      const wav = decodeWavPcm(new Uint8Array(arrayBuffer));
      const frameCount = wav.channels[0]?.length ?? 0;
      const audioBuffer = ctx.createBuffer(
        wav.channels.length,
        Math.max(1, frameCount),
        wav.sampleRate,
      );
      for (let ch = 0; ch < wav.channels.length; ch += 1) {
        const channelData = wav.channels[ch];
        if (channelData) {
          audioBuffer.copyToChannel(new Float32Array(channelData), ch);
        }
      }
      return audioBuffer;
    } catch {
      throw decodeErr;
    }
  }
}
