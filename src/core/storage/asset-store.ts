export type AssetCategory =
  | "audio"
  | "stems"
  | "recordings"
  | "videos"
  | "tabs"
  | "exports";

export interface AssetMetadata {
  contentType?: string;
  sizeBytes?: number;
  updatedAt?: string;
  custom?: Record<string, string>;
}

export interface StoredAsset {
  key: string;
  data: Uint8Array;
  metadata: AssetMetadata;
}

export interface AssetStore {
  readonly kind: "memory" | "node-fs" | "opfs";
  put(
    key: string,
    data: Uint8Array,
    metadata?: Omit<AssetMetadata, "sizeBytes" | "updatedAt">,
  ): Promise<AssetMetadata>;
  get(key: string): Promise<StoredAsset | null>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<boolean>;
  list(prefix?: string): Promise<string[]>;
}

const VALID_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]+$/;

/**
 * Validate and normalize an asset key to prevent path traversal across OPFS and Node FS.
 */
export function normalizeAssetKey(key: string): string {
  const trimmed = key.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) {
    throw new Error("Asset key cannot be empty");
  }
  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (
      !segment ||
      segment === "." ||
      segment === ".." ||
      !VALID_SEGMENT_PATTERN.test(segment)
    ) {
      throw new Error(`Invalid asset key segment: "${segment}"`);
    }
  }
  return segments.join("/");
}

/**
 * Build a namespaced asset key for a given media category and filename.
 */
export function buildAssetKey(category: AssetCategory, ...parts: string[]): string {
  return normalizeAssetKey([category, ...parts].join("/"));
}

/**
 * Pure in-memory AssetStore for unit tests and ephemeral contexts.
 */
export class MemoryAssetStore implements AssetStore {
  public readonly kind = "memory" as const;
  private readonly store = new Map<string, StoredAsset>();

  public async put(
    key: string,
    data: Uint8Array,
    metadata: Omit<AssetMetadata, "sizeBytes" | "updatedAt"> = {},
  ): Promise<AssetMetadata> {
    const normalized = normalizeAssetKey(key);
    const copy = new Uint8Array(data);
    const fullMeta: AssetMetadata = {
      ...metadata,
      sizeBytes: copy.byteLength,
      updatedAt: new Date().toISOString(),
    };
    this.store.set(normalized, {
      key: normalized,
      data: copy,
      metadata: fullMeta,
    });
    return fullMeta;
  }

  public async get(key: string): Promise<StoredAsset | null> {
    const normalized = normalizeAssetKey(key);
    const found = this.store.get(normalized);
    if (!found) return null;
    return {
      key: found.key,
      data: new Uint8Array(found.data),
      metadata: { ...found.metadata },
    };
  }

  public async exists(key: string): Promise<boolean> {
    return this.store.has(normalizeAssetKey(key));
  }

  public async delete(key: string): Promise<boolean> {
    return this.store.delete(normalizeAssetKey(key));
  }

  public async list(prefix?: string): Promise<string[]> {
    const normalizedPrefix = prefix ? normalizeAssetKey(prefix) : null;
    const keys: string[] = [];
    for (const key of this.store.keys()) {
      if (
        !normalizedPrefix ||
        key === normalizedPrefix ||
        key.startsWith(`${normalizedPrefix}/`)
      ) {
        keys.push(key);
      }
    }
    return keys.sort();
  }
}
