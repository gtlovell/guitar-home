import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildAssetKey,
  MemoryAssetStore,
  normalizeAssetKey,
  type AssetStore,
} from "@/core";
import { NodeFsAssetStore } from "@/server/storage/fs-asset-store";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Asset key normalization", () => {
  it("normalizes safe hierarchical keys and rejects path traversal", () => {
    expect(buildAssetKey("stems", "song-1", "guitar.wav")).toBe(
      "stems/song-1/guitar.wav",
    );
    expect(() => normalizeAssetKey("../secret.wav")).toThrow();
    expect(() => normalizeAssetKey("audio/../etc/passwd")).toThrow();
    expect(() => normalizeAssetKey("")).toThrow();
    expect(() => normalizeAssetKey("audio/bad space.wav")).toThrow();
  });
});

function runAssetStoreContractSuite(
  name: string,
  createStore: () => AssetStore,
) {
  describe(`${name} contract`, () => {
    it("supports put, exists, get, list with prefix, and delete", async () => {
      const store = createStore();
      const audioBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
      const stemBytes = new Uint8Array([10, 20, 30, 40]);

      const audioKey = buildAssetKey("audio", "song-1", "mix.wav");
      const stemKey = buildAssetKey("stems", "song-1", "guitar.wav");

      const meta = await store.put(audioKey, audioBytes, {
        contentType: "audio/wav",
      });
      expect(meta.sizeBytes).toBe(8);
      expect(meta.contentType).toBe("audio/wav");

      await store.put(stemKey, stemBytes, { contentType: "audio/wav" });

      expect(await store.exists(audioKey)).toBe(true);
      expect(await store.exists("audio/missing.wav")).toBe(false);

      const loaded = await store.get(audioKey);
      expect(loaded).not.toBeNull();
      expect(Array.from(loaded!.data)).toEqual(Array.from(audioBytes));
      expect(loaded!.metadata.contentType).toBe("audio/wav");

      expect(await store.list()).toEqual([audioKey, stemKey]);
      expect(await store.list("stems")).toEqual([stemKey]);

      expect(await store.delete(audioKey)).toBe(true);
      expect(await store.delete(audioKey)).toBe(false);
      expect(await store.get(audioKey)).toBeNull();
    });
  });
}

runAssetStoreContractSuite("MemoryAssetStore", () => new MemoryAssetStore());
runAssetStoreContractSuite("NodeFsAssetStore", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guitar-home-assets-"));
  tempDirs.push(dir);
  return new NodeFsAssetStore(dir);
});
