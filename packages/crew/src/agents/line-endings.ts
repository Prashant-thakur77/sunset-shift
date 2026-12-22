/**
 * OpenRewrite takes the line ending of the lines it writes from the whole project, not from the
 * file, so a file with LF only can come back with some lines in CRLF. Those lines have the same text
 * and count as new code. `keepLineEndings` gives a changed file the line endings of its base version
 * again; `restoreLineEndings` does so for the files of a worktree. Local and repeatable: the worktree
 * is a disposable copy below SUNSET_HOME.
 */
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compareCodeUnits } from "@sunset-shift/core";
import { createGitRunner } from "@sunset-shift/tools";
import { assertBaseCommit, type TreeGit } from "./codemod.js";

const LF = 0x0a;
const CR = 0x0d;
const NUL = 0x00;
const LF_BYTES = Buffer.from([LF]);
const CRLF_BYTES = Buffer.from([CR, LF]);

type Ending = "lf" | "crlf";

interface Line {
  /** The bytes of the line without its ending; a lone CR inside it is part of the text. */
  text: Buffer;
  ending: Ending | undefined;
}

function splitLines(bytes: Buffer): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== LF) continue;
    const crlf = i > start && bytes[i - 1] === CR;
    lines.push({ text: bytes.subarray(start, crlf ? i - 1 : i), ending: crlf ? "crlf" : "lf" });
    start = i + 1;
  }
  if (start < bytes.length) lines.push({ text: bytes.subarray(start), ending: undefined });
  return lines;
}

/**
 * `changed` with the line endings of `base`. With LF only in `base` every CRLF becomes LF; with CRLF
 * only every lone LF becomes CRLF. In a mixed `base` a line whose text occurs there with one kind of
 * ending only gets that ending, every other line the kind most lines of `base` have (LF on a tie).
 * `changed` is returned as it is when `base` has no line end or either side holds a NUL byte. Works
 * on bytes: the text is never decoded. Whether the file ends with a line end stays as in `changed`.
 */
export function keepLineEndings(base: Buffer, changed: Buffer): Buffer {
  if (base.includes(NUL) || changed.includes(NUL)) return changed;
  const baseLines = splitLines(base);
  let lf = 0;
  let crlf = 0;
  // Latin-1 maps each byte to one code unit: a key of the bytes, not a decoding of the text.
  const seen = new Map<string, Set<Ending>>();
  for (const line of baseLines) {
    if (line.ending === undefined) continue;
    if (line.ending === "lf") lf++;
    else crlf++;
    const key = line.text.toString("latin1");
    const kinds = seen.get(key) ?? new Set<Ending>();
    kinds.add(line.ending);
    seen.set(key, kinds);
  }
  if (lf + crlf === 0) return changed;
  const majority: Ending = crlf > lf ? "crlf" : "lf";
  const endingOf = (text: Buffer): Ending => {
    if (lf === 0 || crlf === 0) return majority;
    const kinds = seen.get(text.toString("latin1"));
    if (kinds?.size === 1) return kinds.has("crlf") ? "crlf" : "lf";
    return majority;
  };
  const parts: Buffer[] = [];
  for (const line of splitLines(changed)) {
    parts.push(line.text);
    if (line.ending !== undefined)
      parts.push(endingOf(line.text) === "crlf" ? CRLF_BYTES : LF_BYTES);
  }
  return Buffer.concat(parts);
}

/** `ls-tree -r` of a repository with some 100,000 files and a source blob each fit in 64 MiB. */
const BLOB_MAX_BUFFER = 64 * 1024 * 1024;
/** Reading the tree and a blob is local and takes seconds even in a large repository. */
const BLOB_TIMEOUT_MS = 60_000;
const latin1Runner = createGitRunner({
  timeoutMs: BLOB_TIMEOUT_MS,
  maxBuffer: BLOB_MAX_BUFFER,
  encoding: "latin1",
});

/** Git in a worktree whose output is decoded as Latin-1: every byte of a blob comes back as is. */
export const latin1Git: TreeGit = async (cwd, args) => (await latin1Runner({ cwd, args })).stdout;

/** A regular file mode of a tree entry: `100644` or `100755`, never a link or a submodule. */
const REGULAR_MODES: ReadonlySet<string> = new Set(["100644", "100755"]);

/** The blob ids of the regular files of `commit`, by path; `git` decodes its output as Latin-1. */
async function baseBlobs(dir: string, git: TreeGit, commit: string): Promise<Map<string, string>> {
  const out = await git(dir, ["ls-tree", "-r", "-z", "--full-tree", commit]);
  const blobs = new Map<string, string>();
  for (const entry of out.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, id] = entry.slice(0, tab).split(" ");
    if (mode === undefined || type !== "blob" || id === undefined || !REGULAR_MODES.has(mode))
      continue;
    // The path's bytes, read back as the UTF-8 the other git calls of the crew return.
    blobs.set(Buffer.from(entry.slice(tab + 1), "latin1").toString("utf8"), id);
  }
  return blobs;
}

/** Whether `path` below `realDir` is a regular file reached through no symbolic link. */
async function isPlainFile(realDir: string, path: string): Promise<boolean> {
  const full = join(realDir, path);
  try {
    const info = await lstat(full);
    return info.isFile() && (await realpath(full)) === full;
  } catch {
    return false;
  }
}

/**
 * Gives each path of `files` that is a regular file in `baseCommit` and in `dir` the line endings of
 * its base version, and writes it only when its bytes differ. Returns the paths written, in code unit
 * order. `git` must decode its output as Latin-1 ({@link latin1Git}) so a blob keeps its bytes.
 * Local and safe to repeat: a second run writes nothing.
 */
export async function restoreLineEndings(
  dir: string,
  git: TreeGit,
  baseCommit: string,
  files: readonly string[],
): Promise<string[]> {
  assertBaseCommit(baseCommit);
  if (files.length === 0) return [];
  const blobs = await baseBlobs(dir, git, baseCommit);
  const realDir = await realpath(dir);
  const written: string[] = [];
  for (const path of [...new Set(files)].sort(compareCodeUnits)) {
    const id = blobs.get(path);
    if (id === undefined || !(await isPlainFile(realDir, path))) continue;
    const base = Buffer.from(await git(dir, ["cat-file", "blob", id]), "latin1");
    const full = join(realDir, path);
    const changed = await readFile(full);
    const kept = keepLineEndings(base, changed);
    if (kept.equals(changed)) continue;
    await writeFile(full, kept);
    written.push(path);
  }
  return written;
}
