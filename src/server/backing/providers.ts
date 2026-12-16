import {
  decodeWavPcm,
  encodeWavPcm16,
  synthesizeRiffBackingBandPcm,
  type BackingGenerationRequest,
  type BackingGenerationResult,
  type BackingGenerator,
  type BackingProviderId,
  type BackingProviderInfo,
} from "@/core";
import { getConfiguredMlWorkerUrl } from "@/server/storage/assets";

async function checkUrlOnline(url: string, timeoutMs = 800): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Built-in local deterministic riff-responsive PCM band synthesizer.
 * Zero network dependencies; generates tempo/key/chord-locked drums, bass, and Rhodes.
 */
export class LocalSynthBackingGenerator implements BackingGenerator {
  public readonly id: BackingProviderId = "local_synth";
  public readonly label = "Local Band Synth (Instant)";
  public readonly kind = "automated" as const;

  public async getInfo(): Promise<BackingProviderInfo> {
    return {
      id: this.id,
      label: this.label,
      kind: this.kind,
      available: true,
      description:
        "Instant zero-config local drums, bass, and electric piano locked directly to your riff's analyzed BPM, key, and chord outline.",
    };
  }

  public async generate(
    request: BackingGenerationRequest,
  ): Promise<BackingGenerationResult> {
    const rendered = synthesizeRiffBackingBandPcm(request.analysis, {
      stylePreset: request.stylePreset,
      stylePrompt: request.stylePrompt,
      bars: request.loopBars,
      includeKeys: request.includeKeys,
      sampleRate: request.analysis.sampleRate || 44100,
      seed: request.seed,
    });

    const wavBytes = encodeWavPcm16(rendered.stereoMix, rendered.sampleRate);

    return {
      providerId: this.id,
      providerLabel: this.label,
      modelUsed: `local-pcm-band:${rendered.resolvedStyle}`,
      executionMode: "local-synth",
      audioWavBytes: wavBytes,
      sampleRate: rendered.sampleRate,
      durationSec: rendered.durationSec,
      tempoBpm: rendered.bpm,
      key: request.analysis.key,
      stylePrompt: request.stylePrompt,
      warnings: [],
    };
  }
}

/**
 * Local Python ML Worker open accompaniment adapter (e.g., Google Magenta RealTime / MusicGen
 * via `ml-worker/POST /jobs/accompaniment`). Falls back cleanly if worker is offline.
 */
export class MlWorkerBackingGenerator implements BackingGenerator {
  public readonly id: BackingProviderId = "ml_worker";
  public readonly label = "Local ML Worker (Magenta / Open Accompaniment)";
  public readonly kind = "automated" as const;

  public async getInfo(): Promise<BackingProviderInfo> {
    const workerUrl = await getConfiguredMlWorkerUrl();
    const online = await checkUrlOnline(`${workerUrl.replace(/\/$/, "")}/health`);
    return {
      id: this.id,
      label: this.label,
      kind: this.kind,
      available: online,
      description:
        "Runs open local accompaniment generation (Google Magenta RealTime / local Python accompaniment synth) via your local ML Worker sidecar.",
      unavailableReason: online
        ? undefined
        : "Local ML Worker is offline (start ml-worker/start.sh or use Local Band Synth).",
    };
  }

  public async generate(
    request: BackingGenerationRequest,
  ): Promise<BackingGenerationResult> {
    const workerUrl = (await getConfiguredMlWorkerUrl()).replace(/\/$/, "");
    const online = await checkUrlOnline(`${workerUrl}/health`);

    if (!online) {
      // Resilient fallback to local synth with explicit warning
      const fallback = await new LocalSynthBackingGenerator().generate(request);
      return {
        ...fallback,
        providerId: this.id,
        providerLabel: `${this.label} (Local Fallback)`,
        warnings: [
          "Local ML Worker was offline; generated backing via local PCM band fallback.",
        ],
      };
    }

    const res = await fetch(`${workerUrl}/jobs/accompaniment`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bpm: request.analysis.bpm,
        key: request.analysis.key,
        time_signature: request.analysis.timeSignature,
        bars: request.loopBars,
        style_preset: request.stylePreset,
        style_prompt: request.stylePrompt,
        include_keys: request.includeKeys,
        chords: request.analysis.chords.map((c) => ({
          bar: c.bar,
          symbol: c.symbol,
          root_pc: c.rootPitchClass,
          quality: c.quality,
        })),
      }),
    });

    if (!res.ok) {
      throw new Error(`ML Worker accompaniment endpoint returned ${res.status}`);
    }

    let job = (await res.json()) as {
      job_id: string;
      status: string;
      backend?: string;
      error?: string;
      result?: {
        artifact_url?: string;
        sample_rate?: number;
        duration_sec?: number;
        backend?: string;
      };
    };

    const startedAt = Date.now();
    while (
      job.status !== "completed" &&
      job.status !== "failed" &&
      Date.now() - startedAt < 3 * 60 * 1000
    ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const pollRes = await fetch(`${workerUrl}/jobs/${job.job_id}`, {
        cache: "no-store",
      });
      if (!pollRes.ok) {
        throw new Error(`Failed polling ML Worker accompaniment job (${pollRes.status})`);
      }
      job = (await pollRes.json()) as typeof job;
    }

    if (job.status !== "completed" || !job.result?.artifact_url) {
      throw new Error(job.error || "ML Worker accompaniment job did not complete");
    }

    const dlRes = await fetch(`${workerUrl}${job.result.artifact_url}`, {
      cache: "no-store",
    });
    if (!dlRes.ok) {
      throw new Error(`Failed downloading ML Worker accompaniment WAV (${dlRes.status})`);
    }
    const wavBytes = new Uint8Array(await dlRes.arrayBuffer());
    const decoded = decodeWavPcm(wavBytes);
    const backend = String(job.backend || job.result.backend || "ml-worker-accompaniment");

    return {
      providerId: this.id,
      providerLabel: this.label,
      modelUsed: backend,
      executionMode: "ml-worker",
      audioWavBytes: wavBytes,
      sampleRate: decoded.sampleRate,
      durationSec: decoded.durationSeconds,
      tempoBpm: request.analysis.bpm,
      key: request.analysis.key,
      stylePrompt: request.stylePrompt,
      warnings: [],
    };
  }
}

/**
 * First-class manual Suno export upload provider (LOV-283).
 * Resilient path that never depends on unofficial Suno API endpoints.
 */
export class SunoUploadBackingGenerator implements BackingGenerator {
  public readonly id: BackingProviderId = "suno_upload";
  public readonly label = "Suno Export Upload (Resilient Manual Path)";
  public readonly kind = "upload" as const;

  public async getInfo(): Promise<BackingProviderInfo> {
    return {
      id: this.id,
      label: this.label,
      kind: this.kind,
      available: true,
      description:
        "Upload a Suno WAV export generated from the riff's BPM/key/chords prompt. Guitar Home separates clean drums & bass stems and locks them to your riff.",
    };
  }

  public async generate(
    request: BackingGenerationRequest,
  ): Promise<BackingGenerationResult> {
    if (!request.uploadedBackingBytes || request.uploadedBackingBytes.byteLength < 44) {
      throw new Error(
        "Please select a Suno backing WAV export file to upload and align.",
      );
    }

    let decoded;
    try {
      decoded = decodeWavPcm(request.uploadedBackingBytes);
    } catch {
      throw new Error(
        "Uploaded Suno backing export must be a PCM WAV file (.wav) when ML Worker decoding is offline. Export as WAV from Suno and upload again.",
      );
    }

    // Re-encode clean PCM16 WAV for consistent downstream stem separation
    const normalizedWav = encodeWavPcm16(decoded.channels, decoded.sampleRate);

    return {
      providerId: this.id,
      providerLabel: this.label,
      modelUsed: `suno-export:${request.uploadedFileName || "backing.wav"}`,
      executionMode: "suno-upload",
      audioWavBytes: normalizedWav,
      sampleRate: decoded.sampleRate,
      durationSec: decoded.durationSeconds,
      tempoBpm: request.analysis.bpm,
      key: request.analysis.key,
      stylePrompt: request.stylePrompt,
      warnings: [],
    };
  }
}

/**
 * Optional configurable Suno API adapter (only active when SUNO_API_URL and SUNO_API_KEY
 * are explicitly configured by the user where terms/access allow).
 * Never hard-coupled to any unofficial endpoint.
 */
export class SunoApiBackingGenerator implements BackingGenerator {
  public readonly id: BackingProviderId = "suno_api";
  public readonly label = "Suno API (Configurable Endpoint)";
  public readonly kind = "automated" as const;

  private getConfig(): { url: string | null; key: string | null } {
    const url = process.env.SUNO_API_URL?.trim() || null;
    const key = process.env.SUNO_API_KEY?.trim() || null;
    return { url, key };
  }

  public async getInfo(): Promise<BackingProviderInfo> {
    const { url, key } = this.getConfig();
    const configured = Boolean(url && key);
    return {
      id: this.id,
      label: this.label,
      kind: this.kind,
      available: configured,
      description:
        "Calls a user-configured Suno-compatible generation endpoint when SUNO_API_URL and SUNO_API_KEY are set in .env.local.",
      unavailableReason: configured
        ? undefined
        : "Not configured (set SUNO_API_URL and SUNO_API_KEY, or use Suno Export Upload / Local Band Synth).",
    };
  }

  public async generate(
    request: BackingGenerationRequest,
  ): Promise<BackingGenerationResult> {
    const { url, key } = this.getConfig();
    if (!url || !key) {
      throw new Error(
        "Suno API is not configured. Use Suno Export Upload or Local Band Synth, or configure SUNO_API_URL and SUNO_API_KEY.",
      );
    }

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        prompt: request.stylePrompt,
        bpm: request.analysis.bpm,
        key: request.analysis.key,
        timeSignature: request.analysis.timeSignature,
        bars: request.loopBars,
        instrumental: true,
        chords: request.analysis.chords.map((c) => c.symbol),
      }),
    });

    if (!res.ok) {
      throw new Error(
        `Configured Suno API returned HTTP ${res.status}. Consider using Suno Export Upload as a resilient fallback.`,
      );
    }

    const contentType = res.headers.get("content-type") ?? "";
    let wavBytes: Uint8Array;
    if (contentType.includes("audio/")) {
      wavBytes = new Uint8Array(await res.arrayBuffer());
    } else {
      const json = (await res.json()) as { audioUrl?: string; audioBase64?: string };
      if (json.audioBase64) {
        wavBytes = new Uint8Array(Buffer.from(json.audioBase64, "base64"));
      } else if (json.audioUrl) {
        const audioRes = await fetch(json.audioUrl);
        if (!audioRes.ok) {
          throw new Error(`Failed downloading audio from Suno API (${audioRes.status})`);
        }
        wavBytes = new Uint8Array(await audioRes.arrayBuffer());
      } else {
        throw new Error("Suno API response did not include audio bytes, audioBase64, or audioUrl");
      }
    }

    const decoded = decodeWavPcm(wavBytes);
    const normalized = encodeWavPcm16(decoded.channels, decoded.sampleRate);

    return {
      providerId: this.id,
      providerLabel: this.label,
      modelUsed: "suno-api",
      executionMode: "suno-api",
      audioWavBytes: normalized,
      sampleRate: decoded.sampleRate,
      durationSec: decoded.durationSeconds,
      tempoBpm: request.analysis.bpm,
      key: request.analysis.key,
      stylePrompt: request.stylePrompt,
      warnings: [],
    };
  }
}

const PROVIDERS: Record<BackingProviderId, BackingGenerator> = {
  local_synth: new LocalSynthBackingGenerator(),
  ml_worker: new MlWorkerBackingGenerator(),
  suno_upload: new SunoUploadBackingGenerator(),
  suno_api: new SunoApiBackingGenerator(),
};

export function getBackingGenerator(id: BackingProviderId): BackingGenerator {
  return PROVIDERS[id] ?? PROVIDERS.local_synth;
}

export async function listBackingProviders(): Promise<BackingProviderInfo[]> {
  const ordered: BackingProviderId[] = [
    "local_synth",
    "suno_upload",
    "ml_worker",
    "suno_api",
  ];
  return Promise.all(ordered.map((id) => PROVIDERS[id].getInfo()));
}
