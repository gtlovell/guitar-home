/**
 * Variety fingerprinting for improvisation phrases (M7: LOV-273).
 *
 * Computes a compact deterministic n-gram signature combining signed melodic
 * intervals and quantized rhythmic durations, enabling fast Jaccard near-duplicate
 * detection against recently generated phrases.
 *
 * Pure TypeScript — zero React, Next.js, DOM, or Node dependencies.
 */

export interface FingerprintNoteInput {
  midiPitch: number;
  startBeat: number;
  durationBeats: number;
  techniques?: readonly string[];
}

export interface PhraseFingerprintResult {
  /** Compact serialized signature stored on `Phrase.fingerprint`. */
  fingerprint: string;
  /** Individual interval+rhythm n-gram tokens used for similarity scoring. */
  ngrams: string[];
  /** Deterministic FNV-1a 32-bit hex digest of the full phrase sequence. */
  hash: string;
}

function quantizeDurationBucket(beats: number): string {
  if (beats <= 0.19) return "32";
  if (beats <= 0.32) return "16";
  if (beats <= 0.44) return "t8";
  if (beats <= 0.65) return "8";
  if (beats <= 0.9) return "d8";
  if (beats <= 1.25) return "4";
  if (beats <= 1.75) return "d4";
  return "2";
}

function quantizeGapBucket(gapBeats: number): string {
  if (gapBeats <= 0.06) return "c"; // legato / contiguous
  if (gapBeats <= 0.35) return "s"; // short breath
  return "r"; // rest separation
}

function fnv1a32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function clampInterval(semitones: number): number {
  return Math.max(-12, Math.min(12, Math.round(semitones)));
}

/**
 * Compute an interval + rhythm n-gram variety fingerprint for a generated phrase.
 *
 * Format: `v1:<hash>:<comma-separated unique n-gram tokens>`
 */
export function computePhraseFingerprint(
  notes: readonly FingerprintNoteInput[],
): PhraseFingerprintResult {
  if (notes.length === 0) {
    return {
      fingerprint: "v1:00000000:empty",
      ngrams: ["empty"],
      hash: "00000000",
    };
  }

  const sorted = [...notes].sort((a, b) => a.startBeat - b.startBeat);
  const stepTokens: string[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const curr = sorted[i]!;
    const dur = quantizeDurationBucket(curr.durationBeats);
    const beatSlot = Math.round((curr.startBeat % 4) * 4);
    const artTag =
      curr.techniques && curr.techniques.length > 0
        ? curr.techniques[0]!.slice(0, 2)
        : "n";

    if (i === 0) {
      stepTokens.push(`S${beatSlot}:${dur}:${artTag}`);
    } else {
      const prev = sorted[i - 1]!;
      const iv = clampInterval(curr.midiPitch - prev.midiPitch);
      const gap = Math.max(0, curr.startBeat - (prev.startBeat + prev.durationBeats));
      const gapCode = quantizeGapBucket(gap);
      stepTokens.push(`${iv >= 0 ? `+${iv}` : String(iv)}:${dur}:${gapCode}:${artTag}`);
    }
  }

  // Extract 2-grams and 3-grams of step tokens (interval + rhythm + articulation patterns)
  const ngramSet = new Set<string>();
  for (let i = 0; i < stepTokens.length; i += 1) {
    if (i + 1 < stepTokens.length) {
      ngramSet.add(`${stepTokens[i]}|${stepTokens[i + 1]}`);
    }
    if (i + 2 < stepTokens.length) {
      ngramSet.add(`${stepTokens[i]}|${stepTokens[i + 1]}|${stepTokens[i + 2]}`);
    }
  }

  if (ngramSet.size === 0) {
    for (const t of stepTokens) ngramSet.add(t);
  }

  const ngrams = Array.from(ngramSet).sort();
  const hash = fnv1a32(stepTokens.join(";"));
  // Keep serialized fingerprint bounded yet rich (up to 48 sorted tokens)
  const serializedTokens = ngrams.slice(0, 48).join(",");
  const fingerprint = `v1:${hash}:${serializedTokens}`;

  return {
    fingerprint,
    ngrams,
    hash,
  };
}

/**
 * Extract n-gram token set from a serialized `Phrase.fingerprint`.
 */
export function parseFingerprintTokens(fingerprint: string): Set<string> {
  const parts = fingerprint.split(":");
  if (parts.length < 3) {
    return new Set(fingerprint ? [fingerprint] : []);
  }
  const tokenPart = parts.slice(2).join(":");
  if (!tokenPart) return new Set();
  return new Set(tokenPart.split(",").filter(Boolean));
}

/**
 * Compute Jaccard similarity in [0, 1] between two phrase fingerprints.
 * Identical hashes return 1.0 immediately.
 */
export function computeFingerprintSimilarity(fpA: string, fpB: string): number {
  if (!fpA || !fpB) return 0;
  if (fpA === fpB) return 1;

  const partsA = fpA.split(":");
  const partsB = fpB.split(":");
  if (partsA.length >= 2 && partsB.length >= 2 && partsA[1] === partsB[1]) {
    return 1;
  }

  const setA = parseFingerprintTokens(fpA);
  const setB = parseFingerprintTokens(fpB);
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Returns whether `candidateFingerprint` is a near-duplicate of any fingerprint
 * in `recentFingerprints`, along with the maximum similarity found.
 */
export function evaluateNearDuplicate(
  candidateFingerprint: string,
  recentFingerprints: readonly string[],
  maxSimilarityThreshold = 0.45,
): { isDuplicate: boolean; maxSimilarity: number } {
  let maxSimilarity = 0;
  for (const prev of recentFingerprints) {
    const sim = computeFingerprintSimilarity(candidateFingerprint, prev);
    if (sim > maxSimilarity) {
      maxSimilarity = sim;
    }
    if (maxSimilarity >= maxSimilarityThreshold) {
      return { isDuplicate: true, maxSimilarity };
    }
  }
  return { isDuplicate: false, maxSimilarity };
}
