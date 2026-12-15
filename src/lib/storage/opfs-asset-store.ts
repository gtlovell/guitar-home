import {
  normalizeAssetKey,
  type AssetMetadata,
  type AssetStore,
  type StoredAsset,
} from "@/core";

const META_SUFFIX = ".meta.json";

export function isOpfsAvailable(): boolean {
  return (
    typeof navigator !== "undefined" &&
    "storage" in navigator &&
    typeof navigator.storage.getDirectory === "function"
  );
}

/**
 * Browser Origin Private File System (OPFS) AssetStore for local-first audio,
 * stems, DI recordings, and video files.
 */
export class OpfsAssetStore implements AssetStore {
  public readonly kind = "opfs" as const;

  public constructor(private readonly namespace = "guitar-home-assets") {}

  private async getRoot(): Promise<FileSystemDirectoryHandle> {
    if (!isOpfsAvailable()) {
      throw new Error("Origin Private File System (OPFS) is unavailable in this browser");
    }
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(this.namespace, { create: true });
  }

  private async resolveDirAndName(
    key: string,
    create: boolean,
  ): Promise<{
    normalized: string;
    dir: FileSystemDirectoryHandle;
    fileName: string;
  } | null> {
    const normalized = normalizeAssetKey(key);
    const segments = normalized.split("/");
    const fileName = segments.pop();
    if (!fileName) {
      throw new Error(`Invalid asset key: "${key}"`);
    }

    let dir = await this.getRoot();
    for (const seg of segments) {
      try {
        dir = await dir.getDirectoryHandle(seg, { create });
      } catch {
        if (!create) return null;
        throw new Error(`Failed to open OPFS directory "${seg}"`);
      }
    }
    return { normalized, dir, fileName };
  }

  public async put(
    key: string,
    data: Uint8Array,
    metadata: Omit<AssetMetadata, "sizeBytes" | "updatedAt"> = {},
  ): Promise<AssetMetadata> {
    const resolved = await this.resolveDirAndName(key, true);
    if (!resolved) {
      throw new Error(`Could not resolve OPFS path for "${key}"`);
    }
    const fileHandle = await resolved.dir.getFileHandle(resolved.fileName, {
      create: true,
    });
    const writable = await fileHandle.createWritable();
    await writable.write(new Uint8Array(data));
    await writable.close();

    const fullMeta: AssetMetadata = {
      ...metadata,
      sizeBytes: data.byteLength,
      updatedAt: new Date().toISOString(),
    };
    const metaHandle = await resolved.dir.getFileHandle(
      `${resolved.fileName}${META_SUFFIX}`,
      { create: true },
    );
    const metaWritable = await metaHandle.createWritable();
    await metaWritable.write(JSON.stringify(fullMeta));
    await metaWritable.close();

    return fullMeta;
  }

  public async get(key: string): Promise<StoredAsset | null> {
    const resolved = await this.resolveDirAndName(key, false);
    if (!resolved) return null;
    try {
      const fileHandle = await resolved.dir.getFileHandle(resolved.fileName);
      const file = await fileHandle.getFile();
      const buffer = new Uint8Array(await file.arrayBuffer());
      let metadata: AssetMetadata = { sizeBytes: buffer.byteLength };
      try {
        const metaHandle = await resolved.dir.getFileHandle(
          `${resolved.fileName}${META_SUFFIX}`,
        );
        const metaFile = await metaHandle.getFile();
        metadata = JSON.parse(await metaFile.text()) as AssetMetadata;
      } catch {
        // Optional sidecar
      }
      return { key: resolved.normalized, data: buffer, metadata };
    } catch {
      return null;
    }
  }

  public async exists(key: string): Promise<boolean> {
    const resolved = await this.resolveDirAndName(key, false);
    if (!resolved) return false;
    try {
      await resolved.dir.getFileHandle(resolved.fileName);
      return true;
    } catch {
      return false;
    }
  }

  public async delete(key: string): Promise<boolean> {
    const resolved = await this.resolveDirAndName(key, false);
    if (!resolved) return false;
    try {
      await resolved.dir.removeEntry(resolved.fileName);
      await resolved.dir
        .removeEntry(`${resolved.fileName}${META_SUFFIX}`)
        .catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  public async list(prefix?: string): Promise<string[]> {
    const normalizedPrefix = prefix ? normalizeAssetKey(prefix) : null;
    const keys: string[] = [];
    const root = await this.getRoot();

    const walk = async (
      dir: FileSystemDirectoryHandle,
      relBase: string,
    ): Promise<void> => {
      const entries = (
        dir as FileSystemDirectoryHandle & {
          entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
        }
      ).entries();

      for await (const [name, handle] of entries) {
        const rel = relBase ? `${relBase}/${name}` : name;
        if (handle.kind === "directory") {
          await walk(handle as FileSystemDirectoryHandle, rel);
        } else if (!name.endsWith(META_SUFFIX)) {
          if (
            !normalizedPrefix ||
            rel === normalizedPrefix ||
            rel.startsWith(`${normalizedPrefix}/`)
          ) {
            keys.push(rel);
          }
        }
      }
    };

    await walk(root, "");
    return keys.sort();
  }
}
