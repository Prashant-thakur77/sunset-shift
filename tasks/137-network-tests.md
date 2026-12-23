# Task 137: existing tests that need the network do not cost the new tests

## Problem (night 2026-12-22, ciftools-java, module org.rcsb:ciftools-java)

The Test Keeper wrote two new test files. All their tests passed on the old JDK. The worker's own
module run still ended red: three tests that were in the repository before
(`CifOptionsTest.testFetchUrlText`, `CifOptionsTest.testFetchUrlBinary`, `DemoTest.testDemo`) download
files, and the worker's sandbox has no network (`UnknownHostException`). The worker said so in its
final text, and Tirion ended with status `failed`, exit code 1, because its own check stayed red. The
crew then parked the module with `test_keeper_failed` and dropped the new tests without looking at
them. The crew's own baseline build runs with the network and is green.

## What to do (`packages/crew/src/agents/characterizer.ts`)

1. The verdict on new tests belongs to the crew's own build, not to the worker's exit code. When the
   outcome of the worker is `failed` because its check did not pass (find the exact shape the runner
   returns for this in `packages/tools/src/tirion/`; do not match on the model's words) and the
   worktree holds new files below `src/test/`, go on to the same checks as after a finished run: the
   patch rules, the build with the old JDK, the coverage. Record an event `test_keeper_check_red` with
   the module and the session id.
2. Every other failure (cost cap, provider, no change, a kill, a changed file outside the allowed
   folders) keeps its present behaviour.
3. Tell the worker before it starts: add one sentence to its instructions that existing tests which
   need the network fail in its sandbox, and that it should run its own new test classes with
   `-Dtest=<Class>` as its last check.
4. The same rule for the crew's build: a new test that needs the network must still not be accepted.
   Look at what the build of new tests does today about the network and keep it.

## Tests

- Worker ends red with new test files, crew's build green: the pull request is opened, with the event.
- Worker ends red with new test files, crew's build red on a new test: `tests_failed` as today.
- Worker ends red without a new file: `test_keeper_failed` as today.
- Worker ends red with a changed source file: refused by the patch rules as today.
- Cost cap reached with new test files: as today.

`pnpm typecheck`, `pnpm lint` and the tests of the changed packages must pass. No new dependency.

## Running tests
No command may take more than 90 seconds: the connection to the model breaks after that. Run `pnpm typecheck`, `pnpm lint` and only the
test files next to the files you changed, a few at a time. I run the full suite and the tests with real JDKs.
