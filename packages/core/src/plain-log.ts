/**
 * `night-shift.log`: the night in plain words, one line per event a person cares about.
 *
 * `PLAIN_FORMATTERS` is a table from event kind to a function of the event. `QUIET_KINDS` lists, on
 * purpose, the kinds that are noise for a person (heartbeats, the start and end of internal steps,
 * clone and build chatter). A kind is looked up by its full name and then by the part after its last
 * dot, so `gatekeeper.merged` and `merged` meet the same entry. A test reads the emitted kinds from
 * the source and fails for a kind that is in neither the table nor the quiet list.
 */
import type { CrewEvent, JsonObject } from "./types.js";
import { AGENT_NAMES } from "./types.js";

/** One plain line: who says it and what. */
export interface PlainLine {
  agent: string;
  message: string;
}

export type PlainFormatter = (event: CrewEvent) => PlainLine | PlainLine[] | undefined;

/** Agent names that appear in the log besides `AGENT_NAMES`. */
const EXTRA_AGENTS = ["challenger", "chaos", "system"] as const;

/** The width of the agent column: the longest agent name there can be. */
export const AGENT_COLUMN: number = Math.max(
  ...[...AGENT_NAMES, ...EXTRA_AGENTS].map((name) => name.length),
);

function str(data: JsonObject | undefined, key: string): string | undefined {
  const value = data?.[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function num(data: JsonObject | undefined, key: string): number | undefined {
  const value = data?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function plural(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

const usd = (value: number): string => `$${value.toFixed(2)}`;

/** `less than a minute`, `1 minute`, `12 minutes`, `2 h 5 min`. */
export function goneText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return plural(minutes, "minute");
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** `acme/shop core`, `acme/shop` or an empty string. */
function where(event: CrewEvent): string {
  return [event.repo, event.module].filter((part) => part !== undefined).join(" ");
}

function prefixed(event: CrewEvent, rest: string): string {
  const place = where(event);
  return place === "" ? rest : `${place}: ${rest}`;
}

/**
 * The pull request of an event as a person reads it: a bare number becomes `#1`, a full reference
 * such as `acme/shop#12` stays as it is.
 */
function pullRequestRef(data: JsonObject | undefined): string | undefined {
  const value = str(data, "pullRequest") ?? num(data, "pullRequest")?.toString();
  if (value === undefined) return undefined;
  return /^\d+$/.test(value) ? `#${value}` : value;
}

/** The reason of an event, from the first of `reason`, `reasons`, `evidence`, `message`, `error`. */
function reasonOf(data: JsonObject | undefined): string | undefined {
  const reasons = data?.reasons;
  if (Array.isArray(reasons) && reasons.length > 0) return reasons.map(String).join(", ");
  return str(data, "reason") ?? str(data, "evidence") ?? str(data, "message") ?? str(data, "error");
}

function say(agent: string, event: CrewEvent, rest: string): PlainLine {
  return { agent, message: prefixed(event, rest) };
}

const mergedLines: PlainFormatter = (event) => {
  const data = event.data;
  const release = str(data, "releaseGate");
  const parts = [
    `SonarQube gate ${str(data, "gate") ?? "not known"}`,
    `Gitar ${str(data, "gitar") ?? "not known"}`,
    ...(release === undefined ? [] : [`release gate ${release.replaceAll("_", " ")}`]),
  ];
  const pr = pullRequestRef(data);
  if (str(data, "mergedBy") === "person") {
    return say(
      "clerk",
      event,
      `merged on GitHub, outside the crew${pr === undefined ? "" : ` as ${pr}`}`,
    );
  }
  return [
    say("gatekeeper", event, parts.join(", ")),
    say("clerk", event, pr === undefined ? "merged" : `merged as ${pr}`),
  ];
};

const refused: PlainFormatter = (event) => {
  const evidence = str(event.data, "evidence");
  const reason = str(event.data, "reason");
  const detail = [reason, evidence].filter((part) => part !== undefined).join(", ");
  return say("challenger", event, `refused${detail === "" ? "" : `, ${detail}`}`);
};

/** The first three strings of a list, with how many more there are; `undefined` for none. */
function someOf(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const shown = value.slice(0, 3).map(String).join(", ");
  return value.length > 3 ? `${shown} and ${value.length - 3} more` : shown;
}

/** Calls whose difference the old build does not repeat: `kind` names the check, `key` the list. */
function notRepeated(kind: string, key: string, verdict: string): PlainFormatter {
  return (event) => {
    const calls = event.data?.[key];
    const listed = someOf(calls);
    if (listed === undefined)
      return say(
        "challenger",
        event,
        `the old build repeats its own result for every ${kind} difference, so each one stands`,
      );
    const count = Array.isArray(calls) ? calls.length : 0;
    return say(
      "challenger",
      event,
      `the old build does not repeat its own result for ${plural(count, `${kind} call`)}, so ${verdict}: ${listed}`,
    );
  };
}

/** The old build could not be asked about a difference, so every difference stands. */
function oldNotAsked(kind: string): PlainFormatter {
  return (event) =>
    say(
      "challenger",
      event,
      `could not ask the old build about a ${kind} difference, so every difference stands: ${reasonOf(event.data) ?? "no reason recorded"}`,
    );
}

/** A wait in milliseconds in words: whole seconds when it is a whole number of them. */
function waitWords(ms: number | undefined): string {
  if (ms === undefined || ms < 0) return "a short wait";
  return ms % 1000 === 0 ? plural(ms / 1000, "second") : `${ms} ms`;
}

/**
 * A clone is named `owner__name` below SUNSET_HOME (`ensureClone`); a person reads `owner/name`. A
 * GitHub owner holds no underscore, so the first `__` is the separator.
 */
function cloneRepo(event: CrewEvent): CrewEvent {
  const repo = event.repo;
  if (repo === undefined || repo.includes("/") || !repo.includes("__")) return event;
  return { ...event, repo: repo.replace("__", "/") };
}

/** `#12 of com.acme:core`, from the `pullRequest` and `module` of an evaluation event. */
function headOf(data: JsonObject | undefined): string {
  const module = str(data, "module");
  return `#${num(data, "pullRequest") ?? "?"}${module === undefined ? "" : ` of ${module}`}`;
}

const parked: PlainFormatter = (event) =>
  say("controller", event, `waiting for a person: ${reasonOf(event.data) ?? "no reason recorded"}`);

/** The formatter table. Keys are full kinds or the base of a dotted kind. */
/** ` "text"`, or nothing when there is no text. */
const quoted = (text: string | undefined): string =>
  text === undefined || text === "" ? "" : ` "${text}"`;

export const PLAIN_FORMATTERS: Readonly<Record<string, PlainFormatter>> = {
  "controller.planned": (event) => {
    const data = event.data;
    const modules = num(data, "modules") ?? 0;
    const repos = num(data, "repositories");
    const cap = num(data, "capUsd");
    const parts = [
      ...(repos === undefined ? [] : [plural(repos, "repository", "repositories")]),
      `${plural(modules, "module")} queued`,
      ...(cap === undefined ? [] : [`cap ${usd(cap)}`]),
    ];
    return { agent: "controller", message: `night ${event.epoch} started: ${parts.join(", ")}` };
  },
  "controller.night_ended": (event) => {
    const data = event.data;
    const waiting = (num(data, "parked") ?? 0) + (num(data, "stopped") ?? 0);
    const spent = num(data, "spentUsd");
    const cap = num(data, "capUsd");
    const money =
      spent === undefined
        ? ""
        : `; spent ${usd(spent)}${cap === undefined ? "" : ` of ${usd(cap)}`}`;
    return {
      agent: "controller",
      message: `night ended${str(data, "fault") === undefined ? "" : ` for the crew's own fault (${str(data, "fault")})`}: ${num(data, "merged") ?? 0} merged, ${num(data, "refused") ?? 0} refused, ${waiting} waiting for a person${money}`,
    };
  },
  "controller.fault_stop": (event) => {
    const data = event.data;
    const count = num(data, "count") ?? 0;
    return {
      agent: "controller",
      message: `stopped to restart: ${plural(count, "module")} in a row failed on the crew's own fault (${str(data, "message") ?? "no message"}), stop ${num(data, "stop") ?? 1}`,
    };
  },
  "controller.fault_ended": (event) => ({
    agent: "controller",
    message: `night stopped for the crew's own fault after ${plural(num(event.data, "stops") ?? 0, "stop")}: ${str(event.data, "message") ?? "no message"}`,
  }),
  "controller.network_lost": (event) => {
    const raw = event.data?.services;
    const names = Array.isArray(raw) ? raw.filter((s) => typeof s === "string") : [];
    const which = names.length === 0 ? "no service" : names.join(" and ");
    return {
      agent: "controller",
      message: `the network is gone: ${which} cannot be reached; nothing new starts until it is back`,
    };
  },
  "controller.network_back": (event) => ({
    agent: "controller",
    message: `the network is back after ${goneText(num(event.data, "goneMs") ?? 0)}; work goes on`,
  }),
  "controller.account_refused": (event) => {
    const cause = str(event.data, "cause");
    return {
      agent: "controller",
      message: `the model provider refuses the account (${cause ?? "unknown cause"}): ${str(event.data, "detail") ?? "no detail"}; nothing new starts until it works`,
    };
  },
  "controller.account_back": (event) => ({
    agent: "controller",
    message: `the model account works again after ${goneText(num(event.data, "heldMs") ?? 0)}; work goes on`,
  }),
  "controller.account_put_back": (event) =>
    say(
      "controller",
      event,
      `put back unended while the model account is refused (${str(event.data, "cause") ?? "unknown cause"})`,
    ),
  "controller.account_probe": (event) =>
    say("controller", event, "let through as the test of the model account"),
  "controller.account_notified": () => ({
    agent: "controller",
    message: "the hold of the model account was said in the chat",
  }),
  "controller.account_notice_skipped": () => ({
    agent: "controller",
    message: "the hold of the model account was not said in the chat: no chat is configured",
  }),
  // `tirion.account_refused`, met by its base like the worker's other `tirion.*` events;
  // `controller.account_refused` keeps its own formatter above.
  account_refused: (event) =>
    say(
      "migrator",
      event,
      `Tirion's provider refused the account (${str(event.data, "cause") ?? "unknown cause"})`,
    ),
  tirion_account_refused: (event) =>
    say(
      "migrator",
      event,
      `the attempt waits: the provider refused the account (${str(event.data, "cause") ?? "unknown cause"}); not counted`,
    ),
  "controller.network_put_back": (event) =>
    say(
      "controller",
      event,
      `put back unended while the network is gone (${num(event.data, "putBacks") ?? 1} of ${num(event.data, "limit") ?? 3})`,
    ),
  "controller.failed": (event) =>
    say(
      "controller",
      event,
      `failed at ${str(event.data, "step") ?? "an unknown step"}: ${reasonOf(event.data) ?? "no message"}`,
    ),
  "controller.held": (event) => ({
    agent: "controller",
    message: `another process holds the night (pid ${num(event.data, "pid") ?? "unknown"})`,
  }),
  role_model_unavailable: (event) => ({
    agent: "controller",
    message: `no model for the Clerk and Triage: ${str(event.data, "reason") ?? "unknown reason"}`,
  }),
  role_model_failed: (event) =>
    say(
      "controller",
      event,
      `a model call of the ${str(event.data, "role") ?? "role"} failed: ${str(event.data, "reason") ?? "no reason"}; the fallback is used`,
    ),
  budget_paced: (event) => {
    const data = event.data;
    const spent = num(data, "spentUsd");
    const allowed = num(data, "allowedUsd");
    const resume = str(data, "resumeAt");
    // The controller adds `resumeClock`, the time in the night's zone; without it the time is UTC.
    const at =
      str(data, "resumeClock") ?? (resume === undefined ? undefined : clockTime(resume, "UTC"));
    const when = at === undefined ? "" : `; next module at ${at}`;
    return {
      agent: "controller",
      message: `pacing: ${spent === undefined ? "?" : usd(spent)} spent, ${allowed === undefined ? "?" : usd(allowed)} allowed by now${when}`,
    };
  },
  budget_unpaced: () => ({ agent: "controller", message: "pacing: work resumes" }),
  "controller.module_stopped": (event) => say("controller", event, "stopped, carried over"),
  "controller.approval_seen": (event) => {
    const name = event.module ?? "the module";
    return {
      agent: "controller",
      message:
        str(event.data, "decision") === "denied"
          ? `a person refused ${name}, it is not merged`
          : str(event.data, "decision")?.startsWith("pull_request_") === true
            ? `a person ${str(event.data, "decision") === "pull_request_merged" ? "merged" : "closed"} the pull request of ${name} on GitHub; the module goes on`
            : `a person approved ${name}, going on with the merge`,
    };
  },
  "controller.gh_missing": (event) =>
    say("controller", event, `no module started: ${reasonOf(event.data) ?? "gh not found"}`),
  merged_by_person: (event) => {
    const data = event.data;
    const pr = num(data, "pullRequest");
    return say(
      "gatekeeper",
      event,
      `a person merged pull request ${pr ?? "?"} on GitHub at ${str(data, "head") ?? "?"} (merge commit ${str(data, "mergeCommit") ?? "?"}); nothing pushed`,
    );
  },
  manifest_restored: (event) =>
    say(
      "gatekeeper",
      event,
      `the recorded behaviour was copied from the night of ${str(event.data, "fromEpoch") ?? "an earlier night"}`,
    ),
  manifest_missing: (event) =>
    say("gatekeeper", event, `the recorded behaviour is missing: ${reasonOf(event.data) ?? "?"}`),
  manifest_superseded: (event) => {
    const short = (key: string): string => (str(event.data, key) ?? "?").slice(0, 9);
    return say(
      "gatekeeper",
      event,
      `the recorded behaviour of base commit ${short("toBaseCommit")} takes the place of the one for ${short("fromBaseCommit")}; the older one is kept at ${str(event.data, "kept") ?? "?"}`,
    );
  },
  manifest_store_missing: (event) =>
    say(
      "gatekeeper",
      event,
      "the store of recorded behaviour is not connected, so an earlier record cannot be brought back",
    ),
  manifest_base_differs: (event) => {
    const short = (key: string): string => (str(event.data, key) ?? "?").slice(0, 9);
    return say(
      "gatekeeper",
      event,
      `the base branch moved on from ${short("stored")} to ${short("expected")} after the behaviour was recorded; the record is used as it is`,
    );
  },
  release_gate_known_failures: (event) =>
    say(
      "gatekeeper",
      event,
      `the release gate allows ${String(event.data?.count ?? "?")} tests that already failed before the change`,
    ),
  release_gate_baseline_missing: (event) =>
    say(
      "gatekeeper",
      event,
      "the release gate has no recorded baseline, so every failing test counts",
    ),
  pull_request_look_failed: (event) =>
    say("gatekeeper", event, `could not read the pull request: ${reasonOf(event.data) ?? "?"}`),
  pom_patch_unread: (event) =>
    say(
      "gatekeeper",
      event,
      `could not read the change of the POM files (${reasonOf(event.data) ?? "no reason recorded"}), so the pull request text leaves the version moves out`,
    ),
  "controller.test_pull_request_seen": (event) => {
    const pr = str(event.data, "pullRequest") ?? "?";
    return {
      agent: "controller",
      message:
        str(event.data, "decision") === "closed"
          ? `the test pull request ${pr} was closed; the module goes on`
          : `the test pull request ${pr} was merged; the module goes on`,
    };
  },
  "chaos.plan": (event) => {
    const data = event.data;
    const moment = str(data, "moment");
    const step = num(data, "step");
    const when = moment === undefined ? "" : ` (${moment})`;
    const control = data?.control === true ? " (control run, no reconcile)" : "";
    return {
      agent: "chaos",
      message: `will stop the process during step ${step ?? "unknown"}${when}${control}`,
    };
  },
  "chaos.killed": (event) => {
    const data = event.data;
    const step = num(data, "step");
    return {
      agent: "chaos",
      message: `stopped the process during step ${step ?? "unknown"}; ${plural(num(data, "finished") ?? 0, "step")} had finished`,
    };
  },
  "chaos.restarted": (event) => {
    const data = event.data;
    const secs = num(data, "recoverSeconds");
    const resumed = str(data, "resumed");
    return {
      agent: "chaos",
      message: `back in ${secs === undefined ? "unknown time" : `${secs.toFixed(1)} s`}${resumed === undefined ? "" : ` at ${resumed}`}; ${plural(num(data, "repeated") ?? 0, "finished step")} run again, ${plural(num(data, "lost") ?? 0, "module")} lost`,
    };
  },
  "chaos.monkey_started": (event) => {
    const data = event.data;
    const seed = num(data, "seed");
    const interval = str(data, "interval");
    const parts = [
      `seed ${seed ?? "unknown"}`,
      ...(interval === undefined ? [] : [`interval ${interval}`]),
      `${plural(num(data, "entries") ?? 0, "kill")} planned`,
    ];
    return { agent: "chaos", message: `monkey started (${parts.join(", ")})` };
  },
  "chaos.monkey_stopped": (event) => {
    const data = event.data;
    const reason = str(data, "reason");
    const why = reason === undefined ? "" : ` (${reason.replaceAll("_", " ")})`;
    return {
      agent: "chaos",
      message: `monkey stopped${why}; ${plural(num(data, "kills") ?? 0, "kill")}, ${num(data, "skipped") ?? 0} skipped, seed ${num(data, "seed") ?? "unknown"}`,
    };
  },
  "chaos.kill_skipped": (event) => {
    const data = event.data;
    const target = str(data, "target");
    return {
      agent: "chaos",
      message: `skipped kill ${num(data, "n") ?? "?"}${target === undefined ? "" : ` of the ${target}`}: ${reasonOf(data) ?? "no reason recorded"}`,
    };
  },
  process_killed: () => ({ agent: "system", message: "process stopped" }),
  build_sandbox: (event) =>
    event.data?.active === true
      ? { agent: "controller", message: "builds run in a file sandbox" }
      : {
          agent: "controller",
          message: `builds run without a file sandbox: ${reasonOf(event.data) ?? "no reason recorded"}`,
        },
  night_restarted: (event) => {
    const data = event.data;
    const step = num(data, "step");
    const total = num(data, "totalSteps");
    const at = [str(data, "agent"), where(event)].filter((p) => p !== undefined && p !== "");
    const place = at.length === 0 ? "the last step" : at.join(", ");
    const nth =
      step === undefined ? "" : ` (step ${step}${total === undefined ? "" : ` of ${total}`})`;
    const finished = num(data, "finishedSteps") ?? 0;
    const repeated = num(data, "repeated") ?? 0;
    return {
      agent: "system",
      message: `picked up again at ${place}${nth}; ${plural(finished, "finished step")} read from the journal, ${repeated} repeated`,
    };
  },
  scout_done: (event) => {
    const data = event.data;
    const parts = [
      plural(num(data, "modules") ?? 0, "module"),
      ...(str(data, "runtime") === undefined ? [] : [str(data, "runtime") ?? ""]),
      ...(str(data, "build") === undefined ? [] : [str(data, "build") ?? ""]),
      plural(num(data, "testMethods") ?? 0, "test"),
    ];
    return say("scout", event, parts.join(", "));
  },
  scout_failed: (event) => say("scout", event, `could not read: ${reasonOf(event.data) ?? "?"}`),
  framework_probe_opened: (event) =>
    say(
      "challenger",
      event,
      `ran the ${str(event.data, "check") ?? "framework"} probe with java.lang opened to all unnamed modules because ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  libraries_probe_opened: (event) =>
    say(
      "challenger",
      event,
      `ran the ${str(event.data, "check") ?? "libraries"} probe with java.lang opened to all unnamed modules because ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  removed_lines_answered: (event) =>
    say(
      "gatekeeper",
      event,
      `answered the Gitar finding${quoted(str(event.data, "finding"))} on lines that only an earlier push had, in ${str(event.data, "file") ?? "an unknown file"} (comment ${str(event.data, "commentId") ?? num(event.data, "commentId") ?? "?"}, head ${str(event.data, "head") ?? "?"}, base ${str(event.data, "base") ?? "?"})`,
    ),
  removed_answer_failed: (event) =>
    say(
      "gatekeeper",
      event,
      `could not answer Gitar on the removed lines of head ${str(event.data, "head") ?? "?"}: ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  // `ensureClone`: a clone that failed for the network or its time limit gets one more try.
  clone_retry: (event) => {
    const named = cloneRepo(event);
    const which = named.repo === undefined ? "a repository" : "the repository";
    return say(
      event.agent,
      named,
      `could not clone or fetch ${which} (${reasonOf(event.data) ?? "no reason recorded"}); tried once more after ${waitWords(num(event.data, "waitMs"))}`,
    );
  },
  codemod_patch: (event) => {
    const files = num(event.data, "files");
    const pack = str(event.data, "pack");
    return say(
      "codemod",
      event,
      `${pack === undefined ? "codemod" : `${pack} pack`} changed ${files === undefined ? "some files" : plural(files, "file")}`,
    );
  },
  codemod_failed: (event) => say("codemod", event, `failed: ${reasonOf(event.data) ?? "?"}`),
  codemod_reset_failed: (event) =>
    say("codemod", event, `could not put the worktree back: ${reasonOf(event.data) ?? "?"}`),
  codemod_skipped: (event) => {
    const step = str(event.data, "step") ?? "?";
    return say(
      "codemod",
      event,
      `the codemods failed in step ${step}, so the worker starts from the original code`,
    );
  },
  codemod_refusals_sent: (event) =>
    say(
      "controller",
      event,
      `the checks refused the automatic rewrite (${reasonOf(event.data) ?? "no reason recorded"}), so the Migrator gets the evidence and fixes it`,
    ),
  tests_passed: (event) => {
    const tests = num(event.data, "tests");
    const jdk = str(event.data, "jdk");
    return say(
      "codemod",
      event,
      `compiles and ${tests === undefined ? "the tests" : plural(tests, "test")} pass${jdk === undefined ? "" : ` on JDK ${jdk}`}`,
    );
  },
  tests_failed: (event) =>
    say("characterizer", event, `tests failed: ${reasonOf(event.data) ?? "no detail"}`),
  module_merged: mergedLines,
  module_refused: refused,
  // The Migrator's own `module_parked` is repeated by the pipeline's `parked`; print it once.
  module_parked: (event) => (event.agent === "migrator" ? undefined : parked(event)),
  module_unchanged: (event) =>
    say(
      "controller",
      event,
      `no change needed, ${str(event.data, "reason") ?? "the patch is empty"}`,
    ),
  unchanged_patch: (event) => {
    const hash = str(event.data, "patchHash");
    const gate = str(event.data, "gate") ?? "the gate";
    return say(
      "controller",
      event,
      `Tirion left the patch${hash === undefined ? "" : ` ${hash.slice(0, 12)}`} unchanged, so it was not pushed again and ${gate} was not asked again`,
    );
  },
  approval_denied_returned: (event) => {
    const round = num(event.data, "round");
    return say(
      "controller",
      event,
      `a person refused the patch and wrote why${quoted(str(event.data, "reason"))}; the Migrator gets it back${round === undefined ? "" : ` (round ${round})`}`,
    );
  },
  person_refusals_failed: (event) =>
    say(
      "controller",
      event,
      `the reasons people wrote for this module could not be read: ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  approval_denied_not_returned: (event) => {
    const why = str(event.data, "reason");
    const left =
      why === "rounds_used"
        ? "no further round is left tonight"
        : why === "attempts_used"
          ? "no further attempt is left tonight"
          : why === "no_checkpoint"
            ? "no saved state is left to go on from"
            : (why ?? "no reason recorded");
    return say("controller", event, `a person refused ${event.module ?? "the module"} and ${left}`);
  },
  finding_answered: (event) => {
    const head = str(event.data, "head");
    return say(
      "controller",
      event,
      `answered Gitar's finding${quoted(str(event.data, "finding"))}${head === undefined ? "" : ` on ${head.slice(0, 12)}`} with Tirion's answer; Gitar decides`,
    );
  },
  finding_answer_accepted: (event) =>
    say(
      "controller",
      event,
      `Gitar closed the answered finding${quoted(str(event.data, "findings"))}; the same patch goes through every gate again`,
    ),
  finding_answer_kept: (event) =>
    say(
      "controller",
      event,
      `Gitar kept the answered finding${quoted(str(event.data, "findings"))}; Tirion gets its reply`,
    ),
  finding_answer_failed: (event) =>
    say(
      "controller",
      event,
      `could not answer Gitar's finding: ${str(event.data, "reason") ?? "no detail"}`,
    ),
  finding_answer_timeout: (event) => {
    const head = str(event.data, "head");
    const limit = num(event.data, "limitMs");
    return say(
      "controller",
      event,
      `Gitar gave no verdict on the answered finding${head === undefined ? "" : ` on ${head.slice(0, 12)}`}${limit === undefined ? "" : ` within ${goneText(limit)}`}; the finding counts as kept and Tirion gets one more attempt`,
    );
  },
  finding_answer_read_failed: (event) =>
    say(
      "controller",
      event,
      `could not read Gitar's threads after the answer (${str(event.data, "message") ?? "no reason recorded"}); asked again at the next poll`,
    ),
  resumed_from_checkpoint: (event) => {
    const attempt = num(event.data, "attempt");
    if (str(event.data, "stage") === "gates") {
      return say(
        "controller",
        event,
        `goes on at the gates with the patch of ${attempt === undefined || attempt === 0 ? "the automatic rewrite" : `attempt ${attempt}`}; nothing before it is done again`,
      );
    }
    return say(
      "controller",
      event,
      `goes on with the Migrator${attempt === undefined ? "" : ` at attempt ${attempt}`}`,
    );
  },
  checkpoint_not_used: (event) =>
    say(
      "controller",
      event,
      `starts from the beginning: the saved place was not used, ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  worktree_started_clean: (event) => {
    const removed = num(event.data, "removed") ?? 0;
    return say(
      "controller",
      event,
      `starts again from the base commit; ${plural(removed, "changed file")} of the interrupted run ${removed === 1 ? "was" : "were"} removed`,
    );
  },
  patch_source_unproven: (event) =>
    say(
      "controller",
      event,
      "the automatic rewrite's patch counts as Tirion's: the worktree could not be shown to be the base commit's, so the release gate applies",
    ),
  restored_tests_sent: (event) =>
    say(
      "controller",
      event,
      `the recipes also changed tests (${str(event.data, "files") ?? "files not recorded"}); they stay as they were, and the Migrator is asked to make main code and build files fit them`,
    ),
  "dispatcher.cycle_link_dropped": (event) =>
    say(
      "dispatcher",
      event,
      `does not wait for ${str(event.data, "dependency") ?? "a module"}: they wait for each other, and that one comes later`,
    ),
  "controller.cycle_link_dropped": (event) =>
    say(
      "controller",
      event,
      `does not wait for ${str(event.data, "dependency") ?? "a module"}: they wait for each other, and that one comes later`,
    ),
  worktree_lock_removed: (event) =>
    say(
      "controller",
      event,
      "removed a git lock a killed run had left in the worktree, so it can be reset",
    ),
  worktree_lock_kept: (event) =>
    say(
      "controller",
      event,
      `left a git lock in the worktree as it is (${reasonOf(event.data) ?? "no reason recorded"})`,
    ),
  worktree_reset_failed: (event) =>
    say(
      "controller",
      event,
      `could not bring the worktree back to the base commit (${reasonOf(event.data) ?? "no reason recorded"}); the module waits for the next run`,
    ),
  checkpoint_failed: (event) =>
    say(
      "controller",
      event,
      `could not ${str(event.data, "step") === "remove" ? "remove" : "save"} its place in the night (${reasonOf(event.data) ?? "no reason recorded"}); after a crash it starts from the beginning`,
    ),
  module_skipped: (event) =>
    say("controller", event, `skipped: ${reasonOf(event.data) ?? "no reason recorded"}`),
  merged: mergedLines,
  refused,
  parked,
  hiding_flag_tests_ran: (event) => {
    const setting = str(event.data, "setting") ?? "a setting";
    const file = str(event.data, "file") ?? "an unknown file";
    const tests = num(event.data, "tests") ?? 0;
    return say(
      "challenger",
      event,
      `${setting} in ${file} is set, but ${plural(tests, "test")} ran anyway`,
    );
  },
  challenge_refused: (event) =>
    say("challenger", event, `refused, ${reasonOf(event.data) ?? "no evidence recorded"}`),
  package_check: (event) => {
    const status = str(event.data, "status");
    if (status === "passed") return say("challenger", event, "the module still packages");
    if (status === "failed")
      return say("challenger", event, "the module can no longer be packaged");
    return say(
      "challenger",
      event,
      `the packaging check did not run: ${str(event.data, "detail") ?? "no reason recorded"}`,
    );
  },
  program_start_before: (event) =>
    say(
      event.agent,
      event,
      `started the programs of the old code on the old Java: ${str(event.data, "detail") ?? "no detail recorded"}`,
    ),
  program_start_check: (event) => {
    const status = str(event.data, "status");
    const detail = str(event.data, "detail") ?? "no detail recorded";
    if (status === "passed")
      return say("challenger", event, `the programs that were judged start: ${detail}`);
    if (status === "failed")
      return say("challenger", event, `a program that started before no longer starts: ${detail}`);
    return say("challenger", event, `the program start check did not run: ${detail}`);
  },
  framework_check: (event) => {
    const status = str(event.data, "status");
    if (status === "passed")
      return say("challenger", event, "the module's Spring reads the new classes");
    if (status === "failed")
      return say("challenger", event, "the module's Spring is too old to read the new classes");
    return say(
      "challenger",
      event,
      `the Spring check did not run: ${str(event.data, "detail") ?? "no reason recorded"}`,
    );
  },
  libraries_check: (event) => {
    const status = str(event.data, "status");
    if (status === "passed")
      return say("challenger", event, "the libraries of the module read the new classes");
    if (status === "failed")
      return say("challenger", event, "a library of the module is too old to read the new classes");
    return say(
      "challenger",
      event,
      `the library check did not run: ${str(event.data, "detail") ?? "no reason recorded"}`,
    );
  },
  package_retried_online: (event) =>
    say(
      "challenger",
      event,
      "the packaging build lacked an artifact offline and ran once more online",
    ),
  package_fell_back: (event) =>
    say(
      "challenger",
      event,
      "the old code already fails at verify, so the module is checked with package instead",
    ),
  package_before_fell_back: (event) =>
    say(
      event.agent,
      event,
      `the old build failed at verify, so package was measured: ${str(event.data, "status") ?? "no status recorded"}`,
    ),
  package_not_checked: (event) =>
    say(
      event.agent,
      event,
      `goes on with packaging not checked, the machine failed it again: ${str(event.data, "detail") ?? "no reason recorded"}`,
    ),
  scan_download_failed: (event) =>
    say(
      "gatekeeper",
      event,
      `the SonarQube scan job of ${str(event.data, "headSha") ?? "the head"} could not download: ${str(event.data, "host") ?? "a host"} answered ${str(event.data, "status") ?? "with an error"}; the patch is not to blame`,
    ),
  scan_started_again: (event) =>
    say(
      "gatekeeper",
      event,
      `closed and reopened the pull request to start the scan job again (try ${num(event.data, "try") ?? "?"})`,
    ),
  scan_restart_failed: (event) =>
    say(
      "gatekeeper",
      event,
      `could not start the scan job again: ${str(event.data, "message") ?? "no reason recorded"}`,
    ),
  scan_download_parked: (event) =>
    say(
      "gatekeeper",
      event,
      `the scan job kept failing on a download, nothing is wrong with the patch; tried again the next night (${reasonOf(event.data) ?? "no reason recorded"})`,
    ),
  "scan_restart.closed": (event) =>
    say("gatekeeper", event, "closed the pull request for a moment to start its scan job again"),
  "scan_restart.reopened": (event) =>
    say("gatekeeper", event, "reopened the pull request; its scan job starts again"),
  "scan_restart.reopened_after_crash": (event) =>
    say("gatekeeper", event, "reopened the pull request the crew had closed before a crash"),
  "scan_restart.closed_by_person": (event) =>
    say(
      "gatekeeper",
      event,
      `left the pull request ${str(event.data, "state") ?? "closed"}: the crew did not close it, so it is not reopened`,
    ),
  "scan_restart.no_new_scan": (event) =>
    say("gatekeeper", event, "no new scan job showed after reopening the pull request"),
  "gitar.limit_near": (event) =>
    say("gatekeeper", event, "Gitar says this account is close to its monthly review limit"),
  "gitar.deferred": (event) =>
    say(
      "gatekeeper",
      event,
      `Gitar deferred its review: ${str(event.data, "note") ?? "no note recorded"}`,
    ),
  gitar_deferred_parked: (event) =>
    say(
      "gatekeeper",
      event,
      `${reasonOf(event.data) ?? "gitar_deferred"}; the module is parked and not merged`,
    ),
  "controller.gitar_deferred_stop": (event) =>
    say(
      "controller",
      event,
      `${plural(num(event.data, "count") ?? 3, "module")} in a row ended with a deferred Gitar review, none could merge; no new module starts tonight`,
    ),
  "controller.fault_not_counted": (event) =>
    say(
      "controller",
      event,
      `an outside service failed the module, not this machine; not counted as a fault in a row (${reasonOf(event.data) ?? "no reason recorded"})`,
    ),
  "sonar.scan_failed": (event) =>
    say(
      "gatekeeper",
      event,
      `the SonarQube scan job ended ${str(event.data, "conclusion") ?? "without success"}; no longer waiting for SonarQube`,
    ),
  pull_request_opened: (event) => {
    const pr = str(event.data, "pullRequest") ?? str(event.data, "url");
    return say("gatekeeper", event, pr === undefined ? "pull request opened" : `opened ${pr}`);
  },
  pull_request_updated: (event) => {
    const n = num(event.data, "prNumber");
    return say(
      "gatekeeper",
      event,
      `updated the open pull request${n === undefined ? "" : ` #${n}`} with the new patch instead of opening one`,
    );
  },
  pull_request_taken: (event) => {
    const n = num(event.data, "prNumber");
    return say(
      "gatekeeper",
      event,
      `left a person's open pull request${n === undefined ? "" : ` #${n}`} on the branch alone and opened none`,
    );
  },
  patch_pushed: (event) => {
    const files = event.data?.files;
    const count = Array.isArray(files) ? files.length : undefined;
    const branch = str(event.data, "branch") ?? "the branch";
    return say(
      "gatekeeper",
      event,
      `pushed ${count === undefined ? "the patch" : plural(count, "file")} to ${branch}`,
    );
  },
  patch_empty: (event) => {
    const base = str(event.data, "baseCommit");
    return say(
      "gatekeeper",
      event,
      `nothing to push, the worktree holds no change${base === undefined ? "" : ` over ${base}`}`,
    );
  },
  head_waited: (event) => {
    const seconds = num(event.data, "seconds");
    return say(
      "gatekeeper",
      event,
      `GitHub showed the pushed commit on the pull request after ${seconds === undefined ? "a wait" : plural(seconds, "second")}; the checks run on it`,
    );
  },
  head_old: (event) =>
    say(
      "gatekeeper",
      event,
      `GitHub still shows ${str(event.data, "headSha") ?? "the old head"} after the push, waiting for the pushed commit`,
    ),
  head_not_shown: (event) => {
    const seconds = num(event.data, "seconds");
    return say(
      "gatekeeper",
      event,
      `GitHub did not show the pushed commit on the pull request${seconds === undefined ? "" : ` within ${plural(seconds, "second")}`}; the module is tried again later`,
    );
  },
  head_compare_failed: (event) =>
    say(
      "gatekeeper",
      event,
      `could not compare the pull request's head with the pushed commit: ${str(event.data, "message") ?? "no reason recorded"}`,
    ),
  head_changed: (event) =>
    say(
      "gatekeeper",
      event,
      `the pull request's head changed to ${str(event.data, "headSha") ?? "a new commit"} while the checks waited; they start again on it`,
    ),
  head_watch_failed: (event) =>
    say(
      "gatekeeper",
      event,
      `could not look at the pull request's head while the checks waited: ${str(event.data, "message") ?? "no reason recorded"}`,
    ),
  check_not_run: (event) =>
    say(
      "gatekeeper",
      event,
      `${str(event.data, "name") ?? "a check"} did not run: ${str(event.data, "detail") ?? "no reason recorded"}`,
    ),
  // Emitted only when an attempt got more than the fixed cap of a session.
  attempt_cap_raised: (event) => {
    const cap = num(event.data, "capUsd");
    const fixed = num(event.data, "fixedUsd");
    const left = num(event.data, "leftUsd");
    return say(
      "migrator",
      event,
      `attempt ${event.attempt ?? "?"} may spend ${cap === undefined ? "more" : usd(cap)}, more than the fixed ${fixed === undefined ? "cap" : usd(fixed)}${left === undefined ? "" : `: ${usd(left)} of the budget is left`}`,
    );
  },
  tirion_cost_cap: (event) => {
    const cost = num(event.data, "costUsd");
    const cap = num(event.data, "maxUsd");
    return say(
      "migrator",
      event,
      `Tirion stopped at its spending cap${cap === undefined ? "" : ` of ${usd(cap)}`}${cost === undefined ? "" : `, cost ${usd(cost)}`}; the attempt failed`,
    );
  },
  failed_run_judged: (event) => {
    const outcome = str(event.data, "outcome") ?? "failed";
    const why = outcome === "cost_cap" ? "stopped at its spending cap" : "failed";
    return say(
      "migrator",
      event,
      `Tirion's run ${why} but left a new patch; the Challenger judges it`,
    );
  },
  failed_session_accepted: (event) => {
    const checks = event.data?.checks;
    const count = Array.isArray(checks) ? checks.length : 0;
    return say(
      "gatekeeper",
      event,
      `Tirion's session ended as failed, but the patch passed all ${plural(count, "check")}, so the crew approves it`,
    );
  },
  session_from_earlier_night: (event) => {
    const epoch = str(event.data, "epoch");
    return say(
      "gatekeeper",
      event,
      `the worker session of this patch was found in the night of ${epoch ?? "an earlier night"}`,
    );
  },
  tirion_admission_failed: (event) =>
    say(
      "migrator",
      event,
      `Tirion's admission trial failed (${reasonOf(event.data) ?? "no reason recorded"}); the next module asks again`,
    ),
  // `tirion.vortex_retry`: `tirion vortex status` could not be asked and is asked again.
  vortex_retry: (event) => {
    const next = num(event.data, "try");
    const tries = num(event.data, "tries");
    const waitMs = num(event.data, "waitMs");
    const which =
      next === undefined
        ? "again"
        : `again (try ${next}${tries === undefined ? "" : ` of ${tries}`})`;
    const wait = waitMs === undefined ? "" : ` in ${Math.round(waitMs / 1000)} s`;
    return say(
      "migrator",
      event,
      `tirion vortex status could not be asked (${str(event.data, "message") ?? "no reason recorded"}), so it is asked ${which}${wait}`,
    );
  },
  // `tirion.scratch_removed`: the crew's scratch folder is never part of a patch.
  scratch_removed: (event) =>
    say(
      "migrator",
      event,
      "Tirion's session ended and the crew's scratch folder was removed, so nothing in it reaches the patch or the Challenger",
    ),
  // `tirion.scratch_kept`: a folder of that name that the repository tracks is its own.
  scratch_kept: (event) =>
    say(
      "migrator",
      event,
      "the repository itself tracks a folder named like the crew's scratch folder, so it is left alone and checked like any other",
    ),
  scratch_remove_failed: (event) =>
    say(
      "migrator",
      event,
      `the crew's scratch folder could not be removed (${reasonOf(event.data) ?? "no reason recorded"}); the checks still skip it`,
    ),
  // `challenger.scratch_check_failed`: git could not say whether the scratch folder is tracked.
  scratch_check_failed: (event) =>
    say(
      "challenger",
      event,
      `git could not say whether the repository tracks the scratch folder (${reasonOf(event.data) ?? "no reason recorded"}), so the class scan skips it`,
    ),
  // `tirion.task_too_large`: the module's task text does not fit one argument.
  task_too_large: (event) =>
    say(
      "migrator",
      event,
      `the module's task text is too large to hand to Tirion (${reasonOf(event.data) ?? "no reason recorded"}), so the module is parked; the machine is fine`,
    ),
  // `tirion.no_session`, met by its base like the worker's other `tirion.*` events.
  no_session: (event) => {
    const settled = num(event.data, "settledUsd") ?? 0;
    const charged =
      settled > 0 ? `only the ${usd(settled)} Tirion reported was charged` : "nothing was charged";
    return say(
      "migrator",
      event,
      `Tirion started but never opened a session, a fault of the machine and not of the module, so it runs again and ${charged}`,
    );
  },
  base_tree_failed: (event) =>
    say(
      "migrator",
      event,
      `git could not read the module's base commit (${reasonOf(event.data) ?? "no reason recorded"}), so nothing was measured and the module is tried again`,
    ),
  // `keepBaseLineEndings`: lines that came back with another ending than the file's base version.
  line_endings_kept: (event) =>
    say(
      event.agent,
      event,
      `put back the line endings of ${plural(num(event.data, "files") ?? 0, "file")} as in the base commit, so unchanged lines do not count as new code`,
    ),
  line_endings_failed: (event) =>
    say(
      event.agent,
      event,
      `could not put back the line endings of the base commit (${reasonOf(event.data) ?? "no reason recorded"}); the patch is measured as it is`,
    ),
  workflow_change_refused: (event) => {
    const files = event.data?.files;
    const named = Array.isArray(files) && files.length > 0 ? files.map(String).join(", ") : "";
    return say(
      "migrator",
      event,
      `Tirion changed workflow files${named === "" ? "" : ` (${named})`}, which the crew may not push and cannot put back without a base commit, so the module waits for a person`,
    );
  },
  // `controller.store_key_failed`, and the same failure before an admission or an Omega call.
  store_key_failed: (event) =>
    say(
      event.agent,
      event,
      `the machine could not set up the key of its encrypted stores (${reasonOf(event.data) ?? "no reason recorded"}), so nothing was started and nothing was charged`,
    ),
  tirion_permission_resume: (event) => {
    const resume = num(event.data, "resume") ?? 1;
    const max = num(event.data, "maxResumes") ?? 3;
    if (event.data?.build === false) {
      return say(
        event.agent,
        event,
        `a command of Tirion's that is not the build was refused; the crew does not run it and continues the same session without it (${resume} of ${max})`,
      );
    }
    return say(
      event.agent,
      event,
      `a command of Tirion's was refused; continuing the same session with the crew's build result (${resume} of ${max})`,
    );
  },
  tirion_stream_broken: (event) =>
    say(
      event.agent,
      event,
      `the connection to the model broke (run ${num(event.data, "broken") ?? 1}); this is not the module's failure and no attempt is counted, so the crew builds and the work goes on in ${(num(event.data, "broken") ?? 1) === 1 ? "the same session" : "a new session"}`,
    ),
  tirion_stream_machine_fault: (event) =>
    say(
      event.agent,
      event,
      `the connection to the model broke for good in ${num(event.data, "modules") ?? 3} different modules in a row, so this is a fault of the machine or the provider and the night counts it as one`,
    ),
  crew_build_started: (event) =>
    say(
      event.agent,
      event,
      event.data?.command === "unknown"
        ? "Tirion was refused a command its output does not name, so the crew runs the build itself in the worktree, offline"
        : "Tirion may not run the build, so the crew runs it itself in the worktree, offline",
    ),
  crew_build_done: (event) => {
    const data = event.data;
    if (data?.started === false) {
      return say(
        event.agent,
        event,
        `the crew's own build could not start (${reasonOf(data) ?? "no reason recorded"}); the session is told so`,
      );
    }
    const seconds = Math.round((num(data, "durationMs") ?? 0) / 1000);
    const tests = num(data, "tests");
    const counts =
      tests === undefined
        ? ""
        : `, ${plural(tests, "test")} run, ${num(data, "failures") ?? 0} failed, ${plural(num(data, "errors") ?? 0, "error")}`;
    const end =
      data?.timedOut === true
        ? "did not finish within its time limit"
        : `ended with exit code ${String(num(data, "exitCode") ?? "unknown")}`;
    return say(
      event.agent,
      event,
      `the crew's own build ${end} after ${plural(seconds, "second")}${counts}; the result goes to the session`,
    );
  },
  build_report_unreadable: (event) => {
    const classes = event.data?.classes;
    const named =
      Array.isArray(classes) && classes.length > 0
        ? classes.map(String).join(", ")
        : "tests it could not name";
    return say(
      event.agent,
      event,
      `the build ran, but its test report is cut off for ${named}; what can still be read of it goes to the session`,
    );
  },
  coverage_zero: (event) =>
    say("characterizer", event, `line coverage 0: ${reasonOf(event.data) ?? "no test ran"}`),
  coverage_agent_conflict: (event) =>
    say(
      "characterizer",
      event,
      "the project brings its own coverage agent, so coverage is measured with that one",
    ),
  coverage_agent_attached: (event) =>
    say(
      "characterizer",
      event,
      "the project sets the test JVM's options itself, so the coverage agent is attached directly",
    ),
  coverage_generated_left_out: (event) =>
    say(
      "characterizer",
      event,
      `${num(event.data, "files") ?? "some"} generated files (${num(event.data, "lines") ?? "?"} lines) are left out of the coverage figure`,
    ),
  coverage_unmoved: (event) =>
    say(
      "characterizer",
      event,
      `the merged tests did not change the measured coverage, so the measurement is in doubt: ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  flaky_rerun: (event) => say("gatekeeper", event, "a flaky step ran again"),
  module_error: (event) => say("controller", event, `error: ${reasonOf(event.data) ?? "?"}`),
  module_awaiting_approval: (event) => say("controller", event, "waiting for your approval"),
  approval_required: (event) => say("controller", event, "approval required"),
  budget_refused: (event) =>
    say("controller", event, `budget refused: ${reasonOf(event.data) ?? "cap reached"}`),
  "dispatcher.repo_parked": (event) =>
    say(
      "controller",
      event,
      `parked, waiting for a person: ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  overrides_applied: (event) => {
    const attempts = num(event.data, "attempts");
    const approve = event.data?.approveEverything === true;
    return say(
      "controller",
      event,
      `repository overrides apply${attempts === undefined ? "" : `: ${plural(attempts, "attempt")} at most`}${approve ? ", every change needs your approval" : ""}`,
    );
  },
  "clerk.chat_report_posted": (event) =>
    say(
      "clerk",
      event,
      `report posted to chat (${plural(num(event.data, "channels") ?? 0, "channel")})`,
    ),
  "clerk.chat_report_failed": (event) =>
    say("clerk", event, `report not posted to chat: ${reasonOf(event.data) ?? "?"}`),
  "clerk.report_write_failed": (event) =>
    say(
      "clerk",
      event,
      `the issue is posted, but writing the report files failed: ${reasonOf(event.data) ?? "?"}`,
    ),
  "clerk.report_fallback": (event) =>
    say(
      "clerk",
      event,
      `the saved facts could not be rendered, the report keeps the night's text: ${reasonOf(event.data) ?? "?"}`,
    ),
  "report.issue_posted": (event) =>
    say("clerk", event, `report posted as an issue: ${str(event.data, "url") ?? "?"}`),
  "report.issue_failed": (event) =>
    say("clerk", event, `report not posted as an issue: ${reasonOf(event.data) ?? "?"}`),
  chat_approval_posted: (event) => say("controller", event, "approval request posted to chat"),
  chat_account_posted: () => ({
    agent: "controller",
    message: "the hold of the model account was posted to chat",
  }),
  chat_account_failed: (event) => ({
    agent: "controller",
    message: `the hold of the model account could not be posted to chat: ${str(event.data, "reason") ?? "no reason"}`,
  }),
  chat_approval_failed: (event) =>
    say("controller", event, `approval request not posted to chat: ${reasonOf(event.data) ?? "?"}`),
  handoff: (event) => {
    const data = event.data;
    const from = str(data, "from") ?? event.agent;
    const to = str(data, "to") ?? "the next role";
    const module = str(data, "module") ?? event.module ?? "a module";
    const attempt = num(data, "attempt");
    const what = str(data, "patchHash") === undefined ? "the work" : "the patch";
    return {
      agent: from,
      message: `handed ${what} for ${module} to the ${to}${attempt === undefined ? "" : ` (attempt ${attempt})`}`,
    };
  },
  release_gate_failed: (event) =>
    say("gatekeeper", event, `release gate failed: ${reasonOf(event.data) ?? "?"}`),
  manifest_remeasured: (event) => {
    const filled = event.data?.filled;
    const parts = Array.isArray(filled) ? filled.join(" and ") : "the missing checks";
    return say(
      "characterizer",
      event,
      `measured ${parts} of the old build again, which the machine had kept from running before`,
    );
  },
  pit_measured_again: (event) => {
    const data = event.data;
    const runText = (key: string): string => {
      const run = data?.[key];
      if (run === undefined || run === null || typeof run !== "object" || Array.isArray(run))
        return "?";
      const killed = num(run, "killed");
      const total = num(run, "total");
      if (killed === undefined || total === undefined) return "not run";
      const lost = num(run, "lost");
      return `${killed} of ${total} killed${lost ? `, ${plural(lost, "result")} lost` : ""}`;
    };
    const old = str(data, "build") === "old";
    return say(
      old ? "characterizer" : "challenger",
      event,
      `measured the mutation score of the ${old ? "old" : "new"} build again, alone, as results may have been lost: ${runText("first")}, then ${runText("second")}`,
    );
  },
  manifest_remeasure_failed: (event) =>
    say(
      "characterizer",
      event,
      `could not measure the old build again, so the stored baseline stays: ${reasonOf(event.data) ?? "?"}`,
    ),
  golden_confirmed: notRepeated("golden", "unstable", "they are not held against the migration"),
  golden_confirm_failed: oldNotAsked("golden"),
  golden_confirm_unavailable: oldNotAsked("golden"),
  fuzz_unconfirmed: notRepeated("fuzz", "calls", "they are no counterexample"),
  fuzz_confirm_failed: oldNotAsked("fuzz"),
  child_recorded: (event) => {
    const calls = num(event.data, "calls") ?? 0;
    return say(
      "challenger",
      event,
      `recorded the behaviour of the part ${str(event.data, "path") ?? "?"} below it, ${plural(calls, "call")}`,
    );
  },
  child_not_run: (event) =>
    say(
      "challenger",
      event,
      `could not check the part ${str(event.data, "path") ?? "?"} below it, so it is left out: ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  children_time_limit: (event) =>
    say(
      "challenger",
      event,
      `ran out of time before the part ${str(event.data, "path") ?? "?"} below it, so it is not checked`,
    ),
  capture_through_children: (event) =>
    say(
      "challenger",
      event,
      `its tests run in the parts below it, so they were run from the top: ${someOf(event.data?.modules) ?? "no part named"}`,
    ),
  // The `recheck` command says it with a repository and two commits, the check itself with a count.
  recheck_started: (event) => {
    const count = num(event.data, "modules");
    const repo = str(event.data, "repo");
    return say(
      "challenger",
      event,
      count === undefined
        ? `started a second check of ${repo ?? "the repository"}, comparing two commits`
        : `started a second check of ${plural(count, "module")}`,
    );
  },
  recheck_module: (event) => {
    const status = str(event.data, "status");
    const result =
      status === "same"
        ? "behaves as before"
        : status === "different"
          ? "behaves differently"
          : status === "not_run"
            ? "had nothing to compare"
            : "could not be checked";
    return say(
      "challenger",
      event,
      `second check: ${str(event.data, "path") ?? "a module"} ${result}`,
    );
  },
  test_keeper_check_red: (event) =>
    say(
      "characterizer",
      event,
      "the test writer's own check was red, but it added new tests; the crew's build decides on them",
    ),
  golden_explained_by_content: (event) =>
    say(
      "challenger",
      event,
      `the text of a library object changed but its content did not (${str(event.data, "type") ?? "unknown type"}), so the difference is not held against the migration`,
    ),
  golden_asked_alone: (event) =>
    say(
      "challenger",
      event,
      `a call was refused on one build only; asked again alone it gave the same answer on both, so it is no difference (${str(event.data, "call") ?? "a call"})`,
    ),
  golden_ask_alone_failed: (event) =>
    say(
      "challenger",
      event,
      `could not ask a refused call again alone, so its difference stands: ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  golden_parts_failed: (event) =>
    say(
      "challenger",
      event,
      `could not compare library objects by content, so their differences stand: ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  // The evaluation's arms (`eval/arms`), written as `eval.<kind>` beside the arm's result.
  "eval.arm_started": (event) => {
    const data = event.data;
    const how =
      data?.fromNight === true
        ? ", reading a night that already ran"
        : data?.fake === true
          ? ", with fakes"
          : "";
    return say(event.agent, event, `evaluation arm ${str(data, "arm") ?? "?"} started${how}`);
  },
  "eval.arm_finished": (event) => {
    const states = event.data?.states;
    const named =
      Array.isArray(states) && states.length > 0 ? states.map(String).join(", ") : "none";
    return say(
      event.agent,
      event,
      `evaluation arm ${str(event.data, "arm") ?? "?"} finished, crew states: ${named}`,
    );
  },
  "eval.arm_failed": (event) =>
    say(
      event.agent,
      event,
      `the evaluation arm could not run for a reason of the machine (${reasonOf(event.data) ?? "no reason recorded"}); its patch is empty`,
    ),
  "eval.night_not_started": (event) =>
    say(
      event.agent,
      event,
      `the night of the evaluation did not start: ${reasonOf(event.data) ?? "no reason recorded"}`,
    ),
  "eval.night_exited": (event) =>
    say(
      event.agent,
      event,
      `the night of the evaluation ended with exit code ${String(num(event.data, "code") ?? "unknown")}`,
    ),
  "eval.night_machine_fault": (event) => {
    // `nightMachineFault` starts most reasons with `machine fault: `, which the sentence says.
    const reason = reasonOf(event.data) ?? "no reason recorded";
    const prefix = "machine fault: ";
    const bare = reason.startsWith(prefix) ? reason.slice(prefix.length) : reason;
    return say(
      event.agent,
      event,
      `the night failed for a reason of the machine, not of the code, so the arm has no result: ${bare}`,
    );
  },
  "eval.approval_head_merged": (event) =>
    say(
      event.agent,
      event,
      `pull request ${headOf(event.data)}, which waits for the first-merge approval, was merged into the local clone for scoring`,
    ),
  "eval.approval_head_skipped": (event) =>
    say(
      event.agent,
      event,
      `pull request ${headOf(event.data)} was left out of the scoring: ${str(event.data, "why") ?? "no reason recorded"}`,
    ),
  worktree_base_moved: (event) => {
    const module = event.module ?? str(event.data, "module");
    const place = [event.repo, module].filter((part) => part !== undefined).join(" ");
    const short = (key: string): string => (str(event.data, key) ?? "?").slice(0, 7);
    const text = `the branch moved from ${short("from")} to ${short("to")}; the module starts at the new commit`;
    return { agent: "controller", message: place === "" ? text : `${place}: ${text}` };
  },
};

/**
 * Kinds left out of `night-shift.log` on purpose: heartbeats, the start and end of internal steps,
 * clone, build and capture chatter, and bookkeeping a person does not act on. `night.log` and
 * `events.jsonl` still hold every one of them.
 */
export const QUIET_KINDS: readonly string[] = [
  "controller.gh_resolved",
  "sessions_swept",
  "pull_request_checked",
  "admission_refused",
  "applied",
  "approval_checked",
  "approval_head_moved",
  "approval_head_pending",
  "approval_requested",
  "attempt_failed",
  "attempt_patch",
  "attempt_resumed",
  "attempt_started",
  "autonomy_decision",
  "autonomy_earned",
  "autonomy_first_merge",
  "autonomy_pass",
  "autonomy_refusal",
  "autonomy_revoked",
  "autonomy_state_unreadable",
  "base_recorded",
  "base_tree_unavailable",
  "behaviour_capture_failed",
  "behaviour_capture_started",
  "behaviour_not_run",
  "behaviour_remeasure_started",
  "budget_checked",
  // The module's place is saved and removed at every step; only a resume or an unused place is told.
  "checkpoint_removed",
  "checkpoint_written",
  "build_done",
  "build_failed",
  "build_started",
  "capture_commit_checked",
  "capture_failed",
  "capture_started",
  "captured",
  "challenge_environment",
  "challenge_failed",
  "challenge_mode_mismatch",
  "challenge_started",
  "challenger_mode",
  "characterize_done",
  "characterize_failed",
  "characterize_started",
  "check_failed",
  "check_finished",
  "check_skipped",
  "check_started",
  "clone_done",
  "clone_partial_removed",
  "clone_refreshed",
  "clone_reused",
  "codemod_started",
  "codemod_step_done",
  "codemod_step_failed",
  "codemod_step_started",
  "consolidated_refused",
  "cost_cap",
  "coverage_after_tests",
  "coverage_measured",
  "coverage_not_applicable",
  "coverage_unavailable",
  "dependencies_resolved",
  "dependencies_unresolved",
  "cycle_found",
  "dispatcher.carried",
  "dispatcher.carry_over_read",
  "dispatcher.done_remeasured",
  "dispatcher.planned",
  "dispatcher.scored",
  "dispatcher.skipped",
  "error",
  "execution_missing",
  "exited",
  "failed",
  "finished",
  "frozen_hook_ready",
  "frozen_hook_unavailable",
  "frozen_added_removed",
  "frozen_restore_failed",
  "frozen_restore_skipped",
  "frozen_tests_restored",
  "gate",
  "gitar.no_verdict",
  "gitar.read_failed",
  "gitar.timeout",
  "gitar.waiting",
  "gitar_waits_for_newer",
  "golden_recorded",
  "handed_to_migrator",
  "injection_found",
  "injection_passed",
  "injection_remote_not_run",
  "injection_scan_started",
  "intent",
  "ledger_broken",
  "lesson_active",
  "lesson_candidate",
  "lesson_demoted",
  "lesson_expired",
  "lesson_write_refused",
  "lessons_failed",
  "lessons_loaded",
  "lessons_unavailable",
  "manifest_captured",
  "manifest_completed",
  "manifest_conflict",
  "manifest_copied",
  "manifest_loaded",
  "manifest_remeasure_skipped",
  "manifest_remeasure_started",
  "manifest_stored",
  "manifest_tampered",
  "pit_jar_fetch_failed",
  "pit_jar_fetched",
  "merge",
  "merge_decided",
  "merge_parked",
  "migration_before_cached",
  "migration_before_saved",
  "migrator_failed",
  "migrator_reused",
  "migrator_started",
  "module_codemod_only",
  "module_retry",
  "module_started",
  "nothing_to_recover",
  "package_before_cached",
  "package_before_failed",
  "package_before_not_kept",
  "package_before_saved",
  "package_before_shared",
  "package_before_started",
  "patch_changed",
  "patch_refused",
  "plan_reused",
  "program_start_left_out",
  "program_start_retry",
  "pull_request",
  "pull_request_closed",
  "pull_request_failed",
  "pull_request_status",
  "reactor_read",
  "ready",
  "reattempt_requested",
  "received",
  "receipt",
  "reconcile",
  "release_gate_finished",
  "release_gate_started",
  "request_failed",
  "reserved",
  "residue",
  "rested",
  "retry",
  "reused",
  "reviewed",
  "round",
  "scout_started",
  "session",
  "session_recorded",
  "session_resume_failed",
  "session_resumed",
  "settle_failed",
  "settled",
  "settling_previous",
  "sonar.issues_unavailable",
  "sonar.check_runs_failed",
  "sonar.read_failed",
  "sonar.scan_job_unknown",
  "sonar.scan_log_unreadable",
  "sonar.timeout",
  "sonar.waiting",
  "sonar_false_positive_request_failed",
  "sonar_false_positive_requested",
  "sonar_mcp_connected",
  "sonar_mcp_unreachable",
  "sonar_part_unavailable",
  "sonar_skipped",
  "sonar_unavailable",
  "started",
  "step_resumed",
  "task_written",
  "templates_pushed",
  "test_file_restored",
  "test_keeper_failed",
  "test_keeper_missing",
  "test_keeper_pull_request",
  "test_keeper_push",
  "test_keeper_started",
  "test_migration_marked",
  "test_migration_mode",
  "test_only_opens_unread",
  "tirion_environment",
  "tirion_outcome",
  "triage_followed",
  "triage_decision",
  "verify",
  "vortex_checked",
  "work_copy_built",
  "worktree_cleaned",
  "worktree_base_kept",
  "worktree_created",
  "worktree_failed",
  "worktree_git_initialised",
  "worktree_excluded",
  "worktree_unborn",
  "worktree_exclude_failed",
  "worktree_refused",
  "worktree_remove_failed",
  "worktree_removed",
  "worktree_reset",
  "worktree_reused",
  "worktree_set_aside",
  // Like `test_file_restored`: the pull request body names the workflow files for a person.
  "workflow_files_restored",
  // Like `workflow_files_restored`: the pull request body names what a person should know.
  "recipe_files_restored",
  "workflow_restore_failed",
  "chat.error",
  "chat.refused",
  "chat.update_failed",
  "clerk.email_failed",
  "clerk.email_not_run",
  "clerk.email_sent",
  "clerk.facts_collected",
  "clerk.failed",
  "clerk.finished",
  "clerk.report_reused",
  "clerk.report_written",
  "clerk.started",
  "clerk.summary_chosen",
  "clerk.summary_rejected",
  "controller.abort",
  "controller.carry_over_saved",
  "controller.chaos_seed",
  "controller.done_recorded",
  "controller.fault_counted",
  "controller.fault_restart",
  "controller.grace_expired",
  "controller.heartbeat",
  "controller.heartbeat_failed",
  "controller.resubmitted",
  "controller.store_key",
  "controller.worker_failed",
  "controller.workers_abandoned",
  "gitar_delta",
  "sonar_delta",
  // `scan_download_failed` of the gatekeeper says it in words.
  "scan_download_fault",
  "heartbeat",
  "run.started",
  "run.finished",
  "effect.reused",
  "night_finished",
  "module_queued",
  "golden",
  "pit",
  "fuzz",
  "dispatcher.dropped",
  "dispatcher.done",
  "dispatcher.retired",
  "lessons_used",
  "planned",
  "clone_failed",
  "worktree_kept",
  "resuming",
  "role_agent_started",
  "role_agent_failed",
  "role_model_asked",
  "role_model_answered",
  // Every start of the crew; `controller.planned` and `night_restarted` already say it in words.
  "controller.started",
  "plain_log_failed",
  // Repeats at every poll while Gitar has not read Tirion's answer; `finding_answer_timeout` says the end.
  "finding_answer_waits",
];

const quiet: ReadonlySet<string> = new Set(QUIET_KINDS);

/** The part of a kind after its last dot. */
function baseOf(kind: string): string {
  return kind.slice(kind.lastIndexOf(".") + 1);
}

/** The formatter of a kind: by the full kind, then by its base. */
export function formatterFor(kind: string): PlainFormatter | undefined {
  return PLAIN_FORMATTERS[kind] ?? PLAIN_FORMATTERS[baseOf(kind)];
}

/** Whether a kind is in the table or in the quiet list. */
export function isKnownKind(kind: string): boolean {
  return formatterFor(kind) !== undefined || quiet.has(kind) || quiet.has(baseOf(kind));
}

/** `HH:MM` of an instant in a time zone; an unknown zone gives UTC. */
export function clockTime(ts: string, timeZone: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "??:??";
  const make = (zone: string) =>
    new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: zone,
    }).format(date);
  try {
    return make(timeZone);
  } catch {
    return make("UTC");
  }
}

/** The plain lines of one event, `HH:MM  agent  message`, or none for a quiet kind. */
export function plainLines(event: CrewEvent, timeZone: string): string[] {
  const result = formatterFor(event.kind)?.(event);
  if (result === undefined) return [];
  const time = clockTime(event.ts, timeZone);
  return (Array.isArray(result) ? result : [result]).map(
    (line) => `${time}  ${line.agent.padEnd(AGENT_COLUMN)}  ${line.message.replace(/\s+/g, " ")}`,
  );
}
