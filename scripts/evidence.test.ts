import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../packages/core/src/test-support/harness.js";
import type { CrewEvent } from "../packages/core/src/types.js";
import {
  type EvidenceCache,
  GitHubReader,
  ghRunner,
  type MainDeps,
  main,
  parseArgs,
  parseGitar,
  parseTirionRuns,
} from "./evidence.js";

afterEach(() => vi.restoreAllMocks());

const REPO = "acme/widgets";
const URL = `https://github.com/${REPO}`;
const page = (path: string): string =>
  `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=1`;

function check(name: string, conclusion: string, title?: string): Record<string, unknown> {
  const sonar = title !== undefined;
  return {
    name,
    conclusion,
    completed_at: "2027-01-01T00:00:00Z",
    app: { slug: sonar ? "sonarqubecloud" : "github-actions" },
    output: { title: sonar ? `${title}\nmore detail` : null },
  };
}

const pass = [
  check("check", "success"),
  check("SonarQube Cloud", "success", "Quality Gate passed"),
];

interface FixturePr {
  number: number;
  title: string;
  merged: boolean;
  commits: { sha: string; time: string; checks: Record<string, unknown>[] }[];
  comments?: { login: string; body: string; created_at: string }[];
}

function buildCache(prs: FixturePr[]): EvidenceCache {
  const entries: Record<string, unknown> = {};
  entries[page(`repos/${REPO}/pulls?state=all`)] = prs.map((pr) => ({
    number: pr.number,
    title: pr.title,
    state: pr.merged ? "closed" : "open",
    merged_at: pr.merged ? "2027-01-02T00:00:00Z" : null,
    head: { ref: `branch-${pr.number}` },
  }));
  for (const pr of prs) {
    entries[page(`repos/${REPO}/pulls/${pr.number}/commits`)] = pr.commits.map((c) => ({
      sha: c.sha,
      commit: { committer: { date: c.time } },
    }));
    for (const c of pr.commits) {
      entries[page(`repos/${REPO}/commits/${c.sha}/check-runs`)] = {
        total_count: c.checks.length,
        check_runs: c.checks,
      };
    }
    entries[page(`repos/${REPO}/issues/${pr.number}/comments`)] = (pr.comments ?? []).map((c) => ({
      user: { login: c.login },
      body: c.body,
      created_at: c.created_at,
    }));
  }
  return { repo: REPO, entries };
}

const gitarBody = (label: string, closed: number, total: number): string =>
  `## Code Review <kbd>${label}</kbd> <kbd>${closed} closed / ${total} findings</kbd>`;

const sha = (c: string): string => c.repeat(40);

const fixture = buildCache([
  {
    number: 1,
    title: "Gate failed first",
    merged: true,
    commits: [
      {
        sha: sha("a"),
        time: "2027-01-01T01:00:00Z",
        checks: [
          check("check", "success"),
          check("SonarQube Cloud", "failure", "Quality Gate failed"),
        ],
      },
      { sha: sha("b"), time: "2027-01-01T02:00:00Z", checks: [] },
      { sha: sha("c"), time: "2027-01-01T03:00:00Z", checks: pass },
    ],
  },
  {
    number: 2,
    title: "Gitar findings | fixed",
    merged: true,
    commits: [
      { sha: sha("d"), time: "2027-01-01T01:00:00Z", checks: pass },
      { sha: sha("e"), time: "2027-01-01T05:00:00Z", checks: pass },
    ],
    comments: [
      {
        login: "someone",
        body: gitarBody("Changes requested", 0, 9),
        created_at: "2027-01-01T00:30:00Z",
      },
      {
        login: "Gitar-Bot",
        body: gitarBody("Changes requested", 0, 3),
        created_at: "2027-01-01T02:00:00Z",
      },
      { login: "gitar-bot", body: "thanks", created_at: "2027-01-01T03:00:00Z" },
      {
        login: "gitar-bot",
        body: gitarBody("Approved with suggestions", 3, 3),
        created_at: "2027-01-01T06:00:00Z",
      },
    ],
  },
  {
    number: 3,
    title: "Clean",
    merged: true,
    commits: [{ sha: sha("f"), time: "2027-01-01T01:00:00Z", checks: pass }],
  },
  {
    number: 4,
    title: "Merged with a failing gate",
    merged: true,
    commits: [
      {
        sha: sha("9"),
        time: "2027-01-01T01:00:00Z",
        checks: [
          check("check", "success"),
          check("SonarQube Cloud", "failure", "Quality Gate failed"),
        ],
      },
    ],
  },
]);

const RUNS = [
  "| Finished (UTC) | Brief | What for | Session | Model | Result | Session cost |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| 2027-01-01 00:00 | `001` run 1 | task `tasks/001` | `sess_aaaa` | m | success | $1.00 |",
  `| 2027-01-01 02:30 | \`pr1-fix\` run 1 | fixes on [#1](${URL}/pull/1) | \`sess_1111\` | m | success | $0.20 |`,
  `| 2027-01-01 04:00 | \`pr2-fix\` run 1 | fixes on [#2](${URL}/pull/2) | \`sess_2222\` | m | success | $0.30 |`,
].join("\n");

function workspace(cache: EvidenceCache): string {
  const dir = scratchDir("evidence");
  mkdirSync(join(dir, "docs"), { recursive: true });
  writeFileSync(join(dir, "docs", "tirion-runs.md"), RUNS);
  writeFileSync(join(dir, "cache.json"), JSON.stringify(cache));
  return dir;
}

function runMain(
  argv: string[],
  dir: string,
  events: CrewEvent[] = [],
  deps: MainDeps = {
    run: () => {
      throw new Error("no network in tests");
    },
  },
): number {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  return main(argv, {
    cwd: dir,
    now: () => new Date("2027-01-03T00:00:00Z"),
    emit: (event) => events.push(event),
    env: {},
    ...deps,
  });
}

describe("evidence", () => {
  it("writes the summary and a row per stopped pull request from a cache", () => {
    const dir = workspace(fixture);
    const events: CrewEvent[] = [];
    expect(runMain(["--repo", REPO, "--from-cache", "cache.json"], dir, events)).toBe(0);
    const md = readFileSync(join(dir, "docs", "EVIDENCE.md"), "utf8");
    expect(md).toContain(
      "Of 4 pull requests, SonarQube's gate failed 1 before they merged, CI failed 0, Gitar raised findings on 1; Tirion runs fixed 2 of them; 1 merged pull request ended without a passing gate: " +
        `[#4](${URL}/pull/4).`,
    );
    expect(md).not.toContain("every merged pull request");
    expect(md).toContain("the first reviewed commit (the earliest commit with any CI");
    const rows = md.split("\n").filter((line) => line.startsWith("| [#"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBe(
      `| [#1](${URL}/pull/1) Gate failed first | SonarQube | none | pr1-fix run 1 ([\`sess_1111\`](tirion-runs.md)) | ` +
        `[\`bbbbbbb\`](${URL}/commit/${sha("b")}) [\`ccccccc\`](${URL}/commit/${sha("c")}) | ` +
        "SonarQube Cloud: success, Quality Gate passed; check: success | yes, 2027-01-02 |",
    );
    expect(rows[1]).toContain(
      `[#2](${URL}/pull/2) Gitar findings \\| fixed | Gitar review | 3; last: Approved with suggestions |`,
    );
    expect(rows[1]).toContain("[`sess_2222`](tirion-runs.md)");
    expect(rows[1]).toContain(`[\`eeeeeee\`](${URL}/commit/${sha("e")})`);
    expect(rows[1]).not.toContain("ddddddd");
    expect(md).not.toContain("[#3]");
    expect(md).toContain(
      `Generated 2027-01-03T00:00:00.000Z from [${REPO}](${URL}) by \`pnpm evidence\`.`,
    );
    expect(events.map((e) => e.kind)).toEqual([
      "evidence.started",
      "evidence.read",
      "evidence.written",
    ]);
  });

  it("dates fix commits from the first reviewed commit when Gitar's only comment is last", () => {
    const late = buildCache([
      {
        number: 2,
        title: "Gitar comment replaced on each push",
        merged: true,
        commits: [
          { sha: sha("7"), time: "2027-01-01T03:15:00Z", checks: pass },
          { sha: sha("8"), time: "2027-01-01T03:24:00Z", checks: [] },
          { sha: sha("6"), time: "2027-01-01T03:34:00Z", checks: pass },
        ],
        comments: [
          {
            login: "gitar-bot",
            body: gitarBody("Approved with suggestions", 2, 2),
            created_at: "2027-01-01T03:45:00Z",
          },
        ],
      },
    ]);
    const dir = workspace(late);
    expect(runMain(["--repo", REPO, "--from-cache", "cache.json"], dir)).toBe(0);
    const md = readFileSync(join(dir, "docs", "EVIDENCE.md"), "utf8");
    expect(md).toContain("Gitar raised findings on 1; Tirion runs fixed 1 of them");
    expect(md).toContain("Gitar keeps only its latest comment");
    const rows = md.split("\n").filter((line) => line.startsWith("| [#"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain(
      `| [\`8888888\`](${URL}/commit/${sha("8")}) [\`6666666\`](${URL}/commit/${sha("6")}) |`,
    );
    expect(rows[0]).not.toContain("7777777");
  });

  it("names every merged pull request passing when all gates passed, and saves the cache", () => {
    const passing = buildCache([
      {
        number: 5,
        title: "CI stop",
        merged: true,
        commits: [
          { sha: sha("1"), time: "2027-01-01T01:00:00Z", checks: [check("java", "failure")] },
          { sha: sha("2"), time: "2027-01-01T02:00:00Z", checks: pass },
        ],
      },
    ]);
    const dir = workspace(passing);
    const argv = [
      "--repo",
      REPO,
      "--from-cache",
      "cache.json",
      "--save-cache",
      "out/again.json",
      "--out",
      "x/E.md",
    ];
    expect(runMain(argv, dir)).toBe(0);
    const md = readFileSync(join(dir, "x", "E.md"), "utf8");
    expect(md).toContain(
      "Of 1 pull requests, SonarQube's gate failed 0 before they merged, CI failed 1, Gitar raised findings on 0; Tirion runs fixed 0 of them, and every merged pull request ended with the gate passed.",
    );
    expect(md).toContain("| CI | none | none |");
    const saved = JSON.parse(readFileSync(join(dir, "out", "again.json"), "utf8")) as EvidenceCache;
    expect(saved).toEqual(passing);
  });

  it("fails with an event on bad arguments, a missing answer or another repository", () => {
    const dir = workspace(fixture);
    const events: CrewEvent[] = [];
    expect(runMain(["--repo", "not a repo"], dir, events)).toBe(2);
    expect(runMain(["--bogus", "x"], dir, events)).toBe(2);
    expect(runMain(["--repo", REPO], dir, events)).toBe(1);
    expect(runMain(["--repo", "other/repo", "--from-cache", "cache.json"], dir, events)).toBe(1);
    writeFileSync(join(dir, "partial.json"), JSON.stringify({ repo: REPO, entries: {} }));
    expect(runMain(["--repo", REPO, "--from-cache", "partial.json"], dir, events)).toBe(1);
    const failures = events.filter((e) => e.kind === "evidence.failed");
    expect(failures.map((e) => e.data?.step)).toEqual([
      "arguments",
      "arguments",
      "github",
      "cache",
      "github",
    ]);
  });

  it("refuses a cache whose entries are not an object, without calling gh", () => {
    const dir = workspace(fixture);
    const events: CrewEvent[] = [];
    const run = vi.fn((): string => "[]");
    for (const [name, body] of [
      ["null.json", { repo: REPO, entries: null }],
      ["list.json", { repo: REPO, entries: [] }],
      ["bare.json", null],
    ] as const) {
      writeFileSync(join(dir, name), JSON.stringify(body));
      expect(runMain(["--repo", REPO, "--from-cache", name], dir, events, { run })).toBe(2);
    }
    expect(run).not.toHaveBeenCalled();
    const errors = vi.mocked(console.error).mock.calls.map((call) => String(call[0]));
    expect(errors[0]).toContain("null.json");
    expect(events.map((e) => [e.kind, e.data?.step])).toEqual([
      ["evidence.started", undefined],
      ["evidence.failed", "cache"],
      ["evidence.started", undefined],
      ["evidence.failed", "cache"],
      ["evidence.started", undefined],
      ["evidence.failed", "cache"],
    ]);
    writeFileSync(join(dir, "partial.json"), JSON.stringify({ repo: REPO, entries: {} }));
    expect(runMain(["--repo", REPO, "--from-cache", "partial.json"], dir, events, { run })).toBe(1);
    expect(run).not.toHaveBeenCalled();
    expect(events.at(-1)?.data?.error).toContain("cache has no answer for repos/");
  });

  it("escapes a Gitar label so the row keeps its columns", () => {
    const odd = buildCache([
      {
        number: 7,
        title: "Odd label",
        merged: true,
        commits: [{ sha: sha("3"), time: "2027-01-01T01:00:00Z", checks: pass }],
        comments: [
          { login: "gitar-bot", body: gitarBody("Needs | work\nnow", 0, 2), created_at: "x" },
        ],
      },
    ]);
    const dir = workspace(odd);
    expect(runMain(["--repo", REPO, "--from-cache", "cache.json"], dir)).toBe(0);
    const md = readFileSync(join(dir, "docs", "EVIDENCE.md"), "utf8");
    const header = md.split("\n").find((line) => line.startsWith("| PR |")) ?? "";
    const rows = md.split("\n").filter((line) => line.startsWith("| [#"));
    expect(rows).toHaveLength(1);
    const columns = (line: string): number => line.split("|").length - line.split("\\|").length;
    expect(columns(rows[0] ?? "")).toBe(columns(header));
    expect(rows[0]).toContain("| 2; last: Needs \\| work now |");
  });

  it("refuses a relative or missing --gh and EVIDENCE_GH with exit 2", () => {
    const dir = workspace(fixture);
    const events: CrewEvent[] = [];
    const errors: string[] = [];
    expect(runMain(["--repo", REPO, "--gh", "bin/gh"], dir, events)).toBe(2);
    expect(runMain(["--repo", REPO, "--gh", join(dir, "no-such-gh")], dir, events)).toBe(2);
    expect(runMain(["--repo", REPO, "--gh", join(dir, "docs")], dir, events)).toBe(2);
    expect(
      runMain(["--repo", REPO], dir, events, { env: { EVIDENCE_GH: "gh" }, run: () => "[]" }),
    ).toBe(2);
    for (const call of vi.mocked(console.error).mock.calls) errors.push(String(call[0]));
    expect(errors.every((message) => message.includes("--gh"))).toBe(true);
    expect(errors.some((message) => message.includes("no-such-gh"))).toBe(false);
    expect(events.map((e) => [e.kind, e.data?.step])).toEqual(
      Array.from({ length: 4 }, () => ["evidence.failed", "arguments"]),
    );
    expect(() => parseArgs(["--repo", REPO, "--gh", "gh"])).toThrow(/--gh .*absolute/);
    expect(() => parseArgs(["--repo", REPO], { EVIDENCE_GH: join(dir, "nope") })).toThrow(
      /--gh .*existing file/,
    );
  });

  it("runs the gh given by --gh or EVIDENCE_GH through the injected runner", () => {
    const dir = workspace(fixture);
    const gh = resolve(dir, "my-gh");
    const other = resolve(dir, "env-gh");
    writeFileSync(gh, "");
    writeFileSync(other, "");
    const calls: [string, readonly string[]][] = [];
    const exec = (program: string, args: readonly string[]): string => {
      calls.push([program, args]);
      return "[]";
    };
    const events: CrewEvent[] = [];
    expect(runMain(["--repo", REPO, "--gh", gh], dir, events, { exec })).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(([program, args]) => program === gh && args[0] === "api")).toBe(true);
    expect(events[0]?.data?.gh).toBe("given");
    calls.length = 0;
    expect(runMain(["--repo", REPO], dir, [], { exec, env: { EVIDENCE_GH: other } })).toBe(0);
    expect(calls.every(([program]) => program === other)).toBe(true);
    calls.length = 0;
    expect(
      runMain(["--repo", REPO, "--gh", gh], dir, [], { exec, env: { EVIDENCE_GH: other } }),
    ).toBe(0);
    expect(calls.every(([program]) => program === gh)).toBe(true);
    expect(ghRunner(gh, exec)("repos/a/b")).toBe("[]");
    expect(calls.at(-1)).toEqual([gh, ["api", "repos/a/b"]]);
  });

  it("parses Gitar comments, Tirion rows, arguments and paged reads", () => {
    expect(parseGitar("no review here")).toBeNull();
    expect(parseGitar("Code Review with no label")).toBeNull();
    expect(parseGitar("<kbd>early</kbd> Code Review <kbd>Approved</kbd>")).toEqual({
      label: "Approved",
      findings: 0,
    });
    expect(parseGitar("Code Review <kbd>A</kbd> 1 closed / 1 finding")?.findings).toBe(1);
    expect(parseGitar("Code Review <kbd>A</kbd> x closed / 4 findings")?.findings).toBe(0);
    expect(parseGitar("Code Review <kbd>A</kbd> 1 closed / x, 2 closed / 5 findings")).toEqual({
      label: "A",
      findings: 5,
    });
    expect(parseGitar("Code Review <kbd>A</kbd> 1 closed / 3 issues")?.findings).toBe(0);
    expect(parseTirionRuns(RUNS).map((run) => [run.pr, run.name, run.session, run.cost])).toEqual([
      [1, "pr1-fix run 1", "sess_1111", "$0.20"],
      [2, "pr2-fix run 1", "sess_2222", "$0.30"],
    ]);
    expect(parseArgs(["--", "--repo", REPO])).toEqual({ repo: REPO, out: "docs/EVIDENCE.md" });
    expect(() => parseArgs(["--repo"])).toThrow(/incomplete/);
    const calls: string[] = [];
    const reader = new GitHubReader(null, (path) => {
      calls.push(path);
      return JSON.stringify(
        path.endsWith("page=1") ? Array.from({ length: 100 }, (_, i) => i) : [100],
      );
    });
    expect(reader.list("repos/a/b/pulls")).toHaveLength(101);
    expect(calls).toEqual([
      "repos/a/b/pulls?per_page=100&page=1",
      "repos/a/b/pulls?per_page=100&page=2",
    ]);
    expect(Object.keys(reader.entries)).toEqual(calls);
  });
});
