import path from "node:path";
import {
  DEFAULT_NAM_RIG_CONFIG,
  NamRigConfigSchema,
  type NamRigConfig,
} from "@/core";
import { NodeFsAssetStore } from "./fs-asset-store";
import { getDataDirectory } from "./sqlite-adapter";

let assetStoreSingleton: NodeFsAssetStore | null = null;
let cachedDataDir: string | null = null;

export function getServerAssetStore(): NodeFsAssetStore {
  const dir = getDataDirectory();
  if (!assetStoreSingleton || cachedDataDir !== dir) {
    assetStoreSingleton = new NodeFsAssetStore(path.join(dir, "assets"));
    cachedDataDir = dir;
  }
  return assetStoreSingleton;
}

const EXTENSION_TO_MIME: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
};

export const SUPPORTED_AUDIO_EXTENSIONS = [
  ".wav",
  ".mp3",
  ".flac",
  ".m4a",
] as const;

export function getAudioExtension(fileName: string): string | null {
  const ext = path.extname(fileName).toLowerCase();
  if (
    SUPPORTED_AUDIO_EXTENSIONS.includes(
      ext as (typeof SUPPORTED_AUDIO_EXTENSIONS)[number],
    )
  ) {
    return ext;
  }
  return null;
}

export function getMimeTypeForAudioPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return EXTENSION_TO_MIME[ext] ?? "application/octet-stream";
}

const VIDEO_EXTENSION_TO_MIME: Record<string, string> = {
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
};

export function getVideoExtensionFromMime(
  mimeType: string | null | undefined,
  fileName?: string | null,
): string {
  const lower = (mimeType ?? "").toLowerCase();
  if (lower.includes("mp4")) return ".mp4";
  if (lower.includes("quicktime")) return ".mov";
  if (lower.includes("webm")) return ".webm";
  if (fileName) {
    const ext = path.extname(fileName).toLowerCase();
    if (ext in VIDEO_EXTENSION_TO_MIME) return ext;
  }
  return ".webm";
}

export function getMimeTypeForVideoPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return VIDEO_EXTENSION_TO_MIME[ext] ?? "video/webm";
}

const ACTIVE_DEVICE_PREF_KEY = "settings/active-device-profile.json";
const AUDIO_DETECTION_SETTINGS_KEY = "settings/audio-detection.json";
const ML_WORKER_SETTINGS_KEY = "settings/ml-worker.json";
const NAM_RIG_SETTINGS_KEY = "settings/nam-rig.json";

export async function getConfiguredMlWorkerUrl(): Promise<string> {
  const defaultUrl = process.env.ML_WORKER_URL || "http://127.0.0.1:8765";
  const store = getServerAssetStore();
  const asset = await store.get(ML_WORKER_SETTINGS_KEY);
  if (!asset) return defaultUrl;
  try {
    const parsed = JSON.parse(Buffer.from(asset.data).toString("utf8")) as {
      url?: unknown;
    };
    if (
      typeof parsed.url === "string" &&
      /^https?:\/\/.+/.test(parsed.url.trim())
    ) {
      return parsed.url.trim().replace(/\/$/, "");
    }
  } catch {
    // Fall back to env default
  }
  return defaultUrl;
}

export async function setConfiguredMlWorkerUrl(url: string): Promise<string> {
  const trimmed = url.trim().replace(/\/$/, "");
  if (!/^https?:\/\/.+/.test(trimmed)) {
    throw new Error("ML Worker URL must start with http:// or https://");
  }
  const store = getServerAssetStore();
  const payload = Buffer.from(JSON.stringify({ url: trimmed }, null, 2), "utf8");
  await store.put(ML_WORKER_SETTINGS_KEY, new Uint8Array(payload), {
    contentType: "application/json",
  });
  return trimmed;
}

export interface StoredAudioDetectionSettings {
  noiseGateDb: number;
}

export async function getAudioDetectionSettings(): Promise<StoredAudioDetectionSettings> {
  const store = getServerAssetStore();
  const asset = await store.get(AUDIO_DETECTION_SETTINGS_KEY);
  if (!asset) return { noiseGateDb: -50 };
  try {
    const parsed = JSON.parse(Buffer.from(asset.data).toString("utf8")) as {
      noiseGateDb?: unknown;
    };
    const db =
      typeof parsed.noiseGateDb === "number" && Number.isFinite(parsed.noiseGateDb)
        ? Math.max(-75, Math.min(-18, parsed.noiseGateDb))
        : -50;
    return { noiseGateDb: db };
  } catch {
    return { noiseGateDb: -50 };
  }
}

export async function setAudioDetectionSettings(
  settings: StoredAudioDetectionSettings,
): Promise<StoredAudioDetectionSettings> {
  const normalized: StoredAudioDetectionSettings = {
    noiseGateDb: Math.max(-75, Math.min(-18, Number(settings.noiseGateDb) || -50)),
  };
  const store = getServerAssetStore();
  const payload = Buffer.from(JSON.stringify(normalized, null, 2), "utf8");
  await store.put(AUDIO_DETECTION_SETTINGS_KEY, new Uint8Array(payload), {
    contentType: "application/json",
  });
  return normalized;
}

export async function getActiveDeviceProfileId(): Promise<string | null> {
  const store = getServerAssetStore();
  const asset = await store.get(ACTIVE_DEVICE_PREF_KEY);
  if (!asset) return null;
  try {
    const parsed = JSON.parse(Buffer.from(asset.data).toString("utf8")) as {
      activeProfileId?: unknown;
    };
    return typeof parsed.activeProfileId === "string"
      ? parsed.activeProfileId
      : null;
  } catch {
    return null;
  }
}

export async function setActiveDeviceProfileId(
  activeProfileId: string | null,
): Promise<void> {
  const store = getServerAssetStore();
  const payload = Buffer.from(
    JSON.stringify({ activeProfileId }, null, 2),
    "utf8",
  );
  await store.put(ACTIVE_DEVICE_PREF_KEY, new Uint8Array(payload), {
    contentType: "application/json",
  });
}

export async function getNamRigSettings(): Promise<NamRigConfig> {
  const store = getServerAssetStore();
  const asset = await store.get(NAM_RIG_SETTINGS_KEY);
  if (!asset) return { ...DEFAULT_NAM_RIG_CONFIG };
  try {
    const parsed = JSON.parse(Buffer.from(asset.data).toString("utf8")) as unknown;
    return NamRigConfigSchema.parse(parsed);
  } catch {
    return { ...DEFAULT_NAM_RIG_CONFIG };
  }
}

export async function setNamRigSettings(
  partial: Partial<NamRigConfig>,
): Promise<NamRigConfig> {
  const current = await getNamRigSettings();
  const next = NamRigConfigSchema.parse({
    ...current,
    ...partial,
  });
  const store = getServerAssetStore();
  const payload = Buffer.from(JSON.stringify(next, null, 2), "utf8");
  await store.put(NAM_RIG_SETTINGS_KEY, new Uint8Array(payload), {
    contentType: "application/json",
  });
  return next;
}

export async function resetNamRigSettings(): Promise<NamRigConfig> {
  const next: NamRigConfig = { ...DEFAULT_NAM_RIG_CONFIG };
  const store = getServerAssetStore();
  const payload = Buffer.from(JSON.stringify(next, null, 2), "utf8");
  await store.put(NAM_RIG_SETTINGS_KEY, new Uint8Array(payload), {
    contentType: "application/json",
  });
  return next;
}
