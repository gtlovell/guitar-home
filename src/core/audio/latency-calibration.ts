export interface CalibrationProbeConfig {
  sampleRate: number;
  clickCount?: number;
  clickIntervalSeconds?: number;
  leadInSeconds?: number;
  tailSeconds?: number;
}

export interface CalibrationProbe {
  sampleRate: number;
  samples: Float32Array;
  clickSampleIndices: number[];
  pulseTemplate: Float32Array;
  durationSeconds: number;
}

export interface LatencyCalibrationMeasurement {
  roundTripMs: number;
  roundTripSamples: number;
  confidence: number;
  peakSnrDb: number;
  perClickOffsetsMs: number[];
  validClickCount: number;
}

export interface SplitLatencyProfile {
  inputLatencyMs: number;
  outputLatencyMs: number;
  roundTripMs: number;
}

/**
 * Generates a high-SNR band-limited biphasic chirp pulse train designed for
 * sub-millisecond loopback or acoustic click-detection latency calibration.
 */
export function generateCalibrationClickTrain(
  config: CalibrationProbeConfig,
): CalibrationProbe {
  const sampleRate = Math.round(config.sampleRate);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`Invalid sampleRate: ${config.sampleRate}`);
  }

  const clickCount = Math.max(2, Math.min(12, config.clickCount ?? 6));
  const clickIntervalSeconds = Math.max(0.15, config.clickIntervalSeconds ?? 0.35);
  const leadInSeconds = Math.max(0.1, config.leadInSeconds ?? 0.2);
  const tailSeconds = Math.max(0.25, config.tailSeconds ?? 0.35);

  // 8 ms Hann-windowed log chirp (800 Hz -> 4200 Hz) produces a sharp autocorrelation peak
  const pulseLength = Math.max(64, Math.round(sampleRate * 0.008));
  const pulseTemplate = new Float32Array(pulseLength);
  const f0 = 800;
  const f1 = 4200;
  const pulseDur = pulseLength / sampleRate;
  const k = Math.log(f1 / f0) / pulseDur;

  for (let i = 0; i < pulseLength; i += 1) {
    const t = i / sampleRate;
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (pulseLength - 1)));
    const phase = (2 * Math.PI * f0 * (Math.exp(k * t) - 1)) / k;
    pulseTemplate[i] = 0.85 * window * Math.sin(phase);
  }

  const totalSeconds =
    leadInSeconds + (clickCount - 1) * clickIntervalSeconds + tailSeconds;
  const totalSamples = Math.ceil(totalSeconds * sampleRate);
  const samples = new Float32Array(totalSamples);
  const clickSampleIndices: number[] = [];

  for (let c = 0; c < clickCount; c += 1) {
    const startIdx = Math.round((leadInSeconds + c * clickIntervalSeconds) * sampleRate);
    clickSampleIndices.push(startIdx);
    for (let i = 0; i < pulseLength && startIdx + i < totalSamples; i += 1) {
      samples[startIdx + i] = pulseTemplate[i] ?? 0;
    }
  }

  return {
    sampleRate,
    samples,
    clickSampleIndices,
    pulseTemplate,
    durationSeconds: totalSamples / sampleRate,
  };
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid] ?? 0;
  }
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/**
 * Measures round-trip audio latency in milliseconds by matched-filter normalized
 * cross-correlation of each expected calibration click against the recorded loopback signal.
 */
export function detectClickLatencyOffsetMs(
  recorded: Float32Array,
  probe: Pick<CalibrationProbe, "clickSampleIndices" | "pulseTemplate" | "sampleRate">,
  options?: {
    minLatencyMs?: number;
    maxLatencyMs?: number;
  },
): LatencyCalibrationMeasurement {
  const sampleRate = probe.sampleRate;
  const template = probe.pulseTemplate;
  const minLag = Math.max(0, Math.floor(((options?.minLatencyMs ?? 0) * sampleRate) / 1000));
  const maxLag = Math.max(
    minLag + 1,
    Math.ceil(((options?.maxLatencyMs ?? 250) * sampleRate) / 1000),
  );

  let templateEnergy = 0;
  for (let i = 0; i < template.length; i += 1) {
    const tv = template[i] ?? 0;
    templateEnergy += tv * tv;
  }
  if (templateEnergy <= 1e-12) {
    throw new Error("Calibration pulse template has zero energy");
  }

  const perClickOffsetsMs: number[] = [];
  const perClickSnrs: number[] = [];

  for (const clickStart of probe.clickSampleIndices) {
    const searchStart = clickStart + minLag;
    const searchEnd = Math.min(
      recorded.length - template.length,
      clickStart + maxLag,
    );
    if (searchEnd <= searchStart) {
      continue;
    }

    let bestLag = -1;
    let bestScore = -Infinity;
    let sumAbsScore = 0;
    let count = 0;

    for (let pos = searchStart; pos <= searchEnd; pos += 1) {
      let dot = 0;
      let segEnergy = 0;
      for (let j = 0; j < template.length; j += 1) {
        const s = recorded[pos + j] ?? 0;
        const tv = template[j] ?? 0;
        dot += s * tv;
        segEnergy += s * s;
      }

      // Guard against dividing noise floor up to 1.0
      const denom = Math.sqrt(templateEnergy * Math.max(segEnergy, 1e-6));
      const corr = Math.abs(dot) / denom;
      sumAbsScore += corr;
      count += 1;

      if (corr > bestScore) {
        bestScore = corr;
        bestLag = pos - clickStart;
      }
    }

    if (bestLag >= 0 && count > 0) {
      const meanFloor = Math.max(1e-6, sumAbsScore / count);
      const snrRatio = bestScore / meanFloor;
      const snrDb = 20 * Math.log10(Math.max(1, snrRatio));
      if (bestScore >= 0.25 && snrDb >= 4) {
        perClickOffsetsMs.push((bestLag / sampleRate) * 1000);
        perClickSnrs.push(snrDb);
      }
    }
  }

  if (perClickOffsetsMs.length === 0) {
    return {
      roundTripMs: 0,
      roundTripSamples: 0,
      confidence: 0,
      peakSnrDb: 0,
      perClickOffsetsMs: [],
      validClickCount: 0,
    };
  }

  const medMs = median(perClickOffsetsMs);
  // Keep clicks consistent within ±3 ms of median to reject spurious room reflections
  const inliers = perClickOffsetsMs.filter((ms) => Math.abs(ms - medMs) <= 3);
  const finalMs = inliers.length > 0 ? median(inliers) : medMs;
  const consistency = inliers.length / Math.max(1, probe.clickSampleIndices.length);
  const avgSnr = perClickSnrs.reduce((a, b) => a + b, 0) / perClickSnrs.length;

  return {
    roundTripMs: Number(finalMs.toFixed(2)),
    roundTripSamples: Math.round((finalMs * sampleRate) / 1000),
    confidence: Number(Math.min(1, consistency * Math.min(1, avgSnr / 14)).toFixed(3)),
    peakSnrDb: Number(avgSnr.toFixed(1)),
    perClickOffsetsMs: perClickOffsetsMs.map((v) => Number(v.toFixed(2))),
    validClickCount: inliers.length,
  };
}

/**
 * Splits a measured round-trip latency into `inputLatencyMs` and `outputLatencyMs`
 * for persisting on a `DeviceProfile`.
 */
export function splitRoundTripLatency(
  roundTripMs: number,
  browserBaseLatencyMs: number,
  browserOutputLatencyMs: number,
): SplitLatencyProfile {
  const safeRoundTrip = Math.max(0, roundTripMs);
  const reportedOutput = Math.max(0, browserBaseLatencyMs + browserOutputLatencyMs);

  if (reportedOutput > 0 && reportedOutput < safeRoundTrip) {
    const outputLatencyMs = Number(reportedOutput.toFixed(2));
    const inputLatencyMs = Number((safeRoundTrip - outputLatencyMs).toFixed(2));
    return {
      inputLatencyMs,
      outputLatencyMs,
      roundTripMs: Number(safeRoundTrip.toFixed(2)),
    };
  }

  const half = safeRoundTrip / 2;
  const outputLatencyMs = Number(half.toFixed(2));
  const inputLatencyMs = Number((safeRoundTrip - outputLatencyMs).toFixed(2));
  return {
    inputLatencyMs,
    outputLatencyMs,
    roundTripMs: Number(safeRoundTrip.toFixed(2)),
  };
}

/**
 * Shifts a recorded mono dry-DI buffer earlier by `totalLatencyMs` so it aligns
 * sample-accurately with the backing track during synchronized review playback.
 */
export function alignRecordingToBacking(
  recorded: Float32Array,
  sampleRate: number,
  totalLatencyMs: number,
): Float32Array {
  const shiftSamples = Math.max(0, Math.round((totalLatencyMs * sampleRate) / 1000));
  if (shiftSamples === 0 || recorded.length === 0) {
    return new Float32Array(recorded);
  }
  if (shiftSamples >= recorded.length) {
    return new Float32Array(0);
  }
  return recorded.slice(shiftSamples);
}
