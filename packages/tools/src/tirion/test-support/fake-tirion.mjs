#!/usr/bin/env node
// A stand-in for `tirion` in tests. The scenario is the first word of the `--prompt` text. Each call
// appends its arguments and environment names to `fake-calls.jsonl` next to the worktree.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const option = (name) => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};
const prompt = option("--prompt") ?? "";
const worktree = option("--cd") ?? process.cwd();
// The worktree is `<dir>/worktrees/<name>`, so the files sit two levels up.
const testDir = dirname(dirname(worktree));
const callsFile = join(testDir, "fake-calls.jsonl");
// A resumed session gets a short reminder instead of the task: it then behaves like `patched`.
let scenario = prompt.startsWith("The previous run was interrupted.")
  ? "patched"
  : (prompt.split(" ")[0] ?? "");

let calls = 0;
try {
  calls = readFileSync(callsFile, "utf8")
    .split("\n")
    .filter((l) => l !== "").length;
} catch {
  calls = 0;
}
// A task file starts with the agent's instructions, not a scenario word: `fake-script.json` next to
// the worktree then names the scenario of each call in turn, the last one repeating.
try {
  const script = JSON.parse(readFileSync(join(testDir, "fake-script.json"), "utf8"));
  scenario = script[Math.min(calls, script.length - 1)];
} catch {
  // no script: the prompt decides
}
// Names of every variable, and the values of only those a test needs. None of them is a token.
const VALUE_NAMES = [
  "PATH",
  "TIRION_VORTEX_ORGANIZATION",
  "JAVA17_HOME",
  "TIRION_SESSION_COST_CAP_USD",
];
const envNames = Object.keys(process.env);
const env = {};
for (const name of VALUE_NAMES) {
  const value = process.env[name];
  if (value !== undefined) env[name] = value;
}
// What the worktree held when the call started, so a test can see that earlier edits survived.
let aTxt = null;
try {
  aTxt = readFileSync(join(worktree, "a.txt"), "utf8");
} catch {
  aTxt = null;
}
appendFileSync(
  callsFile,
  `${JSON.stringify({ argv, envNames, env, cwd: process.cwd(), pid: process.pid, aTxt })}\n`,
);

const resumed = option("--resume");
const session = resumed ?? `sess_fake${String(calls).padStart(12, "0")}`;
const line = (type, data) =>
  process.stdout.write(`${JSON.stringify({ type, data, ts_unix_ms: 1 })}\n`);
const header = (version = 1) =>
  line("stream_header", {
    schema_version: version,
    session_id: session,
    permission_mode: "fail-on-ask",
  });
const usage = (micros) =>
  line("session_usage", {
    cost: {
      input_tokens: 42429,
      output_tokens: 537,
      estimated_usd_micros: micros,
      usd_origin: "local_estimate",
    },
    cost_scope: "session",
  });
const outcome = (status) => line("run_outcome", { outcome: { status } });
const edit = () => writeFileSync(join(worktree, "a.txt"), `hello\nworld ${calls}\n`);
const hang = (ms) => setTimeout(() => process.exit(9), ms);

const BROKEN =
  "provider stream failed: Claude Code stopped before it answered · try again; gave up after 5 reconnect attempts over 20s";

function completed({ change = true, cost = 40217, text = "Done." } = {}) {
  header();
  line("tool_call_started", { call_id: "toolu_fake", name: "apply_patch", arguments: {} });
  if (change) edit();
  line("mystery_event", { anything: true });
  line("text_delta", text);
  if (cost !== null) usage(cost);
  outcome("completed");
}

// `cancelcost <micros>` is cancelled after reporting that session cost. A resumed call does the
// same with the number in `fake-resume-cost`, when that file exists next to the worktree.
let cancelMicros = scenario === "cancelcost" ? Number(prompt.split(" ")[1] ?? "0") : null;
try {
  if (resumed) cancelMicros = Number(readFileSync(join(testDir, "fake-resume-cost"), "utf8"));
} catch {
  // no file: the scenario decides
}
if (cancelMicros !== null) {
  header();
  usage(cancelMicros);
  process.exit(130);
}

switch (scenario) {
  case "patched":
  case "env":
    completed();
    break;
  case "delete-assertion": {
    // The bad first try: drops every assertion line of the frozen test.
    const test = join(worktree, "src/test/java/FooTest.java");
    const kept = readFileSync(test, "utf8")
      .split("\n")
      .filter((l) => !l.includes("assert"));
    writeFileSync(test, kept.join("\n"));
    completed({ change: false });
    break;
  }
  case "migrate":
    // The real work: production code only.
    writeFileSync(
      join(worktree, "src/main/java/Foo.java"),
      `class Foo { /* migrated ${calls} */ }\n`,
    );
    completed({ change: false });
    break;
  case "migrate-workflow":
    // The work of `migrate`, and a change to the workflow files the crew may not write.
    writeFileSync(join(worktree, "src/main/java/Foo.java"), `class Foo { /* wf ${calls} */ }\n`);
    mkdirSync(join(worktree, ".github/workflows"), { recursive: true });
    writeFileSync(join(worktree, ".github/workflows/ci.yml"), "java-version: 17\n");
    writeFileSync(join(worktree, ".github/workflows/new.yml"), "java-version: 17\n");
    completed({ change: false });
    break;
  case "migrate-same":
    // The same change every time, so two attempts give one patch hash.
    writeFileSync(join(worktree, "src/main/java/Foo.java"), "class Foo { /* same */ }\n");
    completed({ change: false });
    break;
  case "migrate-same-fail":
    // The change of `migrate-same`, then a failed run: the worktree keeps the change.
    writeFileSync(join(worktree, "src/main/java/Foo.java"), "class Foo { /* same */ }\n");
    header();
    process.stderr.write("error: build broke\n");
    process.exit(1);
    break;
  case "migrate-same-capstop":
    // The change of `migrate-same`, then the session cost cap, as `capstop`.
    writeFileSync(join(worktree, "src/main/java/Foo.java"), "class Foo { /* same */ }\n");
    header();
    usage(66000);
    outcome("cost_cap");
    process.stderr.write("error: session cost cap reached (limits.session_cost_cap_usd)\n");
    process.exit(1);
    break;
  case "nocost":
    completed({ cost: null });
    break;
  case "nochange":
    completed({ change: false });
    break;
  case "torn":
    completed();
    process.stdout.write('{"type":"text_del');
    break;
  case "badjson":
    process.stdout.write("this is not json\n");
    break;
  case "permission":
    // The sandbox refused a permission under `fail-on-ask`.
    header();
    process.stderr.write("error: non-interactive prompt requested permission\n");
    process.exit(1);
    break;
  case "streambroken":
    // Tirion's own end of a run whose provider stream broke, after some work and a cost.
    header();
    usage(30000);
    process.stderr.write(`error: ${BROKEN}\n`);
    process.exit(1);
    break;
  case "migrate-streambroken":
    // As `streambroken`, with the work of `migrate` already in the worktree.
    writeFileSync(join(worktree, "src/main/java/Foo.java"), `class Foo { /* sb ${calls} */ }\n`);
    header();
    usage(30000);
    process.stderr.write(`error: ${BROKEN}\n`);
    process.exit(1);
    break;
  case "streamtext":
    // The same words in the model's answer of a run that ended well: nothing changes.
    completed({ text: `The log said: ${BROKEN}` });
    break;
  case "migrate-pom":
    // A build file change, as when the fix needs another dependency.
    writeFileSync(join(worktree, "pom.xml"), `<project><!-- dep ${calls} --></project>\n`);
    completed({ change: false });
    break;
  case "migrate-pom-fail":
    // A dependency added to the build file, then a failed run: its own check could not fetch it.
    writeFileSync(join(worktree, "pom.xml"), "<project><!-- mockito-inline 4.11.0 --></project>\n");
    header();
    process.stderr.write("error: could not resolve org.mockito:mockito-inline:4.11.0 offline\n");
    process.exit(1);
    break;
  case "permission-pom":
    // A dependency added to the build file, then the sandbox refused a permission.
    writeFileSync(join(worktree, "pom.xml"), "<project><!-- mockito-inline 4.11.0 --></project>\n");
    header();
    process.stderr.write("error: non-interactive prompt requested permission\n");
    process.exit(1);
    break;
  case "fail":
    header();
    process.stderr.write(
      "line one\nerror: build broke, token ghp_abcdefghijklmnopqrstuvwxyz0123\n",
    );
    process.exit(1);
    break;
  case "refused": {
    header();
    line("tool_call_started", { call_id: "c1", name: "read_slice", arguments: { path: "a.txt" } });
    line("tool_call_completed", { call_id: "c1", tool_name: "read_slice", status: "Success" });
    line("tool_call_started", {
      call_id: "c2",
      name: "shell",
      arguments: { command: "cd sub; echo $(date)" },
    });
    const fixtures = join(dirname(dirname(fileURLToPath(import.meta.url))), "fixtures");
    process.stderr.write(readFileSync(join(fixtures, "refused.stderr.txt"), "utf8"));
    process.exit(1);
    break;
  }
  case "account401": {
    // The recorded output of a run with a made-up key (fixtures/account-401.*).
    const fixtures = join(dirname(dirname(fileURLToPath(import.meta.url))), "fixtures");
    process.stdout.write(readFileSync(join(fixtures, "account-401.jsonl"), "utf8"));
    process.stderr.write(readFileSync(join(fixtures, "account-401.stderr.txt"), "utf8"));
    process.exit(1);
    break;
  }
  case "account402":
    // Not recorded: the documented HTTP 402 in the structured recovery.
    header();
    line("service_recovery", {
      recovery: {
        service: "provider",
        state: "failed",
        last_failure: { category: "billing", http_status: 402 },
      },
    });
    line("failed", { message: "provider request failed", outcome: { status: "failed" } });
    process.exit(1);
    break;
  case "billing":
    header();
    line("failed", {
      message: "provider request failed: rejected request (billing_error) (request_id req_Y)",
    });
    process.exit(1);
    break;
  case "lowcredit":
    header();
    process.stderr.write("error: provider request failed: Your credit balance is too low\n");
    process.exit(1);
    break;
  case "overloaded":
    header();
    line("service_recovery", {
      recovery: { service: "provider", state: "failed", last_failure: { http_status: 529 } },
    });
    process.exit(1);
    break;
  case "modeltext":
    // The phrases only in what the model and a command wrote: not the account.
    header();
    line("text_delta", "The API said: credit balance is too low (billing_error).");
    line("tool_call_started", { call_id: "c1", name: "shell", arguments: { command: "cat x" } });
    line("tool_call_completed", {
      call_id: "c1",
      tool_name: "shell",
      output: "insufficient_quota: credit balance is too low",
    });
    process.stdout.write("credit balance is too low\n");
    process.stderr.write("tool output: billing_error\nerror: build broke\n");
    process.exit(1);
    break;
  case "usage":
    process.stderr.write("error: unexpected argument\n");
    process.exit(2);
    break;
  case "notfound":
    process.stderr.write("error: no config set named nope\n");
    process.exit(3);
    break;
  case "flaky":
    // Exit 75 on the first `n` calls, then succeed. `n` is the second word.
    if (calls < Number(prompt.split(" ")[1] ?? "0")) {
      header();
      process.stderr.write("error: provider unreachable\n");
      process.exit(75);
    }
    completed();
    break;
  case "capstop":
    // A guess at how Tirion reports the cap: see docs/deviations.md.
    header();
    usage(66000);
    outcome("cost_cap");
    process.stderr.write("error: session cost cap reached (limits.session_cost_cap_usd)\n");
    process.exit(1);
    break;
  case "capstderr0":
    // A successful run that names the cap in its stderr: exit 0 is a success, not a cap stop.
    completed();
    process.stderr.write(
      "error: session cost cap would be exceeded: limits.session_cost_cap_usd\n",
    );
    break;
  case "retrycost":
    // Reports the cost given as the second word, then fails with exit 75 so the worker retries.
    header();
    usage(Number(prompt.split(" ")[1] ?? "0"));
    process.stderr.write("error: provider unreachable\n");
    process.exit(75);
    break;
  case "retrysplit":
    // `retrysplit <session micros> <run micros>`: the first call reports a session cost and exits 75,
    // the second (resumed) one a cost of scope `run` and exits 75, the third completes.
    header();
    if (calls === 0) usage(Number(prompt.split(" ")[1] ?? "0"));
    else if (calls === 1) {
      line("session_usage", {
        cost: { estimated_usd_micros: Number(prompt.split(" ")[2] ?? "0") },
        cost_scope: "run",
      });
    } else {
      usage(0);
      outcome("completed");
      edit();
      break;
    }
    process.stderr.write("error: provider unreachable\n");
    process.exit(75);
    break;
  case "sigint":
    header();
    process.exit(130);
    break;
  case "timeout": {
    const fixtures = join(dirname(dirname(fileURLToPath(import.meta.url))), "fixtures");
    process.stdout.write(readFileSync(join(fixtures, "timeout.jsonl"), "utf8"));
    process.stderr.write(readFileSync(join(fixtures, "timeout.stderr.txt"), "utf8"));
    process.exit(143);
    break;
  }
  case "schema2":
    header(2);
    hang(20_000);
    break;
  case "hang-after-header":
    header();
    edit();
    hang(20_000);
    break;
  case "hang-before-header":
    edit();
    writeFileSync(join(worktree, "junk.txt"), "half-done\n");
    hang(20_000);
    break;
  default:
    process.stderr.write(`fake tirion: unknown scenario ${scenario}\n`);
    process.exit(2);
}
