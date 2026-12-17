/**
 * Review instructions for a target repository: `target-templates/.gitar/` plus the pack's `gitar/`
 * files, pushed in their own commit to the fork's base branch before the first pull request, once
 * per repository and content (idempotent by content hash).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { type CrewContext, effectKey } from "@sunset-shift/core";
import type { GithubClient } from "./client.js";

export interface TemplateFile {
  path: string;
  content: string;
}

export const TEMPLATE_MARKER_FILE = ".gitar/sunset-shift-templates.sha256";

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir).sort(byCodeUnit)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/** The files to push: `<root>/target-templates/.gitar/**` and `<packDir>/gitar/*` under `.gitar/review/`. */
export function collectTemplates(root: string, packDir: string): TemplateFile[] {
  const base = join(root, "target-templates");
  const files: TemplateFile[] = walk(join(base, ".gitar")).map((file) => ({
    path: relative(base, file).split(sep).join("/"),
    content: readFileSync(file, "utf8"),
  }));
  for (const file of walk(join(packDir, "gitar"))) {
    files.push({
      path: `.gitar/review/${relative(join(packDir, "gitar"), file).split(sep).join("/")}`,
      content: readFileSync(file, "utf8"),
    });
  }
  return files.sort((a, b) => byCodeUnit(a.path, b.path));
}

export function templatesHash(files: readonly TemplateFile[]): string {
  const hash = createHash("sha256");
  for (const f of [...files].sort((a, b) => byCodeUnit(a.path, b.path))) {
    hash.update(f.path).update("\0").update(f.content).update("\0");
  }
  return hash.digest("hex");
}

/** Pushes the templates to `baseBranch` once per content; a second call finds the marker file. */
export async function pushTemplates(
  ctx: CrewContext,
  client: GithubClient,
  baseBranch: string,
  files: readonly TemplateFile[],
): Promise<{ sha: string; hash: string }> {
  if (files.length === 0) throw new Error("no review templates to push");
  const hash = templatesHash(files);
  const marker = `sunset-shift:templates:${hash}`;
  const { sha } = await client.pushFiles(ctx, {
    key: effectKey({
      repo: client.repo,
      module: "(templates)",
      patchHash: hash,
      action: "push_templates",
    }),
    branch: baseBranch,
    message: "Add Gitar review instructions for the migration",
    files,
    markerFile: TEMPLATE_MARKER_FILE,
    marker,
  });
  return { sha, hash };
}
