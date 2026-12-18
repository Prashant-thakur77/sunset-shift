#!/usr/bin/env node
// A stand-in for `tirion` in the admission tests. `--version` prints a version. A prompt that holds
// "Append a line" runs the fake Tirion of 006 as its `patched` scenario. Any other prompt (the
// admission trial) prints a greeting and exits with FAKE_WORKER_EXIT from `exit-code` beside this
// file's worktree, default 0.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  process.stdout.write("tirion 9.9.9-fake\n");
  process.exit(0);
}
const at = argv.indexOf("--prompt");
const prompt = at >= 0 ? (argv[at + 1] ?? "") : "";
if (prompt.includes("Append a line")) {
  const fake = fileURLToPath(new URL("../../tirion/test-support/fake-tirion.mjs", import.meta.url));
  const args = [...argv];
  args[at + 1] = "patched";
  // One fake run takes well under a second; its stream is a few KB.
  const run = spawnSync(process.execPath, [fake, ...args], {
    stdio: "inherit",
    timeout: 60_000,
    maxBuffer: 1024 * 1024,
  });
  // The fake numbers its line (`world 1`); the trial asks for exactly `world`.
  const cd = argv.indexOf("--cd");
  if (run.status === 0 && cd >= 0)
    writeFileSync(join(argv[cd + 1] ?? ".", "a.txt"), "hello\nworld\n");
  process.exit(run.status ?? 1);
}
let code = 0;
try {
  code = Number(readFileSync(join(process.cwd(), "..", "exit-code"), "utf8").trim());
} catch {
  code = 0;
}
// What the cap variable held, for the test to read.
try {
  writeFileSync(
    join(process.cwd(), "..", "cap-seen"),
    process.env.TIRION_SESSION_COST_CAP_USD ?? "unset",
  );
} catch {
  // the test reads nothing then
}
// With a `cost-micros` file the trial prints a priced stream like Tirion's.
try {
  const micros = Number(readFileSync(join(process.cwd(), "..", "cost-micros"), "utf8").trim());
  const line = (type, data) => process.stdout.write(`${JSON.stringify({ type, data })}\n`);
  line("stream_header", { schema_version: 1, session_id: "sess_trial" });
  line("session_usage", { cost: { estimated_usd_micros: micros }, cost_scope: "session" });
} catch {
  // unpriced: only the greeting
}
process.stdout.write("Hello.\n");
process.exit(code);
