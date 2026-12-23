/**
 * `sunset recheck <owner/name> --base <sha> --head <sha> [--json]`: checks a finished patch afterwards.
 * Two worktrees of the repository's clone are made below `SUNSET_HOME/recheck/`, golden outputs of
 * every module are recorded on the old JDK at `--base` and compared on the new JDK at `--head`, and
 * one line is printed for each module. It needs no key, writes nothing outside SUNSET_HOME and
 * changes no state of a night. The clone is the one a night made; nothing is fetched.
 *
 * Exit codes: 0 same, 1 a difference or a failure, 2 wrong usage.
 */
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  javaHomeFor,
  type RecheckLine,
  recheckExit,
  recheckText,
  recheckTrees,
} from "@sunset-shift/challenger";
import { appendEvent, type CrewEvent, type EnvSource, sunsetPath } from "@sunset-shift/core";
import { createGitRunner, type GitRunner } from "@sunset-shift/tools";
import { parseGithub } from "./scan-command.js";

export const RECHECK_OK = 0;
export const RECHECK_FAILED = 1;
export const RECHECK_USAGE = 2;

export const RECHECK_USAGE_LINE =
  "usage: sunset recheck <owner/name> --base <sha> --head <sha> [--json]";

const COMMIT = /^[0-9a-f]{7,64}$/i;

export interface RecheckInput {
  repository: string;
  base: string;
  head: string;
  json: boolean;
  env: EnvSource;
  out: (text: string) => void;
  err: (text: string) => void;
  /** Local git commands only: 60 s and 16 MiB (the runner's defaults) cover a worktree of a big repository. */
  git?: GitRunner;
  /** Replaces the golden check of the two trees, for tests. */
  check?: (base: string, head: string, env: EnvSource) => Promise<RecheckLine[]>;
  emit?: (event: CrewEvent) => void;
}

/** A wrong argument, or undefined when the three are fine. */
export function recheckUsageProblem(
  repository: string | undefined,
  base: string | undefined,
  head: string | undefined,
): string | undefined {
  if (repository === undefined || parseGithub(repository) === undefined)
    return "recheck needs a repository as owner/name";
  if (base === undefined || !COMMIT.test(base)) return "recheck needs --base <sha>";
  if (head === undefined || !COMMIT.test(head)) return "recheck needs --head <sha>";
  return undefined;
}

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split("\n", 1)[0] ?? "";

const isDirectory = (path: string): Promise<boolean> =>
  stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );

/** The real check: the old JDK is `JAVA8_HOME`, the new one `JAVA17_HOME`. */
const realCheck = (base: string, head: string, env: EnvSource): Promise<RecheckLine[]> =>
  recheckTrees(base, head, {
    oldJavaHome: javaHomeFor(52, env),
    newJavaHome: javaHomeFor(61, env),
    emit: () => {},
  });

export async function runRecheckCommand(input: RecheckInput): Promise<number> {
  const emit =
    input.emit ??
    ((event: CrewEvent): void => {
      try {
        appendEvent(sunsetPath(["recheck", "events"], input.env), event, input.env);
      } catch {
        // An event that cannot be written must not stop a read-only check.
      }
    });
  const say = (kind: string, data?: CrewEvent["data"]): void =>
    emit({
      ts: new Date().toISOString(),
      epoch: new Date().toISOString().slice(0, 10),
      agent: "controller",
      kind,
      ...(data === undefined ? {} : { data }),
    });
  const fail = (kind: string, message: string, code: number): number => {
    say(kind, { message });
    input.err(`sunset recheck: ${message}\n`);
    return code;
  };
  const problem = recheckUsageProblem(input.repository, input.base, input.head);
  const github = parseGithub(input.repository);
  if (problem !== undefined || github === undefined)
    return fail("recheck_usage", problem ?? "bad repository", RECHECK_USAGE);

  const slug = `${github.owner}__${github.name}`;
  const clone = sunsetPath(["clones", slug], input.env);
  if (!(await isDirectory(clone)))
    return fail(
      "recheck_failed",
      `no clone of ${input.repository} below SUNSET_HOME`,
      RECHECK_FAILED,
    );
  const git = input.git ?? createGitRunner({ env: input.env });
  const work = sunsetPath(
    ["recheck", `${slug}-${input.base.slice(0, 12)}-${input.head.slice(0, 12)}`],
    input.env,
  );
  const trees = { base: join(work, "base"), head: join(work, "head") };
  /** Removes a worktree and its record; repeatable, also after a crash. Local scratch below SUNSET_HOME. */
  const remove = async (dir: string): Promise<void> => {
    await git({ args: ["worktree", "remove", "--force", dir], cwd: clone }).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
    await git({ args: ["worktree", "prune"], cwd: clone }).catch(() => undefined);
  };
  say("recheck_started", { repo: input.repository, base: input.base, head: input.head });
  try {
    await mkdir(work, { recursive: true });
    for (const [label, sha] of [
      ["base", input.base],
      ["head", input.head],
    ] as const) {
      await remove(trees[label]);
      await git({ args: ["worktree", "add", "--detach", trees[label], sha], cwd: clone });
      say("recheck_worktree_made", { label, sha });
    }
    const lines = await (input.check ?? realCheck)(trees.base, trees.head, input.env);
    input.out(
      input.json
        ? `${JSON.stringify({ repository: input.repository, base: input.base, head: input.head, modules: lines }, null, 2)}\n`
        : `${lines.map(recheckText).join("\n")}\n`,
    );
    const code = recheckExit(lines);
    say("recheck_done", { modules: lines.length, exit: code });
    return code;
  } catch (error) {
    return fail("recheck_failed", messageOf(error), RECHECK_FAILED);
  } finally {
    for (const label of ["base", "head"] as const) {
      try {
        await remove(trees[label]);
      } catch (error) {
        say("recheck_cleanup_failed", { label, message: messageOf(error) });
      }
    }
  }
}
