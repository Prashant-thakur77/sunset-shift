import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { FileMemoryStore } from "@future-agi/omega-memory";
import { describe, expect, it } from "vitest";
import {
  createManifestMemory,
  ManifestConflictError,
  type ManifestKey,
  manifestKeyId,
} from "./manifest-memory.js";
import { sunsetPath } from "./paths.js";

const KEY: ManifestKey = { repo: "acme/shop", module: "com.acme:core", baseCommit: "a".repeat(40) };
const H1 = "1".repeat(64);
const H2 = "2".repeat(64);

function storeFile(): string {
  const base = sunsetPath(["tests"]);
  mkdirSync(base, { recursive: true });
  return join(mkdtempSync(join(base, "manifest memory ")), "memory.json");
}

describe("manifest memory", () => {
  it("stores the first write, ignores the same hash and refuses another", async () => {
    const file = storeFile();
    const memory = createManifestMemory(file);
    expect(await memory.get(KEY)).toEqual([]);
    expect(await memory.putFirst(KEY, H1)).toBe("written");
    expect(await memory.putFirst(KEY, H1)).toBe("same");
    const error = await memory.putFirst(KEY, H2).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ManifestConflictError);
    expect((error as Error).message).toContain(H1);
    expect((error as Error).message).toContain(H2);
    // A new instance on the same file sees the record.
    expect(await createManifestMemory(file).get(KEY)).toEqual([H1]);
  });

  it("keeps keys apart and rejects a malformed hash", async () => {
    const memory = createManifestMemory(storeFile());
    await memory.putFirst(KEY, H1);
    const other = { ...KEY, baseCommit: "b".repeat(40) };
    expect(await memory.get(other)).toEqual([]);
    expect(await memory.putFirst(other, H2)).toBe("written");
    await expect(memory.putFirst(KEY, "nothex")).rejects.toThrow("64 hex");
  });

  it("shows a record added behind its back as a second hash", async () => {
    const file = storeFile();
    const memory = createManifestMemory(file);
    await memory.putFirst(KEY, H1);
    await new FileMemoryStore(file).put({
      kind: "semantic",
      scope: "global",
      content: "forged",
      tags: ["sunset:manifest", manifestKeyId(KEY), `hash:${H2}`],
      importance: 1,
    });
    expect((await memory.get(KEY)).sort()).toEqual([H1, H2]);
    await expect(memory.putFirst(KEY, H1)).rejects.toBeInstanceOf(ManifestConflictError);
  });
});
