# Task 187: the release gate knows the tests that failed before the change

Fault seen today in `qute`. SonarQube, Gitar and the Challenger accepted the patch. The release gate then ran
`mvn test` as its check `maven-test`, exit code 1, and refused the module and its 13 dependants. The two failing
tests (`com.github.mkouba.qute.quarkus.example.MyTest#test` and `#testMail`) fail on the old JDK and the base commit in the same
way: they are in `failingBefore` of the recorded manifest, and the Challenger allows them for that reason. The
gate has no such list. The event also keeps only a hash of the output, so nobody can see why it failed.

## 1. The check allows what failed before, and nothing else

`workerReleaseGate` in `packages/crew/src/wiring-gates.ts` gets a new option `failingBefore?: () => readonly string[] |
Promise<readonly string[]>`; `packages/crew/src/wiring.ts` gives it the `failingBefore` of the module's recorded manifest,
read the way the Gatekeeper's Challenger step reads it (find that code and reuse it). A manifest that cannot
be read gives an empty list and an event `release_gate_baseline_missing`: stricter, never milder.

- Empty list: everything stays exactly as today, the same command and the same judgement.
- Not empty: the command gets `-Dmaven.test.failure.ignore=true` before `test`, so every module of the tree is
  tested and the exit code still fails for a compile error or a broken plugin. After an exit code 0, the reports
  written since the start of the check are read with `collectReports` and `readSurefireReports` of
  `packages/challenger`. The check passes only when at least one test was executed and every test with
  `failed > 0` is in the list. A test id has the form `Class#method`, as in the manifest. An unreadable report or no
  report at all fails the check.
- Do this judgement through the existing `runCheck` of `GateContext` (a `CommandRunner`): a small function in
  `wiring-gates.ts` wraps the given runner (default `runCommand` of core), and turns the result into exit
  code 1 with one line added to `stdout`, `<n> tests failed that did not fail before: <first five ids>`, when a new failure is
  found. When only known ones fail it adds `<n> tests fail as they did before the change: <first five ids>` and
  emits the event `release_gate_known_failures` with `count` and `tests` (at most ten). The run's own record then has the
  right exit code, and Omega gets the honest command.

## 2. A failed check says why

In `runChecks` of `packages/tools/src/delegated/release-gate.ts`, the event `check_failed` (only the event, not the record that
goes to Omega) also gets `outputTail`: the last 2,000 characters of stdout, or of stderr when stdout is empty, redacted
like the command. `check_passed` stays as it is.

## 3. The log

A new event kind needs a sentence in `packages/core/src/plain-log.ts`, or a place in its quiet list. Give
`release_gate_known_failures` the sentence `the release gate allows <count> tests that already failed before the change` and
`release_gate_baseline_missing` the sentence `the release gate has no recorded baseline, so every failing test counts`.
Follow the way the neighbouring sentences and their tests are written.

## Tests

In the neighbouring test files, with fake runners and report files in a temporary folder below the repository's usual
test folder helper: no known failures gives today's command; a known failure passes; a known and a new one fails and names the
new one; no reports fails; a stale report from before the start is ignored; an exit code 1 stays 1; the event of a failed check
has the tail and redacts a secret; a missing manifest emits its event and uses the strict way.

## Limits

- Strict TypeScript, no `any`. No attribution lines. Tests make no network calls. Change nothing else.
- No command may take more than 90 seconds: run only the neighbouring test files, `pnpm lint` and
  `pnpm typecheck`.
