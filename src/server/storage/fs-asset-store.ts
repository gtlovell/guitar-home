import fs from "node:fs/promises";
import path from "node:path";
import {
  normalizeAssetKey,
  type AssetMetadata,
  type AssetStore,
  type StoredAsset,
} from "@/core";

const META_SUFFIX = ".meta.json";

/**
 * Local filesystem AssetStore for Node/Next.js server routes and local studio persistence.
 */
export class NodeFsAssetStore implements AssetStore {
  public readonly kind = "node-fs" as const;
  private readonly rootDir: string;

  public constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolveSafePath(key: string): { filePath: string; metaPath: string; normalized: string } {
    const normalized = normalizeAssetKey(key);
    const filePath = path.resolve(this.rootDir, normalized);
    if (
      filePath !== this.rootDir &&
      !filePath.startsWith(`${this.rootDir}${path.sep}`)
    ) {
      throw new Error(`Resolved asset path escaped root directory: "${key}"`);
    }
    return {
      normalized,
      filePath,
      metaPath: `${filePath}${META_SUFFIX}`,
    };
  }

  public async put(
    key: string,
    data: Uint8Array,
    metadata: Omit<AssetMetadata, "sizeBytes" | "updatedAt"> = {},
  ): Promise<AssetMetadata> {
    const { filePath, metaPath } = this.resolveSafePath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, data);

    const fullMeta: AssetMetadata = {
      ...metadata,
      sizeBytes: data.byteLength,
      updatedAt: new Date().toISOString(),
    };
    await fs.writeFile(metaPath, JSON.stringify(fullMeta, null, 2), "utf8");
    return fullMeta;
  }

  public async get(key: string): Promise<StoredAsset | null> {
    const { normalized, filePath, metaPath } = this.resolveSafePath(key);
    try {
      const buffer = await fs.readFile(filePath);
      let metadata: AssetMetadata = { sizeBytes: buffer.byteLength };
      try {
        const metaRaw = await fs.readFile(metaPath, "utf8");
        metadata = JSON.parse(metaRaw) as AssetMetadata;
      } catch {
        // Metadata sidecar is optional
      }
      return {
        key: normalized,
        data: new Uint8Array(buffer),
        metadata,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  public async exists(key: string): Promise<boolean> {
    const { filePath } = this.resolveSafePath(key);
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  public async delete(key: string): Promise<boolean> {
    const { filePath, metaPath } = this.resolveSafePath(key);
    try {
      await fs.unlink(filePath);
      await fs.unlink(metaPath).catch(() => undefined);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return false;
      }
      throw error;
    }
  }

  public async list(prefix?: string): Promise<string[]> {
    const normalizedPrefix = prefix ? normalizeAssetKey(prefix) : null;
    const keys: string[] = [];

    const walk = async (dir: string, relBase: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return;
        }
        throw error;
      }

      for (const entry of entries) {
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, rel);
        } else if (entry.isFile() && !entry.name.endsWith(META_SUFFIX)) {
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

    await walk(this.rootDir, "");
    return keys.sort();
  }
}
