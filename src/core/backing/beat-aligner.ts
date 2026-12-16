/**
 * Pure TypeScript Riff-Backing Beat Alignment, Pitch-Preserved Micro Time-Stretch,
 * 16-Bar Loop Locking & Multi-Track Jam Mixdown Engine (M11: LOV-284).
 *
 * Zero React, Next.js, DOM, or Node dependencies.
 */

import { detectTempoMapFromPcm } from "../audio/tempo-map";
import type {
  JamChannelId,
  JamMixStateMap,
  RiffAnalysisResult,
  RiffBackingAlignmentReport,
} from "./types";

export interface SeparatedBackingStemInput {
  drums: Float32Array[];
  bass: Float32Array[];
  keys?: Float32Array[];
  sampleRate: number;
}

export interface AlignBackingOptions {
  /** Number of bars for the aligned jam loop (e.g. 4, 8, or 16). */
  loopBars?: number;
  /** Initial user fine nudge in milliseconds (-500..+500). */
  nudgeMs?: number;
  /** Optional known source backing BPM (skips noisy BPM re-estimation if exact). */
  knownBackingBpm?: number;
  /** Names of stripped stems (e.g. ["guitar", "vocals"]) for alignment telemetry. */
  strippedStems?: string[];
}

export interface AlignedBackingOutput {
  riff: [Float32Array, Float32Array];
  drums: [Float32Array, Float32Array];
  bass: [Float32Array, Float32Array];
  keys: [Float32Array, Float32Array];
  sampleRate: number;
  frameCount: number;
  report: RiffBackingAlignmentReport;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function toStereoChannels(channels: readonly Float32Array[]): [Float32Array, Float32Array] {
  const ch0 = channels[0] ?? new Float32Array(0);
  const ch1 = channels[1] ?? ch0;
  return [new Float32Array(ch0), new Float32Array(ch1)];
}

export function mixChannelsToMono(channels: readonly Float32Array[]): Float32Array {
  const ch0 = channels[0];
  if (!ch0) return new Float32Array(0);
  if (channels.length === 1) return new Float32Array(ch0);
  const out = new Float32Array(ch0.length);
  const scale = 1 / channels.length;
  for (const ch of channels) {
    const len = Math.min(out.length, ch.length);
    for (let i = 0; i < len; i += 1) {
      out[i] = (out[i] ?? 0) + (ch[i] ?? 0) * scale;
    }
  }
  return out;
}

/**
 * Simple linear resampler to normalize sample rates when uploaded backing differs from riff SR.
 */
export function resampleChannels(
  channels: readonly Float32Array[],
  fromSampleRate: number,
  toSampleRate: number,
): Float32Array[] {
  if (
    fromSampleRate === toSampleRate ||
    fromSampleRate <= 0 ||
    toSampleRate <= 0
  ) {
    return channels.map((c) => new Float32Array(c));
  }
  const ratio = toSampleRate / fromSampleRate;
  return channels.map((src) => {
    const outLen = Math.max(1, Math.round(src.length * ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
      const pos = i / ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = src[idx] ?? 0;
      const b = src[Math.min(src.length - 1, idx + 1)] ?? a;
      out[i] = a + (b - a) * frac;
    }
    return out;
  });
}

/**
 * Pitch-preserving WSOLA (Waveform Similarity Overlap-Add) time-stretch for micro tempo locking.
 *
 * `durationScale > 1.0` slows audio down (longer duration);
 * `durationScale < 1.0` speeds audio up (shorter duration).
 * Preserves bass/keys pitch and stereo phase coherence by finding splice offsets on the mono sum.
 */
export function timeStretchPcmPreservingPitch(
  channels: readonly Float32Array[],
  sampleRate: number,
  durationScale: number,
): Float32Array[] {
  if (channels.length === 0 || !channels[0] || channels[0].length === 0) {
    return channels.map((c) => new Float32Array(c));
  }
  const safeScale = clamp(durationScale, 0.75, 1.35);
  if (Math.abs(safeScale - 1.0) <= 0.00025) {
    return channels.map((c) => new Float32Array(c));
  }

  const srcLen = channels[0].length;
  const targetLen = Math.max(1, Math.round(srcLen * safeScale));
  const mono = mixChannelsToMono(channels);

  // ~44 ms Hann window at 50% overlap + 15 ms search radius covers a full low-E bass period (~70 Hz)
  const winLen = Math.max(512, Math.round((sampleRate * 0.044) / 2) * 2);
  const synthHop = winLen >> 1;
  const searchRadius = Math.max(64, Math.round(sampleRate * 0.015));

  const hann = new Float32Array(winLen);
  for (let i = 0; i < winLen; i += 1) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (winLen - 1)));
  }

  const outputs = channels.map(() => new Float32Array(targetLen));
  const norm = new Float32Array(targetLen);

  let prevNaturalOffset = 0;

  for (let outPos = 0; outPos < targetLen; outPos += synthHop) {
    const idealInPos = Math.round(outPos / safeScale);
    let chosenInPos = clamp(idealInPos, 0, Math.max(0, srcLen - 1));

    // WSOLA similarity search against natural continuation of previous grain
    if (outPos > 0 && prevNaturalOffset + synthHop < srcLen) {
      const refStart = prevNaturalOffset;
      let bestDelta = 0;
      let bestCorr = -Infinity;

      const loDelta = Math.max(-searchRadius, -idealInPos);
      const hiDelta = Math.min(searchRadius, srcLen - winLen - idealInPos);

      for (let d = loDelta; d <= hiDelta; d += 1) {
        const candStart = idealInPos + d;
        let dot = 0;
        let eA = 0;
        let eB = 0;
        const cmpLen = Math.min(synthHop, srcLen - Math.max(refStart, candStart));
        for (let k = 0; k < cmpLen; k += 2) {
          const a = mono[refStart + k] ?? 0;
          const b = mono[candStart + k] ?? 0;
          dot += a * b;
          eA += a * a;
          eB += b * b;
        }
        const corr = dot / Math.sqrt(Math.max(1e-9, eA * eB));
        if (corr > bestCorr) {
          bestCorr = corr;
          bestDelta = d;
        }
      }
      chosenInPos = clamp(idealInPos + bestDelta, 0, Math.max(0, srcLen - 1));
    }

    for (let i = 0; i < winLen; i += 1) {
      const dst = outPos + i;
      if (dst >= targetLen) break;
      const w = hann[i] ?? 0;
      const srcIdx = chosenInPos + i;
      norm[dst] = (norm[dst] ?? 0) + w;
      if (srcIdx < srcLen) {
        for (let ch = 0; ch < channels.length; ch += 1) {
          const s = channels[ch]?.[srcIdx] ?? 0;
          outputs[ch]![dst] = (outputs[ch]![dst] ?? 0) + s * w;
        }
      }
    }

    prevNaturalOffset = chosenInPos + synthHop;
  }

  for (let i = 0; i < targetLen; i += 1) {
    const denom = norm[i] ?? 0;
    if (denom > 1e-6) {
      for (let ch = 0; ch < outputs.length; ch += 1) {
        outputs[ch]![i] = (outputs[ch]![i] ?? 0) / denom;
      }
    }
  }

  return outputs;
}

/**
 * Shifts PCM channels by `shiftSamples` (positive delays right, negative trims left).
 */
export function shiftPcmBySamples(
  channels: readonly Float32Array[],
  shiftSamples: number,
  targetLength?: number,
): Float32Array[] {
  const shift = Math.round(shiftSamples);
  return channels.map((src) => {
    const outLen = targetLength ?? src.length;
    const out = new Float32Array(outLen);
    if (shift >= 0) {
      const copyLen = Math.min(src.length, Math.max(0, outLen - shift));
      if (copyLen > 0) {
        out.set(src.subarray(0, copyLen), shift);
      }
    } else {
      const start = -shift;
      const copyLen = Math.min(Math.max(0, src.length - start), outLen);
      if (copyLen > 0) {
        out.set(src.subarray(start, start + copyLen), 0);
      }
    }
    return out;
  });
}

/**
 * Computes a high-resolution half-wave-rectified RMS onset envelope (~2.9 ms frames at 44.1 kHz).
 */
function computeOnsetEnvelope(
  mono: Float32Array,
  sampleRate: number,
): { env: Float32Array; hopSize: number; fps: number } {
  const hopSize = Math.max(64, Math.round(sampleRate * 0.0025)); // ~2.5 ms resolution
  const winSize = hopSize * 2;
  const numFrames = Math.max(1, Math.floor(mono.length / hopSize));
  const env = new Float32Array(numFrames);

  let prevEnergy = 0;
  let maxVal = 0;
  for (let f = 0; f < numFrames; f += 1) {
    const start = f * hopSize;
    let sum = 0;
    const end = Math.min(mono.length, start + winSize);
    for (let i = start; i < end; i += 1) {
      const s = mono[i] ?? 0;
      sum += s * s;
    }
    const energy = Math.log1p(120 * Math.sqrt(sum / Math.max(1, end - start)));
    const flux = Math.max(0, energy - prevEnergy);
    prevEnergy = energy;
    env[f] = flux;
    if (flux > maxVal) maxVal = flux;
  }

  if (maxVal > 1e-6) {
    for (let i = 0; i < numFrames; i += 1) {
      env[i] = (env[i] ?? 0) / maxVal;
    }
  }
  return { env, hopSize, fps: sampleRate / hopSize };
}

/**
 * Cross-correlates the backing drums+bass onset envelope against the riff onset envelope
 * (and synthetic target beat impulses) to find the exact bar-1 phase offset in ms.
 */
export function estimateOnsetCrossCorrelationOffsetMs(
  riffMono: Float32Array,
  backingMono: Float32Array,
  sampleRate: number,
  riffAnalysis: RiffAnalysisResult,
): { offsetMs: number; confidence: number } {
  const riffEnv = computeOnsetEnvelope(riffMono, sampleRate);
  const backEnv = computeOnsetEnvelope(backingMono, sampleRate);
  const fps = riffEnv.fps;

  // Build blended reference envelope: 70% attack-refined riff beat-grid impulses + 30% riff onsets
  // (keeps Beat 1 locked to the musical downbeat even on strummed chords or syncopated funk riffs)
  const refLen = Math.max(riffEnv.env.length, backEnv.env.length);
  const refEnv = new Float32Array(refLen);
  for (let i = 0; i < riffEnv.env.length; i += 1) {
    refEnv[i] = (riffEnv.env[i] ?? 0) * 0.3;
  }
  for (const beat of riffAnalysis.beats) {
    const center = Math.round(beat.time * fps);
    const weight = beat.beat === 1 ? 0.95 : 0.4;
    for (let d = -2; d <= 2; d += 1) {
      const idx = center + d;
      if (idx >= 0 && idx < refLen) {
        const w = weight * Math.exp(-0.5 * d * d);
        refEnv[idx] = (refEnv[idx] ?? 0) + w;
      }
    }
  }

  // Search lag up to +/- half a bar (capped at +/- 600 ms)
  const maxLagSec = Math.min(0.6, riffAnalysis.barDurationSec * 0.5);
  const maxLag = Math.max(4, Math.round(maxLagSec * fps));

  let bestLag = 0;
  let bestScore = -Infinity;
  let scoreSum = 0;
  let lagCount = 0;
  const scores = new Float64Array(maxLag * 2 + 1);

  for (let lag = -maxLag; lag <= maxLag; lag += 1) {
    // Positive lag means backing starts LATER than riff by `lag` frames -> shift backing left by `lag`
    let dot = 0;
    let eR = 0;
    let eB = 0;
    const startR = Math.max(0, -lag);
    const endR = Math.min(refLen, backEnv.env.length - lag);
    for (let r = startR; r < endR; r += 1) {
      const rv = refEnv[r] ?? 0;
      const bv = backEnv.env[r + lag] ?? 0;
      dot += rv * bv;
      eR += rv * rv;
      eB += bv * bv;
    }
    const corr = dot / Math.sqrt(Math.max(1e-9, eR * eB));
    // Gentle proximity tie-breaker prefers smaller shifts when periodic beats tie
    const proximityPrior = 1 - 0.04 * (Math.abs(lag) / maxLag);
    const score = corr * proximityPrior;
    scores[lag + maxLag] = score;
    scoreSum += corr;
    lagCount += 1;

    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Parabolic sub-frame interpolation around bestLag
  let refinedLag = bestLag;
  const idx = bestLag + maxLag;
  if (idx > 0 && idx < scores.length - 1) {
    const y0 = scores[idx - 1] ?? 0;
    const y1 = scores[idx] ?? 0;
    const y2 = scores[idx + 1] ?? 0;
    const denom = 2 * (y0 - 2 * y1 + y2);
    if (Math.abs(denom) > 1e-9) {
      const delta = clamp((y0 - y2) / denom, -0.5, 0.5);
      refinedLag = bestLag + delta;
    }
  }

  const meanCorr = lagCount > 0 ? scoreSum / lagCount : 0;
  const snr = meanCorr > 1e-6 ? bestScore / meanCorr : 1;
  const confidence = clamp((snr - 1) * 0.35 + bestScore * 0.55, 0.25, 0.99);

  return {
    offsetMs: Number(((refinedLag / fps) * 1000).toFixed(2)),
    confidence: Number(confidence.toFixed(3)),
  };
}

/**
 * Tiles a bar-aligned stereo loop cleanly to `targetFrames` with exact floating-point
 * cycle placement (zero cumulative rounding drift across 16+ bars) and tail-only
 * de-click taper so Beat 1's kick transient stays razor sharp on every cycle!
 */
export function extendStereoToBarLoop(
  stereo: [Float32Array, Float32Array],
  cycleSamplesExact: number,
  targetFrames: number,
  sampleRate: number,
): [Float32Array, Float32Array] {
  const safeCycle = Math.max(1, cycleSamplesExact);
  const outL = new Float32Array(targetFrames);
  const outR = new Float32Array(targetFrames);
  const srcL = stereo[0];
  const srcR = stereo[1];
  const tailFade = Math.min(
    Math.round(sampleRate * 0.004),
    Math.floor(safeCycle / 16),
  );

  let cycleIndex = 0;
  while (true) {
    const pos = Math.round(cycleIndex * safeCycle);
    if (pos >= targetFrames) break;
    const nextPos = Math.min(targetFrames, Math.round((cycleIndex + 1) * safeCycle));
    const segLen = nextPos - pos;
    for (let i = 0; i < segLen; i += 1) {
      const sL = i < srcL.length ? (srcL[i] ?? 0) : 0;
      const sR = i < srcR.length ? (srcR[i] ?? 0) : 0;
      let env = 1;
      if (nextPos < targetFrames && i >= segLen - tailFade) {
        const rem = segLen - 1 - i;
        env = 0.5 * (1 - Math.cos((Math.PI * rem) / Math.max(1, tailFade)));
      }
      outL[pos + i] = sL * env;
      outR[pos + i] = sR * env;
    }
    cycleIndex += 1;
  }

  return [outL, outR];
}

/**
 * Measures beat-grid lock error (ms) at bar 1, bar 16, and worst bar across a loop
 * by matching actual drum/bass onset peaks near each expected downbeat timestamp.
 */
export function measureLoopBeatAlignmentDrift(
  alignedBackingMono: Float32Array,
  sampleRate: number,
  bpm: number,
  beatsPerBar: number,
  downbeatOffsetSec: number,
  loopBars: number,
): { bar1ErrorMs: number; bar16ErrorMs: number; maxDriftMsAcross16Bars: number } {
  const { env, fps } = computeOnsetEnvelope(alignedBackingMono, sampleRate);
  const barDurSec = (60 / bpm) * beatsPerBar;
  const searchRadiusFrames = Math.max(2, Math.round(0.06 * fps)); // +/- 60ms window
  const checkBars = Math.max(1, Math.min(16, loopBars));

  const perBarErrMs: number[] = [];
  for (let bar = 0; bar < checkBars; bar += 1) {
    const expectedSec = downbeatOffsetSec + bar * barDurSec;
    const centerFrame = Math.round(expectedSec * fps);
    if (centerFrame >= env.length) break;

    const lo = Math.max(0, centerFrame - searchRadiusFrames);
    const hi = Math.min(env.length - 1, centerFrame + searchRadiusFrames);
    let bestFrame = centerFrame;
    let bestVal = -1;
    for (let f = lo; f <= hi; f += 1) {
      const val = env[f] ?? 0;
      if (val > bestVal) {
        bestVal = val;
        bestFrame = f;
      }
    }
    const errMs =
      bestVal > 0.05
        ? Math.abs(bestFrame - centerFrame) * (1000 / fps)
        : 0;
    perBarErrMs.push(Number(errMs.toFixed(2)));
  }

  if (perBarErrMs.length === 0) {
    return { bar1ErrorMs: 0, bar16ErrorMs: 0, maxDriftMsAcross16Bars: 0 };
  }

  const bar1ErrorMs = perBarErrMs[0] ?? 0;
  const bar16ErrorMs = perBarErrMs[perBarErrMs.length - 1] ?? bar1ErrorMs;
  const maxDriftMsAcross16Bars = Math.max(...perBarErrMs);
  return { bar1ErrorMs, bar16ErrorMs, maxDriftMsAcross16Bars };
}

/**
 * Aligns separated drums, bass, and optional keys stems to the original guitar riff's
 * beat grid & bar start via tempo-ratio pitch-preserved micro time-stretch +
 * onset cross-correlation alignment, and locks them cleanly across the requested bar loop.
 */
export function alignBackingStemsToRiff(
  riffChannels: readonly Float32Array[],
  riffAnalysis: RiffAnalysisResult,
  backingStems: SeparatedBackingStemInput,
  options?: AlignBackingOptions,
): AlignedBackingOutput {
  const sampleRate = riffAnalysis.sampleRate;
  const riffStereo = toStereoChannels(riffChannels);

  // Normalize backing stem sample rates to match riff sample rate
  const normDrums = toStereoChannels(
    resampleChannels(backingStems.drums, backingStems.sampleRate, sampleRate),
  );
  const normBass = toStereoChannels(
    resampleChannels(backingStems.bass, backingStems.sampleRate, sampleRate),
  );
  const normKeys = backingStems.keys
    ? toStereoChannels(
        resampleChannels(backingStems.keys, backingStems.sampleRate, sampleRate),
      )
    : ([
        new Float32Array(normDrums[0].length),
        new Float32Array(normDrums[0].length),
      ] as [Float32Array, Float32Array]);

  // Combine drums + bass mono for tempo & onset alignment (strongest rhythmic anchors)
  const rhythmLen = Math.max(normDrums[0].length, normBass[0].length);
  const rhythmMono = new Float32Array(rhythmLen);
  for (let i = 0; i < rhythmLen; i += 1) {
    const d = 0.5 * ((normDrums[0][i] ?? 0) + (normDrums[1][i] ?? 0));
    const b = 0.5 * ((normBass[0][i] ?? 0) + (normBass[1][i] ?? 0));
    rhythmMono[i] = d * 0.75 + b * 0.25;
  }

  // 1. Detect backing tempo & resolve micro time-stretch ratio (preserving pitch!)
  const detectedBackingTempo =
    options?.knownBackingBpm ??
    detectTempoMapFromPcm(rhythmMono, sampleRate).bpmEstimate;

  let resolvedBackingBpm = detectedBackingTempo;
  // Unwrap octave multiples (e.g. 208 BPM detected for a 104 BPM groove)
  if (resolvedBackingBpm > riffAnalysis.bpm * 1.65) resolvedBackingBpm /= 2;
  if (resolvedBackingBpm < riffAnalysis.bpm * 0.62) resolvedBackingBpm *= 2;

  const rawStretchRatio = resolvedBackingBpm / riffAnalysis.bpm;
  // Only apply micro time-stretch when within +/- 18% (beyond that, keep 1.0 to avoid artifacts)
  const appliedStretchRatio =
    rawStretchRatio >= 0.82 && rawStretchRatio <= 1.22
      ? Math.abs(rawStretchRatio - 1) <= 0.0025
        ? 1.0
        : Number(rawStretchRatio.toFixed(5))
      : 1.0;

  const stretchedDrums = toStereoChannels(
    timeStretchPcmPreservingPitch(normDrums, sampleRate, appliedStretchRatio),
  );
  const stretchedBass = toStereoChannels(
    timeStretchPcmPreservingPitch(normBass, sampleRate, appliedStretchRatio),
  );
  const stretchedKeys = toStereoChannels(
    timeStretchPcmPreservingPitch(normKeys, sampleRate, appliedStretchRatio),
  );

  // Build stretched rhythm mono for cross-correlation phase alignment
  const sLen = stretchedDrums[0].length;
  const stretchedRhythmMono = new Float32Array(sLen);
  for (let i = 0; i < sLen; i += 1) {
    const d = 0.5 * ((stretchedDrums[0][i] ?? 0) + (stretchedDrums[1][i] ?? 0));
    const b = 0.5 * ((stretchedBass[0][i] ?? 0) + (stretchedBass[1][i] ?? 0));
    stretchedRhythmMono[i] = d * 0.75 + b * 0.25;
  }

  const riffMono = mixChannelsToMono(riffStereo);

  // 2. Estimate sub-millisecond bar-1 offset via onset cross-correlation + fine beat-grid peak lock
  const { offsetMs: coarseOffsetMs, confidence } =
    estimateOnsetCrossCorrelationOffsetMs(
      riffMono,
      stretchedRhythmMono,
      sampleRate,
      riffAnalysis,
    );

  // Fine residual refinement: measure signed median beat-1 onset offset after coarse shift
  const exactBarDurationSec = (60 / riffAnalysis.bpm) * riffAnalysis.beatsPerBar;
  const coarseShiftedMono = shiftPcmBySamples(
    [stretchedRhythmMono],
    Math.round((-coarseOffsetMs / 1000) * sampleRate),
  )[0]!;
  const fineEnv = computeOnsetEnvelope(coarseShiftedMono, sampleRate);
  const fineRadius = Math.max(2, Math.round(0.03 * fineEnv.fps));
  const fineResidualsMs: number[] = [];
  const checkBarCount = Math.min(
    4,
    Math.max(1, Math.floor(coarseShiftedMono.length / (exactBarDurationSec * sampleRate))),
  );
  for (let b = 0; b < checkBarCount; b += 1) {
    const expectedSec = riffAnalysis.downbeatOffsetSec + b * exactBarDurationSec;
    const center = Math.round(expectedSec * fineEnv.fps);
    if (center >= fineEnv.env.length) break;
    const lo = Math.max(0, center - fineRadius);
    const hi = Math.min(fineEnv.env.length - 1, center + fineRadius);
    let bestF = center;
    let bestV = -1;
    for (let f = lo; f <= hi; f += 1) {
      const v = fineEnv.env[f] ?? 0;
      if (v > bestV) {
        bestV = v;
        bestF = f;
      }
    }
    if (bestV > 0.08) {
      fineResidualsMs.push(((bestF - center) / fineEnv.fps) * 1000);
    }
  }
  let fineDeltaMs = 0;
  if (fineResidualsMs.length > 0) {
    fineResidualsMs.sort((a, b) => a - b);
    fineDeltaMs = fineResidualsMs[Math.floor(fineResidualsMs.length / 2)] ?? 0;
  }

  const detectedOffsetMs = Number((coarseOffsetMs + fineDeltaMs).toFixed(2));
  const nudgeMs = clamp(options?.nudgeMs ?? 0, -500, 500);
  // Shift backing by -detectedOffsetMs so backing beat 1 aligns directly with riff beat 1
  const alignShiftSamples = Math.round((-detectedOffsetMs / 1000) * sampleRate);

  const loopBars = Math.max(
    riffAnalysis.barCount,
    Math.min(32, Math.round(options?.loopBars ?? riffAnalysis.barCount)),
  );
  const barSamplesExact = exactBarDurationSec * sampleRate;
  const riffCycleSamplesExact = Math.max(1, riffAnalysis.barCount * barSamplesExact);
  const targetFrames = Math.max(
    riffStereo[0].length,
    Math.round((riffAnalysis.downbeatOffsetSec + loopBars * exactBarDurationSec) * sampleRate),
  );

  // Trim/shift riff to exact cycle from downbeatOffsetSec, then tile cleanly across loopBars
  const downbeatSamples = Math.round(riffAnalysis.downbeatOffsetSec * sampleRate);
  const alignedRiffCycle = toStereoChannels(
    shiftPcmBySamples(riffStereo, -downbeatSamples, Math.ceil(riffCycleSamplesExact)),
  );
  const extendedRiffBase = extendStereoToBarLoop(
    alignedRiffCycle,
    riffCycleSamplesExact,
    Math.max(1, targetFrames - downbeatSamples),
    sampleRate,
  );
  const finalRiff = toStereoChannels(
    shiftPcmBySamples(extendedRiffBase, downbeatSamples, targetFrames),
  );

  // Determine natural backing cycle length in whole bars (with small tolerance for shift-trim)
  const shiftedDrumsRaw = toStereoChannels(
    shiftPcmBySamples(stretchedDrums, alignShiftSamples),
  );
  const shiftedBassRaw = toStereoChannels(
    shiftPcmBySamples(stretchedBass, alignShiftSamples),
  );
  const shiftedKeysRaw = toStereoChannels(
    shiftPcmBySamples(stretchedKeys, alignShiftSamples),
  );

  const backingAvailBars = Math.max(
    1,
    Math.floor(
      (Math.max(0, shiftedDrumsRaw[0].length - downbeatSamples) + barSamplesExact * 0.08) /
        Math.max(1, barSamplesExact),
    ),
  );
  const backingCycleBars = Math.min(loopBars, backingAvailBars);
  const backingCycleSamplesExact = Math.max(1, backingCycleBars * barSamplesExact);

  const alignAndExtendBackingStem = (
    shifted: [Float32Array, Float32Array],
  ): [Float32Array, Float32Array] => {
    const cycle = toStereoChannels(
      shiftPcmBySamples(shifted, -downbeatSamples, Math.ceil(backingCycleSamplesExact)),
    );
    const extended = extendStereoToBarLoop(
      cycle,
      backingCycleSamplesExact,
      Math.max(1, targetFrames - downbeatSamples),
      sampleRate,
    );
    return toStereoChannels(
      shiftPcmBySamples(extended, downbeatSamples, targetFrames),
    );
  };

  const finalDrums = alignAndExtendBackingStem(shiftedDrumsRaw);
  const finalBass = alignAndExtendBackingStem(shiftedBassRaw);
  const finalKeys = alignAndExtendBackingStem(shiftedKeysRaw);

  // Measure actual drift across the full loop (up to 16 bars)
  const checkMono = new Float32Array(targetFrames);
  for (let i = 0; i < targetFrames; i += 1) {
    checkMono[i] =
      0.5 * ((finalDrums[0][i] ?? 0) + (finalDrums[1][i] ?? 0)) * 0.75 +
      0.5 * ((finalBass[0][i] ?? 0) + (finalBass[1][i] ?? 0)) * 0.25;
  }

  const driftMetrics = measureLoopBeatAlignmentDrift(
    checkMono,
    sampleRate,
    riffAnalysis.bpm,
    riffAnalysis.beatsPerBar,
    riffAnalysis.downbeatOffsetSec,
    loopBars,
  );

  const report: RiffBackingAlignmentReport = {
    detectedBackingBpm: Number(resolvedBackingBpm.toFixed(2)),
    targetRiffBpm: riffAnalysis.bpm,
    appliedStretchRatio,
    detectedOffsetMs,
    nudgeMs,
    effectiveOffsetMs: Number((detectedOffsetMs + nudgeMs).toFixed(2)),
    bar1ErrorMs: driftMetrics.bar1ErrorMs,
    bar16ErrorMs: driftMetrics.bar16ErrorMs,
    maxDriftMsAcross16Bars: driftMetrics.maxDriftMsAcross16Bars,
    correlationConfidence: confidence,
    alignedFrameCount: targetFrames,
    sampleRate,
    loopBars,
    durationSec: Number((targetFrames / sampleRate).toFixed(4)),
    strippedStems: options?.strippedStems ?? ["guitar", "vocals"],
  };

  return {
    riff: finalRiff,
    drums: finalDrums,
    bass: finalBass,
    keys: finalKeys,
    sampleRate,
    frameCount: targetFrames,
    report,
  };
}

/**
 * Computes effective linear gains for the 4 jam mixer channels (honoring studio solo-overrides-mute).
 */
export function computeJamChannelGains(
  mix: JamMixStateMap,
): Record<JamChannelId, number> {
  const anySolo =
    mix.riff.solo || mix.drums.solo || mix.bass.solo || mix.keys.solo;
  const eff = (id: JamChannelId): number => {
    const ch = mix[id];
    if (anySolo) {
      return ch.solo ? clamp(ch.gain, 0, 1.5) : 0;
    }
    return ch.muted ? 0 : clamp(ch.gain, 0, 1.5);
  };
  return {
    riff: eff("riff"),
    drums: eff("drums"),
    bass: eff("bass"),
    keys: eff("keys"),
  };
}

/**
 * Mixes Original Riff + aligned Drums, Bass, and Keys into a stereo Float32Array pair,
 * applying channel mute/solo/gain and the user's fine nudge (±ms) to the backing tracks.
 */
export function renderJamMixdownPcm(
  tracks: {
    riff: [Float32Array, Float32Array];
    drums: [Float32Array, Float32Array];
    bass: [Float32Array, Float32Array];
    keys: [Float32Array, Float32Array];
  },
  mix: JamMixStateMap,
  sampleRate: number,
  nudgeMs = 0,
): [Float32Array, Float32Array] {
  const gains = computeJamChannelGains(mix);
  const frameCount = Math.max(
    tracks.riff[0].length,
    tracks.drums[0].length,
    tracks.bass[0].length,
    tracks.keys[0].length,
  );
  const nudgeSamples = Math.round((clamp(nudgeMs, -500, 500) / 1000) * sampleRate);

  const outL = new Float32Array(frameCount);
  const outR = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i += 1) {
    // Backing tracks are shifted by nudgeSamples relative to the original guitar riff
    const bIdx = i - nudgeSamples;
    const inBacking = bIdx >= 0 && bIdx < frameCount;

    const l =
      (tracks.riff[0][i] ?? 0) * gains.riff +
      (inBacking ? (tracks.drums[0][bIdx] ?? 0) * gains.drums : 0) +
      (inBacking ? (tracks.bass[0][bIdx] ?? 0) * gains.bass : 0) +
      (inBacking ? (tracks.keys[0][bIdx] ?? 0) * gains.keys : 0);

    const r =
      (tracks.riff[1][i] ?? 0) * gains.riff +
      (inBacking ? (tracks.drums[1][bIdx] ?? 0) * gains.drums : 0) +
      (inBacking ? (tracks.bass[1][bIdx] ?? 0) * gains.bass : 0) +
      (inBacking ? (tracks.keys[1][bIdx] ?? 0) * gains.keys : 0);

    // Gentle soft-clip prevents digital overs when summing hot stems
    outL[i] = Math.abs(l) > 0.92 ? Math.tanh(l) : l;
    outR[i] = Math.abs(r) > 0.92 ? Math.tanh(r) : r;
  }

  return [outL, outR];
}
