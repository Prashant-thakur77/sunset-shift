/**
 * Write-once memory for manifest hashes, kept in an Omega `FileMemoryStore`. The key is the module
 * identity (repo, module, base commit). The write gate of {@link createManifestMemory} accepts only
 * the first write for a key: the same hash again is a no-op, another hash is a
 * {@link ManifestConflictError} naming both hashes. Records are never updated or deleted here.
 */
import { FileMemoryStore, type MemoryRecord } from "@future-agi/omega-memory";
import { ensureStoreKey } from "./approvals.js";

export interface ManifestKey {
  repo: string;
  module: string;
  baseCommit: string;
}

/** The stable text form of a key, used as the record's tag. */
export const manifestKeyId = (key: ManifestKey): string =>
  JSON.stringify([key.repo, key.module, key.baseCommit]);

export interface ManifestMemory {
  /** Every hash stored for the key: none before the first write, one afterwards. */
  get(key: ManifestKey): Promise<string[]>;
  /** The write gate: stores the first hash for a key. Same hash: `"same"`. Another: throws. */
  putFirst(key: ManifestKey, hash: string): Promise<"written" | "same">;
}

export class ManifestConflictError extends Error {
  constructor(
    readonly key: ManifestKey,
    readonly storedHash: string,
    readonly newHash: string,
    /** The base commit of the stored file, when it is not the key's. */
    readonly storedBaseCommit?: string,
  ) {
    super(
      `manifest for ${key.repo} ${key.module} at ${key.baseCommit} already stored with hash ${storedHash}${
        storedBaseCommit !== undefined && storedBaseCommit !== key.baseCommit
          ? ` (the stored file is for base commit ${storedBaseCommit})`
          : ""
      }; the new capture has hash ${newHash}`,
    );
  }
}

const TAG = "sunset:manifest";
const HASH = /^[0-9a-f]{64}$/;

function hashesOf(records: readonly MemoryRecord[], id: string): string[] {
  const hashes: string[] = [];
  for (const record of records) {
    if (!record.tags.includes(TAG) || !record.tags.includes(id)) continue;
    const hash = record.tags.find((t) => t.startsWith("hash:"))?.slice(5) ?? "";
    hashes.push(hash);
  }
  return hashes;
}

/**
 * The store file lives at `filePath` (below `SUNSET_HOME`). The hash is a tag, not content, so the
 * store's own secret and PII screen cannot rewrite it. The store is encrypted: the store key is set
 * first, in `process.env` where Omega reads it, so the store is never written with another key than
 * the one the process keeps. The entry points set it already; this is the second guard.
 */
export function createManifestMemory(filePath: string): ManifestMemory {
  ensureStoreKey();
  const store = new FileMemoryStore(filePath);
  // Writes of one process go one after another, so the check and the put cannot interleave.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
  const read = async (key: ManifestKey): Promise<string[]> =>
    hashesOf(await store.list("global"), manifestKeyId(key));
  return {
    get: (key) => read(key),
    putFirst: (key, hash) =>
      serial(async () => {
        if (!HASH.test(hash)) throw new Error("manifest hash must be 64 hex digits");
        const stored = await read(key);
        const first = stored[0];
        if (first !== undefined) {
          if (stored.length === 1 && first === hash) return "same";
          throw new ManifestConflictError(key, stored.join(","), hash);
        }
        await store.put({
          kind: "semantic",
          scope: "global",
          content: `manifest of ${key.module} at ${key.baseCommit}`,
          tags: [TAG, manifestKeyId(key), `hash:${hash}`],
          importance: 1,
        });
        return "written";
      }),
  };
}
