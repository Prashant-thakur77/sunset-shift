# Sunset Shift review instructions

Sunset Shift is a crew of agents that migrates repositories off end-of-life runtimes. Review every
pull request against these rules and report each breach as a blocking finding with file and line.

## Frozen tests

- Test files of a repository under migration are frozen. A change to any file under `src/test/`,
  any `*Test.java`, `*Tests.java`, `*.test.ts` or `test_*.py` in a migration pull request is a
  blocking finding. See `.gitar/rules/no-test-edits.md`.
- Removed test methods, removed assertions, a lower test count or a weakened assertion are blocking
  findings even when the file was renamed or moved.

## External writes

- Every write that leaves the machine (pushes, pull requests, comments, messages, changes on a
  service) goes through `effect()` in `packages/core/src/effect.ts`. A direct call is a blocking
  finding. A worktree below `SUNSET_HOME` is a disposable local copy: creating, resetting, cleaning
  and building in it are repeatable and are not external writes. They must still be safe to repeat
  after a crash, stay inside `SUNSET_HOME` and leave a `CrewEvent`. See
  `.gitar/rules/idempotency.md`.
- Each `effect()` call has a `reconcile` that asks the remote whether the write already happened.

## Secrets

- No secret in code, logs, fixtures, test data or error messages. Errors name a variable, never its
  value. A token, key, password or webhook URL printed or logged is a blocking finding.

## Events

- Every agent step emits a `CrewEvent` with `ts`, `epoch`, `agent` and `kind`. A new agent step that
  emits no event is a blocking finding.

## General

- Strict TypeScript; no `any`. Tests sit beside the code as `*.test.ts` and make no network calls.
- Command arguments are passed as arrays; shell strings are never built from input.
- Temporary files go under `SUNSET_HOME`, never `/tmp`.
