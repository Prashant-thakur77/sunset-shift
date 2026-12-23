/**
 * Builds the `sunset-shift` bundle: one ES module file for node22 that starts with a `#!` line and
 * is executable. `@sunset-shift/core` and `@sunset-shift/tools` are mapped to their small `scan.ts`
 * files, so Omega and the model SDKs never enter the bundle. Run by `node src/build.ts`.
 */
import { chmodSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const packages = resolve(here, "..", "..");

/** Where each workspace import is read from for the bundle. */
const ENTRIES: Readonly<Record<string, string>> = {
  "@sunset-shift/core": join(packages, "core", "src", "scan.ts"),
  "@sunset-shift/tools": join(packages, "tools", "src", "scan.ts"),
  "@sunset-shift/challenger": join(packages, "challenger", "src", "index.ts"),
};

const workspacePlugin: Plugin = {
  name: "sunset-shift-workspace",
  setup(b) {
    b.onResolve({ filter: /^@sunset-shift\/[a-z]+$/ }, (args) => {
      const path = ENTRIES[args.path];
      return path === undefined ? undefined : { path };
    });
  },
};

/** Writes the bundle to `outFile` and returns its path. */
export async function buildBundle(outFile: string): Promise<string> {
  await build({
    entryPoints: [join(here, "cli.ts")],
    outfile: outFile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    banner: { js: "#!/usr/bin/env node" },
    legalComments: "none",
    sourcemap: false,
    logLevel: "warning",
    plugins: [workspacePlugin],
  });
  chmodSync(outFile, 0o755);
  return outFile;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildBundle(join(here, "..", "dist", "cli.js"));
}
