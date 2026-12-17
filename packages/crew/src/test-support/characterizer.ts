import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Manifest, MavenOptions, MavenResult, MavenRunner } from "@sunset-shift/challenger";
import type { ManifestKey, ManifestMemory } from "@sunset-shift/core";
import { ManifestConflictError, manifestKeyId } from "@sunset-shift/core";

/** A manifest with only what the Characterizer reads; `tag` makes its hash differ. */
export function fakeManifest(tag = "a"): Manifest {
  return {
    formatVersion: 1,
    inventory: { files: [], methods: [], errors: [] },
    settings: { flags: [] },
    results: { [`com.example.T#${tag}`]: { executed: 1, passed: 1, failed: 0, skipped: 0 } },
    totals: { executed: 1, passed: 1, failed: 0, skipped: 0 },
    failingBefore: [],
    classVersion: { observed: [52], target: 61, sourceClasses: [] },
  } as unknown as Manifest;
}

export function jacocoXml(
  covered: number,
  missed: number,
  classes: { name: string; missed: number }[] = [],
): string {
  const cls = classes
    .map(
      (c) =>
        `<class name="${c.name}"><counter type="LINE" missed="${c.missed}" covered="1"/></class>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd"><report name="m"><package name="com/example">${cls}</package><counter type="LINE" missed="${missed}" covered="${covered}"/></report>`;
}

export interface FakeBuild {
  /** Called for each JaCoCo run; its numbers go into the report. */
  coverage: () => { covered: number; missed: number; classes?: { name: string; missed: number }[] };
  exitCode?: number;
  outputTail?: string;
  calls: MavenOptions[];
}

/** A Maven runner that writes a JaCoCo report when asked for one. */
export function fakeMaven(build: FakeBuild): MavenRunner {
  return async (options): Promise<MavenResult> => {
    build.calls.push(options);
    const exitCode = build.exitCode ?? 0;
    if (exitCode === 0 && options.args.some((a) => a.endsWith(":report"))) {
      const c = build.coverage();
      const dir = join(options.cwd, "target", "site", "jacoco");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "jacoco.xml"), jacocoXml(c.covered, c.missed, c.classes));
    }
    return {
      exitCode,
      timedOut: false,
      durationMs: 1,
      reportFiles: [],
      results: {},
      outputTail: build.outputTail ?? "",
    };
  };
}

/** An in-memory write-once store with the contract of `createManifestMemory`. */
export function fakeMemory(): ManifestMemory & { records: Map<string, string[]> } {
  const records = new Map<string, string[]>();
  return {
    records,
    get: async (key: ManifestKey) => [...(records.get(manifestKeyId(key)) ?? [])],
    putFirst: async (key: ManifestKey, hash: string) => {
      const id = manifestKeyId(key);
      const stored = records.get(id);
      if (stored === undefined) {
        records.set(id, [hash]);
        return "written";
      }
      if (stored.length === 1 && stored[0] === hash) return "same";
      throw new ManifestConflictError(key, stored.join(","), hash);
    },
  };
}
