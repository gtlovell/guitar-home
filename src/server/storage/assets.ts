import path from "node:path";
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

const ACTIVE_DEVICE_PREF_KEY = "settings/active-device-profile.json";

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
