import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareCodeUnits } from "./compare.js";
import {
  attemptCapUsd,
  autonomySettings,
  ConfigError,
  loadConfig,
  MAX_SESSION_USD,
  parseBudget,
  parseNightly,
  parseRoster,
  sessionCapUsd,
} from "./config.js";
import { sunsetPath } from "./paths.js";

const budget = { nightUsd: 25, repoUsd: 5 };
const nightly = {
  timezone: "Europe/London",
  start: "22:00",
  end: "05:00",
  maxModulesPerNight: 20,
  maxAttemptsPerModule: 3,
  maxEnvironmentRetries: 2,
  parallelModules: 1,
};
const roster = `repos:
  - repo: example-org/billing-service
    packs: [java17, junit5]
    branch: main
    skipModules: [legacy-reports]
`;

function configError(run: () => unknown): ConfigError {
  try {
    run();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error("expected a ConfigError");
}

let dir: string;

beforeEach(async () => {
  const base = sunsetPath(["tmp"]);
  await mkdir(base, { recursive: true });
  dir = await mkdtemp(join(base, "config-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeConfig(files: { budget?: unknown; roster?: string; nightly?: unknown }) {
  await writeFile(join(dir, "budget.json"), JSON.stringify(files.budget ?? budget));
  await writeFile(join(dir, "roster.yml"), files.roster ?? roster);
  await writeFile(join(dir, "nightly.json"), JSON.stringify(files.nightly ?? nightly));
}

describe("loadConfig", () => {
  it("loads a valid config", async () => {
    await writeConfig({});
    const config = await loadConfig(dir, {});
    expect(config.budget).toEqual(budget);
    expect(config.nightly).toEqual({ ...nightly, minLineCoverage: 0.4 });
    expect(config.roster.repos).toEqual([
      {
        repo: "example-org/billing-service",
        packs: ["java17", "junit5"],
        branch: "main",
        skipModules: ["legacy-reports"],
      },
    ]);
  });

  it("rejects the shipped budget until the owner sets the caps", async () => {
    const repoConfig = join(import.meta.dirname, "..", "..", "..", "config");
    await expect(loadConfig(repoConfig, {})).rejects.toThrow(
      /budget\.json: nightUsd: nightly cap is not set; set nightUsd in .*budget\.json or NIGHT_BUDGET_USD/,
    );
  });

  it("takes caps from the environment", async () => {
    const repoConfig = join(import.meta.dirname, "..", "..", "..", "config");
    const config = await loadConfig(repoConfig, { NIGHT_BUDGET_USD: "30", REPO_BUDGET_USD: "6" });
    expect(config.budget).toEqual({ nightUsd: 30, repoUsd: 6 });
  });

  it("ships 5 attempts and 2 parallel modules, and a session still gets $0.80 of an $8 cap", async () => {
    const repoConfig = join(import.meta.dirname, "..", "..", "..", "config");
    const config = await loadConfig(repoConfig, { NIGHT_BUDGET_USD: "30", REPO_BUDGET_USD: "8" });
    expect(config.nightly.maxAttemptsPerModule).toBe(5);
    expect(config.nightly.parallelModules).toBe(2);
    const cap = sessionCapUsd(config.budget.repoUsd, config.nightly.maxAttemptsPerModule);
    expect(cap).toBeCloseTo(0.8, 10);
    expect(cap).toBeGreaterThanOrEqual(0.8 - 1e-9);
    expect(sessionCapUsd(8, 0)).toBe(4);
  });

  it("gives an attempt what is left over the attempts left plus one, within its bounds", () => {
    const base = { fixedUsd: 0.8, openModules: 1, repoLeftUsd: 8, nightLeftUsd: 30 };
    // $8 and five attempts: the first gets $1.33.
    const first = attemptCapUsd({ ...base, attemptsLeft: 5 });
    expect(first).toMatchObject({ capUsd: 1.333333, fixedUsd: 0.8, leftUsd: 8, rule: "share" });
    // A cheap first attempt leaves more for the second.
    const second = attemptCapUsd({ ...base, attemptsLeft: 4, repoLeftUsd: 8 - 0.18 - 0 });
    expect(second.capUsd).toBeGreaterThan(first.capUsd);
    expect(second.capUsd).toBeCloseTo(7.82 / 5, 5);
    // Never below the fixed value unless less is left.
    expect(attemptCapUsd({ ...base, attemptsLeft: 5, repoLeftUsd: 3 })).toMatchObject({
      capUsd: 0.8,
      rule: "fixed",
    });
    expect(attemptCapUsd({ ...base, attemptsLeft: 1, repoLeftUsd: 0.5 })).toMatchObject({
      capUsd: 0.5,
      rule: "left",
    });
    // The night's budget left counts too, the lower winning.
    expect(attemptCapUsd({ ...base, attemptsLeft: 1, nightLeftUsd: 0.3 }).capUsd).toBe(0.3);
    // Never above MAX_SESSION_USD.
    expect(attemptCapUsd({ ...base, attemptsLeft: 1, repoLeftUsd: 20 })).toMatchObject({
      capUsd: MAX_SESSION_USD,
      rule: "max_session",
    });
    expect(attemptCapUsd({ ...base, attemptsLeft: 1, repoLeftUsd: -1 }).capUsd).toBe(0);
  });

  it("divides what is left among the repository's unfinished modules first", () => {
    const base = { fixedUsd: 0.5, attemptsLeft: 3, repoLeftUsd: 16, nightLeftUsd: 30 };
    expect(attemptCapUsd({ ...base, openModules: 2 }).capUsd).toBe(2);
    expect(attemptCapUsd({ ...base, openModules: 1 }).capUsd).toBe(3);
    expect(attemptCapUsd({ ...base, openModules: 0 }).capUsd).toBe(3);
  });

  it("names the file and field for an invalid value", async () => {
    await writeConfig({ nightly: { ...nightly, parallelModules: 0 } });
    const error = await loadConfig(dir, {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).file).toBe(join(dir, "nightly.json"));
    expect((error as ConfigError).field).toBe("parallelModules");
  });

  it("defaults minLineCoverage to 0.4 and keeps it between 0 and 1", () => {
    expect(parseNightly(JSON.stringify(nightly)).minLineCoverage).toBe(0.4);
    expect(parseNightly(JSON.stringify({ ...nightly, minLineCoverage: 0.6 })).minLineCoverage).toBe(
      0.6,
    );
    expect(() => parseNightly(JSON.stringify({ ...nightly, minLineCoverage: 1.5 }))).toThrow(
      /minLineCoverage/,
    );
  });

  it("requires a whole, non-negative maxEnvironmentRetries", () => {
    const { maxEnvironmentRetries: _, ...without } = nightly;
    expect(() => parseNightly(JSON.stringify(without))).toThrow(/maxEnvironmentRetries/);
    expect(() => parseNightly(JSON.stringify({ ...nightly, maxEnvironmentRetries: -1 }))).toThrow(
      /maxEnvironmentRetries/,
    );
    expect(parseNightly(JSON.stringify(nightly)).maxEnvironmentRetries).toBe(2);
  });

  it("names a file that cannot be read", async () => {
    await expect(loadConfig(join(dir, "absent"), {})).rejects.toThrow(
      /budget\.json: \(file\): cannot be read/,
    );
  });
});

describe("parseBudget", () => {
  const parse = (file: unknown, env: Record<string, string> = {}) =>
    parseBudget(JSON.stringify(file), "budget.json", env);

  // The other cap is set in the file to a value that never interferes.
  const cases = [
    {
      field: "nightUsd",
      variable: "NIGHT_BUDGET_USD",
      label: "nightly cap",
      other: { repoUsd: 1 },
    },
    {
      field: "repoUsd",
      variable: "REPO_BUDGET_USD",
      label: "per-repository cap",
      other: { nightUsd: 100 },
    },
  ] as const;

  for (const { field, variable, label, other } of cases) {
    describe(field, () => {
      it("uses the file when only the file sets it", () => {
        expect(parse({ ...other, [field]: 7 })[field]).toBe(7);
      });

      it("uses the environment when only the environment sets it", () => {
        expect(parse({ ...other, [field]: null }, { [variable]: "8" })[field]).toBe(8);
        expect(parse(other, { [variable]: " 8.5 " })[field]).toBe(8.5);
      });

      it("uses the lower value when both set it", () => {
        expect(parse({ ...other, [field]: 7 }, { [variable]: "9" })[field]).toBe(7);
        expect(parse({ ...other, [field]: 9 }, { [variable]: "7" })[field]).toBe(7);
      });

      it("is an error naming the file and the variable when neither sets it", () => {
        const error = configError(() => parse({ ...other, [field]: null }, { [variable]: "" }));
        expect(error.file).toBe("budget.json");
        expect(error.field).toBe(field);
        expect(error.message).toContain(
          `budget.json: ${field}: ${label} is not set; set ${field} in budget.json or ${variable}`,
        );
      });

      it("rejects a negative cap in the file or the environment", () => {
        const fromFile = configError(() => parse({ ...other, [field]: -10 }));
        expect(fromFile.field).toBe(field);
        expect(fromFile.message).toContain(`${field}: ${label} must be greater than 0`);

        const fromEnv = configError(() => parse({ ...other, [field]: 7 }, { [variable]: "-3" }));
        expect(fromEnv.message).toContain(`${field}: ${variable} must be a positive number`);
        expect(fromEnv.message).not.toContain("-3");
      });
    });
  }

  it("rejects an unknown field", () => {
    const error = configError(() => parse({ ...budget, weeklyUsd: 100 }));
    expect(error.field).toBe("weeklyUsd");
    expect(error.message).toContain("budget.json: weeklyUsd: unknown field");
  });

  it("rejects a non-number cap and a repository cap above the nightly cap", () => {
    expect(configError(() => parse({ nightUsd: "10", repoUsd: 5 })).message).toContain(
      "nightly cap must be a number",
    );
    expect(configError(() => parse({ nightUsd: 10, repoUsd: 50 })).field).toBe("repoUsd");
    expect(configError(() => parse({ nightUsd: 10 }, { REPO_BUDGET_USD: "50" })).field).toBe(
      "repoUsd",
    );
  });

  it("rejects invalid JSON", () => {
    expect(configError(() => parseBudget("{", "budget.json", {})).field).toBe("(file)");
    expect(configError(() => parseBudget("[]", "budget.json", {})).field).toBe("(root)");
  });
});

describe("parseRoster", () => {
  it("accepts an empty or comment-only roster", () => {
    expect(parseRoster("repos: []\n")).toEqual({ repos: [] });
    expect(parseRoster("# nothing yet\n")).toEqual({ repos: [] });
  });

  it("names nested fields, including unknown ones", () => {
    const bad = configError(() =>
      parseRoster("repos:\n  - repo: not-a-repo\n    packs: [java99]\n    owner: me\n"),
    );
    expect(bad.issues.map((i) => i.field).sort(compareCodeUnits)).toEqual([
      "repos[0].owner",
      "repos[0].packs[0]",
      "repos[0].repo",
    ]);
    expect(bad.message).toContain("roster.yml: ");
    expect(bad.message).toContain("repos[0].owner: unknown field");
  });

  it("rejects invalid YAML", () => {
    expect(configError(() => parseRoster("repos: [")).field).toBe("(file)");
  });
});

describe("reportIssueRepo", () => {
  it("is optional and must be owner/name", () => {
    expect(parseNightly(JSON.stringify(nightly)).reportIssueRepo).toBeUndefined();
    expect(
      parseNightly(JSON.stringify({ ...nightly, reportIssueRepo: "o/n" })).reportIssueRepo,
    ).toBe("o/n");
    expect(() => parseNightly(JSON.stringify({ ...nightly, reportIssueRepo: "nope" }))).toThrow(
      /reportIssueRepo/,
    );
  });
});

describe("parseNightly", () => {
  it("rejects a bad time zone and clock", () => {
    const error = configError(() =>
      parseNightly(JSON.stringify({ ...nightly, timezone: "Mars/Olympus", start: "25:00" })),
    );
    expect(error.issues.map((i) => i.field).sort(compareCodeUnits)).toEqual(["start", "timezone"]);
  });
});

describe("autonomy settings", () => {
  it("defaults to K 5 and approval for the first merge", () => {
    expect(autonomySettings(parseNightly(JSON.stringify(nightly)))).toEqual({
      k: 5,
      firstMergeNeedsApproval: true,
    });
  });

  it("reads both keys and refuses bad values", () => {
    const set = parseNightly(
      JSON.stringify({ ...nightly, autonomyK: 2, firstMergeNeedsApproval: false }),
    );
    expect(autonomySettings(set)).toEqual({ k: 2, firstMergeNeedsApproval: false });
    expect(
      configError(() => parseNightly(JSON.stringify({ ...nightly, autonomyK: 0 }))).field,
    ).toBe("autonomyK");
    expect(
      configError(() => parseNightly(JSON.stringify({ ...nightly, firstMergeNeedsApproval: "no" })))
        .field,
    ).toBe("firstMergeNeedsApproval");
  });

  it("reads maxFaultsInRow and refuses one that is not a positive integer", () => {
    expect(parseNightly(JSON.stringify({ ...nightly, maxFaultsInRow: 3 })).maxFaultsInRow).toBe(3);
    expect(parseNightly(JSON.stringify(nightly)).maxFaultsInRow).toBeUndefined();
    for (const bad of [0, 1.5, "3"]) {
      expect(
        configError(() => parseNightly(JSON.stringify({ ...nightly, maxFaultsInRow: bad }))).field,
      ).toBe("maxFaultsInRow");
    }
  });
});
