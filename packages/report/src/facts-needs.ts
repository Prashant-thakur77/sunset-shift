/**
 * Groups the things that need a person by root cause. A module parked only because a dependency is
 * parked is listed under that dependency's item; a parked module and the approval it waits for are
 * one item. Reads only the `PersonFact`s that `collectFacts` made.
 */
import type { Fact, NeedItem, PersonFact } from "./facts.js";
import { fileNameOf, hidePaths, LOCAL_PATH } from "./local-path.js";

const DEPENDENCY_PREFIX = "dependency ";
const PARKED_SUFFIX = " parked";

/** The module id a "dependency X parked" reason names; `undefined` for any other reason. */
export function dependencyOf(reason: string): string | undefined {
  if (!reason.startsWith(DEPENDENCY_PREFIX)) return undefined;
  const rest = reason.slice(DEPENDENCY_PREFIX.length);
  const end = rest.indexOf(PARKED_SUFFIX);
  return end > 0 ? rest.slice(0, end) : undefined;
}

/** `cryptid:cryptid-core` is shown as `cryptid-core`: the part after the last colon. */
export function shortModule(module: string): string {
  const at = module.lastIndexOf(":");
  return at >= 0 && at < module.length - 1 ? module.slice(at + 1) : module;
}

/** The raw build output a reason may carry after its own words; the report cuts it off. */
const MAVEN_TAILS = ["; end of Maven output", "; end of Maven's output"] as const;
const SESSION_MARK = "sess_";
/** The longest reason the report shows; the full reason stays in the facts and in `sunset status`. */
export const REASON_LIMIT = 160;

/** A line of Maven's own log starts with this; the report drops it. */
const ERROR_MARK = "[ERROR] ";
const GOAL_PREFIX = "Failed to execute goal ";
const ON_PROJECT = " on project ";
/** A run of this many hex characters or more is a hash; the report shows its first `HASH_SHOWN`. */
export const HASH_MIN = 40;
export const HASH_SHOWN = 12;

const isHex = (ch: string): boolean =>
  (ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f") || (ch >= "A" && ch <= "F");

/** `sess_<hex>` as `sess_…`, so reasons that differ only by a Tirion session id read the same. */
function hideSessionIds(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf(SESSION_MARK, i);
    if (at < 0) break;
    let end = at + SESSION_MARK.length;
    while (end < text.length && isHex(text.charAt(end))) end += 1;
    if (end === at + SESSION_MARK.length) {
      out += text.slice(i, end);
    } else {
      out += `${text.slice(i, at)}${SESSION_MARK}…`;
    }
    i = end;
  }
  return out + text.slice(i);
}

/**
 * Every run of `HASH_MIN` or more hex characters shortened to its first `HASH_SHOWN` and `…`. Read
 * character by character, so no pattern can backtrack on a long line.
 */
export function shortHashes(input: string): string {
  const text = hideSessionIds(input);
  let out = "";
  let i = 0;
  while (i < text.length) {
    let end = i;
    while (end < text.length && isHex(text.charAt(end))) end += 1;
    if (end === i) {
      out += text.charAt(i);
      i += 1;
      continue;
    }
    const run = text.slice(i, end);
    out += run.length >= HASH_MIN ? `${run.slice(0, HASH_SHOWN)}…` : run;
    i = end;
  }
  return out;
}

/**
 * `Failed to execute goal g:maven-surefire-plugin:2.12.4:test (default-test) on project x: rest`
 * as `maven-surefire-plugin test failed: rest`; any other text as it is. Read without a pattern.
 */
export function shortGoal(text: string): string {
  if (!text.startsWith(GOAL_PREFIX)) return text;
  const rest = text.slice(GOAL_PREFIX.length);
  const space = rest.indexOf(" ");
  if (space <= 0) return text;
  const parts = rest.slice(0, space).split(":");
  const goal = parts.at(-1) ?? "";
  const artifact = (parts.length >= 3 ? parts[1] : parts[0]) ?? "";
  if (parts.length < 2 || goal === "" || artifact === "") return text;
  let after = rest.slice(space);
  if (after.startsWith(" (")) {
    const close = after.indexOf(")");
    if (close < 0) return text;
    after = after.slice(close + 1);
  }
  if (!after.startsWith(ON_PROJECT)) return text;
  const colon = after.indexOf(":", ON_PROJECT.length);
  if (colon < 0 || after.slice(ON_PROJECT.length, colon).includes(" ")) return text;
  const tail = after.slice(colon + 1).trim();
  return `${artifact} ${goal} failed:${tail === "" ? "" : ` ${tail}`}`;
}

/**
 * Local paths hidden, then a reason that starts with one shows the file's name (with its
 * `:[line,col]` or `:line`) in its place, or drops the leading `<local path> ` when it names no file.
 */
export function hideReasonPaths(text: string): string {
  const space = text.indexOf(" ");
  const first = space < 0 ? text : text.slice(0, space);
  const rest = space < 0 ? "" : text.slice(space + 1);
  const file = fileNameOf(first);
  const hidden = file === undefined ? hidePaths(text) : [file, hidePaths(rest)].join(" ").trim();
  return hidden.startsWith(LOCAL_PATH) ? hidden.slice(LOCAL_PATH.length).trim() : hidden;
}

/**
 * A reason as the report shows it: without the Maven output after `; end of Maven output` and a
 * leading `[ERROR] `, a failed Maven goal said in short, local paths hidden (a leading path to a
 * file shown by the file's name, any other leading `<local path> ` dropped), hashes shortened, then
 * at most `REASON_LIMIT` characters, cut at a word boundary with `…`. Paths are hidden before the
 * cut, so the cut never counts a path the reader does not see.
 */
export function shortReason(reason: string): string {
  const cuts = MAVEN_TAILS.map((t) => reason.indexOf(t)).filter((n) => n >= 0);
  const cut = cuts.length === 0 ? -1 : Math.min(...cuts);
  let head = (cut >= 0 ? reason.slice(0, cut) : reason).trim();
  if (head.startsWith(ERROR_MARK)) head = head.slice(ERROR_MARK.length).trim();
  head = hideReasonPaths(shortGoal(head));
  head = shortHashes(head);
  if (head.length <= REASON_LIMIT) return head;
  const room = head.slice(0, REASON_LIMIT - 1);
  const space = room.lastIndexOf(" ");
  return `${(space > 0 ? room.slice(0, space) : room).trimEnd()}…`;
}

const isCode = (word: string): boolean => {
  if (word === "") return false;
  for (const ch of word) {
    const lower = ch >= "a" && ch <= "z";
    const digit = ch >= "0" && ch <= "9";
    if (!lower && !digit && ch !== "_") return false;
  }
  return word.charAt(0) >= "a" && word.charAt(0) <= "z";
};

/**
 * The code a reason starts with: the word before its first colon (`capture_failed: ...`), else its
 * `dependency` for a `dependency x parked` reason, a bare code or list of codes (`gitar_blocking`,
 * `sonar_gate_failed, gitar_blocking`: the first), the code of a sentence the crew writes without one
 * (`REASON_PREFIXES`), else `other`.
 */
export function reasonCode(reason: string): string {
  const text = reason.trim();
  const colon = text.indexOf(":");
  if (colon > 0 && isCode(text.slice(0, colon))) return text.slice(0, colon);
  if (text.startsWith(DEPENDENCY_PREFIX)) return "dependency";
  const comma = text.indexOf(",");
  const first = comma < 0 ? text : text.slice(0, comma);
  if (first.includes("_") && isCode(first)) return first;
  for (const [prefix, code] of REASON_PREFIXES) if (text.startsWith(prefix)) return code;
  return OTHER_GROUP;
}

/**
 * Reasons the crew writes as a sentence without a code (`packages/crew/src`), with the code they are
 * grouped under: the codemod's (`agents/codemod.ts`), the pipeline's wait for a test pull request
 * (`pipeline.ts`) and Maven's own failure line.
 */
const REASON_PREFIXES: readonly (readonly [string, string])[] = [
  ["the codemod changed ", "codemod_tests"],
  ["codemod step ", "codemod_failed"],
  ["codemod-only without an ok verdict", "codemod_failed"],
  ["awaiting merge of test pull request", "awaiting_merge"],
  ["Failed to execute goal ", "build_failed"],
  ["[ERROR] ", "build_failed"],
  ["gatekeeper loop limit", "attempt_limit"],
  ["migrator retry limit", "attempt_limit"],
  ["awaiting approval without a verdict", "approval"],
];

/** The group of reasons that start with no code. */
export const OTHER_GROUP = "other";

/** A reason without the code it starts with, which the group's heading already says. */
export function reasonAfterCode(reason: string, code: string): string {
  const text = reason.trim();
  return text.startsWith(`${code}:`) ? text.slice(code.length + 1).trim() : text;
}

/** The group of items waiting for an approval; it comes first. */
export const APPROVAL_GROUP = "approval";

/** The group of Tirion runs stopped at their per-run cost cap, whatever role ran them. */
export const COST_CAP_GROUP = "cost_cap";
const COST_CAP_MARK = "ended cost_cap";

/** The group a reason belongs to: `cost_cap` when a role ended at its cost cap, else its code. */
export function causeOf(reason: string): string {
  return reason.includes(COST_CAP_MARK) ? COST_CAP_GROUP : reasonCode(reason);
}

const CAP_FIGURES = /\$(\d+(?:\.\d+)?) of the \$(\d+(?:\.\d+)?) cap/;

/**
 * A cost-cap stop in a few words: `Test-keeper, $0.14 of the $0.20 cap`, the role and the figures
 * read from the reason; the role alone when the figures are not in it, `Tirion` when no role is.
 */
export function costCapLine(reason: string): string {
  const before = reason.slice(0, Math.max(0, reason.indexOf(COST_CAP_MARK))).trim();
  const word = before.slice(before.lastIndexOf(" ") + 1);
  const bare = word.endsWith(":") ? "" : word;
  const role = bare === "" ? "Tirion" : `${bare.charAt(0).toUpperCase()}${bare.slice(1)}`;
  const figures = CAP_FIGURES.exec(reason);
  return figures === null ? role : `${role}, $${figures[1]} of the $${figures[2]} cap`;
}

/** What a cause means and what a person can do, per reason code. */
export const CAUSES: Readonly<Record<string, { heading: string; meaning: string | null }>> = {
  [OTHER_GROUP]: { heading: "Other causes", meaning: null },
  [APPROVAL_GROUP]: {
    heading: "Waiting for your approval",
    meaning: "These changes wait for a person to approve them before the crew goes on.",
  },
  capture_failed: {
    heading: "Old code does not build or test on the old JDK",
    meaning:
      "The crew could not record how the code behaves before the move, so it changed nothing. Make the module build and run its tests on the old JDK, then run the night again.",
  },
  same_patch: {
    heading: "The fix stopped changing",
    meaning:
      "Two attempts in a row gave the same patch, so the crew stopped. Read the last attempt and finish the change by hand or give the module a hint.",
  },
  [COST_CAP_GROUP]: {
    heading: "Stopped at the cost cap for one run",
    meaning:
      "The role's Tirion run reached its per-run cost cap, which is the repository budget divided by attempts × 2. Raise REPO_BUDGET_USD or leave it for the next night.",
  },
  test_keeper_failed: {
    heading: "Tests could not be kept working",
    meaning:
      "The Test-keeper could not make the module's tests pass after the move. Read the failing tests in the attempt's log and fix them or the change.",
  },
  manifest_tampered: {
    heading: "Frozen tests changed or went missing",
    meaning:
      "The manifest of the frozen tests did not match its stored hash, so nothing was merged. Check who changed the frozen tests, then start the module again.",
  },
  attempt_limit: {
    heading: "Ran out of attempts",
    meaning:
      "The module used every attempt without passing the checks. Read the last refusal and decide whether to try again or move it by hand.",
  },
  error: {
    heading: "A step failed with an error",
    meaning:
      "A step stopped on an error, often from a service such as GitHub. Read the error, fix its cause and run the night again.",
  },
  dependency: {
    heading: "Waiting for a module it depends on",
    meaning:
      "The module waits for another module that did not finish. Deal with that module first.",
  },
  gitar_blocking: {
    heading: "Gitar asked for changes",
    meaning:
      "Gitar's review of the pull request asked for changes. Read its comments on the pull request and answer them or change the patch.",
  },
  sonar_gate_failed: {
    heading: "SonarQube's quality gate failed",
    meaning:
      "The pull request did not pass the SonarQube quality gate. Read the new issues SonarQube lists for it and fix them.",
  },
  awaiting_merge: {
    heading: "A pull request waits for you to merge it",
    meaning:
      "The crew opened a pull request that only a person may merge. Review and merge it; the module goes on in the next night.",
  },
  codemod_tests: {
    heading: "The recipe changed test files that then did not compile",
    meaning:
      "The recipe's codemod changed test files; with them restored the module does not compile. Look at the recipe's change to the tests.",
  },
  codemod_failed: {
    heading: "A recipe step failed",
    meaning:
      "A step of the migration recipe failed. Read its output and fix the module or the recipe.",
  },
  build_failed: {
    heading: "The build failed",
    meaning: "Maven stopped with an error. Read the build output and fix the build.",
  },
  release_gate_failed: { heading: "The release gate stopped the change", meaning: null },
  vortex_unresolved: { heading: "Vortex found a problem it could not resolve", meaning: null },
  required_check_not_passed: { heading: "A required check did not pass", meaning: null },
  prompt_injection: { heading: "The repository tried to instruct the crew", meaning: null },
  test_file_changed: { heading: "The change edited a frozen test", meaning: null },
  test_method_removed: { heading: "The change removed a test", meaning: null },
  test_count_dropped: { heading: "Fewer tests ran after the change", meaning: null },
  assertion_removed: { heading: "The change removed an assertion", meaning: null },
  golden_output_changed: { heading: "The program's output changed", meaning: null },
  mutation_score_dropped: { heading: "The tests catch fewer mutants than before", meaning: null },
  class_version_wrong: { heading: "Classes were built for the wrong Java version", meaning: null },
  fuzz_counterexample: { heading: "Fuzzing found a difference in behaviour", meaning: null },
  package_failed: { heading: "The module can no longer be packaged", meaning: null },
  class_reader_too_old: {
    heading: "A library of the module is too old to read the new classes",
    meaning: null,
  },
  test_loader_changed: {
    heading: "The change moved the tests into another class loader",
    meaning:
      "The tests would run in a class loader that a real program does not have; a test that needs it shows that the code itself depends on the class loader of Java 8. Remove the setting; if a test then fails because the application class loader is not a URLClassLoader, the production code needs the change, or the module needs a person.",
  },
  run_goal_without_opens: {
    heading: "The run goal of the Spring Boot plugin does not get the openings of the manifest",
    meaning:
      "`java -jar` reads `Add-Opens` from the manifest, but `mvn spring-boot:run` does not, and ends with InaccessibleObjectException. Give spring-boot-maven-plugin `<jvmArguments>` with `--add-opens <module>/<package>=ALL-UNNAMED` for each opened package.",
  },
  container_image_wrong: {
    heading: "A container image still runs an older Java than the code",
    meaning:
      "A Dockerfile starts from an image with an older Java than the code now needs, or names a tag that Docker Hub does not have, so the image does not build or start. Change each FROM line the evidence names to the image it suggests, build stages included.",
  },
  program_does_not_start: {
    heading: "A program that started before no longer starts",
    meaning:
      "The program of the module started on the old Java and ends on the new one. Raise the library the message names to a version that supports Java 17; if the program needs `--add-opens`, put `Add-Opens` into the archive's manifest, because a flag in Surefire's `argLine` does not reach the program.",
  },
  framework_too_old: {
    heading: "The module's Spring is too old to read the new classes",
    meaning: null,
  },
  scan_failed: { heading: "The SonarQube scan job failed", meaning: null },
  scan_download_failed: {
    heading: "The scan job could not download what it needs",
    meaning:
      "The SonarQube scan job failed twice more after it was started again, because a download or service outside the crew failed (the host and status are named). Nothing is wrong with the patch; the module is tried again the next night.",
  },
  scan_restart_failed: {
    heading: "The scan job could not be started again",
    meaning: null,
  },
  production_file_changed: {
    heading: "A test migration changed production code",
    meaning: null,
  },
  test_migration_mismatch: { heading: "The test migration did not match its tests", meaning: null },
  challenge_mode_mismatch: { heading: "The Challenger checked in the wrong mode", meaning: null },
  head_kept_moving: { heading: "The pull request kept changing under the checks", meaning: null },
  flaky_rerun_spent: { heading: "A flaky test failed again after its rerun", meaning: null },
  approval_denied: { heading: "Refused at approval", meaning: null },
  environment: { heading: "The machine failed, not the module", meaning: null },
  budget_refused: { heading: "The budget refused the work", meaning: null },
  permission_refused: { heading: "A command was refused by the permission rules", meaning: null },
  exit_75_retries_spent: { heading: "Tirion kept failing for a temporary reason", meaning: null },
  exit_143_unsplittable: { heading: "Tirion was killed on work too small to split", meaning: null },
  environment_retries_spent: { heading: "The machine kept failing", meaning: null },
  night_limit: { heading: "Left for the next night", meaning: null },
  tests_failed: {
    heading: "New tests fail on the old code",
    meaning:
      "The tests the crew wrote to record the old behaviour fail on the old JDK, so nothing was changed. Read the failing tests in the attempt's log and fix them or the module.",
  },
  manifest_conflict: { heading: "The frozen-test manifest conflicts", meaning: null },
  patch_refused: { heading: "The patch of new tests was refused", meaning: null },
  no_test_keeper: { heading: "No Test-keeper was available", meaning: null },
  pull_request_closed: { heading: "The pull request was closed", meaning: null },
  coverage_unavailable: { heading: "Coverage could not be measured", meaning: null },
  coverage_unmoved: { heading: "Merged tests did not move the coverage", meaning: null },
  account: { heading: "The Tirion account stopped the work", meaning: null },
  gitar_deferred: {
    heading: "Gitar has no review left",
    meaning:
      "Gitar deferred its review because this account reached its limit. Nothing is wrong with the patch; it is not merged without Gitar, and the module is tried again once the limit resets.",
  },
  gitar_timeout: { heading: "Gitar did not answer in time", meaning: null },
  sonar_timeout: { heading: "SonarQube did not answer in time", meaning: null },
  head_moved: { heading: "The pull request changed before the merge", meaning: null },
  head_not_shown: { heading: "GitHub did not show the pushed commit", meaning: null },
  saga_unavailable: { heading: "The merge step was not available", meaning: null },
};

/** A code no heading names, said as words: `weird_code` as `Weird code`. */
export function codeWords(code: string): string {
  const words = code.split("_").join(" ").trim();
  return words === "" ? code : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export interface NeedGroup {
  /** The reason code, or `approval`. */
  code: string;
  /** The cause in words, or the code itself when it is not known. */
  heading: string;
  /** What it means and what a person can do; null for an unknown code. */
  meaning: string | null;
  items: NeedItem[];
}

/**
 * The items grouped by the code their reason starts with, items waiting for an approval first in
 * their own group. Groups keep the order of their first item; items keep their order. Made from
 * `NeedItem`s alone, so a stored night renders the same way.
 */
export function groupByCause(items: readonly NeedItem[]): NeedGroup[] {
  const groups = new Map<string, NeedItem[]>();
  const approvals = items.filter((i) => i.approval.value);
  if (approvals.length > 0) groups.set(APPROVAL_GROUP, approvals);
  for (const item of items) {
    if (item.approval.value) continue;
    const code = causeOf(item.reason.value);
    const list = groups.get(code) ?? [];
    list.push(item);
    groups.set(code, list);
  }
  return [...groups].map(([code, list]) => {
    const known = Object.hasOwn(CAUSES, code) ? CAUSES[code] : undefined;
    return {
      code,
      heading: known?.heading ?? code,
      meaning: known?.meaning ?? null,
      items: list,
    };
  });
}

/** `sunset-shift-fleet/nalu` is shown as `nalu`: the part after the last slash. */
export function shortRepo(repo: string): string {
  const at = repo.lastIndexOf("/");
  return at >= 0 && at < repo.length - 1 ? repo.slice(at + 1) : repo;
}

/** One module's name as shown: `nalu nalu-parent`, or `xsync` once when both parts are the same. */
export function shortName(repo: string, module: string): string {
  const r = shortRepo(repo);
  const m = shortModule(module);
  if (r === m) return r;
  return [r, m].filter((s) => s !== "").join(" ");
}

/** The causes a skipped module's reason is grouped by, in the order they are tried. */
export const SKIP_CAUSES: readonly { heading: string; marks: readonly string[] }[] = [
  { heading: "JUnit version too old for the build's Surefire", marks: ["The used JUnit Version"] },
  {
    heading: "Does not compile on the old JDK",
    marks: ["cannot find symbol", "unmappable character"],
  },
  { heading: "POM problems", marks: ["Some problems were encountered while processing the POMs"] },
  { heading: "Build rule failed", marks: ["maven-enforcer-plugin"] },
];
export const SKIP_OTHER = "Other";

/** `package x does not exist`, found without a pattern: `package ` before ` does not exist`. */
const missingPackage = (reason: string): boolean => {
  const start = reason.indexOf("package ");
  return start >= 0 && reason.indexOf(" does not exist", start) > start;
};

/** The short cause of a skipped module, read from its reason; `Other` when none fits. */
export function skipCause(reason: string): string {
  for (const cause of SKIP_CAUSES) {
    if (cause.marks.some((m) => reason.includes(m))) return cause.heading;
    if (cause.heading === "Does not compile on the old JDK" && missingPackage(reason))
      return cause.heading;
  }
  return SKIP_OTHER;
}

/**
 * Items grouped by `skipCause` of their reason; groups keep the order of their first item, `Other`
 * last. Made from the facts alone, so a stored night groups the same way.
 */
export function groupSkipped<T extends { reason: { value: string } }>(
  items: readonly T[],
): { heading: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const cause = skipCause(item.reason.value);
    const list = groups.get(cause) ?? [];
    list.push(item);
    groups.set(cause, list);
  }
  const other = groups.get(SKIP_OTHER);
  groups.delete(SKIP_OTHER);
  if (other !== undefined) groups.set(SKIP_OTHER, other);
  return [...groups].map(([heading, list]) => ({ heading, items: list }));
}

const keyOf = (p: PersonFact) => `${p.repo.value}\n${p.module.value}`;

export interface GroupOptions {
  /** The dashboard address people approve at: `DASHBOARD_PUBLIC_URL` or the loopback address. */
  dashboardUrl: string;
  /** The pull request URL or name of a module, when the night's events hold one. */
  pullRequestOf: (repo: string, module: string) => string | undefined;
}

export function groupNeeds(needs: readonly PersonFact[], options: GroupOptions): NeedItem[] {
  const parked = needs.filter((n) => n.what.value === "parked");
  const byKey = new Map(parked.map((p) => [keyOf(p), p]));
  const resolveDependency = (from: PersonFact, dep: string): PersonFact | undefined => {
    const same = byKey.get(`${from.repo.value}\n${dep}`);
    if (same !== undefined) return same;
    const others = parked.filter((p) => p.module.value === dep);
    return others.length === 1 ? others[0] : undefined;
  };
  /** The parked module at the end of a chain of "dependency parked" reasons. */
  const rootOf = (start: PersonFact): PersonFact => {
    const seen = new Set<PersonFact>([start]);
    let current = start;
    for (;;) {
      const dep = dependencyOf(current.reason.value);
      const next = dep === undefined ? undefined : resolveDependency(current, dep);
      // A cycle ends at the module where it closes.
      if (next === undefined || seen.has(next)) return current;
      seen.add(next);
      current = next;
    }
  };

  const roots = new Map<PersonFact, { blocked: PersonFact[]; approval: PersonFact | undefined }>();
  for (const p of parked) {
    const root = rootOf(p);
    const entry = roots.get(root) ?? { blocked: [], approval: undefined };
    if (root !== p) entry.blocked.push(p);
    roots.set(root, entry);
  }

  const standalone: PersonFact[] = [];
  for (const n of needs) {
    if (n.what.value === "parked") continue;
    const own = n.what.value.startsWith("approval:") ? byKey.get(keyOf(n)) : undefined;
    const entry = own === undefined ? undefined : roots.get(own);
    if (entry !== undefined) {
      // A second approval for a root that already has one is the same need: not listed again.
      entry.approval ??= n;
    } else standalone.push(n);
  }

  const link = (label: string, url: string): { label: string; url: string } => ({ label, url });
  const make = (
    root: PersonFact,
    blocked: readonly PersonFact[],
    approval: PersonFact | undefined,
  ): NeedItem => {
    const isApproval = approval !== undefined || root.what.value.startsWith("approval:");
    const waitedFrom = root.waited.value === "not recorded" && approval ? approval : root;
    const links: { label: string; url: string }[] = [];
    const pr = options.pullRequestOf(root.repo.value, root.module.value);
    if (pr?.startsWith("http")) links.push(link("Pull request", pr));
    if (isApproval) links.push(link("Approve", options.dashboardUrl));
    const prName = pr !== undefined && !pr.startsWith("http") ? ` (pull request ${pr})` : "";
    const src = root.what.source;
    const action: Fact<string> = isApproval
      ? { value: `approve it in the chat message or on the dashboard${prName}`, source: src }
      : root.action;
    const what = approval === undefined ? root.what : approval.what;
    return {
      repo: root.repo,
      module: root.module,
      what: isApproval && what.value === "parked" ? { value: "approval", source: src } : what,
      reason: root.reason,
      action,
      waited: waitedFrom.waited,
      ...(waitedFrom.waitedMs === undefined ? {} : { waitedMs: waitedFrom.waitedMs }),
      links: { value: links, source: src },
      blocks: { value: blocked.map((b) => shortModule(b.module.value)), source: src },
      approval: { value: isApproval, source: src },
    };
  };

  const items: { item: NeedItem; index: number }[] = [];
  for (const [root, entry] of roots)
    items.push({ item: make(root, entry.blocked, entry.approval), index: items.length });
  for (const n of standalone) items.push({ item: make(n, [], undefined), index: items.length });
  // The item that holds up most modules comes first; ties keep the order of the stores.
  return items
    .toSorted(
      (a, b) => b.item.blocks.value.length - a.item.blocks.value.length || a.index - b.index,
    )
    .map((x) => x.item);
}
